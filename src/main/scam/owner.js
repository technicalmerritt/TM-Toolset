'use strict';

// Scam recovery: whose is it?
//
// Pure functions, no I/O. Every remote tool found gets one owner label from
// schema.OWNER_LABELS. A label changes nothing on the PC.
//
// The rules (ownagent.md with the verifier's corrections, OWN-01 to OWN-11):
//
//   * The default is always 'not-recognised'. Nothing leaves it without a
//     matched identity or a person's choice.
//   * "Is Syncro" is not "is ours": scammers have used Syncro itself. A Syncro
//     agent is ours only when the MAIN PROCESS says the account it reports to
//     is the shop's. This file is handed that answer as true / false / null.
//     It never sees, reads, compares or returns the account name.
//   * A live Syncro agent whose account did NOT match is its own state,
//     "someone else's Syncro", and is always high severity.
//   * A Syncro registry key with no service is a leftover, not a live agent
//     (the uninstaller leaves the key behind).
//   * Splashtop Streamer looks the same whoever installed it. It is ours only
//     by association: our Syncro agent is here and matched, and the Streamer
//     was first seen before the chosen date and not before our agent arrived.
//   * Anything first seen on or after the chosen date is never labelled ours
//     automatically, whatever it matches. A person has to say so.
//   * "Ours" covers only what the label was based on. A copy of the tool that
//     was downloaded, or is running from a folder our agent does not install
//     to, since the chosen date is not ours by association (Splashtop SOS
//     beside our Streamer): the tool goes back to 'not-recognised'.
//   * A Syncro row with no registry settings has no account to compare, so no
//     answer from main can make it ours.
//   * The technician can change any label. The change is recorded with who,
//     when and a typed reason, and is kept for this job only.
//
// What this file cannot do yet (said plainly in the labels it gives):
//   * Splashtop's own log is not read by any collector, so a Streamer that was
//     re-pointed to another account cannot be told apart (caveat
//     'splashtop-log-not-read'). The verifier wants "cannot confirm" in that
//     case; the label says "by association" and carries the caveat. Reading
//     that log is owed (FOLLOWUPS 41).
//   * Work-managed PCs and PC makers' support tools are not detected: those
//     two labels are only ever set by a person.

const S = require('./schema.js');

const DAY = 86400000;
const HOUR = 3600000;

// Numbers the owner will want to tune, all in one place.
const OWNER_RULES = Object.freeze({
  // "Well before the chosen date": a tool first seen at least this many days
  // before it, and not used since, is suggested as the customer's own or old.
  oldMarginDays: 30,
  // Splashtop may show a first date slightly earlier than our Syncro agent's
  // (day-precision dates, installer order). Earlier than this and it was here
  // before our agent, so it is not ours by association.
  splashtopHoursBeforeSyncro: 24,
  // An override needs a typed reason at least this long.
  minReasonLength: 3,
  maxReasonLength: 300,
});

const OWNER_TEXT = Object.freeze({
  ours: 'Ours',
  'customers-own': 'Customer\'s own',
  work: 'Work or employer',
  'makers-support-tool': 'Maker\'s support tool',
  old: 'Old, nobody\'s',
  'not-recognised': 'Not recognised',
});

// What a Syncro agent on this PC turned out to be. Worst first: when the two
// registry views disagree the worse one wins.
const SYNCRO_STATES = Object.freeze(['someone-elses', 'cannot-tell', 'leftover-someone-elses', 'ours', 'leftover-ours', 'leftover']);

const SYNCRO_TEXT = Object.freeze({
  ours: 'This Syncro agent reports to our Syncro account.',
  'someone-elses': 'A Syncro agent on this PC reports to a different Syncro account. It is not ours. Scammers have used Syncro itself, so treat it as theirs until shown otherwise.',
  'cannot-tell': 'A Syncro agent is on this PC and we cannot tell whose it is. Add the shop\'s Syncro subdomain in Settings > Connections and scan again.',
  leftover: 'Syncro settings are left on this PC but no Syncro service is installed. It is a leftover, not a working agent.',
  'leftover-ours': 'Settings from our Syncro agent are left on this PC but no Syncro service is installed. It is a leftover, not a working agent.',
  'leftover-someone-elses': 'Settings from a Syncro agent that reported to a different Syncro account are left on this PC. No Syncro service is installed now, so it is a leftover: someone else\'s agent was here.',
});

function asMatched(v) {
  return v === true ? true : v === false ? false : null;
}

/**
 * The state of one remote.syncro row.
 * @param {object} row       a syncro row; only regView, serviceNames and serviceRunning are read
 * @param {boolean|null} matched  main's answer for this row: true = the account is ours,
 *                                false = it is some other account, null = could not compare
 *                                (no subdomain saved in Settings, or none on the PC)
 */
function syncroRowState(row, matched) {
  const r = row && typeof row === 'object' ? row : {};
  const live = Array.isArray(r.serviceNames) && r.serviceNames.length > 0;
  // No registry settings = no account on the PC to compare: whatever answer
  // was handed in was not about this row (OWN-02).
  const m = r.regView === 'none' ? null : asMatched(matched);
  if (!live) return m === false ? 'leftover-someone-elses' : m === true ? 'leftover-ours' : 'leftover';
  return m === true ? 'ours' : m === false ? 'someone-elses' : 'cannot-tell';
}

/**
 * The state of Syncro on this PC as a whole.
 * @param {object[]} rows  remote.syncro rows (may be empty)
 * @param {boolean|null|Object<string, boolean|null>} matched  one answer for every row, or one per regView
 *   ({ HKLM32: true, HKLM64: false }). Anything that is not true or false counts as "could not compare".
 * @param {{seenElsewhere?: boolean}} [opts]
 *   seenElsewhere = Syncro's files or services were found by other checks (so "no rows" cannot mean "no Syncro").
 * @returns {{state: string|null, text: string|null, live: boolean, running: boolean, runningKnown: boolean, rowStates: string[]}}
 *   running = a row says its service is running. runningKnown = some row says either way
 *   (serviceRunning is null when the collector could not ask Windows).
 */
function syncroState(rows, matched, opts) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  const per = (row) => (matched && typeof matched === 'object' ? matched[row.regView] : matched);
  const rowStates = list.map((row) => syncroRowState(row, per(row)));
  let state = null;
  for (const s of SYNCRO_STATES) if (rowStates.includes(s)) { state = s; break; }
  const o = opts || {};
  // Syncro was found some other way but its own check gave nothing we can use:
  // never a silent pass.
  if (!state && o.seenElsewhere) state = 'cannot-tell';
  const live = list.some((r) => Array.isArray(r.serviceNames) && r.serviceNames.length > 0) || (!list.length && !!o.seenElsewhere);
  return { state, text: state ? SYNCRO_TEXT[state] : null, live, running: list.some((r) => r.serviceRunning === true), runningKnown: list.some((r) => typeof r.serviceRunning === 'boolean'), rowStates };
}

function ms(utc) {
  return S.isIsoUtc(utc) ? Date.parse(utc) : null;
}

/**
 * The owner label for one remote tool found on this PC.
 *
 * @param {object} facts
 * @param {string} facts.tool            the tool id from the tool list ('syncro', 'splashtop', 'teamviewer' ...)
 * @param {string|null} [facts.ownerCheck]  the tool list's ownerCheck ('syncro' for the Syncro agent)
 * @param {'before'|'inside'|'unknown'} facts.timing   from timeline.firstSeen
 * @param {string|null} [facts.firstSeenUtc]
 * @param {string} facts.sinceUtc        the chosen date
 * @param {boolean} [facts.usedInWindow] it ran, or a session shows, on or after the chosen date
 * @param {boolean} [facts.possiblyUsed] its own log was written to since the chosen date but could not be
 *        fully read or dated, so "not used since" cannot be said
 * @param {boolean} [facts.strayCopy]    a copy of it was downloaded since the chosen date, or is running from a
 *        folder users can write to: evidence that an "ours by association" label does not cover
 * @param {{state: string|null, timing?: string, firstSeenUtc?: string|null}} [facts.syncro]
 *        the Syncro agent on this PC: syncroState().state plus when it was first seen
 * @returns {{owner: string, ownerText: string, auto: boolean, basis: string, suggestion: string|null,
 *            syncroState: string|null, highSeverity: boolean, why: string[], caveats: string[], override: null}}
 */
function labelTool(facts) {
  const f = facts && typeof facts === 'object' ? facts : {};
  const timing = f.timing === 'before' || f.timing === 'inside' ? f.timing : 'unknown';
  const syncro = f.syncro && typeof f.syncro === 'object' ? f.syncro : { state: null };
  const label = {
    owner: S.DEFAULT_OWNER, ownerText: OWNER_TEXT[S.DEFAULT_OWNER], auto: true, basis: 'default', suggestion: null,
    syncroState: null, highSeverity: false, why: [], caveats: [], override: null,
  };
  const set = (owner, basis) => { label.owner = owner; label.ownerText = OWNER_TEXT[owner]; label.basis = basis; };

  if (f.ownerCheck === 'syncro' || f.tool === 'syncro') {
    const state = SYNCRO_STATES.includes(syncro.state) ? syncro.state : 'cannot-tell';
    label.syncroState = state;
    label.why.push(SYNCRO_TEXT[state]);
    if (state === 'ours') {
      if (timing === 'inside') {
        label.basis = 'account-matches-but-new';
        label.suggestion = 'ours';
        label.why.push('It first appeared on or after the chosen date, so it is not marked as ours automatically. If we installed it during this job, mark it as ours and say so.');
      } else {
        set('ours', 'syncro-account-matched');
      }
    } else if (state === 'someone-elses') {
      label.basis = 'syncro-account-differs';
      label.highSeverity = true;
    } else if (state === 'cannot-tell') {
      label.basis = 'syncro-account-not-compared';
    } else {
      label.basis = 'syncro-leftover';
    }
    return label;
  }

  if (f.tool === 'splashtop') {
    if (syncro.state === 'ours' && syncro.timing !== 'inside') {
      const mine = ms(f.firstSeenUtc);
      const theirs = ms(syncro.firstSeenUtc);
      if (timing !== 'before') {
        label.basis = 'splashtop-date-not-before';
        label.suggestion = 'ours';
        label.why.push(timing === 'inside'
          ? 'Our Syncro agent is on this PC and it installs Splashtop, but this Splashtop first appeared on or after the chosen date, so we cannot say it is ours. Syncro does reinstall Splashtop from time to time: check before deciding.'
          : 'Our Syncro agent is on this PC and it installs Splashtop, but we could not date this Splashtop, so we cannot say it is ours.');
      } else if (mine === null || theirs === null) {
        label.basis = 'splashtop-dates-missing';
        label.suggestion = 'ours';
        label.why.push('Our Syncro agent is on this PC and it installs Splashtop, but we could not compare their dates, so we cannot say this Splashtop is ours.');
      } else if (mine < theirs - OWNER_RULES.splashtopHoursBeforeSyncro * HOUR) {
        label.basis = 'splashtop-older-than-our-agent';
        label.why.push('This Splashtop was on the PC before our Syncro agent was installed, so someone else put it there.');
      } else if (f.strayCopy) {
        // Our agent installs the Streamer into Program Files. It never
        // downloads a copy into the customer's folders (OWN-01).
        label.basis = 'splashtop-copy-not-from-our-agent';
        label.suggestion = 'ours';
        label.why.push('Our Syncro agent is on this PC and it installs Splashtop, but another copy of Splashtop was downloaded or run from the customer\'s own folders since the chosen date. Our agent does not do that, so we cannot say this is ours. Ask the customer who told them to download it.');
      } else {
        set('ours', 'with-our-syncro');
        label.why.push('Splashtop came with our Syncro agent: it was installed with it, before the chosen date.');
        label.caveats.push('splashtop-log-not-read');
        label.why.push('We have not read Splashtop\'s own log, so we cannot rule out that it was later connected to another account as well.');
      }
    } else if (syncro.state === 'ours') {
      label.basis = 'our-syncro-is-new';
      label.why.push('Splashtop often comes with a Syncro agent, but the Syncro agent on this PC is itself not confirmed as ours yet.');
    } else if (syncro.state === 'someone-elses' || syncro.state === 'leftover-someone-elses') {
      label.basis = 'with-someone-elses-syncro';
      label.why.push('A Syncro agent that is not ours is or was on this PC, and Syncro installs Splashtop. This Splashtop may belong to that account.');
    }
    return label;
  }

  // Everything else: the app only suggests. A person decides.
  const first = ms(f.firstSeenUtc);
  const since = ms(f.sinceUtc);
  if (timing === 'before' && first !== null && since !== null) {
    if (f.usedInWindow) {
      label.suggestion = 'ask-who-used-it';
      label.why.push('It was here before the chosen date and was used since. Ask the customer who uses it, and whether that was them.');
    } else if (f.possiblyUsed) {
      label.suggestion = 'ask-who-used-it';
      label.why.push('It was here before the chosen date. Its own log has been written to since, but we could not read when, so it may have been used since. Ask the customer who uses it, and whether they used it in that time.');
    } else if (since - first >= OWNER_RULES.oldMarginDays * DAY) {
      label.suggestion = 'customers-own-or-old';
      label.why.push('It has been here since well before the chosen date and shows no use since. Ask the customer: "Do you use this?" If yes it is theirs; if not it is old and worth removing.');
    }
  }
  return label;
}

/**
 * The technician changes a label. Any label may be changed to any other; the
 * change is recorded with a typed reason. Nothing is remembered beyond the
 * job: the caller keeps the override in the job record and passes it back in.
 *
 * @param {object} label      what labelTool returned
 * @param {{owner: string, reason: string, by?: string, atUtc?: string}} override
 * @param {{timing?: string}} [ctx]  the finding's timing, so a tool kept although it arrived in the period says so
 * @returns {{ok: true, label: object}|{ok: false, error: string}}
 */
function applyOverride(label, override, ctx) {
  const o = override && typeof override === 'object' ? override : {};
  if (!label || typeof label !== 'object') return { ok: false, error: 'There is no label to change.' };
  if (!S.OWNER_LABELS.includes(o.owner)) return { ok: false, error: 'Choose one of: ' + S.OWNER_LABELS.map((k) => OWNER_TEXT[k]).join(', ') + '.' };
  const reason = typeof o.reason === 'string' ? o.reason.replace(/\s+/g, ' ').trim() : '';
  if (reason.length < OWNER_RULES.minReasonLength) return { ok: false, error: 'Type a short reason for the change. It is kept with this job and printed on the report.' };
  if (reason.length > OWNER_RULES.maxReasonLength) return { ok: false, error: 'The reason is too long. Keep it under ' + OWNER_RULES.maxReasonLength + ' characters.' };
  if (o.atUtc != null && !S.isIsoUtc(o.atUtc)) return { ok: false, error: 'The time of the change could not be read.' };

  const insideWindow = !!ctx && ctx.timing === 'inside';
  const keeps = o.owner !== 'not-recognised' && o.owner !== 'old';
  const contradicts = [];
  if (o.owner === 'ours' && (label.syncroState === 'someone-elses' || label.syncroState === 'leftover-someone-elses')) contradicts.push('syncro-account-differs');
  if (o.owner !== 'ours' && label.syncroState === 'ours' && label.owner === 'ours') contradicts.push('syncro-account-is-ours');

  const why = label.why.slice();
  why.push('Marked as "' + OWNER_TEXT[o.owner] + '" by ' + (typeof o.by === 'string' && o.by.trim() ? o.by.trim().slice(0, 60) : 'the technician') + '. Reason given: ' + reason);
  if (insideWindow && keeps) why.push('It first appeared on or after the chosen date. Scammers often tell people to keep the program they installed. Keep it only if the customer can say who uses it and why.');
  if (contradicts.includes('syncro-account-differs')) why.push('This does not agree with what the PC says: the agent reports to a different Syncro account.');
  if (contradicts.includes('syncro-account-is-ours')) why.push('This does not agree with what the PC says: the agent reports to our Syncro account.');

  return {
    ok: true,
    label: Object.assign({}, label, {
      owner: o.owner,
      ownerText: OWNER_TEXT[o.owner],
      auto: false,
      basis: 'technician',
      highSeverity: label.highSeverity && o.owner === 'not-recognised',
      why,
      caveats: label.caveats.slice(),
      override: {
        from: label.owner,
        to: o.owner,
        reason,
        by: typeof o.by === 'string' && o.by.trim() ? o.by.trim().slice(0, 60) : null,
        atUtc: o.atUtc || null,
        insideWindow,
        keptAlthoughNew: insideWindow && keeps,
        contradicts,
      },
    }),
  };
}

/** How many tools carry each label, for logs and Syncro notes (counts only, never names). */
function countOwners(findings) {
  const out = Object.fromEntries(S.OWNER_LABELS.map((k) => [k, 0]));
  for (const f of Array.isArray(findings) ? findings : []) {
    const owner = f && f.owner && typeof f.owner === 'object' ? f.owner.owner : null;
    if (owner && Object.prototype.hasOwnProperty.call(out, owner)) out[owner] += 1;
  }
  return out;
}

module.exports = {
  OWNER_RULES, OWNER_TEXT, SYNCRO_STATES, SYNCRO_TEXT,
  syncroRowState, syncroState, labelTool, applyOverride, countOwners,
};
