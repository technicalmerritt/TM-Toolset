'use strict';
// IPC for "Create ticket" (Group C, screens 22 and 23): a walk-in with no
// ticket yet.
//
//   syncro:searchCustomers  { query }            customers that match: id, name, business, earlier tickets
//   syncro:ticketOptions    (no arguments)       Syncro's own status and issue-type lists
//   syncro:createTicket     { requestId, customerId | newCustomer, subject, issueType, status, reported }
//   syncro:findNewTicket    { requestId }        "Look for it now" after Syncro did not answer
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// Safety rules kept here (the page cannot get round them):
//  - Searching only reads. Phone numbers, email and addresses are never sent back.
//  - Nothing is created except by syncro:createTicket, and each request id is
//    used once: a double click, a replay or a second window can never make a
//    second ticket. A request whose answer never came cannot be sent again
//    until "Look for it now" has looked and found nothing, not even from a new
//    panel (a new request id) for the same customer and subject.
//  - A new customer is created at most once per request: a retry reuses it.
//  - The issue type and status must be in the lists read from Syncro here.
//  - The token stays in main. Nothing is written to the stick.
//  - Logging: ids and counts only. Never a name, phone, email, subject or note.

const crypto = require('crypto');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME_RE = /^[\p{L}][\p{L}\p{M} .'’-]{0,39}$/u;
const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[A-Za-z]{2,24}$/;
const PHONE_RE = /^\+?[0-9 ()-]{7,24}$/;
const MAX_REQUESTS = 50;

function cleanLine(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
// Plain text, line breaks kept, other control characters removed.
function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
function contactOf(raw) {
  const c = cleanLine(raw, 200);
  if (EMAIL_RE.test(c)) return { email: c };
  if (PHONE_RE.test(c) && (c.match(/\d/g) || []).length >= 7) return { phone: c };
  return null;
}

function register(ipcMain, deps) {
  const settings = deps.settings;
  const syncro = deps.syncro;
  const log = typeof deps.tmLog === 'function' ? deps.tmLog : () => {};
  // Scam recovery: while a scam job is open on this PC, Syncro writes are refused (null: go ahead).
  const scamGate = typeof deps.scamGate === 'function' ? deps.scamGate : async () => null;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;

  const NOT_SET = { ok: false, error: 'Syncro is not set up yet. Add your subdomain and API token in Settings, then try again.' };

  // Lists from Syncro, kept for the run and dropped when the account changes.
  let cache = { key: '', lists: null };
  // requestId -> { state: 'busy'|'created'|'unknown'|'checked'|'failed', who, customerId, subject, sentAt, ticket }
  const requests = new Map();

  async function creds() {
    const got = (await settings.getForApi()) || {};
    if (!got.subdomain || !got.token) return null;
    const key = String(syncro.syncroHost(got.subdomain) || '') + ':' +
      crypto.createHash('sha256').update(String(got.token)).digest('hex').slice(0, 16);
    if (cache.key !== key) { cache = { key, lists: null }; requests.clear(); }
    return { subdomain: got.subdomain, token: got.token };
  }
  async function lists(c, fresh) {
    if (cache.lists && !fresh) return { ok: true, data: cache.lists };
    const r = await syncro.ticketSettings(c);
    if (!r.ok) return { ok: false, error: r.error };
    cache.lists = { statuses: r.data.statuses.slice(), issueTypes: (r.data.problemTypes || []).slice() };
    return { ok: true, data: cache.lists };
  }

  function wrap(channel, fn) {
    return async (_evt, args) => {
      try {
        const c = await creds();
        if (!c) return NOT_SET;
        return await fn(c, (args && typeof args === 'object' && !Array.isArray(args)) ? args : {});
      } catch (e) {
        log('syncro', channel.replace('syncro:', ''), 'failed', (e && e.code) || '');
        return { ok: false, error: 'Something went wrong in the app. Check Syncro before you try again.' };
      }
    };
  }

  ipcMain.handle('syncro:searchCustomers', wrap('syncro:searchCustomers', async (c, a) => {
    const r = await syncro.searchCustomers({ subdomain: c.subdomain, token: c.token, query: typeof a.query === 'string' ? a.query : '' });
    if (!r.ok) return { ok: false, error: r.error };
    log('syncro', 'customer search', r.data.customers.length + ' found', '');
    return { ok: true, data: r.data };
  }));

  ipcMain.handle('syncro:ticketOptions', wrap('syncro:ticketOptions', async (c) => {
    const r = await lists(c, true);
    if (!r.ok) return r;
    const { statuses, issueTypes } = r.data;
    return {
      ok: true,
      data: {
        statuses: statuses.slice(), issueTypes: issueTypes.slice(),
        // As drawn: "Hardware" and "New" when Syncro has them, otherwise nothing is pre-picked.
        defaults: { status: statuses.includes('New') ? 'New' : '', issueType: issueTypes.includes('Hardware') ? 'Hardware' : '' },
      },
    };
  }));

  ipcMain.handle('syncro:createTicket', wrap('syncro:createTicket', async (c, a) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const requestId = typeof a.requestId === 'string' ? a.requestId.toLowerCase() : '';
    if (!UUID_RE.test(requestId)) return { ok: false, error: 'The request could not be checked. Close the panel and start again.' };

    // Who the ticket is for: an existing customer id, or a new customer's details.
    let who = null;
    let newCustomer = null;
    const cid = (typeof a.customerId === 'string' || typeof a.customerId === 'number') ? syncro.cleanId(a.customerId) : '';
    if (cid && a.newCustomer == null) who = 'id:' + cid;
    else if (!cid && a.newCustomer && typeof a.newCustomer === 'object' && !Array.isArray(a.newCustomer)) {
      const first = cleanLine(a.newCustomer.first, 41);
      const last = cleanLine(a.newCustomer.last, 41);
      const contact = contactOf(a.newCustomer.contact);
      if (!NAME_RE.test(first) || !NAME_RE.test(last)) return { ok: false, error: 'Type the new customer’s first and last name (letters only, up to 40 each).' };
      if (!contact) return { ok: false, error: 'Type the new customer’s phone number or email address, so Syncro can reach them.' };
      newCustomer = Object.assign({ first, last }, contact);
      who = 'new:' + crypto.createHash('sha256').update(JSON.stringify(newCustomer)).digest('hex');
    } else return { ok: false, error: 'Pick the customer, or fill in a new customer, then try again.' };

    const subject = cleanLine(a.subject, 121);
    if (!subject || subject.length > 120) return { ok: false, error: 'Type a subject of up to 120 characters.' };
    const reported = cleanText(a.reported, 2001);
    if (reported.length > 2000) return { ok: false, error: 'What the customer reported is too long. Keep it under 2000 characters.' };

    const ls = await lists(c, false);
    if (!ls.ok) return ls;
    const issueType = typeof a.issueType === 'string' ? a.issueType : '';
    const status = typeof a.status === 'string' ? a.status : '';
    if (ls.data.issueTypes.length ? !ls.data.issueTypes.includes(issueType) : issueType !== '') return { ok: false, error: 'Pick an issue type from Syncro’s list.' };
    if (status !== '' && !ls.data.statuses.includes(status)) return { ok: false, error: 'Pick a status from Syncro’s list.' };

    // One request id, one ticket.
    let r = requests.get(requestId);
    if (r) {
      if (r.who !== who || r.subject !== subject) return { ok: false, error: 'This request was already sent for something else. Close the panel and start again.' };
      if (r.state === 'busy') return { ok: false, error: 'The ticket is still being created. Wait a moment.' };
      if (r.state === 'created') return { ok: true, data: Object.assign({ already: true }, r.ticket) };
      if (r.state === 'unknown') return { ok: false, unknown: true, error: 'Syncro didn’t answer last time, so look for the ticket in Syncro first (Look for it now), so it isn’t made twice.' };
      if (r.state === 'deadend') return { ok: false, error: 'Syncro didn’t answer when the customer was being added. Close the panel, search for the customer again, and pick them if they are there now.' };
      // 'checked' (looked, nothing there) or 'failed' (Syncro said no): it may be tried again.
    } else {
      // A new panel (new request id) for the same customer and subject while
      // an earlier one is still going, or never got an answer: it is the same
      // request, so it cannot make a second ticket. "Look for it now" from the
      // new panel looks for the earlier one.
      const twin = Array.from(requests.values()).find((x) => x.who === who && x.subject === subject && (x.state === 'busy' || x.state === 'unknown'));
      if (twin) {
        if (requests.size >= MAX_REQUESTS) requests.delete(requests.keys().next().value);
        requests.set(requestId, twin);
        if (twin.state === 'busy') return { ok: false, error: 'The ticket is still being created. Wait a moment.' };
        return { ok: false, unknown: true, error: 'Syncro didn’t answer last time, so look for the ticket in Syncro first (Look for it now), so it isn’t made twice.' };
      }
      if (requests.size >= MAX_REQUESTS) requests.delete(requests.keys().next().value);
      r = { state: 'busy', who, customerId: cid, subject, sentAt: 0, ticket: null };
      requests.set(requestId, r);
    }
    r.state = 'busy';
    // Something unexpected going wrong part-way must not leave the request
    // "still being created" for good: it ends as not answered (the ticket or
    // customer may have been made), so "Look for it now" can look.
    let phase = '';
    try {
      return await send(r, c, newCustomer, subject, issueType, status, reported, (p) => { phase = p; });
    } catch (e) {
      if (r.state === 'busy') r.state = phase === 'ticket' ? 'unknown' : phase === 'customer' ? 'deadend' : 'failed';
      throw e;
    }
  }));

  async function send(r, c, newCustomer, subject, issueType, status, reported, at) {
    // A new customer first, once only for this request.
    if (!r.customerId && newCustomer) {
      at('customer');
      r.sentAt = now();
      const made = await syncro.createCustomer({ subdomain: c.subdomain, token: c.token, first: newCustomer.first, last: newCustomer.last, email: newCustomer.email, phone: newCustomer.phone });
      if (!made.ok) {
        // A customer that may have been added cannot be added again blind:
        // the request ends here and a new one starts with a search.
        r.state = made.unknown ? 'deadend' : 'failed';
        log('syncro', 'customer create', made.unknown ? 'no answer' : 'refused', '');
        return { ok: false, auth: !!made.auth, customerUnknown: !!made.unknown, error: made.unknown ? made.error + ' Search for the customer in Syncro before you try again, so they aren’t added twice.' : made.error };
      }
      r.customerId = String(made.data.id);
      log('syncro', 'customer created', 'id ' + r.customerId, '');
    }

    r.sentAt = now();
    at('ticket');
    const t = await syncro.createTicket({ subdomain: c.subdomain, token: c.token, customerId: r.customerId, subject, problemType: issueType, status, reported });
    if (t.ok) {
      r.state = 'created';
      r.ticket = { id: t.data.id, number: t.data.number, customerId: Number(r.customerId) };
      log('syncro', 'ticket created', '#' + t.data.id, newCustomer ? 'new customer' : '');
      return { ok: true, data: Object.assign({}, r.ticket) };
    }
    r.state = t.unknown ? 'unknown' : 'failed';
    log('syncro', 'ticket create', t.unknown ? 'no answer' : (t.auth ? 'refused (permission)' : 'refused'), '');
    return { ok: false, unknown: !!t.unknown, auth: !!t.auth, customerId: Number(r.customerId), error: t.error };
  }

  ipcMain.handle('syncro:findNewTicket', wrap('syncro:findNewTicket', async (c, a) => {
    const requestId = typeof a.requestId === 'string' ? a.requestId.toLowerCase() : '';
    const r = UUID_RE.test(requestId) ? requests.get(requestId) : null;
    if (!r || !r.customerId || !r.sentAt) return { ok: false, error: 'There is nothing to look for. Close the panel and start again.' };
    if (r.state === 'busy') return { ok: false, error: 'The ticket is still being created. Wait a moment.' };
    if (r.state === 'created') return { ok: true, data: { tickets: [Object.assign({}, r.ticket)], found: true } };
    const f = await syncro.findNewTickets({ subdomain: c.subdomain, token: c.token, customerId: r.customerId, subject: r.subject, since: r.sentAt });
    if (!f.ok) return { ok: false, error: f.error };
    const list = f.data.tickets;
    if (list.length && (r.state === 'unknown' || r.state === 'checked')) {
      r.state = 'created';
      r.ticket = { id: list[0].id, number: list[0].number, customerId: Number(r.customerId) };
    } else if (!list.length && r.state === 'unknown') r.state = 'checked';
    log('syncro', 'look for new ticket', list.length + ' found', '');
    return { ok: true, data: { tickets: list.map((x) => ({ id: x.id, number: x.number, customerId: Number(r.customerId) })), found: list.length > 0 } };
  }));
}

module.exports = { register, contactOf, NAME_RE };
