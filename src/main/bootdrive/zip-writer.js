'use strict';
// Storage drivers: a plain PKZIP writer for the automatic-loading archive that Ventoy
// unpacks into X:\ when a Windows installer starts. Pure Node (zlib only), no 7-Zip.
//
// Local header + raw deflate (stored when deflate isn't smaller) + central directory +
// end record. No zip64 (refused over 4 GB or 65535 entries), general flag 0, names ASCII
// with '/' separators, each passing safeRel. Written file by file; a cancel between
// files, or any error, removes the part-written zip.

const fsp = require('node:fs/promises');
const zlib = require('node:zlib');
const { safeRel } = require('./drivers');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// DOS date and time (local time, 2-second steps; years before 1980 become 1980).
function dosTime(d) {
  const x = d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date();
  const year = Math.min(2107, Math.max(1980, x.getFullYear()));
  return {
    time: ((x.getHours() & 31) << 11) | ((x.getMinutes() & 63) << 5) | (Math.floor(x.getSeconds() / 2) & 31),
    date: (((year - 1980) & 127) << 9) | (((x.getMonth() + 1) & 15) << 5) | (x.getDate() & 31),
  };
}

const MAX32 = 0xFFFFFFFF;

function zipError(code, msg) {
  const e = new Error(msg);
  e.code = code;
  return e;
}

// entries: [{ name: 'TM-Tools/Drivers/Storage/...', file: <absolute path> }]
// opts: { job (job.cancelled stops it), onBytes(doneBytes) }
async function writeZip(outFile, entries, opts) {
  const o = opts || {};
  const list = Array.isArray(entries) ? entries : [];
  if (list.length > 65535) throw zipError('EBIG', 'Too many files for the drivers archive.');
  const names = new Set();
  for (const e of list) {
    if (!e || typeof e.name !== 'string' || !safeRel(e.name) || !/^[\x20-\x7E]+$/.test(e.name)) throw zipError('EPATH', 'A file name is not allowed in the drivers archive: ' + (e && e.name));
    const k = e.name.toLowerCase();
    if (names.has(k)) throw zipError('EPATH', 'A file name is in the drivers archive twice: ' + e.name);
    names.add(k);
  }
  const fh = await fsp.open(outFile, 'wx');
  let ok = false;
  try {
    let offset = 0;
    let done = 0;
    const central = [];
    const write = async (buf) => { await fh.write(buf, 0, buf.length, offset); offset += buf.length; };
    for (const e of list) {
      if (o.job && o.job.cancelled) throw zipError('ECANCELLED', 'Cancelled.');
      const st = await fsp.lstat(e.file);
      if (!st.isFile()) throw zipError('ELINK', 'A driver file is not a plain file: ' + e.name);
      if (st.size > MAX32) throw zipError('EBIG', 'A driver file is too big for the drivers archive: ' + e.name);
      const data = await fsp.readFile(e.file);
      if (data.length !== st.size) throw zipError('EVERIFY', 'A driver file changed while it was read: ' + e.name);
      const crc = crc32(data);
      const deflated = zlib.deflateRawSync(data, { level: 6 });
      const stored = deflated.length >= data.length;
      const body = stored ? data : deflated;
      const method = stored ? 0 : 8;
      const { time, date } = dosTime(st.mtime);
      const name = Buffer.from(e.name, 'ascii');
      if (offset > MAX32) throw zipError('EBIG', 'The drivers archive would be too big.');
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034B50, 0);
      local.writeUInt16LE(20, 4);           // version needed
      local.writeUInt16LE(0, 6);            // flags
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      const at = offset;
      await write(local);
      await write(name);
      await write(body);
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014B50, 0);
      c.writeUInt16LE(20, 4);               // made by: MS-DOS, 2.0
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0, 8);
      c.writeUInt16LE(method, 10);
      c.writeUInt16LE(time, 12);
      c.writeUInt16LE(date, 14);
      c.writeUInt32LE(crc, 16);
      c.writeUInt32LE(body.length, 20);
      c.writeUInt32LE(data.length, 24);
      c.writeUInt16LE(name.length, 28);
      c.writeUInt16LE(0, 30);               // extra
      c.writeUInt16LE(0, 32);               // comment
      c.writeUInt16LE(0, 34);               // disk
      c.writeUInt16LE(0, 36);               // internal attributes
      c.writeUInt32LE(0, 38);               // external attributes
      c.writeUInt32LE(at, 42);
      central.push(Buffer.concat([c, name]));
      done += data.length;
      if (o.onBytes) o.onBytes(done);
    }
    if (o.job && o.job.cancelled) throw zipError('ECANCELLED', 'Cancelled.');
    const cdStart = offset;
    for (const c of central) await write(c);
    const cdSize = offset - cdStart;
    if (offset > MAX32) throw zipError('EBIG', 'The drivers archive would be too big.');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054B50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(cdSize, 12);
    end.writeUInt32LE(cdStart, 16);
    end.writeUInt16LE(0, 20);
    await write(end);
    ok = true;
    return { files: list.length, bytes: offset, unpacked: done };
  } finally {
    await fh.close().catch(() => {});
    if (!ok) await fsp.rm(outFile, { force: true }).catch(() => {});
  }
}

module.exports = { writeZip, crc32, dosTime };
