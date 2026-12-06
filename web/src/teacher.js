// Teacher page: the sign-in, then which settings students may change and what they start at, then a
// note to students. Saves to /api/teacher/class; the Worker checks it with the same rules
// (shared/settings.js validateClassConfig) and the student page follows it.

import './style.css';
import {
  CLASS_DEFAULTS, DEFAULT_CLASS_CONFIG, MATERIALS, MAX_CLASS_MESSAGE, PRINTERS, PRINT_LIMITS, SETTINGS, formatMinutes, qualitiesFor, summarize,
} from '../../shared/settings.js';
import { $, el } from './dom.js';
import { initThemeButton } from './theme.js';
import { mountAccount } from './teacher-account.ts';

const KEY_STORAGE = 'umm.teacherKey'; // the sign-in (an old saved key here still works until it is deleted)

// A random id for this browser (the same one the student page makes), sent as x-client-id: the
// server's wrong-key lockout counts per device, so one student cannot lock the teacher out.
const CLIENT_ID = (() => {
  try {
    let id = localStorage.getItem('umm.client') ?? '';
    if (!id) localStorage.setItem('umm.client', (id = crypto.randomUUID()));
    return id;
  } catch {
    return crypto.randomUUID(); // no storage: a new id for this page only
  }
})();

initThemeButton($('#theme'));

let config = structuredClone(DEFAULT_CLASS_CONFIG);

function say(text, tone = 'plain') {
  const s = $('#status');
  s.textContent = text;
  s.dataset.tone = tone;
}

// ---- Sign-in ------------------------------------------------------------------------------------

// The sign-in box (teacher-account.ts) is mounted at the end of this file, once everything it calls exists.
let account = null;

/** Any teacher call: the sign-in as x-teacher-key. A refused sign-in (401) shows the sign-in box again. */
async function teacherFetch(path, method = 'GET', body) {
  const key = account?.credential() ?? '';
  if (!key) throw new Error('Sign in first (top of this page).');
  let r;
  try {
    r = await fetch(path, {
      method,
      headers: { 'x-teacher-key': key, 'x-client-id': CLIENT_ID, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the server. Check the network.');
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) {
    account.refused();
    throw new Error('Your sign-in ended. Sign in again at the top of this page.');
  }
  if (r.ok && method !== 'GET') account.refreshChanges();
  return { r, j };
}

/** A teacher call that throws the server's sentence when it fails. */
async function teacherApi(path, method = 'GET', body) {
  const { r, j } = await teacherFetch(path, method, body);
  if (r.status === 429 && j.error === 'locked') throw new Error(lockedMessage(j));
  if (!r.ok) throw new Error(j.message ?? `Something went wrong (${r.status}).`);
  return j;
}

const api = (method, body) => teacherApi('/api/teacher/class', method, body);

// Too many wrong keys from this browser: the server waits before it checks keys again.
function lockedMessage(j) {
  return j.message ?? `Too many wrong tries. Wait ${j.retryAfter ?? 5} seconds and try again.`;
}

// ---- The settings table ---------------------------------------------------------------------------

function control(def) {
  const value = config.defaults[def.id];
  const select = el('select', { 'aria-label': `${def.label}: starts at` });
  const options = def.kind === 'range'
    ? Array.from({ length: (def.max - def.min) / def.step + 1 }, (_, i) => {
      const v = def.min + i * def.step;
      return { id: v, label: `${v}${def.unit}` };
    })
    // Class defaults are for the Workhorse: the Neptune's layer heights start at its Everyday profile.
    : def.id === 'quality' ? qualitiesFor('workhorse').map((q) => ({ id: q.id, label: `${q.layerMm.toFixed(2)} mm · ${q.label}` })) : def.options;
  for (const opt of options) {
    const o = el('option', { value: String(opt.id) }, opt.id === CLASS_DEFAULTS[def.id] ? `${opt.label} (school)` : opt.label);
    if (opt.id === value) o.selected = true;
    select.append(o);
  }
  select.addEventListener('change', () => {
    const opt = options.find((o) => String(o.id) === select.value);
    config.defaults = { ...config.defaults, [def.id]: opt.id };
    renderSummary();
  });
  return select;
}

function renderRows() {
  const body = $('#rows');
  body.innerHTML = '';
  for (const def of SETTINGS) {
    const tr = el('tr');
    const name = el('td');
    name.append(el('strong', {}, def.label), el('small', {}, def.help));
    const openCell = el('td');
    const toggle = el('label', { class: 'toggle' });
    const cb = el('input', { type: 'checkbox', role: 'switch', 'aria-label': `Students can change ${def.label}` });
    cb.checked = config.open[def.id];
    const word = el('span', {}, cb.checked ? 'Yes' : 'Locked 🔒');
    cb.addEventListener('change', () => {
      config.open = { ...config.open, [def.id]: cb.checked };
      word.textContent = cb.checked ? 'Yes' : 'Locked 🔒';
      tr.classList.toggle('is-locked', !cb.checked);
    });
    toggle.append(cb, el('span', { class: 'switch', 'aria-hidden': 'true' }), word);
    openCell.append(toggle);
    const valueCell = el('td');
    valueCell.append(control(def));
    tr.classList.toggle('is-locked', !cb.checked);
    tr.append(name, openCell, valueCell);
    body.append(tr);
  }
  $('#message').value = config.message;
  $('#count').textContent = String(config.message.length);
  const max = $('#maxPrint');
  max.innerHTML = '';
  for (const m of PRINT_LIMITS) {
    const o = el('option', { value: String(m) }, m ? formatMinutes(m) : 'No limit');
    if (m === (config.maxPrintMinutes ?? 0)) o.selected = true;
    max.append(o);
  }
  $('#usbCopy').checked = config.usbCopy !== false;
  renderPrinters();
  const allowed = config.materials ?? DEFAULT_CLASS_CONFIG.materials;
  $('#materials').innerHTML = '';
  for (const m of MATERIALS) {
    const label = el('label', { class: 'limit-row' });
    const box = el('input', { type: 'checkbox', 'data-material': m.id });
    box.checked = allowed.includes(m.id);
    box.addEventListener('change', () => {
      const next = MATERIALS.filter((x) => document.querySelector(`[data-material="${x.id}"]`).checked).map((x) => x.id);
      if (!next.length) {
        box.checked = true;
        say('Students need at least one material.', 'error');
        return;
      }
      config.materials = next;
    });
    label.append(box, el('span', {}, `${m.name}: ${m.blurb}`));
    $('#materials').append(label);
  }
  renderSummary();
}

$('#usbCopy').addEventListener('change', () => {
  config.usbCopy = $('#usbCopy').checked;
});

// The Workhorse is always allowed; a box for each other printer: Dalton's Elegoo Neptune 3 Pro
// (2026-11-28) and his friend's Neptune 4 Plus (2026-12-04).
function renderPrinters() {
  const allowed = config.printers ?? DEFAULT_CLASS_CONFIG.printers;
  $('#printers').innerHTML = '';
  for (const p of PRINTERS.filter((x) => x.id !== 'workhorse')) {
    const label = el('label', { class: 'limit-row' });
    const box = el('input', { type: 'checkbox', id: `printer-${p.id}`, 'data-printer': p.id });
    box.checked = allowed.includes(p.id);
    box.addEventListener('change', () => {
      const on = new Set(PRINTERS.filter((x) => x.id === 'workhorse' || document.querySelector(`[data-printer="${x.id}"]`)?.checked).map((x) => x.id));
      config.printers = PRINTERS.map((x) => x.id).filter((id) => on.has(id));
    });
    label.append(box, el('span', {}, `${p.name} too (${p.toolHead}, ${p.material} ${p.filamentMm} mm, ${p.teacherNote}; bed ${p.bed.x} × ${p.bed.y} mm, files end in -${p.fileSuffix}${p.fileExt ? `.${p.fileExt}` : ''})`));
    $('#printers').append(label);
  }
}

$('#maxPrint').addEventListener('change', () => {
  config.maxPrintMinutes = Number($('#maxPrint').value);
});

function renderSummary() {
  $('#summary').textContent = `Students start at: ${summarize(config.defaults)}.`;
}

$('#message').maxLength = MAX_CLASS_MESSAGE;
$('#message').addEventListener('input', () => {
  config.message = $('#message').value;
  $('#count').textContent = String(config.message.length);
});

// ---- Load / save ----------------------------------------------------------------------------------

// Signed in: open the class setup, the slicing window and the rest.
async function openClassSetup() {
  say('Opening…');
  try {
    config = await api('GET');
    renderRows();
    $('#setup').hidden = false;
    $('#warmCard').hidden = false;
    $('#slicingCard').hidden = false;
    loadSlicing();
    loadArm();
    say('Class setup loaded.', 'ok');
  } catch (e) {
    say(e.message, 'error');
  }
}

// Signed out: hide everything a teacher sees.
function closeClassSetup() {
  for (const id of ['#setup', '#warmCard', '#slicingCard', '#armCard']) $(id).hidden = true;
  $('#armPassword').textContent = '';
  clearInterval(slicingTimer);
  say('');
}

$('#school').addEventListener('click', () => {
  config = structuredClone(DEFAULT_CLASS_CONFIG);
  config.message = $('#message').value;
  renderRows();
  say('Back to the school profile with everything open. Press Save to keep it.');
});

$('#save').addEventListener('click', async () => {
  say('Saving…');
  try {
    config = await api('PUT', { ...config, message: $('#message').value });
    renderRows();
    const locked = SETTINGS.filter((d) => !config.open[d.id]).map((d) => d.label);
    say(locked.length ? `Saved. Locked for students: ${locked.join(', ')}.` : 'Saved. Students can change every setting.', 'ok');
  } catch (e) {
    say(e.message, 'error');
  }
});

$('#warmup').addEventListener('click', async () => {
  $('#warmStatus').textContent = 'Waking the slicer…';
  try {
    const { r, j } = await teacherFetch('/api/teacher/warmup', 'POST');
    $('#warmStatus').textContent = r.ok ? `Ready (${j.engine ?? 'slicer'}, answered in ${j.seconds} s).`
      : r.status === 429 && j.error === 'locked' ? lockedMessage(j) : (j.message ?? `Not ready (${r.status}).`);
  } catch (e) {
    $('#warmStatus').textContent = e.message;
  }
});

// ---- Assistant to the Regional Manager password ----------------------------------------------------

async function loadArm() {
  try {
    const { r, j } = await teacherFetch('/api/teacher/arm');
    if (!r.ok) return;
    $('#armPassword').textContent = j.password ?? 'Not set up on this site yet.';
    $('#armCard').hidden = false;
  } catch { /* the card stays hidden */ }
}

// ---- Slicing window + class phrase ------------------------------------------------------------------

const slicingApi = (method, body) => teacherApi('/api/teacher/slicing', method, body);

let slicingTimer = null;
function showSlicing(s) {
  const now = $('#slicingNow');
  const open = s.open && s.until > Date.now();
  clearInterval(slicingTimer);
  const paint = () => {
    const left = Math.max(0, Math.round((s.until - Date.now()) / 60000));
    now.textContent = open
      ? `Slicing is open until ${new Date(s.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (${left} min left).`
      : 'Slicing is closed. Students can still open and set up models.';
    if (open && s.until <= Date.now()) loadSlicing();
  };
  now.className = `slicing-now ${open ? 'open' : 'closed'}`;
  $('#bigPhrase').hidden = !open;
  $('#bigPhrase').textContent = open ? s.phrase : '';
  $('#phraseApply').disabled = !open;
  paint();
  if (open) slicingTimer = setInterval(paint, 30_000);
  $('#slicingNote').textContent = s.engine === false ? 'No slicer is connected to this site yet, so Slice still says "not connected".' : '';
}

async function loadSlicing() {
  try {
    const s = await slicingApi('GET');
    if (!$('#phraseSet').value) $('#phraseSet').value = s.phrase ?? s.suggestion ?? '';
    showSlicing(s);
  } catch (e) {
    $('#slicingNote').textContent = e.message;
  }
}

$('#phraseNew').addEventListener('click', async () => {
  try {
    $('#phraseSet').value = (await slicingApi('GET')).suggestion;
  } catch (e) {
    $('#slicingNote').textContent = e.message;
  }
});

$('#phraseApply').addEventListener('click', async () => {
  try {
    const s = await slicingApi('PUT', { phrase: $('#phraseSet').value, keep: true });
    $('#phraseSet').value = s.phrase;
    showSlicing(s);
    say(`New phrase is set. Put "${s.phrase}" on the board.`, 'ok');
  } catch (e) {
    say(e.message, 'error');
  }
});

$('#slicingOpen').addEventListener('click', async () => {
  try {
    const s = await slicingApi('PUT', { phrase: $('#phraseSet').value, minutes: Number($('#slicingMinutes').value) });
    $('#phraseSet').value = s.phrase;
    showSlicing(s);
    say(`Slicing is open. Put "${s.phrase}" on the board.`, 'ok');
  } catch (e) {
    say(e.message, 'error');
  }
});

$('#slicingClose').addEventListener('click', async () => {
  try {
    showSlicing(await slicingApi('DELETE'));
    say('Slicing is closed.', 'ok');
  } catch (e) {
    say(e.message, 'error');
  }
});

// A saved sign-in opens the class setup without a click (mountAccount → onSignedIn).
account = mountAccount({
  root: $('#account'),
  storageKey: KEY_STORAGE,
  headers: () => ({ 'x-client-id': CLIENT_ID }),
  onSignedIn: () => void openClassSetup(),
  onSignedOut: closeClassSetup,
});
