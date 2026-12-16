'use strict';
// Checks for "Diagnosis and quote" and the existing quote channels.
//
//   cleanServices(list)            the Labour and services price list (cfg.parts.services)
//   mergePartsSave(store, a, cur)  parts:save: the existing settings plus the services list,
//                                  so saving one can never wipe the other
//   partsGetServices(cur)          what parts:get returns for the list (the starter list
//                                  until the owner saves his own)
//   ticketPartHandler(deps)        the body of syncro:addTicketPart
//   estimateHandler(deps)          the body of syncro:createEstimate
//
// Everything from the renderer is checked here before any request is made.
// The price list holds prices only, never customer data. Nothing here logs
// names, prices or notes.

const crypto = require('crypto');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (v, max) => String(v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max + 1);

// ---- Labour and services price list ----
const SERVICES_MAX = 40;
const SERVICE_NAME_MAX = 80;
const SERVICE_PRICE_MAX = 5000;
const SERVICE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const RESERVED = new Set(['__proto__', 'prototype', 'constructor']);

// The starter list. Prices are 0 so the owner sets his own.
const DEFAULT_SERVICES = [
  ['diagnostic', 'Diagnostic'],
  ['windows-reinstall', 'Windows reinstall'],
  ['data-transfer', 'Data transfer'],
  ['virus-removal', 'Virus removal'],
  ['ssd-fitting', 'SSD fitting'],
  ['tune-up', 'Tune-up'],
].map(([id, name]) => ({ id, name, price: 0, taxable: true }));

function newId() { return 'svc-' + crypto.randomBytes(5).toString('hex'); }

// Rebuild the list from known fields only. Rows without a usable name are
// dropped; prices are clamped to 0 to 5,000 and rounded to pence; at most 40.
// Returns null when `list` is not an array.
function cleanServices(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const ids = new Set();
  for (const row of list) {
    if (out.length >= SERVICES_MAX) break;
    if (!isObj(row) || typeof row.name !== 'string') continue;
    const name = oneLine(row.name, SERVICE_NAME_MAX).slice(0, SERVICE_NAME_MAX).trim();
    if (!name) continue;
    let id = typeof row.id === 'string' && SERVICE_ID.test(row.id) && !RESERVED.has(row.id) ? row.id : '';
    if (!id || ids.has(id)) id = newId();
    ids.add(id);
    const p = typeof row.price === 'number' && Number.isFinite(row.price) ? row.price : 0;
    const price = Math.round(Math.min(SERVICE_PRICE_MAX, Math.max(0, p)) * 100) / 100;
    out.push({ id, name, price, taxable: typeof row.taxable === 'boolean' ? row.taxable : true });
  }
  return out;
}

function partsGetServices(current) {
  const p = isObj(current) ? current : {};
  const saved = cleanServices(p.services);
  return saved || DEFAULT_SERVICES.map((s) => Object.assign({}, s));
}

// `store` is parts/parts-db.js. Throws when services is sent but is not a list,
// so nothing at all is saved.
function mergePartsSave(store, args, current) {
  const a = isObj(args) ? args : {};
  if (Object.prototype.hasOwnProperty.call(a, 'services') && !Array.isArray(a.services)) {
    const e = new Error('bad services'); e.code = 'BAD_SERVICES'; throw e;
  }
  const cur = isObj(current) ? current : {};
  const next = store.cleanPartsSave(a, cur);
  const svc = Array.isArray(a.services) ? cleanServices(a.services) : cleanServices(cur.services);
  if (svc) next.services = svc;
  return next;
}

// ---- quote lines for the existing Syncro channels ----
const LINES_MAX = 30;
const LINE_NAME_MAX = 200;
const LINE_DESC_MAX = 500;
const QTY_MAX = 99;
const MONEY_MAX = 100000;
const NOTE_MAX = 2000;

const SETUP = 'Configure Syncro in the Settings tab first.';
const refuse = (msg) => ({ ok: false, error: msg, message: msg });

function idOf(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const s = String(v).trim();
  return /^\d{1,12}$/.test(s) ? s : '';
}
function text(v, max) {
  if (typeof v !== 'string') return null;
  const t = oneLine(v, max);
  return t && t.length <= max ? t : null;
}
const money = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MONEY_MAX ? Math.round(v * 100) / 100 : null);
const qty = (v) => (v === undefined ? 1 : (Number.isInteger(v) && v >= 1 && v <= QTY_MAX ? v : null));

// One line: { name, item?, description?, quantity?, price, cost?, taxable }.
// Returns { line } with only the known fields, or { error }.
function checkLine(ln, n, withDescription) {
  const where = 'Line ' + n + ': ';
  if (!isObj(ln)) return { error: where + 'it is not a quote line.' };
  const name = text(ln.name !== undefined ? ln.name : ln.item, LINE_NAME_MAX);
  if (!name) return { error: where + 'the name must be 1 to ' + LINE_NAME_MAX + ' characters.' };
  const out = { name };
  if (ln.item !== undefined) {
    const item = text(ln.item, LINE_NAME_MAX);
    if (!item) return { error: where + 'the item must be 1 to ' + LINE_NAME_MAX + ' characters.' };
    out.item = item;
  }
  if (withDescription && ln.description !== undefined && ln.description !== '') {
    const d = text(ln.description, LINE_DESC_MAX);
    if (!d) return { error: where + 'the description must be ' + LINE_DESC_MAX + ' characters or fewer.' };
    out.description = d;
  }
  const q = qty(ln.quantity);
  if (q == null) return { error: where + 'the quantity must be a whole number from 1 to ' + QTY_MAX + '.' };
  out.quantity = q;
  const price = money(ln.price);
  if (price == null) return { error: where + 'the price must be a number from 0 to 100,000.' };
  out.price = price;
  if (ln.cost !== undefined) {
    const cost = money(ln.cost);
    if (cost == null) return { error: where + 'the cost must be a number from 0 to 100,000.' };
    out.cost = cost;
  }
  if (typeof ln.taxable !== 'boolean') return { error: where + 'it must say whether VAT applies.' };
  out.taxable = ln.taxable;
  return { line: out };
}

// GET /tickets/{id}: the ticket's own customer, from Syncro. The renderer's
// customer id is never used to decide where an estimate goes.
async function ticketCustomer(syncro, subdomain, token, ticketId) {
  const base = syncro.normalizeBase(subdomain);
  if (!base) return { ok: false, error: syncro.subdomainProblem(subdomain) };
  let res;
  try {
    res = await fetch(base + '/tickets/' + ticketId, { method: 'GET', headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  } catch {
    return { ok: false, error: 'Could not reach Syncro. Check the internet connection and try again.' };
  }
  if (res.status === 404) return { ok: false, error: 'Syncro could not find that ticket. Pick the ticket again in the top bar.' };
  if (res.status === 401 || res.status === 403) return { ok: false, error: 'Syncro refused to show the ticket (HTTP ' + res.status + '). The API token needs the Tickets - View Details permission.' };
  if (!(res.status >= 200 && res.status < 300)) return { ok: false, error: 'Syncro returned HTTP ' + res.status + ' when the app checked the ticket. Try again in a moment.' };
  let j = null;
  try { j = await res.json(); } catch { j = null; }
  const t = j && isObj(j.ticket) ? j.ticket : null;
  const cid = t && String(t.id) === ticketId ? idOf(t.customer_id) : '';
  if (!cid) return { ok: false, error: 'Syncro did not say which customer this ticket belongs to, so nothing was sent.' };
  return { ok: true, customerId: cid };
}

// syncro:addTicketPart { ticketId, name, description?, quantity?, price, cost?, taxable, syncProduct? }
// syncProduct: false skips the catalogue product update (used for labour lines,
// so the owner's own Syncro product prices are never changed by a quote).
function ticketPartHandler(deps) {
  const { settings, syncro } = deps;
  return async (_evt, args) => {
    const a = isObj(args) ? args : null;
    if (!a) return refuse('The line to add was not in the right shape, so nothing was sent.');
    const ticketId = idOf(a.ticketId);
    if (!ticketId) return refuse('No ticket is set. Pick the ticket in the top bar first.');
    const chk = checkLine(a, 1, true);
    if (chk.error) return refuse(chk.error.replace(/^Line 1: /, 'That line was not sent: '));
    if (a.syncProduct !== undefined && typeof a.syncProduct !== 'boolean') return refuse('That line was not sent: the product setting is not right.');
    const ln = chk.line;
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return refuse(SETUP);
    let productId = null;
    let productMsg = '';
    if (a.syncProduct !== false) {
      try {
        const up = await syncro.upsertProduct({ subdomain, token, name: ln.name, priceRetail: ln.price, priceCost: ln.cost, description: ln.description });
        if (up && up.ok) { productId = up.productId || null; productMsg = up.action || ''; }
      } catch { /* product sync is best-effort */ }
    }
    const li = await syncro.addTicketLineItem({
      subdomain, token,
      ticketId, name: ln.name, description: ln.description,
      quantity: ln.quantity, price: ln.price, cost: ln.cost, taxable: ln.taxable, productId,
    });
    if (li && li.ok) return { ok: true, productId, productAction: productMsg };
    const msg = (li && (li.message || li.error)) || 'Syncro did not add the line.';
    return { ok: false, error: msg, message: msg };
  };
}

// syncro:createEstimate { ticketId, customerId?, name?, note?, lines: [...] }
function estimateHandler(deps) {
  const { settings, syncro } = deps;
  return async (_evt, args) => {
    const a = isObj(args) ? args : null;
    if (!a) return refuse('The estimate was not in the right shape, so nothing was sent.');
    const ticketId = idOf(a.ticketId);
    if (!ticketId) return refuse('No ticket is set. Pick the ticket in the top bar first.');
    let askedCustomer = '';
    if (a.customerId !== undefined && a.customerId !== null && a.customerId !== '') {
      askedCustomer = idOf(a.customerId);
      if (!askedCustomer) return refuse('The customer on the loaded ticket is not right. Load the ticket again in the top bar.');
    }
    let name = '';
    if (a.name !== undefined && a.name !== '') { name = text(a.name, LINE_NAME_MAX); if (!name) return refuse('The estimate name must be ' + LINE_NAME_MAX + ' characters or fewer.'); }
    let note = '';
    if (a.note !== undefined && a.note !== '') {
      if (typeof a.note !== 'string' || a.note.length > NOTE_MAX) return refuse('The estimate note must be ' + NOTE_MAX + ' characters or fewer.');
      note = a.note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
    }
    if (!Array.isArray(a.lines) || !a.lines.length) return refuse('There are no lines to put on the estimate.');
    if (a.lines.length > LINES_MAX) return refuse('An estimate can have at most ' + LINES_MAX + ' lines from here. Untick some, then try again.');
    const lines = [];
    for (let i = 0; i < a.lines.length; i++) {
      const c = checkLine(a.lines[i], i + 1, false);
      if (c.error) return refuse('Nothing was sent. ' + c.error);
      lines.push(Object.assign({ item: c.line.item || c.line.name }, c.line));
    }
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return refuse(SETUP);
    const own = await ticketCustomer(syncro, subdomain, token, ticketId);
    if (!own.ok) return refuse(own.error);
    if (askedCustomer && askedCustomer !== own.customerId) {
      return refuse('In Syncro this ticket belongs to a different customer from the one shown in the app, so no estimate was made. Load the ticket again in the top bar, then try again.');
    }
    return syncro.createEstimate({ subdomain, token, customerId: own.customerId, ticketId, name: name || undefined, note: note || undefined, lines });
  };
}

module.exports = {
  SERVICES_MAX, SERVICE_NAME_MAX, SERVICE_PRICE_MAX, LINES_MAX, QTY_MAX, MONEY_MAX, DEFAULT_SERVICES,
  cleanServices, partsGetServices, mergePartsSave, checkLine, ticketCustomer, ticketPartHandler, estimateHandler,
};
