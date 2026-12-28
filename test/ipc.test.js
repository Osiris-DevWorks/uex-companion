'use strict';
// Loads the real main.js against a stubbed `electron` module and drives the IPC handlers end to end
// (validation -> payload -> HTTP request to UEX, with fetch stubbed). Real Electron is not required.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), Module = require('module');

const handlers = {}; const sent = [];
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'uexl-ipc-'));
const stub = {
  app: { whenReady: () => ({ then: (f) => { global.__ready = f; } }), on() {}, quit() {}, getPath: () => userData, getVersion: () => '0.0.0', isPackaged: false },
  BrowserWindow: class { constructor() { this.webContents = { send: (...a) => sent.push(a), setWindowOpenHandler() {}, on() {} }; } setMenuBarVisibility() {} loadFile() {} static getAllWindows() { return [1]; } },
  ipcMain: { handle: (n, f) => { handlers[n] = f; } },
  dialog: {}, shell: { openExternal: async () => true, openPath: async () => '' },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('E' + Buffer.from(s).toString('base64')), decryptString: (b) => Buffer.from(b.toString().slice(1), 'base64').toString() },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
};
const orig = Module._load;
Module._load = function (req, ...r) { return req === 'electron' ? stub : orig.call(this, req, ...r); };
require('../src/main/main.js'); global.__ready();
Module._load = orig;

const call = (n, a) => handlers[n]({}, a);
const L = require('../src/core/listing');

test('all expected IPC handlers are registered', () => {
  for (const n of ['store:load', 'creds:set', 'creds:test', 'listing:preview', 'listing:post', 'listing:repost', 'listing:delete', 'catalog:sync', 'market:observations', 'imagegen:generate', 'open:external', 'csv:exportListings', 'image:data', 'image:cutout', 'image:saveComposite', 'assets:info', 'open:assetFolder', 'log:get', 'live:fetchMine', 'image:download', 'image:enhance', 'image:crop', 'open:reveal', 'market:averages', 'log:error', 'open:logFile', 'market:tierPrices', 'market:stats', 'market:materialListings', 'market:materialPrices', 'store:saveDrafts', 'craft:search', 'craft:blueprint', 'live:negotiations', 'deals:messages', 'deals:listingsGone', 'deals:terms', 'deals:send', 'live:setStock', 'market:commodityPrices', 'blueprints:scan', 'image:import', 'wiki:imageSearch', 'wiki:imageFetch', 'update:check', 'update:download', 'update:install', 'update:openRelease'])
    assert.ok(handlers[n], n);
});

test('credentials: renderer only sees booleans, never the secret', async () => {
  const r = await call('creds:set', { token: 'TOP-SECRET-TOKEN', secret: 'x'.repeat(40) });
  assert.deepEqual(r.data, { token: true, secret: true, openai: false, encrypted: true });
  const loaded = JSON.stringify(await call('store:load'));
  assert.ok(!loaded.includes('TOP-SECRET-TOKEN'));
});

test('post: validation errors block the request; valid post hits UEX with auth + sandbox flag', async () => {
  const reqs = [];
  global.fetch = async (url, init) => { reqs.push({ url, init }); return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: { id_listing: 77, url: 'https://uexcorp.space/x' } }) }; };
  const bad = L.newListing({ tableKey: 'crossbow', price: 850000 });
  let r = await call('listing:post', { listing: bad, production: false });
  assert.equal(r.ok, false); assert.match(r.error, /Category is required/); assert.equal(reqs.length, 0);

  const good = L.newListing({ tableKey: 'crossbow', price: 850000, id_category: 9, id_item: 5819, title: 'Novian' });
  r = await call('listing:post', { listing: good, production: false });
  assert.equal(r.ok, true); assert.equal(r.data.id_listing, 77);
  const body = JSON.parse(reqs[0].init.body);
  assert.equal(body.is_production, 0); assert.equal(reqs[0].init.headers.Authorization, 'Bearer TOP-SECRET-TOKEN');
  assert.equal(reqs[0].init.headers['secret-key'], 'x'.repeat(40));
  const log = (await call('store:load')).data.log; assert.equal(log[0].id_listing, 77);
});

test('repost goes through post-first, then DELETE with matching environment', async () => {
  const reqs = [];
  global.fetch = async (url, init) => { reqs.push({ url, init }); return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: { id_listing: 78 } }) }; };
  const good = L.newListing({ tableKey: 'crossbow', price: 900000, id_category: 9, id_item: 5819 });
  const r = await call('listing:repost', { listing: good, oldId: 77, production: true });
  assert.equal(r.ok, true); assert.equal(r.data.order, 'post-first');
  assert.equal(JSON.parse(reqs[0].init.body).is_production, 1);
  assert.equal(reqs[1].init.method, 'DELETE'); assert.match(reqs[1].url, /id=77&is_production=1/);
});

test('open:external only allows https uexcorp links', async () => {
  assert.equal((await call('open:external', { url: 'https://uexcorp.space/marketplace' })).ok, true);
  assert.equal((await call('open:external', { url: 'https://evil.example.com/' })).ok, false);
  assert.equal((await call('open:external', { url: 'file:///etc/passwd' })).ok, false);
  // the one allowlisted OpenAI page (Settings link), but nothing else on that host
  assert.equal((await call('open:external', { url: 'https://platform.openai.com/api-keys' })).ok, true);
  assert.equal((await call('open:external', { url: 'https://platform.openai.com/login?next=https://evil.example.com' })).ok, false);
});

test('market observations tolerate field-name variants and drop unusable rows', async () => {
  global.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: [
    { id_item: 5, quality: 650, price: 1000 }, { id_item: 5, item_quality: 700, price_unit: 2000 }, { id_item: 5, quality: 0, price: 5 }, { id_item: 5, quality: 600 }] }) });
  const r = await call('market:observations', { idItem: 5 });
  assert.deepEqual(r.data.map(o => [o.quality, o.price]), [[650, 1000], [700, 2000]]);
});

test('log:get returns entries written after startup (the Post log view reads it fresh)', async () => {
  global.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: { id_listing: 80 } }) });
  const before = (await call('log:get')).data.length;
  await call('listing:post', { listing: L.newListing({ tableKey: 'crossbow', price: 1, id_category: 9 }), production: false });
  const log = (await call('log:get')).data;
  assert.equal(log.length, before + 1); assert.equal(log[0].id_listing, 80);
});

test('live:fetchMine asks /user for the account, then lists that username', async () => {
  const urls = [];
  global.fetch = async (url, init) => {
    urls.push({ url, init });
    const data = /\/user/.test(url) ? { id: 1, username: 'Osiris' } : [{ id: 9, title: 'x' }];
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data }) };
  };
  await call('creds:set', {}); // drops the shared lookup client, which captured an earlier test's fetch
  const r = await call('live:fetchMine');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.username, 'Osiris'); assert.equal(r.data.rows.length, 1);
  assert.match(urls[0].url, /\/user$/); assert.equal(urls[0].init.headers['secret-key'], 'x'.repeat(40));
  assert.match(urls[1].url, /\/marketplace_listings\?username=Osiris$/);
});

test('image:download only fetches UEX-hosted images and saves them into the listing folder', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uexl-dl-'));
  await call('store:saveSettings', { settings: { assetsDir: root } });
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  global.fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => jpg.buffer.slice(jpg.byteOffset, jpg.byteOffset + jpg.length) });
  const r = await call('image:download', { url: 'https://cdn.uexcorp.space/x/a.jpg', folder: 'ndb30', name: 'uex-7-1' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.path, path.join(root, 'ndb30', 'uex-7-1.jpg'));
  assert.equal((await call('image:download', { url: 'https://evil.example.com/a.jpg', folder: 'ndb30', name: 'x' })).ok, false);
  assert.equal((await call('image:download', { url: 'http://uexcorp.space/a.jpg', folder: 'ndb30', name: 'x' })).ok, false);
  await call('store:saveSettings', { settings: { assetsDir: '' } });
});

test('image:import saves pasted / dropped images into the listing folder and refuses non-images', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uexl-imp-'));
  await call('store:saveSettings', { settings: { assetsDir: root } });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const r = await call('image:import', { folder: 'ndb30', sub: 'sources', source: true, files: [{ name: 'My Paste.png', dataUrl: 'data:image/png;base64,' + png.toString('base64') }] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data[0].path, path.join(root, 'ndb30', 'sources', 'my-paste.png'));
  const bad = await call('image:import', { folder: 'ndb30', files: [{ name: 'x', dataUrl: 'data:text/plain;base64,' + Buffer.from('hello').toString('base64') }] });
  assert.equal(bad.ok, false);
  await call('store:saveSettings', { settings: { assetsDir: '' } });
});

test('image:crop saves a cropped copy next to its source; tiny or missing crops are refused', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uexl-crop-'));
  await call('store:saveSettings', { settings: { assetsDir: root } });
  const sharp = require('sharp');
  fs.mkdirSync(path.join(root, 'helmet'));
  const src = path.join(root, 'helmet', 'uex-1-1.png');
  await sharp({ create: { width: 240, height: 240, channels: 3, background: '#802020' } }).png().toFile(src);
  const r = await call('image:crop', { path: src, folder: 'helmet', rect: { x: 12.4, y: 10, w: 216, h: 170 } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.path, path.join(root, 'helmet', 'uex-1-1-crop.png'));
  // a JPEG source stays JPEG, so enhancement can still pick the JPEG-aware model
  const jsrc = path.join(root, 'helmet', 'thumb.jpg');
  await sharp({ create: { width: 240, height: 240, channels: 3, background: '#802020' } }).jpeg().toFile(jsrc);
  const jr = await call('image:crop', { path: jsrc, folder: 'helmet', rect: { x: 10, y: 10, w: 200, h: 160 } });
  assert.equal(path.extname(jr.data.path), '.jpg'); assert.equal((await sharp(jr.data.path).metadata()).format, 'jpeg');
  const m = await sharp(r.data.path).metadata(); assert.deepEqual([m.width, m.height], [216, 170]);
  assert.equal((await call('image:crop', { path: src, folder: 'helmet', rect: { x: 0, y: 0, w: 3, h: 3 } })).ok, false);
  assert.equal((await call('image:crop', { path: path.join(root, 'nope.png'), folder: 'helmet', rect: { x: 0, y: 0, w: 50, h: 50 } })).ok, false);
  assert.equal((await call('open:reveal', { path: path.join(root, 'nope.png') })).ok, false);
  await call('store:saveSettings', { settings: { assetsDir: '' } });
});

test('failed IPC calls and renderer reports land in app.log', async () => {
  const logFile = (await call('store:load')).data.logFile;
  assert.equal(logFile, path.join(userData, 'app.log'));
  await call('image:crop', { path: path.join(userData, 'missing.png'), folder: 'x', rect: { x: 0, y: 0, w: 50, h: 50 } });
  await call('log:error', { source: 'toast', message: 'Could not save', context: { token: 'LEAK' } });
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const crop = lines.filter((l) => l.source === 'ipc:image:crop').pop(); // earlier tests log crop errors too
  assert.ok(crop && /Image not found/.test(crop.message) && crop.context.folder === 'x');
  const toast = lines.find((l) => l.source === 'renderer:toast');
  assert.ok(toast && toast.message === 'Could not save' && toast.context.token === '[redacted]');
});

test('listing:delete treats "not found" as already deleted; other errors still fail', async () => {
  global.fetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ status: 'listing_not_found', data: [] }) });
  const r = await call('listing:delete', { id: 177981, production: true });
  assert.equal(r.ok, true); assert.equal(r.data.alreadyGone, true);
  global.fetch = async () => ({ ok: false, status: 403, text: async () => JSON.stringify({ status: 'invalid_secret_key' }) });
  assert.equal((await call('listing:delete', { id: 1, production: true })).ok, false);
});

test('wizard drafts persist in data.json and come back with store:load', async () => {
  const d = { id: 'Wabc', savedAt: '2026-10-23T18:00:00.000Z', title: 'Defiance Tactical Set', step: 2, state: { step: 2, l: { title: 'Defiance Tactical Set' }, sources: [{ path: 'x.png' }] } };
  assert.equal((await call('store:saveDrafts', { drafts: [d] })).ok, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(userData, 'data.json'), 'utf8'));
  assert.deepEqual(onDisk.wizardDrafts, [d]);
  assert.deepEqual((await call('store:load')).data.wizardDrafts, [d]);
  await call('store:saveDrafts', { drafts: 'junk' });
  assert.deepEqual((await call('store:load')).data.wizardDrafts, []);
});

test('deals:terms: a deal keeps the prices its listing advertised when first read', async () => {
  await call('creds:set', { token: 'T', secret: 'x'.repeat(40) });
  let price = 3000000, asked = 0;
  global.fetch = async (url) => {
    asked++; const id = Number(new URL(url).searchParams.get('id'));
    if (id === 92) return { ok: false, status: 500, text: async () => 'boom' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data: { id, price: 2200000, description: 'Uncommon (6xx): 2,200,000 aUEC\n\nRare (7xx): ' + price.toLocaleString('en-US') + ' aUEC' } }) };
  };
  const r = await call('deals:terms', { deals: [{ id: 1, idListing: 91 }, { id: 2, idListing: 92 }] });
  assert.equal(r.data[1].tiers[1].price, 3000000);
  assert.equal(2 in r.data, false, 'an unreadable listing is left out');
  const n = asked; price = 9000000;
  assert.equal((await call('deals:terms', { deals: [{ id: 1, idListing: 91 }] })).data[1].tiers[1].price, 3000000);
  assert.equal(asked, n, 'kept, not asked again');
  assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'data.json'), 'utf8')).dealTerms[1].price, 2200000);
  await call('deals:terms', { deals: [{ id: 3, idListing: 91 }], all: true });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(userData, 'data.json'), 'utf8')).dealTerms), ['3'], 'closed deals are forgotten');
});

test('deals:listingsGone: listings UEX no longer returns are gone; failed checks report nothing', async () => {
  await call('creds:set', { token: 'T', secret: 'x'.repeat(40) });
  const asked = [];
  global.fetch = async (url) => {
    const id = Number(new URL(url).searchParams.get('id')); asked.push(id);
    if (id === 3) return { ok: false, status: 500, text: async () => 'boom' };
    const data = id === 1 ? { id: 1, title: 'still here' } : id === 4 ? [{ id: 4 }] : [];
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data }) };
  };
  const r = await call('deals:listingsGone', { ids: [1, 2, 2, 3, 4, 0] });
  assert.deepEqual(r.data, { 2: true });
  const n = asked.length;
  const again = await call('deals:listingsGone', { ids: [1, 2] });
  assert.deepEqual(again.data, { 2: true });
  assert.equal(asked.length, n, 'cached: no new lookups within 30 minutes');
  const known = await call('deals:listingsGone', { ids: [2, 5], known: true });
  assert.deepEqual(known.data, { 2: true });
  assert.equal(asked.length, n, 'known: answers without calling UEX');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'data.json'), 'utf8')).goneListings, [2], 'remembered for the next start');
});

test('deals:listingsGone: when UEX hides all your listings, deals on your live ones stay', async () => {
  await call('creds:set', { token: 'T', secret: 'x'.repeat(40) });
  const before = (await call('store:load')).data.listings;
  const post = (id, more) => ({ id: 'h' + id, posted: [Object.assign({ id_listing: id, production: true, expires: Date.now() + 86400000 }, more)] });
  await call('store:saveListings', { listings: [post(301), post(302, { expires: Date.now() - 1000 }), post(304)] });
  let mine = [];
  global.fetch = async (url) => {
    const u = new URL(url);
    const data = u.pathname.endsWith('/user') ? { username: 'me' } : u.searchParams.get('username') ? mine : false;
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', data }) };
  };
  const r = await call('deals:listingsGone', { ids: [301, 302, 303] });
  assert.deepEqual(r.data, { 302: true, 303: true }, 'the live one stays; expired and unknown ones are gone');
  const t = await call('deals:terms', { deals: [{ id: 9, idListing: 301 }] });
  assert.equal(9 in t.data, false, 'a hidden listing\'s prices count as unread, not as none advertised');
  const now = Date.now; Date.now = () => now() + 120000;
  try {
    mine = [{ id: 999 }];
    assert.deepEqual((await call('deals:listingsGone', { ids: [304] })).data, { 304: true }, 'others of yours are shown: this one was deleted');
  } finally { Date.now = now; }
  await call('store:saveListings', { listings: before });
});
