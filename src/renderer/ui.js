/* Tiny DOM helpers. No innerHTML with data: everything goes through textContent / properties. */
(function () {
  'use strict';
  function h(tag, props) {
    const el = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      const v = props[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'disabled') el.disabled = !!v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (let i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }

  /** Hover badge; the explanation is a native tooltip. */
  function tip(text) { return h('span', { class: 'tip', title: text, text: '?' }); }
  /** Opens in the system browser via the main process (in-app navigation is blocked; main allowlists hosts). */
  function link(text, url) {
    return h('a', { class: 'ext', href: url, text: text, onclick: async function (e) {
      e.preventDefault(); const r = await bridge.openExternal({ url: url }); if (!r.ok) toast(r.error, 'err');
    } });
  }

  // label may be a string or an array of nodes (e.g. text + link); tipText adds a tooltip to the whole field.
  function field(label, input, cls, tipText) {
    return h('label', { class: 'f ' + (cls || ''), title: tipText }, tipText ? h('span', { class: 'fh' }, label, tip(tipText)) : label, input);
  }

  /** Two-way text/number/select binding on an object key. */
  function bind(obj, key, o) {
    o = o || {};
    const type = o.type || 'text';
    const el = o.options
      ? h('select', {}, o.options.map(function (x) {
        const v = typeof x === 'object' ? x.value : x; const t = typeof x === 'object' ? x.label : x;
        return h('option', { value: v, text: t });
      }))
      : o.area ? h('textarea', { rows: o.rows || 4 }) : h('input', { type: type === 'number' ? 'number' : 'text', step: o.step, min: o.min, max: o.max });
    if (o.placeholder) el.placeholder = o.placeholder;
    el.value = obj[key] == null ? '' : obj[key];
    el.addEventListener('input', function () {
      let v = el.value;
      if (type === 'number') v = v === '' ? null : Number(v);
      else if (o.options && o.options.length && typeof (typeof o.options[0] === 'object' ? o.options[0].value : o.options[0]) === 'number') v = Number(v);
      obj[key] = v;
      if (o.onchange) o.onchange(v);
    });
    return el;
  }
  function check(obj, key, label, onchange, tipText) {
    const el = h('input', { type: 'checkbox', checked: !!obj[key] });
    el.addEventListener('change', function () { obj[key] = el.checked ? 1 : 0; if (onchange) onchange(); });
    return h('label', { class: 'chk', title: tipText }, el, label, tipText ? tip(tipText) : null);
  }

  let toastTimer;
  /** Sends an error to the app's log file (never throws, never toasts: logging must not cause new errors). */
  function logError(source, err, context) {
    try {
      const p = window.bridge && bridge.logError({ source: source, message: err && err.message ? err.message : String(err), stack: err && err.stack, context: context });
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function toast(msg, kind) {
    if (kind === 'err') logError('toast', msg, { view: window.S && S.view });
    const t = document.getElementById('toast');
    t.textContent = msg; t.className = 'toast ' + (kind || '');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.add('hidden'); }, kind === 'err' ? 9000 : 3500);
  }
  // Modals stack: one opened over another (a confirmBox inside a bulk dialog) puts the one underneath back on close,
  // nodes and listeners intact, so a dialog that asked for confirmation keeps showing its progress.
  function modal(content) {
    const m = document.getElementById('modal'), box = document.getElementById('modalbox');
    const under = m.classList.contains('hidden') ? [] : Array.prototype.slice.call(box.childNodes);
    box.textContent = ''; box.appendChild(content); m.classList.remove('hidden');
    return function close() {
      if (!content.isConnected) return; // already replaced or closed
      box.textContent = '';
      if (under.length) under.forEach(function (n) { box.appendChild(n); }); else m.classList.add('hidden');
    };
  }
  function confirmBox(title, body, okLabel, danger) {
    return new Promise(function (resolve) {
      const close = modal(h('div', {},
        h('h1', { text: title }), h('div', {}, body),
        h('div', { class: 'row', style: null }, h('div', { class: 'spacer' }),
          h('button', { class: 'b', text: 'Cancel', onclick: function () { close(); resolve(false); } }),
          h('button', { class: 'b ' + (danger ? 'live' : 'primary'), text: okLabel || 'OK', onclick: function () { close(); resolve(true); } }))));
    });
  }
  function fmt(n) { return n == null || n === '' || isNaN(n) ? '' : Number(n).toLocaleString('en-US'); }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied', 'ok'); }
    catch (e) { const ta = h('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast('Copied', 'ok'); }
  }
  function debounce(fn, ms) { let t; return function () { const a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); }; }

  window.ui = { h, tip, link, field, bind, check, toast, logError, modal, confirmBox, fmt, copy, debounce };
})();
