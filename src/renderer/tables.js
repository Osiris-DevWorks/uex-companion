/* Quality-band multiplier table editor + generators (linear / geometric / fit from market data). */
(function () {
  'use strict';
  const h = ui.h, P = UEX.pricing;

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  /** A table for a listing that does not have one yet: a copy without the bands under 500 (P.dropLow). */
  function fresh(t) { return P.dropLow(clone(t)); }

  // Rounding choices for computed band prices (listing editor, wizard, Pricing tables view).
  const STEPS = [{ value: 0, label: 'No rounding' }, { value: 1000, label: '1,000' }, { value: 10000, label: '10,000' }, { value: 50000, label: '50,000' }, { value: 100000, label: '100,000' }];

  /**
   * ctx = { table, getBase():number, getStep():number, getItemId():number|null, onChange():void, setBase?(price),
   *         compact? (no fit and generators: the listing editor's Pricing card has them) }
   * The table object is edited in place. When the listed band moves (radio, or removing the listed band), the list
   * price moves with it through setBase, so every band keeps its price.
   */
  // "Fit curve to:" choice (P.FIT_STATS), remembered in settings.fitStat; shared by every place that shows it.
  function fitStat() { const v = window.S && S.settings && S.settings.fitStat; return P.FIT_STATS.some(function (x) { return x.value === v; }) ? v : 'median'; }
  function fitStatSelect(onChange) {
    const s = h('select', { title: 'Which centre of the UEX market prices each band price follows' }, P.FIT_STATS.map(function (x) { return h('option', { value: x.value, text: x.label, selected: x.value === fitStat() }); }));
    s.addEventListener('change', function () {
      if (window.S && S.settings) { S.settings.fitStat = s.value; if (window.bridge) bridge.saveSettings({ settings: { fitStat: s.value } }); }
      if (onChange) onChange();
    });
    return s;
  }
  // the next table editor built runs "Fit band prices to UEX" at once (crafted listings open the editor to fit)
  let fitPending = false;
  function fitOnOpen() { fitPending = true; }

  /** UEX price points for a market fit of item `id`: { obs (its listings, own excluded, and tier averages), peers (its
   *  category's tier averages), what, failures }. */
  async function fetchFitData(id) {
    const mc = market.context();
    const obs = (await mc.listings(id)).concat(await mc.itemAverages(id));
    const ci = S.catalog && S.catalog.items.find(function (x) { return x.id === id; });
    const cat = ci && ci.id_category;
    const peers = cat ? (await mc.categoryAverages(cat)).filter(function (o) { return o.item !== String(id); }) : [];
    if (mc.failures.length) ui.toast('Some UEX lookups failed: ' + mc.failures.join('; '), 'err');
    const ok = function (o) { return o.quality > 0 && o.price > 0; };
    return { obs: obs.filter(ok), peers: peers.filter(ok), failures: mc.failures,
      what: 'UEX listings and tier averages for this item' + (peers.length ? ', category tier averages for gaps' : '') + ' (your own listings left out)' };
  }
  /** Fits `table`'s own bands to data ({ obs, peers }) with `stat`: the item's points first; a band with fewer than 3
   *  of its own uses the item plus its category. The reference curve (built-in tables, relative to this listed band)
   *  lets items with nothing in the listed band count. [{ mult, n, items, thin, source }] */
  function fitBands(t, data, stat) {
    const bands = t.bands.map(function (b) { return { min: b.min, max: b.max }; });
    const pc = P.priorCurve(Object.keys(UEX.presets.tables).map(function (k) { return UEX.presets.tables[k]; }), bands);
    const pr = pc[t.refBand] > 0 ? pc.map(function (v) { return v > 0 ? v / pc[t.refBand] : null; }) : null;
    const prior = pr && pr.every(function (v) { return v > 0; }) ? pr : null;
    const own = P.fitMultipliers(data.obs, bands, t.refBand, prior, stat);
    const pooled = data.peers.length ? P.fitMultipliers(data.obs.concat(data.peers), bands, t.refBand, prior, stat) : null;
    return own.map(function (r, i) {
      if (i === t.refBand) return Object.assign({}, r, { source: 'listed band' });
      if (r.mult != null && r.n >= 3) return Object.assign({}, r, { source: 'item' });
      const p = pooled && pooled[i];
      if (p && p.mult != null) return Object.assign({}, p, { source: r.n ? 'item + category' : 'category' });
      return Object.assign({}, r, { source: r.mult != null ? 'item' : 'no data' });
    });
  }

  function tableEditor(ctx) {
    const root = h('div');
    let fitResult = null;

    function changed() { ctx.onChange && ctx.onChange(); render(); }

    /** Makes band i the listed one at x1 without changing any band's price (P.relist); the list price follows through
     *  setBase. Without setBase only the ratios are rescaled. */
    function setRef(i) {
      const newBase = P.relist(ctx.table, i, ctx.setBase ? Number(ctx.getBase()) || 0 : 0, ctx.getStep());
      if (newBase > 0) ctx.setBase(newBase);
    }

    /**
     * Sets band i's price by hand. Another band: its multiplier becomes price / list price, kept unrounded (b.exact),
     * so the band shows exactly the typed price. The listed band: the list price changes through setBase and every
     * other band keeps the price it showed. Returns false when the price can't be used.
     */
    function setPrice(i, v) {
      const t = ctx.table, base = Number(ctx.getBase()) || 0, step = ctx.getStep();
      if (!(v > 0) || !(base > 0) || t.bands[i].negotiable) return false;
      if (i !== t.refBand) {
        t.bands[i].mult = v / base;
        if (step > 0 && P.roundTo(v, step) === v) delete t.bands[i].exact; else t.bands[i].exact = true;
        return true;
      }
      if (!ctx.setBase) return false;
      const shown = P.bandPrices(t, base, step);
      t.bands.forEach(function (b, j) {
        if (j === i || b.negotiable || !(shown[j] > 0)) return;
        b.mult = shown[j] / v;
        if (!(step > 0) || P.roundTo(shown[j], step) !== shown[j]) b.exact = true;
      });
      ctx.setBase(v);
      return true;
    }

    function render() {
      const t = ctx.table, base = Number(ctx.getBase()) || 0, step = ctx.getStep();
      const rows = P.computeRows(t, base, step);
      root.textContent = '';

      const tbl = h('table', { class: 't' },
        h('thead', {}, h('tr', {}, ['Listed', 'Band label', 'From', 'To', 'Multiplier', 'Price (UEC)', 'Negotiable', ''].map(function (x, i) { return h('th', { class: i === 5 ? 'num' : '', text: x }); }))),
        h('tbody', {}, t.bands.map(function (b, i) {
          const r = rows[i];
          const isRef = i === t.refBand;
          const num = function (k) {
            const el = h('input', { type: 'number', value: b[k] }); el.addEventListener('change', function () { b[k] = Number(el.value); changed(); }); return el;
          };
          const mult = h('input', { type: 'number', step: 'any', value: b.mult, disabled: isRef });
          mult.addEventListener('change', function () { b.mult = Number(mult.value); delete b.exact; changed(); });
          // Each band's price can be typed (Amr 2026-12-09): see setPrice.
          const price = r.negotiable ? null : h('input', { type: 'number', min: 0, step: 'any', class: 'num', value: base > 0 ? r.price : '',
            placeholder: base > 0 ? '' : 'set a list price', disabled: !(base > 0) || (isRef && !ctx.setBase),
            title: isRef ? 'The list price. Other bands keep their prices when you change it here.' : 'Type the price for this band. It is kept to the unit, not rounded.' });
          if (price) price.addEventListener('change', function () { if (setPrice(i, Number(price.value))) changed(); else price.value = r.price; });
          const lab = h('input', { type: 'text', value: b.label || '', placeholder: P.bandLabel({ min: b.min, max: b.max }) });
          lab.addEventListener('change', function () { if (lab.value.trim()) b.label = lab.value.trim(); else delete b.label; changed(); });
          const neg = h('input', { type: 'checkbox', checked: !!b.negotiable });
          neg.addEventListener('change', function () { if (neg.checked) b.negotiable = true; else delete b.negotiable; changed(); });
          const ref = h('input', { type: 'radio', name: 'refband', checked: isRef });
          ref.addEventListener('change', function () { setRef(i); changed(); });
          return h('tr', { class: isRef ? 'ref' : '' },
            h('td', {}, ref), h('td', {}, lab), h('td', {}, num('min')), h('td', {}, num('max')), h('td', {}, mult),
            h('td', { class: 'num' }, price || 'negotiable'), h('td', {}, neg),
            h('td', {}, h('button', { class: 'b sm danger', text: '×', title: 'Remove band', onclick: function () {
              if (t.bands.length <= 1) return ui.toast('A table needs at least one band.', 'err');
              // removing the listed band lists the next band up instead (the one below if it was the top band)
              const moved = i === t.refBand;
              if (moved) setRef(i + 1 < t.bands.length ? i + 1 : i - 1);
              t.bands.splice(i, 1); if (t.refBand > i) t.refBand--;
              if (moved) ui.toast('Now listed at ' + P.bandLabel(t.bands[t.refBand]) + (ctx.setBase && Number(ctx.getBase()) > 0 ? ' for ' + ui.fmt(ctx.getBase()) + ' UEC' : '') + '.', 'ok');
              changed();
            } })));
        })));

      const tools = h('div', { class: 'row' },
        h('button', { class: 'b sm', text: '+ Add band', onclick: function () {
          const last = t.bands[t.bands.length - 1];
          t.bands.push({ min: Math.min(last.max + 1, 1000), max: 1000, mult: last.mult }); changed();
        } }),
        h('button', { class: 'b sm', text: 'Tidy multipliers', title: 'Round multipliers to readable numbers', onclick: function () {
          t.bands.forEach(function (b, i) { if (i !== t.refBand) { b.mult = P.tidyMultiplier(b.mult); delete b.exact; } }); changed();
        } }),
        h('span', { class: 'muted small', text: 'Price = round(list price × multiplier, step), unless you type a band\'s price: that one is kept as typed (its multiplier follows). Radio = the band the list price is for; moving it (or removing that band) converts the list price so every band keeps its price.' }));

      // Fit curve to (Amr 2026-12-09): right above the band prices, where it is seen first
      if (!ctx.compact) root.appendChild(h('div', { class: 'row' },
        h('span', { text: 'Fit curve to:' }), fitStatSelect(function () { if (fitResult) { computeFit(); render(); } }),
        h('button', { class: 'b sm', text: 'Fit band prices to UEX', title: 'Fits every band to UEX market prices for this item (current listings and tier averages). You review and edit the prices before applying.', onclick: fitFromUex })));
      if (fitResult) root.appendChild(fitPanel());
      root.appendChild(tbl); root.appendChild(tools);
      if (!ctx.compact) root.appendChild(generators());
      if (t.notes) root.appendChild(h('div', { class: 'muted small', text: 'Note: ' + t.notes }));
    }

    function generators() {
      const t = ctx.table;
      const lin = { target: '', band: t.bands.length - 1 };
      const geo = { factor: 1.5 };
      const wrap = h('div', { class: 'card' },
        h('div', { class: 'small muted', text: 'Generate multipliers' }),
        h('div', { class: 'row' },
          h('span', { text: 'Linear:' }),
          h('input', { type: 'number', placeholder: 'target price', style: null, oninput: function (e) { lin.target = Number(e.target.value); } }),
          h('span', { text: 'at band #' }),
          (function () {
            const s = h('select', {}, t.bands.map(function (b, i) { return h('option', { value: i, text: (i + 1) + ' (' + P.bandLabel(b) + ')', selected: i === lin.band }); }));
            s.addEventListener('change', function () { lin.band = Number(s.value); }); return s;
          })(),
          h('button', { class: 'b sm', text: 'Apply linear', onclick: function () {
            const base = Number(ctx.getBase());
            if (!base || !lin.target || lin.band <= t.refBand) return ui.toast('Set a list price, a target price and a band above the listed band.', 'err');
            const per = (lin.target - base) / (lin.band - t.refBand);
            for (let i = t.refBand + 1; i < t.bands.length; i++) { t.bands[i].mult = (base + (i - t.refBand) * per) / base; delete t.bands[i].exact; }
            changed();
          } })),
        h('div', { class: 'row' },
          h('span', { text: 'Geometric:' }),
          h('input', { type: 'number', step: '0.05', value: geo.factor, oninput: function (e) { geo.factor = Number(e.target.value); } }),
          h('span', { text: '× per band' }),
          h('button', { class: 'b sm', text: 'Apply geometric', onclick: function () {
            const m = P.geometricMultipliers(t.bands.length, t.refBand, geo.factor);
            t.bands.forEach(function (b, i) { b.mult = Math.round(m[i] * 10000) / 10000; delete b.exact; }); changed();
          } })),
        h('div', { class: 'row' },
          h('span', { text: 'Market fit:' }),
          h('button', { class: 'b sm', text: 'Fit from CSV (item, quality, price)', onclick: fitFromCsv })));
      return wrap;
    }

    // ---- market fit. "Fit curve to:" (Amr 2026-12-09) picks the centre of the market prices each band follows:
    // median, average, or halfway between (P.FIT_STATS), remembered in settings.fitStat. The fit only fills the
    // panel; nothing changes until "Apply", and nothing is posted (a live listing still needs Replace on UEX).

    /** Fits the table's own bands: the item's observations first; a band with fewer than 3 of its own uses the item
     *  plus its category's tier averages. The reference curve (built-in tables, relative to this listed band) lets
     *  items with nothing in the listed band count. */
    function computeFit() {
      fitResult.stat = fitStat();
      fitResult.res = fitBands(ctx.table, fitResult, fitResult.stat);
    }
    function runFit(obs, peers, what) {
      obs = (obs || []).filter(function (o) { return o.quality > 0 && o.price > 0; });
      if (!obs.length) return ui.toast('No usable observations (need quality > 0 and a price).', 'err');
      fitResult = { obs: obs, peers: (peers || []).filter(function (o) { return o.quality > 0 && o.price > 0; }), what: what };
      computeFit(); render();
    }
    async function fitFromUex(e) {
      const id = ctx.getItemId();
      if (!id) return ui.toast('Pick an item first.', 'err');
      const btn = e && e.currentTarget; if (btn) { btn.disabled = true; btn.textContent = 'Looking up UEX…'; }
      try {
        const d = await fetchFitData(id);
        runFit(d.obs, d.peers, d.what);
      } finally { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'Fit band prices to UEX'; } }
    }
    async function fitFromCsv() {
      const r = await bridge.importObservations();
      if (!r.ok) return ui.toast(r.error, 'err');
      if (r.data) runFit(r.data, [], 'CSV');
    }

    function fitPanel() {
      const t = ctx.table, f = fitResult, base = Number(ctx.getBase()) || 0, step = ctx.getStep();
      const cur = P.bandPrices(t, base, step);
      const statSel = fitStatSelect(function () { computeFit(); render(); });
      // the price each band would get: its fitted multiplier × the list price, else what it has now; editable
      const news = t.bands.map(function (b, i) {
        const r = f.res[i];
        if (b.negotiable || !(base > 0)) return null;
        const v = i === t.refBand ? base : r.mult != null ? P.roundTo(base * r.mult, step) : cur[i];
        const el = h('input', { type: 'number', min: 0, step: 'any', class: 'num', value: v, disabled: i === t.refBand && !ctx.setBase });
        el.addEventListener('input', function () { el.classList.toggle('edited', Number(el.value) !== v); });
        return el;
      });
      return h('div', { class: 'card' },
        h('div', {}, h('b', { text: 'Fit result' }), h('span', { class: 'muted small', text: '  ' + f.obs.length + ' price point(s) from ' + f.what + '. Asking prices, not sales.' })),
        h('div', { class: 'row' }, h('span', { text: 'Fit curve to:' }), statSel,
          h('span', { class: 'muted small', text: 'Each band\'s multiplier follows this centre of the market prices, relative to the listed band.' })),
        h('table', { class: 't' },
          h('thead', {}, h('tr', {}, ['Band', 'Fitted ×', 'Current ×', 'Current price', base > 0 ? 'New price (edit)' : '', 'Price points', 'From', ''].map(function (x, i) { return h('th', { class: i === 3 || i === 4 ? 'num' : '', text: x }); }))),
          h('tbody', {}, t.bands.map(function (b, i) {
            const r = f.res[i];
            return h('tr', { class: i === t.refBand ? 'ref' : '' }, h('td', { text: P.bandLabel(b) }), h('td', { text: r.mult == null ? '—' : P.fmtMult(r.mult) }),
              h('td', { text: P.fmtMult(b.mult) }), h('td', { class: 'num', text: b.negotiable ? 'negotiable' : base > 0 ? ui.fmt(cur[i]) : '—' }),
              h('td', { class: 'num' }, news[i] || ''), h('td', { text: String(r.n) }), h('td', { class: 'small muted', text: r.source || '' }),
              h('td', {}, r.mult != null && r.thin && i !== t.refBand ? h('span', { class: 'badge warn', text: 'thin' }) : ''));
          }))),
        h('div', { class: 'row' },
          h('button', { class: 'b primary sm', text: base > 0 ? 'Apply new prices' : 'Apply fitted multipliers', onclick: function () {
            if (base > 0) {
              // the listed band first (it moves the list price and keeps the others), then every other band's price
              const ri = t.refBand, nr = news[ri] && Number(news[ri].value);
              if (nr > 0 && nr !== base && !setPrice(ri, nr)) return ui.toast('The list price could not be changed here.', 'err');
              t.bands.forEach(function (b, i) { const v = news[i] && Number(news[i].value); if (i !== ri && v > 0) setPrice(i, v); });
            } else {
              t.bands.forEach(function (b, i) { const r = f.res[i]; if (r.mult != null && i !== t.refBand && !b.negotiable) { b.mult = P.tidyMultiplier(r.mult); delete b.exact; } });
            }
            fitResult = null; changed();
          } }),
          h('button', { class: 'b sm', text: 'Dismiss', onclick: function () { fitResult = null; render(); } }),
          h('span', { class: 'muted small', text: 'Bands with no data keep their current price. Thin = fewer than 5 price points. Nothing is posted: a live listing still needs Replace on UEX.' })));
    }

    render();
    root.refresh = render;
    if (fitPending) { fitPending = false; setTimeout(function () { if (root.isConnected) fitFromUex(); }, 0); }
    return root;
  }

  window.tables = { tableEditor, clone, fresh, STEPS, fitStatSelect, fitOnOpen, fitStat, fetchFitData, fitBands };
})();
