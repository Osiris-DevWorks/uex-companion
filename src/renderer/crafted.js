/* Weighted pricing for crafted listings (the default whenever a listing has a blueprint): production cost, the UEX
 * list price with the user's multiplier and markup, sales at the current price, bonus weights and the band table.
 * Maths in core/valuation.js and core/sales.js; this is the listing editor's Pricing section around it, plus the
 * shared UEX data (mineral prices, the user's negotiations) that Reprice reads too. */
(function () {
  'use strict';
  const h = ui.h, V = UEX.valuation, SA = UEX.sales, P = UEX.pricing;

  // ---------------------------------------------------------------- shared UEX data
  // Mineral prices (public, cached an hour in main), what players ask for each material (matprices.js) and the user's
  // negotiations, loaded once per session.
  const D = { prices: null, deals: null, errors: [], loading: null };
  function load(fresh) {
    if (D.loading && !fresh) return D.loading;
    D.errors = [];
    D.loading = Promise.all([
      bridge.commodityPrices({ fresh: !!fresh }).then(function (r) { if (r.ok) D.prices = r.data.prices; else D.errors.push('Mineral prices: ' + r.error); }),
      bridge.negotiations({}).then(function (r) {
        if (r.ok) D.deals = r.data.map(SA.normalize).filter(Boolean); else D.errors.push('Your UEX deals: ' + r.error);
      }),
      matprices.load([].concat.apply([], S.listings.map(function (l) { return matprices.materialsOf(l.craft); })), fresh ? 600000 : null)
        .then(function (errs) { D.errors = D.errors.concat(errs); }),
    ]).then(function () { return D; });
    return D.loading;
  }
  function prices() { return { uex: D.prices || {}, own: S.settings.mineralPrices || {}, player: matprices.price }; }
  function floor() { return Number(S.settings.costFloor) > 0 ? Number(S.settings.costFloor) : V.DEFAULT_COST_FLOOR; }
  function step(l) { return l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep; }
  function defaults() { return S.settings.statWeights || {}; }

  /** Everything Reprice and the editor show for a crafted listing at a UEX price: { cost, markup, sales, suggestion,
   *  belowFloor (band labels) }. uexPrice defaults to the listing's own; multiplier to its own. */
  function summary(l, uexPrice, multiplier) {
    const v = l.valuation || {};
    const mult = multiplier > 0 ? multiplier : v.multiplier > 0 ? v.multiplier : 1;
    const uex = uexPrice > 0 ? uexPrice : v.uexPrice > 0 ? v.uexPrice : Number(l.price) || 0;
    const out = { uex: uex, mult: mult, price: V.listPrice(uex, mult), cost: null, markup: null, belowFloor: [], sales: null, suggestion: null };
    if (V.isCrafted(l)) {
      const t = l.table, ref = t.bands[t.refBand];
      const c = V.productionCost(l.craft, prices(), ref.min, v);
      out.cost = c.total > 0 ? c.total : null; out.costComplete = c.complete;
      out.markup = out.cost && c.complete ? out.price / out.cost : null;
      out.belowFloor = V.bandCosts(t, l.craft, prices(), v, out.price, step(l), floor()).filter(function (r) { return r.belowFloor; }).map(function (r) { return r.label; });
    }
    if (D.deals) {
      out.sales = SA.stats(SA.forListing(l, D.deals), SA.priceSince(l), Date.now(), l.table);
      out.suggestion = SA.suggest(out.sales, mult, S.settings.salesRule);
    }
    return out;
  }

  const fmtX = function (x) { return x == null ? '–' : 'x' + (x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString('en-US')); };
  const fmtPct = function (v) { return (v > 0 ? '+' : '') + (Math.round(v * 10) / 10) + '%'; };
  function stat(k, v, s, cls) { return h('div', { class: 'stat ' + (cls || '') }, h('span', { class: 'k', text: k }), h('span', { class: 'v', text: v }), s ? h('span', { class: 's', text: s }) : null); }

  /**
   * The Pricing section for a crafted listing. ctx = { changed(), redraw(), editor (the table editor node), startAt600
   * (node or null) }. Starts weighted pricing on the listing if it has none (setup + apply).
   */
  function section(l, ctx) {
    const root = h('div', { class: 'crafted' });
    if (V.setup(l)) { V.apply(l, defaults()); ctx.changed(); }
    const v = l.valuation;
    const status = h('div', { class: 'small muted' });
    const body = h('div', { class: 'crafted-body' });
    root.appendChild(h('div', { class: 'row' },
      h('span', { class: 'badge ok', text: 'Weighted pricing · blueprint ' + l.craft.name }), status, h('div', { class: 'spacer' }),
      h('button', { class: 'b sm', text: 'Refresh UEX data', title: 'Reloads material prices and your UEX deals', onclick: function () { status.textContent = 'Loading…'; load(true).then(paint); } })));
    root.appendChild(body);
    // old blueprint copies (attached before v1.5.0 without materials, or before v1.9.1 without the Power Pips steps):
    // fetch the same blueprint again, once
    if (UEX.crafting.stale(l.craft) && l.craft.id != null && !section.refreshing) {
      section.refreshing = true;
      bridge.craftBlueprint({ id: l.craft.id }).then(function (r) {
        section.refreshing = false;
        if (r.ok && r.data && r.data.slots && r.data.slots.length && !UEX.crafting.stale(r.data)) { l.craft = r.data; V.apply(l, defaults()); ctx.changed(); ctx.redraw(); }
      });
    }
    paint();
    const wait = matprices.ensure([l.craft]);
    if ((!D.prices && !D.deals) || wait) { status.textContent = 'Loading mineral prices and your UEX deals…'; Promise.all([load(false), wait]).then(paint); }
    return root;

    function update() { V.apply(l, defaults()); ctx.changed(); paint(); }

    function paint() {
      status.textContent = D.errors.length ? D.errors.join(' · ') : '';
      body.textContent = '';
      const model = V.apply(l, defaults());
      const t = l.table, ref = t.bands[t.refBand], refLabel = P.bandLabel(ref);
      const sum = summary(l);
      body.appendChild(costCard(ref, refLabel));
      body.appendChild(priceCard(sum, refLabel));
      body.appendChild(weightsCard(model));
      // inside the Pricing card's Advanced fold (renderer/pricecard.js) the band table is the card's own
      if (ctx.advanced) body.appendChild(h('div', { class: 'card' }, h('h3', { text: 'Quote a buyer' }), calculator(model)));
      else body.appendChild(bandsCard(model, sum));
    }

    // 1. production cost
    function costCard(ref, refLabel) {
      const c = V.productionCost(l.craft, prices(), ref.min, v);
      const own = S.settings.mineralPrices || {};
      const rows = c.slots.map(function (s) {
        const key = V.mineralName(s.material) || s.material;
        // a player price is already for this quality, unlike a price you type (divided by the odds), so it is the placeholder
        const inp = h('input', { type: 'number', min: 0, class: 'num', value: s.price != null && s.source !== 'player' ? s.price : '', placeholder: s.source === 'player' ? ui.fmt(Math.round(s.price)) : s.unit === 'scu' ? 'UEC / SCU' : 'UEC each' });
        inp.addEventListener('change', function () {
          const n = Number(inp.value);
          S.settings.mineralPrices = Object.assign({}, own);
          if (inp.value === '' || !(n > 0)) delete S.settings.mineralPrices[key]; else S.settings.mineralPrices[key] = n;
          bridge.saveSettings({ settings: { mineralPrices: S.settings.mineralPrices } });
          update();
        });
        const badge = s.source === 'own' ? h('span', { class: 'badge you', text: 'yours' }) : s.source === 'player' ? h('span', { class: 'badge ok', text: (s.est ? '~' : '') + 'players', title: 'Average player price on UEX at Q' + s.q + '+: ' + s.note })
          : s.source === 'uex' ? h('span', { class: 'badge ok', text: 'UEX', title: 'UEX commodity price per SCU' + (s.note ? ' (' + s.note + ')' : '') })
          : s.source === 'pending' ? h('span', { class: 'badge', text: 'loading…' })
          : h('span', { class: 'badge warn', text: s.unit === 'scu' ? 'no price' : 'enter price' });
        const reset = s.source === 'own' ? h('button', { class: 'b sm', text: '×', title: 'Use the UEX price again', onclick: function () {
          S.settings.mineralPrices = Object.assign({}, own); delete S.settings.mineralPrices[key];
          bridge.saveSettings({ settings: { mineralPrices: S.settings.mineralPrices } }); update();
        } }) : null;
        return h('tr', {}, h('td', { text: s.name }), h('td', {}, materialSelect(s.material, function (m) { v.materials = Object.assign({}, v.materials); v.materials[s.name] = m; update(); const w = matprices.ensure([{ slots: [{ material: m }] }]); if (w) w.then(update); })),
          h('td', { class: 'num', text: s.quantity ? (s.unit === 'scu' ? s.quantity + ' SCU' : s.quantity + ' units') : '?' }),
          h('td', { class: 'num' }, h('div', { class: 'row nowrap' }, inp, badge, reset)),
          h('td', { class: 'num', text: s.cost != null ? ui.fmt(Math.round(s.cost)) : '–' }));
      });
      return h('div', { class: 'card' }, h('h3', { text: ctx.advanced ? 'Production cost' : '1 · Production cost' }),
        h('div', { class: 'scrollx' }, h('table', { class: 't' },
          h('thead', {}, h('tr', {}, ['Slot', 'Material', 'Amount', 'Price', 'Cost at ' + refLabel].map(function (x, i) { return h('th', { text: x, class: i >= 2 ? 'num' : '' }); }))),
          h('tbody', {}, rows, h('tr', {}, h('td', { colspan: 4, class: 'num muted', text: 'Production cost at ' + refLabel + (c.complete ? '' : ' (missing prices left out)') }),
            h('td', { class: 'num' }, h('b', { text: c.total > 0 ? ui.fmt(Math.round(c.total)) : '–' })))))),
        h('div', { class: 'small muted', text: 'Amounts and materials come from the blueprint. Prices are the average other players ask on UEX for that quality (~ = estimated from the qualities that are listed). Without such listings, it is the UEX commodity price divided by the odds of mining that quality (Data.p4k). Type your own base price to override it for every listing; it is divided by the same odds. Materials for secondary bonuses only count at Q500.' }));
    }

    // 2. list price, multiplier, markup, sales
    function priceCard(sum, refLabel) {
      const uexIn = h('input', { type: 'number', min: 0, class: 'num', value: v.uexPrice || '' });
      uexIn.addEventListener('change', function () { v.uexPrice = Number(uexIn.value) || null; update(); });
      const multIn = h('input', { type: 'number', min: 0.05, step: 0.05, class: 'num', value: v.multiplier || 1 });
      multIn.addEventListener('change', function () { const n = Number(multIn.value); v.multiplier = n > 0 ? n : 1; update(); });
      const recalc = h('button', { class: 'b sm', text: 'Recalculate…', title: 'Looks up the latest UEX listings and averages for ' + refLabel, onclick: function () {
        market.recalcDialog(l, function (price) { v.uexPrice = price; update(); ui.toast('UEX price set to ' + ui.fmt(price) + ' UEC. Use Replace on UEX to post it.', 'ok'); }, v.uexPrice);
      } });
      const card = h('div', { class: 'card' }, h('h3', { text: ctx.advanced ? 'Weighted pricing: UEX price × your multiplier' : '2 · List price' }),
        h('div', { class: 'grid' },
          h('label', { class: 'f' }, 'UEX price for ' + refLabel, h('div', { class: 'row nowrap' }, uexIn, recalc)),
          stat('Production cost', sum.cost ? ui.fmt(Math.round(sum.cost)) : '–', sum.costComplete === false ? 'Incomplete: some material prices missing' : 'Materials at Q' + Math.max(501, l.table.bands[l.table.refBand].min) + '+'),
          stat('Markup (calculated)', fmtX(sum.cost && sum.costComplete && sum.uex ? sum.uex / sum.cost : null), 'UEX price ÷ production cost'),
          ui.field('Your multiplier', multIn, '', 'Default 1. Scales the UEX price, so every band moves with it.'),
          stat('List price', ui.fmt(l.price), 'UEX × ' + (v.multiplier || 1) + ' · markup ' + fmtX(sum.markup), 'hi')));
      card.appendChild(salesBox(sum));
      return card;
    }
    function salesBox(sum) {
      const box = h('div', { class: 'card inner' });
      const s = sum.sales;
      const since = SA.priceSince(l);
      box.appendChild(h('h3', { text: 'Sales at this price' + (since ? ' · since ' + new Date(since).toLocaleDateString() : ' · all time (not posted at this price yet)') }));
      if (!s) { box.appendChild(h('div', { class: 'small muted', text: D.loading ? 'Loading your UEX deals…' : 'Your UEX deals could not be loaded.' })); return box; }
      box.appendChild(h('div', { class: 'grid' },
        stat('Closed deals', String(s.sold), s.confirmed + ' with a deal value · ' + s.unconfirmed + ' unconfirmed'),
        stat('Pace', (Math.round(s.perWeek * 10) / 10) + ' / week', s.lastSale ? 'Last deal ' + Math.round((Date.now() - s.lastSale) / 86400000) + ' days ago' : 'No deal yet'),
        stat('Chats closed', s.sold + ' of ' + s.chats, s.open + ' open · ' + s.abandoned + ' abandoned'),
        stat('Average deal', s.avgRatio ? Math.round(s.avgRatio * 100) + '%' : '–', 'of that band\'s asking price')));
      const sg = sum.suggestion;
      if (sg && sg.direction) {
        box.appendChild(h('div', { class: 'row' }, h('span', { class: 'badge ' + (sg.direction === 'up' ? 'ok' : 'warn'), text: (sg.direction === 'up' ? '▲ ' : '▼ ') + sg.reason }),
          h('span', { class: 'small', text: 'Suggested multiplier x' + sg.mult + ' (from ' + (v.multiplier || 1) + ').' }),
          h('button', { class: 'b sm primary', text: 'Use x' + sg.mult, onclick: function () { v.multiplier = sg.mult; update(); } })));
      }
      return box;
    }

    // 3. bonus weights
    function weightsCard(model) {
      const row = h('div', { class: 'grid' });
      UEX.crafting.stats(l.craft).forEach(function (st) {
        const inp = h('input', { type: 'number', min: 0, max: 5, step: 0.05, class: 'num', value: V.statWeight(st, v.weights, defaults()) });
        inp.addEventListener('change', function () { const n = Number(inp.value); if (isFinite(n) && n >= 0) { v.weights = Object.assign({}, v.weights); v.weights[st] = n; update(); } });
        const fu = UEX.crafting.flatUnit(st);
        row.appendChild(ui.field(st, inp, '', 'How much buyers value this bonus (1 = fully, 0.25 = a quarter). Your default: ' + V.statWeight(st, null, defaults()) +
          (fu ? '. One ' + fu.one + ' counts as a +' + fu.points + '% bonus at weight 1, so weight 2 values a ' + fu.one + ' like +' + (fu.points * 2) + '%.' : '')));
      });
      return h('div', { class: 'card' }, h('h3', { text: ctx.advanced ? 'Bonus weights (Weighted by stat bonus)' : '3 · Bonus weights' }), row,
        h('div', { class: 'row' }, h('button', { class: 'b sm', text: 'Save as my defaults', onclick: async function () {
          S.settings.statWeights = Object.assign({}, S.settings.statWeights || {}, v.weights);
          const r = await bridge.saveSettings({ settings: { statWeights: S.settings.statWeights } });
          ui.toast(r.ok ? 'Default bonus weights saved.' : 'Could not save: ' + r.error, r.ok ? 'ok' : 'err');
        } }), h('span', { class: 'small muted', text: 'Weighted bonus = Σ weight × bonus %. The curve is fitted to ' + (model.fit.points ? model.fit.points + ' market bands of this listing\'s table' : 'nothing (no market bands), so +10% per point') + '.' })));
    }

    // 4. band prices
    function bandsCard(model) {
      const rows = V.bandCosts(l.table, l.craft, prices(), v, Number(l.price), step(l), floor());
      const flatNote = UEX.crafting.stats(l.craft).filter(UEX.crafting.flatUnit).map(function (st) { return st + ': one ' + UEX.crafting.flatUnit(st).one + ' counts as ' + UEX.crafting.flatUnit(st).points + '% before its weight'; }).join('; ');
      const under = rows.filter(function (r) { return r.belowFloor; });
      const tbl = h('table', { class: 't' },
        h('thead', {}, h('tr', {}, ['Band', 'Weighted bonus', 'Multiplier', 'Price', 'Production cost', 'Markup'].map(function (x, i) { return h('th', { text: x, class: i ? 'num' : '' }); }))),
        h('tbody', {}, model.rows.map(function (r, i) {
          const c = rows[i], isRef = i === l.table.refBand, cur = l.table.bands[i];
          const moved = !v.manual && !r.negotiable && Math.abs(r.oldMult - cur.mult) > 0.005;
          return h('tr', { class: isRef ? 'ref' : c.belowFloor ? 'warnrow' : '' }, h('td', { text: r.label + (isRef ? ' (listed)' : '') }),
            h('td', { class: 'num', text: fmtPct(r.vLo) + ' to ' + fmtPct(r.vHi), title: flatNote || null }),
            h('td', { class: 'num' }, cur.negotiable ? 'negotiable' : 'x' + cur.mult, moved ? h('span', { class: 'small muted', text: ' (was x' + r.oldMult + ')' }) : null),
            h('td', { class: 'num', text: c.price != null ? ui.fmt(c.price) : '' }),
            h('td', { class: 'num', text: c.cost != null ? ui.fmt(Math.round(c.cost)) : '–' }),
            h('td', { class: 'num', text: (c.belowFloor ? '⚠ ' : '') + (c.markup != null ? fmtX(c.markup) : '') }));
        })));
      // Fit curve to (Amr 2026-12-09), at the top of this card: fitting opens the hand editor (the fitted prices replace
      // the weighted curve) and runs the fit there; nothing changes until Apply. In hand-edit mode the editor has its own.
      const fitRow = v.manual ? null : h('div', { class: 'row' }, h('span', { text: 'Fit curve to:' }), tables.fitStatSelect(),
        h('button', { class: 'b sm', text: 'Fit band prices to UEX…', title: 'Opens the table editor and fits every band to UEX market prices for this item. You review and edit the prices before applying.', onclick: function () {
          tables.fitOnOpen(); v.manual = true; ctx.changed(); ctx.redraw();
        } }));
      const card = h('div', { class: 'card' }, h('h3', { text: '4 · Band prices' }), fitRow, h('div', { class: 'scrollx' }, tbl),
        h('div', { class: 'row' }, under.length ? h('span', { class: 'badge warn', text: '⚠ ' + under.map(function (r) { return r.label; }).join(', ') + ' under ' + floor() + '× production cost' })
          : h('span', { class: 'badge ok', text: 'No band under ' + floor() + '× production cost' }),
          h('span', { class: 'small muted', text: 'Bands above the listed one are priced by weighted bonus; the listed band and below keep the market table\'s multipliers.' })));
      card.appendChild(calculator(model));
      // hand edits: the plain table editor, which stops the weighted curve until switched back
      if (v.manual) {
        card.appendChild(h('div', { class: 'msg warn' }, 'You are editing this table by hand, so the bonus weights no longer set the multipliers. ',
          h('button', { class: 'b sm', text: 'Back to weighted pricing', onclick: function () { v.manual = false; update(); ctx.redraw(); } })));
        card.appendChild(ctx.editor);
      } else {
        card.appendChild(h('div', { class: 'row' }, h('button', { class: 'b sm', text: 'Edit table by hand', title: 'Opens the table editor; the weighted curve stops setting the multipliers until you switch back', onclick: function () {
          v.manual = true; ctx.changed(); ctx.redraw();
        } }), ctx.startAt600 || null));
      }
      return card;
    }
    function calculator(model) {
      const ws = V.weightedSlots(l.craft, v, defaults());
      const qs = {}, out = h('span', { class: 'small' });
      const row = h('div', { class: 'row' });
      ws.forEach(function (s) {
        const inp = h('input', { type: 'number', min: 0, max: 1000, placeholder: 'Q', class: 'num q' });
        inp.addEventListener('input', function () { qs[s.name] = inp.value === '' ? NaN : Number(inp.value); show(); });
        row.appendChild(ui.field(s.name + ' (' + Math.round(s.weight * 100) + '%)', inp));
      });
      row.appendChild(out);
      function show() {
        const q = V.weightedQuality(ws, qs);
        if (q == null) { out.textContent = ''; return; }
        const i = P.bandForQuality(l.table, q), rows = P.computeRows(l.table, Number(l.price), step(l));
        out.textContent = 'Weighted quality ' + q + (i >= 0 ? ' → ' + rows[i].label + (rows[i].negotiable ? ' (negotiable)' : ': ' + ui.fmt(rows[i].price) + ' UEC') : ' → below the table');
      }
      return h('div', { class: 'calc' }, h('div', { class: 'small muted', text: 'Quote a buyer: their material qualities per slot give their band (the rule in your description).' }), row);
    }
  }

  const TIER_ORDER = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'FPS', 'Gatherable'];
  function materialSelect(value, onChange) {
    const names = Object.keys(V.MINERALS).sort(function (a, b) {
      return TIER_ORDER.indexOf(V.MINERALS[a].tier) - TIER_ORDER.indexOf(V.MINERALS[b].tier) || a.localeCompare(b);
    });
    const cur = V.mineralName(value);
    const sel = h('select', {}, h('option', { value: value && !cur ? value : '', text: value && !cur ? value : 'Unknown material' }),
      TIER_ORDER.map(function (t) {
        const g = names.filter(function (n) { return V.MINERALS[n].tier === t; });
        return g.length ? h('optgroup', { label: t === 'FPS' ? 'Hand / vehicle mined' : t === 'Gatherable' ? 'Gathered' : t + ' ship ore' },
          g.map(function (n) { return h('option', { value: n, text: n, selected: n === cur }); })) : null;
      }));
    if (value && !cur) sel.value = value;
    sel.addEventListener('change', function () { onChange(sel.value); });
    return sel;
  }

  window.crafted = { load: load, data: D, summary: summary, section: section, prices: prices, floor: floor };
})();
