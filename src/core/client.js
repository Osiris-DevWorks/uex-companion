/* UEX API 2.0 client (Node / Electron main process only: holds credentials). fetch is injectable for tests. */
'use strict';

const BASE = 'https://api.uexcorp.uk/2.0';

const STATUS_HELP = {
  missing_secret_key: 'No secret key was sent. Add your 40-character secret key in Settings.',
  invalid_secret_key: 'UEX rejected the secret key. Re-copy it from your UEX profile.',
  user_not_verified: 'Your UEX account is not verified for posting yet.',
  user_active_listings_limit_reached: 'You have reached your active listing limit. Delete or wait for old listings to expire.',
  image_data_exceeds_limit: 'The image is over the 10 MB limit.',
  listing_already_added: 'UEX already has this listing active on your account. To change it, use "Replace on UEX" on that listing instead of posting it again.',
  item_not_found: 'UEX does not know that item id. Re-pick the item.',
  category_not_found: 'UEX does not know that category id. Re-pick the category.',
  negotiation_closed: 'This deal is closed on UEX, so it takes no more messages.',
  negotiation_not_found: 'UEX could not find this deal. Refresh the Deals tab.',
};

class UexError extends Error {
  constructor(message, info) { super(message); this.name = 'UexError'; Object.assign(this, info || {}); }
}

class RateLimiter {
  // Spacing-based limiter: at most `perMinute` requests per minute (UEX allows 120/min).
  constructor(perMinute, now, sleep) {
    this.gap = Math.ceil(60000 / perMinute);
    this.next = 0;
    this.now = now || Date.now;
    this.sleep = sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  }
  async wait() {
    const t = this.now();
    const start = Math.max(t, this.next);
    this.next = start + this.gap;
    if (start > t) await this.sleep(start - t);
  }
}

class UexClient {
  constructor(opts) {
    opts = opts || {};
    this.token = opts.token || '';
    this.secret = opts.secret || '';
    this.clientVersion = opts.clientVersion || '';
    this.base = opts.base || BASE;
    this.fetch = opts.fetch || globalThis.fetch;
    this.limiter = opts.limiter || new RateLimiter(opts.perMinute || 100); // stay under 120/min
    this.retryDelays = opts.retryDelays || [1500, 4000];
    // A request UEX never answers would otherwise hang its caller forever (the wizard sat on "Looking up UEX prices…",
    // Amr 2026-11-30). Lookups give up after 25 s (then retried like other network errors); writes get longer.
    this.timeoutMs = opts.timeoutMs != null ? opts.timeoutMs : 25000;
    this.writeTimeoutMs = opts.writeTimeoutMs != null ? opts.writeTimeoutMs : 120000;
    this.sleep = opts.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  }

  /** GETs are retried on transient server/network failures (UEX sits behind Cloudflare, which answers 52x when the
   *  origin is unreachable). Writes are never retried: a POST that reached UEX before failing would post twice. */
  async _request(method, path, o) {
    const delays = method === 'GET' ? this.retryDelays : [];
    for (let attempt = 0; ; attempt++) {
      try { return await this._requestOnce(method, path, o); }
      catch (e) {
        const transient = e.code === 'network' || e.code === 'timeout' || [502, 503, 504, 520, 521, 522, 523, 524].indexOf(e.http) >= 0;
        if (!transient || attempt >= delays.length) throw e;
        await this.sleep(delays[attempt]);
      }
    }
  }

  _headers(auth, json) {
    const h = { Accept: 'application/json' };
    if (json) h['Content-Type'] = 'application/json';
    if (auth) {
      if (!this.token) throw new UexError('No access token configured. Add it in Settings.', { code: 'no_token' });
      h.Authorization = 'Bearer ' + this.token;
      if (this.secret) h['secret-key'] = this.secret;
    } else if (this.token) h.Authorization = 'Bearer ' + this.token;
    if (this.clientVersion) h['X-Client-Version'] = this.clientVersion;
    return h;
  }

  async _requestOnce(method, path, o) {
    o = o || {};
    let url = this.base + path;
    if (o.params) {
      const q = new URLSearchParams();
      Object.keys(o.params).forEach(function (k) { if (o.params[k] != null && o.params[k] !== '') q.set(k, o.params[k]); });
      const s = q.toString(); if (s) url += '?' + s;
    }
    const headers = this._headers(!!o.auth, o.body !== undefined); // throws no_token before any request
    await this.limiter.wait();
    const ms = method === 'GET' ? this.timeoutMs : this.writeTimeoutMs;
    const ctl = typeof AbortController === 'function' && ms > 0 ? new AbortController() : null;
    let timedOut = false;
    const timer = ctl ? setTimeout(function () { timedOut = true; ctl.abort(); }, ms) : null;
    const late = function () {
      const secs = Math.round(ms / 1000);
      return method === 'GET' ? new UexError('UEX did not answer within ' + secs + ' s (' + path + '). Try again in a minute.', { code: 'timeout' })
        : new UexError('UEX did not answer within ' + secs + ' s, so this may or may not have gone through. Use Sync from UEX on Live posts to check before trying again.', { code: 'timeout' });
    };
    let res, text;
    try {
      try {
        res = await this.fetch(url, {
          method: method, headers: headers,
          body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
          signal: ctl ? ctl.signal : undefined,
        });
      } catch (e) {
        if (timedOut) throw late();
        throw new UexError('Network error: ' + (e && e.message ? e.message : e), { code: 'network' });
      }
      try { text = await res.text(); }
      catch (e) { if (timedOut) throw late(); throw new UexError('Network error: ' + (e && e.message ? e.message : e), { code: 'network' }); }
    } finally { if (timer) clearTimeout(timer); }
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON */ }
    if (res.status === 429) throw new UexError('Rate limited by UEX (429). Wait a minute and retry.', { code: 'rate_limited', http: 429 });
    const status = json && json.status ? json.status : null;
    if (!res.ok || (status && status !== 'ok')) {
      let help = STATUS_HELP[status] || '';
      if (!help && json && json.cloudflare_error) help = 'UEX\'s server is not responding (' + (json.title || 'HTTP ' + res.status) + '). Try again in a minute or two.';
      if (help && json && json.data && json.data.id) help += ' (UEX listing #' + json.data.id + ')';
      throw new UexError((status || ('HTTP ' + res.status)) + (help ? ': ' + help : (text ? ' - ' + text.slice(0, 300) : '')),
        { code: status || 'http_' + res.status, http: res.status, body: json });
    }
    return json;
  }

  // ---- public lookups ----
  async categories(type) { const r = await this._request('GET', '/categories', { params: { type: type || 'item' } }); return r.data || []; }
  async items(idCategory) { const r = await this._request('GET', '/items', { params: { id_category: idCategory } }); return r.data || []; }
  /** Per-item average prices per quality tier. params: { id_item } or { id_category }, plus operation/currency filters. */
  async priceAverages(params) { const r = await this._request('GET', '/marketplace_prices_averages', { params: typeof params === 'object' ? params : { id_item: params } }); return r.data || []; }
  async listings(params) { const r = await this._request('GET', '/marketplace_listings', { params: params }); return r.data || []; }
  /** Every commodity with its average buy/sell price per SCU (refined and raw records; raw ones are priced 0). */
  async commodities() { const r = await this._request('GET', '/commodities'); return r.data || []; }
  /** The user's marketplace negotiations, as seller and as buyer, open and closed (secret-key header; no paging). */
  async negotiations(params) { const r = await this._request('GET', '/marketplace_negotiations', { auth: true, params: params }); return r.data || []; }
  /** One negotiation's messages. params: { hash } or { id_negotiation } (secret-key header). */
  async negotiationMessages(params) { const r = await this._request('GET', '/marketplace_negotiations_messages', { auth: true, params: params }); return r.data || []; }
  /** Posts a message in a negotiation: { hash | id_negotiation, message, is_production }. Never retried. */
  async sendNegotiationMessage(body) {
    const r = await this._request('POST', '/marketplace_negotiations_messages', { auth: true, body: body });
    return r.data || r;
  }

  /** Sets a listing's stock in place (POST /marketplace_listings_stock: { id, in_stock, is_production }); 0 marks it
   *  sold out, anything else clears that. No repost, so no new listing id or staff review. Never retried. */
  async setStock(id, inStock, production) {
    const r = await this._request('POST', '/marketplace_listings_stock', { auth: true, body: { id: Number(id), in_stock: Number(inStock), is_production: production ? 1 : 0 } });
    return r.data || r;
  }

  /** The account the secret key belongs to (GET /user with the secret-key header). */
  async me() {
    const r = await this._request('GET', '/user', { auth: true });
    const d = r.data;
    return Array.isArray(d) ? d[0] || null : d || null;
  }

  // ---- authenticated writes ----
  /** payload from listing.buildPayload (image_data already included). */
  async advertise(payload) {
    const r = await this._request('POST', '/marketplace_advertise', { auth: true, body: payload });
    return r.data || r;
  }
  async deleteListing(id, production) {
    return this._request('DELETE', '/marketplace_listings', { auth: true, params: { id: id, is_production: production ? 1 : 0 } });
  }
  /** UEX has no edit endpoint: repricing = new listing + delete the old one (new id).
   *  Posts first so a failed post never loses the existing listing; if the account is at its
   *  active-listing cap, falls back to delete-first. */
  async repost(oldId, payload) {
    const prod = payload.is_production === 1;
    try {
      const created = await this.advertise(payload);
      let deleted = false, deleteError = null;
      if (oldId) { try { await this.deleteListing(oldId, prod); deleted = true; } catch (e) { deleteError = e.message; } }
      return { deleted: deleted, deleteError: deleteError, created: created, order: 'post-first' };
    } catch (e) {
      // Delete first when posting first cannot work: the account is at its active-listing cap, or UEX rejects the new
      // post as a duplicate of the very listing being replaced (listing_already_added names it in data.id).
      const dupOf = e.code === 'listing_already_added' && e.body && e.body.data ? Number(e.body.data.id) : null;
      if (oldId && (e.code === 'user_active_listings_limit_reached' || dupOf === Number(oldId))) {
        await this.deleteListing(oldId, prod);
        try {
          const created = await this.advertise(payload);
          return { deleted: true, deleteError: null, created: created, order: 'delete-first' };
        } catch (e2) {
          // The old listing is gone; say so plainly so the app drops it and the user can post again.
          throw new UexError('Listing #' + oldId + ' was deleted, but posting its replacement failed: ' + e2.message + ' Nothing is lost locally: click "Post new listing" to post it again.',
            { code: 'old_deleted_post_failed', http: e2.http, body: e2.body, oldId: Number(oldId) });
        }
      }
      throw e;
    }
  }
}

module.exports = { UexClient, UexError, RateLimiter, STATUS_HELP, BASE };
