'use strict';

// Scam recovery: the Syncro gate.
//
// THE one question other code asks before anything goes to Syncro:
//   mayPostForJob(store, jobId)            for the scam job's own note
//   mayPostForPc(store, { computerName })  for every OTHER tab, for this PC
// Both answer { allowed: boolean, why: string } and never throw. Anything
// missing, unreadable or unexpected is "not allowed" (fail closed).
//
// Owner decisions this follows (actions-schema.js section 5):
//   - Nothing is sent to Syncro while a scam job for this PC is open, or while
//     any scam job on the stick cannot be read (it might be for this PC).
//   - Once the job is marked clean: ONE private note, counts only, sent once.
//   - A closed job sends nothing.
//
// The note is built from numbers only (A.SYNCRO_NOTE_COUNTS) and fixed words.
// No account name, path, program name, computer name, date or free text can
// get into it: buildNote takes nothing but the ten counts, and a test compares
// every note with the fixed template.
//
// Nothing is logged. NOTHING HERE HAS RUN ON WINDOWS, and nothing calls it yet.
//
// ---------------------------------------------------------------------------
// WHERE THE APP WRITES TO SYNCRO TODAY (read from the code on feat/scam, not
// changed). The wiring stage must make every one of these ask mayPostForPc
// (or, for the scam note, go through sendNoteOnce) in MAIN, before the
// request is made. The renderer cannot be trusted to ask, so the gate belongs
// in the main-process handlers; the renderer lines show which screens will
// then see a refusal and need a plain message.
//
// src/main/main.js (IPC handlers that write to Syncro)
//   6145  ipcMain.handle('syncro:postScan')      -> syncro.postComment at 6152 (Issue Scan note)
//   6163  ipcMain.handle('syncro:postNote')      -> syncro.postComment at 6166 (every tab's note: the main choke point)
//   6176  ipcMain.handle('syncro:upsertProduct') -> syncro.upsertProduct at 6179
//   6196  ipcMain.handle('syncro:addTicketPart') -> quote-check.js ticketPartHandler (upsertProduct at quote-check.js:182, add_line_item)
//   6197  ipcMain.handle('syncro:createEstimate')-> quote-check.js estimateHandler (createEstimate at quote-check.js:232)
//   6343  ipcMain.handle('agent:install')        -> runs Syncro's installer, which enrols this PC in Syncro
//   6626  ipcMain.handle('syncro:createAsset')   -> syncro.createAsset at 6643
//   Modules main.js registers that write to Syncro:
//   6080  syncro-ticket-ipc.js: 'syncro:setTicketStatus' (104), 'syncro:timerStart' (132), 'syncro:timerStop' (143)
//   6082  rescue/rescue-ipc.js: 'rescue:upload' (345) -> rescue/upload.js:146 syncro.postComment
//   6084  syncro-create-ipc.js: 'syncro:createTicket' (111)
//   6086  syncro-asset-ipc.js: 'syncro:saveAsset' (100)
//   6105  scanner/cards-ipc.js: 'scan:cardNote' (223) -> syncro.postComment at 238
//   6120  report-ipc.js: 'report:attachToTicket' (396) -> report-attach.js:269 POST attach_file_url
//   (Read-only Syncro calls such as syncro:lookup 6124, syncro:listTickets 6131,
//   syncro:getCustomer 6138, syncro:assetTypes 6616 and agent:download 6535 send
//   nothing about the PC and are left out.)
//
// src/renderer (callers of the channels above)
//   syncro-export.js:36 window.tmSyncroPost, which calls window.syncro.postNote at :49.
//     Used by battery-ui.js:263, bios-ui.js:331/332/588, bootrepair-ui.js:1219/1246,
//     checklist-ui.js:416, crash-ui.js:274, devices-ui.js:164, diagnosis-ui.js:190,
//     disktools-ui.js:526/527/528, drivers-ui.js:927, drives-ui.js:800, gpu-ui.js:785,
//     inform.js:406/707, pcbuilder-ui.js:995, privacy-ui.js:214, and data-syncro
//     buttons through tmSyncroPostEl (syncro-export.js:71/95).
//   window.syncro.postNote called directly: backup-stored-ui.js:490, backup-ui.js:1214,
//     emsisoft-ui.js:643, parts-ui.js:183/381, report-ui.js:670/688, restore-files-ui.js:516
//   window.syncro.postScan: scanner.js:376
//   window.scanner.cardNote: scanner-cards-ui.js:206
//   window.syncro.addTicketPart: diagnosis-ui.js:249, parts-ui.js:177
//   window.syncro.createEstimate: diagnosis-ui.js:295, gpu-ui.js:909, parts-ui.js:219
//   window.syncro.saveAsset: idevice-ui.js:478/486, inform.js:911/920, part-swap-ui.js:285
//   window.syncroTicket.setStatus: report-ui.js:487
//   window.syncroTicket timerStart / timerStop (via api()): ticket-timer-ui.js:267/418
//   syncroCreate createTicket (via api()): ticket-create-ui.js:265/447
//   window.report.attachToTicket: report-ui.js:539
//   window.agent.install: agent-ui.js:215
//   window.rescue.upload: rescue-ui.js:394/403
// ---------------------------------------------------------------------------

const A = require('./actions-schema.js');

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;

const WHY = Object.freeze({
  allowed: 'One private note with counts only can be sent to Syncro for this job.',
  'pc-allowed': 'No open scam job for this PC is on this USB stick.',
  open: 'Syncro notes are switched off while this scam job is open. One private note, with counts only, can be sent once the PC is marked clean.',
  closed: 'This job is closed, so nothing more is sent to Syncro.',
  sent: 'The Syncro note for this job has already been sent.',
  'job-unreadable': 'This job could not be read soundly, so nothing is sent to Syncro.',
  'pc-open': 'Syncro posting is switched off for this PC while a scam job for it is open. It comes back on when that job is marked clean or closed.',
  'pc-unreadable': 'A scam job on this USB stick cannot be read, so Syncro posting is switched off to be safe. Remove that job from the list of jobs on this stick, or start TM Toolset from the stick again.',
  'pc-unknown': 'TM Toolset could not tell which PC this is, so Syncro posting is switched off while scam jobs are on this stick.',
  'stick-unreadable': 'The scam jobs on this USB stick could not be read, so Syncro posting is switched off to be safe. Check the stick, then try again.',
  'no-store': 'The scam jobs could not be looked at, so nothing is sent to Syncro.',
});

const no = (key) => ({ allowed: false, why: WHY[key] });
const yes = (key) => ({ allowed: true, why: WHY[key] });

/**
 * May anything be sent to Syncro for this scam job now? Only the job's one
 * counts-only note, and only when every part of the job reads soundly and it
 * is clean with no note sent yet (A.maySendToSyncro). Never throws.
 * @param {object} store   job.js createStore()
 * @param {string} jobId
 * @returns {Promise<{allowed: boolean, why: string}>}
 */
async function mayPostForJob(store, jobId) {
  try {
    if (!store || typeof store.openJob !== 'function') return no('no-store');
    const r = await store.openJob(jobId);
    if (!r || r.ok !== true || !isPlainObject(r.data) || !isPlainObject(r.data.job)) return no('job-unreadable');
    const job = r.data.job;
    if (A.validateJob(job).length) return no('job-unreadable');
    if (job.state === 'open') return no('open');
    if (job.state === 'closed') return no('closed');
    if (job.syncro.notePostedUtc !== null) return no('sent');
    return A.maySendToSyncro(job) ? yes('allowed') : no('job-unreadable');
  } catch (_) {
    return no('job-unreadable');
  }
}

/**
 * For every other tab: may it send anything to Syncro about this PC now?
 * Off while a scam job for this PC is open, and off while any scam job on
 * the stick cannot be read. A job is "for this PC" when its pcKey matches
 * (computer name plus the account SID, when the caller knows it) or its
 * computer name matches; an open job with no computer name might be for any
 * PC, so it counts. Never throws.
 * @param {object} store
 * @param {object} pc
 * @param {string} pc.computerName   os.hostname() in main
 * @param {string} [pc.profileSid]
 * @returns {Promise<{allowed: boolean, why: string}>}
 */
async function mayPostForPc(store, pc) {
  try {
    if (!store || typeof store.readJobs !== 'function') return no('no-store');
    const r = await store.readJobs();
    if (!r || r.ok !== true || !isPlainObject(r.data) || !Array.isArray(r.data.jobs)) return no('stick-unreadable');
    const jobs = r.data.jobs;
    if (!jobs.length) return yes('pc-allowed');
    const name = isPlainObject(pc) && typeof pc.computerName === 'string' ? pc.computerName.trim().toLowerCase() : '';
    if (!name) return no('pc-unknown');
    const key = A.pcKeyFor(name, isPlainObject(pc) ? pc.profileSid : null);
    const relevant = [];
    let unreadable = false;
    for (const j of jobs) {
      if (!isPlainObject(j) || !isPlainObject(j.job) || A.validateJob(j.job).length) { unreadable = true; relevant.push(null); continue; }
      const job = j.job;
      const sameName = typeof job.computerName === 'string' && job.computerName.trim().toLowerCase() === name;
      if (job.pcKey === key || sameName || (job.computerName === null && job.state === 'open')) relevant.push(job);
    }
    if (!A.syncroOffForPc(relevant)) return yes('pc-allowed');
    return no(unreadable ? 'pc-unreadable' : 'pc-open');
  } catch (_) {
    return no('stick-unreadable');
  }
}

// ---------------------------------------------------------------------------
// The counts
// ---------------------------------------------------------------------------

// Which journal results count as what. A fix counts once it finished ('done')
// and has not been put back by a finished put-back.
const QUARANTINES = Object.freeze(['quarantine-file', 'remove-startup-shortcut']);
const NOT_SETTINGS = Object.freeze(['stop-process', 'stop-service', 'disconnect-network', 'disable-account', 'remove-program', 'quarantine-file', 'remove-startup-shortcut', 'delete-expired-quarantine']);

/**
 * The ten note counts, from the judgement of the latest scan and the journal.
 *   remoteToolsFound    remote-tool findings that are not ours, plus remote tools a fix was made to (a removed tool is gone from a later scan)
 *   remoteToolsRemoved  remote tools ('tool:' findings) with a finished remove-program
 *   newProgramsFound    new-program findings, plus new programs a fix was made to
 *   programsRemoved     finished remove-program fixes (remote tools included)
 *   filesQuarantined    finished quarantine-file and remove-startup-shortcut fixes, not put back
 *   settingsPutRight    every other finished fix that can be put back (settings, start-up entries, services, tasks, hosts, forwarding, firewall rules, exclusions), not put back
 *   accountsSwitchedOff finished disable-account fixes, not put back
 *   findingsLeft        the "Left as it is" tile
 *   checksNotRun        the "Could not check" tile
 *   reinstallAdvised    1 when the reinstall advice is 'recommend', else 0
 * @param {object} a
 * @param {object} a.judgement  judge.js output of the latest scan: { findings, counts, reinstall }
 * @param {object[]} a.entries  the job's journal (sound)
 * @returns {{ok: true, data: object}|{ok: false, error: string}}
 */
function noteCounts(a) {
  const x = isPlainObject(a) ? a : {};
  const j = x.judgement;
  if (!isPlainObject(j) || !Array.isArray(j.findings) || !isPlainObject(j.counts) || !Array.isArray(x.entries) || A.validateJournal(x.entries).length) {
    return { ok: false, error: 'The counts for the Syncro note could not be worked out, so no note was made.' };
  }
  const entries = x.entries;
  const putBack = new Set(entries.filter((e) => e.phase === 'result' && e.actionId === A.PUT_BACK_ID && e.result && e.result.status === 'done').map((e) => e.reverses));
  const fixes = entries.filter((e) => e.phase === 'result' && e.actionId !== A.PUT_BACK_ID && own(A.ACTIONS, e.actionId) && e.result && e.result.status === 'done' && !putBack.has(e.seq));
  const fixedIds = (prefix) => new Set(fixes.filter((e) => e.findingId.startsWith(prefix)).map((e) => e.findingId));
  const ids = (pred) => new Set(j.findings.filter((f) => isPlainObject(f) && typeof f.id === 'string' && pred(f)).map((f) => f.id));
  const union = (s1, s2) => new Set([...s1, ...s2]).size;

  const tools = ids((f) => f.kind === 'remote-tool' && !(isPlainObject(f.owner) && f.owner.owner === 'ours'));
  const programs = ids((f) => f.kind === 'new-program');
  const removed = fixes.filter((e) => e.actionId === 'remove-program');
  const tile = (k) => (isInt(j.counts[k]) ? j.counts[k] : -1);
  const counts = {
    remoteToolsFound: union(tools, fixedIds('tool:')),
    remoteToolsRemoved: new Set(removed.filter((e) => e.findingId.startsWith('tool:')).map((e) => e.findingId)).size,
    newProgramsFound: union(programs, fixedIds('prog:')),
    programsRemoved: removed.length,
    filesQuarantined: fixes.filter((e) => QUARANTINES.includes(e.actionId)).length,
    settingsPutRight: fixes.filter((e) => !NOT_SETTINGS.includes(e.actionId) && A.ACTIONS[e.actionId].putBack !== null).length,
    accountsSwitchedOff: fixes.filter((e) => e.actionId === 'disable-account').length,
    findingsLeft: tile('left'),
    checksNotRun: tile('could-not-check'),
    reinstallAdvised: isPlainObject(j.reinstall) && j.reinstall.level === 'recommend' ? 1 : 0,
  };
  if (A.validateSyncroNote(counts).length) return { ok: false, error: 'The counts for the Syncro note could not be worked out, so no note was made.' };
  return { ok: true, data: counts };
}

// ---------------------------------------------------------------------------
// The note
// ---------------------------------------------------------------------------

const NOTE_SUBJECT = 'TM Toolset \u2014 Scam recovery';
// Fixed words around the numbers. {n} is a count, {yesno} is Yes or No. Nothing else is ever put in.
const NOTE_LINES = Object.freeze([
  'Scam recovery: the technician marked this PC clean after a final check.',
  'Remote-control programs found, not counting ours: {remoteToolsFound}. Removed: {remoteToolsRemoved}.',
  'New programs found: {newProgramsFound}. Programs removed, remote-control ones included: {programsRemoved}.',
  'Files moved to quarantine on the PC: {filesQuarantined}.',
  'Settings and start-up entries put right: {settingsPutRight}.',
  'Windows accounts switched off: {accountsSwitchedOff}.',
  'Findings left as they are, each with a reason: {findingsLeft}.',
  'Checks that could not be completed: {checksNotRun}.',
  'Reinstalling Windows recommended: {reinstallAdvised}.',
  'Names, paths and the full report stay with the job on the USB stick and are not sent to Syncro.',
]);

/**
 * The counts-only note. Takes the ten counts and nothing else.
 * @param {object} counts  exactly A.SYNCRO_NOTE_COUNTS, whole numbers
 * @returns {{ok: true, data: {subject: string, body: string, text: string}}|{ok: false, error: string}}
 */
function buildNote(counts) {
  if (A.validateSyncroNote(counts).length) return { ok: false, error: 'The Syncro note could not be made from these counts, so nothing was sent.' };
  const fill = (line) => line.replace(/\{([A-Za-z]+)\}/g, (_, k) => (k === 'reinstallAdvised' ? (counts[k] === 1 ? 'Yes' : 'No') : String(counts[k])));
  const lines = NOTE_LINES.map(fill);
  // Only fixed words and digits: nothing to escape, but say so in code too.
  const html = lines.map((l) => '<p>' + l.replace(/[&<>"']/g, '') + '</p>').join('');
  return { ok: true, data: { subject: NOTE_SUBJECT, body: html, text: lines.join('\n') } };
}

// Two sends for the same job in this process can never both get past the gate.
const SENDING = new Set();

/**
 * Send the one note, once. Asks the gate, builds the note from counts, hands
 * it to `post`, and only then records it as sent.
 * If the app stops between Syncro taking the note and the job recording it,
 * the note could be sent a second time later; it holds counts only.
 * @param {object} a
 * @param {object} a.store
 * @param {string} a.jobId
 * @param {object} a.judgement            the latest scan's judgement
 * @param {Function} a.post               async ({subject, body, hidden: true}) => {ok}: main's syncro.postComment, bound to the ticket
 * @returns {Promise<{ok: true, data: {sent: true, recorded: boolean}}|{ok: false, error: string}>}
 */
async function sendNoteOnce(a) {
  const x = isPlainObject(a) ? a : {};
  if (!A.isJobId(x.jobId) || typeof x.post !== 'function') return { ok: false, error: 'TM Toolset asked for something it should not have, so no note was sent.' };
  if (SENDING.has(x.jobId)) return { ok: false, error: 'The Syncro note for this job is already being sent.' };
  SENDING.add(x.jobId);
  try {
    const gate = await mayPostForJob(x.store, x.jobId);
    if (!gate.allowed) return { ok: false, error: gate.why };
    const jr = await x.store.readJournal(x.jobId);
    if (!jr || !jr.ok) return { ok: false, error: WHY['job-unreadable'] };
    const c = noteCounts({ judgement: x.judgement, entries: jr.data.entries });
    if (!c.ok) return c;
    const note = buildNote(c.data);
    if (!note.ok) return note;
    let sent;
    try { sent = await x.post({ subject: note.data.subject, body: note.data.body, hidden: true }); } catch (_) { sent = null; }
    if (!sent || sent.ok !== true) return { ok: false, error: 'Syncro did not take the note. Nothing was recorded as sent, so it can be tried again.' };
    const rec = await x.store.markNotePosted(x.jobId);
    return { ok: true, data: { sent: true, recorded: !!(rec && rec.ok) } };
  } catch (_) {
    return { ok: false, error: 'The Syncro note could not be sent. Try again.' };
  } finally {
    SENDING.delete(x.jobId);
  }
}

module.exports = {
  WHY, NOTE_SUBJECT, NOTE_LINES,
  mayPostForJob, mayPostForPc, noteCounts, buildNote, sendNoteOnce,
};
