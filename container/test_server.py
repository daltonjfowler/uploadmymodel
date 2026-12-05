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


if __name__ == "__main__":
    unittest.main()
