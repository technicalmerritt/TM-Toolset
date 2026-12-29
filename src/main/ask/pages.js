'use strict';
// The last Recent Problems and Crash Analysis results, kept in main (memory
// only) so Ask Claude builds its text from main's own copy. The page never
// sends results back: it only says which to include.
//
// The third page, Performance, is not kept here. The header monitor holds its
// own readings in main (monitor/engine.js askSnapshot), and ask-ipc.js asks it
// for a fresh copy each time a question is put together.

const { forPage } = require('../diagnose/events');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// A list of one can come back from PowerShell as the thing itself.
const listOf = (v) => (Array.isArray(v) ? v : isObj(v) ? [v] : []);

function create(now) {
  const clock = typeof now === 'function' ? now : Date.now;
  const kept = { events: null, crash: null };
  const usable = (data) => isObj(data) && data.ok !== false;
  const keep = (id, data) => { kept[id] = usable(data) ? { data, at: clock() } : null; };
  const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const countOf = {
    events: (d) => (listOf(d.categories).length ? listOf(d.categories).reduce((n, c) => n + num(c && c.count), 0) : num(d.total)),
    crash: (d) => {
      return listOf(d.dumps).length || listOf(d.events).filter((e) => e && e.kind === 'bugcheck').length;
    },
  };
  return {
    // Keeps the full result and returns the copy for the page, with short texts.
    keepEvents(data) {
      keep('events', data);
      return forPage(data);
    },
    keepCrash(data) { keep('crash', data); return data; },
    clear(id) { if (id === 'events' || id === 'crash') kept[id] = null; },
    get(id) { return id === 'events' || id === 'crash' ? kept[id] : null; },
    summary() {
      const one = (id) => (kept[id] ? { at: new Date(kept[id].at).toISOString(), count: countOf[id](kept[id].data) } : null);
      return { events: one('events'), crash: one('crash') };
    },
  };
}

module.exports = { create };
