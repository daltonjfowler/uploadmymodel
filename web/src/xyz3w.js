// .3w files for the XYZ da Vinci 2.0A Duo (Evan's, 2026-12-06; built blind, not yet tried on the printer).
// A .3w is the da Vinci's own print file: the G-code zipped and AES-encrypted with a key everyone
// knows. The layout is miniMover's (github.com/reality-boy/miniMover, MIT, xyzv3.cpp encryptFile,
// writeFile, for the 1.0 and 2.0 families: file version 2, zipped body), checked against its decryptFile:
//
//   0x0000  "3DPFNKG13WTW", 01 02 00 00
//   0x0010  4684 (big-endian word), then zeros
//   0x1260  "TagEa128"
//   0x1268  68 (word): the header starts 68 bytes after the next word
//   0x126C  CRC-32 of the encrypted body (word)
//   0x12B0  the header (the file's leading comment lines), AES-128-CBC, zero IV, PKCS#7
//   0x2000  the body: the whole G-code zipped as "sample.gcode", in 0x2000-byte pieces, each
//           encrypted on its own (AES-128-CBC, zero IV, PKCS#7, so each grows to 0x2010)
//
// The key is "@xyzprinting.com". Unlike miniMover, the header padding is always a whole PKCS#7 block
// (miniMover writes one byte past its buffer when the header is a multiple of 16 long).

import { zipSync } from 'three/addons/libs/fflate.module.js';

export const MAGIC = '3DPFNKG13WTW';
export const KEY = '@xyzprinting.com';
export const ZIP_TAG = 0x1260;
export const HEADER_AT = 0x12b0;
export const BODY_AT = 0x2000;
export const PIECE = 0x2000;

const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

let table;
/** The standard CRC-32 (zlib's); miniMover's "XYZ crc32" is the same table. */
export function crc32(bytes) {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** How many bytes the leading comment block takes (miniMover's checkLineIsHeader: ";" lines and blank lines). */
export function headerLength(bytes) {
  let i = 0;
  while (i < bytes.length) {
    let j = i;
    while (j < bytes.length && (bytes[j] === 0x20 || bytes[j] === 0x09)) j++;
    const end = bytes.indexOf(0x0a, i);
    const next = end < 0 ? bytes.length : end + 1;
    if (j < bytes.length && bytes[j] !== 0x3b && bytes[j] !== 0x0a && bytes[j] !== 0x0d) break;
    i = next;
  }
  return i;
}

/** Every line ending as CR LF (lone LF and lone CR too). */
export const crlf = (text) => String(text).replace(/\r\n|\r|\n/g, '\r\n');

async function encrypt(key, bytes) {
  return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, bytes));
}

/** The da Vinci's .3w file for G-code that already has XYZ's header (container/xyz.py). */
export async function make3w(gcodeText) {
  // CR LF line endings inside the file, as XYZware on Windows wrote them (the 2014 sender turns every
  // LF into CR LF too). 2026-12-07, first USB print on Evan's 2.0A Duo: all 124 frames CheckSumOK, the
  // printer heated, then showed BUILDING 100% after 5 min with nothing printed, as if the whole file
  // were one comment line. Any G-code reader takes CR LF, so this costs nothing if that was not it.
  const gcode = new TextEncoder().encode(crlf(gcodeText));
  if (!gcode.length) throw new Error('There is no G-code to pack.');
  const head = gcode.subarray(0, headerLength(gcode));
  if (head.length + 16 > BODY_AT - HEADER_AT) throw new Error('The G-code header is too long for a .3w file.');
  const key = await crypto.subtle.importKey('raw', ascii(KEY), 'AES-CBC', false, ['encrypt']);
  const encHead = await encrypt(key, head);
  const zip = zipSync({ 'sample.gcode': gcode }, { level: 6 });
  const pieces = [];
  for (let at = 0; at < zip.length; at += PIECE) pieces.push(await encrypt(key, zip.subarray(at, at + PIECE)));
  const bodyLength = pieces.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(BODY_AT + bodyLength);
  const view = new DataView(out.buffer);
  out.set(ascii(MAGIC), 0);
  out[12] = 1; // "id", always 1
  out[13] = 2; // file version 2 (the 2.0A Duo is not a v5 printer)
  view.setUint32(16, ZIP_TAG - 20);
  out.set(ascii('TagEa128'), ZIP_TAG);
  view.setUint32(ZIP_TAG + 8, HEADER_AT - (ZIP_TAG + 12));
  let at = BODY_AT;
  for (const p of pieces) {
    out.set(p, at);
    at += p.length;
  }
  view.setUint32(ZIP_TAG + 12, crc32(out.subarray(BODY_AT)));
  out.set(encHead, HEADER_AT);
  return out;
}
