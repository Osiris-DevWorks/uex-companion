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

test('deals: marked read hides your turn until they write again', () => {
  const msg = (id, who, text, t) => ({ id, user_username: who, user_name: who, message: text, date_added: t, date_read: 0 });
  const a = D.messages([msg(1, 'me', 'hi', now - 100), msg(2, 'bob', 'thanks', now - 10)], 'me');
  const at = D.lastTheirsAt(a);
  assert.equal(at, (now - 10) * 1000);
  const deals = [{ id: 1, modified: 1 }];
  assert.equal(D.inbox(deals, { 1: a })[0].turn, 'you');
  const r = D.inbox(deals, { 1: a }, { 1: at })[0];
  assert.equal(r.turn, 'read'); assert.equal(r.unread, 0);
  const b = a.concat(D.messages([msg(3, 'bob', 'still there?', now)], 'me'));
  assert.equal(D.inbox(deals, { 1: b }, { 1: at })[0].turn, 'you');
  // a mark never turns a deal waiting on them into anything else
  const c = a.concat(D.messages([msg(3, 'me', 'yes', now)], 'me'));
  assert.equal(D.inbox(deals, { 1: c }, { 1: at })[0].turn, 'them');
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

test('deals: the tier prices a UEX listing advertises', () => {
  const text = 'Price by quality tier (listed price is for Uncommon, 6xx):\n\nUncommon (6xx): 2,200,000 aUEC\n- Integrity: +4 to +8%\n\nEpic (8xx): 6,350,000 aUEC\r\n- Impact Force: +24 to +31.9% (Emitter +12 to +16%)\n\nLegendary (90x-94x): negotiable\n\nMythic (95x+): 20,200,000 aUEC\n\nPrices are based on current UEX marketplace trends.';
  const a = D.advertised({ price: '2200000', description: text });
  assert.equal(a.price, 2200000);
  assert.deepEqual(a.tiers.map((t) => [t.min, t.max, t.price, t.ref]), [[600, 699, 2200000, true], [800, 899, 6350000, false], [900, 949, null, false], [950, 1000, 20200000, false]]);
  assert.equal(D.advertised({ price: 5, description: 'A set.\n- Helmet' }), null);
  // Reads back what the app writes, custom ranges included.
  const P = require('../src/core/pricing');
  const t = { refBand: 1, bands: [{ min: 0, max: 499, mult: 0.5 }, { min: 500, max: 599, mult: 1 }, { min: 600, max: 799, mult: 2 }, { min: 900, max: 979, mult: 4 }, { min: 980, max: 1000, mult: 5, negotiable: true }] };
  [true, false].forEach((tiers) => {
    const r = D.advertised({ price: 1000000, description: P.buildDescription(t, { price: 1000000, step: 50000, tiers }) });
    assert.deepEqual(r.tiers.map((x) => [x.min, x.max, x.price]), [[0, 499, 500000], [500, 599, 1000000], [600, 799, 2000000], [900, 979, 4000000], [980, 1000, null]]);
  });
});

test('deals: a blank order price is not 0 (negotiable tiers have none)', () => {
  const P = require('../src/core/pricing');
  const t = { refBand: 0, bands: [{ min: 600, max: 699, mult: 1 }, { min: 800, max: 899, mult: 2.88, negotiable: true }] };
  const prices = P.bandPrices(t, 2200000, 50000);
  assert.equal(D.typedPrice(prices[0]), 2200000);
  assert.equal(D.typedPrice(prices[1]), null);
  assert.equal(D.typedPrice(''), null); assert.equal(D.typedPrice(' '), null); assert.equal(D.typedPrice('-5'), null);
  assert.equal(D.typedPrice('0'), 0); assert.equal(D.typedPrice('6350000'), 6350000);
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

test('closeList: deals with my message unanswered for over 3 days, longest first', () => {
  const D = require('../src/core/deals');
  const day = 86400000, now = 100 * day;
  const m = (mine, at) => ({ id: at, text: 'x', event: null, mine, at });
  const deals = [{ id: 1, state: 'open' }, { id: 2, state: 'open' }, { id: 3, state: 'open' }, { id: 4, state: 'open' }, { id: 5, state: 'open' }];
  const msgs = {
    1: [m(false, now - 10 * day), m(true, now - 4 * day)],   // 4 days unanswered: listed
    2: [m(true, now - 2 * day)],                              // only 2 days: not yet
    3: [m(true, now - 9 * day), m(false, now - 8 * day)],     // they wrote last: not listed
    4: [m(true, now - 20 * day)],                             // 20 days: listed first
  };
  const out = D.closeList(deals, msgs, 3, now);
  assert.deepEqual(out.map(x => x.deal.id), [4, 1]);
});

test('materialItem and materialOffers: find the commodity, list listings at the quality first, then cheapest', () => {
  const cat = [{ id: 1, name: 'Titanium Plate', id_category: 5 }, { id: 2, name: 'Titanium', id_category: 36 }, { id: 3, name: 'Taranite (Raw)', id_category: 36 }];
  assert.equal(D.materialItem('titanium', cat).id, 2);
  assert.equal(D.materialItem('Taranite', cat).id, 3);
  assert.equal(D.materialItem('Unobtainium', cat), null);
  const rows = [
    { id: 1, slug: 'a', price: 5, quality: 900, currency: 'UEC' },
    { id: 2, slug: 'b', price: 1, quality: 400, currency: 'UEC' },
    { id: 3, slug: 'c', price: 9, quality: 950, currency: 'UEC' },
    { id: 4, slug: 'd', price: 2, quality: 0, currency: 'UEC' },
    { id: 5, slug: 'e', price: 0, quality: 990, currency: 'UEC' },
  ];
  const out = D.materialOffers(rows, 800);
  assert.deepEqual(out.map(o => o.id), [1, 3, 2, 4]);
  assert.equal(out[0].url, 'https://uexcorp.space/marketplace/item/info/a/');
});

test('requisition: columns, costs at quality odds, and the export grid', () => {
  const V = require('../src/core/valuation');
  assert.deepEqual(D.reqColumns(null), ['material', 'quality', 'amount', 'cost', 'for', 'source']);
  assert.deepEqual(D.reqColumns(['for', 'bogus', 'amount']), ['material', 'amount', 'for'], 'Material always on, unknown keys dropped, fixed order');
  const rows = [
    { material: 'Laranite', unit: 'scu', quantity: 2, q: 0, items: ['FS-9 LMG (Kestrel)'] },
    { material: 'Laranite', unit: 'scu', quantity: 1, q: 800, items: ['P4-AR (Odessa)'] },
    { material: 'Feynmaline', unit: 'unit', quantity: 5, q: 0, items: ['X (Y)'] },
  ];
  const prices = { uex: { Laranite: 1000 }, own: {} };
  const c = D.reqCosts(rows, prices, V);
  assert.equal(c.rows[0].cost, 2000, 'any quality = plain price');
  assert.ok(c.rows[1].cost > 1000, 'higher quality costs more than the market price');
  assert.equal(c.rows[1].cost, Math.round(1000 / Math.max(V.pAtLeast('Laranite', 800), 1e-6)));
  assert.equal(c.rows[2].cost, null, 'count-based ingredients need your own price');
  assert.equal(c.complete, false);
  assert.equal(c.total, c.rows[0].cost + c.rows[1].cost);
  const all = D.reqExport(c.rows, D.reqColumns(null), c.total);
  assert.deepEqual(all[0], ['Material', 'Quality', 'Amount', 'Unit', 'Est. cost (aUEC)', 'For']);
  assert.deepEqual(all[1], ['Laranite', 'any', 2, 'SCU', 2000, 'FS-9 LMG (Kestrel)']);
  assert.deepEqual(all[3].slice(0, 4), ['Feynmaline', 'any', 5, 'units']);
  assert.deepEqual(all[4], ['Total', '', '', '', c.total, '']);
  const few = D.reqExport(c.rows, D.reqColumns(['amount']), c.total);
  assert.deepEqual(few[0], ['Material', 'Amount', 'Unit']);
  assert.equal(few.length, 4, 'no total row without the cost column');
  assert.equal(D.reqText([['a', 'b\tc'], [1, null]]), 'a\tb c\n1\t');
});

test('deals: deals on deleted listings are left out, as on UEX', () => {
  const rows = D.openDeals([neg({ id: 1, id_listing: 77 }), neg({ id: 2, id_listing: 88 }), neg({ id: 3, id_listing: 0 })]);
  assert.deepEqual(D.withoutGone(rows, { 88: true }).map((d) => d.id).sort(), [1, 3]);
  assert.equal(D.withoutGone(rows, null).length, 3);
});

test('deals: sale agreement goes under the total, only for items still to be crafted', () => {
  const inv = 'Invoice\n- 1 x NDB-30: 5 each = 5 aUEC\n\nTotal: 5 aUEC';
  assert.equal(D.withAgreement(inv, false), inv);
  const t = D.withAgreement(inv, true);
  assert.equal(t, inv + '\n\n' + D.SALE_AGREEMENT);
  for (const term of ['"I agree"', 'where it is crafted', '1-star review', 'pre-pay', 'not a guarantee', 'end the deal or wait']) assert.ok(t.includes(term), term);
  assert.equal(D.toBeCrafted({ source: 'crafted', availability: 'on_demand' }), true);
  assert.equal(D.toBeCrafted({ source: 'crafted', availability: 'immediate' }, true), false);
  assert.equal(D.toBeCrafted({ source: 'looted', availability: 'on_demand' }, true), false);
  assert.equal(D.toBeCrafted(null, true), true); assert.equal(D.toBeCrafted(null, false), false);
});

test('deals: invoice lines show primary bonuses only, and flag secondary ones', () => {
  const CR = require('../src/core/crafting');
  const e = (stat, slot, atMin, atMax) => ({ stat, slot, qmin: 0, qmax: 1000, atMin, atMax, type: 'multiplicative' });
  const laser = { effects: [e('Integrity', 0, 0.8, 1.2), e('Impact Force', 1, 0.8, 1.2), e('Impact Force', 2, 0.8, 1.2)] };
  assert.deepEqual(D.lineBonuses(laser, { min: 700, max: 799 }, CR), { text: 'Impact Force +16 to +23.9%', secondary: true });
  const armour = { effects: [e('Max Temp', 0, 0.8, 1.2)] };
  assert.equal(D.lineBonuses(armour, { min: 700, max: 799 }, CR).secondary, false);
  assert.deepEqual(CR.primaryStats({ effects: [e('Integrity', 0, 0.8, 1.2)] }), ['Integrity']);
  assert.deepEqual(CR.primaryStats({ effects: [e('Recoil Kick', 0, 1.2, 0.8), e('Fire Rate', 1, 0.9, 1.1)] }), ['Fire Rate']);
  assert.deepEqual(D.lineBonuses(null, { min: 700, max: 799 }, CR), { text: '', secondary: false });
});
