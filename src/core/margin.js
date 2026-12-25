/* Profit margin rating, sort and filter for the Listings / Live posts list (v1.9.13, Amr 2026-12-01).
 * UMD: Node and renderer. Local to the app only: nothing here goes into a title, description or payload.
 *
 * - Cost per item: the listing's own `unitCost` when set (what Amr paid or reckons it cost), else the production cost
 *   of a crafted listing's materials at the listed band (valuation.productionCost, passed in by the caller).
 * - Margin: profit = list price - cost, margin % = profit / price, markup = price / cost.
 * - Rating by markup, the measure the crafted pricing already uses (cost floor 1.5): A Excellent >= 5x, B Good >= 3x,
 *   C Fair >= 2x, D Thin >= 1.5x (the default cost floor), F Poor below that. Thresholds are settings.marginRatings.
 *   No cost or no price: no rating ('none'), which sorts last and has its own filter.
 * - Heat (Amr, same day): 'hot' (fire) when sales.suggest says raise the price (settings.salesRule: 2+ sales a week
 *   since the price last changed), 'cold' (snowflake) when it says lower it (21 days without a sale), 'steady'
 *   otherwise; null while the user's UEX deals are not loaded.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./pricing'));
  else { root.UEX = root.UEX || {}; root.UEX.margin = factory(root.UEX.pricing); }
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const DEFAULT_THRESHOLDS = { A: 5, B: 3, C: 2, D: 1.5 };
  const GRADES = [
    { grade: 'A', label: 'Excellent' }, { grade: 'B', label: 'Good' }, { grade: 'C', label: 'Fair' },
    { grade: 'D', label: 'Thin' }, { grade: 'F', label: 'Poor' },
  ];
  const RANK = { A: 5, B: 4, C: 3, D: 2, F: 1, none: 0 };
  const HEAT = [{ key: 'hot', icon: '🔥', label: 'Hot seller' }, { key: 'steady', icon: '·', label: 'Steady' }, { key: 'cold', icon: '❄', label: 'Not moving' }];
  const HEAT_RANK = { hot: 2, steady: 1, cold: 0 };
  /** sales.suggest direction -> heat. */
  function heatOf(direction) { return direction === 'up' ? 'hot' : direction === 'down' ? 'cold' : 'steady'; }

  function thresholds(t) {
    const out = Object.assign({}, DEFAULT_THRESHOLDS);
    if (t) Object.keys(DEFAULT_THRESHOLDS).forEach(function (k) { if (Number(t[k]) > 0) out[k] = Number(t[k]); });
    return out;
  }

  /** { cost, price, profit, marginPct, markup } or null when either is missing. */
  function of(price, cost) {
    price = Number(price); cost = Number(cost);
    if (!(price > 0) || !(cost > 0)) return null;
    return { cost: cost, price: price, profit: price - cost, marginPct: (price - cost) / price * 100, markup: price / cost };
  }

  /** 'A'..'F' for a markup, or 'none'. */
  function grade(markup, t) {
    if (!(markup > 0)) return 'none';
    t = thresholds(t);
    if (markup >= t.A) return 'A';
    if (markup >= t.B) return 'B';
    if (markup >= t.C) return 'C';
    if (markup >= t.D) return 'D';
    return 'F';
  }
  function label(g) { const x = GRADES.find(function (o) { return o.grade === g; }); return x ? x.label : 'No cost data'; }

  /** Cost per item for a listing: own unitCost first, else the computed production cost. source: 'own' | 'crafted' | null. */
  function costOf(l, productionCost) {
    if (Number(l && l.unitCost) > 0) return { cost: Number(l.unitCost), source: 'own' };
    if (Number(productionCost) > 0) return { cost: Number(productionCost), source: 'crafted' };
    return { cost: null, source: null };
  }

  /** A row for the list: { l, price, cost, costSource, costComplete, profit, marginPct, markup, grade, category, name }. */
  function row(l, o) {
    o = o || {};
    const c = costOf(l, o.productionCost);
    // a cost with material prices missing is only a lower bound, so it gives no margin or grade (Amr 2026-12-25)
    const m = c.source === 'crafted' && o.costComplete === false ? null : of(l.price, c.cost);
    return {
      l: l, name: String(l.label || l.title || '').toLowerCase(), price: Number(l.price) > 0 ? Number(l.price) : null,
      cost: c.cost, costSource: c.source, costComplete: c.source === 'crafted' ? o.costComplete !== false : true,
      profit: m ? m.profit : null, marginPct: m ? m.marginPct : null, markup: m ? m.markup : null,
      grade: grade(m && m.markup, o.thresholds), category: o.category || '', salesPerWeek: o.salesPerWeek != null ? o.salesPerWeek : null,
      expires: o.expires || null, heat: o.heat || null, heatReason: o.heatReason || '',
      attention: !!o.attention, attentionReason: o.attentionReason || '', wtb: o.wtb != null ? o.wtb : null, marketStats: o.marketStats || null,
    };
  }

  const SORTS = [
    { key: 'list', label: 'List order' },
    { key: 'rating', label: 'Margin rating' },
    { key: 'marginPct', label: 'Margin %' },
    { key: 'profit', label: 'Profit per sale' },
    { key: 'markup', label: 'Markup' },
    { key: 'price', label: 'Price' },
    { key: 'cost', label: 'Cost' },
    { key: 'wtb', label: 'Demand (WTB)' },
    { key: 'heat', label: 'Hot to cold' },
    { key: 'sales', label: 'Sales a week' },
    { key: 'category', label: 'Category' },
    { key: 'name', label: 'Name' },
    { key: 'expires', label: 'Expires soonest' },
  ];
  function value(r, key) {
    switch (key) {
      case 'rating': return r.grade === 'none' ? null : RANK[r.grade] * 1e6 + (r.markup || 0); // ties by markup
      case 'sales': return r.salesPerWeek;
      case 'heat': return r.heat ? HEAT_RANK[r.heat] * 1e6 + (r.salesPerWeek || 0) : null;
      case 'category': return r.category ? r.category.toLowerCase() : null;
      default: return r[key] == null ? null : r[key];
    }
  }
  /** Sorted copy. dir 'desc' (default) or 'asc'; rows with no value always go last; ties keep list order. Text keys
   *  (name, category) and expires read ascending by default, so 'desc' on them is A→Z / soonest first. */
  function sort(rows, key, dir) {
    if (!key || key === 'list') return rows.slice();
    const textual = key === 'name' || key === 'category' || key === 'expires';
    const sign = (dir === 'asc') !== textual ? 1 : -1;
    return rows.map(function (r, i) { return { r: r, i: i, v: value(r, key) }; }).sort(function (a, b) {
      if (a.v == null || b.v == null) return a.v == null && b.v == null ? a.i - b.i : a.v == null ? 1 : -1;
      if (a.v < b.v) return -sign; if (a.v > b.v) return sign;
      return a.i - b.i;
    }).map(function (x) { return x.r; });
  }

  /** f = { grades: ['A','B',…,'none'] (empty = all), heat: ['hot','steady','cold'] (empty = all), attention: only "!" rows, category: '' | name }. */
  function filter(rows, f) {
    f = f || {};
    const gs = f.grades && f.grades.length ? f.grades : null, hs = f.heat && f.heat.length ? f.heat : null;
    return rows.filter(function (r) {
      if (gs && gs.indexOf(r.grade) < 0) return false;
      if (hs && hs.indexOf(r.heat) < 0) return false;
      if (f.attention && !r.attention) return false;
      if (f.wtbOnly && !(r.wtb > 0)) return false;
      if (f.category && r.category !== f.category) return false;
      return true;
    });
  }

  /** Short text for the list: "B Good · 62% · +1,200,000 profit (x2.6)". */
  function text(r, fmt) {
    fmt = fmt || function (n) { return Math.round(n).toLocaleString('en-US'); };
    if (r.grade === 'none') return !r.price ? 'no price' : r.cost && !r.costComplete ? 'cost incomplete' : 'no cost data';
    return r.grade + ' ' + label(r.grade) + ' · ' + Math.round(r.marginPct) + '% · ' + (r.profit >= 0 ? '+' : '') + fmt(r.profit) + ' profit';
  }

  // ---------------------------------------------------------------- the whole UEX market for an item (v1.9.14)
  // UEX's public listings hide views and negotiations (always 0), so demand is read from what is public: listings
  // other sellers marked sold out, open buy orders, and the price trend (tier averages, this week vs this month).
  const DAY = 86400000;
  function med(xs) { const a = xs.slice().sort(function (x, y) { return x - y; }), n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : null; }
  const BANDS = [{ min: 0, max: 499 }, { min: 500, max: 599 }, { min: 600, max: 699 }, { min: 700, max: 799 },
    { min: 800, max: 899 }, { min: 900, max: 949 }, { min: 950, max: 1000 }]; // UEX quality_tier 1..7 (pricing.STD_BANDS)
  const DEFAULT_MARKET_RULE = { hotSellThrough: 0.1, coldSellThrough: 0.02, hotBuyOrders: 2, trendPct: 10, aboveMarketPct: 15, stuckDays: 7 };

  /**
   * Market facts for one item from raw UEX /marketplace_listings rows (both operations) and its tier averages
   * ([{ tier, avg, week, month, count }]). The user's own listings (username me) are left out. Returns
   * { sellers, buyOrders, soldOut, listingWeeks, sellThrough (sold-out listings per listing-week), trend (week / month
   * - 1, from the tier with most listings), tiers: [{ tier, min, max, price, count }] }.
   */
  function marketStats(rows, tiers, o) {
    o = o || {};
    const now = o.now || Date.now(), me = String(o.me || '').toLowerCase();
    const mine = function (r) { return me && String(r.user_username || '').toLowerCase() === me; };
    const sell = (rows || []).filter(function (r) { return r.operation !== 'buy' && !mine(r) && (!r.currency || r.currency === 'UEC'); });
    const buy = (rows || []).filter(function (r) { return r.operation === 'buy' && !mine(r); });
    const weeks = sell.reduce(function (t, r) { const at = Number(r.date_added) * 1000; return t + Math.max(1, at > 0 ? (now - at) / DAY : 1) / 7; }, 0);
    const soldOut = sell.filter(function (r) { return Number(r.is_sold_out) === 1; }).length;
    const ts = (tiers || []).filter(function (t) { return t.tier >= 1 && t.tier <= 7; }).map(function (t) {
      const b = BANDS[t.tier - 1];
      return { tier: t.tier, min: b.min, max: b.max, price: t.month || t.avg || t.week || null, week: t.week || null, month: t.month || null, count: t.count || 0 };
    }).filter(function (t) { return t.price > 0; }).sort(function (a, b) { return a.tier - b.tier; });
    const busiest = ts.filter(function (t) { return t.tier >= 2; }).slice().sort(function (a, b) { return b.count - a.count || a.tier - b.tier; })[0] || null;
    // 30-day prices by quality band (the globe): listed = other sellers' listings put up in the window; sold = those of
    // them marked sold out (UEX publishes no sale prices, so a sold-out listing's asking price stands in). Quality from
    // o.quality(row) (the field, else parsed from the title); rows without one are left out, like everywhere else.
    const since = now - (o.windowDays || 30) * DAY;
    const recent = sell.filter(function (r) { const at = Number(r.date_added) * 1000; return at > 0 && at >= since && Number(r.price) > 0; });
    const qOf = o.quality || function (r) { return Number(r.quality) || 0; };
    const sum = function (xs) { return xs.length ? { n: xs.length, mean: xs.reduce(function (t, x) { return t + x; }, 0) / xs.length, median: med(xs) } : { n: 0, mean: null, median: null }; };
    const bandsOut = BANDS.map(function (b) {
      const inB = recent.filter(function (r) { const q = qOf(r); return q >= b.min && q <= b.max; }).map(function (r) { return { p: Number(r.price), sold: Number(r.is_sold_out) === 1 }; });
      return { min: b.min, max: b.max, listed: sum(inB.map(function (x) { return x.p; })), sold: sum(inB.filter(function (x) { return x.sold; }).map(function (x) { return x.p; })) };
    });
    const unrated = recent.filter(function (r) { return !(qOf(r) > 0); }).length;
    return {
      sellers: sell.length, buyOrders: buy.length, soldOut: soldOut, listingWeeks: weeks,
      // demand: how many different people have a WTB (buy) listing up for it
      buyers: buy.map(function (r, i) { return String(r.user_username || r.user_name || '#' + i).toLowerCase(); }).filter(function (u, i, a) { return a.indexOf(u) === i; }).length,
      // the WTB listings themselves, for the WTB dialog (v1.9.29): price 0 = no price given (negotiable)
      wtb: buy.map(function (r) {
        return { user: String(r.user_username || r.user_name || ''), price: Number(r.price) || 0, currency: r.currency || 'UEC', unit: r.unit || '',
          quality: qOf(r) > 1 ? qOf(r) : 0, title: String(r.title || ''), description: String(r.description || '').slice(0, 400),
          url: r.slug ? 'https://uexcorp.space/marketplace/item/info/' + r.slug + '/' : '', added: Number(r.date_added) || 0 };
      }),
      sellThrough: sell.length ? soldOut / weeks : null,
      trend: busiest && busiest.week && busiest.month ? busiest.week / busiest.month - 1 : null,
      tiers: ts, busiest: busiest,
      window: { days: o.windowDays || 30, bands: bandsOut, listings: recent.length, unrated: unrated },
    };
  }

  /** 'hot' | 'steady' | 'cold' | null (no market) for marketStats, with the reason. */
  function marketHeat(st, rule) {
    rule = Object.assign({}, DEFAULT_MARKET_RULE, rule || {});
    if (!st || (!st.sellers && !st.buyOrders)) return { heat: null, reason: 'Nobody else lists it on UEX' };
    const bits = [st.sellers + ' other listing(s), ' + st.soldOut + ' sold out'];
    if (st.buyOrders) bits.push(st.buyOrders + ' buy order(s)');
    if (st.trend != null && Math.abs(st.trend * 100) >= rule.trendPct) bits.push('prices ' + (st.trend > 0 ? 'up ' : 'down ') + Math.round(Math.abs(st.trend) * 100) + '% this week');
    const reason = bits.join(', ');
    if (st.buyOrders >= rule.hotBuyOrders || (st.sellThrough != null && st.sellThrough >= rule.hotSellThrough) ||
      (st.trend != null && st.trend * 100 >= rule.trendPct && st.soldOut > 0)) return { heat: 'hot', reason: reason };
    if (st.sellers >= 3 && st.listingWeeks / st.sellers >= 3 && (st.sellThrough || 0) < rule.coldSellThrough && !st.buyOrders) return { heat: 'cold', reason: reason };
    return { heat: 'steady', reason: reason };
  }

  /** The market tier for a quality band ({ min, max }): the tier containing its middle, or null. */
  function tierFor(st, band) {
    if (!st || !band) return null;
    const mid = (band.min + band.max) / 2;
    return st.tiers.find(function (t) { return mid >= t.min && mid <= t.max; }) || null;
  }

  /**
   * "!" for a listing of yours that should be selling but is not: no sale since its price last changed for at least
   * rule.stuckDays, while the item sells for others (market heat hot, or some of their listings sold out) or your price
   * sits rule.aboveMarketPct over the market average for your listed band. sales = sales.stats(...) for the listing.
   * Returns { flag: bool, reason }.
   */
  function attention(o, rule) {
    rule = Object.assign({}, DEFAULT_MARKET_RULE, rule || {});
    const s = o.sales, st = o.market;
    if (!s || !st || s.sold > 0 || s.days < rule.stuckDays) return { flag: false, reason: '' };
    const mh = marketHeat(st, rule), t = tierFor(st, o.band);
    const above = t && o.price > 0 ? o.price / t.price - 1 : null;
    const sells = mh.heat === 'hot' || st.soldOut > 0;
    const pricey = above != null && above * 100 >= rule.aboveMarketPct;
    if (!sells && !pricey) return { flag: false, reason: '' };
    const why = ['No sale in ' + Math.round(s.days) + ' days at this price'];
    if (sells) why.push('while the item sells for others (' + mh.reason + ')');
    if (pricey) why.push('and you are ' + Math.round(above * 100) + '% above the market average for ' + t.min + '-' + t.max + ' (' + Math.round(t.price).toLocaleString('en-US') + ')');
    else if (above != null) why.push('your price is ' + (above >= 0 ? Math.round(above * 100) + '% above' : Math.round(-above * 100) + '% below') + ' the market average for ' + t.min + '-' + t.max);
    why.push('so check the price, title or photos');
    return { flag: true, reason: why.join(', ') + '.' };
  }

  /**
   * Global margin for an item you could craft: the market price of the tier most listed (500 and up) against the
   * production cost at that tier's lowest quality. costAt(q) -> { total, complete }. Returns { tier, price, cost,
   * complete, ...of() } or null.
   */
  function marketMargin(st, costAt) {
    const t = st && st.busiest;
    if (!t || !costAt) return null;
    const c = costAt(t.min);
    const m = c && c.complete === false ? null : of(t.price, c && c.total);
    return m ? Object.assign({ tier: t, complete: true }, m) : { tier: t, price: t.price, cost: null };
  }

  /**
   * WTB offers worth answering (Amr 2026-12-04: hide lowballs). An offer is kept when it gives no price (0: negotiable,
   * often with the price in its text) or is at least minPct % of your price for it: the band price for its stated
   * quality when it has one and you have a table, else your list price. Without a price of yours everything is kept.
   * o = { price, table, step, minPct (default 80) }. Returns { shown, hidden, buyers (distinct users shown) }, each offer
   * with ref (your price it was compared with) and pct (offer / ref x 100, null without either).
   */
  const DEFAULT_WTB_MIN_PCT = 80;
  function wtbOffers(list, o) {
    o = o || {};
    const minPct = o.minPct != null && o.minPct >= 0 ? Number(o.minPct) : DEFAULT_WTB_MIN_PCT, price = Number(o.price) || 0;
    const bp = o.table && price > 0 ? P.bandPrices(o.table, price, o.step) : null;
    const shown = [], hidden = [];
    (list || []).forEach(function (w) {
      let ref = price;
      if (bp && w.quality > 1) { const i = P.bandForQuality(o.table, w.quality); if (i >= 0 && bp[i] > 0) ref = bp[i]; }
      const x = Object.assign({}, w, { ref: ref || null, pct: ref > 0 && w.price > 0 ? w.price / ref * 100 : null });
      (w.price <= 0 || !(ref > 0) || x.pct >= minPct ? shown : hidden).push(x);
    });
    const byOffer = function (a, b) { return (b.pct == null ? 1e9 : b.pct) - (a.pct == null ? 1e9 : a.pct) || b.added - a.added; };
    shown.sort(byOffer); hidden.sort(byOffer);
    const buyers = shown.map(function (w) { return w.user.toLowerCase(); }).filter(function (u, i, a) { return a.indexOf(u) === i; }).length;
    return { shown: shown, hidden: hidden, buyers: buyers, minPct: minPct };
  }

  return { DEFAULT_WTB_MIN_PCT, wtbOffers, DEFAULT_THRESHOLDS, GRADES, RANK, HEAT, heatOf, SORTS, thresholds, of, grade, label, costOf, row, sort, filter, text,
    DEFAULT_MARKET_RULE, marketStats, marketHeat, tierFor, attention, marketMargin };
});
