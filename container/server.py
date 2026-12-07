"""uploadmymodel slicer service (runs in the container, see Dockerfile).

POST /slice
  body:    binary STL of the whole plate, in printer coordinates (front-left corner = 0,0), exactly
           as the Worker checked it (web/src/viewer.js exportPlateSTL).
  header:  x-cura-settings: JSON from shared/settings.js toCuraOverrides() (already checked by the
           Worker against the allow-lists and the teacher's locks; checked again here). With
           "printer": "neptune3pro" / "neptune4plus" / "neptune2" it is an Elegoo Neptune (CuraEngine 5.12, see PRINTERS).
  answer:  200 text/plain G-code (for "printer": "replicatorplus" an application/octet-stream
           .makerbot file, makerbot.py; for "davinci" G-code with XYZ's header and no G0, xyz.py),
           with x-print-time-s, x-filament-m, x-filament-g, x-layers, x-raft-layers, x-engine-seconds, x-attempts. 400 / 413 / 500 JSON {"error": ...} otherwise.
GET /health -> {"ok": true, "engine": "<version line>", "engine_neptune": "<5.12 version line>"}

One slice at a time (a lock): tree supports use one core and ~75 MB, and a queue is kinder to a
small container than running several at once. Tree supports crash CuraEngine now and then
(docs/ENGINE_OPTIONS.md), so a failed slice is retried, all tries within SLICE_BUDGET_S.
"""
import json
import os
import re
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "engine"))
sys.path.insert(0, HERE)
import makerbot  # noqa: E402
import pause  # noqa: E402
import resolve  # noqa: E402
import run  # noqa: E402
import xyz  # noqa: E402

PORT = int(os.environ.get("PORT", "8080"))
MAX_BODY = 45 * 1024 * 1024
MAX_TRIANGLES = 800_000  # same as shared/settings.js LIMITS.maxTriangles
BED_X, BED_Y = 280.0, 280.0
ATTEMPTS = 3
# All attempts of one slice together, so a slice holds the lock (and its place in the Worker's line)
# for at most this long. A supported Benchy takes ~15 s live. src/line.js LEASE_MS is this + 30 s:
# change both together.
SLICE_BUDGET_S = 480  # 8 min: Dalton 2026-10-28, big plates were timing out at 180
MIN_ATTEMPT_S = 10  # less than this left: do not start another attempt
clock = time.monotonic  # the tests replace it

QUALITY = {"high detail": "high_detail", "standard": "standard", "high speed": "high_speed"}
# The printers (shared/settings.js PRINTERS). Optional "printer" in the settings JSON: an older
# Worker sends none, which means the Workhorse. The Elegoo Neptune 3 Pro (Dalton's home printer,
# 2026-11-28) slices with CuraEngine 5.12 and Dalton's own Cura profiles (engine/resolve.py
# resolve_neptune): its quality_type is one of those profiles, its material is always Generic PLA
# 1.75 mm, and it has no ARM extras and no colour pauses (pause.py is written for the Workhorse).
# The Elegoo Neptune 4 Plus (a friend's printer, 2026-12-04) and Neptune 2 (the same friend, Matt,
# 2026-12-05) are the same kind with their own profiles (resolve.CURA512_PRINTERS).
ENGINE_512 = os.environ.get("CURA_ENGINE_512", r"C:\Program Files\UltiMaker Cura 5.12.0\CuraEngine.exe")
# The MakerBot Replicator+ (the school's, 2026-12-05) is a CuraEngine 5.12 printer too, with two
# differences: its 0,0 is the middle of the bed (machine_center_is_zero, so the engine's moves run
# from -w/2 to +w/2), and it takes a .makerbot file (makerbot.py), not G-code. Its material is
# UltiMaker PLA 1.75, Cura's only PLA for it.
PRINTERS = {
    "workhorse": {"bed": (280.0, 280.0, 285.0)},
    "neptune3pro": {"bed": (235.0, 235.0, 280.0), "engine": ENGINE_512},
    "neptune4plus": {"bed": (330.0, 330.0, 387.0), "engine": ENGINE_512},
    # Elegoo Neptune 2 (a friend's, 2026-12-05): its real reach, not Cura's 235 x 235 x 260
    # (resolve.CURA512_PRINTERS "definition_changes").
    "neptune2": {"bed": (220.0, 220.0, 250.0), "engine": ENGINE_512},
    "replicatorplus": {"bed": (295.0, 195.0, 165.0), "engine": ENGINE_512, "centre_zero": True, "makerbot": True,
                       "material": "ultimaker_pla_175"},
    # XYZ da Vinci 2.0A Duo (Evan's, 2026-12-06; label read 2026-12-07): Cura's Custom FFF printer with
    # its machine settings (resolve.DAVINCI_MACHINE, 150 every way until measured); its firmware wants
    # XYZ's header and no G0 (xyz.py).
    "davinci": {"bed": (150.0, 150.0, 150.0), "engine": ENGINE_512, "xyz": True},
}
NEPTUNE_MATERIAL = "generic_pla_175"
# The filaments (shared/settings.js MATERIALS, engine/resolve.py MATERIALS). Optional in the settings
# JSON: an older Worker sends none, which means PLA.
MATERIAL_IDS = {"polylite_pla", "polylite_petg", "polyflex_tpu95"}
# Exactly the keys toCuraOverrides() sends, with the values each may take.
CHOICES = {
    "infill_pattern": {"grid", "lines", "triangles", "trihexagon", "cubic", "gyroid", "lightning"},
    "support_structure": {"tree"},
    "support_type": {"buildplate", "everywhere"},
    "adhesion_type": {"skirt", "brim", "raft", "none"},
}
NUMBERS = {
    "wall_line_count": (2, 4, 1),
    "infill_sparse_density": (0, 100, 5),
    "support_infill_rate": (0, 0, 1),
    "support_angle": (40, 80, 5),
}
BOOLS = {"support_enable"}
# The "Assistant to the Regional Manager" tab: optional extra keys and the only values each may take
# (written from shared/arm.js by scripts/arm-values.mjs; test/arm.test.mjs keeps them equal). A key
# the base list also has (wall_line_count, infill_pattern) may take either list's values.
with open(os.path.join(HERE, "arm_values.json"), encoding="utf-8") as _f:
    ARM_VALUES = json.load(_f)
# Everything the printer does must stay inside the build volume (a huge brim or a mold near the
# edge could reach past it): checked on every G0/G1 of the layers before the file goes out.
BED_Z = 285.0

lock = threading.Lock()
# The Worker's line (src/line.js) sends one slice at a time to each slicer. If the line fails, every
# waiting slice comes straight here, and each one would read its whole upload (up to MAX_BODY, plus
# a copy) into memory while it waits for the lock. So at most the running slice plus MAX_WAITING are
# let in before their upload is read; any more get 503 "slicer busy" at once (the Worker turns that
# into "very busy, try again in a minute").
MAX_WAITING = 2
admitted = threading.BoundedSemaphore(1 + MAX_WAITING)
_help = subprocess.run([run.ENGINE, "help"], capture_output=True, text=True)
_version = re.search(r"Cura_SteamEngine version \S+", _help.stdout + _help.stderr)
ENGINE_VERSION = _version.group(0) if _version else "unknown"


def _engine_512_version():
    try:
        p = subprocess.run([ENGINE_512, "help"], capture_output=True, text=True, timeout=20)
        v = re.search(r"Cura_SteamEngine version \S+", p.stdout + p.stderr)
        return v.group(0) if v else "unknown"
    except (OSError, subprocess.SubprocessError):
        return "missing"


ENGINE_512_VERSION = _engine_512_version()


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def check_settings(raw):
    """The Worker's toCuraOverrides() output -> (quality, user layer as Cura-style strings)."""
    try:
        s = json.loads(raw or "")
    except ValueError:
        raise Refused(400, "settings are not JSON")
    if not isinstance(s, dict):
        raise Refused(400, "settings must be an object")
    expected = set(CHOICES) | set(NUMBERS) | BOOLS | {"quality_type"}
    printer = s.pop("printer", "workhorse")
    if not isinstance(printer, str) or printer not in PRINTERS:
        raise Refused(400, "printer")
    neptune = printer in resolve.CURA512_PRINTERS
    own = PRINTERS[printer].get("material", NEPTUNE_MATERIAL)  # a 5.12 printer's one material
    material = s.pop("material", own if neptune else "polylite_pla")
    if material not in ({own} if neptune else MATERIAL_IDS):
        raise Refused(400, "material")
    extras = set() if neptune else set(ARM_VALUES)
    if not expected <= set(s) or not set(s) <= expected | extras:
        raise Refused(400, f"settings keys must be {sorted(expected)} plus only these extras: {sorted(extras)}")
    if not isinstance(s["quality_type"], str) or s["quality_type"] not in (resolve.CURA512_PRINTERS[printer]["profiles"] if neptune else QUALITY):
        raise Refused(400, "quality_type")
    user = {}
    for k, v in s.items():
        if k == "quality_type":
            continue
        if arm_value_ok(k, v):
            user[k] = cura_string(v)
        elif k in CHOICES and v in CHOICES[k]:
            user[k] = v
        elif k in NUMBERS and isinstance(v, int) and not isinstance(v, bool) and _in_range(v, *NUMBERS[k]):
            user[k] = str(v)
        elif k in BOOLS and isinstance(v, bool):
            user[k] = cura_string(v)
        else:
            raise Refused(400, k)
    user["__material"] = material  # taken out again in resolved(); never reaches the engine
    user["__printer"] = printer  # the same
    return (s["quality_type"] if neptune else QUALITY[s["quality_type"]]), user


def printer_of(user):
    return PRINTERS[user.get("__printer", "workhorse")]


def _in_range(v, lo, hi, step):
    return lo <= v <= hi and (v - lo) % step == 0


def _same(a, b):
    # True == 1 in Python: a bool only matches a bool, a number only a number.
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a - b) < 1e-9
    return type(a) is type(b) and a == b


def arm_value_ok(k, v):
    return any(_same(v, a) for a in ARM_VALUES.get(k, []))


def cura_string(v):
    if isinstance(v, bool):
        return "True" if v else "False"
    return str(v)


MOVE_LINE = re.compile(rb"^G[01]\b[^;\n]*", re.M)
AXIS = {axis: re.compile(rb"\b" + axis + rb"(-?\d+(?:\.\d+)?)") for axis in (b"X", b"Y", b"Z")}


def outside_build_volume(gcode, bed=(BED_X, BED_Y, 285.0), centre_zero=False):
    """The first move of the layers that leaves the printer's build volume (Workhorse 0..280 x
    0..280 x 0..285 mm, Neptune 3 Pro 0..235 x 0..235 x 0..280, Neptune 4 Plus 0..330 x 0..330 x
    0..387; with centre_zero, the Replicator+, -147.5..147.5 x -97.5..97.5 x 0..165), or None."""
    first = gcode.find(b"\n;LAYER:")
    last = gcode.rfind(b"\n;TIME_ELAPSED:")
    if first < 0 or last < first:
        return None
    limits = [(-size / 2, size / 2) if centre_zero and axis != b"Z" else (0.0, size)
              for axis, size in zip((b"X", b"Y", b"Z"), bed)]
    for m in MOVE_LINE.finditer(gcode, first, last):
        line = m.group(0)
        for axis, (lo, hi) in zip((b"X", b"Y", b"Z"), limits):
            p = AXIS[axis].search(line)
            if p and not lo - 0.001 <= float(p.group(1)) <= hi + 0.001:
                return line.decode(errors="replace")
    return None


def centred_stl(data, bed=(BED_X, BED_Y)):
    """Check the STL and move it from printer coordinates to centred on 0,0: CuraEngine adds the
    machine centre itself (machine_center_is_zero = false), like Cura does for a loaded mesh."""
    if len(data) < 84:
        raise Refused(400, "model is empty")
    (count,) = struct.unpack_from("<I", data, 80)
    if count == 0 or count > MAX_TRIANGLES or 84 + count * 50 != len(data):
        raise Refused(400, "model is not a valid binary STL of an allowed size")
    out = bytearray(data)
    tri = struct.Struct("<12fH")  # normal, 3 corners, attribute: one 50-byte record
    hx, hy = bed[0] / 2, bed[1] / 2
    for i, r in enumerate(tri.iter_unpack(memoryview(data)[84:])):
        tri.pack_into(out, 84 + i * 50, r[0], r[1], r[2],
                      r[3] - hx, r[4] - hy, r[5], r[6] - hx, r[7] - hy, r[8], r[9] - hx, r[10] - hy, r[11], r[12])
    return bytes(out)


# The setting work (resolve.resolve) depends only on the settings, and a class mostly uses the same
# few combinations, so keep the answers. slice_file() copies what it changes, so reuse is safe.
_resolved = {}


def resolved(quality, user):
    key = (quality, tuple(sorted(user.items())))
    r = _resolved.get(key)
    if r is None:
        user = dict(user)
        material = user.pop("__material", "polylite_pla")
        printer = user.pop("__printer", "workhorse")
        if printer in resolve.CURA512_PRINTERS:
            r = resolve.resolve_cura512(printer, quality, gl_user=user, ex_user=user)
        else:
            r = resolve.resolve(quality, gl_user=user, ex_user=user, material_id=material)
        if len(_resolved) > 64:
            _resolved.clear()
        _resolved[key] = r
    return r


def drain(stream, length, chunk=64 * 1024):
    """Read and throw away `length` bytes of a request body without holding them."""
    while length > 0:
        got = stream.read(min(chunk, length))
        if not got:
            return
        length -= len(got)


def mesh_file_name(name):
    # The student's model name as a plain file name (the Worker already cleaned it; check again).
    clean = re.sub(r"[^a-z0-9-]+", "-", str(name or "").lower()).strip("-")[:30]
    return f"{clean or 'plate'}.stl"


def slice_plate(stl, quality, user, timings, model_name=None):
    deadline = clock() + SLICE_BUDGET_S
    t = time.time()
    r = resolved(quality, user)
    timings["resolve"] = time.time() - t
    engine = printer_of(user).get("engine")  # None: the Workhorse's 4.13.2 (run.ENGINE)
    # The school start G-code heats the nozzle and bed itself. For the Neptunes run.slice_file decides
    # like Cura 5.12 from each start G-code (the 3 Pro's needs heat lines in front, the 4 Plus's not).
    overrides = {} if engine else {"material_bed_temp_prepend": "False", "material_print_temp_prepend": "False"}
    with tempfile.TemporaryDirectory() as tmp:
        model = os.path.join(tmp, mesh_file_name(model_name))
        out = os.path.join(tmp, "plate.gcode")
        with open(model, "wb") as f:
            f.write(stl)
        last = None
        for attempt in range(1, ATTEMPTS + 1):
            left = deadline - clock()
            if left < MIN_ATTEMPT_S:
                print(json.dumps({"message": "no time left to retry", "attempt": attempt}), flush=True)
                raise Refused(500, "slicing took too long")
            t = time.time()
            try:
                res = run.slice_file(r, model, out, overrides, workdir=os.path.join(tmp, "flat"), timeout=left, engine=engine)
            except subprocess.TimeoutExpired:
                raise Refused(500, "slicing took too long")
            timings["engine"] = timings.get("engine", 0) + time.time() - t
            if res["exit"] == 0:
                with open(out, "rb") as f:
                    gcode = f.read()
                return gcode, res, attempt
            last = res
            print(json.dumps({"message": "engine failed, retrying", "attempt": attempt, "exit": res["exit"]}), flush=True)
        tail = (last or {}).get("log", "")[-400:]
        print(json.dumps({"message": "engine failed", "log_tail": tail}), flush=True)
        raise Refused(500, "the slicing engine failed")


class Handler(BaseHTTPRequestHandler):
    server_version = "uploadmymodel-slicer"

    def log_message(self, fmt, *args):  # one JSON line per request instead of the default
        print(json.dumps({"request": self.requestline, "status": args[1] if len(args) > 1 else None}), flush=True)

    def reply_json(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.reply_json(200, {"ok": True, "engine": ENGINE_VERSION, "engine_neptune": ENGINE_512_VERSION})
        else:
            self.reply_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/slice":
            return self.reply_json(404, {"error": "not found"})
        try:
            length = int(self.headers.get("content-length", "-1"))
            if length < 0:
                raise Refused(411, "content-length required")
            if length > MAX_BODY:
                raise Refused(413, "model too big")
            quality, user = check_settings(self.headers.get("x-cura-settings"))
            try:
                pauses = pause.check_pauses(self.headers.get("x-pauses"))
            except ValueError as e:
                raise Refused(400, str(e))
            bed = printer_of(user)["bed"]
            if pauses and bed != PRINTERS["workhorse"]["bed"]:
                raise Refused(400, "colour pauses are for the Workhorse only")
            # A place before the upload is read (see MAX_WAITING); none free = busy, nothing read.
            if not admitted.acquire(blocking=False):
                drain(self.rfile, length)  # in small pieces, never kept: so the caller gets the 503
                raise Refused(503, "slicer busy")
            try:
                t0 = time.time()
                timings = {}
                stl = centred_stl(self.rfile.read(length), bed[:2])
                facets = struct.unpack_from("<I", stl, 80)[0]  # the da Vinci's header counts them
                # The model's box for a .makerbot file's meta.json, in the engine's centred coordinates.
                bounds = makerbot.stl_bounds(stl) if printer_of(user).get("makerbot") else None
                timings["model"] = time.time() - t0
                # Whoever holds the lock is done within SLICE_BUDGET_S, so waiting longer means trouble.
                if not lock.acquire(timeout=SLICE_BUDGET_S):
                    raise Refused(503, "slicer busy")
                try:
                    timings["queue"] = time.time() - t0 - timings["model"]
                    gcode, res, attempts = slice_plate(stl, quality, user, timings, self.headers.get("x-model-name"))
                finally:
                    lock.release()
                stl = None  # not needed any more: free it before the place is given back
            finally:
                admitted.release()
            header = res["header"] or ""
            target = printer_of(user)
            bad = outside_build_volume(gcode, bed, target.get("centre_zero", False))
            if bad:
                print(json.dumps({"message": "outside the build volume", "move": bad[:80]}), flush=True)
                raise Refused(400, "outside")
            gcode, paused = pause.add_pauses(gcode, pauses)
            time_s = re.search(r";TIME:(\d+)", header)
            metres = re.search(r";Filament used: ([0-9.]+)m", header)
            layers = len(re.findall(rb"^;LAYER:\d+", gcode, re.M))
            raft_layers = len(re.findall(rb"^;LAYER:-\d+", gcode, re.M))  # a .makerbot tool path numbers them from 0
            if target.get("xyz"):
                gcode = xyz.prepare(gcode, int(time_s.group(1)) if time_s else 0, facets, layers,
                                    float(metres.group(1)) * 1000 if metres else 0.0)
            body, kind = gcode, "text/plain; charset=utf-8"
            if target.get("makerbot"):
                t = time.time()
                body = makerbot.pack(
                    gcode, resolved(quality, user), time_s=int(time_s.group(1)) if time_s else 0,
                    filament_mm=float(metres.group(1)) * 1000 if metres else 0.0, grams=res["grams"] or 0.0,
                    bounds=bounds, material_path=resolve.material_path(user["__printer"]))
                kind = "application/octet-stream"
                timings["pack"] = time.time() - t
            gcode = None
            self.send_response(200)
            self.send_header("content-type", kind)
            self.send_header("content-length", str(len(body)))
            self.send_header("x-print-time-s", time_s.group(1) if time_s else "")
            self.send_header("x-filament-m", metres.group(1) if metres else "")
            self.send_header("x-filament-g", f"{res['grams']:.2f}")
            self.send_header("x-layers", str(layers))
            self.send_header("x-raft-layers", str(raft_layers))
            self.send_header("x-engine-seconds", f"{time.time() - t0:.1f}")
            self.send_header("x-attempts", str(attempts))
            self.send_header("x-pauses-done", ",".join(f"{h:g}@{layer}" for h, layer, _z in paused))
            self.send_header("x-timings", ";".join(f"{k}={v:.2f}" for k, v in timings.items()))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # The caller went away (tab closed, request cancelled): nothing left to answer.
            print(json.dumps({"message": "caller disconnected"}), flush=True)
        except Refused as e:
            self.reply_json(e.status, {"error": str(e)})
        except Exception as e:  # never leak a traceback to the caller
            print(json.dumps({"message": "slice crashed", "error": repr(e)}), flush=True)
            try:
                self.reply_json(500, {"error": "internal error"})
            except (BrokenPipeError, ConnectionResetError):
                pass


# The class settings exactly as the Worker sends them: toCuraOverrides(CLASS_DEFAULTS), written from
# shared/settings.js by scripts/arm-values.mjs (test/arm.test.mjs keeps them equal).
with open(os.path.join(HERE, "class_defaults.json"), encoding="utf-8") as _f:
    CLASS_DEFAULT_SETTINGS = json.load(_f)


def warm_up():
    # When the container wakes: work out the class settings and slice a 10 mm cube once, so the
    # first student gets cached settings and a warm engine.
    try:
        t = time.time()
        quality, user = check_settings(json.dumps(CLASS_DEFAULT_SETTINGS))
        v = [(0, 0, 0), (10, 0, 0), (10, 10, 0), (0, 10, 0), (0, 0, 10), (10, 0, 10), (10, 10, 10), (0, 10, 10)]
        faces = [(0, 3, 2), (0, 2, 1), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4), (2, 3, 7), (2, 7, 6), (1, 2, 6), (1, 6, 5), (3, 0, 4), (3, 4, 7)]
        stl = bytearray(84 + len(faces) * 50)
        struct.pack_into("<I", stl, 80, len(faces))
        for i, f in enumerate(faces):
            corners = [c for k in f for c in (v[k][0] + BED_X / 2, v[k][1] + BED_Y / 2, v[k][2])]
            struct.pack_into("<12fH", stl, 84 + i * 50, 0, 0, 0, *corners, 0)
        with lock:
            slice_plate(centred_stl(bytes(stl)), quality, user, {})
        print(json.dumps({"message": "warm", "seconds": round(time.time() - t, 2)}), flush=True)
    except Exception as e:  # warming is a nicety; never stop the service for it
        print(json.dumps({"message": "warm-up failed", "error": repr(e)}), flush=True)


def stop(signum, frame):
    # THE sleep fix (uploadmycode's September 2026 bill, same bug). This process is PID 1 in the
    # container, and Linux ignores an unhandled SIGTERM for PID 1: Cloudflare's idle stop never
    # landed, so a started slicer stayed awake (and billed 3 GiB) until the next deploy replaced it.
    # The idle stop never comes mid-slice (a request in flight keeps the container awake); a deploy
    # or eviction may, so wait up to 2 s for a running slice, then go.
    print(json.dumps({"message": "shutdown", "signal": signum}), flush=True)
    got = lock.acquire(timeout=2)
    os._exit(0 if got else 1)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop)
    print(json.dumps({"message": "slicer listening", "port": PORT, "engine": ENGINE_VERSION}), flush=True)
    threading.Thread(target=warm_up, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
