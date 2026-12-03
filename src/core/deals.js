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

  /** Inbox order: deals waiting on you first, then new ones, then the rest; newest activity first within each. */
  function inbox(deals, msgsById) {
    const rank = { you: 0, new: 1, them: 2 };
    return deals.map(function (d) {
      const m = msgsById ? msgsById[d.id] : null;
      return Object.assign({}, d, { turn: turn(m), unread: unread(m), last: m && m.length ? m[m.length - 1] : null });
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

  return { DEFAULT_RULES, ruleKey, autoDue, fillTemplate, orderItems, normalize, openDeals, messages, turn, unread, inbox, listingFor, chatUrl, listingUrl, replyPayload, CHAT_URL, INBOX_URL };
});
