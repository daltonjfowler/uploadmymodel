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
  check('summary says Neptune', /^Neptune · Everyday 0\.15 mm/.test(await page.$eval('.settings-summary', (e) => e.textContent)), true);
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
  } finally {
    const back = await api('api/teacher/class', { method: 'PUT', body: JSON.stringify(config) });
    check('class setup put back', back.status, 200);
  }
}
console.log(errors.join('\n') || 'no errors');
await browser.close();
