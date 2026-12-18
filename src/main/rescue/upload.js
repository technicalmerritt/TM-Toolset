'use strict';
// TM Rescue: "Upload to ticket" for one job folder.
//
// Only ever on a button press. Steps:
//   1. the ticket is looked up again on Syncro from the number in job.json;
//   2. serial check: when the ticket's customer has assets with serial numbers
//      and none is this job's serial, the upload is refused (the folder is
//      probably on the wrong ticket). When the serial can't be checked (no
//      real serial on this PC, no assets with serials, Syncro would not say),
//      the technician is asked first (needsConfirm) and only a second call
//      with confirmUnchecked: true goes on;
//   3. a private comment summarising the job goes on the ticket through the
//      shared Syncro helper (syncro.postComment): jobs done, when, folder name.
//      No file contents are sent and nothing is attached;
//   4. job.json's upload state becomes done, or failed with the reason. Only a
//      ticket Syncro says isn't there, a serial mismatch, or a note Syncro
//      refused mark the folder failed. A network problem, a rejected token or
//      an HTTP error from Syncro changes nothing in job.json: it says what went
//      wrong and the technician tries again.
// The comment is built here from job.json, never from text the renderer sends.
// Logs get the ticket number and the outcome only.

const JOB_LABELS = Object.freeze({
  files: 'Get files off',
  hardware: 'Test the hardware',
  drive: 'Check a drive',
  boot: 'Repair Windows start-up',
  virus: 'Remove viruses',
  wipe: 'Wipe drives',
  password: 'Reset a password',
});

const norm = (s) => String(s == null ? '' : s).trim().toLowerCase().replace(/[^a-z0-9]/g, '');

// 'match' | 'mismatch' | 'unknown'
function serialCheck(jobSerial, serials, noSerial) {
  const mine = norm(jobSerial);
  if (!mine || jobSerial === noSerial) return 'unknown';
  const real = (Array.isArray(serials) ? serials : []).map(norm).filter((s) => s.length >= 3 && !/^(.)\1+$/.test(s));
  if (!real.length) return 'unknown';
  return real.includes(mine) ? 'match' : 'mismatch';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function pad(n) { return String(n).padStart(2, '0'); }
function whenText(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

// The comment body (HTML, every value escaped). Folder name, PC, jobs and times only.
function commentBody(id, rec, opts) {
  const o = opts || {};
  const rows = [];
  rows.push('<p><strong>TM Rescue job</strong></p>');
  rows.push('<ul>');
  rows.push('<li>Job folder on the TM stick: ' + esc('TM-Jobs\\' + id) + '</li>');
  const pc = [rec.model, rec.serial && rec.serial !== o.noSerial ? 'serial ' + rec.serial : 'serial not readable'].filter(Boolean).join(', ');
  rows.push('<li>PC: ' + esc(pc) + '</li>');
  rows.push('<li>Started: ' + esc(whenText(rec.created)) + '</li>');
  if (o.unchecked) rows.push('<li>The serial number could not be checked against this ticket; the technician confirmed it is the right one.</li>');
  rows.push('</ul>');
  const before = rec.upload && rec.upload.doneAt ? rec.upload.doneAt : '';
  if (before) rows.push('<p>This updates the earlier TM Rescue note for this job folder. Jobs marked (new) were done after that note.</p>');
  if (rec.jobsDone && rec.jobsDone.length) {
    rows.push('<p>Jobs done:</p><ul>');
    for (const j of rec.jobsDone) rows.push('<li>' + esc(JOB_LABELS[j.job] || j.job) + ' at ' + esc(whenText(j.at)) + (before && j.at > before ? ' (new)' : '') + '</li>');
    rows.push('</ul>');
  } else {
    rows.push('<p>No jobs were recorded in this folder yet.</p>');
  }
  rows.push('<p>Logs, reports and certificates stay in the job folder on the TM stick. None of their contents were sent with this note.</p>');
  return rows.join('');
}

// One line of an error, safe to keep in job.json and show on screen.
function reasonText(s) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}

// What to say when the ticket lookup failed for a reason other than "no such
// ticket". Nothing is recorded in job.json for these.
function lookupProblem(msg) {
  const m = String(msg || '');
  const http = /HTTP (\d{3})/.exec(m);
  if (!m || /Could not reach Syncro/i.test(m)) return 'Syncro could not be reached. Check the network, then press Upload to ticket again. Nothing was sent.';
  if (/token rejected/i.test(m)) return 'Syncro rejected the API token. Check the token in Settings has Tickets permission, then press Upload to ticket again. Nothing was sent.';
  if (/token is not set/i.test(m)) return 'Syncro is not set up yet. Add your API token in Settings, then try again. Nothing was sent.';
  if (http) return 'Syncro returned an error (HTTP ' + http[1] + '), so nothing was sent. Wait a minute, then press Upload to ticket again.';
  return 'Syncro could not look up the ticket: ' + reasonText(m) + ' Nothing was sent.';
}

// deps: { jobs, root, settings, syncro, log, now, noSerial }
// args: { id, confirmUnchecked }
async function upload(deps, args) {
  const d = deps;
  const a = args || {};
  const log = typeof d.log === 'function' ? d.log : () => {};
  const id = typeof a.id === 'string' ? a.id : '';
  if (!d.jobs.parseId(id)) return { ok: false, error: 'That job folder is not one TM Rescue listed. Wait for the list to update, then try again.' };
  const rec = await d.jobs.readJob(d.root, id);
  if (!rec) return { ok: false, error: 'That job folder was not found on the TM stick. Check the stick is plugged in, then try again.' };
  const got = (await d.settings.getForApi()) || {};
  if (!got.subdomain || !got.token) return { ok: false, error: 'Syncro is not set up yet. Add your subdomain and API token in Settings, then try again.' };
  const c = { subdomain: got.subdomain, token: got.token };
  const now = () => (typeof d.now === 'function' ? d.now() : new Date());
  const fail = async (reason) => {
    const r = reasonText(reason);
    try { await d.jobs.setUpload(d.root, id, { state: 'failed', reason: r }, now()); } catch { /* the message still shows */ }
    log('rescue', 'upload', 'failed', 'ticket #' + rec.ticket);
    return { ok: false, error: r, data: { state: 'failed' } };
  };

  // 1. look the ticket up again
  let tk;
  try { tk = await d.syncro.lookupTicket({ subdomain: c.subdomain, token: c.token, number: rec.ticket }); } catch { tk = null; }
  if (!tk || !tk.ok || !tk.ticket) {
    const msg = String((tk && tk.message) || '');
    if (/^No ticket #/i.test(msg)) return fail('Ticket ' + rec.ticket + " wasn't found on Syncro. Check the ticket number, then press Upload to ticket to try again.");
    return { ok: false, error: lookupProblem(msg) };
  }

  // 2. serial check
  let serials = null;
  try {
    const r = await d.syncro.customerAssetSerials({ subdomain: c.subdomain, token: c.token, customerId: tk.ticket.customerId });
    if (r && r.ok) serials = r.serials;
  } catch { serials = null; }
  const verdict = serials ? serialCheck(rec.serial, serials, d.noSerial) : 'unknown';
  if (verdict === 'mismatch') return fail('Ticket ' + rec.ticket + ' is for a different serial. Check the ticket number, then press Upload to ticket to try again.');
  if (verdict === 'unknown' && a.confirmUnchecked !== true) {
    const why = rec.serial === d.noSerial ? "this PC's serial number couldn't be read"
      : serials ? "the customer on ticket " + rec.ticket + " has no devices with serial numbers in Syncro"
        : "Syncro couldn't be asked for the customer's devices";
    return { ok: false, needsConfirm: true, error: 'TM Rescue could not check this PC against ticket ' + rec.ticket + ': ' + why + '. Check the ticket number against the job sheet before uploading.' };
  }

  // 3. post the comment
  let res;
  try {
    res = await d.syncro.postComment({
      subdomain: c.subdomain, token: c.token, ticketId: tk.ticket.id, hidden: true,
      subject: 'TM Rescue job ' + id,
      body: commentBody(id, rec, { noSerial: d.noSerial, unchecked: verdict === 'unknown' }),
    });
  } catch { res = null; }
  if (!res || !res.ok) {
    const msg = String((res && res.message) || '');
    if (!res || /Could not reach Syncro/i.test(msg)) return { ok: false, error: 'Syncro could not be reached. Check the network, then press Upload to ticket again. Nothing was sent.' };
    return fail('Syncro refused the note: ' + msg + ' Press Upload to ticket to try again.');
  }

  // 4. record it
  let saved = null;
  // coveredAt: a job recorded while the note was being posted isn't on the
  // ticket, so the folder then stays "not uploaded".
  try { saved = await d.jobs.setUpload(d.root, id, { state: 'done', coveredAt: d.jobs.newestDone(rec) }, now()); } catch { saved = null; }
  log('rescue', 'upload', 'ok', 'ticket #' + rec.ticket);
  const state = saved ? saved.upload.state : 'done';
  return { ok: true, data: { state, recorded: !!saved, newSince: state !== 'done' } };
}

module.exports = { JOB_LABELS, serialCheck, commentBody, upload, whenText, lookupProblem };
