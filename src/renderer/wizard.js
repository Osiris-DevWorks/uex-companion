/* Listing wizard: builds a listing the way the existing ones are made, step by step, then shows a mockup to approve.
 *   1 Item       UEX catalog search (same as the editor) -> id_item, id_category, title
 *   2 Images     product photos + how to use them: composed on the template (cut-out + caption), framed, or as-is
 *   3 Pricing    quality-tiered: the listing editor's own Pricing card (views.pricingSection, Amr 2026-12-10),
 *                started from the best multiplier table (market.bestTable) and the first market.basePriceOptions
 *                price; or no quality ratings: a single price and a written description
 *   4 Options    hidden, source, availability, stock, expiry, location, extra text
 *   5 Review     images are produced (cut-outs, enhancement, composer), then a mockup of the listing as it will be
 *                posted; approve to post, or save it as a draft in Listings.
 * The session in progress is S.wizard. It is autosaved (debounced, on every change and step) to S.wizardDrafts, which
 * persists in data.json, so progress survives restarts; several sessions can be kept and resumed. A session's draft
 * is removed once it is posted or saved to Listings. */
(function () {
  'use strict';
  const h = ui.h, L = UEX.listing, P = UEX.pricing, PR = UEX.presets, CP = UEX.compose;
  const STEPS = ['Item', 'Images', 'Quality & price', 'Options', 'Review'];
  const MODES = [
    { value: 'compose', label: 'Compose on the template', note: 'Background removed, products placed on the Osiris\'s Arsenal template with captions. How your existing listings are made.' },
    { value: 'border', label: 'Photo inside the border', note: 'Each photo as it is, inside the frame. Good for screenshots that already look right.' },
    { value: 'asis', label: 'Photos as they are', note: 'No processing. The first photo is the cover.' },
  ];

  function fresh() {
    const l = L.newListing();
    return { id: 'W' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), step: 0, l: l, sources: [], mode: 'compose', layout: 'auto',
      quality: true, startQ: 500, pricingImage: false, includeOriginals: false, priceKey: '', customPrice: null, info: null, table: null, carried: null, options: null,
      built: false, dirty: true, mc: market.context(), q: '' };
  }
  function W() { if (!S.wizard) S.wizard = fresh(); return S.wizard; }
  // The session's multiplier table: the best table found, started at 600-699 when 500-599 is in-game store stock.
  function tableFor(w) { return w.info && (w.startQ === 600 && P.startAt(w.info.table, 600) || w.info.table); }
  // Price options saved by an older version are recomputed (v2: the 500-599 floor when listing from 600-699).
  const OPTIONS_V = 2;
  // The list price picked in the Quality & price step: a market option, the carried-over price, or a custom one.
  function chosenPrice(w) {
    if (w.priceKey === 'custom') return w.customPrice;
    if (w.priceKey === 'carried') return w.carried && w.carried.price;
    return ((w.options || []).find(function (o) { return o.key === w.priceKey; }) || {}).price;
  }
  /** Starts the Quality & price step's pricing on the listing itself (l.table, l.price; from v1.9.34 the step is the
   *  listing editor's Pricing card): the best table found and the first market price above the 500-599 floor (none:
   *  the card asks for it). A draft from before v1.9.34 kept its table and price on the session: they carry over. */
  function seed(w) {
    const l = w.l;
    let price;
    if (w.table) {
      l.table = tables.clone(w.table); price = Number(chosenPrice(w));
      l.valuation = UEX.valuation.isCrafted(l) && w.baseTable
        ? { baseTable: tables.clone(w.baseTable), weights: {}, materials: {}, multiplier: 1, uexPrice: price > 0 ? price : null, manual: !!w.manualTable, rule: '' } : null;
    } else {
      l.table = tables.fresh(tableFor(w)); l.valuation = null;
      price = (w.options || []).filter(function (o) { return !o.belowFloor; }).map(function (o) { return o.price; })[0];
    }
    l.tableKey = w.info ? w.info.tableKey : ''; if (w.info && w.info.presetKey) l.presetKey = w.info.presetKey;
    // new drafts start on Match market prices (Amr 2026-12-11); a pre-v1.9.34 draft keeps the price it carried over
    l.pricing = w.table ? null : L.newPricing(); l.price = price > 0 ? price : null;
    w.table = null; w.baseTable = null; w.manualTable = false; w.carried = null; w.priceKey = ''; w.customPrice = null;
  }
  /** Forgets the step's pricing (new item, or the lookups run again): the step starts it afresh. */
  function unseed(w) { w.info = null; w.table = null; w.carried = null; w.options = null; w.priceKey = ''; w.l.table = null; w.l.valuation = null; w.l.pricing = null; }

  // ---------------------------------------------------------------- drafts
  const SAVED = ['id', 'step', 'l', 'sources', 'mode', 'layout', 'quality', 'startQ', 'pricingImage', 'includeOriginals', 'priceKey', 'customPrice', 'info', 'table', 'carried', 'options', 'optionsV', 'built', 'dirty', 'q', 'craftTried', 'baseTable', 'manualTable', 'weighted', 'fromManual'];
  function drafts() { if (!Array.isArray(S.wizardDrafts)) S.wizardDrafts = []; return S.wizardDrafts; }
  function worthSaving(w) { return !!(w && (w.l.id_item || w.sources.length)); }
  let savedLabel = null; // the header's "Draft saved …" text, refreshed when an autosave lands
  function writeDrafts() { return bridge.saveDrafts({ drafts: drafts() }).then(function (r) { if (!r.ok) ui.toast('Could not save the wizard draft: ' + r.error, 'err'); return r.ok; }); }
  /** Saves the current session into the drafts list (replacing its previous save). */
  function saveDraft() {
    const w = S.wizard;
    if (!worthSaving(w)) return Promise.resolve(false);
    const state = {}; SAVED.forEach(function (k) { state[k] = w[k]; });
    const d = { id: w.id, savedAt: new Date().toISOString(), title: w.l.title || w.l.label || 'Untitled listing', step: w.step, state: JSON.parse(JSON.stringify(state)) };
    const list = drafts(), i = list.findIndex(function (x) { return x.id === w.id; });
    if (i >= 0) list[i] = d; else list.unshift(d);
    return writeDrafts().then(function (ok) { if (ok && savedLabel && S.wizard === w) savedLabel.textContent = 'Draft saved just now'; return ok; });
  }
  const autosave = ui.debounce(saveDraft, 700);
  function dropDraft(id) { S.wizardDrafts = drafts().filter(function (d) { return d.id !== id; }); return writeDrafts(); }
  function resume(d) { S.wizard = Object.assign(fresh(), JSON.parse(JSON.stringify(d.state)), { mc: market.context() }); S.nav('wizard'); }
  function ago(iso) {
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(iso).toLocaleDateString();
  }

  /** Shown when no session is open but drafts exist: resume one or start fresh. */
  function chooser(main) {
    const pane = h('div', { class: 'pane wizard' });
    pane.appendChild(h('h1', { text: 'Listing wizard' }));
    pane.appendChild(h('div', { class: 'card' },
      h('h2', { text: 'Saved drafts' }),
      h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Listing', 'Step', 'Saved', ''].map(function (x) { return h('th', { text: x }); }))),
        h('tbody', {}, drafts().map(function (d) {
          return h('tr', {}, h('td', { text: d.title }), h('td', { text: (d.step + 1) + '. ' + STEPS[d.step] }), h('td', { text: ago(d.savedAt) }),
            h('td', {}, h('div', { class: 'row' },
              h('button', { class: 'b sm primary', text: 'Resume', onclick: function () { resume(d); } }),
              h('button', { class: 'b sm danger', text: 'Delete', onclick: async function () {
                if (!(await ui.confirmBox('Delete this draft?', '"' + d.title + '" will be removed from the wizard. Images it already produced stay in the listing folder.', 'Delete', true))) return;
                await dropDraft(d.id); S.nav('wizard');
              } }))));
        }))),
      h('div', { class: 'row wnav' }, h('div', { class: 'spacer' }),
        h('button', { class: 'b primary', text: 'Start a new listing', onclick: function () { S.wizard = fresh(); S.nav('wizard'); } }))));
    main.appendChild(pane);
  }

  function ensureFolder() {
    const w = W(), l = w.l;
    if (!l.assetFolder) l.assetFolder = L.assetFolderName(l, S.listings.filter(function (x) { return x.assetFolder; }).map(function (x) { return x.assetFolder; }));
    return l.assetFolder;
  }
  // the "o" interface the composer helpers expect, operating on the draft's gallery
  function galleryOps() {
    const l = W().l;
    return {
      changed: function () {}, ensureFolder: ensureFolder,
      add: function (entries, at) {
        entries.forEach(function (e) {
          const was = l.images.indexOf(e.path); if (was >= 0) l.images.splice(was, 1);
          const pos = at === true ? 0 : typeof at === 'number' ? Math.min(at, l.images.length) : l.images.length;
          l.images.splice(pos, 0, e.path);
        });
      },
    };
  }
  const fmt = function (n) { return n == null || n === '' ? '—' : ui.fmt(n) + ' UEC'; };
  const base = function (p) { return String(p).split(/[\\/]/).pop(); };

  // =============================================================== VIEW
  function view(main) {
    if (!S.wizard && drafts().length) return chooser(main);
    const w = W();
    const pane = h('div', { class: 'pane wizard' });
    main.appendChild(pane);
    // autosave on any edit inside the wizard (inputs bubble up to the pane) and on every step change
    pane.addEventListener('input', autosave);
    pane.addEventListener('change', autosave);
    function go(step) { w.step = step; render(); }
    function render() {
      pane.textContent = '';
      autosave();
      const saved = drafts().find(function (d) { return d.id === w.id; });
      savedLabel = h('span', { class: 'small muted', text: saved ? 'Draft saved ' + ago(saved.savedAt) : worthSaving(w) ? '' : 'Choose an item or add images and the draft saves itself' });
      pane.appendChild(h('div', { class: 'row' }, h('h1', { text: 'Listing wizard' }), h('div', { class: 'spacer' }), savedLabel,
        h('button', { class: 'b sm', text: 'Save draft', title: 'Saves now. The wizard also saves itself on every change, so you can close the app and resume later.', disabled: !worthSaving(w), onclick: async function () {
          if (await saveDraft()) { ui.toast('Draft saved: ' + (w.l.title || 'Untitled listing'), 'ok'); render(); }
        } }),
        worthSaving(w) || drafts().some(function (d) { return d.id !== w.id; }) ? h('button', { class: 'b sm', text: 'Drafts', title: 'All saved wizard drafts. This one stays saved.', onclick: async function () {
          await saveDraft(); S.wizard = null; S.nav('wizard');
        } }) : null,
        h('button', { class: 'b sm danger', text: 'Discard draft', onclick: async function () {
          if (!(await ui.confirmBox('Discard this draft?', 'The wizard is cleared and its saved draft deleted. Images already produced stay in the listing folder.', 'Discard', true))) return;
          await dropDraft(w.id); S.wizard = null; S.nav('wizard');
        } })));
      if (w.fromManual) pane.appendChild(h('div', { class: 'msg ok' }, 'Carried over from Manual: "' + (w.l.label || w.l.title || 'Untitled listing') + '". Finishing here updates that listing. ',
        h('button', { class: 'b sm', text: 'Start a new listing instead', onclick: function () { S.wizard = fresh(); S.nav('wizard'); } })));
      pane.appendChild(h('div', { class: 'wsteps' }, STEPS.map(function (s, i) {
        return h('button', { class: 'wstep' + (i === w.step ? ' active' : i < w.step ? ' done' : ''), text: (i + 1) + '. ' + s, disabled: i > w.step, onclick: function () { go(i); } });
      })));
      const body = h('div', { class: 'card' });
      pane.appendChild(body);
      [stepItem, stepImages, stepPricing, stepOptions, stepReview][w.step](body, go);
    }
    render();
  }

  function nav(body, go, back, next, nextOk, nextLabel) {
    const nextBtn = next != null ? h('button', { class: 'b primary', text: nextLabel || 'Next →', disabled: !nextOk, onclick: function () { go(next); } }) : null;
    body.appendChild(h('div', { class: 'row wnav' },
      back != null ? h('button', { class: 'b', text: '← Back', onclick: function () { go(back); } }) : null,
      h('div', { class: 'spacer' }),
      nextBtn));
    return nextBtn;
  }

  // ---------------------------------------------------------------- 1. item
  function stepItem(body, go) {
    const w = W(), l = w.l;
    body.appendChild(h('h2', { text: 'What are you selling?' }));
    const results = h('div', { class: 'results' });
    const search = h('input', { type: 'text', value: w.q, placeholder: S.catalog.items.length ? 'Search UEX items by name…' : 'Catalog empty: sync it in Settings first' });
    function find() {
      const q = search.value.toLowerCase(); w.q = search.value; results.textContent = '';
      if (q.length < 2) return;
      const found = L.searchItems(S.catalog.items, search.value, 40), hits = found.hits;
      if (hits.length && found.dropped) {
        // e.g. "Skarnov Raider Camo": UEX has no item for the skin, sellers list it under the base rifle
        results.appendChild(h('div', { class: 'msg warn', text: 'UEX has no item named "' + search.value.trim() + '". Skins and camo variants are listed under their base item: pick it below and "' + found.dropped + '" is added to the title.' }));
      }
      hits.forEach(function (i) {
        const cat = S.catalog.categories.find(function (c) { return c.id === i.id_category; });
        results.appendChild(h('div', { text: i.name + '  ·  ' + (cat ? cat.name : '') + '  ·  #' + i.id, onclick: function () {
          const changed = l.id_item !== i.id;
          l.id_item = i.id; l.id_category = i.id_category; L.applyDefaultUnit(l); const extra = found.dropped.split(' ').filter(function (x) { return i.name.toLowerCase().split(/\s+/).indexOf(x.toLowerCase()) < 0; }).join(' '); l.title = i.name + (extra ? ' ' + extra : ''); l.label = l.title;
          L.fillCompareItem(l, S.catalog, true);
          if (changed) { unseed(w); w.dirty = true; l.craft = null; w.craftTried = false; w.sources.forEach(function (s) { if (!s.edited) s.caption = ''; }); }
          go(0);
        } }));
      });
      if (!hits.length) {
        // new items (e.g. the Skarnov rifles, added to UEX in November) are missing until the catalog is synced again
        const age = S.catalogMeta && S.catalogMeta.fetchedAt ? Math.round((Date.now() - S.catalogMeta.fetchedAt) / 86400000) : null;
        const btn = h('button', { class: 'b sm', text: 'Refresh the catalog from UEX', onclick: async function () {
          btn.disabled = true; btn.textContent = 'Refreshing the catalog (about a minute)…';
          const r = await window.refreshCatalog();
          if (!r.ok) { btn.disabled = false; btn.textContent = 'Refresh the catalog from UEX'; return ui.toast(r.error, 'err'); }
          find();
        } });
        results.appendChild(h('div', { class: 'muted' }, 'No match in the item catalog' + (age != null ? ' (last synced ' + age + ' day' + (age === 1 ? '' : 's') + ' ago)' : '') + '. ', btn));
      }
    }
    search.addEventListener('input', find);
    body.appendChild(ui.field('Find the item', search));
    body.appendChild(results);
    if (w.q) find();
    if (l.id_item) {
      body.appendChild(h('div', { class: 'msg ok', text: 'Selected: ' + l.title + ' (#' + l.id_item + ')' }));
      body.appendChild(h('div', { class: 'grid wide' },
        ui.field('Listing title (the quality suffix is added for you)', ui.bind(l, 'title', { onchange: function () { w.dirty = true; } })),
        ui.field('Local label (only in this app)', ui.bind(l, 'label'))));
    }
    nav(body, go, null, 1, !!(l.id_item && l.id_category && l.title));
  }

  // ---------------------------------------------------------------- 2. images
  function stepImages(body, go) {
    const w = W(), l = w.l;
    const redo = function () { w.dirty = true; go(1); };
    body.appendChild(h('h2', { text: 'Source images' }));
    body.appendChild(h('div', { class: 'small muted', text: 'Product shots or screenshots. They are copied into the listing folder (' + ensureFolder() + '/sources).' }));
    const list = h('div', { class: 'gallery' });
    w.sources.forEach(function (s, i) {
      const im = h('img', { class: 'gthumb', alt: '' });
      composer.loadImage(s.path).then(function (x) { if (x) im.src = x.src; });
      const cap = h('input', { type: 'text', value: s.caption || (w.sources.length === 1 ? l.title : composer.prettify(s.path)), placeholder: 'Caption' });
      cap.addEventListener('input', function () { s.caption = cap.value; s.edited = true; w.dirty = true; });
      list.appendChild(h('div', { class: 'gtile' + (i === 0 ? ' cover' : '') }, i === 0 && w.mode !== 'compose' ? h('span', { class: 'badge ok', text: 'cover' }) : null, im,
        h('div', { class: 'small muted gname', text: base(s.path) }),
        w.mode === 'compose' ? cap : null,
        h('div', { class: 'row' },
          h('button', { class: 'b sm', text: '◀', disabled: i === 0, onclick: function () { w.sources.splice(i - 1, 0, w.sources.splice(i, 1)[0]); redo(); } }),
          h('button', { class: 'b sm', text: '▶', disabled: i === w.sources.length - 1, onclick: function () { w.sources.splice(i + 1, 0, w.sources.splice(i, 1)[0]); redo(); } }),
          h('button', { class: 'b sm', text: 'Crop…', title: 'Cut away frames or name text before the background is removed.', onclick: async function () {
            const c = await composer.cropImage(s.path, ensureFolder()); if (c) { s.path = c.path; redo(); }
          } }),
          h('button', { class: 'b sm danger', text: '✕', onclick: function () { w.sources.splice(i, 1); redo(); } }))));
    });
    const srcIn = { folder: ensureFolder, sub: 'sources', source: true, query: function () { return composer.defaultCaption(l); }, onAdded: function (entries, credit) {
      if (credit) l.imageCredits = (l.imageCredits || []).concat([credit]);
      entries.forEach(function (f) { w.sources.push({ path: f.path, caption: '', credit: credit ? credit.text : '' }); }); w.dirty = true; redo();
    } };
    body.appendChild(imagein.zone(list, srcIn));
    body.appendChild(h('div', { class: 'row' }, h('button', { class: 'b', text: 'Add image(s)…', onclick: async function () {
      const r = await bridge.pickImage({ folder: ensureFolder(), sub: 'sources', source: true }); if (!r.ok) return ui.toast(r.error, 'err');
      srcIn.onAdded(r.data, null);
    } }), imagein.wikiButton(srcIn), h('span', { class: 'small muted', text: 'or paste (Ctrl+V) / drop images here' })));

    body.appendChild(h('h3', { text: 'How should the images be used?' }));
    MODES.forEach(function (m) {
      const r = h('input', { type: 'radio', name: 'wmode', checked: w.mode === m.value });
      r.addEventListener('change', function () { w.mode = m.value; redo(); });
      body.appendChild(h('label', { class: 'wopt' }, r, h('div', {}, h('b', { text: m.label }), h('div', { class: 'small muted', text: m.note }))));
    });
    const comp = composer.ensureComposition(l);
    if (w.mode === 'compose') {
      body.appendChild(h('div', { class: 'grid' },
        ui.field('Layout', ui.bind(w, 'layout', { options: [{ value: 'auto', label: 'Automatic (single, or grid for several)' }].concat(CP.LAYOUTS), onchange: function () { w.dirty = true; } })),
        ui.field('Background', ui.bind(comp, 'background', { options: [{ value: 'grid', label: 'Grid panel (with emblem)' }, { value: 'plain', label: 'Plain colour' }], onchange: function () { w.dirty = true; } }))));
      body.appendChild(h('div', { class: 'row' },
        ui.check(comp, 'border', 'Border', function () { w.dirty = true; }),
        ui.check(comp, 'autoEnhance', 'Auto-enhance small photos', function () { w.dirty = true; }),
        ui.check(comp, 'uppercase', 'Uppercase captions', function () { w.dirty = true; })));
    } else if (w.mode === 'border') {
      body.appendChild(h('div', { class: 'row' }, ui.check(comp, 'autoEnhance', 'Auto-enhance small photos', function () { w.dirty = true; })));
    }
    body.appendChild(ui.check(w, 'includeOriginals', 'Also add the original photos to the gallery (after the cover' + (w.quality ? ' and pricing image' : '') + ')', function () { w.dirty = true; }));
    nav(body, go, 0, 2, w.sources.length > 0);
  }

  // ---------------------------------------------------------------- 3. quality & price
  function stepPricing(body, go) {
    const w = W(), l = w.l;
    body.appendChild(h('h2', { text: 'Quality and price' }));
    [{ v: true, label: 'Priced by quality', note: 'Crafted or quality-rated items: the list price is for the lowest band you sell and a multiplier table covers the others.' },
      { v: false, label: 'No quality ratings', note: 'One price. No multiplier table, quality suffix or pricing image.' }].forEach(function (o) {
      const r = h('input', { type: 'radio', name: 'wq', checked: w.quality === o.v });
      r.addEventListener('change', function () { w.quality = o.v; w.dirty = true; go(2); });
      body.appendChild(h('label', { class: 'wopt' }, r, h('div', {}, h('b', { text: o.label }), h('div', { class: 'small muted', text: o.note }))));
    });
    const box = h('div');
    body.appendChild(box);

    if (!w.quality) {
      box.appendChild(h('div', { class: 'grid wide' },
        // the Next button is drawn once, so typing a price has to re-enable it (before v1.9.31 it stayed disabled)
        ui.field('Price (UEC)', ui.bind(l, 'price', { type: 'number', min: 0, onchange: function () { w.dirty = true; if (nextBtn) nextBtn.disabled = !(Number(l.price) > 0); } })),
        ui.field('Description (the store footer is added below it)', ui.bind(l, 'descriptionManual', { area: true, rows: 5, onchange: function () { w.dirty = true; } }))));
      const nextBtn = nav(body, go, 1, 3, Number(l.price) > 0);
      return;
    }

    // Crafted items are priced by bonus weights, so look for the blueprint named like the item now (once per session;
    // a removed one stays removed). Found: the step redraws with the weighted table.
    if (!l.craft && !w.craftTried) {
      w.craftTried = true;
      craftUI.autoMatch(l).then(function (m) { if (m.attached && S.wizard === w && w.step === 2) { w.dirty = true; go(2); } });
    }
    // a draft's blueprint copy from before v1.9.1 lacks the Power Pips steps: fetch it again, once
    if (l.craft && UEX.crafting.stale(l.craft) && l.craft.id != null && !w.craftRefreshing) {
      w.craftRefreshing = true;
      bridge.craftBlueprint({ id: l.craft.id }).then(function (r) {
        if (r.ok && r.data && !UEX.crafting.stale(r.data) && S.wizard === w) { l.craft = r.data; w.dirty = true; if (w.step === 2) go(2); }
      });
    }
    const status = h('div', { class: 'small muted', text: 'Looking up UEX prices for ' + l.title + '…' });
    box.appendChild(status);
    // show that it is still waiting (UEX can be slow; each lookup gives up after 25 s, then the step shows what failed)
    const t0 = Date.now(), tick = setInterval(function () {
      if (!document.body.contains(status) || !/^Looking up/.test(status.textContent)) return clearInterval(tick);
      const sec = Math.round((Date.now() - t0) / 1000);
      if (sec >= 10) status.textContent = 'Looking up UEX prices for ' + l.title + '… ' + sec + ' s (UEX is slow to answer; each lookup gives up after 25 s)';
    }, 1000);
    const next = h('div');
    body.appendChild(next);
    (async function () {
      if (!w.info) w.info = await market.bestTable(l, w.mc);
      if (!l.table) {
        if (!w.table && (!w.options || w.optionsV !== OPTIONS_V)) {
          w.options = await market.basePriceOptions(l, tables.fresh(tableFor(w)), w.mc, l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep, { fullTable: w.info.table });
          w.optionsV = OPTIONS_V;
        }
        if (S.wizard !== w || w.step !== 2) return; // navigated away meanwhile
        seed(w);
      }
      if (S.wizard !== w || w.step !== 2) return;
      status.remove();
      const info = w.info, refLabel = P.bandLabel(l.table.bands[l.table.refBand]);
      if (w.mc.failures.length) {
        box.appendChild(h('div', { class: 'msg warn' }, 'Some UEX lookups failed, so the table and price options may be missing market data: ' + w.mc.failures[0].slice(0, 160) + ' ',
          h('button', { class: 'b sm', text: 'Retry lookups', title: 'Looks everything up again and starts this step\'s pricing afresh', onclick: function () { w.mc = market.context(); unseed(w); w.dirty = true; go(2); } })));
      }
      box.appendChild(h('div', { class: 'msg ' + (info.thin ? 'warn' : 'ok'), text: 'Multiplier table: ' + info.source + (info.marketBands != null ? ' · ' + info.marketBands + ' of 6 bands from market data' : '') + (info.thin ? ' · thin, review it' : '') }));
      if (!(Number(l.price) > 0)) {
        box.appendChild(h('div', { class: 'msg warn', text: 'UEX has no ' + refLabel + ' price above the 500-599 floor to start from. Type the list price below, or use Suggest from UEX… to pick one.' }));
      }
      // the card can report a change while it is being drawn (weighted pricing starting up), so the button comes first
      const nextBtn = h('button', { class: 'b primary', text: 'Next →', onclick: function () { go(3); } });
      const canGo = function () { nextBtn.disabled = !(Number(l.price) > 0); };
      // The Pricing card, exactly as in the listing editor (Amr 2026-12-10), on the draft listing itself
      box.appendChild(views.pricingSection(l, { changed: function () { w.dirty = true; autosave(); canGo(); }, redraw: function () { go(2); }, draft: true }));
      box.appendChild(ui.check(w, 'pricingImage', 'Create the pricing-table image (second in the gallery)', function () { w.dirty = true; }));
      canGo();
      next.appendChild(h('div', { class: 'row wnav' }, h('button', { class: 'b', text: '← Back', onclick: function () { go(1); } }), h('div', { class: 'spacer' }), nextBtn));
    })().catch(function (e) { status.textContent = 'Could not look up prices: ' + e.message; ui.logError('wizard:pricing', e); });
  }

  // ---------------------------------------------------------------- 4. options
  function stepOptions(body, go) {
    const w = W(), l = w.l;
    const dirty = function () { w.dirty = true; };
    const B = function (k, o) { return ui.bind(l, k, Object.assign({ onchange: dirty }, o || {})); };
    body.appendChild(h('h2', { text: 'Listing options' }));
    body.appendChild(h('div', { class: 'row' },
      ui.check(l, 'is_hidden', 'Post hidden (not public until you unhide it on UEX)', dirty),
      ui.check(l, 'is_tv_allowed', 'Allow on UEX TV', dirty)));
    body.appendChild(h('div', { class: 'grid' },
      ui.field('Source', B('source', { options: PR.enums.source })),
      ui.field('Availability', B('availability', { options: PR.enums.availability })),
      (function () {
        // Stock (Amr 2026-12-10): any whole number, with 1 and 99 one click away; 0 = out of stock.
        const inp = B('in_stock', { type: 'number', min: 0, step: 1 });
        const quick = function (n) { return h('button', { class: 'b sm', text: String(n), onclick: function (e) { e.preventDefault(); l.in_stock = n; inp.value = n; dirty(); } }); };
        return ui.field('In stock', h('div', { class: 'stockquick' }, inp, quick(1), quick(99)), '', 'Whole number. 0 = out of stock (shows as sold out). Crafted items start at 99.');
      })(),
      ui.field('Expires after (hours)', B('hours_expiration', { options: PR.enums.hours_expiration })),
      ui.field('Location (optional)', B('location')),
      ui.field('Durability % (optional)', B('durability', { type: 'number', min: 0, max: 100 }))));
    if (w.quality) {
      body.appendChild(h('div', { class: 'grid wide' }, ui.field('Extra text (new paragraph after the multiplier table)', B('descriptionExtra', { area: true, rows: 3 }))));
      body.appendChild(craftUI.picker(l, dirty));
    }
    nav(body, go, 2, 4, true, 'Build the listing →');
  }

  // ---------------------------------------------------------------- 5. review
  /** Writes the Quality & price step's choices (table, weighted pricing, list price) into the draft listing. */
  function applyPricing(w) {
    const l = w.l;
    if (w.quality && !l.table && w.table) seed(w); // a draft from before v1.9.34
    if (w.quality && l.table) {
      // weighted pricing follows the blueprint: one attached in Options starts it, one removed there ends it
      const V = UEX.valuation;
      if (!V.isCrafted(l)) l.valuation = null;
      else if (V.setup(l)) { pricecard.keepChosen(l); V.apply(l, S.settings.statWeights); }
      l.titleQuality = true; l.autoDescription = true;
    } else if (!w.quality) {
      l.table = null; l.tableKey = ''; l.titleQuality = false; l.autoDescription = false;
    }
  }
  /** Applies the wizard's choices to the draft and produces its images. */
  async function build(report) {
    const w = W(), l = w.l, o = galleryOps(), folder = ensureFolder();
    const comp = composer.ensureComposition(l);
    applyPricing(w);
    comp.pricing.enabled = !!(w.quality && l.table && w.pricingImage);
    l.images = [];
    if (w.mode === 'compose') {
      comp.layout = w.layout === 'auto' ? (w.sources.length > 1 ? 'grid' : 'single') : w.layout;
      comp.items = w.sources.map(function (s) { const it = CP.newItem({ source: s.path, label: s.caption || (w.sources.length === 1 ? l.title : composer.prettify(s.path)) }); if (s.credit) it.credit = s.credit; return it; });
      for (let i = 0; i < comp.items.length; i++) {
        report('Removing background ' + (i + 1) + '/' + comp.items.length + '…');
        const it = comp.items[i];
        const cut = await composer.cutoutProduct(comp, it.source, folder, function (m) { if (m) report(m); });
        if (!cut) throw new Error('Background removal failed for ' + base(it.source));
        it.cutout = cut;
      }
      report('Composing the cover' + (comp.pricing.enabled ? ' and pricing image' : '') + '…');
      if (!(await composer.renderAndSave(l, o))) throw new Error('Could not compose the images');
    } else {
      if (w.mode === 'border') {
        // the border keeps a wiki picture's credit (looked up by path, which a crop changes)
        w.sources.forEach(function (s) { if (s.credit && !composer.creditFor(l, s.path)) l.imageCredits = (l.imageCredits || []).concat([{ path: s.path, text: s.credit }]); });
        for (let i = 0; i < w.sources.length; i++) {
          report('Framing ' + (i + 1) + '/' + w.sources.length + '…');
          const f = await composer.applyBorder(l, o, w.sources[i].path, function (m) { if (m) report(m); });
          if (!f) throw new Error('Could not frame ' + base(w.sources[i].path));
          l.images.push(f.path);
        }
      } else {
        // as they are: a wiki picture gets its credit drawn into a copy
        for (const s of w.sources) {
          const c = s.credit ? await composer.withCredit(folder, s.path, s.credit) : null;
          l.images.push(c ? c.path : s.path);
        }
      }
      if (comp.pricing.enabled) { report('Drawing the pricing image…'); if (!(await composer.renderAndSave(l, o, false))) throw new Error('Could not draw the pricing image'); }
    }
    if (w.includeOriginals && w.mode !== 'asis') w.sources.forEach(function (s) { if (l.images.indexOf(s.path) < 0) l.images.push(s.path); });
    w.built = true; w.dirty = false;
  }

  function stepReview(body, go) {
    const w = W(), l = w.l;
    const status = h('div', { class: 'small muted' });
    body.appendChild(h('h2', { text: 'Review' }));
    body.appendChild(status);
    const report = function (m) { status.textContent = m; };
    (async function () {
      if (w.dirty || !w.built) { report('Building the listing…'); await build(report); }
      if (S.wizard !== w || w.step !== 4) return;
      status.remove();
      mockup(body, go);
    })().catch(function (e) {
      status.textContent = ''; status.appendChild(h('div', { class: 'msg err', text: e.message }));
      ui.logError('wizard:build', e);
      nav(body, go, 3, null);
    });
  }

  function mockup(body, go) {
    const w = W(), l = w.l;
    const opts = { storeFooter: S.settings.storeFooter };
    const v = L.validate(l, opts);
    const cover = h('img', { class: 'mock-cover', alt: 'cover' });
    if (l.images[0]) composer.loadImage(l.images[0]).then(function (x) { if (x) cover.src = x.src; });
    const thumbs = h('div', { class: 'gallery' }, l.images.slice(1).map(function (p) {
      const im = h('img', { class: 'gthumb', alt: '' });
      bridge.thumb({ path: p }).then(function (r) { if (r.ok && r.data) im.src = r.data.thumb; });
      return h('div', { class: 'gtile' }, im, h('div', { class: 'small muted gname', text: base(p) }));
    }));
    const tbl = L.effectiveTable(l);
    const rows = [['Price', fmt(l.price) + (tbl ? ' at quality ' + P.bandLabel(tbl.bands[tbl.refBand]) : '')],
      ['Item', l.title + ' (#' + l.id_item + ')'], ['Operation', l.operation + ' · ' + l.type + ' · ' + l.unit], ['Source / availability', l.source + ' · ' + l.availability],
      ['In stock', String(l.in_stock)], ['Expires', l.hours_expiration + ' h'], ['Visibility', l.is_hidden ? 'Hidden (unhide on UEX after checking)' : 'Public after UEX staff approval'],
      ['Posting to', S.settings.production ? 'LIVE' : 'sandbox']];
    body.appendChild(h('div', { class: 'mock' },
      h('div', { class: 'mock-img' }, cover, h('div', { class: 'small muted', text: 'Cover: sent with the post' }),
        l.images.length > 1 ? h('div', { class: 'small muted', text: 'Also in the gallery (add these on UEX after posting):' }) : null, thumbs),
      h('div', { class: 'mock-text' },
        h('div', { class: 'mock-title', text: L.buildTitle(l) }),
        h('div', { class: 'small muted', text: L.buildTitle(l).length + '/140 characters' }),
        h('table', { class: 't' }, h('tbody', {}, rows.map(function (r) { return h('tr', {}, h('td', { class: 'muted', text: r[0] }), h('td', { text: r[1] })); }))),
        h('div', { class: 'small muted', text: 'Description as posted' }),
        h('pre', { class: 'code mock-desc', text: L.buildDescription(l, opts) }))));
    v.errors.forEach(function (e) { body.appendChild(h('div', { class: 'msg err', text: e })); });
    v.warnings.filter(function (x) { return !/no quality field/.test(x); }).forEach(function (e) { body.appendChild(h('div', { class: 'msg warn', text: e })); });

    const out = h('div');
    body.appendChild(out);
    const live = !!S.settings.production;
    function keep() { putListing(l); S.save(); }
    body.appendChild(h('div', { class: 'row wnav' },
      h('button', { class: 'b', text: '← Back', onclick: function () { go(3); } }),
      h('div', { class: 'spacer' }),
      h('button', { class: 'b', text: 'Save as draft', title: 'Adds it to Listings without posting.', onclick: function () {
        keep(); dropDraft(w.id); S.wizard = null; ui.toast('Saved to Listings', 'ok'); S.nav('manual');
      } }),
      h('button', { class: 'b ' + (live ? 'live' : 'primary'), text: 'Approve & post (' + (live ? 'LIVE' : 'sandbox') + (l.is_hidden ? ', hidden' : '') + ')', disabled: v.errors.length > 0, onclick: async function (e) {
        const b = e.currentTarget; // read before any await: the browser clears currentTarget once the click has been dispatched
        if (live && S.settings.confirmProduction && !(await ui.confirmBox('Post to LIVE UEX?', 'Post "' + L.buildTitle(l) + '" at ' + fmt(l.price) + '. ' +
          (l.is_hidden ? 'It will be HIDDEN: check it on UEX and unhide it when you are happy.' : 'It is NOT hidden: it goes public as soon as UEX staff approve it.'), 'Yes, post it', true))) return;
        b.disabled = true; ui.toast('Posting…');
        const r = await bridge.post({ listing: l, production: live });
        if (!r.ok) { b.disabled = false; out.textContent = ''; out.appendChild(h('div', { class: 'msg err', text: r.error })); return ui.toast(r.error, 'err'); }
        l.posted.unshift(L.postEntry(l, r.data, { production: live, storeFooter: S.settings.storeFooter }));
        keep(); dropDraft(w.id); S.wizard = null;
        ui.toast('Posted #' + r.data.id_listing + (live ? ' (LIVE' + (l.is_hidden ? ', hidden' : '') + ')' : ' (sandbox)'), 'ok');
        S.nav(L.isLive(l) ? 'live' : 'manual');
      } })));
  }

  /** Puts a wizard listing into Listings: replaces the one with its id (a session carried over from Manual, or a
   *  resumed draft's copy of it), else adds it at the top; and selects it. */
  function putListing(l) {
    const i = S.listings.findIndex(function (x) { return x.id === l.id; });
    if (i >= 0) S.listings[i] = l; else S.listings.unshift(l);
    S.selectedId = l.id;
  }

  // =============================================================== LISTINGS TAB: WIZARD / MANUAL
  // Amr 2026-12-04: the Listing wizard and Listings tabs are one tab with a Wizard / Manual toggle. The choice is
  // remembered (settings.listingMode); switching carries what is filled in across: Wizard -> Manual turns the session
  // into a listing in the list (its draft is dropped), Manual -> Wizard opens the listing you were editing (unposted)
  // in the wizard. S.nav('wizard') / S.nav('manual') open the tab in that mode (app.js).
  const manualView = window.views.listings;
  const WS = ['sources', 'mode', 'layout', 'quality', 'startQ', 'pricingImage', 'includeOriginals'];
  function listingMode() { return S.settings.listingMode === 'wizard' ? 'wizard' : 'manual'; }
  /** Wizard -> Manual: the session's fields go into its listing. */
  function toManual() {
    const w = S.wizard;
    if (!w || !worthSaving(w)) return null;
    const l = w.l;
    applyPricing(w);
    if (!w.built && !(l.images || []).length) l.images = w.sources.map(function (x) { return x.path; });
    l.wizard = {}; WS.forEach(function (k) { l.wizard[k] = w[k]; }); // so switching back restores the wizard's choices
    putListing(l); S.save();
    dropDraft(w.id); S.wizard = null;
    return l;
  }
  /** Manual -> Wizard: the unposted listing being edited becomes the wizard session. */
  function toWizard() {
    if (S.wizard) return null;
    const l = S.listings.find(function (x) { return x.id === S.selectedId; });
    if (!l || S.touchedId !== l.id || (l.posted || []).length || L.isLive(l)) return null;
    if (!(l.id_item || l.title || (l.images || []).length)) return null;
    const w = S.wizard = fresh(), ws = l.wizard || {};
    w.l = l; w.fromManual = true; w.q = l.title || '';
    WS.forEach(function (k) { if (ws[k] != null) w[k] = JSON.parse(JSON.stringify(ws[k])); });
    if (!ws.sources) { w.sources = (l.images || []).map(function (x) { return { path: x, caption: '', credit: '' }; }); if (w.sources.length) w.mode = 'asis'; }
    // a listing that never went through the wizard keeps its own pricing-image setting
    if (ws.pricingImage == null && l.composer && l.composer.pricing) w.pricingImage = !!l.composer.pricing.enabled;
    if (ws.quality == null) w.quality = !!l.table || !(l.price > 0);
    if (l.craft) w.craftTried = true;
    w.step = !(l.id_item && l.id_category && l.title) ? 0 : !w.sources.length ? 1 : 2;
    return w;
  }
  function switchMode(m) {
    if (m === listingMode()) return;
    if (m === 'manual') { const l = toManual(); if (l) ui.toast('Carried into Manual: ' + (l.label || l.title || 'Untitled listing'), 'ok'); }
    else toWizard();
    S.nav(m);
  }
  function listingsTab(main) {
    const m = listingMode();
    const body = h('div', { class: 'modebody' });
    const seg = h('div', { class: 'seg' }, [['wizard', 'Wizard'], ['manual', 'Manual']].map(function (x) {
      return h('button', { class: 'b sm' + (x[0] === m ? ' on' : ''), text: x[1], onclick: function () { switchMode(x[0]); } });
    }));
    main.appendChild(h('div', { class: 'livewrap' }, h('div', { class: 'modebar' }, seg,
      h('span', { class: 'small muted', text: m === 'wizard' ? 'Step by step: item, images, UEX-researched price, options, then a mockup to approve.' : 'Every field in one editor, and the list of your unposted listings.' })), body));
    if (m === 'wizard') return view(body);
    // remember which listing you were filling in, so switching to Wizard carries it over
    const touch = function (e) { if (e.target.closest('.editor')) S.touchedId = S.selectedId; };
    body.addEventListener('input', touch); body.addEventListener('change', touch);
    manualView(body);
  }
  window.views.listings = listingsTab;
  // Start a session on a UEX catalog item (Blueprints view), or with the item search pre-filled when there is none.
  function start(item, name) {
    const w = S.wizard = fresh(), l = w.l;
    w.q = (item && item.name) || name || '';
    if (item) { l.id_item = item.id; l.id_category = item.id_category; L.applyDefaultUnit(l); l.title = item.name; l.label = item.name; L.fillCompareItem(l, S.catalog, true); }
    S.nav('wizard');
  }
  window.wizard = { start: start, resume: resume };
})();
