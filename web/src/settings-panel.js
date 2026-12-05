// The "Print settings" card, top right, shaped like Cura's: a header with a one-line summary,
// then Recommended (four big controls) or Custom (every student setting, grouped, plus the
// teacher's locked settings greyed out). Both tabs edit the same settings object.

import {
  ADHESION_CHOICES, DEFAULT_CLASS_CONFIG, INFILL_PATTERNS, MATERIALS, PRINTERS, materialById, SECTIONS, SETTINGS, SIMPLE_ADHESION, SIMPLE_QUALITIES, lockedRows,
  SUPPORT_CHOICES, TREE_SUPPORT_INFILL, applyClassLocks, defaultQualityFor, isClassDefault, presetsFor, printerById, qualitiesFor, qualityById, summarize, wallChoicesFor,
  validateClassConfig, validateSettings,
} from '../../shared/settings.js';
import {
  ARM_LABEL, ARM_PAUSES, ARM_SECTIONS, ARM_SETTINGS, activeArm, armIsUsed, armLockedByClass, armOverrides, armWithinClass, summarizeArm, validateArm,
} from '../../shared/arm.js';
import { el, esc } from './dom.js';
import { patternIcon } from './pattern-icons.js';

// Only the settings the student changed are stored, so everything else follows the teacher's
// class defaults, even when the teacher changes them later.
const STORE_SETTINGS = 'umm.mySettings';
const STORE_MODE = 'umm.settingsMode';
const STORE_OPEN = 'umm.settingsOpen';
// The third tab's choices (kept like the others) and its password (this tab only: sessionStorage,
// so a shared Chromebook forgets it when the tab closes).
const STORE_ARM = 'umm.myArm';
const STORE_ARM_KEY = 'umm.armKey';
// Support advice thresholds, mm² of red (faces needing support) on the plate: under `none` counts
// as nothing (specks), under `tiny` prints fine without supports (a small tip, the top of a hole),
// from `lots` on, turning the model is worth a try.
const SUPPORT_RED = { none: 5, tiny: 25, lots: 1500 };

function load(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage blocked: settings still work for this visit */ }
}

// What the infill number means, in plain words.
function infillWords(v) {
  if (v === 0) return 'Hollow: only walls, top and bottom. Weak.';
  if (v <= 10) return 'Very light. Good for display pieces.';
  if (v <= 25) return 'Normal. Right for most prints.';
  if (v <= 50) return 'Strong. Uses more plastic and time.';
  if (v < 100) return 'Very strong and heavy. Slow.';
  return 'Solid plastic. Heaviest and slowest.';
}

function angleWords(v, s = {}) {
  // Dalton 2026-12-05: "LulzBot's default" only on the LulzBot; a Neptune 4 Plus mode names itself.
  const own = presetsFor(s.quality, s.printer ?? 'workhorse').supportAngle;
  if (own !== undefined && v === own) return `The ${qualityById(s.quality, s.printer).label} setting for the ${printerById(s.printer).short}. Right for most prints like these.`;
  if (v === 60 && (s.printer ?? 'workhorse') === 'workhorse') return "LulzBot's default. Right for most models.";
  if (v <= 45) return 'Lots of support. Even gentle slopes get held up. Uses more plastic.';
  if (v <= 55) return 'More support than normal. Better for tricky models.';
  if (v === 60) return 'A common choice. Right for most models.';
  if (v <= 70) return 'Less support. Steep slopes print on their own but may droop a little.';
  return 'Very little support. Only nearly flat overhangs get held up. Expect droop.';
}

const WORDS = { infillDensity: infillWords, supportAngle: angleWords };
const defOf = (id) => SETTINGS.find((d) => d.id === id);

/** A setting's value in words, e.g. "0.18 mm · Fine detail" or "20%". */
export function valueText(id, value) {
  const def = defOf(id);
  if (def.kind === 'range') return `${value}${def.unit}`;
  return def.options.find((o) => o.id === value)?.label ?? String(value);
}

export class SettingsPanel extends EventTarget {
  constructor(root, hint) {
    super();
    this.root = root;
    this.hint = hint;
    // The teacher's class setup; replaced by setClassConfig() once /api/class answers.
    this.config = DEFAULT_CLASS_CONFIG;
    const raw = load(STORE_SETTINGS, {});
    const stored = validateSettings(raw);
    // Keep only keys that were really stored (validateSettings fills the rest with defaults).
    this.mine = stored.ok ? Object.fromEntries(Object.keys(raw).filter((k) => k in stored.settings).map((k) => [k, stored.settings[k]])) : {};
    this.settings = applyClassLocks({ ...this.config.defaults, ...this.mine }, this.config);
    if (this.settings.support !== 'none') this.lastPlacement = this.settings.support;
    const armStored = validateArm(load(STORE_ARM, null));
    this.arm = armStored.ok ? armStored.arm : { settings: {}, pauses: [] };
    try {
      this.armKey = sessionStorage.getItem(STORE_ARM_KEY) ?? '';
    } catch {
      this.armKey = '';
    }
    const mode = load(STORE_MODE, 'recommended');
    this.mode = ['custom', 'arm'].includes(mode) ? mode : 'recommended';
    if (this.mode === 'arm' && !this.armKey) this.mode = 'custom';
    this.open = load(STORE_OPEN, true) !== false;
    this.openSections = new Set(['pauses', 'printer', 'material', 'quality', 'infill', 'support']);
    this.overhangs = 0; // mm² of red faces on the plate, from the viewer
    this.hasModels = false;
    this.render();
  }

  get value() {
    return { ...this.settings };
  }

  /**
   * The third tab's choices the teacher's locks allow: a choice that changes a locked setting (a
   * custom layer height once Layer height is locked, vase mode once Walls or Infill is) is left
   * out. this.arm (and the browser's copy) keeps it, for when the teacher opens the setting again.
   */
  get armActive() {
    return armWithinClass(this.arm, this.config);
  }

  /** The third tab's part of a slice, or null when it is locked or changes nothing. */
  get armValue() {
    const arm = this.armActive;
    if (!this.printer.arm) return null; // the ARM tab is for the Workhorse only
    return this.armKey && armIsUsed(arm) ? arm : null;
  }

  /** The printer the student is slicing for (shared/settings.js PRINTERS). */
  get printer() {
    return printerById(this.settings.printer);
  }

  /** The printers the teacher allows (class setup `printers`). */
  allowedPrinters() {
    const ids = this.config.printers ?? DEFAULT_CLASS_CONFIG.printers;
    return PRINTERS.filter((p) => ids.includes(p.id));
  }

  /** Switch printer: its own layer heights, so a layer height of the other printer becomes this one's default. */
  setPrinter(id) {
    if (this.settings.printer === id) return;
    const quality = qualityById(this.settings.quality, id).id === this.settings.quality ? this.settings.quality : defaultQualityFor(id);
    this.commit(this.withPresets({ ...this.settings, printer: id, quality }));
    this.render();
    this.dispatchEvent(new Event('change'));
  }

  printerPicker() {
    const seg = el('div', { class: 'seg material printer', role: 'radiogroup', 'aria-label': 'Printer' });
    for (const p of this.allowedPrinters()) {
      const on = this.settings.printer === p.id;
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(on), class: on ? 'on' : '' }, p.short);
      b.addEventListener('click', () => this.setPrinter(p.id));
      this.hintOn(b, p.name, `${p.toolHead}, ${p.filamentMm} mm filament, bed ${p.bed.x} × ${p.bed.y} mm.\n\nSlice for the printer you will print on: a file for one printer must never go into the other.`);
      seg.append(b);
    }
    return seg;
  }

  /** A choice setting's options for the chosen printer (layer heights and wall widths differ). */
  optionsFor(def) {
    if (def.id === 'quality') return qualitiesFor(this.settings.printer).map((q) => ({ id: q.id, label: `${q.layerMm.toFixed(2)} mm · ${q.label}`, blurb: q.blurb }));
    if (def.id === 'walls') return wallChoicesFor(this.settings.printer);
    return def.options;
  }

  setArm(next) {
    const v = validateArm(next);
    if (!v.ok) return;
    this.arm = v.arm;
    save(STORE_ARM, this.arm);
    this.render();
    this.dispatchEvent(new Event('change'));
  }

  /** The password was right (the page checked it with /api/arm): open the tab. */
  unlockArm(key) {
    this.armKey = key;
    try {
      sessionStorage.setItem(STORE_ARM_KEY, key);
    } catch { /* fine: open for this page only */ }
    this.mode = 'arm';
    save(STORE_MODE, 'arm');
    this.render();
    this.dispatchEvent(new Event('change'));
  }

  /** Close the tab again (a wrong or changed password, or the student pressed Lock). */
  lockArm() {
    this.armKey = '';
    try {
      sessionStorage.removeItem(STORE_ARM_KEY);
    } catch { /* fine */ }
    if (this.mode === 'arm') this.mode = 'custom';
    this.render();
    this.dispatchEvent(new Event('change'));
  }

  set(id, value) {
    if (this.settings[id] === value) return;
    const next = { ...this.settings, [id]: value };
    this.commit(id === 'quality' ? this.withPresets(next) : next);
    if (id === 'support' && value !== 'none') this.lastPlacement = value;
    this.render();
    this.dispatchEvent(new Event('change'));
  }

  /**
   * `next` with the presets of its layer height (presetsFor: the Neptune 4 Plus modes) in place of the
   * old one's: picking a mode always sets that mode's choices. Locked settings stay the teacher's. A
   * value only the old mode set goes back to the class default, unless the student changed it since.
   */
  withPresets(next) {
    const from = presetsFor(this.settings.quality, this.settings.printer);
    const to = presetsFor(next.quality, next.printer);
    if (from === to) return next;
    const out = { ...next };
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
      if (!this.config.open[k]) continue;
      if (k in from && !(k in to) && out[k] !== from[k]) continue;
      out[k] = k in to ? to[k] : this.config.defaults[k];
    }
    return out;
  }

  /** Put new settings in place and remember the student's own choices (not the class default). */
  commit(next) {
    for (const [k, v] of Object.entries(next)) {
      if (this.settings[k] === v) continue;
      if (v === this.config.defaults[k]) delete this.mine[k];
      else this.mine[k] = v;
    }
    this.settings = next;
    save(STORE_SETTINGS, this.mine);
  }

  /** The teacher's class setup: locked settings snap to the teacher's value. */
  setClassConfig(input) {
    const v = validateClassConfig(input);
    if (!v.ok) return;
    const before = JSON.stringify([this.settings, this.armValue]);
    this.config = v.config;
    this.settings = applyClassLocks({ ...this.config.defaults, ...this.mine }, this.config);
    if (this.settings.support !== 'none') this.lastPlacement = this.settings.support;
    this.render();
    if (JSON.stringify([this.settings, this.armValue]) !== before) this.dispatchEvent(new Event('change'));
  }

  isLocked(id) {
    return !this.config.open[id];
  }

  // One greyed-out line for a setting the teacher locked.
  lockedLine(id) {
    const def = defOf(id);
    const r = el('div', { class: 'locked-line' });
    r.innerHTML = `<span>🔒 ${esc(def.label)}</span><strong>${esc(valueText(id, this.settings[id]))}</strong>`;
    this.hintOn(r, def.label, `Your teacher set this for the class. ${def.help}`);
    return r;
  }

  /** The settings the chosen printer and mode start with: the class defaults, then the mode's presets
   * (presetsFor) where the teacher has not locked the setting. */
  modeDefaults() {
    const { printer, quality } = this.settings;
    const out = { ...this.config.defaults, printer, quality };
    for (const [k, v] of Object.entries(presetsFor(quality, printer))) if (this.config.open[k]) out[k] = v;
    return out;
  }

  /** Back to the mode's own settings: keeps the printer, the layer height and the third tab. */
  resetMode() {
    const next = this.modeDefaults();
    this.mine = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== this.config.defaults[k]));
    this.settings = next;
    save(STORE_SETTINGS, this.mine);
    this.render();
    this.dispatchEvent(new Event('change'));
  }

  reset() {
    this.settings = { ...this.config.defaults };
    this.mine = {};
    this.arm = { settings: {}, pauses: [] };
    save(STORE_SETTINGS, this.mine);
    save(STORE_ARM, this.arm);
    this.render();
    this.dispatchEvent(new Event('change'));
  }

  /**
   * The viewer tells us how much of the plate hangs in the air (mm² of red), and how much of that
   * is over the model rather than over the bed (overModel; null = not worked out yet), for the
   * support advice. Only re-renders when the advice would change.
   */
  setPlateInfo(info) {
    const was = this.adviceKind();
    if ('overhangs' in info) this.overhangs = info.overhangs;
    if ('overModel' in info) this.overModel = info.overModel;
    if ('hasModels' in info) this.hasModels = info.hasModels;
    if (was !== this.adviceKind()) this.render();
  }

  // ---- Rendering ----------------------------------------------------------------------------

  render() {
    const scroll = this.root.querySelector('.settings-body')?.scrollTop ?? 0;
    // Re-rendering replaces every control; give focus back to the same one afterwards, or the
    // next arrow key would go to the page (and move the model) instead of the slider.
    const active = this.root.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = active ? `${active.tagName}|${active.getAttribute('aria-label') ?? active.textContent.trim()}` : null;
    const armOn = !!this.armValue;
    const changed = !isClassDefault(this.settings, this.config.defaults) || armOn;
    const armWords = armOn ? summarizeArm(this.armActive, this.settings) : '';
    this.root.classList.toggle('collapsed', !this.open);
    clearTimeout(this.hintTimer);
    this.hint.hidden = true; // its target is about to be replaced
    this.root.innerHTML = '';

    const header = el('button', { class: 'settings-head', type: 'button', 'aria-expanded': String(this.open) });
    header.innerHTML = `
      <span class="settings-icon" aria-hidden="true">⚙</span>
      <span class="settings-title">
        <strong>Print settings</strong>
        <span class="settings-summary">${esc(summarize(this.settings))}${armWords ? ` · ${esc(armWords)}` : ''}</span>
      </span>
      <span class="profile-tag ${changed ? 'changed' : ''}">${changed ? 'Changed' : 'Class settings'}</span>
      <span class="chev" aria-hidden="true">${this.open ? '▴' : '▾'}</span>`;
    header.addEventListener('click', () => {
      this.open = !this.open;
      save(STORE_OPEN, this.open);
      this.render();
    });
    this.root.append(header);
    if (!this.open) return;

    const tabs = el('div', { class: 'seg tabs three', role: 'tablist' });
    for (const [id, label] of [['recommended', 'Recommended'], ['custom', 'Custom'], ['arm', ARM_LABEL]]) {
      const on = this.mode === id || (id === 'arm' && this.mode === 'arm-lock');
      const text = id === 'arm' && !this.armKey ? `🔒 ${label}` : label;
      const b = el('button', { type: 'button', role: 'tab', class: `${on ? 'on' : ''} ${id === 'arm' ? 'arm-tab' : ''}`.trim(), 'aria-selected': String(on) }, text);
      b.addEventListener('click', () => {
        this.mode = id === 'arm' && !this.armKey ? 'arm-lock' : id;
        if (this.mode !== 'arm-lock') save(STORE_MODE, id);
        this.render();
      });
      tabs.append(b);
    }
    this.root.append(tabs);

    const body = el('div', { class: 'settings-body' });
    if (this.config.message) {
      const note = el('p', { class: 'class-note' });
      note.append(el('strong', {}, 'From your teacher: '), document.createTextNode(this.config.message));
      body.append(note);
    }
    if (this.mode === 'recommended') this.renderRecommended(body);
    else if (this.mode === 'arm-lock') this.renderArmLock(body);
    else if (this.mode === 'arm' && !this.printer.arm) {
      body.append(el('p', { class: 'note arm-intro' }, `These extra settings are for the Workhorse only. The ${this.printer.short} uses everything in Recommended and Custom.`));
    } else if (this.mode === 'arm') this.renderArm(body);
    else this.renderCustom(body);
    this.root.append(body);

    const foot = el('div', { class: 'settings-foot' });
    // Dalton 2026-12-05: on another printer than the class's, "Back to class settings" goes back to
    // the Workhorse, so there is also a reset that keeps the printer and the mode.
    const classPrinter = this.config.defaults.printer ?? 'workhorse';
    if (this.settings.printer !== classPrinter) {
      const mode = this.modeDefaults();
      const differs = Object.keys(mode).some((k) => this.settings[k] !== mode[k]);
      const q = qualityById(this.settings.quality, this.settings.printer);
      const own = el('button', { type: 'button', class: 'linkbtn', disabled: differs ? null : '' }, `↺ Reset to ${q.label} defaults`);
      own.addEventListener('click', () => this.resetMode());
      this.hintOn(own, `Reset to ${q.label} defaults`, `Stays on the ${this.printer.short} and ${q.label}; everything else goes back to what ${q.label} sets.`);
      foot.append(own);
    }
    const reset = el('button', { type: 'button', class: 'linkbtn', disabled: changed ? null : '' },
      this.settings.printer !== classPrinter ? `↺ Back to class settings (${printerById(classPrinter).short})` : '↺ Back to class settings');
    reset.addEventListener('click', () => this.reset());
    foot.append(reset);
    this.root.append(foot);
    body.scrollTop = scroll;
    if (focusKey) {
      const again = [...this.root.querySelectorAll('button, input, select')]
        .find((n) => `${n.tagName}|${n.getAttribute('aria-label') ?? n.textContent.trim()}` === focusKey);
      again?.focus({ preventScroll: true });
    }
  }

  /** The filaments the teacher allows (class setup `materials`). */
  allowedMaterials() {
    const ids = this.config.materials ?? DEFAULT_CLASS_CONFIG.materials;
    return MATERIALS.filter((m) => ids.includes(m.id));
  }

  materialPicker() {
    const seg = el('div', { class: 'seg material', role: 'radiogroup', 'aria-label': 'Material' });
    for (const m of this.allowedMaterials()) {
      const on = this.settings.material === m.id;
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(on), class: on ? 'on' : '' }, m.label);
      b.addEventListener('click', () => this.set('material', m.id));
      this.hintOn(b, m.name, `${m.blurb}\n\nMake sure this filament is in the printer before you print. The file name ends in "${m.suffix ? `-${m.suffix}` : 'nothing extra'}" so you can tell.`);
      seg.append(b);
    }
    return seg;
  }

  renderRecommended(body) {
    const s = this.settings;
    const q = qualityById(s.quality, s.printer);

    if (this.allowedPrinters().length > 1) {
      const pr = this.block(body, 'Printer', { label: 'Printer', help: 'The printer you will print on. Each printer gets its own G-code.' });
      pr.append(this.printerPicker(), el('p', { class: 'note' }, `${this.printer.name} · ${this.printer.toolHead} · ${this.printer.filamentMm} mm ${this.printer.material}`));
    }

    if (this.printer.id === 'workhorse' && this.allowedMaterials().length > 1) {
      const mat = this.block(body, 'Material', { label: 'Material', help: 'The plastic your print is made of. Pick the one that is loaded in the printer.' });
      mat.append(this.materialPicker(), el('p', { class: 'note' }, materialById(s.material).blurb));
    }

    // Print quality: big buttons, like picking a Cura profile. Fast and Standard here; Fine detail
    // lives in Custom (if a student picked it there, it shows here too).
    const quality = this.block(body, 'Print quality', defOf('quality'));
    if (this.isLocked('quality')) quality.append(this.lockedLine('quality'));
    const seg = el('div', { class: 'seg quality', role: 'radiogroup', 'aria-label': 'Print quality' });
    for (const opt of qualitiesFor(s.printer).filter((o) => SIMPLE_QUALITIES.includes(o.id) || o.id === s.quality)) {
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(s.quality === opt.id), class: s.quality === opt.id ? 'on' : '' });
      b.innerHTML = `<strong>${esc(opt.label)}</strong><small>${opt.layerMm.toFixed(2)} mm</small>`;
      b.addEventListener('click', () => this.set('quality', opt.id));
      this.hintOn(b, opt.label, `${opt.layerMm.toFixed(2)} mm layers. ${opt.blurb}`);
      seg.append(b);
    }
    if (!this.isLocked('quality')) quality.append(seg, el('p', { class: 'note' }, q.blurb));

    // Infill slider.
    const infill = this.block(body, 'Infill', defOf('infillDensity'));
    infill.append(this.isLocked('infillDensity') ? this.lockedLine('infillDensity') : this.rangeSlider('infillDensity'));

    // Supports: on/off, then where they may grow and from what angle.
    const support = this.block(body, 'Support', defOf('support'));
    support.append(this.isLocked('support') ? this.lockedLine('support') : this.supportToggle());
    // Right under the switch, so it is seen without scrolling: do I need supports?
    const advice = this.supportAdvice();
    if (advice) support.append(advice);
    if (s.support !== 'none') {
      if (!this.isLocked('support')) support.append(this.placementPicker());
      if (this.isLocked('supportAngle')) support.append(this.lockedLine('supportAngle'));
      else {
        const angle = el('div', { class: 'sub-setting' });
        angle.append(el('span', { class: 'sub-label' }, 'Support overhang angle'));
        angle.append(this.rangeSlider('supportAngle', true));
        this.hintOn(angle, defOf('supportAngle').label, defOf('supportAngle').help);
        support.append(angle);
      }
    }

    // Adhesion: Skirt | Brim (Raft and None live in Custom; if one is picked there, it shows here too).
    const adhesion = this.block(body, 'Adhesion', defOf('adhesion'));
    if (this.isLocked('adhesion')) adhesion.append(this.lockedLine('adhesion'));
    else {
      adhesion.append(this.adhesionPicker(SIMPLE_ADHESION.includes(s.adhesion) ? SIMPLE_ADHESION : [...SIMPLE_ADHESION, s.adhesion]));
      adhesion.append(el('p', { class: 'note' }, ADHESION_CHOICES.find((a) => a.id === s.adhesion)?.blurb ?? ''));
    }
  }

  renderCustom(body, arm = false) {
    const s = this.settings;
    const active = arm ? activeArm(this.armActive, s) : {};
    const sections = (arm
      ? [...ARM_SECTIONS.filter((x) => x.first), ...SECTIONS, ...ARM_SECTIONS.filter((x) => !x.first)]
      : SECTIONS).filter((x) => x.id !== 'printer' || this.allowedPrinters().length > 1);
    for (const sec of sections) {
      const open = this.openSections.has(sec.id);
      const wrap = el('section', { class: `cat ${open ? 'open' : ''}` });
      const head = el('button', { type: 'button', class: 'cat-head', 'aria-expanded': String(open) });
      head.innerHTML = `<span class="cat-icon" aria-hidden="true">${sec.icon}</span><span>${esc(sec.label)}</span><span class="chev" aria-hidden="true">${open ? '▴' : '▾'}</span>`;
      head.addEventListener('click', () => {
        if (open) this.openSections.delete(sec.id);
        else this.openSections.add(sec.id);
        this.render();
      });
      wrap.append(head);
      if (open) {
        const rows = el('div', { class: 'cat-rows' });
        if (sec.id === 'pauses') this.pauseRows(rows);
        else if (sec.id === 'support') this.supportRows(rows, s);
        else for (const def of SETTINGS.filter((d) => d.section === sec.id)) rows.append(this.customRow(def, arm));
        this.extraRows(sec.id, rows, s);
        // The third tab's extra rows for this section; a row whose parent setting is off is hidden.
        if (arm) {
          for (const def of ARM_SETTINGS.filter((d) => d.section === sec.id && !d.merged)) {
            if (def.needs && Object.entries(def.needs).some(([k, want]) => (this.arm.settings[k] ?? 'profile') !== want)) continue;
            if (def.needsBase && Object.entries(def.needsBase).some(([k, want]) => s[k] !== want)) continue;
            rows.append(this.armRow(def, active));
          }
        }
        wrap.append(rows);
      }
      body.append(wrap);
    }

    // Teacher-locked settings, shown so students can see (and learn) what the printer will do.
    const locked = el('section', { class: 'cat locked open' });
    locked.innerHTML = `<div class="cat-head static"><span class="cat-icon" aria-hidden="true">🔒</span><span>Set by your teacher</span></div>`;
    const rows = el('div', { class: 'cat-rows' });
    for (const group of lockedRows(this.settings)) {
      rows.append(el('div', { class: 'row-group' }, group.section));
      for (const [label, value] of group.rows) {
        const r = el('div', { class: 'row lockedrow' });
        r.innerHTML = `<span class="row-label">${esc(label)}</span><span class="row-value">${esc(value)}</span>`;
        this.hintOn(r, label, `${value}. This comes from the class printer profile, so every print on these printers works the same way. Ask your teacher if you think it needs to change.`);
        rows.append(r);
      }
    }
    locked.append(rows);
    body.append(locked);
  }

  // ---- "Assistant to the Regional Manager" ---------------------------------------------------

  renderArmLock(body) {
    const box = el('form', { class: 'arm-lock' });
    box.append(el('p', {}, 'Extra settings for printing experts: colour changes, fuzzy skin, vase mode, molds and more. Ask your teacher for the password.'));
    const input = el('input', { type: 'password', autocomplete: 'off', 'aria-label': `${ARM_LABEL} password`, placeholder: 'Password' });
    const go = el('button', { type: 'submit', class: 'primary' }, 'Unlock');
    const msg = el('p', { class: 'note arm-msg', role: 'status' });
    const row = el('div', { class: 'arm-lock-row' });
    row.append(input, go);
    box.append(row, msg);
    box.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!input.value) return;
      go.disabled = true;
      msg.textContent = 'Checking…';
      this.dispatchEvent(new CustomEvent('armunlock', {
        detail: {
          key: input.value,
          done: (err) => {
            go.disabled = false;
            msg.textContent = err ?? '';
          },
        },
      }));
    });
    body.append(box);
    setTimeout(() => input.focus({ preventScroll: true }), 0);
  }

  renderArm(body) {
    const intro = el('div', { class: 'arm-intro' });
    intro.append(el('p', { class: 'note' }, 'Everything in Custom, plus much more. Temperatures and speeds stay locked, so nothing here can hurt the printer.'));
    const lockBtn = el('button', { type: 'button', class: 'linkbtn' }, '🔒 Lock this tab');
    lockBtn.addEventListener('click', () => this.lockArm());
    intro.append(lockBtn);
    body.append(intro);
    this.renderCustom(body, true);
    if (armIsUsed(this.arm)) {
      const clear = el('button', { type: 'button', class: 'linkbtn' }, '↺ Set every extra back to the profile');
      clear.addEventListener('click', () => this.setArm({ settings: {}, pauses: [] }));
      body.append(clear);
    }
  }

  armRow(def) {
    if (armLockedByClass(def, this.config)) {
      // The teacher locked a setting this one changes (vase mode changes Walls and Infill).
      const names = armOverrides(def).filter((id) => this.isLocked(id)).map((id) => defOf(id).label.toLowerCase()).join(' and ');
      return this.infoRow(def.label, def.options[0].label, `Your teacher locked ${names}, which this changes. ${def.help}`, true);
    }
    const value = this.arm.settings[def.id] ?? 'profile';
    const row = el('div', { class: 'row' });
    row.append(el('span', { class: 'row-label' }, def.label));
    const select = el('select', { 'aria-label': def.label });
    for (const o of def.options) {
      const opt = el('option', { value: o.id }, o.label);
      if (o.id === value) opt.selected = true;
      select.append(opt);
    }
    select.addEventListener('change', () => {
      const settings = { ...this.arm.settings, [def.id]: select.value };
      if (select.value === 'profile') delete settings[def.id];
      this.setArm({ settings, pauses: this.arm.pauses });
    });
    row.append(select);
    const current = def.options.find((o) => o.id === value);
    this.hintOn(row, def.label, def.help + (current?.blurb ? `\n\n${current.label}: ${current.blurb}` : ''));
    return row;
  }

  pauseRows(rows) {
    rows.append(el('p', { class: 'note' }, "The printer stops before the first layer above each height and moves the nozzle out of the way. The nozzle stays hot, so do not touch it: pull out the old filament, push the new colour in until it comes out of the nozzle, then press the knob to carry on. The Preview tab shows each layer's height."));
    const pauses = this.arm.pauses;
    pauses.forEach((h, i) => {
      const row = el('div', { class: 'row pause-row' });
      row.append(el('span', { class: 'row-label' }, `Pause ${i + 1} at`));
      const input = el('input', { type: 'number', min: ARM_PAUSES.minMm, max: ARM_PAUSES.maxMm, step: 0.05, value: h, 'aria-label': `Pause ${i + 1} height in mm` });
      input.addEventListener('change', () => {
        const v = Math.round(Number(input.value) * 20) / 20;
        const next = pauses.map((x, j) => (j === i ? v : x));
        if (validateArm({ settings: this.arm.settings, pauses: next }).ok) this.setArm({ settings: this.arm.settings, pauses: next });
        else input.value = h;
      });
      const del = el('button', { type: 'button', class: 'linkbtn', 'aria-label': `Remove pause ${i + 1}` }, '✕');
      del.addEventListener('click', () => this.setArm({ settings: this.arm.settings, pauses: pauses.filter((_, j) => j !== i) }));
      const ctl = el('span', { class: 'pause-ctl' });
      ctl.append(input, el('span', { class: 'unit' }, 'mm'), del);
      row.append(ctl);
      rows.append(row);
    });
    if (pauses.length < ARM_PAUSES.count) {
      const add = el('button', { type: 'button', class: 'wide' }, pauses.length ? '+ Add another pause' : '+ Add a colour change pause');
      add.addEventListener('click', () => {
        const next = Math.min(ARM_PAUSES.maxMm, (pauses.at(-1) ?? 0) + 5);
        this.setArm({ settings: this.arm.settings, pauses: [...pauses, next] });
      });
      rows.append(add);
    }
  }

  extraRows(section, rows, s) {
    if (section === 'printer') {
      const row = el('div', { class: 'row wide' });
      row.append(el('span', { class: 'row-label' }, 'Printer'), this.printerPicker());
      rows.append(row, el('p', { class: 'note' }, `${this.printer.name} · ${this.printer.toolHead} · bed ${this.printer.bed.x} × ${this.printer.bed.y} × ${this.printer.bed.z} mm`));
    }
    if (section === 'material' && this.printer.id !== 'workhorse') {
      rows.append(this.infoRow('Filament', `${this.printer.material}, ${this.printer.filamentMm} mm`, `The ${this.printer.short} prints Generic PLA 1.75 mm.`, true));
    } else if (section === 'material') {
      const m = materialById(s.material);
      if (this.allowedMaterials().length > 1) {
        const row = el('div', { class: 'row wide' });
        row.append(el('span', { class: 'row-label' }, 'Filament'), this.materialPicker());
        rows.append(row, el('p', { class: 'note' }, `${m.name}. ${m.blurb} Use the filament that is loaded in the printer.`));
      } else {
        rows.append(this.infoRow('Filament', m.name, 'Your teacher picked the filament for the class.', true));
      }
    }
    if (section === 'quality' && this.mode === 'arm') {
      if (this.armActive.settings.layerHeight) rows.append(this.customLayerRow());
    } else if (section === 'quality') {
      const q = qualityById(s.quality, s.printer);
      rows.append(this.infoRow('First layer height', `${q.firstLayerMm.toFixed(2)} mm`, 'The first layer is thicker so it sticks to the bed. Comes with the layer height you pick.'));
      if (q.topBottomMm) rows.append(this.infoRow('Top/bottom thickness', `${q.topBottomMm.toFixed(2)} mm`, 'How thick the solid top and bottom skins are. Comes with the layer height you pick.'));
      else rows.append(this.infoRow('Profile', q.curaName, `Your own Cura profile for the ${this.printer.short}: speeds, cooling and the rest come from it.`, true));
    }
    if (section === 'support') {
      rows.append(this.infoRow('Support structure', 'Tree', 'Tree supports grow like branches and touch your model only in small spots, so they snap off cleanly.', true));
      rows.append(this.infoRow('Support infill', `${TREE_SUPPORT_INFILL}%`, 'Tree branches are always hollow (0% infill). They use less plastic and break away easily.', true));
      const advice = this.supportAdvice();
      if (advice) rows.append(advice);
    }
  }

  // Custom mode's Support section, laid out like Cura's: the switch, then the settings that only
  // matter when supports are on.
  supportRows(rows, s) {
    if (this.isLocked('support')) {
      rows.append(this.customRow(defOf('support')));
    } else {
      const on = el('div', { class: 'row' });
      on.append(el('span', { class: 'row-label' }, 'Generate support'), this.supportToggle('', 'Generate support'));
      this.hintOn(on, 'Generate support', defOf('support').help);
      rows.append(on);
      if (s.support !== 'none') {
        const place = el('div', { class: 'row wide' });
        place.append(el('span', { class: 'row-label' }, 'Support placement'), this.placementPicker());
        rows.append(place);
      }
    }
    if (s.support !== 'none') rows.append(this.customRow(defOf('supportAngle')));
  }

  supportToggle(label = 'Tree supports', ariaLabel) {
    const s = this.settings;
    return this.toggle(label, s.support !== 'none', (on) => {
      this.set('support', on ? (this.lastPlacement ?? 'buildplate') : 'none');
    }, label ? 'Hollow tree branches hold up parts that hang in the air.' : ariaLabel);
  }

  adhesionPicker(ids) {
    const seg = el('div', { class: 'seg adhesion', role: 'radiogroup', 'aria-label': 'Build plate adhesion' });
    for (const id of ids) {
      const opt = ADHESION_CHOICES.find((a) => a.id === id);
      const on = this.settings.adhesion === id;
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(on), class: on ? 'on' : '' }, opt.label);
      b.addEventListener('click', () => this.set('adhesion', id));
      this.hintOn(b, opt.label, opt.blurb);
      seg.append(b);
    }
    return seg;
  }

  placementPicker() {
    const seg = el('div', { class: 'seg placement', role: 'radiogroup', 'aria-label': 'Support placement' });
    for (const opt of SUPPORT_CHOICES.filter((o) => o.id !== 'none')) {
      const on = this.settings.support === opt.id;
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(on), class: on ? 'on' : '' }, opt.label);
      b.addEventListener('click', () => {
        this.lastPlacement = opt.id;
        this.set('support', opt.id);
      });
      this.hintOn(b, opt.label, opt.blurb);
      seg.append(b);
    }
    return seg;
  }

  customRow(def, arm = false) {
    if (this.isLocked(def.id)) {
      return this.infoRow(def.label, valueText(def.id, this.settings[def.id]), `Your teacher set this for the class. ${def.help}`, true);
    }
    const row = el('div', { class: 'row' });
    const label = el('span', { class: 'row-label' }, def.label);
    row.append(label);
    const value = this.settings[def.id];
    if (def.kind === 'range') {
      row.classList.add('wide');
      row.append(this.rangeSlider(def.id, true));
    } else if (def.id === 'infillPattern') {
      row.classList.add('wide');
      row.append(this.patternPicker(arm));
    } else if (def.id === 'walls' && arm) {
      row.append(this.wallsSelect(def));
    } else if (def.id === 'quality' && arm) {
      row.append(this.qualitySelect(def));
    } else {
      const options = this.optionsFor(def);
      const select = el('select', { 'aria-label': def.label });
      for (const opt of options) {
        const o = el('option', { value: String(opt.id) }, opt.label);
        if (opt.id === value) o.selected = true;
        select.append(o);
      }
      select.addEventListener('change', () => {
        const opt = options.find((o) => String(o.id) === select.value);
        if (opt) this.set(def.id, opt.id);
      });
      row.append(select);
    }
    const current = this.optionsFor(def)?.find((o) => o.id === value);
    this.hintOn(row, def.label, def.help + (current?.blurb ? `\n\n${current.label}: ${current.blurb}` : ''));
    return row;
  }

  // Layer height in the third tab: Fast / Standard / Fine detail, or "Custom…" (0.10 to 0.40 mm).
  // A custom height keeps the nearest LulzBot profile as the base, for its speeds and temperatures.
  qualitySelect(def) {
    const custom = this.arm.settings.layerHeight;
    const select = el('select', { 'aria-label': def.label });
    for (const o of this.optionsFor(def)) {
      const opt = el('option', { value: o.id }, o.label);
      if (!custom && o.id === this.settings.quality) opt.selected = true;
      select.append(opt);
    }
    const c = el('option', { value: 'custom' }, custom ? `Custom · ${custom} mm` : 'Custom…');
    if (custom) c.selected = true;
    select.append(c);
    select.addEventListener('change', () => {
      if (select.value === 'custom') return this.setCustomLayer(custom ?? '0.20');
      const { layerHeight, ...rest } = this.arm.settings;
      this.arm = { settings: rest, pauses: this.arm.pauses };
      save(STORE_ARM, this.arm);
      if (this.settings.quality === select.value) {
        this.render();
        this.dispatchEvent(new Event('change'));
      } else this.set('quality', select.value);
    });
    return select;
  }

  setCustomLayer(id) {
    const mm = Number(id);
    const nearest = mm <= 0.21 ? 'high_detail' : mm <= 0.31 ? 'standard' : 'high_speed';
    this.arm = { settings: { ...this.arm.settings, layerHeight: id }, pauses: this.arm.pauses };
    save(STORE_ARM, this.arm);
    if (!this.isLocked('quality') && this.settings.quality !== nearest) this.set('quality', nearest);
    else {
      this.render();
      this.dispatchEvent(new Event('change'));
    }
  }

  customLayerRow() {
    const def = ARM_SETTINGS.find((d) => d.id === 'layerHeight');
    const row = el('div', { class: 'row' });
    row.append(el('span', { class: 'row-label' }, def.label));
    const select = el('select', { 'aria-label': def.label });
    for (const o of def.options.filter((x) => x.value !== null)) {
      const opt = el('option', { value: o.id }, o.label);
      if (o.id === this.arm.settings.layerHeight) opt.selected = true;
      select.append(opt);
    }
    select.addEventListener('change', () => this.setCustomLayer(select.value));
    row.append(select);
    const q = qualityById(this.settings.quality);
    this.hintOn(row, def.label, `${def.help}\n\nSpeeds and temperatures follow the ${q.label} profile (${q.layerMm.toFixed(2)} mm), the nearest one.`);
    return row;
  }

  wallsSelect(def) {
    const more = ARM_SETTINGS.find((d) => d.id === 'moreWalls').options.filter((o) => o.value !== null);
    const choices = [...wallChoicesFor(this.settings.printer).map((w) => ({ id: String(w.id), label: w.label, base: w.id })), ...more.map((o) => ({ id: o.id, label: o.label, extra: o.id }))]
      .sort((a, b) => Number(a.id) - Number(b.id));
    const current = this.arm.settings.moreWalls ?? String(this.settings.walls);
    const select = el('select', { 'aria-label': def.label });
    for (const c of choices) {
      const o = el('option', { value: c.id }, c.label);
      if (c.id === current) o.selected = true;
      select.append(o);
    }
    select.addEventListener('change', () => {
      const c = choices.find((x) => x.id === select.value);
      const { moreWalls, ...rest } = this.arm.settings;
      if (c.extra) return this.setArm({ settings: { ...rest, moreWalls: c.extra }, pauses: this.arm.pauses });
      this.arm = { settings: rest, pauses: this.arm.pauses };
      save(STORE_ARM, this.arm);
      if (this.settings.walls === c.base) {
        this.render();
        this.dispatchEvent(new Event('change'));
      } else this.set('walls', c.base);
    });
    return select;
  }

  infoRow(label, value, help, locked = false) {
    const r = el('div', { class: `row info ${locked ? 'lockedrow' : ''}` });
    r.innerHTML = `<span class="row-label">${esc(label)}</span><span class="row-value">${locked ? '🔒 ' : ''}${esc(value)}</span>`;
    this.hintOn(r, label, help);
    return r;
  }

  // A stepped slider for a 'range' setting. While it is being dragged it sends 'preview' events,
  // so the 3D view can follow along (the support angle repaints the red live).
  rangeSlider(id, compact = false) {
    const def = defOf(id);
    const v = this.settings[id];
    const describe = WORDS[id] ?? (() => '');
    const pct = (x) => `${((x - def.min) / (def.max - def.min)) * 100}%`;
    const wrap = el('div', { class: `slider ${compact ? 'compact' : ''}` });
    const input = el('input', {
      type: 'range', min: def.min, max: def.max, step: def.step, value: v, 'aria-label': def.label,
    });
    input.style.setProperty('--pct', pct(v));
    const out = el('output', { class: 'slider-value' }, `${v}${def.unit}`);
    input.addEventListener('input', () => {
      const x = Number(input.value);
      out.textContent = `${x}${def.unit}`;
      input.style.setProperty('--pct', pct(x));
      words.textContent = describe(x, this.settings);
      this.dispatchEvent(new CustomEvent('preview', { detail: { [id]: x } }));
    });
    input.addEventListener('change', () => this.set(id, Number(input.value)));
    const top = el('div', { class: 'slider-row' });
    top.append(input, out);
    wrap.append(top);
    if (!compact) {
      const ticks = el('div', { class: 'ticks', 'aria-hidden': 'true' });
      for (let t = def.min; t <= def.max; t += def.tickStep) ticks.append(el('span', {}, `${t}`));
      wrap.append(ticks);
    }
    const words = el('p', { class: 'note' }, describe(v, this.settings));
    wrap.append(words);
    return wrap;
  }

  // Custom: the class patterns. The third tab: every pattern Cura 4.13.2 has, in one picker (the
  // extra ones are its morePatterns setting, shared/arm.js).
  patternPicker(arm = false) {
    const grid = el('div', { class: 'patterns', role: 'radiogroup', 'aria-label': 'Infill pattern' });
    const extra = arm ? ARM_SETTINGS.find((d) => d.id === 'morePatterns').options.filter((o) => o.value !== null) : [];
    const picked = (arm && this.arm.settings.morePatterns) || this.settings.infillPattern;
    for (const p of [...INFILL_PATTERNS, ...extra]) {
      const isExtra = extra.includes(p);
      const on = picked === p.id;
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(on), class: on ? 'on' : '' });
      b.innerHTML = `${patternIcon(p.id)}<span>${esc(p.label)}</span>`;
      b.addEventListener('click', () => {
        if (isExtra) return this.setArm({ settings: { ...this.arm.settings, morePatterns: p.id }, pauses: this.arm.pauses });
        if (this.arm.settings.morePatterns) {
          const { morePatterns, ...rest } = this.arm.settings;
          this.arm = { settings: rest, pauses: this.arm.pauses };
          save(STORE_ARM, this.arm);
        }
        if (this.settings.infillPattern === p.id) {
          this.render();
          this.dispatchEvent(new Event('change'));
        } else this.set('infillPattern', p.id);
      });
      this.hintOn(b, `${p.label} infill`, p.blurb);
      grid.append(b);
    }
    if (this.settings.infillDensity === 0) {
      grid.append(el('p', { class: 'note span' }, 'Infill is 0%, so there is no pattern inside.'));
    }
    return grid;
  }

  toggle(label, on, onChange, help) {
    const row = el('label', { class: 'toggle' });
    // No visible text (the Custom row shows its label beside it): name it for screen readers.
    const input = el('input', { type: 'checkbox', role: 'switch', 'aria-label': label ? null : help ?? 'Generate support' });
    input.checked = on;
    input.addEventListener('change', () => onChange(input.checked));
    row.append(input, el('span', { class: 'switch', 'aria-hidden': 'true' }), el('span', {}, label));
    if (help) this.hintOn(row, label, help);
    return row;
  }

  // ---- Do I need supports? ------------------------------------------------------------------
  // Red on the model = hangs in the air past the support angle (viewer.js paint). A few mm² of red
  // (a tiny tip, the edge of a hole) prints fine without supports; a red face with the model under
  // it cannot be reached by supports that only grow from the bed (viewer.js checkSupport).

  /** Which piece of advice fits the plate and the support setting now (null = none). */
  adviceKind() {
    if (!this.hasModels) return null;
    const red = this.overhangs;
    const level = red < SUPPORT_RED.none ? 'none' : red < SUPPORT_RED.tiny ? 'tiny' : 'some';
    // Over the model: a real share of the red, and more than a tiny bit.
    const over = this.overModel == null ? null
      : this.overModel >= SUPPORT_RED.tiny && this.overModel >= red * 0.15;
    const support = this.settings.support;
    if (support === 'none') {
      if (level === 'some') return over ? 'off-need-everywhere' : 'off-need';
      return level === 'tiny' ? 'off-tiny' : 'off-none';
    }
    if (level !== 'some') return `on-${level}`;
    if (support === 'buildplate') {
      if (over) return 'plate-cannot-reach';
      return red >= SUPPORT_RED.lots ? 'on-lots' : 'on-good';
    }
    if (over === false) return 'everywhere-not-needed';
    return 'everywhere-good';
  }

  supportAdvice() {
    const kind = this.adviceKind();
    if (!kind) return null;
    const locked = this.isLocked('support');
    const turnOn = { label: 'Turn on tree supports', run: () => this.set('support', this.lastPlacement ?? 'buildplate') };
    const turnOff = { label: 'Turn supports off', run: () => this.set('support', 'none') };
    const everywhere = { label: 'Use Everywhere', run: () => this.set('support', 'everywhere') };
    const plate = { label: 'Use Touching build plate', run: () => this.set('support', 'buildplate') };
    const show = { label: 'Show me the red', run: () => this.dispatchEvent(new Event('showred')), quiet: true };
    const advice = {
      'off-need': ['warn', 'Red parts hang in the air. Without supports they droop or fall. Turn on supports, or turn your model so less is red.', [turnOn, show]],
      'off-need-everywhere': ['warn', 'Red parts hang in the air, some above your model, not the bed. Turn on supports Everywhere so they can reach.', [everywhere, show]],
      'off-tiny': ['ok', 'Only a tiny bit is red. Small overhangs like that usually print fine without supports.', [show]],
      'off-none': ['ok', 'Nothing hangs in the air, so no supports needed.', []],
      'on-none': ['ok', 'Nothing on your model is red, so it does not need supports. Turn them off to save plastic and time.', [turnOff]],
      'on-tiny': ['ok', 'Only a tiny bit is red. It will probably print fine without supports, and save plastic.', [turnOff, show]],
      'on-good': ['ok', 'Good: tree supports will hold up the red parts.', [show]],
      'on-lots': ['ok', 'Good: tree supports will hold up the red parts. A lot is red, though. Turning your model (Rotate, then Biggest flat side down) might need fewer supports and print faster.', [show]],
      'plate-cannot-reach': ['warn', 'Some red parts are above your model, not the bed (like inside an arch). Supports from the bed cannot reach them. Pick Everywhere.', [everywhere, show]],
      'everywhere-not-needed': ['ok', 'Every red part is above the bed, so Touching build plate is enough. Those supports are easier to clean off.', [plate]],
      'everywhere-good': ['ok', 'Good: supports can grow from your model to reach the red parts above it.', [show]],
    }[kind];
    const [tone, text, actions] = advice;
    const box = el('div', { class: `advice ${tone}` });
    box.append(el('p', {}, locked ? `${text} (Your teacher sets supports.)` : text));
    const shown = actions.filter((a) => a.quiet || !locked);
    if (shown.length) {
      const row = el('div', { class: 'advice-actions' });
      for (const a of shown) {
        const b = el('button', { type: 'button', class: a.quiet ? 'linkbtn' : '' }, a.label);
        b.addEventListener('click', a.run);
        row.append(b);
      }
      box.append(row);
    }
    return box;
  }

  block(body, title, def) {
    const b = el('div', { class: 'rec-block' });
    const h = el('div', { class: 'rec-title' });
    h.innerHTML = `<span>${esc(title)}</span>`;
    b.append(h);
    this.hintOn(h, def.label, def.help);
    body.append(b);
    return b;
  }

  // ---- Hover help (Cura shows a card beside the panel; so do we) ----------------------------

  hintOn(target, title, text) {
    const show = () => {
      clearTimeout(this.hintTimer);
      this.hintTimer = setTimeout(() => {
        this.hint.innerHTML = `<strong>${esc(title)}</strong>${esc(text).split('\n\n').map((p) => `<p>${p}</p>`).join('')}`;
        this.hint.hidden = false;
        const r = target.getBoundingClientRect();
        const panel = this.root.getBoundingClientRect();
        const h = this.hint.getBoundingClientRect();
        this.hint.style.left = `${Math.max(8, panel.left - h.width - 10)}px`;
        this.hint.style.top = `${Math.min(window.innerHeight - h.height - 8, Math.max(8, r.top))}px`;
      }, 350);
    };
    const hide = () => {
      clearTimeout(this.hintTimer);
      this.hint.hidden = true;
    };
    target.addEventListener('mouseenter', show);
    target.addEventListener('mouseleave', hide);
    target.addEventListener('focusin', show);
    target.addEventListener('focusout', hide);
  }
}

