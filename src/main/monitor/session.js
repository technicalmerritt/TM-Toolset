'use strict';
// Header monitor: a second user of the one reader.
//
// The Low-spec PC idle reading needs the same disk and program readings the
// header monitor takes, also while the monitor is switched off. There must
// never be two readers, so this file lets two users share the one:
//
//   the engine     start / stop / setPaused / setProcs, exactly as before
//   a session      open() ... close(): while one is open the reader runs,
//                  is not paused, and reads the program list
//
// The reader gets the union of what the two want. With no session open every
// call from the engine is passed straight through, so the monitor behaves as
// it did. A session never switches the monitor on: the engine ignores
// readings while it is off, so the chip stays as the technician left it.
//
//   const shared = createShared(reader)
//   shared.forEngine          give this to createEngine() in place of the reader
//   shared.fanSample(raw)     call for every reading the reader sends
//   shared.open({ onSample }) -> { close(), check(), setOwnPids(list), status(), hasChild() } or null
//   shared.count()            sessions open now
//
// onSample gets a small cleaned copy, never the raw line:
//   { disks: [{ letters: ['C:'], pct }], procCount: number | null,
//     rows: [{ exe, count, cpuPct, memMB, kind }] | null }
// rows is null on a reading without the program list.

const programs = require('./programs');

function narrow(raw) {
  const c = programs.cleanSample(raw);
  if (!c) return null;
  const out = { disks: c.disks.map((d) => ({ letters: d.letters.slice(), pct: d.pct })), procCount: null, rows: null };
  if (c.procs) {
    const total = c.procs.total;
    out.procCount = total && Number.isInteger(total.count) && total.count > 0 ? total.count : null;
    out.rows = programs.toRows(c.procs).map((r) => ({ exe: r.exe, count: r.count, cpuPct: r.cpuPct, memMB: r.memMB, kind: r.kind }));
  }
  return out;
}

function createShared(reader) {
  const eng = { wanted: false, paused: false, procs: false };
  const sessions = new Set();
  const open = () => sessions.size > 0;

  const forEngine = {
    start() { eng.wanted = true; if (!open()) reader.start(); },
    stop() { eng.wanted = false; eng.paused = false; eng.procs = false; if (!open()) reader.stop(); },
    setPaused(on) { eng.paused = !!on; if (!open()) reader.setPaused(on); },
    setProcs(on) { eng.procs = !!on; if (!open()) reader.setProcs(on); },
    setOwnPids(list) { reader.setOwnPids(list); },
    check() { reader.check(); },
    status: () => reader.status(),
    hasChild: () => reader.hasChild(),
    hasControl: () => (typeof reader.hasControl === 'function' ? reader.hasControl() : false),
    attempts: () => (typeof reader.attempts === 'function' ? reader.attempts() : 0),
  };

  function fanSample(raw) {
    if (!open()) return;
    let s = null;
    try { s = narrow(raw); } catch { s = null; }
    if (!s) return;
    for (const one of Array.from(sessions)) { try { one.onSample(s); } catch { /* one listener never stops another */ } }
  }

  function openSession(opts) {
    const o = opts || {};
    const one = { onSample: typeof o.onSample === 'function' ? o.onSample : () => {} };
    sessions.add(one);
    // start() does nothing while the reader is already wanted.
    reader.start();
    reader.setPaused(false);
    reader.setProcs(true);
    let closed = false;
    return {
      close() {
        if (closed) return;
        closed = true;
        sessions.delete(one);
        if (open()) return;
        // Back to exactly what the engine last asked for.
        if (!eng.wanted) { try { reader.stop(); } catch { /* nothing to stop */ } return; }
        reader.setProcs(eng.procs);
        reader.setPaused(eng.paused);
      },
      // The reader has no timer of its own: whoever uses it calls check().
      check() { if (!closed) reader.check(); },
      setOwnPids(list) { if (!closed) reader.setOwnPids(list); },
      status: () => reader.status(),
      hasChild: () => reader.hasChild(),
    };
  }

  return { forEngine, fanSample, open: openSession, count: () => sessions.size };
}

module.exports = { createShared, narrow };
