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

async function apiRequest(base, token, pathname, options = {}) {
  return fetch(base + pathname, {
    method: options.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

// Read-only probes for the Settings "Test connection" button: which parts of
// Syncro can this token read? Nothing is created or changed, and nothing from
// the replies is kept. "Create" permissions cannot be probed without creating
// something, so the message says so instead of guessing.
const READ_PROBES = [
  { label: 'Assets', perm: 'Assets – List/Search', path: '/customer_assets?query=tm-toolset-permission-check', usedFor: 'the Install agent safety check' },
  { label: 'Products', perm: 'Products – List/Search', path: '/products?query=tm-toolset-permission-check', usedFor: 'sending quotes to Syncro' },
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
        ' Permissions to create things (comments, estimates, assets) cannot be checked without creating something.',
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

// List the account's asset types (so the user can pick a real one).
// List the most recent live/open tickets (not resolved) so the technician can
// pick from a menu instead of typing a number. Returns the same shape as
// lookupTicket's ticket, so the picker can set the active ticket directly.
async function listActiveTickets({ subdomain, token, limit }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const per = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
  try {
    const res = await apiRequest(base, token, `/tickets?per_page=${per}`);
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Token rejected — the API token needs Tickets permission.' };
    if (res.status !== 200) return { ok: false, message: `Syncro returned HTTP ${res.status}.` };
    let j = {};
    try { j = await res.json(); } catch { /* ignore */ }
    const list = (j && (j.tickets || j.data)) || [];
    const tickets = list
      .filter((t) => !/resolved/i.test(String(t.status || '')))
      .map((t) => ({
        id: t.id,
        number: t.number,
        subject: t.subject || '',
        status: t.status || '',
        customerId: t.customer_id,
        customerName:
          t.customer_business_then_name || t.customer_full_name || t.customer_fullname ||
          (t.customer && (t.customer.business_name || [t.customer.firstname, t.customer.lastname].filter(Boolean).join(' ').trim())) ||
          (t.customer_id ? 'Customer ' + t.customer_id : 'Unknown customer'),
      }));
    return { ok: true, tickets };
  } catch (e) {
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
async function createAsset({ subdomain, token, customerId, name, assetTypeId, serial, properties }) {
  const base = normalizeBase(subdomain);
  if (!base) return { ok: false, message: subdomainProblem(subdomain) };
  if (!token) return { ok: false, message: 'Syncro API token is not set.' };
  const cid = cleanId(customerId);
  const tid = cleanId(assetTypeId);
  if (!cid) return { ok: false, message: 'No customer selected — set a ticket first so the asset attaches to the right customer.' };
  if (!tid) return { ok: false, message: 'Choose an asset type.' };
  try {
    const props = (properties && typeof properties === 'object' && !Array.isArray(properties)) ? properties : {};
    const body = { name: String(name || 'PC').slice(0, 200), customer_id: Number(cid), asset_type_id: Number(tid), properties: props };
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
      return { ok: true, message: `Posted to ticket #${id}.`, commentId };
    }
    const detail = await readError(res);
    if (res.status === 404) return { ok: false, message: `Ticket id ${id} was not found.${detail ? ' ' + detail : ''}` };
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
    if (price != null) body.price = Math.round(Number(price) * 100) / 100;
    if (cost != null) body.cost = Math.round(Number(cost) * 100) / 100;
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
    let existing = null;
    try {
      const res = await apiRequest(base, token, '/products?query=' + encodeURIComponent(nm) + '&per_page=100');
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `Token rejected (HTTP ${res.status}) — the API token needs Products permission.` };
      }
      if (res.status === 200) {
        let j = {};
        try { j = await res.json(); } catch { /* ignore */ }
        const list = (j && (j.products || j.data)) || [];
        existing = list.find((p) => String(p.name || '').trim().toLowerCase() === nm.toLowerCase()) || null;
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

function buildFindingsComment(result) {
  const r = result || {};
  const sys = (r.data && r.data.system) || {};
  const counts = r.counts || {};
  const when = new Date(r.generatedAt || Date.now()).toLocaleString();
  const out = [];
  out.push(`<p><strong>TM Toolset &mdash; Issue Scan</strong><br>${esc(when)}</p>`);
  out.push(`<p><strong>Health score: ${esc(r.score)}/100</strong> &mdash; ${esc(counts.critical || 0)} critical, ${esc(counts.warning || 0)} warning, ${esc(counts.info || 0)} info</p>`);
  out.push(`<p>${esc(sys.manufacturer || '')} ${esc(sys.model || '')} &middot; ${esc(sys.caption || '')} ${esc(sys.displayVersion || '')} &middot; ${esc(sys.cpu || '')} &middot; ${esc(sys.ramGB || '?')} GB RAM</p>`);

  const bySev = {};
  for (const f of r.findings || []) (bySev[f.severity] = bySev[f.severity] || []).push(f);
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
  out.push('<p><em>Generated by TM Toolset &middot; Technical Merit</em></p>');
  return out.join('\n');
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

module.exports = { searchAssets, testConnection, lookupTicket, listActiveTickets, listOpenTickets, getCustomer, postComment, listAssetTypes, createAsset, upsertProduct, addTicketLineItem, createEstimate, buildFindingsComment, normalizeBase, syncroHost, subdomainProblem, cleanId };
