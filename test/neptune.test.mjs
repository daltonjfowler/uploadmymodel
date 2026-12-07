// The Elegoo Neptune 3 Pro (Dalton's home printer, 2026-11-28): only when the teacher allows it, its
// own layer heights (Dalton's Cura profiles), Generic PLA 1.75, its own bed. Run: npm test

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CLASS_DEFAULTS, DEFAULT_CLASS_CONFIG, NEPTUNE, NEPTUNE4PLUS, applyClassLocks, checkAgainstClass, gcodeFileName, lockedRows, printerById,
  presetsFor, qualitiesFor, summarize, toCuraOverrides, validateClassConfig, validateSettings, wallChoicesFor,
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
  assert.deepEqual(qualitiesFor('neptune3pro').map((q) => q.id), ['neptune_everyday', 'neptune_everyday_020', 'neptune_parts', 'neptune_minis']);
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
  // Up to the dict's closing brace on its own line (entries hold {} of their own).
  const block = py.slice(py.indexOf('NEPTUNE_PROFILES = {'), py.indexOf('\n}', py.indexOf('NEPTUNE_PROFILES = {')));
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
  assert.match(summarize({ printer: 'neptune3pro', quality: 'neptune_parts' }), /^Neptune 3 Pro · Parts 0\.16 mm/);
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

test('Everyday comes in 0.15 and 0.20 (Dalton runs qq_fowler at both)', () => {
  const both = qualitiesFor('neptune3pro').filter((q) => q.curaName === 'qq_fowler').map((q) => q.layerMm);
  assert.deepEqual(both, [0.15, 0.2]);
  assert.equal(toCuraOverrides({ printer: 'neptune3pro', quality: 'neptune_everyday_020' }).quality_type, 'neptune_everyday_020');
  assert.match(summarize({ printer: 'neptune3pro', quality: 'neptune_everyday_020' }), /^Neptune 3 Pro · Everyday 0\.20 mm/);
});

// The Elegoo Neptune 4 Plus (Dalton's friend's printer, 2026-12-04): its own miniature profile.
test('Neptune 4 Plus: allowed only when ticked, its own profile, bed and file name', () => {
  const withBoth = validateClassConfig({ printers: ['workhorse', 'neptune3pro', 'neptune4plus'] }).config;
  const s = { ...CLASS_DEFAULTS, printer: 'neptune4plus', quality: 'n4plus_minis' };
  assert.deepEqual(checkAgainstClass(s, DEFAULT_CLASS_CONFIG), ['Printer']);
  assert.deepEqual(checkAgainstClass(s, withBoth), []);
  assert.deepEqual(qualitiesFor('neptune4plus').map((q) => q.id), ['n4plus_minis', 'n4plus_detail', 'n4plus_standard', 'n4plus_terrain']);
  assert.equal(toCuraOverrides({ printer: 'neptune4plus', quality: 'n4plus_terrain' }).quality_type, 'n4plus_terrain');
  const r = validateSettings({ printer: 'neptune4plus' });
  assert.equal(r.ok, true);
  assert.equal(r.settings.quality, 'n4plus_minis', 'no layer height: the printer\'s own default');
  assert.equal(validateSettings({ printer: 'neptune4plus', quality: 'neptune_everyday' }).ok, false, 'not the 3 Pro\'s');
  assert.equal(validateSettings({ printer: 'neptune3pro', quality: 'n4plus_minis' }).ok, false, 'nor the other way');
  const n = toCuraOverrides({ printer: 'neptune4plus', quality: 'n4plus_minis', walls: 3 });
  assert.equal(n.printer, 'neptune4plus');
  assert.equal(n.quality_type, 'n4plus_minis');
  assert.equal(n.material, 'generic_pla_175');
  assert.equal(gcodeFileName('', 'Sam', 'Cube', 'polylite_petg', 'neptune4plus'), 'sam-cube-n4plus.gcode');
  assert.match(summarize(s), /^Neptune 4 Plus · Minis 0\.08 mm/);
  const rows = lockedRows(s).flatMap((g) => g.rows).map((x) => x.join(': '));
  assert.ok(rows.includes('Bed temperature: 60 °C'));
  assert.ok(rows.includes('Nozzle temperature: 205 °C (210 °C first layer)'));
  assert.ok(rows.includes('Start: Heat, home, one purge line at the front'));
});

test('Neptune 4 Plus: the Worker checks the plate against its 330 mm bed and 9 mm margin', () => {
  const plate = (pts) => {
    const buf = new ArrayBuffer(84 + 50);
    const v = new DataView(buf);
    v.setUint32(80, 1, true);
    pts.forEach((p, i) => p.forEach((n, a) => v.setFloat32(84 + 12 + i * 12 + a * 4, n, true)));
    return buf;
  };
  const big = plate([[10, 10, 0], [300, 10, 0], [10, 300, 10]]); // off the Workhorse (280), on the 4 Plus
  assert.equal(checkPlateSTL(big).ok, false);
  assert.equal(checkPlateSTL(big, NEPTUNE4PLUS).ok, true);
  assert.equal(checkPlateSTL(plate([[5, 10, 0], [50, 10, 0], [10, 50, 10]]), NEPTUNE4PLUS).ok, false, 'inside the 4 mm no-go border');
});

test('Neptune 4 Plus: profile ids match the slicer\'s list (engine/resolve.py N4PLUS_PROFILES)', () => {
  const py = readFileSync(new URL('../engine/resolve.py', import.meta.url), 'utf8');
  const block = py.slice(py.indexOf('N4PLUS_PROFILES = {'), py.indexOf('\n}', py.indexOf('N4PLUS_PROFILES = {')));
  const ids = [...block.matchAll(/"(n4plus_\w+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids, qualitiesFor('neptune4plus').map((q) => q.id).sort());
  for (const q of qualitiesFor('neptune4plus')) assert.match(block, new RegExp(`"${q.id}": \\("${q.curaName.replace('.', '\\.')}"`));
});

test('the page\'s Neptune numbers match what the slicer works out (engine/reference)', () => {
  for (const q of [...qualitiesFor('neptune3pro'), ...qualitiesFor('neptune4plus')]) {
    const r = JSON.parse(readFileSync(new URL(`../engine/reference/resolved_${q.id}_512.json`, import.meta.url), 'utf8'));
    const e = r.extruder0;
    assert.equal(Number(r.global.layer_height), q.layerMm, `${q.id} layer`);
    assert.equal(Number(r.global.layer_height_0), q.firstLayerMm, `${q.id} first layer`);
    assert.equal(Number(e.material_print_temperature), q.nozzleC, `${q.id} nozzle`);
    assert.equal(Number(e.material_print_temperature_layer_0), q.firstLayerNozzleC, `${q.id} first-layer nozzle`);
    assert.equal(`${e.cool_fan_speed}%`, q.fan, `${q.id} fan`);
    assert.equal(Number(e.cool_fan_full_layer), q.fanFullLayer, `${q.id} fan full layer`);
    assert.equal(Number(r.global.material_bed_temperature), printerById(q.printer).bedC, `${q.id} bed`);
  }
});

// Dalton 2026-12-05: the 4 Plus modes are whole presets. Each preset must be a valid student choice,
// and reach the slicer as its own Cura values instead of the class's LulzBot ones.
test('Neptune 4 Plus: each mode brings its own supports, walls and infill', () => {
  const want = {
    n4plus_standard: { support: 'buildplate', supportAngle: 55, walls: 3, infillDensity: 15, infillPattern: 'cubic', adhesion: 'skirt' },
    n4plus_minis: { support: 'everywhere', supportAngle: 50, walls: 3, infillDensity: 20, infillPattern: 'cubic', adhesion: 'skirt' },
    n4plus_detail: { support: 'buildplate', supportAngle: 50, walls: 3, infillDensity: 15, infillPattern: 'cubic', adhesion: 'skirt' },
    n4plus_terrain: { support: 'buildplate', supportAngle: 60, walls: 3, infillDensity: 15, infillPattern: 'cubic', adhesion: 'skirt' },
  };
  for (const [quality, p] of Object.entries(want)) {
    assert.deepEqual(presetsFor(quality, 'neptune4plus'), p, quality);
    const r = validateSettings({ printer: 'neptune4plus', quality, ...p });
    assert.equal(r.ok, true, `${quality}: ${r.errors}`);
    const c = toCuraOverrides(r.settings);
    assert.deepEqual([c.support_type, c.support_angle, c.wall_line_count, c.infill_sparse_density, c.infill_pattern, c.adhesion_type],
      [p.support, p.supportAngle, p.walls, p.infillDensity, p.infillPattern, p.adhesion], quality);
  }
  assert.deepEqual(presetsFor('standard', 'workhorse'), {}, 'the Workhorse keeps the class settings');
  // The 3 Pro's modes carry Dalton's own profile values (resolved_neptune_*_512.json).
  const own = { support: 'everywhere', supportAngle: 45, infillPattern: 'gyroid' };
  assert.deepEqual(presetsFor('neptune_everyday', 'neptune3pro'), { ...own, walls: 2, infillDensity: 20, adhesion: 'skirt' });
  assert.deepEqual(presetsFor('neptune_everyday_020', 'neptune3pro'), { ...own, walls: 2, infillDensity: 20, adhesion: 'skirt' });
  assert.deepEqual(presetsFor('neptune_parts', 'neptune3pro'), { ...own, walls: 3, infillDensity: 20, adhesion: 'brim' });
  assert.deepEqual(presetsFor('neptune_minis', 'neptune3pro'), { adhesion: 'brim' }, 'Minis: the class choices it always printed with, but Brim (Dalton 2026-12-06)');
  for (const q of ['neptune_everyday', 'neptune_everyday_020', 'neptune_parts', 'neptune_minis']) {
    const r = validateSettings({ printer: 'neptune3pro', quality: q, ...presetsFor(q, 'neptune3pro') });
    assert.equal(r.ok, true, `${q}: ${r.errors}`);
  }
});
