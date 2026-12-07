// The Worker's /api/slice with a fake slicer (fetch stubbed), so the server path is tested without
// Docker: G-code passes through with the right file name and summary, the teacher's limits and
// locks are enforced, slicer trouble becomes a friendly refusal, and the class gate and the
// per-address limits hold.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import worker, { constantTimeEquals } from '../src/worker.js';
import { LineError } from '../src/line.js';
import { PRINTER } from '../shared/settings.js';
import { memoryStore } from '../src/lockout.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function plateSTL() {
  const buf = new ArrayBuffer(84 + 50);
  const v = new DataView(buf);
  v.setUint32(80, 1, true);
  const mid = PRINTER.bed.x / 2;
  [[mid, mid, 0], [mid + 10, mid, 0], [mid, mid + 10, 10]].flat().forEach((n, i) => v.setFloat32(96 + i * 4, n, true));
  return buf;
}

const PHRASE = 'orange-walrus-taco';
const OPEN = { phrase: PHRASE, until: Date.now() + 3_600_000 };

// KV stand-in: the class setup under "class", the teacher's open window under "slicing".
function env({ config, slicer = 'http://slicer.test', slicing = OPEN } = {}) {
  const store = { class: config ?? null, slicing };
  return {
    SLICER_URL: slicer ?? undefined,
    CLASS_KV: { get: async (k) => store[k] ?? null, put: async (k, v) => { store[k] = JSON.parse(v); }, delete: async (k) => { store[k] = null; } },
    ASSETS: { fetch: async () => new Response('asset') },
  };
}

const TICKET = 'abcdef12-3456-7890';

function sliceRequest(settings = {}, name = 'Jordan', modelName = 'Rocket Ship', phrase = 'Orange Walrus  Taco', ticket = TICKET) {
  const form = new FormData();
  form.append('model', new Blob([plateSTL()]), 'plate.stl');
  form.append('settings', JSON.stringify(settings));
  form.append('name', name);
  form.append('modelName', modelName);
  const body = new Request('https://uploadmymodel.com/api/slice', { method: 'POST', body: form });
  return body.arrayBuffer().then((bytes) => new Request('https://uploadmymodel.com/api/slice', {
    method: 'POST', body: bytes,
    headers: {
      'content-type': body.headers.get('content-type'), 'content-length': String(bytes.byteLength),
      ...(phrase ? { 'x-class-phrase': phrase } : {}),
      ...(ticket ? { 'x-slice-ticket': ticket } : {}),
      'cf-connecting-ip': '203.0.113.9',
    },
  }));
}

function fakeSlicer({ status = 200, timeS = 3600, grams = 12.3, layers = 200, gcode = ';FLAVOR:Marlin\nG28\n' } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (status === 'down') throw new TypeError('connection refused');
    return new Response(status === 200 ? gcode : '{"error":"x"}', {
      status,
      headers: { 'x-print-time-s': String(timeS), 'x-filament-g': String(grams), 'x-layers': String(layers) },
    });
  };
  return calls;
}

test('G-code comes back as a download with a safe name and a summary', async () => {
  const calls = fakeSlicer({ timeS: 6420, grams: 12.14, layers: 221 });
  const res = await worker.fetch(await sliceRequest({ infillDensity: 25 }), env());
  assert.equal(res.status, 200);
  assert.equal(await res.text(), ';FLAVOR:Marlin\nG28\n');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="jordan-rocket-ship.gcode"');
  assert.equal(decodeURIComponent(res.headers.get('x-print-summary')), '1 h 47 min · 12 g of plastic · 221 layers');
  // The slicer got the checked settings as Cura keys, and the STL untouched.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://slicer.test/slice');
  const cura = JSON.parse(calls[0].init.headers['x-cura-settings']);
  assert.equal(cura.infill_sparse_density, 25);
  assert.equal(cura.support_infill_rate, 0);
  assert.equal(calls[0].init.body.byteLength, 134);
});

test("a print longer than the teacher's limit is refused with a hint", async () => {
  fakeSlicer({ timeS: 3 * 3600 + 600 });
  const res = await worker.fetch(await sliceRequest(), env({ config: { maxPrintMinutes: 120 } }));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.tooLong, true);
  assert.equal(body.message, "This print would take about 3 h 10 min. Your teacher's limit is 2 h. Try Fast quality, less infill, or make the model smaller.");
});

test('under the limit is fine', async () => {
  fakeSlicer({ timeS: 100 * 60 });
  const res = await worker.fetch(await sliceRequest(), env({ config: { maxPrintMinutes: 120 } }));
  assert.equal(res.status, 200);
});

test('a slicer that stops mid-file is a refusal, not a broken download', async () => {
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(';FLAVOR')); c.error(new Error('connection lost')); },
  }), { headers: { 'x-print-time-s': '60' } });
  const res = await worker.fetch(await sliceRequest(), env());
  assert.equal(res.status, 502);
  assert.match((await res.json()).message, /stopped halfway/);
});

test('slicer failures become friendly refusals', async () => {
  fakeSlicer({ status: 500 });
  let res = await worker.fetch(await sliceRequest(), env());
  assert.equal(res.status, 502);
  assert.match((await res.json()).message, /could not slice this model/);
  fakeSlicer({ status: 'down' });
  res = await worker.fetch(await sliceRequest(), env());
  assert.equal(res.status, 503);
  assert.match((await res.json()).message, /not answering/);
});

test("locked settings are refused before the slicer is ever asked", async () => {
  const calls = fakeSlicer();
  const res = await worker.fetch(await sliceRequest({ walls: 4 }), env({ config: { open: { walls: false }, defaults: { walls: 2 } } }));
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json()).locked, ['Wall count']);
  assert.equal(calls.length, 0);
});

test('fair-use limits: per browser first, then for everyone', async () => {
  fakeSlicer();
  const seen = [];
  const limiter = (ok) => ({ limit: async ({ key }) => { seen.push(key); return { success: ok }; } });
  let e = { ...env(), SLICE_RATE: limiter(false), SLICE_RATE_ALL: limiter(true) };
  let req = await sliceRequest();
  req.headers.set('x-client-id', 'abcdef12-3456');
  let res = await worker.fetch(req, e);
  assert.equal(res.status, 429);
  assert.match((await res.json()).message, /slicing very fast/);
  assert.deepEqual(seen, ['client abcdef12-3456']);
  e = { ...env(), SLICE_RATE: limiter(true), SLICE_RATE_ALL: limiter(false) };
  res = await worker.fetch(await sliceRequest(), e);
  assert.equal(res.status, 429);
  assert.match((await res.json()).message, /very busy/);
});

test('the container path (slicerSend) is used when present', async () => {
  const calls = [];
  const e = { ...env({ slicer: null }), slicerSend: async (path, init) => { calls.push(path); return new Response('G1', { headers: { 'x-print-time-s': '60' } }); } };
  const res = await worker.fetch(await sliceRequest(), e);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ['/slice']);
});

test('class gate: closed, wrong phrase, and run-out windows never reach the slicer', async () => {
  const calls = fakeSlicer();
  let res = await worker.fetch(await sliceRequest(), env({ slicing: null }));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'closed');
  res = await worker.fetch(await sliceRequest({}, 'J', 'M', 'purple-walrus-taco'), env());
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'phrase');
  res = await worker.fetch(await sliceRequest({}, 'J', 'M', ''), env());
  assert.equal(res.status, 403);
  res = await worker.fetch(await sliceRequest(), env({ slicing: { phrase: PHRASE, until: Date.now() - 1000 } }));
  assert.equal((await res.json()).error, 'closed');
  assert.equal(calls.length, 0);
});

test('public status says open or closed, never the phrase', async () => {
  let res = await worker.fetch(new Request('https://uploadmymodel.com/api/slicing'), env());
  let body = await res.json();
  assert.equal(body.open, true);
  assert.equal(body.engine, true);
  assert.equal('phrase' in body, false);
  assert.equal(JSON.stringify(body).includes(PHRASE), false);
  res = await worker.fetch(new Request('https://uploadmymodel.com/api/slicing'), env({ slicing: null }));
  assert.equal((await res.json()).open, false);
});

test('without SLICER_URL the answer is still 501 (the live site today)', async () => {
  const calls = fakeSlicer();
  const res = await worker.fetch(await sliceRequest(), env({ slicer: null }));
  assert.equal(res.status, 501);
  assert.equal((await res.json()).error, 'engine_not_ready');
  assert.equal(calls.length, 0);
});

// ---- The class gate and the per-address limits -----------------------------------------------

// A Cloudflare rate-limit binding stand-in: `limit` tries per key, then no.
function limiter(limit) {
  const counts = new Map();
  const seen = [];
  return {
    seen,
    limit: async ({ key }) => {
      seen.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key) <= limit };
    },
  };
}

test('phrase compare: constant time, and still right', async () => {
  assert.equal(await constantTimeEquals('orange-walrus-taco', 'orange-walrus-taco'), true);
  assert.equal(await constantTimeEquals('orange-walrus-tacp', 'orange-walrus-taco'), false);
  assert.equal(await constantTimeEquals('', 'orange-walrus-taco'), false);
  assert.equal(await constantTimeEquals('orange-walrus-taco-and-more', 'orange-walrus-taco'), false);
});

test('every phrase try counts against the address BEFORE the phrase is checked', async () => {
  const calls = fakeSlicer();
  const perIp = limiter(2);
  const e = { ...env(), SLICE_RATE_IP: perIp };
  // Two wrong guesses are counted (and refused as wrong)...
  for (const guess of ['purple-walrus-taco', 'green-walrus-taco']) {
    const res = await worker.fetch(await sliceRequest({}, 'J', 'M', guess), e);
    assert.equal((await res.json()).error, 'phrase');
  }
  // ...so the third try is refused without being compared at all, even the right phrase.
  const res = await worker.fetch(await sliceRequest(), e);
  assert.equal(res.status, 429);
  assert.match((await res.json()).message, /A lot of slicing is coming from your school/);
  assert.deepEqual(perIp.seen, ['ip 203.0.113.9', 'ip 203.0.113.9', 'ip 203.0.113.9']);
  assert.equal(calls.length, 0);
});

test('made-up browser ids do not get round the per-address limit', async () => {
  fakeSlicer();
  const e = { ...env(), SLICE_RATE: limiter(6), SLICE_RATE_ALL: limiter(1000), SLICE_RATE_IP: limiter(3) };
  const statuses = [];
  for (let i = 0; i < 5; i++) {
    const req = await sliceRequest();
    req.headers.set('x-client-id', `made-up-id-${i}`);
    statuses.push((await worker.fetch(req, e)).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
});

test("the per-address slice limit is the site's limit, never tighter (a school shares one address)", () => {
  const text = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const limitOf = (name) => Number(new RegExp(`"name": "${name}".*?"limit": (\\d+), "period": 60`).exec(text)?.[1]);
  assert.equal(limitOf('SLICE_RATE_ALL'), 60);
  assert.equal(limitOf('SLICE_RATE_IP'), limitOf('SLICE_RATE_ALL'));
  // The polled endpoints: a whole line (80 waiting + 2 slicing) asking every 2 s, and then some.
  assert.ok(limitOf('API_RATE_IP') >= 82 * 30, 'API_RATE_IP covers a full line polling');
  const ids = [...text.matchAll(/"namespace_id": "(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'rate-limit namespace ids are unique');
  assert.match(text, /"compatibility_flags": \["enable_request_signal"\]/);
});

test('a page without a ticket (an old cached page) is told to reload', async () => {
  const calls = fakeSlicer();
  for (const ticket of [null, 'x']) {
    const res = await worker.fetch(await sliceRequest({}, 'J', 'M', 'Orange Walrus Taco', ticket), env());
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.reload, true);
    assert.equal(body.message, 'This page is out of date. Reload the page, then press Slice again.');
  }
  assert.equal(calls.length, 0);
});

test('slicing closed while the student waited in line says so', async () => {
  const e = { ...env({ slicer: null }) };
  e.slicerSend = async () => { await e.CLASS_KV.delete('slicing'); throw new LineError('left'); };
  const res = await worker.fetch(await sliceRequest(), e);
  assert.equal(res.status, 403);
  assert.match((await res.json()).message, /Slicing closed while you were in line/);
  const open = { ...env({ slicer: null }), slicerSend: async () => { throw new LineError('left'); } };
  assert.equal((await worker.fetch(await sliceRequest(), open)).status, 409);
});

test("a plate that runs out the slicer's time gets advice, not a shrug", async () => {
  globalThis.fetch = async () => new Response('{"error": "slicing took too long"}', { status: 500 });
  const res = await worker.fetch(await sliceRequest(), env());
  assert.equal(res.status, 502);
  assert.match((await res.json()).message, /takes too long to slice. Try fewer models/);
});

function lineEnv(slicing = OPEN) {
  const asked = [];
  return {
    asked,
    env: {
      ...env({ slicing }),
      sliceLineStatus: async (t) => { asked.push(['status', t]); return { state: 'waiting', ahead: 0 }; },
      sliceLineCancel: async (t) => { asked.push(['cancel', t]); },
    },
  };
}
const lineUrl = `https://uploadmymodel.com/api/slice/line?ticket=${TICKET}`;

test('place in line: never reaches the line while slicing is closed', async () => {
  const closed = lineEnv(null);
  let res = await worker.fetch(new Request(lineUrl), closed.env);
  assert.deepEqual(await res.json(), { state: 'none' });
  res = await worker.fetch(new Request(lineUrl, { method: 'DELETE' }), closed.env);
  assert.deepEqual(await res.json(), { state: 'none' });
  assert.deepEqual(closed.asked, []);
  const open = lineEnv();
  res = await worker.fetch(new Request(lineUrl), open.env);
  assert.equal((await res.json()).state, 'waiting');
  await worker.fetch(new Request(lineUrl, { method: 'DELETE' }), open.env);
  assert.deepEqual(open.asked, [['status', TICKET], ['cancel', TICKET]]);
  // No ticket, no line.
  res = await worker.fetch(new Request('https://uploadmymodel.com/api/slice/line'), open.env);
  assert.equal(res.status, 400);
  assert.equal(open.asked.length, 2);
});

test('the polled endpoints share one per-address limit; health does not', async () => {
  const perIp = limiter(3);
  const { env: e, asked } = lineEnv();
  e.API_RATE_IP = perIp;
  const get = (path) => worker.fetch(new Request(`https://uploadmymodel.com${path}`, { headers: { 'cf-connecting-ip': '198.51.100.7' } }), e);
  assert.equal((await get('/api/class')).status, 200);
  assert.equal((await get('/api/slicing')).status, 200);
  assert.equal((await get(`/api/slice/line?ticket=${TICKET}`)).status, 200);
  for (const path of ['/api/class', '/api/slicing', `/api/slice/line?ticket=${TICKET}`]) {
    const res = await get(path);
    assert.equal(res.status, 429, path);
    assert.match((await res.json()).message, /Too many requests/);
  }
  assert.equal(asked.length, 1); // the refused line request never reached the line
  assert.equal((await get('/api/health')).status, 200);
  assert.deepEqual(new Set(perIp.seen), new Set(['ip 198.51.100.7']));
});

test('teacher: any phrase opens slicing; an empty one is refused; suggestions work', async () => {
  const e = { ...env(), TEACHER_KEY: 'test-teacher-key-123' };
  const teacher = (method, body) => worker.fetch(new Request('https://uploadmymodel.com/api/teacher/slicing', {
    method,
    headers: { 'x-teacher-key': 'test-teacher-key-123', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }), e);
  let res = await teacher('PUT', { phrase: '!!', minutes: 50 });
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /needs 1 to 40 letters or numbers/);
  res = await teacher('PUT', { phrase: 'Cat', minutes: 50 });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).phrase, 'cat');
  res = await teacher('GET');
  const { suggestion } = await res.json();
  assert.match(suggestion, /^[a-z]+-[a-z]+-[a-z]+-[1-9][0-9]$/);
  res = await teacher('PUT', { phrase: suggestion, minutes: 50 });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).phrase, suggestion);
});

test('teacher: "Set new phrase" swaps the phrase and keeps the end time; refused while closed', async () => {
  const e = { ...env(), TEACHER_KEY: 'test-teacher-key-123' };
  const teacher = (method, body) => worker.fetch(new Request('https://uploadmymodel.com/api/teacher/slicing', {
    method,
    headers: { 'x-teacher-key': 'test-teacher-key-123', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }), e);
  await teacher('DELETE');
  let res = await teacher('PUT', { phrase: 'room 12', keep: true });
  assert.equal(res.status, 409); // closed: nothing to change
  res = await teacher('PUT', { phrase: 'first-phrase', minutes: 50 });
  const { until } = await res.json();
  res = await teacher('PUT', { phrase: 'Room 12', keep: true });
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(s.phrase, 'room-12');
  assert.equal(s.until, until);
  assert.equal((await (await teacher('GET')).json()).phrase, 'room-12');
});

// ---- Wrong-guess lockout (src/lockout.js) -------------------------------------------------------

test('phrase lockout: 4 wrong are fine, the 5th locks; locked tries are never compared or sliced', async () => {
  const calls = fakeSlicer();
  const store = memoryStore();
  const perIp = limiter(1000);
  const e = { ...env(), lockoutStore: store, SLICE_RATE_IP: perIp };
  const wrong = () => sliceRequest({}, 'J', 'M', 'purple-walrus-taco');
  for (let i = 1; i <= 5; i++) {
    const res = await worker.fetch(await wrong(), e);
    assert.equal(res.status, 403, `try ${i}`);
    assert.equal((await res.json()).error, 'phrase');
  }
  // Locked: even the RIGHT phrase is refused, because it is not compared at all.
  const before = structuredClone(store.map.get('phrase/ip%3A203.0.113.9'));
  for (const req of [await sliceRequest(), await wrong()]) {
    const res = await worker.fetch(req, e);
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '5');
    assert.deepEqual(await res.json(), { error: 'locked', retryAfter: 5, message: 'Too many wrong tries. Wait 5 seconds and try again.' });
  }
  assert.deepEqual(store.map.get('phrase/ip%3A203.0.113.9'), before, 'a locked try changes nothing');
  assert.equal(calls.length, 0, 'the slicer is never reached');
  // SLICE_RATE_IP still counted every try, before anything else (unchanged).
  assert.equal(perIp.seen.length, 7);
  // Lock over: one more wrong try locks for 10 s.
  store.map.get('phrase/ip%3A203.0.113.9').until = 0;
  assert.equal((await worker.fetch(await wrong(), e)).status, 403);
  const res = await worker.fetch(await sliceRequest(), e);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).retryAfter, 10);
  // Lock over again: the right phrase slices and clears the counter.
  store.map.get('phrase/ip%3A203.0.113.9').until = 0;
  assert.equal((await worker.fetch(await sliceRequest(), e)).status, 200);
  assert.equal(store.map.size, 0);
  assert.equal(calls.length, 1);
});

test('phrase lockout: a broken cache falls open to the old behaviour', async () => {
  const calls = fakeSlicer();
  const quiet = console.error;
  console.error = () => {};
  try {
    const e = { ...env(), lockoutStore: memoryStore({ fail: true }) };
    for (let i = 0; i < 8; i++) {
      assert.equal((await worker.fetch(await sliceRequest({}, 'J', 'M', 'purple-walrus-taco'), e)).status, 403);
    }
    assert.equal((await worker.fetch(await sliceRequest(), e)).status, 200);
  } finally {
    console.error = quiet;
  }
  assert.equal(calls.length, 1);
});

test('teacher key lockout: 5 wrong keys lock; locked is refused without compare; right key clears', async () => {
  const store = memoryStore();
  const e = { ...env(), TEACHER_KEY: 'test-teacher-key-123', lockoutStore: store };
  const get = (key) => worker.fetch(new Request('https://uploadmymodel.com/api/teacher/class', {
    headers: { 'x-teacher-key': key, 'cf-connecting-ip': '198.51.100.7' },
  }), e);
  for (let i = 1; i <= 5; i++) assert.equal((await get('guess')).status, 401, `try ${i}`);
  const t0 = Date.now();
  const res = await get('test-teacher-key-123');
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '5');
  const body = await res.json();
  assert.equal(body.error, 'locked');
  assert.equal(body.message, 'Too many wrong tries. Wait 5 seconds and try again.');
  assert.ok(Date.now() - t0 < 250, 'no wrong-key wait: the key was never compared');
  // The class phrase counter is separate.
  assert.equal(store.map.has('phrase/ip%3A198.51.100.7'), false);
  store.map.get('teacher/ip%3A198.51.100.7').until = 0;
  assert.equal((await get('test-teacher-key-123')).status, 200);
  assert.equal(store.map.size, 0);
});

test('lockout is per device: two browsers on one school address are independent', async () => {
  const calls = fakeSlicer();
  const store = memoryStore();
  const e = { ...env(), lockoutStore: store };
  const kid = '0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';
  const other = 'A1B2C3D4-E5F6-4789-8abc-def012345678'; // upper case is the same device lower-cased
  const from = async (id, phrase) => {
    const req = await sliceRequest({}, 'J', 'M', phrase);
    req.headers.set('x-client-id', id);
    return worker.fetch(req, e);
  };
  for (let i = 0; i < 5; i++) assert.equal((await from(kid, 'purple-walrus-taco')).status, 403);
  assert.equal((await from(kid, 'Orange Walrus Taco')).status, 429); // this kid is locked...
  assert.equal((await from(other, 'Orange Walrus Taco')).status, 200); // ...the next desk is not
  assert.deepEqual([...store.map.keys()], [`phrase/${encodeURIComponent(`device:${kid}`)}`]);
  assert.equal(calls.length, 1);
});

test('lockout falls back to the address when the id is missing or not a UUID', async () => {
  const { whoFor } = await import('../src/lockout.js');
  const req = (id) => new Request('https://x.test/', { headers: { 'cf-connecting-ip': '203.0.113.9', ...(id === undefined ? {} : { 'x-client-id': id }) } });
  assert.equal(whoFor(req()), 'ip:203.0.113.9');
  for (const junk of ['', 'abcdef12-3456', 'not-a-uuid-at-all-really', '0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a-x', '0f8e7d6c5b4a439281706f5e4d3c2b1a']) {
    assert.equal(whoFor(req(junk)), 'ip:203.0.113.9', junk);
  }
  assert.equal(whoFor(req(' 0F8E7D6C-5B4A-4392-8170-6F5E4D3C2B1A ')), 'device:0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a');
  // Garbage ids from one address share the address counter.
  fakeSlicer();
  const store = memoryStore();
  const e = { ...env(), lockoutStore: store };
  for (let i = 0; i < 5; i++) {
    const r = await sliceRequest({}, 'J', 'M', 'purple-walrus-taco');
    r.headers.set('x-client-id', `junk-${i}`);
    assert.equal((await worker.fetch(r, e)).status, 403);
  }
  assert.equal((await worker.fetch(await sliceRequest(), e)).status, 429);
});

test('teacher key lockout is per device too: a student cannot lock the teacher out', async () => {
  const store = memoryStore();
  const e = { ...env(), TEACHER_KEY: 'test-teacher-key-123', lockoutStore: store };
  const get = (key, id) => worker.fetch(new Request('https://uploadmymodel.com/api/teacher/class', {
    headers: { 'x-teacher-key': key, 'x-client-id': id, 'cf-connecting-ip': '198.51.100.7' },
  }), e);
  const student = '11111111-2222-4333-8444-555555555555';
  const teacher = '66666666-7777-4888-9999-aaaaaaaaaaaa';
  for (let i = 0; i < 5; i++) assert.equal((await get('guess', student)).status, 401);
  assert.equal((await get('test-teacher-key-123', student)).status, 429);
  assert.equal((await get('test-teacher-key-123', teacher)).status, 200);
});

// Fake Cloudflare rate-limit binding: `limit` calls per key, then refuses. Records every key asked.
function fakeLimiter(limit) {
  const counts = new Map();
  const asked = [];
  return {
    asked,
    async limit({ key }) {
      asked.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key) <= limit };
    },
  };
}

test('wrong teacher keys count per address (made-up device ids do not help); right keys never count', async () => {
  const { resetKeyguard } = await import('../src/keyguard.js');
  resetKeyguard();
  const store = memoryStore();
  const limiter = fakeLimiter(3);
  const e = { ...env(), TEACHER_KEY: 'test-teacher-key-123', lockoutStore: store, WRONG_KEY_RATE_IP: limiter };
  let n = 0;
  const get = (key, ip = '198.51.100.20') => worker.fetch(new Request('https://uploadmymodel.com/api/teacher/class', {
    // A new random device id every time: the per-device lockout never sees 5 in a row.
    headers: { 'x-teacher-key': key, 'x-client-id': `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, 'cf-connecting-ip': ip },
  }), e);
  assert.equal((await get('test-teacher-key-123')).status, 200);
  assert.equal(limiter.asked.length, 0, 'a right key is never counted');
  for (let i = 1; i <= 3; i++) assert.equal((await get('guess')).status, 401, `wrong ${i}`);
  const over = await get('guess');
  assert.equal(over.status, 429);
  assert.equal((await over.json()).error, 'locked');
  // The right key still works from this address (Dalton 2026-09-28: a student must never lock the
  // teacher out; the whole school shares one address). Only wrong keys are refused once over.
  assert.equal((await get('test-teacher-key-123')).status, 200, 'right key still works');
  assert.equal((await get('guess')).status, 429, 'wrong keys still refused');
  assert.equal(limiter.asked.length, 5, 'only the 5 wrong keys were counted');
  assert.deepEqual([...new Set(limiter.asked)], ['teacher 198.51.100.20']);
  // Another address is not affected.
  assert.equal((await get('guess', '198.51.100.21')).status, 401);
});

test('wrong ARM passwords count per address too, apart from teacher keys', async () => {
  const { resetKeyguard } = await import('../src/keyguard.js');
  resetKeyguard();
  const limiter = fakeLimiter(2);
  const e = { ...env(), ARM_KEY: 'arm-secret-xyz', lockoutStore: memoryStore(), WRONG_KEY_RATE_IP: limiter };
  let n = 0;
  const post = (key) => worker.fetch(new Request('https://uploadmymodel.com/api/arm', {
    method: 'POST',
    headers: { 'x-arm-key': key, 'x-client-id': `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, 'cf-connecting-ip': '198.51.100.30' },
  }), e);
  assert.equal((await post('arm-secret-xyz')).status, 200);
  assert.equal((await post('nope')).status, 403);
  assert.equal((await post('nope')).status, 403);
  assert.equal((await post('nope')).status, 429);
  assert.equal((await post('arm-secret-xyz')).status, 200, 'the right password still works');
  assert.deepEqual(limiter.asked, ['arm 198.51.100.30', 'arm 198.51.100.30', 'arm 198.51.100.30']);
});

test('wrong-key limit falls open when the cache and the binding fail', async () => {
  const { resetKeyguard } = await import('../src/keyguard.js');
  resetKeyguard();
  const e = {
    ...env(), TEACHER_KEY: 'test-teacher-key-123', lockoutStore: memoryStore({ fail: true }),
    WRONG_KEY_RATE_IP: { limit: async () => { throw new Error('down'); } },
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    const get = (key) => worker.fetch(new Request('https://uploadmymodel.com/api/teacher/class', {
      headers: { 'x-teacher-key': key, 'cf-connecting-ip': '198.51.100.40' },
    }), e);
    assert.equal((await get('guess')).status, 401);
    assert.equal((await get('test-teacher-key-123')).status, 200);
  } finally {
    console.error = quiet;
  }
});

test("the teacher's locks never fail open: a broken class-setup read refuses the slice (503)", async () => {
  const calls = fakeSlicer();
  const e = env();
  const get = e.CLASS_KV.get;
  e.CLASS_KV.get = async (k) => { if (k === 'class') throw new Error('KV down'); return get(k); };
  e.TEACHER_KEY = 'test-teacher-key-123';
  const quiet = console.error;
  console.error = () => {};
  try {
    const res = await worker.fetch(await sliceRequest(), e);
    assert.equal(res.status, 503);
    assert.match((await res.json()).message, /could not be read/);
    assert.equal(calls.length, 0, 'nothing reached the slicer');
    // The teacher page does not get the open defaults either (saving them would wipe the setup).
    const t = await worker.fetch(new Request('https://uploadmymodel.com/api/teacher/class', {
      headers: { 'x-teacher-key': 'test-teacher-key-123', 'cf-connecting-ip': '198.51.100.50' },
    }), e);
    assert.equal(t.status, 503);
  } finally {
    console.error = quiet;
  }
});

test('a slicer with too many waiting ("slicer busy", 503) becomes a friendly try-again', async () => {
  globalThis.fetch = async () => new Response('{"error": "slicer busy"}', { status: 503 });
  const quiet = console.error;
  console.error = () => {};
  try {
    const res = await worker.fetch(await sliceRequest(), env());
    assert.equal(res.status, 503);
    assert.equal((await res.json()).message, 'The slicer is very busy right now. Wait a minute and try again.');
  } finally {
    console.error = quiet;
  }
});

test('search engines may list the student page and /legal; teacher, API, test pages and errors stay noindex', async () => {
  const e = { ...env(), ASSETS: { fetch: async (req) => new Response('page', { status: new URL(req.url).pathname === '/nope' ? 404 : 200, headers: { 'content-type': 'text/html' } }) } };
  const robots = async (path) => (await worker.fetch(new Request(`https://uploadmymodel.com${path}`), e, {})).headers.get('x-robots-tag');
  for (const path of ['/', '/legal', '/robots.txt', '/sitemap.xml']) assert.equal(await robots(path), null, path);
  for (const path of ['/teacher/', '/usb-test/', '/api/slicing', '/api/health', '/nope', '/icon.svg']) assert.equal(await robots(path), 'noindex, nofollow', path);
  const home = await worker.fetch(new Request('https://uploadmymodel.com/'), e, {});
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  // Scripts only from this site; WebAssembly may compile (meshoptimizer), JavaScript eval may not.
  assert.match(home.headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval';/);
  assert.doesNotMatch(home.headers.get('content-security-policy'), /'unsafe-eval'/);
  const www = await worker.fetch(new Request('https://www.uploadmymodel.com/'), e, {});
  assert.equal(www.status, 301);
  assert.equal(www.headers.get('x-robots-tag'), 'noindex, nofollow');
});

// Teacher accounts (src/teachers.ts, tested on its own in teachers.test.mjs) wired into this Worker's gate.
function accountsKv() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? JSON.parse(m.get(k).value) : null; },
    async put(k, value, opts) { m.set(k, { value, metadata: opts?.metadata }); },
    async delete(k) { m.delete(k); },
    async list({ prefix }) {
      return { keys: [...m].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata })), list_complete: true };
    },
  };
}

test('teacher accounts: start code, own password, session reaches every teacher call; changes are logged with the name', async () => {
  const { resetKeyguard } = await import('../src/keyguard.js');
  resetKeyguard();
  const e = { ...env(), TEACHER_KEY: 'test-teacher-key-123', TEACHERS_KV: accountsKv(), TEACHER_SESSION_KEY: 'test-session-secret', lockoutStore: memoryStore() };
  const call = (path, { method = 'GET', key, body, device = '12345678-aaaa-4bbb-8ccc-1234567890ab' } = {}) => worker.fetch(new Request(`https://uploadmymodel.com${path}`, {
    method,
    headers: { ...(key ? { 'x-teacher-key': key } : {}), 'x-client-id': device, 'cf-connecting-ip': '198.51.100.60', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }), e, {});

  assert.deepEqual(await (await call('/api/teachers')).json(), { people: [], shared: true, accounts: true });
  const added = await (await call('/api/teacher/people', { method: 'POST', key: 'test-teacher-key-123', body: { name: 'Axel' } })).json();
  assert.match(added.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  // The start code signs in, but only to choose a password.
  let res = await call('/api/teacher/signin', { method: 'POST', body: { id: 'axel', password: added.code } });
  assert.equal(res.status, 200);
  const setup = await res.json();
  assert.equal(setup.setup, true);
  res = await call('/api/teacher/class', { key: setup.token });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).message, 'Choose your own password first.');
  res = await call('/api/teacher/password', { method: 'POST', key: setup.token, body: { next: 'axels test password' } });
  assert.equal(res.status, 200);
  const { token } = await res.json();

  // The session works on every teacher call, the ARM password included, and changes carry the name.
  assert.equal((await call('/api/teacher/class', { key: token })).status, 200);
  assert.equal((await call('/api/teacher/arm', { key: token })).status, 200);
  assert.equal((await call('/api/teacher/slicing', { method: 'PUT', key: token, body: { phrase: 'cat', minutes: 90 } })).status, 200);
  assert.equal((await call('/api/teacher/slicing', { method: 'DELETE', key: token })).status, 200);
  const { changes } = await (await call('/api/teacher/changes', { key: token })).json();
  assert.deepEqual(changes.map((c) => `${c.who}: ${c.what}`), [
    'Axel: Closed slicing', 'Axel: Opened slicing for 1 h 30 min', 'Axel: Chose their password', 'Shared key: Added Axel',
  ]);

  // A wrong password counts like a wrong key: 5 lock that device, even for the right password.
  for (let i = 1; i <= 5; i++) {
    assert.equal((await call('/api/teacher/signin', { method: 'POST', body: { id: 'axel', password: 'not my password' } })).status, 401, `try ${i}`);
  }
  assert.equal((await call('/api/teacher/signin', { method: 'POST', body: { id: 'axel', password: 'axels test password' } })).status, 429);
  assert.equal((await call('/api/teacher/signin', { method: 'POST', body: { id: 'axel', password: 'axels test password' }, device: '87654321-aaaa-4bbb-8ccc-1234567890ab' })).status, 200);
});

test('teacher gate: nothing set up (no shared key, no accounts) refuses every teacher call', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const e = { ...env(), TEACHERS_KV: accountsKv() }; // accounts need the session secret too
    const res = await worker.fetch(new Request('https://uploadmymodel.com/api/teacher/me', { headers: { 'x-teacher-key': 'anything' } }), e, {});
    assert.equal(res.status, 401);
  } finally {
    console.error = quiet;
  }
});

test('/api/dvlog passes the da Vinci USB log to the Worker log, checked, and keeps nothing', async () => {
  const logged = [];
  const realLog = console.log;
  console.log = (s) => logged.push(s);
  const post = (body, method = 'POST') => worker.fetch(new Request('https://uploadmymodel.com/api/dvlog', {
    method, headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  }), env());
  try {
    let res = await post({ id: '0a1b2c3d', lines: ['1.0s < MDU:dvF200A000', 'watch: 42% · nozzles 210 / 208 °C', 'bad\u0007char'] });
    assert.equal(res.status, 204);
    assert.deepEqual(JSON.parse(logged.at(-1)), { message: 'dvlog', id: '0a1b2c3d', lines: ['1.0s < MDU:dvF200A000', 'watch: 42% · nozzles 210 / 208 °C', 'bad?char'] });
    const n = logged.length;
    for (const bad of [{ id: 'nope', lines: ['x'] }, { id: '0a1b2c3d', lines: [] }, { id: '0a1b2c3d', lines: ['x'.repeat(401)] },
      { id: '0a1b2c3d', lines: Array(61).fill('x') }, { id: '0a1b2c3d', lines: [5] }, 'not json']) {
      res = await post(bad);
      assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 40));
    }
    assert.equal((await post(null, 'GET')).status, 405);
    assert.equal(logged.length, n, 'nothing logged for a bad request');
  } finally {
    console.log = realLog;
  }
});
