// Evan's XYZ da Vinci 2.0A Duo (2026-12-06, built blind): only when the teacher allows it, three modes on
// Cura's Custom FFF printer, the 150 × 150 × 150 bed, files ending -dv, the .3w file (web/src/xyz3w.js)
// read back the way miniMover reads one, and the USB sender (web/src/davinci-usb.js) against a pretend
// printer. Run: npm test

import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { crc32 as zlibCrc32 } from 'node:zlib';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import {
  CLASS_DEFAULTS, DAVINCI, DEFAULT_CLASS_CONFIG, checkAgainstClass, fileExtFor, gcodeFileName, lockedRows, presetsFor,
  qualitiesFor, storageFor, summarize, toCuraOverrides, validateClassConfig, validateSettings,
} from '../shared/settings.js';
import { checkPlateSTL } from '../src/worker.js';
import { BODY_AT, HEADER_AT, crc32, crlf, headerLength, make3w } from '../web/src/xyz3w.js';
import { DaVinciUsb, FRAME, cartridge, describeStatus, frameChecksum, hms } from '../web/src/davinci-usb.js';

const dv = (quality = 'dv_standard') => ({ ...CLASS_DEFAULTS, printer: 'davinci', quality, ...presetsFor(quality, 'davinci') });

test('the da Vinci is off until a teacher ticks it', () => {
  assert.deepEqual(checkAgainstClass(dv(), DEFAULT_CLASS_CONFIG), ['Printer']);
  const allowed = validateClassConfig({ printers: ['workhorse', 'davinci'] });
  assert.equal(allowed.ok, true);
  assert.deepEqual(checkAgainstClass(dv(), allowed.config), []);
});

test('three modes, thinnest first, each a valid set of student choices with a brim', () => {
  assert.deepEqual(qualitiesFor('davinci').map((q) => [q.id, q.label, q.layerMm]),
    [['dv_detail', 'Detail', 0.15], ['dv_standard', 'Standard', 0.2], ['dv_quick', 'Quick', 0.3]]);
  for (const q of qualitiesFor('davinci')) {
    const r = validateSettings(dv(q.id));
    assert.equal(r.ok, true, `${q.id}: ${r.errors}`);
    const c = toCuraOverrides(r.settings);
    assert.deepEqual([c.quality_type, c.printer, c.material, c.adhesion_type, c.support_structure], [q.id, 'davinci', 'generic_pla_175', 'brim', 'tree'], q.id);
  }
  assert.equal(validateSettings({ printer: 'davinci' }).settings.quality, 'dv_standard');
  assert.equal(validateSettings({ printer: 'davinci', quality: 'rep_standard' }).ok, false, 'not the Replicator\'s');
  assert.equal(validateSettings({ printer: 'neptune2', quality: 'dv_standard' }).ok, false, 'nor the other way');
  assert.match(summarize(dv()), /^da Vinci · Standard 0\.20 mm · 15% · /);
});

test('G-code ending in -dv, and a USB send button', () => {
  assert.equal(fileExtFor('davinci'), 'gcode');
  assert.equal(storageFor('davinci'), 'SD card');
  assert.equal(gcodeFileName('', 'Jordan', 'rocket', 'polylite_pla', 'davinci'), 'jordan-rocket-dv.gcode');
  assert.equal(DAVINCI.xyzUsb, true);
  assert.equal(DAVINCI.usbCopy, false, 'not the Workhorse\'s Marlin copy');
});

test('the greyed rows show its heat and start', () => {
  const rows = Object.fromEntries(lockedRows(dv()).flatMap((s) => s.rows));
  assert.equal(rows['Bed temperature'], '60 °C');
  assert.equal(rows['Nozzle temperature'], '205 °C (210 °C first layer)');
  assert.match(rows.Start, /homes itself/);
});

test('its bed: 150 × 150 × 150 (the 2.0A Duo, until measured)', () => {
  const plate = (x0, x1, y0, y1, z1) => {
    const buf = new ArrayBuffer(84 + 50);
    const v = new DataView(buf);
    v.setUint32(80, 1, true);
    [[x0, y0, 0], [x1, y0, 0], [x1, y1, z1]].forEach((p, i) => p.forEach((n, a) => v.setFloat32(84 + 12 + i * 12 + a * 4, n, true)));
    return buf;
  };
  assert.equal(checkPlateSTL(plate(15, 135, 15, 135, 145), DAVINCI).ok, true);
  assert.equal(checkPlateSTL(plate(15, 145, 15, 100, 50), DAVINCI).ok, false); // into the edge margin
  assert.equal(checkPlateSTL(plate(15, 100, 15, 100, 155), DAVINCI).ok, false); // too tall
});

test('the page\'s numbers match the slicer\'s (engine/reference) and its machine settings', () => {
  for (const q of qualitiesFor('davinci')) {
    const r = JSON.parse(readFileSync(new URL(`../engine/reference/resolved_${q.id}_512.json`, import.meta.url), 'utf8'));
    const g = r.global;
    const e = r.extruder0;
    assert.equal(Number(g.layer_height), q.layerMm, `${q.id} layer`);
    assert.equal(Number(g.layer_height_0), q.firstLayerMm, `${q.id} first layer`);
    assert.equal(Number(e.material_print_temperature), q.nozzleC, `${q.id} nozzle`);
    assert.equal(Number(e.material_print_temperature_layer_0), q.firstLayerNozzleC, `${q.id} first-layer nozzle`);
    assert.equal(`${e.cool_fan_speed}%`, q.fan, `${q.id} fan`);
    assert.equal(Number(e.cool_fan_full_layer), q.fanFullLayer, `${q.id} fan full layer`);
    assert.equal(Number(g.material_bed_temperature), DAVINCI.bedC, `${q.id} bed`);
    assert.deepEqual([g.machine_width, g.machine_depth, g.machine_height], ['150', '150', '150'], q.id);
    assert.deepEqual([g.machine_center_is_zero, g.machine_heated_bed, g.machine_gcode_flavor], ['False', 'True', 'RepRap (Marlin/Sprinter)'], q.id);
    assert.deepEqual([g.material_diameter, e.material_diameter, e.machine_nozzle_size], ['1.75', '1.75', '0.4'], q.id);
    assert.deepEqual([g.acceleration_enabled, g.jerk_enabled], ['False', 'False'], `${q.id}: no M204 / M205 for XYZ's firmware`);
    assert.doesNotMatch(g.machine_start_gcode, /G28|G0\b/, `${q.id}: no homing (the printer does it), no G0`);
    assert.doesNotMatch(g.machine_start_gcode, /M1(04|09|40|90)\b/, `${q.id}: no heat lines (the 2.0A Duo sat 8 min on them; the firmware heats from the cartridge)`);
  }
  const py = readFileSync(new URL('../engine/resolve.py', import.meta.url), 'utf8');
  const block = py.slice(py.indexOf('DV_PROFILES = {'), py.indexOf('\n}', py.indexOf('DV_PROFILES = {')));
  for (const q of qualitiesFor('davinci')) assert.match(block, new RegExp(`"${q.id}": \\("${q.curaName}"`));
  const server = readFileSync(new URL('../container/server.py', import.meta.url), 'utf8');
  assert.match(server, /"davinci": \{"bed": \(150\.0, 150\.0, 150\.0\), "engine": ENGINE_512, "xyz": True\}/);
});

// ---- the .3w file ------------------------------------------------------------------------------

const GCODE = [
  '; filename = temp.3w', '; print_time = 3725', '; machine = daVinciF20', '; facets = 12', '; total_layers = 3',
  '; version = 18020109', '; total_filament = 512.50', ';FLAVOR:Marlin', ';Generated with Cura_SteamEngine 5.12.0',
  'G21 ;millimetres', 'G90 ;absolute moves',
  ...Array.from({ length: 4000 }, (_, i) => `G1 X${(i % 180) + 10}.${i % 10} Y${(i * 7) % 180 + 10}.5 E${(i * 0.031).toFixed(5)}`),
  'M84',
].join('\n');

/** Read a .3w back the way miniMover's decryptFile does, decrypting with OpenSSL (node:crypto). */
function read3w(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const text = (at, n) => String.fromCharCode(...file.subarray(at, at + n));
  assert.equal(text(0, 12), '3DPFNKG13WTW');
  assert.deepEqual([...file.subarray(12, 16)], [1, 2, 0, 0], 'id 1, file version 2');
  const zipTagAt = 20 + view.getUint32(16);
  assert.equal(zipTagAt, 0x1260);
  assert.equal(text(zipTagAt, 8), 'TagEa128', 'zipped body');
  const headerAt = zipTagAt + 12 + view.getUint32(zipTagAt + 8);
  assert.equal(headerAt, HEADER_AT);
  const crc = view.getUint32(zipTagAt + 12);
  const body = file.subarray(BODY_AT);
  assert.equal(crc, zlibCrc32(body), 'CRC-32 of the encrypted body');
  const key = Buffer.from('@xyzprinting.com');
  const dec = (bytes) => {
    const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16));
    return Buffer.concat([d.update(bytes), d.final()]);
  };
  let headEnd = BODY_AT;
  while (headEnd > headerAt && file[headEnd - 1] === 0) headEnd--;
  headEnd = headerAt + Math.ceil((headEnd - headerAt) / 16) * 16;
  const header = dec(file.subarray(headerAt, headEnd)).toString();
  assert.equal(body.length % 16, 0);
  const pieces = [];
  for (let at = 0; at < body.length; at += 0x2010) pieces.push(dec(body.subarray(at, at + 0x2010)));
  const zip = new Uint8Array(Buffer.concat(pieces));
  const files = unzipSync(zip);
  assert.deepEqual(Object.keys(files), ['sample.gcode']);
  return { header, gcode: new TextDecoder().decode(files['sample.gcode']), zip };
}

test('a .3w file reads back as the same G-code, header and all', async () => {
  const file = await make3w(GCODE);
  const { header, gcode, zip } = read3w(file);
  assert.equal(gcode, crlf(GCODE), 'the G-code inside has CR LF line endings, as XYZware wrote it');
  assert.ok(gcode.includes('\r\n') && !/[^\r]\n/.test(gcode), 'every line ends in CR LF');
  assert.equal(header, crlf(GCODE.slice(0, GCODE.indexOf('G21'))), 'the header is the leading comment lines');
  assert.ok(zip.length > 0x2000, 'more than one encrypted piece');
  const rest = zip.length % 0x2000; // each piece grows to the next 16 bytes, by 16 when already whole
  assert.equal(file.length - BODY_AT, Math.floor(zip.length / 0x2000) * 0x2010 + (rest ? (Math.floor(rest / 16) + 1) * 16 : 0));
  assert.deepEqual([...file.subarray(0x14, 0x1260)].every((b) => b === 0), true, 'zeros before the tag');
});

test('a header that is a multiple of 16 long still gets a whole padding block', async () => {
  const head = '; machine = daVinciF20\r\n;12345\r\n'; // 32 bytes, with the CR LF make3w writes
  assert.equal(head.length, 32);
  const { header, gcode } = read3w(await make3w(`${head}G1 X1\n`));
  assert.equal(header, head);
  assert.equal(gcode, `${head}G1 X1\r\n`);
});

test('the pieces it is built from', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const t = new TextEncoder();
  assert.equal(headerLength(t.encode('; a\n\n  ; b\nG1 X1\n; c\n')), 11);
  assert.equal(headerLength(t.encode('G1 X1\n')), 0);
  assert.equal(headerLength(t.encode('; a\r\n; b\r\nG1 X1\r\n')), 10);
  assert.equal(crlf('a\nb\r\nc\rd'), 'a\r\nb\r\nc\r\nd');
  assert.deepEqual([...frameChecksum(Uint8Array.of(255, 255, 2))], [0, 0, 2, 0]);
  // The 2014 XYZware capture (jasongao/DaVinci1.0 print-to-davinci.py) sent minimal.gcode (711 bytes,
  // CR LF) as plain text and then 00 00 B9 2E: its byte sum. So USB carries G-code, not the .3w.
  assert.deepEqual([...frameChecksum(new Uint8Array(711).fill(66).map((b, i) => (i < 480 ? 67 : 66)))], [0, 0, 0xb9, 0x2e]);
  assert.equal(hms(3725), '1.2.5');
  assert.equal(hms(59), '0.0.59');
  assert.deepEqual(cartridge('EE1:5a,50,570000,343144,120000,72548,210,90,5448,5553,30313132,52,0'),
    { material: 'PLA', totalM: 120, leftM: 72.548, nozzleC: 210, bedC: 90 });
  assert.equal(cartridge('W1:--------------'), null);
});

// ---- the USB sender, against a pretend da Vinci ------------------------------------------------

/** A Web Serial port that answers like the v2 notes say a da Vinci does (Evan's 2.0A Duo). */
function fakeDaVinci({ model = 'dvF200A000', offline = 'OFFLINE_OK', ending = '\n', skipFrameAnswers = false } = {}) {
  const sent = [];
  let pending = [];
  let wake = null;
  let expectData = 0; // bytes of file (+ 4 per frame) still to come
  let checkWordNext = false;
  const reply = (...lines) => {
    pending.push(new TextEncoder().encode(lines.map((l) => `${l}\r\n`).join('')));
    wake?.();
  };
  let text = '';
  const port = {
    sent,
    opened: null,
    async open(opts) { this.opened = opts; },
    async close() {},
    writable: {
      getWriter: () => ({
        async write(bytes) {
          sent.push(Uint8Array.from(bytes));
          if (expectData > 0) { // the file: a frame, then its 4-byte check word, in turn
            expectData -= bytes.length;
            if (checkWordNext && !skipFrameAnswers) reply('M2_OK');
            checkWordNext = !checkWordNext;
            return;
          }
          text += new TextDecoder().decode(bytes);
          const m1 = /M1:MyTest,(\d+),[\d.]+,EE1_OK,EE2_OK$/.exec(text);
          if (m1) {
            const len = Number(m1[1]);
            expectData = len + 4 * Math.ceil(len / FRAME);
            checkWordNext = false;
            text = '';
            reply('M1_OK');
            return;
          }
          if (!text.endsWith(ending)) return;
          const cmd = text.trim().split('\n').pop().trim(); // a question with the wrong ending is lost
          text = '';
          if (cmd === 'XYZ_@3D:0') reply('XYZ_@3D:start', `MDU:${model}`, 'FW_V:1.0.1', 'MCH_ID:3F20APUS5TH66FT193', 'PROTOCOL:2');
          else if (cmd === 'XYZ_@3D:8') reply('WORK_PARSENT:0', 'WORK_TIME:0', 'EST_TIME:0', 'ET0:22', 'BT:21', 'MCH_STATE:26');
          else if (cmd === 'XYZ_@3D:6') reply('EE1:5a,50,570000,343144,240000,180500,210,90,5448,5553,30313132,52,0');
          else if (cmd === 'XYZ_@3D:7') reply('W2:--------------');
          else if (cmd === 'XYZ_@3D:4') reply(offline);
        },
        releaseLock() {},
      }),
    },
    readable: {
      getReader: () => ({
        async read() {
          while (!pending.length) await new Promise((r) => { wake = r; });
          return { value: pending.shift(), done: false };
        },
        async cancel() { pending.push(null); wake?.(); },
        releaseLock() {},
      }),
    },
  };
  return port;
}

test('USB: finds the 2.0A Duo, reads its cartridge, sends the .3w in checked frames', async () => {
  const port = fakeDaVinci();
  const p = new DaVinciUsb(port);
  await p.open();
  assert.equal(port.opened.baudRate, 115200);
  assert.deepEqual(await p.hello(), { model: 'dvF200A000', name: 'da Vinci 2.0A Duo', firmware: '1.0.1', serial: '3F20APUS5TH66FT193' });
  assert.equal((await p.status()).MCH_STATE, '26');
  assert.deepEqual(await p.cartridge(), { material: 'PLA', totalM: 240, leftM: 180.5, nozzleC: 210, bedC: 90 });
  const file = await make3w(GCODE);
  const seen = [];
  const before = port.sent.length;
  const res = await p.send(file, { printTimeS: 3725, onProgress: (d, t) => seen.push([d, t]) });
  const out = port.sent.slice(before);
  const words = out.map((b) => new TextDecoder().decode(b));
  assert.equal(words[0], 'XYZ_@3D:4\n');
  assert.equal(words[1], `M1:MyTest,${file.length},1.2.5,EE1_OK,EE2_OK`, 'no line ending after M1 (miniMover, the 2014 capture)');
  const frames = out.slice(2);
  assert.equal(frames.length, 2 * Math.ceil(file.length / FRAME));
  let at = 0;
  for (let i = 0; i < frames.length; i += 2) {
    assert.deepEqual(frames[i], file.subarray(at, at + FRAME), `frame ${i / 2 + 1}`);
    assert.deepEqual(frames[i + 1], frameChecksum(frames[i]), `checksum ${i / 2 + 1}`);
    at += frames[i].length;
  }
  assert.equal(at, file.length);
  assert.deepEqual(res, { frames: frames.length / 2, unanswered: 0 });
  assert.deepEqual(seen.at(-1), [file.length, file.length]);
  await p.close();
});

test('USB: a busy printer gets nothing; another printer is refused', async () => {
  const busy = new DaVinciUsb(fakeDaVinci({ offline: 'OFFLINE_NO' }));
  await busy.open();
  await busy.hello();
  const before = busy.port.sent.length;
  await assert.rejects(busy.send(new Uint8Array(100)), /OFFLINE_NO/);
  assert.equal(busy.port.sent.length - before, 1, 'only the question went out');
  await busy.close();
  const other = new DaVinciUsb(fakeDaVinci({ model: 'dvF110B000' }));
  await other.open();
  await assert.rejects(other.hello(), /dvF110B000.*not a da Vinci 2\.0A Duo/);
  await other.close();
});

test('USB: a printer that wants "\\r\\n" is found on the second try', async () => {
  const p = new DaVinciUsb(fakeDaVinci({ ending: '\r\n' }));
  await p.open();
  assert.equal((await p.hello()).model, 'dvF200A000');
  assert.equal(p.ending, '\r\n');
  await p.close();
});

test('USB watch: status in words, the second cartridge, one log line per answer', async () => {
  assert.equal(describeStatus({ WORK_PARSENT: '42', WORK_TIME: '5', EST_TIME: '60', ET0: '210', ET1: '208', BT: '88', MCH_STATE: '2,537414808', PRN_STATE: '11' }),
    '42% · time 5 / left 60 · nozzles 210 / 208 °C · bed 88 °C · printing (PRN 11) · MCH 2,537414808');
  assert.equal(describeStatus({}), 'no status answer');
  assert.equal(describeStatus({ PRN_STATE: '9511' }), 'state (PRN 9511)');
  assert.deepEqual(cartridge('EE2:5a,41,370000,363646,120000,50954,230,100,5448,4742,30313135,52,0'),
    { material: 'ABS', totalM: 120, leftM: 50.954, nozzleC: 230, bedC: 100 });
  const p = new DaVinciUsb(fakeDaVinci());
  await p.open();
  await p.hello();
  assert.equal(await p.cartridge2(), null, 'W2:---- is no second cartridge');
  const stop = new AbortController();
  const seen = [];
  const before = p.log.length;
  await p.watch({ everyMs: 10, signal: stop.signal, onStatus(st, line) { seen.push(line); if (seen.length === 3) stop.abort(); } });
  assert.equal(seen.length, 3);
  assert.equal(seen[0], '0% · time 0 / left 0 · nozzles 22 / - °C · bed 21 °C · MCH 26');
  const log = p.log.slice(before).map((l) => l.replace(/^[\d.]+s /, ''));
  assert.equal(log.filter((l) => l.startsWith('watch: ')).length, 3);
  assert.equal(log.filter((l) => l.startsWith('  answer: ')).length, 1, 'the whole answer only when it changes');
  assert.equal(log.filter((l) => l.startsWith('< ')).length, 0, 'no raw reply lines while watching');
  assert.equal(p.muted, false);
  await p.close();
});
