/* Views: listings, pricing tables, post log, settings. Global state lives in window.S (see app.js). */
(function () {
  'use strict';
  const h = ui.h, P = UEX.pricing, PR = UEX.presets, L = UEX.listing;

  const STEPS = tables.STEPS;

  /** Sync from UEX: imports your active UEX listings (with their photos) and refreshes ids and expiry on known ones.
   *  Shared by the Published listings button and the startup refresh. Returns { username, rows, created, updated, photoErrs }. */
  async function syncMine() {
    const r = await bridge.fetchMyListings(); if (!r.ok) throw new Error(r.error);
    const res = L.mergeRemote(S.listings, r.data.rows);
    let photoErrs = 0;
    for (const l of res.created) {
      l.assetFolder = L.assetFolderName(l, S.listings.concat(res.created).filter(function (x) { return x !== l && x.assetFolder; }).map(function (x) { return x.assetFolder; }));
      const photos = L.remotePhotos(r.data.rows.find(function (x) { return Number(x.id) === l.posted[0].id_listing; }));
      for (let i = 0; i < photos.length; i++) {
        const d = await bridge.downloadImage({ url: photos[i], folder: l.assetFolder, name: 'uex-' + l.posted[0].id_listing + '-' + (i + 1) });
        if (d.ok) l.images.push(d.data.path); else photoErrs++;
      }
      S.listings.push(l);
    }
    S.save();
    return { username: r.data.username, rows: r.data.rows.length, created: res.created, updated: res.updated, photoErrs: photoErrs };
  }

  function libraryTables() {
    const out = [];
    Object.keys(PR.tables).forEach(function (k) { out.push({ key: k, name: PR.tables[k].name, table: PR.tables[k] }); });
    Object.keys(S.customTables).forEach(function (k) { out.push({ key: 'custom:' + k, name: '★ ' + k, table: S.customTables[k] }); });
    return out;
  }
  function findTable(key) { const e = libraryTables().find(function (x) { return x.key === key; }); return e ? e.table : null; }
  function catName(id) { const c = S.catalog.categories.find(function (x) { return x.id === id; }); return c ? c.name : ''; }
  function itemName(id) { const i = S.catalog.items.find(function (x) { return x.id === id; }); return i ? i.name : ''; }
  function curListing() { return S.listings.find(function (l) { return l.id === S.selectedId; }); }
  function latestPosted(l) {
    const env = !!S.settings.production;
    return (l.posted || []).filter(function (p) { return !!p.production === env; })[0] || null;
  }

  function liveEntry(l) { return (l.posted || []).find(function (p) { return p.production && !(p.expires && Date.now() > p.expires); }) || null; }
  function expiresIn(p) {
    if (!p.expires) return '';
    const hrs = Math.max(0, (p.expires - Date.now()) / 3600000);
    return ' · expires in ' + (hrs >= 48 ? Math.round(hrs / 24) + ' days' : Math.round(hrs) + ' h');
  }

  // =============================================================== LISTINGS / LIVE POSTS
  // Same list + editor for both tabs: "listings" holds drafts and sandbox-posted listings, "live" holds listings with
  // an unexpired LIVE post (L.isLive). Posting live moves a listing across; deleting its live post moves it back.
  // ---- stock on live listings (shared by Published listings and the listing editor)
  const STOCK_IN = 99;
  function stockableLive(l) { return L.isLive(l) && l.operation !== 'buy'; }
  function liveIds(l) {
    const now = Date.now();
    return (l.posted || []).filter(function (p) { return p.production && p.id_listing && !(p.expires && now > p.expires); }).map(function (p) { return p.id_listing; });
  }
  function stockIn(l) { return l.in_stock == null || Number(l.in_stock) > 0; }
  /** A typed stock: a whole number >= 0, else null. */
  function stockNum(v) { const s = String(v == null ? '' : v).replace(/[, ]/g, ''); if (!/^\d+$/.test(s)) return null; return Number(s); }
  /** Sets the stock of `list` on UEX one listing at a time (in place, no repost). onProgress(done, total). Returns the failures. */
  async function setLiveStock(list, n, onProgress) {
    const todo = list.filter(function (l) { return stockableLive(l) && liveIds(l).length; });
    if (!todo.length) return null;
    const what = todo.length === 1 ? '"' + (todo[0].label || todo[0].title) + '"' : todo.length + ' LIVE listings';
    if (S.settings.confirmProduction && !(await ui.confirmBox('Set the stock of ' + what + ' to ' + n + (n ? '' : ' (out of stock)') + '?',
      'UEX changes the stock in place. Nothing is reposted.' + (n ? '' : ' A stock of 0 shows the listing as sold out.'), 'Yes, set stock', !n))) return null;
    const fails = [];
    let done = 0;
    for (const l of todo) {
      let ok = true;
      for (const id of liveIds(l)) {
        const r = await bridge.setStock({ id: id, in_stock: n, production: true, title: l.label || l.title });
        if (!r.ok) { ok = false; fails.push((l.label || l.title) + ': ' + r.error); }
      }
      if (ok) l.in_stock = n;
      if (onProgress) onProgress(++done, todo.length);
    }
    S.save();
    if (fails.length) { const close = ui.modal(h('div', {}, h('h1', { text: 'Some stock changes failed' }), h('ul', {}, fails.map(function (f) { return h('li', { text: f }); })),
      h('div', { class: 'row' }, h('div', { class: 'spacer' }), h('button', { class: 'b', text: 'Close', onclick: function () { close(); } })))); }
    else ui.toast((todo.length === 1 ? '"' + (todo[0].label || todo[0].title) + '"' : todo.length + ' listings') + ' set to ' + (n ? 'stock ' + n : 'out of stock') + ' on UEX.', 'ok');
    return fails;
  }

  function listingsView(main, mode) {
    const live = mode === 'live';
    const inTab = function (l) { return L.isLive(l) === live; };
    const ed = h('div', { class: 'editor' });
    let q = '';
    const items = h('div', { class: 'items' });

    // Margin rating, sort and filter (core/margin.js): local to the app, never posted. The choice is kept in
    // settings.listView and shared by both tabs.
    const M = UEX.margin;
    const lv = S.settings.listView = Object.assign({ sort: 'list', dir: 'desc', grades: [], heat: [], category: '', attention: false, wtbOnly: false }, S.settings.listView || {});
    const saveLv = function () { bridge.saveSettings({ settings: { listView: lv } }); };
    function marginRow(l) {
      const V = UEX.valuation, o = { thresholds: S.settings.marginRatings, category: catName(l.id_category) };
      if (V.isCrafted(l)) {
        const c = V.productionCost(l.craft, crafted.prices(), l.table.bands[l.table.refBand].min, l.valuation || {});
        o.productionCost = c.total; o.costComplete = c.complete;
      }
      if (crafted.data.deals) {
        const st = UEX.sales.stats(UEX.sales.forListing(l, crafted.data.deals), UEX.sales.priceSince(l), Date.now(), l.table);
        const sg = UEX.sales.suggest(st, 1, S.settings.salesRule);
        o.salesPerWeek = st.perWeek; o.heat = M.heatOf(sg.direction);
        o.heatReason = sg.reason || (st.sold + ' sale(s) in ' + Math.round(st.days) + ' days at this price');
        // "!": should be selling by the whole market's numbers but is not (core/margin.js attention)
        const ms = L.isLive(l) && market.cachedStats(l.id_item), t = L.effectiveTable(l);
        if (ms) {
          const a = M.attention({ sales: st, market: ms.data, price: Number(l.price), band: t ? t.bands[t.refBand] : UEX.pricing.STD_BANDS[UEX.pricing.STD_REF] }, S.settings.marketRule);
          o.attention = a.flag; o.attentionReason = a.reason;
        } else if (L.isLive(l) && l.id_item && st.sold === 0 && st.days >= 7) needMarket.push(l.id_item);
      }
      // demand: WTB listings for the item on UEX (needs its market facts; fetched for every live listing)
      if (L.isLive(l) && l.id_item) {
        const ms = market.cachedStats(l.id_item);
        if (ms) { o.wtb = market.wtbFor(ms.data, l).buyers; o.marketStats = ms.data; }
        else needMarket.push(l.id_item);
      }
      const p = liveEntry(l); if (p && p.expires) o.expires = p.expires;
      return M.row(l, o);
    }
    const countEl = h('span', { class: 'small muted' });
    // items whose market facts the "!" check still needs; fetched one by one in the background, then redrawn
    let needMarket = [], fetching = false;
    const tried = {};
    async function fetchMarket() {
      const todo = needMarket.filter(function (id, i, a) { return a.indexOf(id) === i && !tried[id]; });
      todo.forEach(function (id) { tried[id] = true; });
      if (fetching || !todo.length) return;
      fetching = true;
      for (const id of todo) { await market.marketStats(id); if (!items.isConnected) break; }
      fetching = false;
      if (items.isConnected) drawList();
    }
    function drawList() {
      needMarket = [];
      items.textContent = '';
      const mine = S.listings.filter(inTab);
      const rows = mine.filter(function (l) { return !q || (l.label + ' ' + l.title).toLowerCase().indexOf(q) >= 0; }).map(marginRow);
      const shown = M.sort(M.filter(rows, lv), lv.sort, lv.dir);
      lastShown = shown.map(function (r) { return r.l; });
      fetchMarket();
      countEl.textContent = shown.length === mine.length ? '' : 'Showing ' + shown.length + ' of ' + mine.length;
      drawFilters(mine);
      shown.forEach(function (r) {
        const l = r.l;
        const p = live ? liveEntry(l) : latestPosted(l);
        const status = live ? ' · live #' + p.id_listing + expiresIn(p)
          : p ? ' · posted #' + p.id_listing + ' (' + (p.production ? 'live, expired' : 'sandbox') + ')' : ' · not posted';
        const tick = live ? h('input', { type: 'checkbox', class: 'pick', checked: picked.has(l.id), title: 'Select for bulk edit',
          onclick: function (e) { e.stopPropagation(); if (e.currentTarget.checked) picked.add(l.id); else picked.delete(l.id); drawStock(); } }) : null;
        items.appendChild(h('div', { class: 'litem' + (l.id === S.selectedId ? ' sel' : ''), onclick: function () { S.selectedId = l.id; drawList(); drawEditor(); } },
          h('div', { class: 't' }, tick, h('span', { class: 'grade g-' + r.grade, text: r.grade === 'none' ? '–' : r.grade,
            title: r.grade === 'none' ? 'No margin rating: ' + (r.price ? 'no cost data (crafted listings get it from their blueprint; set "Your cost per item" for others)' : 'no price') : M.label(r.grade) + ' margin, markup x' + r.markup.toFixed(1) }),
          r.attention ? h('span', { class: 'attn', text: ' !', title: r.attentionReason }) : null,
          r.wtb > 0 ? h('span', { class: 'wtb link', text: ' WTB ' + r.wtb, title: r.wtb + (r.wtb === 1 ? ' person has' : ' people have') + ' a WTB (buy) listing up for this item on UEX near your price or with no price (lowball offers are not counted). Click to see them.',
            onclick: function (e) { e.stopPropagation(); market.wtbDialog({ idItem: l.id_item, name: l.label || l.title, listing: l }, drawList); } }) : null,
          r.heat === 'hot' || r.heat === 'cold' ? h('span', { class: 'heat', text: ' ' + (r.heat === 'hot' ? '🔥' : '❄'), title: (r.heat === 'hot' ? 'Hot seller: ' : 'Not moving: ') + r.heatReason }) : null,
          ' ', l.label || l.title || '(untitled)', market.globe(r.marketStats, l.label || l.title, crafted.data.deals ? UEX.sales.windowBands(UEX.sales.forListing(l, crafted.data.deals), L.effectiveTable(l), UEX.pricing.STD_BANDS) : null)),
          h('div', { class: 's' }, (l.price ? ui.fmt(l.price) + ' UEC' : 'no price') + status, live ? ' ' : null, live ? stockToggle(l) : null),
          live && stockOpen === l.id && stockable(l) ? stockBox(l) : null,
          r.grade !== 'none' ? h('div', { class: 's', text: M.text(r, ui.fmt) + (r.costSource === 'own' ? ' · your cost' : '') +
            (r.salesPerWeek != null && lv.sort === 'sales' ? ' · ' + (Math.round(r.salesPerWeek * 10) / 10) + ' sales/wk' : '') }) : null));
      });
      if (!mine.length) items.appendChild(h('div', { class: 'litem muted', text: live ? 'Nothing live yet. A listing moves here once it is posted to LIVE.' : S.listings.length ? 'Every listing is live: see Published listings.' : 'No listings yet. Use New, or switch to Wizard at the top.' }));
      else if (!shown.length) items.appendChild(h('div', { class: 'litem muted', text: 'No listing matches these filters.' }));
    }

    // sort select + direction, rating chips, category select
    const filters = h('div', { class: 'filters' });
    function drawFilters(mine) {
      filters.textContent = '';
      const sortSel = h('select', { title: 'Sort the list' }, M.SORTS.map(function (o) { return h('option', { value: o.key, text: 'Sort: ' + o.label, selected: o.key === lv.sort }); }));
      sortSel.addEventListener('change', function () { lv.sort = sortSel.value; lv.dir = 'desc'; saveLv(); drawList(); });
      const textual = lv.sort === 'name' || lv.sort === 'category' || lv.sort === 'expires';
      const dirBtn = lv.sort === 'list' ? null : h('button', { class: 'b sm', text: lv.dir === 'asc' ? '↑' : '↓',
        title: (lv.dir === 'asc') !== textual ? 'Lowest first (click to reverse)' : 'Highest first (click to reverse)', onclick: function () { lv.dir = lv.dir === 'asc' ? 'desc' : 'asc'; saveLv(); drawList(); } });
      const counts = {};
      mine.map(marginRow).forEach(function (r) { counts[r.grade] = (counts[r.grade] || 0) + 1; });
      const chips = M.GRADES.concat([{ grade: 'none', label: 'No cost data' }]).map(function (g) {
        const on = lv.grades.indexOf(g.grade) >= 0;
        return h('button', { class: 'b sm chip g-' + g.grade + (on ? ' on' : ''), text: (g.grade === 'none' ? '–' : g.grade) + ' ' + (counts[g.grade] || 0),
          title: (g.grade === 'none' ? 'No cost data' : g.label + gradeRange(g.grade)) + '. Click to show only these (several can be on).',
          onclick: function () { lv.grades = on ? lv.grades.filter(function (x) { return x !== g.grade; }) : lv.grades.concat([g.grade]); saveLv(); drawList(); } });
      });
      const cats = mine.map(function (l) { return catName(l.id_category); }).filter(function (c, i, a) { return c && a.indexOf(c) === i; }).sort();
      if (lv.category && cats.indexOf(lv.category) < 0) cats.unshift(lv.category);
      const catSel = h('select', { title: 'Show one category' }, h('option', { value: '', text: 'All categories' }), cats.map(function (c) { return h('option', { value: c, text: c, selected: c === lv.category }); }));
      catSel.addEventListener('change', function () { lv.category = catSel.value; saveLv(); drawList(); });
      const heatChips = crafted.data.deals ? M.HEAT.map(function (x) {
        const on = lv.heat.indexOf(x.key) >= 0, n = mine.map(marginRow).filter(function (r) { return r.heat === x.key; }).length;
        return h('button', { class: 'b sm chip heat-' + x.key + (on ? ' on' : ''), text: x.icon + ' ' + n,
          title: x.label + (x.key === 'hot' ? ': selling fast enough that the sales rule suggests raising the price' : x.key === 'cold' ? ': no sale for long enough that the sales rule suggests lowering the price' : ': neither') + ' (Settings > Crafted item pricing). Click to show only these.',
          onclick: function () { lv.heat = on ? lv.heat.filter(function (k) { return k !== x.key; }) : lv.heat.concat([x.key]); saveLv(); drawList(); } });
      }) : null;
      const nAttn = mine.map(marginRow).filter(function (r) { return r.attention; }).length;
      const attnChip = crafted.data.deals ? h('button', { class: 'b sm chip attn-chip' + (lv.attention ? ' on' : ''), text: '! ' + nAttn,
        title: 'Should be selling but is not: no sale for a week or more at this price while the item sells for other sellers on UEX, or your price is well above the market average for your band. Hover the ! on a listing for why. Click to show only these.',
        onclick: function () { lv.attention = !lv.attention; saveLv(); drawList(); } }) : null;
      const nWtb = mine.map(marginRow).filter(function (r) { return r.wtb > 0; }).length;
      const wtbChip = live ? h('button', { class: 'b sm chip wtb-chip' + (lv.wtbOnly ? ' on' : ''), text: 'WTB ' + nWtb,
        title: 'Listings whose item has at least one WTB (buy) listing from someone on UEX. Click to show only these.',
        onclick: function () { lv.wtbOnly = !lv.wtbOnly; saveLv(); drawList(); } }) : null;
      const any = lv.grades.length || lv.heat.length || lv.category || lv.attention || lv.wtbOnly;
      filters.appendChild(h('div', { class: 'row' }, sortSel, dirBtn, catSel));
      filters.appendChild(h('div', { class: 'row' }, h('span', { class: 'small muted', text: 'Margin:' }), chips,
        heatChips ? h('span', { class: 'small muted', text: ' Sales:' }) : null, heatChips, attnChip, wtbChip,
        any ? h('button', { class: 'b sm', text: 'Clear', onclick: function () { lv.grades = []; lv.heat = []; lv.category = ''; lv.attention = false; lv.wtbOnly = false; saveLv(); drawList(); } }) : null, countEl));
    }
    function gradeRange(g) {
      const t = M.thresholds(S.settings.marginRatings), next = { A: null, B: t.A, C: t.B, D: t.C, F: t.D };
      return g === 'F' ? ' (markup under x' + t.D + ')' : ' (markup x' + t[g] + (next[g] ? ' to x' + next[g] : ' or more') + ')';
    }
    // production costs need the mineral prices; sales a week need your UEX deals (both loaded once per session)
    if (!crafted.data.prices && !crafted.data.deals && S.listings.some(function (l) { return (l.posted || []).length; })) crafted.load(false).then(function () { drawList(); });


    const search = h('input', { type: 'text', placeholder: 'Search listings…', oninput: function (e) { q = e.target.value.toLowerCase(); drawList(); } });

    function firstInTab() { const f = S.listings.find(inTab); return f ? f.id : null; }
    const tools = h('div', { class: 'tools' },
      live ? null : h('button', { class: 'b primary sm', text: 'New', onclick: function () { const l = L.newListing({ pricing: L.newPricing() }); S.listings.unshift(l); S.selectedId = l.id; S.save(); drawList(); drawEditor(); } }),
      h('button', { class: 'b sm', text: 'Duplicate', title: live ? 'Copies this listing into Listings as an unposted draft' : '', onclick: function () {
        const l = curListing(); if (!l) return; const c = tables.clone(l); c.id = L.newListing().id; c.posted = []; c.label = (l.label || l.title) + ' (copy)';
        S.listings.unshift(c); S.selectedId = c.id; S.save();
        if (live) { ui.toast('Copy added to Listings', 'ok'); return S.nav('manual'); }
        drawList(); drawEditor();
      } }),
      h('button', { class: 'b sm danger', text: 'Delete', onclick: async function () {
        const l = curListing(); if (!l) return;
        if (!(await ui.confirmBox('Delete local listing?', 'This removes "' + (l.label || l.title) + '" from this app only. It does not remove anything already posted on UEX' + (live ? ': use "Delete on UEX" in its posting history first.' : '.'), 'Delete', true))) return;
        S.listings = S.listings.filter(function (x) { return x.id !== l.id; }); S.selectedId = firstInTab(); S.save(); drawList(); drawEditor();
      } }),
      live ? h('button', { class: 'b sm', text: 'Build missing tables', title: 'Gives every live listing without a multiplier table the best one available: its preset if there is one, otherwise a fit from current UEX asking prices for the item and similar items, with gaps filled from a reference curve.', onclick: buildMissingTables }) : null,
      live ? h('button', { class: 'b sm', text: 'Add stat bonuses', title: 'Finds the sc-craft.tools crafting blueprint for every live listing that has none (exact name match) so each quality band in its description shows the stat bonuses, and the listing switches to weighted pricing when you next open it. Changes stay local until you use "Replace on UEX".', onclick: addStatBonuses }) : null,
      live ? h('button', { class: 'b sm', text: 'Replace on UEX…', title: 'Reposts the live listings you tick as they are now here (each posted anew, then the old one deleted). Listings changed since they were posted are ticked for you.', onclick: bulkReplace }) : null,
      live ? h('button', { class: 'b primary sm', text: 'Sync from UEX', title: 'Imports your active listings from UEX (and refreshes expiry on ones already here). UEX only returns public listings: hidden ones cannot be fetched.', onclick: syncFromUex }) : null,
      h('button', { class: 'b sm', text: 'Reprice…', title: 'Change list prices and repost many at once', onclick: function () { repriceModal(function () { drawList(); drawEditor(); }); } }),
      live ? null : h('button', { class: 'b sm', text: 'Import', onclick: importCsv }),
      h('button', { class: 'b sm', text: 'Export', onclick: async function () { const r = await bridge.exportListings({ listings: S.listings.filter(inTab) }); if (r.ok && r.data) ui.toast('Saved ' + r.data, 'ok'); else if (!r.ok) ui.toast(r.error, 'err'); } }),
      search);

    // Stock (Amr 2026-12-03; any number since Amr 2026-12-10): UEX's POST /marketplace_listings_stock changes a live
    // listing's stock in place, without a repost or staff review. Each live sell listing has its own stock pill in the
    // list, which opens a small box to type the number (or 99 / 0), and the strip at the top sets the stock of the
    // listings ticked in the list (bulk edit). The helpers (setLiveStock, ...) are shared with the listing editor.
    const picked = new Set();
    let lastShown = [], drawStock = function () {}, stockOpen = null, bulkStock = String(STOCK_IN);
    const stockable = stockableLive, inStock = stockIn, setStock = setLiveStock;
    /** The per-listing stock pill in a list row: opens the stock box under the row. */
    function stockToggle(l) {
      if (!stockable(l)) return null;
      const on = inStock(l);
      return h('button', { class: 'b sm stockpill ' + (on ? 'in' : 'out'), text: (on ? 'In stock' + (l.in_stock != null ? ' (' + l.in_stock + ')' : '') : 'Out of stock') + ' ▾',
        title: 'Change the stock on UEX, in place (no repost)',
        onclick: function (e) { e.stopPropagation(); stockOpen = stockOpen === l.id ? null : l.id; drawList(); } });
    }
    /** The stock box under a row: type a number, or 99 / out of stock. */
    function stockBox(l) {
      const stop = function (e) { e.stopPropagation(); };
      const inp = h('input', { type: 'number', min: 0, step: 1, class: 'stocknum', value: l.in_stock != null ? l.in_stock : STOCK_IN, onclick: stop });
      const msg = h('span', { class: 'small bad' });
      const box = h('div', { class: 'stockbox', onclick: stop });
      const go = async function (n) {
        if (n == null) { msg.textContent = 'Enter a whole number, 0 or more.'; inp.focus(); return; }
        box.querySelectorAll('button,input').forEach(function (b) { b.disabled = true; });
        const fails = await setStock([l], n);
        if (fails && !fails.length) stockOpen = null;
        drawList(); drawStock();
      };
      inp.addEventListener('input', function () { msg.textContent = ''; });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(stockNum(inp.value)); if (e.key === 'Escape') { stockOpen = null; drawList(); } });
      box.append('Stock on UEX ', inp,
        h('button', { class: 'b sm primary', text: 'Set on UEX', onclick: function () { go(stockNum(inp.value)); } }),
        h('button', { class: 'b sm', text: String(STOCK_IN), title: 'Back in stock (' + STOCK_IN + ')', onclick: function () { go(STOCK_IN); } }),
        h('button', { class: 'b sm', text: 'Out of stock (0)', onclick: function () { go(0); } }),
        h('span', { class: 'small muted', text: 'In place, no repost' }), msg);
      setTimeout(function () { inp.focus(); inp.select(); }, 0);
      return box;
    }
    /** Bulk edit strip: acts on the listings ticked in the list. */
    function stockBar() {
      const bar = h('div', { class: 'stockbar card' });
      drawStock = draw;
      draw();
      return bar;
      function draw() {
        bar.textContent = '';
        const sel = S.listings.filter(function (l) { return picked.has(l.id) && inTab(l); });
        const n = sel.length, inN = sel.filter(inStock).length;
        bar.appendChild(h('b', { text: 'Bulk edit' }));
        bar.appendChild(h('span', { class: 'small', text: n ? n + ' selected (' + inN + ' in stock, ' + (n - inN) + ' out)' : 'Tick listings in the list to edit them together.' }));
        bar.appendChild(h('button', { class: 'b sm', text: 'Select all shown', disabled: !lastShown.length, onclick: function () { lastShown.forEach(function (l) { picked.add(l.id); }); drawList(); draw(); } }));
        bar.appendChild(h('button', { class: 'b sm', text: 'Select crafted', title: 'Ticks every live crafted listing you sell', onclick: function () { S.listings.filter(function (l) { return inTab(l) && stockable(l) && l.source === 'crafted'; }).forEach(function (l) { picked.add(l.id); }); drawList(); draw(); } }));
        if (n) bar.appendChild(h('button', { class: 'b sm', text: 'Clear', onclick: function () { picked.clear(); drawList(); draw(); } }));
        bar.appendChild(h('span', { class: 'small muted', text: 'Stock:' }));
        const prog = h('span', { class: 'small' });
        const go = function (v) { return async function () {
          bar.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
          await setStock(sel, v, function (d, t) { prog.textContent = 'Updating ' + d + ' / ' + t + '…'; });
          drawList(); draw();
        }; };
        const num = h('input', { type: 'number', min: 0, step: 1, class: 'stocknum', value: bulkStock, title: 'Stock to set on every ticked listing' });
        num.addEventListener('input', function () { bulkStock = num.value; prog.textContent = ''; });
        bar.appendChild(num);
        bar.appendChild(h('div', { class: 'seg' },
          h('button', { class: 'b sm', text: 'Set on UEX', disabled: !n, onclick: function () {
            const v = stockNum(num.value);
            if (v == null) { prog.textContent = 'Enter a whole number, 0 or more.'; return; }
            go(v)();
          } }),
          h('button', { class: 'b sm', text: 'Out of stock (0)', disabled: !n, onclick: go(0) })));
        bar.appendChild(h('span', { class: 'small muted', text: 'In place on UEX: no repost, no new review.' }));
        bar.appendChild(prog);
      }
    }

    // Multiplier tables for live listings that have none. Per listing: preset for the item if one exists; otherwise
    // P.marketTable over (a) the item's own data: current sell listings (quality from field or title, own listings
    // excluded) plus its per-tier price averages, and (b) the per-tier averages of every other item in its category
    // (one request per category). Results are cached per item / category for the run.
    async function buildMissingTables() {
      const todo = S.listings.filter(function (l) { return L.isLive(l) && !L.effectiveTable(l); });
      if (!todo.length) return ui.toast('Every live listing already has a multiplier table.', 'ok');
      const mc = market.context();
      const status = h('div', { class: 'small muted' }), body = h('tbody');
      let stop = false;
      const finish = function () { stop = true; close(); drawList(); drawEditor(); };
      const close = ui.modal(h('div', {}, h('h1', { text: 'Build missing tables' }), status,
        h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Listing', 'Built from', 'Bands from market data', 'Listings used', ''].map(function (x) { return h('th', { text: x }); }))), body),
        h('div', { class: 'small muted', text: 'Asking prices, not sales. Bands without enough data are filled from a reference curve (median of the built-in tables) and the table is marked thin. Imported listings keep their posted description; the table drives the pricing image, and the description too if you turn on "Generate description".' }),
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), h('button', { class: 'b', text: 'Close', onclick: finish }))));
      for (let n = 0; n < todo.length && !stop; n++) {
        const l = todo[n], name = l.label || l.title;
        status.textContent = (n + 1) + '/' + todo.length + ': ' + name;
        const t = await market.bestTable(l, mc);
        if (stop) break;
        l.table = tables.fresh(t.table); l.tableKey = t.tableKey; if (t.presetKey) l.presetKey = l.presetKey || t.presetKey;
        const cells = t.counts ? [t.source, t.marketBands + ' of 6' + (t.thin ? ' (thin)' : ''), t.counts[0] + ' for this item + ' + t.counts[1] + ' category']
          : [t.source, 'hand-researched', '—'];
        S.save();
        body.appendChild(h('tr', {}, h('td', { text: name }), cells.map(function (c) { return h('td', { text: c }); }),
          h('td', {}, h('button', { class: 'b sm', text: 'Review', onclick: function () { S.selectedId = l.id; finish(); } }))));
      }
      if (!stop) status.textContent = 'Done: ' + todo.length + ' table(s) built. Review the thin ones before relying on them.' +
        (S.catalog.items.length ? '' : ' Sync the catalog in Settings so similar items can be used next time.');
    }

    // Crafting blueprints (stat bonuses per band) for live listings that have none, by exact item-name match
    // (craftUI.autoMatch). Listings whose description is not generated from a table are skipped: the bonuses would
    // not show. Nothing is posted: each changed listing still needs "Replace on UEX".
    async function addStatBonuses() {
      const todo = S.listings.filter(function (l) { return L.isLive(l) && !l.craft; });
      if (!todo.length) return ui.toast('Every live listing already has a crafting blueprint.', 'ok');
      const status = h('div', { class: 'small muted' }), body = h('tbody');
      let stop = false, added = 0;
      const finish = function () { stop = true; close(); drawList(); drawEditor(); };
      const close = ui.modal(h('div', {}, h('h1', { text: 'Add stat bonuses' }), status,
        h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Listing', 'Result', ''].map(function (x) { return h('th', { text: x }); }))), body),
        h('div', { class: 'small muted', text: 'Blueprints come from sc-craft.tools. Only exact name matches are added; pick the others by hand in the listing (Title & description > Find blueprint). Nothing changes on UEX until you use "Replace on UEX" on each listing.' }),
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), h('button', { class: 'b', text: 'Close', onclick: finish }))));
      for (let n = 0; n < todo.length && !stop; n++) {
        const l = todo[n], name = l.label || l.title;
        status.textContent = (n + 1) + '/' + todo.length + ': ' + name;
        let result;
        if (!L.effectiveTable(l)) result = 'Skipped: no multiplier table (use Build missing tables first)';
        else if (!l.autoDescription) result = 'Skipped: the description is written by hand (turn on "Generate description")';
        else {
          const m = await craftUI.autoMatch(l);
          if (stop) break;
          if (m.attached) { added++; S.save(); result = 'Added ' + l.craft.name + ': ' + (UEX.crafting.stats(l.craft).join(', ') || 'no quality effects'); }
          else result = 'Not added for "' + m.query + '": ' + m.why;
        }
        body.appendChild(h('tr', {}, h('td', { text: name }), h('td', { text: result }),
          h('td', {}, h('button', { class: 'b sm', text: 'Review', onclick: function () { S.selectedId = l.id; finish(); } }))));
      }
      if (!stop) status.textContent = 'Done: ' + added + ' of ' + todo.length + ' listing(s) now show stat bonuses.' + (added ? ' Use "Replace on UEX" on each to post the new description.' : '');
    }

    // "Replace on UEX" for many live listings at once: the same bridge.repost as the posting-history button, one listing
    // after another. Ticked by default: listings whose title, description or price differ from what went live
    // (L.liveState). Posts recorded before signatures existed are "unknown" until Sync from UEX reads them back.
    function bulkReplace() {
      if (!S.settings.production) return ui.toast('Switch the environment to LIVE first: these are live listings.', 'err');
      const o = { storeFooter: S.settings.storeFooter };
      const rows = S.listings.filter(L.isLive).map(function (l) {
        const p = liveEntry(l), errors = L.validate(l, o).errors;
        return { l: l, p: p, state: L.liveState(l, p, o), errors: errors };
      });
      if (!rows.length) return ui.toast('Nothing is live.', 'err');
      const STATE = { changed: 'Changed since posted', same: 'Same as live', unknown: 'Unknown (posted before change tracking)' };
      rows.forEach(function (r) { r.pick = r.state === 'changed' && !r.errors.length; });
      const unknown = rows.filter(function (r) { return r.state === 'unknown'; }).length;
      const status = h('div', { class: 'small muted' }), body = h('tbody');
      const count = h('span', { class: 'small muted' });
      let running = false, stop = false;
      function recount() { count.textContent = rows.filter(function (r) { return r.pick; }).length + ' ticked'; }
      function draw() {
        body.textContent = '';
        rows.forEach(function (r) {
          const box = h('input', { type: 'checkbox', checked: r.pick, disabled: r.errors.length > 0 || running });
          box.addEventListener('change', function () { r.pick = box.checked; recount(); });
          r.result = h('td', { text: r.errors.length ? 'Cannot post: ' + r.errors.join(' ') : '' });
          body.appendChild(h('tr', {}, h('td', {}, box), h('td', { text: r.l.label || r.l.title }), h('td', { text: '#' + r.p.id_listing }),
            h('td', { class: 'num', text: ui.fmt(r.l.price) }), h('td', { text: STATE[r.state] }), r.result));
        });
        recount();
      }
      const pickAll = function (v) { return function () { if (running) return; rows.forEach(function (r) { r.pick = v && !r.errors.length; }); draw(); }; };
      const go = h('button', { class: 'b live', text: 'Replace ticked listings', onclick: async function () {
        const todo = rows.filter(function (r) { return r.pick; });
        if (!todo.length) return ui.toast('Tick at least one listing.', 'err');
        const hidden = todo.filter(function (r) { return r.l.is_hidden; }).length;
        if (S.settings.confirmProduction && !(await ui.confirmBox('Replace ' + todo.length + ' LIVE listing(s)?',
          'Each is posted anew as it is now here (title, description, price, cover), then the old listing is deleted: new id and URL, fresh expiry. ' +
          (hidden ? hidden + ' will be HIDDEN; the other ' + (todo.length - hidden) + ' go public once UEX staff approve them.' : 'They are not hidden: they go public once UEX staff approve them.'),
          'Yes, replace live', true))) return;
        running = true; go.disabled = true; draw();
        let ok = 0, failed = 0;
        for (let i = 0; i < todo.length && !stop; i++) {
          const r = todo[i];
          status.textContent = 'Replacing ' + (i + 1) + '/' + todo.length + ': ' + (r.l.label || r.l.title);
          r.result.textContent = 'Replacing…';
          const res = await bridge.repost({ listing: r.l, oldId: r.p.id_listing, production: true });
          if (!res.ok) {
            failed++;
            // the old listing was deleted on UEX even though the new post failed: stop tracking it
            if (res.code === 'old_deleted_post_failed') { r.l.posted = r.l.posted.filter(function (x) { return x.id_listing !== r.p.id_listing; }); S.save(); }
            r.result.textContent = 'Failed: ' + res.error;
            continue;
          }
          r.l.posted = r.l.posted.filter(function (x) { return x.id_listing !== r.p.id_listing; });
          r.l.posted.unshift(L.postEntry(r.l, res.data.created, { production: true, storeFooter: S.settings.storeFooter }));
          S.save(); ok++;
          r.result.textContent = 'Now #' + res.data.created.id_listing + (res.data.deleted ? '' : '; old #' + r.p.id_listing + ' NOT deleted: ' + res.data.deleteError);
        }
        running = false;
        status.textContent = (stop ? 'Stopped. ' : 'Done: ') + ok + ' replaced' + (failed ? ', ' + failed + ' failed (see the rows)' : '') + '.';
      } });
      const close = ui.modal(h('div', {}, h('h1', { text: 'Replace on UEX (LIVE)' }),
        h('div', { class: 'small muted', text: 'Posts each ticked listing as it is now here, then deletes its old UEX listing (new id and URL, fresh expiry; likely re-approval by UEX staff). Listings changed since they were posted are ticked for you.' }),
        unknown ? h('div', { class: 'msg warn', text: unknown + ' listing(s) were posted before this version tracked what went live, so they show as Unknown. Close this and use "Sync from UEX" first to compare them, or tick them yourself.' }) : null,
        h('div', { class: 'row' }, h('button', { class: 'b sm', text: 'Tick all', onclick: pickAll(true) }), h('button', { class: 'b sm', text: 'Tick none', onclick: pickAll(false) }), count),
        h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['', 'Listing', 'Live', 'List price', 'State', 'Result'].map(function (x) { return h('th', { text: x }); }))), body),
        status,
        h('div', { class: 'row' }, h('div', { class: 'spacer' }),
          h('button', { class: 'b', text: 'Close', onclick: function () { stop = true; close(); drawList(); drawEditor(); } }), go)));
      draw();
    }

    // Backfill: pull this account's active listings from UEX into Published listings, photos included.
    async function syncFromUex() {
      ui.toast('Fetching your listings from UEX…');
      let res; try { res = await syncMine(); } catch (e) { return ui.toast(e.message, 'err'); }
      if (res.created[0]) S.selectedId = res.created[0].id;
      drawList(); drawEditor();
      ui.toast('UEX user ' + res.username + ': ' + res.rows + ' active listing(s). Imported ' + res.created.length + ', refreshed ' + res.updated + '.' +
        (res.photoErrs ? ' ' + res.photoErrs + ' photo(s) could not be downloaded.' : '') + ' Hidden listings are not returned by UEX.', res.photoErrs ? 'err' : 'ok');
    }

    async function importCsv() {
      const r = await bridge.importListings();
      if (!r.ok) return ui.toast(r.error, 'err');
      if (!r.data) return;
      let n = 0;
      r.data.forEach(function (o) {
        const l = L.newListing();
        ['label', 'presetKey', 'title', 'operation', 'currency', 'unit', 'source', 'availability', 'location', 'assetFolder', 'tableKey'].forEach(function (k) { if (o[k]) l[k] = o[k]; });
        const imgs = o.images || o.imagePath; // imagePath: CSVs exported before the gallery existed
        if (imgs) l.images = String(imgs).split('|').map(function (s) { return s.trim(); }).filter(Boolean);
        ['id_category', 'id_item', 'price', 'priceStep', 'in_stock', 'durability', 'hours_expiration'].forEach(function (k) { if (o[k] !== undefined && o[k] !== '') l[k] = Number(String(o[k]).replace(/[, ]/g, '')); });
        if (l.presetKey && PR.items.find(function (i) { return i.key === l.presetKey; }) && !o.tableKey) applyPreset(l, l.presetKey, true);
        if (l.tableKey && !l.table) { const t = findTable(l.tableKey); if (t) l.table = tables.fresh(t); }
        S.listings.push(l); n++;
      });
      S.save(); drawList(); ui.toast('Imported ' + n + ' listings', 'ok');
    }

    function drawEditor() {
      ed.textContent = '';
      const l = curListing();
      if (!l || !inTab(l)) { ed.appendChild(h('div', { class: 'muted', text: live ? 'Select a live listing.' : 'Select or create a listing.' })); return; }
      ed.appendChild(editor(l, function () { drawList(); }, drawEditor));
    }

    const split = h('div', { class: 'split' }, h('div', { class: 'listcol' }, tools, filters, items), ed);
    // #main lays its children out in a row, so the stock strip and the list go in a column of their own.
    main.appendChild(live ? h('div', { class: 'livewrap' }, stockBar(), split) : split);
    const sel = curListing();
    if (!sel || !inTab(sel)) S.selectedId = firstInTab();
    drawList(); drawEditor();
  }

  function applyPreset(l, key, keepIds) {
    const it = PR.items.find(function (i) { return i.key === key; }); if (!it) return;
    l.presetKey = key;
    if (!l.label) l.label = it.name;
    if (!l.title) l.title = it.name;
    l.id_item = it.itemId; l.tableKey = it.table; l.table = tables.fresh(PR.tables[it.table]);
    if (!keepIds || !l.price) l.price = it.base;
    const ci = S.catalog.items.find(function (x) { return x.id === it.itemId; });
    if (ci) l.id_category = ci.id_category;
    L.fillCompareItem(l, S.catalog, true);
  }

  /** The editor's "In stock" field. Not posted yet: a plain number that goes up with the post. Live: a box and
   *  "Update on UEX", which changes the stock in place (no repost); l.in_stock only follows once UEX accepts it. */
  function stockField(l, B, redraw) {
    const hint = 'Whole number. 0 = out of stock (shows as sold out). Crafted items start at ' + STOCK_IN + '.';
    if (!stockableLive(l) || !liveIds(l).length) return ui.field('In stock', B('in_stock', { type: 'number', min: 0, step: 1 }), '', hint);
    const inp = h('input', { type: 'number', min: 0, step: 1, value: l.in_stock != null ? l.in_stock : '' });
    const msg = h('div', { class: 'small muted', text: 'On UEX now: ' + (l.in_stock != null ? l.in_stock : 'unknown') + '. Update changes it in place, nothing is reposted.' });
    const go = async function () {
      const n = stockNum(inp.value);
      if (n == null) { msg.textContent = 'Enter a whole number, 0 or more.'; msg.className = 'small bad'; return; }
      btn.disabled = true;
      await setLiveStock([l], n);
      redraw();
    };
    const btn = h('button', { class: 'b sm', text: 'Update on UEX', onclick: function (e) { e.preventDefault(); go(); } });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    return h('div', { class: 'stockf' }, h('span', { class: 'fh' }, 'In stock (live)'), h('div', { class: 'stockrow' }, inp, btn), msg);
  }

  /**
   * The Pricing section: the Pricing card (renderer/pricecard.js) with its Advanced fold (table template, cost per item,
   * rounding, Start at 600-699, the table editor, crafted materials/weights/sales). Shared by the listing editor and the
   * wizard's Quality & price step (Amr 2026-12-10: "the wizard pricing interface should be exactly the same as existing
   * listing pricing interface"). o = { changed() (listing edited: save it), redraw() (redraw the whole editor or step),
   * refreshDesc() (optional: the description preview), draft (true in the wizard: not posted yet) }. Returns the card.
   */
  function pricingSection(l, o) {
    const changed = o.changed, redraw = o.redraw, refreshDesc = o.refreshDesc || function () {};
    const B = function (key, opt) { opt = opt || {}; const f = opt.onchange; opt.onchange = function (v) { if (f) f(v); changed(); }; return ui.bind(l, key, opt); };
    const tbl = L.effectiveTable(l);
    const tableSel = h('select', {}, h('option', { value: '', text: '— no table —' }), libraryTables().map(function (t) { return h('option', { value: t.key, text: t.name, selected: t.key === l.tableKey }); }));
    tableSel.addEventListener('change', function () {
      l.tableKey = tableSel.value; l.table = tableSel.value ? tables.fresh(findTable(tableSel.value)) : null; if (l.valuation) l.valuation.baseTable = null; changed(); redraw();
    });
    const edHolder = h('div');
    let pc = null; // the Pricing card (renderer/pricecard.js)
    function refreshAll() { changed(); if (edHolder.firstChild && edHolder.firstChild.refresh) edHolder.firstChild.refresh(); if (pc && pc.refresh) pc.refresh(); refreshDesc(); }

    // One Pricing card (Amr 2026-12-10): list price, pricing method and the band prices; the rest under Advanced.
    // Crafted listings (a blueprint with quality effects) keep weighted pricing's materials, multiplier, sales and bonus
    // weights there (renderer/crafted.js), and the table editor (bands, labels, multipliers) is there for every listing.
    const isCrafted = UEX.valuation.isCrafted(l);
    const advanced = [
      h('div', { class: 'grid' },
        ui.field('Pricing table template (copied into this listing)', tableSel),
        ui.field('Your cost per item (UEC, optional)', B('unitCost', { type: 'number', min: 0, onchange: refreshAll }), '',
          'Only for the margin rating and Fixed markup in this app; never posted. What one item cost you to buy or make. ' + (isCrafted ? 'Leave it empty to use the production cost from the blueprint materials.' : 'Without it this listing has no margin rating.')),
        ui.field('Round computed prices to', (function () {
          const s = h('select', {}, STEPS.map(function (o) { return h('option', { value: o.value, text: o.label, selected: o.value === (l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep) }); }));
          s.addEventListener('change', function () { l.priceStep = Number(s.value); refreshAll(); }); return s;
        })())),
      tbl && tbl.thin ? h('div', { class: 'small muted', text: '⚠ Thin market data behind this table — review the multipliers.' }) : null,
      startAt600(),
      l.table ? h('h3', { text: 'Bands: ranges, labels, multipliers, negotiable' }) : null,
      edHolder,
      isCrafted ? crafted.section(l, { changed: refreshAll, redraw: redraw, editor: edHolder, advanced: true }) : null,
    ];
    pc = pricecard.render(l, { changed: refreshAll, redraw: redraw, tableSelect: tableSel, advanced: advanced, draft: !!o.draft });
    // For items whose 5xx quality sells in in-game stores: the table starts at 600-699, which becomes the listed band.
    // With a list price, every remaining band keeps its price (P.startAtPrice) and the list price becomes 600-699's.
    function startAt600() {
      const t = l.table, next = t && t.bands[t.refBand].min < 600 ? P.startAt(t, 600) : null;
      if (!next) return null;
      return h('div', { class: 'row' }, h('button', { class: 'b sm', text: 'Start at 600-699', onclick: function () {
        const kept = l.price > 0 ? P.startAtPrice(t, 600, Number(l.price), l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep) : null;
        if (kept) { l.table = kept.table; l.price = kept.base; } else l.table = next;
        // weighted pricing refits to the new table and keeps the multiplier: the UEX price moves to 600-699's
        if (l.valuation && l.valuation.baseTable) { l.valuation.baseTable = tables.clone(l.table); l.valuation.uexPrice = l.price / (l.valuation.multiplier || 1); }
        changed(); redraw();
        ui.toast('Now listed at 600-699' + (l.price > 0 ? ' for ' + ui.fmt(l.price) + ' UEC' : '') + '. Lower bands were removed.', 'ok');
      } }), h('span', { class: 'small muted', text: 'For items whose 5xx quality sells in in-game stores: drops the bands below 600 and lists the price for 600-699.' }));
    }
    if (l.table) {
      edHolder.appendChild(tables.tableEditor({
        table: l.table, getBase: function () { return l.price; }, getStep: function () { return l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep; },
        setBase: function (v) { l.price = v; if (l.valuation && l.valuation.baseTable) { l.valuation.uexPrice = v / (l.valuation.multiplier || 1); l.valuation.baseTable = tables.clone(l.table); } },
        getItemId: function () { return l.id_item; }, compact: true,
        onChange: function () {
          // a hand edit of a crafted table stops the weighted curve from overwriting it
          if (isCrafted && l.valuation && !l.valuation.manual) { l.valuation.manual = true; l.pricing = Object.assign({}, l.pricing, { method: 'manual' }); }
          changed(); if (pc && pc.refresh) pc.refresh(); refreshDesc();
        },
      }));
      // From the old Pricing tables tab (dropped in v1.9.27, Amr 2026-12-04): keep this table in the library for other
      // listings, and the full price list as text.
      const step = function () { return l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep; };
      const custom = l.tableKey.indexOf('custom:') === 0 && S.customTables[l.tableKey.slice(7)];
      edHolder.appendChild(h('div', { class: 'row' },
        h('button', { class: 'b sm', text: 'Save as custom table…', title: 'Adds this table to the Multiplier table list above, for other listings.', onclick: async function () {
          const name = await askName((custom ? l.tableKey.slice(7) : l.table.name || l.title || '').replace(/^★ /, '')); if (!name) return;
          const t = tables.clone(l.table); t.name = name; S.customTables[name] = t;
          const r = await bridge.saveTables({ tables: S.customTables }); if (!r.ok) return ui.toast(r.error, 'err');
          l.tableKey = 'custom:' + name; changed(); ui.toast('Saved "' + name + '"', 'ok'); redraw();
        } }),
        custom ? h('button', { class: 'b sm danger', text: 'Delete custom table', title: 'Removes "' + l.tableKey.slice(7) + '" from the library. This listing keeps its copy.', onclick: async function () {
          if (!(await ui.confirmBox('Delete custom table?', '"' + l.tableKey.slice(7) + '" is removed from the table list. Listings keep the copy they have.', 'Delete', true))) return;
          delete S.customTables[l.tableKey.slice(7)]; await bridge.saveTables({ tables: S.customTables }); l.tableKey = ''; changed(); redraw();
        } }) : null,
        h('button', { class: 'b sm', text: 'Copy price list', disabled: !(l.price > 0), title: 'Every quality band with its price, as text', onclick: function () { ui.copy(P.buildPriceListText(l.table, Number(l.price), step())); } }),
        h('button', { class: 'b sm', text: 'Save price list…', disabled: !(l.price > 0), onclick: function () { bridge.saveText({ name: 'price-list.txt', text: P.buildPriceListText(l.table, Number(l.price), step()) }); } })));
    } else if (l.tableKey) {
      edHolder.appendChild(h('button', { class: 'b sm', text: 'Load table', onclick: function () { const t = findTable(l.tableKey); if (t) { l.table = tables.fresh(t); changed(); redraw(); } } }));
    }

    return pc;
  }

  function editor(l, listChanged, redraw) {
    const root = h('div');
    const changed = function () { S.save(); listChanged(); };
    const B = function (key, o) { o = o || {}; const f = o.onchange; o.onchange = function (v) { if (f) f(v); changed(); }; return ui.bind(l, key, o); };
    const C = function (key, label) { return ui.check(l, key, label, changed); };
    const tbl = L.effectiveTable(l);

    root.appendChild(h('h1', { text: l.label || l.title || 'New listing' }));

    // ---- item
    const results = h('div', { class: 'results hidden' });
    const itemSearch = h('input', { type: 'text', placeholder: S.catalog.items.length ? 'Search items by name…' : 'Catalog empty — sync it in Settings' });
    itemSearch.addEventListener('input', function () {
      const q = itemSearch.value.toLowerCase(); results.textContent = '';
      if (q.length < 2) return results.classList.add('hidden');
      const hits = S.catalog.items.filter(function (i) { return i.name.toLowerCase().indexOf(q) >= 0; }).slice(0, 40);
      results.classList.remove('hidden');
      hits.forEach(function (i) {
        results.appendChild(h('div', { text: i.name + '  ·  ' + catName(i.id_category) + '  ·  #' + i.id, onclick: function () {
          l.id_item = i.id; l.id_category = i.id_category; L.applyDefaultUnit(l); if (!l.title) l.title = i.name; if (!l.label) l.label = i.name;
          L.fillCompareItem(l, S.catalog, true); changed(); redraw();
        } }));
      });
      if (!hits.length) results.appendChild(h('div', { class: 'muted', text: 'No match' }));
    });

    root.appendChild(h('h2', { text: 'Item' }));
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'grid' },
        ui.field('Local label (only in this app)', B('label')),
        ui.field('Item id (id_item)', B('id_item', { type: 'number' })),
        ui.field('Category id (id_category) — required', B('id_category', { type: 'number' }))),
      h('div', { class: 'small muted', text: (l.id_item ? 'Item: ' + (itemName(l.id_item) || '#' + l.id_item) : 'No item') + (l.id_category ? '  ·  Category: ' + (catName(l.id_category) || '#' + l.id_category) : '') }),
      h('div', { class: 'row' }, ui.field('Find item', itemSearch)), results));

    // ---- pricing (the same section is the wizard's Quality & price step: pricingSection below)
    root.appendChild(h('h2', { text: 'Pricing' }));
    const descBox = h('textarea', { readonly: true, rows: 6 });
    const counter = h('span', { class: 'muted small' });
    function refreshDesc() {
      const d = L.buildDescription(l, { storeFooter: S.settings.storeFooter }); descBox.value = d; counter.textContent = d.length.toLocaleString() + ' / 65,535 characters';
      titlePrev.textContent = 'Title as posted: ' + L.buildTitle(l) + '  (' + L.buildTitle(l).length + '/140)';
    }
    const titlePrev = h('div', { class: 'small muted' });
    root.appendChild(pricingSection(l, { changed: changed, redraw: redraw, refreshDesc: function () { refreshDesc(); } }));

    // ---- text
    root.appendChild(h('h2', { text: 'Title & description' }));
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'grid wide' }, ui.field('Title (letters, digits, spaces, dashes)', B('title', { onchange: refreshDesc }))),
      C('titleQuality', 'Append "Q<listed band> price - multipliers in description" to the title (UEX has no quality field)'),
      titlePrev,
      C('autoDescription', 'Generate description from the multiplier table'),
      (function () {
        const box = h('div');
        if (l.autoDescription) {
          box.appendChild(h('div', { class: 'grid wide' },
            ui.field('Footer sentence', B('descriptionFooter', { onchange: refreshDesc })),
            ui.field('Extra text (new line after the table)', B('descriptionExtra', { area: true, rows: 3, onchange: refreshDesc }))));
          box.appendChild(craftUI.picker(l, function () { changed(); refreshDesc(); }));
          box.appendChild(h('div', { class: 'grid wide' },
            ui.field('Battlestations compare link: part name (empty = no link)', ui.bind(l, 'compareItem', { onchange: function () { changed(); refreshDesc(); } }), '',
              'Adds a link to Battlestations showing this part at each band\'s quality side by side. Filled in for ship components (shields, power plants, coolers, quantum drives, radars); use the part\'s in-game name.')));
          box.appendChild(h('div', { class: 'row' }, h('button', { class: 'b sm', text: 'Open compare link', title: 'Opens the link in your browser, as a buyer would see it', onclick: function () {
            const u = L.compareUrl(l); if (!u) return ui.toast('No link: set a part name and a quality table first.', 'err');
            bridge.openExternal({ url: u }).then(function (r) { if (!r.ok) ui.toast(r.error, 'err'); });
          } })));
          box.appendChild(ui.field('Generated description (read-only)', descBox));
        } else box.appendChild(ui.field('Description (manual)', B('descriptionManual', { area: true, rows: 8, onchange: refreshDesc })));
        return box;
      })(),
      h('div', { class: 'row' }, counter, h('button', { class: 'b sm', text: 'Copy description', onclick: function () { ui.copy(L.buildDescription(l, { storeFooter: S.settings.storeFooter })); } }))));
    refreshDesc();

    // ---- details
    root.appendChild(h('h2', { text: 'Listing details' }));
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'grid' },
        ui.field('Operation', B('operation', { options: PR.enums.operation })),
        ui.field('Type', B('type', { options: PR.enums.type })),
        ui.field('Unit (required)', B('unit')),
        ui.field('Currency', B('currency', { options: PR.enums.currency })),
        ui.field('Language', B('language', { options: PR.enums.language })),
        ui.field('Source', B('source', { options: PR.enums.source })),
        ui.field('Availability', B('availability', { options: PR.enums.availability })),
        stockField(l, B, function () { listChanged(); redraw(); }),
        ui.field('Durability % (0-100, optional)', B('durability', { type: 'number', min: 0, max: 100 })),
        ui.field('Expires after (hours)', B('hours_expiration', { options: PR.enums.hours_expiration })),
        ui.field('Location (optional)', B('location')),
        ui.field('Video URL (optional)', B('video_url')),
        ui.field('Star system id (optional)', B('id_star_system', { type: 'number' })),
        ui.field('Terminal id (optional)', B('id_terminal', { type: 'number' }))),
      h('div', { class: 'row' }, C('is_hidden', 'Hidden (posts without staff approval; not shown publicly)'), C('is_tv_allowed', 'Allow on UEX TV'))));

    // ---- image
    root.appendChild(h('h2', { text: 'Images' }));
    root.appendChild(imageCard(l, changed, redraw));

    // ---- post
    root.appendChild(h('h2', { text: 'Post' }));
    root.appendChild(postCard(l, redraw, changed));
    return root;
  }

  // =============================================================== IMAGE
  function baseName(p) { return String(p).split(/[\\/]/).pop(); }

  function imageCard(l, changed, redraw) {
    const card = h('div', { class: 'card' });
    const others = function () { return S.listings.filter(function (x) { return x !== l && x.assetFolder; }).map(function (x) { return x.assetFolder; }); };
    const folderInput = h('input', { type: 'text', value: l.assetFolder, placeholder: L.assetFolderName(l, others()) });
    folderInput.addEventListener('change', function () { l.assetFolder = L.slug(folderInput.value); folderInput.value = l.assetFolder; changed(); });
    function ensureFolder() {
      if (!l.assetFolder) { l.assetFolder = L.assetFolderName(l, others()); folderInput.value = l.assetFolder; changed(); }
      return l.assetFolder;
    }

    const gallery = h('div', { class: 'gallery' });
    const info = h('div', { class: 'small muted' });
    function drawGallery() {
      gallery.textContent = '';
      const imgs = l.images;
      info.textContent = !imgs.length ? 'No images yet. UEX takes JPG or PNG up to 10 MB. The first image is the cover.'
        : imgs.length === 1 ? 'This image is the cover and is sent with the post.'
          : 'The cover (first) is sent with the post: the UEX API takes only one image. Add the other ' + (imgs.length - 1) + ' on the UEX website after posting (open the listing from Posting history).';
      imgs.forEach(function (p, i) {
        const im = h('img', { class: 'gthumb', alt: '' });
        const meta = h('div', { class: 'small muted gname', text: baseName(p) });
        bridge.thumb({ path: p }).then(function (r) {
          if (r.ok && r.data) { im.src = r.data.thumb; meta.textContent = baseName(p) + ' · ' + (r.data.bytes / 1048576).toFixed(2) + ' MB'; }
          else meta.textContent = 'Missing: ' + baseName(p);
        });
        gallery.appendChild(h('div', { class: 'gtile' + (i === 0 ? ' cover' : ''), title: p },
          i === 0 ? h('span', { class: 'badge ok', text: 'cover' }) : null, im, meta,
          h('div', { class: 'row' },
            h('button', { class: 'b sm', text: '◀', disabled: i === 0, title: 'Move left', onclick: function () { move(i, -1); } }),
            h('button', { class: 'b sm', text: '▶', disabled: i === imgs.length - 1, title: 'Move right', onclick: function () { move(i, 1); } }),
            i > 0 ? h('button', { class: 'b sm', text: 'Make cover', onclick: function () { move(i, -i); } }) : null,
            composer.isGenerated(p) ? null : h('button', { class: 'b sm', text: 'Crop…', title: 'Crop this photo (e.g. inside a coloured frame, above name text) and use the cropped copy in its place. The original file stays in the folder.', onclick: async function () {
              const c = await composer.cropImage(p, ensureFolder()); if (!c) return;
              l.images[i] = c.path; changed(); drawGallery(); ui.toast('Cropped: ' + baseName(c.path), 'ok');
            } }),
            composer.isGenerated(p) ? null : h('button', { class: 'b sm', text: 'Enhance ×2', title: 'Doubles the resolution with the local enhancement model and uses the sharper copy in its place (about a minute for a large photo). The original file stays in the folder.', onclick: async function (e) {
              const b = e.currentTarget; b.disabled = true;
              const r = await composer.enhanceOf(p, ensureFolder(), function (m) { b.textContent = m ? (m.match(/\d+%/) || ['…'])[0] : 'Enhance ×2'; });
              if (!r) { b.disabled = false; b.textContent = 'Enhance ×2'; return; }
              l.images[i] = r.path; changed(); drawGallery(); ui.toast('Enhanced to ' + r.width + '×' + r.height, 'ok');
            } }),
            composer.isGenerated(p) ? null : h('button', { class: 'b sm', text: 'Recompose',
              title: 'Cuts the product out of this photo, places it on the template with a caption, and saves the result as the cover (plus the pricing image). The photo itself stays in the gallery.',
              onclick: async function (e) {
                const b = e.currentTarget; b.disabled = true; b.textContent = 'Working…';
                const ok = await composer.recompose(l, { changed: changed, ensureFolder: ensureFolder, add: add }, p);
                if (ok) redraw(); else { b.disabled = false; b.textContent = 'Recompose'; }
              } }),
            composer.isGenerated(p) ? null : h('button', { class: 'b sm', text: 'Border',
              title: 'Puts this image as it is inside the Osiris\'s Arsenal frame (no cut-out, no caption) and uses the framed copy in its place. Small images are enhanced first. The original file stays in the folder.',
              onclick: async function (e) {
                const b = e.currentTarget; b.disabled = true; b.textContent = 'Working…';
                const r = await composer.applyBorder(l, { changed: changed, ensureFolder: ensureFolder, add: add }, p);
                if (!r) { b.disabled = false; b.textContent = 'Border'; return; }
                l.images[i] = r.path; changed(); drawGallery(); ui.toast('Border applied: ' + baseName(r.path), 'ok');
              } }),
            h('button', { class: 'b sm danger', text: '✕', title: 'Remove from this listing (the file stays in the folder)', onclick: function () { imgs.splice(i, 1); changed(); drawGallery(); } }))));
      });
    }
    function move(i, d) { const x = l.images.splice(i, 1)[0]; l.images.splice(i + d, 0, x); changed(); drawGallery(); }
    // at: true = make cover, a number = insert at that index, omitted = append. Re-adding a path moves it.
    function add(entries, at) {
      entries.forEach(function (e) {
        const was = l.images.indexOf(e.path); if (was >= 0) l.images.splice(was, 1);
        const pos = at === true ? 0 : typeof at === 'number' ? Math.min(at, l.images.length) : l.images.length;
        l.images.splice(pos, 0, e.path);
      });
      changed(); drawGallery();
    }

    card.appendChild(h('div', { class: 'grid wide' }, ui.field('Asset folder (under ' + (S.assets.root || 'the assets folder') + ')', folderInput, '',
      'Folder that holds every image for this listing: gallery images at the top level, product shots in sources/ and background-removed versions in cutouts/. Created on first use; type an existing folder name (e.g. defiance) to reuse it.')));
    // pasted / dropped images and wiki pictures (the wiki credit is drawn into the gallery copy)
    const galleryIn = { folder: ensureFolder, onAdded: async function (entries, credit) {
      if (!credit) return add(entries);
      const c = await composer.withCredit(ensureFolder(), entries[0].path, credit.text);
      l.imageCredits = (l.imageCredits || []).concat([credit], c ? [Object.assign({}, credit, { path: c.path })] : []);
      add(c ? [c] : entries);
    }, query: function () { return composer.defaultCaption(l); } };
    card.appendChild(info); card.appendChild(imagein.zone(gallery, galleryIn));
    card.appendChild(h('div', { class: 'row' },
      h('button', { class: 'b sm', text: 'Add images…', title: 'Pick one or more finished JPG/PNG images. They are copied into the asset folder. You can also paste (Ctrl+V) or drop images onto the gallery.', onclick: async function () {
        const r = await bridge.pickImage({ folder: ensureFolder() }); if (!r.ok) return ui.toast(r.error, 'err');
        add(r.data);
      } }),
      imagein.wikiButton(galleryIn),
      h('button', { class: 'b sm', text: 'Open folder', onclick: async function () { const r = await bridge.openAssetFolder({ folder: ensureFolder() }); if (!r.ok) ui.toast(r.error, 'err'); } })));
    drawGallery();

    // compose from the template
    card.appendChild(h('h3', { text: 'Compose from template' }));
    card.appendChild(h('div', { class: 'small muted', text: 'Add product shots: the background is removed locally, the products are placed on template.png with captions, and the result is saved into the asset folder as the cover.' }));
    card.appendChild(composer.card(l, { changed: changed, ensureFolder: ensureFolder, add: add }));

    // optional OpenAI generation
    const gen = { prompt: '', refs: '' };
    card.appendChild(h('details', {}, h('summary', { class: 'small muted', text: 'Optional: generate or edit an image with OpenAI (needs an OpenAI API key in Settings)' }),
      h('div', { class: 'grid wide' }, ui.field('Prompt', h('textarea', { rows: 3, oninput: function (e) { gen.prompt = e.target.value; } }))),
      h('div', { class: 'row' },
        h('button', { class: 'b sm', text: 'Generate', onclick: async function () {
          if (!gen.prompt) return ui.toast('Write a prompt first.', 'err'); ui.toast('Generating…');
          const r = await bridge.genImage({ prompt: gen.prompt, folder: ensureFolder() }); if (!r.ok) return ui.toast(r.error, 'err');
          add([r.data]); ui.toast('Image generated and added to the gallery', 'ok');
        } }),
        h('button', { class: 'b sm', text: 'Edit cover image with prompt', onclick: async function () {
          if (!gen.prompt || !l.images[0]) return ui.toast('Needs a prompt and a cover image.', 'err'); ui.toast('Editing…');
          const r = await bridge.editImage({ prompt: gen.prompt, imagePaths: [l.images[0]], folder: ensureFolder() }); if (!r.ok) return ui.toast(r.error, 'err');
          add([r.data], true); ui.toast('Edited image added as cover', 'ok');
        } })),
      h('div', { class: 'small muted', text: 'Generated images can get exact in-game details wrong. Check it before posting; an in-game screenshot is usually safer.' })));
    return card;
  }

  // =============================================================== POST
  function postCard(l, redraw, changed) {
    const card = h('div', { class: 'card' });
    const live = !!S.settings.production;
    const out = h('div');
    const env = live ? 'LIVE' : 'sandbox';

    async function ensureLive(what) {
      if (!live || !S.settings.confirmProduction) return true;
      return ui.confirmBox('Post to LIVE UEX?', 'You are about to ' + what + ' on the live marketplace as "' + (l.label || l.title) + '" at ' + ui.fmt(l.price) + ' UEC. ' +
        (l.is_hidden ? 'It will be HIDDEN: check it on UEX and unhide it when you are happy.' : 'It is NOT hidden: it goes public as soon as UEX staff approve it.'), 'Yes, do it live', true);
    }
    function record(res, replacing) {
      const entry = L.postEntry(l, res, { production: live, storeFooter: S.settings.storeFooter });
      l.posted = (l.posted || []).filter(function (p) { return !replacing || p.id_listing !== replacing; });
      l.posted.unshift(entry); changed();
    }
    // After a post/repost/delete: if the listing changed between draft and live, show it in the other tab.
    function settle() {
      const want = L.isLive(l) ? 'live' : 'listings';
      if ((S.view === 'listings' || S.view === 'live') && S.view !== want) {
        S.selectedId = l.id; S.nav(want === 'live' ? 'live' : 'manual');
        ui.toast(want === 'live' ? 'Posted live: moved to Published listings' : 'No live post left: moved back to Listings', 'ok');
      } else redraw();
    }

    card.appendChild(h('div', { class: 'row' },
      h('button', { class: 'b', text: 'Validate & preview payload', onclick: async function () {
        const r = await bridge.preview({ listing: l, production: live }); out.textContent = '';
        if (!r.ok) return out.appendChild(h('div', { class: 'msg err', text: r.error }));
        r.data.errors.forEach(function (e) { out.appendChild(h('div', { class: 'msg err', text: e })); });
        r.data.warnings.forEach(function (e) { out.appendChild(h('div', { class: 'msg warn', text: e })); });
        if (!r.data.errors.length) out.appendChild(h('div', { class: 'msg ok', text: 'Ready to post (' + env + ').' }));
        out.appendChild(h('pre', { class: 'code', text: JSON.stringify(r.data.payload, null, 2) }));
      } }),
      h('button', { class: 'b primary', text: 'Post new listing (' + env + ')',
        disabled: live && L.isLive(l),
        title: live && L.isLive(l) ? 'This listing is already live on UEX, which refuses a second identical listing. Use "Replace on UEX" in the posting history below to update it.' : '',
        onclick: async function () {
        if (!(await ensureLive('post a new listing'))) return;
        ui.toast('Posting…'); const r = await bridge.post({ listing: l, production: live });
        if (!r.ok) { out.textContent = ''; out.appendChild(h('div', { class: 'msg err', text: r.error })); return ui.toast(r.error, 'err'); }
        record(r.data); ui.toast('Posted #' + r.data.id_listing + ' (' + env + ')', 'ok'); settle();
      } })));
    card.appendChild(out);

    const posted = l.posted || [];
    if (posted.length) {
      card.appendChild(h('div', { class: 'small muted', text: 'Posting history. UEX has no edit call, so "Replace on UEX" posts the listing as it is now here (price, title, description, cover) as a new listing, then deletes the old one: new id and URL, fresh expiry.' }));
      card.appendChild(h('table', { class: 't' },
        h('thead', {}, h('tr', {}, ['When', 'Env', 'Price', 'Listing', 'Expires', ''].map(function (x) { return h('th', { text: x }); }))),
        h('tbody', {}, posted.map(function (p) {
          const sameEnv = !!p.production === live;
          return h('tr', {}, h('td', { text: new Date(p.date).toLocaleString() }),
            h('td', {}, h('span', { class: 'badge ' + (p.production ? 'bad' : 'ok'), text: p.production ? 'live' : 'sandbox' })),
            h('td', { text: ui.fmt(p.price) }), h('td', { text: '#' + p.id_listing }),
            h('td', { text: !p.expires ? '' : Date.now() > p.expires ? 'expired' : new Date(p.expires).toLocaleString() }),
            h('td', {}, h('div', { class: 'row' },
              p.url ? h('button', { class: 'b sm', text: 'Open', onclick: async function () { const r = await bridge.openExternal({ url: p.url }); if (!r.ok) ui.toast(r.error, 'err'); } }) : '',
              p.url && p.production && !(p.expires && Date.now() > p.expires) ? h('button', { class: 'b sm', text: 'Update image on UEX',
                title: 'UEX has no API to change an image, so this opens the ad on UEX and shows the current cover in Explorer: edit the ad there and drag the file into its image upload. Keeps the same listing (id, URL, votes, expiry).',
                onclick: async function () {
                  if (!l.images[0]) return ui.toast('This listing has no cover image yet.', 'err');
                  const o = await bridge.openExternal({ url: p.url }); if (!o.ok) return ui.toast(o.error, 'err');
                  const r = await bridge.revealFile({ path: l.images[0] }); if (!r.ok) return ui.toast(r.error, 'err');
                  ui.toast('Opened the ad and selected ' + baseName(l.images[0]) + ' in Explorer: edit the ad on UEX and drag that file into the image upload' + (l.images[1] ? ' (the pricing image is next to it).' : '.'), 'ok');
                } }) : null,
              h('button', { class: 'b sm', text: 'Replace on UEX', disabled: !sameEnv,
                title: sameEnv ? 'Posts this listing as it is now (price, text, cover image) as a new UEX listing, then deletes #' + p.id_listing + '. If UEX refuses the new post as a duplicate of #' + p.id_listing + ', it deletes the old one first and then posts.' : 'Switch the environment toggle to match this entry',
                onclick: async function () {
                if (!(await ensureLive('replace listing #' + p.id_listing + ' (post the current version as a new listing, then delete the old one; the new one gets a new id and URL)'))) return;
                ui.toast('Reposting…'); const r = await bridge.repost({ listing: l, oldId: p.id_listing, production: live });
                if (!r.ok) {
                  // the old listing was deleted on UEX even though the new post failed: stop tracking it
                  if (r.code === 'old_deleted_post_failed') { l.posted = l.posted.filter(function (x) { return x.id_listing !== p.id_listing; }); changed(); settle(); }
                  out.textContent = ''; out.appendChild(h('div', { class: 'msg err', text: r.error })); return ui.toast(r.error, 'err');
                }
                record(r.data.created, p.id_listing);
                ui.toast(r.data.deleted ? 'Reposted as #' + r.data.created.id_listing + '; old listing deleted' : 'Reposted as #' + r.data.created.id_listing + ' but the old one was NOT deleted: ' + r.data.deleteError, r.data.deleted ? 'ok' : 'err'); settle();
              } }),
              h('button', { class: 'b sm danger', text: 'Delete on UEX', disabled: !sameEnv, onclick: async function () {
                if (!(await ui.confirmBox('Delete listing #' + p.id_listing + '?', 'This removes it from UEX (' + (p.production ? 'live' : 'sandbox') + ').', 'Delete', true))) return;
                const r = await bridge.del({ id: p.id_listing, production: !!p.production }); if (!r.ok) return ui.toast(r.error, 'err');
                l.posted = l.posted.filter(function (x) { return x.id_listing !== p.id_listing; }); changed();
                ui.toast(r.data && r.data.alreadyGone ? 'UEX no longer had #' + p.id_listing + ' (deleted or expired on the website): removed here too.' : 'Deleted', 'ok'); settle();
              } }))));
        }))));
    }
    return card;
  }

  // =============================================================== BULK REPRICE
  function repriceModal(done) {
    const live = !!S.settings.production, V = UEX.valuation, SA = UEX.sales;
    const rows = S.listings.map(function (l) { return { l: l, p: latestPosted(l) }; }).filter(function (r) { return r.p; });
    if (!rows.length) return ui.toast('No listings have been posted in ' + (live ? 'live' : 'sandbox') + ' mode yet.', 'err');
    // Per row: the UEX price for the listed band (a scan option or typed), the user's multiplier (pre-filled from the
    // sales suggestion for crafted listings) and, for crafted listings, the bonus-weighted table that goes up with it.
    rows.forEach(function (r) {
      const v = r.l.valuation || {};
      r.crafted = V.isCrafted(r.l);
      r.mult = r.crafted && v.multiplier > 0 ? v.multiplier : 1;
      r.uex = r.crafted && v.uexPrice > 0 ? v.uexPrice : Number(r.l.price) || 0;
      r.tick = false;
      if (r.crafted) {
        // what weighted pricing would post: the table now vs after setup/apply on a copy
        const c = JSON.parse(JSON.stringify(r.l)); V.setup(c); V.apply(c, S.settings.statWeights);
        r.bandsChange = c.table.bands.filter(function (b, i) { const o = r.l.table.bands[i]; return !o || Math.abs(o.mult - b.mult) > 0.005; }).length;
      }
    });
    const newPrice = function (r) { return r.crafted ? V.listPrice(r.uex, r.mult) : Number(r.uex) || 0; };
    // also ticked: listings whose table or text changed since they were posted (e.g. weighted pricing set up in the editor)
    const changes = function (r) { return newPrice(r) !== Number(r.l.price) || (r.crafted && r.bandsChange > 0) || L.liveState(r.l, r.p, { storeFooter: S.settings.storeFooter }) === 'changed'; };
    const status = h('div', { class: 'small muted' });
    const body = h('tbody');
    function draw() {
      body.textContent = '';
      rows.forEach(function (r) {
        const sum = crafted.summary(r.l, r.uex, r.mult);
        const tick = h('input', { type: 'checkbox', checked: r.tick }); tick.addEventListener('change', function () { r.tick = tick.checked; });
        const uexIn = h('input', { type: 'number', class: 'num', value: r.uex }); uexIn.addEventListener('change', function () { r.uex = Number(uexIn.value) || 0; r.pick = -1; r.tick = changes(r); draw(); });
        let src = h('span', { class: 'muted small', text: r.scanning ? 'scanning…' : r.opts ? 'no UEX data with a stated quality' : '' });
        if (r.opts && r.opts.length) {
          src = h('select', {}, h('option', { value: '', text: '— keep / typed —' }), r.opts.map(function (o, i) {
            return h('option', { value: String(i), selected: r.pick === i, text: (o.belowFloor ? '⚠ ' : '') + o.label + ': ' + ui.fmt(o.price) });
          }));
          src.addEventListener('change', function () { r.pick = src.value === '' ? -1 : Number(src.value); if (r.pick >= 0) { r.uex = r.opts[r.pick].price; r.tick = changes(r); draw(); } });
        }
        const multIn = r.crafted ? h('input', { type: 'number', class: 'num', step: 0.05, min: 0.05, value: r.mult }) : null;
        if (multIn) multIn.addEventListener('change', function () { r.mult = Number(multIn.value) > 0 ? Number(multIn.value) : 1; r.tick = changes(r); draw(); });
        const was = r.crafted && (r.l.valuation || {}).multiplier && r.mult !== r.l.valuation.multiplier ? ' was ' + r.l.valuation.multiplier : r.crafted && r.mult !== 1 && !(r.l.valuation || {}).multiplier ? ' was 1' : '';
        const s = sum.sales, sg = sum.suggestion;
        const np = newPrice(r), pct = r.l.price ? ((np - r.l.price) / r.l.price) * 100 : 0;
        body.appendChild(h('tr', { class: sum.belowFloor.length ? 'warnrow' : '' },
          h('td', {}, tick), h('td', { text: r.l.label || r.l.title }), h('td', { class: 'num', text: ui.fmt(r.l.price) }),
          h('td', {}, s ? h('span', { class: 'badge ' + (sg && sg.direction === 'up' ? 'ok' : sg && sg.direction === 'down' ? 'warn' : ''), title: sg && sg.reason || '', text: (sg && sg.direction === 'up' ? '▲ ' : sg && sg.direction === 'down' ? '▼ ' : '') + SA.short(s) }) : h('span', { class: 'muted small', text: crafted.data.loading ? '…' : '' })),
          h('td', {}, h('div', { class: 'row nowrap' }, src, uexIn)),
          h('td', { class: 'num', text: sum.cost ? ui.fmt(Math.round(sum.cost)) : r.crafted ? '–' : 'no blueprint' }),
          h('td', { class: 'num', text: sum.markup ? 'x' + (sum.markup < 10 ? sum.markup.toFixed(1) : Math.round(sum.markup)) : '' }),
          h('td', {}, multIn ? h('div', { class: 'row nowrap' }, multIn, was ? h('span', { class: 'small muted', text: was }) : null) : h('span', { class: 'muted small', text: '–' })),
          h('td', { class: 'num' }, ui.fmt(np), pct ? h('span', { class: 'small ' + (pct > 0 ? 'up' : 'down'), text: ' ' + (pct > 0 ? '+' : '') + pct.toFixed(0) + '%' }) : null),
          h('td', {}, r.crafted ? h('span', { class: 'badge ' + (sum.belowFloor.length ? 'warn' : 'ok'), text: sum.belowFloor.length ? '⚠ ' + sum.belowFloor.join(', ') + ' under cost ×' + crafted.floor()
            : 'weighted' + (r.bandsChange ? ' · ' + r.bandsChange + ' bands change' : L.liveState(r.l, r.p, { storeFooter: S.settings.storeFooter }) === 'changed' ? ' · changed since posted' : '') }) : h('span', { class: 'badge', text: 'table kept' }))));
      });
    }
    async function scan() {
      const mc = market.context(); // fresh: nothing cached from earlier lookups
      rows.forEach(function (r) { r.scanning = true; }); draw();
      await crafted.load(false);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]; status.textContent = 'Scanning UEX ' + (i + 1) + '/' + rows.length + ': ' + (r.l.label || r.l.title);
        try { r.opts = await market.scanOptions(r.l, mc); } catch (e) { r.opts = []; }
        const best = market.suggest(r.opts);
        r.pick = best ? r.opts.indexOf(best) : -1; if (best) r.uex = best.price;
        if (r.crafted) { const sg = crafted.summary(r.l, r.uex, r.mult).suggestion; if (sg && sg.direction) r.mult = sg.mult; }
        r.tick = changes(r);
        r.scanning = false; draw();
      }
      const errs = mc.failures.concat(crafted.data.errors);
      status.textContent = errs.length ? 'Some lookups failed, so some rows may be missing data: ' + errs.join('; ') : 'Scanned ' + rows.length + ' listing(s). Suggested UEX prices and multipliers are filled in; review them before reposting.';
    }
    draw();
    const close = ui.modal(h('div', { class: 'wide' },
      h('h1', { text: 'Reprice & repost (' + (live ? 'LIVE' : 'sandbox') + ')' }),
      h('div', { class: 'row' }, h('button', { class: 'b sm primary', text: 'Rescan UEX', onclick: scan }),
        h('span', { class: 'small muted', text: 'UEX price: this month\'s tier average first, then the current median, then what other qualities imply. Crafted listings: new price = UEX price × your multiplier (pre-filled from sales at the current price), and their bonus-weighted table goes up with it.' })),
      h('div', { class: 'scrollx' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['', 'Listing', 'Now', 'Sales at this price', 'UEX price', 'Production cost', 'Markup', 'Your ×', 'New price', 'Table'].map(function (x) { return h('th', { text: x }); }))), body)),
      status,
      h('div', { class: 'row' }, h('div', { class: 'spacer' }),
        h('button', { class: 'b', text: 'Close', onclick: function () { close(); done(); } }),
        h('button', { class: live ? 'b live' : 'b primary', text: 'Repost ticked listings', onclick: async function () {
          const todo = rows.filter(function (r) { return r.tick && newPrice(r) > 0; });
          if (!todo.length) return ui.toast('Nothing is ticked.', 'err');
          if (live && S.settings.confirmProduction && !(await ui.confirmBox('Repost ' + todo.length + ' LIVE listings?', 'Each one is posted anew and the old listing is deleted.', 'Yes, repost live', true))) return;
          let ok = 0; const errs = [];
          for (let i = 0; i < todo.length; i++) {
            const r = todo[i]; status.textContent = 'Reposting ' + (i + 1) + '/' + todo.length + ': ' + (r.l.label || r.l.title);
            const before = JSON.stringify({ price: r.l.price, table: r.l.table, valuation: r.l.valuation });
            if (r.crafted) { V.setup(r.l); r.l.valuation.uexPrice = r.uex; r.l.valuation.multiplier = r.mult; V.apply(r.l, S.settings.statWeights); }
            else r.l.price = newPrice(r);
            const res = await bridge.repost({ listing: r.l, oldId: r.p.id_listing, production: live });
            if (!res.ok) {
              const b = JSON.parse(before); r.l.price = b.price; r.l.table = b.table; r.l.valuation = b.valuation;
              errs.push((r.l.label || r.l.title) + ': ' + res.error);
              if (res.code === 'old_deleted_post_failed') { r.l.posted = r.l.posted.filter(function (p) { return p.id_listing !== r.p.id_listing; }); S.save(); }
              continue;
            }
            r.l.posted = r.l.posted.filter(function (p) { return p.id_listing !== r.p.id_listing; });
            r.l.posted.unshift(L.postEntry(r.l, res.data.created, { production: live, storeFooter: S.settings.storeFooter }));
            r.p = r.l.posted[0]; r.tick = false; r.bandsChange = 0;
            ok++; S.save();
          }
          draw();
          status.textContent = ''; status.appendChild(h('div', { class: 'msg ' + (errs.length ? 'warn' : 'ok'), text: ok + ' reposted' + (errs.length ? ', ' + errs.length + ' failed.' : '.') }));
          errs.forEach(function (e) { status.appendChild(h('div', { class: 'msg err', text: e })); });
        } }))));
    scan();
  }

  // =============================================================== PRICING TABLES
  function askName(def) {
    return new Promise(function (resolve) {
      const inp = h('input', { type: 'text', value: def });
      const close = ui.modal(h('div', {}, h('h1', { text: 'Name this table' }), inp, h('div', { class: 'row' }, h('div', { class: 'spacer' }),
        h('button', { class: 'b', text: 'Cancel', onclick: function () { close(); resolve(null); } }),
        h('button', { class: 'b primary', text: 'Save', onclick: function () { close(); resolve(inp.value.trim() || null); } }))));
      inp.focus();
    });
  }

  // =============================================================== LOG
  // The log is written by the main process on every post/repost/delete, so fetch it fresh each time.
  async function logView(main) {
    const r = await bridge.log();
    if (r.ok) S.log = r.data;
    if (S.view !== 'log') return; // navigated away while loading
    main.textContent = '';        // a second click on Post log may have rendered meanwhile
    const pane = h('div', { class: 'pane' }, h('h1', { text: 'Post log' }),
      h('div', { class: 'small muted', text: 'Every post, repost and delete this app has made (newest first, last 500).' }));
    pane.appendChild(h('table', { class: 't' },
      h('thead', {}, h('tr', {}, ['When', 'Action', 'Env', 'Listing', 'UEX id', 'Price', 'Notes'].map(function (x) { return h('th', { text: x }); }))),
      h('tbody', {}, S.log.map(function (e) {
        return h('tr', {}, h('td', { text: new Date(e.at).toLocaleString() }), h('td', { text: e.action }),
          h('td', {}, h('span', { class: 'badge ' + (e.production ? 'bad' : 'ok'), text: e.production ? 'live' : 'sandbox' })),
          h('td', { text: e.listing || '' }), h('td', { text: e.id_listing ? '#' + e.id_listing + (e.old_id ? ' (was #' + e.old_id + ')' : '') : '' }),
          h('td', { text: ui.fmt(e.price) }), h('td', { text: e.order ? e.order + (e.deleteError ? ' — old not deleted: ' + e.deleteError : '') : '' }));
      }))));
    if (!S.log.length) pane.appendChild(h('div', { class: 'muted', text: 'Nothing yet.' }));
    main.appendChild(pane);
  }

  // =============================================================== SETTINGS
  function settingsView(main) {
    const pane = h('div', { class: 'pane' }, h('h1', { text: 'Settings' }));
    const f = { token: '', secret: '', openai: '' };
    const st = S.creds;
    const pw = function (k) { return h('input', { type: 'password', autocomplete: 'off', placeholder: st[k] ? '•••••• saved (leave blank to keep)' : 'not set', oninput: function (e) { f[k] = e.target.value; } }); };

    pane.appendChild(h('h2', { text: 'UEX credentials' }));
    pane.appendChild(h('div', { class: 'card' },
      h('div', { class: 'small muted', text: 'Stored encrypted with your operating system (Windows DPAPI / macOS Keychain). They never leave the main process and are never shown here again. Environment variables UEX_TOKEN, UEX_SECRET_KEY and OPENAI_API_KEY also work and take priority.' }),
      st.encrypted ? '' : h('div', { class: 'msg err', text: 'OS encryption is unavailable on this system, so credentials cannot be saved. Use environment variables instead.' }),
      h('div', { class: 'grid wide' },
        ui.field(['Access token (bearer) · ', ui.link('get it on UEX My Apps', 'https://uexcorp.space/api/apps')], pw('token'), '',
          'The bearer token of your UEX API app. Create an app on uexcorp.space/api/apps (API 2.0 → My Apps) and paste its token here, without the word "Bearer". Required for posting, reposting and deleting listings.'),
        ui.field('Secret key (40 characters, from your UEX profile)', pw('secret'), '',
          'Your personal UEX secret key, sent alongside the access token on every post, repost and delete. It belongs to your user account, not to the app. Without it UEX rejects posts with "missing_secret_key".'),
        ui.field(['OpenAI API key (optional) · ', ui.link('create one on the OpenAI platform', 'https://platform.openai.com/api-keys')], pw('openai'), '',
          'Only used to generate or edit listing images with OpenAI; posting works without it. Created at platform.openai.com/api-keys and billed per image from prepaid API credit. A ChatGPT subscription does not include API access.')),
      h('div', { class: 'row' },
        h('button', { class: 'b primary', text: 'Save credentials', onclick: async function () {
          const r = await bridge.setCreds(f); if (!r.ok) return ui.toast(r.error, 'err');
          S.creds = r.data; f.token = f.secret = f.openai = ''; ui.toast('Saved', 'ok'); S.nav('settings');
        } }),
        h('span', { class: 'badge ' + (st.token ? 'ok' : 'warn'), text: 'token ' + (st.token ? 'set' : 'missing') }),
        h('span', { class: 'badge ' + (st.secret ? 'ok' : 'warn'), text: 'secret ' + (st.secret ? 'set' : 'missing') }),
        h('span', { class: 'badge', text: 'openai ' + (st.openai ? 'set' : 'not set') }),
        h('button', { class: 'b sm danger', text: 'Clear all', onclick: async function () { const r = await bridge.setCreds({ token: null, secret: null, openai: null }); if (r.ok) { S.creds = r.data; S.nav('settings'); } } }))));

    pane.appendChild(h('h2', { text: 'Item catalog' }));
    const prog = h('div', { class: 'progress hidden' }, h('i')); const bar = prog.firstChild; const msg = h('div', { class: 'small muted' });
    msg.textContent = S.catalogMeta.items ? S.catalogMeta.items.toLocaleString() + ' items cached (' + new Date(S.catalogMeta.fetchedAt).toLocaleString() + ')' : 'Not synced yet. Needed for item search and for presets to fill in the category.';
    bridge.onCatalogProgress(function (p) { prog.classList.remove('hidden'); bar.style.width = Math.round((p.done / Math.max(1, p.total)) * 100) + '%'; msg.textContent = p.done + '/' + p.total + ' ' + p.name; });
    pane.appendChild(h('div', { class: 'card' }, h('div', { class: 'row' },
      h('button', { class: 'b', text: 'Sync catalog from UEX', title: 'Downloads every UEX item category and its items (about 1-2 minutes) and caches them locally. Needed once for item search, and so presets can fill in the category id. Re-run after a game patch adds items.', onclick: async function () {
        const r = await bridge.catalogSync(); if (!r.ok) return ui.toast(r.error, 'err');
        const c = await bridge.catalog(); S.catalog = c.data; S.catalogMeta = { items: c.data.items.length, fetchedAt: Date.now() };
        prog.classList.add('hidden'); msg.textContent = r.data.items.toLocaleString() + ' items in ' + r.data.categories + ' categories cached.'; ui.toast('Catalog synced', 'ok');
        S.listings.forEach(function (l) { if (!l.id_category && l.id_item) { const ci = c.data.items.find(function (x) { return x.id === l.id_item; }); if (ci) l.id_category = ci.id_category; } L.fillCompareItem(l, c.data); }); S.save();
      } })), prog, msg));

    pane.appendChild(h('h2', { text: 'Behaviour' }));
    const s = S.settings; const saveS = async function () { await bridge.saveSettings({ settings: s }); };
    pane.appendChild(h('div', { class: 'card' },
      h('div', { class: 'grid' },
        ui.field('Requests per minute (UEX limit is 120)', ui.bind(s, 'perMinute', { type: 'number', min: 10, max: 120, onchange: saveS }), '',
          'Maximum UEX API requests per minute. The app spaces requests evenly to stay under it. UEX allows 120; the default 100 leaves headroom. Lower it if you get "Rate limited by UEX (429)".'),
        ui.field('X-Client-Version header (only if you locked your key to a version)', ui.bind(s, 'clientVersion', { onchange: saveS }), '',
          'Only needed if you enabled Client Version Lock for your app on UEX My Apps: UEX then rejects any request without this exact version string. Enter the same value here, or leave it blank.'),
        ui.field('Store footer (added to every listing)', ui.bind(s, 'storeFooter', { onchange: saveS }), 'wide',
          'Appended as the last paragraph of every listing description when it is posted, reposted or replaced, including listings imported from UEX. It is never added twice. Clear it to stop adding a footer.'),
        ui.field('Band names', (function () {
          const sel = h('select', {}, [['rarity', 'Loot rarities: Common (500-599) … Legendary (900-949), Mythic (950-1000)'], ['letters', 'Letter tiers: Standard (500-599), Tier C (600-699) … Tier S (900-949), Tier S+ (950-1000)'], ['numbers', 'Numbers only: 500-599']].map(function (o) {
            return h('option', { value: o[0], text: o[1], selected: (s.bandNames || UEX.pricing.DEFAULT_BAND_NAMES) === o[0] });
          }));
          sel.addEventListener('change', function () { s.bandNames = sel.value; UEX.pricing.setBandNames(sel.value); saveS(); ui.toast('Band names changed. Live listings show as changed until you replace them on UEX.', 'ok'); });
          return sel;
        })(), 'wide', 'The name shown next to each quality range in titles, descriptions, the pricing image and the app. Quality below 500 and custom band labels keep their own text.'),
        ui.field('OpenAI image model', ui.bind(s, 'imageModel', { onchange: saveS }), '',
          'The OpenAI model used to generate and edit listing images. Default: gpt-image-1. Only used when an OpenAI API key is set.')),
      ui.check(s, 'confirmProduction', 'Ask for confirmation before any LIVE post, repost or delete', saveS,
        'When on, every post, repost or delete made in LIVE mode asks you to confirm first, and says whether the listing posts hidden. The app starts in LIVE; sandbox actions never ask, and switching from SANDBOX back to LIVE always asks.'),
      ui.check(s, 'confirmDealMessages', 'Ask for confirmation before sending a deal message or invoice', saveS,
        'When on, Send and Send invoice in the Deals tab show the exact text and wait for your OK. When off, they send at once.')));

    // Weighted pricing of crafted items (renderer/crafted.js): the cost warning, the sales rule behind the suggested
    // multiplier, and the defaults edited from listings (bonus weights, your own mineral prices).
    pane.appendChild(h('h2', { text: 'Crafted item pricing' }));
    const rule = s.salesRule = Object.assign({}, UEX.sales.DEFAULT_RULE, s.salesRule || {});
    if (s.costFloor == null) s.costFloor = UEX.valuation.DEFAULT_COST_FLOOR;
    const saveRule = function () { s.salesRule = rule; saveS(); };
    const ownPrices = Object.keys(s.mineralPrices || {}), weights = Object.keys(s.statWeights || {});
    pane.appendChild(h('div', { class: 'card' },
      h('div', { class: 'grid' },
        ui.field('Warn when a band is priced under (× production cost)', ui.bind(s, 'costFloor', { type: 'number', min: 0, step: 0.1, onchange: saveS }), '',
          'A band whose price is below this many times what its materials cost is flagged in the listing and in Reprice. Default 1.5.'),
        ui.field('Selling fast: sales a week', ui.bind(rule, 'fastPerWeek', { type: 'number', min: 0, step: 0.5, onchange: saveRule }), '',
          'At least this many closed deals a week since the price last changed (over at least a week) suggests raising your multiplier.'),
        ui.field('…then raise the multiplier by (%)', ui.bind(rule, 'upPct', { type: 'number', min: 0, onchange: saveRule })),
        ui.field('Stalled: days without a sale', ui.bind(rule, 'staleDays', { type: 'number', min: 1, onchange: saveRule }), '',
          'No closed deal for this many days at the current price suggests lowering your multiplier.'),
        ui.field('…then lower the multiplier by (%)', ui.bind(rule, 'downPct', { type: 'number', min: 0, onchange: saveRule }))),
      h('div', { class: 'row' },
        h('span', { class: 'small muted', text: 'Your mineral prices: ' + (ownPrices.length ? ownPrices.map(function (k) { return k + ' ' + ui.fmt(s.mineralPrices[k]); }).join(', ') : 'none (UEX prices are used)') }),
        ownPrices.length ? h('button', { class: 'b sm', text: 'Use UEX prices for all', onclick: async function () { s.mineralPrices = {}; await saveS(); S.nav('settings'); } }) : null),
      h('div', { class: 'row' },
        h('span', { class: 'small muted', text: 'Your default bonus weights: ' + (weights.length ? weights.map(function (k) { return k + ' ' + s.statWeights[k]; }).join(', ') : 'built-in (Integrity, health, mass and signature 0.25; temperature and resistance 0.5; others 1)') }),
        weights.length ? h('button', { class: 'b sm', text: 'Reset to built-in', onclick: async function () { s.statWeights = {}; await saveS(); S.nav('settings'); } }) : null)));

    // Secondary upcharge (core/crafting.js, Amr 2026-12-25): default % per secondary tier; a listing can set its own.
    pane.appendChild(h('h2', { text: 'Secondary bonus upcharge' }));
    const CRF = UEX.crafting, upc = CRF.upcharges();
    const saveUp = async function (list) { s.upcharge = list; CRF.setUpcharges(list); await saveS(); };
    pane.appendChild(h('div', { class: 'card' },
      h('div', { class: 'small muted', text: 'Crafted items: the tier ordered applies to the primary bonuses. Secondary bonuses are 500+ free of charge; a higher secondary tier adds this % of the item price. Used in the Pricing card, deal orders, invoices and descriptions. Changing it changes the description of crafted listings, so live ones show as changed until you replace them on UEX.' }),
      h('div', { class: 'grid' }, CRF.TIER_NAMES.map(function (t, i) {
        if (!i) return null;
        const inp = h('input', { type: 'number', min: 0, step: 1, value: upc[i] });
        inp.addEventListener('change', function () { const n = Number(inp.value); if (inp.value === '' || !(n >= 0)) { inp.value = upc[i]; return; } upc[i] = n; saveUp(upc.slice()); });
        return ui.field(t + ' secondaries: + % of the price', inp);
      })),
      h('div', { class: 'row' }, h('button', { class: 'b sm', text: 'Use defaults', onclick: async function () { await saveUp(null); S.nav('settings'); } }))));

    // Margin rating (core/margin.js): markup thresholds for the A-F grades on Listings / Published listings. Local only.
    pane.appendChild(h('h2', { text: 'Margin rating' }));
    const mr = s.marginRatings = UEX.margin.thresholds(s.marginRatings);
    const saveMr = function () { s.marginRatings = mr; saveS(); };
    pane.appendChild(h('div', { class: 'card' },
      h('div', { class: 'small muted', text: 'Each listing gets a grade from its markup (list price ÷ cost per item) in the Listings and Published listings lists, where you can sort and filter by it. The cost is your own "cost per item" when you set one, else the production cost of the materials of a crafted listing at the listed band. The rating stays in this app: it is never posted to UEX.' }),
      h('div', { class: 'grid' }, ['A', 'B', 'C', 'D'].map(function (g) {
        return ui.field(g + ' ' + UEX.margin.label(g) + ': markup at least ×', ui.bind(mr, g, { type: 'number', min: 1, step: 0.1, onchange: saveMr }));
      })),
      h('div', { class: 'row' }, h('span', { class: 'small muted', text: 'Below the D threshold is F Poor. Defaults: A 5, B 3, C 2, D 1.5 (the cost warning). Margin % = 1 - 1 ÷ markup, so x2 is 50%, x3 67%, x5 80%.' }),
        h('button', { class: 'b sm', text: 'Use defaults', onclick: async function () { s.marginRatings = Object.assign({}, UEX.margin.DEFAULT_THRESHOLDS); await saveS(); S.nav('settings'); } }))));

    pane.appendChild(h('h2', { text: 'Data' }));
    pane.appendChild(h('div', { class: 'card' },
      h('div', { class: 'grid wide' }, ui.field('Assets folder', ui.bind(s, 'assetsDir', { placeholder: S.assets.root, onchange: ui.debounce(async function () {
        await saveS(); const r = await bridge.assetsInfo(); if (r.ok) S.assets = r.data;
      }, 400) }), '', 'Where listing images live: one sub-folder per listing, plus template.png at the top (used by the image composer). Leave blank for the default shown, which is the repo\'s assets/ folder when running from source.')),
      h('button', { class: 'b sm', text: 'Open assets folder', onclick: function () { bridge.openAssetFolder({}); } })));
    pane.appendChild(h('div', { class: 'card' }, h('div', { class: 'small muted', text: 'Listings, tables and the log are stored locally in ' + S.dataDir }),
      h('div', { class: 'row' },
        h('button', { class: 'b sm', text: 'Open data folder', title: 'Opens the folder holding data.json (listings, tables, settings, log), its .bak backup, the encrypted creds.bin and generated images.', onclick: function () { bridge.openDataDir(); } }),
        h('button', { class: 'b sm', text: 'Open error log', title: 'Every error the app hits (failed UEX calls, cut-out or enhancement failures, crashes, error messages shown to you) is written here with details. Credentials and image data are never written.', onclick: function () { bridge.openLogFile(); } })),
      h('div', { class: 'small muted', text: 'Error log: ' + (S.logFile || '(unknown)') })));
    main.appendChild(pane);
  }

  window.views = { listings: function (m) { listingsView(m, 'listings'); }, live: function (m) { listingsView(m, 'live'); }, log: logView, settings: settingsView, findTable, syncMine, pricingSection };
})();
