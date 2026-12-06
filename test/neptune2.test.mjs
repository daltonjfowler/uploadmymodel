// Matt's Elegoo Neptune 2 (2026-12-05): only when the teacher allows it, the same four modes as his
// 4 Plus on Elegoo's own Neptune 2 quality files, the printer's real 220 × 220 × 250 bed, files ending -n2. Run: npm test

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CLASS_DEFAULTS, DEFAULT_CLASS_CONFIG, NEPTUNE2, checkAgainstClass, fileExtFor, gcodeFileName, lockedRows, presetsFor,
  qualitiesFor, storageFor, summarize, toCuraOverrides, validateClassConfig, validateSettings,
} from '../shared/settings.js';
import { checkPlateSTL } from '../src/worker.js';

const n2 = (quality = 'n2_standard') => ({ ...CLASS_DEFAULTS, printer: 'neptune2', quality, ...presetsFor(quality, 'neptune2') });

test('the Neptune 2 is off until a teacher ticks it', () => {
  assert.deepEqual(checkAgainstClass(n2(), DEFAULT_CLASS_CONFIG), ['Printer']);
  const allowed = validateClassConfig({ printers: ['workhorse', 'neptune2'] });
  assert.equal(allowed.ok, true);
  assert.deepEqual(checkAgainstClass(n2(), allowed.config), []);
});

test('the 4 Plus\'s four modes, thinnest first, each a valid set of student choices', () => {
  assert.deepEqual(qualitiesFor('neptune2').map((q) => [q.id, q.label, q.layerMm]),
    [['n2_minis', 'Minis', 0.08], ['n2_detail', 'Detail', 0.12], ['n2_standard', 'Standard', 0.16], ['n2_terrain', 'Terrain', 0.2]]);
  for (const q of qualitiesFor('neptune2')) {
    const four = qualitiesFor('neptune4plus').find((x) => x.label === q.label);
    assert.deepEqual(presetsFor(q.id, 'neptune2'), presetsFor(four.id, 'neptune4plus'), `${q.id}: the 4 Plus's presets`);
  }
  for (const q of qualitiesFor('neptune2')) {
    const r = validateSettings(n2(q.id));
    assert.equal(r.ok, true, `${q.id}: ${r.errors}`);
    const c = toCuraOverrides(r.settings);
    assert.deepEqual([c.quality_type, c.printer, c.material, c.adhesion_type, c.support_structure], [q.id, 'neptune2', 'generic_pla_175', 'skirt', 'tree'], q.id);
  }
  assert.equal(validateSettings({ printer: 'neptune2' }).settings.quality, 'n2_minis');
  assert.equal(validateSettings({ printer: 'neptune2', quality: 'n4plus_minis' }).ok, false, 'not the 4 Plus\'s');
  assert.equal(validateSettings({ printer: 'neptune4plus', quality: 'n2_standard' }).ok, false, 'nor the other way');
  assert.match(summarize(n2()), /^Neptune 2 · Standard 0\.16 mm · 15% · /);
});

test('G-code on an SD card, ending in -n2', () => {
  assert.equal(fileExtFor('neptune2'), 'gcode');
  assert.equal(storageFor('neptune2'), 'SD card');
  assert.equal(gcodeFileName('', 'Jordan', 'rocket', 'polylite_pla', 'neptune2'), 'jordan-rocket-n2.gcode');
});

test('the greyed rows show its heat and start', () => {
  const rows = Object.fromEntries(lockedRows(n2()).flatMap((s) => s.rows));
  assert.equal(rows['Bed temperature'], '60 °C');
  assert.equal(rows['Nozzle temperature'], '205 °C (210 °C first layer)');
  assert.equal(rows.Start, 'Heat, home, two purge lines at the left edge');
});

test('its bed: 220 × 220 × 250, not Cura\'s 235', () => {
  const plate = (x0, x1, y0, y1, z1) => {
    const buf = new ArrayBuffer(84 + 50);
    const v = new DataView(buf);
    v.setUint32(80, 1, true);
    [[x0, y0, 0], [x1, y0, 0], [x1, y1, z1]].forEach((p, i) => p.forEach((n, a) => v.setFloat32(84 + 12 + i * 12 + a * 4, n, true)));
    return buf;
  };
  assert.equal(checkPlateSTL(plate(5, 215, 5, 215, 245), NEPTUNE2).ok, true);
  assert.equal(checkPlateSTL(plate(5, 225, 5, 100, 50), NEPTUNE2).ok, false); // past 220
  assert.equal(checkPlateSTL(plate(5, 100, 5, 100, 255), NEPTUNE2).ok, false); // too tall
});

test('the page\'s numbers match the slicer\'s (engine/reference) and its profile list', () => {
  for (const q of qualitiesFor('neptune2')) {
    const r = JSON.parse(readFileSync(new URL(`../engine/reference/resolved_${q.id}_512.json`, import.meta.url), 'utf8'));
    const e = r.extruder0;
    assert.equal(Number(r.global.layer_height), q.layerMm, `${q.id} layer`);
    assert.equal(Number(r.global.layer_height_0), q.firstLayerMm, `${q.id} first layer`);
    assert.equal(Number(e.material_print_temperature), q.nozzleC, `${q.id} nozzle`);
    assert.equal(Number(e.material_print_temperature_layer_0), q.firstLayerNozzleC, `${q.id} first-layer nozzle`);
    assert.equal(`${e.cool_fan_speed}%`, q.fan, `${q.id} fan`);
    assert.equal(Number(e.cool_fan_full_layer), q.fanFullLayer, `${q.id} fan full layer`);
    assert.equal(Number(r.global.material_bed_temperature), NEPTUNE2.bedC, `${q.id} bed`);
    assert.deepEqual([r.global.machine_width, r.global.machine_depth, r.global.machine_height], ['220', '220', '250'], q.id);
    assert.equal(e.acceleration_travel, '1000', `${q.id}: no 5000 mm/s² travel on a bed slinger`);
    assert.equal(e.wall_0_inset, '0', `${q.id}: the outer wall where it belongs`);
    assert.deepEqual([e.retraction_amount, e.retraction_speed], ['6', '45'], `${q.id}: Bowden retraction`);
  }
  const py = readFileSync(new URL('../engine/resolve.py', import.meta.url), 'utf8');
  const block = py.slice(py.indexOf('N2_PROFILES = {'), py.indexOf('\n}', py.indexOf('N2_PROFILES = {')));
  for (const q of qualitiesFor('neptune2')) assert.match(block, new RegExp(`"${q.id}": \\("${q.curaName}"`));
  const server = readFileSync(new URL('../container/server.py', import.meta.url), 'utf8');
  assert.match(server, /"neptune2": \{"bed": \(220\.0, 220\.0, 250\.0\)/);
});
