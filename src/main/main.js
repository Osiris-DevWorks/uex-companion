'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const { Store } = require('./store');
const { readForUpload, sniff, MAX: MAX_UPLOAD } = require('./image');
const imagegen = require('./imagegen');
const cutout = require('./cutout');
const enhance = require('./enhance');
const { Logger } = require('./logger');
const templateLayers = require('./template');
const { CraftClient } = require('./craft');
const wiki = require('./wiki');
const smartCitizen = require('./smartcitizen');
const updater = require('./updater');

// The app was called UEX Lister until v1.7.0. Keep using its data folder (listings, encrypted credentials, the
// downloaded background-removal model) when it exists, so the rename loses nothing: %APPDATA%\uex-lister in
// development, %APPDATA%\UEX Lister in an installed build.
const LEGACY_USER_DATA = ['uex-lister', 'UEX Lister'].map((n) => path.join(app.getPath('appData'), n)).find((p) => fs.existsSync(p));
if (LEGACY_USER_DATA) app.setPath('userData', LEGACY_USER_DATA);

// Every error ends up in <userData>/app.log: failed IPC calls (below in handle()), main-process crashes, renderer
// crashes / console errors / error toasts (reported through log:error). Read it when diagnosing user reports.
const logger = new Logger(app.getPath('userData'));
process.on('uncaughtException', (e) => { logger.error('main:uncaughtException', e); });
process.on('unhandledRejection', (r) => { logger.error('main:unhandledRejection', r instanceof Error ? r : new Error(String(r))); });
const { UexClient } = require('../core/client');
const listingLib = require('../core/listing');
const pricingLib = require('../core/pricing');
const marginLib = require('../core/margin');
const valuationLib = require('../core/valuation');
const csv = require('../core/csv');
const dealsLib = require('../core/deals');

let win, store;

function client() {
  const s = store.data.settings;
  return new UexClient({ token: store.secret('token'), secret: store.secret('secret'), clientVersion: s.clientVersion, perMinute: s.perMinute });
}

// sc-craft.tools client (caches the game version it reads blueprints for)
let craftClient = null;
function crafts() { return craftClient || (craftClient = new CraftClient()); }

// One shared client for public lookups so the rate limiter spans all calls.
let shared = null;
function lookups() {
  const s = store.data.settings;
  if (!shared || shared._sig !== [store.secret('token'), s.clientVersion, s.perMinute].join('|')) {
    shared = client(); shared._sig = [store.secret('token'), s.clientVersion, s.perMinute].join('|');
  }
  return shared;
}

// The UEX username behind the secret key, looked up once per credential set ('' if unavailable).
let myName = null;
async function myUsername(c) {
  if (myName === null) { try { const me = await c.me(); myName = (me && me.username) || ''; } catch (e) { myName = ''; } }
  return myName;
}

function fail(e) { return { ok: false, error: e && e.message ? e.message : String(e), code: e && e.code }; }
function handle(name, fn) {
  ipcMain.handle(name, async (_e, arg) => {
    // calls that take long are logged, so a screen that seems stuck can be traced in app.log
    const t0 = Date.now();
    const slow = () => { const ms = Date.now() - t0; if (ms > 10000 && logger.warn) logger.warn('ipc:' + name, 'Slow: took ' + Math.round(ms / 1000) + ' s', arg); };
    try { const data = await fn(arg || {}); slow(); return { ok: true, data: data }; } catch (e) { slow(); logger.error('ipc:' + name, e, arg); return fail(e); }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1000, minHeight: 650, backgroundColor: '#1A1F2E', title: 'UEX Companion',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, d) => logger.error('renderer:gone', new Error('Window process ended: ' + d.reason), d));
  win.webContents.on('preload-error', (_e, p, err) => logger.error('renderer:preload', err, { path: p }));
  // Console errors (CSP violations, failed loads...). Uncaught exceptions are skipped here: the window reports those
  // itself with a stack trace (app.js).
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3 && !/^Uncaught/.test(message)) logger.error('renderer:console', new Error(message), { line: line, source: sourceId });
  });
}

function imageThumb(file) {
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return '';
  const { width } = img.getSize();
  return (width > 480 ? img.resize({ width: 480 }) : img).toDataURL();
}

// ---------- listing asset folders ----------
// Each listing keeps its images in <assets root>/<listing.assetFolder>/ (sources/ and cutouts/ inside);
// the shared template is <assets root>/template.png. In development the root is the repo's assets/ folder.
const BUNDLED_TEMPLATE = path.join(__dirname, '..', '..', 'assets', 'template.png');
function assetsRoot() {
  const s = store.data.settings.assetsDir;
  if (s) return s;
  if (!app.isPackaged) return path.join(__dirname, '..', '..', 'assets');
  const legacy = path.join(app.getPath('documents'), 'UEX Lister'); // the folder's name before the rename
  return fs.existsSync(legacy) ? legacy : path.join(app.getPath('documents'), 'UEX Companion');
}
function templatePath() {
  const p = path.join(assetsRoot(), 'template.png');
  return fs.existsSync(p) ? p : BUNDLED_TEMPLATE;
}
function listingDir(folder, sub) {
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(folder || '')) throw new Error('Invalid asset folder name: use lower-case letters, digits and dashes.');
  const d = sub ? path.join(assetsRoot(), folder, sub) : path.join(assetsRoot(), folder);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function uniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext), i = 2;
  while (fs.existsSync(p)) p = path.join(dir, base + '-' + i++ + ext);
  return p;
}
const sniffAny = (b) => sniff(b) || (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null);
/** Writes image bytes into `dir`: PNG/JPG kept as they are, WebP kept for source images and converted to PNG for the
 *  gallery (UEX takes JPG/PNG only, at most 10 MB). Returns { path, bytes, thumb }. */
async function saveImageBuffer(buf, name, dir, source) {
  let mime = sniffAny(buf);
  if (!mime) throw new Error((name || 'That') + ' is not a PNG, JPG or WebP image.');
  if (mime === 'image/webp' && !source) { buf = await require('sharp')(buf).png().toBuffer(); mime = 'image/png'; }
  if (!source && buf.length > MAX_UPLOAD) throw new Error('Image is ' + (buf.length / 1048576).toFixed(1) + ' MB; UEX allows at most 10 MB.');
  const ext = mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : '.webp';
  const p = uniquePath(dir, listingLib.slug(String(name).replace(/\.[^.]+$/, '')) || 'image', ext);
  fs.writeFileSync(p, buf);
  return { path: p, bytes: buf.length, thumb: imageThumb(p) };
}
/** Copies `file` into `dir` unless it already lives there; returns the path to use. */
function copyInto(file, dir) {
  if (path.resolve(path.dirname(file)) === path.resolve(dir)) return file;
  const ext = path.extname(file);
  const dest = uniquePath(dir, path.basename(file, ext), ext);
  fs.copyFileSync(file, dest);
  return dest;
}
/** Assets root, template, and the template split into frame / grid layers (null layers: draw the flat template). */
async function assetsInfo() {
  const template = templatePath();
  let layers = null;
  try { layers = await templateLayers.layersFor(template, path.join(store.dir, 'template-layers')); }
  catch (e) { logger.warn('template:layers', e, { template: template }); }
  return { root: assetsRoot(), template: template, layers: layers };
}

/** Derived images (enhanced, cropped) go next to their source when it is inside the assets root, else into the listing folder. */
function derivedDir(src, folder) {
  const root = path.resolve(assetsRoot()) + path.sep;
  return path.resolve(src).startsWith(root) ? path.dirname(src) : listingDir(folder);
}
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

function register() {
  updater.register(handle, { app: app, logger: logger, getWin: () => win });
  // ---------- state ----------
  handle('store:load', async () => ({
    settings: store.data.settings, listings: store.data.listings, customTables: store.data.customTables, wizardDrafts: store.data.wizardDrafts,
    catalogMeta: { fetchedAt: store.data.catalog.fetchedAt, items: store.data.catalog.items.length },
    creds: store.credStatus(), log: store.data.log.slice(0, 200), dataDir: store.dir, logFile: logger.file, version: app.getVersion(),
    assets: await assetsInfo(),
  }));
  handle('assets:info', () => assetsInfo());
  handle('log:get', () => store.data.log.slice(0, 500));
  handle('store:saveListings', (a) => { store.data.listings = a.listings; store.save(); return true; });
  handle('store:saveSettings', (a) => { Object.assign(store.data.settings, a.settings); store.save(); shared = null; return store.data.settings; });
  handle('store:saveTables', (a) => { store.data.customTables = a.tables; store.save(); return true; });
  handle('store:saveDrafts', (a) => { store.data.wizardDrafts = Array.isArray(a.drafts) ? a.drafts : []; store.save(); return true; });
  handle('creds:set', (a) => { store.setCreds(a); shared = null; myName = null; return store.credStatus(); });
  // First-run tutorial: checks the saved token + secret key against UEX (GET /user) and returns only the username.
  handle('creds:test', async () => { const me = await lookups().me(); myName = (me && me.username) || ''; return { username: myName }; });

  // ---------- catalog ----------
  handle('catalog:get', () => ({ categories: store.data.catalog.categories, items: store.data.catalog.items }));
  handle('catalog:categories', async () => {
    const cats = await lookups().categories('item');
    store.data.catalog.categories = cats; store.save(); return cats;
  });
  handle('catalog:itemsFor', async (a) => {
    const items = await lookups().items(a.idCategory);
    const keep = store.data.catalog.items.filter((i) => i.id_category !== a.idCategory);
    store.data.catalog.items = keep.concat(items.map((i) => ({ id: i.id, name: i.name, id_category: i.id_category, company_name: i.company_name, size: i.size })));
    store.save();
    return store.data.catalog.items.filter((i) => i.id_category === a.idCategory);
  });
  handle('catalog:sync', async () => {
    const c = lookups();
    const cats = await c.categories('item');
    store.data.catalog.categories = cats;
    const all = [];
    let failed = 0;
    for (let i = 0; i < cats.length; i++) {
      win && win.webContents.send('catalog:progress', { done: i, total: cats.length, name: cats[i].name });
      try {
        const items = await c.items(cats[i].id);
        items.forEach((it) => all.push({ id: it.id, name: it.name, id_category: it.id_category, company_name: it.company_name, size: it.size }));
      } catch (e) {
        // keep what we had for this category: a sync during a UEX outage must not empty the catalog
        logger.warn('catalog:sync', e, { category: cats[i].name, id: cats[i].id });
        failed++;
        (store.data.catalog.items || []).forEach((it) => { if (it.id_category === cats[i].id) all.push(it); });
      }
    }
    store.data.catalog.items = all; store.data.catalog.fetchedAt = Date.now(); store.save();
    win && win.webContents.send('catalog:progress', { done: cats.length, total: cats.length, name: '' });
    return { categories: cats.length, items: all.length, failed: failed };
  });

  // ---------- backfill: your active listings on UEX ----------
  // GET /user (secret key) names the account; GET /marketplace_listings?username= returns its active, public
  // listings (max 100). Hidden listings and sandbox posts are not returned by UEX.
  handle('live:fetchMine', async () => {
    const c = lookups(); // carries token + secret key; rebuilt whenever credentials change
    const me = await c.me();
    if (!me || !me.username) throw new Error('UEX did not return a username for your secret key.');
    return { username: me.username, rows: await c.listings({ username: me.username }) };
  });
  // The user's negotiations (sales history) for "Sales at this price"; core/sales.js reads them.
  handle('live:negotiations', async () => lookups().negotiations());
  // Deals tab: which of the deals' listings UEX no longer returns (deleted; GET /marketplace_listings?id= comes back
  // empty). The website hides deals on those, so the tab does too (Amr 2026-12-17). A gone listing stays gone for the
  // session; one still there is re-checked after 30 minutes; a failed check reports nothing, so the deal stays.
  // Gone ones are remembered between starts (Amr 2026-12-25: the list was slow to appear) and checked again once per
  // start, so a listing UEX only hid for a while comes back. known: true answers from memory, without calling UEX.
  const listingSeen = {};
  (store.data.goneListings || []).forEach((id) => { listingSeen[id] = { gone: true, at: 0, old: true }; });
  // UEX can also hide a whole account's listings (2026-12-12 and 2026-12-27: none of Amr's 100 live listings came back,
  // and every open deal vanished from the tab). So a listing the app has as live is only gone while UEX still shows
  // others of yours; when it shows none, or cannot say, the deal stays.
  const livePost = (id) => store.data.listings.some((l) => (l.posted || []).some((p) => Number(p.id_listing) === id && p.production && (!p.expires || p.expires > Date.now())));
  let mineShown = null; // { at, shown: Promise<boolean> }, shared by the lookups of one round
  const myListingsShown = () => {
    if (!mineShown || Date.now() - mineShown.at > 60000) {
      mineShown = { at: Date.now(), shown: (async () => {
        const c = lookups(), name = await myUsername(c);
        if (!name) { myName = null; return false; } // asked again next time
        const rows = await c.listings({ username: name });
        return Array.isArray(rows) && rows.length > 0;
      })().catch((e) => { logger.warn('deals:listingsGone', e); return false; }) };
    }
    return mineShown.shown;
  };
  // Asks UEX for one listing and notes whether it is still there and the prices it advertises (terms: undefined when
  // the listing is hidden, so its prices could not be read).
  const seeListing = async (id) => {
    // ?id= answers with the listing itself (an object) when it exists, an empty list when it does not
    const d = await lookups().listings({ id: id }), rows = Array.isArray(d) ? d : d ? [d] : [];
    const row = rows.find((r) => r && Number(r.id) === id);
    if (!row && livePost(id) && !(await myListingsShown())) return (listingSeen[id] = { gone: false, at: Date.now() });
    return (listingSeen[id] = { gone: !row, at: Date.now(), terms: row ? dealsLib.advertised(row) : null });
  };
  handle('deals:listingsGone', async (a) => {
    const ids = Array.from(new Set(((a && a.ids) || []).map(Number).filter((n) => n > 0)));
    const now = Date.now(), todo = ids.filter((id) => { const c = listingSeen[id]; return !c || c.old || (!c.gone && now - c.at > 1800000); });
    for (let i = 0; i < todo.length && !(a && a.known); i += 4) {
      await Promise.all(todo.slice(i, i + 4).map(async (id) => {
        try { await seeListing(id); }
        catch (e) { logger.warn('deals:listingsGone', e, { id: id }); }
      }));
    }
    const gone = {}; ids.forEach((id) => {
      const c = listingSeen[id];
      // a remembered one the app has as live is shown until this start's check has confirmed it
      if (c && c.gone && !(c.old && livePost(id))) gone[id] = true;
    });
    // remember only what the open deals still use, so the list cannot grow forever
    const keep = Object.keys(gone).map(Number).sort((x, y) => x - y);
    if (todo.length && !(a && a.known) && JSON.stringify(keep) !== JSON.stringify(store.data.goneListings || [])) { store.data.goneListings = keep; store.save(); }
    return gone;
  });
  // The prices a deal was opened at (Amr 2026-12-26: "I need to honor the open deal prices"): what its UEX listing
  // advertises, read once per deal and kept, so repricing the listing here or editing it on UEX later does not change
  // them. a = { deals: [{ id, idListing }], all } -> { dealId: { price, tiers } | null }; a deal whose listing could not
  // be read is left out. all: true = these are all the open deals, so the others are forgotten.
  handle('deals:terms', async (a) => {
    const kept = store.data.dealTerms || (store.data.dealTerms = {}), out = {}; let changed = false;
    const deals = ((a && a.deals) || []).filter((d) => d && Number(d.id) > 0 && Number(d.idListing) > 0);
    for (let i = 0; i < deals.length; i += 4) {
      await Promise.all(deals.slice(i, i + 4).map(async (d) => {
        if (kept[d.id]) { out[d.id] = kept[d.id]; return; }
        try {
          const id = Number(d.idListing), s = listingSeen[id];
          const t = (s && s.terms !== undefined && Date.now() - s.at < 1800000 ? s : await seeListing(id)).terms;
          if (t === undefined) return; // hidden by UEX: could not be read
          out[d.id] = t; if (t) { kept[d.id] = t; changed = true; }
        } catch (e) { logger.warn('deals:terms', e, { id: d.id }); }
      }));
    }
    if (a && a.all && deals.length) Object.keys(kept).forEach((k) => { if (!deals.some((d) => String(d.id) === k)) { delete kept[k]; changed = true; } });
    if (changed) store.save();
    return out;
  });
  // Deals tab: one deal's messages, and a reply. The renderer confirms every reply with the user before calling this.
  handle('deals:messages', async (a) => lookups().negotiationMessages(a.hash ? { hash: a.hash } : { id_negotiation: a.id }));
  handle('deals:send', async (a) => {
    const body = dealsLib.replyPayload(a.deal || {}, a.message, a.production);
    const res = await lookups().sendNegotiationMessage(body);
    store.log({ action: 'deal message', production: body.is_production === 1, listing: (a.deal && a.deal.title) || '', id_negotiation: a.deal && a.deal.id, to: a.deal && a.deal.other, chars: body.message.length, auto: a.auto || undefined });
    return res;
  });
  // Mineral prices per SCU for production cost (core/valuation.js commodityPrices), cached for an hour.
  let commodityCache = null;
  handle('market:commodityPrices', async (a) => {
    if (!a.fresh && commodityCache && Date.now() - commodityCache.at < 3600000) return commodityCache;
    commodityCache = { at: Date.now(), prices: valuationLib.commodityPrices(await lookups().commodities()) };
    return commodityCache;
  });
  // Saves a listing photo from UEX into the listing folder, so a repost can send it as image_data.
  handle('image:download', async (a) => {
    const u = new URL(a.url);
    if (u.protocol !== 'https:' || !/(^|\.)uexcorp\.(space|uk)$/.test(u.hostname)) throw new Error('Only UEX-hosted images can be downloaded: ' + u.hostname);
    const res = await (globalThis.fetch)(u.toString());
    if (!res.ok) throw new Error('Image download failed: HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    const mime = sniff(buf);
    if (!mime) throw new Error('Downloaded file is not a JPG or PNG.');
    const p = uniquePath(listingDir(a.folder), listingLib.slug(a.name) || 'uex-image', mime === 'image/png' ? '.png' : '.jpg');
    fs.writeFileSync(p, buf);
    return { path: p, bytes: buf.length, thumb: imageThumb(p) };
  });

  // ---------- market data for fitting ----------
  // a = { idItem, excludeSelf? }. Most sellers leave UEX's quality field empty (0/null) and write it in the title
  // ("860Q", "Q500-599"), so the text is the fallback. Only UEC prices count. excludeSelf drops your own listings,
  // which would only echo the table you already use.
  handle('market:observations', async (a) => {
    const c = lookups();
    const rows = await c.listings({ id_item: a.idItem, operation: 'sell' });
    const me = a.excludeSelf ? await myUsername(c) : '';
    // Field names are read defensively; UEX may expose quality/price under slightly different keys.
    return rows.filter((r) => (!r.currency || r.currency === 'UEC') && !(me && r.user_username === me)).map((r) => {
      const q = Number(r.quality != null ? r.quality : r.item_quality);
      return {
        item: String(r.id_item || a.idItem),
        quality: q > 1 ? q : pricingLib.parseQuality(r.title) || pricingLib.parseQuality(r.description) || 0,
        price: Number(r.price != null ? r.price : r.price_unit),
      };
    }).filter((o) => o.quality > 0 && o.price > 0);
  });

  // Other sellers' active sell listings of one material (Source materials in a deal's order; Amr 2026-12-04).
  // a = { idItem }. Sold-out and your own listings are left out; quality from the field, else the title/description.
  handle('market:materialListings', async (a) => {
    const c = lookups();
    const rows = await c.listings({ id_item: a.idItem, operation: 'sell' });
    const me = await myUsername(c).catch(() => '');
    return rows.filter((r) => !Number(r.is_sold_out) && !(me && r.user_username === me)).map((r) => {
      const q = Number(r.quality);
      return { id: Number(r.id), slug: String(r.slug || ''), title: String(r.title || ''), seller: String(r.user_name || r.user_username || ''),
        price: Number(r.price) || 0, currency: String(r.currency || 'UEC'), unit: String(r.unit || ''), location: String(r.location || ''),
        quality: q > 1 ? q : pricingLib.parseQuality(r.title) || pricingLib.parseQuality(r.description) || 0,
        inStock: r.in_stock == null ? null : Number(r.in_stock), added: Number(r.date_added) * 1000 || 0 };
    });
  });

  // Every other player's listing of one material, sell (active and sold out) and buy, for the cost-to-craft range
  // in an order's Materials needed (core deals.matPrice; Amr 2026-12-19). a = { idItem }. Your own listings left out.
  handle('market:materialPrices', async (a) => {
    const c = lookups();
    const rows = await c.listings({ id_item: a.idItem });
    const me = await myUsername(c).catch(() => '');
    return (Array.isArray(rows) ? rows : []).filter((r) => !(me && r.user_username === me)).map((r) => {
      const q = Number(r.quality);
      return { id: Number(r.id), slug: String(r.slug || ''), title: String(r.title || ''), op: String(r.operation || 'sell'),
        soldOut: Number(r.is_sold_out) === 1, price: Number(r.price) || 0, currency: String(r.currency || 'UEC'), unit: String(r.unit || ''),
        quality: q > 1 ? q : pricingLib.parseQuality(r.title) || pricingLib.parseQuality(r.description) || 0,
        updated: (Number(r.date_modified) || Number(r.date_added) || 0) * 1000 };
    });
  });

  // Tier averages from UEX (one record per item + quality tier), as observations. a = { idItem } or { idCategory }.
  handle('market:averages', async (a) => {
    const params = Object.assign(a.idCategory ? { id_category: a.idCategory } : { id_item: a.idItem }, { operation: 'sell', currency: 'UEC' });
    return pricingLib.averagesToObs(await lookups().priceAverages(params));
  });

  // Raw per-tier sell averages for one item (UEC only): [{ tier, avg, week, month, count }] for base-price options.
  handle('market:tierPrices', async (a) => {
    const rows = await lookups().priceAverages({ id_item: a.idItem, operation: 'sell', currency: 'UEC' });
    return rows.filter((r) => Number(r.quality_tier) >= 0).map((r) => ({
      tier: Number(r.quality_tier), avg: Number(r.price_avg) || null, week: Number(r.price_avg_week) || null,
      month: Number(r.price_avg_month) || null, count: Number(r.listings_count) || 0,
    }));
  });

  // Whole-market facts for one item (core/margin.js marketStats): other sellers' listings (sold out or not), buy
  // orders and tier averages, your own listings left out. a = { idItem }.
  handle('market:stats', async (a) => {
    const c = lookups();
    const rows = await c.listings({ id_item: a.idItem });
    const tiers = (await c.priceAverages({ id_item: a.idItem, operation: 'sell', currency: 'UEC' })).map((r) => ({
      tier: Number(r.quality_tier), avg: Number(r.price_avg) || null, week: Number(r.price_avg_week) || null,
      month: Number(r.price_avg_month) || null, count: Number(r.listings_count) || 0,
    }));
    const quality = (r) => { const q = Number(r.quality != null ? r.quality : r.item_quality); return q > 1 ? q : pricingLib.parseQuality(r.title) || pricingLib.parseQuality(r.description) || 0; };
    return marginLib.marketStats(rows, tiers, { me: await myUsername(c), quality });
  });

  // ---------- crafting stat bonuses (sc-craft.tools) ----------
  // craft:search a = { query } -> [{ id, name, category }]; craft:blueprint a = { id } -> listing.craft snapshot
  handle('craft:search', (a) => crafts().search(a.query));
  handle('craft:blueprint', (a) => crafts().blueprint(a.id));

  // ---------- owned blueprints (Smart Citizen, read-only) ----------
  // -> { at, dataDir, channel, owned, rows: [{ name, blueprint, type, size, grade, cls, manufacturer, component }], notIndexed }
  handle('blueprints:scan', () => smartCitizen.scan({ documents: app.getPath('documents') }));

  // ---------- images ----------
  // a = { folder, sub?, source? }. Gallery picks (default) must be uploadable to UEX (JPG/PNG, <= 10 MB);
  // source picks (raw product shots for the composer) may be any PNG/JPG/WebP. Picked files are copied into the
  // listing's folder so everything for a listing lives together. Returns [{ path, bytes, thumb }].
  handle('image:pick', async (a) => {
    const exts = a.source ? ['png', 'jpg', 'jpeg', 'webp'] : ['jpg', 'jpeg', 'png'];
    const r = await dialog.showOpenDialog(win, { title: a.source ? 'Choose product image(s)' : 'Add listing image(s)', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images', extensions: exts }] });
    if (r.canceled || !r.filePaths.length) return [];
    const dir = a.folder ? listingDir(a.folder, a.sub) : null;
    return r.filePaths.map((file) => {
      if (!a.source) readForUpload(file); // validates real type + size before copying
      const p = dir ? copyInto(file, dir) : file;
      return { path: p, bytes: fs.statSync(p).size, thumb: imageThumb(p) };
    });
  });
  // Images that arrive as bytes: pasted from the clipboard, dropped from Explorer or a browser (a = { folder, sub?,
  // source?, files: [{ name, dataUrl }] }), or fetched from the Star Citizen Wiki. Same rules and result as image:pick.
  handle('image:import', async (a) => {
    const dir = listingDir(a.folder, a.sub);
    const out = [];
    for (const f of a.files || []) {
      const m = /^data:[^;,]*;base64,(.+)$/.exec(f.dataUrl || '');
      if (!m) throw new Error('Not an image: ' + (f.name || 'pasted item'));
      out.push(await saveImageBuffer(Buffer.from(m[1], 'base64'), f.name || 'pasted', dir, a.source));
    }
    return out;
  });
  // a = { query } -> candidates with the file's licence and author, and a small preview as a data URL (the renderer's
  // CSP allows no remote images).
  handle('wiki:imageSearch', async (a) => {
    const hits = await wiki.search(String(a.query || '').trim());
    return Promise.all(hits.map(async (x) => {
      let preview = '';
      try { const b = await wiki.download(x.thumbUrl); preview = 'data:' + (sniffAny(b) || 'image/png') + ';base64,' + b.toString('base64'); } catch (e) { /* preview is optional */ }
      return Object.assign({}, x, { preview: preview });
    }));
  });
  // a = { url, file, folder, sub?, source? } -> { path, bytes, thumb }
  handle('wiki:imageFetch', async (a) => {
    const buf = await wiki.download(a.url);
    return saveImageBuffer(buf, String(a.file || 'wiki-image').replace(/\.[^.]+$/, ''), listingDir(a.folder, a.sub), a.source);
  });
  // Full-resolution data URL for drawing on the composer canvas (the renderer has no file access).
  handle('image:data', (a) => {
    if (!a.path || !fs.existsSync(a.path)) return null;
    const buf = fs.readFileSync(a.path);
    const mime = sniff(buf) || IMAGE_MIME[path.extname(a.path).toLowerCase()];
    if (!mime) throw new Error('Not a PNG, JPG or WebP image: ' + a.path);
    return 'data:' + mime + ';base64,' + buf.toString('base64');
  });
  handle('image:cutout', async (a) => {
    if (!a.path || !fs.existsSync(a.path)) throw new Error('Image not found: ' + a.path);
    const dir = listingDir(a.folder, 'cutouts');
    const out = uniquePath(dir, path.basename(a.path, path.extname(a.path)), '.png');
    const r = await cutout.removeBackground({
      src: a.path, out: out, cacheDir: path.join(store.dir, 'models'),
      onProgress: (p) => { if (p.status === 'progress' && win) win.webContents.send('cutout:progress', { file: p.file, progress: p.progress }); },
    });
    return Object.assign(r, { thumb: imageThumb(r.path) });
  });
  handle('image:enhance', async (a) => {
    if (!a.path || !fs.existsSync(a.path)) throw new Error('Image not found: ' + a.path);
    const base = path.basename(a.path, path.extname(a.path)), dir = derivedDir(a.path, a.folder);
    const r = await enhance.upscale({
      src: a.path, outFor: (scale) => uniquePath(dir, enhance.scaledName(base, scale), '.png'), cacheDir: path.join(store.dir, 'models'),
      onProgress: (p) => {
        if (!win) return;
        if (p.stage === 'tiles') win.webContents.send('enhance:progress', { stage: 'tiles', done: p.done, total: p.total });
        else if (p.status === 'progress') win.webContents.send('enhance:progress', { stage: 'download', progress: p.progress });
      },
    });
    return Object.assign(r, { thumb: imageThumb(r.path) });
  });
  // a.rect = { x, y, w, h } in source pixels
  handle('image:crop', async (a) => {
    if (!a.path || !fs.existsSync(a.path)) throw new Error('Image not found: ' + a.path);
    const sharp = require('sharp');
    const meta = await sharp(a.path).metadata();
    const x = Math.max(0, Math.round(a.rect.x)), y = Math.max(0, Math.round(a.rect.y));
    const w = Math.min(meta.width - x, Math.round(a.rect.w)), h = Math.min(meta.height - y, Math.round(a.rect.h));
    if (!(w >= 8 && h >= 8)) throw new Error('Crop area is too small.');
    // JPEGs stay JPEG (at full quality) so enhancement still recognises them and picks the JPEG-aware model
    const jpeg = meta.format === 'jpeg';
    const out = uniquePath(derivedDir(a.path, a.folder), path.basename(a.path, path.extname(a.path)) + '-crop', jpeg ? '.jpg' : '.png');
    const img = sharp(a.path).extract({ left: x, top: y, width: w, height: h });
    await (jpeg ? img.jpeg({ quality: 100, chromaSubsampling: '4:4:4' }) : img.png()).toFile(out);
    return { path: out, width: w, height: h, thumb: imageThumb(out) };
  });
  handle('image:saveComposite', (a) => {
    const m = /^data:image\/png;base64,(.+)$/.exec(a.dataUrl || '');
    if (!m) throw new Error('Expected a PNG data URL.');
    // overwrite: generated images (<folder>-cover / -pricing) keep one file that is updated in place
    const dir = listingDir(a.folder), base = listingLib.slug(a.name) || 'composite';
    const p = a.overwrite ? path.join(dir, base + '.png') : uniquePath(dir, base, '.png');
    fs.writeFileSync(p, Buffer.from(m[1], 'base64'));
    return { path: p, bytes: fs.statSync(p).size, thumb: imageThumb(p) };
  });
  handle('image:thumb', (a) => {
    if (!a.path || !fs.existsSync(a.path)) return null;
    const st = fs.statSync(a.path);
    return { bytes: st.size, thumb: imageThumb(a.path) };
  });

  // ---------- listings ----------
  function prepare(a) {
    const l = a.listing;
    let img = null;
    const cover = listingLib.coverImage(l);
    if (cover) img = readForUpload(cover);
    const footer = store.data.settings.storeFooter;
    pricingLib.setBandNames(store.data.settings.bandNames);
    require('../core/crafting').setUpcharges(store.data.settings.upcharge);
    const v = listingLib.validate(l, { imageBytes: img ? img.bytes : null, storeFooter: footer });
    const payload = listingLib.buildPayload(l, { production: !!a.production, imageBase64: img && img.base64, storeFooter: footer });
    return { v, payload };
  }
  handle('listing:preview', (a) => {
    const { v, payload } = prepare(a);
    return { errors: v.errors, warnings: v.warnings, payload: listingLib.redact(payload) };
  });
  handle('listing:post', async (a) => {
    const { v, payload } = prepare(a);
    if (v.errors.length) throw new Error('Fix before posting: ' + v.errors.join(' '));
    const res = await client().advertise(payload);
    store.log({ action: 'post', production: !!a.production, listing: a.listing.label || a.listing.title, id_listing: res.id_listing, url: res.url, price: payload.price });
    return res;
  });
  handle('listing:repost', async (a) => {
    const { v, payload } = prepare(a);
    if (v.errors.length) throw new Error('Fix before posting: ' + v.errors.join(' '));
    const res = await client().repost(a.oldId, payload);
    store.log({ action: 'repost', production: !!a.production, listing: a.listing.label || a.listing.title, old_id: a.oldId, id_listing: res.created.id_listing, order: res.order, deleteError: res.deleteError, price: payload.price });
    if (res.deleteError) logger.warn('ipc:listing:repost', new Error('New listing posted but the old one was not deleted: ' + res.deleteError), { oldId: a.oldId, newId: res.created.id_listing });
    return res;
  });
  // listing_not_found: it is already gone on UEX (deleted or expired on the website), which is what was wanted.
  handle('listing:delete', async (a) => {
    let gone = false;
    try { await client().deleteListing(a.id, !!a.production); }
    catch (e) { if (e.code !== 'listing_not_found') throw e; gone = true; logger.warn('ipc:listing:delete', e, { id: a.id, note: 'already gone on UEX; dropped locally' }); }
    store.log({ action: 'delete', production: !!a.production, id_listing: a.id, note: gone ? 'already gone on UEX' : undefined });
    return { alreadyGone: gone };
  });

  // Stock of a live listing, changed in place (no repost). a = { id, in_stock, production, title }
  handle('live:setStock', async (a) => {
    const n = Math.round(Number(a.in_stock));
    if (!(n >= 0 && n <= 2147483647)) throw new Error('Stock must be a whole number from 0 up.');
    const res = await client().setStock(a.id, n, !!a.production);
    store.log({ action: 'set stock', production: !!a.production, id_listing: a.id, listing: a.title || '', in_stock: n });
    return res;
  });

  // ---------- CSV ----------
  const FIELDS = ['label', 'presetKey', 'id_category', 'id_item', 'title', 'price', 'priceStep', 'operation', 'currency', 'unit', 'source', 'availability', 'in_stock', 'durability', 'hours_expiration', 'location', 'images', 'assetFolder', 'tableKey'];
  handle('csv:exportListings', async (a) => {
    const r = await dialog.showSaveDialog(win, { title: 'Export listings', defaultPath: 'uex-listings.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled) return null;
    const cellOf = (l, f) => (f === 'images' ? (l.images || []).join(' | ') : l[f] == null ? '' : l[f]);
    const rows = [FIELDS].concat(a.listings.map((l) => FIELDS.map((f) => cellOf(l, f))));
    fs.writeFileSync(r.filePath, csv.stringify(rows)); return r.filePath;
  });
  handle('csv:importListings', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Import listings (CSV/TSV)', properties: ['openFile'], filters: [{ name: 'CSV/TSV', extensions: ['csv', 'tsv', 'txt'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return csv.parseObjects(fs.readFileSync(r.filePaths[0], 'utf8'));
  });
  handle('csv:importObservations', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Import observations (columns: item, quality, price)', properties: ['openFile'], filters: [{ name: 'CSV/TSV', extensions: ['csv', 'tsv', 'txt'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return csv.parseObjects(fs.readFileSync(r.filePaths[0], 'utf8')).map((o) => ({ item: o.item || 'x', quality: Number(o.quality), price: Number(String(o.price).replace(/[, ]/g, '')) })).filter((o) => o.quality > 0 && o.price > 0);
  });
  handle('text:save', async (a) => {
    const r = await dialog.showSaveDialog(win, { title: 'Save', defaultPath: a.name || 'export.txt' });
    if (r.canceled) return null; fs.writeFileSync(r.filePath, a.text); return r.filePath;
  });

  // ---------- optional image generation ----------
  handle('imagegen:generate', async (a) => {
    const key = store.secret('openai'); if (!key) throw new Error('Add an OpenAI API key in Settings first.');
    const file = await imagegen.generate({ apiKey: key, model: store.data.settings.imageModel, prompt: a.prompt, size: a.size, outDir: a.folder ? listingDir(a.folder) : path.join(store.dir, 'generated') });
    return { path: file, thumb: imageThumb(file) };
  });
  handle('imagegen:edit', async (a) => {
    const key = store.secret('openai'); if (!key) throw new Error('Add an OpenAI API key in Settings first.');
    const file = await imagegen.edit({ apiKey: key, model: store.data.settings.imageModel, prompt: a.prompt, size: a.size, imagePaths: a.imagePaths, outDir: a.folder ? listingDir(a.folder) : path.join(store.dir, 'generated') });
    return { path: file, thumb: imageThumb(file) };
  });

  // ---------- misc ----------
  // Settings links to where the OpenAI key is created; everything else must be a uexcorp link.
  const OPENAI_PAGES = ['https://platform.openai.com/api-keys'];
  handle('open:external', (a) => {
    const u = new URL(a.url);
    const uex = u.protocol === 'https:' && /(^|\.)uexcorp\.(space|uk)$/.test(u.hostname);
    // The Battlestations compare link a listing carries (listing.COMPARE_URL).
    const compare = u.protocol === 'https:' && u.origin + u.pathname === listingLib.COMPARE_URL;
    if (!uex && !compare && !OPENAI_PAGES.includes(u.toString())) throw new Error('Blocked: only uexcorp links can be opened.');
    return shell.openExternal(u.toString());
  });
  handle('open:dataDir', () => shell.openPath(store.dir));
  // Renderer-side errors: uncaught exceptions, unhandled rejections, and every error toast shown to the user.
  handle('log:error', (a) => {
    const e = new Error(String(a.message || 'unknown error'));
    e.stack = a.stack ? String(a.stack) : undefined;
    logger.write(a.level === 'warn' ? 'warn' : 'error', 'renderer:' + (a.source || 'error'), e, a.context);
    return true;
  });
  handle('open:logFile', () => { if (!fs.existsSync(logger.file)) fs.writeFileSync(logger.file, ''); return shell.openPath(logger.file); });
  handle('open:assetFolder', (a) => shell.openPath(a.folder ? listingDir(a.folder) : assetsRoot()));
  // Opens Explorer with the file selected (used to drag a new cover into UEX's own listing editor).
  handle('open:reveal', (a) => {
    if (!a.path || !fs.existsSync(a.path) || !IMAGE_MIME[path.extname(a.path).toLowerCase()]) throw new Error('Image not found: ' + a.path);
    shell.showItemInFolder(path.resolve(a.path)); return true;
  });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'), safeStorage);
  register();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
