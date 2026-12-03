'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/core/deals');
const { UexClient } = require('../src/core/client');

const now = Math.floor(Date.now() / 1000);
const neg = (o) => Object.assign({ id: 1, hash: 'abc', id_listing: 77, listing_title: 'NDB-30 Repeater', listing_slug: 'ndb-30-x', price: '400000', unit: 'unit', currency: 'UEC',
  deal_value: null, is_listing_advertiser: 1, advertiser_username: 'me', advertiser_name: 'Me', client_username: 'bob', client_name: 'Bob',
  date_added: now - 3600, date_modified: now - 60, date_closed: 0, date_closed_client: 0, date_hidden: 0, date_hidden_client: 0 }, o);

test('deals: open deals only, with role and the other side', () => {
  const rows = D.openDeals([neg({ id: 1 }), neg({ id: 2, date_closed: now }), neg({ id: 3, date_hidden_client: now }),
    neg({ id: 4, is_listing_advertiser: 0, advertiser_username: 'sam', advertiser_name: 'Sam', client_username: 'me', date_modified: now })]);
  assert.deepEqual(rows.map((d) => d.id), [4, 1]);
  assert.equal(rows[0].role, 'buyer'); assert.equal(rows[0].other, 'Sam'); assert.equal(rows[0].me, 'me');
  assert.equal(rows[1].role, 'seller'); assert.equal(rows[1].other, 'Bob'); assert.equal(rows[1].price, 400000);
});

test('deals: whose turn, unread, inbox order', () => {
  const msg = (id, who, text, t, read, event) => ({ id, user_username: who, user_name: who, message: text, event: event || null, date_added: t, date_read: read ? t : 0 });
  const a = D.messages([msg(2, 'bob', 'deal?', now - 10, false), msg(1, 'me', 'hi', now - 100, true)], 'me');
  assert.equal(a[0].text, 'hi'); assert.ok(a[0].mine);
  assert.equal(D.turn(a), 'you'); assert.equal(D.unread(a), 1);
  const b = D.messages([msg(1, 'bob', 'hi', now - 100, true), msg(2, 'ME', 'yes', now - 50, false), msg(3, null, null, now - 5, false, 'closed')], 'me');
  assert.equal(D.turn(b), 'them'); assert.equal(D.unread(b), 0);
  assert.equal(D.turn([]), 'new'); assert.equal(D.turn(null), null);
  const deals = [{ id: 1, modified: 3 }, { id: 2, modified: 2 }, { id: 3, modified: 1 }];
  assert.deepEqual(D.inbox(deals, { 1: b, 2: [], 3: a }).map((d) => d.id), [3, 2, 1]);
});

test('deals: listing match, links and reply payload', () => {
  const d = D.normalize(neg({}));
  const l = { id: 'x', posted: [{ id_listing: 77 }] };
  assert.equal(D.listingFor(d, [{ id: 'y', posted: [] }, l]), l);
  assert.equal(D.chatUrl(d), D.CHAT_URL + 'abc/');
  assert.equal(D.chatUrl(Object.assign({}, d, { hash: '' })), D.INBOX_URL);
  assert.equal(D.listingUrl(d), 'https://uexcorp.space/marketplace/item/info/ndb-30-x/');
  assert.deepEqual(D.replyPayload(d, '  hello \n', true), { message: 'hello', is_production: 1, hash: 'abc' });
  assert.deepEqual(D.replyPayload({ id: 5 }, 'x', false), { message: 'x', is_production: 0, id_negotiation: 5 });
  assert.throws(() => D.replyPayload(d, '   ', true), /empty/);
});

test('client: negotiation messages and replies use the secret key; a reply is never retried', async () => {
  const calls = [];
  const fetch = async (url, o) => { calls.push({ url, o }); return { ok: false, status: 502, text: async () => '' }; };
  const c = new UexClient({ token: 't', secret: 's', fetch, limiter: { wait: async () => {} }, sleep: async () => {} });
  await assert.rejects(c.sendNegotiationMessage({ hash: 'abc', message: 'hi', is_production: 1 }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].o.method, 'POST'); assert.equal(calls[0].o.headers['secret-key'], 's');
  assert.match(calls[0].url, /\/marketplace_negotiations_messages$/);
  const ok = async (url) => { calls.push({ url }); return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: [{ id: 1 }] }) }; };
  const c2 = new UexClient({ token: 't', secret: 's', fetch: ok, limiter: { wait: async () => {} } });
  assert.deepEqual(await c2.negotiationMessages({ hash: 'abc' }), [{ id: 1 }]);
  assert.match(calls[calls.length - 1].url, /marketplace_negotiations_messages\?hash=abc$/);
});

test('deals: order items search listings, then blueprints, then the catalog', () => {
  const set = { id: 's', title: 'Novian Crossbows - All Variants' };
  const src = { listings: [{ name: 'Novian Crossbows - All Variants', listing: set }, { name: 'JS-300', listing: { id: 'j' } }],
    blueprints: ['Novian "Venom" Crossbow', 'JS-300'], catalog: [{ id: 1, name: 'Novian "Venom" Crossbow' }, { id: 2, name: 'Novian Crossbow' }, { id: 3, name: 'P4-AR' }],
    cover: (name) => (/novian/i.test(name) ? set : null) };
  assert.deepEqual(D.orderItems('', src).map((x) => x.name), ['Novian Crossbows - All Variants', 'JS-300']);
  const r = D.orderItems('crossbow novian', src);
  assert.deepEqual(r.map((x) => [x.name, x.kind]), [['Novian Crossbows - All Variants', 'listing'], ['Novian "Venom" Crossbow', 'blueprint'], ['Novian Crossbow', 'item']]);
  assert.equal(r[1].listing, set);
  assert.equal(D.orderItems('p4', src)[0].listing, null);
});

test('crafting: order materials sum every ingredient per material and quality', () => {
  const CR = require('../src/core/crafting');
  const bp = { id: 9, name: 'Gun', ingredients: [
    { slot: 'FRAME', options: [{ name: 'Titanium', quantity_scu: 1.16, unit: 'scu' }], quality_effects: [{ stat: 'Integrity', modifier_at_min: 1, modifier_at_max: 1.1, quality_min: 0, quality_max: 1000 }] },
    { slot: 'CASING', options: [{ name: 'Iron', quantity_scu: 0.5, unit: 'scu' }] },
    { slot: 'CORE', options: [{ name: 'Power Core', quantity_scu: 2, unit: 'unit' }] }] };
  const c = CR.fromBlueprint(bp);
  assert.equal(c.slots.length, 1); assert.equal(c.materials.length, 3);
  const r = CR.orderMaterials([{ craft: c, qty: 2, q: 500, name: 'Gun' }, { craft: c, qty: 1, q: 500, name: 'Gun' }, { craft: c, qty: 1, q: 800, name: 'Gun' }, { craft: null, qty: 5, q: 0 }]);
  assert.deepEqual(r.map((x) => [x.material, x.q, x.quantity, x.unit]), [['Iron', 500, 1.5, 'scu'], ['Iron', 800, 0.5, 'scu'], ['Power Core', 500, 6, 'unit'], ['Power Core', 800, 2, 'unit'], ['Titanium', 500, 3.48, 'scu'], ['Titanium', 800, 1.16, 'scu']]);
  // Older snapshots without materials fall back to the slots.
  assert.equal(CR.orderMaterials([{ craft: { slots: c.slots }, qty: 1, q: 0 }])[0].material, 'Titanium');
});

test('client: setStock posts the whole stock to /marketplace_listings_stock and is never retried', async () => {
  const calls = [];
  const fetch = async (url, o) => { calls.push({ url, o }); return { ok: false, status: 503, text: async () => '' }; };
  const c = new UexClient({ token: 't', secret: 's', fetch, limiter: { wait: async () => {} }, sleep: async () => {} });
  await assert.rejects(c.setStock('123', 99, true));
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/marketplace_listings_stock$/);
  assert.deepEqual(JSON.parse(calls[0].o.body), { id: 123, in_stock: 99, is_production: 1 });
});

test('deals: no-reply auto-response fires once per silence', () => {
  const DAY = 86400000, now = Date.UTC(2026, 11, 10, 12);
  const d = D.normalize(neg({}));
  const rule = Object.assign({}, D.DEFAULT_RULES[0], { enabled: true });
  const m = (id, mine, at, text) => ({ id, mine, at, text: text || 'x', event: null });
  const msgs = [m(1, false, now - 6 * DAY), m(2, true, now - 4 * DAY)];
  assert.equal(D.autoDue(d, msgs, Object.assign({}, rule, { enabled: false }), {}, now).due, false);
  const r = D.autoDue(d, msgs, rule, {}, now);
  assert.equal(r.due, true); assert.equal(r.theirs, now - 6 * DAY);
  const fired = { [D.ruleKey(d, rule)]: { theirs: r.theirs } };
  // After it fires, its own message is the last one: still waiting on them, but not due again.
  assert.equal(D.autoDue(d, msgs.concat([m(3, true, now)]), rule, fired, now + 5 * DAY).due, false);
  // They write, then go quiet again: due again once the days pass.
  const later = msgs.concat([m(3, true, now), m(4, false, now + DAY), m(5, true, now + 2 * DAY)]);
  assert.equal(D.autoDue(d, later, rule, fired, now + 4 * DAY).due, false);
  assert.equal(D.autoDue(d, later, rule, fired, now + 5 * DAY).due, true);
  // Not yet 3 days, their turn, wrong role, closed deal.
  assert.equal(D.autoDue(d, [m(1, true, now - 2 * DAY)], rule, {}, now).due, false);
  assert.equal(D.autoDue(d, [m(1, true, now - 9 * DAY), m(2, false, now - 8 * DAY)], rule, {}, now).due, false);
  assert.equal(D.autoDue(d, msgs, Object.assign({}, rule, { role: 'buyer' }), {}, now).due, false);
  assert.equal(D.autoDue(Object.assign({}, d, { state: 'closed' }), msgs, rule, {}, now).due, false);
  const text = D.fillTemplate(rule.message, d, rule, now);
  assert.match(text, /^Hi Bob, I have not heard back from you in 3 days\. If I do not hear from you by Friday, December 11, I will close this deal\.$/);
  assert.equal(D.fillTemplate('{item} {nope}', d, rule, now), 'NDB-30 Repeater {nope}');
});
