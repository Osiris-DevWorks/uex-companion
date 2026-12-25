/* The listing editor's Pricing card (Amr 2026-12-10: "way too complicated"): one place for the list price, the
 * pricing method and one table of band prices you can type into. Methods: market fit (median / average / midpoint of
 * UEX prices), weighted by stat bonus (crafted), Fibonacci, fixed markup over production cost, geometric, linear to a
 * top price, and manual. Everything else (table template, rounding, materials, bonus weights, multipliers, sales)
 * sits under Advanced. Nothing here posts: a live listing still needs Replace on UEX. */
(function () {
  'use strict';
  const h = ui.h, P = UEX.pricing, V = UEX.valuation;

  const METHODS = [
    { id: 'market', label: 'Market fit (UEX prices)' },
    { id: 'weighted', label: 'Weighted by stat bonus', crafted: true },
    { id: 'fib', label: 'Fibonacci scaling' },
    { id: 'markup', label: 'Fixed markup over production cost', cost: true },
    { id: 'geometric', label: 'Geometric (same step per band)' },
    { id: 'linear', label: 'Linear to a top price' },
    { id: 'manual', label: 'Manual (type each band price)' },
  ];

  // UEX price points per item for the Market median / Market average columns (Amr 2026-12-10), kept 10 minutes
  const MARKET_TTL = 10 * 60000, market = {};
  function marketFor(id) { const m = market[id]; return m && Date.now() - m.at < MARKET_TTL ? m : null; }
  /** Median and average UEC price of the price points that fall in each band: [{ median, mean, n }] (n 0 = no data). */
  function bandStats(table, obs) {
    return table.bands.map(function (b) {
      const ps = obs.filter(function (o) { return o.quality >= b.min && o.quality <= b.max; }).map(function (o) { return o.price; });
      return ps.length ? { median: P.median(ps), mean: P.mean(ps), n: ps.length } : { n: 0 };
    });
  }

  function step(l) { return l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep; }
  function defaults() { return S.settings.statWeights || {}; }
  /** The listing's pricing choices, l.pricing = { method, fib, markup, factor, top }, with defaults filled in. */
  function state(l, crafted) {
    // fills defaults into the same object: handlers hold on to it, so it must never be replaced (Amr 2026-12-10: the geometric factor kept resetting to 1.5)
    const p = l.pricing || (l.pricing = {});
    [['fib', 2], ['markup', 3], ['factor', 1.5], ['top', null], ['marketMode', 'shape'], ['mstep', 0.5], ['underPct', 5], ['overPct', 5]].forEach(function (d) { if (p[d[0]] === undefined) p[d[0]] = d[1]; });
    if (!p.method) p.method = crafted ? (l.valuation && l.valuation.manual ? 'manual' : 'weighted') : 'manual';
    if (p.method === 'weighted' && !crafted) p.method = 'manual';
    return p;
  }
  /** Production cost per band (at its lowest quality), or the listing's own cost per item for every band. */
  function bandCosts(l, crafted) {
    if (crafted) return l.table.bands.map(function (b) { const c = V.productionCost(l.craft, window.crafted.prices(), b.min, l.valuation); return c.total > 0 && c.complete ? c.total : null; });
    const u = Number(l.unitCost);
    return l.table.bands.map(function () { return u > 0 ? u : null; });
  }
  /** Weighted pricing just started on a listing whose method is something else (a blueprint attached after its prices
   *  were set, e.g. Match market prices on a new listing): it keeps those prices instead of re-deriving the table. */
  function keepChosen(l) {
    const p = l.pricing;
    if (l.valuation && p && p.method && p.method !== 'weighted' && !p.autoMatch) l.valuation.manual = true;
  }
  const fmtX = function (x) { return x == null ? '' : 'x' + (x < 10 ? (Math.round(x * 10) / 10) : Math.round(x)); };

  /**
   * ctx = { changed() (listing edited: save, refresh description), redraw() (whole editor), tableSelect (node: the
   * template picker, shown here when the listing has no table), advanced: [nodes for the Advanced fold], draft (true in
   * the wizard: the listing is not posted yet, so the hints say "when you post it" instead of "Replace on UEX") }.
   */
  function render(l, ctx) {
    const root = h('div', { class: 'card pricecard' });
    const postIt = ctx.draft ? 'It is posted when you post the listing.' : 'Use Replace on UEX to post it.';
    const posted = ctx.draft ? 'Nothing is posted until you post the listing.' : 'Nothing is posted until you use Replace on UEX.';
    let fit = null; // { data, res, stat } after "Fit to UEX"
    let upBase = null; // item tier (band index) the Upcharge price row is worked out for; null = the listed band
    let preview = null; // { method, edits: { band index: UEC } } while a method is being tried
    const crafted = V.isCrafted(l);
    if (crafted && V.setup(l)) { keepChosen(l); V.apply(l, defaults()); ctx.changed(); }
    const adv = h('details', {}, h('summary', { text: 'Advanced: table template, rounding, materials, bonus weights, multipliers, sales' }), ctx.advanced);
    const wait = crafted ? matprices.ensure([l.craft]) : null; // a blueprint whose materials were never priced
    if (crafted && (!window.crafted.data.prices || wait)) Promise.all([window.crafted.load(false), wait]).then(function () { if (root.isConnected) paint(); });
    paint();
    root.refresh = paint;
    return root;

    /** A new listing (wizard draft or New) starts on Match market prices (Amr 2026-12-11, mockup approved): once it has
     *  an item and a table, UEX is looked up once and every band with data is set to the market price straight away
     *  (no preview: nothing is posted yet). No data, no list price to anchor it, or a failed lookup: the method falls
     *  back to the old default (weighted for crafted, else manual). l.pricing.autoMatch is cleared on every path. */
    async function autoMatch() {
      const p0 = l.pricing;
      if (!p0 || !p0.autoMatch || !l.table || !l.id_item || (fit && fit.loading)) return;
      // crafted listings fall back to weighted pricing, the rest to manual (state() picks; weighted needs manual off)
      const fallback = function () { if (l.pricing === p0) { delete p0.autoMatch; delete p0.method; if (crafted && l.valuation) l.valuation.manual = false; } };
      fit = { loading: true }; paint();
      try {
        const data = await tables.fetchFitData(l.id_item);
        market[l.id_item] = { at: Date.now(), data: data };
        fit = data.obs.length ? { data: data } : { none: true };
        if (fit.data) refit();
      } catch (e) { fit = null; ui.logError('pricecard:autoMatch', e); }
      if (l.pricing !== p0 || !p0.autoMatch) { if (root.isConnected) paint(); return; } // the user picked something meanwhile
      const r = fit && fit.data && p0.method === 'market' ? proposal('market') : null;
      const ok = r && r.prices && (r.prices[l.table.refBand] > 0 || Number(l.price) > 0);
      if (ok) { delete p0.autoMatch; writePrices(r.prices, 'market'); }
      else { fallback(); ctx.changed(); if (root.isConnected) paint(); }
    }

    function changed() { ctx.changed(); paint(); }
    /** Keeps weighted pricing's own price in step (it re-derives l.price from uexPrice x multiplier). */
    function syncValuation(manual) {
      const v = l.valuation; if (!crafted || !v) return;
      v.uexPrice = Number(l.price) / (v.multiplier || 1);
      if (manual != null) v.manual = manual;
    }
    function setMethod(id) { const p = state(l, crafted); p.method = id; delete p.autoMatch; }
    /** Writes UEC prices (one per band, null = keep) and the list price from them. */
    function writePrices(prices, method) {
      const nb = P.setBandPrices(l.table, prices, Number(l.price), step(l));
      if (nb > 0) l.price = nb;
      if (method) setMethod(method);
      syncValuation(true); changed();
    }
    /** Writes multipliers above the listed band (Fibonacci, geometric, linear). */
    function writeMults(m, method) {
      l.table.bands.forEach(function (b, i) { if (i > l.table.refBand && !b.negotiable && m[i] > 0) { b.mult = Math.round(m[i] * 10000) / 10000; delete b.exact; } });
      setMethod(method); syncValuation(true); changed();
    }

    // ---- trying a method (Amr 2026-12-10, mockup approved): picking a method or changing its setting opens a preview
    // (Now / New / Change per band) and changes nothing until "Apply new prices".
    function tryMethod(id) {
      if (l.pricing) delete l.pricing.autoMatch; // a choice of the user's ends the new-listing auto match
      if (id === 'manual') { preview = null; setMethod('manual'); syncValuation(true); changed(); return; }
      preview = { method: id, edits: {} };
      if (id === 'market' && !(fit && fit.res)) fetchFit(); else paint();
    }
    /** What a method would set: { prices: UEC per band (null = unchanged) } or { note } when it cannot run yet. */
    function proposal(id) {
      const p = state(l, crafted), t = l.table, base = Number(l.price), st = step(l);
      const fromMults = function (m) { return t.bands.map(function (b, i) { return i > t.refBand && !b.negotiable && m[i] > 0 ? P.roundTo(base * m[i], st) : null; }); };
      if (!(base > 0) && id !== 'markup') return { note: 'Set the list price first.' };
      if (id === 'fib') return { prices: fromMults(P.fibonacciMultipliers(t, p.fib)) };
      if (id === 'geometric') {
        const f = Number(p.factor) > 0 ? Number(p.factor) : 1.5, m = t.bands.map(function () { return null; });
        let k = 0; t.bands.forEach(function (b, i) { if (i > t.refBand && !b.negotiable) m[i] = Math.pow(f, ++k); });
        return { prices: fromMults(m) };
      }
      if (id === 'linear') {
        const idx = t.bands.map(function (b, i) { return i; }).filter(function (i) { return i > t.refBand && !t.bands[i].negotiable; });
        if (!idx.length || !(p.top > base)) return { note: 'Type a top band price above the list price.' };
        const per = (p.top - base) / idx.length, m = t.bands.map(function () { return null; });
        idx.forEach(function (i, k) { m[i] = (base + (k + 1) * per) / base; });
        return { prices: fromMults(m) };
      }
      if (id === 'markup') {
        const prices = P.markupPrices(t, bandCosts(l, crafted), Number(p.markup), st);
        return prices.some(function (x) { return x > 0; }) ? { prices: prices } : { note: 'No production cost for this listing yet: set the materials under Advanced, or your cost per item.' };
      }
      if (id === 'market') {
        if (fit && fit.loading) return { note: 'Looking up UEX prices…' };
        if (fit && fit.none) return { note: 'UEX has no prices with a stated quality for this item.' };
        if (p.marketMode === 'match' || p.marketMode === 'under' || p.marketMode === 'over') {
          // Match market prices, or undercut / price above them by a percentage (Amr 2026-12-10): each band with data,
          // the listed band included. Undercut rounds down (never under cost), above rounds up, so both stay on their side.
          if (!(fit && fit.data)) return { note: 'Click Fit to UEX.' };
          const stat = tables.fitStat(), bs = bandStats(t, fit.data.obs), cs = bandCosts(l, crafted);
          const f = p.marketMode === 'under' ? 1 - (Number(p.underPct) || 0) / 100 : p.marketMode === 'over' ? 1 + (Number(p.overPct) || 0) / 100 : 1;
          const unit = st > 0 ? st : 1;
          const prices = t.bands.map(function (b, i) {
            const x = bs[i]; if (b.negotiable || !x.n) return null;
            const v = (stat === 'mean' ? x.mean : stat === 'mid' ? (x.mean + x.median) / 2 : x.median) * f;
            if (!(v > 0)) return null;
            let r = p.marketMode === 'under' ? Math.floor(v / unit + 1e-9) * unit : p.marketMode === 'over' ? Math.ceil(v / unit - 1e-9) * unit : P.roundTo(v, st);
            if (p.marketMode === 'under' && cs[i] > 0 && r < cs[i]) r = Math.ceil(cs[i] / unit) * unit;
            return Math.max(r, unit);
          });
          return prices.some(function (x) { return x > 0; }) ? { prices: prices } : { note: 'UEX has no prices with a stated quality for these bands.' };
        }
        const fp = fitted(); return fp ? { prices: fp } : { note: 'Click Fit to UEX.' };
      }
      if (id === 'weighted') {
        // run weighted pricing on a copy, then match its bands to this table's by range
        const c = JSON.parse(JSON.stringify(l)); c.valuation.manual = false; V.apply(c, defaults());
        const cp = P.bandPrices(c.table, Number(c.price), st);
        return { prices: t.bands.map(function (b) { const j = c.table.bands.findIndex(function (x) { return x.min === b.min && x.max === b.max; }); return j >= 0 ? cp[j] : null; }) };
      }
      return { note: '' };
    }
    function applyPreview(newP, cur) {
      const id = preview.method, edited = Object.keys(preview.edits).length > 0, t = l.table;
      const refChanged = newP[t.refBand] !== cur[t.refBand];
      const ps = t.bands.map(function (b, i) { return !b.negotiable && newP[i] > 0 && (refChanged || newP[i] !== cur[i]) ? newP[i] : null; });
      preview = null;
      if (id === 'weighted' && !edited) { setMethod('weighted'); l.valuation.manual = false; V.apply(l, defaults()); changed(); }
      else writePrices(ps, edited ? 'manual' : id);
      ui.toast('New band prices applied. ' + postIt.replace(' it.', ' them.').replace('It is', 'They are'), 'ok');
    }
    async function fetchFit() {
      if (!l.id_item) { paint(); return ui.toast('Pick the UEX item first (Item section).', 'err'); }
      fit = { loading: true }; paint();
      const data = await tables.fetchFitData(l.id_item);
      market[l.id_item] = { at: Date.now(), data: data };
      fit = data.obs.length ? { data: data } : { none: true };
      if (fit.data) refit();
      if (preview) preview.edits = {};
      if (root.isConnected) paint();
    }
    /** Removes band i completely (Amr 2026-12-10). Every other band keeps its price; removing the listed band lists the
     *  next band up (the one below if it was the top band) at its current price. */
    function removeBand(i) {
      const t = l.table, b = t.bands[i];
      if (t.bands.length <= 1) return ui.toast('A table needs at least one band.', 'err');
      const moved = i === t.refBand;
      if (moved) { const nb = P.relist(t, i + 1 < t.bands.length ? i + 1 : i - 1, Number(l.price), step(l)); if (nb > 0) l.price = nb; }
      t.bands.splice(i, 1); if (t.refBand > i) t.refBand--;
      const v = l.valuation;
      if (crafted && v && v.baseTable) {
        // weighted pricing rebuilds the table from its base table, so the band goes there too
        const bt = v.baseTable, j = bt.bands.findIndex(function (x) { return x.min === b.min && x.max === b.max; });
        if (j >= 0 && j !== bt.refBand && bt.bands.length > 1) { bt.bands.splice(j, 1); if (bt.refBand > j) bt.refBand--; }
        else if (j >= 0 && state(l, crafted).method === 'weighted') setMethod('manual');
      }
      if (fit && fit.res) fit.res.splice(i, 1);
      if (preview) preview.edits = {};
      if (crafted && state(l, crafted).method === 'weighted') { V.apply(l, defaults()); syncValuation(); }
      else syncValuation(true);
      if (moved) ui.toast('Now listed at ' + P.bandLabel(t.bands[t.refBand]) + ' for ' + ui.fmt(l.price) + ' UEC.', 'ok');
      changed();
    }
    function refit() { if (fit && fit.data) { fit.stat = tables.fitStat(); fit.res = tables.fitBands(l.table, fit.data, fit.stat); } }
    function fitted() {
      if (!fit || !fit.res) return null;
      const base = Number(l.price);
      return l.table.bands.map(function (b, i) {
        const r = fit.res[i];
        if (b.negotiable || !(base > 0) || i === l.table.refBand || !r || r.mult == null) return null;
        return P.roundTo(base * r.mult, step(l));
      });
    }

    /** Secondary upcharge (Amr 2026-12-25, mockup approved): % per secondary tier (your defaults unless changed here)
     *  and what it comes to in aUEC at one of the listing's tiers. null for items without secondary bonuses. */
    function upchargeRows(prices) {
      const CR = UEX.crafting, t = l.table;
      if (!crafted || !CR.secondaryStats(l.craft).length) return null;
      const pcts = CR.upcharges(l.upcharge);
      const priced = t.bands.map(function (b, i) { return i; }).filter(function (i) { return prices[i] > 0; });
      if (upBase == null || priced.indexOf(upBase) < 0) upBase = null;
      const at = upBase == null ? t.refBand : upBase, price = Number(prices[at]) || 0;
      const sel = h('select', { title: 'Item tier for the upcharge price' }, priced.map(function (i) { return h('option', { value: i, text: P.bandLabel(t.bands[i]) + ': ' + ui.fmt(prices[i]), selected: i === at }); }));
      sel.addEventListener('change', function () { upBase = Number(sel.value); paint(); });
      const pctCell = function (p, i) {
        if (!i) return h('td', { class: 'num', text: 'free' });
        const inp = h('input', { type: 'number', min: 0, step: 1, class: 'num pct', value: p, title: 'Upcharge for ' + CR.TIER_NAMES[i] + ' secondary bonuses, % of the item price' });
        inp.addEventListener('change', function () {
          const n = Number(inp.value); if (inp.value === '' || !(n >= 0)) { inp.value = p; return; }
          const own = pcts.slice(); own[i] = n; l.upcharge = own; changed();
        });
        return h('td', { class: 'num' }, inp);
      };
      return h('div', { class: 'upcharge' },
        h('div', { class: 'row' }, h('b', { text: 'Secondary upcharge' }), h('span', { class: 'small muted', text: CR.secondaryStats(l.craft).join(', ') + ': % of the price at the tier ordered. ' + (l.upcharge ? 'Set for this listing.' : 'From your defaults in Settings; change it here for this listing only.') }),
          l.upcharge ? h('button', { class: 'b sm', text: 'Use my defaults', onclick: function () { delete l.upcharge; changed(); } }) : null),
        h('div', { class: 'scrollx' }, h('table', { class: 't' },
          h('thead', {}, h('tr', {}, h('th', { text: 'Secondary tier' }), CR.TIER_NAMES.map(function (n) { return h('th', { class: 'num', text: n }); }))),
          h('tbody', {}, h('tr', {}, h('td', { text: 'Upcharge %' }), pcts.map(pctCell)),
            h('tr', {}, h('td', {}, 'Upcharge price (aUEC), item at ', sel), pcts.map(function (p, i) { return h('td', { class: 'num', text: !i ? 'free' : price > 0 ? '+' + ui.fmt(Math.round(price * p / 100)) : '–' }); }))))));
    }

    function paint() {
      root.textContent = '';
      if (!l.table) {
        root.appendChild(h('div', { class: 'small muted', text: 'Pick a pricing table to price this listing by quality band.' }));
        root.appendChild(ui.field('Pricing table', ctx.tableSelect));
        root.appendChild(adv);
        return;
      }
      const p = state(l, crafted);
      // weighted pricing keeps its description rule current; only the weighted method may move the list price
      if (crafted) { const keep = l.price; V.apply(l, defaults()); if (p.method !== 'weighted') l.price = keep; }
      const t = l.table, base = Number(l.price), ref = t.bands[t.refBand];
      const shown = P.bandPrices(t, base, step(l));
      /** A new list price. In Manual (or when typed into the table) every other band keeps its price (Amr 2026-12-10:
       *  "changing the 500-599 band should not change any other prices"); with a method, the bands follow it. */
      function setListPrice(n, typed) {
        if (typed || p.method === 'manual' || p.method === 'markup') {
          const ps = t.bands.map(function (b, i) { return b.negotiable ? null : i === t.refBand ? n : shown[i] > 0 ? shown[i] : null; });
          return writePrices(ps, 'manual');
        }
        l.price = n; syncValuation(); changed();
      }
      const costs = bandCosts(l, crafted), hasCost = costs.some(function (c) { return c > 0; });

      // list price
      const priceIn = h('input', { type: 'number', min: 0, class: 'num', value: base > 0 ? base : '' });
      priceIn.addEventListener('change', function () {
        const n = Number(priceIn.value); if (!(n > 0)) { priceIn.value = base || ''; return; }
        setListPrice(n);
      });
      root.appendChild(h('div', { class: 'row' },
        h('b', { text: 'List price for ' + P.bandLabel(ref) }), priceIn, h('span', { text: 'UEC' }),
        h('button', { class: 'b sm', text: 'Suggest from UEX…', title: 'Looks up the latest UEX listings and averages for ' + P.bandLabel(ref) + ' and suggests a list price', onclick: function () {
          market.recalcDialog(l, function (price) { l.price = price; syncValuation(); changed(); ui.toast('List price set to ' + ui.fmt(price) + ' UEC. ' + postIt, 'ok'); }, l.price);
        } })));

      // method + its options
      const avail = METHODS.filter(function (m) { return (!m.crafted || crafted) && (!m.cost || hasCost || crafted); });
      const sel = h('select', {}, avail.map(function (m) { return h('option', { value: m.id, text: m.label, selected: m.id === p.method }); }));
      const sm = preview ? preview.method : p.method;
      sel.value = sm;
      sel.addEventListener('change', function () { tryMethod(sel.value); });
      const opts = h('div', { class: 'row' });
      if (sm === 'market') {
        const mm = h('select', {}, [['shape', 'Market shape, keep my list price'], ['match', 'Match market prices'], ['under', 'Undercut market'], ['over', 'Above market']].map(function (o) { return h('option', { value: o[0], text: o[1], selected: p.marketMode === o[0] }); }));
        mm.addEventListener('change', function () { p.marketMode = mm.value; tryMethod('market'); });
        opts.appendChild(mm);
        if (p.marketMode === 'under' || p.marketMode === 'over') {
          const key = p.marketMode === 'under' ? 'underPct' : 'overPct';
          const pi = h('input', { type: 'number', min: 0, max: 90, step: 1, class: 'num pct', value: p[key] });
          pi.addEventListener('change', function () { const n = Number(pi.value); if (n >= 0 && n < 100) { p[key] = n; tryMethod('market'); } });
          opts.appendChild(h('span', { text: p.marketMode === 'under' ? 'by' : 'by' })); opts.appendChild(pi); opts.appendChild(h('span', { text: '%' }));
        }
        opts.appendChild(h('span', { class: 'small muted', text: {
          match: 'Each band with UEX data is set to the market price, the listed band included.',
          under: 'Each band with UEX data is set this much below the market price, the listed band included. Rounded down, never under cost.',
          over: 'Each band with UEX data is set this much above the market price, the listed band included. Rounded up.',
        }[p.marketMode] || 'Your list price stays; each band above it takes the step up the market shows.' }));
        opts.appendChild(h('span', { text: 'using' }));
        opts.appendChild(tables.fitStatSelect(function () { refit(); tryMethod('market'); }));
        opts.appendChild(h('button', { class: 'b sm', text: fit && fit.data ? 'Look up UEX again' : 'Fit to UEX', disabled: !!(fit && fit.loading), onclick: function () { preview = { method: 'market', edits: {} }; fetchFit(); } }));
      } else if (sm === 'fib') {
        const fs = h('select', {}, P.FIB_STARTS.map(function (s) {
          const m = P.fibonacciMultipliers({ refBand: 0, bands: [0, 1, 2, 3].map(function () { return { mult: 1 }; }) }, s).slice(1).map(function (x) { return 'x' + Math.round(x * 100) / 100; }).join(', ');
          return h('option', { value: s, text: 'Start at ' + s + ' (' + m + ' …)', selected: s === Number(p.fib) });
        }));
        fs.addEventListener('change', function () { p.fib = Number(fs.value); tryMethod('fib'); });
        opts.appendChild(h('span', { text: 'Each band above the listed one is the next Fibonacci number:' })); opts.appendChild(fs);
      } else if (sm === 'markup') {
        const mi = h('input', { type: 'number', min: 0.1, step: 0.1, class: 'num', value: p.markup });
        mi.addEventListener('change', function () { if (Number(mi.value) > 0) { p.markup = Number(mi.value); tryMethod('markup'); } });
        opts.appendChild(h('span', { text: 'Price = production cost ×' })); opts.appendChild(mi);
        opts.appendChild(h('span', { class: 'small muted', text: crafted ? 'Cost of each band at its lowest quality, from the blueprint materials.' : 'Your cost per item, the same for every band.' }));
      } else if (sm === 'geometric') {
        const gi = h('input', { type: 'number', min: 1, step: 0.05, class: 'num', value: p.factor });
        gi.addEventListener('change', function () { if (Number(gi.value) > 0) { p.factor = Number(gi.value); tryMethod('geometric'); } });
        opts.appendChild(h('span', { text: 'Each band costs ×' })); opts.appendChild(gi); opts.appendChild(h('span', { text: 'the one below' }));
      } else if (sm === 'linear') {
        const ti = h('input', { type: 'number', min: 0, class: 'num', value: p.top || '', placeholder: 'UEC' });
        ti.addEventListener('change', function () { p.top = Number(ti.value) || null; tryMethod('linear'); });
        opts.appendChild(h('span', { text: 'Top band price' })); opts.appendChild(ti);
        opts.appendChild(h('span', { class: 'small muted', text: 'Bands in between go up in equal steps.' }));
      } else if (sm === 'weighted') {
        opts.appendChild(h('span', { class: 'small muted', text: 'Bands above the listed one follow the blueprint\'s stat bonuses (weights and materials under Advanced).' }));
      } else if (sm === 'manual') {
        opts.appendChild(h('span', { class: 'small muted', text: 'Type a price in any band below.' }));
      }
      root.appendChild(h('div', { class: 'row' }, h('b', { text: preview ? 'Trying pricing method' : 'Pricing method' }), sel,
        preview ? null : h('span', { class: 'small muted', text: 'Pick a method to preview its prices next to your current ones.' })));
      root.appendChild(opts);

      // the band table
      // market median / average per band from the item's UEX price points (fetched once in the background)
      const md = l.id_item ? marketFor(l.id_item) : null;
      if (l.id_item && !md && !(market[l.id_item] && market[l.id_item].loading)) {
        market[l.id_item] = { loading: true, at: 0 };
        tables.fetchFitData(l.id_item).then(function (data) { market[l.id_item] = { at: Date.now(), data: data }; if (root.isConnected) paint(); },
          function () { delete market[l.id_item]; });
      }
      const ms = md && md.data ? bandStats(t, md.data.obs) : null, hasMs = ms && ms.some(function (x) { return x.n; });
      const msCell = function (i, k) {
        if (!hasMs) return null;
        const x = ms[i];
        return h('td', { class: 'num', text: x.n ? ui.fmt(Math.round(x[k])) : '', title: x.n ? x.n + ' UEX price point(s): other sellers\' listings with a stated quality and UEX tier averages' : 'No UEX data for this band' });
      };
      const floor = window.crafted ? window.crafted.floor() : 1.5;
      /** How far a price sits from the band's market median (Amr 2026-12-10): % and UEC, green above, red below. */
      const vsMedian = function (i, price) {
        if (!hasMs) return null;
        const m = ms[i] && ms[i].n ? ms[i].median : null;
        if (!(m > 0) || !(price > 0)) return h('td', { class: 'num muted', text: '–' });
        const d = price - Math.round(m), pct = Math.round(d / m * 100);
        if (d === 0 || pct === 0 && Math.abs(d) < m * 0.005) return h('td', { class: 'num muted', text: 'at median' });
        return h('td', { class: 'num ' + (d > 0 ? 'up' : 'down'), title: ui.fmt(price) + ' vs market median ' + ui.fmt(Math.round(m)),
          text: (d > 0 ? '+' : '−') + Math.abs(pct) + '% (' + (d > 0 ? '+' : '−') + ui.fmt(Math.abs(d)) + ')' });
      };
      /** ▲/▼ on a band's markup (Amr 2026-12-10): price = cost × (markup ± step), never under cost. In the preview it
       *  changes the New price; otherwise it applies at once as Manual, and only that band changes. */
      const nudge = function (i, dir) {
        const cost = costs[i], st = step(l), price = preview && newP ? newP[i] : shown[i];
        if (!(cost > 0) || !(price > 0)) return;
        const mk = Math.max(1, price / cost + dir * (Number(p.mstep) || 0.5));
        let np = P.roundTo(cost * mk, st); if (np < cost) np = st > 0 ? Math.ceil(cost / st) * st : Math.ceil(cost);
        if (np === price) np = dir > 0 ? price + (st > 0 ? st : 1) : price;
        setBand(i, np, price);
      };
      /** Sets one band's price (preview: its New price; else at once, as Manual). */
      const setBand = function (i, np, price) {
        if (!(np > 0) || np === price) { paint(); return; }
        if (preview) { preview.edits[i] = np; paint(); return; }
        if (i === t.refBand) return setListPrice(np, true);
        const ps = t.bands.map(function () { return null; }); ps[i] = np; writePrices(ps, 'manual');
      };
      /** A markup typed in (Amr 2026-12-10): price = cost × markup, rounded to the price step, never under cost. */
      const typedMarkup = function (i, v) {
        const cost = costs[i], st = step(l), price = preview && newP ? newP[i] : shown[i];
        if (!(cost > 0) || !(v > 0)) { paint(); return; }
        let np = P.roundTo(cost * Math.max(1, v), st); if (np < cost) np = st > 0 ? Math.ceil(cost / st) * st : Math.ceil(cost);
        setBand(i, np, price);
      };
      const mkInput = function (i, markup) {
        if (markup == null) return h('span', { text: '' });
        const inp = h('input', { type: 'number', min: 1, step: 0.1, class: 'num mk', value: Math.round(markup * 100) / 100, title: 'Type a markup: this band\'s price becomes cost × markup' });
        inp.addEventListener('change', function () { typedMarkup(i, Number(inp.value)); });
        return h('span', { text: 'x' }, inp);
      };
      const costCells = function (cost, price, i) {
        if (!hasCost) return [];
        const markup = price > 0 && cost > 0 ? price / cost : null, low = markup != null && markup < floor;
        const arrows = markup == null ? null : h('span', { class: 'mkarrows' },
          h('button', { class: 'b sm', text: '▲', title: 'Raise the markup by ' + p.mstep + '×', onclick: function () { nudge(i, 1); } }),
          h('button', { class: 'b sm', text: '▼', title: 'Lower the markup by ' + p.mstep + '× (never under cost)', onclick: function () { nudge(i, -1); } }));
        return [h('td', { class: 'num', text: cost > 0 ? ui.fmt(Math.round(cost)) : '–' }), h('td', { class: 'num' }, low ? h('span', { text: '⚠ ' }) : null, mkInput(i, markup), arrows)];
      };
      const isLow = function (cost, price) { return price > 0 && cost > 0 && price / cost < floor; };
      const removeCell = function (b, i) { return h('td', {}, h('button', { class: 'b sm danger', text: '×', title: 'Remove ' + P.bandLabel(b) + ' from the table', onclick: function () { removeBand(i); } })); };
      const label = function (b, i) { return h('td', { text: P.bandLabel(b) + (i === t.refBand ? ' (listed)' : '') }); };
      let rows, head, newP = null;
      const prop = preview ? proposal(preview.method) : null;

      if (preview) {
        // Now | New | Change: nothing has changed until Apply
        newP = t.bands.map(function (b, i) {
          if (b.negotiable) return null;
          if (preview.edits[i] > 0) return preview.edits[i];
          return prop.prices && prop.prices[i] > 0 ? prop.prices[i] : shown[i];
        });
        root.appendChild(h('div', { class: 'previewnote' }, h('b', { text: 'Preview only. ' }),
          h('span', { text: 'Nothing has changed yet. Now is what your listing has; New is what ' + METHODS.find(function (m) { return m.id === preview.method; }).label + ' would set. Edit any New price, then Apply or Discard.' }),
          prop.note ? h('div', { class: 'small', text: prop.note }) : null));
        head = ['Band', 'Now'].concat(hasMs ? ['Now vs median'] : [], ['New'], hasMs ? ['New vs median'] : [], ['Change'], hasMs ? ['Market median', 'Market average'] : [], hasCost ? ['Cost', 'New markup'] : [], ['']);
        rows = t.bands.map(function (b, i) {
          const now = shown[i], nw = newP[i];
          let newCell, change;
          if (b.negotiable) { newCell = h('span', { class: 'muted', text: 'negotiable' }); change = h('td', {}); }
          else {
            newCell = h('input', { type: 'number', min: 0, class: 'num' + (nw !== now ? ' newprice' : ''), value: nw > 0 ? nw : '' });
            newCell.addEventListener('change', function () {
              const n = Number(newCell.value);
              if (n > 0) preview.edits[i] = n; else delete preview.edits[i];
              paint();
            });
            const d = nw > 0 && now > 0 ? nw - now : null;
            change = h('td', { class: 'num ' + (d > 0 ? 'up' : d < 0 ? 'down' : 'muted'),
              text: d == null ? '' : d === 0 ? 'same' : (d > 0 ? '▲ +' : '▼ −') + ui.fmt(Math.abs(d)) + ' (' + (d > 0 ? '+' : '−') + Math.round(Math.abs(d) / now * 100) + '%)' });
          }
          return h('tr', { class: i === t.refBand ? 'ref' : isLow(costs[i], nw) ? 'warnrow' : '' },
            label(b, i), h('td', { class: 'num', text: b.negotiable ? 'negotiable' : now > 0 ? ui.fmt(now) : '–' }), vsMedian(i, b.negotiable ? null : now),
            h('td', { class: 'num' }, newCell), vsMedian(i, b.negotiable ? null : nw), change,
            msCell(i, 'median'), msCell(i, 'mean'), ...costCells(costs[i], nw, i), removeCell(b, i));
        });
      } else {
        head = ['Band', 'Price (UEC)', '×'].concat(hasMs ? ['vs median', 'Market median', 'Market average'] : [], hasCost ? ['Cost', 'Markup'] : [], ['']);
        rows = t.bands.map(function (b, i) {
          const isRef = i === t.refBand, price = shown[i];
          let cell;
          if (b.negotiable) cell = h('span', { class: 'muted', text: 'negotiable' });
          else {
            cell = h('input', { type: 'number', min: 0, class: 'num', value: price > 0 ? price : '', disabled: !(base > 0) && !isRef,
              title: isRef ? 'The list price' : 'Type a price for this band (switches the method to Manual)' });
            cell.addEventListener('change', function () {
              const n = Number(cell.value); if (!(n > 0)) { cell.value = price || ''; return; }
              if (isRef) { setListPrice(n, true); return; }
              const ps = t.bands.map(function () { return null; }); ps[i] = n; writePrices(ps, 'manual');
            });
          }
          return h('tr', { class: isRef ? 'ref' : isLow(costs[i], price) ? 'warnrow' : '' },
            label(b, i), h('td', { class: 'num' }, cell), h('td', { class: 'num small muted', text: b.negotiable ? '' : fmtX(b.mult) }),
            vsMedian(i, b.negotiable ? null : price), msCell(i, 'median'), msCell(i, 'mean'), ...costCells(costs[i], price, i), removeCell(b, i));
        });
      }
      if (hasCost) {
        const ms2 = h('select', {}, [0.1, 0.25, 0.5, 1].map(function (v) { return h('option', { value: v, text: v + '×', selected: Number(p.mstep) === v }); }));
        ms2.addEventListener('change', function () { p.mstep = Number(ms2.value); ctx.changed(); paint(); });
        root.appendChild(h('div', { class: 'row' }, h('span', { class: 'small', text: 'Markup arrows step' }), ms2, h('span', { class: 'small muted', text: '▲/▼ next to a band\'s markup sets its price to cost × (markup ± step).' })));
      }
      root.appendChild(h('div', { class: 'scrollx' }, h('table', { class: 't' },
        h('thead', {}, h('tr', {}, head.map(function (x, i) { return h('th', { text: x, class: i ? 'num' : '' }); }))),
        h('tbody', {}, rows))));

      const cmp = newP || shown;
      if (hasCost && costs.some(function (c, i) { return isLow(c, cmp[i]); })) {
        root.appendChild(h('div', { class: 'small', text: '⚠ marks a band priced under ' + floor + '× its production cost.' }));
      }
      if (preview) {
        let up = 0, down = 0, same = 0;
        t.bands.forEach(function (b, i) { if (b.negotiable || !(newP[i] > 0)) return; if (newP[i] > shown[i]) up++; else if (newP[i] < shown[i]) down++; else same++; });
        root.appendChild(h('div', { class: 'row' },
          h('button', { class: 'b primary', text: 'Apply new prices', disabled: !(up + down), onclick: function () { applyPreview(newP, shown); } }),
          h('button', { class: 'b', text: 'Discard', onclick: function () { preview = null; paint(); } }),
          h('span', { class: 'small muted', text: up + ' band(s) go up, ' + down + ' go down, ' + same + ' stay the same. ' + posted })));
      } else {
        root.appendChild(h('div', { class: 'small muted', text: 'Typing a band price applies it at once (method: Manual). ' + posted }));
      }
      const upEl = upchargeRows(cmp); if (upEl) root.appendChild(upEl);
      root.appendChild(adv);
      if (l.pricing && l.pricing.autoMatch) autoMatch();
    }
  }

  window.pricecard = { render: render, METHODS: METHODS, keepChosen: keepChosen };
})();
