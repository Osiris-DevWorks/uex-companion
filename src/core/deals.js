/* Deals tab: the user's open UEX negotiations and their messages (GET /marketplace_negotiations,
 * GET/POST /marketplace_negotiations_messages; all need the secret key). UMD: Node and renderer.
 *
 * What the API allows (docs checked 2026-12-02): list deals, read a deal's messages, post a message. There is no
 * endpoint to accept, close, abort or set a deal value: those stay on the UEX website ("Open chat on UEX").
 * A deal is open while neither side closed it (date_closed / date_closed_client) or aborted it (date_hidden /
 * date_hidden_client; UEX stops taking replies then). Messages with a non-null `event` are UEX's own events.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.UEX = root.UEX || {}; root.UEX.deals = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const num = function (v) { const n = Number(v); return isFinite(n) ? n : 0; };
  const ms = function (sec) { return num(sec) * 1000; };
  const LISTING_URL = 'https://uexcorp.space/marketplace/item/info/';
  // The deal's chat page on the website. Inferred: /marketplace/negotiate/… sends a signed-out visitor to the
  // login page, which no other path tried does. Not yet confirmed against a real deal link.
  const CHAT_URL = 'https://uexcorp.space/marketplace/negotiate/hash/';
  const INBOX_URL = 'https://uexcorp.space/marketplace/home/negotiations/';

  /** One negotiation in the Deals tab's terms. role: 'seller' when the user posted the listing, else 'buyer'. */
  function normalize(n) {
    const seller = Number(n.is_listing_advertiser) === 1;
    const closedAt = Math.max(ms(n.date_closed), ms(n.date_closed_client));
    const abortedAt = Math.max(ms(n.date_hidden), ms(n.date_hidden_client));
    return {
      id: Number(n.id), hash: String(n.hash || ''), idListing: Number(n.id_listing) || 0,
      title: String(n.listing_title || ''), slug: String(n.listing_slug || ''),
      role: seller ? 'seller' : 'buyer',
      me: String((seller ? n.advertiser_username : n.client_username) || ''),
      other: String((seller ? n.client_name || n.client_username : n.advertiser_name || n.advertiser_username) || ''),
      otherUsername: String((seller ? n.client_username : n.advertiser_username) || ''),
      price: num(n.price) || null, unit: String(n.unit || ''), currency: String(n.currency || ''),
      dealValue: n.deal_value == null ? null : num(n.deal_value) || null,
      opened: ms(n.date_added), modified: ms(n.date_modified) || ms(n.date_added),
      closedAt: closedAt, abortedAt: abortedAt,
      state: closedAt ? 'closed' : abortedAt ? 'aborted' : 'open',
    };
  }

  /** Open deals, newest activity first. */
  function openDeals(rows) {
    return (rows || []).map(normalize).filter(function (d) { return d.state === 'open'; })
      .sort(function (a, b) { return b.modified - a.modified; });
  }

  /** Deals whose listing is gone from UEX left out (Amr 2026-12-17): the website's negotiations page hides a deal once
   *  its listing is deleted, but GET /marketplace_negotiations still reports it as open, so the app listed deals UEX
   *  shows as 0. gone: { id_listing: true } for listings UEX no longer returns; listings not checked (or whose check
   *  failed) stay in. */
  function withoutGone(deals, gone) {
    if (!gone) return deals || [];
    return (deals || []).filter(function (d) { return !(d.idListing && gone[d.idListing]); });
  }

  /** Messages oldest first: { id, text, event, from, fromName, mine, at, readAt }. */
  function messages(rows, me) {
    const meL = String(me || '').toLowerCase();
    return (rows || []).map(function (m) {
      const from = String(m.user_username || '');
      return { id: Number(m.id), text: m.message == null ? '' : String(m.message), event: m.event || null,
        from: from, fromName: String(m.user_name || from), mine: !!meL && from.toLowerCase() === meL,
        at: ms(m.date_added), readAt: ms(m.date_read) };
    }).sort(function (a, b) { return a.at - b.at || a.id - b.id; });
  }

  /** Whose move it is: 'you' when the last real message came from the other side, 'them' when it was yours,
   *  'new' when nobody wrote yet, null without messages loaded. */
  function turn(msgs) {
    if (!msgs) return null;
    const real = msgs.filter(function (m) { return !m.event && m.text; });
    if (!real.length) return 'new';
    return real[real.length - 1].mine ? 'them' : 'you';
  }

  /** Messages from the other side not read yet (date_read 0). */
  function unread(msgs) {
    return (msgs || []).filter(function (m) { return !m.mine && !m.event && m.text && !m.readAt; }).length;
  }

  /** Time (ms) of the other side's last real message, or 0. */
  function lastTheirsAt(msgs) {
    for (let i = (msgs || []).length - 1; i >= 0; i--) { const m = msgs[i]; if (!m.mine && !m.event && m.text) return m.at; }
    return 0;
  }

  /** Inbox order: deals waiting on you first, then new ones, then the rest; newest activity first within each.
   *  readMarks ({ id: time of their last message when you marked the deal read }, Amr 2026-12-09): a deal that is your
   *  turn but marked read is 'read' (no "Your turn", not counted, no unread) until the other side writes again. */
  function inbox(deals, msgsById, readMarks) {
    const rank = { you: 0, new: 1, them: 2, read: 2 };
    return deals.map(function (d) {
      const m = msgsById ? msgsById[d.id] : null;
      let t = turn(m), u = unread(m);
      if (t === 'you' && readMarks && readMarks[d.id] && lastTheirsAt(m) <= readMarks[d.id]) { t = 'read'; u = 0; }
      return Object.assign({}, d, { turn: t, unread: u, last: m && m.length ? m[m.length - 1] : null });
    }).sort(function (a, b) {
      const ra = rank[a.turn] != null ? rank[a.turn] : 3, rb = rank[b.turn] != null ? rank[b.turn] : 3;
      return ra - rb || b.modified - a.modified;
    });
  }

  /** The app listing a deal is about: by posted UEX id, else by the same slug. */
  function listingFor(d, listings) {
    return (listings || []).find(function (l) {
      return (l.posted || []).some(function (p) { return (p.id_listing && Number(p.id_listing) === d.idListing) || (d.slug && p.slug === d.slug); });
    }) || null;
  }

  function chatUrl(d) { return d.hash ? CHAT_URL + encodeURIComponent(d.hash) + '/' : INBOX_URL; }
  function listingUrl(d) { return d.slug ? LISTING_URL + encodeURIComponent(d.slug) + '/' : ''; }

  /** The POST body for a reply. Throws on an empty message. */
  function replyPayload(d, text, production) {
    const message = String(text || '').trim();
    if (!message) throw new Error('The message is empty.');
    if (message.length > 65535) throw new Error('The message is over UEX’s 65,535 character limit.');
    const body = { message: message, is_production: production === false ? 0 : 1 };
    if (d.hash) body.hash = d.hash; else body.id_negotiation = Number(d.id);
    return body;
  }

  /** The tier prices a UEX listing advertises in its description, as this app writes them ("Rare (7xx): 3,000,000 aUEC",
   *  "Rare (700-799): …", "… : negotiable"): { price, tiers: [{ min, max, price (null = negotiable), ref }] } with
   *  the bounds inclusive, 95x+ up to 1000. null when it lists no prices. */
  function advertised(row) {
    const RANGE = '(Below \\d{1,2}xx|\\d{1,3}x{1,2}(?:-\\d{1,3}x{1,2}|\\+)?|\\d{1,4}-\\d{1,4}|\\d{3,4}\\+?)';
    const line = new RegExp('^(?:[^:(]*\\()?' + RANGE + '\\)?: (?:([\\d,]+) \\S+|(negotiable))(?: \\(.*\\))?$');
    const lo = function (t) { return Number(t.replace(/x/g, '0')); }, hi = function (t) { return Number(t.replace(/x/g, '9')); };
    const list = Number(row && row.price) || 0, tiers = [];
    String((row && row.description) || '').split(/\r?\n/).forEach(function (text) {
      const m = line.exec(text.trim()); if (!m) return;
      const r = m[1], ends = r.split('-');
      const min = /^Below/.test(r) ? 0 : lo(ends[0].replace('+', '')), max = /^Below/.test(r) ? lo(r.slice(6)) - 1 : /\+$/.test(r) ? 1000 : hi(ends[ends.length - 1]);
      const price = m[2] ? Number(m[2].replace(/,/g, '')) : null;
      if (max < min || tiers.some(function (t) { return t.min === min; })) return;
      tiers.push({ min: min, max: max === 999 ? 1000 : max, price: price > 0 ? price : null });
    });
    if (!list || !tiers.some(function (t) { return t.price; })) return null;
    // a range written as a tier can reach into the next band ("9xx" before "980+"): each ends where the next begins
    tiers.sort(function (a, b) { return a.min - b.min; });
    tiers.forEach(function (t, i) { if (tiers[i + 1]) t.max = Math.min(t.max, tiers[i + 1].min - 1); });
    const ref = tiers.findIndex(function (t) { return t.price === list; });
    tiers.forEach(function (t, i) { t.ref = i === ref; });
    return { price: list, tiers: tiers };
  }

  /** The price in an order's price box: a number of 0 or more, or null when it is blank or not a price. */
  function typedPrice(v) {
    const t = String(v == null ? '' : v).trim(), n = Number(t);
    return t && isFinite(n) && n >= 0 ? n : null;
  }

  /** Things that can go on an order, matching every word of the query in any order (quotes ignored):
   *  your priced listings first, then blueprints you own, then the UEX catalog. src: { listings: [{ name, listing }],
   *  blueprints: [name], catalog: [{ id, name }], cover(name, item) -> the listing that sells it (a set or "All
   *  Variants" listing covers its pieces) or null }. Returns [{ name, kind: 'listing'|'blueprint'|'item', listing, item }].
   *  An empty query lists only your listings. Duplicate names keep the first. */
  function orderItems(query, src, limit) {
    const norm = function (t) { return String(t || '').toLowerCase().replace(/["“”]/g, ''); };
    const ws = norm(query).split(/\s+/).filter(Boolean);
    const hit = function (name) { const n = norm(name); return ws.every(function (w) { return n.indexOf(w) >= 0; }); };
    const out = [], seen = {}, max = limit || 30;
    const add = function (x) { const k = norm(x.name).trim(); if (!k || seen[k] || out.length >= max) return; seen[k] = 1; out.push(x); };
    const cover = src.cover || function () { return null; };
    (src.listings || []).forEach(function (x) { if (hit(x.name)) add({ name: x.name, kind: 'listing', listing: x.listing, item: null }); });
    if (!ws.length || ws.join('').length < 2) return out;
    (src.blueprints || []).forEach(function (n) { if (hit(n)) add({ name: n, kind: 'blueprint', listing: cover(n, null), item: null }); });
    (src.catalog || []).forEach(function (i) { if (hit(i.name)) add({ name: i.name, kind: 'item', listing: cover(i.name, i), item: i }); });
    return out;
  }

  // ---- Auto-responses (Amr 2026-12-03): rules that post a message when a deal meets a condition. The only condition
  // so far is 'no_reply': your last real message has gone unanswered for `days` days. A rule fires once per silence:
  // it records the time of the other side's last message when it fires, and fires again only after they have written
  // since (so its own message never restarts the clock).
  const DAY = 86400000;
  const DEFAULT_RULES = [{ id: 'noreply3', name: 'No reply in 3 days', enabled: false, kind: 'no_reply', days: 3, role: 'any',
    message: 'Hi {name}, I have not heard back from you in {days} days. If I do not hear from you by {deadline}, I will close this deal.' }];
  const ruleKey = function (d, rule) { return d.id + ':' + rule.id; };
  const lastReal = function (msgs, mine) {
    for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]; if (!m.event && m.text && m.mine === mine) return m; }
    return null;
  };
  /** Whether `rule` should fire for deal `d` now: { due, since (the unanswered message's time), theirs (their last
   *  message's time, 0 if none) }. Needs the deal's messages; fired is { key: { theirs } } from earlier firings. */
  function autoDue(d, msgs, rule, fired, now) {
    const no = { due: false };
    if (!rule || !rule.enabled || rule.kind !== 'no_reply' || !msgs || d.state !== 'open') return no;
    if (rule.role && rule.role !== 'any' && rule.role !== d.role) return no;
    if (turn(msgs) !== 'them') return no; // the last real message must be yours
    const mine = lastReal(msgs, true), theirs = lastReal(msgs, false);
    const days = Math.max(0.01, Number(rule.days) || 0);
    if (!mine || (now || Date.now()) - mine.at < days * DAY) return no;
    const t = theirs ? theirs.at : 0, f = fired && fired[ruleKey(d, rule)];
    if (f && t <= f.theirs) return no; // already sent for this silence
    return { due: true, since: mine.at, theirs: t };
  }
  /** The rule's message for a deal: {name} (the other side), {item}, {days}, {deadline} (now + 1 day, as a date),
   *  {price}. Unknown placeholders are left as typed. */
  function fillTemplate(text, d, rule, now) {
    const t = now || Date.now();
    const deadline = new Date(t + DAY).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    const vals = { name: d.other || d.otherUsername || 'there', item: d.title || 'this item', days: String(rule.days),
      deadline: deadline, price: d.price ? Number(d.price).toLocaleString('en-US') + ' aUEC' : '' };
    return String(text || '').replace(/\{(\w+)\}/g, function (m, k) { return Object.prototype.hasOwnProperty.call(vals, k) ? vals[k] : m; });
  }

  /** Close List (Amr 2026-12-04): deals where your last real message has had no reply for more than `days` days
   *  (default 3), longest silence first: [{ deal, since }]. Deals without messages loaded are skipped. */
  function closeList(deals, msgsById, days, now) {
    const t = now || Date.now(), lim = (days == null ? 3 : Number(days)) * DAY, out = [];
    (deals || []).forEach(function (d) {
      const msgs = msgsById && msgsById[d.id];
      if (!msgs || d.state !== 'open' || turn(msgs) !== 'them') return;
      const mine = lastReal(msgs, true);
      if (mine && t - mine.at > lim) out.push({ deal: d, since: mine.at });
    });
    return out.sort(function (a, b) { return a.since - b.since; });
  }

  /** The UEX catalog item for a blueprint material (Source materials): exact name first, then a name that starts
   *  with it ("Taranite" -> "Taranite (Ore)" stays second to an exact hit), preferring the commodity categories
   *  (36 Commodities, 87 Harvestables). null when nothing fits. */
  const MATERIAL_CATS = [36, 87];
  function materialItem(name, catalog) {
    const n = String(name || '').toLowerCase().trim(); if (!n) return null;
    const items = catalog || [], pref = function (i) { return MATERIAL_CATS.indexOf(Number(i.id_category)) >= 0 ? 0 : 1; };
    const pick = function (f) { return items.filter(f).sort(function (a, b) { return pref(a) - pref(b) || a.name.length - b.name.length; })[0] || null; };
    return pick(function (i) { return String(i.name).toLowerCase() === n; })
      || pick(function (i) { return pref(i) === 0 && String(i.name).toLowerCase().indexOf(n) === 0; });
  }
  /** Material listings for one need, best first: those at or above the quality needed (quality unknown counts as
   *  not shown to meet it), then cheapest. rows from market:materialListings; adds `meets` and `url`. */
  function materialOffers(rows, minQ) {
    const q = Number(minQ) || 0;
    return (rows || []).filter(function (r) { return r.price > 0 && r.inStock !== 0; }).map(function (r) {
      return Object.assign({}, r, { meets: q <= 0 || (r.quality > 0 && r.quality >= q), url: r.slug ? LISTING_URL + encodeURIComponent(r.slug) + '/' : '' });
    }).sort(function (a, b) { return (b.meets - a.meets) || a.price - b.price; });
  }

  // ---- Cost to craft from the player market (Amr 2026-12-19; his UEX pricing guide): per material, other players'
  // UEX listings near the quality needed give a min / average / max price, and amount x price is the cost range.
  // Asks (active sell) and sold-outs (the nearest thing to a sale price) make the range; buy orders (the low side)
  // are used only when there is nothing else. Left out: prices of 0 (negotiable) or 1 (trade offers), other
  // currencies, units that can't be converted, titles naming several qualities, listings older than maxAgeDays,
  // and outliers (over 4x off the median). Quality: only listings in the needed quality's tier (5xx, 6xx, 7xx, 8xx,
  // 900-949, 950-1000); another tier's listings are never used as they are (Amr 2026-12-19: a 5xx recipe was costed
  // from Q892 Borase and Q858 Tungsten). With none in the tier, the price is estimated from a curve across the
  // tiers that have listings (see below).
  const DAY_MS = 86400000;
  /** The quality tier a quality falls in: [lo, hi] (5xx = 500-599; 900-949 and 950-1000 are separate tiers). */
  function qTier(q) { return q >= 950 ? [950, 1000] : q >= 900 ? [900, 949] : [Math.floor(q / 100) * 100, Math.floor(q / 100) * 100 + 99]; }
  /** Price multiplier to the blueprint's unit ('scu' or 'unit') from a listing's unit, or null when it can't be pinned. */
  function unitFactor(listingUnit, needUnit) {
    const u = String(listingUnit || '').toLowerCase().replace(/[^a-z]/g, '');
    if (needUnit === 'unit') return u === 'unit' || u === 'un' || u === 'units' || u === 'piece' || u === 'pc' ? 1 : null;
    if (u === 'scu') return 1;
    if (u === 'cscu') return 100;
    if (u === 'mscu') return 1000;
    return null;
  }
  const multiQuality = function (t) { return (String(t || '').match(/\bq\s?\d{3,4}\b|\b\d{3,4}\s?q\b/gi) || []).length > 1 && !/\bq\s?\d{3,4}\s?-\s?\d{3,4}\b/i.test(t); };
  const med = function (a) { const s = a.slice().sort(function (x, y) { return x - y; }), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
  function stats(list) {
    if (!list.length) return null;
    let use = list;
    if (list.length >= 3) { const m = med(list.map(function (o) { return o.p; })); use = list.filter(function (o) { return o.p >= m / 4 && o.p <= m * 4; }); }
    const ps = use.map(function (o) { return o.p; });
    return { min: Math.min.apply(null, ps), max: Math.max.apply(null, ps), avg: ps.reduce(function (s, p) { return s + p; }, 0) / ps.length, median: med(ps),
      q: use.reduce(function (s, o) { return s + o.q; }, 0) / use.length, asks: use.filter(function (o) { return o.kind === 'ask'; }).length,
      sold: use.filter(function (o) { return o.kind === 'sold'; }).length, bids: use.filter(function (o) { return o.kind === 'bid'; }).length, dropped: list.length - use.length };
  }
  /** rows from market:materialPrices -> { min, avg, max, median, n, asks, sold, bids, basis, note } per unit of `unit`
   *  at quality q (0 = any), or { none: reason }. opts = { now, maxAgeDays (30) }. */
  function matPrice(rows, q, unit, opts) {
    const o = opts || {}, now = o.now || Date.now(), maxAge = (o.maxAgeDays == null ? 30 : o.maxAgeDays) * DAY_MS, need = Number(q) || 0;
    const all = [];
    (rows || []).forEach(function (r) {
      if (!(r.price > 1) || (r.currency && r.currency !== 'UEC') || multiQuality(r.title)) return;
      if (r.updated && now - r.updated > maxAge) return;
      const f = unitFactor(r.unit, unit); if (f == null) return;
      all.push({ p: r.price * f, q: Number(r.quality) || 0, kind: r.op === 'buy' ? 'bid' : r.soldOut ? 'sold' : 'ask' });
    });
    if (!all.length) return { none: 'no usable UEX listings' };
    const sell = all.filter(function (x) { return x.kind !== 'bid'; });
    const pool = sell.length ? sell : all, bidsOnly = !sell.length;
    const out = function (s, basis, note) { return Object.assign(s, { n: s.asks + s.sold + s.bids, basis: basis, note: (bidsOnly ? 'buy orders only (low side). ' : '') + (note || '') }); };
    if (need <= 0) return out(stats(pool), 'direct', 'any quality');
    const rated = pool.filter(function (x) { return x.q > 0; });
    const tier = qTier(need), tierName = tier[0] >= 900 ? tier[0] + '-' + tier[1] : String(tier[0]).slice(0, 1) + 'xx';
    const at = rated.filter(function (x) { return x.q >= tier[0] && x.q <= tier[1]; });
    if (at.length) return out(stats(at), 'direct', 'listings at Q' + tier[0] + '-' + tier[1]);
    // No listing in the tier (Amr 2026-12-19): a curve through the tiers that have listings. Each listed tier is a
    // point (its listings' mean quality; its min, average and max price). Between two listed tiers the curve runs
    // straight in log price from one to the next; outside them it carries on from the nearest listed tier with the
    // slope of a least-squares line in log price through all of them (weighted by listing count). It is read at
    // the start of the needed tier. Needs two tiers and prices that rise with quality; otherwise there is no price.
    const groups = {};
    rated.forEach(function (x) { const t = qTier(x.q)[0]; (groups[t] = groups[t] || []).push(x); });
    const pts = Object.keys(groups).map(function (k) { return stats(groups[k]); }).sort(function (x, y) { return x.q - y.q; });
    const lo = rated.length ? Math.min.apply(null, rated.map(function (x) { return x.q; })) : 0;
    const hi = rated.length ? Math.max.apply(null, rated.map(function (x) { return x.q; })) : 0;
    if (pts.length < 2) return { none: 'nothing listed at ' + tierName + (rated.length ? ' and only one tier listed (Q' + lo + (hi > lo ? '-' + hi : '') + '), too little for a curve' : '') };
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    pts.forEach(function (g) { const w = g.asks + g.sold + g.bids; sw += w; sx += w * g.q; sy += w * Math.log(g.avg); });
    const mx = sx / sw, my = sy / sw;
    pts.forEach(function (g) { const w = g.asks + g.sold + g.bids; sxx += w * (g.q - mx) * (g.q - mx); sxy += w * (g.q - mx) * (Math.log(g.avg) - my); });
    const k = sxx > 0 ? sxy / sxx : 0;
    if (!(k > 0)) return { none: 'nothing listed at ' + tierName + ', and prices across the listed tiers (Q' + lo + '-' + hi + ') do not rise with quality, so no curve' };
    const x = tier[0], up = pts.filter(function (g) { return g.q > x; })[0], dn = pts.filter(function (g) { return g.q < x; }).pop();
    let est, how;
    if (up && dn) {
      const t = (x - dn.q) / (up.q - dn.q), lerp = function (key) { return Math.exp(Math.log(dn[key]) + t * (Math.log(up[key]) - Math.log(dn[key]))); };
      est = { min: lerp('min'), avg: lerp('avg'), max: lerp('max') };
      how = 'between the Q' + Math.round(dn.q) + ' and Q' + Math.round(up.q) + ' tiers';
    } else {
      const g = up || dn, f = Math.exp(k * (x - g.q));
      est = { min: g.min * f, avg: g.avg * f, max: g.max * f };
      how = 'from the Q' + Math.round(g.q) + ' tier along the curve\u2019s slope';
    }
    const sum = function (key) { return pts.reduce(function (s2, g) { return s2 + g[key]; }, 0); };
    return out(Object.assign(est, { median: est.avg, q: x, asks: sum('asks'), sold: sum('sold'), bids: sum('bids'), dropped: sum('dropped') }), 'curve',
      'estimated: nothing listed at ' + tierName + ', read off a price curve through ' + pts.length + ' tiers listed at Q' + lo + '-' + hi + ', ' + how +
      ' (about +' + Math.round((Math.exp(k * 100) - 1) * 100) + '% per 100 quality)');
  }
  /** Key of a Materials needed row in the prices map: material, quality and unit. */
  const matKey = function (r) { return r.material + '|' + (Number(r.q) || 0) + '|' + (r.unit || 'scu'); };
  /** Materials needed rows + { matKey(row): matPrice result } -> rows with minCost/avgCost/maxCost (null when no price)
   *  and totals { min, avg, max, complete }. */
  function matCosts(rows, prices) {
    const tot = { min: 0, avg: 0, max: 0, complete: true };
    const out = (rows || []).map(function (r) {
      const p = prices && prices[matKey(r)];
      if (!p || p.none || !(r.quantity > 0)) { tot.complete = false; return Object.assign({}, r, { price: p || null, minCost: null, avgCost: null, maxCost: null }); }
      const c = { minCost: Math.round(r.quantity * p.min), avgCost: Math.round(r.quantity * p.avg), maxCost: Math.round(r.quantity * p.max) };
      tot.min += c.minCost; tot.avg += c.avgCost; tot.max += c.maxCost;
      return Object.assign({}, r, { price: p }, c);
    });
    return { rows: out, total: tot };
  }

  // ---- Sale agreement on invoices (Amr 2026-12-25; his terms, condensed because he wants it as short as possible):
  // added under the total when an item is made to order.
  const SALE_AGREEMENT = [
    'This item will be crafted to order. Reply "I agree" to accept:',
    '* Pick it up where it is crafted and pay the invoice price above.',
    '* If you don\'t pick it up, it will be sold to someone else and you will get a 1-star review. To avoid this, stay in touch or pre-pay before it is crafted.',
    '* This invoice is not a guarantee. I have the materials now, but orders go to whoever can meet first and may use them up. If so, you can end the deal or wait until I have more.',
  ].join('\n');
  /** Is an order line still to be crafted? Its listing decides (crafted, and not immediate / ready for pickup); a
   *  line without a listing counts when a blueprint makes it. */
  function toBeCrafted(listing, hasBlueprint) {
    if (!listing) return !!hasBlueprint;
    return listing.source === 'crafted' && ['immediate', 'ready_pickup'].indexOf(listing.availability || 'immediate') < 0;
  }
  /** What an invoice line says about a crafted item at a band: { text, secondary }. text = its primary bonuses ('' when
   *  none change); secondary = it has bonuses crafting.secondaryNote covers. CR = core/crafting. */
  function lineBonuses(craft, band, CR) {
    if (!craft || !band || !(craft.effects || []).length) return { text: '', secondary: false };
    const main = CR.primaryStats(craft);
    return { text: CR.bandLines(craft, band, { only: main, noSplit: true }).join(', '), secondary: CR.stats(craft).length > main.length };
  }
  function withAgreement(invoice, crafted) { return crafted ? invoice + '\n\n' + SALE_AGREEMENT : invoice; }

  // ---- Requisition list (Amr 2026-12-11): every material needed to craft the orders of all open deals that have one
  // (an order = at least one line in the deal's Order card). Rows come from crafting.orderMaterials; these helpers add
  // the cost estimate and turn the rows into the shown and exported table, limited to the columns the user ticked.
  const REQ_COLUMNS = [
    { key: 'material', label: 'Material', fixed: true },
    { key: 'quality', label: 'Quality' },
    { key: 'amount', label: 'Amount' },
    { key: 'cost', label: 'Est. cost' },
    { key: 'for', label: 'For' },
    { key: 'source', label: 'Source button', screenOnly: true },
  ];
  /** Ticked columns: saved keys (unknown ones dropped), Material always first; null/empty saved = all columns. */
  function reqColumns(saved) {
    const want = Array.isArray(saved) && saved.length ? saved : REQ_COLUMNS.map(function (c) { return c.key; });
    return REQ_COLUMNS.filter(function (c) { return c.fixed || want.indexOf(c.key) >= 0; }).map(function (c) { return c.key; });
  }
  /** Adds `cost` to each requisition row: amount x valuation.unitCost at the quality needed, the Production cost
   *  formula (V = core/valuation, prices = { uex, own, player }). null when no price is known. Returns { rows, total,
   *  complete }. */
  function reqCosts(rows, prices, V) {
    let total = 0, complete = true;
    const out = (rows || []).map(function (r) {
      const p = V.unitCost(r.material, prices, r.q, r.unit);
      const cost = r.quantity > 0 && p.each != null ? Math.round(r.quantity * p.each) : null;
      if (cost == null) complete = false; else total += cost;
      return Object.assign({}, r, { cost: cost, priceSource: p.source, priceNote: p.note });
    });
    return { rows: out, total: total, complete: complete };
  }
  const reqQ = function (q) { return q > 0 ? 'Q' + q + '+' : 'any'; };
  /** The requisition as a grid for Copy / Save CSV: a header row, one row per material and a total row when the cost
   *  column is on. Amount is split into the number and its unit (SCU or units) so a spreadsheet can add it up.
   *  The Source button column is screen-only. */
  function reqExport(rows, cols, total) {
    const on = function (k) { return cols.indexOf(k) >= 0; };
    const head = ['Material'];
    if (on('quality')) head.push('Quality');
    if (on('amount')) head.push('Amount', 'Unit');
    if (on('cost')) head.push('Est. cost (aUEC)');
    if (on('for')) head.push('For');
    const out = [head];
    (rows || []).forEach(function (r) {
      const row = [r.material];
      if (on('quality')) row.push(reqQ(r.q));
      if (on('amount')) row.push(r.quantity, r.unit === 'unit' ? 'units' : 'SCU');
      if (on('cost')) row.push(r.cost == null ? '' : r.cost);
      if (on('for')) row.push((r.items || []).join(', '));
      out.push(row);
    });
    if (on('cost') && rows && rows.length) {
      const t = ['Total']; while (t.length < head.length) t.push('');
      t[head.indexOf('Est. cost (aUEC)')] = total || 0;
      out.push(t);
    }
    return out;
  }
  /** Tab-separated text of reqExport, for Copy (pastes into a spreadsheet as columns). */
  function reqText(grid) { return grid.map(function (r) { return r.map(function (v) { return String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' '); }).join('\t'); }).join('\n'); }

  return { lineBonuses, SALE_AGREEMENT, toBeCrafted, withAgreement, matPrice, matCosts, matKey, unitFactor, REQ_COLUMNS, reqColumns, reqCosts, reqExport, reqText, reqQ, materialItem, materialOffers, closeList, DEFAULT_RULES, ruleKey, autoDue, fillTemplate, advertised, typedPrice, orderItems, normalize, openDeals, withoutGone, messages, turn, unread, lastTheirsAt, inbox, listingFor, chatUrl, listingUrl, replyPayload, CHAT_URL, INBOX_URL };
});
