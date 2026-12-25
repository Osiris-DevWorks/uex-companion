/* Blueprints view: the crafting blueprints you own (read from Smart Citizen) and which have no listing yet, with a
 * "New listing" button that starts the listing wizard on that item. Read-only towards Smart Citizen. */
(function () {
  'use strict';
  const h = ui.h, L = UEX.listing, BP = UEX.blueprints;
  const F = { q: '', type: '', grade: '', cls: '', listed: false, sort: 'name', dir: 'desc', mgrades: [], heat: [] };
  const M = UEX.margin, V = UEX.valuation;

  // ---- whole-market view of each blueprint (v1.9.14): margin grade from the market price of the tier most listed
  // against the production cost at that tier, and market heat (other sellers' sold-out listings, buy orders, price
  // trend). Facts come from the caches in market.js, filled by "Check the market"; results from an earlier check (or an
  // earlier app start) show as last known, with their age, until a new check replaces them.
  function mrow(r) {
    const st = r.item && market.lastStats(r.item.id), cr = market.lastCraft(r.name);
    const o = { r: r, name: r.name.toLowerCase(), stats: st ? st.data : null, craft: cr && cr.data ? cr.data.craft : null,
      craftWhy: cr && cr.data ? cr.data.why : '', checked: !!st, stale: !!(st && st.stale), at: st ? st.at : null, grade: 'none', heat: null };
    if (o.stats) {
      const mh = M.marketHeat(o.stats, S.settings.marketRule);
      o.heat = mh.heat; o.heatReason = mh.reason; o.salesPerWeek = o.stats.sellThrough;
      o.sellers = o.stats.sellers; o.soldOut = o.stats.soldOut; o.buyOrders = o.stats.buyOrders;
      o.wtb = market.wtbFor(o.stats, r.listing && r.listing.price > 0 ? r.listing : null).buyers; // lowballs left out
      o.price = o.stats.busiest ? o.stats.busiest.price : null;
      if (o.craft) {
        const mm = M.marketMargin(o.stats, function (q) { return V.productionCost(o.craft, crafted.prices(), q, {}); });
        if (mm) {
          o.mm = mm; o.cost = mm.cost;
          if (mm.markup) { o.markup = mm.markup; o.marginPct = mm.marginPct; o.profit = mm.profit; o.grade = M.grade(mm.markup, S.settings.marginRatings); }
        }
      }
    }
    return o;
  }
  const BP_SORTS = [{ key: 'name', label: 'Name' }, { key: 'rating', label: 'Margin rating' }, { key: 'marginPct', label: 'Margin %' },
    { key: 'profit', label: 'Profit per sale' }, { key: 'price', label: 'Market price' }, { key: 'heat', label: 'Hot to cold' },
    { key: 'soldOut', label: 'Sold out (others)' }, { key: 'wtb', label: 'Demand (WTB)' }, { key: 'sellers', label: 'Other sellers' }];

  /** "35 min ago", "5 h ago", "3 d ago". */
  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';
  }

  async function scan() {
    const r = await bridge.scanBlueprints();
    if (!r.ok) { S.blueprintScan = { error: r.error }; return false; }
    S.blueprintScan = r.data; return true;
  }

  /** A saved wizard draft (or the session in progress) for this blueprint's item. */
  function draftFor(row) {
    const all = (S.wizardDrafts || []).map(function (d) { return { d: d, l: d.state && d.state.l }; });
    if (S.wizard) all.unshift({ d: null, l: S.wizard.l });
    return all.find(function (x) { return x.l && ((row.item && x.l.id_item === row.item.id) || BP.listingFor(row.name, [x.l], null)); }) || null;
  }

  async function view(main) {
    const pane = h('div', { class: 'pane' });
    main.appendChild(pane);
    if (!S.blueprintScan) {
      pane.appendChild(h('div', { class: 'muted', text: 'Reading your blueprints from Smart Citizen…' }));
      await scan();
      if (S.view !== 'blueprints') return;
    }
    draw();

    function draw() {
      pane.textContent = '';
      const sc = S.blueprintScan;
      pane.appendChild(h('h1', { text: 'Blueprints' }));
      pane.appendChild(h('div', { class: 'small muted', text: 'Crafting blueprints you own, from Smart Citizen\'s Blueprint Tracker (run "Scan Logs for Owned Blueprints" there to pick up new ones). Pick one without a listing to start the listing wizard on it.' }));
      let checking = false, stop = false;
      const checkBtn = h('button', { class: 'b sm primary', text: 'Check the market', title: 'Looks up every blueprint shown below on UEX (other sellers, sold-out listings, buy orders, price averages) and its materials on sc-craft.tools, for the market margin and demand. Results are remembered: until the next check they show as last known, with their age. Read-only: nothing is posted.', onclick: async function () {
        if (checking) { stop = true; return; }
        const todo = rows.filter(shown).filter(function (r) { return r.item; });
        if (!todo.length) return ui.toast('Nothing to check: the rows shown have no UEX catalog item.', 'err');
        checking = true; stop = false; checkBtn.textContent = 'Stop';
        await crafted.load(false);
        for (let i = 0; i < todo.length && !stop; i++) {
          status.textContent = 'Checking the market ' + (i + 1) + '/' + todo.length + ': ' + todo[i].name + '…';
          await market.marketStats(todo[i].item.id, true);
          const cr = await market.craftByName(todo[i].name);
          await matprices.ensure([cr && cr.craft]);
          if (S.view !== 'blueprints') break;
          if (i % 5 === 4) drawTable();
        }
        checking = false; checkBtn.textContent = 'Check the market';
        if (S.view === 'blueprints') drawTable();
      } });
      const rescan = h('button', { class: 'b sm', text: 'Rescan', onclick: async function (e) {
        const b = e.currentTarget; b.disabled = true; await scan(); draw();
        if (!S.blueprintScan.error) ui.toast('Found ' + S.blueprintScan.owned + ' blueprints.', 'ok');
      } });
      if (sc.error) {
        pane.appendChild(h('div', { class: 'msg err', text: sc.error }));
        pane.appendChild(h('div', { class: 'row' }, rescan));
        return;
      }
      const rows = BP.match(sc.rows, S.listings, S.catalog).map(function (r) { r.draft = r.listing ? null : draftFor(r); return r; });
      const uniq = function (k) { return rows.map(function (r) { return r[k]; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }).sort(); };
      const sel = function (k, all, opts) {
        return h('select', { onchange: function (e) { F[k] = e.target.value; drawTable(); } },
          [h('option', { value: '', text: all })].concat(opts.map(function (o) { return h('option', { value: o.value, text: o.label, selected: F[k] === o.value }); })));
      };
      const grades = ['A', 'B', 'C', 'D'].map(function (g) { return { value: g, label: 'Grade ' + g }; }).concat([{ value: '-', label: 'No grade' }]);
      const unlisted = rows.filter(function (r) { return !r.listing; }).length;
      pane.appendChild(h('div', { class: 'row filters' },
        h('input', { type: 'text', value: F.q, placeholder: 'Search blueprints…', oninput: function (e) { F.q = e.target.value.toLowerCase(); drawTable(); } }),
        sel('type', 'All types', [{ value: 'components', label: 'Ship components' }].concat(uniq('type').map(function (t) { return { value: t, label: t }; }))),
        sel('grade', 'All grades', grades),
        sel('cls', 'All classes', uniq('cls').map(function (c) { return { value: c, label: c }; })),
        h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: F.listed, onchange: function (e) { F.listed = e.target.checked; drawTable(); } }), ' Show ones already listed'),
        h('div', { class: 'spacer' }), checkBtn, rescan));
      const mfilters = h('div', { class: 'row filters' });
      pane.appendChild(mfilters);
      const status = h('div', { class: 'small muted' });
      const body = h('tbody');
      pane.appendChild(status);
      pane.appendChild(h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Blueprint', 'Type', 'Size', 'Grade', 'Class', 'Market', 'Demand (WTB)', 'Market price', 'Cost', 'Others selling', 'Listing', ''].map(function (x) { return h('th', { text: x }); }))), body));
      if (!crafted.data.prices && !crafted.data.loading) crafted.load(false).then(function () { if (S.view === 'blueprints') drawTable(); });
      // blueprints remembered from an earlier check: price the materials no listing of yours uses
      const wait = matprices.ensure(rows.map(function (r) { const c = market.lastCraft(r.name); return c && c.data ? c.data.craft : null; }));
      if (wait) wait.then(function () { if (S.view === 'blueprints') drawTable(); });
      drawTable();

      function shown(r) {
        if (!F.listed && r.listing) return false;
        if (F.type === 'components' ? !r.component : F.type && r.type !== F.type) return false;
        if (F.grade && (F.grade === '-' ? r.grade : r.grade !== F.grade)) return false;
        if (F.cls && r.cls !== F.cls) return false;
        return !F.q || (r.name + ' ' + r.type + ' ' + r.manufacturer).toLowerCase().indexOf(F.q) >= 0;
      }
      function drawMarketFilters(all) {
        mfilters.textContent = '';
        const sortSel = h('select', { title: 'Sort the table' }, BP_SORTS.map(function (o) { return h('option', { value: o.key, text: 'Sort: ' + o.label, selected: o.key === F.sort }); }));
        sortSel.addEventListener('change', function () { F.sort = sortSel.value; F.dir = 'desc'; drawTable(); });
        const dirBtn = h('button', { class: 'b sm', text: F.dir === 'asc' ? '↑' : '↓', title: 'Reverse the order', onclick: function () { F.dir = F.dir === 'asc' ? 'desc' : 'asc'; drawTable(); } });
        const count = function (pred) { return all.filter(pred).length; };
        const chip = function (key, val, text, tip) {
          const on = F[key].indexOf(val) >= 0;
          return h('button', { class: 'b sm chip ' + (key === 'mgrades' ? 'g-' + val : 'heat-' + val) + (on ? ' on' : ''), text: text, title: tip + ' Click to show only these.',
            onclick: function () { F[key] = on ? F[key].filter(function (x) { return x !== val; }) : F[key].concat([val]); drawTable(); } });
        };
        mfilters.appendChild(sortSel); mfilters.appendChild(dirBtn);
        mfilters.appendChild(h('span', { class: 'small muted', text: 'Market margin:' }));
        M.GRADES.forEach(function (g) { mfilters.appendChild(chip('mgrades', g.grade, g.grade + ' ' + count(function (o) { return o.grade === g.grade; }), g.label + ' margin at market prices.')); });
        mfilters.appendChild(chip('mgrades', 'none', '– ' + count(function (o) { return o.grade === 'none'; }), 'No market margin: not checked yet, no market price, or no blueprint materials.'));
        mfilters.appendChild(h('span', { class: 'small muted', text: 'Demand:' }));
        M.HEAT.forEach(function (x) { mfilters.appendChild(chip('heat', x.key, x.icon + ' ' + count(function (o) { return o.heat === x.key; }), x.label + ' on the UEX market as a whole.')); });
        if (F.mgrades.length || F.heat.length) mfilters.appendChild(h('button', { class: 'b sm', text: 'Clear', onclick: function () { F.mgrades = []; F.heat = []; drawTable(); } }));
      }
      function marketCells(o) {
        const fmt = ui.fmt;
        if (!o.r.item) return [h('td', { class: 'muted small', text: '—' }), h('td'), h('td'), h('td'), h('td')];
        if (!o.checked) return [h('td', { class: 'muted small', text: 'not checked' }), h('td'), h('td'), h('td'), h('td')];
        const t = o.stats.busiest;
        const badge = h('span', { class: 'grade g-' + o.grade, text: o.grade === 'none' ? '–' : o.grade,
          title: o.grade !== 'none' ? M.label(o.grade) + ' margin at market prices: markup x' + o.markup.toFixed(1) + ', ' + Math.round(o.marginPct) + '%, +' + fmt(Math.round(o.profit)) + ' profit per sale'
            : !t ? 'No market price on UEX yet' : !o.craft ? 'No production cost: ' + (o.craftWhy || 'no blueprint') : 'No production cost: material prices missing' });
        const heat = o.heat === 'hot' || o.heat === 'cold' ? h('span', { class: 'heat', text: ' ' + (o.heat === 'hot' ? '🔥' : '❄'), title: (o.heat === 'hot' ? 'Selling on UEX: ' : 'Not moving on UEX: ') + o.heatReason }) : null;
        return [
          h('td', { title: o.heatReason || '' }, badge, heat, market.globe(o.stats, o.r.name, o.r.listing && crafted.data.deals ? UEX.sales.windowBands(UEX.sales.forListing(o.r.listing, crafted.data.deals), L.effectiveTable(o.r.listing), UEX.pricing.STD_BANDS) : null), o.marginPct != null ? h('span', { class: 'small muted', text: ' ' + Math.round(o.marginPct) + '%' }) : null),
          h('td', { class: 'num' + (o.wtb ? ' wtb link' : ' muted'), text: String(o.wtb || 0), title: (o.wtb || 0) + ' people with a WTB (buy) listing for this item on UEX' + (o.wtb ? '. Click to see them on UEX.' : ''),
            onclick: o.wtb ? function () { market.wtbDialog({ idItem: o.r.item.id, name: o.r.name, listing: o.r.listing && o.r.listing.price > 0 ? o.r.listing : null }); } : null }),
          h('td', { class: 'num', text: t ? fmt(Math.round(t.price)) + ' @ ' + t.min + '-' + t.max : '' }),
          h('td', { class: 'num', text: o.cost ? fmt(Math.round(o.cost)) : '' }),
          h('td', { class: 'small' }, o.stats.sellers + ' listed, ' + o.stats.soldOut + ' sold out',
            h('div', { class: 'small ' + (o.stale ? 'stale' : 'muted'), text: (o.stale ? 'last known, ' : 'checked ') + ago(o.at),
              title: (o.stale ? 'Last known market facts, checked ' : 'Checked ') + new Date(o.at).toLocaleString() + (o.stale ? '. "Check the market" refreshes them.' : '') })),
        ];
      }
      /** " Market: 40 checked this session, 12 last known (oldest 3 d ago)." for the rows shown. */
      function marketNote(all) {
        const chk = all.filter(function (o) { return o.checked; }), old = chk.filter(function (o) { return o.stale; });
        if (!chk.length) return '';
        const oldest = Math.min.apply(null, old.map(function (o) { return o.at; }));
        return ' Market: ' + (chk.length - old.length) + ' checked this session' + (old.length ? ', ' + old.length + ' last known (oldest ' + ago(oldest) + ')' : '') + '.';
      }
      function drawTable() {
        body.textContent = '';
        const all = rows.filter(shown).map(mrow);
        drawMarketFilters(all);
        const list = M.sort(all.filter(function (o) {
          return (!F.mgrades.length || F.mgrades.indexOf(o.grade) >= 0) && (!F.heat.length || F.heat.indexOf(o.heat) >= 0);
        }), F.sort === 'name' ? 'name' : F.sort, F.dir);
        status.textContent = sc.owned + ' blueprints owned (Smart Citizen, ' + sc.channel + '), ' + unlisted + ' with no listing. Showing ' + list.length + '.' +
          marketNote(all) +
          (S.catalog.items.length ? '' : ' The UEX catalog is empty: sync it in Settings so the wizard can find the items.');
        list.forEach(function (o) {
          const r = o.r;
          let state, action;
          if (r.listing) {
            const live = L.isLive(r.listing);
            const lname = r.listing.label || L.stripQualitySuffix(r.listing.title);
            state = h('span', {}, h('span', { class: 'badge ' + (live ? 'ok' : ''), text: live ? 'Live' : 'Listing (not live)' }),
              lname.toLowerCase() !== r.name.toLowerCase() ? h('span', { class: 'small muted', text: ' in ' + lname }) : null);
            action = h('button', { class: 'b sm', text: 'Open', onclick: function () { S.selectedId = r.listing.id; S.nav(live ? 'live' : 'listings'); } });
          } else if (r.draft) {
            state = h('span', { class: 'badge warn', text: 'Wizard draft' });
            action = h('button', { class: 'b sm', text: 'Resume', onclick: function () { if (r.draft.d) wizard.resume(r.draft.d); else S.nav('wizard'); } });
          } else {
            state = h('span', { class: 'muted small', text: r.item ? 'None' : 'None (not in the UEX catalog by this name)' });
            action = h('button', { class: 'b sm primary', text: 'New listing', title: r.item ? 'Starts the listing wizard on ' + r.item.name : 'Starts the listing wizard with a search for this name', onclick: function () { wizard.start(r.item, r.name); } });
          }
          body.appendChild(h('tr', {},
            h('td', { text: r.name }), h('td', { text: r.type || '—' }), h('td', { text: r.size || '' }),
            h('td', {}, r.grade ? h('span', { class: 'badge' + (r.grade === 'A' ? ' ok' : ''), text: r.grade }) : ''),
            h('td', { text: r.cls }), marketCells(o), h('td', {}, state), h('td', {}, action)));
        });
        if (!list.length) body.appendChild(h('tr', {}, h('td', { colspan: 12, class: 'muted', text: 'Nothing matches.' })));
      }
    }
  }

  window.views.blueprints = view;
})();
