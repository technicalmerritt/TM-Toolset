'use strict';

// Minimal Syncro REST client (main process). Posts Issue Scanner results as a
// comment on an existing ticket. Uses a Bearer API token (Syncro: Admin → API
// Tokens). All requests run here, not in the renderer, so no CSP concerns.

// The API token is only ever sent to a Syncro address. The subdomain box
// accepts the short name ("mycompany") or the full Syncro host
// ("mycompany.syncromsp.com", with or without https:// and a path). Anything
// else (another website, an IP address, a port, user@host) is refused, so a
// typo or a pasted link can never send the token somewhere else.
const SYNCRO_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SYNCRO_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:syncromsp|repairshopr)\.com$/;

function syncroHost(subdomain) {
  let s = String(subdomain == null ? '' : subdomain).trim().toLowerCase();
  if (!s || s.length > 200) return null;
  s = s.replace(/^https?:\/\//, '');
  s = s.split(/[/?#]/)[0];
  if (SYNCRO_LABEL.test(s)) return s + '.syncromsp.com';
  if (SYNCRO_HOST.test(s)) return s;
  return null;
}

function normalizeBase(subdomain) {
  const host = syncroHost(subdomain);
  return host ? `https://${host}/api/v1` : null;
}

// What to tell the user when normalizeBase() gives nothing.
function subdomainProblem(subdomain) {
  if (!String(subdomain == null ? '' : subdomain).trim()) return 'Syncro subdomain is not set. Add it in Settings.';
  return 'The Syncro subdomain in Settings does not look right. Enter just the first part of your Syncro address, for example “mycompany” for mycompany.syncromsp.com.';
}

// Syncro ids are whole numbers. Anything else (a path, a query string, text)
// is refused before it can become part of a request address or body.
function cleanId(v) {
  const s = String(v == null ? '' : v).trim().replace(/^#/, '');
  return /^\d{1,12}$/.test(s) ? s : '';
}
const MAX_NOTE_SUBJECT = 200;
const MAX_NOTE_BODY = 200 * 1024; // characters; a full scan report is far smaller

// Every request gives up after a while, so a connection that hangs cannot hold
// the per-ticket locks (and every lookup waiting on them) for minutes.
const READ_TIMEOUT_MS = 20000;
const WRITE_TIMEOUT_MS = 30000;
function timedOut(e) { return !!e && (e.name === 'TimeoutError' || e.name === 'AbortError'); }

async function apiRequest(base, token, pathname, options = {}) {
  const method = options.method || 'GET';
  const ms = method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;
  try {
    return await fetch(base + pathname, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(ms),
    });
  } catch (e) {
    if (timedOut(e)) {
      const err = new Error('Syncro did not answer within ' + Math.round(ms / 1000) + ' seconds');
      err.name = 'TimeoutError';
      throw err;
    }
    throw e;
  }
}

// Read-only probes for the Settings "Test connection" button: which parts of
// Syncro can this token read? Nothing is created or changed, and nothing from
// the replies is kept. "Create" permissions cannot be probed without creating
// something, so the message says so instead of guessing.
const READ_PROBES = [
  { label: 'Assets', perm: 'Assets – List/Search', path: '/customer_assets?query=tm-toolset-permission-check', usedFor: 'the Install agent safety check' },
  { label: 'Products', perm: 'Products – List/Search', path: '/products?query=tm-toolset-permission-check', usedFor: 'sending quotes to Syncro' },
  { label: 'Customer search', perm: 'Customers – List/Search', path: '/customers?query=tm-toolset-permission-check', usedFor: 'finding the customer when you create a ticket' },
];

async function testConnection({ subdomain, token }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: String(subdomain || '').trim() ? subdomainProblem(subdomain) : 'Enter your Syncro subdomain.' };
  if (!token) return { ok: false, message: 'Enter your Syncro API token.' };
  const where = base.replace('/api/v1', '');
  try {
    const res = await apiRequest(base, token, '/tickets?per_page=1');
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Syncro rejected the token. Check you pasted the whole token, that it has not expired, and that it has the “Tickets – List/Search” permission.' };
    if (res.status === 404) return { ok: false, message: 'Not found. Check the subdomain is correct.' };
    if (res.status !== 200) return { ok: false, message: `Syncro returned HTTP ${res.status}.` };

    // The token works for tickets. Now check the other areas the app reads.
    const missing = [];
    let unsure = 0;
    const probe = async (pr) => {
      try {
        const r = await apiRequest(base, token, pr.path);
        if (r.status === 401 || r.status === 403) missing.push(pr);
        else if (r.status !== 200) unsure++;
      } catch { unsure++; }
    };
    const probes = READ_PROBES.map(probe);
    // Customer details: only checkable when a ticket gives us a customer id.
    let j = {};
    try { j = await res.json(); } catch { /* ignore */ }
    const first = ((j && (j.tickets || j.data)) || [])[0];
    const cid = first && /^\d+$/.test(String(first.customer_id || '')) ? String(first.customer_id) : '';
    if (cid) probes.push(probe({ label: 'Customers', perm: 'Customers – View Detail', path: '/customers/' + cid, usedFor: 'checking the customer on a ticket' }));
    await Promise.all(probes);

    if (missing.length) {
      return {
        ok: false,
        connected: true,
        missing: missing.map((m) => m.perm),
        message: 'Connected to ' + where + ', but this token cannot read: ' + missing.map((m) => m.label + ' (needed for ' + m.usedFor + ')').join('; ') +
          '. In Syncro go to Admin → API → API Tokens, open this token and tick: ' + missing.map((m) => m.perm).join(', ') + '. Then press Test again.',
      };
    }
    if (unsure) {
      return {
        ok: true, connected: true, missing: [],
        message: 'Connected to ' + where + '. Tickets can be read, but ' + unsure + ' of the other checks could not be completed because Syncro did not answer properly. Press Test again.',
      };
    }
    return {
      ok: true, connected: true, missing: [],
      message: 'Connected to ' + where + '. This token can read tickets, ' + (cid ? 'customers, ' : '') + 'assets and products.' +
        ' Permissions to create things (comments, estimates, assets, tickets, customers) cannot be checked without creating something.',
    };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// Resolve a human ticket NUMBER to its internal id (+ customer) via search.
async function lookupTicket({ subdomain, token, number }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const num = String(number || '').trim().replace(/^#/, '');
  if (!/^\d+$/.test(num)) return { ok: false, message: 'Enter a numeric ticket number.' };
  try {
    const res = await apiRequest(base, token, `/tickets?number=${encodeURIComponent(num)}`);
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Token rejected — the API token needs Tickets permission.' };
    if (res.status !== 200) return { ok: false, message: `Syncro returned HTTP ${res.status}.` };
    let j = {};
    try { j = await res.json(); } catch { /* ignore */ }
    const list = (j && (j.tickets || j.data)) || [];
    // Require an EXACT number match. Never fall back to list[0]: Syncro's
    // number filter can return near-misses, and binding the wrong ticket would
    // file every later action (notes, agent enrol, deploys) against the wrong
    // customer with no error shown.
    const t = list.find((x) => String(x.number) === num);
    if (!t) return { ok: false, message: `No ticket #${num} found.` };
    const customerName =
      t.customer_business_then_name ||
      t.customer_full_name ||
      t.customer_fullname ||
      (t.customer && (t.customer.business_name || [t.customer.firstname, t.customer.lastname].filter(Boolean).join(' ').trim())) ||
      (t.customer_id ? 'Customer ' + t.customer_id : 'Unknown customer');
    return {
      ok: true,
      ticket: { id: t.id, number: t.number, subject: t.subject || '(no subject)', customerId: t.customer_id, customerName },
    };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// List the open tickets so the technician can pick from a menu instead of
// typing a number. Returns the same shape as lookupTicket's ticket, so the
// picker can set the active ticket directly.
//
// Syncro returns 25 tickets per page (there is no per_page), so this asks for
// status "Not Closed" (Syncro's own idea of open, which includes Invoiced) and
// reads pages until the last one, or 8 pages (200 tickets). truncated: true
// means there are more open tickets than were read.
const TICKETS_PER_PAGE = 25;
const TICKET_PAGES_MAX = 8;
function ticketCustomerName(t) {
  return t.customer_business_then_name || t.customer_full_name || t.customer_fullname ||
    (t.customer && (t.customer.business_name || [t.customer.firstname, t.customer.lastname].filter(Boolean).join(' ').trim())) ||
    (t.customer_id ? 'Customer ' + t.customer_id : 'Unknown customer');
}
async function listActiveTickets({ subdomain, token }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const tickets = []; const seen = new Set();
  let truncated = false;
  try {
    for (let page = 1; page <= TICKET_PAGES_MAX; page++) {
      const res = await apiRequest(base, token, '/tickets?status=' + encodeURIComponent('Not Closed') + '&page=' + page);
      if (res.status === 401 || res.status === 403) return { ok: false, message: 'Syncro refused the API token. It needs the “Tickets – List/Search” permission. Check the token in Settings.' };
      if (res.status !== 200) {
        if (page === 1) return { ok: false, message: `Syncro returned HTTP ${res.status} when asked for the open tickets. Try again, or type the ticket number instead.` };
        truncated = true; break; // keep the pages already read
      }
      let j = {};
      try { j = await res.json(); } catch { /* ignore */ }
      const list = (j && (j.tickets || j.data)) || [];
      if (!Array.isArray(list)) break;
      for (const t of list) {
        if (!t || t.id == null || seen.has(String(t.id))) continue;
        seen.add(String(t.id));
        if (/resolved/i.test(String(t.status || ''))) continue; // second check
        tickets.push({ id: t.id, number: t.number, subject: t.subject || '', status: t.status || '', customerId: t.customer_id, customerName: ticketCustomerName(t) });
      }
      const totalPages = Number(j && j.meta && j.meta.total_pages) || 0;
      if (totalPages ? page >= totalPages : list.length < TICKETS_PER_PAGE) break;
      if (page === TICKET_PAGES_MAX) truncated = true;
    }
    return { ok: true, tickets, truncated, shown: tickets.length };
  } catch (e) {
    if (tickets.length) return { ok: true, tickets, truncated: true, shown: tickets.length };
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// Open tickets for ONE asset serial number or ONE customer, first page only.
// Used by the "this PC" lookup (syncro-thispc.js). Exactly one filter must be
// given: with none this would list every customer's tickets, so it refuses.
// Returns every row Syncro sent, in the same shape as listActiveTickets, so the
// caller can tell whether Syncro really applied the filter. assetIds is set
// only when the reply says which assets a ticket is linked to (the ticket
// list carries "assets", a single ticket carries "asset_ids").
async function listOpenTickets({ subdomain, token, assetSerial, customerId }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const serial = String(assetSerial == null ? '' : assetSerial).trim();
  const hasCustomer = customerId != null && String(customerId).trim() !== '';
  const cid = cleanId(customerId);
  let filter = '';
  if (serial && !hasCustomer && serial.length <= 100) filter = 'asset_serial=' + encodeURIComponent(serial);
  else if (!serial && cid) filter = 'customer_id=' + cid;
  if (!filter) return { ok: false, message: 'Give one serial number or one customer to list tickets for.' };
  try {
    const res = await apiRequest(base, token, '/tickets?status=' + encodeURIComponent('Not Closed') + '&' + filter);
    if (res.status === 401 || res.status === 403) return { ok: false, authError: true, message: 'Token rejected. The API token needs the Tickets - List/Search permission.' };
    if (res.status !== 200) return { ok: false, message: `Syncro returned HTTP ${res.status}.` };
    let j = null;
    try { j = await res.json(); } catch { return { ok: false, message: 'Syncro sent an unreadable ticket list.' }; }
    const list = j && j.tickets;
    if (!Array.isArray(list)) return { ok: false, message: 'Syncro sent an unexpected ticket list.' };
    const tickets = list.filter((t) => t && typeof t === 'object').map((t) => {
      const out = {
        id: t.id,
        number: t.number,
        subject: t.subject || '',
        status: t.status || '',
        customerId: t.customer_id,
        customerName:
          t.customer_business_then_name || t.customer_full_name || t.customer_fullname ||
          (t.customer && (t.customer.business_name || [t.customer.firstname, t.customer.lastname].filter(Boolean).join(' ').trim())) ||
          (t.customer_id ? 'Customer ' + t.customer_id : 'Unknown customer'),
      };
      const linked = Array.isArray(t.asset_ids) ? t.asset_ids
        : Array.isArray(t.assets) ? t.assets.map((a) => (a && typeof a === 'object' ? a.id : null))
          : null;
      if (linked) out.assetIds = linked.map((id) => cleanId(id)).filter(Boolean);
      return out;
    });
    return { ok: true, tickets };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

async function listAssetTypes({ subdomain, token }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  try {
    let res = await apiRequest(base, token, '/customer_asset_types');
    if (res.status === 404) res = await apiRequest(base, token, '/asset_types');
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Token rejected — the API token needs Assets permission.' };
    if (res.status !== 200) return { ok: false, message: `Syncro returned HTTP ${res.status}.` };
    let j = {};
    try { j = await res.json(); } catch { /* ignore */ }
    const raw = (j && (j.asset_types || j.customer_asset_types || j.data || j.types)) || [];
    const types = raw.map((t) => ({ id: t.id, name: t.name })).filter((t) => t.id && t.name);
    return { ok: true, types };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// Create a customer asset from this machine's details.
// assetTypeName (a typed type name, which POST /customer_assets accepts in place of
// asset_type_id) is used only when no asset type id is given.
async function createAsset({ subdomain, token, customerId, name, assetTypeId, assetTypeName, serial, properties }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const cid = cleanId(customerId);
  const tid = cleanId(assetTypeId);
  const typeName = tid ? '' : oneLine(assetTypeName, 100);
  if (!cid) return { ok: false, message: 'No customer selected — set a ticket first so the asset attaches to the right customer.' };
  if (!tid && !typeName) return { ok: false, message: 'Choose an asset type.' };
  try {
    const props = (properties && typeof properties === 'object' && !Array.isArray(properties)) ? properties : {};
    const body = { name: String(name || 'PC').slice(0, 200), customer_id: Number(cid), properties: props };
    if (tid) body.asset_type_id = Number(tid); else body.asset_type_name = typeName;
    if (serial) body.asset_serial = String(serial).slice(0, 100); // native "Serial Number" field
    const res = await apiRequest(base, token, '/customer_assets', { method: 'POST', body });
    if (res.status >= 200 && res.status < 300) {
      let id = null;
      try {
        const j = await res.json();
        id = (j && j.asset && j.asset.id) || (j && j.customer_asset && j.customer_asset.id) || (j && j.id) || null;
      } catch {
        /* ignore */
      }
      return { ok: true, message: `Asset created${id ? ` (#${id})` : ''}.`, assetId: id };
    }
    const detail = await readError(res);
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: `Syncro rejected it (HTTP ${res.status}).${detail ? ' ' + detail : ' The token needs permission to create assets.'}` };
    }
    return { ok: false, message: `Syncro returned HTTP ${res.status}.${detail ? ' ' + detail : ''}` };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// Fetch one customer (for their email + name) so the Emsisoft deploy popup can
// pre-fill the invite. Best-effort: returns ok:false with a message on failure.
async function getCustomer({ subdomain, token, customerId }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const id = cleanId(customerId);
  if (!id) return { ok: false, message: 'No customer selected.' };
  try {
    const res = await apiRequest(base, token, `/customers/${id}`);
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Token rejected — the API token needs Customers permission.' };
    if (res.status === 404) return { ok: false, message: `Customer ${id} not found.` };
    if (res.status !== 200) return { ok: false, message: `Syncro returned HTTP ${res.status}.` };
    let j = {};
    try { j = await res.json(); } catch { /* ignore */ }
    const c = (j && (j.customer || j.data)) || j || {};
    const name =
      c.business_then_name || c.business_name ||
      [c.firstname, c.lastname].filter(Boolean).join(' ').trim() ||
      c.fullname || c.full_name || '';
    // Every form Syncro may use for this customer (the agent installer could
    // print any of them), for the stop-if-different check.
    const names = [...new Set([
      c.business_then_name, c.business_and_full_name, c.business_name,
      [c.firstname, c.lastname].filter(Boolean).join(' ').trim(), c.fullname, c.full_name, name,
    ].map((n) => String(n || '').trim()).filter(Boolean))];
    return { ok: true, customer: { id: c.id || Number(id), email: c.email || '', name, names } };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// Where Syncro's agent installer should file a PC for one customer: the id of
// the customer's top-level policy folder. Syncro's own per-organisation
// command line is `--console --customerid <id> --folderid <folder>`, and its
// "Get RMM Agent Installer" pop-up defaults to the top-level folder.
//
// Why it matters: the account-wide installer link carries a default customer
// AND a policy folder of its own (it decodes to "<customer>-<time>-<n>-<folder>").
// Given only --customerid, the installer keeps that folder, which belongs to a
// different customer, and either fails or files the PC in the wrong place.
//
// GET /policy_folders?customer_id=<id>. The reply is read defensively (the
// list may be under policy_folders or data, or be the array itself); only
// folders that belong to this customer and have no parent count. One such
// folder gives { ok, folderId }. None, or more than one, gives ok:false with a
// plain message, so the caller refuses rather than guess.
function pickRootFolder(json, customerId) {
  const raw = Array.isArray(json) ? json : ((json && (json.policy_folders || json.policyFolders || json.data || json.folders)) || []);
  const list = (Array.isArray(raw) ? raw : []).filter((f) => f && typeof f === 'object' && cleanId(f.id));
  // A folder for ANY other customer proves Syncro ignored the customer filter:
  // refuse rather than pick from the whole account.
  if (list.some((f) => f.customer_id != null && String(f.customer_id) !== String(customerId))) return { folderId: '', found: 0, unfiltered: true };
  const mine = list;
  const roots = mine.filter((f) => f.parent_id == null || f.parent_id === '' || String(f.parent_id) === '0');
  if (roots.length === 1) return { folderId: cleanId(roots[0].id), found: mine.length };
  return { folderId: '', found: mine.length, roots: roots.length };
}
async function agentFolder({ subdomain, token, customerId }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const id = cleanId(customerId);
  if (!id) return { ok: false, message: 'No customer selected.' };
  const r = await call(base, token, '/policy_folders?customer_id=' + id, { perm: 'Policy Folders - List', notFound: 'Syncro did not recognise the policy folders request (HTTP 404)' });
  // reason: auth | offline | http404 | http | notFound (only notFound is about the customer).
  if (!r.ok) return { ok: false, auth: !!r.auth, reason: r.auth ? 'auth' : r.offline ? 'offline' : r.status === 404 ? 'http404' : 'http', message: String(r.error || '').replace(/\s*$/, '') };
  const pick = pickRootFolder(r.json, id);
  if (pick.folderId) return { ok: true, folderId: pick.folderId };
  if (pick.unfiltered) return { ok: false, reason: 'http', message: 'Syncro returned policy folders for other customers too, so the right one could not be picked safely' };
  return { ok: false, reason: 'notFound', message: pick.found ? 'Syncro lists ' + pick.found + ' policy folders for this customer but not exactly one top-level folder' : 'Syncro has no policy folder for this customer' };
}

async function postComment({ subdomain, token, ticketId, subject, body, hidden }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, message: 'No ticket is set. Pick the ticket in the top bar first.' };
  const text = String(body == null ? '' : body);
  if (text.length > MAX_NOTE_BODY) return { ok: false, message: 'That note is too long to post to a ticket. Shorten it and try again.' };
  try {
    const res = await apiRequest(base, token, `/tickets/${id}/comment`, {
      method: 'POST',
      body: {
        subject: String(subject || 'TM Toolset Issue Scan').replace(/[\r\n]+/g, ' ').slice(0, MAX_NOTE_SUBJECT),
        body: text,
        hidden: hidden !== false,
        do_not_email: true,
      },
    });
    if (res.status >= 200 && res.status < 300) {
      let commentId = null;
      try {
        const j = await res.json();
        commentId = (j && j.comment && j.comment.id) || (j && j.id) || null;
      } catch {
        /* ignore body parse */
      }
      // No number here: `id` is Syncro's internal id, not the ticket number on
      // screen. Callers that know the number say it themselves.
      return { ok: true, message: 'Posted to the ticket.', commentId };
    }
    const detail = await readError(res);
    if (res.status === 404) return { ok: false, message: `The ticket was not found in Syncro. Pick it again in the top bar.${detail ? ' ' + detail : ''}` };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: `Syncro rejected the comment (HTTP ${res.status}).${detail ? ' ' + detail : ' Check the token has ticket edit/comment permission.'}` };
    }
    return { ok: false, message: `Syncro returned HTTP ${res.status}.${detail ? ' ' + detail : ''}` };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// Pull Syncro's real error text out of a failed response (JSON {message:[...]}
// or plain text), so we surface the actual reason instead of a guess.
// Add a billable line item to a ticket (POST /tickets/{id}/add_line_item).
// Syncro requires name + description even when a product_id is supplied.
async function addTicketLineItem({ subdomain, token, ticketId, name, description, quantity, price, cost, taxable, productId }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const tkt = cleanId(ticketId);
  if (!tkt) return { ok: false, message: 'No ticket is set in the top bar.' };
  const nm = String(name || '').trim();
  if (!nm) return { ok: false, message: 'The line item needs a name.' };
  try {
    const body = { name: nm, description: String(description || nm), quantity: quantity || 1 };
    // Ticket line items take price_retail / price_cost (Syncro API: POST
    // /tickets/{id}/add_line_item). "price" and "cost" are the ESTIMATE line
    // names and are ignored here, which left the line at the product's price
    // or at nothing.
    const money = (v) => { const n = Math.round(Number(v) * 100) / 100; return Number.isFinite(n) ? n : null; };
    if (price != null && money(price) != null) body.price_retail = money(price);
    if (cost != null && money(cost) != null) body.price_cost = money(cost);
    if (taxable != null) body.taxable = !!taxable;
    if (cleanId(productId)) body.product_id = Number(cleanId(productId));
    const res = await apiRequest(base, token, '/tickets/' + tkt + '/add_line_item', { method: 'POST', body });
    if (res.status >= 200 && res.status < 300) {
      let id = null;
      try { const j = await res.json(); id = (j && j.line_item && j.line_item.id) || (j && j.id) || null; } catch { /* ignore */ }
      return { ok: true, lineItemId: id };
    }
    const detail = await readError(res);
    if (res.status === 401 || res.status === 403) return { ok: false, message: `Syncro rejected it (HTTP ${res.status}).${detail ? ' ' + detail : ' The token needs permission to edit tickets.'}` };
    if (res.status === 404) return { ok: false, message: 'Ticket not found — re-select it in the top bar.' };
    return { ok: false, message: `Syncro returned HTTP ${res.status}.${detail ? ' ' + detail : ''}` };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// Create an estimate for a customer, then add priced line items. Two-step by
// necessity: the nested line_items on POST /estimates accept only item/name/
// product_id/quantity (no price/cost/taxable, per the API spec), so each priced
// line is POSTed to /estimates/{id}/line_items. Estimates are NOT idempotent,
// so this NEVER auto-retries — it reports how many lines were added vs failed.
// Date is required by Syncro (a 422 returns "date can't be blank").
async function createEstimate({ subdomain, token, customerId, ticketId, name, note, lines }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const cid = cleanId(customerId);
  if (!cid) return { ok: false, message: 'No customer selected — set a ticket first so the estimate attaches to the right customer.' };
  try {
    const body = { customer_id: Number(cid), date: new Date().toISOString(), status: 'Fresh' };
    if (name) body.name = String(name);
    if (note) body.note = String(note);
    if (cleanId(ticketId)) body.ticket_id = Number(cleanId(ticketId));
    const res = await apiRequest(base, token, '/estimates', { method: 'POST', body });
    if (!(res.status >= 200 && res.status < 300)) {
      const detail = await readError(res);
      if (res.status === 401 || res.status === 403) return { ok: false, message: `Syncro rejected it (HTTP ${res.status}).${detail ? ' ' + detail : ' The token needs the Estimates - Create permission.'}` };
      return { ok: false, message: `Syncro returned HTTP ${res.status}.${detail ? ' ' + detail : ''}` };
    }
    let id = null, number = null;
    try { const j = await res.json(); const e = (j && j.estimate) || j || {}; id = e.id || null; number = e.number || null; } catch { /* ignore */ }
    if (!id) return { ok: false, message: 'Syncro created the estimate but did not return its id.' };
    const url = base.replace('/api/v1', '') + '/estimates/' + id;
    let added = 0; const failed = [];
    for (const ln of (lines || [])) {
      const itemName = String(ln.name || ln.item || 'Part').trim();
      const lbody = { item: String(ln.item || ln.name || 'Part'), name: itemName, quantity: ln.quantity || 1 };
      if (ln.price != null) lbody.price = Math.round(Number(ln.price) * 100) / 100;
      if (ln.cost != null) lbody.cost = Math.round(Number(ln.cost) * 100) / 100;
      if (ln.taxable != null) lbody.taxable = !!ln.taxable;
      try {
        const lr = await apiRequest(base, token, '/estimates/' + id + '/line_items', { method: 'POST', body: lbody });
        if (lr.status >= 200 && lr.status < 300) added++;
        else { const d = await readError(lr); failed.push(itemName + (d ? ' (' + d + ')' : '')); }
      } catch (e) { failed.push(itemName + ' (' + e.message + ')'); }
    }
    let message = `Estimate ${number ? '#' + number + ' ' : ''}created with ${added} line${added === 1 ? '' : 's'}.`;
    if (failed.length) message += ` ${failed.length} line(s) could not be added: ${failed.join('; ')}`;
    return { ok: true, estimateId: id, number, url, added, failed, message };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

async function readError(res) {
  let bodyText = '';
  try { bodyText = await res.text(); } catch { /* ignore */ }
  let detail = bodyText ? bodyText.slice(0, 400) : '';
  try {
    const j = JSON.parse(bodyText);
    if (j && j.message) detail = Array.isArray(j.message) ? j.message.join('; ') : String(j.message);
    else if (j && j.error) detail = String(j.error);
  } catch {
    /* not JSON — keep raw text */
  }
  return detail;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function gbp(n) { return '£' + (Number(n) || 0).toFixed(2); }

// Create a catalogue product, or update its price if one with the same name
// already exists. Used by the Parts & Quotes tab so a quote can become a
// reusable Syncro product without making duplicates.
async function upsertProduct({ subdomain, token, name, priceRetail, priceCost, description }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const nm = String(name || '').trim();
  if (!nm) return { ok: false, message: 'The product needs a name.' };
  const retail = priceRetail != null ? Math.round(Number(priceRetail) * 100) / 100 : null;
  const cost = priceCost != null ? Math.round(Number(priceCost) * 100) / 100 : null;
  try {
    // 1) Look for an existing product with the same name.
    // Syncro returns 25 products per page (no per_page), so a free-text search
    // can miss an exact match that sits further down. Ask by name first (the
    // documented exact filter), then fall back to the free-text search.
    let existing = null;
    try {
      for (const filter of ['name', 'query']) {
        const res = await apiRequest(base, token, '/products?' + filter + '=' + encodeURIComponent(nm));
        if (res.status === 401 || res.status === 403) {
          return { ok: false, message: `Token rejected (HTTP ${res.status}) — the API token needs Products permission.` };
        }
        if (res.status !== 200) continue;
        let j = {};
        try { j = await res.json(); } catch { /* ignore */ }
        const list = (j && (j.products || j.data)) || [];
        existing = (Array.isArray(list) ? list : []).find((p) => p && String(p.name || '').trim().toLowerCase() === nm.toLowerCase()) || null;
        if (existing) break;
      }
    } catch { /* unreachable search -> fall through and attempt create */ }

    // 2) Update the price if it differs.
    if (existing) {
      const curRetail = Number(existing.price_retail);
      const curCost = Number(existing.price_cost);
      const needRetail = retail != null && Math.abs((curRetail || 0) - retail) >= 0.005;
      const needCost = cost != null && Math.abs((curCost || 0) - cost) >= 0.005;
      if (!needRetail && !needCost) {
        return { ok: true, action: 'unchanged', productId: existing.id, message: `“${nm}” already in Syncro at ${gbp(curRetail)} — no change needed.` };
      }
      const body = {};
      if (needRetail) body.price_retail = retail;
      if (needCost) body.price_cost = cost;
      const up = await apiRequest(base, token, '/products/' + existing.id, { method: 'PUT', body });
      if (up.status >= 200 && up.status < 300) {
        return { ok: true, action: 'updated', productId: existing.id, message: `Updated “${nm}”${needRetail ? ` — price now ${gbp(retail)}` : ''}${needCost ? ` (cost ${gbp(cost)})` : ''}.` };
      }
      const d = await readError(up);
      return { ok: false, message: `Couldn’t update the product (HTTP ${up.status}).${d ? ' ' + d : ''}` };
    }

    // 3) Create a new product.
    const body = { name: nm };
    if (retail != null) body.price_retail = retail;
    if (cost != null) body.price_cost = cost;
    if (description) body.description = description;
    const res = await apiRequest(base, token, '/products', { method: 'POST', body });
    if (res.status >= 200 && res.status < 300) {
      let id = null;
      try { const j = await res.json(); id = (j && j.product && j.product.id) || (j && j.id) || null; } catch { /* ignore */ }
      return { ok: true, action: 'created', productId: id, message: `Created “${nm}” at ${gbp(retail)}.` };
    }
    const d = await readError(res);
    if (res.status === 401 || res.status === 403) return { ok: false, message: `Syncro rejected it (HTTP ${res.status}).${d ? ' ' + d : ' The token needs permission to create products.'}` };
    return { ok: false, message: `Syncro returned HTTP ${res.status}.${d ? ' ' + d : ''}` };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro: ' + e.message };
  }
}

// `brand` is the shop name from Branding settings, when one is set.
function buildFindingsComment(result, brand) {
  const r = result || {};
  const shop = String(brand || '').trim().slice(0, 80) || 'Technical Merritt Computer Services';
  const sys = (r.data && r.data.system) || {};
  const counts = r.counts || {};
  const when = new Date(r.generatedAt || Date.now()).toLocaleString('en-GB');
  const out = [];
  out.push(`<p><strong>TM Toolset &mdash; Issue Scan</strong><br>${esc(when)}</p>`);
  out.push(`<p><strong>Health score: ${esc(r.score)}/100</strong> &mdash; ${esc(counts.critical || 0)} critical, ${esc(counts.warning || 0)} warning, ${esc(counts.info || 0)} info</p>`);
  out.push(`<p>${esc(sys.manufacturer || '')} ${esc(sys.model || '')} &middot; ${esc(sys.caption || '')} ${esc(sys.displayVersion || '')} &middot; ${esc(sys.cpu || '')} &middot; ${esc(sys.ramGB || '?')} GB RAM</p>`);

  const bySev = {};
  for (const f of Array.isArray(r.findings) ? r.findings : []) if (f) (bySev[f.severity] = bySev[f.severity] || []).push(f);
  for (const sev of ['critical', 'warning', 'info']) {
    const list = bySev[sev] || [];
    if (!list.length) continue;
    out.push(`<p><strong>${sev.toUpperCase()} (${list.length})</strong></p><ul>`);
    for (const f of list) {
      let li = `<li><strong>${esc(f.title)}</strong> &mdash; ${esc(f.summary)}`;
      if (f.recommendation) li += `<br><em>Recommended:</em> ${esc(f.recommendation)}`;
      li += '</li>';
      out.push(li);
    }
    out.push('</ul>');
  }
  out.push(`<p><em>Generated by TM Toolset &middot; ${esc(shop)}</em></p>`);
  return out.join('\n');
}

// The private note from Ask Claude. What the technician says fixed it comes
// first; Claude's part is always marked as advice, never as the finding.
function buildClaudeNote({ problem, fixed, cause } = {}, brand) {
  const shop = String(brand || '').trim().slice(0, 80) || 'Technical Merritt Computer Services';
  const lines = (s) => esc(String(s || '').trim()).replace(/\r?\n/g, '<br>');
  return [
    `<p><strong>TM Toolset &mdash; Diagnosis notes</strong><br>${esc(new Date().toLocaleString('en-GB'))}</p>`,
    `<p><strong>Problem:</strong> ${lines(problem)}</p>`,
    `<p><strong>Fixed by (technician):</strong> ${lines(fixed) || 'Fix not confirmed'}</p>`,
    `<p><strong>Claude suggested (advice only):</strong> ${lines(cause)}</p>`,
    `<p><em>Generated by TM Toolset &middot; ${esc(shop)}</em></p>`,
  ].join('\n');
}

// Search Syncro's assets by free text (serial number or PC name) and return a
// plain list with each asset's OWNING customer as Syncro records it. Used to
// confirm, after an agent install, which customer Syncro actually filed this
// PC under — the only trustworthy answer, because it comes from Syncro itself.
// Reads every page (Syncro returns 25 per page); fails rather than returning a
// partial list. authError is set when the token is refused.
async function searchAssets({ subdomain, token, query, maxPages }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: 'Syncro subdomain is not set' };
  if (!token) return { ok: false, message: 'Syncro API token is not set' };
  const q = String(query || '').trim();
  if (!q) return { ok: true, assets: [] };
  const cap = Math.max(1, Math.min(Number(maxPages) || 12, 40));
  const assets = [];
  try {
    for (let page = 1; page <= cap; page++) {
      const res = await apiRequest(base, token, '/customer_assets?query=' + encodeURIComponent(q) + '&page=' + page);
      if (res.status === 401 || res.status === 403) return { ok: false, authError: true, message: 'Syncro refused the API token for assets (it needs the Assets view/search permission)' };
      if (res.status !== 200) return { ok: false, message: 'Syncro returned HTTP ' + res.status + ' while searching assets' };
      let j = {};
      try { j = await res.json(); } catch { return { ok: false, message: 'Syncro sent an unreadable asset list' }; }
      const raw = (j && (j.assets || j.customer_assets || j.data)) || [];
      if (!Array.isArray(raw)) return { ok: false, message: 'Syncro sent an unexpected asset list' };
      for (const a of raw) {
        if (!a || a.id == null) continue;
        const c = a.customer || {};
        const customerName =
          c.business_then_name || c.business_name ||
          [c.firstname, c.lastname].filter(Boolean).join(' ').trim() ||
          c.fullname || c.full_name || '';
        assets.push({
          id: a.id,
          name: a.name || '',
          serial: a.asset_serial || '',
          customerId: a.customer_id != null ? String(a.customer_id) : (c.id != null ? String(c.id) : ''),
          customerName,
          createdAt: a.created_at || '',
          updatedAt: a.updated_at || '',
          managed: assetManaged(a),
        });
      }
      const meta = (j && j.meta) || {};
      const totalPages = Number(meta.total_pages) || 0;
      if (raw.length === 0 || (totalPages && page >= totalPages) || (!totalPages && raw.length < 25)) return { ok: true, assets };
    }
    return { ok: false, message: 'Too many Syncro assets match "' + q + '" to check them all' };
  } catch (e) {
    return { ok: false, message: 'Could not reach Syncro (' + e.message + ')' };
  }
}

// The serial numbers on one customer's assets (TM Rescue's "is this the right
// ticket for this PC?" check). GET /customer_assets?customer_id=<id>, every
// page up to maxPages. Returns { ok: true, serials: [...] } (trimmed, blanks
// left out) or { ok: false, message, authError? }. Only serials leave here:
// no names, no other fields.
async function customerAssetSerials({ subdomain, token, customerId, maxPages }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const cid = cleanId(customerId);
  if (!cid) return { ok: false, message: 'Syncro did not say which customer the ticket belongs to.' };
  const cap = Math.max(1, Math.min(Number(maxPages) || 8, 20));
  const serials = [];
  try {
    for (let page = 1; page <= cap; page++) {
      const res = await apiRequest(base, token, '/customer_assets?customer_id=' + encodeURIComponent(cid) + '&page=' + page);
      if (res.status === 401 || res.status === 403) return { ok: false, authError: true, message: 'Syncro refused the API token for assets (it needs the Assets view/search permission).' };
      if (res.status !== 200) return { ok: false, message: 'Syncro returned HTTP ' + res.status + ' while reading the customer’s assets.' };
      let j = {};
      try { j = await res.json(); } catch { return { ok: false, message: 'Syncro sent an unreadable asset list.' }; }
      const raw = (j && (j.assets || j.customer_assets || j.data)) || [];
      if (!Array.isArray(raw)) return { ok: false, message: 'Syncro sent an unexpected asset list.' };
      for (const a of raw) {
        if (!a || typeof a !== 'object') continue;
        // Only this customer's assets count, whatever the filter returned.
        if (a.customer_id != null && String(a.customer_id) !== cid) continue;
        const s = String(a.asset_serial == null ? '' : a.asset_serial).trim().slice(0, 100);
        if (s) serials.push(s);
      }
      const meta = (j && j.meta) || {};
      const totalPages = Number(meta.total_pages) || 0;
      if (raw.length === 0 || (totalPages && page >= totalPages) || (!totalPages && raw.length < 25)) return { ok: true, serials };
    }
    return { ok: false, message: 'This customer has too many assets in Syncro to check them all.' };
  } catch (e) {
    return { ok: false, offline: true, message: 'Could not reach Syncro (' + e.message + ').' };
  }
}

// ===========================================================================
// Ticket panel and labour timer (used by syncro-ticket-ipc.js).
//
// Everything here returns { ok: true, data } or { ok: false, error }. Rules:
//   - Ids go through cleanId() before they reach an address or a body.
//   - Only a trimmed, plain-text copy of Syncro's answer leaves this file. No
//     cost prices, no raw HTML, no fields the screen does not show.
//   - The customer a ticket belongs to is always read from Syncro here. A
//     customer id from the renderer is never accepted.
//   - Nothing is stored or logged here. The caller logs ticket ids, counts and
//     minutes only.
// Field names are taken from Syncro's OpenAPI file. Where that file is silent
// the code refuses or warns rather than guesses.
// ===========================================================================
const MAX_NOTES = 10;
const MAX_NOTE_TEXT = 2000;
const MAX_REPORTED_TEXT = 4000;
const MAX_HISTORY = 25;
const MAX_TIMER_NOTE = 200;
const MAX_TIMER_MINUTES = 1440;
const PERM_HELP = ' In Syncro go to Admin, then API Tokens, open this token and tick that permission.';
const UNREADABLE = 'Syncro sent an answer the app could not read. Try again.';
const NO_TICKET = 'No ticket is set. Pick the ticket in the top bar first.';
const TIMER_PERM = 'Ticket Timers - Overview';

// One line of plain text: control characters and line breaks become spaces.
function oneLine(v, max) {
  if (v == null || typeof v === 'object') return '';
  return String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', middot: '·',
  hellip: '…', pound: '£', euro: '€', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', deg: '°', copy: '©', reg: '®', trade: '™',
};
function decodeEntities(s) {
  // One pass, so "&amp;lt;" becomes "&lt;" and is not decoded a second time.
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e) => {
    if (e[0] === '#') {
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!(n > 0 && n <= 0x10ffff) || (n >= 0xd800 && n <= 0xdfff)) return '';
      return String.fromCodePoint(n);
    }
    const k = e.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENTITIES, k) ? ENTITIES[k] : m;
  });
}

// Ticket comments can arrive as HTML. Turn them into plain text: tags removed,
// common entities decoded, line breaks kept. The renderer still uses
// textContent, so anything left that looks like a tag stays inert text.
function plainText(v, max) {
  if (v == null || typeof v === 'object') return '';
  let s = String(v);
  if (s.length > 200000) s = s.slice(0, 200000);
  s = s.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|ul|ol|table|blockquote)\s*>/gi, '\n');
  for (let i = 0; i < 5; i++) {
    const next = s.replace(/<\/?[a-z][^<>]*>/gi, '');
    if (next === s) break;
    s = next;
  }
  s = decodeEntities(s)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.slice(0, max);
}

function isoDate(v) {
  if (v == null || v === '' || typeof v === 'object') return '';
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

function connect(subdomain, token) {
  const host = syncroHost(subdomain);
  if (!host) return { error: subdomainProblem(subdomain) };
  if (!token) return { error: 'Syncro API token is not set. Add it in Settings.' };
  return { host, base: 'https://' + host + '/api/v1' };
}

// Syncro's own reason for a refusal, as one short line.
async function errorDetail(res) {
  let bodyText = '';
  try { bodyText = await res.text(); } catch { /* ignore */ }
  if (!bodyText) return '';
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    const src = j && (j.errors != null ? j.errors : (j.message != null ? j.message : j.error));
    if (Array.isArray(src)) detail = src.filter((x) => typeof x === 'string').join('; ');
    else if (typeof src === 'string') detail = src;
  } catch { /* not JSON: say nothing rather than show a web page */ }
  detail = oneLine(detail, 200);
  return detail ? 'Syncro said: ' + detail + (/[.!?]$/.test(detail) ? '' : '.') : '';
}

// Syncro's clock, from the reply's Date header, so a PC with the wrong time
// still shows the right elapsed time. Falls back to this PC's clock.
function serverNow(res) {
  let ms = NaN;
  try { ms = Date.parse(res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('date') : ''); } catch { ms = NaN; }
  return Number.isFinite(ms) ? ms : Date.now();
}

// One request, with the usual failures turned into plain messages.
async function call(base, token, pathname, opts) {
  const o = opts || {};
  let res;
  try {
    res = await apiRequest(base, token, pathname, { method: o.method, body: o.body });
  } catch {
    return { ok: false, offline: true, error: 'Could not reach Syncro. Check the internet connection and try again.' };
  }
  const status = res.status;
  if (status === 401 || status === 403) {
    return { ok: false, status, auth: true, error: 'Syncro refused this (HTTP ' + status + '). The API token probably needs the “' + (o.perm || 'Tickets') + '” permission.' + PERM_HELP };
  }
  if (status === 404) return { ok: false, status, error: o.notFound || 'Syncro could not find that ticket. Pick the ticket again in the top bar.' };
  if (!(status >= 200 && status < 300)) {
    const detail = await errorDetail(res);
    return { ok: false, status, error: 'Syncro returned HTTP ' + status + '.' + (detail ? ' ' + detail : ' Try again in a moment.') };
  }
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { ok: true, status, json, now: serverNow(res) };
}
const fail = (r) => ({ ok: false, error: r.error });

// GET /tickets/{id}, checked to be the ticket that was asked for.
async function readTicket(conn, token, id) {
  const r = await call(conn.base, token, '/tickets/' + id, { perm: 'Tickets - View Details' });
  if (!r.ok) return r;
  const t = r.json && r.json.ticket;
  if (!t || typeof t !== 'object' || String(t.id) !== id) return { ok: false, error: UNREADABLE };
  return { ok: true, ticket: t };
}

function commentTime(c) {
  const ms = Date.parse(String((c && c.created_at) || ''));
  return Number.isFinite(ms) ? ms : 0;
}

// What the ticket panel shows. Trimmed in main: the renderer never sees the raw ticket.
async function ticketDetail({ subdomain, token, ticketId }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  const r = await readTicket(conn, token, id);
  if (!r.ok) return fail(r);
  const t = r.ticket;

  // Oldest comment = what was written when the ticket was opened.
  const comments = (Array.isArray(t.comments) ? t.comments : [])
    .filter((c) => c && typeof c === 'object')
    .sort((a, b) => (commentTime(a) - commentTime(b)) || ((Number(a.id) || 0) - (Number(b.id) || 0)));
  const first = comments.length ? comments[0] : null;
  const notes = comments.slice(1).reverse().slice(0, MAX_NOTES).map((c) => ({
    subject: oneLine(c.subject, 160),
    body: plainText(c.body, MAX_NOTE_TEXT),
    hidden: c.hidden === true,
    tech: oneLine(c.tech, 80),
    createdAt: isoDate(c.created_at),
  }));

  const lineItems = (Array.isArray(t.line_items) ? t.line_items : [])
    .filter((li) => li && typeof li === 'object')
    .slice(0, 50)
    .map((li) => {
      const q = Number(li.quantity);
      return { name: oneLine(li.name, 160), quantity: Number.isFinite(q) && q > 0 ? Math.round(q * 100) / 100 : null };
    })
    .filter((li) => li.name);

  const assets = (Array.isArray(t.assets) ? t.assets : [])
    .filter((a) => a && typeof a === 'object' && cleanId(a.id))
    .slice(0, 20)
    .map((a) => ({ id: Number(cleanId(a.id)), name: oneLine(a.name, 120), serial: oneLine(a.asset_serial, 100) }));

  const cust = (t.customer && typeof t.customer === 'object') ? t.customer : {};
  return {
    ok: true,
    data: {
      id: Number(id),
      number: oneLine(t.number, 20),
      subject: oneLine(t.subject, 200),
      status: oneLine(t.status, 60),
      problemType: oneLine(t.problem_type, 80),
      priority: oneLine(t.priority, 60),
      dueDate: isoDate(t.due_date),
      createdAt: isoDate(t.created_at),
      reported: first ? plainText(first.body, MAX_REPORTED_TEXT) : '',
      notes,
      lineItems,
      assets,
      // Built here from the allow-listed host. Never taken from the renderer or from Syncro's reply.
      url: 'https://' + conn.host + '/tickets/' + id,
      contact: { phone: oneLine(cust.phone, 60), mobile: oneLine(cust.mobile, 60), email: oneLine(cust.email, 160) },
    },
  };
}

// Other jobs for the ticket's customer. The customer id comes from Syncro's
// own copy of the ticket, and rows for any other customer are dropped.
async function ticketHistory({ subdomain, token, ticketId }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  const own = await readTicket(conn, token, id);
  if (!own.ok) return fail(own);
  const cid = cleanId(own.ticket.customer_id);
  if (!cid) return { ok: false, error: 'Syncro did not say which customer this ticket belongs to, so earlier jobs cannot be shown.' };
  const r = await call(conn.base, token, '/tickets?customer_id=' + cid, { perm: 'Tickets - List/Search' });
  if (!r.ok) return fail(r);
  const rows = r.json && r.json.tickets;
  if (!Array.isArray(rows)) return { ok: false, error: UNREADABLE };
  const jobs = rows
    .filter((x) => x && typeof x === 'object' && String(x.customer_id) === cid && String(x.id) !== id)
    .map((x) => ({ number: oneLine(x.number, 20), subject: oneLine(x.subject, 200), status: oneLine(x.status, 60), createdAt: isoDate(x.created_at) }))
    .filter((x) => /^\d{1,12}$/.test(x.number))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
    .slice(0, MAX_HISTORY);
  const pages = Number(r.json && r.json.meta && r.json.meta.total_pages) || 0;
  return { ok: true, data: { jobs, more: pages > 1 } };
}

// The account's own status names, and whether stopping a timer adds a charge.
async function ticketSettings({ subdomain, token }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const r = await call(conn.base, token, '/tickets/settings', { perm: 'Tickets - List/Search', notFound: 'Syncro did not send its ticket settings. Try again.' });
  if (!r.ok) return fail(r);
  const j = (r.json && typeof r.json === 'object') ? r.json : {};
  const seen = new Set();
  const statuses = [];
  for (const s of (Array.isArray(j.ticket_status_list) ? j.ticket_status_list : [])) {
    if (typeof s !== 'string') continue;
    if (!s || s.length > 60 || /[\u0000-\u001f\u007f]/.test(s) || s !== s.trim() || seen.has(s)) continue;
    seen.add(s);
    statuses.push(s);
    if (statuses.length >= 60) break;
  }
  if (!statuses.length) return { ok: false, error: 'Syncro did not send its list of ticket statuses. Try again.' };
  const has = Object.prototype.hasOwnProperty.call(j, 'ticket_timer_charge_by_default');
  // Issue types ("problem types"), for Create ticket. The same checks as the statuses.
  const problemTypes = [];
  const seenP = new Set();
  const rawP = Array.isArray(j.problem_types) ? j.problem_types : (Array.isArray(j.ticket_problem_types) ? j.ticket_problem_types : []);
  for (const s of rawP) {
    if (typeof s !== 'string') continue;
    if (!s || s.length > 60 || /[\u0000-\u001f\u007f]/.test(s) || s !== s.trim() || seenP.has(s)) continue;
    seenP.add(s);
    problemTypes.push(s);
    if (problemTypes.length >= 60) break;
  }
  return { ok: true, data: { statuses, problemTypes, chargeTimersByDefault: has ? !!j.ticket_timer_charge_by_default : null } };
}

// Change a ticket's status. `allowed` is the list main read from Syncro; the
// status must be exactly one of them. Only the status is sent.
async function setTicketStatus({ subdomain, token, ticketId, status, allowed }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  if (typeof status !== 'string' || !Array.isArray(allowed) || !allowed.includes(status)) {
    return { ok: false, error: 'That status is not in your Syncro status list. Close the ticket panel, open it again and pick a status from the list.' };
  }
  const UNSURE = 'The status may or may not have changed: ';
  const r = await call(conn.base, token, '/tickets/' + id, { method: 'PUT', body: { status }, perm: 'Tickets - Edit' });
  if (!r.ok) {
    // The request may have reached Syncro before the connection dropped.
    if (r.offline) return { ok: false, error: UNSURE + 'the app lost its connection to Syncro. Check the internet connection, then open the ticket panel again to see the status.' };
    return fail(r);
  }
  // Syncro answers with the ticket. If that cannot be read, read the ticket again rather than assume.
  let t = r.json && r.json.ticket;
  if (!t || typeof t !== 'object' || typeof t.status !== 'string') {
    const again = await readTicket(conn, token, id);
    t = again.ok ? again.ticket : null;
    if (!t || typeof t.status !== 'string') {
      return { ok: false, error: UNSURE + 'Syncro accepted the request but the app could not read its answer. Open the ticket panel again to see the status.' };
    }
  }
  if (t.status !== status) {
    return { ok: false, error: 'Syncro did not change the status. It is still “' + oneLine(t.status, 60) + '”. Check the ticket in Syncro.' };
  }
  return { ok: true, data: { status } };
}

// The technician this API token belongs to (GET /me), so only their own timer is shown and stopped.
async function currentUserId({ subdomain, token }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const r = await call(conn.base, token, '/me', { perm: 'Tickets' });
  if (!r.ok) return fail(r);
  const uid = cleanId(r.json && r.json.user_id);
  return uid ? { ok: true, data: { userId: uid } } : { ok: false, error: UNREADABLE };
}

// A timer row from Syncro, kept only if it is live (running or paused, no end
// time, readable start) AND belongs to the ticket that was asked about.
function liveTimer(row, ticketId) {
  if (!row || typeof row !== 'object') return null;
  const id = cleanId(row.id);
  if (!id || String(row.ticket_id) !== ticketId) return null;
  const status = String(row.status == null ? '' : row.status).toLowerCase().replace(/^status_/, '');
  if (status !== 'running' && status !== 'paused') return null;
  if (row.end_time != null && row.end_time !== '') return null;
  const startMs = Date.parse(String(row.start_time == null ? '' : row.start_time));
  if (!Number.isFinite(startMs)) return null;
  const el = row.elapsed_seconds == null ? NaN : Number(row.elapsed_seconds);
  return {
    id, status, startMs,
    userId: cleanId(row.user_id),
    billable: typeof row.billable === 'boolean' ? row.billable : null,
    elapsedSeconds: Number.isFinite(el) && el >= 0 ? Math.round(el) : null,
  };
}

// Live timers on a ticket, oldest first. With a user id, other technicians' timers are left out.
async function liveTimers(conn, token, id, userId) {
  const replies = await Promise.all(['running', 'paused'].map((st) =>
    call(conn.base, token, '/ticket_timers?ticket_id=' + id + '&status=' + st, { perm: TIMER_PERM, notFound: 'Syncro could not list the timers for this ticket. Try again.' })));
  const found = new Map();
  let now = Date.now();
  for (const r of replies) {
    if (!r.ok) return r;
    const rows = r.json && r.json.ticket_timers;
    if (!Array.isArray(rows)) return { ok: false, error: UNREADABLE };
    now = r.now;
    for (const row of rows) {
      const t = liveTimer(row, id);
      if (t && !found.has(t.id)) found.set(t.id, t);
    }
  }
  const mine = cleanId(userId);
  const timers = [...found.values()]
    .filter((t) => !mine || !t.userId || t.userId === mine)
    .sort((a, b) => a.startMs - b.startMs);
  return { ok: true, timers, now };
}

function elapsedOf(t, now) {
  if (t.status === 'paused' && t.elapsedSeconds != null) return t.elapsedSeconds;
  return Math.max(0, Math.round((now - t.startMs) / 1000));
}
function timerView(t, now) {
  return {
    running: t.status === 'running',
    paused: t.status === 'paused',
    startedAt: new Date(t.startMs).toISOString(),
    elapsedSeconds: elapsedOf(t, now),
    billable: t.billable,
  };
}

// Is a timer live on this ticket, and since when? Syncro holds the timer; nothing is kept here.
async function timerState({ subdomain, token, ticketId, userId }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  const r = await liveTimers(conn, token, id, userId);
  if (!r.ok) return fail(r);
  if (!r.timers.length) return { ok: true, data: { running: false, paused: false, startedAt: '', elapsedSeconds: 0, billable: null } };
  return { ok: true, data: timerView(r.timers[0], r.now) };
}

// Start a timer. If one is already running on the ticket it is returned and
// nothing new is created. A paused one is resumed (Syncro does that itself on
// POST /ticket_timers). Billable is left to the account's own default.
async function timerStart({ subdomain, token, ticketId, userId }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  const before = await liveTimers(conn, token, id, userId);
  if (!before.ok) return fail(before);
  const running = before.timers.find((t) => t.status === 'running');
  if (running) return { ok: true, data: Object.assign(timerView(running, before.now), { already: true }) };

  const r = await call(conn.base, token, '/ticket_timers', { method: 'POST', body: { ticket_id: Number(id) }, perm: TIMER_PERM });
  if (!r.ok) return fail(r);
  const made = liveTimer(r.json && r.json.ticket_timer, id);
  if (made && made.status === 'running') return { ok: true, data: Object.assign(timerView(made, r.now), { already: false }) };
  // Syncro's reply was not a running timer for this ticket. Ask again rather than assume.
  const after = await liveTimers(conn, token, id, userId);
  const now = after.ok ? after.timers.find((t) => t.status === 'running') : null;
  if (now) return { ok: true, data: Object.assign(timerView(now, after.now), { already: false }) };
  return { ok: false, error: 'Syncro did not confirm that the timer started. Check the ticket in Syncro before trying again.' };
}

function recordedMinutes(t) {
  if (!t || typeof t !== 'object') return null;
  const d = t.active_duration == null ? NaN : Number(t.active_duration);
  if (Number.isFinite(d) && d >= 0) return Math.round(d / 60);
  const a = Date.parse(String(t.start_time || '')), b = Date.parse(String(t.end_time || ''));
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 60000) : null;
}

// Stop the ticket's timer and log the time.
//   1. Find the live timer again, from Syncro, for THIS ticket.
//   2. If the minutes were changed and the account charges timers the moment
//      they stop (or that cannot be read), refuse before changing anything: the
//      charge would be made for the uncorrected time.
//   3. Set Billable (PATCH /ticket_timers/{id}) while the timer is still live.
//   4. Stop it (POST /ticket_timers/{id}/stop).
//   5. Save the corrected minutes and the note (PUT /tickets/{id}/update_timer_entry)
//      and check what Syncro says it recorded. Anything that does not match is
//      reported as a warning, never passed over.
async function timerStop({ subdomain, token, ticketId, minutes, notes, billable, userId }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_TIMER_MINUTES) {
    return { ok: false, error: 'Enter a whole number of minutes from 1 to ' + MAX_TIMER_MINUTES + '.' };
  }
  if (typeof billable !== 'boolean') return { ok: false, error: 'Tick or untick Billable, then try again.' };
  const note = oneLine(typeof notes === 'string' ? notes : '', MAX_TIMER_NOTE);

  const live = await liveTimers(conn, token, id, userId);
  if (!live.ok) return fail(live);
  if (!live.timers.length) return { ok: false, code: 'not-running', error: 'No timer is running on this ticket in Syncro. It may already have been stopped.' };
  if (live.timers.length > 1) return { ok: false, error: 'More than one timer is running on this ticket. Stop them in Syncro, so the right one is logged.' };
  const tm = live.timers[0];
  const elapsedMin = Math.max(1, Math.round(elapsedOf(tm, live.now) / 60));
  const corrected = Math.abs(minutes - elapsedMin) > 1;

  if (corrected) {
    const s = await ticketSettings({ subdomain, token });
    if (!s.ok || s.data.chargeTimersByDefault !== false) {
      return {
        ok: false, code: 'charges',
        error: (s.ok
          ? 'Your Syncro account adds timer time to the ticket as a charge as soon as a timer stops, so the minutes cannot be corrected from here.'
          : 'The app could not check whether Syncro charges timer time as soon as a timer stops, so the minutes cannot be corrected from here.') +
          (elapsedMin > MAX_TIMER_MINUTES
            ? ' Nothing was stopped. This timer has run for more than 24 hours: stop it in Syncro and correct the time there.'
            : ' Nothing was stopped. Log the full ' + elapsedMin + ' minutes, or stop the timer in Syncro and correct the time there.'),
      };
    }
  }

  if (tm.billable !== billable) {
    const p = await call(conn.base, token, '/ticket_timers/' + tm.id, { method: 'PATCH', body: { billable }, perm: TIMER_PERM, notFound: 'Syncro could not find the timer.' });
    const got = p.ok && p.json && p.json.ticket_timer;
    if (!p.ok || !got || got.billable !== billable) {
      return { ok: false, error: 'Syncro would not set Billable on this timer, so it was left running. ' + (p.ok ? 'Stop it in Syncro instead.' : p.error) };
    }
  }

  const stop = await call(conn.base, token, '/ticket_timers/' + tm.id + '/stop', { method: 'POST', perm: TIMER_PERM, notFound: 'Syncro could not find the timer. It may already have been stopped.' });
  if (!stop.ok) {
    if (stop.offline) return { ok: false, error: 'Could not reach Syncro to stop the timer. It may still be running. Check the internet connection and try again.' };
    return { ok: false, code: stop.status === 422 || stop.status === 404 ? 'not-running' : undefined, error: 'The timer was not stopped. ' + stop.error };
  }
  const stopped = stop.json && (stop.json.ticket_timer || stop.json);
  let final = stopped;
  const ownMinutes = recordedMinutes(stopped);
  // A charge line made as the timer stopped is for the timer's own time, not the corrected time.
  const charged = !!(stopped && typeof stopped === 'object' && stopped.ticket_line_item_id != null && stopped.ticket_line_item_id !== '');

  let warning = '';
  if (corrected || note) {
    const body = { timer_entry_id: Number(tm.id) };
    if (corrected) body.duration_minutes = minutes;
    if (note) body.notes = note;
    const up = await call(conn.base, token, '/tickets/' + id + '/update_timer_entry', { method: 'PUT', body, perm: TIMER_PERM, notFound: 'Syncro could not find the timer entry.' });
    const saved = up.ok && up.json && (up.json.ticket_timer || up.json);
    if (up.ok && saved && typeof saved === 'object' && String(saved.id) === tm.id) final = saved;
    else if (corrected) warning = 'The timer was stopped, but Syncro did not save the corrected time' + (note ? ' or the note' : '') + '. Correct it on the ticket in Syncro.';
    else warning = 'The timer was stopped, but Syncro did not save the note. Add it on the ticket in Syncro.';
  }
  const recorded = recordedMinutes(final);
  if (corrected && !warning && (recorded == null || Math.abs(recorded - minutes) > 1)) {
    warning = 'The timer was stopped, but the app could not confirm that Syncro saved the corrected time' +
      (recorded == null ? '' : ' (Syncro reports ' + recorded + ' minutes, not ' + minutes + ')') + '. Check the time on the ticket in Syncro.';
  }
  // Only a note was sent, yet the time Syncro holds is no longer what the timer recorded.
  if (!corrected && !warning && note && ownMinutes != null && recorded != null && Math.abs(recorded - ownMinutes) > 1) {
    warning = 'The timer was stopped, but saving the note changed the time on it from ' + ownMinutes + ' to ' + recorded + ' minutes. Correct the time on the ticket in Syncro.';
  }
  if (corrected && charged) {
    warning = 'The timer was stopped, but Syncro added a charge to the ticket for the timer’s own time, not the corrected ' + minutes + ' minutes. Check the charge on the ticket in Syncro.';
  }
  return { ok: true, data: { stopped: true, minutes: recorded, asked: minutes, warning } };
}

// ===========================================================================
// Save this PC to Syncro without making duplicates (used by syncro-asset-ipc.js).
//
// Both functions return { ok: true, data } or { ok: false, error }. Rules:
//   - The customer is always the one Syncro holds for the ticket (GET /tickets/{id}).
//     A customer id from the renderer is never used.
//   - Another customer's asset is only ever counted: its name, id and customer
//     never leave this file.
//   - An existing asset is updated only when a fresh exact-serial search, run
//     here, shows it belongs to the ticket's customer. An id the renderer made up
//     is refused.
//   - PUT /customer_assets/{id} gets only name, asset_serial and properties (the
//     fields the app sets on create). The asset's other properties are read first
//     and sent back unchanged, so none is blanked whether Syncro replaces or merges.
//   - The ticket is linked with the FULL list of its asset ids, and only when that
//     list could be read, so another device on the ticket can never be unlinked.
// Field names are from Syncro's OpenAPI file: ticket asset_ids, asset customer_id,
// asset_serial, properties, rmm_links and external_rmm_link.
// ===========================================================================
const ASSET_PERM_SEARCH = 'Assets - List/Search';
const ASSET_NOT_SAVED = ' Nothing was saved.';

// Does the Syncro agent (or another RMM) look after this asset? The OpenAPI file
// shows two link fields on an asset: rmm_links (a list) and external_rmm_link.
function assetManaged(a) {
  if (!a || typeof a !== 'object') return false;
  if (Array.isArray(a.rmm_links) && a.rmm_links.length > 0) return true;
  const ext = a.external_rmm_link;
  if (typeof ext === 'string') return ext.trim() !== '';
  return !!(ext && typeof ext === 'object');
}

// The ticket's customer and the asset ids already on it. assetIds is null when
// the reply does not hold a readable list (then the ticket is never linked).
async function ticketAssets(conn, token, id) {
  const r = await readTicket(conn, token, id);
  if (!r.ok) return r;
  const t = r.ticket;
  const customerId = cleanId(t.customer_id);
  if (!customerId) return { ok: false, error: 'Syncro did not say which customer this ticket belongs to. Check the ticket in Syncro, then try again.' };
  let assetIds = null;
  if (Array.isArray(t.asset_ids)) {
    const ids = t.asset_ids.map((x) => (typeof x === 'number' || typeof x === 'string') ? cleanId(x) : '');
    assetIds = ids.every(Boolean) ? [...new Set(ids)] : null;
  }
  return { ok: true, customerId, assetIds };
}

// Exact serial matches from the existing asset search (trimmed, any case).
async function exactSerialAssets(subdomain, token, serial) {
  const want = String(serial || '').trim().toLowerCase();
  let found;
  try { found = await searchAssets({ subdomain, token, query: String(serial || '').trim() }); } catch { found = null; }
  if (!found || !found.ok) {
    const msg = String((found && found.message) || '');
    if (found && found.authError) return { ok: false, auth: true, error: 'Syncro refused to search its assets. The API token probably needs the “' + ASSET_PERM_SEARCH + '” permission.' + PERM_HELP };
    if (!found || /^Could not reach Syncro/.test(msg)) return { ok: false, offline: true, error: 'Could not reach Syncro. Check the internet connection and try again.' };
    return { ok: false, error: 'Syncro could not be searched for this serial number (' + oneLine(msg, 160) + '). Try again in a moment.' };
  }
  const list = (found.assets || []).filter((a) => a && String(a.serial || '').trim().toLowerCase() === want && cleanId(a.id));
  return { ok: true, assets: list };
}

function splitByCustomer(assets, customerId, assetIds) {
  const same = [];
  let other = 0;
  for (const a of assets) {
    if (String(a.customerId || '') === customerId) {
      const id = cleanId(a.id);
      same.push({ id: Number(id), name: oneLine(a.name, 200), updatedAt: isoDate(a.updatedAt), linked: !!(assetIds && assetIds.includes(id)), managed: !!a.managed });
    } else {
      other++; // counted only: never named, never identified
    }
  }
  same.sort((x, y) => (Date.parse(y.updatedAt) || 0) - (Date.parse(x.updatedAt) || 0));
  return { same, other };
}

// syncro:findAssets. The caller has already checked that the serial is a real one.
async function findTicketAssets({ subdomain, token, ticketId, serial }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  const tk = await ticketAssets(conn, token, id);
  if (!tk.ok) return fail(tk);
  const found = await exactSerialAssets(subdomain, token, serial);
  if (!found.ok) return fail(found);
  const split = splitByCustomer(found.assets, tk.customerId, tk.assetIds);
  return { ok: true, data: { serialKnown: true, sameCustomer: split.same, otherCustomerCount: split.other, ticketCustomerId: Number(tk.customerId) } };
}

// Link one asset to the ticket: PUT /tickets/{id} with the existing ids plus this one.
async function linkAssetToTicket(conn, token, id, assetId, assetIds) {
  if (!assetIds) {
    return { linked: false, linkSkipped: true, warning: 'It was not linked to the ticket: the app could not read which devices are already on it, and linking now could have removed them. Add it to the ticket in Syncro.' };
  }
  if (assetIds.includes(assetId)) return { linked: true, linkSkipped: false, warning: '' };
  const merged = assetIds.concat([assetId]).map(Number);
  const put = await call(conn.base, token, '/tickets/' + id, { method: 'PUT', body: { asset_ids: merged }, perm: 'Tickets - Edit' });
  if (!put.ok) return { linked: false, linkSkipped: false, warning: 'It could not be linked to the ticket. ' + put.error };
  // Check it really is there now: the reply's own list, or a fresh read of the ticket.
  let after = null;
  const t = put.json && put.json.ticket;
  if (t && String(t.id) === id && Array.isArray(t.asset_ids)) after = t.asset_ids.map((x) => cleanId(x));
  if (!after) {
    const again = await ticketAssets(conn, token, id);
    if (again.ok && again.assetIds) after = again.assetIds;
  }
  if (!after) return { linked: false, linkSkipped: false, warning: 'Syncro took the request to link it to the ticket, but the app could not check that it worked. Check the ticket in Syncro.' };
  if (!after.includes(assetId)) return { linked: false, linkSkipped: false, warning: 'Syncro did not link it to the ticket. Add it to the ticket in Syncro.' };
  const lost = assetIds.filter((x) => !after.includes(x)).length;
  if (lost) return { linked: true, linkSkipped: false, warning: 'It is now on the ticket, but ' + lost + ' other device' + (lost === 1 ? ' is' : 's are') + ' no longer listed on it. Check the ticket in Syncro.' };
  return { linked: true, linkSkipped: false, warning: '' };
}

// syncro:saveAsset. Arguments are already validated by the caller (syncro-asset-ipc.js):
// serialKnown says whether serial is a real one, properties is a clean object of strings.
async function saveTicketAsset(o) {
  const { subdomain, token } = o;
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const id = cleanId(o.ticketId);
  if (!id) return { ok: false, error: NO_TICKET };
  const wantId = o.assetId == null || o.assetId === '' ? '' : cleanId(o.assetId);
  const tk = await ticketAssets(conn, token, id);
  if (!tk.ok) return fail(tk);
  // The dialog named a customer (the one in the top bar). If Syncro now has the ticket
  // under someone else, stop: the technician was shown the wrong name.
  const expect = o.expectCustomerId == null || o.expectCustomerId === '' ? '' : cleanId(o.expectCustomerId);
  if ((o.expectCustomerId != null && o.expectCustomerId !== '' && !expect) || (expect && expect !== tk.customerId)) {
    return { ok: false, error: 'In Syncro this ticket is now under a different customer from the one in the top bar. Load the ticket again in the top bar, then try again.' + ASSET_NOT_SAVED };
  }

  // The same exact-serial search the dialog ran, run again here.
  let same = [];
  if (o.serialKnown) {
    const found = await exactSerialAssets(subdomain, token, o.serial);
    if (!found.ok) {
      if (wantId || !o.createUnchecked) return { ok: false, error: found.error + ASSET_NOT_SAVED };
    } else {
      const split = splitByCustomer(found.assets, tk.customerId, tk.assetIds);
      same = split.same;
      if (split.other > 0 && o.checkedOther !== true) {
        return { ok: false, error: 'Syncro has this serial number under a different customer. Check it in Syncro, tick “I have checked” and try again.' + ASSET_NOT_SAVED };
      }
      if (!wantId && same.length) {
        return { ok: false, error: 'Syncro already has this ' + (o.kind === 'device' ? 'device' : 'PC') + ' for this customer (asset #' + same[0].id + '). Close this window and open it again to update it instead.' + ASSET_NOT_SAVED };
      }
    }
  }

  let assetId = '';
  let created = false;
  let updated = false;
  if (wantId) {
    const pick = o.serialKnown ? same.find((a) => String(a.id) === wantId) : null;
    if (!pick) return { ok: false, error: 'That asset is not one of this customer’s assets with this serial number in Syncro. Close this window, open it again and choose again.' + ASSET_NOT_SAVED };
    // Read the asset itself: it must still be this customer's, and its other properties are kept.
    const cur = await call(conn.base, token, '/customer_assets/' + wantId, { perm: 'Assets - View Details', notFound: 'Syncro could not find that asset any more. Close this window and open it again.' + ASSET_NOT_SAVED });
    if (!cur.ok) return fail(cur);
    const a = cur.json && (cur.json.asset || cur.json.customer_asset);
    if (!a || typeof a !== 'object' || String(a.id) !== wantId) return { ok: false, error: UNREADABLE + ASSET_NOT_SAVED };
    if (String(a.customer_id) !== tk.customerId) return { ok: false, error: 'That asset is not under this ticket’s customer in Syncro. Check it in Syncro.' + ASSET_NOT_SAVED };
    if (assetManaged(a) && o.confirmedManaged !== true) {
      return { ok: false, managed: true, error: 'Your Syncro agent looks after this asset. Confirm that you want to update it, then try again.' + ASSET_NOT_SAVED };
    }
    const had = a.properties;
    if (had != null && (typeof had !== 'object' || Array.isArray(had))) return { ok: false, error: UNREADABLE + ASSET_NOT_SAVED };
    const props = Object.assign({}, had || {}, o.properties || {});
    const body = { name: o.name, properties: props };
    if (o.serial) body.asset_serial = o.serial;
    const put = await call(conn.base, token, '/customer_assets/' + wantId, { method: 'PUT', body, perm: 'Assets - Edit', notFound: 'Syncro could not find that asset any more. Close this window and open it again.' + ASSET_NOT_SAVED });
    if (!put.ok) return fail(put);
    assetId = wantId;
    updated = true;
  } else {
    const made = await createAsset({ subdomain, token, customerId: tk.customerId, name: o.name, assetTypeId: o.assetTypeId, assetTypeName: o.assetTypeName, serial: o.serial, properties: o.properties || {} });
    if (!made || !made.ok) {
      const msg = String((made && made.message) || '');
      if (/^Could not reach Syncro/.test(msg)) return { ok: false, error: 'Could not reach Syncro. Check the internet connection and try again. The asset may or may not have been created: check Syncro before you try again.' };
      return { ok: false, error: (oneLine(msg, 300) || 'Syncro did not create the asset.') + (/[.!?]$/.test(msg) ? '' : '.') + ASSET_NOT_SAVED };
    }
    created = true;
    assetId = cleanId(made.assetId);
    if (!assetId) {
      return { ok: true, data: { assetId: null, created, updated, linked: false, linkSkipped: true, warning: 'The asset was created, but Syncro did not say its number, so it was not linked to the ticket. Add it to the ticket in Syncro.' } };
    }
  }

  const link = await linkAssetToTicket(conn, token, id, assetId, tk.assetIds);
  return { ok: true, data: { assetId: Number(assetId), created, updated, linked: link.linked, linkSkipped: link.linkSkipped, warning: link.warning } };
}


// ---------------------------------------------------------------------------
// Create a ticket for a walk-in (Group C). Search first, so nobody is added
// twice; create only on the technician's confirm. Only what the panel shows
// is returned: never a phone number, email address or postal address.
// ---------------------------------------------------------------------------
const CUSTOMER_ROWS_MAX = 10;
function customerNameOf(c) {
  const full = oneLine(c.fullname, 120) || oneLine([c.firstname, c.lastname].filter((x) => typeof x === 'string').join(' '), 120);
  return full || oneLine(c.business_name, 120) || oneLine(c.business_then_name, 120);
}
async function searchCustomers({ subdomain, token, query }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const q = oneLine(query, 60);
  if (q.length < 2) return { ok: false, error: 'Type at least 2 letters of the customer’s name, or their phone number or email, then search.' };
  const r = await call(conn.base, token, '/customers?query=' + encodeURIComponent(q), { perm: 'Customers - List/Search', notFound: 'Syncro could not search its customers. Try again.' });
  if (!r.ok) return fail(r);
  const rows = r.json && r.json.customers;
  if (!Array.isArray(rows)) return { ok: false, error: UNREADABLE };
  const list = [];
  const seen = new Set();
  for (const c of rows) {
    if (!c || typeof c !== 'object') continue;
    const id = cleanId(c.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({ id: Number(id), name: customerNameOf(c) || ('Customer ' + id), business: oneLine(c.business_name, 120), tickets: null, newest: '' });
    if (list.length >= CUSTOMER_ROWS_MAX) break;
  }
  // Earlier tickets for each, read at the same time. Rows for any other
  // customer are not counted. Not knowing is shown as "not known".
  await Promise.all(list.map(async (c) => {
    try {
      const t = await call(conn.base, token, '/tickets?customer_id=' + c.id, { perm: 'Tickets - List/Search' });
      const tl = t.ok && t.json && Array.isArray(t.json.tickets) ? t.json.tickets : null;
      if (!tl) return;
      const own = tl.filter((x) => x && typeof x === 'object' && String(x.customer_id) === String(c.id));
      const total = Number(t.json.meta && t.json.meta.total_entries);
      c.tickets = Number.isInteger(total) && total >= own.length && total < 100000 ? total : own.length;
      let newest = 0;
      for (const x of own) { const ms = Date.parse(String(x.created_at || '')); if (Number.isFinite(ms) && ms > newest) newest = ms; }
      c.newest = newest ? new Date(newest).toISOString() : '';
    } catch { /* left as not known */ }
  }));
  const total = Number(r.json.meta && r.json.meta.total_entries);
  return { ok: true, data: { customers: list, more: rows.length > list.length || (Number.isFinite(total) && total > list.length) } };
}

// Escaped plain text with line breaks, for the first comment.
function textToHtml(s) { return esc(s).replace(/\r\n?|\n/g, '<br>'); }

// A write whose answer never came (timeout, dropped connection or a server
// error) may still have gone through: the caller must look before trying again.
function unsureWrite(r) { return !!(r && !r.ok && (r.offline || (r.status >= 500 && r.status <= 599))); }

async function createCustomer({ subdomain, token, first, last, email, phone }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const body = { firstname: first, lastname: last };
  if (email) body.email = email;
  if (phone) body.phone = phone;
  const r = await call(conn.base, token, '/customers', { method: 'POST', body, perm: 'Customers - Create' });
  if (!r.ok) {
    if (unsureWrite(r)) return { ok: false, unknown: true, error: 'Syncro didn’t answer, so the app can’t tell if the customer was added.' };
    if (r.auth) return { ok: false, auth: true, error: 'Syncro says this API token can’t add customers. In Syncro, go to Admin → API Tokens, tick “Customers – Create” on the token, then try again. Or pick an existing customer.' };
    return fail(r);
  }
  const c = r.json && r.json.customer;
  const id = cleanId(c && c.id);
  if (!id) return { ok: false, unknown: true, error: 'Syncro answered, but the app could not read which customer was added.' };
  return { ok: true, data: { id: Number(id) } };
}

async function createTicket({ subdomain, token, customerId, subject, problemType, status, reported }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const cid = cleanId(customerId);
  if (!cid) return { ok: false, error: 'No customer was picked. Pick the customer, then try again.' };
  const body = { customer_id: Number(cid), subject };
  if (problemType) body.problem_type = problemType;
  if (status) body.status = status;
  // What the customer reported is the ticket's first note. Not emailed to them.
  if (reported) body.comments_attributes = [{ subject: 'Initial Issue', body: textToHtml(reported), hidden: false, do_not_email: true }];
  const r = await call(conn.base, token, '/tickets', { method: 'POST', body, perm: 'Tickets - Create' });
  if (!r.ok) {
    if (unsureWrite(r)) return { ok: false, unknown: true, error: 'Syncro didn’t answer, so the app can’t tell if the ticket was made.' };
    if (r.auth) return { ok: false, auth: true, error: 'Syncro says this API token can’t create tickets. In Syncro, go to Admin → API Tokens, tick “Tickets – Create” on the token, then try again.' };
    return fail(r);
  }
  const t = r.json && r.json.ticket;
  const id = cleanId(t && t.id);
  const number = cleanId(t && t.number);
  if (!id || !number) return { ok: false, unknown: true, error: 'Syncro answered, but the app could not read the new ticket’s number.' };
  return { ok: true, data: { id: Number(id), number } };
}

// "Look for it now": this customer's tickets with exactly this subject, made
// since a few minutes before the request was sent.
async function findNewTickets({ subdomain, token, customerId, subject, since }) {
  const conn = connect(subdomain, token);
  if (conn.error) return { ok: false, error: conn.error };
  const cid = cleanId(customerId);
  if (!cid) return { ok: false, error: 'No customer was picked.' };
  const r = await call(conn.base, token, '/tickets?customer_id=' + cid, { perm: 'Tickets - List/Search' });
  if (!r.ok) return fail(r);
  const rows = r.json && r.json.tickets;
  if (!Array.isArray(rows)) return { ok: false, error: UNREADABLE };
  const from = (Number(since) || 0) - 5 * 60 * 1000;
  const want = oneLine(subject, 200);
  const tickets = rows
    .filter((x) => x && typeof x === 'object' && String(x.customer_id) === cid && oneLine(x.subject, 200) === want)
    .filter((x) => { const ms = Date.parse(String(x.created_at || '')); return Number.isFinite(ms) && ms >= from; })
    .map((x) => ({ id: Number(cleanId(x.id)) || 0, number: cleanId(x.number) }))
    .filter((x) => x.id && x.number)
    .slice(0, 5);
  return { ok: true, data: { tickets } };
}

module.exports = { searchAssets, testConnection, lookupTicket, listActiveTickets, listOpenTickets, getCustomer, postComment, listAssetTypes, createAsset, upsertProduct, addTicketLineItem, createEstimate, buildFindingsComment, buildClaudeNote, normalizeBase, syncroHost, subdomainProblem, cleanId };
// Ticket panel and labour timer (see the block above).
Object.assign(module.exports, { ticketDetail, ticketHistory, ticketSettings, setTicketStatus, currentUserId, timerState, timerStart, timerStop, plainText });
// Save this PC to Syncro without duplicates (see the block above).
Object.assign(module.exports, { assetManaged, findTicketAssets, saveTicketAsset });
Object.assign(module.exports, { searchCustomers, createCustomer, createTicket, findNewTickets });
// TM Rescue: the serials on a customer's assets (rescue/upload.js).
Object.assign(module.exports, { customerAssetSerials });
Object.assign(module.exports, { agentFolder, pickRootFolder });
