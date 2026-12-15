'use strict';
// "Is this PC already in Syncro, and which open ticket is it here for?"
//
// Pure decision code with the Syncro calls passed in, so it can be tested without a
// network. Safety rules, because a wrong answer here points the technician at the
// wrong customer:
//   - Only a real BIOS serial counts. PCs with a made-up serial ("To be filled by
//     O.E.M.", "Default string") get no suggestion and no warning: a PC name alone is
//     not proof of which machine this is.
//   - An asset is "this PC" only on an exact serial match.
//   - A ticket is offered as "for this PC" only if Syncro linked it to an asset with
//     this serial AND its customer is one this PC is filed under. If Syncro's answer
//     includes anything else, the serial filter is treated as not working and nothing
//     from it is used.
//   - Nothing here is stored; the caller logs counts only.

const { meaningfulSerial, isThisPc } = require('./syncro-agent');

const MAX_TICKETS = 10;
const isId = (v) => /^\d{1,12}$/.test(String(v == null ? '' : v));
const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function cleanTicket(t) {
  if (!t || !isId(t.id) || !isId(t.customerId) || !/^\d{1,12}$/.test(String(t.number == null ? '' : t.number))) return null;
  if (/resolved|invoiced|closed/i.test(String(t.status || ''))) return null;
  return {
    id: Number(t.id),
    number: String(t.number),
    subject: text(t.subject, 160) || '(no subject)',
    status: text(t.status, 40),
    customerId: String(t.customerId),
    customerName: text(t.customerName, 120) || 'Customer ' + t.customerId,
  };
}

// The assets in a search result that are this PC, as { id, customerId } only.
function matchAssets(assets, serial) {
  if (!meaningfulSerial(serial)) return [];
  const out = [];
  const seen = new Set();
  for (const a of (Array.isArray(assets) ? assets : [])) {
    if (!a || !isId(a.id) || !isId(a.customerId)) continue;
    if (!isThisPc(a, serial, [])) continue;
    if (seen.has(String(a.id))) continue;
    seen.add(String(a.id));
    out.push({ id: Number(a.id), customerId: String(a.customerId) });
  }
  return out;
}

// True when Syncro has this PC on file, and not under the ticket's customer.
// Unknown or unreadable input is never a mismatch (and never a match): it is "no answer".
function customerMismatch(ticketCustomerId, assets) {
  if (!isId(ticketCustomerId)) return false;
  const list = (Array.isArray(assets) ? assets : []).filter((a) => a && isId(a.customerId));
  if (!list.length) return false;
  return !list.some((a) => String(a.customerId) === String(ticketCustomerId));
}

// identity: { serial }. searchAssets(query) and listTickets({ assetSerial } | { customerId })
// are the caller's Syncro functions; both return { ok, ... }.
async function lookup({ identity, searchAssets, listTickets }) {
  const serial = text(identity && identity.serial, 100);
  if (!meaningfulSerial(serial)) return { ok: true, data: { serialKnown: false, assets: [], openTickets: [], via: '' } };

  const found = await searchAssets(serial);
  if (!found || !found.ok) return { ok: false, authError: !!(found && found.authError), error: (found && found.message) || 'Syncro could not be searched for this PC.' };
  const assets = matchAssets(found.assets, serial);
  const customers = [...new Set(assets.map((a) => a.customerId))];
  const data = { serialKnown: true, assets, openTickets: [], via: '' };
  if (!assets.length || typeof listTickets !== 'function') return { ok: true, data };

  // Tickets Syncro has linked to an asset with this serial.
  const linked = await listTickets({ assetSerial: serial });
  if (linked && linked.ok && Array.isArray(linked.tickets)) {
    const raw = linked.tickets.filter((t) => t && typeof t === 'object');
    const filterWorked = raw.every((t) => customers.includes(String(t.customerId)));
    if (filterWorked) {
      const ids = new Set(assets.map((a) => String(a.id)));
      const mine = raw.filter((t) => !Array.isArray(t.assetIds) || t.assetIds.some((id) => ids.has(String(id))));
      const tickets = mine.map(cleanTicket).filter(Boolean).slice(0, MAX_TICKETS);
      if (tickets.length) { data.openTickets = tickets; data.via = 'asset'; return { ok: true, data }; }
    }
  }

  // Nothing linked. If the PC is filed under exactly one customer, offer that
  // customer's open tickets, labelled as such by the caller.
  if (customers.length === 1) {
    const theirs = await listTickets({ customerId: customers[0] });
    if (theirs && theirs.ok && Array.isArray(theirs.tickets)) {
      const tickets = theirs.tickets
        .filter((t) => t && String(t.customerId) === customers[0])
        .map(cleanTicket).filter(Boolean).slice(0, MAX_TICKETS);
      if (tickets.length) { data.openTickets = tickets; data.via = 'customer'; }
    }
  }
  return { ok: true, data };
}

module.exports = { lookup, matchAssets, customerMismatch, cleanTicket, MAX_TICKETS };
