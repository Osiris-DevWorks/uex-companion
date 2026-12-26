/* App bootstrap: state, navigation, environment toggle, autosave. */
(function () {
  // Syncs the UEX item catalog and reloads it (one call per category; keeps a category's old items if its call fails).
  let catalogRun = null;
  function refreshCatalog() {
    if (catalogRun) return catalogRun;
    catalogRun = (async function () {
      const r = await bridge.catalogSync();
      if (r.ok) {
        const c = await bridge.catalog(); if (c.ok) S.catalog = c.data;
        S.catalogMeta = { items: S.catalog.items.length, fetchedAt: Date.now() };
      }
      return r;
    })().finally(function () { catalogRun = null; });
    return catalogRun;
  }
  window.refreshCatalog = refreshCatalog;

  'use strict';
  const h = ui.h;
  // Uncaught renderer errors go to the log file with their stack (the main process skips them in console-message).
  window.addEventListener('error', function (e) { ui.logError('uncaught', e.error || e.message, { file: e.filename, line: e.lineno }); });
  window.addEventListener('unhandledrejection', function (e) { ui.logError('unhandledRejection', e.reason || 'unknown'); });
  const S = window.S = {
    view: 'listings', settings: {}, listings: [], customTables: {}, creds: {}, log: [], catalog: { categories: [], items: [] },
    catalogMeta: { items: 0, fetchedAt: 0 }, selectedId: null, dataDir: '', assets: { root: '', template: '' },
  };

  const persist = ui.debounce(async function () {
    const r = await bridge.saveListings({ listings: S.listings });
    if (!r.ok) ui.toast('Could not save: ' + r.error, 'err');
  }, 400);
  S.save = function () { persist(); paintStatus(); };

  function paintEnv() {
    const live = !!S.settings.production, b = document.getElementById('envbtn');
    b.textContent = live ? 'LIVE' : 'SANDBOX'; b.className = 'env ' + (live ? 'live' : 'sandbox');
    document.getElementById('envhelp').textContent = live ? 'Posts are real and go public once UEX staff approve them (tick Hidden on a listing to keep it private).' : 'Test mode: nothing visible is created.';
  }

  // Footer status line (Smart Citizen style): listing counts, catalog size, app version.
  function paintStatus() {
    const el = document.getElementById('statusline'); if (!el) return;
    const live = S.listings.filter(function (l) { return UEX.listing.isLive(l); }).length;
    const parts = [S.listings.length + ' listings', live + ' live', 'catalog ' + ((S.catalog && S.catalog.items) || []).length + ' items'];
    el.textContent = '';
    parts.forEach(function (t, i) { if (i) el.appendChild(h('span', { class: 'sep', text: '|' })); el.appendChild(document.createTextNode(t)); });
    if (S.version) { el.appendChild(h('span', { class: 'sep', text: '|' })); el.appendChild(h('b', { text: 'v' + S.version, title: 'Check for updates', style: 'cursor:pointer', onclick: function () { update.check({ manual: true }); } })); }
  }
  S.paintStatus = paintStatus;

  S.nav = function (view) {
    document.querySelectorAll('.globecard').forEach(function (c) { c.remove(); }); // hover cards (market.globe) left open
    // Listings has a Wizard / Manual toggle (wizard.js): 'wizard' and 'manual' open it in that mode and remember it
    if (view === 'wizard' || view === 'manual') {
      if (S.settings.listingMode !== view) { S.settings.listingMode = view; bridge.saveSettings({ settings: { listingMode: view } }); }
      view = 'listings';
    }
    S.view = view;
    document.querySelectorAll('.navbtn').forEach(function (b) { b.classList.toggle('active', b.dataset.view === view); });
    const main = document.getElementById('main'); main.textContent = '';
    views[view](main);
    paintStatus();
  };

  async function init() {
    document.querySelectorAll('.navbtn').forEach(function (b) { b.addEventListener('click', function () { S.nav(b.dataset.view); }); });
    document.getElementById('tourbtn').addEventListener('click', function () { tour.start(); });
    document.getElementById('envbtn').addEventListener('click', async function () {
      if (!S.settings.production) {
        const ok = await ui.confirmBox('Switch to LIVE?', 'Posts, reposts and deletes will then affect the real UEX marketplace. Leave it on sandbox while testing.', 'Switch to LIVE', true);
        if (!ok) return;
      }
      S.settings.production = !S.settings.production; await bridge.saveSettings({ settings: { production: S.settings.production } });
      paintEnv(); S.nav(S.view);
    });
    const r = await bridge.load();
    if (!r.ok) { document.getElementById('main').textContent = 'Failed to load data: ' + r.error; return; }
    Object.assign(S, { settings: r.data.settings, listings: r.data.listings, customTables: r.data.customTables, wizardDrafts: r.data.wizardDrafts || [], creds: r.data.creds, log: r.data.log, catalogMeta: r.data.catalogMeta, dataDir: r.data.dataDir, assets: r.data.assets, logFile: r.data.logFile, version: r.data.version || '' });
    UEX.pricing.setBandNames(S.settings.bandNames);
    UEX.crafting.setUpcharges(S.settings.upcharge);
    const unset = S.listings.filter(function (l) { return (l.craft && (!l.craftDefaultsSet || (!l.stockDefaultsSet && !UEX.listing.isLive(l)))) || !l.unitDefaultsSet || !l.lowOffSet; }).length;
    S.listings.forEach(UEX.listing.normalize);
    // Craftable listings made before craftDefaults existed (crafted / on demand) and armor listings made before v1.9.11
    // (unit 'set'): persist the switch once.
    if (unset) S.save();
    const dups = UEX.listing.dedupePosts(S.listings);
    if (dups.length) { S.save(); ui.toast('Merged ' + dups.length + ' duplicate imported listing(s) into the listings that posted them.', 'ok'); }
    const c = await bridge.catalog(); if (c.ok) S.catalog = c.data;
    // The catalog only grew when synced by hand, so new UEX items never showed up (Skarnov, Amr 2026-11-30): refresh
    // it in the background when it is over a week old.
    // Battlestations compare links for ship component listings made before they existed (or before a catalog sync).
    if (S.listings.filter(function (l) { return UEX.listing.fillCompareItem(l, S.catalog); }).length) S.save();
    // Always start in LIVE: sandbox creates nothing you can see on UEX. The safety net is the per-post LIVE
    // confirmation, which says whether the listing goes public (after UEX staff approval) or posts hidden.
    if (!S.settings.production) { S.settings.production = true; await bridge.saveSettings({ settings: { production: true } }); }
    paintEnv();
    S.nav(S.creds.token ? 'listings' : 'settings');
    // Deals tab: read open deals now and every few minutes, so the nav shows how many wait on your reply.
    deals.start();
    // Fresh data on every start (Amr 2026-12-10: "the app should try to update all its data whenever we start").
    startupRefresh();
    // First run: the guided tour (it also asks for the UEX keys). The update check waits until it is closed so its
    // dialog never pops over the tour (Smart Citizen holds its startup tasks the same way).
    const toured = tour.maybeStart();
    // New release on GitHub? Ask once per launch, a few seconds in so it never holds up the first screen.
    toured.then(function (shown) {
      setTimeout(function () { update.check(); }, shown === null ? 5000 : 1500);
      if (shown === null && !S.creds.token) ui.toast('Add your UEX access token and secret key to start posting.', '');
    });
  }
  /** Refreshes everything the app reads from UEX and its other sources, in the background, on every start: the item
   *  catalog, your live listings (Sync from UEX), mineral prices and your negotiations, and the cached market facts
   *  (WTB, 30-day prices, market margin), which are refetched as views ask for them. Failures are listed in one toast. */
  async function startupRefresh() {
    // cached market stats and blueprints: anything fetched before this start counts as stale, so views fetch fresh
    // ones; the Blueprints tab still shows them as "last known" until a new market check replaces them
    market.prune();
    S.blueprintScan = null;
    const errs = [], tasks = [];
    tasks.push(refreshCatalog().then(function (r) { if (r && !r.ok) errs.push('Item catalog: ' + r.error); }, function (e) { errs.push('Item catalog: ' + e.message); }));
    tasks.push(crafted.load(true).then(function (d) { d.errors.forEach(function (x) { errs.push(x); }); }));
    let synced = null;
    if (S.creds.token && S.creds.secret) {
      tasks.push(views.syncMine().then(function (r) { synced = r; }, function (e) { errs.push('Your UEX listings: ' + e.message); }));
    }
    tasks.push(refreshStaleCrafts().then(null, function (e) { errs.push('Blueprints: ' + e.message); }));
    await Promise.all(tasks);
    if (S.listings.filter(function (l) { return UEX.listing.fillCompareItem(l, S.catalog); }).length) S.save();
    S.dataRefreshedAt = Date.now();
    // redraw the open view with the fresh data, unless the user is typing in it
    const a = document.activeElement;
    if (!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) && !S.wizard && document.getElementById('modal').classList.contains('hidden')) S.nav(S.view);
    if (errs.length) ui.toast('Some data could not be refreshed: ' + errs.join('; '), 'err');
    else ui.toast('Data refreshed from UEX' + (synced ? ': ' + synced.rows + ' live listing(s)' + (synced.created.length ? ', ' + synced.created.length + ' new imported' : '') : '') + '.', 'ok');
  }
  /** Re-reads every listing's blueprint snapshot that is out of date (`crafting.stale`: no slots, no pip ranges, or
   *  since v1.9.45 no base temperatures), so descriptions posted by Replace on UEX use the current stat maths even
   *  for listings never opened in the editor. One call per blueprint id; a failed one keeps the old snapshot. */
  async function refreshStaleCrafts() {
    const byId = {};
    S.listings.forEach(function (l) {
      if (l.craft && l.craft.id != null && UEX.crafting.stale(l.craft)) (byId[l.craft.id] = byId[l.craft.id] || []).push(l);
    });
    const ids = Object.keys(byId);
    if (!ids.length) return;
    let changed = 0;
    for (const id of ids) {
      const r = await bridge.craftBlueprint({ id: Number(id) });
      if (!(r && r.ok && r.data && r.data.slots && r.data.slots.length && !UEX.crafting.stale(r.data))) continue;
      byId[id].forEach(function (l) { l.craft = JSON.parse(JSON.stringify(r.data)); changed++; });
    }
    if (changed) S.save();
  }
  document.addEventListener('DOMContentLoaded', init);
})();
