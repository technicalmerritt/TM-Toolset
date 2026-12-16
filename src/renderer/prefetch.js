'use strict';

// Background prefetch manager.
//
// The frustration this solves: opening almost any tab used to show a spinner
// while its data loaded on demand. Right after the window paints, this warms a
// small set of READ-ONLY tab data-loads in the background so that opening those
// tabs shows data immediately. Each result is cached by key; the owning tab
// adopts the warm result via TMPrefetch.take(key) instead of re-fetching.
//
// SAFETY: only cheap, read-only reads are ever warmed here. Heavy or stateful
// operations (the full Issue Scanner, driver scans, anything that writes to or
// reboots the machine, or anything that needs an active ticket) are NEVER
// prefetched — they stay manual, exactly as before.
(function () {
  const cache = new Map(); // key -> Promise (consumed once, by the owning tab)
  // The FIRST read of each key since the app opened, never consumed. The
  // customer report's "before" readings come from here (job-record.js), so a
  // tab taking its warm result, or a Refresh, cannot replace what the PC was
  // like when it came in with a reading taken after the work.
  const first = new Map(); // key -> { p, at }

  const API = {
    // Begin warming `key` using `fn` (which returns a Promise). Idempotent: a
    // second warm for a key already in flight/done returns the same promise.
    warm(key, fn) {
      if (cache.has(key)) return cache.get(key);
      let p;
      try {
        p = Promise.resolve().then(fn);
      } catch (e) {
        p = Promise.reject(e);
      }
      // Swallow unhandled-rejection noise; take() still surfaces the same error
      // to the tab, whose Retry button then does a fresh fetch.
      p.catch(() => {});
      cache.set(key, p);
      if (!first.has(key)) {
        // doneAt: when the read came back, so the job can tell whether a change
        // was made before or after it (job-record.js).
        const f = { p, at: Date.now(), doneAt: 0 };
        const fin = () => { f.doneAt = Date.now(); };
        p.then(fin, fin);
        first.set(key, f);
      }
      return p;
    },
    // The first read of `key` in this app session, when it started and when it
    // came back (0 while it is still running), or null. Never removes anything
    // (take() is unaffected).
    peekFirst(key) {
      const f = first.get(key);
      return f ? { p: f.p, at: f.at, get doneAt() { return f.doneAt; } } : null;
    },
    // When this window was opened (the app's launch, for the job's "before").
    sessionStart: Date.now(),
    // Hand the warm promise to the owning tab, ONCE. After this a later load
    // (e.g. the tab's Refresh button) falls through to a fresh fetch.
    take(key) {
      const p = cache.get(key);
      if (p) cache.delete(key);
      return p || null;
    },
    has(key) {
      return cache.has(key);
    },
  };
  window.TMPrefetch = API;

  // The warm queue — read-only reads only, in priority order. Each job names the
  // IPC call it makes and a human label for the top-bar activity pill. Guarded
  // so a missing preload API or a single failure never stalls the rest.
  function jobs() {
    const list = [];
    if (window.inform && window.inform.runFast) {
      // Fast hardware/OS pass first, so opening Information paints the specs
      // the instant the tab is clicked, before the full run has finished.
      list.push({ key: 'informFast', tab: 'information', label: 'Reading hardware', fn: () => window.inform.runFast() });
    }
    if (window.inform && window.inform.run) {
      // Full pass — the slowest spinner; warmed right after the fast one.
      list.push({ key: 'inform', tab: 'information', label: 'Gathering system information', fn: () => window.inform.run() });
    }
    if (window.privacy && window.privacy.scan) {
      list.push({ key: 'privacy', tab: 'privacy', label: 'Checking privacy settings', fn: () => window.privacy.scan() });
    }
    if (window.debloat && window.debloat.list) {
      list.push({ key: 'debloat', tab: 'debloat', label: 'Listing installed apps', fn: () => window.debloat.list() });
    }
    return list;
  }

  async function runQueue() {
    for (const job of jobs()) {
      const id = 'prefetch:' + job.key;
      if (window.TMActivity) window.TMActivity.start(id, job.label, job.tab);
      try {
        await API.warm(job.key, job.fn);
      } catch {
        /* the owning tab retries on open */
      }
      if (window.TMActivity) window.TMActivity.end(id);
    }
  }

  // Wait for the window to actually paint before warming, so prefetch never
  // delays first paint — the whole point of doing this in the background.
  window.addEventListener('load', () => {
    setTimeout(runQueue, 1000);
  });
})();
