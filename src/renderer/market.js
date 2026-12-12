/* Market helpers shared by "Build missing tables" and the listing wizard: the best multiplier table for an item, and
 * candidate list prices for the 500-599 tier. All UEX data comes through the bridge and is cached per context. */
(function () {
  'use strict';
  const P = UEX.pricing, PR = UEX.presets;

  /** A cache for one run (one wizard session, one "Build missing tables" pass). */
  function context() {
    const cache = {}, failures = [];
    async function cached(key, fn) {
      if (!(key in cache)) { const r = await fn(); cache[key] = r.ok ? r.data : []; if (!r.ok) failures.push(r.error); }
      return cache[key];
    }
    return {
      failures: failures, // errors from lookups that came back empty because they failed (shown to the user)
      prior: P.priorCurve(Object.keys(PR.tables).map(function (k) { return PR.tables[k]; }), P.STD_BANDS),
      listings: function (id) { return cached('l' + id, function () { return bridge.observations({ idItem: id, excludeSelf: true }); }); },
      itemAverages: function (id) { return cached('a' + id, function () { return bridge.averages({ idItem: id }); }); },
      categoryAverages: function (cat) { return cached('c' + cat, function () { return bridge.averages({ idCategory: cat }); }); },
      tierPrices: function (id) { return cached('t' + id, function () { return bridge.tierPrices({ idItem: id }); }); },
    };
  }

  function catalogItem(id) { return id ? S.catalog.items.find(function (i) { return i.id === id; }) : null; }
  function categoryName(id) { const c = S.catalog.categories.find(function (x) { return x.id === id; }); return c ? c.name : ''; }

  /** Item noun for table text from a category name ("Weapons - Crossbows" -> "crossbow"); 'item' when unknown. */
  function nounFor(cat) {
    const n = (categoryName(cat) || '').split(/[-\/]/).pop().trim().toLowerCase();
    return !n ? 'item' : n.length > 3 && /s$/.test(n) && !/ss$/.test(n) ? n.slice(0, -1) : n;
  }

  /**
   * Best table for listing l: P.marketTable over the item's own data (current sell listings, own excluded, plus per-tier
   * averages) and its category's tier averages. An item with a preset gets the preset table only when UEX has no usable
   * data for it (Amr 2026-12-04: market data wins; presets were checked first before v1.9.27).
   * Resolves to { table, tableKey, presetKey, source, marketBands, thin, counts: [item, category] }.
   */
  async function bestTable(l, mc) {
    const preset = l.id_item && PR.items.find(function (i) { return i.itemId === l.id_item; });
    const target = l.id_item ? (await mc.listings(l.id_item)).concat(await mc.itemAverages(l.id_item)) : [];
    const ci = catalogItem(l.id_item);
    const cat = l.id_category || (ci && ci.id_category);
    const peers = cat ? (await mc.categoryAverages(cat)).filter(function (o) { return o.item !== String(l.id_item); }) : [];
    const res = P.marketTable(target, peers, { prior: mc.prior, name: 'Market fit: ' + ((ci && ci.name) || l.label || l.title), itemNoun: nounFor(cat), stat: S.settings && S.settings.fitStat });
    const used = {}; res.report.forEach(function (r) { used[r.source] = true; });
    if (preset && !res.marketBands) {
      return { table: JSON.parse(JSON.stringify(PR.tables[preset.table])), tableKey: preset.table, presetKey: preset.key,
        source: 'preset: ' + PR.tables[preset.table].name + ' (no usable UEX data)', marketBands: null, thin: !!PR.tables[preset.table].thin, counts: null };
    }
    return {
      table: res.table, tableKey: '', presetKey: '', marketBands: res.marketBands, thin: res.table.thin, counts: [target.length, peers.length],
      source: res.marketBands ? ['item', 'category'].filter(function (s) { return used[s]; }).join(' + ') + ' price data' + (used.filled ? ', gaps filled' : '')
        : 'reference curve only (no usable listings)',
    };
  }

  /**
   * Candidate list prices for the table's listed band (500-599 unless the table starts higher, see P.startAt), each
   * { key, label, price, note }, rounded to `step`: the preset's suggested base (scaled by the preset table when the
   * listed band is not the preset's), UEX's averages for that tier (month / week / all time), current listings in the
   * band (median / lowest / highest), and the price implied by other tiers divided by their multipliers in `table`.
   * Above 500-599, opts.fullTable (the table before its lower bands were dropped) adds "From the 500-599 price", and
   * options not above the 500-599 price get belowFloor (see the end).
   */
  async function basePriceOptions(l, table, mc, step, opts) {
    const out = [], round = function (v) { return P.roundTo(v, step == null ? UEX.listing.DEFAULT_PRICE_STEP : step); };
    const add = function (key, label, v, note) { if (v > 0 && round(v) > 0) out.push({ key: key, label: label, price: round(v), note: note || '' }); };
    const ref = table ? table.bands[table.refBand] : P.STD_BANDS[P.STD_REF], refLabel = P.bandLabel(ref);
    const inBand = function (q) { return q >= ref.min && q <= ref.max; };
    const tier = P.STD_BANDS.findIndex(function (b) { return inBand((b.min + b.max) / 2); }) + 1; // UEX quality_tier, 0 if none
    const preset = l.id_item && PR.items.find(function (i) { return i.itemId === l.id_item; });
    if (preset) {
      const pt = PR.tables[preset.table], pi = pt ? P.bandForQuality(pt, ref.min) : -1;
      const m = pi >= 0 && pt.bands[pt.refBand].mult > 0 ? pt.bands[pi].mult / pt.bands[pt.refBand].mult : 1;
      add('preset', 'Preset suggestion', preset.base * m, 'hand-researched base for ' + preset.name + (m !== 1 ? ' at ' + P.bandLabel(pt.bands[pt.refBand]) + ', ×' + P.fmtMult(m) + ' for ' + refLabel : ''));
    }
    if (!l.id_item) return out;
    const tiers = await mc.tierPrices(l.id_item);
    const tr = tier && tiers.find(function (t) { return t.tier === tier; });
    if (tr) {
      const n = tr.count ? ' · ' + tr.count + ' active listing(s)' : '';
      add('month', 'UEX ' + refLabel + ' average, last month', tr.month, 'tier average' + n);
      add('week', 'UEX ' + refLabel + ' average, last week', tr.week, 'tier average' + n);
      add('all', 'UEX ' + refLabel + ' average, all time', tr.avg, 'tier average' + n);
    }
    const inRef = (await mc.listings(l.id_item)).filter(function (o) { return inBand(o.quality); }).map(function (o) { return o.price; }).sort(function (a, b) { return a - b; });
    if (inRef.length) {
      add('median', 'Current listings at ' + refLabel + ', median', P.median(inRef), inRef.length + ' listing(s)');
      if (inRef.length > 1) {
        add('low', 'Current listings at ' + refLabel + ', lowest', inRef[0], 'undercuts everyone');
        add('high', 'Current listings at ' + refLabel + ', highest', inRef[inRef.length - 1], '');
      }
    }
    // What the other qualities imply for the listed band: each price at another band divided by this table's
    // multiplier there. Most sellers list crafted items at 800+ only, so this is often the best-supported option.
    if (table) {
      const at = function (q) { const i = P.bandForQuality(table, q); return i >= 0 && !table.bands[i].negotiable && table.bands[i].mult > 0 ? table.bands[i].mult : null; };
      const fromTiers = tiers.filter(function (t) { return t.tier >= 1 && t.tier !== tier && (t.month || t.avg); }).map(function (t) {
        const b = P.STD_BANDS[t.tier - 1], m = at((b.min + b.max) / 2); return m ? (t.month || t.avg) / m : null;
      }).filter(Boolean);
      const fromListings = (await mc.listings(l.id_item)).filter(function (o) { return !inBand(o.quality); }).map(function (o) {
        const m = at(o.quality); return m ? o.price / m : null;
      }).filter(Boolean);
      const implied = fromTiers.concat(fromListings);
      if (implied.length) add('implied', 'Implied by other qualities', P.median(implied), 'prices at other qualities ÷ this table\'s multipliers (' + fromListings.length + ' listing(s), ' + fromTiers.length + ' tier average(s))');
    }
    // Listing from above 500-599 (its 5xx sells in in-game stores): the 500-599 price is a floor. Offer that price
    // carried up the full table (opts.fullTable, which still has the 500-599 band) first, and flag every option at or
    // below the floor: a 6xx item never sells for its 5xx price.
    let floor = 0;
    if (tier > 2) {
      const t2 = tiers.find(function (t) { return t.tier === 2; });
      const in5 = (await mc.listings(l.id_item)).filter(function (o) { return o.quality >= 500 && o.quality <= 599; }).map(function (o) { return o.price; });
      floor = (t2 && (t2.month || t2.week || t2.avg)) || (in5.length ? P.median(in5) : 0) || (preset ? preset.base : 0);
      const full = opts && opts.fullTable, a = full ? P.bandForQuality(full, ref.min) : -1, b5 = full ? P.bandForQuality(full, 550) : -1;
      if (floor && a >= 0 && b5 >= 0 && full.bands[b5].mult > 0 && !full.bands[a].negotiable) {
        const m = full.bands[a].mult / full.bands[b5].mult;
        out.unshift({ key: 'fromLower', label: 'From the 500-599 price', price: round(floor * m),
          note: '500-599 price ' + ui.fmt(round(floor)) + ' × ' + P.fmtMult(m) + ' (the table\'s step from 500-599 to ' + refLabel + ')' });
      }
    }
    // identical prices become one option that says which sources agree (agreement is worth seeing, not hiding)
    const merged = [];
    out.forEach(function (o) {
      const same = merged.find(function (x) { return x.price === o.price; });
      const lower = /^[A-Z][a-z]/.test(o.label) ? o.label.charAt(0).toLowerCase() + o.label.slice(1) : o.label; // keep "UEX"
      if (same) same.note += (same.note ? '; ' : '') + 'also ' + lower + (o.note ? ' (' + o.note + ')' : '');
      else merged.push(Object.assign({}, o));
    });
    if (floor) {
      merged.forEach(function (o) {
        if (o.price > round(floor)) return;
        o.belowFloor = true;
        o.note = 'Not above the 500-599 price (' + ui.fmt(round(floor)) + '), so never picked for you. ' + o.note;
      });
    }
    return merged;
  }

  // Which option a rescan suggests: live UEX data first (this month's tier average, then what is listed right now,
  // then what other qualities imply), the hand-researched preset last; never one below the 500-599 floor.
  const SUGGEST_ORDER = ['month', 'median', 'implied', 'fromLower', 'week', 'all', 'high', 'low', 'preset'];
  function suggest(opts) {
    const usable = (opts || []).filter(function (o) { return !o.belowFloor && o.price > 0; });
    const rank = function (o) { const i = SUGGEST_ORDER.indexOf(o.key); return i < 0 ? SUGGEST_ORDER.length : i; };
    return usable.slice().sort(function (a, b) { return rank(a) - rank(b); })[0] || null;
  }

  /** Fresh options for one listing (mc = a context shared by one scan), each { key, label, price, note, belowFloor? }. */
  async function scanOptions(l, mc) {
    const step = l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep, table = UEX.listing.effectiveTable(l);
    // Listed above 500-599: the full table (with its 500-599 band) gives the floor and "From the 500-599 price".
    const full = table && table.bands[table.refBand].min > 599 ? (await bestTable(l, mc)).table : table;
    return basePriceOptions(l, table, mc, step, { fullTable: full });
  }

  /**
   * "Recalculate price": fresh lookups (a new context, so nothing cached) and the wizard's price options for the
   * listing's listed band, shown beside the current price. onPick(price) applies the one chosen; nothing is posted.
   */
  function recalcDialog(l, onPick, current) {
    const h = ui.h, step = l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep;
    const body = h('div', {}, h('div', { class: 'muted', text: 'Looking up the latest UEX data…' }));
    const close = ui.modal(h('div', {}, h('h1', { text: 'Recalculate list price' }), body,
      h('div', { class: 'row' }, h('div', { class: 'spacer' }), h('button', { class: 'b', text: 'Close', onclick: function () { close(); } }))));
    (async function () {
      const mc = context(), table = UEX.listing.effectiveTable(l);
      const opts = await scanOptions(l, mc), best = suggest(opts);
      if (!body.isConnected) return;
      const cur = Number(current != null ? current : l.price) || 0, ref = table ? P.bandLabel(table.bands[table.refBand]) : '500-599';
      body.textContent = '';
      body.appendChild(h('div', { class: 'small', text: 'Price for quality ' + ref + '. Current list price: ' + (cur ? ui.fmt(cur) + ' UEC' : 'none') + '.' }));
      if (mc.failures.length) body.appendChild(h('div', { class: 'msg warn', text: 'Some lookups failed, so these options may be incomplete: ' + mc.failures.join('; ') }));
      if (!opts.length) { body.appendChild(h('div', { class: 'msg warn', text: 'No UEX data with a stated quality for this item right now, so there is nothing to suggest.' })); return; }
      const rows = h('div', { class: 'opts' });
      opts.forEach(function (o) {
        const d = cur ? Math.round((o.price - cur) / cur * 1000) / 10 : null;
        const change = d == null ? '' : d === 0 ? 'same as now' : (d > 0 ? '+' : '') + d + '% vs now';
        rows.appendChild(h('div', { class: 'row' },
          h('div', { class: 'spacer' },
            h('div', { text: (o.belowFloor ? '⚠ ' : '') + (o === best ? '★ Suggested · ' : '') + o.label + ': ' + ui.fmt(o.price) + ' UEC' + (change ? '  (' + change + ')' : '') }),
            o.note ? h('div', { class: 'small muted', text: o.note }) : null),
          h('button', { class: 'b sm' + (o === best ? ' primary' : ''), text: 'Use', disabled: o.price === cur,
            onclick: function () { close(); onPick(o.price); } })));
      });
      body.appendChild(rows);
    })().catch(function (e) { if (body.isConnected) { body.textContent = ''; body.appendChild(h('div', { class: 'msg err', text: 'Lookup failed: ' + (e && e.message || e) })); } });
  }

  // ---------------------------------------------------------------- cached whole-market facts (v1.9.14)
  // Kept in localStorage so the Blueprints market check and the Live posts "!" survive restarts: market stats are
  // fresh for 6 hours, sc-craft.tools blueprints (by exact name) for 7 days, and only when fetched since this app start
  // (Amr 2026-12-10: refresh everything on start). Older results are kept as "last known" (lastStats / lastCraft) until
  // a new check replaces them (Amr 2026-12-10: remember market scan results from scan to scan); prune() drops ones
  // older than KEEP_DAYS.
  const STATS_TTL = 6 * 3600000, CRAFT_TTL = 7 * 86400000, KEEP_DAYS = 60;
  const sessionStart = Date.now();
  function cacheRead(key) { try { const v = JSON.parse(localStorage.getItem(key)); return v && v.at ? v : null; } catch (e) { return null; } }
  function cacheGet(key, ttl) { const v = cacheRead(key); return v && v.at >= sessionStart && Date.now() - v.at < ttl ? v : null; }
  function cacheSet(key, data) { try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), data: data })); } catch (e) { /* full: skip */ } }
  /** Cached market:stats for an item: { at, data } or null (not fetched yet / expired). */
  // v3: stats carry the WTB listings themselves (wtb); older cached copies are ignored
  const STATS_KEY = 'uex.mstats3.';
  const statsOk = function (c) { return c && c.data && c.data.window && c.data.wtb ? c : null; };
  function cachedStats(idItem) { return idItem ? statsOk(cacheGet(STATS_KEY + idItem, STATS_TTL)) : null; }
  /** The last market:stats ever fetched for an item, however old: { at, data, stale } or null. stale = not fresh
   *  (fetched before this app start, or past the 6-hour TTL). */
  function lastStats(idItem) {
    const c = idItem ? statsOk(cacheRead(STATS_KEY + idItem)) : null;
    return c ? { at: c.at, data: c.data, stale: !cachedStats(idItem) } : null;
  }
  /** Drops cached market facts older than KEEP_DAYS (once per start). */
  function prune() {
    const cut = Date.now() - KEEP_DAYS * 86400000;
    try {
      Object.keys(localStorage).filter(function (k) { return /^uex\.(mstats|craft\.)/.test(k); }).forEach(function (k) {
        const v = cacheRead(k); if (!v || v.at < cut || /^uex\.mstats[12]?\./.test(k)) localStorage.removeItem(k);
      });
    } catch (e) { /* ignore */ }
  }
  /** market:stats for an item, from the cache unless fresh. Resolves to the stats, or null when the lookup failed. */
  async function marketStats(idItem, fresh) {
    const c = !fresh && cachedStats(idItem);
    if (c) return c.data;
    const r = await bridge.marketStats({ idItem: idItem });
    if (!r.ok) return null;
    cacheSet(STATS_KEY + idItem, r.data); return r.data;
  }
  /** The sc-craft.tools blueprint named exactly `name` (a listing.craft snapshot), or null when there is none.
   *  Resolves to { craft, why }. */
  async function craftByName(name) {
    const key = 'uex.craft.' + String(name).toLowerCase();
    const c = cacheGet(key, CRAFT_TTL);
    if (c) return c.data;
    const r = await bridge.craftSearch({ query: name });
    if (!r.ok) return { craft: null, why: 'search failed: ' + r.error };
    const exact = r.data.filter(function (b) { return b.name.toLowerCase() === String(name).toLowerCase(); });
    let out;
    if (exact.length !== 1) out = { craft: null, why: exact.length ? 'several blueprints share this name' : 'no blueprint by this name on sc-craft.tools' };
    else {
      const b = await bridge.craftBlueprint({ id: exact[0].id });
      if (!b.ok) return { craft: null, why: 'blueprint failed to load: ' + b.error };
      out = { craft: b.data, why: '' };
    }
    cacheSet(key, out); return out;
  }

  /** Cached craftByName result ({ at, data: { craft, why } }) or null. */
  function cachedCraft(name) { return cacheGet('uex.craft.' + String(name).toLowerCase(), CRAFT_TTL); }
  /** The last craftByName result for this name, however old ({ at, data }) or null. */
  function lastCraft(name) { return cacheRead('uex.craft.' + String(name).toLowerCase()); }

  /** Globe icon whose hover card is a table of the item's 30-day prices by quality band (stats.window). The card is
   *  fixed-positioned on document.body so scrolling lists and table cells do not clip it. Click toggles it too. */
  function globe(stats, name, own) {
    const h = ui.h, w = stats && stats.window;
    if (!w && !(own && (own.bands.some(function (b) { return b.n; }) || own.unknown.n || own.unconfirmed))) return null;
    const days = w ? w.days : own.days;
    const empty = { n: 0, mean: null, median: null };
    const icon = h('span', { class: 'globe', text: ' \u{1F310}' });
    let card = null;
    const fmt = function (v) { return v == null ? '\u2013' : Math.round(v).toLocaleString('en-US'); };
    // one row per standard band with any data: other sellers' sold-out and listed prices, and your own closed deals
    const STD = UEX.pricing.STD_BANDS;
    const rows = STD.map(function (sb, i) {
      const m = w ? w.bands[i] : null, o = own ? own.bands[i] : null;
      return { min: sb.min, max: sb.max, sold: m ? m.sold : empty, listed: m ? m.listed : empty, mine: o || empty };
    }).filter(function (b) { return b.listed.n || b.sold.n || b.mine.n; });
    if (own && own.unknown.n) rows.push({ label: 'Quality unknown', sold: empty, listed: empty, mine: own.unknown });
    if (!rows.length) return null; // Amr: only show the globe when there is a price behind it
    const cells = function (x) { return [h('td', { class: 'num', text: String(x.n) }), h('td', { class: 'num', text: fmt(x.mean) }), h('td', { class: 'num', text: fmt(x.median) })]; };
    function show() {
      hide(); document.querySelectorAll('.globecard').forEach(function (c) { c.remove(); });
      card = h('div', { class: 'globecard' },
        h('div', { class: 'gc-h', text: (name ? name + ': ' : '') + 'UEX prices, last ' + days + ' days' }),
        rows.length ? h('table', { class: 't' },
          h('thead', {}, h('tr', {}, h('th', { text: 'Quality' }), h('th', { colspan: 3, text: 'Your closed deals' }), h('th', { colspan: 3, text: 'Others: sold out' }), h('th', { colspan: 3, text: 'Others: listed' })),
            h('tr', {}, h('th'), ['n', 'Average', 'Median', 'n', 'Average', 'Median', 'n', 'Average', 'Median'].map(function (x) { return h('th', { class: 'num', text: x }); }))),
          h('tbody', {}, rows.map(function (b) {
            return h('tr', {}, h('td', { text: b.label || UEX.pricing.bandLabel(b) }), cells(b.mine), cells(b.sold), cells(b.listed));
          })))
          : h('div', { class: 'small muted', text: 'No deals, and no listings with a stated quality, in this window.' }),
        h('div', { class: 'small muted', text: 'Prices in aUEC. Your closed deals are your own UEX negotiations closed in the window with a deal value, placed in the band their price fits (UEX shows nobody else\u2019s deals).' +
          (own && own.unconfirmed ? ' ' + own.unconfirmed + ' more closed without a deal value.' : '') +
          ' Others: other sellers\u2019 listings put up in the window; "sold out" is the asking price of the ones marked sold out.' +
          (w && w.unrated ? ' ' + w.unrated + ' listing(s) without a stated quality are not counted.' : '') }));
      document.body.appendChild(card);
      const r = icon.getBoundingClientRect(), cw = card.offsetWidth, ch = card.offsetHeight;
      card.style.left = Math.max(8, Math.min(window.innerWidth - cw - 8, r.left)) + 'px';
      card.style.top = (r.bottom + ch + 8 > window.innerHeight ? Math.max(8, r.top - ch - 6) : r.bottom + 6) + 'px';
      // a list redraw can remove the icon under the mouse, and then mouseleave never fires
      timer = setInterval(function () { if (!icon.isConnected) hide(); }, 400);
    }
    let timer = null;
    function hide() { if (card) { card.remove(); card = null; } if (timer) { clearInterval(timer); timer = null; } }
    icon.addEventListener('mouseenter', show);
    icon.addEventListener('mouseleave', hide);
    icon.addEventListener('click', function (e) { e.stopPropagation(); if (card) hide(); else show(); });
    return icon;
  }

  // ---------------------------------------------------------------- WTB offers
  // Amr 2026-12-04: the WTB count and its dialog leave out lowball offers. Kept: no price given (negotiable), or at
  // least settings.wtbMinPct % (default 80) of your price for it (UEX.margin.wtbOffers). Needs the listing's price.
  function wtbMinPct() { const v = Number(S.settings.wtbMinPct); return v >= 0 ? v : UEX.margin.DEFAULT_WTB_MIN_PCT; }
  function wtbFor(stats, l) {
    return UEX.margin.wtbOffers(stats && stats.wtb, { price: l && l.price, table: l && UEX.listing.effectiveTable(l), minPct: wtbMinPct(),
      step: l && l.priceStep != null ? l.priceStep : UEX.listing.DEFAULT_PRICE_STEP });
  }
  /** The WTB listings for an item, lowballs hidden (shown on request), each with a link to it on UEX.
   *  a = { idItem, name, listing? (yours, for the price comparison) }. onChange runs after the threshold changes. */
  async function wtbDialog(a, onChange) {
    const h = ui.h;
    const open = function (url) { bridge.openExternal({ url: url }).then(function (x) { if (!x.ok) ui.toast(x.error, 'err'); }); };
    const body = h('div', { class: 'small muted', text: 'Reading the WTB listings on UEX…' });
    let showLow = false;
    const close = ui.modal(h('div', { class: 'wtbdialog' }, h('h1', { text: 'Wanted to buy: ' + a.name }), body,
      h('div', { class: 'row' }, h('button', { class: 'b sm', text: 'Every WTB for it on UEX', title: 'The UEX marketplace filtered to WTB listings for this item, lowballs included', onclick: function () { open(UEX.listing.wtbUrl(a.idItem)); } }),
        h('div', { class: 'spacer' }), h('button', { class: 'b', text: 'Close', onclick: function () { close(); } }))));
    const stats = await marketStats(a.idItem);
    function draw() {
      body.textContent = ''; body.className = '';
      if (!stats) { body.appendChild(h('div', { class: 'msg err', text: 'Could not read the WTB listings from UEX.' })); return; }
      const l = a.listing, res = wtbFor(stats, l), fmt = function (n) { return ui.fmt(Math.round(n)) + ' UEC'; };
      const pct = h('input', { type: 'number', min: 0, max: 200, step: 5, value: res.minPct, class: 'pctin' });
      pct.addEventListener('change', function () {
        S.settings.wtbMinPct = Math.max(0, Number(pct.value) || 0); bridge.saveSettings({ settings: { wtbMinPct: S.settings.wtbMinPct } }); draw(); if (onChange) onChange();
      });
      body.appendChild(h('div', { class: 'row' }, h('span', { text: 'Hide offers under' }), pct, h('span', { text: '% of your price' + (l && l.price > 0 ? ' (' + fmt(l.price) + ')' : '') })));
      body.appendChild(h('div', { class: 'small muted', text: 'Offers with no price (negotiable) are always shown; their text often names a price.' + (l && UEX.listing.effectiveTable(l) ? ' An offer that states a quality is compared with your price for that band.' : '') }));
      if (!(l && l.price > 0)) body.appendChild(h('div', { class: 'msg warn', text: 'No listing price of yours to compare with, so every offer is shown.' }));
      const rows = res.shown.concat(showLow ? res.hidden : []);
      if (!rows.length) body.appendChild(h('div', { class: 'muted', text: stats.wtb.length ? 'No WTB offer is near your price.' : 'Nobody has a WTB listing up for this item.' }));
      else body.appendChild(h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Buyer', 'Offer', 'vs yours', 'Quality', 'Listing', ''].map(function (x) { return h('th', { text: x }); }))),
        h('tbody', {}, rows.map(function (w) {
          const low = res.hidden.indexOf(w) >= 0;
          return h('tr', { class: low ? 'muted' : '' },
            h('td', { text: w.user }),
            h('td', { class: 'num', text: w.price > 0 ? fmt(w.price) + (w.unit && w.unit !== 'unit' ? ' / ' + w.unit : '') : 'No price (negotiable)' }),
            h('td', { class: 'num', text: w.pct != null ? Math.round(w.pct) + '%' : '' }),
            h('td', { text: w.quality ? 'Q' + w.quality : '' }),
            h('td', { title: w.description, text: w.title + (w.price > 0 ? '' : (w.description ? ': ' + w.description.replace(/\s+/g, ' ').slice(0, 90) : '')) }),
            h('td', {}, w.url ? h('button', { class: 'b sm', text: 'Open on UEX', onclick: function () { open(w.url); } }) : null));
        }))));
      if (res.hidden.length) body.appendChild(h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: showLow, onchange: function (e) { showLow = e.target.checked; draw(); } }),
        ' Show the ' + res.hidden.length + ' lower offer' + (res.hidden.length === 1 ? '' : 's') + ' too'));
    }
    draw();
  }

  window.market = { wtbFor, wtbDialog, context, bestTable, basePriceOptions, nounFor, recalcDialog, scanOptions, suggest, cachedStats, lastStats, marketStats, craftByName, cachedCraft, lastCraft, prune, globe };
})();
