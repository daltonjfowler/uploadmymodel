# Where these files come from

Unmodified copies of 12 resource files from **UltiMaker Cura 5.12.0**, the version on Dalton's home
PC, used only for his **Elegoo Neptune 3 Pro** (added 2026-11-28). They were copied on 2026-11-28 from
the Windows install, `C:\Program Files\UltiMaker Cura 5.12.0\share\cura\resources\<path>`:

| here | in Cura's resources |
| --- | --- |
| `definitions/fdmprinter.def.json`, `fdmextruder.def.json`, `elegoo_base.def.json`, `elegoo_neptune_3pro.def.json` | `definitions/` |
| `extruders/elegoo_extruder_0.def.json` | `extruders/` |
| `variants/elegoo_neptune_3pro_0.40.inst.cfg` | `variants/elegoo/elegoo_neptune_3pro/` |
| `quality/elegoo_layer_0.10/0.15/0.20.inst.cfg` | `quality/elegoo/base/` |
| `quality/pla/elegoo_pla_nozzle_0.40_layer_0.10/0.15/0.20.inst.cfg` | `quality/elegoo/base/pla/nozzle_0_40/` |
| `materials/generic_pla_175.xml.fdm_material` | `materials/` |

Added 2026-12-04 for the **Elegoo Neptune 4 Plus** (a friend of Dalton's), copied the same way:

| here | in Cura's resources |
| --- | --- |
| `definitions/elegoo_neptune_4.def.json`, `elegoo_neptune_4plus.def.json` | `definitions/` |
| `variants/elegoo_neptune_4plus_0.40.inst.cfg` | `variants/elegoo/elegoo_neptune_4plus/` |

The slicer container takes CuraEngine 5.12.0 from the official Linux release,
`UltiMaker-Cura-5.12.0-linux-X64.AppImage` (sha256
`d1e3bb834eb5481afbf2b9fea0bab1a3d4d6c980058c0cb6a63b5e2230336802`), see `container/Dockerfile`.

Dalton's own profiles (`fowler_minis_v1`, `fowler_parts_v1`, `qq_fowler`) are in `profiles/neptune/`,
copied from his Cura 5.12 settings folder (`%APPDATA%\cura\5.12\quality_changes\`, the global and
the extruder file of each).

## Checked against Dalton's real print

`resolve.resolve_neptune("neptune_everyday")` (his `qq_fowler`) + CuraEngine 5.12.0 sliced
`Short Makeup Organizer.stl` (centred like Cura) and was compared with the G-code his own Cura 5.12
made of the same model (`Desktop\cura_profiles_claude_tweaks\EN3PRO_Short Makeup Organizer.gcode`):
same bounds, same speed on every line type, same temperatures, same fan steps, start and end G-code
identical, print time 42306 s vs 42319 s, filament 32.0137 m vs 32.0135 m. About 0.15% of the lines
differ, all in path order, not in settings.

## Neptune 4 Plus: checked against the friend's G-code

The friend's profile (`profiles/neptune4plus/Neptune4Plus_PLA_Miniature_0.08_*.inst.cfg`) is the
settings block at the end of his own G-code of a miniature (Cura 5.10.2, `;SETTING_3` lines),
written out unchanged. Its model was not sent, so `resolve.resolve_cura512("neptune4plus",
"n4plus_minis")` + CuraEngine 5.12.0 sliced two test models (a mushroom and a T that needs supports)
and the line types were compared with his file: the same speed on every line type (walls 18/25,
infill 35, top/bottom 22, support 30, interface 20, first layer 15 mm/s), the same temperatures
(210 then 205, bed 60), accelerations (500 first layer, 2000 walls, 4000), retraction (0.8 mm at
40 mm/s, 0.2 mm hop), fan (full from layer 2) and the same start and end G-code (end `G1 X0 Y325`:
Cura 5's formatter works out `Y{machine_depth - 5}`, engine/run.py `expand`). Not checked: the same
model in both, so print time and path order could not be compared.

That check proves the machine side (definition, start/end G-code, the engine's heat-up rule). The
profiles students get are NOT his: Dalton asked for better ones ("he constantly breaks his
printer"; he prints Warhammer 40k minis and terrain). `profiles/neptune4plus/umm_n4plus_minis_*`
(0.08 mm, first layer 0.2), `umm_n4plus_terrain_*` (0.2 mm, Elegoo-like speeds) and
`umm_n4plus_standard_*` (0.16 mm, for everyday prints, added the same day) and `umm_n4plus_detail_*`
(0.12 mm, 2026-12-05) were written for this site. The main changes from his: tree branches 3-4 mm instead of 1.2 mm (thin branches get
knocked over, the print turns to spaghetti or a blob round the nozzle), 2 support walls, travel
avoids supports, a higher Z hop, a 0.2 mm first layer, slow outer walls only. Not test-printed.

Added 2026-12-05 for the school's **MakerBot Replicator+**, copied the same way from Cura 5.12.0 on
Dalton's PC:

| here | in Cura's resources |
| --- | --- |
| `definitions/ultimaker.def.json`, `ultimaker_replicator_plus.def.json` | `definitions/` |
| `extruders/ultimaker_replicator_extruder.def.json` | `extruders/` |
| `variants/ultimaker_replicator_smart_extruder_plus.inst.cfg` | `variants/` |
| `quality/ultimaker_replicator_plus/um_replicator_plus_global_Draft_Quality.inst.cfg`, `um_replicator_b_smartextruder_plus_um-pla-175_0.2mm.inst.cfg` | `quality/ultimaker_replicator_plus/` |
| `materials/ultimaker_pla_175.xml.fdm_material` | `materials/` |

The .makerbot packing (container/makerbot.py) follows Cura 5.12.0's `plugins/MakerbotWriter/MakerbotWriter.py`
and uses `pyDulcificum.cpython-312-x86_64-linux-gnu.so` (version 5.10.0) from the same Linux AppImage,
copied by container/Dockerfile, unchanged. Our three profiles (`profiles/replicatorplus/umm_rep_*`)
were written for this site. Not test-printed.

Added 2026-12-05 for Matt's **Elegoo Neptune 2** (the 4 Plus owner's; used, discontinued), copied the same way:

| here | in Cura's resources |
| --- | --- |
| `definitions/elegoo_neptune_2.def.json` | `definitions/` |
| `extruders/elegoo_neptune2_extruder_0.def.json` | `extruders/` |
| `variants/elegoo_neptune_2_0.40.inst.cfg` | `variants/elegoo/elegoo_neptune_2/` |
| `quality/elegoo_neptune_2/elegoo_neptune_2_draft/normal/fine.inst.cfg` | `quality/elegoo_neptune_2/` |

Cura's file gives 235 x 235 x 260; Elegoo and reviews give 220 x 220 x 250, so engine/resolve.py puts
the real size (and Elegoo's newer Neptune machine motion, 1000 mm/s² and jerk 8) in the
definition_changes layer, where Cura's Machine Settings box would. Our four profiles
(`profiles/neptune2/umm_n2_*`, the 4 Plus's Minis / Detail / Standard / Terrain at Neptune 2 speeds)
sit on Elegoo's Fine (Minis, Detail) and Normal (Standard, Terrain); Draft is copied but unused. Built
blind: no G-code from his printer to check against. Not test-printed.

Added 2026-12-06 for Evan's **XYZprinting da Vinci 2.0A Duo** (built as a 1.0A until the label was read
2026-12-07; one nozzle used; XYZprinting left desktop printing in 2023;
Cura has no da Vinci), copied the same way:

| here | in Cura's resources |
| --- | --- |
| `definitions/custom.def.json` ("Custom FFF printer") | `definitions/` |
| `extruders/custom_extruder_1.def.json` | `extruders/` |
| `quality/fdmprinter/draft.inst.cfg`, `fast.inst.cfg` | `quality/` (Cura's generic quality files, `definition = fdmprinter`) |

The da Vinci's machine values (150 x 150 x 150 until measured, heated bed, Marlin flavour, 1.75 mm, start and end
G-code) are in engine/resolve.py `DAVINCI_MACHINE`, in the definition_changes layer where Cura's Machine
Settings box puts them for a custom printer. Our three profiles (`profiles/davinci/umm_dv_*`) sit on
Draft (Standard, Quick) and Normal ("fast": Detail). Built blind. Not test-printed.

## License

These files are **unmodified** copies, licensed under the **GNU Lesser General Public License v3.0**
(LGPL-3.0), Cura's license. Copyright UltiMaker and contributors (the Elegoo files: Elegoo). The
license texts are in [COPYING.LESSER](COPYING.LESSER) and [COPYING](COPYING). Source:
https://github.com/Ultimaker/Cura (tag `5.12.0`) and https://github.com/Ultimaker/fdm_materials.

Do not edit these files here; if a value must differ, set it in the resolver's user layer instead.
