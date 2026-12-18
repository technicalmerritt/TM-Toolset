'use strict';
// Boot drive: other boot tools (memory test, disk cloning, rescue systems) kept beside
// the Windows installers so they go on every stick and show in Ventoy's boot menu.
//
// TM Toolset never downloads these itself. Each card opens the maker's own download
// page in the browser; the technician downloads the ISO and it is filed from there.
// Nothing here is checked against a publisher's checksum: the file's SHA-256 is
// recorded when it is added and compared again whenever it is copied to a stick.

const fsp = require('node:fs/promises');
const path = require('node:path');

// `match` recognises the maker's own file names. `zip` means the download is a zip
// with the ISO inside. `windows` is a Windows installer: filed by the Windows list.
// `tip` is the one line shown under the boot menu when the entry is highlighted:
// plain ASCII, 70 characters at most.
const CATALOGUE = [
  { id: 'memtest', group: 'Test the hardware', name: 'Memtest86+', url: 'https://www.memtest.org/', match: /^mt86plus|^memtest86/i, zip: true,
    tip: 'Memory test. Leave it overnight; any error means faulty RAM.',
    blurb: 'Memory test. Run it overnight on a PC with random crashes or blue screens.', how: 'Download the "Linux ISO (64 bits)" zip. TM Toolset takes the ISO out of it.' },
  { id: 'hirens', group: 'Test the hardware', name: "Hiren's BootCD PE", url: 'https://www.hirensbootcd.org/download/', match: /^hbcd_pe/i,
    tip: 'Windows desktop with repair, password and disk tools.',
    blurb: 'A Windows desktop that runs from the stick, with repair, password and disk tools. For a PC that will not start.' },
  { id: 'rescuezilla', group: 'Copy and rescue disks', name: 'Rescuezilla', url: 'https://rescuezilla.com/download', match: /^rescuezilla/i,
    tip: 'Clone or image a whole drive. Check which drive is which first.',
    blurb: 'Clone or image a whole drive with a point-and-click screen. Good for moving a customer to a new SSD.' },
  { id: 'clonezilla', group: 'Copy and rescue disks', name: 'Clonezilla', url: 'https://clonezilla.org/downloads.php', match: /^clonezilla/i,
    tip: 'Drive cloning and imaging with text menus.',
    blurb: 'Drive cloning and imaging with text menus. Faster and more thorough than Rescuezilla, less friendly.', how: 'Choose the stable release, amd64, file type iso.' },
  { id: 'gparted', group: 'Copy and rescue disks', name: 'GParted Live', url: 'https://gparted.org/download.php', match: /^gparted/i,
    tip: 'Resize, move and repair partitions.',
    blurb: 'Resize, move and repair partitions.' },
  { id: 'systemrescue', group: 'Copy and rescue disks', name: 'SystemRescue', url: 'https://www.system-rescue.org/Download/', match: /^systemrescue/i,
    tip: 'Get files off failing drives. Opens no disk unless you ask.',
    blurb: "Linux rescue system for getting files off failing drives, with ddrescue, TestDisk and PhotoRec. It doesn't open any disk unless you ask, so it is safe on a damaged drive.",
    how: 'Download the amd64 ISO. On PCs with Secure Boot on, Ventoy asks you to enrol its key the first time it starts a Linux tool.' },
  { id: 'shredos', group: 'Copy and rescue disks', name: 'ShredOS', url: 'https://github.com/PartialVolume/shredos.x86_64/releases', match: /^shredos/i, danger: 'Erases data: handle with care.',
    tip: 'ERASES DRIVES. Only for PCs being sold on or recycled.',
    blurb: 'Securely wipes every drive in a PC before it is sold on or recycled.', how: 'Download the x86-64 file that ends in .iso.' },
  { id: 'mint', group: 'Other systems', name: 'Linux Mint', url: 'https://linuxmint.com/download.php', match: /^linuxmint/i,
    tip: 'Linux desktop that runs from the stick. Good for copying files off.',
    blurb: 'A full desktop that runs from the stick. Handy for getting files off a PC whose Windows will not start.' },
  { id: 'win10', group: 'Other systems', name: 'Windows 10', url: 'https://www.microsoft.com/en-gb/software-download/windows10', windows: true,
    tip: 'Installs Windows 10. Nothing is erased until you choose a drive.',
    blurb: 'For older PCs that cannot run Windows 11.', how: "On a Windows PC, Microsoft's page offers its Media Creation Tool: run it and choose ISO file. Then press Add a Windows ISO at the top of this tab." },
];

const toolsDir = (bootDir) => path.join(bootDir, 'Tools');
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._()+ -]{0,120}\.iso$/i;
const MIN_BYTES = 1048576;   // nothing bootable is smaller than this

// Which catalogue entry a file name belongs to, or null.
function identify(name) {
  const n = path.basename(String(name || ''));
  const hit = CATALOGUE.find((c) => c.match && c.match.test(n));
  return hit ? hit.id : null;
}

// A name that is safe to keep on a stick, or null if none can be made from it.
function safeName(name) {
  let n = path.basename(String(name || '')).replace(/[^A-Za-z0-9._()+ -]/g, '-').replace(/^[^A-Za-z0-9]+/, '').replace(/\s+/g, ' ');
  if (!/\.iso$/i.test(n)) return null;
  if (n.length > 120) n = n.slice(0, 116).replace(/[. -]+$/, '') + '.iso';
  return SAFE_FILE.test(n) ? n : null;
}

// The version in a maker's file name, for the boot menu: "2.6.2", "1.8.1-6".
function versionOf(name) {
  const m = /(\d+(?:\.\d+){1,3}(?:-\d+)?)/.exec(String(name || '').replace(/x86[-_]64|amd64|64bit|i[56]86/gi, ''));
  return m ? m[1] : '';
}

// The tool ISOs actually in the folder, joined to what the manifest remembers. A file
// whose size has changed since it was added has no checksum to compare against.
async function listTools(bootDir, manifest) {
  const recs = manifest && manifest.tools && typeof manifest.tools === 'object' && !Array.isArray(manifest.tools) ? manifest.tools : {};
  let names = [];
  try { names = (await fsp.readdir(toolsDir(bootDir))).filter((n) => SAFE_FILE.test(n)); } catch { names = []; }
  const out = [];
  for (const name of names.sort()) {
    let st; try { st = await fsp.lstat(path.join(toolsDir(bootDir), name)); } catch { continue; }
    if (!st.isFile()) continue;
    const rec = recs[name] && typeof recs[name] === 'object' ? recs[name] : null;
    const good = !!(rec && rec.size === st.size && /^[0-9a-f]{64}$/i.test(String(rec.sha256 || '')));
    // The tool it was filed as (from the zip's name, say) wins over a guess from the file name.
    const id = rec && typeof rec.id === 'string' && byId(rec.id) ? rec.id : identify(name);
    out.push({ file: name, size: st.size, id, sha256: good ? rec.sha256 : null, from: rec && typeof rec.from === 'string' ? rec.from : '', added: good && typeof rec.added === 'string' ? rec.added : st.mtime.toISOString() });
  }
  return out;
}

// Part files left behind by a copy that was cut short. Only while no copy is running.
async function cleanParts(bootDir) {
  let names = [];
  try { names = await fsp.readdir(toolsDir(bootDir)); } catch { return; }
  for (const name of names) {
    if (/\.iso\.tmcopy$/i.test(name)) await fsp.rm(path.join(toolsDir(bootDir), name), { force: true }).catch(() => {});
  }
}

// Finished downloads of a known tool waiting in the Downloads folder (an .iso, or the
// zip a tool is published as), not already in the library by name and size.
async function findDownloads(downloadsDir, have) {
  const out = [];
  let names = [];
  try { names = await fsp.readdir(downloadsDir); } catch { return out; }
  const lower = new Set(names.map((n) => n.toLowerCase()));
  for (const n of names) {
    const zip = /\.iso\.zip$/i.test(n);
    if (!zip && !/\.iso$/i.test(n)) continue;
    const id = identify(n);
    if (!id) continue;
    if (lower.has(n.toLowerCase() + '.part') || lower.has(n.toLowerCase() + '.crdownload')) continue;
    let st; try { st = await fsp.lstat(path.join(downloadsDir, n)); } catch { continue; }
    if (!st.isFile() || st.size < (zip ? 100000 : MIN_BYTES)) continue;
    const inner = zip ? n.replace(/\.zip$/i, '') : n;
    if ((have || []).some((h) => (h.from && h.from.toLowerCase() === n.toLowerCase()) || (h.file.toLowerCase() === (safeName(inner) || '').toLowerCase() && (zip || h.size === st.size)))) continue;
    out.push({ path: path.join(downloadsDir, n), name: n, size: st.size, id, zip, modified: st.mtime.toISOString() });
  }
  out.sort((a, b) => (a.modified < b.modified ? 1 : -1));
  return out.slice(0, 8);
}

// What the page is given: the catalogue without its patterns.
const publicCatalogue = () => CATALOGUE.map((c) => ({ id: c.id, group: c.group, name: c.name, url: c.url, blurb: c.blurb, how: c.how || '', danger: c.danger || '', zip: !!c.zip, windows: !!c.windows }));
const byId = (id) => CATALOGUE.find((c) => c.id === id) || null;

module.exports = { CATALOGUE, SAFE_FILE, MIN_BYTES, toolsDir, identify, safeName, versionOf, listTools, cleanParts, findDownloads, publicCatalogue, byId };
