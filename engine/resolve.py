"""Spike: resolve Cura LE setting formulas outside Cura, the way Uranium's container stacks do.

Stack (top first):  user > quality_changes > intent > quality > material > variant > definition_changes > definition
Extruder stack falls through to the global stack. Formulas are evaluated with the stack the lookup
started on as the context (Uranium's PropertyEvaluationContext.rootStack()).

Single extruder only. Writes flat JSON files of resolved values for CuraEngine.
Usage: python resolve.py <quality: high_detail|standard|high_speed> <out_prefix> [key=value ...global] [--e key=value ...extruder]
"""
import ast, builtins, configparser, json, math, os, sys, xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
# CURA_RESOURCES: an installed Cura LE resources folder, for any file not in the overlay.
INSTALL = os.environ.get("CURA_RESOURCES", r"C:\Program Files\CuraLE 4.13\resources")
# RES_OVERLAY: files there win over the installed ones. Default: res4132/ next to this script (the
# school version's files from LulzBot's GitLab, see res4132/SOURCE.md). RES_OVERLAY= (empty) turns it off.
OVERLAY = os.environ.get("RES_OVERLAY", os.path.join(HERE, "res4132")) or None
RES = INSTALL


def res_path(*parts):
    if OVERLAY and os.path.exists(os.path.join(OVERLAY, *parts)):
        return os.path.join(OVERLAY, *parts)
    return os.path.join(INSTALL, *parts)


MACHINE = "taz_workhorse_se"
# The filaments the class may use (shared/settings.js MATERIALS): LulzBot's own 2.85 mm material
# file and its Workhorse SE quality files for each. The id is what the Worker sends.
MATERIALS = {
    "polylite_pla": ("PolyLite_PLA_(Polymaker).xml.fdm_material", "PolyLite_PLA_(Polymaker)"),
    "polylite_petg": ("PolyLite_PETg_(Polymaker).xml.fdm_material", "PolyLite_PETg_(Polymaker)"),
    "polyflex_tpu95": ("PolyFlex_TPU95_(Polymaker).xml.fdm_material", "PolyFlex_(Polymaker)"),
}
MATERIAL_FILE, MATERIAL_ID = MATERIALS["polylite_pla"]


def find_def(def_id):
    if OVERLAY:
        for sub in ("definitions", "extruders"):
            for root, _dirs, files in os.walk(os.path.join(OVERLAY, sub)):
                if def_id + ".def.json" in files:
                    return os.path.join(root, def_id + ".def.json")
    for root, _dirs, files in os.walk(os.path.join(RES, "definitions")):
        if def_id + ".def.json" in files:
            return os.path.join(root, def_id + ".def.json")
    for root, _dirs, files in os.walk(os.path.join(RES, "extruders")):
        if def_id + ".def.json" in files:
            return os.path.join(root, def_id + ".def.json")
    raise FileNotFoundError(def_id)


def load_definition(def_id, finder=None):
    """Merge a definition chain into {key: {property: value}} plus metadata."""
    finder = finder or find_def
    chain = []
    cur = def_id
    while cur:
        with open(finder(cur), encoding="utf-8") as fh:
            d = json.load(fh)
        chain.append(d)
        cur = d.get("inherits")
    chain.reverse()  # base first
    props, meta = {}, {}

    def walk(tree):
        for key, p in tree.items():
            entry = props.setdefault(key, {})
            entry.update({k: v for k, v in p.items() if k != "children"})
            if "children" in p:
                walk(p["children"])

    for d in chain:
        meta.update(d.get("metadata", {}))
        walk(d.get("settings", {}))
        for key, p in d.get("overrides", {}).items():
            entry = props.setdefault(key, {})
            entry.update(p)
            if "default_value_from_file" in p:  # LulzBot extension: G-code from resources/gcodes
                path = res_path("gcodes", p["default_value_from_file"] + ".gcode")
                with open(path, encoding="utf-8") as fh:
                    entry["default_value"] = fh.read()
                entry.pop("value", None)
    return props, meta


class Formula:
    def __init__(self, src):
        self.src = src
        self.tree = ast.parse(src, mode="eval")
        self.code = compile(self.tree, src, "eval")
        self.names = {n.id for n in ast.walk(self.tree) if isinstance(n, ast.Name)}

    def __repr__(self):
        return f"={self.src}"


def parse_literal(raw, typ):
    if isinstance(raw, str) and raw.startswith("="):
        return Formula(raw[1:])
    if typ in ("float", "int", "extruder", "optional_extruder"):
        # Uranium keeps "65" as the int 65 and "0.18" as a float, so str() gives "65", not "65.0".
        try:
            return int(raw)
        except ValueError:
            return float(raw)
    if typ == "bool":
        return raw in ("True", "true", True)
    return raw


def read_cfg(path):
    cp = configparser.ConfigParser(interpolation=None)
    cp.optionxform = str
    cp.read(path, encoding="utf-8")
    return dict(cp["values"]) if cp.has_section("values") else {}


def read_material(path, machine):
    ns = {"m": "http://www.ultimaker.com/material"}
    root = ET.parse(path).getroot()
    mapping = {
        "print temperature": "default_material_print_temperature",
        "heated bed temperature": "default_material_bed_temperature",
        "standby temperature": "material_standby_temperature",
        "part removal temperature": "material_part_removal_temperature",
        "probe temperature": "material_probe_temperature",
        "wipe temperature": "material_wipe_temperature",
        "soften temperature": "material_soften_temperature",
        "print cooling": "cool_fan_speed",
        "retraction amount": "retraction_amount",
        "retraction speed": "retraction_speed",
    }
    out = {"material_diameter": root.find("m:properties/m:diameter", ns).text}
    settings = root.find("m:settings", ns)
    for s in settings.findall("m:setting", ns):
        if s.get("key") in mapping:
            out[mapping[s.get("key")]] = s.text
    for mach in settings.findall("m:machine", ns):
        ids = [mi.get("product") for mi in mach.findall("m:machine_identifier", ns)]
        if machine in ids:
            for s in mach.findall("m:setting", ns):
                if s.get("key") in mapping:
                    out[mapping[s.get("key")]] = s.text
    meta = {
        "brand": root.find("m:metadata/m:name/m:brand", ns).text,
        "material": root.find("m:metadata/m:name/m:material", ns).text,
        "name": root.find("m:metadata/m:name/m:label", ns).text,
        "GUID": root.find("m:metadata/m:GUID", ns).text,
        "purge_pattern": getattr(root.find("m:metadata/m:purge_pattern", ns), "text", "0"),
        "density": float(root.find("m:properties/m:density", ns).text),
    }
    return out, meta


class Stack:
    def __init__(self, name, containers, props, next_stack=None):
        self.name = name
        self.containers = containers  # list of dicts, top first
        self.props = props            # this stack's definition properties
        self.next = next_stack
        self.cache = {}
        self.resolving = set()

    def prop(self, key, p):
        if key in self.props and p in self.props[key]:
            return self.props[key][p]
        if self.next:
            return self.next.prop(key, p)
        return None

    def typ(self, key):
        return self.prop(key, "type")

    def value(self, key, root=None):
        root = root or self
        if root is self and key in self.cache:
            return self.cache[key]
        v = self._value(key, root)
        if root is self:
            self.cache[key] = v
        return v

    def _value(self, key, root):
        is_extruder = self.next is not None
        if is_extruder and self.prop(key, "settable_per_extruder") is False:
            return self.next.value(key)  # global-only setting: ask the global stack
        if not is_extruder:
            res = self.prop(key, "resolve")
            has_instance = any(key in c for c in self.containers)
            if res is not None and not has_instance and key not in self.resolving:
                self.resolving.add(key)
                try:
                    r = self.evaluate(res, root) if isinstance(res, str) else res
                finally:
                    self.resolving.discard(key)
                if r is not None:
                    return r
        for c in self.containers:
            if key in c:
                v = c[key]
                return self.evaluate(v.src, root) if isinstance(v, Formula) else v
        if key in self.props:
            p = self.props[key]
            if "value" in p:
                v = p["value"]
                return self.evaluate(v, root) if isinstance(v, str) else v
            if "default_value" in p:
                return p["default_value"]
        if self.next:
            return self.next._value(key, root)
        return None

    def raw(self, key, root=None):
        """ContainerStack.getRawProperty: no per-extruder redirect, no resolve (used by extruderValue(s))."""
        root = root or self
        for c in self.containers:
            if key in c:
                v = c[key]
                return self.evaluate(v.src, root) if isinstance(v, Formula) else v
        if key in self.props:
            p = self.props[key]
            if "value" in p:
                v = p["value"]
                return self.evaluate(v, root) if isinstance(v, str) else v
            if "default_value" in p:
                return p["default_value"]
        return self.next.raw(key, root) if self.next else None

    def evaluate(self, src, root):
        f = FORMULAS.get(src)
        if f is None:
            f = FORMULAS[src] = Formula(src)
        g = dict(FUNCS)
        for n in f.names:
            # builtins module, not __builtins__: that is a dict when this file is imported, and
            # dir() of a dict would let settings shadow min(), max(), round()...
            if n in g or hasattr(builtins, n):
                continue
            g[n] = root.value(n)
        try:
            return eval(f.code, g)
        except Exception as e:  # Uranium logs and returns None on errors
            print(f"  formula error in {src!r}: {e}", file=sys.stderr)
            return None


FORMULAS = {}
FUNCS = {"math": math}


def keys_of(props):
    return [k for k, p in props.items() if p.get("type") not in (None, "category")]


def resolve(quality="high_detail", gl_user=None, ex_user=None, material_id="polylite_pla"):
    """Every final setting value for one slice, as {"global", "extruder0", "material"}. gl_user and
    ex_user are the user layer (student choices), as strings like Cura stores them."""
    gl_user, ex_user = dict(gl_user or {}), dict(ex_user or {})
    gprops, gmeta = load_definition(MACHINE)
    ext_id = gmeta["machine_extruder_trains"]["0"]
    eprops, _ = load_definition(ext_id)

    qdir = None
    qname = {"high_detail": "High_detail", "standard": "Standard", "high_speed": "High_speed"}[quality]
    g_quality = read_cfg(res_path("quality", "taz_workhorse", "se", f"workhorse_se_global_{quality}.inst.cfg"))
    mat_file, mat_id = MATERIALS[material_id]
    e_quality = read_cfg(res_path("quality", "taz_workhorse", "se", f"{mat_id}_{qname}_workhorse_se.inst.cfg"))
    material, mat_meta = read_material(res_path("materials", mat_file), MACHINE)

    def typed(d, props_a, props_b=None):
        out = {}
        for k, v in d.items():
            t = (props_a.get(k) or (props_b or {}).get(k) or {}).get("type")
            out[k] = parse_literal(v, t)
        return out

    # The class profile current_lulzbot_9_18 (quality_changes), from the school G-code footer.
    g_qc = {"support_enable": "True", "support_structure": "tree", "support_type": "buildplate"}
    e_qc = {"infill_sparse_density": "20"}

    gstack = Stack("global", [typed(gl_user, gprops), typed(g_qc, gprops), {}, typed(g_quality, gprops), {}, {}, {}], gprops)
    estack = Stack("extruder0", [typed(ex_user, eprops, gprops), typed(e_qc, eprops, gprops), {},
                                 typed(e_quality, eprops, gprops), typed(material, eprops, gprops), {}, {}],
                   eprops, next_stack=gstack)
    # Uranium adds extruder_nr etc. via the extruder definition; machine_extruder_count from machine def.

    FUNCS.update({
        "extruderValue": lambda nr, key: estack.raw(key),
        "extruderValues": lambda key: [estack.raw(key)],
        "resolveOrValue": lambda key: gstack.value(key),
        "defaultExtruderPosition": lambda: "0",
        "anyExtruderWithMaterial": lambda key: 0,
        "anyExtruderNrWithOrDefault": lambda key: 0,
        "valueFromContainer": lambda i: None,
        "extruderValueFromContainer": lambda nr, key, i: None,
    })

    def to_engine(v):
        if isinstance(v, bool):
            return "True" if v else "False"
        if isinstance(v, (list, dict)):
            return str(v)
        return str(v) if v is not None else "None"

    all_keys = keys_of(gprops)
    g_values = {k: to_engine(gstack.value(k)) for k in all_keys}
    e_keys = [k for k in set(keys_of(gprops)) | set(keys_of(eprops))
              if (eprops.get(k, {}).get("settable_per_extruder", True) is not False
                  and gprops.get(k, {}).get("settable_per_extruder", True) is not False)]
    e_values = {k: to_engine(estack.value(k)) for k in sorted(e_keys)}
    e_values["material_guid"] = mat_meta["GUID"]

    return {"global": g_values, "extruder0": e_values, "material": mat_meta}


# ---- Elegoo Neptune 3 Pro: Cura 5.12 ------------------------------------------------------------
# Dalton's home printer (2026-11-28). Sliced by CuraEngine 5.12 with UltiMaker Cura 5.12.0's own
# files (res512/, see SOURCE.md there) and Dalton's own Cura profiles (profiles/neptune/, copied from
# his Cura 5.12 settings folder). Same stack as Cura 5.12: user > quality_changes > intent (empty) >
# quality > material > variant > definition_changes > definition. Everything is in the repo: no
# installed Cura is read.
RES512 = os.path.join(HERE, "res512")
NEPTUNE_PROFILES_DIR = os.environ.get("NEPTUNE_PROFILES", os.path.join(HERE, "..", "profiles", "neptune"))
NEPTUNE_MACHINE = "elegoo_neptune_3pro"
# Profile id (what the Worker sends) -> (Dalton's quality_changes name, Cura quality_type file layer
# or None, user-layer values). qq_fowler is "not_supported" in his Cura: no quality layer at all
# (checked against his Makeup Organizer G-code: first layer 0.3 mm = fdmprinter's default, not a
# quality file's). Dalton runs qq_fowler at 0.15 or 0.2 (2026-11-28): with no quality layer, Cura's
# 0.2 is the same profile with layer_height = 0.2 in the user layer, which is what the 0.20 entry is.
# Minis (Dalton 2026-12-05): tree trunks broke loose mid-print and branches printed on air, so two
# walls round each hollow branch (stiffer) and Z hop (the nozzle lifts 0.2 mm off tall trunks on
# travel). Same as the 4 Plus Minis. His profile file and the class choices stay as they are.
NEPTUNE_PROFILES = {
    "neptune_minis": ("fowler_minis_v1", "0.10", {"support_wall_count": "2", "retraction_hop_enabled": "True"}),
    "neptune_everyday": ("qq_fowler", None, {}),
    "neptune_everyday_020": ("qq_fowler", None, {"layer_height": "0.2"}),
    "neptune_parts": ("fowler_parts_v1", "0.15", {}),
}
# Elegoo Neptune 4 Plus (Dalton's friend's printer, 2026-12-04; he prints Warhammer 40k minis and
# terrain): Cura 5.12's elegoo_neptune_4plus with two profiles written for it (profiles/neptune4plus/
# umm_n4plus_*). The friend's own profile (Neptune4Plus_PLA_Miniature_0.08_*, read from his G-code)
# stays there as the record the machine side was checked against; Dalton asked for better settings
# ("he constantly breaks his printer"): its 1.2 mm tree branches were the likely cause. No quality
# layer ("not_supported"), so every value is the definition's or the profile's.
N4PLUS_PROFILES_DIR = os.environ.get("N4PLUS_PROFILES", os.path.join(HERE, "..", "profiles", "neptune4plus"))
N4PLUS_PROFILES = {
    "n4plus_minis": ("umm_n4plus_minis", None, {}),
    "n4plus_detail": ("umm_n4plus_detail", None, {}),
    "n4plus_standard": ("umm_n4plus_standard", None, {}),
    "n4plus_terrain": ("umm_n4plus_terrain", None, {}),
}
# MakerBot Replicator+ (Dalton 2026-12-05: the school's, "printer is not good, maybe we can make it
# better"). Cura 5.12 supports it itself (ultimaker_replicator_plus, Smart Extruder+, UltiMaker PLA
# 1.75), so the stack is exactly Cura's: its one quality layer is "draft" (Fast, 0.2 mm) with UltiMaker's
# files in res512/quality/ultimaker_replicator_plus, and our three profiles (profiles/replicatorplus/
# umm_rep_*) sit on it as quality_changes do. The printer takes .makerbot files, not G-code
# (container/makerbot.py packs them like Cura's MakerbotWriter).
REPPLUS_PROFILES_DIR = os.environ.get("REPPLUS_PROFILES", os.path.join(HERE, "..", "profiles", "replicatorplus"))
REPPLUS_PROFILES = {
    "rep_detail": ("umm_rep_detail", "draft", {}),
    "rep_standard": ("umm_rep_standard", "draft", {}),
    "rep_quick": ("umm_rep_quick", "draft", {}),
}
# Elegoo Neptune 2 (Matt's, the 4 Plus owner, 2026-12-05; a used, discontinued printer): Cura 5.12's
# elegoo_neptune_2 with Elegoo's quality files for it (res512/quality/elegoo_neptune_2: global only, as
# global_quality = True) under the same four modes as his 4 Plus (Dalton: "do the same 4 settings"),
# written for the Neptune 2's slower Bowden hardware (profiles/neptune2/umm_n2_*). Built blind.
N2_PROFILES_DIR = os.environ.get("N2_PROFILES", os.path.join(HERE, "..", "profiles", "neptune2"))
N2_PROFILES = {
    "n2_minis": ("umm_n2_minis", "fine", {}),
    "n2_detail": ("umm_n2_detail", "fine", {}),
    "n2_standard": ("umm_n2_standard", "normal", {}),
    "n2_terrain": ("umm_n2_terrain", "normal", {}),
}
# XYZprinting da Vinci 2.0A Duo (Evan's, physics, 2026-12-06, built as a 1.0A until Dalton read the label
# 2026-12-07; one nozzle used, Cura never selects T1; Dalton: "build it blind", tested on the real
# printer later). XYZprinting left desktop printing in 2023 and Cura has no da Vinci, so it is set up
# the way people ran it in Cura themselves: Cura 5.12's own "Custom FFF printer" (custom.def.json,
# unchanged) plus what its Machine Settings box would save (DAVINCI_MACHINE below), on Cura's generic
# quality files (res512/quality/fdmprinter), with three profiles written for this site
# (profiles/davinci/umm_dv_*). The XYZ firmware wants its own header and no G0 (container/xyz.py).
DV_PROFILES_DIR = os.environ.get("DV_PROFILES", os.path.join(HERE, "..", "profiles", "davinci"))
DV_PROFILES = {
    "dv_detail": ("umm_dv_detail", "fast", {}),
    "dv_standard": ("umm_dv_standard", "draft", {}),
    "dv_quick": ("umm_dv_quick", "draft", {}),
}
# The start is the one Rick Carlino printed with on a da Vinci 1.0 (rickcarlino.com, 2021: Cura,
# Marlin flavour, 0,0 at the front left): two purge lines at the left edge, moved from Y80-180 to
# Y40-140 (same length, same E) to stay on the 2.0A Duo's 150 mm plate.
# No heat lines, like his file: the first real print (2026-12-07, Evan's 2.0A Duo) homed slowly,
# heated BOTH nozzles (XYZ's firmware does that itself from the cartridge chips) and then sat 8 min
# on our M140/M104/M190/M109 until it was switched off. The firmware heats to the cartridge's
# temperature before it runs a file anyway (it overrides the file's numbers, Simplify3D forum).
# No G28: the printer homes and levels itself before it runs a file, and neither his file nor the
# 2014 da Vinci samples home. The end turns the heaters off; the printer parks itself.
DAVINCI_START = """G21 ;millimetres
G90 ;absolute moves
M82 ;absolute extrusion
M107
G92 E0
G1 F1800 E-1
G92 E0
G1 Z0.35 F5400
G1 X3 Y140
G1 F1800 E1
G1 X3 Y40 F270 E10.2491
G1 X5 Y40 E10.43408
G1 X5 Y140 E19.68317
G1 X3.095 Y140 E19.85934
G1 F1800 E18.85934
G92 E0"""
DAVINCI_END = """G92 E0
G1 F1800 E-2 ;pull the filament back a little
M107
M104 S0
M140 S0
M84"""
DAVINCI_MACHINE = {
    "machine_name": "XYZ da Vinci 2.0A Duo", "machine_width": "150", "machine_depth": "150", "machine_height": "150",
    "machine_heated_bed": "True", "machine_center_is_zero": "False", "machine_gcode_flavor": "RepRap (Marlin/Sprinter)",
    "material_diameter": "1.75",  # the box's "Compatible material diameter"
    # With no heat lines in the start, CuraEngine would put its own M140/M104/M190/M109 in front
    # (Cura's "Include ... Temperature" boxes); off, so the file has no wait for the firmware to sit on.
    "material_bed_temp_prepend": "False", "material_print_temp_prepend": "False",
    "machine_start_gcode": DAVINCI_START, "machine_end_gcode": DAVINCI_END,
}
# The printers CuraEngine 5.12 slices (shared/settings.js PRINTERS with engine 'cura512'): Cura
# machine id, its nozzle variant file (None: Cura's custom printer has none), the profile folder and
# the profiles (id -> as above).
# Optional: "material" (file in res512/materials, default Generic PLA 1.75), "material_product" (the
# machine name the material file's <machine_identifier product=...> uses for this printer) and
# "quality_files" (quality type -> global and extruder quality file in res512/quality; without it the
# quality layer is Elegoo's elegoo_layer_<layer> files, as for the Neptune 3 Pro; an extruder file of
# None means the printer has global quality files only) and "definition_changes" (what Cura's Machine
# Settings box would save for it).
CURA512_PRINTERS = {
    "neptune3pro": {"machine": NEPTUNE_MACHINE, "variant": "elegoo_neptune_3pro_0.40.inst.cfg",
                    "profiles_dir": NEPTUNE_PROFILES_DIR, "profiles": NEPTUNE_PROFILES},
    "neptune4plus": {"machine": "elegoo_neptune_4plus", "variant": "elegoo_neptune_4plus_0.40.inst.cfg",
                     "profiles_dir": N4PLUS_PROFILES_DIR, "profiles": N4PLUS_PROFILES},
    # Cura's file says 235 x 235 x 260; Elegoo and every review give 220 x 220 x 250 for the Neptune 2
    # (the plate is bigger than the reach), so the printer's real size goes where Cura's Machine
    # Settings box would put it. 0,0 is the front left either way, so the smaller size is always safe.
    "neptune2": {
        "machine": "elegoo_neptune_2", "variant": "elegoo_neptune_2_0.40.inst.cfg",
        "profiles_dir": N2_PROFILES_DIR, "profiles": N2_PROFILES,
        "quality_files": {q: (f"elegoo_neptune_2/elegoo_neptune_2_{q}.inst.cfg", None) for q in ("draft", "normal", "fine")},
        # And the machine's default motion, which the engine puts back at the end of the print (just
        # before the bed swings forward to show it): Elegoo's newer Neptunes' values, not Cura's 4000 / 20.
        "definition_changes": {"machine_width": "220", "machine_depth": "220", "machine_height": "250",
                               "machine_acceleration": "1000", "machine_max_jerk_xy": "8"},
    },
    "replicatorplus": {
        "machine": "ultimaker_replicator_plus", "variant": "ultimaker_replicator_smart_extruder_plus.inst.cfg",
        "profiles_dir": REPPLUS_PROFILES_DIR, "profiles": REPPLUS_PROFILES,
        "material": "ultimaker_pla_175.xml.fdm_material", "material_product": "UltiMaker Replicator+",
        "quality_files": {"draft": ("ultimaker_replicator_plus/um_replicator_plus_global_Draft_Quality.inst.cfg",
                                    "ultimaker_replicator_plus/um_replicator_b_smartextruder_plus_um-pla-175_0.2mm.inst.cfg")},
    },
    "davinci": {
        "machine": "custom", "variant": None,
        "profiles_dir": DV_PROFILES_DIR, "profiles": DV_PROFILES,
        "quality_files": {q: (f"fdmprinter/{q}.inst.cfg", None) for q in ("draft", "fast")},
        "definition_changes": DAVINCI_MACHINE,
    },
}
# Cura 5.12 XmlMaterialProfile.__material_settings_setting_map (only keys our material file has
# matter, but keep the whole list so a new file cannot slip a key past us).
MATERIAL_MAP_512 = {
    "print temperature": "default_material_print_temperature",
    "heated bed temperature": "default_material_bed_temperature",
    "standby temperature": "material_standby_temperature",
    "print cooling": "cool_fan_speed",
    "retraction amount": "retraction_amount",
    "retraction speed": "retraction_speed",
    "adhesion tendency": "material_adhesion_tendency",
    "surface energy": "material_surface_energy",
    "build volume temperature": "build_volume_temperature",
}


def find_def_512(def_id):
    for sub in ("definitions", "extruders"):
        path = os.path.join(RES512, sub, def_id + ".def.json")
        if os.path.exists(path):
            return path
    raise FileNotFoundError(def_id)


def read_material_512(path, machine):
    ns = {"m": "http://www.ultimaker.com/material", "cura": "http://www.ultimaker.com/cura"}
    root = ET.parse(path).getroot()
    out = {"material_diameter": root.find("m:properties/m:diameter", ns).text}
    settings = root.find("m:settings", ns)
    for s in settings.findall("m:setting", ns):
        if s.get("key") in MATERIAL_MAP_512:
            out[MATERIAL_MAP_512[s.get("key")]] = s.text
    for mach in settings.findall("m:machine", ns):
        if machine in [mi.get("product") for mi in mach.findall("m:machine_identifier", ns)]:
            for s in mach.findall("m:setting", ns):
                if s.get("key") in MATERIAL_MAP_512:
                    out[MATERIAL_MAP_512[s.get("key")]] = s.text
            # Cura's own setting keys, as XmlMaterialProfile takes them (e.g. the Replicator+'s
            # material_final_print_temperature). Generic PLA has none outside other printers' sections.
            for s in mach.findall("cura:setting", ns):
                out[s.get("key")] = s.text
    guid = root.find("m:metadata/m:GUID", ns).text
    brand = root.find("m:metadata/m:name/m:brand", ns).text
    material = root.find("m:metadata/m:name/m:material", ns).text
    # Cura 5 puts these three metadata entries in the material container as values too.
    out.update({"material_guid": guid, "material_type": material, "material_brand": brand})
    meta = {
        "brand": brand,
        "material": material,
        # No <label> in the file: Cura 5's XmlMaterialProfile._profile_name gives the material alone
        # when the colour is "Generic".
        "name": getattr(root.find("m:metadata/m:name/m:label", ns), "text", None) or material,
        "GUID": guid,
        "density": float(root.find("m:properties/m:density", ns).text),
    }
    return out, meta


def material_path(printer):
    """The material file a CURA512_PRINTERS printer slices with."""
    return os.path.join(RES512, "materials", CURA512_PRINTERS[printer].get("material", "generic_pla_175.xml.fdm_material"))


def resolve_neptune(profile="neptune_everyday", gl_user=None, ex_user=None):
    """Every final setting value for one Neptune 3 Pro slice (Cura 5.12), same shape as resolve()."""
    return resolve_cura512("neptune3pro", profile, gl_user, ex_user)


def resolve_cura512(printer, profile, gl_user=None, ex_user=None):
    """Every final setting value for one slice on a CURA512_PRINTERS printer, same shape as resolve()."""
    p = CURA512_PRINTERS[printer]
    machine, profiles_dir = p["machine"], p["profiles_dir"]
    qc_name, layer, extra = p["profiles"][profile]
    # The profile's own user-layer values first; the student's choices (never layer_height) on top.
    gl_user, ex_user = {**extra, **(gl_user or {})}, {**extra, **(ex_user or {})}
    gprops, gmeta = load_definition(machine, find_def_512)
    ext_id = gmeta["machine_extruder_trains"]["0"]
    eprops, _ = load_definition(ext_id, find_def_512)

    g_qc = read_cfg(os.path.join(profiles_dir, f"{qc_name}_global.inst.cfg"))
    e_qc = read_cfg(os.path.join(profiles_dir, f"{qc_name}_extruder.inst.cfg"))
    if "quality_files" in p:  # the Replicator+ and Neptune 2: the maker's own quality files for that printer
        g_file, e_file = p["quality_files"][layer]
        g_quality = read_cfg(os.path.join(RES512, "quality", g_file))
        e_quality = read_cfg(os.path.join(RES512, "quality", e_file)) if e_file else {}
    else:
        # The Neptune 3 Pro's profiles sit on Elegoo's base quality files (res512/quality); the 4 Plus's on none.
        g_quality = read_cfg(os.path.join(RES512, "quality", f"elegoo_layer_{layer}.inst.cfg")) if layer else {}
        e_quality = read_cfg(os.path.join(RES512, "quality", "pla", f"elegoo_pla_nozzle_0.40_layer_{layer}.inst.cfg")) if layer else {}
    material, mat_meta = read_material_512(os.path.join(RES512, "materials", p.get("material", "generic_pla_175.xml.fdm_material")),
                                           p.get("material_product", machine))
    variant = read_cfg(os.path.join(RES512, "variants", p["variant"])) if p["variant"] else {}
    g_defchanges = {"extruders_enabled_count": "1", **p.get("definition_changes", {})}  # the machine settings file

    def typed(d, props_a, props_b=None):
        out = {}
        for k, v in d.items():
            t = (props_a.get(k) or (props_b or {}).get(k) or {}).get("type")
            out[k] = parse_literal(v, t)
        return out

    gstack = Stack("global", [typed(gl_user, gprops), typed(g_qc, gprops), {}, typed(g_quality, gprops), {}, {},
                              typed(g_defchanges, gprops)], gprops)
    estack = Stack("extruder0", [typed(ex_user, eprops, gprops), typed(e_qc, eprops, gprops), {},
                                 typed(e_quality, eprops, gprops), typed(material, eprops, gprops),
                                 typed(variant, eprops, gprops), {}],
                   eprops, next_stack=gstack)
    FUNCS.update({
        "extruderValue": lambda nr, key: estack.raw(key),
        "extruderValues": lambda key: [estack.raw(key)],
        "resolveOrValue": lambda key: gstack.value(key),
        "defaultExtruderPosition": lambda: "0",
        "anyExtruderWithMaterial": lambda key: 0,
        "anyExtruderNrWithOrDefault": lambda key: 0,
        "valueFromContainer": lambda i: None,
        "extruderValueFromContainer": lambda nr, key, i: None,
    })

    def to_engine(v):
        if isinstance(v, bool):
            return "True" if v else "False"
        if isinstance(v, (list, dict)):
            return str(v)
        return str(v) if v is not None else "None"

    g_values = {k: to_engine(gstack.value(k)) for k in keys_of(gprops)}
    e_keys = [k for k in set(keys_of(gprops)) | set(keys_of(eprops))
              if (eprops.get(k, {}).get("settable_per_extruder", True) is not False
                  and gprops.get(k, {}).get("settable_per_extruder", True) is not False)]
    e_values = {k: to_engine(estack.value(k)) for k in sorted(e_keys)}
    e_values["material_guid"] = mat_meta["GUID"]
    return {"global": g_values, "extruder0": e_values, "material": mat_meta}


def main():
    quality = sys.argv[1] if len(sys.argv) > 1 else "high_detail"
    out_prefix = sys.argv[2] if len(sys.argv) > 2 else "resolved"
    gl_user, ex_user, target = {}, {}, None
    for a in sys.argv[3:]:
        if a == "--e":
            target = ex_user
            continue
        k, v = a.split("=", 1)
        (target if target is not None else gl_user)[k] = v
    r = resolve(quality, gl_user, ex_user)
    json.dump(r, open(out_prefix + ".json", "w"), indent=1)
    print(f"wrote {out_prefix}.json: {len(r['global'])} global, {len(r['extruder0'])} extruder settings")


if __name__ == "__main__":
    main()
