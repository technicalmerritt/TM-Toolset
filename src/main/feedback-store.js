'use strict';
// The technician's feedback notes (feedback.json in the data folder).
//
// Two parts of the app change this file: the feedback handlers in main.js (add,
// update, remove) and Settings > Data on this stick (stickdata.js), which can
// delete notes. Every change goes through serial() below, one at a time, so a
// note added while a delete is running cannot bring deleted notes back, and two
// quick adds cannot lose one. The file is written to a temporary file first and
// then renamed over the old one, so it is never left half-written.
//
// Nothing here logs; the callers log counts only.

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = 'feedback.json';

// One queue for the whole app (this module is loaded once per process).
let chain = Promise.resolve();
function serial(fn) {
  const run = chain.then(fn, fn);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

function fileIn(dir) { return path.join(dir, FILE); }

// The file's contents, or { items: [] } when it is missing or cannot be read
// (the same as the handlers in main.js have always done).
async function read(dir) {
  try { return JSON.parse(await fsp.readFile(fileIn(dir), 'utf8')); } catch { return { items: [] }; }
}

// Temp name matches the pattern stickdata.js allows for this file (feedback.json.tmp-...).
async function write(dir, data) {
  const full = fileIn(dir);
  const tmp = full + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
  try {
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fsp.rename(tmp, full);
  } catch (e) {
    try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

// ---- What the feedback:* handlers do (same replies as before) ----
function add(dir, args, now) {
  return serial(async () => {
    const d = await read(dir); if (!Array.isArray(d.items)) d.items = [];
    const at = Number.isFinite(now) ? now : Date.now();
    const item = {
      id: 'fb' + at.toString(36) + Math.random().toString(36).slice(2, 6),
      type: (args && args.type) === 'idea' ? 'idea' : 'bug',
      text: String((args && args.text) || '').trim(),
      audio: (args && args.audio) ? String(args.audio) : '',
      where: String((args && args.where) || '').trim(),
      status: 'open',
      created: new Date(at).toISOString(),
    };
    if (!item.text && !item.audio) return { ok: false, error: 'empty' };
    d.items.unshift(item); await write(dir, d);
    return { ok: true, item };
  });
}

function update(dir, args) {
  return serial(async () => {
    const d = await read(dir); const it = (d.items || []).find((x) => x.id === (args && args.id));
    if (!it) return { ok: false, error: 'not-found' };
    if (args.text != null) it.text = String(args.text).trim();
    if (args.type) it.type = args.type === 'idea' ? 'idea' : 'bug';
    if (args.status) it.status = args.status === 'done' ? 'done' : 'open';
    await write(dir, d); return { ok: true, item: it };
  });
}

// Removes the note only; the caller deals with its voice memo.
function remove(dir, args) {
  return serial(async () => {
    const d = await read(dir); const before = (d.items || []).length;
    d.items = (d.items || []).filter((x) => x.id !== (args && args.id));
    await write(dir, d);
    return { ok: true, removed: before - d.items.length };
  });
}

module.exports = { serial, read, write, add, update, remove, FILE };
