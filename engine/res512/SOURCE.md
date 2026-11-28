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

## License

These files are **unmodified** copies, licensed under the **GNU Lesser General Public License v3.0**
(LGPL-3.0), Cura's license. Copyright UltiMaker and contributors (the Elegoo files: Elegoo). The
license texts are in [COPYING.LESSER](COPYING.LESSER) and [COPYING](COPYING). Source:
https://github.com/Ultimaker/Cura (tag `5.12.0`) and https://github.com/Ultimaker/fdm_materials.

Do not edit these files here; if a value must differ, set it in the resolver's user layer instead.
