// The Elegoo Neptune 3 Pro (Dalton's home printer, 2026-11-28): only when the teacher allows it, its
// own layer heights (Dalton's Cura profiles), Generic PLA 1.75, its own bed. Run: npm test

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CLASS_DEFAULTS, DEFAULT_CLASS_CONFIG, NEPTUNE, applyClassLocks, checkAgainstClass, gcodeFileName, lockedRows, qualitiesFor,
  summarize, toCuraOverrides, validateClassConfig, validateSettings, wallChoicesFor,
} from '../shared/settings.js';
import { checkPlateSTL } from '../src/worker.js';

const withNeptune = validateClassConfig({ printers: ['workhorse', 'neptune3pro'] }).config;

test('the Neptune is off until a teacher ticks it', () => {
  assert.deepEqual(DEFAULT_CLASS_CONFIG.printers, ['workhorse']);
  assert.deepEqual(checkAgainstClass({ ...CLASS_DEFAULTS, printer: 'neptune3pro', quality: 'neptune_everyday' }, DEFAULT_CLASS_CONFIG), ['Printer']);
  assert.deepEqual(checkAgainstClass({ ...CLASS_DEFAULTS, printer: 'neptune3pro', quality: 'neptune_everyday' }, withNeptune), []);
  assert.equal(validateClassConfig({ printers: [] }).ok, false);
  assert.equal(validateClassConfig({ printers: ['ender3'] }).ok, false);
});

test('each printer has its own layer heights', () => {
  assert.deepEqual(qualitiesFor('neptune3pro').map((q) => q.id), ['neptune_everyday', 'neptune_parts', 'neptune_minis']);
  assert.deepEqual(qualitiesFor('workhorse').map((q) => q.id), ['high_speed', 'standard', 'high_detail']);
  const r = validateSettings({ printer: 'neptune3pro' });
  assert.equal(r.ok, true);
  assert.equal(r.settings.quality, 'neptune_everyday');
  assert.equal(validateSettings({ printer: 'neptune3pro', quality: 'standard' }).ok, false);
  assert.equal(validateSettings({ quality: 'neptune_parts' }).ok, false);
  assert.equal(validateSettings({ printer: 'ender3' }).ok, false);
});

test('the slicer gets the profile id, Generic PLA 1.75 and the printer; Workhorse requests do not change', () => {
  const n = toCuraOverrides({ printer: 'neptune3pro', quality: 'neptune_parts', walls: 3 });
  assert.equal(n.quality_type, 'neptune_parts');
  assert.equal(n.material, 'generic_pla_175');
  assert.equal(n.printer, 'neptune3pro');
  assert.equal(n.wall_line_count, 3);
  assert.equal(n.support_infill_rate, 0); // Dalton's tree rule, here too
  const w = toCuraOverrides(CLASS_DEFAULTS);
  assert.equal('printer' in w, false);
  assert.deepEqual(w, JSON.parse(readFileSync(new URL('../container/class_defaults.json', import.meta.url), 'utf8')));
});

test('the profile ids match the slicer\'s list (engine/resolve.py NEPTUNE_PROFILES)', () => {
  const py = readFileSync(new URL('../engine/resolve.py', import.meta.url), 'utf8');
  const block = py.slice(py.indexOf('NEPTUNE_PROFILES = {'), py.indexOf('}', py.indexOf('NEPTUNE_PROFILES = {')));
  const ids = [...block.matchAll(/"(neptune_\w+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids, qualitiesFor('neptune3pro').map((q) => q.id).sort());
  for (const q of qualitiesFor('neptune3pro')) assert.match(block, new RegExp(`"${q.id}": \\("${q.curaName}"`));
});

test('locks: printer off puts a student back on the Workhorse; a locked layer height means the printer\'s default', () => {
  const back = applyClassLocks({ ...CLASS_DEFAULTS, printer: 'neptune3pro', quality: 'neptune_minis' }, DEFAULT_CLASS_CONFIG);
  assert.equal(back.printer, 'workhorse');
  assert.equal(back.quality, 'standard');
  const locked = { ...withNeptune, open: { ...withNeptune.open, quality: false } };
  const fixed = applyClassLocks({ ...CLASS_DEFAULTS, printer: 'neptune3pro', quality: 'neptune_minis' }, locked);
  assert.equal(fixed.quality, 'neptune_everyday');
  assert.deepEqual(checkAgainstClass({ ...CLASS_DEFAULTS, printer: 'neptune3pro', quality: 'neptune_minis' }, locked), ['Layer height']);
  assert.deepEqual(checkAgainstClass({ ...CLASS_DEFAULTS, printer: 'neptune3pro', quality: 'neptune_everyday' }, locked), []);
  // The Workhorse material list does not apply: the Neptune always prints Generic PLA.
  const petgOnly = validateClassConfig({ printers: ['workhorse', 'neptune3pro'], materials: ['polylite_petg'] }).config;
  assert.deepEqual(checkAgainstClass({ ...CLASS_DEFAULTS, printer: 'neptune3pro', quality: 'neptune_everyday' }, petgOnly), []);
});

test('Neptune files end in -n3pro, so they never go into the Workhorse', () => {
  assert.equal(gcodeFileName('', 'Sam', 'Cube', 'polylite_pla', 'neptune3pro'), 'sam-cube-n3pro.gcode');
  assert.equal(gcodeFileName('my-part', '', '', 'polylite_petg', 'neptune3pro'), 'my-part-n3pro.gcode');
  assert.equal(gcodeFileName('my-part', '', '', 'polylite_petg'), 'my-part-petg.gcode');
});

test('page text: walls, summary and the greyed-out rows follow the printer', () => {
  assert.equal(wallChoicesFor('neptune3pro')[0].label, '2 walls (0.84 mm)');
  assert.equal(wallChoicesFor('workhorse')[0].label, '2 walls (1 mm)');
  assert.match(summarize({ printer: 'neptune3pro', quality: 'neptune_parts' }), /^Neptune · Parts 0\.16 mm/);
  const rows = lockedRows({ printer: 'neptune3pro', quality: 'neptune_parts' }).flatMap((g) => g.rows).map((r) => r.join(': '));
  assert.ok(rows.includes('Filament: Generic PLA, 1.75 mm'));
  assert.ok(rows.includes('Nozzle temperature: 215 °C (215 °C first layer)'));
});

test('the Worker checks the plate against the chosen printer\'s bed', () => {
  // One triangle reaching x = 250 mm: on the 280 mm Workhorse bed, off the 235 mm Neptune bed.
  const buf = new ArrayBuffer(84 + 50);
  const v = new DataView(buf);
  v.setUint32(80, 1, true);
  [[10, 10, 0], [250, 10, 0], [10, 50, 10]].forEach((p, i) => p.forEach((n, a) => v.setFloat32(84 + 12 + i * 12 + a * 4, n, true)));
  assert.equal(checkPlateSTL(buf).ok, true);
  assert.equal(checkPlateSTL(buf, NEPTUNE).ok, false);
});
