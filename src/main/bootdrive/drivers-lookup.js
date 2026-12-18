'use strict';
// Storage drivers: the laptop look-up's rules. Pure. What the technician typed is only
// ever matched locally against the makers' downloaded lists; it is never sent anywhere
// and never logged.
//
// cleanQuery -> lookupPlan (which maker, which list) -> matchModels -> coverage ->
// resultText (the exact words of each result card).

const D = require('./drivers');

const MAKERS = {
  dell: { name: 'Dell', support: 'https://www.dell.com/support/home/en-uk' },
  hp: { name: 'HP', support: 'https://support.hp.com/gb-en/drivers' },
  lenovo: { name: 'Lenovo', support: 'https://pcsupport.lenovo.com/gb/en' },
  acer: { name: 'Acer', support: 'https://www.acer.com/gb-en/support/drivers-and-manuals' },
  asus: { name: 'ASUS', support: 'https://www.asus.com/uk/support/download-center/' },
  msi: { name: 'MSI', support: 'https://www.msi.com/support/download' },
  microsoft: { name: 'Microsoft', support: 'https://support.microsoft.com/en-gb/surface' },
};

const BAD_QUERY = 'Type the model from the sticker, using letters, numbers and spaces.';

// Trim, collapse spaces, 2-60 characters of [A-Za-z0-9 ()+./-].
function cleanQuery(raw) {
  const text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (text.length < 2 || text.length > 60 || !/^[A-Za-z0-9 ()+./-]+$/.test(text)) return { ok: false, error: BAD_QUERY };
  return { ok: true, text, upper: text.toUpperCase() };
}

const WORDS = {
  lenovo: ['lenovo', 'thinkpad', 'thinkcentre', 'thinkstation', 'thinkbook', 'ideapad', 'yoga', 'legion'],
  dell: ['dell', 'latitude', 'precision', 'optiplex', 'xps', 'inspiron', 'vostro', 'alienware'],
  hp: ['hp', 'elitebook', 'probook', 'zbook', 'elitedesk', 'prodesk', 'elite', 'envy', 'pavilion', 'omen', 'victus', 'spectre', 'dragonfly'],
  acer: ['acer', 'aspire', 'swift', 'spin', 'nitro', 'predator', 'travelmate', 'extensa'],
  asus: ['asus', 'vivobook', 'zenbook', 'expertbook', 'rog', 'tuf'],
  msi: ['msi', 'modern', 'prestige', 'katana', 'stealth', 'raider', 'cyborg', 'thin'],
  microsoft: ['surface'],
};
// Lines whose makers don't publish a machine-readable driver list TM Toolset can read.
const CONSUMER = { hp: ['envy', 'pavilion', 'omen', 'victus', 'spectre'], lenovo: ['ideapad', 'yoga', 'legion'] };
const NO_LIST = ['acer', 'asus', 'msi', 'microsoft'];

// Which maker a cleaned query names (W19). Returns { maker, mt?, allDigits?, consumer? }.
function makerOf(text) {
  const u = String(text || '').toUpperCase().trim();
  if (/^[0-9]{4}$/.test(u)) return { maker: null, allDigits: true, mt: u };
  if (/^[0-9]{2}[A-Z][A-Z0-9]$|^[0-9]{3}[A-Z]$/.test(u)) return { maker: 'lenovo', mt: u };
  if (/^[0-9]{2}[A-Z0-9]{2}[A-Z0-9]{4,6}$/.test(u) && /[A-Z]/.test(u.slice(0, 4))) return { maker: 'lenovo', mt: u.slice(0, 4) };
  const toks = u.toLowerCase().split(/[\s-]+/).filter(Boolean);
  const first = toks[0] || '';
  for (const maker of ['lenovo', 'dell', 'hp', 'acer', 'asus', 'msi', 'microsoft']) {
    const hit = (maker === 'dell' && first === 'pro') || WORDS[maker].some((w) => first.startsWith(w));
    if (!hit) continue;
    // The line is the first word, or the second after the maker's name ("HP Envy x360").
    // Only the line counts: "ThinkPad X1 Yoga" is a ThinkPad, in Lenovo's list.
    const line = toks[0] === maker && toks[1] ? toks[1] : first;
    const consumer = (CONSUMER[maker] || []).some((w) => line.startsWith(w));
    return consumer ? { maker, consumer: true } : { maker };
  }
  return { maker: null };
}

// What to do with a query: { kind: 'nolist', maker } | { kind: 'mt', maker: 'lenovo', mt }
// | { kind: 'search', makers: [...], mt? } (all-digit input is also tried as a machine type).
function lookupPlan(text) {
  const m = makerOf(text);
  if (m.allDigits) return { kind: 'search', makers: ['lenovo', 'dell', 'hp'], mt: m.mt };
  if (m.mt) return { kind: 'mt', maker: 'lenovo', mt: m.mt };
  if (m.maker && (NO_LIST.includes(m.maker) || m.consumer)) return { kind: 'nolist', maker: m.maker };
  if (m.maker) return { kind: 'search', makers: [m.maker] };
  return { kind: 'search', makers: ['dell', 'hp', 'lenovo'], any: true };
}

const NOISE = new Set(['hp', 'dell', 'lenovo', 'notebook', 'laptop', 'pc', 'desktop', 'inch', 'tower', 'sff', 'mini', 'workstation', 'type']);
// Lenovo's list says "X1 Carbon 10TH Gen" where the sticker says "Gen 10": ordinals lose
// their suffix and "gen10" splits, on both sides, so the two spellings match.
const tokens = (s) => String(s || '').toLowerCase().split(/[\s-]+/).filter(Boolean)
  .flatMap((t) => { const g = /^gen([0-9]+)$/.exec(t); return g ? ['gen', g[1]] : [t.replace(/^([0-9]+)(st|nd|rd|th)$/, '$1')]; });
const norm = (s) => tokens(s).join(' ');

// candidates: [{ id, names: [...], ... }]. A candidate matches when every query token
// (noise words dropped) is one of its tokens. Score = its other tokens, leaving out noise
// and bare screen sizes (10-19); fewer is better; an exact name comes first. Grouped by
// id, best 8. Returns [{ id, name, score, candidate }].
function matchModels(query, candidates) {
  const q = tokens(query).filter((t) => !NOISE.has(t));
  if (!q.length) return [];
  const qn = norm(query);
  const best = new Map();
  for (const c of candidates || []) {
    for (const name of c.names || []) {
      const ct = tokens(name).filter((t) => !NOISE.has(t));
      const set = new Set(ct);
      if (!q.every((t) => set.has(t))) continue;
      const score = norm(name) === qn ? -1 : ct.filter((t) => !q.includes(t) && !/^1[0-9]$/.test(t)).length;
      const prev = best.get(c.id);
      if (!prev || score < prev.score) best.set(c.id, { id: c.id, name, score, candidate: c });
    }
  }
  return [...best.values()].sort((a, b) => a.score - b.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, 8);
}

// Family of a maker's driver: from its INF name when known, else from its title.
function familyOfDriver(md, index) {
  if (md.family) return md.family;
  const t = String(md.title || '');
  const vmdIds = D.libraryVenDevs(index, 'vmd');
  if (/VMD/i.test(t)) return 'vmd';
  if (/RAID/i.test(t) && (/AMD/i.test(t) || (md.ids || []).some((id) => /^PCI\\VEN_1022/i.test(id)))) return 'amd';
  if (/Rapid Storage|IRST|\bRST\b/i.test(t)) return (md.ids || []).some((id) => vmdIds.has(D.venDev(id))) ? 'vmd' : 'rst';
  return 'rst';
}

// coverage({ family?, title, version, ids[] }, libraryIndex) -> { kind: 'covered'|'own'|'missing'|'nodriver', family, major, libMajors, hit }
function coverage(md, index) {
  if (!md) return { kind: 'nodriver', family: null, major: '', libMajors: [], hit: [] };
  const family = familyOfDriver(md, index);
  const major = D.versionKey(md.version, family === 'amd' ? 'minor' : 'major');
  const libMajors = D.libraryMajors(index, family);
  const ids = (md.ids || []).map(D.venDev).filter(Boolean);
  if (ids.length) {
    const lib = D.libraryVenDevs(index);
    const hit = ids.filter((v) => lib.has(v));
    if (!hit.length) return { kind: 'missing', family, major, libMajors, hit };
    return { kind: libMajors.includes(major) ? 'covered' : 'own', family, major, libMajors, hit };
  }
  if (libMajors.includes(major)) return { kind: 'covered', family, major, libMajors, hit: [] };
  return { kind: libMajors.length ? 'own' : 'missing', family, major, libMajors, hit: [] };
}

const FAMILY_NAME = { vmd: 'Intel VMD', rst: 'Intel RST', amd: 'AMD RAID', other: 'Intel VROC' };
const makerName = (m) => (MAKERS[m] ? MAKERS[m].name : 'The maker');
const supportUrl = (m) => (MAKERS[m] ? MAKERS[m].support : '');
const majorMinor = (v) => String(v || '').split('.').slice(0, 2).join('.');
const mbText = (bytes) => Math.max(1, Math.round((Number(bytes) || 0) / (1024 * 1024))) + ' MB';
// The family as the maker titles it, short: "Intel Rapid Storage Technology Driver" -> "Intel RST".
function makerFamilyName(title, family) {
  const t = String(title || '');
  if (/VMD/i.test(t)) return 'Intel VMD';
  if (/Rapid Storage|IRST|\bRST\b/i.test(t)) return 'Intel RST';
  if (/RAID/i.test(t) && family === 'amd') return 'AMD RAID';
  return D.ascii(t, 60) || FAMILY_NAME[family] || 'storage driver';
}
// "Dell Latitude 7440", "HP EliteBook 840 G8 Notebook PC", "Lenovo ThinkPad T14 Gen 4".
function whoText(maker, model) {
  const name = makerName(maker);
  const m = D.ascii(model, 80);
  if (!m) return name;
  return m.toLowerCase().startsWith(name.toLowerCase() + ' ') ? m : name + ' ' + m;
}

const supportButton = (maker) => (MAKERS[maker] ? { label: 'Open ' + makerName(maker) + "'s support page", action: 'support', url: supportUrl(maker) } : null);
const LENOVO_NO_ADD = "Lenovo's package can only be installed, not unpacked, so get it from Lenovo's support page.";

// The words of one result card. o: { maker, model, mt, typed, family, title, version, size,
// libMajors, mode: 'stick'|'pc', hpPack (bool), choices: [{ label, token }], cachedOn (date) }.
// Returns { kind, cls, title, text, button, choices }.
function resultText(kind, o) {
  const x = o || {};
  const M = makerName(x.maker);
  const pc = x.mode === 'pc';
  const who = whoText(x.maker, x.model);
  const fam = FAMILY_NAME[x.family] || 'storage';
  const mfam = makerFamilyName(x.title, x.family);
  const typed = D.ascii(x.typed, 60);
  const canAdd = x.maker === 'dell' || x.maker === 'hp';
  const out = { kind, cls: 'result', title: '', text: '', button: null, choices: null };
  if (kind === 'covered') {
    out.cls = 'result result--ok';
    out.title = who + ': your stick already covers it';
    out.text = M + ' ships it with ' + fam + ', driver version ' + majorMinor(x.version) + '. ' + (pc ? 'Your storage drivers have ' : 'The stick has ') + fam + ' ' + D.joinAnd(x.libMajors || []) + ', so Windows Setup will see the drive.';
  } else if (kind === 'own') {
    out.cls = 'result result--warn';
    out.title = who + (x.maker === 'lenovo' && x.mt ? ' (' + x.mt + ')' : '') + ': ' + M + ' uses its own version';
    out.text = M + ' lists ' + mfam + ' ' + majorMinor(x.version) + ' for this model. ' + (pc ? 'Your ' : "The stick's ") + fam + ' drivers should still work';
    if (canAdd) { out.text += ", but you can add " + M + "'s own version too: " + mbText(x.size) + ', signed by ' + M + '.'; out.button = { label: 'Add ' + M + "'s driver", action: 'add' }; }
    else { out.text += '. ' + LENOVO_NO_ADD; out.button = supportButton(x.maker); }
  } else if (kind === 'missing') {
    out.cls = 'result result--warn';
    out.title = who + (x.maker === 'lenovo' && x.mt ? ' (' + x.mt + ')' : '') + ": the stick doesn't have this one";
    out.text = M + ' lists ' + mfam + ' ' + majorMinor(x.version) + ' for this model, and none of ' + (pc ? 'your storage drivers' : "the stick's drivers") + ' is made for its storage chip. ';
    if (canAdd) { out.text += 'Add ' + M + "'s driver: " + mbText(x.size) + ', signed by ' + M + '.'; out.button = { label: 'Add ' + M + "'s driver", action: 'add' }; }
    else { out.text += LENOVO_NO_ADD; out.button = supportButton(x.maker); }
  } else if (kind === 'nodriver') {
    out.title = who + ': no separate storage driver listed';
    out.text = M + " doesn't list a storage driver for this model, so Windows' own driver or " + (pc ? 'your storage drivers' : "the stick's drivers") + ' should see the drive.'
      + (x.maker === 'hp' && x.hpPack ? " HP's WinPE pack on the stick is HP's own storage set." : '')
      + " If Setup still can't, check the BIOS storage setting (read the warning below).";
  } else if (kind === 'nolist') {
    out.title = typed + ': not in a list TM Toolset can read';
    const first = ['acer', 'asus', 'msi'].includes(x.maker) || !x.maker ? "Acer, ASUS and MSI don't publish a list like this for most models." : M + " doesn't publish a list like this for most of these models.";
    out.text = first + " The stick's drivers cover almost every PC anyway. If Setup still can't see the drive, get the storage or \"IRST\" driver from the maker's support page.";
    out.button = supportButton(x.maker);
  } else if (kind === 'notfound') {
    out.title = typed + ": not found in " + M + "'s list";
    out.text = 'Check the model on the sticker underneath. For Lenovo, type the 4-character machine type (the start of "MTM", e.g. 21HD).';
    out.button = supportButton(x.maker);
  } else if (kind === 'notfound-any') {
    out.title = typed + ": not found in Dell's, HP's or Lenovo's lists";
    out.text = 'Check the model on the sticker underneath. For Lenovo, type the 4-character machine type (the start of "MTM", e.g. 21HD).';
  } else if (kind === 'choose') {
    out.title = 'More than one model matches';
    out.text = 'Choose yours:';
    out.choices = (x.choices || []).map((c) => ({ label: D.ascii(c.label, 100), token: c.token }));
  } else if (kind === 'addfail') {
    out.cls = 'result result--warn';
    out.title = who + ': nothing was added';
    out.text = M + "'s package can't be unpacked without installing it, so nothing was added. Get it from " + M + "'s support page.";
    out.button = supportButton(x.maker);
  } else if (kind === 'notinside') {
    out.cls = 'result result--warn';
    out.title = who + ': nothing was added';
    out.text = "TM Toolset couldn't find the storage driver inside " + M + "'s package, so nothing was added.";
  } else throw new Error('Unknown result kind: ' + kind);
  if (x.cachedOn) out.text += ' (using lists from ' + D.dayText(x.cachedOn) + ')';
  return out;
}

// The button label for one choice: Lenovo adds the processor and machine types.
function choiceLabel(match) {
  const c = match.candidate || {};
  if (c.maker === 'lenovo' && Array.isArray(c.types)) return match.name + ' (' + (c.arch ? c.arch + ', ' : '') + c.types.join('/') + ')';
  return match.name;
}

module.exports = { MAKERS, BAD_QUERY, cleanQuery, makerOf, lookupPlan, matchModels, familyOfDriver, coverage, resultText, supportUrl, makerFamilyName, whoText, choiceLabel, mbText };
