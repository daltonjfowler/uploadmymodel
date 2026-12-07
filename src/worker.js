// uploadmymodel.com. Every request comes through here first (`run_worker_first`), like
// uploadmylaser's src/headers.ts:
//   1. http → https (301), and www.uploadmymodel.com → uploadmymodel.com.
//   2. /api/* is answered here. Everything else is the built student page in public/.
//   3. Every response gets the security headers below; HTML also gets the CSP.
//
// POST /api/slice does every check the real slicer will need (settings on the allowed lists and
// inside the teacher's locks, a sane STL that fits the bed, size limits, a safe file name) and then
// answers 501 until the slicing container exists (PLAN.md Phase 1). The page already handles the
// real answer: G-code bytes with a content-disposition file name.
//
// The teacher's class setup (which settings students may change, the class defaults, a note) lives
// in this app's own KV namespace under "class". GET /api/class is public; /api/teacher/* needs a
// teacher: a signed-in account (src/teachers.ts, the TEACHERS_KV namespace + TEACHER_SESSION_KEY
// secret) or the old shared TEACHER_KEY secret. Nothing set up = no teacher access.

import {
  DEFAULT_CLASS_CONFIG, LIMITS, PRINTER, checkAgainstClass, fileExtFor, printerById, formatMinutes, gcodeFileName, safeNamePart, summarize,
  toCuraOverrides, validateClassConfig, validateSettings,
} from '../shared/settings.js';
import { armAgainstClass, armIsUsed, toArmOverrides, validateArm } from '../shared/arm.js';
import { MAX_PHRASE, MIN_PHRASE, generatePhrase, normalizePhrase, validateOpenRequest } from '../shared/slicing.js';
import { TICKET_PATTERN } from './line.js';
import { lockout } from './lockout.js';
import { blockedResponse, countWrongKey } from './keyguard.js';
// The same file on all four uploadmy sites (wrangler's esbuild bundles the TypeScript; Node strips its types).
import { AccountError, accountRoute, checkCredential, logChange, readSignIn, setupAllows, signInOptions } from './teachers.ts';

const KV_CLASS = 'class';
const KV_SLICING = 'slicing'; // { phrase, until } while the teacher has slicing open
const MAX_TEACHER_BYTES = 4 * 1024;
const TEACHER_REJECT_DELAY_MS = 300;

const CANONICAL_HOST = 'uploadmymodel.com';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // 'wasm-unsafe-eval' lets the page compile WebAssembly (meshoptimizer: web/src/simplify.js), never
  // JavaScript eval; scripts still come only from this site.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  'upgrade-insecure-requests',
].join('; ');

const COMMON_HEADERS = [
  ['strict-transport-security', 'max-age=31536000; includeSubDomains'],
  ['x-content-type-options', 'nosniff'],
  ['x-frame-options', 'DENY'],
  ['referrer-policy', 'strict-origin-when-cross-origin'],
  // serial=(self): the printer USB test page (and later "print from USB"); nothing else gets it.
  ['permissions-policy', 'serial=(self), usb=(), camera=(), microphone=(), geolocation=(), payment=()'],
  ['cross-origin-opener-policy', 'same-origin'],
];

// Search engines may list the student page and /legal (Dalton 2026-10-21). Everything else (teacher,
// API, USB test, redirects, errors) keeps noindex.
const INDEXABLE = new Set(['/', '/legal', '/robots.txt', '/sitemap.xml']);
const NOINDEX = 'noindex, nofollow';

function isLocal(host) {
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
}

// Asset responses have immutable headers, so copy into a new Response first.
function withSecurityHeaders(response, pathname = '') {
  const copy = new Response(response.body, response);
  for (const [name, value] of COMMON_HEADERS) copy.headers.set(name, value);
  if (!(copy.status === 200 && INDEXABLE.has(pathname))) copy.headers.set('x-robots-tag', NOINDEX);
  const type = (copy.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type === 'text/html') copy.headers.set('content-security-policy', CONTENT_SECURITY_POLICY);
  return copy;
}

// Where to send this request instead, or null to answer it. The port is dropped: Cloudflare's
// alternate http ports do not speak https.
function redirectTarget(requestUrl) {
  const url = new URL(requestUrl);
  const host = url.hostname.toLowerCase();
  const isWww = host === 'www.' + CANONICAL_HOST;
  if (!isWww && (url.protocol !== 'http:' || isLocal(host))) return null;
  url.protocol = 'https:';
  if (isWww) url.hostname = CANONICAL_HOST;
  url.port = '';
  return url.toString();
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

// Messages are shown to students as-is, so they are written for them.
function refuse(status, message, extra = {}) {
  return json(status, { error: 'refused', message, ...extra });
}

const encoder = new TextEncoder();

// Secret comparison that leaks nothing through timing: both sides hashed to 32 bytes, then
// Cloudflare's timingSafeEqual (same as uploadmylaser's src/constant-time.ts). Node (the unit
// tests) has no crypto.subtle.timingSafeEqual; the loop does the same, never stopping early.
export async function constantTimeEquals(a, b) {
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(left, right);
  const x = new Uint8Array(left);
  const y = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// Per-address fuses (Cloudflare rate-limit bindings, wrangler.jsonc). A whole school reaches us
// from ONE public address, so these are only ever as tight as a whole class needs (Dalton's rule:
// never tighter than SLICE_RATE_ALL, the limit for everyone). They stop one person at home from
// guessing the class phrase or hammering the line and KV; the per-browser limit (slicerBudget)
// keeps things fair inside school.
function addressKey(request) {
  return `ip ${request.headers.get('cf-connecting-ip') ?? 'unknown'}`;
}

async function overLimit(limiter, request) {
  if (!limiter) return false;
  return !(await limiter.limit({ key: addressKey(request) })).success;
}

// The saved class setup, or the open defaults if none is saved (or it no longer passes the
// checks, e.g. after a setting was removed from shared/settings.js).
// When the READ itself fails (KV down): `strict` gives null, so a slice is refused instead of
// running with every lock open and no print-time limit, and the teacher page does not load the
// open defaults (saving those would wipe the real setup). The public page gets the defaults.
async function readClassConfig(env, { strict = false } = {}) {
  try {
    const saved = await env.CLASS_KV?.get(KV_CLASS, 'json');
    if (saved) {
      const v = validateClassConfig(saved);
      if (v.ok) return v.config;
      console.error(JSON.stringify({ message: 'saved class setup no longer valid; using defaults', errors: v.errors }));
    }
  } catch (e) {
    console.error(JSON.stringify({ message: 'class setup read failed', error: String(e) }));
    if (strict) return null;
  }
  return DEFAULT_CLASS_CONFIG;
}

const CLASS_READ_FAILED = 'The class settings could not be read just now. Wait a minute and try again.';

// The teacher's open slicing window, or null when closed (or run out).
async function readSlicing(env) {
  try {
    const rec = await env.CLASS_KV?.get(KV_SLICING, 'json');
    if (rec && typeof rec.phrase === 'string' && Number(rec.until) > Date.now()) return rec;
  } catch (e) {
    console.error(JSON.stringify({ message: 'slicing window read failed', error: String(e) }));
  }
  return null;
}

// Credential checked first (src/teachers.ts checkCredential: a password or start code when signing
// in, else a session or the old shared key); a wrong one waits a moment (slows guessing). Nothing
// set up (no shared key, no accounts) means no teacher endpoint at all: never fall open. The
// wrong-guess lockout (src/lockout.js, kind 'teacher') is checked BEFORE the compare: a locked
// device is refused without comparing. It counts per DEVICE (the page's x-client-id), never per
// address: a school shares one IP, and a per-address lockout would let one student lock out the
// teacher or the class. A script can make up device ids, so WRONG credentials also count per
// address (src/keyguard.js, 20 a minute): only past that is an address refused, and right ones are
// never counted. A wrong password, start code or session counts exactly like a wrong key.
// { who } = a teacher; { refused } = the answer to send.
async function teacherCheck(request, env, cred) {
  // TEACHER_KEY_2: the old second shared key (a student teacher); delete that secret to remove it.
  if (!env.TEACHER_KEY && !env.TEACHER_KEY_2 && !(env.TEACHERS_KV && env.TEACHER_SESSION_KEY)) {
    console.error(JSON.stringify({ message: 'no teacher key or accounts set up; teacher endpoint refused' }));
  } else {
    // Too many wrong tries from one address only slows down WRONG ones (src/keyguard.js): every
    // credential is still checked, so the right one always works. A whole school shares one address,
    // and a student must never be able to lock the teacher out (Dalton, 2026-09-28).
    const lock = await lockout(env, 'teacher', request);
    if (lock.locked) return { refused: lock.response(json) };
    const who = await checkCredential(env, cred, Date.now());
    if (who) {
      await lock.right();
      return { who };
    }
    await lock.wrong();
    const nowBlocked = await countWrongKey(env, 'teacher', request); // only wrong ones count
    if (nowBlocked) return { refused: blockedResponse(json, nowBlocked) };
  }
  await new Promise((r) => setTimeout(r, TEACHER_REJECT_DELAY_MS));
  return { refused: json(401, { error: 'key', message: 'Wrong teacher key.' }) };
}

// An account error as this site's JSON. The shared sign-in box (teacher-account.ts) shows `error`,
// this site's pages show `message`, so both carry the sentence.
function accountRefusal(status, message) {
  return json(status, { error: message, message });
}

// The "Assistant to the Regional Manager" password (ARM_KEY secret; header x-arm-key). Its own
// per-device lockout ('arm'), checked before the compare, like the teacher key. null = right.
async function armKeyRefusal(request, env) {
  const expected = env.ARM_KEY ?? '';
  if (expected === '') return json(403, { error: 'arm', message: 'The Assistant to the Regional Manager tab is not set up on this site yet.' });
  const lock = await lockout(env, 'arm', request);
  if (lock.locked) return lock.response(json);
  if (await constantTimeEquals(request.headers.get('x-arm-key') ?? '', expected)) {
    await lock.right();
    return null;
  }
  await lock.wrong();
  const nowBlocked = await countWrongKey(env, 'arm', request); // only wrong passwords count
  if (nowBlocked) return blockedResponse(json, nowBlocked);
  await new Promise((r) => setTimeout(r, TEACHER_REJECT_DELAY_MS));
  return json(403, { error: 'arm', message: 'That password is not right. Ask your teacher.' });
}

async function handleTeacher(request, env, url, ctx) {
  const path = url.pathname;
  // Signing in sends the name and password in the body; every other call sends the session (or the
  // old shared key) in x-teacher-key.
  const cred = path === '/api/teacher/signin' && request.method === 'POST'
    ? await readSignIn(request)
    : request.headers.get('x-teacher-key') ?? '';
  const checked = await teacherCheck(request, env, cred);
  if (checked.refused) return checked.refused;
  const who = checked.who;
  if (who.setup && !setupAllows(path)) return accountRefusal(403, 'Choose your own password first.');
  // Sign-in, password, teacher accounts and recent changes (src/teachers.ts).
  const account = await accountRoute(request, path, env, env.CLASS_KV, who, cred, Date.now());
  if (account) return account;
  // Every teacher CHANGE is logged with the name ("Recent changes" on the teacher page).
  const changed = (what) => logChange(env.CLASS_KV, who, what, Date.now());
  if (url.pathname === '/api/teacher/slicing') {
    if (request.method === 'GET') {
      const rec = await readSlicing(env);
      return json(200, { engine: !!slicerSender(env), open: !!rec, phrase: rec?.phrase ?? null, until: rec?.until ?? null, suggestion: generatePhrase() });
    }
    if (request.method === 'DELETE') {
      await env.CLASS_KV?.delete(KV_SLICING);
      await changed('Closed slicing');
      // Nothing more can come in: let the slicers sleep (and stop billing) now.
      if (env.slicerStopIdle) ctx?.waitUntil?.(env.slicerStopIdle().catch(() => {}));
      return json(200, { open: false });
    }
    if (request.method !== 'PUT') return json(405, { error: 'method', message: 'Use GET, PUT or DELETE.' });
    let body;
    try {
      body = JSON.parse(new TextDecoder().decode(await request.arrayBuffer()).slice(0, MAX_TEACHER_BYTES));
    } catch {
      return json(400, { error: 'json', message: 'The page sent something the server could not read.' });
    }
    const v = validateOpenRequest(body);
    if (!v.ok) {
      return json(400, {
        error: 'invalid',
        message: `The class phrase needs ${MIN_PHRASE} to ${MAX_PHRASE} letters or numbers.`,
        details: [v.error],
      });
    }
    if (!env.CLASS_KV) return json(503, { error: 'storage', message: 'Storage is not set up on this server.' });
    if (v.keep) {
      // New phrase, same window: students with the old phrase are asked for the new one.
      const rec = await readSlicing(env);
      if (!rec) return json(409, { error: 'closed', message: 'Slicing is closed. Press "Open slicing" to open it with this phrase.' });
      const ttl = Math.max(60, Math.ceil((rec.until - Date.now()) / 1000) + 60);
      await env.CLASS_KV.put(KV_SLICING, JSON.stringify({ phrase: v.phrase, until: rec.until }), { expirationTtl: ttl });
      await changed('Set a new class phrase');
      return json(200, { open: true, phrase: v.phrase, until: rec.until, engine: !!slicerSender(env) });
    }
    const until = Date.now() + v.minutes * 60_000;
    // KV forgets it by itself a minute after it runs out.
    await env.CLASS_KV.put(KV_SLICING, JSON.stringify({ phrase: v.phrase, until }), { expirationTtl: v.minutes * 60 + 60 });
    await changed(`Opened slicing for ${formatMinutes(v.minutes)}`);
    // Wake the slicer now, so the first student does not wait for it.
    const send = slicerSender(env);
    if (send) ctx?.waitUntil?.(send('/health', { method: 'GET' }).catch(() => {}));
    return json(200, { open: true, phrase: v.phrase, until, engine: !!send });
  }
  if (url.pathname === '/api/teacher/warmup') {
    if (request.method !== 'POST') return json(405, { error: 'method', message: 'Use POST.' });
    const send = slicerSender(env);
    if (!send) return json(501, { error: 'engine_not_ready', message: 'This site has no slicer connected yet.' });
    const t0 = Date.now();
    try {
      const r = await send('/health', { method: 'GET' });
      const body = await r.json();
      return json(r.ok ? 200 : 502, { ok: r.ok, engine: body.engine ?? null, seconds: Math.round((Date.now() - t0) / 100) / 10 });
    } catch {
      return json(503, { error: 'slicer', message: 'The slicer did not answer. Try again in a minute.' });
    }
  }
  // The ARM password in plain text, for a teacher who forgot it (Dalton, 2026-10-29). Only behind the teacher gate.
  if (url.pathname === '/api/teacher/arm') {
    if (request.method !== 'GET') return json(405, { error: 'method', message: 'Use GET.' });
    return json(200, { password: env.ARM_KEY || null });
  }
  if (url.pathname !== '/api/teacher/class') return json(404, { error: 'not_found', message: 'No such API.' });
  if (request.method === 'GET') {
    const config = await readClassConfig(env, { strict: true });
    return config ? json(200, config) : json(503, { error: 'storage', message: CLASS_READ_FAILED });
  }
  if (request.method !== 'PUT') return json(405, { error: 'method', message: 'Use GET or PUT.' });
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_TEACHER_BYTES) return json(413, { error: 'size', message: 'That is too much to save.' });
  const text = new TextDecoder().decode(bytes);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'json', message: 'The page sent something the server could not read.' });
  }
  const v = validateClassConfig(body);
  if (!v.ok) return json(400, { error: 'invalid', message: 'Some of those values are not allowed.', details: v.errors });
  if (!env.CLASS_KV) return json(503, { error: 'storage', message: 'Storage is not set up on this server.' });
  await env.CLASS_KV.put(KV_CLASS, JSON.stringify(v.config));
  await changed('Saved the class settings');
  return json(200, v.config);
}

/**
 * Check a binary STL made by the page (web/src/viewer.js exportPlateSTL): the length matches the
 * triangle count, every number is real, and every corner is inside the printer. The page checks
 * all of this too; the server does not trust it.
 */
export function checkPlateSTL(buf, printer = PRINTER) {
  if (buf.byteLength < 84 + 50) return { ok: false, message: 'The model file is empty.' };
  const view = new DataView(buf);
  const count = view.getUint32(80, true);
  if (84 + count * 50 !== buf.byteLength) return { ok: false, message: 'The model file is damaged. Reload the page and try again.' };
  if (count > LIMITS.maxTriangles) return { ok: false, message: `The model has too much detail (${count} triangles, the most is ${LIMITS.maxTriangles}).` };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0, off = 84; t < count; t++, off += 50) {
    for (let v = 0; v < 3; v++) {
      for (let a = 0; a < 3; a++) {
        const n = view.getFloat32(off + 12 + v * 12 + a * 4, true);
        if (!Number.isFinite(n)) return { ok: false, message: 'The model file has broken numbers in it.' };
        if (n < min[a]) min[a] = n;
        if (n > max[a]) max[a] = n;
      }
    }
  }
  const m = printer.edgeMarginMm - 0.01; // the page places to the margin; allow float rounding
  const tol = 0.01;
  const inside = min[0] >= m && min[1] >= m && max[0] <= printer.bed.x - m && max[1] <= printer.bed.y - m
    && min[2] >= -tol && max[2] <= printer.bed.z + tol;
  if (!inside) return { ok: false, message: 'Part of the model is outside the printer. Move it back onto the bed.' };
  if (min[2] > 0.05) return { ok: false, message: 'The model is floating above the bed. Reload the page and try again.' };
  const size = [0, 1, 2].map((a) => Math.round((max[a] - min[a]) * 10) / 10);
  return { ok: true, triangles: count, size };
}

// How to reach the slicer: the Cloudflare Container (src/index.js puts slicerSend on env when the
// SLICER binding exists), or SLICER_URL for local dev (container running in Docker). null = none.
function slicerSender(env) {
  if (env.slicerSend) return env.slicerSend;
  if (env.SLICER_URL) return (path, init) => fetch(new URL(path, env.SLICER_URL), init);
  return null;
}

// Bill fuse for the slicer (Cloudflare rate-limit bindings, wrangler.jsonc): per browser, then for
// everyone. Keyed by the page's x-client-id, not the IP: a school shares one public IP. Only
// checked for requests that passed every other check, so mistakes never spend the budget. The page
// makes up its own id, so this is only fairness between students: SLICE_RATE_IP (handleSlice) is
// the limit a made-up id cannot get round.
async function slicerBudget(request, env) {
  const id = request.headers.get('x-client-id') ?? '';
  const key = /^[A-Za-z0-9-]{8,64}$/.test(id) ? `client ${id}` : `ip ${request.headers.get('cf-connecting-ip') ?? ''}`;
  if (env.SLICE_RATE && !(await env.SLICE_RATE.limit({ key })).success) {
    return refuse(429, 'You are slicing very fast. Wait a minute and try again.');
  }
  if (env.SLICE_RATE_ALL && !(await env.SLICE_RATE_ALL.limit({ key: 'everyone' })).success) {
    return refuse(429, 'The slicer is very busy right now. Wait a minute and try again.');
  }
  return null;
}

async function handleSlice(request, env) {
  // Browsers always send the length for a form upload; without it the whole body would be read
  // before any size check.
  if (!request.headers.has('content-length')) return refuse(411, 'The upload did not say how big it is. Reload and try again.');
  const length = Number(request.headers.get('content-length'));
  if (!(length >= 0) || length > LIMITS.maxUploadBytes + 64 * 1024) {
    return refuse(413, `That plate is too big to send (the most is ${LIMITS.maxUploadBytes / 1048576} MB).`);
  }
  // The class gate, only when a slicer is connected (without one there is nothing to open). It
  // comes before reading the upload, so a closed site does no work at all.
  if (slicerSender(env)) {
    // Every try counts, right or wrong, BEFORE the phrase is compared: otherwise guessing is free.
    // 60 a minute per address, the same as SLICE_RATE_ALL, so a school is never limited harder.
    if (await overLimit(env.SLICE_RATE_IP, request)) {
      return refuse(429, 'A lot of slicing is coming from your school right now. Wait a minute and try again.');
    }
    const open = await readSlicing(env);
    if (!open) {
      return json(403, { error: 'closed', message: 'Slicing is closed right now. Your teacher opens it during class.' });
    }
    // The page makes a ticket for every slice (its place in the line). A page from before the line
    // has none: it must be reloaded.
    if (!TICKET_PATTERN.test(request.headers.get('x-slice-ticket') ?? '')) {
      return refuse(400, 'This page is out of date. Reload the page, then press Slice again.', { reload: true });
    }
    // Wrong-guess lockout (src/lockout.js), per device: a locked one is refused WITHOUT comparing.
    const lock = await lockout(env, 'phrase', request);
    if (lock.locked) return lock.response(json);
    if (!(await constantTimeEquals(normalizePhrase(request.headers.get('x-class-phrase')), open.phrase))) {
      await lock.wrong();
      return json(403, { error: 'phrase', message: "That class phrase is not right. Check the board and type it again." });
    }
    await lock.right();
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    return refuse(400, 'The page sent something the server could not read. Reload and try again.');
  }

  let settingsInput;
  try {
    settingsInput = JSON.parse(String(form.get('settings') ?? '{}'));
  } catch {
    return refuse(400, 'The print settings could not be read. Reload and try again.');
  }
  const checked = validateSettings(settingsInput);
  if (!checked.ok) return refuse(400, 'Those print settings are not allowed. Press "Back to class settings" and try again.', { details: checked.errors });
  // The teacher's locks and print-time limit: if they cannot be read, do not slice without them.
  const classConfig = await readClassConfig(env, { strict: true });
  if (!classConfig) return refuse(503, CLASS_READ_FAILED);
  const locked = checkAgainstClass(checked.settings, classConfig);
  if (locked.length) {
    return refuse(400, `Your teacher has locked ${locked.join(', ')}. Reload the page to get the class settings.`, { locked });
  }

  // The "Assistant to the Regional Manager" tab (shared/arm.js): more settings and colour-change
  // pauses, only with its password (the ARM_KEY secret), per-device lockout like the phrase.
  let armInput = null;
  try {
    armInput = JSON.parse(String(form.get('arm') ?? 'null'));
  } catch {
    return refuse(400, 'The extra settings could not be read. Reload and try again.');
  }
  const arm = validateArm(armInput);
  if (!arm.ok) return refuse(400, 'Those extra settings are not allowed. Reload the page and try again.', { details: arm.errors });
  const printer = printerById(checked.settings.printer);
  // The ARM tab and colour pauses are written and tested for the Workhorse only.
  if (armIsUsed(arm.arm) && !printer.arm) {
    return refuse(400, `The extra settings and colour pauses are for the Workhorse only. Set them back to "Profile default" for the ${printer.short}.`);
  }
  if (armIsUsed(arm.arm)) {
    const refused = await armKeyRefusal(request, env);
    if (refused) return refused;
    const armLocked = armAgainstClass(arm.arm, checked.settings, classConfig);
    if (armLocked.length) {
      return refuse(400, `Your teacher has locked the setting that ${armLocked.join(', ')} changes. Set it back to "Profile default".`, { locked: armLocked });
    }
  }

  const model = form.get('model');
  if (!model || typeof model === 'string') return refuse(400, 'No model was sent.');
  if (model.size > LIMITS.maxUploadBytes) return refuse(413, `That plate is too big (the most is ${LIMITS.maxUploadBytes / 1048576} MB).`);
  const stlBytes = await model.arrayBuffer();
  const stl = checkPlateSTL(stlBytes, printer);
  if (!stl.ok) return refuse(400, stl.message);

  const fileName = gcodeFileName(form.get('fileName'), form.get('name'), form.get('modelName'), checked.settings.material, checked.settings.printer);

  // The slicer (container/), if this deployment has one (see slicerSender).
  const send = slicerSender(env);
  if (send) {
    const tooFast = await slicerBudget(request, env);
    if (tooFast) return tooFast;
    const meshName = safeNamePart(form.get('modelName'), 'plate', LIMITS.maxFileNameLength);
    return sliceWithEngine(send, stlBytes, checked.settings, {
      arm: arm.arm, fileName, maxPrintMinutes: classConfig.maxPrintMinutes, meshName, ticket: request.headers.get('x-slice-ticket'), env,
    });
  }

  return json(501, {
    error: 'engine_not_ready',
    message: 'Your settings and model passed every check. The slicing engine is not connected yet.',
    fileName,
    summary: summarize(checked.settings),
    settings: checked.settings,
    cura: toCuraOverrides(checked.settings),
    model: { triangles: stl.triangles, sizeMm: stl.size },
  });
}

async function sliceWithEngine(send, stlBytes, settings, { arm = null, fileName, maxPrintMinutes = 0, meshName = 'plate', ticket = null, env }) {
  let res;
  const headers = {
    'content-type': 'model/stl',
    'x-cura-settings': JSON.stringify({ ...toCuraOverrides(settings), ...toArmOverrides(arm, settings) }),
    'x-model-name': meshName, // written into the G-code as ";MESH:<name>.stl", like Cura
  };
  if (arm?.pauses?.length) headers['x-pauses'] = JSON.stringify(arm.pauses);
  try {
    res = await send('/slice', { method: 'POST', body: stlBytes, headers }, { ticket });
  } catch (err) {
    // From the line in front of the slicer (src/line.js sliceThroughLine).
    if (err?.code === 'full') return refuse(503, 'The line for the slicer is very long right now. Wait a few minutes and try again.');
    if (err?.code === 'reload') return refuse(400, 'This page is out of date. Reload the page, then press Slice again.', { reload: true });
    if (err?.code === 'left') {
      // The teacher closed slicing while this student waited (the page stops asking for its place).
      if (!(await readSlicing(env))) return json(403, { error: 'closed', message: 'Slicing closed while you were in line. Your teacher opens it during class.' });
      return refuse(409, 'You left the line for the slicer. Press Slice to try again.');
    }
    return refuse(503, 'The slicer is not answering. Try again in a minute.');
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error(JSON.stringify({ message: 'slicer refused', status: res.status, detail: detail.slice(0, 300) }));
    // container/server.py SLICE_BUDGET_S ran out.
    // container/server.py: too many slices already waiting there (e.g. the line failed).
    if (res.status === 503 && /slicer busy/.test(detail)) {
      return refuse(503, 'The slicer is very busy right now. Wait a minute and try again.');
    }
    if (/took too long/.test(detail)) {
      return refuse(502, 'This plate takes too long to slice. Try fewer models on the plate, Fast quality, or supports off if it does not need them.');
    }
    // container/server.py outside_build_volume: a brim, mold or skirt would reach past the bed.
    if (/"outside"/.test(detail)) {
      return refuse(400, 'Your print (with its brim, skirt or mold) would go past the edge of the bed. Move it toward the middle, or pick a narrower brim.');
    }
    return refuse(502, 'The slicer could not slice this model. Check it in the 3D view, or ask your teacher.');
  }
  const time = Number(res.headers.get('x-print-time-s'));
  const grams = Number(res.headers.get('x-filament-g'));
  const layers = res.headers.get('x-layers');
  // The teacher's longest-print limit, checked against the slicer's own estimate.
  if (maxPrintMinutes && time > maxPrintMinutes * 60) {
    await res.body?.cancel();
    return refuse(400, `This print would take about ${formatMinutes(time / 60)}. Your teacher's limit is ${formatMinutes(maxPrintMinutes)}. `
      + 'Try Fast quality, less infill, or make the model smaller.', { tooLong: true, printMinutes: Math.round(time / 60) });
  }
  const summary = [time ? formatMinutes(time / 60) : null, grams ? `${Math.round(grams)} g of plastic` : null, layers ? `${layers} layers` : null]
    .filter(Boolean).join(' · ');
  // Read the whole file before answering: if the student closes the tab mid-download, the slicer
  // connection is already finished, not cut off. (A few MB; well inside Worker memory.)
  let gcode;
  try {
    gcode = await res.arrayBuffer();
  } catch {
    return refuse(502, 'The slicer stopped halfway. Try again.');
  }
  return new Response(gcode, {
    status: 200,
    headers: {
      // The Replicator+ gets a .makerbot file (a zip, container/makerbot.py), every other printer G-code.
      'content-type': fileExtFor(settings.printer) === 'makerbot' ? 'application/octet-stream' : 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${fileName}"`,
      // Raft layers before the print: a .makerbot tool path numbers them from 0 (the page's preview needs it).
      'x-raft-layers': res.headers.get('x-raft-layers') ?? '0',
      'cache-control': 'no-store',
      // Headers are Latin-1 only; "·" and friends go URL-encoded (the page decodes them).
      'x-print-summary': encodeURIComponent(summary),
      // "5@25,12.5@60": the colour-change pauses the slicer put in (height mm @ layer, counted from 1 like the Preview tab).
      'x-pauses-done': res.headers.get('x-pauses-done') ?? '',
    },
  });
}

const POLLED = new Set(['/api/slicing', '/api/class', '/api/slice/line']);

async function handleApi(request, env, url, ctx) {
  if (url.pathname === '/api/health') return json(200, { ok: true, engine: !!slicerSender(env) });
  // The public endpoints that read KV or the line's Durable Object share one generous per-address
  // limit (API_RATE_IP, wrangler.jsonc: 3000 a minute). What a class needs: each waiting or slicing
  // page asks /api/slice/line every 2 s (web/src/main.js watchLine: 30 a minute), and the line holds
  // at most MAX_WAITING (80) + 2 slicing, so 82 x 30 = 2460 a minute; plus /api/slicing (every 2 min
  // and once per slice) and /api/class (once per page load). A class of 35 all in line is 1050.
  if (POLLED.has(url.pathname) && await overLimit(env.API_RATE_IP, request)) {
    return json(429, { error: 'busy', message: 'Too many requests from your network. Wait a minute and try again.' });
  }
  if (url.pathname === '/api/slicing') {
    // Public: is slicing open, and until when. Never the phrase.
    const rec = await readSlicing(env);
    return json(200, { engine: !!slicerSender(env), open: !!rec, until: rec?.until ?? null });
  }
  if (url.pathname === '/api/class') {
    if (request.method !== 'GET') return json(405, { error: 'method', message: 'Use GET.' });
    return json(200, await readClassConfig(env));
  }
  // The teacher sign-in list (public): names only, never anything secret. It lists KV, so it counts
  // against the same per-address limit as the other public KV reads.
  if (url.pathname === '/api/teachers') {
    if (request.method !== 'GET') return json(405, { error: 'method', message: 'Use GET.' });
    if (await overLimit(env.API_RATE_IP, request)) return json(429, { error: 'busy', message: 'Too many requests from your network. Wait a minute and try again.' });
    return json(200, await signInOptions(env));
  }
  // Everything under /api/teacher/ needs a teacher, even paths that do not exist.
  if (url.pathname.startsWith('/api/teacher/')) {
    try {
      return await handleTeacher(request, env, url, ctx);
    } catch (e) {
      if (e instanceof AccountError) return accountRefusal(e.status, e.message);
      throw e;
    }
  }
  // Unlocking the "Assistant to the Regional Manager" tab: is this password right? (The slice
  // checks it again; this only opens the tab.) Counts per IP like any API call, plus its lockout.
  if (url.pathname === '/api/arm') {
    if (request.method !== 'POST') return json(405, { error: 'method', message: 'Use POST.' });
    if (await overLimit(env.API_RATE_IP, request)) return json(429, { error: 'busy', message: 'Too many requests from your network. Wait a minute and try again.' });
    return (await armKeyRefusal(request, env)) ?? json(200, { ok: true });
  }
  // Your place in the line for the slicer (src/line.js). Asked every 2 s while a slice waits or
  // runs; it only reaches the line's Durable Object, never a container, and not even that while
  // slicing is closed (students still waiting then lose their place and are told it closed).
  if (url.pathname === '/api/slice/line') {
    const ticket = url.searchParams.get('ticket') ?? '';
    if (!TICKET_PATTERN.test(ticket)) return json(400, { error: 'ticket', message: 'Bad ticket.' });
    if (!env.sliceLineStatus || !(await readSlicing(env))) return json(200, { state: 'none' });
    try {
      if (request.method === 'DELETE') {
        await env.sliceLineCancel(ticket);
        return json(200, { state: 'cancelled' });
      }
      if (request.method !== 'GET') return json(405, { error: 'method', message: 'Use GET or DELETE.' });
      return json(200, await env.sliceLineStatus(ticket));
    } catch {
      return json(200, { state: 'none' }); // the line is only a hint: the slice itself goes on
    }
  }
  if (url.pathname === '/api/slice') {
    if (request.method !== 'POST') return json(405, { error: 'method', message: 'Use POST.' });
    return handleSlice(request, env);
  }
  if (url.pathname === '/api/dvlog') return handleDvLog(request, env);
  return json(404, { error: 'not_found', message: 'No such API.' });
}

// The da Vinci box's USB log (web/src/main.js dvForwarder), passed on so Dalton (and Claude, with
// `wrangler tail`) can watch Evan's printer while it is tested (2026-12-07: prints sat at 100%).
// Printer answers only (model, firmware, temperatures, cartridge, frames), never anything about the
// student. Written to the Worker log and nowhere else; nothing is kept in KV.
export const DVLOG_MAX_LINES = 60;
export const DVLOG_MAX_LINE = 400;
async function handleDvLog(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'method', message: 'Use POST.' });
  if (await overLimit(env.API_RATE_IP, request)) return json(429, { error: 'busy', message: 'Too many requests from your network. Wait a minute and try again.' });
  const text = await request.text();
  if (text.length > 32 * 1024) return json(413, { error: 'size', message: 'Too much at once.' });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'json', message: 'Send JSON.' });
  }
  const id = String(body?.id ?? '');
  const lines = body?.lines;
  if (!/^[0-9a-f]{8}$/.test(id) || !Array.isArray(lines) || !lines.length || lines.length > DVLOG_MAX_LINES
    || lines.some((l) => typeof l !== 'string' || l.length > DVLOG_MAX_LINE)) {
    return json(400, { error: 'lines', message: 'Bad log.' });
  }
  // Printable characters only, so nothing odd lands in the log.
  console.log(JSON.stringify({ message: 'dvlog', id, lines: lines.map((l) => l.replace(/[^\x20-\x7e°·…✓]/g, '?')) }));
  return new Response(null, { status: 204 });
}

export default {
  async fetch(request, env, ctx) {
    const target = redirectTarget(request.url);
    if (target !== null) {
      return withSecurityHeaders(new Response(null, { status: 301, headers: { location: target } }));
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return withSecurityHeaders(await handleApi(request, env, url, ctx));
    return withSecurityHeaders(await env.ASSETS.fetch(request), url.pathname);
  },
};
