'use strict';

// TMEta — honest, per-machine time-remaining estimates for stepped jobs.
//
// It learns how long each numbered step takes ON THIS MACHINE and only shows a
// "time left" once it has at least one completed run to go on; the first run
// shows elapsed time only. Durations are kept as an exponential moving average
// per step index in localStorage, so a slow HDD or a huge event log is learned
// after a run or two instead of being guessed. All state is per feature key
// ('scan', 'inform', …). Never throws: storage is wrapped, and a step/total
// mismatch (e.g. after an app update changes the step count) resets cleanly.
(function () {
  const PREFIX = 'tmEta:';
  const ALPHA = 0.4; // weight given to the newest run in the moving average
  const nowDefault = () => Date.now();

  // In-flight runs, keyed by feature. Not persisted — only completed-run
  // averages are stored.
  const runs = {};

  function load(key) {
    try {
      return JSON.parse(localStorage.getItem(PREFIX + key) || 'null');
    } catch {
      return null;
    }
  }
  function save(key, obj) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(obj));
    } catch {
      /* storage blocked/full — estimates just won't improve; never fatal */
    }
  }

  function begin(key, nowMs) {
    const t = nowMs != null ? nowMs : nowDefault();
    runs[key] = { startedAt: t, total: null, lastStepAt: t, lastIndex: 0, durations: {} };
  }

  function estimateAt(key, index, total, t) {
    const r = runs[key];
    const elapsedMs = r ? t - r.startedAt : 0;
    const hist = load(key);
    let remainingMs = null;
    const tot = total || (hist && hist.total) || (r && r.total);
    if (hist && hist.steps && hist.runs > 0 && tot && (total == null || hist.total === total)) {
      let rem = 0;
      for (let k = index; k <= tot; k++) {
        const ema = hist.steps[k];
        if (ema != null) rem += ema;
      }
      const inStep = r ? t - r.lastStepAt : 0; // time already spent in the current step
      remainingMs = Math.max(0, Math.round(rem - inStep));
    }
    return { elapsedMs, remainingMs };
  }

  // Mark that step `index` (1-based) has STARTED, with `total` steps in the run.
  // Records the duration of the step that just finished. Returns
  // { elapsedMs, remainingMs|null }.
  function step(key, index, total, nowMs) {
    const t = nowMs != null ? nowMs : nowDefault();
    let r = runs[key];
    if (!r) {
      begin(key, t);
      r = runs[key];
    }
    if (total) r.total = total;
    if (index > r.lastIndex) {
      if (r.lastIndex >= 1) {
        // the step that was running (lastIndex) just ended
        r.durations[r.lastIndex] = (r.durations[r.lastIndex] || 0) + (t - r.lastStepAt);
      }
      r.lastStepAt = t;
      r.lastIndex = index;
    }
    return estimateAt(key, index, total, t);
  }

  // Current estimate without advancing a step — for a per-second ticker.
  function estimate(key, nowMs) {
    const r = runs[key];
    const t = nowMs != null ? nowMs : nowDefault();
    if (!r) return { elapsedMs: 0, remainingMs: null };
    return estimateAt(key, r.lastIndex || 1, r.total, t);
  }

  // Run finished successfully — fold this run's per-step durations into the
  // stored moving average so future runs can estimate.
  function end(key, nowMs) {
    const r = runs[key];
    if (!r) return;
    const t = nowMs != null ? nowMs : nowDefault();
    if (r.lastIndex >= 1) {
      r.durations[r.lastIndex] = (r.durations[r.lastIndex] || 0) + (t - r.lastStepAt);
    }
    const total = r.total || r.lastIndex;
    if (total) {
      const hist = load(key);
      let steps = {};
      let runCount = 0;
      if (hist && hist.total === total && hist.steps) {
        steps = Object.assign({}, hist.steps);
        runCount = hist.runs || 0;
      }
      for (let k = 1; k <= total; k++) {
        const d = r.durations[k];
        if (d == null) continue;
        steps[k] = steps[k] == null ? d : Math.round(ALPHA * d + (1 - ALPHA) * steps[k]);
      }
      save(key, { total, steps, runs: runCount + 1 });
    }
    delete runs[key];
  }

  // Discard an in-flight run without learning from it (cancel / error), so a
  // partial or abandoned run never poisons the averages.
  function abort(key) {
    delete runs[key];
  }

  function hasHistory(key, total) {
    const hist = load(key);
    return !!(hist && hist.steps && (hist.runs || 0) > 0 && (total == null || hist.total === total));
  }

  // "45s" / "1m 20s" / "2m".
  function fmt(ms) {
    if (ms == null) return '';
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem ? m + 'm ' + rem + 's' : m + 'm';
  }

  window.TMEta = { begin, step, estimate, end, abort, hasHistory, fmt };
})();
