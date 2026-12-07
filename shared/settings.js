// What students may change, and what they may not. One file, imported by both the student page
// (web/src/) and the Worker (src/worker.js), so the server checks exactly what the page offers.
//
// Every student setting is a choice from a short list or a stepped slider. There is no free text
// box anywhere: the Worker rejects any value that is not on the list (validateSettings below).
// Temperatures, speeds, cooling, retraction and start/end G-code are not settings at all. They come
// from the class profile on the server (profiles/current_lulzbot_9_18.json) and are only shown,
// greyed out, so students can see what the printer will do.
//
// Values come from Cura LulzBot Edition's own files for the Workhorse SE 0.50 mm + PolyLite PLA
// (resources/quality/taz_workhorse/se/, resources/definitions/lulzbot.def.json), checked against
// the school G-code (docs/HARDWARE.md).

export const PRINTER = {
  name: 'LulzBot TAZ Workhorse',
  toolHead: 'SE 0.50 mm',
  material: 'PolyLite PLA',
  filamentMm: 2.85,
  // Build volume in mm (Cura LE taz.def.json). The bed is drawn centred on 0,0; the slicer
  // later moves the model to printer coordinates (0..280).
  bed: { x: 280, y: 280, z: 285 },
  // Keep models this far from the bed edge. The skirt and the nozzle wipe need room. A guess until
  // checked on the printer; Cura LE uses a few mm of "disallowed" border on the Workhorse.
  edgeMarginMm: 5,
  // Cura's support_angle for LulzBot (lulzbot.def.json): faces leaning past 60° from upright get
  // support. It is the class default; students may change it (SUPPORT_ANGLE below). The page
  // paints faces past the chosen angle red, so "red" means what the slicer will hold up.
  supportAngleDeg: 60,
  id: 'workhorse',
  short: 'Workhorse',
  // One wall line, for the wall count labels.
  wallMm: 0.5,
  // Copy to the printer's SD card over USB (web/src/printer-usb.js), ARM tab, colour pauses: all
  // written and tested for the Workhorse only.
  usbCopy: true,
  arm: true,
};

// Dalton's home printer (2026-11-28). Sliced by CuraEngine 5.12 (the version on his home PC) with his
// own Cura profiles and Cura 5.12's Elegoo files (engine/resolve.py resolve_neptune). Students only
// see it when a teacher ticks it on the teacher page (class setup `printers`).
export const NEPTUNE = {
  id: 'neptune3pro',
  name: 'Elegoo Neptune 3 Pro',
  short: 'Neptune 3 Pro',
  toolHead: '0.4 mm nozzle',
  material: 'Generic PLA',
  filamentMm: 1.75,
  // Cura 5.12 elegoo_neptune_3pro.def.json (machine_width / depth / height).
  bed: { x: 235, y: 235, z: 280 },
  edgeMarginMm: 5,
  supportAngleDeg: 45,
  wallMm: 0.42, // Cura's line width for it: nozzle + 0.02
  usbCopy: false,
  arm: false,
  // The CuraEngine 5.12 printers (engine/resolve.py CURA512_PRINTERS): the profile id goes to the
  // slicer as quality_type, the material is always Generic PLA 1.75 mm, and the file name ends in
  // -<fileSuffix> so a 1.75 mm file never goes into a 2.85 mm Workhorse by mistake.
  engine: 'cura512',
  fileSuffix: 'n3pro',
  defaultQuality: 'neptune_everyday',
  bedC: 70, // Generic PLA 60 °C + Elegoo's +10 (elegoo_neptune_3pro.def.json)
  startText: 'Heat, home, two purge lines at the left edge',
  endText: 'Retract, present the print, heaters off',
  teacherNote: 'Dalton\'s own Cura profiles',
};

// Dalton's friend's printer (2026-12-04; Warhammer 40k minis and terrain). Cura 5.12's
// elegoo_neptune_4plus (checked against the friend's own G-code: same start/end G-code, speeds per
// line type, temperatures, accelerations) with four profiles written for it: Minis, Detail, Standard and Terrain.
export const NEPTUNE4PLUS = {
  id: 'neptune4plus',
  name: 'Elegoo Neptune 4 Plus',
  short: 'Neptune 4 Plus',
  toolHead: '0.4 mm nozzle',
  material: 'Generic PLA',
  filamentMm: 1.75,
  // Cura 5.12 elegoo_neptune_4plus.def.json: 330 × 330 × 387 with a 4 mm no-go border on every
  // side (nozzle_disallowed_areas), so the margin is that plus the usual 5.
  bed: { x: 330, y: 330, z: 387 },
  edgeMarginMm: 9,
  supportAngleDeg: 50,
  wallMm: 0.42, // Cura's line width for it: nozzle + 0.02
  usbCopy: false,
  arm: false,
  engine: 'cura512',
  fileSuffix: 'n4plus',
  defaultQuality: 'n4plus_minis',
  bedC: 60, // both profiles
  startText: 'Heat, home, one purge line at the front',
  endText: 'Retract, wipe, present the print, heaters off',
  teacherNote: 'Minis, Detail, Standard and Terrain profiles (Warhammer 40k)',
};

// Matt's Elegoo Neptune 2 (Dalton 2026-12-05; the 4 Plus owner's second printer: a used, discontinued
// Ender-3-style printer with a Bowden extruder and manual levelling). Cura 5.12's elegoo_neptune_2 and
// Elegoo's quality files for it, with the same four modes as his 4 Plus (profiles/neptune2/umm_n2_*).
// Built blind: no G-code from his printer yet.
export const NEPTUNE2 = {
  id: 'neptune2',
  name: 'Elegoo Neptune 2',
  short: 'Neptune 2',
  toolHead: '0.4 mm nozzle',
  material: 'Generic PLA',
  filamentMm: 1.75,
  // Elegoo and every review: 220 x 220 x 250 (Cura's file says 235 x 235 x 260, the plate, not the
  // reach; engine/resolve.py CURA512_PRINTERS "definition_changes").
  bed: { x: 220, y: 220, z: 250 },
  edgeMarginMm: 5,
  supportAngleDeg: 55,
  wallMm: 0.4, // line_width = nozzle (fdmprinter)
  usbCopy: false,
  arm: false,
  engine: 'cura512',
  fileSuffix: 'n2',
  defaultQuality: 'n2_minis',
  bedC: 60, // Generic PLA
  startText: 'Heat, home, two purge lines at the left edge',
  endText: 'Retract, present the print, heaters off',
  teacherNote: 'Minis, Detail, Standard and Terrain profiles (Warhammer 40k), Neptune 2 speeds',
};

// The school's MakerBot Replicator+ (Dalton 2026-12-05: "printer is not good, maybe we can make it
// better"; MakerBot's own web slicer worked, but badly). Cura 5.12 supports it itself
// (ultimaker_replicator_plus: Smart Extruder+, UltiMaker PLA 1.75), so it slices exactly as desktop
// Cura would, with tree supports instead of MakerBot's straight ones. It takes a .makerbot file
// (container/makerbot.py packs it like Cura's MakerbotWriter) from a USB stick, not G-code from a card.
export const REPLICATORPLUS = {
  id: 'replicatorplus',
  name: 'MakerBot Replicator+',
  short: 'Replicator+',
  toolHead: 'Smart Extruder+ (0.4 mm)',
  material: 'MakerBot / UltiMaker PLA',
  filamentMm: 1.75,
  // Cura 5.12 ultimaker_replicator_plus.def.json. The raft reaches 6.5 mm past the model
  // (raft_margin), so the margin is that plus a little.
  bed: { x: 295, y: 195, z: 165 },
  edgeMarginMm: 10,
  supportAngleDeg: 60,
  wallMm: 0.4, // line_width = nozzle
  usbCopy: false,
  arm: false,
  engine: 'cura512',
  fileSuffix: 'rep',
  fileExt: 'makerbot', // not G-code: the printer reads only .makerbot files
  storage: 'USB stick', // the Replicator+ has a USB port on the front, no card slot
  curaMaterial: 'ultimaker_pla_175', // container/server.py PRINTERS: its one material
  defaultQuality: 'rep_standard',
  bedC: null, // the build plate is not heated
  startText: 'The printer heats up and levels itself (MakerBot firmware)',
  endText: 'The printer cools down and parks itself',
  teacherNote: 'Cura\'s own MakerBot settings, tree supports, raft',
};

// Evan's XYZprinting da Vinci 2.0A Duo (physics, across the hall; built 2026-12-06 as a 1.0A, then Dalton
// read its label 2026-12-07: "da Vinci 2.0A Duo", two nozzles, serial 3F20A...; "build it blind" and
// dial it in on the real printer). XYZprinting left desktop printing in 2023 and Cura has no da Vinci,
// so it slices on Cura 5.12's own Custom FFF printer with the da Vinci's machine settings
// (engine/resolve.py DAVINCI_MACHINE), the way people ran it in Cura themselves. Its firmware wants
// XYZ's header and no G0 (container/xyz.py). Two ways onto it, both untested on this printer: the
// G-code on the SD card inside the printer, printed from the Demo menu (how Dalton printed on it last
// year), or sent over USB as a .3w file (web/src/davinci-usb.js, the protocol XYZware used).
export const DAVINCI = {
  id: 'davinci',
  name: 'XYZ da Vinci 2.0A Duo',
  short: 'da Vinci',
  toolHead: '0.4 mm nozzle',
  material: 'Generic PLA',
  filamentMm: 1.75,
  // XYZ's 2.0A quick guide gives 15 x 20 x 20 cm (W x D x H); miniMover's printer list gives 200 x 200 x
  // 150. They disagree on which side is 150, so 150 every way until it is measured on the printer. Cura
  // centres the model, so a 150 mm cube fits either way round. One nozzle only: Cura never selects T1.
  bed: { x: 150, y: 150, z: 150 },
  edgeMarginMm: 10, // the brim reaches 8 mm past the model
  supportAngleDeg: 60,
  wallMm: 0.4, // line_width = nozzle
  usbCopy: false,
  arm: false,
  engine: 'cura512',
  fileSuffix: 'dv',
  xyzUsb: true, // the result card offers "Send to the da Vinci over USB" (web/src/davinci-usb.js)
  defaultQuality: 'dv_standard',
  bedC: 60, // Generic PLA
  startText: 'Heat, two purge lines at the left edge (the printer homes itself first)',
  endText: 'Retract, heaters off (the printer parks itself)',
  teacherNote: 'Built blind: test it with Dalton first. SD card inside the printer, or USB',
};

export const PRINTERS = [PRINTER, NEPTUNE, NEPTUNE4PLUS, NEPTUNE2, REPLICATORPLUS, DAVINCI];

/** The file a printer reads: "gcode", or "makerbot" for the Replicator+. */
export function fileExtFor(printerId) {
  return printerById(printerId).fileExt ?? 'gcode';
}

/** Where the student carries the file: "SD card", or "USB stick" for the Replicator+. */
export function storageFor(printerId) {
  return printerById(printerId).storage ?? 'SD card';
}

/** True for the printers CuraEngine 5.12 slices (the Neptunes, the Replicator+): their own profiles and one material. */
export function isCura512(printerId) {
  return printerById(printerId).engine === 'cura512';
}

export function printerById(id) {
  return PRINTERS.find((p) => p.id === id) ?? PRINTER;
}

// The filaments the class may use (Dalton 2026-09-28: Polymaker PETG and TPU besides PLA). Each is
// LulzBot's own 2.85 mm material file + its Workhorse SE quality files (engine/resolve.py
// MATERIALS, container/server.py MATERIAL_IDS): temperatures, speeds, retraction and the start and
// end G-code all come from those, never from here. The numbers below are only what the page shows,
// read from a real slice of each (container, Cura LE 4.13.2, 2026-09-28): nozzle °C per layer height
// as [print, first layer], bed °C as [first layer, then].
// The teacher ticks which ones students may pick (class setup `materials`, PLA only to start). The
// G-code file name ends in the material (-petg, -tpu) so nobody prints it with the wrong filament.
export const MATERIALS = [
  {
    id: 'polylite_pla', label: 'PLA', name: 'Polymaker PolyLite PLA', suffix: '',
    nozzle: { high_speed: [215, 210], standard: [215, 210], high_detail: [210, 205] }, bed: [65, 60],
    blurb: 'The class plastic. Easy to print, stiff, a little brittle.',
  },
  {
    id: 'polylite_petg', label: 'PETG', name: 'Polymaker PolyLite PETG', suffix: 'petg',
    nozzle: { high_speed: [230, 230], standard: [240, 240], high_detail: [230, 230] }, bed: [75, 80],
    blurb: 'Tougher and bendier than PLA, and it does not soften in a hot car. Can be a bit stringy.',
  },
  {
    id: 'polyflex_tpu95', label: 'TPU (flexible)', name: 'Polymaker PolyFlex TPU95', suffix: 'tpu',
    nozzle: { high_speed: [240, 235], standard: [240, 240], high_detail: [235, 240] }, bed: [70, 60],
    blurb: 'Rubbery and squishy: phone cases, tires, bracelets, bumpers. Prints very slowly.',
  },
];

export function materialById(id) {
  return MATERIALS.find((m) => m.id === id) ?? MATERIALS[0];
}

// The three Cura LE quality profiles for this tool head and filament. Picking a layer height picks
// the whole profile, like Cura's Recommended mode: speeds and first layer come with it.
export const QUALITIES = [
  {
    id: 'high_speed',
    curaName: 'High Speed',
    label: 'Fast',
    layerMm: 0.38,
    firstLayerMm: 0.4,
    topBottomMm: 1.4,
    // Nozzle °C from the 4.13.2 PolyLite PLA quality file (engine/res4132, the container's AppImage).
    nozzleC: 215,
    firstLayerNozzleC: 210,
    blurb: 'Thick layers. Prints fastest. You can see the lines.',
  },
  {
    id: 'standard',
    curaName: 'Standard',
    label: 'Standard',
    layerMm: 0.25,
    firstLayerMm: 0.35,
    topBottomMm: 1.25,
    nozzleC: 215,
    firstLayerNozzleC: 210,
    blurb: 'The class setting. Right for most prints: good looks, not too slow.',
  },
  {
    id: 'high_detail',
    curaName: 'High Detail',
    label: 'Fine detail',
    layerMm: 0.18,
    firstLayerMm: 0.35,
    topBottomMm: 1.05,
    nozzleC: 210,
    firstLayerNozzleC: 205,
    blurb: 'Thin layers for small details, like faces or tiny text. Takes much longer.',
  },
  // Elegoo Neptune 3 Pro: Dalton's own three Cura 5.12 profiles (profiles/neptune/). Each id is what
  // goes to the slicer (container/server.py, engine/resolve.py NEPTUNE_PROFILES). Numbers from
  // resolve_neptune() (fanFullLayer = cool_fan_full_layer); temperatures are Generic PLA 1.75 + his
// profile, bed 70 °C (Elegoo's +10).
  {
    id: 'neptune_everyday', printer: 'neptune3pro', curaName: 'qq_fowler', label: 'Everyday',
    layerMm: 0.15, firstLayerMm: 0.3, nozzleC: 210, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 4,
    blurb: 'Your qq_fowler profile. Thick first layer that sticks well.',
    // From his own profiles (resolved_neptune_*_512.json), so the class defaults do not replace them.
    presets: { walls: 2, infillDensity: 20, infillPattern: 'gyroid', support: 'everywhere', supportAngle: 45, adhesion: 'skirt' },
  },
  {
    // Dalton runs qq_fowler at 0.15 or 0.2 (2026-11-28): the same profile with 0.2 mm layers.
    id: 'neptune_everyday_020', printer: 'neptune3pro', curaName: 'qq_fowler', label: 'Everyday',
    layerMm: 0.2, firstLayerMm: 0.3, nozzleC: 210, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'Your qq_fowler profile with 0.2 mm layers. Faster, lines a little more visible.',
    presets: { walls: 2, infillDensity: 20, infillPattern: 'gyroid', support: 'everywhere', supportAngle: 45, adhesion: 'skirt' },
  },
  {
    id: 'neptune_parts', printer: 'neptune3pro', curaName: 'fowler_parts_v1', label: 'Parts',
    layerMm: 0.16, firstLayerMm: 0.2, nozzleC: 215, firstLayerNozzleC: 215, fan: '80%', fanFullLayer: 5,
    blurb: 'Your fowler_parts_v1 profile. Sturdy parts, a little hotter, fan at 80%.',
    presets: { walls: 3, infillDensity: 20, infillPattern: 'gyroid', support: 'everywhere', supportAngle: 45, adhesion: 'brim' },
  },
  {
    id: 'neptune_minis', printer: 'neptune3pro', curaName: 'fowler_minis_v1', label: 'Minis',
    layerMm: 0.08, firstLayerMm: 0.2, nozzleC: 210, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'Your fowler_minis_v1 profile. Very thin layers, slow, for miniatures. Takes a long time.',
    // Dalton 2026-12-05: "whatever mini setting we had was amazing, leave it as is": Minis prints with the
    // class choices it had since 2026-11-28 (2 walls, 20% grid, supports from the plate at 60°), not the
    // profile's own gyroid / 3 walls / everywhere 45°. The slicer adds 2 support walls and Z hop to it
    // (engine/resolve.py NEPTUNE_PROFILES, Dalton 2026-12-05). The one exception, Dalton 2026-12-06 after
    // prints peeled and warped on the 3 Pro: Brim, not the class's Skirt. Students can still pick Skirt.
    presets: { adhesion: 'brim' },
  },
  // Elegoo Neptune 4 Plus: four profiles written for Warhammer 40k, thinnest layers first (Dalton
  // 2026-12-05: four, like the 3 Pro's range) (profiles/neptune4plus/umm_n4plus_*, engine/resolve.py
  // N4PLUS_PROFILES). Numbers from resolve_cura512('neptune4plus', <id>).
  {
    id: 'n4plus_minis', printer: 'neptune4plus', curaName: 'umm_n4plus_minis', label: 'Minis',
    layerMm: 0.08, firstLayerMm: 0.2, nozzleC: 205, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'For miniatures: very thin 0.08 mm layers, slow outer walls, sturdy tree supports that snap off clean. Takes a long time.',
    // Supports everywhere: a cloak or an arm often hangs over the mini itself, not over the bed.
    presets: { walls: 3, infillDensity: 20, infillPattern: 'cubic', support: 'everywhere', supportAngle: 50, adhesion: 'skirt' },
  },
  {
    // Dalton 2026-12-05: between Minis and Standard, for vehicles and terrain with fine detail.
    id: 'n4plus_detail', printer: 'neptune4plus', curaName: 'umm_n4plus_detail', label: 'Detail',
    layerMm: 0.12, firstLayerMm: 0.2, nozzleC: 210, firstLayerNozzleC: 215, fan: '100%', fanFullLayer: 3,
    blurb: 'For vehicles and detailed terrain: 0.12 mm layers, slower walls, fine supports. About half the time of Minis.',
    presets: { walls: 3, infillDensity: 15, infillPattern: 'cubic', support: 'buildplate', supportAngle: 50, adhesion: 'skirt' },
  },
  {
    // Dalton 2026-12-04: "a mode for standard prints" (everything that is not a mini or terrain).
    id: 'n4plus_standard', printer: 'neptune4plus', curaName: 'umm_n4plus_standard', label: 'Standard',
    layerMm: 0.16, firstLayerMm: 0.2, nozzleC: 210, firstLayerNozzleC: 215, fan: '100%', fanFullLayer: 3,
    blurb: 'For everyday prints: 0.16 mm layers, a good balance of looks and speed.',
    presets: { walls: 3, infillDensity: 15, infillPattern: 'cubic', support: 'buildplate', supportAngle: 55, adhesion: 'skirt' },
  },
  {
    id: 'n4plus_terrain', printer: 'neptune4plus', curaName: 'umm_n4plus_terrain', label: 'Terrain',
    layerMm: 0.2, firstLayerMm: 0.2, nozzleC: 210, firstLayerNozzleC: 215, fan: '100%', fanFullLayer: 3,
    blurb: 'For terrain and big flat pieces: 0.2 mm layers at the printer\'s fast speeds. Several times quicker than Minis.',
    presets: { walls: 3, infillDensity: 15, infillPattern: 'cubic', support: 'buildplate', supportAngle: 60, adhesion: 'skirt' },
  },
  // Elegoo Neptune 2 (Matt's, 2026-12-05; Dalton: "do the same 4 settings" as his 4 Plus): Minis,
  // Detail, Standard, Terrain with the 4 Plus's layers, supports and presets, at Neptune 2 speeds
  // (Bowden, bed slinger: about half the 4 Plus's), on Elegoo's own Neptune 2 quality files
  // (profiles/neptune2/umm_n2_*, engine/resolve.py N2_PROFILES). Every mode: Elegoo's newer Neptune
  // motion (1000 mm/s², jerk 8) instead of Cura's 3000 / 20, Bowden retraction 6 mm at 45 mm/s, Z hop
  // over printed parts. Numbers from resolve_cura512('neptune2', <id>).
  {
    id: 'n2_minis', printer: 'neptune2', curaName: 'umm_n2_minis', label: 'Minis',
    layerMm: 0.08, firstLayerMm: 0.2, nozzleC: 200, firstLayerNozzleC: 205, fan: '100%', fanFullLayer: 3,
    blurb: 'For miniatures: very thin 0.08 mm layers, slow outer walls, sturdy tree supports that snap off clean. Takes a long time.',
    presets: { walls: 3, infillDensity: 20, infillPattern: 'cubic', support: 'everywhere', supportAngle: 50, adhesion: 'skirt' },
  },
  {
    id: 'n2_detail', printer: 'neptune2', curaName: 'umm_n2_detail', label: 'Detail',
    layerMm: 0.12, firstLayerMm: 0.2, nozzleC: 200, firstLayerNozzleC: 205, fan: '100%', fanFullLayer: 3,
    blurb: 'For vehicles and detailed terrain: 0.12 mm layers, slower walls, fine supports. About half the time of Minis.',
    presets: { walls: 3, infillDensity: 15, infillPattern: 'cubic', support: 'buildplate', supportAngle: 50, adhesion: 'skirt' },
  },
  {
    id: 'n2_standard', printer: 'neptune2', curaName: 'umm_n2_standard', label: 'Standard',
    layerMm: 0.16, firstLayerMm: 0.2, nozzleC: 205, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'For everyday prints: 0.16 mm layers, a good balance of looks and speed.',
    presets: { walls: 3, infillDensity: 15, infillPattern: 'cubic', support: 'buildplate', supportAngle: 55, adhesion: 'skirt' },
  },
  {
    id: 'n2_terrain', printer: 'neptune2', curaName: 'umm_n2_terrain', label: 'Terrain',
    layerMm: 0.2, firstLayerMm: 0.2, nozzleC: 205, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'For terrain and big flat pieces: 0.2 mm layers, the quickest mode. About a quarter of the time of Minis.',
    presets: { walls: 3, infillDensity: 15, infillPattern: 'cubic', support: 'buildplate', supportAngle: 60, adhesion: 'skirt' },
  },
  // MakerBot Replicator+ (2026-12-05): three profiles on UltiMaker's own Replicator+ Fast quality
  // (profiles/replicatorplus/umm_rep_*, engine/resolve.py REPPLUS_PROFILES). Standard is UltiMaker's
  // settings unchanged; Detail and Quick change the layer height and slow down so the Smart Extruder+
  // pushes about the same plastic per second (Quick) or less (Detail). Detail is 0.10 mm, MakerBot's finest rated
  // layer (Dalton 2026-12-05 "finer detail"), with a 0.35 mm outer wall at 20 mm/s and Cura's curve
  // smoothing halved so small features stay. Every mode prints on a raft:
  // the build plate is not heated (Cura's own default for this printer). Numbers from
  // resolve_cura512('replicatorplus', <id>).
  {
    id: 'rep_detail', printer: 'replicatorplus', curaName: 'umm_rep_detail', label: 'Detail',
    layerMm: 0.1, firstLayerMm: 0.2, nozzleC: 215, firstLayerNozzleC: 220, fan: '100%', fanFullLayer: 2,
    blurb: 'The finest it prints: 0.10 mm layers, thin slow outer walls, small curves kept. About two and a half times as long as Standard.',
    presets: { walls: 2, infillDensity: 15, infillPattern: 'grid', support: 'buildplate', supportAngle: 60, adhesion: 'raft' },
  },
  {
    id: 'rep_standard', printer: 'replicatorplus', curaName: 'umm_rep_standard', label: 'Standard',
    layerMm: 0.2, firstLayerMm: 0.2, nozzleC: 215, firstLayerNozzleC: 220, fan: '100%', fanFullLayer: 2,
    blurb: 'UltiMaker\'s own Replicator+ settings (0.2 mm), with tree supports that snap off clean.',
    presets: { walls: 2, infillDensity: 15, infillPattern: 'grid', support: 'buildplate', supportAngle: 60, adhesion: 'raft' },
  },
  {
    id: 'rep_quick', printer: 'replicatorplus', curaName: 'umm_rep_quick', label: 'Quick',
    layerMm: 0.28, firstLayerMm: 0.2, nozzleC: 215, firstLayerNozzleC: 220, fan: '100%', fanFullLayer: 2,
    blurb: 'Thick 0.28 mm layers for big, simple parts. Faster, with rougher sides.',
    presets: { walls: 2, infillDensity: 15, infillPattern: 'grid', support: 'buildplate', supportAngle: 60, adhesion: 'raft' },
  },
  // XYZ da Vinci 2.0A Duo (Evan's, 2026-12-06, built blind): three profiles on Cura's generic quality files
  // (profiles/davinci/umm_dv_*, engine/resolve.py DV_PROFILES). PLA, gentle speeds for an old box
  // printer, a 2 mm retraction, a thick 0.3 mm first layer for a bed levelled by hand, and a brim.
  // Numbers from resolve_cura512('davinci', <id>).
  {
    id: 'dv_detail', printer: 'davinci', curaName: 'umm_dv_detail', label: 'Detail',
    layerMm: 0.15, firstLayerMm: 0.3, nozzleC: 205, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'Finer 0.15 mm layers and slower outer walls. Takes longer than Standard.',
    presets: { walls: 2, infillDensity: 15, infillPattern: 'grid', support: 'buildplate', supportAngle: 60, adhesion: 'brim' },
  },
  {
    id: 'dv_standard', printer: 'davinci', curaName: 'umm_dv_standard', label: 'Standard',
    layerMm: 0.2, firstLayerMm: 0.3, nozzleC: 205, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'For most prints: 0.2 mm layers, gentle speeds for an older printer.',
    presets: { walls: 2, infillDensity: 15, infillPattern: 'grid', support: 'buildplate', supportAngle: 60, adhesion: 'brim' },
  },
  {
    id: 'dv_quick', printer: 'davinci', curaName: 'umm_dv_quick', label: 'Quick',
    layerMm: 0.3, firstLayerMm: 0.3, nozzleC: 210, firstLayerNozzleC: 210, fan: '100%', fanFullLayer: 3,
    blurb: 'Thick 0.3 mm layers for big, simple parts. Faster, with rougher sides.',
    presets: { walls: 2, infillDensity: 15, infillPattern: 'grid', support: 'buildplate', supportAngle: 60, adhesion: 'brim' },
  },
];

/**
 * What a layer height sets besides itself (Dalton 2026-12-05: the Neptune 4 Plus modes are whole
 * presets). The student's choices are sent on top of the profile, so without these the class defaults
 * (60°, 2 walls, 20% grid, supports from the plate) would replace what the mode was written for.
 * Picking the mode sets them (settings-panel.js); the student may still change each one.
 */
export function presetsFor(qualityId, printerId) {
  return qualityById(qualityId, printerId).presets ?? {};
}

/** The layer heights (quality profiles) one printer offers. */
export function qualitiesFor(printerId) {
  const id = printerById(printerId).id;
  return QUALITIES.filter((q) => (q.printer ?? 'workhorse') === id);
}

/** What a printer starts at: the Workhorse's class default, a Neptune's own default profile. */
export function defaultQualityFor(printerId) {
  return printerById(printerId).defaultQuality ?? CLASS_DEFAULTS.quality;
}

export const INFILL_PATTERNS = [
  { id: 'grid', label: 'Grid', blurb: 'Criss-cross lines. The class default. Strong and quick.' },
  { id: 'lines', label: 'Lines', blurb: 'Straight lines, turning each layer. Fast, a bit weaker.' },
  { id: 'triangles', label: 'Triangles', blurb: 'Triangles are stiff. Good for parts that get pushed on.' },
  { id: 'trihexagon', label: 'Tri-hexagon', blurb: 'Triangles and hexagons. Strong in every flat direction.' },
  { id: 'cubic', label: 'Cubic', blurb: 'Little tilted cubes stacked up. Strong in every direction.' },
  { id: 'gyroid', label: 'Gyroid', blurb: 'Wavy, like a sponge. Strong every way. Looks cool in the preview.' },
  // Lightning is in the 4.13.2 fdmprinter.def.json too (checked 2026-09-26, docs/ENGINE_OPTIONS.md).
  // Not yet test-printed.
  { id: 'lightning', label: 'Lightning', blurb: 'Tree-like, only holds up the top. Fastest and lightest, but weak.' },
];

export const SUPPORT_CHOICES = [
  { id: 'none', label: 'None', blurb: 'No supports. Fine if nothing hangs out in the air.' },
  { id: 'buildplate', label: 'Touching build plate', blurb: 'Tree supports grow only from the bed. The class default. Easy to snap off.' },
  { id: 'everywhere', label: 'Everywhere', blurb: 'Tree supports can also grow from your model. For tricky shapes. Harder to clean.' },
];

export const ADHESION_CHOICES = [
  { id: 'skirt', label: 'Skirt', blurb: 'A line drawn around your model to get the plastic flowing. The class default.' },
  { id: 'brim', label: 'Brim', blurb: 'A flat rim stuck to the edge of your model, like a hat brim. Helps tall or tiny parts stay down. Peel it off after.' },
  { id: 'raft', label: 'Raft', blurb: 'A thick plastic mat printed under your whole model. Grips best for warped or wobbly bottoms, but uses more plastic and leaves a rougher underside. Peel it off after.' },
  { id: 'none', label: 'None', blurb: 'Nothing extra. The printer starts straight on your model, so the first line may be thin. Only for quick tests.' },
];

// Recommended shows these two as buttons; Custom has all four.
export const SIMPLE_ADHESION = ['skirt', 'brim'];

// Recommended shows these layer heights; Custom has all three (Fine detail is for the few who need it).
// The Neptune's three are Dalton's own profiles: all three in Recommended.
export const SIMPLE_QUALITIES = ['high_speed', 'standard', 'neptune_everyday', 'neptune_everyday_020', 'neptune_parts', 'neptune_minis', 'n4plus_minis', 'n4plus_detail', 'n4plus_standard', 'n4plus_terrain', 'n2_minis', 'n2_detail', 'n2_standard', 'n2_terrain', 'rep_detail', 'rep_standard', 'rep_quick', 'dv_detail', 'dv_standard', 'dv_quick'];

export const WALL_CHOICES = [
  { id: 2, label: '2 walls (1.0 mm)', blurb: 'The class default.' },
  { id: 3, label: '3 walls (1.5 mm)', blurb: 'Tougher outside. Takes a little longer.' },
  { id: 4, label: '4 walls (2.0 mm)', blurb: 'Very tough outside, for parts that get screwed or snapped.' },
];

/** WALL_CHOICES with the wall thickness of one printer's line width (0.42 mm on the Neptune). */
export function wallChoicesFor(printerId) {
  const w = printerById(printerId).wallMm;
  return WALL_CHOICES.map((c) => ({ ...c, label: `${c.id} walls (${+(c.id * w).toFixed(2)} mm)` }));
}

// The class defaults. From the class profile current_lulzbot_9_18 (tree supports touching the
// plate, 20% infill, skirt, 2 walls; grid is Cura LE's LulzBot default pattern), except the layer
// height: LulzBot's Standard profile instead of the class profile's High Detail (Dalton 2026-09-26:
// most prints do not need fine detail).
export const CLASS_DEFAULTS = Object.freeze({
  printer: 'workhorse',
  material: 'polylite_pla',
  quality: 'standard',
  infillDensity: 20,
  infillPattern: 'grid',
  walls: 2,
  support: 'buildplate',
  supportAngle: 60,
  adhesion: 'skirt',
});

export const INFILL = { min: 0, max: 100, step: 5 };

// Support overhang angle, measured from straight up. Cura LE warns below 40° (lulzbot.def.json);
// past 80° almost nothing gets support and overhangs droop.
export const SUPPORT_ANGLE = { min: 40, max: 80, step: 5 };

// Tree supports are always hollow: 0% support infill (Dalton's rule, 2026-09-25). Not a setting.
export const TREE_SUPPORT_INFILL = 0;

// Every student setting, in panel order. `section` groups them in Custom mode.
export const SETTINGS = [
  {
    id: 'quality', section: 'quality', label: 'Layer height', kind: 'choice',
    options: QUALITIES.map((q) => ({ id: q.id, label: `${q.layerMm.toFixed(2)} mm · ${q.label}`, blurb: q.blurb })),
    help: 'How thick each layer of plastic is. Thin layers look smoother but take longer.',
  },
  {
    id: 'walls', section: 'walls', label: 'Wall count', kind: 'choice', options: WALL_CHOICES,
    help: 'How many outlines go around the outside of your model. More walls make it stronger.',
  },
  {
    id: 'infillDensity', section: 'infill', label: 'Infill density', kind: 'range', unit: '%', tickStep: 20, ...INFILL,
    help: 'How full the inside is. 0% is hollow, 100% is solid. 15 to 25% is right for most prints.',
  },
  {
    id: 'infillPattern', section: 'infill', label: 'Infill pattern', kind: 'choice', options: INFILL_PATTERNS,
    help: 'The shape printed inside your model.',
  },
  {
    id: 'support', section: 'support', label: 'Tree supports', kind: 'choice', options: SUPPORT_CHOICES,
    help: 'Supports hold up parts that hang in the air, like a chin or an arm. They are shown red on your model.',
  },
  {
    id: 'supportAngle', section: 'support', label: 'Support overhang angle', kind: 'range', unit: '°', tickStep: 10, ...SUPPORT_ANGLE,
    help: 'Parts that lean further than this from straight up get supports. A smaller angle means more supports (safer, more plastic). A bigger angle means fewer supports (faster, but overhangs may droop). Watch the red on your model change.',
  },
  {
    id: 'adhesion', section: 'adhesion', label: 'Build plate adhesion', kind: 'choice', options: ADHESION_CHOICES,
    help: 'Helps the first layer stick to the bed.',
  },
];

export const SECTIONS = [
  // Only shown when the teacher allows more than one printer (web/src/settings-panel.js).
  { id: 'printer', label: 'Printer', icon: '🖨' },
  { id: 'material', label: 'Material', icon: '🧵' },
  { id: 'quality', label: 'Quality', icon: '▤' },
  { id: 'walls', label: 'Walls', icon: '▢' },
  { id: 'infill', label: 'Infill', icon: '▦' },
  { id: 'support', label: 'Support', icon: '⟟' },
  { id: 'adhesion', label: 'Build plate adhesion', icon: '▭' },
];

// Shown greyed out with a lock. Temperatures follow the layer height's Cura quality profile
// (High Detail matches the school G-code, docs/HARDWARE.md). The server never reads these: the
// frozen profile files are the only source.
export function lockedRows(settings) {
  if (isCura512(settings?.printer)) return neptuneLockedRows(settings);
  const q = qualityById(settings?.quality);
  const m = materialById(settings?.material);
  const [nozzle, first] = m.nozzle[q.id];
  return [
  { section: 'Material', rows: [
    ['Filament', `${m.name}, 2.85 mm`],
    ['Nozzle temperature', `${nozzle} °C (${first} °C first layer)`],
    ['Bed temperature', `${m.bed[1]} °C (${m.bed[0]} °C first layer)`],
  ] },
  { section: 'Speed', rows: [
    ['Print speed', 'Set by the layer height you pick'],
    ['First layer', 'Slow, so it sticks'],
  ] },
  { section: 'Cooling', rows: [
    ['Part fan', 'Off on layer 1, full from layer 5'],
  ] },
  { section: 'Printer', rows: [
    ['Start', 'Wipe nozzle, probe bed, prime'],
    ['End', 'Cool bed to 35 °C, present the print'],
  ] },
  ];
}

// A Neptune's rows come from its Cura profiles and Elegoo's Cura 5.12 files.
function neptuneLockedRows(settings) {
  const p = printerById(settings?.printer);
  const q = qualityById(settings?.quality, p.id);
  return [
  { section: 'Material', rows: [
    ['Filament', `${p.material}, ${p.filamentMm} mm`],
    ['Nozzle temperature', `${q.nozzleC} °C (${q.firstLayerNozzleC} °C first layer)`],
    ['Bed temperature', p.bedC == null ? 'Not heated (the raft holds the print)' : `${p.bedC} °C`],
  ] },
  { section: 'Speed', rows: [
    ['Print speed', `From the ${q.curaName} profile`],
    ['First layer', 'Slow, so it sticks'],
  ] },
  { section: 'Cooling', rows: [
    ['Part fan', `Off on layer 1, ${q.fan} from layer ${q.fanFullLayer}`],
  ] },
  { section: 'Printer', rows: [
    ['Start', p.startText],
    ['End', p.endText],
  ] },
  ];
}

const byId = (list, id) => list.find((o) => o.id === id);

/** A quality by id; one that is missing or belongs to another printer gives that printer's default. */
export function qualityById(id, printerId) {
  const q = byId(QUALITIES, id);
  if (printerId === undefined) return q ?? byId(QUALITIES, CLASS_DEFAULTS.quality);
  const pid = printerById(printerId).id;
  return q && (q.printer ?? 'workhorse') === pid ? q : byId(QUALITIES, defaultQualityFor(pid));
}

/**
 * Check a settings object from the browser. Unknown keys are dropped; any known key with a value
 * that is not allowed is an error (never silently fixed, so a bug shows up instead of printing
 * something the student did not pick). Missing keys take the class default.
 * @returns {{ ok: true, settings: object } | { ok: false, errors: string[] }}
 */
export function validateSettings(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['settings must be an object'] };
  }
  const settings = { ...CLASS_DEFAULTS };
  const errors = [];
  for (const def of SETTINGS) {
    if (!(def.id in input)) continue;
    const value = input[def.id];
    if (def.kind === 'choice') {
      const option = def.options.find((o) => o.id === value);
      if (option) settings[def.id] = option.id;
      else errors.push(`${def.id}: not one of the choices`);
    } else if (def.kind === 'range') {
      const okNumber = typeof value === 'number' && Number.isInteger(value);
      if (okNumber && value >= def.min && value <= def.max && (value - def.min) % def.step === 0) {
        settings[def.id] = value;
      } else {
        errors.push(`${def.id}: must be ${def.min} to ${def.max} in steps of ${def.step}`);
      }
    }
  }
  if ('material' in input) {
    if (MATERIALS.some((m) => m.id === input.material)) settings.material = input.material;
    else errors.push('material: not one of the choices');
  }
  if ('printer' in input) {
    if (PRINTERS.some((p) => p.id === input.printer)) settings.printer = input.printer;
    else errors.push('printer: not one of the choices');
  }
  // A layer height belongs to one printer. Left out: that printer's default. Another printer's: wrong.
  if (!('quality' in input)) settings.quality = defaultQualityFor(settings.printer);
  else if ((qualityById(settings.quality).printer ?? 'workhorse') !== settings.printer) errors.push('quality: not a layer height of that printer');
  return errors.length ? { ok: false, errors } : { ok: true, settings };
}

/**
 * The student's choices as Cura setting keys, layered on top of the frozen quality profile by the
 * slicer (Phase 1). Only these keys ever come from the student.
 */
export function toCuraOverrides(settings) {
  const s = { ...CLASS_DEFAULTS, ...settings };
  const supportOn = s.support !== 'none';
  const neptune = isCura512(s.printer);
  const out = {
    // A Neptune's profile goes by its id (container/server.py checks it against that printer's list).
    quality_type: neptune ? qualityById(s.quality, s.printer).id : qualityById(s.quality).curaName.toLowerCase(),
    wall_line_count: s.walls,
    infill_sparse_density: s.infillDensity,
    infill_pattern: s.infillPattern,
    support_enable: supportOn,
    support_structure: 'tree',
    support_type: s.support === 'everywhere' ? 'everywhere' : 'buildplate',
    support_infill_rate: TREE_SUPPORT_INFILL,
    support_angle: s.supportAngle,
    adhesion_type: s.adhesion,
    material: neptune ? (printerById(s.printer).curaMaterial ?? 'generic_pla_175') : materialById(s.material).id,
  };
  // Only for the Neptunes, so a Workhorse request is exactly what an older slicer expects.
  if (neptune) out.printer = printerById(s.printer).id;
  return out;
}

/** Short summary for the settings header, like Cura's "Fine detail · 20% · Tree · Skirt". */
export function summarize(settings) {
  const s = { ...CLASS_DEFAULTS, ...settings };
  const neptune = isCura512(s.printer);
  const q = qualityById(s.quality, s.printer);
  let support = s.support === 'none' ? 'No support' : 'Tree support';
  if (s.support === 'everywhere') support += ' everywhere';
  if (s.support !== 'none' && s.supportAngle !== CLASS_DEFAULTS.supportAngle) support += ` ${s.supportAngle}°`;
  const adhesion = s.adhesion === 'none' ? 'No skirt' : byId(ADHESION_CHOICES, s.adhesion).label;
  const m = materialById(s.material);
  if (neptune) return `${printerById(s.printer).short} · ${q.label} ${q.layerMm.toFixed(2)} mm · ${s.infillDensity}% · ${support} · ${adhesion}`;
  return `${m.suffix ? `${m.label.replace(/ \(.*\)$/, '')} · ` : ''}${q.layerMm.toFixed(2)} mm · ${s.infillDensity}% · ${support} · ${adhesion}`;
}

export function isClassDefault(settings, defaults = CLASS_DEFAULTS) {
  return Object.keys(CLASS_DEFAULTS).every((k) => settings[k] === defaults[k]);
}

// Model limits the Worker enforces before any slicing (PLAN.md §4). Teacher-set later.
export const LIMITS = {
  maxUploadBytes: 40 * 1024 * 1024,
  // A file the page opens (Dalton, 2026-11-30: an 85 MB STL was refused at the old 80 MB). One with more
  // triangles than maxTriangles is simplified in the browser (web/src/simplify.js), so the plate sent
  // to the slicer stays under maxUploadBytes. 150 MB of binary STL is 3M triangles: about 400 MB of
  // memory while it opens, which a Chromebook can spare.
  maxOpenBytes: 150 * 1024 * 1024,
  // For the whole plate. 40 MB of binary STL at 50 bytes per triangle is ~838k; keep under it.
  maxTriangles: 800_000,
  // No cap on how many objects (Dalton, 2026-11-12): a plate is limited only by detail and size.
  maxNameLength: 24,
  // A whole G-code file name, without ".gcode". Short names are easier to find on the printer screen.
  maxFileNameLength: 30,
};

/** Student name → safe file name part: lowercase letters, digits, dashes. */
export function safeNamePart(text, fallback = 'model', max = LIMITS.maxNameLength) {
  const cleaned = String(text ?? '')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, max)
    .replace(/-$/, '');
  return cleaned || fallback;
}

/**
 * The file name for the SD card. The student's own name for the file if they typed one, else
 * "student-model". Always plain letters, digits and dashes, and it always ends in ".gcode" (".makerbot"
 * for the Replicator+).
 */
export function gcodeFileName(custom, student, model, material, printer) {
  // Neptune files end in -n3pro / -n4plus / -n2: 1.75 mm G-code must never go into a 2.85 mm Workhorse by mistake.
  // The Replicator+'s end in -rep and are .makerbot files (fileExtFor); the da Vinci's end in -dv.
  const suffix = printerById(printer).fileSuffix ?? materialById(material).suffix;
  const ext = fileExtFor(printer);
  const withSuffix = (base) => {
    if (!suffix || base.endsWith(`-${suffix}`)) return base;
    return `${base.slice(0, LIMITS.maxFileNameLength - suffix.length - 1).replace(/-$/, '')}-${suffix}`;
  };
  const own = safeNamePart(String(custom ?? '').replace(/\.(gcode|makerbot)$/i, ''), '', LIMITS.maxFileNameLength);
  if (own) return `${withSuffix(own)}.${ext}`;
  const who = safeNamePart(student, '');
  const what = safeNamePart(model, 'model');
  return `${withSuffix(safeNamePart(`${who ? `${who}-` : ''}${what}`, 'model', LIMITS.maxFileNameLength))}.${ext}`;
}

// ---- The teacher's class setup (stored in KV, set on /teacher/) -------------------------------
// The teacher picks which settings students may change and what every setting starts at. A
// setting students may not change is locked to the teacher's value: the page shows it greyed out
// and the Worker refuses a request that changed it.

export const MAX_CLASS_MESSAGE = 160;

// Longest print the teacher allows, in minutes (0 = no limit). A short list, like every setting.
export const PRINT_LIMITS = [0, 30, 45, 60, 90, 120, 180, 240, 300, 480];

export const DEFAULT_CLASS_CONFIG = Object.freeze({
  // Everything open by default, so the site works the same before a teacher ever saves.
  open: Object.freeze(Object.fromEntries(SETTINGS.map((d) => [d.id, true]))),
  defaults: CLASS_DEFAULTS,
  message: '',
  maxPrintMinutes: 0,
  // Students may copy their file onto the printer's SD card over USB (web/src/printer-usb.js).
  usbCopy: true,
  // Which filaments students may pick (MATERIALS ids). PLA only until the teacher adds more.
  materials: Object.freeze(['polylite_pla']),
  // Which printers students may pick (PRINTERS ids). The Workhorse only, until a teacher ticks the
  // Neptune 3 Pro (Dalton, 2026-11-28).
  printers: Object.freeze(['workhorse']),
});

/** 150 -> "2 h 30 min", 45 -> "45 min". */
export function formatMinutes(minutes) {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/**
 * Check a class setup from the teacher page (or from KV). Same rule as student settings: anything
 * off the lists is an error, never fixed up.
 * @returns {{ ok: true, config: object } | { ok: false, errors: string[] }}
 */
export function validateClassConfig(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['must be an object'] };
  const errors = [];
  const open = { ...DEFAULT_CLASS_CONFIG.open };
  if (input.open !== undefined) {
    if (input.open === null || typeof input.open !== 'object' || Array.isArray(input.open)) errors.push('open: must be an object');
    else {
      for (const def of SETTINGS) {
        if (!(def.id in input.open)) continue;
        if (typeof input.open[def.id] === 'boolean') open[def.id] = input.open[def.id];
        else errors.push(`open.${def.id}: must be true or false`);
      }
    }
  }
  let defaults = { ...CLASS_DEFAULTS };
  if (input.defaults !== undefined) {
    const d = validateSettings(input.defaults);
    if (d.ok) defaults = d.settings;
    else errors.push(...d.errors.map((e) => `defaults.${e}`));
  }
  let message = '';
  if (input.message !== undefined) {
    if (typeof input.message !== 'string') errors.push('message: must be text');
    else message = input.message.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (message.length > MAX_CLASS_MESSAGE) errors.push(`message: at most ${MAX_CLASS_MESSAGE} characters`);
  }
  let maxPrintMinutes = 0;
  if (input.maxPrintMinutes !== undefined) {
    if (PRINT_LIMITS.includes(input.maxPrintMinutes)) maxPrintMinutes = input.maxPrintMinutes;
    else errors.push('maxPrintMinutes: not one of the choices');
  }
  let usbCopy = DEFAULT_CLASS_CONFIG.usbCopy;
  if (input.usbCopy !== undefined) {
    if (typeof input.usbCopy === 'boolean') usbCopy = input.usbCopy;
    else errors.push('usbCopy: must be true or false');
  }
  let materials = [...DEFAULT_CLASS_CONFIG.materials];
  if (input.materials !== undefined) {
    const ids = MATERIALS.map((m) => m.id);
    if (!Array.isArray(input.materials) || !input.materials.length || input.materials.some((m) => !ids.includes(m))) {
      errors.push('materials: pick at least one of the listed materials');
    } else materials = ids.filter((id) => input.materials.includes(id));
  }
  // The class default material must be one students may use.
  if (!materials.includes(defaults.material)) defaults = { ...defaults, material: materials[0] };
  let printers = [...DEFAULT_CLASS_CONFIG.printers];
  if (input.printers !== undefined) {
    const ids = PRINTERS.map((p) => p.id);
    if (!Array.isArray(input.printers) || !input.printers.length || input.printers.some((p) => !ids.includes(p))) {
      errors.push('printers: pick at least one of the listed printers');
    } else printers = ids.filter((id) => input.printers.includes(id));
  }
  // The class default printer must be one students may use (and its layer height that printer's).
  if (!printers.includes(defaults.printer)) defaults = { ...defaults, printer: printers[0], quality: defaultQualityFor(printers[0]) };
  return errors.length ? { ok: false, errors } : { ok: true, config: { open, defaults, message, maxPrintMinutes, usbCopy, materials, printers } };
}

/** Student settings checked against the class setup: locked settings must equal the teacher's. */
export function checkAgainstClass(settings, config) {
  const printer = settings.printer ?? CLASS_DEFAULTS.printer;
  const locked = SETTINGS.filter((d) => !config.open[d.id] && settings[d.id] !== lockedValue(d.id, config, printer)).map((d) => d.label);
  // The material list is the Workhorse's filaments; the Neptune always prints Generic PLA 1.75.
  if (printer === 'workhorse' && !(config.materials ?? DEFAULT_CLASS_CONFIG.materials).includes(settings.material ?? CLASS_DEFAULTS.material)) locked.push('Material');
  if (!(config.printers ?? DEFAULT_CLASS_CONFIG.printers).includes(printer)) locked.push('Printer');
  return locked;
}

/** The value a locked setting must have. A locked layer height on a printer other than the class
 * default's means that printer's own default layer height. */
function lockedValue(id, config, printer) {
  if (id === 'quality' && printer !== (config.defaults.printer ?? CLASS_DEFAULTS.printer)) return defaultQualityFor(printer);
  return config.defaults[id];
}

/** A student's saved settings, with every locked setting put back to the teacher's value. */
export function applyClassLocks(settings, config) {
  const out = { ...config.defaults, ...settings };
  const printers = config.printers ?? DEFAULT_CLASS_CONFIG.printers;
  if (!printers.includes(out.printer)) out.printer = printers.includes(config.defaults.printer) ? config.defaults.printer : printers[0];
  out.printer ??= CLASS_DEFAULTS.printer;
  out.quality = qualityById(out.quality, out.printer).id;
  for (const d of SETTINGS) if (!config.open[d.id]) out[d.id] = lockedValue(d.id, config, out.printer);
  const allowed = config.materials ?? DEFAULT_CLASS_CONFIG.materials;
  if (!allowed.includes(out.material)) out.material = allowed.includes(config.defaults.material) ? config.defaults.material : allowed[0];
  return out;
}
