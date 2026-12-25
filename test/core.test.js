'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const pricing = require('../src/core/pricing');
const presets = require('../src/core/presets');
const listing = require('../src/core/listing');
const csv = require('../src/core/csv');
const compose = require('../src/core/compose');
const { UexClient, RateLimiter } = require('../src/core/client');

// Most tests check the plain range labels; the band-name tests switch the scheme themselves.
pricing.setBandNames('numbers');

test('roundTo is half-up like Excel (425,000 -> 430,000)', () => {
  assert.equal(pricing.roundTo(425000, 10000), 430000);
  assert.equal(pricing.roundTo(424999, 10000), 420000);
  assert.equal(pricing.roundTo(1234, 0), 1234);
});

test('crossbow table at 850K matches the delivered spreadsheet', () => {
  const rows = pricing.computeRows(presets.tables.crossbow, 850000, 10000);
  const byLabel = Object.fromEntries(rows.map(r => [r.label, r.price]));
  assert.equal(byLabel['500-599'], 850000);
  assert.equal(byLabel['0-99'], 130000);      // 127,500 -> 130,000
  assert.equal(byLabel['600-699'], 1280000);  // 1,275,000 -> 1,280,000
  assert.equal(byLabel['700-799'], 1910000);  // 1,912,500
  assert.equal(byLabel['800-899'], 2550000);
  assert.equal(byLabel['900-1000'], 4250000);
  assert.equal(byLabel['980+'], null);
});

test('description lists every band multiplier and the negotiable tier', () => {
  const d = pricing.buildDescription(presets.tables.crossbow, { itemNoun: 'crossbow', footer: 'Footer.' });
  assert.match(d, /Listed price is for quality 500-599/);
  // every band on its own line
  assert.match(d, /\n600-699: x1\.5\n/);
  assert.match(d, /\n700-799: x2\.25\n/);
  assert.match(d, /\n980\+: negotiable\n/);
  assert.equal(d.split('\n').filter((x) => /^[\d+-]+.*: (x|negotiable)/.test(x)).length, presets.tables.crossbow.bands.length);
  assert.match(d, /\n\nFooter\.$/);
});

test('bandForQuality', () => {
  const t = presets.tables.ndb30;
  assert.equal(pricing.bandLabel(t.bands[pricing.bandForQuality(t, 650)]), '600-699');
  assert.equal(pricing.bandForQuality(t, 2000), -1);
});

test('NDB-30 preset reproduces linear 350K -> 5.25M scale', () => {
  const rows = pricing.computeRows(presets.tables.ndb30, 350000, 10000);
  const m = Object.fromEntries(rows.map(r => [r.label, r.price]));
  assert.equal(m['500-599'], 350000);
  assert.equal(m['800-899'], 5250000);
});

test('geometric and linear helpers', () => {
  const g = pricing.geometricMultipliers(4, 1, 1.5);
  assert.deepEqual(g.map(x => Math.round(x * 1000) / 1000), [0.667, 1, 1.5, 2.25]);
  const l = pricing.linearMultipliers(5, 1, 350000, 1633333);
  assert.equal(l[0], null);
  assert.ok(Math.abs(l[4] * 350000 - (350000 + 3 * 1633333)) < 1);
});

test('fitMultipliers: per-item reference, medians, monotone, thin flag', () => {
  const bands = [{ min: 500, max: 599 }, { min: 600, max: 699 }, { min: 700, max: 799 }];
  const obs = [
    { item: 'a', quality: 550, price: 100 }, { item: 'a', quality: 650, price: 200 }, { item: 'a', quality: 750, price: 400 },
    { item: 'b', quality: 520, price: 1000 }, { item: 'b', quality: 640, price: 1800 }, { item: 'b', quality: 760, price: 1500 },
    { item: 'c', quality: 0, price: 5 },
  ];
  const f = pricing.fitMultipliers(obs, bands, 0);
  assert.equal(f[0].mult, 1);
  assert.ok(Math.abs(f[1].mult - Math.sqrt(2 * 1.8)) < 1e-9);
  assert.ok(f[2].mult >= f[1].mult);       // monotone enforced
  assert.equal(f[1].thin, true);
});

test('title sanitising and quality tag', () => {
  assert.equal(listing.sanitizeTitle('Novian (Q500-599)! ★ x'), 'Novian Q500-599 x');
  const l = listing.newListing({ title: 'Novian Crossbow', tableKey: 'crossbow' });
  const t = listing.buildTitle(l);
  assert.match(t, /Novian Crossbow - Q5xx price/);
  assert.ok(t.length <= 140);
});

test('validate catches missing category and bad enums, warns about no quality field', () => {
  const l = listing.newListing({ tableKey: 'crossbow', price: 850000 });
  let v = listing.validate(l);
  assert.ok(v.errors.some(e => /Category/.test(e)));
  assert.ok(v.warnings.some(w => /no quality field/.test(w)));
  l.id_category = 9; l.id_item = 5819; l.hours_expiration = 7;
  v = listing.validate(l);
  assert.ok(v.errors.some(e => /Expiration/.test(e)));
  l.hours_expiration = 720;
  assert.equal(listing.validate(l).errors.length, 0);
});

test('payload: sandbox by default, omits blanks, image redacted', () => {
  const l = listing.newListing({ tableKey: 'crossbow', price: 850000, id_category: 9, id_item: 5819, title: 'Novian' });
  const p = listing.buildPayload(l, { production: false, imageBase64: 'QUJD' });
  assert.equal(p.is_production, 0);
  assert.equal(p.id_item, 5819);
  assert.equal(p.price, 850000);
  assert.equal(p.is_hidden, 0); // public by default
  assert.ok(!('video_url' in p) && !('durability' in p) && !('location' in p));
  assert.equal(listing.buildPayload(l, { production: true }).is_production, 1);
  assert.match(listing.redact(p).image_data, /base64 image/);
});

test('csv: quotes, embedded newlines, TSV autodetect', () => {
  const rows = csv.parse('a,b\n"x,1","line1\nline2"\n');
  assert.deepEqual(rows[1], ['x,1', 'line1\nline2']);
  const objs = csv.parseObjects('id\tprice\n5\t100\n');
  assert.deepEqual(objs, [{ id: '5', price: '100' }]);
  assert.equal(csv.stringify([['a', 'b,c'], [1, 'q"r']]), 'a,"b,c"\r\n1,"q""r"');
});

function fakeFetch(responses, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.body) };
  };
}
const noWait = { wait: async () => {} };

test('client: auth headers on writes only, secret-key sent, JSON body', async () => {
  const calls = [];
  const c = new UexClient({ token: 'TOK', secret: 'SEC', limiter: noWait, fetch: fakeFetch([{ status: 200, body: { status: 'ok', data: { id_listing: 1 } } }], calls) });
  const r = await c.advertise({ a: 1 });
  assert.equal(r.id_listing, 1);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer TOK');
  assert.equal(calls[0].init.headers['secret-key'], 'SEC');
  assert.equal(calls[0].init.body, '{"a":1}');
});

test('client: API status errors become readable messages', async () => {
  const c = new UexClient({ token: 'T', limiter: noWait, fetch: fakeFetch([{ status: 200, body: { status: 'user_active_listings_limit_reached' } }], []) });
  await assert.rejects(() => c.advertise({}), e => e.code === 'user_active_listings_limit_reached' && /limit/.test(e.message));
});

test('client: no token -> clear error before any request', async () => {
  const calls = [];
  const c = new UexClient({ limiter: noWait, fetch: fakeFetch([], calls) });
  await assert.rejects(() => c.advertise({}), e => e.code === 'no_token');
  assert.equal(calls.length, 0);
});

test('repost: posts first, then deletes old; falls back to delete-first at the cap', async () => {
  let calls = [];
  let c = new UexClient({ token: 'T', limiter: noWait, fetch: fakeFetch([
    { status: 200, body: { status: 'ok', data: { id_listing: 2 } } }, { status: 200, body: { status: 'ok' } }], calls) });
  let r = await c.repost(1, { is_production: 0 });
  assert.equal(r.order, 'post-first'); assert.equal(r.deleted, true);
  assert.equal(calls[0].init.method, 'POST'); assert.equal(calls[1].init.method, 'DELETE');
  assert.match(calls[1].url, /id=1&is_production=0/);

  calls = [];
  c = new UexClient({ token: 'T', limiter: noWait, fetch: fakeFetch([
    { status: 200, body: { status: 'user_active_listings_limit_reached' } },
    { status: 200, body: { status: 'ok' } }, { status: 200, body: { status: 'ok', data: { id_listing: 3 } } }], calls) });
  r = await c.repost(1, { is_production: 0 });
  assert.equal(r.order, 'delete-first'); assert.equal(r.created.id_listing, 3);
});

test('repost: failed post leaves the old listing untouched', async () => {
  const calls = [];
  const c = new UexClient({ token: 'T', limiter: noWait, fetch: fakeFetch([{ status: 200, body: { status: 'item_not_found' } }], calls) });
  await assert.rejects(() => c.repost(1, { is_production: 0 }));
  assert.equal(calls.length, 1);
});

test('rate limiter spaces requests', async () => {
  let t = 0; const slept = [];
  const rl = new RateLimiter(60, () => t, async ms => { slept.push(ms); t += ms; });
  await rl.wait(); await rl.wait(); await rl.wait();
  assert.deepEqual(slept, [1000, 1000]);
});

test('all preset items point at a defined table', () => {
  for (const it of presets.items) assert.ok(presets.tables[it.table], it.key);
  for (const [k, t] of Object.entries(presets.tables)) {
    for (let i = 1; i < t.bands.length; i++) assert.ok(t.bands[i].min >= t.bands[i - 1].min, k + ' bands ordered');
    assert.equal(t.bands[t.refBand].mult, 1, k + ' ref band is x1');
  }
});

test('listing gallery: old imagePath migrates to images[0]; cover is images[0]; extra images warn', () => {
  const old = { imagePath: 'C:/x/a.png' };
  listing.normalize(old);
  assert.deepEqual(old.images, ['C:/x/a.png']); assert.equal('imagePath' in old, false);
  assert.equal(listing.coverImage(old), 'C:/x/a.png');
  const l = listing.newListing({ id_category: 1, tableKey: 'crossbow', price: 1, images: ['a.png', 'b.jpg', 'c.png'] });
  const v = listing.validate(l);
  assert.equal(v.errors.length, 0);
  assert.ok(v.warnings.some((w) => /other 2 on the UEX website/.test(w)));
  assert.ok(listing.validate(Object.assign({}, l, { images: ['a.webp'] })).errors.some((e) => /Cover image must be JPG or PNG/.test(e)));
});

test('asset folder names are path-safe slugs, unique against existing folders', () => {
  assert.equal(listing.slug('Defiance Tactical Set!'), 'defiance-tactical-set');
  assert.equal(listing.slug('../../etc'), 'etc');
  assert.equal(listing.assetFolderName({ presetKey: 'ndb30' }, []), 'ndb30');
  assert.equal(listing.assetFolderName({ label: 'Novian' }, ['novian', 'novian-2']), 'novian-3');
  assert.equal(listing.assetFolderName({}, []), 'listing');
});

test('compose: every layout keeps cells inside the safe area, without overlaps', () => {
  const size = { w: 1254, h: 1254 };
  const items = (n) => Array.from({ length: n }, () => compose.newItem());
  const inside = (b, a) => b.x >= a.x - 0.5 && b.y >= a.y - 0.5 && b.x + b.w <= a.x + a.w + 0.5 && b.y + b.h <= a.y + a.h + 0.5;
  const overlap = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
  for (const [layout, n, cells] of [['single', 3, 1], ['grid', 4, 4], ['grid', 5, 5], ['featured', 9, 9], ['featured', 1, 1]]) {
    for (const heading of [false, true]) {
      const c = compose.newComposition({ layout, items: items(n), heading: { enabled: heading, logo: heading ? 'logo.png' : '', line1: 'A', line2: 'B', size: 56, color: '#fff' } });
      const out = compose.layout(c, size);
      assert.equal(out.cells.length, cells, layout + ' ' + n);
      const boxes = out.cells.flatMap((x) => [x.img, x.cap]);
      if (out.heading) boxes.push(out.heading.logo, out.heading.text);
      boxes.forEach((b) => assert.ok(inside(b, out.safe), layout + ' box outside safe area'));
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i], boxes[j]), layout + ' boxes ' + i + '/' + j + ' overlap');
    }
  }
});

test('compose: grid auto-columns, centred short last row, featured splits variants left/right', () => {
  assert.deepEqual([1, 2, 4, 5, 9, 10].map(compose.autoColumns), [1, 2, 2, 3, 3, 4]);
  const g = compose.layout(compose.newComposition({ layout: 'grid', items: Array.from({ length: 3 }, () => compose.newItem()) }), { w: 1000, h: 1000 });
  // 2 columns: the lone item on row 2 is centred between the two above it
  const mid = (b) => b.x + b.w / 2;
  assert.ok(Math.abs(mid(g.cells[2].img) - (mid(g.cells[0].img) + mid(g.cells[1].img)) / 2) < 1);
  const f = compose.layout(compose.newComposition({ layout: 'featured', items: Array.from({ length: 6 }, () => compose.newItem()) }), { w: 1000, h: 1000 });
  const centre = f.cells[0].img;
  assert.equal(f.cells.slice(1).filter((c) => c.img.x < centre.x).length, 3);
  assert.equal(f.cells.slice(1).filter((c) => c.img.x > centre.x).length, 2);
  assert.ok(f.cells[0].img.h > f.cells[1].img.h * 2);
});

test('the pricing image is off by default for new compositions and can be turned on', () => {
  assert.equal(compose.newPricing().enabled, false);
  assert.equal(compose.newPricing({ enabled: true }).enabled, true);
});

test('compose.fit contains and centres, honouring scale', () => {
  assert.deepEqual(compose.fit(200, 100, { x: 0, y: 0, w: 100, h: 100 }, 1), { x: 0, y: 25, w: 100, h: 50 });
  assert.deepEqual(compose.fit(200, 100, { x: 0, y: 0, w: 100, h: 100 }, 0.5), { x: 25, y: 37.5, w: 50, h: 25 });
});

test('pricing image rows: aligned decimals, negotiable bands, default title, pips header', () => {
  assert.equal(compose.multDecimals(presets.tables.ndb30.bands), 1);
  assert.equal(compose.multDecimals(presets.tables.crossbow.bands), 2);
  const n = compose.pricingRows(presets.tables.ndb30, {});
  assert.equal(n.title, 'REPEATER PRICING SCALE');
  assert.deepEqual(n.header, ['Quality band', 'Multiplier']);
  assert.deepEqual(n.rows.slice(0, 3), [['0-499', '×0.7'], ['500-599', '×1.0'], ['600-699', '×5.7']]);
  assert.deepEqual(n.rows[n.rows.length - 1], ['950-1000', 'Negotiable']);
  assert.deepEqual(compose.pricingRows(presets.tables.crossbow, {}).rows[5], ['500-599', '×1.00']);
  assert.equal(compose.pricingRows(presets.tables.ndb30, { showTitle: false }).title, '');
  assert.equal(compose.pricingRows(presets.tables.ndb30, { title: 'NDB-30 tiers' }).title, 'NDB-30 TIERS');
  assert.equal(compose.pricingRows(presets.tables.quadracell_mt, {}).header[0], 'Upgrade');
});

test('pricing image layout: header + one row per band fit inside the safe area, below the title', () => {
  const size = { w: 1254, h: 1254 };
  for (const rows of [3, 6, 11, 16]) {
    for (const title of [true, false]) {
      const p = compose.pricingLayout(rows, size, title);
      const t = p.table, a = p.safe;
      assert.equal(t.h, p.rowH * (rows + 1));
      assert.ok(t.y >= a.y && t.y + t.h <= a.y + a.h && t.x >= a.x && t.x + t.w <= a.x + a.w, rows + ' rows');
      if (title) assert.ok(p.title.y + p.title.h <= t.y, 'title above table');
    }
  }
});

test('live tab rule: a listing is live while it has an unexpired production post', () => {
  const now = Date.UTC(2026, 9, 22);
  const l = listing.newListing({ hours_expiration: 72 });
  assert.equal(listing.isLive(l, now), false);
  l.posted.push({ id_listing: 1, production: false, expires: listing.expiresAt(l, now) });
  assert.equal(listing.isLive(l, now), false, 'sandbox posts stay in Listings');
  l.posted.push({ id_listing: 2, production: true, expires: listing.expiresAt(l, now) });
  assert.equal(listing.isLive(l, now), true);
  assert.equal(listing.expiresAt(l, now) - now, 72 * 3600000);
  assert.equal(listing.isLive(l, now + 73 * 3600000), false, 'expired live posts move back');
  assert.equal(listing.isLive({ posted: [{ production: true }] }, now), true, 'posts from before expiry tracking count as live');
});

test('backfill: a UEX listing becomes a live local listing with the same defaults as one made in the app', () => {
  const now = Math.floor(Date.now() / 1000);
  const row = { id: '7001', slug: 'ndb-30-q500-Xy12AbCdEf', title: 'NDB-30 - Q500-599 price - band prices in description', description: 'Old text', id_category: '14', id_item: 47,
    operation: 'sell', type: 'item', unit: 'unit', currency: 'UEC', price: '350000', hours_expiration: 720, durability: '', date_added: now - 3600, date_expiration: now + 3600, photos: '["https://uexcorp.space/img/a.jpg","http://x/b.jpg"]' };
  const l = listing.fromRemote(row);
  assert.equal(listing.isLive(l), true);
  assert.equal(l.posted[0].id_listing, 7001);
  assert.equal(l.posted[0].url, 'https://uexcorp.space/marketplace/item/info/ndb-30-q500-Xy12AbCdEf/');
  assert.equal(l.price, 350000); assert.equal(l.id_category, 14); assert.equal(l.durability, null);
  // preset table attached for the pricing image, but title/description stay exactly as posted
  assert.equal(l.tableKey, 'ndb30');
  // suffix stripped on import and appended once again; description generated from the preset table
  assert.equal(l.title, 'NDB-30'); assert.equal(l.label, 'NDB-30');
  assert.equal(l.titleQuality, true); assert.equal(l.autoDescription, true);
  assert.equal(listing.buildTitle(l), 'NDB-30 - Q5xx price - band prices in description', 'posted exact range becomes a tier');
  assert.match(listing.buildDescription(l, { storeFooter: '' }), /^Price by quality tier \(listed price is for quality 5xx\):\n\n5xx: 350,000 aUEC\n6xx: /); // 0-499 is off by default (Amr 2026-12-10)
  assert.equal(l.descriptionManual, 'Old text', 'posted text kept for listings without a table');
  assert.ok(listing.buildDescription(l).endsWith('\n\n' + listing.STORE_FOOTER), 'plus the store footer');
  assert.deepEqual(listing.remotePhotos(row), ['https://uexcorp.space/img/a.jpg']);
  assert.deepEqual(listing.remotePhotos({ photos: ['https://a/1.png'] }), ['https://a/1.png']);
  assert.deepEqual(listing.remotePhotos({ photos: null }), []);
});

test('backfill merge: known UEX ids refresh in place, unknown ones are created', () => {
  const now = Math.floor(Date.now() / 1000);
  const mine = listing.newListing({ label: 'mine' });
  mine.posted = [{ id_listing: 5, production: true, expires: 1 }];
  const res = listing.mergeRemote([mine], [{ id: 5, slug: 's-AAA', date_expiration: now + 100 }, { id: 6, title: 'new one' }]);
  assert.equal(res.updated, 1); assert.equal(res.created.length, 1);
  assert.equal(mine.posted[0].expires, (now + 100) * 1000);
  assert.match(mine.posted[0].url, /\/s-AAA\/$/);
  assert.equal(res.created[0].posted[0].id_listing, 6);
});

test('backfill merge: a price changed on UEX replaces the local one (huge prices included)', () => {
  const mine = listing.newListing({ label: 'mine', price: 850000 });
  mine.posted = [{ id_listing: 5, production: true, price: 850000 }, { id_listing: 2, production: true, price: 700000 }];
  mine.valuation = { uexPrice: 850000, multiplier: 1 };
  const res = listing.mergeRemote([mine], [{ id: 5, title: 't', description: 'd', price: '99999999999' }]);
  assert.equal(mine.price, 99999999999); assert.equal(mine.posted[0].price, 99999999999);
  assert.equal(mine.valuation.uexPrice, 99999999999); assert.deepEqual(res.repriced, [mine]);
  // an older post of the same listing refreshes its own entry only
  const r2 = listing.mergeRemote([mine], [{ id: 2, price: 1 }]);
  assert.equal(mine.posted[1].price, 1); assert.equal(mine.price, 99999999999); assert.equal(r2.repriced.length, 0);
  // no price in the row: nothing changes
  listing.mergeRemote([mine], [{ id: 5 }]);
  assert.equal(mine.price, 99999999999);
});

test('ids from the create call (strings) match ids from listing search (numbers); duplicates are merged', () => {
  const now = Math.floor(Date.now() / 1000);
  const mine = listing.normalize(listing.newListing({ label: 'Defiance Tactical Set' }));
  mine.posted = [{ id_listing: '180257', production: true }];
  listing.normalize(mine);
  assert.equal(mine.posted[0].id_listing, 180257);
  const res = listing.mergeRemote([mine], [{ id: 180257, date_expiration: now + 100 }]);
  assert.equal(res.created.length, 0); assert.equal(res.updated, 1);
  // a duplicate left by an earlier sync is folded into the listing that posted it
  const strMine = listing.newListing({ label: 'mine' }); strMine.posted = [{ id_listing: '5', production: true }];
  const dup = listing.fromRemote({ id: 5, title: 'dup', date_expiration: now + 50 });
  const other = listing.fromRemote({ id: 6, title: 'other' });
  const all = [strMine, dup, other];
  const removed = listing.dedupePosts(all);
  assert.deepEqual(removed, [dup]); assert.deepEqual(all, [strMine, other]);
  assert.equal(strMine.posted[0].expires, (now + 50) * 1000);
});

test('market tables: quality read from listing text, tier averages map to the UEX bands', () => {
  assert.equal(pricing.parseQuality('Crafted Novian Crossbow 860Q 14.5% dmg'), 860);
  assert.equal(pricing.parseQuality('Novian Crossbow 760quality [11.13% impact]'), 760);
  assert.equal(pricing.parseQuality('NDB-30 - Q500-599 price - multipliers'), 550);
  assert.equal(pricing.parseQuality('Q 963 rifle'), 963);
  assert.equal(pricing.parseQuality('Novian Crossbow'), null);
  assert.equal(pricing.parseQuality('Q5000 nonsense'), null);
  const obs = pricing.averagesToObs([
    { id_item: 7, quality_tier: 2, operation: 'sell', currency: 'UEC', price_avg: '100', price_avg_month: '120' },
    { id_item: 7, quality_tier: 7, operation: 'sell', currency: 'UEC', price_avg: '900' },
    { id_item: 7, quality_tier: 0, operation: 'sell', currency: 'UEC', price_avg: '50' },   // no quality stated
    { id_item: 7, quality_tier: 3, operation: 'buy', currency: 'UEC', price_avg: '50' },    // buy orders ignored
    { id_item: 7, quality_tier: 3, operation: 'sell', currency: 'WIF', price_avg: '50' },   // other currency ignored
  ]);
  assert.deepEqual(obs, [{ item: '7', quality: 550, price: 120 }, { item: '7', quality: 975, price: 900 }]);
});

test('market tables: listed band pinned at x1, never decreasing, data where dense, reference curve where empty', () => {
  const prior = pricing.priorCurve(Object.values(presets.tables), pricing.STD_BANDS);
  assert.equal(prior[1], 1);
  // no data at all -> the reference curve
  const empty = pricing.marketTable([], [], { prior });
  assert.deepEqual(empty.table.bands.map((b) => b.mult), prior.map(pricing.tidyMultiplier));
  assert.equal(empty.marketBands, 0); assert.equal(empty.table.thin, true);
  // dense, noisy data: low band priced ABOVE the listed band, a dip at 800 -> still pinned and monotone
  const obs = [];
  const add = (item, q, price, k) => { for (let i = 0; i < k; i++) obs.push({ item, quality: q, price }); };
  for (const it of ['a', 'b', 'c']) { add(it, 550, 100, 2); add(it, 300, 130, 2); add(it, 650, 200, 2); add(it, 750, 400, 2); add(it, 850, 350, 2); add(it, 925, 900, 2); add(it, 975, 2000, 2); }
  const r = pricing.marketTable(obs, [], { prior });
  const m = r.table.bands.map((b) => b.mult);
  assert.equal(m[1], 1);
  for (let i = 1; i < m.length; i++) assert.ok(m[i] >= m[i - 1], 'monotone at ' + i);
  assert.ok(m[0] <= 1, 'below the listed band never above x1');
  assert.equal(r.marketBands, 6); assert.equal(r.table.thin, false);
  assert.ok(m[6] > 12, 'dense data outweighs the reference curve (x20 market vs x11.2 curve)');
  // a single data point is only a nudge toward the market value
  const one = pricing.marketTable([{ item: 'z', quality: 550, price: 100 }, { item: 'z', quality: 975, price: 10000 }], [], { prior });
  assert.equal(one.report[6].source, 'blended');
  assert.ok(one.table.bands[6].mult > prior[6] && one.table.bands[6].mult < 100);
});

test('isotonic regression is the closest non-decreasing fit', () => {
  assert.deepEqual(pricing.isotonic([1, 3, 2, 4], [1, 1, 1, 1]), [1, 2.5, 2.5, 4]);
  assert.deepEqual(pricing.isotonic([0, 5, 1], [1, 1, 3]), [0, 2, 2]);
});

test('compose: without the border the content uses nearly the whole canvas', () => {
  const size = { w: 1000, h: 1000 };
  const withB = compose.layout(compose.newComposition({ items: [compose.newItem()] }), size);
  const noB = compose.layout(compose.newComposition({ border: false, items: [compose.newItem()] }), size);
  assert.ok(noB.safe.w > withB.safe.w && noB.safe.h > withB.safe.h);
  assert.equal(compose.safeFor({ border: false }), compose.SAFE_NO_BORDER);
  assert.equal(compose.safeFor({}), compose.SAFE);
});

test('store footer: appended once to every description, generated or manual; configurable; never the only content', () => {
  const F = listing.STORE_FOOTER;
  assert.match(F, /uexcorp\.space\/marketplace\/@osiris_x/);
  const gen = listing.newListing({ tableKey: 'crossbow', id_category: 1, price: 1 });
  assert.ok(listing.buildDescription(gen).endsWith('\n\n' + F));
  const manual = listing.newListing({ autoDescription: false, descriptionManual: 'Posted text.\n', id_category: 1 });
  assert.equal(listing.buildDescription(manual), 'Posted text.\n\n' + F);
  const already = listing.newListing({ autoDescription: false, descriptionManual: 'Hi.\n\n' + F, id_category: 1 });
  assert.equal(listing.buildDescription(already), 'Hi.\n\n' + F, 'not duplicated');
  assert.equal(listing.buildDescription(manual, { storeFooter: '' }), 'Posted text.\n', 'empty setting turns it off');
  assert.ok(listing.buildDescription(manual, { storeFooter: 'My shop' }).endsWith('\n\nMy shop'));
  assert.equal(listing.buildPayload(manual, {}).description, 'Posted text.\n\n' + F);
  // a footer alone is a valid description (it is what the user sees), with a warning that there is no pricing text
  const empty = listing.newListing({ autoDescription: false, descriptionManual: '', id_category: 1 });
  const v = listing.validate(empty);
  assert.equal(v.errors.length, 0, v.errors.join(' '));
  assert.ok(v.warnings.some((w) => /only the store footer: this listing has no multiplier table/.test(w)));
  // with the footer turned off, an empty description is still an error
  assert.ok(listing.validate(empty, { storeFooter: '' }).errors.some((e) => /Description is required/.test(e)));
});

test('repost: UEX rejects the new post as a duplicate of the old listing -> delete first, then post', async () => {
  const calls = [];
  let deleted = false;
  const fetch = async (url, init) => {
    calls.push(init.method + ' ' + url.replace(/^.*\/2\.0/, ''));
    if (init.method === 'DELETE') { deleted = true; return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok' }) }; }
    if (!deleted) return { ok: false, status: 409, text: async () => JSON.stringify({ status: 'listing_already_added', http_code: 409, data: { id: 180257, url: 'u' } }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: { id_listing: '180400' } }) };
  };
  const c = new UexClient({ token: 't', secret: 's', fetch, limiter: { wait: async () => {} } });
  const r = await c.repost(180257, { is_production: 1 });
  assert.equal(r.order, 'delete-first'); assert.equal(r.created.id_listing, '180400');
  assert.deepEqual(calls.map((x) => x.split('?')[0]), ['POST /marketplace_advertise', 'DELETE /marketplace_listings', 'POST /marketplace_advertise']);
});

test('repost: a duplicate of a DIFFERENT listing is not deleted; a failed post after deleting is reported plainly', async () => {
  const dupOther = async (url, init) => ({ ok: false, status: 409, text: async () => JSON.stringify({ status: 'listing_already_added', data: { id: 999 } }) });
  const c1 = new UexClient({ token: 't', secret: 's', fetch: dupOther, limiter: { wait: async () => {} } });
  await assert.rejects(c1.repost(180257, { is_production: 1 }), (e) => e.code === 'listing_already_added' && /UEX listing #999/.test(e.message));
  let n = 0;
  const failAfter = async (url, init) => {
    if (init.method === 'DELETE') return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok' }) };
    n++;
    return n === 1 ? { ok: false, status: 409, text: async () => JSON.stringify({ status: 'listing_already_added', data: { id: 5 } }) }
      : { ok: false, status: 400, text: async () => JSON.stringify({ status: 'image_data_exceeds_limit' }) };
  };
  const c2 = new UexClient({ token: 't', secret: 's', fetch: failAfter, limiter: { wait: async () => {} } });
  await assert.rejects(c2.repost(5, { is_production: 1 }), (e) => e.code === 'old_deleted_post_failed' && /#5 was deleted/.test(e.message));
});

test('quality suffix: never appended twice; earlier imports are switched to the defaults once', () => {
  const l = listing.newListing({ tableKey: 'ndb30', title: 'Helmet - Q500-599 price - band prices in description' });
  assert.equal(listing.buildTitle(l), 'Helmet - Q5xx price - band prices in description', 'old exact ranges become tiers');
  assert.equal(listing.stripQualitySuffix('Bow - Q980+ price - multipliers in description'), 'Bow');
  // an import from before: both flags off, suffix inside the title
  const old = { label: 'Big Bite - Q500-599 price - band prices in description', title: 'Big Bite - Q500-599 price - band prices in description',
    titleQuality: false, autoDescription: false, posted: [{ id_listing: 1, production: true, imported: true }] };
  listing.normalize(old);
  assert.equal(old.titleQuality, true); assert.equal(old.autoDescription, true); assert.equal(old.title, 'Big Bite');
  // the user turns them off again: a later load leaves that choice alone
  old.titleQuality = false; listing.normalize(old);
  assert.equal(old.titleQuality, false);
  // listings made in the app are not touched
  const mine = listing.newListing({ titleQuality: false }); listing.normalize(mine);
  assert.equal(mine.titleQuality, false);
});

test('quality suffix stays whole within 140 characters: the item text is shortened at a word boundary', () => {
  const long = 'Tailwind Complete Set - 8 Craftable Helmets Dominion Helmet Suit Made to Order a la carte available and more words here';
  const t = listing.buildTitle(listing.newListing({ tableKey: 'ndb30', title: long }));
  assert.ok(t.length <= 140, t.length);
  assert.ok(t.endsWith(' - Q5xx price - band prices in description'), t);
  assert.ok(long.startsWith(t.replace(/ - Q5xx price - band prices in description$/, '')), 'cut at a word boundary');
});

test('client: lookups retry transient UEX/Cloudflare failures; writes never retry', async () => {
  let n = 0;
  const flaky = async (url, init) => {
    n++;
    if (n < 3) return { ok: false, status: 522, text: async () => JSON.stringify({ title: 'Error 522: Connection timed out', status: 522, cloudflare_error: true }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: [{ id: 1 }] }) };
  };
  const slept = [];
  const c = new UexClient({ fetch: flaky, limiter: { wait: async () => {} }, sleep: async (ms) => { slept.push(ms); } });
  assert.deepEqual(await c.listings({ id_item: 1 }), [{ id: 1 }]);
  assert.equal(n, 3); assert.deepEqual(slept, [1500, 4000]);
  // gives up after the retries, with a short readable message
  n = -10;
  await assert.rejects(c.listings({ id_item: 1 }), (e) => e.http === 522 && /server is not responding \(Error 522/.test(e.message));
  // POST is never retried
  let posts = 0;
  const failPost = async () => { posts++; return { ok: false, status: 522, text: async () => '{}' }; };
  const w = new UexClient({ token: 't', fetch: failPost, limiter: { wait: async () => {} }, sleep: async () => {} });
  await assert.rejects(w.advertise({ is_production: 1 }));
  assert.equal(posts, 1);
});

// ---------------------------------------------------------------- crafting stat bonuses
const crafting = require('../src/core/crafting');
// trimmed sc-craft.tools blueprint (NDB-30 Repeater, LIVE-4.10.2): two slots scale Impact Force
const NDB_BP = { id: 3518, name: 'NDB-30 Repeater', version: 'LIVE-4.10.2-12881860', ingredients: [
  { slot: 'REINFORCED FRAME', quality_effects: [{ stat: 'Integrity', quality_min: 0, quality_max: 1000, modifier_at_min: 0.9, modifier_at_max: 1.1, type: 'multiplicative' }] },
  { slot: 'ELECTRONICS', quality_effects: [{ stat: 'Impact Force', quality_min: 0, quality_max: 1000, modifier_at_min: 0.95, modifier_at_max: 1.05, type: 'multiplicative' }] },
  { slot: 'RADIATOR', quality_effects: [{ stat: 'Impact Force', quality_min: 0, quality_max: 1000, modifier_at_min: 0.95, modifier_at_max: 1.05, type: 'multiplicative' }] },
  { slot: 'CASING' }] };

test('crafting: bonus ranges per band from blueprint quality effects', () => {
  const c = crafting.fromBlueprint(NDB_BP);
  assert.equal(c.name, 'NDB-30 Repeater'); assert.equal(c.effects.length, 3);
  assert.deepEqual(crafting.stats(c), ['Integrity', 'Impact Force']);
  assert.ok(Math.abs(crafting.bonusAt(c, 'Integrity', 1000) - 0.1) < 1e-9);
  assert.ok(Math.abs(crafting.bonusAt(c, 'Impact Force', 1000) - (0.05 + 0.05)) < 1e-9, 'slot deltas add, as in game');
  assert.ok(Math.abs(crafting.bonusAt(c, 'Integrity', 1500) - 0.1) < 1e-9, 'clamped above quality_max');
  assert.equal(crafting.bandText(c, { min: 500, max: 599 }), 'Integrity 0 to +2%, Impact Force 0 to +2% (Electronics 0 to +1%, Radiator 0 to +1%)');
  assert.equal(crafting.bandText(c, { min: 0, max: 499 }), 'Integrity -10 to 0%, Impact Force -10 to 0% (Electronics -5 to 0%, Radiator -5 to 0%)');
  assert.equal(crafting.bandText(c, { min: 950, max: 1000 }), 'Integrity +9 to +10%, Impact Force +9 to +10% (Electronics +4.5 to +5%, Radiator +4.5 to +5%)');
  assert.equal(crafting.bandText(c, { min: 1000, max: 1000 }), 'Integrity +10%, Impact Force +10% (Electronics +5%, Radiator +5%)');
  assert.equal(crafting.bandText(null, { min: 0, max: 1000 }), '');
  // armour temperature effects start at Q500: unchanged stats are left off a band's line
  const armour = { effects: [{ stat: 'Damage Mitigation', qmin: 0, qmax: 1000, atMin: 0.85, atMax: 1.15, type: 'multiplicative' },
    { stat: 'Max Temp', qmin: 500, qmax: 1000, atMin: 1, atMax: 1.2, type: 'multiplicative' }] };
  assert.equal(crafting.bandText(armour, { min: 0, max: 499 }), 'Damage Mitigation -15 to 0%');
  assert.equal(crafting.bandText(armour, { min: 500, max: 599 }), 'Damage Mitigation 0 to +3%, Max Temp 0 to +4%');
  assert.equal(crafting.fmtPct(-0.0004), '0');
});

// trimmed sc-craft.tools JS-300 (#3243, LIVE-4.10.2; matches SCMDB): Power Pips is additive and a step function in `ranges`
const PIPS_BP = { id: 9, name: 'Test Powerplant', ingredients: [
  { slot: 'SHELL', options: [{ name: 'Stileron', quantity_scu: 15, unit: 'scu' }], quality_effects: [
    { stat: 'Integrity', quality_min: 0, quality_max: 1000, modifier_at_min: 0.8, modifier_at_max: 1.2, type: 'multiplicative',
      ranges: [{ quality_min: 0, quality_max: 500, modifier_at_min: 0.8, modifier_at_max: 1 }, { quality_min: 501, quality_max: 1000, modifier_at_min: 1, modifier_at_max: 1.2 }] }] },
  { slot: 'VOLTAGE REGULATOR', options: [{ name: 'Beryl', quantity_scu: 6, unit: 'scu' }], quality_effects: [
    { stat: 'Power Pips', quality_min: 0, quality_max: 1000, modifier_at_min: -2, modifier_at_max: 2, type: 'additive', ranges: [
      { quality_min: 0, quality_max: 249, modifier_at_min: -2, modifier_at_max: -2 }, { quality_min: 250, quality_max: 499, modifier_at_min: -1, modifier_at_max: -1 },
      { quality_min: 500, quality_max: 699, modifier_at_min: 0, modifier_at_max: 0 }, { quality_min: 700, quality_max: 899, modifier_at_min: 1, modifier_at_max: 1 },
      { quality_min: 900, quality_max: 1000, modifier_at_min: 2, modifier_at_max: 2 }] }] },
  { slot: 'STATOR CORES', options: [{ name: 'Savrilium', quantity_scu: 10.5, unit: 'scu' }], quality_effects: [
    { stat: 'Power Pips', quality_min: 0, quality_max: 1000, modifier_at_min: -1, modifier_at_max: 1, type: 'additive', ranges: [
      { quality_min: 0, quality_max: 399, modifier_at_min: -1, modifier_at_max: -1 }, { quality_min: 400, quality_max: 899, modifier_at_min: 0, modifier_at_max: 0 },
      { quality_min: 900, quality_max: 1000, modifier_at_min: 1, modifier_at_max: 1 }] }] }] };

test('crafting: power pips are whole pips added across slots, from the step ranges', () => {
  const c = crafting.fromBlueprint(PIPS_BP);
  assert.equal(c.effects[1].ranges.length, 5, 'ranges kept on the snapshot');
  assert.equal(crafting.bonusAt(c, 'Power Pips', 600), 0);
  assert.equal(crafting.bonusAt(c, 'Power Pips', 750), 1);
  assert.equal(crafting.bonusAt(c, 'Power Pips', 950), 3, 'slots add');
  assert.equal(crafting.bonusAt(c, 'Power Pips', 100), -3);
  assert.ok(Math.abs(crafting.bonusAt(c, 'Integrity', 250) - (0.9 - 1)) < 1e-9, 'piecewise multiplicative range');
  assert.equal(crafting.bandText(c, { min: 500, max: 599 }), 'Integrity 0 to +3.9%');
  assert.equal(crafting.bandText(c, { min: 600, max: 699 }), 'Integrity +4 to +7.9%');
  assert.equal(crafting.bandText(c, { min: 700, max: 799 }), 'Integrity +8 to +11.9%, Power Pips +1 pip (Voltage Regulator +1)');
  assert.equal(crafting.bandText(c, { min: 800, max: 899 }), 'Integrity +12 to +16%, Power Pips +1 pip (Voltage Regulator +1)');
  assert.equal(crafting.bandText(c, { min: 900, max: 949 }), 'Integrity +16 to +18%, Power Pips +3 pips (Voltage Regulator +2, Stator Cores +1)');
  assert.equal(crafting.bandText(c, { min: 950, max: 1000 }), 'Integrity +18 to +20%, Power Pips +3 pips (Voltage Regulator +2, Stator Cores +1)');
  assert.equal(crafting.bandText(c, { min: 850, max: 949 }), 'Integrity +14 to +18%, Power Pips +1 to +3 pips (Voltage Regulator +1 to +2, Stator Cores 0 to +1)');
  assert.equal(crafting.bandText(c, { min: 0, max: 249 }), 'Integrity -20 to -10%, Power Pips -3 pips (Voltage Regulator -2, Stator Cores -1)');
  // SCMDB per slot at Q1000: regulator +2, stator +1, integrity x1.2
  assert.equal(crafting.effectAt(c.effects[1], 1000), 2);
  assert.equal(crafting.effectAt(c.effects[2], 1000), 1);
  assert.ok(Math.abs(crafting.effectAt(c.effects[0], 1000) - 1.2) < 1e-9);
  assert.equal(crafting.changeText('Power Pips', -1, -1), '-1 pip');
});

test('valuation: a pip counts as 10 bonus points, not 100', () => {
  const V = require('../src/core/valuation');
  const c = crafting.fromBlueprint(PIPS_BP);
  const w = { Integrity: 0, 'Power Pips': 1 };
  assert.equal(V.bonusValue(c, 950, w, null), 30);
  const ws = V.weightedSlots(c, { weights: { Integrity: 1, 'Power Pips': 1 } }, null);
  // spans: Integrity 40 points, regulator 4 pips = 40, stator 2 pips = 20
  assert.deepEqual(ws.map((s) => Math.round(s.weight * 100)), [40, 40, 20]);
});

test('crafting: listing description puts the bonuses on each band line', () => {
  const l = listing.newListing({ table: presets.tables.ndb30 });
  const plain = listing.buildDescription(l, { storeFooter: '' });
  assert.doesNotMatch(plain, /Integrity|Stats:/, 'nothing without a blueprint');
  l.craft = crafting.fromBlueprint(NDB_BP);
  const d = listing.buildDescription(l, { storeFooter: '' });
  // each band is its own block: price line, one "- stat" line per stat, blank line (Amr, 2026-11-30: readability)
  assert.match(d, /\n\n5xx: x1\n- Impact Force: 0 to \+2% \(Electronics 0 to \+1%, Radiator 0 to \+1%\)\n\n6xx: /);
  assert.match(d, /\n\nStats: change from base across the band/);
  assert.match(d, /\nSecondary bonuses \(Integrity\) are guaranteed to be 500\+ quality, free of charge\. Upgrades, as % of the item price: 6xx \+5%, 7xx \+10%, 8xx \+20%, 90x-94x \+50%, 95x\+ \+100%\./);
  assert.equal(d.split('\n').filter((x) => /^(\d|Below)/.test(x)).length, plain.split('\n').filter((x) => /^(\d|Below)/.test(x)).length, 'same band lines');
  l.craft = { id: 1, name: 'x', effects: [] };
  assert.equal(listing.buildDescription(l, { storeFooter: '' }), plain, 'a blueprint without effects adds nothing');
  assert.equal(listing.normalize({ images: [] }).craft, null);
});

test('startAt: a table can start at 600-699 when 5xx sells in in-game stores', () => {
  const t = pricing.startAt(presets.tables.ndb30, 600);
  assert.deepEqual(t.bands.map((b) => pricing.bandLabel(b)), ['600-699', '700-799', '800-899', '900-949', '950-1000']);
  assert.equal(t.refBand, 0); assert.equal(t.bands[0].mult, 1);
  assert.equal(t.bands[1].mult, 1.8, '10.3 / 5.7, tidied');
  assert.equal(t.bands[4].negotiable, true, 'negotiable bands stay negotiable');
  assert.equal(t.name, 'NDB-30 Repeater (UEX tiers) (from 600-699)');
  assert.equal(pricing.startAt(t, 600).name, t.name, 'no stacked "(from …)"');
  assert.equal(presets.tables.ndb30.bands.length, 7, 'original untouched');
  assert.equal(pricing.startAt(presets.tables.ndb30, 960), null, 'negotiable band cannot be listed');
  assert.equal(pricing.startAt(presets.tables.ndb30, 2000), null);
  const l = listing.newListing({ title: 'NDB-30', table: t });
  assert.match(listing.buildTitle(l), / - Q6xx price - band prices in description$/);
  assert.match(listing.buildDescription(l, { storeFooter: '' }), /^Listed price is for quality 6xx\. .*\n\n6xx: x1\n7xx: x1\.8\n/);
});

test('live signatures: posts remember what went live, so bulk replace can find changed listings', () => {
  const o = { storeFooter: '' };
  const l = listing.newListing({ title: 'NDB-30', table: presets.tables.ndb30, price: 350000 });
  const p = listing.postEntry(l, { id_listing: '123', url: 'u' }, Object.assign({ production: true }, o));
  assert.equal(p.id_listing, 123); assert.equal(p.production, true); assert.equal(p.price, 350000); assert.ok(p.expires > Date.now());
  assert.equal(listing.liveState(l, p, o), 'same');
  l.craft = crafting.fromBlueprint(NDB_BP);
  assert.equal(listing.liveState(l, p, o), 'changed', 'description changed');
  l.craft = null; l.price = 360000;
  assert.equal(listing.liveState(l, p, o), 'changed', 'price changed');
  assert.equal(listing.liveState(l, { id_listing: 1 }, o), 'unknown', 'entry from before signatures');
  // text read back from UEX: entities and whitespace differences do not count as changes
  assert.equal(listing.postSig("Bob's  Q500-599", 'a &amp; b\r\nc', '350000'), listing.postSig('Bob&#039;s Q500-599', 'a & b\nc', 350000));
  assert.notEqual(listing.postSig('t', 'd', 1), listing.postSig('t', 'd', 2));
  // Sync from UEX fills in the signature of what is live, for posts made from the app before signatures existed
  l.price = 350000;
  const old = { id_listing: 7001, production: true, price: 350000 };
  l.posted = [old];
  listing.mergeRemote([l], [{ id: 7001, title: listing.buildTitle(l), description: listing.buildDescription(l, o), price: 350000 }]);
  assert.equal(listing.liveState(l, old, o), 'same');
  listing.mergeRemote([l], [{ id: 7001, title: listing.buildTitle(l), description: 'Old text', price: 350000 }]);
  assert.equal(listing.liveState(l, old, o), 'changed');
  assert.ok(listing.fromRemote({ id: 9, title: 'X', description: 'Y', price: 5 }).posted[0].sig, 'imported posts carry one too');
});

test('relist / startAtPrice: moving the listed band keeps every band price', () => {
  const step = 10000, base = 810000;
  const prices = (t, b) => pricing.computeRows(t, b, step).map((r) => r.price);
  const before = prices(presets.tables.ndb30, base);
  const t = JSON.parse(JSON.stringify(presets.tables.ndb30));
  const nb = pricing.relist(t, 2, base, step);
  assert.equal(nb, before[2], 'list price becomes the 600-699 price');
  assert.equal(t.refBand, 2); assert.equal(t.bands[2].mult, 1);
  assert.deepEqual(prices(t, nb), before, 'no band moves, rounding included');
  const ratios = JSON.parse(JSON.stringify(presets.tables.ndb30));
  assert.equal(pricing.relist(ratios, 2, 0, step), 0, 'without a price only ratios are rescaled');
  assert.equal(ratios.bands[3].mult, Math.round(10.3 / 5.7 * 10000) / 10000);
  const s = pricing.startAtPrice(presets.tables.ndb30, 600, base, step);
  assert.equal(s.base, before[2]);
  assert.deepEqual(s.table.bands.map((b) => b.min), [600, 700, 800, 900, 950]);
  assert.equal(s.table.refBand, 0);
  assert.deepEqual(prices(s.table, s.base), before.slice(2), 'remaining bands keep their prices');
  assert.equal(s.table.name, 'NDB-30 Repeater (UEX tiers) (from 600-699)');
  assert.equal(pricing.startAtPrice(presets.tables.ndb30, 600, 0, step), null);
  assert.equal(pricing.startAtPrice(presets.tables.ndb30, 960, base, step), null);
});

test('compare link: ship component listings get a Battlestations link with every band and the listed band as base', () => {
  const catalog = {
    items: [{ id: 1750, name: 'FR-76 Shield', id_category: 9 }, { id: 47, name: 'NDB-30 Repeater', id_category: 3 }, { id: 1774, name: 'JS-300', id_category: 20 }],
    categories: [{ id: 9, name: 'Shield Generators', section: 'Systems' }, { id: 3, name: 'Guns', section: 'Vehicle Weapons' }, { id: 20, name: 'Power Plants' }],
  };
  const l = listing.newListing({ id_item: 1750, price: 1600000, tableKey: 'fr76', table: JSON.parse(JSON.stringify(presets.tables.fr76)) });
  assert.equal(listing.fillCompareItem(l, catalog), true);
  assert.equal(l.compareItem, 'FR-76'); // UEX's "Shield" suffix dropped: the game calls it FR-76
  assert.equal(listing.compareUrl(l), listing.COMPARE_URL + '?item=FR-76&q=500,600,700,800,900,950&base=500');
  assert.match(listing.buildDescription(l), /Compare this part's stats at every quality band[^\n]*\?item=FR-76&/);
  // decided once: a hand edit (or clearing it) sticks until a new item is picked
  l.compareItem = '';
  assert.equal(listing.fillCompareItem(l, catalog), false);
  assert.equal(listing.compareUrl(l), '');
  assert.doesNotMatch(listing.buildDescription(l), /battlestations/);
  l.id_item = 1774;
  assert.equal(listing.fillCompareItem(l, catalog, true), true);
  assert.equal(l.compareItem, 'JS-300');
  // weapons are not in the component browser
  const w = listing.newListing({ id_item: 47, tableKey: 'ndb30', table: presets.tables.ndb30 });
  listing.fillCompareItem(w, catalog);
  assert.equal(w.compareItem, '');
  // an item the catalog does not know stays undecided, so a later sync can fill it
  const u = listing.newListing({ id_item: 99 });
  assert.equal(listing.fillCompareItem(u, catalog), false);
  assert.equal(u.compareItem, undefined);
  // start at 600: base follows the listed band; pip tables and hand-written descriptions get no link
  const s = listing.newListing({ compareItem: 'FR-76', table: pricing.startAt(presets.tables.fr76, 600) });
  assert.match(listing.compareUrl(s), /&q=600,700,800,900,950&base=600$/);
  assert.equal(listing.compareUrl(listing.newListing({ compareItem: 'X', table: presets.tables.quadracell_mt })), '');
  const m = listing.newListing({ compareItem: 'FR-76', table: presets.tables.fr76, autoDescription: false, descriptionManual: 'hand' });
  assert.doesNotMatch(listing.buildDescription(m), /battlestations/);
});

// ---------------------------------------------------------------- weighted pricing of crafted items
const valuation = require('../src/core/valuation');

test('valuation: mineral odds follow the Data.p4k quality rolls', () => {
  assert.ok(Object.keys(valuation.MINERALS).length > 30);
  assert.equal(valuation.mineralName('Raw Quantainium'), 'Quantainium');
  assert.equal(valuation.mineralName('iron ore'), 'Iron');
  assert.equal(valuation.mineral('Unobtainium'), null);
  assert.equal(valuation.pAtLeast('Iron', 400), 1, 'ship ore never rolls below 501');
  const iron = valuation.pAtLeast('Iron', 900), quant = valuation.pAtLeast('Quantainium', 900);
  assert.ok(iron > 0 && iron < 0.02 && quant > iron * 3, 'legendary ore reaches Q900 far more often than common ore');
  assert.ok(valuation.pAtLeast('Iron', 700) > valuation.pAtLeast('Iron', 800));
  assert.ok(Math.abs(valuation.phi(0) - 0.5) < 1e-7 && Math.abs(valuation.phi(1.96) - 0.975) < 1e-3);
});

test('valuation: blueprint slots, stat weights and the weighting rule', () => {
  const c = crafting.fromBlueprint(NDB_BP);
  assert.deepEqual(c.slots.map((s) => s.name), ['REINFORCED FRAME', 'ELECTRONICS', 'RADIATOR'], 'slots without effects are dropped');
  assert.deepEqual(c.effects.map((e) => e.slot), [0, 1, 2]);
  assert.equal(crafting.materialOf({ slot: 'FRAME', name: 'Iron' }), 'Iron');
  assert.equal(crafting.materialOf({ slot: 'FRAME', options: ['Copper', 'Tin'] }), 'Copper');
  // a real sc-craft.tools ingredient (NDB-30, LIVE-4.10.2-13165946)
  const real = { slot: 'REINFORCED FRAME', slot_loc_key: 'crafting_ui_slotname_reinforcedframe', options: [{ guid: '07570c9f-fdf6-4bca-a56b-c42809ec0e01', name: 'Titanium', quantity_scu: 1.16, min_quality: 1, unit: 'scu', loc_key: 'items_commodities_titanium' }],
    quality_effects: [{ stat: 'Integrity', quality_min: 0, quality_max: 1000, modifier_at_min: 0.9, modifier_at_max: 1.1, type: 'multiplicative' }], name: 'Titanium', quantity_scu: 1.16 };
  assert.equal(crafting.materialOf(real), 'Titanium');
  assert.deepEqual(crafting.quantityOf(real), { quantity: 1.16, unit: 'scu' });
  assert.deepEqual(crafting.fromBlueprint({ ingredients: [real] }).slots, [{ name: 'REINFORCED FRAME', material: 'Titanium', quantity: 1.16, unit: 'scu' }]);
  assert.deepEqual(crafting.quantityOf({ options: [{ name: 'Feynmaline', quantity_scu: 58, unit: 'unit' }] }), { quantity: 58, unit: 'unit' });
  assert.equal(crafting.materialOf({ slot: 'FRAME' }), '');
  assert.equal(valuation.statWeight('Integrity'), 0.25);
  assert.equal(valuation.statWeight('Impact Force'), 1);
  assert.equal(valuation.statWeight('Integrity', null, { Integrity: 0.5 }), 0.5, 'user default beats the built-in rule');
  assert.equal(valuation.statWeight('Integrity', { Integrity: 0 }, { Integrity: 0.5 }), 0, 'listing beats the user default');
  const ws = valuation.weightedSlots(c, null, null);
  // frame moves Integrity by 0.2 at weight 0.25 (0.05); each Impact Force slot moves it by 0.1 at weight 1
  assert.deepEqual(ws.map((s) => Math.round(s.weight * 100)), [20, 40, 40]);
  assert.equal(Math.round(ws.reduce((a, s) => a + s.weight, 0) * 1e9) / 1e9, 1);
  assert.equal(valuation.weightedQuality(ws, { 'REINFORCED FRAME': 500, ELECTRONICS: 900, RADIATOR: 900 }), 820);
  assert.equal(valuation.ruleText(ws), "Your quality band is the weighted average of your materials' qualities: Reinforced Frame 20% (Integrity), Electronics 40% (Impact Force), Radiator 40% (Impact Force).");
  // old snapshots without slots: one slot per effect
  const old = { effects: c.effects.map((e) => ({ stat: e.stat, qmin: e.qmin, qmax: e.qmax, atMin: e.atMin, atMax: e.atMax, type: e.type })) };
  assert.equal(valuation.weightedSlots(old).length, 3);
});

test('valuation: bands priced by weighted bonus, fitted to the market table', () => {
  const c = crafting.fromBlueprint(NDB_BP), table = presets.tables.ndb30;
  // Integrity 0.25 and Impact Force 1: at Q1000, 0.25 * 10% + 1 * (5% + 5%) = 12.5 points (slot deltas add)
  assert.ok(Math.abs(valuation.bonusValue(c, 1000) - 12.5) < 1e-9);
  assert.ok(Math.abs(valuation.bonusValue(c, 500)) < 1e-9);
  const m = valuation.modelTable(table, c, null, null);
  assert.equal(m.fit.points, 4);
  m.table.bands.forEach((b, i) => {
    if (i <= table.refBand || b.negotiable) assert.equal(b.mult, table.bands[i].mult, 'listed band and below kept');
    else assert.ok(b.mult >= m.table.bands[i - 1].mult, 'never decreases');
  });
  assert.ok(Math.abs(m.table.bands[5].mult - table.bands[5].mult) / table.bands[5].mult < 0.2, 'close to the market top');
  assert.deepEqual(table, JSON.parse(JSON.stringify(presets.tables.ndb30)), 'input untouched');
  // valuing Integrity fully makes the curve depend on it too, but the fit keeps the level
  const full = valuation.modelTable(table, c, { Integrity: 1 }, null);
  assert.ok(full.rows[6].vHi > m.rows[6].vHi);
  // nothing to fit (only the listed band priced): +10% per weighted point
  const bare = { refBand: 0, bands: [{ min: 500, max: 599, mult: 1 }, { min: 900, max: 1000, mult: 1, negotiable: true }] };
  assert.equal(valuation.fitCurve(bare, c).k, 0.1);
});

test('valuation: production cost from blueprint amounts, prices and quality odds', () => {
  const bp = { ingredients: NDB_BP.ingredients.map((g, i) => Object.assign({}, g, { options: [[{ name: 'Titanium', quantity_scu: 1.16, unit: 'scu' }], [{ name: 'Gold', quantity_scu: 0.4, unit: 'scu' }], [{ name: 'Lindinium', quantity_scu: 0.23, unit: 'scu' }], []][i] })) };
  const c = crafting.fromBlueprint(bp);
  const prices = { uex: valuation.commodityPrices([
    { name: 'Titanium', is_refined: 1, price_sell: 8144 }, { name: 'Titanium (Ore)', is_raw: 1, price_sell: 0 },
    { name: 'Gold', is_refined: 1, price_sell: 28742 }, { name: 'Lindinium', is_refined: 1, price_sell: 47443 }, { name: 'Feynmaline', is_raw: 1, price_sell: 328550 }]), own: { Gold: 20000 } };
  assert.equal(prices.uex.Titanium, 8144, 'the refined record, not the 0-priced ore');
  assert.equal(prices.uex.Feynmaline, 328550, 'raw-only commodities count');
  const base = valuation.productionCost(c, prices, 500);
  assert.ok(base.complete);
  assert.equal(Math.round(base.total), Math.round(1.16 * 8144 + 0.4 * 20000 + 0.23 * 47443), 'your price beats UEX; Q500 needs no luck');
  assert.deepEqual(base.slots.map((s) => s.source), ['uex', 'own', 'uex']);
  assert.ok(valuation.productionCost(c, prices, 900).total > base.total * 10, 'Q900 ore is rare');
  // count-based ingredients need your own price (UEX prices are per SCU)
  assert.equal(valuation.materialPrice('Feynmaline', prices, 'unit').price, null);
  assert.equal(valuation.materialPrice('Feynmaline', { own: { Feynmaline: 900 } }, 'unit').price, 900);
  const missing = valuation.productionCost(c, { uex: { Titanium: 8144 } }, 500);
  assert.equal(missing.complete, false);
  // per band beside the price, flagged under 1.5x cost
  const rows = valuation.bandCosts(presets.tables.ndb30, c, prices, null, 400000, 10000, 1.5);
  assert.equal(rows[1].price, 400000);
  assert.ok(rows[1].markup > 10 && !rows[1].belowFloor);
  assert.ok(valuation.bandCosts(presets.tables.ndb30, c, prices, null, 20000, 1000, 1.5)[1].belowFloor);
});

test('valuation: a crafted listing is set up, re-priced and described', () => {
  const l = listing.newListing({ table: JSON.parse(JSON.stringify(presets.tables.ndb30)) });
  l.price = 400000;
  assert.equal(valuation.isCrafted(l), false, 'no blueprint');
  assert.equal(valuation.setup(l), false);
  l.craft = crafting.fromBlueprint(NDB_BP);
  assert.ok(valuation.isCrafted(l));
  assert.ok(valuation.setup(l));
  assert.equal(valuation.setup(l), false, 'once');
  assert.equal(l.valuation.uexPrice, 400000);
  valuation.apply(l, null);
  assert.notEqual(l.table.bands[2].mult, presets.tables.ndb30.bands[2].mult, 'weighted table applied');
  // the weighted-average rule gives way to the secondary note, and stays when every stat is primary (Amr 2026-12-25)
  assert.doesNotMatch(listing.buildDescription(l, { storeFooter: '' }), /weighted average/);
  assert.match(listing.buildDescription(l, { storeFooter: '' }), /Secondary bonuses \(Integrity\)/);
  const full = l.craft; l.craft = Object.assign({}, full, { effects: full.effects.filter((e) => e.stat !== 'Integrity') });
  assert.match(listing.buildDescription(l, { storeFooter: '' }), /weighted average of your materials' qualities/);
  l.craft = full;
  l.valuation.multiplier = 1.1; valuation.apply(l, null);
  assert.equal(l.price, 440000, 'UEX price x your multiplier');
  assert.equal(valuation.listPrice(123456, 1), 123000);
  assert.equal(valuation.listPrice(5555, 1), 5555);
  // hand edits: the table is left alone
  l.valuation.manual = true; l.table.bands[2].mult = 3; valuation.apply(l, null);
  assert.equal(l.table.bands[2].mult, 3);
  // blueprint removed: no rule line
  l.craft = null;
  assert.doesNotMatch(listing.buildDescription(l, { storeFooter: '' }), /weighted average/);
});

// ---------------------------------------------------------------- sales at the current price
const sales = require('../src/core/sales');
test('sales: negotiations become sales, counted since the price last changed', () => {
  const now = Date.now(), s = (d) => Math.floor((now - d * 864e5) / 1000);
  const raw = [
    { id: 1, id_listing: 10, listing_title: 'NDB-30 Repeater - Q500-599 price - multipliers in description', price: '400000', deal_value: 400000, is_listing_advertiser: 1, date_added: s(3), date_closed: s(2), date_closed_client: s(2) },
    { id: 2, id_listing: 10, listing_title: 'NDB-30 Repeater', price: '400000', deal_value: null, is_listing_advertiser: 1, date_added: s(5), date_closed: s(4), date_closed_client: 0 },
    { id: 3, id_listing: 10, listing_title: 'NDB-30 Repeater', price: '400000', deal_value: 2300000, is_listing_advertiser: 1, date_added: s(7), date_closed: 0, date_closed_client: s(6) },
    { id: 4, id_listing: 10, listing_title: 'NDB-30 Repeater', price: '400000', deal_value: null, is_listing_advertiser: 1, date_added: s(1), date_closed: 0, date_closed_client: 0, date_hidden: 0, date_hidden_client: 0 },
    { id: 5, id_listing: 10, listing_title: 'NDB-30 Repeater', price: '400000', deal_value: null, is_listing_advertiser: 1, date_added: s(8), date_closed: 0, date_closed_client: 0, date_hidden_client: s(7) },
    { id: 6, id_listing: 77, listing_title: 'NDB-30 Repeater', price: '380000', deal_value: 380000, is_listing_advertiser: 1, date_added: s(40), date_closed: s(39) },
    { id: 7, id_listing: 10, listing_title: 'NDB-30 Repeater', price: '400000', deal_value: 400000, is_listing_advertiser: 0, date_added: s(2), date_closed: s(1) },
    { id: 8, id_listing: 55, listing_title: 'Novian Crossbow', price: '250000', deal_value: 250000, is_listing_advertiser: 1, date_added: s(2), date_closed: s(1) },
  ];
  const deals = raw.map(sales.normalize);
  assert.equal(deals[6], null, 'deals where you are the buyer are left out');
  assert.deepEqual(deals.filter(Boolean).map((d) => d.state), ['sold', 'unconfirmed', 'sold', 'open', 'abandoned', 'sold', 'sold']);
  const l = listing.newListing({ table: presets.tables.ndb30 });
  l.title = 'NDB-30 Repeater'; l.price = 400000;
  l.posted = [{ id_listing: 10, date: new Date(now - 10 * 864e5).toISOString(), production: true, price: 400000 },
    { id_listing: 77, date: new Date(now - 45 * 864e5).toISOString(), production: true, price: 380000 }];
  const mine = sales.forListing(l, deals.filter(Boolean));
  assert.equal(mine.length, 6, 'by posted id, and by title for the rest; not the crossbow');
  const since = sales.priceSince(l);
  assert.equal(since, Date.parse(l.posted[0].date), 'price changed 10 days ago');
  const st = sales.stats(mine, since, now, l.table);
  assert.equal(st.sold, 3); assert.equal(st.confirmed, 2); assert.equal(st.unconfirmed, 1);
  assert.equal(st.open, 1); assert.equal(st.abandoned, 1); assert.equal(st.chats, 5);
  assert.ok(Math.abs(st.perWeek - 2.1) < 0.01);
  assert.deepEqual(st.byBand, { '500-599': 1, '600-699': 1 }, '2.3M at a 400K list price is the x5.7 band');
  assert.ok(st.avgRatio > 0.99 && st.avgRatio < 1.02);
  assert.deepEqual(sales.suggest(st, 1), { mult: 1.1, direction: 'up', reason: 'Moving fast: 3 sales in 10 days' });
  assert.equal(sales.suggest(st, 1, { fastPerWeek: 5 }).direction, '');
  const stale = sales.stats([], now - 30 * 864e5, now, l.table);
  assert.equal(sales.suggest(stale, 1.2).mult, 1.08, 'no sale for 30 days: -10%');
  assert.equal(sales.short(st), '3 in 10 d');
  l.price = 420000;
  assert.equal(sales.priceSince(l), null, 'not posted at this price yet');
});

test('band names: rarity and letter tiers next to the range, in labels, titles and descriptions', () => {
  try {
    pricing.setBandNames('rarity');
    assert.equal(pricing.bandLabel({ min: 500, max: 599 }), 'Common (500-599)');
    assert.equal(pricing.bandLabel({ min: 900, max: 949 }), 'Legendary (900-949)');
    assert.equal(pricing.bandLabel({ min: 950, max: 1000 }), 'Mythic (950-1000)');
    assert.equal(pricing.bandLabel({ min: 900, max: 1000 }), 'Legendary-Mythic (900-1000)');
    assert.equal(pricing.bandLabel({ min: 0, max: 499 }), '0-499', 'no name below 500');
    assert.equal(pricing.bandLabel({ min: 700, max: 799, label: 'Mine' }), 'Mine', 'custom labels win');
    const l = listing.newListing({ tableKey: 'ndb30', title: 'NDB-30 Repeater' });
    const t = listing.buildTitle(l);
    assert.match(t, / - Common Q5xx price - band prices in description$/);
    assert.equal(listing.buildTitle(Object.assign({}, l, { title: t })), t, 'never appended twice');
    const d = listing.buildDescription(l, { storeFooter: '' });
    assert.match(d, /^Listed price is for Common, 5xx\./);
    assert.match(d, /\nRare \(7xx\): x/);
    pricing.setBandNames('letters');
    assert.equal(pricing.bandLabel({ min: 500, max: 599 }), 'Standard (500-599)');
    assert.equal(pricing.bandLabel({ min: 800, max: 899 }), 'Tier A (800-899)');
    assert.match(listing.buildTitle(l), / - Standard Q5xx price/);
    assert.equal(listing.stripQualitySuffix('X - Tier S+ Q950-1000 price - multipliers in description'), 'X');
    pricing.setBandNames('bogus');
    assert.equal(pricing.getBandNames(), pricing.DEFAULT_BAND_NAMES);
  } finally { pricing.setBandNames('numbers'); }
});

test('craftable listings default to crafted + on demand: on attach and once on load', () => {
  const l = listing.newListing();
  assert.equal(listing.craftDefaults(l).availability, 'immediate', 'no blueprint: untouched');
  l.craft = { name: 'X', effects: [] }; l.source = 'looted';
  listing.normalize(l);
  assert.equal(l.source, 'crafted'); assert.equal(l.availability, 'on_demand');
  l.availability = 'immediate'; listing.normalize(l);
  assert.equal(l.availability, 'immediate', 'a later choice is kept');
});

test('craftable listings default to quantity 99; out of stock (0) and live listings are left alone (Amr, 2026-12-09)', () => {
  const a = listing.newListing({ craft: { name: 'X', effects: [] } });
  assert.equal(listing.craftDefaults(a).in_stock, 99, 'attach: 1 -> 99');
  const z = listing.newListing({ in_stock: 0 }); z.craft = { name: 'X', effects: [] };
  assert.equal(listing.craftDefaults(z).in_stock, 0, 'out of stock is kept');
  const plain = listing.newListing();
  assert.equal(listing.craftDefaults(plain).in_stock, 1, 'no blueprint: untouched');
  // saved before v1.9.33: craftDefaults already ran, the quantity migration runs once
  const old = listing.newListing({ craft: { name: 'X', effects: [] }, craftDefaultsSet: 1, in_stock: 5 });
  listing.normalize(old); assert.equal(old.in_stock, 99);
  old.in_stock = 3; listing.normalize(old); assert.equal(old.in_stock, 3, 'a later choice is kept');
  const live = listing.newListing({ craft: { name: 'X', effects: [] }, craftDefaultsSet: 1, in_stock: 1,
    posted: [{ id_listing: 1, production: true, expires: Date.now() + 86400000 }] });
  listing.normalize(live); assert.equal(live.in_stock, 1, 'live: stock is on UEX, changed only through Stock');
});

test('band prices: description and pricing image show each band\'s price, not its multiplier (Amr, 2026-11-30)', () => {
  const compose = require('../src/core/compose');
  const tbl = { name: 't', itemNoun: 'cooler', refBand: 1, bands: [{ min: 500, max: 599, mult: 0.8 }, { min: 600, max: 699, mult: 1 }, { min: 700, max: 799, mult: 1.55 }, { min: 950, max: 1000, mult: 3, negotiable: true }] };
  const l = listing.newListing({ title: 'Snowblind', table: tbl, price: 1234000 });
  assert.equal(l.priceStep, 50000);
  const d = listing.buildDescription(l, { storeFooter: '' });
  assert.match(d, /^Price by quality tier \(listed price is for quality 6xx\):\n\n5xx: 1,000,000 aUEC\n6xx: 1,234,000 aUEC\n7xx: 1,900,000 aUEC\n95x\+: negotiable\n\nEvery item in a tier is the same price\./);
  assert.ok(d.indexOf('x1') < 0, 'no multipliers');
  assert.match(listing.buildTitle(l), / - Q6xx price - band prices in description$/);
  assert.equal(listing.stripQualitySuffix('X - Uncommon Q600-699 price - band prices in description'), 'X');
  // the app's band rows agree with the description (listed band = list price, not rounded)
  assert.deepEqual(pricing.computeRows(tbl, 1234000, 50000).map((r) => r.price), [1000000, 1234000, 1900000, null]);
  const img = compose.pricingRows(tbl, { price: 1234000, step: 50000, bandPrices: pricing.bandPrices });
  assert.deepEqual(img.header, ['Quality band', 'Price (aUEC)']);
  assert.deepEqual(img.rows.map((r) => r[1]), ['1,000,000', '1,234,000', '1,900,000', 'Negotiable']);
  // no list price yet: multipliers as before
  assert.match(listing.buildDescription(listing.newListing({ table: tbl, price: 0 }), { storeFooter: '' }), /\n6xx: x1\n/);
  assert.equal(listing.normalize({ images: [], descriptionFooter: 'Multipliers are based on current UEX marketplace trends.' }).descriptionFooter, listing.DEFAULT_FOOTER);
});

test('client: a lookup UEX never answers times out (retried), instead of hanging the wizard', async () => {
  let calls = 0;
  const hang = (url, init) => { calls++; return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))); };
  const c = new UexClient({ token: 'T', limiter: { wait: async () => {} }, fetch: hang, timeoutMs: 30, retryDelays: [1], sleep: async () => {} });
  await assert.rejects(c.listings({ id_item: 1 }), (e) => e.code === 'timeout' && /did not answer within 0 s/.test(e.message));
  assert.equal(calls, 2, 'retried once like a network error');
});

test('market tables: an item with no 500-599 listings still shapes its high bands (V801-11, all 788+)', () => {
  const PR = require('../src/core/presets');
  const L = [[788, 3.5e6], [900, 5.3e6], [941, 20e6], [950, 10e6], [950, 12e6], [950, 15e6], [965, 15e6], [970, 15e6], [970, 7e6], [972, 12e6], [972, 7e6], [972, 6e6], [972, 6.5e6], [1000, 21e6], [1000, 18e6]]
    .map(([q, p]) => ({ item: '5600', quality: q, price: p }));
  const prior = pricing.priorCurve(Object.values(PR.tables), pricing.STD_BANDS);
  const r = pricing.marketTable(L, [], { prior });
  assert.ok(r.marketBands >= 1, 'listings are used, not dropped');
  const top = r.report[r.report.length - 1];
  assert.equal(top.n, 12); assert.equal(top.source, 'item');
  // one populated band alone carries no shape, so it is not used
  assert.equal(pricing.fitMultipliers([{ item: 'x', quality: 960, price: 9 }], pricing.STD_BANDS, pricing.STD_REF, prior)[6].n, 0);
});

test('crafting: ship guns (Deadbolt V, SCMDB): Frame Integrity x0.9-1.1, Cycler and Barrel Impact Force x0.95-1.05, each slot shown', () => {
  const c = crafting.fromBlueprint({ id: 3526, name: 'Deadbolt V', ingredients: [
    { slot: 'FRAME', options: [{ name: 'Iron', quantity_scu: 3.74 }], quality_effects: [{ stat: 'Integrity', quality_min: 0, quality_max: 1000, modifier_at_min: 0.9, modifier_at_max: 1.1, type: 'multiplicative' }] },
    { slot: 'CYCLER', options: [{ name: 'Riccite', quantity_scu: 0.56 }], quality_effects: [{ stat: 'Impact Force', quality_min: 0, quality_max: 1000, modifier_at_min: 0.95, modifier_at_max: 1.05, type: 'multiplicative' }] },
    { slot: 'BARREL', options: [{ name: 'Titanium', quantity_scu: 1.87 }], quality_effects: [{ stat: 'Impact Force', quality_min: 0, quality_max: 1000, modifier_at_min: 0.95, modifier_at_max: 1.05, type: 'multiplicative' }] }] });
  // SCMDB per slot: Q750 Integrity x1.05, each Impact Force slot x1.025; Q1000 x1.1 and x1.05
  assert.ok(Math.abs(crafting.effectAt(c.effects[0], 750) - 1.05) < 1e-9);
  assert.ok(Math.abs(crafting.effectAt(c.effects[1], 750) - 1.025) < 1e-9);
  assert.ok(Math.abs(crafting.effectAt(c.effects[2], 1000) - 1.05) < 1e-9);
  assert.equal(crafting.bandText(c, { min: 750, max: 750 }), 'Integrity +5%, Impact Force +5% (Cycler +2.5%, Barrel +2.5%)');
  assert.equal(crafting.bandText(c, { min: 700, max: 799 }), 'Integrity +4 to +6%, Impact Force +4 to +6% (Cycler +2 to +3%, Barrel +2 to +3%)');
});

test('valuation: FPS weapons, where recoil drops as quality rises, still price higher bands above x1', () => {
  const V = require('../src/core/valuation');
  const eff = (stat, a, b, slot) => ({ stat, qmin: 0, qmax: 1000, atMin: a, atMax: b, type: 'multiplicative', slot });
  const c = { id: 1, name: 'Rifle', slots: [{ name: 'BARREL' }, { name: 'STOCK' }], effects: [eff('Fire Rate', 0.88, 1.12, 0),
    eff('Recoil Kick', 1.2, 0.8, 1), eff('Recoil Smoothness', 1.2, 0.8, 1), eff('Recoil Handling', 1.2, 0.8, 1)] };
  assert.equal(V.direction(c, 'Recoil Kick'), -1);
  assert.equal(V.direction(c, 'Fire Rate'), 1);
  assert.ok(V.bonusValue(c, 900, null, null) > V.bonusValue(c, 500, null, null), 'less recoil counts as a bonus');
  const base = { refBand: 1, bands: [{ min: 0, max: 499, mult: 0.8 }, { min: 500, max: 599, mult: 1 }, { min: 600, max: 699, mult: 1.5 }, { min: 700, max: 799, mult: 2.5 }, { min: 800, max: 899, mult: 4 }] };
  const m = V.modelTable(base, c, null, null);
  assert.ok(m.table.bands[2].mult > 1 && m.table.bands[4].mult > m.table.bands[2].mult, JSON.stringify(m.table.bands.map((b) => b.mult)));
});

test('searchItems: words in any order, and a skin UEX has no item for falls back to its base item', () => {
  const items = [{ id: 8323, name: 'Skarnov Rifle' }, { id: 8324, name: 'Skarnov "Sparkplug" Rifle' }, { id: 8294, name: 'Skarnov Rifle Battery (30 Cap)' }, { id: 1, name: 'P4-AR Rifle' }];
  assert.deepEqual(listing.searchItems(items, 'rifle skarnov').hits.map((i) => i.id), [8323, 8324, 8294]);
  assert.deepEqual(listing.searchItems(items, 'skarnov sparkplug').hits.map((i) => i.id), [8324]);
  assert.equal(listing.searchItems(items, 'skarnov sparkplug').dropped, '');
  const r = listing.searchItems(items, 'Skarnov "Raider Camo" Rifle');
  assert.deepEqual(r.hits.map((i) => i.id), [8323, 8324, 8294]);
  assert.equal(r.dropped, 'Raider Camo Rifle');
  assert.equal(listing.searchItems(items, 'Skarnov Raider Camo').dropped, 'Raider Camo');
  assert.deepEqual(listing.searchItems(items, 'zzz').hits, []);
  assert.deepEqual(listing.searchItems(items, 'r').hits, []);
});

test('crafting: description stat lines put every stat on its own line, even with the same numbers (FPS recoil)', () => {
  const eff = (stat, a, b, slot) => ({ stat, qmin: 0, qmax: 1000, atMin: a, atMax: b, type: 'multiplicative', slot });
  const c = { id: 1, name: 'Rifle', slots: [{ name: 'BARREL' }, { name: 'STOCK' }], effects: [eff('Fire Rate', 0.88, 1.12, 0),
    eff('Recoil Kick', 1.2, 0.8, 1), eff('Recoil Smoothness', 1.2, 0.8, 1), eff('Recoil Handling', 1.2, 0.8, 1)] };
  const lines = crafting.bandLines(c, { min: 500, max: 599 }, { list: true });
  assert.equal(lines.length, 4, JSON.stringify(lines));
  assert.match(lines[0], /^Fire Rate: 0 to \+2\.4%$/);
  assert.ok(lines.some((x) => /^Recoil Kick: 0 to -/.test(x)) && lines.some((x) => /^Recoil Handling: 0 to \+/.test(x)), 'Handling is shown as a gain, as in game');
});

test('applyDefaultUnit: armor items default to "set" (Amr sells armor as full sets); a unit typed by hand stays', () => {
  const a = listing.applyDefaultUnit(listing.newListing({ id_category: 7 }));
  assert.equal(a.unit, 'set');
  assert.equal(listing.applyDefaultUnit(listing.newListing({ id_category: 3 })).unit, 'set');
  a.id_category = 18; listing.applyDefaultUnit(a);
  assert.equal(a.unit, 'unit', 'switching to a weapon undoes the automatic set');
  assert.equal(listing.applyDefaultUnit(listing.newListing({ id_category: 18 })).unit, 'unit');
  const b = listing.newListing({ id_category: 7, unit: 'pair' });
  assert.equal(listing.applyDefaultUnit(b).unit, 'pair');
  const c = listing.newListing({ id_category: 18, unit: 'set' });
  assert.equal(listing.applyDefaultUnit(c).unit, 'set', 'a hand-picked set on a non-armor item stays');
});

test('normalize: armor listings saved with unit "unit" switch to "set" once, then a later choice sticks', () => {
  const l = listing.normalize({ id_category: 7, unit: 'unit', images: [] });
  assert.equal(l.unit, 'set'); assert.equal(l.unitDefaultsSet, 1);
  l.unit = 'unit'; listing.normalize(l);
  assert.equal(l.unit, 'unit', 'not forced again');
  assert.equal(listing.normalize({ id_category: 18, unit: 'unit', images: [] }).unit, 'unit');
});

test('WTB link: UEX marketplace filtered to buy listings for the item', () => {
  assert.equal(listing.wtbUrl(47), 'https://uexcorp.space/marketplace/home/?type=item&operation=buy&id_item=47');
  assert.equal(listing.wtbUrl('47'), listing.wtbUrl(47));
});

test('fit curve to median / average / midpoint (Amr 2026-12-09)', () => {
  assert.equal(pricing.center([1, 2, 9], 'median'), 2);
  assert.equal(pricing.center([1, 2, 9], 'mean'), 4);
  assert.equal(pricing.center([1, 2, 9], 'mid'), 3);
  assert.equal(pricing.center([], 'mean'), null);
  const bands = [{ min: 500, max: 599 }, { min: 600, max: 699 }];
  // one reference price per item, so only the band's centre differs: ratios 1.5, 2, 4
  const obs = [
    { item: 'a', quality: 550, price: 100 }, { item: 'a', quality: 650, price: 150 },
    { item: 'b', quality: 550, price: 100 }, { item: 'b', quality: 650, price: 200 },
    { item: 'c', quality: 550, price: 100 }, { item: 'c', quality: 650, price: 400 },
  ];
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' vs ' + b);
  near(pricing.fitMultipliers(obs, bands, 0)[1].mult, 2);
  near(pricing.fitMultipliers(obs, bands, 0, null, 'median')[1].mult, 2);
  near(pricing.fitMultipliers(obs, bands, 0, null, 'mean')[1].mult, 2.5);
  near(pricing.fitMultipliers(obs, bands, 0, null, 'mid')[1].mult, 2.25);
  // the item's reference price follows the same choice
  const ref = [{ item: 'a', quality: 510, price: 100 }, { item: 'a', quality: 520, price: 100 }, { item: 'a', quality: 530, price: 400 }, { item: 'a', quality: 650, price: 400 }];
  near(pricing.fitMultipliers(ref, bands, 0, null, 'median')[1].mult, 4);
  near(pricing.fitMultipliers(ref, bands, 0, null, 'mean')[1].mult, 2);
  const prior = pricing.STD_BANDS.map((b, i) => Math.pow(1.5, i - pricing.STD_REF));
  const many = [];
  ['x', 'y', 'z', 'w'].forEach((k, j) => { many.push({ item: k, quality: 550, price: 100 }, { item: k, quality: 850, price: [300, 300, 300, 1500][j] }); });
  const med = pricing.marketTable(many, [], { prior }).table.bands[4].mult;
  const avg = pricing.marketTable(many, [], { prior, stat: 'mean' }).table.bands[4].mult;
  assert.ok(avg > med, avg + ' > ' + med);
  assert.deepEqual(pricing.FIT_STATS.map((s) => s.value), ['median', 'mean', 'mid']);
});

test('a band price typed by hand is kept to the unit and survives relisting', () => {
  const t = { refBand: 0, bands: [{ min: 500, max: 599, mult: 1 }, { min: 600, max: 699, mult: 1234567 / 1000000, exact: true }, { min: 700, max: 799, mult: 2 }] };
  assert.deepEqual(pricing.bandPrices(t, 1000000, 50000), [1000000, 1234567, 2000000]);
  const nb = pricing.relist(t, 2, 1000000, 50000);
  assert.equal(nb, 2000000);
  assert.deepEqual(pricing.bandPrices(t, nb, 50000), [1000000, 1234567, 2000000]);
});

test('pricing methods: Fibonacci, fixed markup over cost, band prices typed in (Amr 2026-12-10)', () => {
  const t = () => ({ refBand: 1, bands: [{ min: 0, max: 499, mult: 0.5 }, { min: 500, max: 599, mult: 1 }, { min: 600, max: 699, mult: 1.5 },
    { min: 700, max: 799, mult: 2 }, { min: 800, max: 899, mult: 3, negotiable: true }, { min: 900, max: 1000, mult: 4 }] });
  assert.deepEqual(pricing.fibonacciMultipliers(t(), 2), [0.5, 1, 1.5, 2.5, 3, 4]);
  assert.deepEqual(pricing.fibonacciMultipliers(t(), 1), [0.5, 1, 2, 3, 3, 5]);
  assert.deepEqual(pricing.fibonacciMultipliers(t(), 5), [0.5, 1, 1.6, 2.6, 3, 4.2]);
  assert.deepEqual(pricing.markupPrices(t(), [10000, 20000, 30000, 45000, 50000, null], 3, 10000), [30000, 60000, 90000, 140000, null, null]);
  const tb = t();
  const nb = pricing.setBandPrices(tb, [null, 1000000, 1234567, 2000000, null, null], 0, 50000);
  assert.equal(nb, 1000000);
  assert.deepEqual(pricing.bandPrices(tb, nb, 50000), [500000, 1000000, 1234567, 2000000, null, 4000000]);
  assert.equal(tb.bands[2].exact, true);
  assert.equal(tb.bands[3].exact, undefined);
  // a new list price from the listed band; bands without a price keep their multiplier
  const t2 = t();
  assert.equal(pricing.setBandPrices(t2, [null, 2000000, null, null, null, null], 1000000, 50000), 2000000);
  assert.deepEqual(pricing.bandPrices(t2, 2000000, 50000), [1000000, 2000000, 3000000, 4000000, null, 8000000]);
});

test('new tables start at 500-599: bands under 500 are off by default (Amr 2026-12-10)', () => {
  const t = { refBand: 2, bands: [{ min: 0, max: 399, mult: 0.2 }, { min: 400, max: 499, mult: 0.5 }, { min: 500, max: 599, mult: 1 }, { min: 600, max: 699, mult: 1.5 }] };
  const d = pricing.dropLow(t);
  assert.deepEqual(d.bands.map((b) => b.min), [500, 600]);
  assert.equal(d.refBand, 0);
  assert.equal(t.bands.length, 4, 'the source table is not changed');
  // a table listed below 500 is kept whole
  assert.equal(pricing.dropLow({ refBand: 1, bands: t.bands }).bands.length, 4);
});

test('new listings start on Match market prices; existing and loaded listings keep theirs (Amr 2026-12-11)', () => {
  const a = listing.newPricing(), b = listing.newPricing();
  assert.deepEqual(a, { method: 'market', marketMode: 'match', autoMatch: true });
  assert.notEqual(a, b); // a fresh object each time: the Pricing card fills defaults into it
  const made = listing.newListing({ pricing: listing.newPricing() });
  assert.equal(made.pricing.method, 'market');
  // the model default stays unset: imports, syncs and copies made with newListing() get no auto match
  assert.equal(listing.newListing().pricing, undefined);
  const old = listing.newListing({ pricing: { method: 'manual' } });
  listing.normalize(old);
  assert.deepEqual(old.pricing, { method: 'manual' });
  const plain = listing.newListing(); listing.normalize(plain);
  assert.equal(plain.pricing, undefined);
});

test('tiers: listings show quality as 5xx, 6xx… instead of exact ranges; the app keeps exact numbers (Amr, 2026-12-19)', () => {
  const r = (min, max) => pricing.tierRange({ min, max });
  assert.equal(r(500, 599), '5xx'); assert.equal(r(500, 699), '5xx-6xx'); assert.equal(r(800, 1000), '8xx-9xx');
  assert.equal(r(900, 949), '90x-94x'); assert.equal(r(950, 1000), '95x+'); assert.equal(r(0, 499), 'Below 5xx');
  assert.equal(r(612, 655), '612-655', 'ranges off the tens keep their numbers');
  assert.equal(pricing.tierLabel({ min: 700, max: 799 }, 'rarity'), 'Rare (7xx)');
  assert.equal(pricing.tierLabel({ min: 950, max: 1000 }, 'rarity'), 'Mythic (95x+)');
  assert.equal(pricing.tierLabel({ min: 700, max: 799, label: 'Mine' }), 'Mine');
  assert.equal(pricing.bandLabel({ min: 700, max: 799 }, 'rarity'), 'Rare (700-799)', 'the app still shows exact ranges');
  assert.equal(pricing.tierText('Legendary (900-949)'), 'Legendary (90x-94x)', 'stored order-line labels for the invoice');
  // titles: tiers round-trip through the quality suffix, also the '+' that sanitizeTitle drops
  assert.equal(listing.stripQualitySuffix('X - Legendary Q90x-94x price - band prices in description'), 'X');
  assert.equal(listing.stripQualitySuffix('X - Mythic Q95x price - band prices in description'), 'X');
  assert.equal(listing.stripQualitySuffix('X - Q5xx price - band prices in description'), 'X');
  // market scans read tiers too
  assert.equal(pricing.parseQuality('FS-9 Q5xx'), 550); assert.equal(pricing.parseQuality('Q90x-94x'), 925);
  assert.equal(pricing.parseQuality('Q95x+'), 975); assert.equal(pricing.parseQuality('Q860'), 860);
  // pricing image
  const tbl = { name: 't', refBand: 0, bands: [{ min: 500, max: 599, mult: 1 }, { min: 900, max: 949, mult: 2 }] };
  assert.deepEqual(compose.pricingRows(tbl, { label: (b) => pricing.tierLabel(b, 'rarity') }).rows.map((x) => x[0]), ['Common (5xx)', 'Legendary (90x-94x)']);
});

test('crafting: armour temperature limits scale their distance from 21 °C, shown in °C (in game, Tailwind helmet, Q889 Silicon)', () => {
  const c = crafting.fromBlueprint({ id: 3543, item_stats: { temperature_resistance: { min: -30, max: 60 } }, ingredients: [{ slot: 'SUIT UNDERLAY', options: [{ name: 'Silicon', quantity_scu: 0.03 }],
    quality_effects: [{ stat: 'Max Temp', quality_min: 0, quality_max: 1000, modifier_at_min: 0.8, modifier_at_max: 1.2, type: 'multiplicative' },
      { stat: 'Min Temp', quality_min: 0, quality_max: 1000, modifier_at_min: 0.8, modifier_at_max: 1.2, type: 'multiplicative' }] }] });
  assert.deepEqual(c.base, { 'Max Temp': 60, 'Min Temp': -30 });
  // the game showed +66.07 °C and -37.94 °C
  assert.deepEqual(crafting.bandLines(c, { min: 889, max: 889 }, { list: true }), ['Max Temp: +6.1 °C (66.1 °C)', 'Min Temp: -7.9 °C (-37.9 °C)']);
  assert.equal(crafting.stale(c), false);
  const old = JSON.parse(JSON.stringify(c)); delete old.base;
  assert.equal(crafting.stale(old), true, 'snapshots without base temperatures are fetched again');
});

test('crafting: slot deltas add (in game, Abrade Scraper Module Radius 3.50 -> 4.01 at Case Q970, Wiring Q917, Ocular Q778)', () => {
  const eff = (stat, a, b, slot) => ({ stat, qmin: 0, qmax: 1000, atMin: a, atMax: b, type: 'multiplicative', slot });
  const c = { effects: [eff('Radius', 0.95, 1.05, 0), eff('Radius', 0.95, 1.05, 1), eff('Radius', 0.9, 1.1, 2)] };
  const q = [970, 917, 778];
  const total = c.effects.reduce((s, e) => s + crafting.effectAt(e, q[e.slot]) - 1, 0);
  assert.equal((3.5 * (1 + total)).toFixed(2), '4.01');
  assert.ok(Math.abs(crafting.bonusAt(c, 'Radius', 1000) - 0.2) < 1e-9);
});

test('crafting: Recoil Smoothness and Handling are shown as gains, Kick as a drop (in game, Skarnov "Raider Camo" Rifle)', () => {
  const ing = (slot, mat, stats, a, b) => ({ slot, options: [{ name: mat, quantity_scu: 0.04 }], quality_effects: stats.map((stat) => ({ stat, quality_min: 0, quality_max: 1000, modifier_at_min: a, modifier_at_max: b, type: 'multiplicative' })) });
  const c = crafting.fromBlueprint({ id: 3723, ingredients: [ing('FRAME', 'Corundum', ['Recoil Smoothness', 'Recoil Handling', 'Recoil Kick'], 1.4, 0.6),
    ing('WIRING', 'Copper', ['Fire Rate'], 0.88, 1.12), ing('LENSES', 'Sadaryx', ['Impact Force'], 0.925, 1.075)] });
  // the game, Frame Q904 / Wiring Q917 / Lenses Q940: Fire Rate 375 -> 412.53 RPM, Impact Force +6.60%, Kick -32.32%, Smoothness and Handling +32.32%
  assert.deepEqual(crafting.bandLines(c, { min: 904, max: 904 }, { list: true }),
    ['Recoil Smoothness: +32.3%', 'Recoil Handling: +32.3%', 'Recoil Kick: -32.3%', 'Fire Rate: +9.7%', 'Impact Force: +6.1%']);
  assert.equal((375 * (1 + crafting.bonusAt(c, 'Fire Rate', 917))).toFixed(2), '412.53');
  assert.equal((crafting.bonusAt(c, 'Impact Force', 940) * 100).toFixed(2), '6.60');
});

test('secondary upcharge: defaults, a listing\'s own, prices, materials and cost', () => {
  assert.deepEqual(crafting.upcharges(), [0, 5, 10, 20, 50, 100]);
  crafting.setUpcharges([9, 6, null, -1, '', 80]);
  assert.deepEqual(crafting.upcharges(), [0, 6, 10, 20, 50, 80], '5xx stays free, bad values fall back');
  assert.deepEqual(crafting.upcharges([0, 7]), [0, 7, 10, 20, 50, 80], 'a listing\'s own wins');
  crafting.setUpcharges(null);
  assert.deepEqual(crafting.splitUpcharge(11100000, 20), { base: 9250000, up: 1850000 });
  for (const base of [333333, 1, 7000001]) assert.equal(crafting.splitUpcharge(base + Math.round(base * 0.05), 5).base, base);
  assert.deepEqual([499, 500, 799, 925, 1000].map(crafting.tierOf), [-1, 0, 2, 4, 5]);

  const c = crafting.fromBlueprint(NDB_BP);
  ['Titanium', 'Beryl', 'Iron'].forEach((m, i) => { Object.assign(c.slots[i], { material: m, quantity: 2 }); Object.assign(c.materials[i], { material: m, quantity: 2 }); });
  assert.deepEqual(crafting.secondaryStats(c), ['Integrity']);
  const flags = crafting.secondarySlots(c);
  assert.deepEqual(flags, [true, false, false]);
  const mats = crafting.orderMaterials([{ craft: c, qty: 1, q: 700, secQ: 500, name: 'x' }]);
  c.slots.forEach((s, i) => assert.ok(mats.some((m) => m.material === s.material && m.q === (flags[i] ? 500 : 700)), s.name));
  assert.ok(crafting.orderMaterials([{ craft: c, qty: 1, q: 700, name: 'x' }]).every((m) => m.q === 700), 'no secQ: as before');

  const uex = {}; c.slots.forEach((s) => { uex[s.material] = 1000; });
  assert.equal(valuation.secondaryExtraCost(c, { uex }, 500, {}), 0);
  assert.ok(valuation.secondaryExtraCost(c, { uex }, 900, {}) > valuation.secondaryExtraCost(c, { uex }, 700, {}));
  assert.equal(valuation.secondaryExtraCost(c, { uex: {} }, 900, {}), null, 'no price known');

  const l = listing.newListing({ table: presets.tables.ndb30, craft: c, upcharge: [0, 5, 10, 25, 50, 100] });
  assert.match(listing.buildDescription(l, { storeFooter: '' }), /8xx \+25%/);
});

test('valuation: gems and quality count at player prices; a missing price makes the cost incomplete', () => {
  const D = require('../src/core/deals');
  // the M7A Cannon (Amr 2026-12-25): 75 Hadanite + 75 Dolivine were left out, so it showed a 71,407 cost
  const fx = (stat, a, b) => [{ stat, quality_min: 0, quality_max: 1000, modifier_at_min: a, modifier_at_max: b, type: 'multiplicative' }];
  const g = (slot, name, quantity_scu, unit, quality_effects) => ({ slot, name, quantity_scu, options: [{ name, quantity_scu, unit }], quality_effects });
  const c = crafting.fromBlueprint({ id: 1, name: 'M7A', ingredients: [g('FRAME', 'Agricium', 3.74, 'scu', fx('Integrity', 0.9, 1.1)),
    g('EMITTER', 'Hadanite', 75, 'unit', fx('Impact Force', 0.95, 1.05)), g('APERTURE IRIS', 'Dolivine', 75, 'unit', fx('Impact Force', 0.95, 1.05))] });
  const now = Date.now(), r = (price, quality) => ({ title: 'x', op: 'sell', price, quality, unit: 'unit', currency: 'UEC', updated: now });
  const rows = { Hadanite: [r(30000, 656), r(35000, 665), r(200000, 762)], Dolivine: [r(8000, 621), r(10000, 743)] };
  const asked = [];
  const player = (m, q, u) => { asked.push(m + q); return rows[m] ? D.matPrice(rows[m], q, u) : { none: 'nothing' }; };
  const uex = { Agricium: 9689 };
  const p6 = valuation.productionCost(c, { uex, player }, 600);
  assert.ok(p6.complete);
  assert.equal(Math.round(p6.total), Math.round(3.74 * 9689 + 75 * 32500 + 75 * 8000), 'Agricium only moves Integrity: Q500, commodity price');
  assert.deepEqual(p6.slots.map((s) => s.source), ['uex', 'player', 'player']);
  assert.ok(asked.includes('Agricium500') && !asked.includes('Agricium600'));
  assert.equal(Math.round(valuation.productionCost(c, { uex, player }, 700).total), Math.round(3.74 * 9689 + 75 * 200000 + 75 * 10000), 'no roll odds on a player price');
  assert.equal(valuation.unitCost('Hadanite', { own: { Hadanite: 5 }, player }, 500, 'unit').source, 'own', 'your own price wins');
  const gap = valuation.productionCost(c, { uex }, 600);
  assert.equal(gap.complete, false); assert.deepEqual(gap.missing, ['Hadanite', 'Dolivine']);
  assert.equal(valuation.productionCost(c, { uex, player: () => ({ pending: true }) }, 600).complete, false, 'no commodity stand-in while loading');
  const table = { refBand: 0, bands: [{ min: 600, max: 699, mult: 1 }, { min: 700, max: 799, mult: 1.3 }] };
  assert.equal(valuation.bandCosts(table, c, { uex }, null, 7000000, 0)[0].markup, null);
  assert.deepEqual(valuation.bandCosts(table, c, { uex, player }, null, 7000000, 0).map((b) => b.belowFloor), [false, true], '7xx is under cost');
  const M = require('../src/core/margin');
  const row = M.row({ price: 7000000 }, { productionCost: gap.total, costComplete: false });
  assert.equal(row.grade, 'none'); assert.equal(row.markup, null); assert.equal(M.text(row), 'cost incomplete');
});

test('sync keeps a price edited here but not reposted yet', () => {
  const l = listing.newListing({ title: 'Mirage', price: 650000 });
  l.posted = [{ id_listing: 5, production: true, price: 250000 }]; l.valuation = { multiplier: 1, uexPrice: 650000 };
  const same = listing.mergeRemote([l], [{ id: 5, price: 250000, title: 'Mirage', description: 'x' }]);
  assert.equal(l.price, 650000); assert.equal(l.valuation.uexPrice, 650000); assert.equal(same.repriced.length, 0);
  const moved = listing.mergeRemote([l], [{ id: 5, price: 300000, title: 'Mirage', description: 'x' }]);
  assert.equal(l.price, 300000); assert.deepEqual(moved.repriced, [l]);
});
