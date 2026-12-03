/* Crafting blueprints from sc-craft.tools (community site; no key, undocumented JSON API). fetch is injectable. */
'use strict';
const crafting = require('../core/crafting');

const BASE = 'https://sc-craft.tools/api';

class CraftClient {
  constructor(opts) {
    opts = opts || {};
    this.base = opts.base || BASE;
    this.fetch = opts.fetch || globalThis.fetch;
    this.timeoutMs = opts.timeoutMs || 25000;
    this.version = null; // newest active LIVE game version, looked up once
  }

  async _get(path) {
    // never hang the caller (the wizard waits on this): give up after 25 s
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(function () { ctl.abort(); }, this.timeoutMs) : null;
    try {
      let res;
      try { res = await this.fetch(this.base + path, { headers: { Accept: 'application/json' }, signal: ctl ? ctl.signal : undefined }); }
      catch (e) {
        if (ctl && ctl.signal.aborted) throw Object.assign(new Error('sc-craft.tools did not answer within ' + Math.round(this.timeoutMs / 1000) + ' s.'), { code: 'timeout' });
        throw Object.assign(new Error('Could not reach sc-craft.tools: ' + e.message), { code: 'network' });
      }
      if (!res.ok) throw Object.assign(new Error('sc-craft.tools answered HTTP ' + res.status), { http: res.status });
      try { return await res.json(); }
      catch (e) { if (ctl && ctl.signal.aborted) throw Object.assign(new Error('sc-craft.tools did not answer within ' + Math.round(this.timeoutMs / 1000) + ' s.'), { code: 'timeout' }); throw e; }
    } finally { if (timer) clearTimeout(timer); }
  }

  /** e.g. "LIVE-4.10.2-12881860": the newest active live version (falls back to the newest of any channel). */
  async liveVersion() {
    if (this.version) return this.version;
    const rows = (await this._get('/versions')) || [];
    const newest = function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); };
    const live = rows.filter(function (v) { return v.channel === 'live' && v.active; }).sort(newest);
    const pick = live[0] || rows.slice().sort(newest)[0];
    if (!pick) throw new Error('sc-craft.tools listed no game versions.');
    this.version = pick.version;
    return this.version;
  }

  /** [{ id, name, category }] blueprints whose name matches `query`. */
  async search(query, limit) {
    const v = await this.liveVersion();
    const q = new URLSearchParams({ search: String(query || '').trim(), limit: String(limit || 15), version: v });
    const j = await this._get('/blueprints?' + q);
    return ((j && j.items) || []).map(function (i) { return { id: i.id, name: i.name, category: i.category || '' }; });
  }

  /** The listing snapshot for one blueprint (crafting.fromBlueprint). */
  async blueprint(id) {
    const v = await this.liveVersion();
    const j = await this._get('/blueprints/' + encodeURIComponent(id) + '?' + new URLSearchParams({ version: v }));
    return crafting.fromBlueprint(Object.assign({ version: v }, j));
  }
}

module.exports = { CraftClient, BASE };
