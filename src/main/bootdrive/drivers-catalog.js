'use strict';
// Storage drivers: parsers for the makers' own machine-readable files. Pure (no network,
// nothing run). Every function takes the file's text/Buffer (or a parsed xml-lite node)
// and returns plain data; anything unexpected is refused rather than guessed.
//
// Signed inputs (checked by sigcheck.ps1 before they get here): Dell's catalogue CABs,
// HP's platformList and ref CABs, Lenovo's catalogv2 and package descriptors.
// Unsigned inputs, which only choose the next signed file: HP's WinPE index page, HP's
// .cva files and Lenovo's per-machine-type lists.

const X = require('./xml-lite');
const D = require('./drivers');

const DELL_BASE = 'https://downloads.dell.com/';
const DELL_CAB_PATH = /^FOLDER\d+M\/\d+\/[A-Za-z0-9._-]+\.cab$/i;
const DELL_EXE_PATH = /^FOLDER\d+M\/\d+\/[A-Za-z0-9._-]+\.exe$/i;
const HP_PIN = { version: '3.40', sp: 173204 };      // never go back past this WinPE pack
const HEX64 = /^[0-9a-fA-F]{64}$/;

function cErr(code, msg) {
  const e = new Error(msg);
  e.code = code;
  return e;
}

const asRoot = (x) => (x && typeof x === 'object' && Array.isArray(x.children) ? x : X.parse(x));
const lc = (s) => String(s || '').toLowerCase();
const shown = (s) => D.ascii(s, 80);
const intOf = (s) => { const t = String(s || '').trim(); return /^\d{1,12}$/.test(t) ? parseInt(t, 10) : NaN; };

// SHA-256 from the element's direct child Cryptography/Hash[algorithm=SHA256].
function sha256Of(node) {
  for (const c of X.children(node, 'Cryptography')) {
    for (const h of X.children(c, 'Hash')) {
      if (lc(X.attr(h, 'algorithm')) === 'sha256') { const v = X.textOf(h); if (HEX64.test(v)) return v.toLowerCase(); }
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// Dell

// DriverPackCatalog.xml -> the newest WinPE 11 x64 pack.
function dellWinPE(input) {
  const root = asRoot(input);
  if (X.localName(root.name) !== 'DriverPackManifest') throw cErr('dell-catalogue', "Dell's list of driver packs wasn't in the expected form.");
  const picks = [];
  for (const p of X.children(root, 'DriverPackage')) {
    if (lc(X.attr(p, 'type')) !== 'winpe') continue;
    const os = X.findAll(p, 'SupportedOperatingSystems/OperatingSystem');
    if (!os.some((o) => lc(X.attr(o, 'osCode')) === 'winpe11x' && lc(X.attr(o, 'osArch')) === 'x64')) continue;
    const m = /^A(\d+)$/i.exec(String(X.attr(p, 'dellVersion') || '').trim());
    picks.push({ p, n: m ? parseInt(m[1], 10) : -1 });
  }
  if (!picks.length) throw cErr('dell-catalogue', "Dell's list has no WinPE 11 driver pack.");
  picks.sort((a, b) => b.n - a.n);
  const p = picks[0].p;
  const rel = String(X.attr(p, 'path') || '').trim();
  if (!DELL_CAB_PATH.test(rel)) throw cErr('dell-catalogue', "Dell's list gives an unexpected place for the WinPE pack.");
  const sha256 = sha256Of(p);
  const size = intOf(X.attr(p, 'size'));
  if (!sha256 || !(size > 0)) throw cErr('dell-catalogue', "Dell's list has no checksum or size for the WinPE pack.");
  return {
    name: 'Dell WinPE 11 driver pack', version: String(X.attr(p, 'dellVersion')).trim().toUpperCase(),
    releaseId: D.ascii(X.attr(p, 'releaseID'), 20), path: rel, url: DELL_BASE + rel, sha256, size,
    catalogue: D.ascii(X.attr(root, 'version'), 20),
  };
}

// DriverPackCatalog.xml as a second name source: Model@name -> systemIDs.
function dellPackModels(input) {
  const root = asRoot(input);
  const byName = new Map();
  for (const p of X.children(root, 'DriverPackage')) {
    for (const m of X.findAll(p, 'SupportedSystems/Brand/Model')) {
      const name = shown(X.attr(m, 'name'));
      const sid = String(X.attr(m, 'systemID') || '').trim().toUpperCase();
      if (!name || !/^[0-9A-F]{4}$/.test(sid)) continue;
      if (!byName.has(name)) byName.set(name, new Set());
      byName.get(name).add(sid);
    }
  }
  return [...byName].map(([name, ids]) => { const s = [...ids].sort(); return { maker: 'dell', id: 'dell:' + s.join('+'), names: [name], systemIDs: s }; });
}

// CatalogIndexPC.xml (UTF-16LE) -> one candidate per model name, with its per-model CABs.
// Dell lists some models once per system ID (Latitude 7440: 0C0B, 0C0C, 0C0D), each with
// its own CAB; those are one candidate whose `cabs` are tried in order.
function dellCatalogIndex(input) {
  const root = asRoot(input);
  if (X.localName(root.name) !== 'ManifestIndex') throw cErr('dell-catalogue', "Dell's model list wasn't in the expected form.");
  const byName = new Map(); const seen = new Set();
  for (const g of X.children(root, 'GroupManifest')) {
    const mi = X.find(g, 'ManifestInformation');
    if (!mi) continue;
    const rel = String(X.attr(mi, 'path') || '').trim();
    const sha256 = sha256Of(mi);
    const size = intOf(X.attr(mi, 'size'));
    if (!DELL_CAB_PATH.test(rel) || !sha256) continue;
    for (const b of X.findAll(g, 'SupportedSystems/Brand')) {
      const brand = shown(X.textOf(X.find(b, 'Display')));
      for (const m of X.children(b, 'Model')) {
        const sid = String(X.attr(m, 'systemID') || '').trim().toUpperCase();
        const model = shown(X.textOf(X.find(m, 'Display')));
        if (!/^[0-9A-F]{4}$/.test(sid) || !model || seen.has(sid)) continue;
        seen.add(sid);
        const names = [model];
        if (brand && !lc(model).startsWith(lc(brand) + ' ')) names.push(brand + ' ' + model);
        const key = lc(names.join('|'));
        if (!byName.has(key)) byName.set(key, { maker: 'dell', id: '', names, systemIDs: [], cabs: [] });
        const c = byName.get(key);
        c.systemIDs.push(sid);
        c.cabs.push({ systemID: sid, url: DELL_BASE + rel, sha256, size: size > 0 ? size : 0 });
      }
    }
  }
  return [...byName.values()].map((c) => Object.assign(c, { id: 'dell:' + c.systemIDs.slice().sort().join('+') }));
}

const DELL_W11 = ['W21H4', 'W21P4'];
const DELL_W10 = ['W10H4', 'W10P4'];

// A per-model catalogue -> its storage driver (newest), or null when it lists none.
function dellModelDriver(input) {
  const root = asRoot(input);
  const all = [];
  for (const sc of X.children(root, 'SoftwareComponent')) {
    if (X.attr(X.find(sc, 'ComponentType'), 'value') !== 'DRVR') continue;
    const cat = String(X.attr(X.find(sc, 'Category'), 'value') || '');
    if (cat !== 'SG' && cat !== 'SA') continue;                       // never ST (SSD firmware)
    const title = X.textOf(X.find(sc, 'Name/Display'));
    if (!/Rapid Storage|RST|VMD|RAID|Storage Controller/i.test(title)) continue;
    const rel = String(X.attr(sc, 'path') || '').trim();
    if (!DELL_EXE_PATH.test(rel)) continue;
    const sha256 = sha256Of(sc);
    const size = intOf(X.attr(sc, 'size'));
    if (!sha256 || !(size > 0)) continue;
    const os = X.findAll(sc, 'SupportedOperatingSystems/OperatingSystem').map((o) => String(X.attr(o, 'osCode') || ''));
    const ids = [];
    for (const dev of X.findAll(sc, 'SupportedDCHDevices/Device')) {
      if (X.attr(dev, 'infType') !== 'base') continue;
      for (const pci of X.children(dev, 'PCIInfo')) {
        const v = String(X.attr(pci, 'vendorID') || '').toUpperCase(); const d = String(X.attr(pci, 'deviceID') || '').toUpperCase();
        if (/^[0-9A-F]{4}$/.test(v) && /^[0-9A-F]{4}$/.test(d)) { const id = 'PCI\\VEN_' + v + '&DEV_' + d; if (!ids.includes(id)) ids.push(id); }
      }
    }
    all.push({
      maker: 'dell', title: shown(title), version: D.ascii(X.attr(sc, 'vendorVersion'), 30), url: DELL_BASE + rel, sha256, size, ids,
      releaseId: D.ascii(X.attr(sc, 'releaseID'), 20), w11: os.some((c) => DELL_W11.includes(c)), w10: os.some((c) => DELL_W10.includes(c)),
    });
  }
  let set = all.filter((x) => x.w11);
  if (!set.length) set = all.filter((x) => x.w10);
  if (!set.length) return null;
  set.sort((a, b) => D.cmpVer(b.version, a.version));
  const { w11, w10, ...best } = set[0];
  return Object.assign(best, { os: w11 ? 'win11' : 'win10' });
}

// ---------------------------------------------------------------------------
// HP

// HP_WinPE_DriverPack.html -> [{ version, sp, date }] for the WinPE 10/11 packs.
function hpWinPEIndex(html) {
  const text = String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ');
  const out = [];
  const re = /WinPE\s*10\/11\s+(\d+\.\d+)\s+sp(\d{5,6})\s+(\d\d\/\d\d\/\d{4})/g;
  let m;
  while ((m = re.exec(text))) out.push({ version: m[1], sp: parseInt(m[2], 10), date: m[3] });
  return out;
}

// The pack to fetch: the highest listed, but never older than the pin.
function hpPickPack(html) {
  const list = hpWinPEIndex(html);
  list.sort((a, b) => D.cmpVer(b.version, a.version) || b.sp - a.sp);
  const best = list[0];
  if (!best || D.cmpVer(best.version, HP_PIN.version) < 0 || best.sp < HP_PIN.sp) return { version: HP_PIN.version, sp: HP_PIN.sp, pinned: true };
  return { version: best.version, sp: best.sp, pinned: false };
}

function hpSoftpaqUrl(n, ext) {
  const sp = Number(n);
  const e = ext || 'exe';
  if (!Number.isSafeInteger(sp) || sp < 1 || sp > 999999 || !/^(exe|cva|html)$/.test(e)) throw cErr('hp-cva', 'Not a SoftPaq number.');
  const lo = Math.floor((sp - 1) / 500) * 500 + 1;
  return 'https://ftp.hp.com/pub/softpaq/sp' + lo + '-' + (lo + 499) + '/sp' + sp + '.' + e;
}

// A .cva file (INI). opts: { sp: expected number, winpe: true to require "WinPE" in the title }.
function parseCva(text, opts) {
  const o = opts || {};
  const sec = Object.create(null);
  let cur = '';
  for (const raw of String(text || '').split(/\r\n|\n|\r/)) {
    const line = raw.trim();
    const m = /^\[([^\]]+)\]$/.exec(line);
    if (m) { cur = lc(m[1].trim()); if (!sec[cur]) sec[cur] = Object.create(null); continue; }
    const eq = line.indexOf('=');
    if (!cur || eq <= 0) continue;
    const k = lc(line.slice(0, eq).trim());
    if (!(k in sec[cur])) sec[cur][k] = line.slice(eq + 1).trim();
  }
  const g = (s, k) => (sec[s] && sec[s][k]) || '';
  const m = /^SP(\d{5,6})$/i.exec(g('softpaq', 'softpaqnumber'));
  if (!m) throw cErr('hp-cva', "HP's checksum file has no SoftPaq number.");
  const sp = parseInt(m[1], 10);
  if (o.sp !== undefined && sp !== Number(o.sp)) throw cErr('hp-cva', "HP's checksum file is for a different SoftPaq.");
  const sha = g('softpaq', 'softpaqsha256');
  if (!HEX64.test(sha)) throw cErr('hp-cva', "HP's checksum file has no SHA-256.");
  const title = g('software title', 'us');
  if (o.winpe && !/WinPE/i.test(title)) throw cErr('hp-cva', "HP's checksum file isn't for a WinPE pack.");
  return { sp, sha256: sha.toLowerCase(), title: shown(title), version: D.ascii(g('general', 'version'), 20) };
}

const relKey = (r) => { const m = /^(\d\d)H([12])$/i.exec(r); return m ? parseInt(m[1], 10) * 10 + parseInt(m[2], 10) : -1; };

// platformList.xml -> one candidate per product name, with every SystemID it appears under
// and each one's newest Windows 11 release.
function hpPlatforms(input) {
  const root = asRoot(input);
  const byName = new Map();
  for (const p of X.children(root, 'Platform')) {
    const sid = lc(X.textOf(X.find(p, 'SystemID')));
    if (!/^[0-9a-f]{4}$/.test(sid)) continue;
    const rels = X.children(p, 'OS')
      .filter((o) => lc(X.textOf(X.find(o, 'IsWindows11'))) === 'true' && X.textOf(X.find(o, 'OSArchitecture')) === '64')
      .map((o) => X.textOf(X.find(o, 'OSReleaseIdFilename'))).filter((r) => relKey(r) > 0);
    rels.sort((a, b) => relKey(b) - relKey(a));
    for (const n of X.children(p, 'ProductName')) {
      const name = shown(X.textOf(n));
      if (!name) continue;
      if (!byName.has(name)) byName.set(name, new Map());
      const m = byName.get(name);
      if (!m.has(sid)) m.set(sid, rels[0] || null);
    }
  }
  return [...byName].map(([name, m]) => {
    const systems = [...m].map(([id, release]) => ({ id, release })).sort((a, b) => (a.id < b.id ? -1 : 1));
    return { maker: 'hp', id: 'hp:' + systems.map((s) => s.id).join('+'), names: [name], systems };
  });
}

function hpRefUrl(sysId, release) {
  const s = lc(sysId); const r = lc(release);
  if (!/^[0-9a-f]{4}$/.test(s) || !/^\d\dh[12]$/.test(r)) throw cErr('hp-ref', 'Not an HP system ID or release.');
  return 'https://hpia.hpcloud.hp.com/ref/' + s + '/' + s + '_64_11.0.' + r + '.cab';
}

// HP gives URLs without a scheme ("ftp.hp.com/pub/..."): https is added, the host checked.
function hpUrl(u) {
  const t = String(u || '').trim();
  if (!t) return '';
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : 'https://' + t;
  return D.isHttpsAllowed(full) ? full : '';
}

// A per-model ref file -> its storage driver (RST/RAID/VMD; card readers left out), or null.
function hpRefStorage(input) {
  const root = asRoot(input);
  const sol = X.children(root, 'Solutions')[0];
  const found = [];
  for (const u of X.children(sol, 'UpdateInfo')) {
    if (X.textOf(X.find(u, 'Category')) !== 'Driver - Storage') continue;
    const title = X.textOf(X.find(u, 'Name'));
    if (!/Rapid Storage|RAID|VMD/i.test(title)) continue;
    const m = /^sp(\d{5,6})$/i.exec(X.textOf(X.find(u, 'Id')));
    const url = hpUrl(X.textOf(X.find(u, 'Url')));
    const sha = X.textOf(X.find(u, 'SHA256'));
    const size = intOf(X.textOf(X.find(u, 'Size')));
    if (!m || !url || !/\.exe$/i.test(url) || !HEX64.test(sha) || !(size > 0)) continue;
    found.push({ maker: 'hp', title: shown(title), version: D.ascii(X.textOf(X.find(u, 'Version')), 30), sp: parseInt(m[1], 10), url, cvaUrl: hpUrl(X.textOf(X.find(u, 'CvaUrl'))), sha256: sha.toLowerCase(), size, ids: [] });
  }
  if (!found.length) return null;
  found.sort((a, b) => D.cmpVer(b.version, a.version) || b.sp - a.sp);
  return found[0];
}

// ---------------------------------------------------------------------------
// Lenovo

// catalogv2.xml -> one candidate per model (name without "Type ..."), with machine types.
function lenovoModels(input) {
  const root = asRoot(input);
  if (X.localName(root.name) !== 'ModelList') throw cErr('lenovo-catalogue', "Lenovo's model list wasn't in the expected form.");
  const out = [];
  for (const m of X.children(root, 'Model')) {
    const full = shown(X.attr(m, 'name'));
    const name = full.replace(/\s+Type\s+.*$/i, '').trim();
    const types = X.findAll(m, 'Types/Type').map((t) => X.textOf(t).toUpperCase()).filter((t) => /^[0-9A-Z]{4}$/.test(t));
    if (!name || !types.length) continue;
    const uniq = [...new Set(types)].sort();
    out.push({ maker: 'lenovo', id: 'lenovo:' + uniq.join('+'), names: [name], types: uniq, arch: D.ascii(X.attr(m, 'arch'), 10) });
  }
  return out;
}

const lenovoByType = (models, mt) => (models || []).find((m) => m.types.includes(String(mt || '').toUpperCase())) || null;

function lenovoMtUrl(mt, win) {
  const t = String(mt || '').toUpperCase();
  if (!/^[0-9A-Z]{4}$/.test(t)) throw cErr('lenovo-mt', 'Not a Lenovo machine type.');
  return 'https://download.lenovo.com/catalog/' + t + '_Win' + (win === 10 || win === '10' ? '10' : '11') + '.xml';
}

// <MT>_Win11.xml (unsigned) -> descriptors worth fetching: category Storage or chipset,
// at most 15 (Storage first). Each descriptor's own signature is checked later.
function lenovoMtPackages(input) {
  const root = asRoot(input);
  const out = [];
  for (const p of X.children(root, 'package')) {
    const cat = X.textOf(X.find(p, 'category'));
    if (cat !== 'Storage' && !/chipset/i.test(cat)) continue;
    const loc = X.textOf(X.find(p, 'location'));
    if (!D.isHttpsAllowed(loc) || !/\.xml$/i.test(loc)) continue;
    const sum = X.children(p, 'checksum').find((c) => lc(X.attr(c, 'type')) === 'sha256');
    const sha = X.textOf(sum);
    if (!HEX64.test(sha)) continue;
    out.push({ url: loc, category: cat === 'Storage' ? 'Storage' : 'chipset', sha256: sha.toLowerCase() });
  }
  out.sort((a, b) => (a.category === b.category ? 0 : a.category === 'Storage' ? -1 : 1));
  return out.slice(0, 15);
}

// A package descriptor -> the storage driver it describes, or null.
function lenovoDescriptor(input) {
  const root = asRoot(input);
  if (X.localName(root.name) !== 'Package') return null;
  const t = X.find(root, 'Title');
  const desc = X.children(t, 'Desc').find((d) => X.attr(d, 'id') === 'EN') || X.children(t, 'Desc')[0];
  const title = X.textOf(desc);
  if (!/Rapid Storage|IRST|\bRST\b|VMD|RAID/i.test(title) || /firmware|utility/i.test(title)) return null;
  const ids = [];
  for (const n of X.descendants(root, '_PnPID')) {
    const m = /^PCI\\VEN_(8086|1022)&DEV_([0-9A-F]{4})/i.exec(X.textOf(n));
    if (m) { const id = 'PCI\\VEN_' + m[1] + '&DEV_' + m[2].toUpperCase(); if (!ids.includes(id)) ids.push(id); }
  }
  if (!ids.length) return null;
  const f = X.find(root, 'Files/Installer/File');
  const crc = X.textOf(X.find(f, 'CRC'));
  const size = intOf(X.textOf(X.find(f, 'Size')));
  return { maker: 'lenovo', title: shown(title), version: D.ascii(X.attr(root, 'version'), 30), ids, file: shown(X.textOf(X.find(f, 'Name'))), sha256: HEX64.test(crc) ? crc.toLowerCase() : '', size: size > 0 ? size : 0 };
}

const pickNewest = (list) => (list || []).filter(Boolean).sort((a, b) => D.cmpVer(b.version, a.version))[0] || null;

module.exports = {
  HP_PIN, DELL_BASE,
  sha256Of, dellWinPE, dellPackModels, dellCatalogIndex, dellModelDriver,
  hpWinPEIndex, hpPickPack, hpSoftpaqUrl, parseCva, hpPlatforms, hpRefUrl, hpUrl, hpRefStorage,
  lenovoModels, lenovoByType, lenovoMtUrl, lenovoMtPackages, lenovoDescriptor, pickNewest,
};
