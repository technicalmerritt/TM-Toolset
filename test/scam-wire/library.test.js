'use strict';

// The library and case-record channels: read-only library data with every
// {placeholder} filled, no email address, no technician-only fields; case
// records with month and answers only.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

// The only addresses the library holds are public government reporting ones (report@phishing.gov.uk); nothing else may appear.
const EMAIL_ALL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const EMAIL = { test: (s) => (String(s).match(EMAIL_ALL) || []).some((e) => !/@(phishing|hmrc)\.gov\.uk$/.test(e)) };

test('meta, groups, search and a type: filled, and without the technician-only fields', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const m = await t.call('scamLib:meta');
  assert.equal(m.ok, true);
  assert.equal(m.data.typeCount, 29);
  assert.equal(m.data.groups.length, 7);
  const firstType = m.data.groups[0].types[0].id;

  const s = await t.call('scamLib:search', { text: 'bank' });
  assert.equal(s.ok, true);
  assert.ok(s.data.length > 0);
  assert.deepEqual(Object.keys(s.data[0]).sort(), ['group', 'id', 'title']);

  const ty = await t.call('scamLib:type', { typeId: firstType });
  assert.equal(ty.ok, true, JSON.stringify(ty));
  for (const k of ['sources', 'default_tags', 'technician_note', 'synonyms', 'advice']) assert.equal(ty.data[k], undefined, k);
  assert.ok(Array.isArray(ty.data.tricks));
  const all = JSON.stringify([m, s, ty]);
  assert.ok(!/\{[a-z_0-9]+\}/.test(all), 'every placeholder filled');
  assert.ok(!EMAIL.test(all), 'no email address');

  const adv = await t.call('scamLib:advice', { typeId: firstType });
  assert.equal(adv.ok, true);
  assert.ok(!/\{[a-z_0-9]+\}/.test(JSON.stringify(adv)));
  const nf = await t.call('scamLib:type', { typeId: 'no-such-type' });
  assert.equal(nf.code, 'not-found');
});

test('contacts, safe phrase and the ten habits: never an email, placeholders filled', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const c = await t.call('scamLib:contacts');
  assert.equal(c.ok, true);
  for (const x of c.data) {
    assert.deepEqual(Object.keys(x).sort(), ['id', 'kind', 'label', 'value']);
    assert.notEqual(x.kind, 'email');
  }
  const sp = await t.call('scamLib:safePhrase');
  assert.equal(sp.ok, true);
  assert.equal(sp.data.walletCard.footer === undefined || sp.data.walletCard.footer === null || sp.data.walletCard.footer === '' ||
    (Array.isArray(sp.data.walletCard.footer) && sp.data.walletCard.footer.length === 0), true, 'the wallet card footer is off (approved sample)');
  const top = await t.call('scamLib:topTen');
  assert.equal(top.ok, true);
  assert.equal(top.data.length, 10);
  const tags = await t.call('scamLib:caseTags');
  assert.equal(tags.ok, true);
  assert.ok(tags.data.case_tags.loss_band);
  const all = JSON.stringify([c, sp, top, tags]);
  assert.ok(!/\{[a-z_0-9]+\}/.test(all));
  assert.ok(!EMAIL.test(all));
});

test('case records: saved with the month and answers only; refusals keep the store\'s plain words', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const ok = await t.call('scamCases:add', { typeId: 'microsoft-cold-call', tags: { channel: 'popup', remote_tool: 'anydesk' }, lossBand: 'under-100' });
  assert.deepEqual(ok, { ok: true, data: { added: true } });
  const bad = await t.call('scamCases:add', { typeId: 'microsoft-cold-call', tags: { channel: 'carrier-pigeon' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.error.length > 20);
  const sug = await t.call('scamCases:addSuggestion', { text: 'Ring 07700 900123 for a refund' });
  assert.equal(sug.ok, false, 'a number is refused by the store');
  assert.match(sug.error, /number/);
  const st = await t.call('scamCases:stats');
  assert.equal(st.data.total, 1);
  assert.equal(st.data.types['microsoft-cold-call'].count, 1);
  const fs = require('node:fs');
  const path = require('node:path');
  const raw = fs.readFileSync(path.join(t.dir, 'scam-cases.json'), 'utf8');
  for (const bad2 of ['Sam', H.PC, '48213']) assert.ok(!raw.includes(bad2));
});
