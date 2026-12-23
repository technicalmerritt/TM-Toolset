'use strict';
// The last Recent Problems and Crash Analysis results, kept in main (memory
// only) so Ask Claude builds its text from main's own copy. The page never
// sends results back: it only says which of the two to include.

const PAGE_TEXT = 180;   // what the page gets of each source's message; the kept copy has it all
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// A list of one can come back from PowerShell as the thing itself.
const listOf = (v) => (Array.isArray(v) ? v : isObj(v) ? [v] : []);

function shorten(text) {
  const s = String(text == null ? '' : text);
  if (s.length <= PAGE_TEXT) return s;
  const c = s.charCodeAt(PAGE_TEXT - 1);   // never half of a two-part character
  return s.slice(0, c >= 0xD800 && c <= 0xDBFF ? PAGE_TEXT - 1 : PAGE_TEXT);
}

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
      if (!isObj(data) || !listOf(data.sources).length) return data;
      return Object.assign({}, data, { sources: listOf(data.sources).map((s) => (isObj(s) ? Object.assign({}, s, { text: shorten(s.text) }) : s)) });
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
