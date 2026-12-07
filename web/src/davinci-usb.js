// Send a print to the XYZ da Vinci 2.0A Duo over USB, the way XYZware did (Evan's printer, 2026-12-06;
// built as a 1.0A, label read 2026-12-07). miniMover puts the 2.0 Duos with the 1.0s: same "older"
// protocol, same version-2 .3w file.
// BUILT BLIND: never run against a real da Vinci yet. Everything the printer says goes into `log`
// ("Details for Dalton" on the page) so the first try shows what to change.
//
// The protocol ("v2", the 1.0 / 1.0A / 1.1 family) is from miniMover (github.com/reality-boy/miniMover,
// MIT: docs/v2 notes.txt, xyzv3.cpp V2S_SendFileHelper; its own v2 code is marked experimental) and a
// 2014 capture of XYZware on a da Vinci 1.0 (github.com/jasongao/DaVinci1.0 print-to-davinci.py):
//
//   115200 baud, 8N1
//   XYZ_@3D:0  -> MDU:dvF200A000, FW_V:..., MCH_ID:...   (which printer; questions only)
//   XYZ_@3D:8  -> WORK_PARSENT, ET0, BT, MCH_STATE ...   (status)
//   XYZ_@3D:6  -> EE1:...                                (the cartridge chip: material, metres left)
//   XYZ_@3D:4  -> OFFLINE_OK (or OFFLINE_FAIL / _NO / _NG)   "take a print file"
//   M1:MyTest,<bytes>,<h>.<m>.<s>,EE1_OK,EE2_OK -> M1_OK
//   the .3w file in 10236-byte frames, each followed by the sum of its bytes as a 4-byte big-endian
//   word -> M2_OK / CheckSumOK each (CheckSumFail: send it again; OFFLINE_NO: give up)
//
// Questions end in "\n" (XYZware used WriteLine; the capture shows it); miniMover sends none, so if
// the printer does not answer, the other endings are tried once each. The M1 line has no ending in
// both sources. Sending a file STARTS A PRINT: the page asks first (davinciSendDialog).

export const BAUD = 115200;
export const FRAME = 10236;
const ENDINGS = ['\n', '\r\n', ''];
// The 2.0A Duo and 2.0 Duo (Evan's), and the 1.0 family on the same protocol (miniMover's printer list;
// "daVinciF20" / "daVinciF10" is what older firmware says). The file inside says daVinciF20 (xyz.py).
export const MODELS = {
  dvF200A000: 'da Vinci 2.0A Duo', dvF200B000: 'da Vinci 2.0 Duo', daVinciF20: 'da Vinci 2.0 Duo',
  dvF100A000: 'da Vinci 1.0A', dvF100B000: 'da Vinci 1.0', dvF10SA000: 'da Vinci 1.0 AiO', daVinciF10: 'da Vinci 1.0',
};
const MATERIALS = { 41: 'ABS', 50: 'PLA' }; // EE1 field 2: the letter's hex ("A", "P")

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The frame check word: the sum of the frame's bytes, as 4 big-endian bytes. */
export function frameChecksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) sum = (sum + bytes[i]) >>> 0;
  return Uint8Array.of(sum >>> 24, (sum >>> 16) & 0xff, (sum >>> 8) & 0xff, sum & 0xff);
}

/** 3725 s -> "1.2.5" (hours.minutes.seconds, as the M1 line wants it). */
export function hms(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(s / 3600)}.${Math.floor((s % 3600) / 60)}.${s % 60}`;
}

/** "KEY:value" answer lines -> { KEY: value }. */
export function fields(lines) {
  const out = {};
  for (const line of lines) {
    const m = /^([A-Za-z0-9_]+):(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

/** The cartridge chip line (EE1:5a,41,570000,343144,120000,725448,210,90,...) in words, or null. */
export function cartridge(line) {
  const m = /^(?:EE1|W1):(.*)$/.exec(String(line ?? '').trim());
  if (!m) return null;
  const f = m[1].split(',');
  if (f.length < 8) return null;
  const totalMm = Number(f[4]);
  const leftMm = Number(f[5]);
  return {
    material: MATERIALS[f[1]] ?? `code ${f[1]}`,
    totalM: Number.isFinite(totalMm) ? totalMm / 1000 : null,
    leftM: Number.isFinite(leftMm) ? leftMm / 1000 : null,
    nozzleC: Number(f[6]) || null,
    bedC: Number(f[7]) || null,
  };
}

export class DaVinciUsb {
  constructor(port, { wait = sleep } = {}) {
    this.port = port;
    this.wait = wait;
    this.lines = [];
    this.buffer = '';
    this.log = [];
    this.ending = ENDINGS[0];
  }

  note(entry) {
    this.log.push(`${((Date.now() - (this.t0 ??= Date.now())) / 1000).toFixed(1)}s ${entry}`);
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
  }

  async open() {
    await this.port.open({ baudRate: BAUD, dataBits: 8, stopBits: 1, parity: 'none', bufferSize: 16384 });
    this.writer = this.port.writable.getWriter();
    this.reading = this.readLoop();
    this.note(`opened at ${BAUD}`);
  }

  async close() {
    try { await this.reader?.cancel(); } catch { /* already stopped */ }
    try { this.writer?.releaseLock(); } catch { /* fine */ }
    try { await this.port.close(); } catch { /* already closed */ }
  }

  async readLoop() {
    const decoder = new TextDecoder();
    this.reader = this.port.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        this.buffer += decoder.decode(value, { stream: true });
        let i;
        while ((i = this.buffer.search(/[\r\n]/)) >= 0) {
          const line = this.buffer.slice(0, i).trim();
          this.buffer = this.buffer.slice(i + 1);
          if (!line) continue;
          this.note(`< ${line}`);
          this.lines.push(line);
        }
      }
    } catch { /* port closed or cable pulled */ } finally {
      try { this.reader.releaseLock(); } catch { /* fine */ }
    }
  }

  async write(bytes, what) {
    if (what) this.note(`> ${what}`);
    await this.writer.write(bytes);
  }

  async say(text, ending = this.ending) {
    await this.write(new TextEncoder().encode(text + ending), `${text}${JSON.stringify(ending).slice(1, -1)}`);
  }

  /** Every line until `quietMs` passes with nothing new (after the first), or `timeoutMs`. */
  async collect(timeoutMs, quietMs = 400) {
    const t0 = Date.now();
    let seen = this.lines.length;
    let last = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      await this.wait(50);
      if (this.lines.length !== seen) {
        seen = this.lines.length;
        last = Date.now();
      } else if (seen && Date.now() - last > quietMs) break;
    }
    return this.lines.splice(0);
  }

  /** The first line matching `re` within `timeoutMs` (earlier lines are dropped), or null. */
  async expect(re, timeoutMs) {
    const t0 = Date.now();
    for (;;) {
      while (this.lines.length) {
        const line = this.lines.shift();
        if (re.test(line)) return line;
      }
      if (Date.now() - t0 >= timeoutMs) return null;
      await this.wait(25);
    }
  }

  /** Which printer: tries each line ending until it answers. Throws if it is not a da Vinci 2.0 / 1.0. */
  async hello() {
    this.lines.splice(0);
    for (const ending of ENDINGS) {
      await this.say('XYZ_@3D:0', ending);
      const got = await this.collect(2500);
      if (!got.length) continue;
      this.ending = ending;
      const f = fields(got);
      const model = f.MDU ?? f.Welcome ?? '';
      if (!MODELS[model]) {
        throw new Error(model
          ? `This printer says it is "${model}", not a da Vinci 2.0A Duo. Nothing was sent.`
          : 'The printer answered, but not as a da Vinci does. Nothing was sent.');
      }
      return { model, name: MODELS[model], firmware: f.FW_V ?? f.APP_V ?? '?', serial: f.MCH_ID ?? '' };
    }
    throw new Error('The da Vinci did not answer. Check it is switched on, the USB cable is in, and XYZware is not open on this computer.');
  }

  async status() {
    await this.say('XYZ_@3D:8');
    return fields(await this.collect(2500));
  }

  async cartridge() {
    await this.say('XYZ_@3D:6');
    const got = await this.collect(2500);
    return cartridge(got.find((l) => /^(EE1|W1):/.test(l)));
  }

  /**
   * Send a .3w file: the printer starts printing it. `onProgress(sentBytes, totalBytes)`.
   * Returns { frames, unanswered }: frames the printer did not answer (miniMover sends on regardless).
   */
  async send(file, { printTimeS = 0, onProgress, signal } = {}) {
    this.lines.splice(0);
    await this.say('XYZ_@3D:4');
    const ready = await this.expect(/OFFLINE_(OK|FAIL|NO|NG)/, 5000);
    if (!ready) throw new Error('The da Vinci did not say it is ready for a file (no OFFLINE_OK). Nothing was sent.');
    if (!/OFFLINE_OK/.test(ready)) {
      throw new Error(`The da Vinci said ${ready}: it will not take a file now. Is it printing, or showing a message on its screen? Nothing was sent.`);
    }
    await this.say(`M1:MyTest,${file.length},${hms(printTimeS)},EE1_OK,EE2_OK`, '');
    const header = await this.expect(/M1_(OK|FAIL)/, 5000);
    if (header && /FAIL/.test(header)) throw new Error('The da Vinci refused the file (M1_FAIL). Nothing was printed.');
    if (!header) this.note('no M1_OK within 5 s: sending anyway (miniMover: the 1.0 may not answer it)');
    const frames = Math.ceil(file.length / FRAME);
    let unanswered = 0;
    for (let n = 0; n < frames; n++) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      const frame = file.subarray(n * FRAME, (n + 1) * FRAME);
      let tries = 0;
      for (;;) {
        tries++;
        await this.write(frame, n < 3 || n === frames - 1 ? `frame ${n + 1}/${frames} (${frame.length} bytes)` : null);
        await this.write(frameChecksum(frame), null);
        // A frame takes ~0.9 s on the wire. If the printer never answers frames, do not wait 5 s for each.
        const ack = await this.expect(/M2_OK|CheckSumOK|CheckSumFail|OFFLINE_NO/, unanswered >= 2 ? 1500 : 5000);
        if (!ack) {
          unanswered++;
          if (unanswered <= 3) this.note(`no answer to frame ${n + 1}: going on`);
          break;
        }
        if (/OFFLINE_NO/.test(ack)) throw new Error(`The da Vinci stopped taking the file at part ${n + 1} of ${frames} (OFFLINE_NO).`);
        if (!/CheckSumFail/.test(ack)) break;
        if (tries >= 3) throw new Error(`Part ${n + 1} of ${frames} kept arriving damaged (CheckSumFail). Try another USB cable or port.`);
      }
      onProgress?.(Math.min(file.length, (n + 1) * FRAME), file.length);
    }
    await this.collect(3000, 1000); // whatever it says at the end goes into the log
    this.note(`sent ${file.length} bytes in ${frames} frames, ${unanswered} unanswered`);
    return { frames, unanswered };
  }
}
