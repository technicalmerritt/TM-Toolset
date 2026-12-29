'use strict';
// Low-spec PC: what lowspec.ps1 -Mode facts read -> the facts bands.js judges,
// and the facts the upgrade advice uses. Pure. Anything unreadable becomes null.

const { GIB } = require('./thresholds');
const X = require('./text');

const KINDS = ['hdd', 'ssd', 'emmc', 'sd'];
const posNum = (v, max) => (X.isNum(v) && v > 0 && v <= (max || 1e15) ? v : null);
const posInt = (v, max) => (Number.isInteger(v) && v > 0 && v <= (max || 1e9) ? v : null);
const bool = (v) => (typeof v === 'boolean' ? v : null);

// Fitted memory comes in whole sticks: 4 GB, 8 GB, 12 GB.
const gb = (bytes) => (bytes === null ? null : Math.round((bytes / GIB) * 10) / 10);

function cleanFacts(raw) {
  const r = X.isObj(raw) ? raw : {};
  const build = posInt(r.build, 999999);
  const out = {
    read: r.ok === true,
    build,
    windows: build === null ? null : build >= 22000 ? 11 : build >= 10240 ? 10 : null,
    caption: X.plain(r.caption, 60),
    home: bool(r.home),
    memory: null,
    cpu: null,
    drive: null,
    managed: { domain: null, entra: null, mdm: null, any: false },
    laptop: bool(r.laptop),
    battery: bool(r.battery),
  };
  if (X.isObj(r.memory)) {
    const usable = posNum(r.memory.usableBytes);
    const fitted = posNum(r.memory.fittedBytes);
    const sticks = (Array.isArray(r.memory.sticks) ? r.memory.sticks : []).map((s) => posNum(s)).filter((s) => s !== null).slice(0, 16);
    const slots = posInt(r.memory.slots, 64);
    if (usable !== null || fitted !== null) {
      out.memory = {
        usableGB: gb(usable),
        // Fitted can never be less than Windows can use: if it is, Windows' list of sticks is wrong.
        fittedGB: fitted !== null && (usable === null || fitted >= usable * 0.98) ? gb(fitted) : null,
        sticksGB: sticks.map((s) => gb(s)),
        slots: slots !== null && slots >= sticks.length ? slots : null,
      };
      if (out.memory.fittedGB === null) out.memory.sticksGB = [];
    }
  }
  if (X.isObj(r.cpu)) {
    const cores = posInt(r.cpu.cores, 1024);
    const threads = posInt(r.cpu.threads, 4096);
    if (cores !== null || threads !== null) {
      out.cpu = { name: X.plain(String(r.cpu.name || '').replace(/\((R|TM|tm|r)\)/g, '').replace(/\s+CPU\b/, '').replace(/\s+@.*$/, ''), 60), cores, threads, mhz: posNum(r.cpu.mhz, 100000) };
    }
  }
  if (X.isObj(r.drive)) {
    const vol = posNum(r.drive.volBytes);
    const free = X.isNum(r.drive.freeBytes) && r.drive.freeBytes >= 0 && vol !== null && r.drive.freeBytes <= vol ? r.drive.freeBytes : null;
    out.drive = {
      letter: typeof r.drive.letter === 'string' && /^[A-Za-z]:$/.test(r.drive.letter) ? r.drive.letter.toUpperCase() : 'C:',
      kind: KINDS.includes(r.drive.kind) ? r.drive.kind : null,
      sizeBytes: posNum(r.drive.sizeBytes),
      rpm: posInt(r.drive.rpm, 100000),
      volBytes: free === null ? null : vol,
      freeBytes: free,
    };
  }
  if (X.isObj(r.managed)) {
    out.managed.domain = bool(r.managed.domain);
    out.managed.entra = bool(r.managed.entra);
    out.managed.mdm = bool(r.managed.mdm);
    out.managed.any = out.managed.domain === true || out.managed.entra === true || out.managed.mdm === true;
  }
  return out;
}

module.exports = { cleanFacts };
