"""Pack CuraEngine G-code into a .makerbot file for the MakerBot Replicator+, the way UltiMaker Cura
5.12's own MakerbotWriter plugin does (plugins/MakerbotWriter/MakerbotWriter.py, Cura 5.12.0):

  meta.json            the print's facts the printer reads (temperatures, time, plastic, size, ...)
  print.jsontoolpath   the tool path: the G-code translated by UltiMaker's pyDulcificum
                       (gcode_2_miracle_jtp(gcode, nb_extruders=1), the library from the Cura AppImage)
  *.png                preview pictures, the same seven sizes Cura writes
  slicemetadata.json   every setting value (Cura writes it for UltiMaker's cloud; the printer ignores it)

The Replicator+'s start and end G-code are empty in Cura (the printer heats, homes and primes by
itself from meta.json), so the tool path is only the print. pyDulcificum drops the bed-heat lines
(M140 / M190): the Replicator+ build plate is not heated.
"""
import json
import math
import struct
import uuid
import xml.etree.ElementTree as ET
import zlib
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

META_VERSION = "3.0.0"  # MakerbotWriter._META_VERSION
MAKERBOT_WRITER_VERSION = "0.1.0"  # plugins/MakerbotWriter/plugin.json
CURAENGINE_VERSION = "5.12.0"
# MakerbotWriter._PNG_FORMAT + _PNG_FORMAT_METHOD: Cura writes all seven for every MakerBot printer.
PNG_SIZES = [("isometric_thumbnail", 120, 120), ("isometric_thumbnail", 320, 320), ("isometric_thumbnail", 640, 640),
             ("thumbnail", 90, 90), ("thumbnail", 140, 106), ("thumbnail", 212, 300), ("thumbnail", 960, 1460)]
# FormatMaps.MATERIAL_MAP inverted for the one material we print (slicemetadata.json material_type).
MATERIAL_TYPE_NAMES = {"PLA": "pla"}


def _dulcificum():
    import pyDulcificum  # in the slicer image only (container/Dockerfile); imported when first needed
    return pyDulcificum


def stl_bounds(stl):
    """(x_min, x_max, y_min, y_max, z_min, z_max) of a binary STL's corners."""
    (count,) = struct.unpack_from("<I", stl, 80)
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for r in struct.iter_unpack("<12x9f2x", memoryview(stl)[84:84 + count * 50]):
        for i in range(9):
            a = i % 3
            v = r[i]
            if v < lo[a]:
                lo[a] = v
            if v > hi[a]:
                hi[a] = v
    return lo[0], hi[0], lo[1], hi[1], lo[2], hi[2]


def reference_material_id(path):
    """The material file's <reference_material_id> ("pla" for UltiMaker PLA): meta.json "material"."""
    ns = {"m": "http://www.ultimaker.com/material"}
    node = ET.parse(path).getroot().find("m:metadata/m:reference_material_id", ns)
    return node.text if node is not None else None


def _num(v):
    """A resolved setting value ("215", "0.2", "True") as the number or bool Cura's getProperty gives."""
    if v in ("True", "False"):
        return v == "True"
    try:
        f = float(v)
    except (TypeError, ValueError):
        return v
    return int(f) if f.is_integer() and "." not in str(v) else f


def meta_json(r, *, time_s, filament_mm, grams, bounds, material_id, models=1, intent="default"):
    """meta.json as MakerbotWriter._getMeta builds it for "application/x-makerbot-replicator_plus".

    r: the resolved settings (resolve.resolve_cura512). bounds: the plate's model bounds in the
    engine's coordinates (machine_center_is_zero: 0,0 is the middle of the bed), from stl_bounds.
    Cura takes the box from its scene, where up is y and the front is +z, so the printer's y is
    flipped: "y_min" is minus the model's back edge (AxisAlignedBox.back), like Cura writes it."""
    g, e = r["global"], r["extruder0"]
    x0, x1, y0, y1, z0, z1 = bounds
    w, d = float(g["machine_width"]), float(g["machine_depth"])
    meta = {
        "bot_type": "replicator_b",  # ultimaker_replicator_plus.def.json reference_machine_id
        "bounding_box": {"x_min": x0, "x_max": x1, "y_min": -y1, "y_max": -y0, "z_min": z0, "z_max": z1},
        "platform_temperature": _num(g["material_bed_temperature"]),
        "build_plane_temperature": _num(g["build_volume_temperature"]),
        "commanded_duration_s": int(time_s),
        "duration_s": int(time_s),
        "extrusion_distance_mm": filament_mm,
        "extrusion_distances_mm": [filament_mm],
        "extrusion_mass_g": grams,
        "extrusion_masses_g": [grams],
        "uuid": str(uuid.uuid4()),
        "material": material_id,
        "materials": [material_id],
        "extruder_temperature": _num(e["default_material_print_temperature"]),
        "extruder_temperatures": [_num(e["default_material_print_temperature"])],
        "model_counts": [{"count": models, "name": "instance0"}],
        "tool_type": "mk13",  # ultimaker_replicator_smart_extruder_plus.inst.cfg reference_extruder_id
        "tool_types": ["mk13"],
        "version": META_VERSION,
        # BuildVolume.getBoundingBox(): right, front, left, back (Cura's scene axes, see above).
        "preferences": {"instance0": {"machineBounds": [w / 2, d / 2, -w / 2, -d / 2], "printMode": intent}},
        "miracle_config": {"gaggles": {"instance0": {}}},
    }
    version_info = {
        "curaengine_version": CURAENGINE_VERSION,
        "curaengine_commit_hash": "unknown",
        "dulcificum_version": _dulcificum().__version__,
        "dulcificum_commit_hash": "unknown",
        "makerbot_writer_version": MAKERBOT_WRITER_VERSION,
        "pyDulcificum_version": _dulcificum().__version__,
    }
    meta["miracle_config"].update(version_info)
    meta.update(version_info)
    return meta


def slice_metadata(r):
    """slicemetadata.json: every setting value per stack, with Cura's renames (material_type "pla")."""
    out = {}
    for name, values in (("global", r["global"]), ("extruder_0", r["extruder0"])):
        all_settings = dict(values)
        if "material_type" in all_settings:
            all_settings["material_type"] = MATERIAL_TYPE_NAMES.get(all_settings["material_type"], all_settings["material_type"])
        out[name] = {"changes": {}, "default": {}, "all_settings": all_settings}
    return out


# ---- Preview pictures ---------------------------------------------------------------------------
# Cura renders its 3D view; the slicer has no screen, so these are drawn from the G-code itself: the
# printed lines seen from the front right and above (isometric), shaded by height, on a clear
# background. Points along each line, a budget per picture so a big print stays quick.

_MOVE = (b"G0 ", b"G1 ")


def toolpath_lines(gcode, limit=60000):
    """Printed segments ((x1, y1, z), (x2, y2, z)) of the model's walls (raft and travel left out),
    thinned evenly to at most `limit`."""
    segs = []
    x = y = z = e = 0.0
    walls = False
    in_layers = False
    for raw in gcode.split(b"\n"):
        if raw.startswith(b";"):
            if raw.startswith(b";LAYER:"):
                in_layers = int(raw[7:] or b"0") >= 0
            elif raw.startswith(b";TYPE:"):
                walls = raw[6:].strip() in (b"WALL-OUTER", b"WALL-INNER", b"SKIN")
            continue
        if raw[:3] not in _MOVE:
            continue
        nx, ny, nz, ne = x, y, z, e
        for word in raw.split(b";", 1)[0].split()[1:]:
            k = word[:1]
            try:
                v = float(word[1:])
            except ValueError:
                continue
            if k == b"X":
                nx = v
            elif k == b"Y":
                ny = v
            elif k == b"Z":
                nz = v
            elif k == b"E":
                ne = v
        if in_layers and walls and ne > e and (nx != x or ny != y):
            segs.append((x, y, nx, ny, nz))
        x, y, z, e = nx, ny, nz, ne
    if len(segs) > limit:
        step = len(segs) / limit
        segs = [segs[int(i * step)] for i in range(limit)]
    return segs


def _png(width, height, rgba):
    def chunk(kind, data):
        c = struct.pack(">I", len(data)) + kind + data
        return c + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    stride = width * 4
    raw = b"".join(b"\x00" + bytes(rgba[i * stride:(i + 1) * stride]) for i in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


def render_png(segs, width, height, budget=250000):
    """One preview picture of `segs` (toolpath_lines), fitted into width x height."""
    img = bytearray(width * height * 4)
    if not segs:
        return _png(width, height, img)
    # Camera at the front right, above: across the screen runs x + y, and a point further back
    # (larger y - x) or higher (z) sits higher on the screen. v = screen y, growing downward.
    c, s = math.cos(math.radians(45)), 0.5 * math.sin(math.radians(45))
    proj = [((x1 + y1) * c, -(z + (y1 - x1) * s), (x2 + y2) * c, -(z + (y2 - x2) * s), z, y1 - x1)
            for x1, y1, x2, y2, z in segs]
    us = [p[0] for p in proj] + [p[2] for p in proj]
    vs = [p[1] for p in proj] + [p[3] for p in proj]
    zs = [p[4] for p in proj]
    u0, u1, v0, v1 = min(us), max(us), min(vs), max(vs)
    zmin, zmax = min(zs), max(zs)
    scale = 0.9 * min(width / max(u1 - u0, 1e-6), height / max(v1 - v0, 1e-6))
    ou = (width - (u1 - u0) * scale) / 2 - u0 * scale
    ov = (height - (v1 - v0) * scale) / 2 - v0 * scale
    total = sum(math.hypot(p[2] - p[0], p[3] - p[1]) for p in proj) * scale or 1.0
    density = min(1.0, budget / total)  # points per pixel of line
    # Back to front: further from the camera (larger y - x) first, then lower first.
    proj.sort(key=lambda p: (-p[5], p[4]))
    for u1_, v1_, u2_, v2_, z, _depth in proj:
        t = (z - zmin) / ((zmax - zmin) or 1.0)
        shade = (int(60 + 120 * t), int(140 + 80 * t), int(200 + 50 * t), 255)  # blue, lighter higher up
        a_u, a_v = u1_ * scale + ou, v1_ * scale + ov
        b_u, b_v = u2_ * scale + ou, v2_ * scale + ov
        n = max(1, int(math.hypot(b_u - a_u, b_v - a_v) * density))
        for k in range(n + 1):
            f = k / n
            px = int(a_u + (b_u - a_u) * f)
            py = int(a_v + (b_v - a_v) * f)
            if 0 <= px < width and 0 <= py < height:
                o = (py * width + px) * 4
                img[o:o + 4] = bytes(shade)
    return _png(width, height, img)


def pack(gcode, r, *, time_s, filament_mm, grams, bounds, material_path, models=1, intent="default"):
    """The .makerbot file (bytes) for CuraEngine G-code `gcode` (bytes) sliced with settings `r`."""
    du = _dulcificum()
    toolpath = du.gcode_2_miracle_jtp(gcode.decode("utf-8", errors="replace"), nb_extruders=1)
    meta = meta_json(r, time_s=time_s, filament_mm=filament_mm, grams=grams, bounds=bounds,
                     material_id=reference_material_id(material_path), models=models, intent=intent)
    segs = toolpath_lines(gcode)
    out = BytesIO()
    with ZipFile(out, "w", compression=ZIP_DEFLATED) as z:
        z.writestr("meta.json", json.dumps(meta, indent=4))
        z.writestr("print.jsontoolpath", toolpath)
        for prefix, w, h in PNG_SIZES:
            z.writestr(f"{prefix}_{w}x{h}.png", render_png(segs, w, h))
        z.writestr("slicemetadata.json", json.dumps(slice_metadata(r), separators=(", ", ": "), indent=4))
    return out.getvalue()
