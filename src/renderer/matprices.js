/* What crafting materials sell for between players on UEX (Amr 2026-12-25: the M7A Cannon showed a 71,407 cost and a
 * x98 markup because its Hadanite and Dolivine had no price). One shared copy of every material's UEX listings, used by
 * the crafted production cost everywhere and by an order's Materials needed, so both show the same numbers.
 * The price for a quality is core deals.matPrice. Kept in localStorage, so a restart starts from the last known
 * listings while fresh ones load. */
(function () {
  'use strict';
  const D = UEX.deals, KEY = 'uex.matrows', DAY = 86400000;
  const MAX_AGE = 6 * 3600000; // background loads refetch listings older than this
  let store = { names: {}, rows: {} }; // names: { lower-case material: UEX item id }, rows: { id: { at, rows } }
  try { const v = JSON.parse(localStorage.getItem(KEY)); if (v && v.names && v.rows) store = v; } catch (e) { /* start empty */ }
  const tried = {};    // lower-case material: true once looked up in this session, found or not
  const inflight = {}; // item id: promise
  let memo = {};       // priced results, dropped when any listing changes
  const low = function (s) { return String(s || '').toLowerCase().trim(); };
  function save() { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* full: memory only */ } }

  let commoditiesLoad = null;
  /** The UEX catalog item for a material name, loading the Commodities category once if the catalog lacks it. */
  async function item(name) {
    const base = (S.catalog && S.catalog.items) || [];
    const it = D.materialItem(name, base);
    if (it || !bridge.catalogItemsFor || base.some(function (i) { return Number(i.id_category) === 36; })) return it;
    if (!commoditiesLoad) commoditiesLoad = bridge.catalogItemsFor({ idCategory: 36 }).then(function (r) { return r.ok ? r.data : []; }, function () { return []; });
    return D.materialItem(name, base.concat(await commoditiesLoad));
  }
  /** Other players' listings of one material, at most maxAge ms old: { rows } or { error } ({ rows, error } when a
   *  refresh failed and older ones are used). */
  async function listings(name, maxAge) {
    const it = await item(name);
    if (!it) { tried[low(name)] = true; return { error: 'not in the UEX catalog' }; }
    const had = store.rows[it.id];
    if (had && Date.now() - had.at < maxAge) { store.names[low(name)] = it.id; tried[low(name)] = true; return { rows: had.rows }; }
    if (!inflight[it.id]) {
      inflight[it.id] = (bridge.materialPrices ? bridge.materialPrices({ idItem: it.id }) : Promise.resolve({ ok: false, error: 'not available' })).then(function (r) {
        delete inflight[it.id];
        if (!r.ok) return { error: 'could not read UEX listings: ' + r.error };
        // only what matPrice can use, so the saved copy stays small
        const rows = r.data.filter(function (x) { return x.price > 1 && !(x.updated && Date.now() - x.updated > 31 * DAY); }).map(function (x) {
          return { title: x.title, op: x.op, soldOut: x.soldOut, price: x.price, currency: x.currency, unit: x.unit, quality: x.quality, updated: x.updated };
        });
        store.rows[it.id] = { at: Date.now(), rows: rows }; memo = {};
        return { rows: rows };
      }, function (e) { delete inflight[it.id]; return { error: e.message }; });
    }
    const r = await inflight[it.id];
    store.names[low(name)] = it.id; tried[low(name)] = true; save();
    return r.error && had ? { rows: had.rows, error: r.error } : r;
  }
  function materialsOf(craft) {
    const c = craft || {};
    return (c.materials && c.materials.length ? c.materials : c.slots || []).map(function (m) { return m.material; }).filter(Boolean);
  }
  function known(name) { return tried[low(name)] || store.names[low(name)] != null; }
  /** Loads the listings of these materials one after the other, so other UEX lookups are not held up. Returns the errors. */
  async function load(names, maxAge) {
    const seen = {}, errs = [];
    for (const n of names) {
      if (!n || seen[low(n)]) continue;
      seen[low(n)] = true;
      const r = await listings(n, maxAge == null ? MAX_AGE : maxAge);
      if (r.error && r.error !== 'not in the UEX catalog') errs.push(n + ' prices: ' + r.error);
    }
    return errs;
  }
  /** Player-market price of a material at quality q in the blueprint's unit: a deals.matPrice result ({ avg, … } or
   *  { none }), or { pending: true } while its listings have not been read yet. */
  function price(name, q, unit) {
    const id = store.names[low(name)];
    if (id == null || !store.rows[id]) return tried[low(name)] ? { none: 'no UEX listings read' } : { pending: true };
    const k = id + '|' + (Number(q) || 0) + '|' + unit;
    return memo[k] || (memo[k] = D.matPrice(store.rows[id].rows, q, unit));
  }
  /** null when every material of these blueprints was looked up, else a promise that settles once they are. */
  function ensure(crafts) {
    const miss = [].concat.apply([], crafts.map(materialsOf)).filter(function (n) { return !known(n); });
    return miss.length ? load(miss) : null;
  }

  window.matprices = { listings: listings, load: load, price: price, ensure: ensure, materialsOf: materialsOf };
})();
