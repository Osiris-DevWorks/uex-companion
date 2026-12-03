/* Quality-band multiplier table editor + generators (linear / geometric / fit from market data). */
(function () {
  'use strict';
  const h = ui.h, P = UEX.pricing;

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // Rounding choices for computed band prices (listing editor, wizard, Pricing tables view).
  const STEPS = [{ value: 0, label: 'No rounding' }, { value: 1000, label: '1,000' }, { value: 10000, label: '10,000' }, { value: 50000, label: '50,000' }, { value: 100000, label: '100,000' }];

  /**
   * ctx = { table, getBase():number, getStep():number, getItemId():number|null, onChange():void, setBase?(price) }
   * The table object is edited in place. When the listed band moves (radio, or removing the listed band), the list
   * price moves with it through setBase, so every band keeps its price.
   */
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
          mult.addEventListener('change', function () { b.mult = Number(mult.value); changed(); });
          const lab = h('input', { type: 'text', value: b.label || '', placeholder: P.bandLabel({ min: b.min, max: b.max }) });
          lab.addEventListener('change', function () { if (lab.value.trim()) b.label = lab.value.trim(); else delete b.label; changed(); });
          const neg = h('input', { type: 'checkbox', checked: !!b.negotiable });
          neg.addEventListener('change', function () { if (neg.checked) b.negotiable = true; else delete b.negotiable; changed(); });
          const ref = h('input', { type: 'radio', name: 'refband', checked: isRef });
          ref.addEventListener('change', function () { setRef(i); changed(); });
          return h('tr', { class: isRef ? 'ref' : '' },
            h('td', {}, ref), h('td', {}, lab), h('td', {}, num('min')), h('td', {}, num('max')), h('td', {}, mult),
            h('td', { class: 'num', text: r.negotiable ? 'negotiable' : ui.fmt(r.price) }), h('td', {}, neg),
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
          t.bands.forEach(function (b, i) { if (i !== t.refBand) b.mult = P.tidyMultiplier(b.mult); }); changed();
        } }),
        h('span', { class: 'muted small', text: 'Price = round(list price × multiplier, step). Radio = the band the list price is for; moving it (or removing that band) converts the list price so every band keeps its price.' }));

      root.appendChild(tbl); root.appendChild(tools);
      root.appendChild(generators());
      if (fitResult) root.appendChild(fitPanel());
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
            for (let i = t.refBand + 1; i < t.bands.length; i++) t.bands[i].mult = (base + (i - t.refBand) * per) / base;
            changed();
          } })),
        h('div', { class: 'row' },
          h('span', { text: 'Geometric:' }),
          h('input', { type: 'number', step: '0.05', value: geo.factor, oninput: function (e) { geo.factor = Number(e.target.value); } }),
          h('span', { text: '× per band' }),
          h('button', { class: 'b sm', text: 'Apply geometric', onclick: function () {
            const m = P.geometricMultipliers(t.bands.length, t.refBand, geo.factor);
            t.bands.forEach(function (b, i) { b.mult = Math.round(m[i] * 10000) / 10000; }); changed();
          } })),
        h('div', { class: 'row' },
          h('span', { text: 'Market fit:' }),
          h('button', { class: 'b sm', text: 'Fit from UEX listings', onclick: fitFromUex }),
          h('button', { class: 'b sm', text: 'Fit from CSV (item, quality, price)', onclick: fitFromCsv })));
      return wrap;
    }

    async function runFit(obs) {
      if (!obs.length) return ui.toast('No usable observations (need quality > 0 and a price).', 'err');
      const bands = ctx.table.bands.map(function (b) { return { min: b.min, max: b.max }; });
      fitResult = { obs: obs.length, res: P.fitMultipliers(obs, bands, ctx.table.refBand) };
      render();
    }
    async function fitFromUex() {
      const id = ctx.getItemId();
      if (!id) return ui.toast('Pick an item first.', 'err');
      const r = await bridge.observations({ idItem: id });
      if (!r.ok) return ui.toast(r.error, 'err');
      runFit(r.data);
    }
    async function fitFromCsv() {
      const r = await bridge.importObservations();
      if (!r.ok) return ui.toast(r.error, 'err');
      if (r.data) runFit(r.data);
    }

    function fitPanel() {
      const t = ctx.table, f = fitResult;
      return h('div', { class: 'card' },
        h('div', {}, h('b', { text: 'Fit result' }), h('span', { class: 'muted small', text: '  ' + f.obs + ' observations (asking prices, not sales)' })),
        h('table', { class: 't' },
          h('thead', {}, h('tr', {}, ['Band', 'Fitted ×', 'Current ×', 'Listings', 'Items', ''].map(function (x) { return h('th', { text: x }); }))),
          h('tbody', {}, t.bands.map(function (b, i) {
            const r = f.res[i];
            return h('tr', {}, h('td', { text: P.bandLabel(b) }), h('td', { text: r.mult == null ? '—' : String(P.tidyMultiplier(r.mult)) }),
              h('td', { text: String(b.mult) }), h('td', { text: String(r.n) }), h('td', { text: String(r.items) }),
              h('td', {}, r.mult != null && r.thin && i !== t.refBand ? h('span', { class: 'badge warn', text: 'thin' }) : ''));
          }))),
        h('div', { class: 'row' },
          h('button', { class: 'b primary sm', text: 'Apply fitted multipliers', onclick: function () {
            t.bands.forEach(function (b, i) { const r = f.res[i]; if (r.mult != null && i !== t.refBand && !b.negotiable) b.mult = P.tidyMultiplier(r.mult); });
            fitResult = null; changed();
          } }),
          h('button', { class: 'b sm', text: 'Dismiss', onclick: function () { fitResult = null; render(); } }),
          h('span', { class: 'muted small', text: 'Bands with no data keep their current multiplier. Thin = fewer than 5 listings.' })));
    }

    render();
    root.refresh = render;
    return root;
  }

  window.tables = { tableEditor, clone, STEPS };
})();
