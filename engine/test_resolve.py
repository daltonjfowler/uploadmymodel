"""Check: resolve.resolve('high_detail') (imported, as the slicer service uses it) gives exactly
reference/resolved_hd_4132.json, and resolve.resolve_neptune(<each profile>) gives
reference/resolved_<profile>_512.json. Run: python engine/test_resolve.py  (needs the Cura LE resources:
the home PC install, or the container's /opt/cura/resources)."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import resolve  # noqa: E402



def check(name, got, ref):
    want = json.load(open(os.path.join(HERE, "reference", ref)))
    bad = [(s, k) for s in ("global", "extruder0") for k in set(got[s]) | set(want[s]) if got[s].get(k) != want[s].get(k)]
    if got["material"] != want["material"]:
        bad.append(("material", "*"))
    print(f"{name}: {len(got['global'])} global, {len(got['extruder0'])} extruder values; {len(bad)} differ from {ref}")
    for s, k in bad[:20]:
        print(f"  {s}.{k}: got {got[s].get(k)!r} want {want[s].get(k)!r}" if k != "*" else "  material differs")
    return not bad


ok = check("workhorse high_detail", resolve.resolve("high_detail"), "resolved_hd_4132.json")
# Elegoo Neptune 3 Pro (Cura 5.12 files in res512/, Dalton's profiles in profiles/neptune/). These
# need no installed Cura. neptune_everyday was checked against Dalton's own Cura 5.12 G-code of the
# same model (res512/SOURCE.md).
for profile in resolve.NEPTUNE_PROFILES:
    ok = check(profile, resolve.resolve_neptune(profile), f"resolved_{profile}_512.json") and ok
# Elegoo Neptune 4 Plus (a friend's printer): his miniature profile in profiles/neptune4plus/, checked
# against his own Cura 5.10.2 G-code (speeds per line type, temperatures, fan, retraction, start/end).
for profile in resolve.N4PLUS_PROFILES:
    ok = check(profile, resolve.resolve_cura512("neptune4plus", profile), f"resolved_{profile}_512.json") and ok
# MakerBot Replicator+ (the school's): UltiMaker's own Cura 5.12 files for it (res512) and our three
# profiles in profiles/replicatorplus/.
for profile in resolve.REPPLUS_PROFILES:
    ok = check(profile, resolve.resolve_cura512("replicatorplus", profile), f"resolved_{profile}_512.json") and ok
# Elegoo Neptune 2 (Matt's): Cura 5.12's files for it, Elegoo's quality files, the printer's real
# 220 x 220 x 250 size, and our four profiles in profiles/neptune2/.
for profile in resolve.N2_PROFILES:
    ok = check(profile, resolve.resolve_cura512("neptune2", profile), f"resolved_{profile}_512.json") and ok
# XYZ da Vinci 2.0A Duo (Evan's): Cura 5.12's Custom FFF printer with the da Vinci's machine settings,
# Cura's generic quality files, and our three profiles in profiles/davinci/.
for profile in resolve.DV_PROFILES:
    ok = check(profile, resolve.resolve_cura512("davinci", profile), f"resolved_{profile}_512.json") and ok
sys.exit(0 if ok else 1)
