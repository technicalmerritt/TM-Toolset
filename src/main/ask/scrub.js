'use strict';
// Ask Claude: takes private details out of text before it can be shown in the
// preview or sent. Pure: no files, no network, no Electron.
//
//   makeScrubber({ pcName, accounts, domains, serials, macs, extra }) -> { clean, left, inside }
//     clean(text)  the text with every private detail replaced by a label such
//                  as [user] or [IP address]
//     inside(text) clean(), and then this PC's account, PC and domain names are
//                  also taken out where they sit inside a longer word
//                  ("alexrowansync.exe"). For program and service names only:
//                  in ordinary writing it would cut into innocent words.
//     left(text)   the kinds of private detail still in the text ([] = none).
//                  A caller refuses to send when this is not empty.
//
// Always scrub the FULL text and shorten it afterwards. Cutting first can leave
// half a name or half a key, which nothing here would recognise.
//
// Order: API keys and passwords (whole, before anything can split one), then
// 1 known values, 2 user folders, 3 SIDs, 4 emails, web addresses and network
// paths, 5 IP and MAC addresses, 6 BitLocker and product keys, 7 volume and
// device ids. Then the whole list again until nothing changes, because taking
// one thing out can uncover the next.
//
// No scrub catches everything: the technician's preview is the final check.
// Known gaps, which have no shape a pattern could rely on: other PCs' names on
// the network ("the computer SAM-LAPTOP"), another business's name before a
// user name, people's names that are not accounts on this PC, Wi-Fi names, phone
// numbers, and a password with no word such as "password" or "PIN" beside it.
//
// Every pattern has bounded repeats, so a long hostile event cannot stall it.

const net = require('node:net');
const { usableSerial } = require('../job-record-store');

// While it works, each removed detail is one private-use character, so a later
// pattern (or an account called "user") can never match inside a label.
const LABELS = {
  secret: '[secret]', pc: '[PC name]', account: '[user]', serial: '[serial number]', mac: '[MAC address]', extra: '[removed]',
  sid: '[SID]', email: '[email]', url: '[web address]', unc: '[network path]', ip: '[IP address]',
  bitlocker: '[BitLocker key]', product: '[product key]', guid: '[device id]', domain: '[work domain]',
};
const KINDS = Object.keys(LABELS);
const MARK = Object.fromEntries(KINDS.map((k, i) => [k, String.fromCharCode(0xe000 + i)]));
const MARKS_ONLY = /^[\ue000-\ue0ff\s]+$/;

// Account and PC names too ordinary to be private. The first row is the list
// in job-record-store.js (GENERIC_USERS); the rest are Windows' own accounts
// and names a shop or maker gives a new PC. Cutting "Lenovo" or "Windows" out
// of every line would hide the diagnosis and protect nobody.
const GENERIC = new Set([
  'user', 'users', 'admin', 'administrator', 'owner', 'guest', 'default', 'public', 'system', 'home', 'office',
  'default user', 'defaultuser', 'defaultuser0', 'all users', 'defaultaccount', 'wdagutilityaccount', 'local service', 'network service', 'nt authority',
  'windows', 'windows10', 'windows11', 'microsoft', 'pc', 'computer', 'desktop', 'laptop', 'test', 'local', 'service',
  'windows user', 'acer', 'asus', 'dell', 'gigabyte', 'hewlett-packard', 'hewlett-packard company', 'lenovo', 'msi', 'toshiba', 'samsung', 'fujitsu',
]);

// Workgroup and domain names, and parts of one, that are the same everywhere.
const GENERIC_DOMAIN = new Set(['workgroup', 'mshome', 'arbeitsgruppe', 'azuread', 'microsoftaccount', 'domain', 'corp', 'internal', 'intranet', 'lan', 'localdomain', 'com', 'org', 'net', 'gov', 'edu']);

// Scripts written without spaces, where a name runs straight into the next word.
const JOINED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const SEP = '(?:[\\s._+\\u2012-\\u2015\\u2212-]|%20){0,3}';
const MAX_VALUES = 200;
const MAX_PASSES = 5;

// One form for all text: composed letters, no invisible or direction-changing
// characters (they can hide a name, or hidden instructions), no control
// characters except a line break, and one hyphen for the kinds that look alike.
function tidy(v) {
  let s = String(v == null ? '' : v);
  if (s.toWellFormed) s = s.toWellFormed();
  return s.normalize('NFC')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\u{e0000}-\u{e0fff}]/gu, '')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\ue000-\uf8ff]/g, ' ')
    .replace(/[\u2010\u2011\ufe63\uff0d]/g, '-');
}

const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

// The ways one name can be written: as given, upper and lower case (German and
// Turkish letters do not fold on their own), and without its accents.
function forms(value) {
  const plain = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
  const out = new Set();
  for (const f of [value, plain]) {
    for (const x of [f, f.toLowerCase(), f.toUpperCase(), f.toLocaleLowerCase('tr'), f.toLocaleUpperCase('tr')]) out.add(x.normalize('NFC'));
  }
  return [...out];
}

// The pattern for one known value, or '' when it is too short or too ordinary.
// Spaces, dots and dashes inside it are optional: "Alex Rowan" also finds
// Alex.Rowan and AlexRowan.
function valuePattern(kind, value) {
  const parts = value.split(/[\s._+\u2012-\u2015\u2212-]+/).filter(Boolean);
  const joined = parts.join('');
  const chars = [...joined];
  if (chars.length < (JOINED.test(joined) ? 2 : 3) || chars.length > 128) return '';
  if (GENERIC.has(value.toLowerCase()) || GENERIC.has(joined.toLowerCase())) return '';
  const body = parts.map((p) => escRe(p).replace(/['\u2019]/g, "['\\u2019]?")).join(SEP);
  // A long PC name or serial with letters and digits is unmistakable, so it is
  // found even when it is stuck to other text.
  const distinct = (kind === 'pc' || kind === 'serial') && chars.length >= 6 && /\d/.test(joined) && /\p{L}/u.test(joined);
  const before = distinct || JOINED.test(chars[0]) ? '' : '(?<![\\p{L}\\p{N}])';
  const after = distinct || JOINED.test(chars[chars.length - 1]) ? '' : '(?![\\p{L}\\p{N}\\p{M}])';
  return before + body + after;
}

function knownRule(known) {
  const k = known && typeof known === 'object' ? known : {};
  const found = [];
  const add = (kind, raw) => {
    const v = tidy(raw).replace(/\s+/g, ' ').trim();
    if (!v) return;
    for (const f of forms(v)) {
      const p = valuePattern(kind, f);
      if (p) found.push({ kind, p, len: f.length });
    }
  };
  for (const v of list(k.pcName)) {
    add('pc', v);
    if (v.trim().length > 15) add('pc', v.trim().slice(0, 15));   // Windows' older, cut-off form of a long PC name
  }
  for (const v of list(k.accounts).slice(0, MAX_VALUES)) {
    // "PC\\name" and "name@example": the whole of it, and the name alone.
    const name = v.split('\\').pop();
    add('account', name);
    if (name.includes('@')) add('account', name.split('@')[0]);
  }
  for (const v of list(k.domains).slice(0, MAX_VALUES)) {
    // "rowan.example": the whole of it, and each part but the last. Windows also
    // uses a form cut to 15 characters.
    const labels = v.trim().split('.');
    for (const x of [v.trim(), ...labels.slice(0, -1), labels[0].slice(0, 15)]) if (!GENERIC_DOMAIN.has(x.toLowerCase())) add('domain', x);
  }
  for (const v of list(k.serials).slice(0, MAX_VALUES)) if (usableSerial(v)) add('serial', v);
  for (const v of list(k.extra).slice(0, MAX_VALUES)) add('extra', v);
  for (const v of list(k.macs).slice(0, MAX_VALUES)) {
    const hex = v.replace(/[^0-9a-f]/gi, '');
    if (hex.length !== 12 || /^(.)\1*$/.test(hex)) continue;
    found.push({ kind: 'mac', p: '(?<![0-9a-f])' + hex.match(/../g).join('[:.\\s-]?') + '(?![0-9a-f])', len: 99 });
  }
  if (!found.length) return null;
  // Longest first, whatever its kind, so "Alex" cannot leave a surname behind.
  const seen = new Set();
  const values = found.sort((a, b) => b.len - a.len).filter((f) => !seen.has(f.p) && seen.add(f.p));
  return {
    kind: 'known',
    re: new RegExp(values.map((f) => '(' + f.p + ')').join('|'), 'giu'),
    fn: (m, ...rest) => MARK[values[rest.findIndex((g) => g !== undefined)].kind],
  };
}

// A user folder is private unless it is one of Windows' own.
function folder(name, kind) {
  const n = name.trim();
  return !n || MARKS_ONLY.test(n) || GENERIC.has(n.toLowerCase()) || /^%\w+%$/.test(n) ? name : MARK[kind];
}
// Web addresses often end a sentence: the full stop is not part of them.
function trimUrl(m) {
  let end = m.length;
  while (end > 0 && '.,;:!?)]}\''.includes(m[end - 1])) end--;
  return MARK.url + m.slice(end);
}
// A number like 1.2.3.4 after the word "version" is a version, not an address.
function ipv4(m, offset, all) {
  const before = all.slice(Math.max(0, offset - 14), offset);
  return /(?:\bversion|\bver\.?|\bv)[\s:=]{0,3}$/i.test(before) ? m : MARK.ip;
}
function ipv6(m) {
  const addr = m.split('%')[0];
  if (net.isIPv6(addr)) return MARK.ip;
  // "fe80::1:" and ":fe80::1" are an address next to a colon.
  if (net.isIPv6(addr.replace(/:$/, ''))) return MARK.ip + ':';
  if (net.isIPv6(addr.replace(/^:/, ''))) return ':' + MARK.ip;
  return m;
}
// Component ids (CLSID, APPID, the server in a DCOM event) are the same on
// every PC and name the faulty part, so they stay. Every other id goes: volumes,
// network adapters and devices have ids that belong to this one PC.
function guid(m, offset, all) {
  const before = all.slice(Math.max(0, offset - 200), offset);
  if (/[\p{L}\p{N}_\\/#?&.]$/u.test(before)) return MARK.guid;   // Volume{…}, NetBT_Tcpip_{…}, a device path
  const near = before.slice(-60);
  if (/\b(?:CLSID|APPID|IID)\b|\bserver/i.test(near)) return m;
  return /\bDCOM\b/i.test(before) || /\bDCOM\b/i.test(all.slice(offset + m.length, offset + m.length + 120)) ? m : MARK.guid;
}

const D = '[-\\u2010-\\u2015\\u2212]';   // every sort of dash
const NOT_WORD = '(?<![\\p{L}\\p{N}])';
const WORD = '[^\\s\\\\/:;*?"<>|]{1,64}';
const FOLDER = WORD + '(?: ' + WORD + '){0,3}(?=[\\\\/])';   // a folder name of up to four words, with a slash after it
// The words that come before a password, and those that only count with ":" or
// "=" after them ("memory test pass 1000" and "token" alone are ordinary text).
const PASS = 'pass(?:word|code|phrase|wd)|pwd|pw|pin(?: (?:code|number))?';
const PASS_SET = PASS + '|pass|(?:(?:access|auth|refresh|id|bearer|session)[_ -]?)?token|(?:client[_ -]?)?secret|api[_ -]?key';
// A quoted value is taken up to its closing quote, any other up to a space.
const VALUE = '(\\\\?"[^"\\n]{1,4000}"?|\'[^\'\\n]{1,4000}\'?|[\\u2018\\u201c][^\\u2019\\u201d\\n]{1,4000}[\\u2019\\u201d]?|[^\\s\\ue000-\\ue0ff]\\S{0,3999})';
const password = (m, a, value) => (MARKS_ONLY.test(value.replace(/[\\"'\u2018-\u201d]/g, '')) ? m : a + MARK.secret);
const RULES_FIRST = [
  { kind: 'secret', re: /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g },
  // Claude and similar (sk-ant-…, sk-proj-…), GitHub, Stripe, Slack, GitLab, npm, Google, AWS, sign-in tokens.
  { kind: 'secret', re: /(?<![A-Za-z0-9])sk-(?:ant-[A-Za-z0-9_-]{4,}|[A-Za-z0-9_-]{16,})/gi },
  { kind: 'secret', re: /(?<![A-Za-z0-9])(?:gh[a-z]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|[rsp]k_(?:live|test)_[A-Za-z0-9]{10,}|xox[a-z]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|A[KS]IA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?)/g },
  { kind: 'secret', re: /\b(Bearer\s{1,3})[A-Za-z0-9._~+/=-]{16,}/gi, fn: (m, a) => a + MARK.secret },
  // "password: x", "pwd=x", "token=x" and {"password":"x"}.
  { kind: 'secret', re: new RegExp(NOT_WORD + '((?:' + PASS_SET + ')\\\\?["\'\\u2018-\\u201d]?\\s{0,3}[:=]\\s{0,3})' + VALUE, 'giu'), fn: password },
  // "password is x1", "PIN 4829" and "password - x123": only with a digit, so
  // "the password is wrong" is left alone, and never an error code.
  { kind: 'secret', re: new RegExp(NOT_WORD + '((?:' + PASS + ')(?:\\s{1,3}(?:is|was)\\s{1,3}| {1,3}(?:' + D + ' {0,3})?(?!0x)(?=\\S{4}))(?=[^\\s\\d]{0,40}\\d))' + VALUE, 'giu'), fn: password },
];
const RULES = [
  // 2. User folders on any drive, old and new. The name is the whole folder
  //    when a slash follows; at the end of a path it is the next word, plus up
  //    to two more that start with a capital ("Alex Rowan").
  {
    kind: 'account',
    re: new RegExp('((?:(?<=[\\\\/:])|(?<![\\p{L}\\p{N}_])(?=[^\\\\/]{5,30}\\\\))(?:[Uu][Ss][Ee][Rr][Ss]|[Dd][Oo][Cc][Uu][Mm][Ee][Nn][Tt][Ss] [Aa][Nn][Dd] [Ss][Ee][Tt][Tt][Ii][Nn][Gg][Ss]|[Dd]okumente und [Ee]instellungen)[\\\\/]{1,4})'
      + '(' + FOLDER + '|' + WORD + '(?: \\p{Lu}[\\p{L}\\p{M}\'\\u2019-]{0,40}){0,2})', 'gu'),
    fn: (m, a, name) => a + folder(name, 'account'),
  },
  // A work OneDrive folder carries the business name.
  { kind: 'extra', re: new RegExp('(OneDrive - )(' + FOLDER + '|' + WORD + '(?: \\p{Lu}[\\p{L}\\p{M}\'\\u2019-]{0,40}){0,3})', 'gu'), fn: (m, a, name) => a + folder(name, 'extra') },
  // 3. SIDs, a well-known one included: the account's name is beside it. A
  //    person's own (S-1-5-21-…, S-1-12-1-…) is found stuck to a word too.
  { kind: 'sid', re: new RegExp('(?:' + NOT_WORD + 'S-1-\\d{1,3}|S-1-(?:5-21|12-1))(?:-\\d{1,10}){1,15}', 'giu') },
  // The last part of a device path is often the serial number of a USB stick or
  // a phone. The maker and model numbers before it help, so they stay.
  {
    kind: 'guid',
    re: new RegExp(NOT_WORD + '((?:(?:VID|VEN)_|(?:IDE|SCSI)[\\\\#]{1,4}(?:Disk|CdRom))[^\\s\\\\#"<>|]{1,200}[\\\\#]{1,4})[^\\s\\\\#"\'<>|,;()[\\]\\ue000-\\ue0ff]{1,200}', 'giu'),
    fn: (m, a) => a + MARK.guid,
  },
  // A Bluetooth device's path holds its address.
  { kind: 'mac', re: /((?<![\p{L}\p{N}])Dev_|&)[0-9a-f]{12}(?![0-9a-z])/giu, fn: (m, a) => a + MARK.mac },
  // 4. Emails, web addresses, network paths.
  { kind: 'email', re: /[^\s@<>"'()[\]{},;:\\/|=]{1,64}(?:@|%40)[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62}\.){1,8}\p{L}{2,24}/giu },
  { kind: 'url', re: /(?<![a-z0-9])(?:[a-z][a-z0-9+.-]{1,20}:\/\/|www\.)[^\s"<>|]{1,4000}/gi, fn: trimUrl },
  // Bare web or office-network names. Microsoft's own are the same for everyone.
  {
    kind: 'url',
    re: /(?<![\p{L}\p{N}_.\\/-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})\.){1,8}(?:com|org|uk|local|lan)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])(?:\/[^\s"<>|]{0,2000})?/giu,
    fn: (m) => (/^(?:[a-z0-9-]+\.){0,8}(?:microsoft|windows|windowsupdate)\.com$/i.test(m) ? m : trimUrl(m)),
  },
  {
    kind: 'unc',
    re: /(?:\\Device\\(?:Mup|LanmanRedirector)\\(?:;[^\\\s]{1,64}\\)?|(?<![\\\p{L}\p{N}_\ue000-\ue0ff])(?<!(?<![\p{L}\p{N}])[a-z]:)\\\\(?:[?.]\\UNC\\)?)(?![?.]\\)[^\s\\/"<>|]{1,255}(?:\\[^\s\\"<>|:*?]{1,64}(?: [^\s\\"<>|:*?]{1,64}){0,3}(?=\\[^\\]))*(?:\\[^\s\\"<>|]{0,255})?(?:\/[^\s"<>|]{0,1000})?/giu,
  },
  // The same written with forward slashes: //NAS/share.
  {
    kind: 'unc',
    re: /(?<![\p{L}\p{N}:\/\\])\/\/[\p{L}\p{N}\ue000-\ue0ff][^\s\\/"<>|]{0,254}(?:[\\/][^\s\\/"<>|:*?]{1,64}(?: [^\s\\/"<>|:*?]{1,64}){0,3}(?=[\\/][^\\/]))*(?:[\\/][^\s"<>|]{0,1000})?/giu,
  },
  // 5. IP and MAC addresses.
  { kind: 'mac', re: /(?<![0-9a-z])(?:[0-9a-f]{2}([:-]))(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}(?![0-9a-z]|\1[0-9a-f])/gi },
  { kind: 'mac', re: /(?<![0-9a-z.])[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}(?![0-9a-z]|\.[0-9a-z])/gi },
  { kind: 'ip', re: /(?<![0-9a-z_])(?=[^:\n]{0,4}:)[0-9a-f:]{3,45}(?:\d{1,3}(?:\.\d{1,3}){3})?(?:%[\w.-]{1,32})?(?![\w:]|\.\d)/gi, fn: ipv6 },
  {
    kind: 'ip',
    re: /(?<![\w.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\w]|\.\d)/g,
    fn: (m, offset, all) => ipv4(m, offset, all),
  },
  // 6. BitLocker recovery keys (part of one too) and 25-character product keys.
  { kind: 'bitlocker', re: new RegExp('(?<!\\d)(?:\\d{6}(?:\\s{0,2}' + D + '\\s{0,2}\\d{6}){3,}|\\d{6}(?:\\s{0,3}\\d{6}){7})(?!\\d)', 'gu') },
  { kind: 'product', re: new RegExp(NOT_WORD + '[A-Z0-9]{5}(?:\\s?' + D + '\\s?[A-Z0-9]{5}){4}(?![\\p{L}\\p{N}])', 'giu') },
  { kind: 'product', re: /(?<![A-Za-z0-9])(?=[A-Z]{0,24}\d)(?=\d{0,24}[A-Z])[BCDFGHJKMNPQRTVWXY2346789]{25}(?![A-Za-z0-9])/g },
  // 7. Volume and device ids.
  { kind: 'guid', re: /(?:\{|(?<![0-9a-f]))[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}?(?![0-9a-f])/gi, fn: guid },
];

// Program and service names are often one word with a person's or a business's
// name run into it, all in small letters ("alexrowansync.exe"), where the
// whole-word patterns above do not look. This finds the names this PC is known
// by anywhere in the text: an account name of 4 letters or more, each word of
// 5 or more in a longer one ("Alex Rowan": alexrowan, rowan), the PC name and
// the domain. Shorter names are left to the whole-word patterns: "Sam" would
// cut "samsung" in two. Ordinary names (GENERIC) are never looked for.
const INSIDE_WHOLE = 4;
const INSIDE_PART = 5;
function insideRule(known) {
  const k = known && typeof known === 'object' ? known : {};
  const found = new Map();
  const glue = (v) => tidy(v).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const add = (kind, raw, min) => {
    const v = glue(raw);
    const n = [...v].length;
    if (n < min || n > 64 || /^\d+$/.test(v) || GENERIC.has(v) || GENERIC_DOMAIN.has(v) || GENERIC.has(tidy(raw).toLowerCase().trim())) return;
    if (!found.has(v)) found.set(v, kind);
  };
  for (const v of list(k.pcName)) add('pc', v, INSIDE_WHOLE);
  for (const v of list(k.accounts).slice(0, MAX_VALUES)) {
    const name = v.split('\\').pop().split('@')[0];
    add('account', name, INSIDE_WHOLE);
    const parts = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (parts.length > 1) for (const part of parts) add('account', part, INSIDE_PART);
  }
  for (const v of list(k.domains).slice(0, MAX_VALUES)) add('domain', v.trim().split('.')[0], INSIDE_WHOLE);
  if (!found.size) return null;
  const values = [...found.keys()].sort((a, b) => b.length - a.length);
  return { re: new RegExp(values.map(escRe).join('|'), 'giu'), kind: (m) => found.get(glue(m)) };
}

function makeScrubber(known) {
  const knownValues = knownRule(known);
  const insideValues = insideRule(known);
  const rules = [...RULES_FIRST, ...(knownValues ? [knownValues] : []), ...RULES];
  // Labels already in the text (it was scrubbed before) are taken as done.
  const labelRe = new RegExp(KINDS.map((k) => escRe(LABELS[k])).join('|'), 'g');
  const kindOf = Object.fromEntries(KINDS.map((k) => [LABELS[k], k]));
  const kindAt = Object.fromEntries(KINDS.map((k) => [MARK[k], k]));

  const start = (text) => tidy(text).replace(labelRe, (m) => MARK[kindOf[m]]);
  function pass(s, hits) {
    for (const r of rules) {
      s = s.replace(r.re, (m, ...rest) => {
        const out = r.fn ? r.fn(m, ...rest) : MARK[r.kind];
        if (out !== m && hits) hits.add(r.kind === 'known' ? kindAt[out] : r.kind);
        return out;
      });
    }
    return s;
  }
  // Again until nothing changes: three SIDs run together need three goes.
  function settle(s) {
    for (let i = 0; i < MAX_PASSES; i++) { const next = pass(s, null); if (next === s) break; s = next; }
    return s;
  }
  const labelled = (s) => s.replace(/[\ue000-\ue0ff]/g, (c) => LABELS[kindAt[c]] || ' ');
  return {
    clean: (text) => labelled(settle(start(text))),
    inside: (text) => {
      const s = settle(start(text));
      return labelled(insideValues ? s.replace(insideValues.re, (m) => MARK[insideValues.kind(m)] || m) : s);
    },
    left: (text) => { const hits = new Set(); pass(start(text), hits); return [...hits]; },
  };
}

module.exports = { makeScrubber, tidy, LABELS };
