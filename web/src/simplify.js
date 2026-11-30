// Simplify a model that has more triangles than the slicer takes (Dalton, 2026-11-30: an 85 MB STL
// with 1,700,175 triangles was refused). meshoptimizer (MIT, WebAssembly; the page's CSP allows
// 'wasm-unsafe-eval' for it) collapses the smallest edges first and keeps the shape, so a scan or a
// very fine export loses detail far below what a 0.4 mm nozzle can print.
//
// Input and output are plain triangle soups (9 numbers per triangle, mm), like loaders.js gives.
// Nothing here touches the page, so Node tests run it too.

import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

// The most the shape may move, as a share of the model's size: 0.5% (1 mm on a 200 mm model).
// Past that the model is not simplified at all and the caller refuses it as before.
export const MAX_RELATIVE_ERROR = 0.005;

/**
 * → { positions: Float32Array (triangle soup), triangles, errorMm } with at most `targetTriangles`
 * triangles, or null when that many triangles cannot keep the shape within MAX_RELATIVE_ERROR.
 */
export async function simplifyPositions(positions, targetTriangles) {
  await MeshoptSimplifier.ready;
  const corners = positions.length / 3;
  // An STL repeats every shared corner: join corners at the same spot, so edges can collapse.
  const remap = MeshoptSimplifier.generatePositionRemap(positions, 3);
  const id = new Uint32Array(corners);
  let unique = 0;
  for (let i = 0; i < corners; i++) if (remap[i] === i) id[i] = unique++;
  const vertices = new Float32Array(unique * 3);
  for (let i = 0; i < corners; i++) {
    if (remap[i] !== i) continue;
    const o = id[i] * 3;
    vertices[o] = positions[i * 3];
    vertices[o + 1] = positions[i * 3 + 1];
    vertices[o + 2] = positions[i * 3 + 2];
  }
  const indices = new Uint32Array(corners);
  for (let i = 0; i < corners; i++) indices[i] = id[remap[i]];

  // RegularizeLight: more even triangles, and no folds (two triangles flat on each other, an edge
  // used 3+ times). Without it a clean test sphere came back with 2 such edges; with it, none, and
  // Dalton's 85 MB scan came back with fewer flaws than it had (open edges 22 → 4, broken 36 → 37),
  // its shape moved 0.007 mm.
  const [simple, error] = MeshoptSimplifier.simplify(indices, vertices, 3, Math.floor(targetTriangles) * 3, MAX_RELATIVE_ERROR, ['RegularizeLight']);
  const kept = dropFins(simple);
  const triangles = kept.length / 3;
  if (!triangles || triangles > targetTriangles) return null;
  const out = new Float32Array(kept.length * 3);
  for (let i = 0; i < kept.length; i++) {
    const v = kept[i] * 3;
    out[i * 3] = vertices[v];
    out[i * 3 + 1] = vertices[v + 1];
    out[i * 3 + 2] = vertices[v + 2];
  }
  return { positions: out, triangles, errorMm: error * MeshoptSimplifier.getScale(vertices, 3) };
}

/**
 * Take out folds: two triangles on the same three corners, facing opposite ways (back to back, no
 * volume). Even with RegularizeLight the simplifier left one in a 1.7M-triangle test sphere, and it
 * made 3+ triangles share an edge ("broken edges" on the page). → indices without them.
 */
export function dropFins(indices) {
  const count = indices.length / 3;
  const waiting = new Map(); // three corners, smallest first → a triangle not yet paired
  const drop = new Uint8Array(count);
  const facing = new Uint8Array(count); // 1: its corners run smallest → middle → largest
  let dropped = 0;
  for (let t = 0; t < count; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    facing[t] = a < b && a < c ? Number(b < c) : b < c ? Number(c < a) : Number(a < b);
    const key = `${Math.min(a, b, c)},${a + b + c - Math.min(a, b, c) - Math.max(a, b, c)},${Math.max(a, b, c)}`;
    const other = waiting.get(key);
    if (other !== undefined && facing[other] !== facing[t]) {
      drop[t] = drop[other] = 1;
      dropped += 2;
      waiting.delete(key);
    } else if (other === undefined) {
      waiting.set(key, t);
    }
  }
  if (!dropped) return indices;
  const out = new Uint32Array(indices.length - dropped * 3);
  let o = 0;
  for (let t = 0; t < count; t++) {
    if (drop[t]) continue;
    out[o++] = indices[t * 3];
    out[o++] = indices[t * 3 + 1];
    out[o++] = indices[t * 3 + 2];
  }
  return out;
}
