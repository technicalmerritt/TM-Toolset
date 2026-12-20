'use strict';

// Install the Syncro RMM agent on THIS PC for a chosen customer.
//
// Syncro's account-wide installer (Admin → RMM Settings → Migration Tools →
// Agent Installer) is run with
//   --customerid <id> --folderid <folder> --console
// The customer id comes from the active ticket and the folder is that
// customer's top-level policy folder, read from Syncro (syncro.agentFolder).
//
// The folder is not optional. The "account-wide" link is not neutral: its
// token decodes to "<customer>-<time>-<n>-<folder>", the customer and policy
// folder Syncro uses when nothing else is said (run with no arguments it
// enrols that customer). Given only --customerid, the installer keeps that
// other customer's folder, which is how installs failed (exit code 7) or
// landed on the link's default customer. So every run names both.
//
// FAIL-SAFES. Enrolling a PC to the wrong customer is a data-protection
// problem, so nothing here ever ASSUMES the customer. It checks, and stops
// whenever a check is not passed:
//   1. before download: the link must be the account-wide one (a per-customer
//      link bakes in its own customer and ignores --customerid). Every redirect
//      and the downloaded file's name are checked for a different customer.
//   2. while running: if Syncro's installer says it is "for" anyone other than
//      the ticket's customer (or the name cannot be read), it is killed.
//   3. after: main.js asks Syncro which customer the PC was actually filed
//      under, comparing against a snapshot taken BEFORE the install so an
//      older asset can never "confirm" it (pickAsset below).
// The installer file is never named after a customer: it is the account
// installer, so a customer name on it would be a claim we had not checked.

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { spawn, execFile } = require('node:child_process');

// Only ever download an installer from Syncro's own hosts.
const ALLOWED_HOSTS = /(^|\.)(syncromsp\.com|syncrosecure\.com|kabutoservices\.com)$/i;

// The Authenticode publisher the Syncro agent installer must be signed by.
// Syncro signs its agent as "Servably, Inc." (confirmed in the field);
// RepairTech/Syncro/Kaseya kept for older/other builds. The Serv(er)?ably
// pattern tolerates either spelling. If a real install is ever refused for an
// unexpected-but-correct publisher, add it here.
const TRUSTED_SIGNER = /(Serv(?:er)?ably|RepairTech|Syncro|Kaseya)/i;

const ACCOUNT_LINK_HELP = 'Syncro → Admin → RMM Settings → Migration Tools → Agent Installer (the $InstallerUrl line)';

function sys32(file) { return path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', file); }
function psPath() { return sys32(path.join('WindowsPowerShell', 'v1.0', 'powershell.exe')); }

// --- Which customer, if any, a link or file name is built for ---------------

// Base64 (standard or URL-safe) → text, or '' if it is not base64.
function b64text(s) {
  const t = String(s || '');
  if (t.length < 8 || !/^[A-Za-z0-9+/_=-]+$/.test(t)) return '';
  let b = t.replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  try { return Buffer.from(b, 'base64').toString('latin1'); } catch { return ''; }
}

// Per-customer Syncro installer tokens decode to "v1-<customerId>-<ts>-<accountId>-<folderId>".
// (The account-wide link is also under /dl/rs/, but its token has no "v1-<n>-" prefix.)
const CUSTOMER_TOKEN = /\bv\d+-(\d+)-(\d+)(?:-(\d+))?(?:-(\d+))?/i;
// Syncro names per-customer downloads "SyncroSetup-<name>-v1-<id>.exe".
const CUSTOMER_FILE = /^SyncroSetup-(.+)-v\d+-(\d+)\.(?:exe|msi)$/i;

function safeDecode(s) { try { return decodeURIComponent(s); } catch { return String(s || ''); } }

// Look at EVERY path segment and query value of a URL for a customer token or
// a customer-named file. Returns { customerId, name, source } or null.
const CUSTOMER_FILE_ANY = /SyncroSetup-([^/\\"';&?]+?)-v\d+-(\d+)\.(?:exe|msi)/i;
function linkCustomer(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  const parts = u.pathname.split('/').filter(Boolean).map(safeDecode);
  for (const [, v] of u.searchParams) parts.push(safeDecode(v));
  for (const p of parts) {
    const f = CUSTOMER_FILE.exec(p) || CUSTOMER_FILE_ANY.exec(p);
    if (f) return { customerId: f[2], name: f[1].replace(/[_-]+/g, ' ').trim(), source: 'file name' };
    if (/^v\d+-\d+-\d+/i.test(p)) { const plain = CUSTOMER_TOKEN.exec(p); return { customerId: plain[1], name: '', source: 'link' }; }
    // Decode every base64-looking run in the part (a token may have ".exe" or
    // other text attached), at each of the 4 possible alignments.
    for (const run of p.split(/[^A-Za-z0-9+/_=-]+/)) {
      for (let off = 0; off < 4 && off < run.length; off++) {
        const dec = b64text(run.slice(off));
        const m = dec && CUSTOMER_TOKEN.exec(dec);
        if (m) return { customerId: m[1], name: '', source: 'link' };
      }
    }
  }
  return null;
}

// The account-wide link's DEFAULT customer and policy folder. Its token has no
// "v1-" prefix: "<customerId>-<unix time>-<n>-<folderId>". This is who Syncro
// enrols when the installer is given no customer, so it is reported (never
// trusted) to explain a wrong-customer install. Returns
// { customerId, folderId } or null.
const DEFAULT_TOKEN = /^(\d{1,12})-(\d{9,11})-(\d{1,12})-(\d{1,12})$/;
function linkDefaultCustomer(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  for (const p of u.pathname.split('/').filter(Boolean).map(safeDecode)) {
    const dec = b64text(p.replace(/\.(?:exe|msi)$/i, '')).trim();
    const m = dec && DEFAULT_TOKEN.exec(dec);
    if (m) return { customerId: m[1], folderId: m[4] };
  }
  return null;
}

// Kept for older callers/tests: the classic decode of a /dl/rs/<token> link.
function decodeInstaller(url) {
  const c = linkCustomer(url);
  if (!c) return null;
  let raw = '';
  try { raw = b64text(new URL(String(url)).pathname.split('/').filter(Boolean).pop()); } catch { /* ignore */ }
  const m = CUSTOMER_TOKEN.exec(raw) || [];
  return { customerId: c.customerId, generatedAt: m[2] || '', accountId: m[3] || '', folderId: m[4] || '', raw };
}

// Accepts either the bare link or the whole script line copied from Syncro.
// Returns { ok, url, customerId } (customerId set ⇒ a PER-CUSTOMER link).
function parseInstallerLink(input) {
  const text = String(input || '').trim();
  if (!text) return { ok: false, message: 'Paste the account-wide installer link from ' + ACCOUNT_LINK_HELP + '.' };
  const m = /https:\/\/[^\s"'<>)`]+/i.exec(text);
  if (!m) return { ok: false, message: 'No https:// link was found in what you pasted. Copy the link from ' + ACCOUNT_LINK_HELP + '.' };
  let u;
  try { u = new URL(m[0]); } catch { return { ok: false, message: 'That link is not a valid web address. Copy it again from ' + ACCOUNT_LINK_HELP + '.' }; }
  if (u.protocol !== 'https:' || !ALLOWED_HOSTS.test(u.hostname)) {
    return { ok: false, message: 'That link is not on a Syncro address (' + u.hostname + '). Paste the account-wide link from ' + ACCOUNT_LINK_HELP + '.' };
  }
  const c = linkCustomer(u.href);
  return { ok: true, url: u.href, customerId: c ? c.customerId : null };
}

// If a download (any redirect hop, the Content-Disposition file name, or the
// final URL's file name) is built for a customer, return { id, name, source }.
function bakedCustomer({ contentDisposition, finalUrl, hops }) {
  const cd = String(contentDisposition || '');
  const star = /filename\*\s*=\s*(?:UTF-8'[^']*')?([^;]+)/i.exec(cd);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
  const fn = safeDecode(((star && star[1]) || (plain && plain[1]) || '').trim().replace(/^"|"$/g, ''));
  const f = CUSTOMER_FILE.exec(fn);
  if (f) return { id: f[2], name: f[1].replace(/[_-]+/g, ' ').trim(), source: 'file name' };
  for (const u of [...(hops || []), finalUrl].filter(Boolean)) {
    const c = linkCustomer(u);
    if (c) return { id: c.customerId, name: c.name, source: c.source };
  }
  return null;
}

function isId(v) { return /^\d{1,12}$/.test(String(v == null ? '' : v)); }

// --- Name checks (used only to STOP an install, never to approve one) -------
const SUFFIXES = new Set(['ltd', 'limited', 'plc', 'llp', 'lp', 'inc', 'co', 'company', 'the', 'and', 'uk', 'mr', 'mrs', 'ms', 'miss', 'dr']);
// Lower-case, strip accents and punctuation. A character the console could not
// decode (U+FFFD) becomes "?", which later matches one or two letters.
const TRANSLIT = { 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'þ': 'th', 'ı': 'i' };
function nameTokens(v) {
  return String(v || '').replace(/\?/g, ' ').replace(/\uFFFD/g, '?').toLowerCase()
    .replace(/[ßæœøłđðþı]/g, (ch) => TRANSLIT[ch]).normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9?]+/g, ' ').trim()
    .split(' ').filter((t) => t && !SUFFIXES.has(t));
}
function tokenEq(a, b) {
  if (a === b) return true;
  if (a.includes('?') || b.includes('?')) {
    const [w, o] = a.includes('?') ? [a, b] : [b, a];
    const re = new RegExp('^' + w.split('?').map((s) => s.replace(/[^a-z0-9]/g, '')).join('.{1,2}') + '$');
    return re.test(o);
  }
  return false;
}
function tokenInitial(a, b) { return (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b)); }
// Strict: the SAME words (any order), company suffixes ignored, single letters
// matching as initials. "Alex Rowan" = "Rowan, Alex"; "A Smith" ≠
// "B Smith"; "Smith" ≠ "Smith Plumbing"; "Alex" ≠ "Alex Rowan".
function namesMatch(a, b) {
  const x = nameTokens(a), y = nameTokens(b);
  if (!x.length || !y.length || x.length !== y.length) return false;
  const used = new Array(y.length).fill(false);
  const take = (t, pred) => { for (let i = 0; i < y.length; i++) if (!used[i] && pred(t, y[i])) { used[i] = true; return true; } return false; };
  const rest = [];
  for (const t of x) if (!take(t, (p, q) => p === q)) rest.push(t);
  for (const t of rest) if (!take(t, (p, q) => tokenEq(p, q) || tokenInitial(p, q))) return false;
  return true;
}
// Matches any of the forms Syncro holds for the customer (business name, full
// name, "business - name" …).
function nameMatchesAny(reported, names) {
  return (Array.isArray(names) ? names : [names]).some((n) => namesMatch(reported, n));
}
// What a Syncro installer line says about its customer:
//   null                 — the line names no customer;
//   { name }             — "Downloading the installer for Alex Rowan...";
//   { name: '' }         — it mentions "installer for" but no name can be read
//                          (treated as a failed check, so the install stops).
function installerLineCustomer(line) {
  const s = String(line || '');
  if (!/\binstall(?:er|ing)?\b[^\n]{0,40}?\bfor\b/i.test(s)) return null;
  const m = /\binstaller\s+for\s*[:\-\u2013]?\s*["'\u201c\u2018]?(.+?)["'\u201d\u2019]?\s*(?:\.{2,}|\u2026|[.!]?\s*$)/i.exec(s);
  if (!m) {
    // "Installing for …" style lines are not about the customer unless they say "installer".
    return /\binstaller\s+for\b/i.test(s) ? { name: '' } : null;
  }
  const name = m[1].trim();
  // No letters or digits (e.g. "for ...") means the name could not be read.
  return { name: name && name.length <= 200 && /[\p{L}\p{N}�]/u.test(name) ? name : '' };
}
// Back-compat helper (tests): just the name, or null.
function installerNamedCustomer(line) { const r = installerLineCustomer(line); return r && r.name ? r.name : null; }

// --- Finding THIS PC's asset in Syncro after install ------------------------
const JUNK_SERIAL = /^(to be filled by o\.?e\.?m\.?|to be filled|default string|default|system serial( number)?|base ?board serial( number)?|chassis serial( number)?|serial( number)?|not specified|not applicable|not available|unknown|n\/?a|none|null|undefined|empty|o\.?e\.?m\.?([ _-]?serial)?|0+|0?1234567890?|123456789|987654321|abcdef(g)?|x+|invalid|unspecified|filled by oem|sn|s\/n)$/i;
function meaningfulSerial(v) {
  const s = String(v || '').trim();
  if (s.length < 4 || JUNK_SERIAL.test(s)) return false;
  if (/^(.)\1+$/.test(s)) return false; // "00000000", "FFFFFFFF"
  return true;
}
function eqi(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(); }

// Could this Syncro asset be THIS PC? With a real serial, the serial must
// match; with a junk serial, the PC name must match and the asset's own serial
// must be empty/junk or the same.
function isThisPc(a, serial, hostnames) {
  if (meaningfulSerial(serial)) return eqi(a.serial, serial);
  return nameMatchesPc(a, hostnames) && (!meaningfulSerial(a.serial) || eqi(a.serial, serial));
}
function nameMatchesPc(a, hostnames) { return (hostnames || []).some((h) => h && eqi(a.name, h)); }

// Snapshot of matching assets taken BEFORE the install: { [id]: { customerId, updatedAt } }.
function snapshotAssets(assets, ident) {
  const out = {};
  for (const a of (Array.isArray(assets) ? assets : [])) {
    if (isThisPc(a, ident.serial, ident.hostnames)) out[String(a.id)] = { customerId: String(a.customerId || ''), updatedAt: String(a.updatedAt || '') };
  }
  return out;
}

// Decide from search results AFTER the install, using the BEFORE snapshot.
// Evidence is used one-sidedly so that mistakes can only ever make the result
// LESS green:
//   CONFIRM  only from an asset that did not exist before, is this PC by
//            serial (or by name for junk serials) AND carries this PC's name.
//   MISMATCH from any new asset under another customer, or any pre-existing
//            asset for this PC that moved customer or changed while under
//            another customer.
//   OTHERS   pre-existing, untouched assets for this PC under another customer:
//            they stop a green result (Syncro still has the PC elsewhere).
// Returns { status: 'none' | 'confirmed' | 'mismatch', asset, assets, others }.
function pickAsset({ before, after, serial, hostnames, expectedCustomerId }) {
  const prev = before || {};
  const exp = String(expectedCustomerId);
  const mine = (Array.isArray(after) ? after : []).filter((a) => isThisPc(a, serial, hostnames));
  const fresh = [], wrong = [], others = [];
  for (const a of mine) {
    const p = prev[String(a.id)];
    const cust = String(a.customerId || '');
    if (!p) {
      if (cust !== exp) wrong.push(a);
      else if (nameMatchesPc(a, hostnames)) fresh.push(a);
      continue;
    }
    const changed = p.updatedAt !== String(a.updatedAt || '') || p.customerId !== cust;
    if (p.customerId !== cust && cust !== exp) wrong.push(a);
    else if (changed && cust !== exp) wrong.push(a);
    else if (cust !== exp) others.push(a);
  }
  if (wrong.length) return { status: 'mismatch', asset: wrong[0], assets: wrong, others };
  if (!fresh.length) return { status: 'none', assets: [], others };
  const newest = fresh.slice().sort((x, y) => (Date.parse(y.updatedAt) || 0) - (Date.parse(x.updatedAt) || 0))[0];
  return { status: 'confirmed', asset: newest, assets: fresh, others };
}

// This PC's BIOS serial and names (NetBIOS + DNS host name), to find its asset.
function thisPcIdentity() {
  return new Promise((resolve) => {
    const hostnames = [...new Set([process.env.COMPUTERNAME, os.hostname()].map((h) => String(h || '').trim()).filter(Boolean))];
    if (process.platform !== 'win32') return resolve({ serial: '', hostnames });
    execFile(psPath(), ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance -ClassName Win32_BIOS).SerialNumber'], { windowsHide: true, timeout: 30000 }, (err, stdout) => {
      const serial = err ? '' : String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
      resolve({ serial, hostnames });
    });
  });
}

// --- Local agent presence ---------------------------------------------------
function agentPaths() {
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean);
  const out = [];
  for (const p of pf) { out.push(path.join(p, 'RepairTech', 'Syncro', 'Syncro.Service.exe')); out.push(path.join(p, 'RepairTech', 'Syncro', 'Syncro.App.Runner.exe')); }
  // The current agent installs as the Overmind service under ProgramData.
  const pd = process.env.ProgramData || 'C:\\ProgramData';
  out.push(path.join(pd, 'Syncro', 'bin', 'Syncro.Overmind.Service.exe'));
  out.push(path.join(pd, 'Syncro', 'bin', 'Syncro.Service.exe'));
  return out;
}
// Files only. Leftovers from an earlier failed or removed install count too, so
// this is NOT proof that an agent is on this PC: decisions use agentState().
// Kept for older callers.
function isInstalled() {
  for (const p of agentPaths()) { try { if (fs.existsSync(p)) return true; } catch { /* ignore */ } }
  return false;
}

// Is a Syncro agent really on this PC, and running? Asks Windows for its
// services (read-only). Service names, as Syncro's own removal scripts use
// them: "Syncro", "SyncroLive" and "SyncroOvermind" ("Kabuto…" on very old
// agents). Their programs are Syncro.Service.exe and Syncro.Overmind.Service.exe
// under ProgramData\Syncro\bin, or Syncro.Service.exe / Syncro.App.Runner.exe
// under Program Files\RepairTech\Syncro on older agents.
// The PowerShell side only narrows the list loosely; the decision is made here.
const SERVICE_QUERY = [
  "$ErrorActionPreference = 'Stop'",
  "$all = @(Get-CimInstance -ClassName Win32_Service | Where-Object { ([string]$_.Name + ' ' + [string]$_.DisplayName + ' ' + [string]$_.PathName) -match 'syncro|kabuto|repairtech' })",
  "$list = @($all | ForEach-Object { @{ name = [string]$_.Name; display = [string]$_.DisplayName; path = [string]$_.PathName; state = [string]$_.State } })",
  "ConvertTo-Json -Compress -Depth 3 -InputObject @{ ok = $true; services = $list }",
].join('; ');
const SERVICE_NAME = /^(?:Syncro|Kabuto)(?:Live|Overmind)?$/i;
const SERVICE_EXE = /\\(?:ProgramData\\Syncro\\(?:[^\\"]+\\)*(?:Syncro\.Overmind\.Service|Syncro\.Service)|RepairTech\\Syncro\\(?:[^\\"]+\\)*(?:Syncro\.Service|Syncro\.App\.Runner|Syncro\.Overmind\.Service))\.exe\b/i;
function isSyncroService(s) {
  if (!s) return false;
  return SERVICE_NAME.test(String(s.name || '').trim()) || /syncro/i.test(String(s.display || '')) || SERVICE_EXE.test(String(s.path || ''));
}
// The Live service is Syncro's remote-access helper; on its own it does not
// report the PC to Syncro, so it alone never counts as "running".
function isLiveOnly(s) { return /live/i.test(String(s.name || '')) || /\\LiveAgent\\/i.test(String(s.path || '')); }

// Turn the service query's output into a state:
//   'running'   a Syncro agent service exists and is running;
//   'stopped'   a Syncro service exists but is not running;
//   'leftovers' Syncro's files are here but no Syncro service is;
//   'none'      neither;
//   'unknown'   the query failed or could not be read (never treated as running).
function parseAgentState(stdout, filesPresent) {
  const text = String(stdout || '');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return { state: 'unknown', services: [] };
  let j;
  try { j = JSON.parse(text.slice(a, b + 1)); } catch { return { state: 'unknown', services: [] }; }
  if (!j || j.ok !== true) return { state: 'unknown', services: [] };
  let list = j.services;
  if (list == null) list = [];
  // Windows PowerShell 5.1 can wrap an array as { value: [...], Count: n }.
  if (!Array.isArray(list) && typeof list === 'object' && Array.isArray(list.value)) list = list.value;
  if (!Array.isArray(list)) list = [list];
  const services = list.filter(isSyncroService).map((s) => ({ name: String(s.name || '').slice(0, 80), state: String(s.state || '').slice(0, 40) }));
  const core = list.filter((s) => isSyncroService(s) && !isLiveOnly(s));
  if (core.some((s) => /^running$/i.test(String(s.state || '').trim()))) return { state: 'running', services };
  if (services.length) return { state: 'stopped', services };
  return { state: filesPresent ? 'leftovers' : 'none', services };
}

const AGENT_STATE_MS = 15000;
function agentState(opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const run = o.execFile || execFile;
  const files = () => { try { return o.filesPresent != null ? !!o.filesPresent : isInstalled(); } catch { return false; } };
  if (platform !== 'win32') return Promise.resolve({ state: 'unknown', services: [] });
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(guard); resolve(r); } };
    // execFile's own timeout kills PowerShell; this guard also covers a stub or
    // a process that never calls back.
    const ms = o.timeoutMs || AGENT_STATE_MS;
    const guard = setTimeout(() => finish({ state: 'unknown', services: [] }), ms + 2000);
    try {
      run(psPath(), ['-NoProfile', '-NonInteractive', '-Command', SERVICE_QUERY], { windowsHide: true, timeout: ms }, (err, stdout) => {
        if (err) return finish({ state: 'unknown', services: [] });
        let r;
        try { r = parseAgentState(stdout, files()); } catch { r = { state: 'unknown', services: [] }; }
        finish(r);
      });
    } catch { finish({ state: 'unknown', services: [] }); }
  });
}

// Is there anything to uninstall in Settings > Apps? Reads the machine-wide
// Uninstall keys (64-bit and 32-bit views) for a Syncro, Kabuto or RepairTech
// entry. Read-only: nothing is changed or removed. Entries Windows hides from
// Settings > Apps (SystemComponent = 1, or no uninstall command) do not count.
//   'present'  an entry Settings > Apps shows;
//   'none'     no such entry;
//   'unknown'  the query failed, timed out or could not be read.
const UNINSTALL_QUERY = [
  "$ErrorActionPreference = 'Stop'",
  "$keys = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
  "$all = @(foreach ($k in $keys) { Get-ItemProperty -Path $k -ErrorAction SilentlyContinue })",
  // Every Windows PC has some uninstall entries: none at all means the read
  // failed, which must give 'unknown' (the usual advice), never 'none'.
  "if ($all.Count -eq 0) { throw 'No uninstall entries could be read' }",
  "$list = @($all | Where-Object { ([string]$_.DisplayName + ' ' + [string]$_.Publisher) -match 'syncro|kabuto|repairtech|servably' } | ForEach-Object { @{ name = [string]$_.DisplayName; publisher = [string]$_.Publisher; system = [string]$_.SystemComponent; uninstall = [bool]([string]$_.UninstallString) } })",
  "ConvertTo-Json -Compress -Depth 3 -InputObject @{ ok = $true; entries = $list }",
].join('; ');
const UNINSTALL_NAME = /^(?:Syncro|Kabuto|RepairTech)\b/i;
const UNINSTALL_PUBLISHER = /\b(?:Serv(?:er)?ably|RepairTech|Syncro|Kabuto)\b/i;
function parseUninstallEntries(stdout) {
  const text = String(stdout || '');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return { state: 'unknown' };
  let j;
  try { j = JSON.parse(text.slice(a, b + 1)); } catch { return { state: 'unknown' }; }
  if (!j || j.ok !== true) return { state: 'unknown' };
  let list = j.entries;
  if (list == null) list = [];
  if (!Array.isArray(list) && typeof list === 'object' && Array.isArray(list.value)) list = list.value;
  if (!Array.isArray(list)) list = [list];
  const visible = list.filter((e) => e && (UNINSTALL_NAME.test(String(e.name || '').trim()) || UNINSTALL_PUBLISHER.test(String(e.publisher || '')))
    && String(e.name || '').trim() && String(e.system || '').trim() !== '1' && e.uninstall !== false);
  return { state: visible.length ? 'present' : 'none' };
}
function uninstallEntry(opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const run = o.execFile || execFile;
  if (platform !== 'win32') return Promise.resolve({ state: 'unknown' });
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(guard); resolve(r); } };
    const ms = o.timeoutMs || AGENT_STATE_MS;
    const guard = setTimeout(() => finish({ state: 'unknown' }), ms + 2000);
    try {
      run(psPath(), ['-NoProfile', '-NonInteractive', '-Command', UNINSTALL_QUERY], { windowsHide: true, timeout: ms }, (err, stdout) => {
        if (err) return finish({ state: 'unknown' });
        let r;
        try { r = parseUninstallEntries(stdout); } catch { r = { state: 'unknown' }; }
        finish(r);
      });
    } catch { finish({ state: 'unknown' }); }
  });
}

// --- Download ---------------------------------------------------------------
// Follow redirects ourselves so every hop can be checked (https only, and no
// hop may point at a per-customer installer).
async function fetchChecked(url, signal) {
  const hops = [];
  let u = url;
  for (let i = 0; i < 10; i++) {
    const res = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': 'TM-Toolset' }, signal });
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!loc) return { res, finalUrl: u, hops };
    let next;
    try { next = new URL(loc, u).href; } catch { throw new Error('Syncro redirected the download to an address that is not valid. Check the installer link in Settings.'); }
    if (new URL(next).protocol !== 'https:') throw new Error('Syncro redirected the download to an insecure address, so it was stopped. Check the installer link in Settings.');
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch { /* ignore */ }
    hops.push(next);
    u = next;
  }
  throw new Error('The download was redirected too many times, so it was stopped. Check the installer link in Settings.');
}

// Time limits. The installer is tens of megabytes and may come over a slow
// shop or customer line, so there is no limit on the whole download: a slow
// but steady one is allowed to finish. Instead Syncro must start answering
// within 30 seconds (the same as Syncro writes elsewhere in the app), and
// the download is stopped if nothing arrives for a minute (the same as every
// other download in the app).
const DOWNLOAD_HEADERS_MS = 30000;
const DOWNLOAD_IDLE_MS = 60000;

async function download(url, dest, onProgress, opts) {
  const headersMs = (opts && opts.headersMs) || DOWNLOAD_HEADERS_MS;
  const idleMs = (opts && opts.idleMs) || DOWNLOAD_IDLE_MS;
  const ac = new AbortController();
  let why = null; let timer = null;
  const arm = (ms, reason) => { clearTimeout(timer); timer = setTimeout(() => { why = reason; ac.abort(); }, ms); };
  const span = (ms) => (ms === 60000 ? 'a minute' : Math.round(ms / 1000) + ' seconds');
  const timedOut = () => (why === 'headers'
    ? new Error('Syncro did not start sending the installer within ' + span(headersMs) + ', so the download was stopped. Check the internet connection and try again')
    : new Error('The installer download stopped: nothing arrived from Syncro for ' + span(idleMs) + '. Check the internet connection and try again'));
  try {
    arm(headersMs, 'headers');
    let r;
    try { r = await fetchChecked(url, ac.signal); } catch (e) { if (why) throw timedOut(); throw e; }
    arm(idleMs, 'idle');
    let out;
    try { out = await saveInstaller(r, dest, onProgress, () => arm(idleMs, 'idle')); } catch (e) { if (why) throw timedOut(); throw e; }
    if (why) throw timedOut();
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function saveInstaller({ res, finalUrl, hops }, dest, onProgress, kick) {
  if (!res.ok || !res.body) throw new Error('Syncro refused the download (HTTP ' + res.status + '). Check the installer link in Settings and try again.');
  const meta = { contentDisposition: res.headers.get('content-disposition') || '', finalUrl, hops };
  // Refuse before writing a byte if the download announces another customer.
  const baked = bakedCustomer(meta);
  if (baked) { try { if (res.body.cancel) await res.body.cancel(); } catch { /* ignore */ } return { baked, meta, bytes: 0 }; }
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest);
  let writeErr = null;
  out.on('error', (e) => { writeErr = e; out.emit('drain'); });
  const reader = res.body.getReader();
  let got = 0;
  try {
    for (;;) {
      if (writeErr) break;
      const { done, value } = await reader.read();
      if (done) break;
      kick();
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
      if (onProgress && total) onProgress('Downloading the installer… ' + Math.round((got / total) * 100) + '%');
    }
  } finally {
    if (writeErr) { try { await reader.cancel(); } catch { /* ignore */ } out.destroy(); }
    else await new Promise((r) => { out.once('error', () => r()); out.end(r); });
  }
  if (writeErr) throw new Error('The installer could not be saved to this PC’s temp folder (' + (writeErr.code || writeErr.message) + '). Check the PC has free disk space and that antivirus is not blocking it, then try again');
  if (got < 100 * 1024) throw new Error('The download was only ' + got + ' bytes, which is not an installer. Check the installer link in Settings.');
  const head = Buffer.alloc(2);
  const fd = fs.openSync(dest, 'r'); try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
  if (head.toString('latin1') !== 'MZ') throw new Error('The download is not a Windows program. Paste the Windows installer link from ' + ACCOUNT_LINK_HELP + ', not the MSI or Mac one.');
  return { bytes: got, meta, baked: null };
}

// Authenticode check: the file must carry a valid signature before we run it.
function signature(file) {
  return new Promise((resolve) => {
    const script = "$s = Get-AuthenticodeSignature -LiteralPath $env:TM_FILE; $n = ''; if ($s.SignerCertificate) { $n = $s.SignerCertificate.Subject }; Write-Output ($s.Status.ToString() + '|' + $n)";
    execFile(psPath(), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 30000, env: Object.assign({}, process.env, { TM_FILE: file }) }, (err, stdout) => {
      if (err) { resolve({ status: 'Unknown', signer: '' }); return; }
      const [status, subject] = String(stdout || '').trim().split('|');
      const cn = /CN=("([^"]+)"|[^,]+)/.exec(subject || '');
      resolve({ status: status || 'Unknown', signer: cn ? (cn[2] || cn[1]).trim() : '' });
    });
  });
}

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function rmDir(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }

// Download the ACCOUNT installer from the saved link into a fresh private
// folder and verify it: not built for another customer, signed by Servably
// (Syncro). Returns { ok, path, dir, signer, hash }. The file name never
// carries a customer name.
async function prepare({ url, destDir, onProgress, customerId }) {
  if (process.platform !== 'win32') return { ok: false, message: 'The Syncro agent installer only runs on Windows.' };
  const link = parseInstallerLink(url);
  if (!link.ok) return link;
  // A per-customer link enrols ITS customer whatever --customerid says. Refuse
  // it outright, even one for the right customer: it is not what the setting holds.
  if (link.customerId) {
    return { ok: false, verdict: 'refused', needsLink: true, message: 'The saved installer link is tied to one Syncro customer, so it would enrol every PC to that customer whatever the ticket says. Nothing was installed. Paste the account-wide link from ' + ACCOUNT_LINK_HELP + '.' };
  }
  let dir;
  try {
    await fsp.mkdir(destDir, { recursive: true });
    dir = await fsp.mkdtemp(path.join(destDir, 'run-'));
  } catch (e) {
    return { ok: false, message: 'Could not create a folder for the installer in this PC’s temp folder (' + ((e && e.code) || (e && e.message) || e) + '). Nothing was installed. Check the PC has free disk space, then try again.' };
  }
  const exe = path.join(dir, 'SyncroSetup-account.exe');
  try {
    if (onProgress) onProgress('Downloading the account-wide installer from Syncro…');
    const dl = await download(link.url, exe, onProgress);
    if (dl.baked) {
      rmDir(dir);
      const b = dl.baked;
      // Only the id here: a name read from a file name has not been checked
      // with Syncro (main.js adds Syncro's name for that id if it can).
      return { ok: false, verdict: 'refused', bakedCustomer: { id: b.id, source: b.source }, message: 'Syncro sent an installer built for one customer (customer #' + b.id + ')' + (String(b.id) === String(customerId) ? ' rather than the account-wide installer' : ', not the customer on this ticket') + '. It was not saved and nothing was installed. Check the installer link in Settings: it must be the account-wide link from ' + ACCOUNT_LINK_HELP + '.' };
    }
    if (onProgress) onProgress('Checking the installer is signed by Syncro…');
    const sig = await signature(exe);
    if (sig.status !== 'Valid') { rmDir(dir); return { ok: false, message: 'The downloaded installer is not validly signed (' + sig.status + '), so it was deleted and nothing was installed. Try again; if it keeps happening, check whether antivirus is changing the file.' }; }
    // A valid signature alone isn't enough: require the publisher to be Syncro (Servably).
    if (!TRUSTED_SIGNER.test(sig.signer || '')) {
      rmDir(dir);
      return { ok: false, message: 'The installer is validly signed, but by an unexpected publisher (' + (sig.signer || 'unknown') + '), not Syncro, so it was deleted and nothing was installed. If this publisher is correct for your Syncro account, tell the developer so it can be allowed.' };
    }
    return { ok: true, path: exe, dir, signer: sig.signer, hash: sha256(exe) };
  } catch (e) {
    rmDir(dir);
    return { ok: false, message: ((e && e.message) || String(e)).replace(/\.?$/, '.') + ' Nothing was installed.' };
  }
}

// Kill the installer and everything it started. taskkill /T must run while the
// root process still exists (it walks the tree from it), so it goes first.
function treeKill(child, done) {
  const finish = () => { try { child.kill(); } catch { /* ignore */ } if (done) done(); };
  if (process.platform === 'win32' && child && child.pid) {
    try { execFile(sys32('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }, finish); } catch { finish(); }
  } else finish();
}

// Installer output kept for the technician: the last OUTPUT_KEEP lines, each
// cleaned (control and direction characters removed, links and anything that
// looks like a key or token blanked) and capped in length. Held in memory only:
// never logged or written to a file, since it can name the customer.
const OUTPUT_KEEP = 30, OUTPUT_LINE_MAX = 200;
function cleanOutputLine(line) {
  let s = String(line == null ? '' : line)
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')                  // terminal colour codes
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\b(?:https?|ftp):\/\/\S+/gi, '[link]')
    .replace(/\b((?:lookup[ _-]?)?(?:token|key|secret|password|apikey|api[ _-]key))("?\s*[:=]\s*"?)[^"\s,}]+/gi, '$1$2[hidden]')
    .replace(/\b(authorization|bearer)\b(\s*:?\s*)(?:bearer\s+)?\S+/gi, '$1$2[hidden]')
    .replace(/\s+/g, ' ').trim();
  if (s.length > OUTPUT_LINE_MAX) s = s.slice(0, OUTPUT_LINE_MAX - 1).trimEnd() + '…';
  return s;
}
// The last few lines worth showing (not blank, not just dots or a percentage,
// no repeats), joined for the status line. '' when there is nothing useful.
function installerSaid(lines, n) {
  const want = n || 4;
  const out = [];
  for (const raw of (Array.isArray(lines) ? lines : []).slice(-OUTPUT_KEEP)) {
    const l = cleanOutputLine(raw);
    if (!l || (l.match(/[\p{L}\p{N}]/gu) || []).length < 3 || /^[\d\s.%…:|\/\\-]+$/.test(l)) continue;
    if (out.length && out[out.length - 1] === l) continue;
    out.push(l);
  }
  return out.slice(-want).join(' / ');
}

// Run the installer silently and wait for it to finish. Every output line goes
// to onLine(); if onLine returns { stop: true, … } the installer (and its
// process tree) is killed at once. Resolves { ok, code, stopped, timedOut,
// output } where output is the last OUTPUT_KEEP cleaned lines (memory only).
function runInstaller(exe, cliArgs, onLine, opts) {
  const timeoutMs = (opts && opts.timeoutMs) || 8 * 60 * 1000;
  return new Promise((resolve) => {
    let stopped = null, timedOut = false, settled = false, child, killer = null, fallback = null, exitTimer = null;
    let out = null, err = null;
    const output = [];
    const settle = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(killer); clearTimeout(fallback); clearTimeout(exitTimer);
      resolve(Object.assign(r, { output: output.slice() }));
    };
    const kill = () => { if (!settled) treeKill(child); };
    const handle = (line) => {
      const s = String(line || '').trim();
      if (!s || stopped || settled) return;
      const kept = cleanOutputLine(s);
      if (kept) { output.push(kept); if (output.length > OUTPUT_KEEP) output.shift(); }
      let verdict = null;
      try { verdict = onLine ? onLine(s) : null; } catch { verdict = { stop: true, reportedName: '' }; }
      if (verdict && verdict.stop) {
        stopped = verdict;
        kill();
        // If the process never reports closing, do not wait for ever.
        fallback = setTimeout(() => settle({ ok: true, code: null, stopped, timedOut }), 20000);
      }
    };
    // One buffer and decoder per stream, so lines and characters are never split or mixed.
    const feeder = () => {
      const dec = new StringDecoder('utf8');
      let buf = '';
      const flush = () => { buf += dec.end(); if (buf) { handle(buf); buf = ''; } };
      const feed = (d) => {
        buf += dec.write(d);
        const parts = buf.split(/\r\n|\n|\r/);
        buf = parts.pop();
        for (const p of parts) handle(p);
        // A progress line ending in "..." may not get its newline until later —
        // check it now so a wrong customer is caught before the install proceeds.
        if (buf && /(\.{2,}|\u2026)\s*$/.test(buf)) { handle(buf); buf = ''; }
      };
      return { feed, flush };
    };
    const finish = (code) => { if (out) out.flush(); if (err) err.flush(); settle({ ok: true, code, stopped, timedOut }); };
    try {
      child = spawn(exe, cliArgs, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      out = feeder(); err = feeder();
      if (child.stdout) child.stdout.on('data', out.feed);
      if (child.stderr) child.stderr.on('data', err.feed);
      // The installer may fetch .NET on a bare PC, so allow a generous window.
      killer = setTimeout(() => {
        timedOut = true;
        kill();
        fallback = setTimeout(() => settle({ ok: true, code: null, stopped, timedOut }), 20000);
      }, timeoutMs);
      child.on('error', (e) => settle({ ok: false, message: (e && e.message) || String(e) }));
      // 'close' waits for every holder of the output pipes; a process the
      // installer started may keep them open. So also finish ~3 s after the
      // installer itself exits.
      child.on('exit', (code) => { clearTimeout(killer); exitTimer = setTimeout(() => finish(code), 3000); });
      child.on('close', (code) => finish(code));
    } catch (e) { settle({ ok: false, message: (e && e.message) || String(e) }); }
  });
}

// After Syncro's installer has exited (not stopped by us, not timed out):
// decide quickly and truthfully, instead of leaving it all to the Syncro
// after-check.
//   - A non-zero exit code (or none at all) is a failure: Syncro does not
//     document its installer's exit codes, so anything but 0 is treated as
//     "did not install". No waiting.
//   - Exit 0: wait up to AGENT_START_MS for a Syncro service to be running.
//     Running            -> carry on to the Syncro after-check (unchanged).
//     Never running      -> failure: the agent cannot report to Syncro.
//     Could not be read  -> carry on to the after-check, saying so (never
//                           treated as running).
// Returns the fields installForCustomer adds to its result.
const AGENT_START_MS = 90000, AGENT_POLL_MS = 3000;
async function afterInstallerRun({ code, getState, onProgress, waitMs, pollMs, sleep, now }) {
  const state = getState || (() => agentState());
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const clock = now || (() => Date.now());
  const limit = waitMs || AGENT_START_MS, gap = pollMs || AGENT_POLL_MS;
  const read = async () => { try { const r = await state(); return (r && r.state) || 'unknown'; } catch { return 'unknown'; } };
  if (code !== 0) {
    const st = await read();
    return { ok: false, verdict: 'failed', installerFailed: 'exit', exitCode: code == null ? null : code, agentState: st, installedLocally: st === 'running' };
  }
  const deadline = clock() + limit;
  if (onProgress) onProgress({ phase: 'install', message: 'Syncro’s installer has finished. Checking the Syncro agent has started on this PC (up to ' + Math.round(limit / 1000) + ' seconds).', deadline });
  let last = 'unknown';
  for (;;) {
    const st = await read();
    if (st === 'running') return { ok: true, agentState: 'running', installedLocally: true, exitCode: 0 };
    if (st !== 'unknown') last = st;
    if (clock() >= deadline) break;
    await wait(Math.min(gap, Math.max(0, deadline - clock())));
  }
  if (last === 'unknown') return { ok: true, agentState: 'unknown', installedLocally: false, exitCode: 0 };
  return { ok: false, verdict: 'failed', installerFailed: 'notRunning', exitCode: 0, agentState: last, installedLocally: false };
}

// The installer's arguments for one customer. Digits only, checked here too.
function installerArgs(customerId, folderId) {
  if (!isId(customerId) || !isId(folderId)) throw new Error('The customer id or policy folder id is not a number');
  return ['--customerid', String(customerId), '--folderid', String(folderId), '--console'];
}

// The last lines of Syncro's own log files written since `since` (ms), to say
// WHY an install failed. Read-only, memory only: never logged or saved, since
// they can name the customer. Looks only in fixed folders, only at plain files
// (no links), only at *.log / *.txt with "syncro" or "install" in the name, and
// reads at most the last 16 KB of each of the 3 newest. Lines are cleaned by
// the caller (installerSaid → cleanOutputLine).
const LOG_TAIL_BYTES = 16 * 1024;
function syncroLogDirs() {
  const pd = process.env.ProgramData || 'C:\\ProgramData';
  return [path.join(pd, 'Syncro', 'logs'), path.join(pd, 'Syncro', 'Logs'), path.join(pd, 'Syncro'), os.tmpdir()];
}
function syncroLogTail({ since, dirs } = {}) {
  const from = Number(since) || 0;
  const seen = new Set();
  const files = [];
  for (const d of (dirs || syncroLogDirs())) {
    let names = [];
    try { const st = fs.lstatSync(d); if (!st.isDirectory() || st.isSymbolicLink()) continue; names = fs.readdirSync(d); } catch { continue; }
    // Syncro's own folders: its install logs. The temp folder is shared with
    // every other program, so only files named for Syncro count there. Filter
    // first, then cap (a full temp folder lists Syncro's files near the end).
    const want = d === os.tmpdir() ? /syncro/i : /syncro|install/i;
    for (const n of names.filter((x) => /\.(?:log|txt)$/i.test(x) && want.test(x)).slice(0, 200)) {
      const f = path.join(d, n);
      const key = f.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try { const st = fs.lstatSync(f); if (st.isFile() && !st.isSymbolicLink() && st.mtimeMs >= from - 5000) files.push({ f, mtime: st.mtimeMs, size: st.size, installer: /install/i.test(n) }); } catch { /* ignore */ }
    }
  }
  // Installer logs first: a running agent keeps writing its own service log,
  // which would otherwise crowd out the installer's error.
  const pool = files.some((x) => x.installer) ? files.filter((x) => x.installer) : files;
  const lines = [];
  for (const x of pool.sort((a, b) => a.mtime - b.mtime).slice(-3)) {
    let fd = null;
    try {
      const len = Math.min(x.size, LOG_TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fd = fs.openSync(x.f, 'r');
      fs.readSync(fd, buf, 0, len, Math.max(0, x.size - len));
      let text = buf.toString('utf8');
      if (text.includes('\u0000')) text = buf.toString('utf16le');
      const parts = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
      // Only a read that started part-way into the file has a cut first line.
      lines.push(...(x.size > len ? parts.slice(1) : parts));
    } catch { /* ignore */ } finally { if (fd != null) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
  }
  return lines.slice(-OUTPUT_KEEP);
}

// Run the account installer for ONE customer:
//   SyncroSetup-account.exe --customerid <id> --folderid <folder> --console
// `expectedNames` are the customer's names AS SYNCRO HOLDS THEM (looked up by
// main.js from the customer id, never taken from the screen). If the installer
// announces anyone else — or a name that cannot be read — it is stopped. This
// function never claims success for a customer: main.js confirms that with
// Syncro afterwards.
async function installForCustomer({ url, customerId, folderId, expectedNames, destDir, onProgress, timeoutMs }) {
  if (process.platform !== 'win32') return { ok: false, message: 'The Syncro agent installer only runs on Windows.' };
  if (!isId(customerId)) return { ok: false, message: 'This ticket has no usable Syncro customer id, so nothing was installed. Pick the ticket again.' };
  // Without the customer's own policy folder the installer falls back to the
  // link's default customer and folder (see the top of this file).
  if (!isId(folderId)) return { ok: false, verdict: 'refused', message: 'TM Toolset could not find this customer’s policy folder in Syncro, so nothing was installed. Without it Syncro’s installer files the PC under the installer link’s default customer.' };
  const names = (Array.isArray(expectedNames) ? expectedNames : [expectedNames]).map((n) => String(n || '').trim()).filter(Boolean);
  if (!names.length) return { ok: false, message: 'The customer could not be confirmed with Syncro, so nothing was installed. Check the Syncro connection in Settings and try again.' };
  const args = installerArgs(customerId, folderId);
  const startedAt = Date.now();
  const prep = await prepare({ url, destDir, onProgress, customerId });
  if (!prep.ok) return prep;
  // The file must be exactly the one whose signature was checked.
  let same = false;
  try { same = sha256(prep.path) === prep.hash; } catch { same = false; }
  if (!same) { rmDir(prep.dir); return { ok: false, message: 'The installer file changed after it was checked, so it was not run and nothing was installed. Try again; if it keeps happening, check whether antivirus is changing the file.' }; }
  if (onProgress) onProgress('Running Syncro’s installer for customer #' + customerId + '. This can take a few minutes.');
  let reported = null;
  const run = await runInstaller(prep.path, args, (raw) => {
    // Shown cleaned (no links, keys or control characters); checked as printed.
    const line = cleanOutputLine(raw);
    if (onProgress && line) onProgress('Running Syncro’s installer. This can take a few minutes. It says: ' + line);
    const c = installerLineCustomer(raw);
    if (!c) return null;
    if (!c.name) return { stop: true, reportedName: '' };
    reported = c.name;
    return nameMatchesAny(c.name, names) ? null : { stop: true, reportedName: c.name };
  }, { timeoutMs });
  rmDir(prep.dir); // never leave a runnable installer lying around
  if (!run.ok) return { ok: false, signer: prep.signer, message: 'The installer could not be started (' + String(run.message || 'unknown error').replace(/\.$/, '') + '). Nothing was installed. Check whether antivirus blocked it, then try again.' };
  // What the installer printed: memory only, for the technician's window.
  const installerOutput = Array.isArray(run.output) ? run.output.slice(-OUTPUT_KEEP) : [];
  if (run.stopped || run.timedOut) {
    const st = (await agentState()).state;
    const installedLocally = st === 'running';
    // Stopped for naming another customer: ANY trace of the agent (a service,
    // running or not, or its files) means "uninstall it before handing back".
    if (run.stopped) return { ok: false, verdict: 'stopped', reportedName: run.stopped.reportedName, signer: prep.signer, installedLocally: installedLocally || st === 'stopped' || isInstalled(), agentState: st, installerOutput };
    return { ok: true, timedOut: true, signer: prep.signer, installedLocally, agentState: st, reportedName: reported, installerOutput };
  }
  const after = await afterInstallerRun({ code: run.code, onProgress });
  // A failed run: what Syncro's own log files said, for the technician only.
  const logSaid = after.ok ? '' : installerSaid(syncroLogTail({ since: startedAt }), 4);
  return Object.assign({ signer: prep.signer, reportedName: reported, installerOutput }, logSaid ? { logSaid } : {}, after);
}

module.exports = {
  parseInstallerLink, decodeInstaller, linkCustomer, linkDefaultCustomer, installerArgs, syncroLogTail, isInstalled, agentState, parseAgentState, uninstallEntry, parseUninstallEntries, prepare, installForCustomer,
  afterInstallerRun, installerSaid, cleanOutputLine,
  namesMatch, nameMatchesAny, installerLineCustomer, installerNamedCustomer, meaningfulSerial,
  isThisPc, snapshotAssets, pickAsset, bakedCustomer, thisPcIdentity,
  runInstaller, download, // exported for tests
  ACCOUNT_LINK_HELP,
};
