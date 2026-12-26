/* Development-only fake bridge, active ONLY when the page is opened with ?mock=1 (never in the packaged app,
 * where preload.js provides the real bridge). Lets the UI be exercised in a plain browser. */
(function () {
  'use strict';
  if (window.bridge || !/[?&]mock=1/.test(location.search)) return;
  let nextId = 9000;
  const db = { settings: { production: true, clientVersion: '', perMinute: 100, imageModel: 'gpt-image-1', confirmProduction: true, assetsDir: '', storeFooter: UEX.listing.STORE_FOOTER, tourSeen: /[?&]tour=1/.test(location.search) ? 0 : 99 }, listings: [], tables: {}, log: [] };
  const catalog = { categories: [{ id: 12, name: 'Weapons - Crossbows' }, { id: 20, name: 'Power Plants' }],
    items: [{ id: 5819, name: 'Novian Crossbow', id_category: 12 }, { id: 6842, name: 'Nighthunter Crossbow', id_category: 12 }, { id: 1774, name: 'JS-300', id_category: 20 }, { id: 47, name: 'NDB-30 Repeater', id_category: 14 }] };
  const ok = (data) => Promise.resolve({ ok: true, data });
  const err = (error) => Promise.resolve({ ok: false, error });
  window.__mockCalls = [];
  const rec = (n, a) => { window.__mockCalls.push({ n, a: JSON.parse(JSON.stringify(a || {})) }); };
  window.bridge = {
    load: () => ok({ settings: db.settings, listings: db.listings, customTables: db.tables, wizardDrafts: db.drafts || [], catalogMeta: { items: catalog.items.length, fetchedAt: Date.now() }, creds: { token: true, secret: true, openai: false, encrypted: true }, log: db.log, dataDir: '/mock', version: 'mock', assets: { root: '/mock/assets', template: '' } }),
    saveListings: (a) => { db.listings = a.listings; return ok(true); },
    log: () => ok(db.log.slice()),
    saveSettings: (a) => { Object.assign(db.settings, a.settings); return ok(db.settings); },
    saveTables: (a) => { db.tables = a.tables; return ok(true); },
    saveDrafts: (a) => { rec('saveDrafts', { n: a.drafts.length }); db.drafts = a.drafts; return ok(true); },
    setCreds: () => ok({ token: true, secret: true, openai: false, encrypted: true }),
    testCreds: () => ok({ username: 'mockuser' }),
    catalog: () => ok(catalog), catalogCategories: () => ok(catalog.categories), catalogItemsFor: () => ok([]),
    catalogSync: () => ok({ categories: 2, items: 4 }), onCatalogProgress: () => {},
    updateCheck: () => ok({ available: false, current: '0.0.0', canInstall: false, dev: true }), updateDownload: () => ok(true),
    updateInstall: () => ok(true), updateOpenRelease: () => ok(true), onUpdateProgress: () => {},
    observations: (a) => { rec('observations', a); const o = []; [['a', 100], ['b', 900]].forEach(([it, p]) => { o.push({ item: it, quality: 550, price: p }, { item: it, quality: 650, price: p * 1.5 }, { item: it, quality: 750, price: p * 2.2 }); }); return ok(o); },
    setStock: (a) => { rec('setStock', a); return ok({ id: a.id, in_stock: a.in_stock, is_sold_out: a.in_stock ? 0 : 1 }); },
    fetchMyListings: () => ok({ username: 'mockuser', rows: [
      { id: 7001, slug: 'novian-crossbow-q500-AbC123xyz', title: 'Novian Crossbow - Q500-599 price - multipliers in description', description: 'Listed price is for quality 500-599.', id_category: 12, id_item: 5819, operation: 'sell', type: 'item', unit: 'unit', currency: 'UEC', price: 850000, hours_expiration: 720, date_added: Math.floor(Date.now() / 1000) - 86400, date_expiration: Math.floor(Date.now() / 1000) + 29 * 86400, photos: '[]' },
    ] }),
    negotiations: () => { const now = Math.floor(Date.now() / 1000), day = 86400; const n = (id, price, deal, closedDaysAgo, extra) => Object.assign({ id: id, id_listing: 9001, listing_title: 'NDB-30 Repeater - Q500-599 price - multipliers in description', price: String(price), deal_value: deal, is_listing_advertiser: 1, hash: 'h' + id, advertiser_username: 'mockuser', advertiser_name: 'Mock User', client_username: 'buyer' + id, client_name: 'Buyer ' + id, date_modified: now - id * 3600, date_added: now - ((closedDaysAgo || 0) + 1) * day, date_closed: closedDaysAgo != null ? now - closedDaysAgo * day : 0, date_closed_client: 0, date_hidden: 0, date_hidden_client: 0 }, extra || {});
      return ok([n(1, 400000, 400000, 2), n(2, 400000, 2400000, 4), n(3, 400000, null, 6), n(4, 400000, 5800000, 9), n(5, 400000, 390000, 12), n(6, 400000, null, null), n(7, 400000, null, null, { date_hidden_client: now - 3 * day }), n(8, 400000, 380000, 40), n(9, 900000, null, null)]); },
    dealListingsGone: (a) => { rec('dealListingsGone', a); return ok({}); },
    dealTerms: (a) => { rec('dealTerms', a); const out = {}; a.deals.forEach((d) => { out[d.id] = window.__mockTerms || null; }); return ok(out); },
    dealMessages: (a) => { const now = Math.floor(Date.now() / 1000); const id = Number(String(a.hash).slice(1)) || a.id;
      const m = (i, who, text, mins, read) => ({ id: id * 10 + i, id_negotiation: id, event: null, message: text, user_username: who, user_name: who === 'mockuser' ? 'Mock User' : 'Buyer ' + id, date_added: now - mins * 60, date_read: read ? now : 0 });
      return ok(id === 6 ? [m(1, 'buyer6', 'Hi, is the Q700 one still available?', 300, true), m(2, 'mockuser', 'Yes, 1.2M for 700-799.', 240, true), m(3, 'buyer6', 'Can you do 1.1M? I can meet at Area18 tonight.', 30, false)] : id === 9 ? [m(1, 'buyer9', 'Interested in a Q800.', 9000, true), m(2, 'mockuser', 'Sure, 2.4M for 800-899. When can you meet?', 7200, true)] : []); },
    materialListings: (a) => ok([
      { id: 501, slug: 'titanium-959q-x1', title: 'Titanium (959Q)', seller: 'Miner One', price: 10000000, currency: 'UEC', unit: 'scu', location: 'Area18', quality: 959, inStock: 3, added: Date.now() - 86400000 },
      { id: 502, slug: 'titanium-cheap-x2', title: 'Titanium 420q', seller: 'Miner Two', price: 900000, currency: 'UEC', unit: 'scu', location: '', quality: 420, inStock: null, added: Date.now() - 3 * 86400000 },
      { id: 503, slug: 'titanium-noq-x3', title: 'Titanium bulk', seller: 'Miner Three', price: 400000, currency: 'UEC', unit: 'scu', location: 'Lorville', quality: 0, inStock: null, added: Date.now() - 5 * 86400000 }]),
    materialPrices: (a) => { const now = Date.now(), day = 86400000, r = (id, op, q, price, unit, extra) => Object.assign({ id: id, slug: 'mat-' + id, title: 'Material Q' + q, op: op, soldOut: false, price: price, currency: 'UEC', unit: unit || 'scu', quality: q, updated: now - day }, extra || {});
      return ok([r(1, 'sell', 520, 9000), r(2, 'sell', 560, 11000), r(3, 'sell', 590, 12500, '', { soldOut: true }), r(4, 'buy', 540, 7000), r(5, 'sell', 650, 16000), r(6, 'sell', 830, 40000), r(7, 'sell', 880, 52000),
        r(8, 'sell', 960, 150000), r(9, 'sell', 540, 1), r(10, 'sell', 600, 400000, '', { updated: now - 60 * day }), r(11, 'sell', 0, 8000), r(12, 'sell', 700, 30, 'cscu')]); },
    sendDealMessage: (a) => { rec('sendDealMessage', a); return ok({ id_message: 999 }); },
    commodityPrices: () => ok({ at: Date.now(), prices: { Titanium: 8144, Gold: 28742, Lindinium: 47443, Stileron: 137414, Quantainium: 148919, Tungsten: 10342, Aslarite: 5100, Iron: 380 } }),
    downloadImage: () => err('mock: no downloads'),
    importImages: (a) => { rec('importImages', { n: a.files.length, folder: a.folder, sub: a.sub }); return ok(a.files.map((f, i) => ({ path: '/mock/assets/' + a.folder + '/' + (a.sub ? a.sub + '/' : '') + (f.name || 'pasted-' + i) + '.png', bytes: f.dataUrl.length, thumb: f.dataUrl }))); },
    wikiImageSearch: (a) => { rec('wikiImageSearch', a); const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='; return ok([
      { page: a.query, pageUrl: 'https://starcitizen.tools/X', file: 'AD6B.jpg', descUrl: 'https://starcitizen.tools/File:AD6B.jpg', url: 'https://media.starcitizen.tools/a.jpg', license: 'CC BY-SA 4.0', artist: 'Some Wiki Editor', nonCommercial: false, preview: px },
      { page: a.query + ' (concept)', pageUrl: 'https://starcitizen.tools/Y', file: 'Concept.png', descUrl: 'https://starcitizen.tools/File:Concept.png', url: 'https://media.starcitizen.tools/b.png', license: 'CC BY-NC-SA 2.0', artist: '', nonCommercial: true, preview: px }]); },
    wikiImageFetch: (a) => { rec('wikiImageFetch', a); return ok({ path: '/mock/assets/' + a.folder + '/' + (a.sub ? a.sub + '/' : '') + a.file, bytes: 1000, thumb: '' }); },
    averages: () => ok([]),
    marketStats: (a) => { const now = Date.now() / 1000, d = 86400; const hot = a.idItem % 2 === 0;
      return ok(UEX.margin.marketStats([0, 1, 2, 3].map((i) => ({ operation: 'sell', is_sold_out: hot && i < 2 ? 1 : 0, date_added: now - (hot ? 5 : 40) * d, user_username: 'other', price: 700000 + i * 150000, title: 'Q' + (550 + i * 100) })).concat(hot ? [{ operation: 'buy', user_username: 'b1', price: 0, title: 'WTB it', description: 'paying 900k each', slug: 'wtb-a' }, { operation: 'buy', user_username: 'b2', price: 100000, title: 'WTB cheap', slug: 'wtb-b' }, { operation: 'buy', user_username: 'b3', price: 2000000, title: 'WTB 2x', slug: 'wtb-c' }] : []),
        [{ tier: 2, avg: 820000, week: 800000, month: 810000, count: 3 }, { tier: 4, avg: 1900000, week: null, month: 1850000, count: 1 }],
        { quality: (r) => UEX.pricing.parseQuality(r.title) || 0 })); },
    tierPrices: () => ok([{ tier: 2, avg: 820000, week: 800000, month: 810000, count: 3 }, { tier: 4, avg: 1900000, week: null, month: 1850000, count: 1 }]),
    scanBlueprints: () => ok({ at: Date.now(), dataDir: '/mock/Smart Citizen', channel: 'LIVE', owned: 4, notIndexed: 1, rows: [
      { name: 'JS-300', blueprint: 'bp_craft_powr_amrs_s01_js300_scitem', category: 'Power Plants', type: 'Power plant', size: '1', grade: 'A', cls: 'Military', manufacturer: 'Amon & Reese Co.', component: true },
      { name: 'NDB-30 Repeater', blueprint: '', category: '', type: '', size: '', grade: '', cls: '', manufacturer: '', component: false },
      { name: 'Novian Crossbow', blueprint: 'bp_craft_novian', category: 'Crossbow', type: 'Crossbow', size: '', grade: '', cls: '', manufacturer: '', component: false },
      { name: 'Rampart', blueprint: 'bp_craft_shld_basl_s02_rampart_scitem', category: 'Shields', type: 'Shield generator', size: '2', grade: 'A', cls: 'Industrial', manufacturer: 'Basilisk', component: true }] }),
    craftSearch: (a) => { rec('craftSearch', a); return ok([{ id: 3518, name: 'NDB-30 Repeater', category: 'Vehiclegear / Weapons / Ballistic' }, { id: 3537, name: 'Novian Crossbow', category: 'Weapons' }]); },
    craftBlueprint: (a) => ok({ id: a.id, name: a.id === 3537 ? 'Novian Crossbow' : 'NDB-30 Repeater', version: 'LIVE-mock',
      slots: [{ name: 'REINFORCED FRAME', material: 'Titanium', quantity: 1.16, unit: 'scu' }, { name: 'ELECTRONICS', material: 'Gold', quantity: 0.4, unit: 'scu' }, { name: 'RADIATOR', material: 'Lindinium', quantity: 0.23, unit: 'scu' }], effects: [
      { stat: 'Integrity', qmin: 0, qmax: 1000, atMin: 0.9, atMax: 1.1, type: 'multiplicative', slot: 0 },
      { stat: 'Impact Force', qmin: 0, qmax: 1000, atMin: 0.95, atMax: 1.05, type: 'multiplicative', slot: 1 },
      { stat: 'Impact Force', qmin: 0, qmax: 1000, atMin: 0.95, atMax: 1.05, type: 'multiplicative', slot: 2 }] }),
    importObservations: () => ok([]), pickImage: () => ok([]), thumb: () => ok(null),
    enhance: () => err('mock: no enhancement in the browser'), onEnhanceProgress: () => {},
    crop: () => err('mock: no cropping in the browser'), revealFile: () => ok(true),
    imageData: () => ok(null), cutout: () => err('mock: no background removal in the browser'), onCutoutProgress: () => {},
    saveComposite: (a) => { rec('saveComposite', { folder: a.folder, name: a.name }); return ok({ path: '/mock/assets/' + a.folder + '/' + a.name + '.png', bytes: a.dataUrl.length, thumb: a.dataUrl }); },
    assetsInfo: () => ok({ root: '/mock/assets', template: '' }), openAssetFolder: () => ok(true),
    logError: (a) => { rec('logError', a); return ok(true); }, openLogFile: () => ok(true),
    preview: (a) => { rec('preview', a); const L = UEX.listing; const p = L.buildPayload(a.listing, { production: a.production, storeFooter: db.settings.storeFooter }); const v = L.validate(a.listing, { storeFooter: db.settings.storeFooter }); return ok({ errors: v.errors, warnings: v.warnings, payload: L.redact(p) }); },
    post: (a) => { rec('post', a); const v = UEX.listing.validate(a.listing); if (v.errors.length) return err('Fix before posting: ' + v.errors.join(' ')); const id = nextId++; db.log.unshift({ at: new Date().toISOString(), action: 'post', production: a.production, listing: a.listing.label, id_listing: id, price: a.listing.price }); return ok({ id_listing: id, url: 'https://uexcorp.space/marketplace/item/info/' + id }); },
    repost: (a) => { rec('repost', a); const id = nextId++; return ok({ deleted: true, deleteError: null, order: 'post-first', created: { id_listing: id, url: 'https://uexcorp.space/marketplace/item/info/' + id } }); },
    del: (a) => { rec('del', a); return ok(true); },
    exportListings: () => ok('/mock/out.csv'), importListings: () => ok(null), saveText: () => ok('/mock/x.txt'),
    genImage: () => err('mock'), editImage: () => err('mock'), openExternal: () => ok(true), openDataDir: () => ok(true),
  };
})();
