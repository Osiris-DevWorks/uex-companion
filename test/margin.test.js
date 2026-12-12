'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/core/margin');

test('margin: profit, margin % and markup', () => {
  const m = M.of(300, 100);
  assert.equal(m.profit, 200); assert.equal(m.markup, 3); assert.ok(Math.abs(m.marginPct - 66.666) < 0.01);
  assert.equal(M.of(0, 100), null); assert.equal(M.of(100, null), null);
});

test('margin: grades by markup with defaults and custom thresholds', () => {
  assert.equal(M.grade(5), 'A'); assert.equal(M.grade(4.9), 'B'); assert.equal(M.grade(2), 'C');
  assert.equal(M.grade(1.5), 'D'); assert.equal(M.grade(1.2), 'F'); assert.equal(M.grade(0.5), 'F'); assert.equal(M.grade(null), 'none');
  assert.equal(M.grade(4, { A: 4 }), 'A');
  assert.deepEqual(M.thresholds({ A: 'x', B: 0 }), M.DEFAULT_THRESHOLDS);
});

test('margin: own cost wins over production cost; none without either', () => {
  assert.deepEqual(M.costOf({ unitCost: 50 }, 80), { cost: 50, source: 'own' });
  assert.deepEqual(M.costOf({}, 80), { cost: 80, source: 'crafted' });
  assert.deepEqual(M.costOf({ unitCost: null }, 0), { cost: null, source: null });
  const r = M.row({ label: 'X', price: 1000 }, {});
  assert.equal(r.grade, 'none'); assert.equal(M.text(r), 'no cost data');
  assert.equal(M.text(M.row({ price: 0 }, { productionCost: 10 })), 'no price');
});

test('margin: sort puts unrated last, ties keep list order, text keys read A to Z', () => {
  const rows = [
    M.row({ label: 'b', price: 1000 }, { productionCost: 500, category: 'Shields' }),   // x2 C
    M.row({ label: 'a', price: 1000 }, { category: 'Coolers' }),                        // none
    M.row({ label: 'c', price: 1000 }, { productionCost: 100, category: 'Coolers' }),   // x10 A
    M.row({ label: 'd', price: 2000 }, { productionCost: 1000 }),                       // x2 C, bigger profit
  ];
  const names = (rs) => rs.map((r) => r.l.label).join('');
  assert.equal(names(M.sort(rows, 'rating')), 'cbda');
  assert.equal(names(M.sort(rows, 'rating', 'asc')), 'bdca');
  assert.equal(names(M.sort(rows, 'profit')), 'dcba');
  assert.equal(names(M.sort(rows, 'name')), 'abcd');
  assert.equal(names(M.sort(rows, 'category')), 'acbd');
  assert.equal(names(M.sort(rows, 'list')), 'bacd');
});

test('margin: filter by grades and category', () => {
  const rows = [
    M.row({ label: 'b', price: 1000 }, { productionCost: 500, category: 'Shields' }),
    M.row({ label: 'a', price: 1000 }, { category: 'Coolers' }),
    M.row({ label: 'c', price: 1000 }, { productionCost: 100, category: 'Coolers' }),
  ];
  assert.deepEqual(M.filter(rows, { grades: ['A', 'none'] }).map((r) => r.l.label), ['a', 'c']);
  assert.deepEqual(M.filter(rows, { category: 'Coolers', grades: ['A'] }).map((r) => r.l.label), ['c']);
  assert.equal(M.filter(rows, {}).length, 3);
});

test('margin: nothing about the rating reaches the posted payload', () => {
  const L = require('../src/core/listing');
  const l = L.newListing(); l.title = 'Test item'; l.price = 1000; l.unitCost = 100; l.id_category = 1;
  const p = L.buildPayload(l, {});
  assert.ok(!JSON.stringify(p).includes('unitCost'));
});

test('margin: hot and cold from the sales suggestion, sortable and filterable', () => {
  assert.equal(M.heatOf('up'), 'hot'); assert.equal(M.heatOf('down'), 'cold'); assert.equal(M.heatOf(''), 'steady');
  const rows = [
    M.row({ label: 'a', price: 1 }, { heat: 'cold' }),
    M.row({ label: 'b', price: 1 }, {}),
    M.row({ label: 'c', price: 1 }, { heat: 'hot', salesPerWeek: 3 }),
    M.row({ label: 'd', price: 1 }, { heat: 'steady' }),
  ];
  assert.equal(M.sort(rows, 'heat').map((r) => r.l.label).join(''), 'cdab');
  assert.deepEqual(M.filter(rows, { heat: ['hot', 'cold'] }).map((r) => r.l.label), ['a', 'c']);
});

test('market: stats leave your own listings out and read sold-outs, buy orders and the trend', () => {
  const now = Date.parse('2026-12-01T00:00:00Z'), d = 86400;
  const at = (days) => now / 1000 - days * d;
  const rows = [
    { operation: 'sell', is_sold_out: 1, date_added: at(7), user_username: 'a' },
    { operation: 'sell', is_sold_out: 0, date_added: at(7), user_username: 'b' },
    { operation: 'sell', is_sold_out: 1, date_added: at(7), user_username: 'Amr' },
    { operation: 'buy', date_added: at(1), user_username: 'c' },
    { operation: 'buy', date_added: at(2), user_username: 'C' },
    { operation: 'buy', date_added: at(2), user_username: 'd' },
    { operation: 'buy', date_added: at(2), user_username: 'amr' },
  ];
  const tiers = [{ tier: 2, avg: 100, week: 120, month: 100, count: 3 }, { tier: 5, avg: 900, week: null, month: 800, count: 1 }, { tier: 0, avg: 50, count: 9 }];
  const st = M.marketStats(rows, tiers, { now, me: 'amr' });
  assert.equal(st.sellers, 2); assert.equal(st.soldOut, 1); assert.equal(st.buyOrders, 3);
  assert.equal(st.buyers, 2); // WTB demand: distinct people, your own left out
  assert.ok(Math.abs(st.sellThrough - 0.5) < 1e-9); // 1 sold out over 2 listing-weeks
  assert.equal(st.busiest.tier, 2); assert.equal(st.busiest.min, 500); assert.equal(st.busiest.price, 100);
  assert.ok(Math.abs(st.trend - 0.2) < 1e-9);
  assert.equal(st.tiers.length, 2); // tier 0 (no stated quality) is never used
  assert.equal(M.marketHeat(st).heat, 'hot');
});

test('market: cold needs several old listings and nothing sold; nobody listing is no heat', () => {
  const st = { sellers: 5, buyOrders: 0, soldOut: 0, listingWeeks: 30, sellThrough: 0, trend: null, tiers: [], busiest: null };
  assert.equal(M.marketHeat(st).heat, 'cold');
  assert.equal(M.marketHeat(Object.assign({}, st, { listingWeeks: 5 })).heat, 'steady'); // too new to call
  assert.equal(M.marketHeat({ sellers: 0, buyOrders: 0 }).heat, null);
});

test('market: "!" when no sale for a week while others sell, or priced well above the market', () => {
  const sells = { sellers: 4, buyOrders: 0, soldOut: 2, listingWeeks: 8, sellThrough: 0.25, trend: null,
    tiers: [{ tier: 2, min: 500, max: 599, price: 1000000, count: 4 }], busiest: null };
  const quiet = { sellers: 4, buyOrders: 0, soldOut: 0, listingWeeks: 8, sellThrough: 0, trend: null, tiers: sells.tiers, busiest: null };
  const band = { min: 500, max: 599 };
  assert.equal(M.attention({ sales: { sold: 0, days: 10 }, market: sells, price: 900000, band }).flag, true);
  assert.equal(M.attention({ sales: { sold: 1, days: 10 }, market: sells, price: 900000, band }).flag, false);
  assert.equal(M.attention({ sales: { sold: 0, days: 3 }, market: sells, price: 900000, band }).flag, false);
  assert.equal(M.attention({ sales: { sold: 0, days: 10 }, market: quiet, price: 1000000, band }).flag, false);
  const a = M.attention({ sales: { sold: 0, days: 10 }, market: quiet, price: 1300000, band });
  assert.equal(a.flag, true); assert.match(a.reason, /30% above the market average for 500-599/);
});

test('market: margin compares the busiest tier price with the cost at its lowest quality', () => {
  const st = { busiest: { tier: 4, min: 700, max: 799, price: 3000000, count: 5 } };
  const m = M.marketMargin(st, (q) => ({ total: q * 1000, complete: true }));
  assert.equal(m.cost, 700000); assert.ok(Math.abs(m.markup - 3000000 / 700000) < 1e-9);
  assert.equal(M.grade(m.markup), 'B');
  assert.equal(M.marketMargin({ busiest: null }, () => ({})), null);
});

test('margin: WTB demand sorts and filters', () => {
  const rows = [M.row({ label: 'a', price: 1 }, { wtb: 0 }), M.row({ label: 'b', price: 1 }, {}), M.row({ label: 'c', price: 1 }, { wtb: 3 })];
  assert.equal(M.sort(rows, 'wtb').map((r) => r.l.label).join(''), 'cab');
  assert.deepEqual(M.filter(rows, { wtbOnly: true }).map((r) => r.l.label), ['c']);
});

test('market: 30-day prices by quality band, sold = sold-out listings, unrated and old ones left out', () => {
  const now = Date.parse('2026-12-01T00:00:00Z'), at = (days) => now / 1000 - days * 86400;
  const rows = [
    { operation: 'sell', price: 100, quality: 550, is_sold_out: 1, date_added: at(3) },
    { operation: 'sell', price: 200, quality: 560, is_sold_out: 0, date_added: at(3) },
    { operation: 'sell', price: 600, quality: 590, is_sold_out: 1, date_added: at(10) },
    { operation: 'sell', price: 999, quality: 580, is_sold_out: 1, date_added: at(45) }, // outside the window
    { operation: 'sell', price: 50, quality: 0, date_added: at(2) },                       // no stated quality
    { operation: 'sell', price: 900, quality: 720, date_added: at(1), user_username: 'me' }, // yours
  ];
  const w = M.marketStats(rows, [], { now, me: 'me' }).window;
  const b5 = w.bands.find((b) => b.min === 500);
  assert.equal(b5.listed.n, 3); assert.equal(b5.listed.mean, 300); assert.equal(b5.listed.median, 200);
  assert.equal(b5.sold.n, 2); assert.equal(b5.sold.mean, 350); assert.equal(b5.sold.median, 350);
  assert.equal(w.bands.find((b) => b.min === 700).listed.n, 0);
  assert.equal(w.unrated, 1);
});

test('sales: your closed deals in the last 30 days by band; no table means quality unknown', () => {
  const SA = require('../src/core/sales');
  const P = require('../src/core/pricing');
  const now = Date.parse('2026-12-01T00:00:00Z'), day = 86400000;
  const table = { refBand: 0, bands: [{ min: 500, max: 599, mult: 1 }, { min: 600, max: 699, mult: 2 }] };
  const deals = [
    { state: 'sold', price: 100, dealValue: 100, closedAt: now - 2 * day },
    { state: 'sold', price: 100, dealValue: 210, closedAt: now - 5 * day },
    { state: 'sold', price: 100, dealValue: 190, closedAt: now - 6 * day },
    { state: 'sold', price: 100, dealValue: 999, closedAt: now - 40 * day }, // outside the window
    { state: 'unconfirmed', price: 100, dealValue: null, closedAt: now - 1 * day },
    { state: 'open', price: 100, closedAt: 0 },
  ];
  const w = SA.windowBands(deals, table, P.STD_BANDS, now);
  assert.equal(w.bands[1].n, 1); assert.equal(w.bands[1].mean, 100);
  assert.equal(w.bands[2].n, 2); assert.equal(w.bands[2].mean, 200); assert.equal(w.bands[2].median, 200);
  assert.equal(w.unconfirmed, 1);
  const u = SA.windowBands(deals, null, P.STD_BANDS, now);
  assert.equal(u.unknown.n, 3); assert.equal(u.bands.every((b) => b.n === 0), true);
});

test('WTB offers: lowballs hidden, no-price offers kept, a stated quality compared with its band price', () => {
  const st = M.marketStats([
    { operation: 'buy', user_username: 'A', price: '0', title: 'WTB', slug: 's1' },
    { operation: 'buy', user_username: 'B', price: '75000', title: 'WTB 20x' },
    { operation: 'buy', user_username: 'C', price: '900000', title: 'WTB' },
    { operation: 'buy', user_username: 'C', price: '950000', title: 'WTB again' },
    { operation: 'buy', user_username: 'D', price: '1500000', title: 'WTB Q750', quality: 750 },
    { operation: 'buy', user_username: 'me', price: '1', title: 'mine' },
  ], [], { me: 'me', quality: (r) => Number(r.quality) || 0 });
  assert.equal(st.wtb.length, 5, 'own WTB left out');
  assert.equal(st.wtb[0].url, 'https://uexcorp.space/marketplace/item/info/s1/');
  const table = { refBand: 0, bands: [{ min: 500, max: 599, mult: 1 }, { min: 700, max: 799, mult: 2 }] };
  const r = M.wtbOffers(st.wtb, { price: 1000000, table, step: 1000 });
  assert.deepEqual(r.shown.map((w) => w.user).sort(), ['A', 'C', 'C']);
  assert.deepEqual(r.hidden.map((w) => w.user).sort(), ['B', 'D'], 'D offers 1.5M for a 2M band');
  assert.equal(r.buyers, 2);
  assert.equal(M.wtbOffers(st.wtb, { price: 1000000, table, minPct: 70 }).buyers, 3, 'D at 75% of its band passes a 70% bar');
  assert.equal(M.wtbOffers(st.wtb, {}).buyers, 4, 'no price of yours: every offer counts');
});
