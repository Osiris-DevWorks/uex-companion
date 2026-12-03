/* How a listing sells at its current price, from the user's UEX negotiations (GET /marketplace_negotiations).
 * UMD: Node and renderer (needs listing.js loaded first).
 *
 * A negotiation has no status field. Read from 371 real ones (2026-11-28): the seller's side is
 * is_listing_advertiser = 1; it closed when date_closed (seller) or date_closed_client (buyer) is set; deal_value is
 * the agreed value, set by the paying side on close and null otherwise; date_hidden / date_hidden_client mean a side
 * abandoned it. Amr's rules: a closed negotiation is a sale, confirmed when it has a deal value and unconfirmed
 * without one; sales are counted since the listing's price last changed; sales pace suggests the user's multiplier.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./listing'));
  else { root.UEX = root.UEX || {}; root.UEX.sales = factory(root.UEX.listing); }
})(typeof self !== 'undefined' ? self : this, function (L) {
  'use strict';

  const DAY = 86400000;
  // Starting rule (Amr approved 2026-11-28; editable in Settings as settings.salesRule).
  const DEFAULT_RULE = { fastPerWeek: 2, upPct: 10, staleDays: 21, downPct: 10 };

  const num = function (v) { const n = Number(v); return isFinite(n) ? n : 0; };
  const ms = function (sec) { return num(sec) * 1000; };

  /** One negotiation in the app's terms: { id, idListing, title, slug, price, dealValue, opened, closedAt, state }
   *  where state is 'sold' | 'unconfirmed' | 'abandoned' | 'open'; null for deals where the user is the buyer. */
  function normalize(n) {
    if (Number(n.is_listing_advertiser) !== 1) return null;
    const closedAt = Math.max(ms(n.date_closed), ms(n.date_closed_client));
    const deal = n.deal_value == null ? null : num(n.deal_value) || null;
    const hidden = ms(n.date_hidden) || ms(n.date_hidden_client);
    const state = closedAt ? (deal ? 'sold' : 'unconfirmed') : hidden ? 'abandoned' : 'open';
    return { id: Number(n.id), idListing: Number(n.id_listing), title: String(n.listing_title || ''), slug: String(n.listing_slug || ''),
      price: num(n.price) || null, dealValue: deal, opened: ms(n.date_added), closedAt: closedAt || 0, state: state };
  }

  const key = function (t) { return String(L.stripQualitySuffix(t || '')).toLowerCase().replace(/[^a-z0-9]/g, ''); };
  /** The negotiations that belong to a listing: by its posted UEX ids, else (posts made before the app tracked them,
   *  or outside it) by title with the quality suffix ignored. */
  function forListing(l, deals) {
    const ids = {}; (l.posted || []).forEach(function (p) { if (p.id_listing) ids[Number(p.id_listing)] = true; });
    const k = key(l.title || l.label);
    return deals.filter(function (d) { return d && (ids[d.idListing] || (k && key(d.title) === k)); });
  }

  /** When the listing's price last changed (ms): the oldest post in the newest run of posts at the current price,
   *  or null when it has never been posted at this price. */
  function priceSince(l) {
    const posts = (l.posted || []).filter(function (p) { return p.production !== false && p.date; })
      .sort(function (a, b) { return Date.parse(b.date) - Date.parse(a.date); });
    let since = null;
    for (let i = 0; i < posts.length; i++) {
      if (Number(posts[i].price) !== Number(l.price)) break;
      since = Date.parse(posts[i].date);
    }
    return since;
  }

  /** The band a deal was most likely for: the band whose asking price at the time (the negotiation's start price,
   *  the list price then, x the band's multiplier) is nearest the deal value on a log scale. Returns
   *  { index, label, asking } or null. */
  function bandOf(d, table) {
    if (!table || !d.dealValue || !(d.price > 0)) return null;
    let best = null;
    table.bands.forEach(function (b, i) {
      if (b.negotiable || !(b.mult > 0)) return;
      const asking = d.price * b.mult, gap = Math.abs(Math.log(d.dealValue / asking));
      if (!best || gap < best.gap) best = { index: i, label: b.label || (b.min + '-' + b.max), asking: asking, gap: gap };
    });
    if (best) delete best.gap;
    return best;
  }

  /**
   * Your closed deals in the last `days` (default 30) by quality band, for the globe: UEX shows nobody else's deals,
   * so this is the only real sale-price data. Confirmed deals (with a deal value) go to the band bandOf picks, folded
   * into `bands` ([{ min, max }], the standard ranges); without a table they land in `unknown`. Returns
   * { days, bands: [{ min, max, n, mean, median }], unknown: { n, mean, median }, unconfirmed (closed, no value) }.
   */
  function windowBands(deals, table, bands, now, days) {
    now = now || Date.now(); days = days || 30;
    const since = now - days * DAY;
    const closed = (deals || []).filter(function (d) { return d && d.closedAt >= since && (d.state === 'sold' || d.state === 'unconfirmed'); });
    const stat = function (xs) {
      const a = xs.slice().sort(function (x, y) { return x - y; }), n = a.length;
      return { n: n, mean: n ? a.reduce(function (t, x) { return t + x; }, 0) / n : null, median: n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : null };
    };
    const per = bands.map(function () { return []; }), unknown = [];
    closed.filter(function (d) { return d.state === 'sold'; }).forEach(function (d) {
      const b = bandOf(d, table), tb = b && table.bands[b.index];
      const i = tb ? bands.findIndex(function (s) { const mid = (tb.min + tb.max) / 2; return mid >= s.min && mid <= s.max; }) : -1;
      (i >= 0 ? per[i] : unknown).push(d.dealValue);
    });
    return { days: days, bands: bands.map(function (s, i) { return Object.assign({ min: s.min, max: s.max }, stat(per[i])); }),
      unknown: stat(unknown), unconfirmed: closed.filter(function (d) { return d.state === 'unconfirmed'; }).length };
  }

  /**
   * Sales since `since` (ms; null = all time): { since, days, sold, confirmed, unconfirmed, open, abandoned, chats,
   * perWeek, lastSale (ms|null), avgRatio (mean deal value / that band's asking price, confirmed sales; needs
   * `table`), byBand: { label: count } }.
   */
  function stats(deals, since, now, table) {
    now = now || Date.now();
    const inWin = deals.filter(function (d) { return since == null || (d.closedAt || d.opened) >= since; });
    const sold = inWin.filter(function (d) { return d.state === 'sold' || d.state === 'unconfirmed'; });
    const confirmed = sold.filter(function (d) { return d.state === 'sold'; });
    const byBand = {}, ratios = [];
    confirmed.forEach(function (d) {
      const b = bandOf(d, table);
      if (!b) return;
      byBand[b.label] = (byBand[b.label] || 0) + 1;
      ratios.push(d.dealValue / b.asking);
    });
    const start = since != null ? since : inWin.reduce(function (m, d) { return Math.min(m, d.opened || now); }, now);
    const days = Math.max(1, (now - start) / DAY);
    return {
      since: since, days: days, sold: sold.length, confirmed: confirmed.length, unconfirmed: sold.length - confirmed.length,
      open: inWin.filter(function (d) { return d.state === 'open'; }).length,
      abandoned: inWin.filter(function (d) { return d.state === 'abandoned'; }).length, chats: inWin.length,
      perWeek: sold.length / days * 7,
      lastSale: sold.reduce(function (m, d) { return Math.max(m, d.closedAt); }, 0) || null,
      avgRatio: ratios.length ? ratios.reduce(function (a, b) { return a + b; }, 0) / ratios.length : null,
      byBand: byBand,
    };
  }

  /** The multiplier the sales pace suggests: { mult, direction: 'up'|'down'|'', reason }. Fast: at least
   *  rule.fastPerWeek sales a week, over at least a week. Stalled: no sale for rule.staleDays at this price. */
  function suggest(s, current, rule) {
    rule = Object.assign({}, DEFAULT_RULE, rule || {});
    current = current > 0 ? current : 1;
    const round = function (x) { return Math.round(x * 100) / 100; };
    const quiet = s.lastSale ? (Date.now() - s.lastSale) / DAY : s.days;
    if (s.days >= 7 && s.perWeek >= rule.fastPerWeek) {
      return { mult: round(current * (1 + rule.upPct / 100)), direction: 'up', reason: 'Moving fast: ' + s.sold + ' sales in ' + Math.round(s.days) + ' days' };
    }
    if (s.days >= rule.staleDays && quiet >= rule.staleDays) {
      return { mult: round(current * (1 - rule.downPct / 100)), direction: 'down', reason: 'No sale in ' + Math.round(quiet) + ' days at this price' };
    }
    return { mult: current, direction: '', reason: '' };
  }

  /** Short summary for lists, e.g. "5 in 16 d". */
  function short(s) { return s.sold + ' in ' + Math.round(s.days) + ' d'; }

  return { DEFAULT_RULE, normalize, forListing, priceSince, bandOf, stats, suggest, short, windowBands };
});
