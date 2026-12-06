// The school's MakerBot Replicator+ (2026-12-05): only when the teacher allows it, three modes on
// UltiMaker's own Replicator+ settings, a raft by default (the plate is not heated), and a .makerbot
// file for a USB stick instead of G-code. Run: npm test

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CLASS_DEFAULTS, DEFAULT_CLASS_CONFIG, REPLICATORPLUS, checkAgainstClass, fileExtFor, gcodeFileName, lockedRows, presetsFor,
  qualitiesFor, storageFor, summarize, toCuraOverrides, validateClassConfig, validateSettings,
} from '../shared/settings.js';
import { jsonToolpathToGcode, parseGcode, LINE_TYPES } from '../web/src/gcode.js';
import { checkPlateSTL } from '../src/worker.js';

const rep = (quality = 'rep_standard') => ({ ...CLASS_DEFAULTS, printer: 'replicatorplus', quality, ...presetsFor(quality, 'replicatorplus') });

test('the Replicator+ is off until a teacher ticks it', () => {
  assert.deepEqual(DEFAULT_CLASS_CONFIG.printers, ['workhorse']);
  assert.deepEqual(checkAgainstClass(rep(), DEFAULT_CLASS_CONFIG), ['Printer']);
  const allowed = validateClassConfig({ printers: ['workhorse', 'replicatorplus'] });
  assert.equal(allowed.ok, true);
  assert.deepEqual(checkAgainstClass(rep(), allowed.config), []);
});

test('three modes, thinnest first, each on a raft with tree supports from the plate', () => {
  assert.deepEqual(qualitiesFor('replicatorplus').map((q) => [q.id, q.layerMm]), [['rep_detail', 0.12], ['rep_standard', 0.2], ['rep_quick', 0.28]]);
  for (const q of qualitiesFor('replicatorplus')) {
    assert.equal(presetsFor(q.id, 'replicatorplus').adhesion, 'raft', q.id);
    assert.equal(presetsFor(q.id, 'replicatorplus').support, 'buildplate', q.id);
    assert.equal(validateSettings(rep(q.id)).ok, true, q.id);
  }
  assert.equal(REPLICATORPLUS.defaultQuality, 'rep_standard');
});

test('the slicer gets its profile, its own PLA and the printer', () => {
  const cura = toCuraOverrides(rep());
  assert.equal(cura.quality_type, 'rep_standard');
  assert.equal(cura.material, 'ultimaker_pla_175');
  assert.equal(cura.printer, 'replicatorplus');
  assert.equal(cura.adhesion_type, 'raft');
  assert.equal(cura.support_structure, 'tree');
  assert.equal(summarize(rep()), 'Replicator+ · Standard 0.20 mm · 15% · Tree support · Raft');
});

test('a .makerbot file ending in -rep, carried on a USB stick', () => {
  assert.equal(fileExtFor('replicatorplus'), 'makerbot');
  assert.equal(fileExtFor('neptune3pro'), 'gcode');
  assert.equal(storageFor('replicatorplus'), 'USB stick');
  assert.equal(storageFor('workhorse'), 'SD card');
  assert.equal(gcodeFileName('', 'Jordan', 'rocket', 'polylite_pla', 'replicatorplus'), 'jordan-rocket-rep.makerbot');
  assert.equal(gcodeFileName('my boat.makerbot', '', '', 'polylite_pla', 'replicatorplus'), 'my-boat-rep.makerbot');
  assert.equal(gcodeFileName('my boat.gcode', '', '', 'polylite_pla', 'replicatorplus'), 'my-boat-rep.makerbot');
  assert.equal(gcodeFileName('', 'Jordan', 'rocket', 'polylite_pla', 'workhorse'), 'jordan-rocket.gcode');
});

test('the greyed rows say the plate is not heated', () => {
  const rows = Object.fromEntries(lockedRows(rep()).flatMap((s) => s.rows));
  assert.equal(rows['Bed temperature'], 'Not heated (the raft holds the print)');
  assert.equal(rows['Nozzle temperature'], '215 °C (220 °C first layer)');
  assert.equal(rows.Filament, 'MakerBot / UltiMaker PLA, 1.75 mm');
});

test('its bed: 295 × 195 × 165 with a 10 mm margin for the raft', () => {
  const plate = (x0, x1, y0, y1, z1) => {
    const buf = new ArrayBuffer(84 + 50);
    const v = new DataView(buf);
    v.setUint32(80, 1, true);
    [[x0, y0, 0], [x1, y0, 0], [x1, y1, z1]].forEach((p, i) => p.forEach((n, a) => v.setFloat32(84 + 12 + i * 12 + a * 4, n, true)));
    return buf;
  };
  assert.equal(checkPlateSTL(plate(10, 285, 10, 185, 160), REPLICATORPLUS).ok, true);
  assert.equal(checkPlateSTL(plate(5, 100, 10, 100, 50), REPLICATORPLUS).ok, false); // inside the raft margin
  assert.equal(checkPlateSTL(plate(10, 100, 10, 190, 50), REPLICATORPLUS).ok, false); // past the back
  assert.equal(checkPlateSTL(plate(10, 100, 10, 100, 170), REPLICATORPLUS).ok, false); // too tall
});

test('the preview reads a .makerbot tool path back into layers', () => {
  const cmd = (fn, params, tags = [], relXY = false) => JSON.stringify({ command: {
    function: fn, metadata: fn === 'move' ? { relative: { a: true, x: relXY, y: relXY, z: false } } : {}, parameters: params, tags,
  } });
  const text = ['[',
    `${cmd('comment', { comment: 'Layer Section 0 (0)' })},`,
    `${cmd('move', { a: 0, feedrate: 150, x: -10, y: -10, z: 0.4 }, ['Travel Move'])},`,
    `${cmd('move', { a: 0.5, feedrate: 15, x: 10, y: -10, z: 0.4 }, ['SUPPORT_INTERFACE_0'])},`, // raft
    `${cmd('comment', { comment: 'Layer Section 1 (1)' })},`,
    `${cmd('move', { a: -1, feedrate: 50, x: 0, y: 0, z: 0 }, ['Retract'], true)},`,
    `${cmd('move', { a: 0, feedrate: 150, x: -5, y: -5, z: 0.7 }, ['Travel Move'])},`,
    `${cmd('move', { a: 1, feedrate: 1, x: 1, y: 1, z: 1 }, ['Restart'], true)},`,
    `${cmd('move', { a: 0.4, feedrate: 40, x: 5, y: -5, z: 0.7 }, ['WALL_OUTER_0'])},`,
    `${cmd('move', { a: 0.4, feedrate: 90, x: 5, y: 5, z: 0.7 }, ['FILL_0'])}`,
    ']'].join('\n');
  const g = jsonToolpathToGcode(text, { raftLayers: 1, centreX: 147.5, centreY: 97.5, timeS: 600, filamentM: 1.5, layerHeight: 0.2 });
  // The page passes the unzipped bytes (read a few MB at a time): the same answer.
  assert.equal(jsonToolpathToGcode(new TextEncoder().encode(text), { raftLayers: 1, centreX: 147.5, centreY: 97.5, timeS: 600, filamentM: 1.5, layerHeight: 0.2 }), g);
  const p = parseGcode(g);
  assert.deepEqual(p.layers, [0.4, 0.7]);
  assert.equal(p.timeS, 600);
  assert.equal(p.filamentM, 1.5);
  const count = (id) => p.types[LINE_TYPES.findIndex((t) => t.id === id)].segments.length / 6;
  assert.equal(count('SKIRT'), 1); // the raft layer goes with skirt / brim / raft
  assert.equal(count('WALL-OUTER'), 1);
  assert.equal(count('FILL'), 1);
  const wall = p.types[LINE_TYPES.findIndex((t) => t.id === 'WALL-OUTER')].segments;
  assert.deepEqual([...wall].map((n) => Math.round(n * 10) / 10), [142.5, 92.5, 0.7, 152.5, 92.5, 0.7]); // back on the bed
});

test('the slicer, the Worker and the page agree on the Replicator+ bed and profiles', () => {
  const server = readFileSync(new URL('../container/server.py', import.meta.url), 'utf8');
  assert.match(server, /"replicatorplus": \{"bed": \(295\.0, 195\.0, 165\.0\)/);
  const resolve = readFileSync(new URL('../engine/resolve.py', import.meta.url), 'utf8');
  for (const q of qualitiesFor('replicatorplus')) assert.match(resolve, new RegExp(`"${q.id}": \\("${q.curaName}", "draft"`));
});
