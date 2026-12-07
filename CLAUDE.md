# CLAUDE.md

Kid-safe web slicer for the classroom LulzBot Workhorse. Read PLAN.md first. The student page (an
"online Cura") is built; the slicing engine is not. The engine will reuse uploadmylaser's Worker +
Container skeleton (`Desktop\uploadmylaser\uploadmylaser`).

## Layout
- `shared/settings.js`: **the one list of what students may change** (layer height, infill,
  pattern, walls, tree supports, adhesion) plus the class defaults and the greyed-out locked rows.
  Imported by the page and by the Worker, which refuses anything not on the lists.
- `web/`: the student page, built by Vite into `public/` (gitignored). No framework; three.js for 3D.
  - `src/viewer.js`: the bed, models, camera, drag, rotate / lay flat / mirror / scale, rotate
    rings (15° snap), multi-select (Ctrl + click, Ctrl + A), undo history, overhang shading, and
    `exportPlateSTL()` (printer coordinates, front-left corner = 0,0). With `?debug` in the address,
    `window.umm = { viewer, panel }` for browser tests.
  - `src/settings-panel.js`: Recommended / Custom settings card and hover help.
  - `src/main.js`: tools, object list, Slice / result card, keyboard, drag and drop.
  - `teacher/index.html` + `src/teacher.js`: the teacher page (sign-in, slicing window + class phrase,
    which settings are locked, class defaults, print-time limit, note, slicer warm-up).
  - `src/printer-usb.js`: "Copy to printer (USB)": writes the G-code onto the printer's SD card with
    M28/M29 (never prints, never deletes). Lines go out only after "Writing to file"; the copy stops if
    the printer restarts. Tests: `test/printer-usb.test.mjs`, `test/browser/usbcopy.test.mjs`.
  - `usb-test/index.html` + `src/usb-test.js`: read-only printer USB test (Web Serial; only M115,
    M105, M27, M20 can be sent). Plan for print-from-USB: docs/USB_PRINTING.md.
  - `src/loaders.js`: STL / OBJ / 3MF → triangle soup, and the sample model.
  - `src/simplify.js`: a file over the triangle cap (shared/settings.js LIMITS.maxTriangles, 800k for the
    whole plate) is simplified in the browser to fit, instead of refused (Dalton, 2026-11-30: an 85 MB,
    1.7M-triangle STL). meshoptimizer (MIT, exact version, WebAssembly; loaded on demand as its own chunk)
    with RegularizeLight + `dropFins` (no back-to-back folds). Refused as before when the shape would move
    over 0.5% of the model's size or under 20,000 triangles of room are left on the plate. Files open up to
    LIMITS.maxOpenBytes (150 MB); the plate sent to the slicer stays under maxUploadBytes (40 MB). The CSP
    has `'wasm-unsafe-eval'` for it (WebAssembly only, never JS eval; worker test checks both).
    Tests: `test/simplify.test.mjs`, `test/browser/bigfile.test.mjs` (optional 2nd arg: your own big STL).
  - `src/plate-store.js`: keeps the plate in IndexedDB so a reloaded tab gets it back.
  - `src/mesh-health.js`: open / over-shared edge check ("holes" flag), run once per model in idle.
  - `src/image-plate.js`: Picture to plate (left-bar Picture button, key I, or open a PNG/JPG): raised,
    engraved or lithophane, as one closed heightfield shell, all in the browser. A standing lithophane gets
    a foot (overlaps the panel; Cura's meshfix_union_all joins them) and never thickens more than 40° from
    upright going up, so tree supports never land on the picture. Tests: `test/image-plate.test.mjs`,
    `test/browser/picture.test.mjs`.
  - `src/gcode.js`: reads Cura G-code (`;LAYER:`, `;TYPE:`) into printed lines per type and layer
    for the Preview tab. Tested against the school Benchy (`test/gcode.test.mjs`). Opening a
    `.gcode` file previews it; a real slice result will preview the same way.
  - `public/`: icons, manifest, `theme-boot.js` (copied as-is into the build).
- `src/worker.js`: http → https, www → apex, security headers + CSP, `/api/health`,
  `/api/class` (public class setup), `/api/teacher/class` (GET/PUT, needs `x-teacher-key`), and
  `/api/slice` (checks settings, the teacher's locks, the STL and limits, then answers 501 until
  the engine exists). Class setup lives in KV `uploadmymodel-CLASS_KV` under the key `class`.
  `TEACHER_SESSION_KEY` and `TEACHER_KEY` are Worker secrets; for local dev put throwaway ones in `.dev.vars`.
- Teacher accounts (Dalton 2026-10-30): `src/teachers.ts` (server) and `web/src/teacher-account.ts` + `.css`
  (teacher page) are the SAME files on all four uploadmy sites: change one, copy to all four. Each teacher picks
  their own password (start code first); only Dalton's account (`ACCOUNT_MANAGERS` in `src/teachers.ts`, plus the emergency shared key) may add or remove teachers or make start codes (Dalton 2026-11-13); accounts live in the shared `TEACHERS_KV` namespace, sessions are signed
  with this site's `TEACHER_SESSION_KEY` secret and sent as `x-teacher-key`. The old shared `TEACHER_KEY`(_2) secrets
  were deleted on 2026-11-12 (Dalton); sign-in is accounts only. To get in with no working account, put a
  `TEACHER_KEY` secret back for a moment, sign in with it as "Shared key", fix the account, then delete it again. Teacher changes are logged with the name (`logChange`, "Recent changes").
- `scripts/make-icons.mjs`: draws the icon. Edit the icon there, never `web/public/icon.svg` by hand.
- `docs/HARDWARE.md`: printer and slicer facts, each with its source.
- `docs/ENGINE_OPTIONS.md` + `engine/`: the CuraEngine spike. `engine/resolve.py` does Cura's
  setting formulas from the school version's files (`engine/res4132/`, never edit them);
  `engine/run.py` slices with CuraEngine. `engine/test_resolve.py` checks against the reference.
- `container/`: the slicer service (CuraEngine 4.13.2 from the official AppImage + resolver +
  `server.py`). LIVE since 2026-09-26 as a Cloudflare Container (`src/index.js` SlicerContainer,
  `wrangler.jsonc`: 2 vCPU / 6 GiB since 2026-12-05 (was 1 / 3), 2 slicers, sleepAfter 1m; `OMP_NUM_THREADS` in
  the Dockerfile must equal the vCPUs). `npm run deploy` rebuilds and pushes
  the image when it changes. Locally the Worker uses `SLICER_URL` (`.dev.vars`) instead, and
  `npm run dev` runs with `--enable-containers=false` (Windows cannot run containers in wrangler).
  Container time costs money: never loosen the class gate or the rate limits.
  After deploying slicer changes: (1) read the END of the deploy output and check
  `npx wrangler containers info a03c4da0-c29e-48ea-a202-269781865e5e` shows a NEW image digest
  (a Docker hiccup can skip the push silently; just run `npx wrangler deploy` again); (2) a running
  slicer keeps its old image until it sleeps (2 min without requests), so wait before testing, and
  change the Worker and slicer in a compatible order (slicer first when it must accept new values).
- `profiles/current_lulzbot_9_18.json`: the class profile, decoded from the school G-code footer.
- `test/golden/*.gcode`: real G-code sliced by school Cura. Stored byte for byte (`-text`).
- `test/*.test.mjs`: settings, server, line and G-code reader checks (`npm test`);
  `python container/test_server.py`: the slicer's time budget.
- `test/browser/`: ~100 browser checks with playwright-core + installed Chrome (`npm run dev`, then
  `npm run test:browser`; live: `UMM_TEACHER_KEY=<key> npm run test:browser -- https://uploadmymodel.com/`,
  never the key as an argument: npm echoes it).
  `node test/browser/perf.test.mjs <base> 500000` times a big model with the CPU slowed 4x.

## Rules
- Printer facts are guesses until docs/HARDWARE.md says where they came from.
- School slices with Cura LE engine 4.13.2; the home PC has 4.13.17 with different start G-code.
  Our output must match the school version's start/end G-code byte for byte.
- Students must never be able to set temperatures, speeds, retraction, or start/end G-code. New
  student settings go in `shared/settings.js` only, as a list or a stepped range, with a test.
- Tree supports are always 0% support infill (Dalton's rule, confirmed 2026-09-26 knowing that
  school's 4.13.2 engine makes 0% branches hollow, about half of school's 15% support plastic).
  Not a student setting.
- Slicing is gated by the teacher (shared/slicing.js): an open window + class phrase in KV
  ("slicing"), checked before the upload is read, and only when a slicer is connected. Everything
  else on the site works without it. Never let a request reach the slicer outside the window.
- The phrase is guarded by numbers: suggested phrases are one of over 2^28 (`PHRASE_WORDS` x 90;
  kid-safe words only, see the comment there), a teacher's own can be any length (Dalton
  2026-09-28; the lockout below guards it), the compare is constant-time, and every /api/slice try counts against `SLICE_RATE_IP` BEFORE the compare. A
  school shares ONE public address: per-address limits (`SLICE_RATE_IP`, `API_RATE_IP`) must never
  be tighter than `SLICE_RATE_ALL` / what a full line polling every 2 s needs (Dalton's rule).
- Wrong-guess lockout (`src/lockout.js`, same on all sites): per DEVICE (x-client-id UUID; IP only
  when a request has none), so kids never lock out the class or teacher. Class phrase and teacher key
  counted apart: 5 wrong in a row lock 5 s, each further wrong doubles it (cap 300 s), a right answer
  clears it. Checked AFTER `SLICE_RATE_IP`, BEFORE the compare; Cache API, falls open.
  Teacher key and ARM password also count WRONG tries per address (`src/keyguard.js`,
  `WRONG_KEY_RATE_IP` 20/min; right keys never count): past it the address is refused for 60 s
  without comparing. `workers_dev` is off because the Cache API does nothing on workers.dev.
- Every slice needs the page's ticket (`x-slice-ticket`). The line only gives a slicer to a page
  that is still asking for its place, and frees a slot when the page stops asking or the browser
  goes away (`request.signal`, `enable_request_signal`). `LEASE_MS` = `SLICE_BUDGET_S` + 30 s.
- Locked-row temperatures follow the layer height's 4.13.2 quality file (`lockedRows()`).
- Every plate change goes through a `Viewer` method that calls `record()` (or `transaction()` for
  several steps), so Undo works. Never move, scale or turn a model's mesh directly from `main.js`.
- Overhang red uses the student's support overhang angle (`supportAngle`, class default 60°, LulzBot's
  Cura value), so red always means "will get support". The slider repaints live via 'preview' events.
- The third settings tab, "Assistant to the Regional Manager" (shared/arm.js), unlocks with the
  ARM_KEY Worker secret (never in this public repo). Its list is checked in the page, the Worker and
  the container (container/arm_values.json from scripts/arm-values.mjs; test/arm.test.mjs keeps them
  equal; the same script writes container/class_defaults.json, the slicer's warm-up settings). An
  ARM setting that changes a base setting has `overrides` (one id or a list): a teacher lock on that
  setting locks it too (page leaves it out, Worker refuses it). Never add temperatures, speeds, flow, cooling, retraction, travel or G-code to it. Colour
  change pauses: container/pause.py (Cura LE's Marlin M0 pause, not M600; parks away from the
  print, frees only the E motor, re-waits for the nozzle temperature, restores G92 E and M82/M83;
  tests: `python container/test_pause.py`). The container refuses
  any file that moves outside 280 x 280 x 285 mm. Real-engine check: node container/test-arm.mjs.
- Materials (shared/settings.js MATERIALS: PolyLite PLA, PolyLite PETG, PolyFlex TPU95): only a NAME
  goes to the slicer; temperatures/speeds/start G-code come from LulzBot's own material + Workhorse SE
  quality files (engine/resolve.py MATERIALS). The teacher ticks which ones students may pick (class
  setup `materials`, PLA only by default); the file name ends in -petg / -tpu. The page's temperature
  rows are copied from a real slice: re-check them if the engine files change. Deploy the slicer
  before (or with) a Worker that sends `material`: an old slicer refuses the key.
- Elegoo Neptune 3 Pro (Dalton's home printer, 2026-11-28; shared/settings.js `NEPTUNE`, `PRINTERS`):
  a second printer students see only when the teacher ticks it (class setup `printers`, Workhorse only by
  default). It slices with **CuraEngine 5.12.0** (the home PC's Cura; Linux AppImage in the Dockerfile,
  started through `container/run-engine-512.sh`), Cura 5.12's own Elegoo files (`engine/res512/`, never
  edit) and Dalton's own Cura profiles (`profiles/neptune/`: qq_fowler = Everyday at 0.15 or 0.20 (he runs both;
  0.20 = the same profile with layer_height 0.2 in the user layer), fowler_parts_v1 = Parts,
  fowler_minis_v1 = Minis, plus 2 support walls and Z hop in its `NEPTUNE_PROFILES` user layer since
  2026-12-05: tree trunks broke loose mid-print, +5% print time; `engine/resolve.py resolve_neptune`). Generic PLA 1.75 only, bed 235 x 235 x
  280 (page, Worker and container all check it), Elegoo's default start G-code (Dalton's pick), files end
  in `-n3pro`. No ARM tab, colour pauses or USB copy on it (written for the Workhorse). Toward the
  slicer a Neptune request carries `printer: "neptune3pro"` and the profile id as `quality_type`; a
  Workhorse request is unchanged. Checked against Dalton's own Cura 5.12 G-code of the same model
  (engine/res512/SOURCE.md); `engine/test_resolve.py` keeps all three profiles equal to
  `engine/reference/resolved_neptune_*_512.json`. The slicer image is Debian 13 (trixie) since then:
  CuraEngine 5.12 needs GCC 13's libstdc++. Tests: `test/neptune.test.mjs`, `test/browser/neptune.test.mjs`.
- Elegoo Neptune 4 Plus (Dalton's friend's printer, 2026-12-04; shared/settings.js `NEPTUNE4PLUS`): a
  third printer, the same kind as the 3 Pro (`engine: 'cura512'`; `isCura512()` instead of checking the
  3 Pro's id; `engine/resolve.py CURA512_PRINTERS` + `resolve_cura512(printer, profile)`). Four profiles
  written for him (Warhammer 40k): `n4plus_minis` (0.08 mm, the default), `n4plus_detail` (0.12 mm,
  vehicles and detailed terrain), `n4plus_standard` (0.16 mm, everyday prints) and `n4plus_terrain` (0.2 mm). Each mode is a whole preset (`presets` on the
  QUALITIES entry, `presetsFor`): picking it sets support placement + angle, walls, infill and adhesion
  (settings-panel.js `withPresets`), because the student's choices go on top of the profile and the
  class defaults (60°, 2 walls, 20% grid) would otherwise replace them (Dalton 2026-12-05). The 3 Pro's
  modes have presets too: Dalton's own profile values (supports everywhere 45°, gyroid; Parts brim), except
  Minis, which keeps the class choices it printed "amazing" minis with (Dalton 2026-12-05: leave it as is). Profiles in
  `profiles/neptune4plus/umm_n4plus_*`. His own Neptune4Plus_PLA_Miniature_0.08 (read from his G-code's
  settings block) stays in that folder as a record only: Dalton called it bad (1.2 mm tree branches).
  Bed 330 x 330 x 387 with a 4 mm no-go border (edge margin 9), files end in
  `-n4plus`, its own teacher-page box. Its start G-code heats itself, so `engine/run.py` decides the
  engine's heat-up lines like Cura 5.12 (`material_*_temp_prepend` from the start G-code) and works out
  Cura 5 sums like `Y{machine_depth - 5}` (only for the 5.12 printers). Checked against his G-code:
  engine/res512/SOURCE.md. References `engine/reference/resolved_n4plus_*_512.json`.
- Elegoo Neptune 2 (Matt's, the 4 Plus owner, 2026-12-05; shared/settings.js `NEPTUNE2`): a `cura512`
  printer built blind (no G-code from his printer yet). Cura 5.12's `elegoo_neptune_2` with Elegoo's
  global-only quality files (`res512/quality/elegoo_neptune_2`; draft is copied but unused) under the
  4 Plus's four modes (Dalton: "do the same 4 settings"): `profiles/neptune2/umm_n2_{minis,detail,
  standard,terrain}` (0.08 / 0.12 / 0.16 / 0.2, on Elegoo fine / fine / normal / normal; Minis default). `CURA512_PRINTERS["neptune2"]` has
  `definition_changes`: the real 220 x 220 x 250 (Cura's file says 235 x 235 x 260) and machine motion
  1000 / jerk 8 (else the engine puts Cura's 4000 / 20 back before the end move). Every mode: accel
  1000 (first layer 500, travel 1000), jerk 8, Bowden retraction 6 mm at 45 mm/s, Z hop only over
  parts, the 4 Plus support recipe (2 walls, brim, roof, 3-4 mm branches), wall_0_inset 0 (Elegoo's
  Normal has 0.2), bed 60; 200/205 °C (Minis, Detail), 205/210 (Standard, Terrain); outer walls
  20/25/30/35 mm/s, about half the 4 Plus's speeds. Presets = the 4 Plus's. Files end in `-n2`. References `resolved_n2_*_512.json`.
- MakerBot Replicator+ (the school's, 2026-12-05; shared/settings.js `REPLICATORPLUS`): a fourth
  `cura512` printer, built blind (no real printer or sample file checked yet). Cura 5.12 supports it
  itself (`ultimaker_replicator_plus`, Smart Extruder+ `mk13`, UltiMaker PLA 1.75 at 215 °C from the
  material file's Replicator+ section), so the stack is exactly Cura's: UltiMaker's one quality layer
  (draft, 0.2 mm, `res512/quality/ultimaker_replicator_plus`) under our three profiles
  `profiles/replicatorplus/umm_rep_*`: Detail 0.10 (MakerBot's finest rated layer; 60 mm/s, outer wall 0.35 mm at 20 mm/s,
  curve smoothing 0.25/0.02, small features at half speed), Standard (UltiMaker's values unchanged),
  Quick 0.28 (65 mm/s, outer wall 40). Every mode presets a raft (the plate is not heated) and tree
  supports from the plate. Differences from the Neptunes: `machine_center_is_zero` (the engine's moves
  run -147.5..147.5 x -97.5..97.5; server.py `outside_build_volume(..., centre_zero=True)`), and the
  printer reads a **.makerbot** file, not G-code: `container/makerbot.py` packs it like Cura's
  MakerbotWriter (meta.json, print.jsontoolpath from UltiMaker's pyDulcificum taken from the same Cura
  AppImage (Python 3.12 build, Dockerfile), 7 preview PNGs drawn from the G-code, slicemetadata.json).
  pyDulcificum drops M140/M190 (no bed heater); the printer heats from meta.json. Files end in
  `-rep.makerbot`, carried on a **USB stick** (`fileExtFor`, `storageFor`: the page's wording, the save
  dialog and the eject reminder follow). The page previews the tool path (web/src/gcode.js
  `jsonToolpathToGcode`, read in 4 MB pieces; the slicer's `x-raft-layers` header says how many raft
  layers come first). Bed 295 x 195 x 165, edge margin 10 (raft 6.5). References
  `engine/reference/resolved_rep_*_512.json`; tests test/replicator.test.mjs, container/test_server.py.
- XYZ da Vinci **2.0A Duo** (Evan's, physics across the hall, 2026-12-06; shared/settings.js `DAVINCI`). Built
  as a 1.0A; 2026-12-07 Dalton read the label: "da Vinci 2.0A Duo", serial 3F20A, two nozzles, glass bed.
  Only nozzle 1 is used (Cura never selects T1). File header `machine = daVinciF20` (xyz.py); USB accepts
  dvF200A000 / dvF200B000 / daVinciF20 (and the 1.0 family). Plate 150 x 150 x 150 until measured: XYZ's
  quick guide says 15 x 20 x 20 cm W x D x H, miniMover says 200 x 200 x 150. Built
  blind ("build it blind", tested Monday with Dalton). XYZprinting left desktop printing in 2023, XYZware
  is gone, and Cura has no da Vinci, so it slices on Cura 5.12's own **Custom FFF printer**
  (`custom.def.json`, `custom_extruder_1`, unchanged in res512) with the da Vinci's machine values in
  definition_changes (`resolve.DAVINCI_MACHINE`: 150 x 150 x 150, heated bed, Marlin flavour, 1.75,
  0,0 front left), on Cura's generic quality files (`res512/quality/fdmprinter/draft|fast`). Three
  profiles `profiles/davinci/umm_dv_{detail,standard,quick}` (0.15 / 0.2 / 0.3, first layer 0.3; PLA
  205/210, bed 60; outer walls 18/20/25 mm/s, travel 100; retraction 2 mm at 30; brim preset; no
  accel/jerk commands). Start = Rick Carlino's da Vinci 1.0 Cura start (purge lines X3-5, moved to Y40-140 for the 150 plate),
  **no heat lines and Cura's heat prepend off** (2026-12-07 first print: homed, heated both nozzles itself,
  then sat 8 min on our M190/M109; the firmware heats from the cartridge chip), **no G28** (the printer homes itself). The firmware wants XYZ's header first and **no
  G0**: `container/xyz.py prepare()` (server.py PRINTERS `"xyz": True`). Files end in `-dv.gcode`.
  Two ways onto the printer: (1) the G-code on the microSD INSIDE the printer (on the main board
  behind the BACK panel, 2.0A owners say; the 1.0 prints SAMPLE01.gcode from the Demo menu; the old
  note that Dalton printed this way in 2025 was wrong); (2) the result card's da Vinci box
  (`davinciBox`, printer flag `xyzUsb`): web/src/davinci-usb.js sends the PLAIN G-code (CR LF, main.js
  `usbPrintOf`) with XYZware's v2 USB protocol (115200; XYZ_@3D:0 / 8 / 6 / 7 questions, XYZ_@3D:4,
  M1:MyTest line, 10236-byte frames + byte-sum word). NOT the .3w: the 2014 capture's "mystery" bytes
  00 00 B9 2E are minimal.gcode's byte sum, so XYZware sent text. "Save as a .3w" (xyz3w.js: zip +
  AES-128-CBC "@xyzprinting.com", miniMover layout) is only a file. Sending STARTS A PRINT
  (davinciSendDialog asks first); then the page watches (XYZ_@3D:8 every 3 s, `watch()`), and every
  log line also goes to /api/dvlog (Worker log only: `npx wrangler tail uploadmymodel --format json
  --search dvlog`). 2026-12-07 real sends of the .3w: `XYZ_@3D:0\n` answered at once (MDU:dvF200A000,
  FW_V:2.1.2, PROTOCOL:2), cartridges EE1 ABS 210/90 and EE2 ABS; no M1_OK (a second OFFLINE_OK
  instead); every frame `CheckSumOK:PN:0`; MCH_STATE 2 idle -> 3 after a send; PRN_STATE 1 heating
  (both nozzles to ~213, from the chip) then PRN 2 with WORK_PARSENT 100 at once at bed ~71: nothing
  to print in an encrypted file. Plain G-code is the fix, untested on the printer yet. Unknowns
  still: whether the firmware obeys the file's temperatures or the cartridge chip's, X/Y direction
  (print something lopsided), the chip's filament count, the real plate size, and whether the cold
  second nozzle drags on the print. Tests test/davinci.test.mjs,
  container/test_server.py DaVinciTest, test/browser/neptune.test.mjs; references `resolved_dv_*_512.json`.
- Use this app's own KV namespace when one is added. Never reuse uploadmycode's or uploadmylaser's.

## Commands
`npm run build`, `npm run dev` (build + wrangler dev), `npm run dev:web` (Vite, proxies /api to
:8787), `npm test`, `npm run test:browser`, `npm run deploy`, `npm run icons`.

Windows: run wrangler dev with `--ip 127.0.0.1 --local-upstream localhost`, or the Worker sees the
real domain and redirects. Local wrangler dev (4.127) also exits with "Network connection lost"
when a browser drops a request mid-flight (fast reload, test closing a page); just restart it. The
live site is not affected. After each `npm run build`, restart wrangler dev: it keeps serving the
old asset list and the new hashed JS file 404s.

## Code navigation: Serena (Dalton 2026-10-10)
Use the Serena MCP tools by default in this repo. Start with `activate_project` on this repo's root folder
(config in `.serena/project.yml`), then `get_symbols_overview` / `find_symbol` / `find_referencing_symbols`
to read, and `replace_symbol_body` / `replace_content` / `insert_*_symbol` to edit. Plain Read/Grep only for
non-code files or quick discovery.
