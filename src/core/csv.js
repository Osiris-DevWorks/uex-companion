/* Minimal CSV/TSV parser and writer (quotes, embedded delimiters/newlines). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.UEX = root.UEX || {}; root.UEX.csv = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function detectDelimiter(text) {
    const first = text.split(/\r?\n/, 1)[0] || '';
    const tabs = (first.match(/\t/g) || []).length, commas = (first.match(/,/g) || []).length, semis = (first.match(/;/g) || []).length;
    if (tabs >= commas && tabs >= semis && tabs > 0) return '\t';
    return semis > commas ? ';' : ',';
  }

  function parse(text, delim) {
    delim = delim || detectDelimiter(text);
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
      } else if (c === '"') q = true;
      else if (c === delim) { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
    if (cur.length || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return x !== ''; }); });
  }

  function parseObjects(text, delim) {
    const rows = parse(text, delim);
    if (!rows.length) return [];
    const head = rows[0].map(function (h) { return h.trim(); });
    return rows.slice(1).map(function (r) {
      const o = {}; head.forEach(function (h, i) { o[h] = r[i] != null ? r[i] : ''; }); return o;
    });
  }

  function esc(v, d) {
    const s = v == null ? '' : String(v);
    return (s.indexOf(d) >= 0 || /["\r\n]/.test(s)) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function stringify(rows, delim) {
    delim = delim || ',';
    return rows.map(function (r) { return r.map(function (v) { return esc(v, delim); }).join(delim); }).join('\r\n');
  }

  return { detectDelimiter, parse, parseObjects, stringify };
});
