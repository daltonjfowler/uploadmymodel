"""Check server.py's time budget without CuraEngine: every attempt of one slice shares
SLICE_BUDGET_S, so a slice can never hold the lock (and its place in the Worker's line) longer.
Run: python container/test_server.py  (from the repo root; no Docker needed)."""
import os
import subprocess
import sys
import types
import unittest

# Stand-ins for engine/resolve.py and engine/run.py, loaded before server.py imports them.
fake_resolve = types.ModuleType("resolve")
fake_resolve.resolve = lambda quality, gl_user=None, ex_user=None, material_id="polylite_pla": {}
fake_resolve.resolve_cura512 = lambda printer, profile, gl_user=None, ex_user=None: {}
fake_resolve.CURA512_PRINTERS = {
    "neptune3pro": {"profiles": {"neptune_minis": None, "neptune_everyday": None, "neptune_everyday_020": None, "neptune_parts": None}},
    "neptune4plus": {"profiles": {"n4plus_minis": None, "n4plus_detail": None, "n4plus_standard": None, "n4plus_terrain": None}},
    "replicatorplus": {"profiles": {"rep_detail": None, "rep_standard": None, "rep_quick": None}},
    "neptune2": {"profiles": {"n2_minis": None, "n2_detail": None, "n2_standard": None, "n2_terrain": None}},
    "davinci": {"profiles": {"dv_detail": None, "dv_standard": None, "dv_quick": None}},
}
fake_run = types.ModuleType("run")
fake_run.ENGINE = sys.executable  # server.py asks the engine for its version once; any program will do
sys.modules["resolve"] = fake_resolve
sys.modules["run"] = fake_run
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # noqa: E402

STL = b"\0" * 84


class FakeEngine:
    """Each run takes `seconds[i]` on a fake clock and exits with `exits[i]`."""

    def __init__(self, seconds, exits, timeout_on=None):
        self.now = 1000.0
        self.seconds, self.exits, self.timeout_on = seconds, exits, timeout_on
        self.timeouts = []
        server.clock = lambda: self.now
        fake_run.slice_file = self.slice_file

    def slice_file(self, r, model, out, overrides, workdir=None, timeout=None, engine=None):
        i = len(self.timeouts)
        self.timeouts.append(timeout)
        if self.timeout_on == i:
            raise subprocess.TimeoutExpired("CuraEngine", timeout)
        self.now += self.seconds[i]
        if self.exits[i] == 0:
            with open(out, "wb") as f:
                f.write(b";FLAVOR:Marlin\n")
        return {"exit": self.exits[i], "header": "", "grams": 1.0, "log": "crash"}


class Budget(unittest.TestCase):
    def test_first_try_gets_the_whole_budget(self):
        e = FakeEngine([15], [0])
        gcode, res, attempt = server.slice_plate(STL, "standard", {}, {})
        self.assertEqual((gcode, attempt), (b";FLAVOR:Marlin\n", 1))
        self.assertEqual(e.timeouts, [server.SLICE_BUDGET_S])

    def test_retries_share_what_is_left(self):
        B = server.SLICE_BUDGET_S
        e = FakeEngine([100, 20], [139, 0])
        _, _, attempt = server.slice_plate(STL, "standard", {}, {})
        self.assertEqual(attempt, 2)
        self.assertEqual(e.timeouts, [B, B - 100])

    def test_no_new_attempt_without_time_for_it(self):
        B = server.SLICE_BUDGET_S
        e = FakeEngine([100, B - 105, 1], [139, 139, 0])
        with self.assertRaises(server.Refused) as caught:
            server.slice_plate(STL, "standard", {}, {})
        self.assertEqual(caught.exception.status, 500)
        self.assertIn("took too long", str(caught.exception))
        self.assertEqual(e.timeouts, [B, B - 100])  # 5 s left: the third attempt never starts
        self.assertLessEqual(e.now - 1000.0, server.SLICE_BUDGET_S)

    def test_an_engine_that_runs_out_the_clock_is_stopped(self):
        e = FakeEngine([], [], timeout_on=0)
        with self.assertRaises(server.Refused) as caught:
            server.slice_plate(STL, "standard", {}, {})
        self.assertIn("took too long", str(caught.exception))
        self.assertEqual(e.timeouts, [server.SLICE_BUDGET_S])

    def test_every_attempt_failing_is_an_engine_failure(self):
        FakeEngine([10, 10, 10], [139, 139, 139])
        with self.assertRaises(server.Refused) as caught:
            server.slice_plate(STL, "standard", {}, {})
        self.assertIn("engine failed", str(caught.exception))

    def test_the_worker_line_lease_covers_one_slice(self):
        # src/line.js LEASE_MS must be SLICE_BUDGET_S + 30 s (upload and answer).
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "..", "src", "line.js"), encoding="utf-8") as f:
            line = f.read()
        self.assertIn(f"export const LEASE_MS = {(server.SLICE_BUDGET_S + 30) * 1000:_};", line)


class Admission(unittest.TestCase):
    """At most the running slice + MAX_WAITING may read their upload; more get 503 before reading."""

    def setUp(self):
        import http.client
        import json
        import threading
        from http.server import ThreadingHTTPServer
        self.http, self.json = http.client, json
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.real_centred = server.centred_stl

    def tearDown(self):
        server.centred_stl = self.real_centred
        self.httpd.shutdown()
        self.httpd.server_close()

    def post(self, body):
        c = self.http.HTTPConnection("127.0.0.1", self.httpd.server_address[1], timeout=10)
        c.request("POST", "/slice", body=body, headers={
            "content-type": "model/stl", "x-cura-settings": self.json.dumps(server.CLASS_DEFAULT_SETTINGS)})
        r = c.getresponse()
        out = (r.status, self.json.loads(r.read() or b"{}"))
        c.close()
        return out

    def test_warm_up_uses_the_class_default_quality(self):
        self.assertEqual(server.check_settings(self.json.dumps(server.CLASS_DEFAULT_SETTINGS))[0], "standard")

    def test_full_means_busy_without_reading_the_upload(self):
        server.centred_stl = lambda data, *bed: self.fail("the upload was read")
        for _ in range(1 + server.MAX_WAITING):
            self.assertTrue(server.admitted.acquire(blocking=False))
        try:
            self.assertEqual(self.post(b"\0" * (2 * 1024 * 1024)), (503, {"error": "slicer busy"}))
        finally:
            for _ in range(1 + server.MAX_WAITING):
                server.admitted.release()

    def test_the_place_is_taken_before_the_upload_is_read_and_always_given_back(self):
        seen = []

        def centred(data, *bed):
            # One place taken (this request) while the upload is turned into a model.
            seen.append(server.admitted._value)
            return self.real_centred(data, *bed)

        server.centred_stl = centred
        for _ in range(2 + server.MAX_WAITING):  # more than the places: each one was given back
            self.assertEqual(self.post(STL)[0], 400)  # an empty model, refused after admission
        self.assertEqual(seen, [server.MAX_WAITING] * (2 + server.MAX_WAITING))
        self.assertEqual(server.admitted._value, 1 + server.MAX_WAITING)


class NeptuneSettingsTest(unittest.TestCase):
    """The Elegoo Neptune 3 Pro (Dalton's home printer): its own profiles, PLA 1.75 only, no extras."""

    def settings(self, **change):
        import json
        s = dict(server.CLASS_DEFAULT_SETTINGS, printer="neptune3pro", quality_type="neptune_everyday")
        s.pop("material", None)
        s.update(change)
        return json.dumps({k: v for k, v in s.items() if v is not None})

    def test_a_neptune_profile_is_its_quality(self):
        quality, user = server.check_settings(self.settings())
        self.assertEqual((quality, user["__printer"], user["__material"]), ("neptune_everyday", "neptune3pro", "generic_pla_175"))
        self.assertEqual(server.printer_of(user)["bed"], (235.0, 235.0, 280.0))

    def test_workhorse_qualities_and_materials_are_refused_for_the_neptune(self):
        for bad in ({"quality_type": "standard"}, {"material": "polylite_pla"}, {"material": "polylite_petg"}):
            with self.assertRaises(server.Refused):
                server.check_settings(self.settings(**bad))

    def test_neptune_profiles_are_refused_for_the_workhorse(self):
        import json
        with self.assertRaises(server.Refused):
            server.check_settings(json.dumps(dict(server.CLASS_DEFAULT_SETTINGS, quality_type="neptune_parts")))

    def test_no_arm_extras_on_the_neptune(self):
        key = sorted(server.ARM_VALUES)[0]
        with self.assertRaises(server.Refused):
            server.check_settings(self.settings(**{key: server.ARM_VALUES[key][0]}))

    def test_unknown_printer_is_refused(self):
        with self.assertRaises(server.Refused):
            server.check_settings(self.settings(printer="ender3"))

    def test_old_worker_without_printer_means_workhorse(self):
        import json
        quality, user = server.check_settings(json.dumps(server.CLASS_DEFAULT_SETTINGS))
        self.assertEqual((quality, user["__printer"]), ("standard", "workhorse"))

    def test_the_build_volume_follows_the_printer(self):
        g = b"\n;LAYER:0\nG1 X240 Y10 Z0.3 E1\n;TIME_ELAPSED:1\n"
        self.assertIsNone(server.outside_build_volume(g))
        self.assertIn("X240", server.outside_build_volume(g, server.PRINTERS["neptune3pro"]["bed"]))
        self.assertIsNone(server.outside_build_volume(g, server.PRINTERS["neptune4plus"]["bed"]))


class Neptune4PlusSettingsTest(unittest.TestCase):
    """The Elegoo Neptune 4 Plus (a friend's printer): only its own profile, PLA 1.75 only, no extras."""

    def settings(self, **change):
        import json
        s = dict(server.CLASS_DEFAULT_SETTINGS, printer="neptune4plus", quality_type="n4plus_minis")
        s.pop("material", None)
        s.update(change)
        return json.dumps({k: v for k, v in s.items() if v is not None})

    def test_its_profile_and_bed(self):
        quality, user = server.check_settings(self.settings())
        self.assertEqual((quality, user["__printer"], user["__material"]), ("n4plus_minis", "neptune4plus", "generic_pla_175"))
        self.assertEqual(server.printer_of(user)["bed"], (330.0, 330.0, 387.0))
        self.assertTrue(server.printer_of(user)["engine"])

    def test_other_printers_profiles_are_refused(self):
        import json
        for bad in ({"quality_type": "neptune_everyday"}, {"quality_type": "standard"}, {"material": "polylite_pla"}):
            with self.assertRaises(server.Refused):
                server.check_settings(self.settings(**bad))
        with self.assertRaises(server.Refused):  # and its profile is not the 3 Pro's
            server.check_settings(json.dumps(dict(server.CLASS_DEFAULT_SETTINGS, printer="neptune3pro", quality_type="n4plus_minis")))

    def test_no_arm_extras(self):
        key = sorted(server.ARM_VALUES)[0]
        with self.assertRaises(server.Refused):
            server.check_settings(self.settings(**{key: server.ARM_VALUES[key][0]}))


class Neptune2SettingsTest(unittest.TestCase):
    """The Elegoo Neptune 2 (a friend's): its own profiles, PLA 1.75 only, its real 220 x 220 x 250."""

    def settings(self, **change):
        import json
        s = dict(server.CLASS_DEFAULT_SETTINGS, printer="neptune2", quality_type="n2_standard")
        s.pop("material", None)
        s.update(change)
        return json.dumps({k: v for k, v in s.items() if v is not None})

    def test_its_profiles_and_bed(self):
        for q in ("n2_minis", "n2_detail", "n2_standard", "n2_terrain"):
            quality, user = server.check_settings(self.settings(quality_type=q))
            self.assertEqual((quality, user["__printer"], user["__material"]), (q, "neptune2", "generic_pla_175"))
        self.assertEqual(server.printer_of(user)["bed"], (220.0, 220.0, 250.0))
        self.assertTrue(server.printer_of(user)["engine"])

    def test_other_printers_profiles_are_refused(self):
        for bad in ({"quality_type": "n4plus_minis"}, {"quality_type": "standard"}, {"material": "polylite_pla"}):
            with self.assertRaises(server.Refused):
                server.check_settings(self.settings(**bad))

    def test_past_its_reach_is_refused(self):
        g = b"\n;LAYER:0\nG1 X225 Y10 Z0.3 E1\n;TIME_ELAPSED:1\n"
        self.assertIn("X225", server.outside_build_volume(g, server.PRINTERS["neptune2"]["bed"]))
        self.assertIsNone(server.outside_build_volume(g, server.PRINTERS["neptune3pro"]["bed"]))


class DaVinciTest(unittest.TestCase):
    """Evan's XYZ da Vinci 2.0A Duo: its own profiles, PLA 1.75, 150 x 150 x 150, and G-code the XYZ
    firmware takes (xyz.py): XYZ's header first, no G0."""

    def settings(self, **change):
        import json
        s = dict(server.CLASS_DEFAULT_SETTINGS, printer="davinci", quality_type="dv_standard")
        s.pop("material", None)
        s.update(change)
        return json.dumps({k: v for k, v in s.items() if v is not None})

    def test_its_profiles_and_bed(self):
        for q in ("dv_detail", "dv_standard", "dv_quick"):
            quality, user = server.check_settings(self.settings(quality_type=q))
            self.assertEqual((quality, user["__printer"], user["__material"]), (q, "davinci", "generic_pla_175"))
        self.assertEqual(server.printer_of(user)["bed"], (150.0, 150.0, 150.0))
        self.assertTrue(server.printer_of(user)["xyz"])

    def test_other_printers_profiles_are_refused(self):
        for bad in ({"quality_type": "n2_standard"}, {"quality_type": "standard"}, {"material": "polylite_pla"}):
            with self.assertRaises(server.Refused):
                server.check_settings(self.settings(**bad))

    def test_past_its_reach_is_refused(self):
        g = b"\n;LAYER:0\nG1 X155 Y10 Z0.3 E1\n;TIME_ELAPSED:1\n"
        self.assertIn("X155", server.outside_build_volume(g, server.PRINTERS["davinci"]["bed"]))

    def test_xyz_header_first_and_no_g0(self):
        import xyz
        g = (b";FLAVOR:Marlin\n;TIME:3723\n;Filament used: 1.5m\n;machine = old\n"
             b"G21 ;millimetres\nG0 F6000 X10 Y10\nG1 X20 Y10 E1\nG0 X30\nG00 X1\n;G0 in a comment\nM84")
        out = xyz.prepare(g, 3723, 1234, 17, 1500.0).decode()
        lines = out.split("\n")
        self.assertEqual(lines[:7], ["; filename = temp.3w", "; print_time = 3723", "; machine = daVinciF20",
                                     "; facets = 1234", "; total_layers = 17", "; version = 18020109",
                                     "; total_filament = 1500.00"])
        self.assertNotIn(";machine = old", out)  # the old header's own copy goes
        self.assertIn(";FLAVOR:Marlin", out)
        self.assertIn("G1 F6000 X10 Y10", lines)
        self.assertIn("G1 X30", lines)
        self.assertFalse([x for x in lines if x.startswith("G0 ")])
        self.assertIn("G00 X1", lines)  # not a G0 the engine writes; left alone
        self.assertTrue(out.endswith("M84"))


class ReplicatorPlusTest(unittest.TestCase):
    """The school's MakerBot Replicator+: its own profiles and material, 0,0 in the middle of the bed,
    and a .makerbot file (makerbot.py) instead of G-code."""

    def settings(self, **change):
        import json
        s = dict(server.CLASS_DEFAULT_SETTINGS, printer="replicatorplus", quality_type="rep_standard", material="ultimaker_pla_175")
        s.update(change)
        return json.dumps({k: v for k, v in s.items() if v is not None})

    def test_its_profile_material_and_bed(self):
        quality, user = server.check_settings(self.settings())
        self.assertEqual((quality, user["__printer"], user["__material"]), ("rep_standard", "replicatorplus", "ultimaker_pla_175"))
        p = server.printer_of(user)
        self.assertEqual(p["bed"], (295.0, 195.0, 165.0))
        self.assertTrue(p["engine"] and p["centre_zero"] and p["makerbot"])

    def test_other_printers_profiles_and_materials_are_refused(self):
        for bad in ({"quality_type": "neptune_everyday"}, {"quality_type": "standard"}, {"material": "generic_pla_175"},
                    {"material": "polylite_pla"}):
            with self.assertRaises(server.Refused):
                server.check_settings(self.settings(**bad))

    def test_its_build_volume_is_centred(self):
        bed = server.PRINTERS["replicatorplus"]["bed"]
        inside = b"\n;LAYER:0\nG1 X-140 Y-90 Z0.3 E1\nG1 X140 Y90 Z160 E2\n;TIME_ELAPSED:1\n"
        self.assertIsNone(server.outside_build_volume(inside, bed, centre_zero=True))
        for bad in (b"X-150 Y0", b"X150 Y0", b"X0 Y-100", b"X0 Y100"):
            g = b"\n;LAYER:0\nG1 " + bad + b" Z0.3 E1\n;TIME_ELAPSED:1\n"
            self.assertIsNotNone(server.outside_build_volume(g, bed, centre_zero=True), bad)
        # Not centred (every other printer): negative is outside.
        self.assertIsNotNone(server.outside_build_volume(inside, bed))


class MakerbotFileTest(unittest.TestCase):
    """makerbot.py without pyDulcificum (only in the slicer image): meta.json, the box, the pictures."""

    def setUp(self):
        import makerbot
        self.mb = makerbot
        self._du = makerbot._dulcificum
        makerbot._dulcificum = lambda: types.SimpleNamespace(__version__="5.10.0")

    def tearDown(self):
        self.mb._dulcificum = self._du

    def stl(self, corners):
        import struct
        out = bytearray(84 + 50 * len(corners))
        struct.pack_into("<I", out, 80, len(corners))
        for i, tri in enumerate(corners):
            struct.pack_into("<12fH", out, 84 + i * 50, 0, 0, 1, *[c for v in tri for c in v], 0)
        return bytes(out)

    def resolved(self):
        return {"global": {"machine_width": "295", "machine_depth": "195", "material_bed_temperature": "60",
                           "build_volume_temperature": "28"},
                "extruder0": {"default_material_print_temperature": "215"}}

    def test_the_box_of_the_model(self):
        stl = self.stl([[(-10, -5, 0), (20, 5, 0), (0, 0, 30)]])
        self.assertEqual(self.mb.stl_bounds(stl), (-10, 20, -5, 5, 0, 30))

    def test_meta_json_is_what_cura_writes_for_the_replicator_plus(self):
        m = self.mb.meta_json(self.resolved(), time_s=5496, filament_mm=8060.13, grams=24.04,
                              bounds=(-10, 20, -5, 7, 0, 30), material_id="pla")
        self.assertEqual((m["bot_type"], m["tool_type"], m["tool_types"], m["material"], m["version"]),
                         ("replicator_b", "mk13", ["mk13"], "pla", "3.0.0"))
        self.assertEqual((m["extruder_temperature"], m["platform_temperature"], m["build_plane_temperature"]), (215, 60, 28))
        self.assertEqual((m["duration_s"], m["commanded_duration_s"], m["extrusion_distance_mm"]), (5496, 5496, 8060.13))
        # Cura's scene has the front at +z: the printer's y comes out flipped.
        self.assertEqual(m["bounding_box"], {"x_min": -10, "x_max": 20, "y_min": -7, "y_max": 5, "z_min": 0, "z_max": 30})
        self.assertEqual(m["preferences"]["instance0"], {"machineBounds": [147.5, 97.5, -147.5, -97.5], "printMode": "default"})
        self.assertEqual(m["miracle_config"]["pyDulcificum_version"], "5.10.0")

    def test_preview_pictures_are_pngs_of_the_walls(self):
        g = (b";LAYER:-1\n;TYPE:SUPPORT\nG1 X0 Y0 Z0.3 E1\nG1 X50 Y0 E2\n"  # raft: left out
             b";LAYER:0\n;TYPE:WALL-OUTER\nG0 X0 Y0 Z0.5\nG1 X10 Y0 E3\nG1 X10 Y10 E4\n;TYPE:FILL\nG1 X0 Y0 E5\n"
             b"G10\nG1 X5 Y5 E6\n")
        self.assertEqual(self.mb.toolpath_lines(g), [(0.0, 0.0, 10.0, 0.0, 0.5), (10.0, 0.0, 10.0, 10.0, 0.5)])
        png = self.mb.render_png(self.mb.toolpath_lines(g), 140, 106)
        self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(png[16:24], (140).to_bytes(4, "big") + (106).to_bytes(4, "big"))


if __name__ == "__main__":
    unittest.main()
