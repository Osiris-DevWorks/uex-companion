'use strict';
/* Local persistence. Non-secret data -> data.json (atomic writes, rolling backup).
 * Secrets -> creds.bin, encrypted with Electron safeStorage (Windows DPAPI / macOS Keychain / Linux libsecret).
 * Secrets never cross to the renderer: it only learns whether each one is set. */
const fs = require('fs');
const path = require('path');

const DEFAULT_DATA = {
  version: 1,
  settings: { production: true, clientVersion: '', perMinute: 100, imageModel: 'gpt-image-1', confirmProduction: true, confirmDealMessages: true, assetsDir: '', storeFooter: require('../core/listing').STORE_FOOTER, bandNames: 'rarity' },
  listings: [],
  customTables: {},
  wizardDrafts: [],     // in-progress listing wizard sessions [{ id, savedAt, title, step, state }]
  catalog: { fetchedAt: 0, categories: [], items: [] },
  goneListings: [],     // UEX listing ids of your deals that UEX no longer returns (Deals tab hides those deals)
  dealTerms: {},        // per open deal you are selling: the tier prices its UEX listing advertised, kept for its order
  log: [],
};

class Store {
  constructor(dir, safeStorage) {
    this.dir = dir;
    this.safe = safeStorage;
    this.dataFile = path.join(dir, 'data.json');
    this.credFile = path.join(dir, 'creds.bin');
    fs.mkdirSync(dir, { recursive: true });
    this.data = this._load();
    this.creds = this._loadCreds();
  }

  _load() {
    for (const f of [this.dataFile, this.dataFile + '.bak']) {
      try {
        const d = JSON.parse(fs.readFileSync(f, 'utf8'));
        return Object.assign({}, DEFAULT_DATA, d, { settings: Object.assign({}, DEFAULT_DATA.settings, d.settings || {}) });
      } catch (e) { /* try backup */ }
    }
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }

  save() {
    const tmp = this.dataFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    try { if (fs.existsSync(this.dataFile)) fs.copyFileSync(this.dataFile, this.dataFile + '.bak'); } catch (e) { /* ignore */ }
    fs.renameSync(tmp, this.dataFile);
  }

  encryptionAvailable() { return !!(this.safe && this.safe.isEncryptionAvailable()); }

  _loadCreds() {
    try {
      if (!fs.existsSync(this.credFile)) return {};
      const buf = fs.readFileSync(this.credFile);
      if (!this.encryptionAvailable()) return {};
      return JSON.parse(this.safe.decryptString(buf));
    } catch (e) { return {}; }
  }

  /** Throws if the OS cannot encrypt: we refuse to write secrets to disk in plain text. */
  setCreds(patch) {
    if (!this.encryptionAvailable()) throw new Error('OS-level encryption is not available, so credentials cannot be stored safely. Use environment variables instead (see README).');
    const next = Object.assign({}, this.creds);
    ['token', 'secret', 'openai'].forEach((k) => {
      if (patch[k] === null) delete next[k];                       // clear
      else if (typeof patch[k] === 'string' && patch[k].trim()) next[k] = patch[k].trim();
    });
    fs.writeFileSync(this.credFile, this.safe.encryptString(JSON.stringify(next)), { mode: 0o600 });
    this.creds = next;
  }

  /** Env vars override stored values (useful on machines without a keyring). */
  secret(k) {
    const env = { token: 'UEX_TOKEN', secret: 'UEX_SECRET_KEY', openai: 'OPENAI_API_KEY' }[k];
    return (env && process.env[env]) || this.creds[k] || '';
  }

  credStatus() {
    return { token: !!this.secret('token'), secret: !!this.secret('secret'), openai: !!this.secret('openai'), encrypted: this.encryptionAvailable() };
  }

  log(entry) {
    this.data.log.unshift(Object.assign({ at: new Date().toISOString() }, entry));
    if (this.data.log.length > 500) this.data.log.length = 500;
    this.save();
  }
}

module.exports = { Store, DEFAULT_DATA };
