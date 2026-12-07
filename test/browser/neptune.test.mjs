// Elegoo Neptune 3 Pro (Dalton's home printer, 2026-11-28): no printer choice until the teacher allows
// it; with it, the bed, chip, layer heights, file name and the slice request follow the printer.
// With a teacher key (local dev + the Docker slicer), also one REAL Neptune slice through the Worker.
//   node test/browser/neptune.test.mjs [base] [teacher key]
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { BASE, CHROME, knowPhrase } from './lib.mjs';
const root = process.argv[2] || BASE;
const base = root + '?debug';
const key = process.argv[3];
const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); if (!ok) process.exitCode = 1; };
const errors = [];

async function open(printers, { mockSlice = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  let sent = null;
  if (mockSlice) {
    await ctx.route('**/api/slicing', (r) => r.fulfill({ json: { engine: false, open: false, until: null } }));
    await ctx.route('**/api/slice', async (r) => {
      const body = r.request().postDataBuffer()?.toString('latin1') ?? '';
      sent = JSON.parse(/name="settings"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? 'null');
      await r.fulfill({ status: 200, body: ';FLAVOR:Marlin\n;LAYER:0\nG1 X1 Y1\n', headers: { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="t.gcode"' } });
    });
    await ctx.route('**/api/class', async (r) => {
      const body = await (await r.fetch()).json();
      await r.fulfill({ json: printers ? { ...body, printers } : body });
    });
  } else await knowPhrase(ctx);
  await ctx.addInitScript(() => { window.showSaveFilePicker = undefined; });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/cloudflareinsights|status of 4\d\d/.test(m.text())) errors.push(m.text()); });
  await page.goto(base);
  await page.waitForTimeout(700);
  return { ctx, page, sent: () => sent };
}

const bedX = (page) => page.evaluate(() => window.umm.viewer.printer.bed.x);

{
  const { ctx, page } = await open(null);
  check('Workhorse only: no printer buttons', await page.$$eval('.seg.printer button', (b) => b.length), 0);
  check('Workhorse bed 280 mm', await bedX(page), 280);
  check('chip names the Workhorse', await page.$eval('#printerChip strong', (e) => e.textContent), 'LulzBot TAZ Workhorse');
  await ctx.close();
}
{
  const { ctx, page, sent } = await open(['workhorse', 'neptune3pro']);
  check('two printers to pick', await page.$$eval('.seg.printer button', (b) => b.map((x) => x.textContent)), ['Workhorse', 'Neptune 3 Pro']);
  await page.click('.seg.printer button:has-text("Neptune 3 Pro")');
  await page.waitForTimeout(200);
  check('Neptune bed 235 mm', await bedX(page), 235);
  check('chip names the Neptune', await page.$eval('#printerChip strong', (e) => e.textContent), 'Elegoo Neptune 3 Pro');
  check('chip says 1.75 mm PLA', await page.$eval('#printerChip small', (e) => e.textContent), '0.4 mm nozzle · Generic PLA 1.75 mm');
  check('layer heights are Dalton\'s profiles', await page.$$eval('.seg.quality button strong', (b) => b.map((x) => x.textContent)), ['Everyday', 'Everyday', 'Parts', 'Minis']);
  check('summary says Neptune', /^Neptune 3 Pro · Everyday 0\.15 mm/.test(await page.$eval('.settings-summary', (e) => e.textContent)), true);
  await page.click('.tabs [role=tab]:has-text("Custom")');
  check('Custom has the Printer section', await page.isVisible('.cat-head:has-text("Printer")'), true);
  check('greyed rows say 1.75 mm', await page.isVisible('.lockedrow:has-text("Generic PLA, 1.75 mm")'), true);
  await page.click('.tabs [role=tab]:has-text("Recommended")');
  await page.click('.seg.quality button:has-text("Parts")');
  await page.click('#sample');
  await page.fill('.name-field input[autocomplete="given-name"]', 'Dalton');
  check('file name ends in -n3pro', /-n3pro\.gcode$/.test(await page.$eval('#fileNamePreview', (e) => e.textContent)), true);
  await page.click('#action button.primary');
  await page.waitForSelector('#action .result.ok', { timeout: 20000 });
  check('slice sends the Neptune and its profile', [sent()?.printer, sent()?.quality], ['neptune3pro', 'neptune_parts']);
  check('no USB copy for the Neptune', await page.$$eval('#usbBox', (b) => b.length), 0);
  // Back to the Workhorse: its bed and its own default layer height.
  // (After a slice the settings card may be folded away; the picker is the same call.)
  await page.evaluate(() => window.umm.panel.setPrinter('workhorse'));
  await page.waitForTimeout(200);
  check('back on the 280 mm bed', await bedX(page), 280);
  check('Workhorse layer heights again', await page.$$eval('.seg.quality button strong', (b) => b.map((x) => x.textContent)), ['Fast', 'Standard']);
  await ctx.close();
}
// Matt's Elegoo Neptune 2 (2026-12-05): its real 220 mm bed, the 4 Plus's four modes, -n2.
{
  const { ctx, page, sent } = await open(['workhorse', 'neptune2']);
  check('Neptune 2 to pick', await page.$$eval('.seg.printer button', (b) => b.map((x) => x.textContent)), ['Workhorse', 'Neptune 2']);
  await page.click('.seg.printer button:has-text("Neptune 2")');
  await page.waitForTimeout(200);
  check('Neptune 2 bed 220 mm', await bedX(page), 220);
  check('chip names the Neptune 2', await page.$eval('#printerChip strong', (e) => e.textContent), 'Elegoo Neptune 2');
  check('the 4 Plus\'s four modes, thinnest first', await page.$$eval('.seg.quality button strong', (b) => b.map((x) => x.textContent)), ['Minis', 'Detail', 'Standard', 'Terrain']);
  check('summary says Neptune 2 Minis', /^Neptune 2 · Minis 0\.08 mm/.test(await page.$eval('.settings-summary', (e) => e.textContent)), true);
  await page.click('.seg.quality button:has-text("Standard")');
  await page.click('#sample');
  await page.fill('.name-field input[autocomplete="given-name"]', 'Dalton');
  check('file name ends in -n2', /-n2\.gcode$/.test(await page.$eval('#fileNamePreview', (e) => e.textContent)), true);
  await page.click('#action button.primary');
  await page.waitForSelector('#action .result.ok', { timeout: 20000 });
  const s = sent() ?? {};
  check('slice sends the Neptune 2, Standard and its preset', [s.printer, s.quality, s.supportAngle, s.walls, s.infillDensity, s.infillPattern], ['neptune2', 'n2_standard', 55, 3, 15, 'cubic']);
  check('no da Vinci box on the Neptune 2', await page.$$eval('#dvBox', (b) => b.length), 0);
  await ctx.close();
}
// Evan's XYZ da Vinci 2.0A Duo (2026-12-06, built blind): 150 mm bed, three modes, -dv, the inside SD card
// note, a .3w file to save and a USB send that asks first.
{
  const { ctx, page, sent } = await open(['workhorse', 'davinci']);
  check('da Vinci to pick', await page.$$eval('.seg.printer button', (b) => b.map((x) => x.textContent)), ['Workhorse', 'da Vinci']);
  await page.click('.seg.printer button:has-text("da Vinci")');
  await page.waitForTimeout(200);
  check('da Vinci bed 150 mm', await bedX(page), 150);
  check('chip names the da Vinci', await page.$eval('#printerChip strong', (e) => e.textContent), 'XYZ da Vinci 2.0A Duo');
  check('its three modes', await page.$$eval('.seg.quality button strong', (b) => b.map((x) => x.textContent)), ['Detail', 'Standard', 'Quick']);
  check('summary says da Vinci Standard', /^da Vinci · Standard 0\.20 mm/.test(await page.$eval('.settings-summary', (e) => e.textContent)), true);
  await page.click('#sample');
  await page.fill('.name-field input[autocomplete="given-name"]', 'Dalton');
  check('file name ends in -dv', /-dv\.gcode$/.test(await page.$eval('#fileNamePreview', (e) => e.textContent)), true);
  await page.click('#action button.primary');
  await page.waitForSelector('#action .result.ok', { timeout: 20000 });
  const s = sent() ?? {};
  check('slice sends the da Vinci, Standard and its brim', [s.printer, s.quality, s.adhesion, s.walls, s.supportAngle], ['davinci', 'dv_standard', 'brim', 2, 60]);
  check('the inside SD card note', /SAMPLE01\.gcode/.test(await page.$eval('#dvBox', (e) => e.textContent)), true);
  check('no Workhorse USB copy', await page.$$eval('#usbBox', (b) => b.length), 0);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dvBox button:has-text(".3w")')]);
  const bytes = readFileSync(await dl.path());
  check('.3w file name', /-dv\.3w$/.test(dl.suggestedFilename()), true);
  check('.3w starts like a da Vinci file', [bytes.subarray(0, 12).toString('latin1'), bytes.subarray(0x1260, 0x1268).toString('latin1'), bytes.length > 0x2000], ['3DPFNKG13WTW', 'TagEa128', true]);
  check('USB send button (Chrome)', await page.$$eval('#dvBox button', (b) => b.some((x) => /Send to the da Vinci/.test(x.textContent))), true);
  await page.click('#dvBox button:has-text("Send to the da Vinci")');
  await page.waitForSelector('#davinciSendDialog[open]', { timeout: 5000 });
  check('it asks before printing', /starts the print straight away/.test(await page.$eval('#davinciSendDialog', (e) => e.textContent)), true);
  await page.click('#davinciSendDialog button[value="cancel"]');
  await page.waitForTimeout(200);
  check('Cancel sends nothing', [await page.$$eval('#dvStatus', (b) => b.length), await page.$eval('#davinciSendDialog', (d) => d.open)], [0, false]);
  // Watch (2026-12-07, prints sat at 100%): questions only, a live status line, the log, Stop watching.
  await page.evaluate(() => {
    window.__dvSaid = [];
    const port = {
      async open() {}, async close() {},
      writable: { getWriter: () => ({
        async write(bytes) {
          if (port.expect > 0) { // a print: frames and their 4-byte sums, in turn
            if (!window.__dvFirst) window.__dvFirst = new TextDecoder().decode(bytes.slice(0, 200));
            port.expect -= bytes.length;
            port.sumNext = !port.sumNext;
            if (!port.sumNext) port.queue.push(new TextEncoder().encode('CheckSumOK:PN:0\r\n'));
            port.wake?.();
            return;
          }
          const cmd = new TextDecoder().decode(bytes).trim();
          window.__dvSaid.push(cmd);
          const m1 = /^M1:MyTest,(\d+),/.exec(cmd);
          if (m1) {
            window.__dvLen = Number(m1[1]);
            port.expect = window.__dvLen + 4 * Math.ceil(window.__dvLen / 10236);
            port.sumNext = false;
          }
          if (cmd === 'XYZ_@3D:4' || m1) { // the real 2.0A answers M1 with a second OFFLINE_OK
            port.queue.push(new TextEncoder().encode('OFFLINE_OK\r\n'));
            port.wake?.();
            return;
          }
          const n = window.__dvSaid.filter((c) => c === 'XYZ_@3D:8').length;
          const lines = {
            'XYZ_@3D:0': ['XYZ_@3D:start', 'MDU:dvF200A000', 'FW_V:2.1.2', 'MCH_ID:3F20APUS5TH66FT193', 'PROTOCOL:2'],
            'XYZ_@3D:8': [`WORK_PARSENT:${n}`, 'WORK_TIME:0', 'EST_TIME:0', 'ET0:200', 'ET1:199', 'BT:80', 'MCH_STATE:2,537414808', 'PRN_STATE:1'],
            'XYZ_@3D:6': ['EE1:5a,41,370000,363646,120000,50954,210,90,5448,4742,30313135,52,0'],
            'XYZ_@3D:7': ['EE2:5a,50,370000,363646,120000,60000,200,60,5448,4742,30313135,52,0'],
          }[cmd];
          if (lines) port.queue.push(new TextEncoder().encode(lines.map((l) => `${l}\r\n`).join('')));
          port.wake?.();
        },
        releaseLock() {},
      }) },
      queue: [],
      readable: { getReader: () => ({
        async read() {
          while (!port.queue.length) await new Promise((r) => { port.wake = r; });
          const value = port.queue.shift();
          return value ? { value, done: false } : { done: true };
        },
        async cancel() { port.queue.push(null); port.wake?.(); },
        releaseLock() {},
      }) },
    };
    Object.defineProperty(navigator, 'serial', { configurable: true, value: { requestPort: async () => port } });
  });
  const forwarded = [];
  await ctx.route('**/api/dvlog', (r) => { forwarded.push(JSON.parse(r.request().postData())); r.fulfill({ status: 204 }); });
  await page.click('#dvBox button:has-text("Watch the da Vinci")');
  await page.waitForFunction(() => /PRN 1/.test(document.querySelector('#dvWatch')?.textContent ?? ''), null, { timeout: 15000 });
  check('watch: a live status line', /\d+% · time 0 \/ left 0 · nozzles 200 \/ 199 °C · bed 80 °C · heating \(PRN 1\) · MCH 2,537414808/.test(await page.$eval('#dvWatch', (e) => e.textContent)), true);
  const log = await page.$eval('#dvLog', (e) => e.textContent);
  check('watch: both cartridges in the log', [/cartridge 1: ABS, 50\.954 of 120 m left/.test(log), /cartridge 2: PLA, 60 of 120 m left/.test(log)], [true, true]);
  check('watch: only questions were sent (no M1, no file)', await page.evaluate(() => window.__dvSaid.every((c) => /^XYZ_@3D:[0678]$/.test(c))), true);
  await page.click('#dvBox button:has-text("Stop watching")');
  await page.waitForFunction(() => /Stopped watching/.test(document.querySelector('#dvBox .advice')?.textContent ?? ''), null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
  const fw = forwarded.flatMap((f) => f.lines);
  check('watch: the log also goes to /api/dvlog, one id', [/MDU:dvF200A000/.test(fw.join(' ')), fw.some((l) => /watch: .*PRN 1/.test(l)), new Set(forwarded.map((f) => f.id)).size, forwarded.every((f) => /^[0-9a-f]{8}$/.test(f.id))], [true, true, 1, true]);
  check('watch: stopped, log kept', [/Stopped watching/.test(await page.$eval('#dvBox .advice', (e) => e.textContent)), await page.$$eval('#dvBox details', (d) => d.length)], [true, 1]);
  // Send: the PLAIN G-code goes over USB (as XYZware did), not the .3w; then it watches.
  await page.click('#dvBox button:has-text("Send to the da Vinci")');
  await page.waitForSelector('#davinciSendDialog[open]', { timeout: 5000 });
  await page.click('#davinciSendDialog button[value="ok"]');
  await page.waitForSelector('#dvWatch', { timeout: 30000 });
  const first = await page.evaluate(() => window.__dvFirst ?? '');
  // (The slice is stubbed here: its 3 lines come back as plain text with CR LF, 33 + 3 bytes.)
  check('send: the plain G-code with CR LF, not a .3w', [first, first.includes('3DPFNKG13WTW')], [';FLAVOR:Marlin\r\n;LAYER:0\r\nG1 X1 Y1\r\n', false]);
  check('send: M1 names the G-code length', await page.evaluate(() => window.__dvLen), 36);
  await page.click('#dvBox button:has-text("Stop watching")');
  await page.waitForFunction(() => /Stopped watching/.test(document.querySelector('#dvBox .advice')?.textContent ?? ''), null, { timeout: 8000 }).catch(() => {});
  check('send: sent, then watched, then stopped', /Sent to the da Vinci.*Stopped watching/.test(await page.$eval('#dvBox .advice', (e) => e.textContent)), true);
  await ctx.close();
}
// The Elegoo Neptune 4 Plus (a friend's printer, 2026-12-04), next to the other two.
{
  const { ctx, page, sent } = await open(['workhorse', 'neptune3pro', 'neptune4plus']);
  check('three printers to pick', await page.$$eval('.seg.printer button', (b) => b.map((x) => x.textContent)), ['Workhorse', 'Neptune 3 Pro', 'Neptune 4 Plus']);
  await page.click('.seg.printer button:has-text("Neptune 4 Plus")');
  await page.waitForTimeout(200);
  check('4 Plus bed 330 mm', await bedX(page), 330);
  check('chip names the 4 Plus', await page.$eval('#printerChip strong', (e) => e.textContent), 'Elegoo Neptune 4 Plus');
  check('its four profiles, thinnest first', await page.$$eval('.seg.quality button strong', (b) => b.map((x) => x.textContent)), ['Minis', 'Detail', 'Standard', 'Terrain']);
  check('summary says Neptune 4 Plus', /^Neptune 4 Plus · Minis 0\.08 mm/.test(await page.$eval('.settings-summary', (e) => e.textContent)), true);
  await page.click('#sample');
  await page.fill('.name-field input[autocomplete="given-name"]', 'Dalton');
  check('file name ends in -n4plus', /-n4plus\.gcode$/.test(await page.$eval('#fileNamePreview', (e) => e.textContent)), true);
  await page.click('#action button.primary');
  await page.waitForSelector('#action .result.ok', { timeout: 20000 });
  check('slice sends the 4 Plus and its profile', [sent()?.printer, sent()?.quality], ['neptune4plus', 'n4plus_minis']);
  // Dalton 2026-12-05: each mode is a whole preset (presetsFor), not the class's LulzBot choices.
  const s = sent() ?? {};
  check('Minis sends its own supports, walls, infill', [s.support, s.supportAngle, s.walls, s.infillDensity, s.infillPattern, s.adhesion], ['everywhere', 50, 3, 20, 'cubic', 'skirt']);
  await page.click('.stage[data-stage="prepare"]'); // a slice opens Preview; settings are on Prepare
  await page.waitForTimeout(200);
  const body = () => page.$eval('.settings-body', (e) => e.textContent);
  check('angle words name the mode, not LulzBot', [/The Minis setting for the Neptune 4 Plus/.test(await body()), /LulzBot's default/.test(await body())], [true, false]);
  await page.click('.seg.quality button:has-text("Terrain")');
  await page.waitForTimeout(200);
  check('Terrain: supports from the plate, 60°', [await page.$eval('.seg.placement button.on', (e) => e.textContent), /The Terrain setting/.test(await body())], ['Touching build plate', true]);
  await page.click('.seg.placement button:has-text("Everywhere")');
  await page.waitForTimeout(200);
  check('the student may still change it', await page.$eval('.seg.placement button.on', (e) => e.textContent), 'Everywhere');
  // Dalton 2026-12-05: a reset that keeps the printer and the mode (the class reset goes to the Workhorse).
  const foot = () => page.$$eval('#settings .settings-foot button', (b) => b.map((x) => `${x.textContent}${x.disabled ? ' (off)' : ''}`));
  check('two resets on the 4 Plus', await foot(), ['↺ Reset to Terrain defaults', '↺ Back to class settings (Workhorse)']);
  await page.click('#settings .settings-foot button:has-text("Reset to Terrain defaults")');
  await page.waitForTimeout(200);
  check('mode reset: still the 4 Plus, Terrain, its own supports', [await page.$eval('.seg.printer button.on', (e) => e.textContent), await page.$eval('.seg.quality button.on strong', (e) => e.textContent), await page.$eval('.seg.placement button.on', (e) => e.textContent)], ['Neptune 4 Plus', 'Terrain', 'Touching build plate']);
  check('nothing left to reset in the mode', (await foot())[0], '↺ Reset to Terrain defaults (off)');
  await page.click('.seg.placement button:has-text("Everywhere")');
  await page.waitForTimeout(200);
  await page.click('.seg.quality button:has-text("Standard")');
  await page.waitForTimeout(200);
  check('picking a mode sets that mode\'s choices', [await page.$eval('.seg.placement button.on', (e) => e.textContent), /The Standard setting/.test(await body())], ['Touching build plate', true]);
  await page.click('.seg.printer button:has-text("Workhorse")');
  await page.waitForTimeout(200);
  check('back on the Workhorse: class settings and LulzBot words', [await page.$eval('.seg.adhesion button.on', (e) => e.textContent), /LulzBot's default/.test(await body())], ['Skirt', true]);
  await ctx.close();
}

// A real Neptune slice (local dev with the Docker slicer only): allow the Neptune for the class,
// slice, check the file, and put the class setup back exactly as it was.
if (key && /127\.0\.0\.1|localhost/.test(root)) {
  const api = (path, init = {}) => fetch(root + path, { ...init, headers: { 'x-teacher-key': key, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  const before = await (await api('api/teacher/class')).json();
  const config = before.config ?? before;
  const put = await api('api/teacher/class', { method: 'PUT', body: JSON.stringify({ ...config, printers: ['workhorse', 'neptune3pro'] }) });
  check('teacher allows the Neptune', put.status, 200);
  try {
    const { ctx, page } = await open(null, { mockSlice: false });
    await page.click('.seg.printer button:has-text("Neptune 3 Pro")');
    await page.waitForTimeout(200);
    await page.click('.seg.quality button:has-text("0.20")'); // Everyday at 0.2 mm
    await page.click('#sample').catch(() => {});
    await page.fill('.name-field input[autocomplete="given-name"]', 'Dalton');
    await page.click('#action button.primary');
    await page.waitForSelector('#previewCard:not([hidden]), #action .advice.warn', { timeout: 180000 });
    const warn = await page.$eval('#action .advice.warn', (e) => e.textContent).catch(() => null);
    check('real Neptune slice worked', warn, null);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#action button.primary')]);
    check('file name ends in -n3pro', /-n3pro\.gcode$/.test(download.suggestedFilename()), true);
    const text = readFileSync(await download.path(), 'utf8');
    check('made by CuraEngine 5.12', /;Generated with Cura_SteamEngine 5\.12\.0/.test(text), true);
    check('for the Neptune', /;TARGET_MACHINE\.NAME:ELEGOO NEPTUNE 3 Pro/.test(text), true);
    check('heats to 210 °C, bed 70 °C (Everyday)', /^M190 S70$/m.test(text) && /^M109 S210$/m.test(text), true);
    check('Everyday 0.20: 0.2 mm layers', /^;Layer height: 0\.2$/m.test(text), true);
    check('Elegoo start: purge line', /G1 Y120\.0 F600\.0 E15 ;Draw the first line/.test(text), true);
    const xs = [...text.matchAll(/^G[01] .*X(-?[\d.]+)/gm)].map((m) => Number(m[1]));
    check('every X inside the 235 mm bed', Math.max(...xs) <= 235 && Math.min(...xs) >= 0, true);
    await ctx.close();
    // And one real Neptune 4 Plus slice (the friend's miniature profile).
    const put4 = await api('api/teacher/class', { method: 'PUT', body: JSON.stringify({ ...config, printers: ['workhorse', 'neptune4plus'] }) });
    check('teacher allows the 4 Plus', put4.status, 200);
    const four = await open(null, { mockSlice: false });
    await four.page.click('.seg.printer button:has-text("Neptune 4 Plus")');
    await four.page.waitForTimeout(200);
    await four.page.click('#sample').catch(() => {});
    await four.page.fill('.name-field input[autocomplete="given-name"]', 'Dalton');
    await four.page.click('#action button.primary');
    await four.page.waitForSelector('#previewCard:not([hidden]), #action .advice.warn', { timeout: 300000 });
    check('real 4 Plus slice worked', await four.page.$eval('#action .advice.warn', (e) => e.textContent).catch(() => null), null);
    const [d4] = await Promise.all([four.page.waitForEvent('download'), four.page.click('#action button.primary')]);
    check('file name ends in -n4plus', /-n4plus\.gcode$/.test(d4.suggestedFilename()), true);
    const t4 = readFileSync(await d4.path(), 'utf8');
    check('for the 4 Plus', /;TARGET_MACHINE\.NAME:ELEGOO NEPTUNE 4 Plus/.test(t4), true);
    check('0.08 mm layers', /^;Layer height: 0\.08$/m.test(t4), true);
    check('its start heats itself (no extra heat lines in front)', /;Generated with Cura_SteamEngine 5\.12\.0\r?\n;ELEGOO NEPTUNE 4 PLUS/.test(t4), true);
    check('bed 60 °C, nozzle 210 °C first layer', /^M190 S60 ;Wait/m.test(t4) && /^M109 S210 ;Wait/m.test(t4), true);
    check('end presents the print at Y325', /^G1 X0 Y325 ;Present print$/m.test(t4), true);
    const x4 = [...t4.matchAll(/^G[01] .*X(-?[\d.]+)/gm)].map((m) => Number(m[1]));
    check('every X inside the 330 mm bed', Math.max(...x4) <= 330 && Math.min(...x4) >= 0, true);
    await four.ctx.close();
  } finally {
    const back = await api('api/teacher/class', { method: 'PUT', body: JSON.stringify(config) });
    check('class setup put back', back.status, 200);
  }
}
console.log(errors.join('\n') || 'no errors');
await browser.close();
