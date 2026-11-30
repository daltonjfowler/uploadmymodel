// Simplifying a model with more triangles than the slicer takes (web/src/simplify.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../shared/settings.js';
import { meshHealth } from '../web/src/mesh-health.js';
import { MAX_RELATIVE_ERROR, dropFins, simplifyPositions } from '../web/src/simplify.js';

/** A closed sphere (radius r mm) as a triangle soup, like an STL gives: every corner repeated. */
function sphere(r, seg) {
  // The seam (j = seg is j = 0) and the poles use the exact same corners, so the sphere is closed.
  const p = (i, j) => {
    if (i === 0) return [0, 0, r];
    if (i === seg) return [0, 0, -r];
    const th = (Math.PI * i) / seg;
    const ph = (2 * Math.PI * (j % seg)) / seg;
    return [r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th)];
  };
  const out = [];
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < seg; j++) {
      const a = p(i, j), b = p(i + 1, j), c = p(i + 1, j + 1), d = p(i, j + 1);
      if (i > 0) out.push(...a, ...b, ...d); // the poles: one triangle per step, none squashed flat
      if (i < seg - 1) out.push(...b, ...c, ...d);
    }
  }
  return new Float32Array(out);
}

function bounds(pos) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], pos[i + a]); max[a] = Math.max(max[a], pos[i + a]); }
  }
  return { min, max };
}

test('a fine model is simplified to the target, keeps its size, and stays closed', async () => {
  const fine = sphere(20, 300); // ~180k triangles
  const tris = fine.length / 9;
  assert.deepEqual(meshHealth(fine), { triangles: tris, openEdges: 0, badEdges: 0 }, 'the test sphere is closed');
  const r = await simplifyPositions(fine, 40_000);
  assert.ok(r, 'simplified');
  assert.ok(r.triangles <= 40_000 && r.triangles > 30_000, `${r.triangles} triangles`);
  assert.equal(r.positions.length, r.triangles * 9);
  assert.ok(r.triangles < tris);
  assert.ok(r.errorMm < 0.05, `moved ${r.errorMm} mm`);
  const before = bounds(fine), after = bounds(r.positions);
  for (let a = 0; a < 3; a++) {
    assert.ok(Math.abs(before.min[a] - after.min[a]) < 0.1 && Math.abs(before.max[a] - after.max[a]) < 0.1, `axis ${a}`);
  }
  const health = meshHealth(r.positions);
  assert.equal(health.openEdges, 0, 'no holes');
  assert.equal(health.badEdges, 0, 'no broken edges');
});

test('a target that would change the shape too much: null (the page refuses it as before)', async () => {
  // 12 triangles cannot be a 40 mm sphere within 0.5% of its size.
  assert.equal(await simplifyPositions(sphere(20, 60), 12), null);
  assert.ok(MAX_RELATIVE_ERROR > 0 && MAX_RELATIVE_ERROR <= 0.01);
});

test('limits: a file may be bigger than a plate upload, the plate still is not', () => {
  assert.ok(LIMITS.maxOpenBytes >= 85 * 1024 * 1024, 'an 85 MB STL opens');
  assert.ok(LIMITS.maxOpenBytes > LIMITS.maxUploadBytes);
  // A simplified plate (at most maxTriangles) is a binary STL under maxUploadBytes.
  assert.ok(84 + 50 * LIMITS.maxTriangles <= LIMITS.maxUploadBytes);
});

test('dropFins: two triangles back to back are taken out; same-facing copies and the rest stay', () => {
  // 0-1-2 and 1-0-2 face opposite ways (a fold): both go. 3-4-5 twice, same way: kept.
  const idx = new Uint32Array([0, 1, 2, 3, 4, 5, 1, 0, 2, 3, 4, 5, 6, 7, 8, 4, 5, 3]);
  assert.deepEqual([...dropFins(idx)], [3, 4, 5, 3, 4, 5, 6, 7, 8, 4, 5, 3]);
  const clean = new Uint32Array([0, 1, 2, 2, 1, 3]);
  assert.equal(dropFins(clean), clean, 'nothing to take out: the same array back');
});
