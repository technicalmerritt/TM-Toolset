'use strict';
// Just enough PNG for the boot menu theme: write 8-bit RGBA or RGB images, and read
// back the 8-bit, non-interlaced RGBA/RGB images TM Toolset itself ships or writes.
// GRUB's PNG reader handles exactly these (8 bits per channel, no interlacing).

const zlib = require('node:zlib');
const { crc32 } = require('./zip-writer');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0, 0);
  return Buffer.concat([len, td, crc]);
}

// pixels: Buffer of width*height*channels bytes, row by row. channels 4 (RGBA) or 3 (RGB).
function encode(width, height, pixels, channels) {
  const ch = channels === 3 ? 3 : 4;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) throw new Error('bad PNG size');
  if (!Buffer.isBuffer(pixels) || pixels.length !== width * height * ch) throw new Error('bad PNG pixel data');
  const stride = width * ch;
  // Every row uses the "Up" filter: rows that repeat (backgrounds, pixmaps) compress to almost nothing.
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    raw[o] = 2;
    for (let x = 0; x < stride; x++) {
      const cur = pixels[y * stride + x];
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      raw[o + 1 + x] = (cur - up) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = ch === 4 ? 6 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// { width, height, bitDepth, colorType, interlace } from the IHDR chunk, or null.
function header(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIG) || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bitDepth: buf[24], colorType: buf[25], interlace: buf[28] };
}

function paeth(a, b, c) {
  const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
}

// { width, height, rgba } for an 8-bit, non-interlaced RGB or RGBA PNG; throws otherwise.
function decode(buf) {
  const h = header(buf);
  if (!h || h.bitDepth !== 8 || h.interlace !== 0 || (h.colorType !== 6 && h.colorType !== 2)) throw new Error('unsupported PNG');
  if (h.width < 1 || h.height < 1 || h.width > 4096 || h.height > 4096) throw new Error('bad PNG size');
  const ch = h.colorType === 6 ? 4 : 3;
  const parts = [];
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o); const type = buf.toString('ascii', o + 4, o + 8);
    if (o + 12 + len > buf.length) throw new Error('truncated PNG');
    if (type === 'IDAT') parts.push(buf.subarray(o + 8, o + 8 + len));
    if (type === 'IEND') break;
    o += 12 + len;
  }
  const stride = h.width * ch;
  const raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * h.height + 1 });
  if (raw.length < (stride + 1) * h.height) throw new Error('short PNG data');
  const out = Buffer.alloc(stride * h.height);
  for (let y = 0; y < h.height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= ch ? out[y * stride + x - ch] : 0;
      const b = y ? out[(y - 1) * stride + x] : 0;
      const c = x >= ch && y ? out[(y - 1) * stride + x - ch] : 0;
      let r;
      if (f === 0) r = v; else if (f === 1) r = v + a; else if (f === 2) r = v + b; else if (f === 3) r = v + ((a + b) >> 1); else if (f === 4) r = v + paeth(a, b, c); else throw new Error('bad PNG filter');
      out[y * stride + x] = r & 0xff;
    }
  }
  if (ch === 4) return { width: h.width, height: h.height, rgba: out };
  const rgba = Buffer.alloc(h.width * h.height * 4);
  for (let i = 0, j = 0; i < out.length; i += 3, j += 4) { rgba[j] = out[i]; rgba[j + 1] = out[i + 1]; rgba[j + 2] = out[i + 2]; rgba[j + 3] = 255; }
  return { width: h.width, height: h.height, rgba };
}

module.exports = { encode, decode, header, SIG };
