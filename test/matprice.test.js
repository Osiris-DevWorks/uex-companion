const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/core/deals');

const now = Date.UTC(2026, 11, 19), day = 86400000;
const r = (q, price, extra) => Object.assign({ op: 'sell', soldOut: false, price, currency: 'UEC', unit: 'scu', quality: q, title: 'Mat Q' + q, updated: now - day }, extra || {});

test('matPrice: listings at the quality needed give min / avg / max per SCU', () => {
  const p = D.matPrice([r(520, 9000), r(560, 11000), r(590, 13000, { soldOut: true }), r(700, 50000), r(450, 1000)], 500, 'scu', { now });
  assert.equal(p.basis, 'direct');
  assert.equal(p.min, 9000); assert.equal(p.max, 13000); assert.equal(p.avg, 11000);
  assert.equal(p.asks, 2); assert.equal(p.sold, 1); assert.equal(p.bids, 0);
});

test('matPrice: drops 0/1 prices, stale, multi-quality titles, unknown units and outliers; converts cSCU', () => {
  const p = D.matPrice([r(520, 1), r(530, 0), r(540, 10000, { updated: now - 40 * day }), r(550, 10000, { title: 'Q550 10k, Q900 50k' }),
    r(560, 10000, { unit: 'box' }), r(570, 100, { unit: 'cscu' }), r(580, 12000), r(590, 11000), r(595, 900000)], 500, 'scu', { now });
  assert.equal(p.min, 10000); assert.equal(p.max, 12000); assert.equal(p.n, 3); assert.equal(p.dropped, 1);
});

test('matPrice: an empty tier is read off a log-price curve through the listed tiers', () => {
  const p = D.matPrice([r(600, 10000), r(800, 40000)], 700, 'scu', { now });
  assert.equal(p.basis, 'curve');
  assert.ok(Math.abs(p.avg - 20000) < 1);
});

test('matPrice: a 5xx need is never priced from higher tiers (Amr: Q892 Borase for a Q500 recipe)', () => {
  const p = D.matPrice([r(892, 4000000), r(903, 2000000, { soldOut: true })], 500, 'scu', { now });
  assert.match(p.none, /do not rise with quality/);
  const c = D.matPrice([r(776, 2500000), r(878, 4000000), r(905, 12000000), r(967, 25000000)], 500, 'scu', { now });
  assert.equal(c.basis, 'curve'); assert.ok(c.avg < 2500000 && c.min <= c.avg && c.avg <= c.max, 'extrapolated below the lowest tier');
  assert.match(c.note, /4 tiers listed at Q776-967/);
  const s = D.matPrice([r(580, 400000, { soldOut: true }), r(878, 4000000)], 500, 'scu', { now });
  assert.equal(s.min, 400000); assert.equal(s.max, 400000);
});

test('matPrice: one tier only -> no price (no curve); bids only when nothing else', () => {
  assert.ok(D.matPrice([r(900, 40000)], 700, 'scu', { now }).none);
  assert.ok(D.matPrice([r(500, 10000)], 700, 'scu', { now }).none);
  const b = D.matPrice([r(720, 30000, { op: 'buy' })], 700, 'scu', { now });
  assert.equal(b.bids, 1); assert.match(b.note, /buy orders only/);
  assert.equal(D.matPrice([r(720, 30000, { unit: 'scu' })], 700, 'unit', { now }).none, 'no usable UEX listings');
});

test('matCosts: amount x price per row and totals, skipping rows without a price', () => {
  const rows = [{ material: 'Titanium', q: 500, unit: 'scu', quantity: 2, items: ['X'] }, { material: 'Gold', q: 500, unit: 'scu', quantity: 1, items: ['X'] }];
  const prices = {}; prices[D.matKey(rows[0])] = { min: 100, avg: 150, max: 200 }; prices[D.matKey(rows[1])] = { none: 'x' };
  const c = D.matCosts(rows, prices);
  assert.deepEqual([c.rows[0].minCost, c.rows[0].avgCost, c.rows[0].maxCost], [200, 300, 400]);
  assert.equal(c.rows[1].avgCost, null);
  assert.deepEqual(c.total, { min: 200, avg: 300, max: 400, complete: false });
});
