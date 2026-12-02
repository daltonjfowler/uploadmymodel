// A file with more triangles than the slicer takes (Dalton, 2026-11-30: an 85 MB STL was refused):
// it opens, is simplified in the browser (meshoptimizer WebAssembly, under the real CSP from the
// Worker), and the plate fits the slicer. Also: a plate already near the limit refuses it as before.
//   node test/browser/bigfile.test.mjs [base] [path to your own big STL]
import { chromium } from 'playwright-core';
import { BASE, CHROME, OUT } from './lib.mjs';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
const base = (process.argv[2] || BASE) + '?debug';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
// Cloudflare's analytics beacon (live only) is blocked by the CSP on purpose, as in the other tests.
page.on('console', (m) => { if (m.type() === 'error' && !/cloudflareinsights/.test(m.text())) errors.push('console: ' + m.text()); });
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); if (!ok) process.exitCode = 1; };

/** A closed sphere, radius 18 mm, seg x seg steps, as a binary STL (2*seg*(seg-1) triangles). */
function sphereStl(path, seg) {
  const r = 18;
  const p = (i, j) => {
    if (i === 0) return [0, 0, r];
    if (i === seg) return [0, 0, -r];
    const th = (Math.PI * i) / seg, ph = (2 * Math.PI * (j % seg)) / seg;
    return [r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th) + r];
  };
  const n = 2 * seg * (seg - 1);
  const buf = Buffer.alloc(84 + n * 50);
  buf.writeUInt32LE(n, 80);
  let o = 84;
  const tri = (a, b, c) => { o += 12; for (const q of [a, b, c]) for (const v of q) { buf.writeFloatLE(v, o); o += 4; } o += 2; };
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < seg; j++) {
      const a = p(i, j), b = p(i + 1, j), c = p(i + 1, j + 1), d = p(i, j + 1);
      if (i > 0) tri(a, b, d);
      if (i < seg - 1) tri(b, c, d);
    }
  }
  writeFileSync(path, buf);
  return n;
}

mkdirSync(OUT, { recursive: true });
const own = process.argv[3];
const big = own && existsSync(own) ? own : OUT + 'big-sphere.stl';
if (big !== own) sphereStl(big, 922); // 1,698,324 triangles, 84.9 MB: like Dalton's 85 MB scan
const mb = statSync(big).size / 1048576;
console.log(`  file: ${big} (${mb.toFixed(1)} MB)`);

await page.goto(base);
await page.waitForTimeout(400);
const csp = (await page.request.get(base)).headers()['content-security-policy'] ?? '';
check('the page is served with the real CSP (wasm allowed, eval not)', /script-src 'self' 'wasm-unsafe-eval'/.test(csp) && !/'unsafe-eval'/.test(csp), true);
const t0 = Date.now();
await page.setInputFiles('#fileInput', big);
await page.waitForFunction(() => window.umm.viewer.models.length === 1, null, { timeout: 120_000 });
console.log(`  opened + simplified in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const tris = await page.evaluate(() => window.umm.viewer.models[0].triangles);
check('simplified to at most 800,000 triangles', tris <= 800_000 && tris > 700_000, true);
console.log(`  triangles: ${tris}`);
const toast = await page.$$eval('.toast span', (x) => x.map((e) => e.textContent).find((t) => t.includes('simplified to')) ?? '');
check('a toast says it was simplified and how much the shape moved', /had [\d,]+ triangles, more than the slicer takes, so it was simplified to [\d,]+\. The shape moved by (less than|at most)/.test(toast), true);
console.log(`  toast: ${toast}`);
if (big !== own) {
  check('the sphere moved by less than 0.01 mm', /less than 0\.01 mm/.test(toast), true);
  await page.waitForFunction(() => window.umm.viewer.models[0]?.health, null, { timeout: 30_000 });
  check('still closed after simplifying (no holes or broken edges)', await page.evaluate(() => { const h = window.umm.viewer.models[0].health; return h.openEdges + h.badEdges; }), 0);
}

// The same file again on the full plate: under 20,000 triangles of room, it is refused as before.
await page.setInputFiles('#fileInput', big);
await page.waitForFunction(() => [...document.querySelectorAll('.toast span')].some((e) => /Remove a model first/.test(e.textContent)), null, { timeout: 120_000 });
check('a full plate: the second copy is refused, "Remove a model first"', await page.evaluate(() => window.umm.viewer.models.length), 1);
console.log(errors.join('\n') || 'no errors');
check('no page or console errors (CSP included)', errors.length, 0);
await browser.close();
