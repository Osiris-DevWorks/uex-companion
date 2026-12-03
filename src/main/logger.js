'use strict';
/* Error log: <userData>/app.log, one JSON object per line (newest last), so it can be read by people and tools alike.
 * Rolls over to app.log.1 past MAX_BYTES. Secrets and image payloads are redacted and long strings truncated before
 * anything is written. Logging never throws: a failure to log must not turn into a new error. */
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024;
const SECRET_KEYS = /^(token|secret|secret-key|openai|apikey|api_key|authorization|password)$/i;
const BLOB_KEYS = /^(image_data|dataurl|base64|thumb|data)$/i;

/** Copy of v that is safe to write: secrets masked, blobs summarised, long strings cut, depth and size bounded. */
function redact(v, depth) {
  depth = depth || 0;
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length > 500 ? v.slice(0, 500) + '…(' + v.length + ' chars)' : v;
  if (depth > 4) return '[…]';
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redact(x, depth + 1)).concat(v.length > 20 ? ['…(' + v.length + ' items)'] : []);
  if (typeof v === 'object') {
    const out = {};
    Object.keys(v).slice(0, 40).forEach((k) => {
      const x = v[k];
      if (SECRET_KEYS.test(k)) out[k] = x ? '[redacted]' : x;
      else if (BLOB_KEYS.test(k) && typeof x === 'string' && x.length > 200) out[k] = '[' + x.length + ' chars]';
      else out[k] = redact(x, depth + 1);
    });
    return out;
  }
  return String(v);
}

class Logger {
  constructor(dir) { this.file = path.join(dir, 'app.log'); fs.mkdirSync(dir, { recursive: true }); }

  /** level: 'error' | 'warn' | 'info'; source: where it happened (e.g. 'ipc:listing:post', 'renderer'). */
  write(level, source, err, context) {
    try {
      const e = err instanceof Error ? err : null;
      const entry = { at: new Date().toISOString(), level: level, source: source, message: e ? e.message : String(err) };
      if (e) {
        ['code', 'http'].forEach((k) => { if (e[k] != null) entry[k] = e[k]; });
        if (e.body !== undefined) entry.body = redact(e.body);
        if (e.stack) entry.stack = String(e.stack).split('\n').slice(0, 12).join('\n');
      }
      if (context !== undefined) entry.context = redact(context);
      this._rotate();
      fs.appendFileSync(this.file, JSON.stringify(entry) + '\n');
    } catch (x) { /* never throw from the logger */ }
  }
  error(source, err, context) { this.write('error', source, err, context); }
  warn(source, err, context) { this.write('warn', source, err, context); }

  _rotate() {
    try { if (fs.statSync(this.file).size > MAX_BYTES) fs.renameSync(this.file, this.file + '.1'); } catch (e) { /* no file yet */ }
  }

  /** Last n entries, newest first (for tests and a future in-app viewer). */
  tail(n) {
    try {
      return fs.readFileSync(this.file, 'utf8').trim().split('\n').filter(Boolean).slice(-(n || 50)).reverse().map((l) => JSON.parse(l));
    } catch (e) { return []; }
  }
}

module.exports = { Logger, redact, MAX_BYTES };
