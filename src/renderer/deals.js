/* Deals tab: your open UEX negotiations, their chat, and replies (core/deals.js). Accepting, closing and the deal
 * value have no API, so "Open chat on UEX" sends you to the website for those. Every reply shows its exact text and
 * asks for confirmation before it goes to UEX; replies are never retried.
 *
 * S.deals = { rows (open deals), msgs: { id: [messages] }, seen: { id: date_modified when its messages were read },
 * at, error, busy }. refresh() re-reads the deal list and fetches messages only for deals with new activity, so the
 * background refresh (every few minutes, app.js) costs one call when nothing changed. */
(function () {
  'use strict';
  const h = ui.h, D = UEX.deals, L = UEX.listing, P = UEX.pricing, PK = UEX.pickup;
  const REFRESH_MS = 5 * 60000;
  // UEX never closes a deal nobody finished, so years of dead ones count as open. Messages are read in the
  // background only for deals with activity in the last ACTIVE_DAYS; older ones load when you open them.
  const ACTIVE_DAYS = 30;
  let selected = null, running = null, listing = null, timer = null, filter = 'all', showOld = false, showHidden = false, who = '';
  // List order (Amr 2026-12-04): 'turn' (your turn first, the default), 'order-new' / 'order-old' (order date: when the
  // first item went on the deal's order; deals without an order last), 'activity' (newest activity first).
  let sortBy = (function () { try { return localStorage.getItem('uex.dealSort') || 'turn'; } catch (e) { return 'turn'; } })();
  const active = function (d) { return Date.now() - d.modified < ACTIVE_DAYS * 86400000; };
  /** Redraws the tab when it is showing and you are not typing a reply. */
  // Scroll positions survive redraws (Amr 2026-12-04: background message loading and the 30 s / 1 min refreshes
  // rebuilt the tab and threw him back to the top while he read a deal).
  let keptScroll = null, threadScroll = null;
  const scrollOf = function () {
    const p = document.querySelector('#main .pane'), l = document.querySelector('.deallist');
    return p ? { pane: p.scrollTop, list: l ? l.scrollTop : 0 } : null;
  };
  function redraw() {
    if (S.view !== 'deals' || document.querySelector('.dealchat textarea:focus, .dealchat input:focus, .dealchat select:focus, .dealsearch:focus')) return;
    keptScroll = scrollOf(); S.nav('deals');
  }
  // Unsent replies, per deal, kept in localStorage so they survive switching deals or tabs, refreshes and restarts.
  const DRAFT_KEY = 'uex.dealDrafts';
  // Hidden deals (Amr 2026-12-02): hide a deal for a while; it comes back when the time is up, or sooner when the
  // other side writes after you hid it. Kept in localStorage: { id: { until, at } }.
  const HIDE_KEY = 'uex.dealHidden';
  const HIDE_FOR = [['3600000', '1 hour'], ['14400000', '4 hours'], ['86400000', '1 day'], ['259200000', '3 days'], ['604800000', '1 week'], ['2592000000', '30 days']];
  function hiddenAll() { try { return JSON.parse(localStorage.getItem(HIDE_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function setHidden(id, ms) {
    const all = hiddenAll(), now = Date.now();
    Object.keys(all).forEach(function (k) { if (all[k].until <= now) delete all[k]; });
    if (ms) all[id] = { until: now + ms, at: now }; else delete all[id];
    try { localStorage.setItem(HIDE_KEY, JSON.stringify(all)); } catch (e) { /* storage full */ }
  }
  /** When a deal's hiding ends (ms), or 0 when it is not hidden. */
  function hiddenUntil(d) {
    const x = hiddenAll()[d.id]; if (!x || x.until <= Date.now()) return 0;
    const msgs = state().msgs[d.id];
    const theirs = msgs ? msgs.filter(function (m) { return !m.mine && !m.event; }) : null;
    const lastTheirs = theirs && theirs.length ? theirs[theirs.length - 1].at : 0;
    if (msgs ? lastTheirs > x.at : d.modified > x.at) return 0; // they wrote since: show it again
    return x.until;
  }
  const shown = function (d) { return !hiddenUntil(d); };
  // Marked read (Amr 2026-12-09): hides "Your turn" on a deal until the other side writes again. Kept in localStorage
  // as { id: time of their last message when marked }, so it survives restarts; core inbox() compares against it.
  const READ_KEY = 'uex.dealRead';
  function readMarks() { try { return JSON.parse(localStorage.getItem(READ_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function setRead(id, at) {
    const all = readMarks();
    if (at) all[id] = at; else delete all[id];
    const open = {}; state().rows.forEach(function (d) { open[d.id] = true; });
    Object.keys(all).forEach(function (k) { if (state().rows.length && !open[k]) delete all[k]; }); // closed deals
    try { localStorage.setItem(READ_KEY, JSON.stringify(all)); } catch (e) { /* storage full */ }
  }
  /** inbox rows: a deal counts only once it has at least one real message (events alone do not). Negotiations
   *  someone opened without writing are left out entirely, as on UEX (Amr 2026-12-04); older deals are read in the
   *  background when "Show … with no activity" is ticked (loadOld). */
  const hasMessages = function (r) { return r.turn === 'you' || r.turn === 'them' || r.turn === 'read'; };
  let oldLoading = null;
  /** Reads the messages of older deals not read yet, redrawing as they arrive. */
  function loadOld() {
    if (oldLoading) return oldLoading;
    const st = state();
    oldLoading = (async function () {
      const todo = st.rows.filter(function (d) { return !active(d) && !st.msgs[d.id]; });
      st.oldLoading = todo.length;
      for (let i = 0; i < todo.length; i++) {
        await loadMessages(todo[i]);
        st.oldLoading = todo.length - i - 1;
        if (i % 3 === 2 || !st.oldLoading) redraw();
      }
    })().catch(function (e) { ui.logError('deals:loadOld', e); }).finally(function () { oldLoading = null; st.oldLoading = 0; });
    return oldLoading;
  }
  function draft(id, text) {
    let all = {}; try { all = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') || {}; } catch (e) { all = {}; }
    if (text === undefined) return all[id] || '';
    if (text.trim()) all[id] = text; else delete all[id];
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(all)); } catch (e) { /* storage full: keep going */ }
    return text;
  }
  async function loadMessages(d) {
    const st = state(), m = await bridge.dealMessages({ hash: d.hash, id: d.id });
    if (m.ok) { st.msgs[d.id] = D.messages(m.data, d.me); st.seen[d.id] = d.modified; }
    return m.ok;
  }

  function state() { return S.deals || (S.deals = { rows: [], msgs: {}, seen: {}, terms: {}, at: 0, error: '' }); }

  /** Reads the prices deals you are selling were opened at into st.terms[deal id]: { price, tiers }, null (the listing
   *  advertises none) or 'failed'. Known ones are not asked again; failed ones are. */
  async function loadTerms(deals, all) {
    const st = state(), sell = deals.filter(function (d) { return d.role === 'seller' && d.idListing; });
    if (!all && !sell.length) return;
    const r = await bridge.dealTerms({ deals: sell.map(function (d) { return { id: d.id, idListing: d.idListing }; }), all: !!all });
    sell.forEach(function (d) { const t = r.ok ? r.data[d.id] : undefined; st.terms[d.id] = t === undefined ? st.terms[d.id] || 'failed' : t; });
  }
  /** The deal's opening prices, or null when there are none or they are not read yet. */
  const termsOf = function (d) { const t = state().terms[d.id]; return t && t.tiers ? t : null; };

  /** Re-reads the deal list (one call; the returned promise resolves then), and afterwards, in the background, the
   *  messages of recently active deals whose activity date moved, redrawing as they arrive. */
  function refresh() {
    if (listing) return listing;
    const st = state();
    let done;
    listing = new Promise(function (res) { done = res; });
    running = (async function () {
      const r = await bridge.negotiations({});
      if (!r.ok) { st.error = r.error; st.at = st.at || Date.now(); done(st); return; }
      // Deals on deleted listings are hidden, as on UEX. Asking UEX about every listing takes half a minute, so the list
      // starts with the deleted ones already known, and the full check runs after the messages (Amr 2026-12-25).
      const all = D.openDeals(r.data), ids = all.map(function (d) { return d.idListing; });
      const show = function (g) {
        st.rows = g.ok ? D.withoutGone(all, g.data) : all;
        const open = {}; st.rows.forEach(function (d) { open[d.id] = true; });
        Object.keys(st.msgs).forEach(function (k) { if (!open[k]) { delete st.msgs[k]; delete st.seen[k]; } });
      };
      show(await bridge.dealListingsGone({ ids: ids, known: true }));
      st.error = ''; st.at = Date.now();
      done(st);
      // Newest activity first: a deal appears once its messages are read.
      const readNew = async function () {
        const todo = st.rows.filter(function (d) { return active(d) && !(st.msgs[d.id] && st.seen[d.id] === d.modified); })
          .sort(function (a, b) { return b.modified - a.modified; });
        st.loading = todo.length;
        for (let i = 0; i < todo.length; i++) {
          await loadMessages(todo[i]);
          st.loading = todo.length - i - 1;
          if (i % 3 === 2 || !st.loading) { badge(); redraw(); }
        }
        st.loading = 0;
      };
      await readNew();
      const before = st.rows.map(function (d) { return d.id; }).join();
      const g = await bridge.dealListingsGone({ ids: ids });
      if (g.ok) {
        show(g);
        if (st.rows.map(function (d) { return d.id; }).join() !== before) { badge(); redraw(); await readNew(); } // some left, or one is back
      }
      await loadTerms(all.filter(function (d) { return !(g.ok && g.data[d.idListing]); }), g.ok);
      await runAuto();
    })().catch(function (e) { st.error = e && e.message ? e.message : String(e); done(st); })
      .finally(function () { running = null; listing = null; badge(); });
    return listing;
  }

  /** The nav button shows how many deals wait on your reply. */
  function badge() {
    const b = document.querySelector('.navbtn[data-view="deals"]'); if (!b) return;
    const st = state(), n = D.inbox(st.rows.filter(active).filter(shown), st.msgs, readMarks()).filter(function (d) { return d.turn === 'you'; }).length;
    let c = b.querySelector('.navcount');
    if (!n) { if (c) c.remove(); return; }
    if (!c) { c = h('span', { class: 'navcount' }); b.appendChild(c); }
    c.textContent = String(n); b.title = n + ' deal(s) waiting on your reply';
  }

  /** Background refresh while the app is open (needs the secret key). Redraws the tab if it is showing. */
  const confirmOn = function () { const v = S.settings.confirmDealMessages; return v !== 0 && v !== false; };

  // ---- Auto-responses (Amr 2026-12-03; rules in core/deals.js autoDue): checked after every deal-list refresh (every
  // 5 minutes while the app is open, every minute on the Deals tab). Rules live in settings.dealRules (off until Amr
  // turns one on); what has fired is kept in localStorage { "<deal>:<rule>": { theirs, at, ok, error } } so a rule
  // sends once per silence. Hidden deals are skipped. Auto-responses skip the send confirmation by design; each one
  // goes into the post log with its rule name. At most one per deal per run.
  const AUTO_KEY = 'uex.dealAuto';
  function autoFired(all) {
    if (all) { try { localStorage.setItem(AUTO_KEY, JSON.stringify(all)); } catch (e) { /* storage full */ } return all; }
    try { return JSON.parse(localStorage.getItem(AUTO_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  const clone = function (x) { return JSON.parse(JSON.stringify(x)); };
  function rules() { return Array.isArray(S.settings.dealRules) ? S.settings.dealRules : clone(D.DEFAULT_RULES); }
  /** [{ d, rule, due }] for every shown deal with messages loaded that a rule (from `list`) would answer now. */
  function dueNow(list) {
    const st = state(), fired = autoFired(), now = Date.now(), out = [];
    st.rows.filter(function (d) { return shown(d) && st.msgs[d.id]; }).forEach(function (d) {
      for (const rule of list) {
        const due = D.autoDue(d, st.msgs[d.id], rule, fired, now);
        if (due.due) { out.push({ d: d, rule: rule, due: due }); break; }
      }
    });
    return out;
  }
  /** The last auto-response sent in a deal: { rule, at, ok, error } or null. */
  function lastAuto(d) {
    const fired = autoFired(); let best = null;
    Object.keys(fired).forEach(function (k) { if (k.split(':')[0] === String(d.id) && (!best || fired[k].at > best.at)) best = fired[k]; });
    return best;
  }
  let autoBusy = false;
  async function runAuto() {
    const on = rules().filter(function (r) { return r.enabled && String(r.message || '').trim(); });
    if (autoBusy || !on.length) return;
    autoBusy = true;
    let sent = 0;
    try {
      for (const x of dueNow(on)) {
        const fired = autoFired(), key = D.ruleKey(x.d, x.rule);
        // Recorded before sending, so an overlapping run or a crash can never send it twice.
        fired[key] = { theirs: x.due.theirs, at: Date.now(), rule: x.rule.name };
        autoFired(fired);
        const text = D.fillTemplate(x.rule.message, x.d, x.rule).trim();
        const r = await bridge.sendDealMessage({ deal: { id: x.d.id, hash: x.d.hash, title: x.d.title, other: x.d.other }, message: text,
          production: S.settings.production !== false, auto: x.rule.name || 'auto-response' });
        const f2 = autoFired();
        if (f2[key]) { f2[key].ok = r.ok; if (!r.ok) f2[key].error = r.error; autoFired(f2); }
        if (r.ok) { sent++; await loadMessages(x.d); }
        else ui.toast('Auto-response to ' + x.d.other + ' not sent: ' + r.error, 'err');
      }
    } finally { autoBusy = false; }
    if (sent) { ui.toast('Sent ' + sent + ' auto-response' + (sent > 1 ? 's' : '') + ' (see Post log).', 'ok'); badge(); redraw(); }
  }

  /** Editor for the rules. Saving with a rule on shows which deals it would answer right away, and lets you send to
   *  them or skip them (only later silences count). */
  function rulesDialog(after) {
    const list = clone(rules());
    const box = h('div', { class: 'autorules' });
    const close = ui.modal(box);
    draw();
    function draw() {
      box.textContent = '';
      box.appendChild(h('h1', { text: 'Auto-responses' }));
      box.appendChild(h('p', { class: 'small muted', text: 'A rule posts its message in a deal when your last message has gone unanswered for the number of days you set. It sends once per silence: again only after they write and then go quiet again. Rules run while UEX Companion is open, skip hidden deals, and do not ask for confirmation. Every one goes into the Post log.' }));
      list.forEach(function (r, i) {
        const days = h('input', { type: 'number', min: 0.5, step: 0.5, value: r.days, class: 'qty' });
        days.addEventListener('input', function () { r.days = Number(days.value) || 0; });
        const role = h('select', { onchange: function () { r.role = role.value; } },
          [['any', 'selling or buying'], ['seller', 'I am selling'], ['buyer', 'I am buying']].map(function (x) { return h('option', { value: x[0], text: x[1] }); }));
        role.value = r.role || 'any';
        const name = h('input', { type: 'text', value: r.name || '' }); name.addEventListener('input', function () { r.name = name.value; });
        const msg = h('textarea', { rows: 3 }); msg.value = r.message || ''; msg.addEventListener('input', function () { r.message = msg.value; prev(); });
        const preview = h('div', { class: 'small muted msgpreview' });
        const sample = { other: 'Bob', title: 'NDB-30 Repeater', price: 400000 };
        const prev = function () { preview.textContent = 'Example: ' + D.fillTemplate(r.message, sample, r); };
        prev();
        box.appendChild(h('div', { class: 'card' },
          h('div', { class: 'row' }, h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!r.enabled, onchange: function (e) { r.enabled = e.currentTarget.checked; } }), 'On'),
            name, h('div', { class: 'spacer' }), h('button', { class: 'b sm', text: 'Remove', onclick: function () { list.splice(i, 1); draw(); } })),
          h('div', { class: 'row' }, 'When my last message has had no reply for ', days, ' days, in deals where ', role),
          msg, h('div', { class: 'small muted', text: 'Placeholders: {name} (the other side), {item}, {days}, {deadline} (one day from sending), {price} (asking price when the deal started).' }),
          preview));
      });
      box.appendChild(h('div', { class: 'row' },
        h('button', { class: 'b sm', text: 'Add rule', onclick: function () { list.push(Object.assign(clone(D.DEFAULT_RULES[0]), { id: 'r' + Date.now().toString(36), name: 'New rule' })); draw(); } }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'b', text: 'Cancel', onclick: function () { close(); } }),
        h('button', { class: 'b primary', text: 'Save', onclick: save })));
    }
    async function save() {
      const clean = list.filter(function (r) { return String(r.message || '').trim(); });
      clean.forEach(function (r) { r.days = Math.max(0.5, Number(r.days) || 3); });
      S.settings.dealRules = clean;
      await bridge.saveSettings({ settings: { dealRules: clean } });
      close();
      const now = dueNow(clean.filter(function (r) { return r.enabled; }));
      if (now.length) {
        const pick = await new Promise(function (res) {
          const c = ui.modal(h('div', {}, h('h1', { text: 'Send to ' + now.length + ' deal(s) now?' }),
            h('p', { text: 'These deals already match a rule that is on:' }),
            h('ul', {}, now.map(function (x) { return h('li', { text: x.d.other + ', ' + (L.stripQualitySuffix(x.d.title) || 'listing #' + x.d.idListing) + ': no reply since ' + new Date(x.due.since).toLocaleDateString() + ' (' + (x.rule.name || 'rule') + ')' }); })),
            h('div', { class: 'row' }, h('div', { class: 'spacer' }),
              h('button', { class: 'b', text: 'Skip these, only later ones', onclick: function () { c(); res('skip'); } }),
              h('button', { class: 'b primary danger', text: 'Send now', onclick: function () { c(); res('send'); } }))));
        });
        if (pick === 'skip') {
          const fired = autoFired();
          now.forEach(function (x) { fired[D.ruleKey(x.d, x.rule)] = { theirs: x.due.theirs, at: Date.now(), rule: x.rule.name, skipped: true }; });
          autoFired(fired);
        } else await runAuto();
      }
      if (after) after();
    }
  }

  /** Background refresh (needs the secret key): every 5 minutes, and while the Deals tab is showing (Amr
   *  2026-12-02: see replies quickly) the open deal's messages every 30 s and the deal list every minute.
   *  Redraws only when something changed, and never while you are typing. */
  let fastTicks = 0;
  async function fastTick() {
    if (S.view !== 'deals' || !S.creds || !S.creds.secret) return;
    const st = state();
    fastTicks++;
    const d = selected && st.rows.find(function (x) { return x.id === selected; });
    const sig = function () { return JSON.stringify(st.rows.map(function (x) { return [x.id, x.modified]; })) + '|' + (d && st.msgs[d.id] ? st.msgs[d.id].length + ':' + (st.msgs[d.id].length ? st.msgs[d.id][st.msgs[d.id].length - 1].id : '') : ''); };
    const before = sig();
    if (d) await loadMessages(d);
    if (fastTicks % 2 === 0) await refresh();
    if (sig() !== before) { badge(); redraw(); }
  }
  function start() {
    if (timer) return;
    const tick = function () {
      if (!S.creds || !S.creds.secret) return;
      refresh().then(redraw);
    };
    tick(); timer = setInterval(tick, REFRESH_MS);
    setInterval(function () { fastTick().catch(function (e) { ui.logError('deals:fastTick', e); }); }, 30000);
  }

  const ago = function (t) {
    if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  };
  const money = function (v, cur) { return v ? ui.fmt(v) + ' ' + (cur === 'UEC' || !cur ? 'aUEC' : cur) : ''; };
  const TURN = { you: ['Your turn', 'warn'], new: ['New, no messages', 'warn'], them: ['Waiting on them', ''], read: ['Read', ''] };

  async function view(main) {
    const pane = h('div', { class: 'pane' });
    main.appendChild(pane);
    const st = state();
    if (!S.creds || !S.creds.secret) {
      pane.appendChild(h('div', { class: 'card' }, h('h1', { text: 'Deals' }),
        h('p', { text: 'The Deals tab needs your UEX secret key (Settings): UEX only shows your negotiations to it.' })));
      return;
    }
    if (!st.at) {
      pane.appendChild(h('div', { class: 'muted', text: 'Reading your deals from UEX…' }));
      await refresh();
      if (S.view !== 'deals') return;
    }
    draw();

    function draw() {
      const keep = keptScroll || (pane.isConnected ? { pane: pane.scrollTop, list: (pane.querySelector('.deallist') || {}).scrollTop || 0 } : null);
      keptScroll = null;
      build();
      if (keep) {
        const restore = function () { pane.scrollTop = keep.pane; const l = pane.querySelector('.deallist'); if (l) l.scrollTop = keep.list; };
        restore(); requestAnimationFrame(restore);
      }
    }
    function build() {
      pane.textContent = '';
      const all = st.rows.filter(function (d) { return filter === 'all' || d.role === filter; });
      // Older deals known to have no real message are not counted (they never show).
      const old = all.filter(function (d) { const t = st.msgs[d.id] ? D.turn(st.msgs[d.id]) : null; return !active(d) && t !== 'new'; }).length;
      if (showOld && st.rows.some(function (d) { return !active(d) && !st.msgs[d.id]; })) loadOld();
      const visible = showOld ? all : all.filter(active);
      const hidden = visible.filter(function (d) { return !shown(d); }).length;
      // Deals nobody has written in yet are left out (Amr 2026-12-02); recent ones appear once their messages are read.
      // Search by the other side's name or username (Amr 2026-12-04).
      const whoL = who.trim().toLowerCase();
      const rows = D.inbox(showHidden ? visible : visible.filter(shown), st.msgs, readMarks()).filter(hasMessages)
        .filter(function (d) { return !whoL || (d.other + ' ' + d.otherUsername).toLowerCase().indexOf(whoL) >= 0; });
      if (sortBy !== 'turn') {
        const od = function (d) { const o = orderOf(d.id); return o.lines.length ? o.createdAt || 0 : 0; };
        rows.sort(function (a, b) {
          if (sortBy === 'activity') return b.modified - a.modified;
          const x = od(a), y = od(b);
          if (!x !== !y) return x ? -1 : 1; // deals with an order first
          return (sortBy === 'order-old' ? x - y : y - x) || b.modified - a.modified;
        });
      }
      const waiting = rows.filter(function (d) { return d.turn === 'you'; }).length;
      const refreshBtn = h('button', { class: 'b sm', text: 'Refresh', onclick: async function () {
        refreshBtn.disabled = true; refreshBtn.textContent = 'Refreshing…'; await refresh(); if (S.view === 'deals') draw();
      } });
      const onRules = rules().filter(function (r) { return r.enabled; }).length;
      const autoBtn = h('button', { class: 'b sm', text: 'Auto-responses' + (onRules ? ' (' + onRules + ' on)' : '') + '…', title: 'Messages sent for you when a deal goes quiet',
        onclick: function () { rulesDialog(function () { if (S.view === 'deals') draw(); }); } });
      const nOrdered = st.rows.filter(function (d) { return orderOf(d.id).lines.length; }).length;
      const reqBtn = h('button', { class: 'b sm', text: 'Requisition list…', title: 'Every material needed to craft the orders of your open deals (' + nOrdered + ' with an order)',
        onclick: function () { requisitionDialog(); } });
      const roleSel = h('select', { onchange: function () { filter = roleSel.value; draw(); } },
        [['all', 'Selling and buying'], ['seller', 'Selling'], ['buyer', 'Buying']].map(function (x) { return h('option', { value: x[0], text: x[1] }); }));
      roleSel.value = filter;
      const sortSel = h('select', { title: 'Order of the deal list', onchange: function () {
        sortBy = sortSel.value; try { localStorage.setItem('uex.dealSort', sortBy); } catch (e) { /* ignore */ } draw();
      } }, [['turn', 'Sort: your turn first'], ['order-new', 'Sort: order date, newest'], ['order-old', 'Sort: order date, oldest'], ['activity', 'Sort: last activity']]
        .map(function (x) { return h('option', { value: x[0], text: x[1] }); }));
      sortSel.value = sortBy;
      const oldChk = h('label', { class: 'chk small', title: 'UEX keeps a deal open until someone closes or aborts it, so old unfinished ones pile up.' },
        h('input', { type: 'checkbox', checked: showOld, onchange: function (e) { showOld = e.currentTarget.checked; draw(); } }),
        'Show ' + old + ' with no activity for ' + ACTIVE_DAYS + '+ days');
      const hidChk = h('label', { class: 'chk small', title: 'Deals you hid for a while. A hidden deal comes back when its time is up or when the other side writes.' },
        h('input', { type: 'checkbox', checked: showHidden, onchange: function (e) { showHidden = e.currentTarget.checked; draw(); } }),
        'Show hidden (' + hidden + ')');
      const searchIn = h('input', { type: 'search', class: 'dealsearch', placeholder: 'Search by username…', value: who, title: 'Show only deals with this person (name or username)' });
      searchIn.addEventListener('input', function () {
        who = searchIn.value; const at = searchIn.selectionStart; draw();
        const n = pane.querySelector('.dealsearch'); if (n) { n.focus(); try { n.setSelectionRange(at, at); } catch (e) { /* ignore */ } }
      });
      pane.appendChild(h('div', { class: 'row dealhead' }, h('h1', { text: 'Deals' }),
        h('span', { class: 'small muted', text: rows.length + ' open, ' + waiting + ' waiting on you' + (st.at ? ' · updated ' + new Date(st.at).toLocaleTimeString() : '') + (st.loading ? ' · reading messages (' + st.loading + ' left)…' : '') + (showOld && st.oldLoading ? ' · reading older deals (' + st.oldLoading + ' left)…' : '') }),
        h('div', { class: 'spacer' }), searchIn, hidChk, old ? oldChk : null, roleSel, sortSel, refreshBtn, autoBtn, reqBtn, ui.link('All deals on UEX', D.INBOX_URL)));
      if (st.error) pane.appendChild(h('div', { class: 'card bad', text: 'Could not read your deals: ' + st.error }));
      pane.appendChild(h('p', { class: 'small muted', text: 'Replies are sent from here. Accepting, closing a deal and entering the deal value happen on the UEX website: use Open chat on UEX.' }));
      if (!rows.length && whoL) { pane.appendChild(h('div', { class: 'card muted', text: 'No deals shown with anyone matching "' + who.trim() + '".' + (hidden && !showHidden ? ' Hidden deals are not searched until you tick Show hidden.' : '') })); return; }
      if (!rows.length) { pane.appendChild(h('div', { class: 'card muted', text: st.loading || (showOld && st.oldLoading) ? 'Reading messages from UEX…' : hidden && !showHidden ? 'No deals to show (' + hidden + ' hidden).' : old && !showOld ? 'No deals with activity in the last ' + ACTIVE_DAYS + ' days.' : 'No open deals.' })); return; }
      if (!selected || !rows.some(function (d) { return d.id === selected; })) selected = rows[0].id;
      const list = h('div', { class: 'deallist' });
      rows.forEach(function (d) {
        const t = TURN[d.turn] || ['', ''];
        const snippet = d.last ? (d.last.mine ? 'You: ' : '') + (d.last.event ? '[' + d.last.event + ']' : d.last.text) : '';
        list.appendChild(h('div', { class: 'dealitem' + (d.id === selected ? ' sel' : ''), onclick: function () { selected = d.id; draw(); } },
          h('div', { class: 'row' }, h('b', { text: L.stripQualitySuffix(d.title) || 'Listing #' + d.idListing }), h('div', { class: 'spacer' }),
            d.unread ? h('span', { class: 'badge bad', text: d.unread + ' unread' }) : null,
            draft(d.id) ? h('span', { class: 'badge', text: 'Draft' }) : null,
            orderOf(d.id).lines.length ? h('span', { class: 'badge ok', text: 'Order ' + new Date(orderOf(d.id).createdAt).toLocaleDateString(), title: 'Order started ' + new Date(orderOf(d.id).createdAt).toLocaleString() + ' (' + orderOf(d.id).lines.length + ' line(s))' }) : null,
            hiddenUntil(d) ? h('span', { class: 'badge', text: 'Hidden', title: 'Hidden until ' + new Date(hiddenUntil(d)).toLocaleString() }) : null,
            t[0] ? h('span', { class: 'badge ' + t[1], text: t[0] }) : null),
          h('div', { class: 'small muted' }, (d.role === 'seller' ? 'Buyer ' : 'Seller ') + d.other + ' · ' + money(d.price, d.currency) + ' · ' + ago(d.modified)),
          snippet ? h('div', { class: 'small snippet', text: snippet.length > 120 ? snippet.slice(0, 117) + '…' : snippet }) : null));
      });
      const d = rows.find(function (x) { return x.id === selected; });
      // Close List (Amr 2026-12-04): under the deals, a plain link to each deal whose last message is yours and has
      // had no reply for over 3 days, so they can be closed on UEX in one pass. Uses the deals shown above.
      const toClose = D.closeList(rows, st.msgs, 3);
      const closeBox = toClose.length ? h('div', { class: 'card closelist' },
        h('h3', { text: 'Close List (' + toClose.length + ')', title: 'Deals where your last message has had no reply for over 3 days. Each link opens the chat on UEX, where the deal is closed.' }),
        h('ol', {}, toClose.map(function (x) {
          return h('li', {}, ui.link(x.deal.other + ': ' + (L.stripQualitySuffix(x.deal.title) || 'Listing #' + x.deal.idListing), D.chatUrl(x.deal)),
            h('span', { class: 'small muted', text: ' ' + ago(x.since) }));
        }))) : null;
      pane.appendChild(h('div', { class: 'dealsgrid' }, h('div', { class: 'dealcol' }, list, closeBox), chat(d)));
    }

    /** "Hide for…" while shown; "Hidden until … · Unhide" while hidden. */
    function hideControl(d) {
      const until = hiddenUntil(d);
      if (until) return h('span', { class: 'small muted' }, 'Hidden until ' + new Date(until).toLocaleString() + ' ',
        h('button', { class: 'b sm', text: 'Unhide', onclick: function () { setHidden(d.id, 0); badge(); draw(); } }));
      const sel = h('select', { class: 'hidesel', title: 'Hide this deal from the list for a while. It comes back sooner if the other side writes.', onchange: function () {
        if (!sel.value) return; setHidden(d.id, Number(sel.value)); selected = null; badge(); draw();
      } }, [h('option', { value: '', text: 'Hide for…' })].concat(HIDE_FOR.map(function (x) { return h('option', { value: x[0], text: x[1] }); })));
      return sel;
    }

    /** "Mark as read" while it is your turn; "Mark as unread" once marked. The mark lifts by itself when they write. */
    function readControl(d) {
      if (d.turn === 'read') return h('button', { class: 'b sm', text: 'Mark as unread', title: 'Show "Your turn" on this deal again',
        onclick: function () { setRead(d.id, 0); badge(); draw(); } });
      if (d.turn !== 'you' || !st.msgs[d.id]) return null;
      return h('button', { class: 'b sm', text: 'Mark as read', title: 'Drop "Your turn" from this deal until ' + d.other + ' writes again',
        onclick: function () { setRead(d.id, D.lastTheirsAt(st.msgs[d.id])); badge(); draw(); } });
    }

    function chat(d) {
      const msgs = st.msgs[d.id] || [];
      const l = D.listingFor(d, S.listings);
      const box = h('div', { class: 'dealchat' });
      box.appendChild(h('div', { class: 'card' },
        h('div', { class: 'row' }, h('h2', { text: L.stripQualitySuffix(d.title) || 'Listing #' + d.idListing }), h('div', { class: 'spacer' }),
          h('span', { class: 'badge', text: d.role === 'seller' ? 'You sell' : 'You buy' })),
        h('div', { class: 'small muted', text: (d.role === 'seller' ? 'Buyer: ' : 'Seller: ') + d.other + (d.otherUsername && d.otherUsername !== d.other ? ' (' + d.otherUsername + ')' : '') +
          ' · asking ' + money(d.price, d.currency) + (d.unit ? ' per ' + d.unit : '') + ' when it started · opened ' + new Date(d.opened).toLocaleString() }),
        h('div', { class: 'row' }, ui.link('Open chat on UEX', D.chatUrl(d)), D.listingUrl(d) ? ui.link('Listing on UEX', D.listingUrl(d)) : null,
          l ? h('button', { class: 'b sm', text: 'Open listing in the app', onclick: function () { S.selectedId = l.id; S.nav(L.isLive(l) ? 'live' : 'manual'); } }) : null,
          h('div', { class: 'spacer' }), readControl(d), hideControl(d)),
        (function () {
          const a = lastAuto(d); if (!a || a.skipped) return null;
          return h('div', { class: 'small ' + (a.ok === false ? 'bad' : 'muted'), text: 'Auto-response "' + (a.rule || 'rule') + '" ' + (a.ok === false ? 'failed ' + ago(a.at) + ': ' + (a.error || '') : 'sent ' + ago(a.at)) });
        })()));
      if (l) box.appendChild(context(l, termsOf(d)));
      // The order builder sits right under the listing's quality/price card (Amr 2026-12-02); filled in below,
      // once the reply box it can write into exists.
      const orderSlot = h('div'); box.appendChild(orderSlot);
      // Usually read already by the background refresh; a deal opened before that gets its prices now.
      if (d.role === 'seller' && d.idListing && state().terms[d.id] === undefined) {
        loadTerms([d]).then(function () { if (selected === d.id) redraw(); });
      }
      const thread = h('div', { class: 'card thread' });
      if (!st.msgs[d.id]) {
        thread.appendChild(h('div', { class: 'muted', text: 'Loading messages…' }));
        loadMessages(d).then(function (ok) { if (!ok) ui.toast('Could not read this deal’s messages from UEX. Try Refresh.', 'err'); else if (selected === d.id) redraw(); });
      } else if (!msgs.length) thread.appendChild(h('div', { class: 'muted', text: 'No messages yet.' }));
      msgs.forEach(function (m) {
        if (m.event) { thread.appendChild(h('div', { class: 'msg event small muted', text: m.event + (m.text ? ': ' + m.text : '') + ' · ' + new Date(m.at).toLocaleString() })); return; }
        thread.appendChild(h('div', { class: 'msg ' + (m.mine ? 'mine' : 'theirs') },
          h('div', { class: 'small muted', text: (m.mine ? 'You' : m.fromName) + ' · ' + new Date(m.at).toLocaleString() + (m.mine && m.readAt ? ' · read' : '') }),
          h('div', { class: 'msgtext', text: m.text })));
      });
      box.appendChild(thread);
      // Jump to the newest message only for a newly opened deal or a new message; otherwise keep where you were.
      const tk = d.id + ':' + msgs.length, prevT = threadScroll;
      setTimeout(function () { thread.scrollTop = prevT && prevT.key === tk && prevT.top != null ? prevT.top : thread.scrollHeight; }, 0);
      thread.addEventListener('scroll', function () { threadScroll = { key: tk, top: thread.scrollTop }; });
      threadScroll = { key: tk, top: null };

      const ta = h('textarea', { rows: 3, placeholder: 'Reply to ' + d.other + '…' });
      ta.value = draft(d.id);
      ta.addEventListener('input', function () { draft(d.id, ta.value); });
      /** Shows the exact text, asks, then posts it to this deal's chat. Returns true when sent. Never retried. */
      async function sendText(text, btn) {
        text = String(text || '').trim(); if (!text) { ui.toast('Write a message first.', 'err'); return false; }
        const live = S.settings.production !== false;
        // On by default; Amr can turn it off here or in Settings (confirmDealMessages, 2026-12-02). ui.check stores 0/1.
        const ok = !confirmOn() || await ui.confirmBox('Send this message on UEX?', h('div', {},
          h('p', { text: 'To ' + d.other + ', in the deal for ' + (L.stripQualitySuffix(d.title) || 'listing #' + d.idListing) + (live ? '. This is a real message on UEX.' : ' (sandbox).') }),
          h('pre', { class: 'msgpreview', text: text })), 'Send on UEX', live);
        if (!ok) return false;
        const label = btn.textContent; btn.disabled = true; btn.textContent = 'Sending…';
        const r = await bridge.sendDealMessage({ deal: { id: d.id, hash: d.hash, title: d.title, other: d.other }, message: text, production: live });
        if (!r.ok) { btn.disabled = false; btn.textContent = label; ui.toast('Not sent: ' + r.error, 'err'); return false; }
        ui.toast('Sent to ' + d.other, 'ok');
        const m = await bridge.dealMessages({ hash: d.hash, id: d.id });
        if (m.ok) st.msgs[d.id] = D.messages(m.data, d.me);
        return true;
      }
      const send = h('button', { class: 'b primary', text: 'Send…', onclick: async function () {
        if (await sendText(ta.value, send)) { ta.value = ''; draft(d.id, ''); badge(); if (S.view === 'deals') draw(); }
      } });
      const confirmChk = h('input', { type: 'checkbox', checked: confirmOn(), onchange: function (e) {
        S.settings.confirmDealMessages = e.currentTarget.checked ? 1 : 0;
        bridge.saveSettings({ settings: { confirmDealMessages: S.settings.confirmDealMessages } });
      } });
      box.appendChild(h('div', { class: 'card' }, ta, h('div', { class: 'row' },
        h('label', { class: 'chk small', title: 'Also in Settings. When off, Send and Send invoice post straight away.' }, confirmChk, 'Confirm before sending'),
        h('div', { class: 'spacer' }), send)));
      orderSlot.replaceWith(orderCard(d, l, ta, function (text, btn) {
        return sendText(text, btn).then(function (sent) { if (sent) { badge(); if (S.view === 'deals') draw(); } return sent; });
      }));
      return box;
    }
  }

  // ---- Order: an invoice built per deal (Amr 2026-12-02). Lines are items at a quality band, priced from the
  // listing's band prices (editable), with a percentage discount. Kept per deal in localStorage like reply drafts.
  // "Send invoice" posts it to the chat through the same confirm-first step as any reply.
  const ORDER_KEY = 'uex.dealOrders';
  function orderOf(id, o) {
    let all = {}; try { all = JSON.parse(localStorage.getItem(ORDER_KEY) || '{}') || {}; } catch (e) { all = {}; }
    if (o === undefined) {
      const x = all[id] || { lines: [], discountPct: 0 };
      // Order date (v1.9.26): when its first line was added. Orders made before then get the time they are first seen.
      if (x.lines.length && !x.createdAt) { x.createdAt = Date.now(); try { localStorage.setItem(ORDER_KEY, JSON.stringify(all)); } catch (e) { /* storage full */ } }
      return x;
    }
    if (o.lines.length || Number(o.discountPct) || o.pickup) all[id] = o; else delete all[id];
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(all)); } catch (e) { /* storage full */ }
    return o;
  }
  /** A deal's opening prices as bandOptions rows. `tier` keeps the quality range on the line, as the listing's table may
   *  have dropped that band since (then band is -1). */
  function termOptions(l, terms) {
    const t = L.effectiveTable(l);
    return terms.tiers.map(function (x) {
      const tier = { min: x.min, max: x.max };
      return { band: t ? t.bands.findIndex(function (b) { return Number(b.min) === x.min; }) : -1, tier: tier, ref: x.ref, label: P.bandLabel(tier, S.settings.bandNames), price: x.price };
    });
  }
  /** Each band of a listing with its price: [{ band, label, price }]; one 'Listed price' row without a table. */
  function bandOptions(l) {
    const t = L.effectiveTable(l), price = Number(l.price) || 0;
    if (!t || !price) return [{ band: -1, label: 'Listed price', price: price || null }];
    const prices = P.bandPrices(t, price, l.priceStep != null ? l.priceStep : L.DEFAULT_PRICE_STEP);
    return t.bands.map(function (b, i) { return { band: i, label: P.bandLabel(b, S.settings.bandNames), price: prices[i] }; });
  }
  const listingName = function (l) { return L.stripQualitySuffix(l.label || l.title || '').trim() || 'Untitled'; };
  const lineTotal = function (x) { return (Number(x.price) || 0) * (Number(x.qty) || 0); };
  function totals(o) {
    const sub = o.lines.reduce(function (a, x) { return a + lineTotal(x); }, 0);
    const pct = Math.min(100, Math.max(0, Number(o.discountPct) || 0)), off = Math.round(sub * pct / 100);
    return { sub: sub, pct: pct, off: off, total: sub - off };
  }
  /** bonuses: per line, its primary bonus text or ''; note: a sentence under the total. */
  function invoiceText(o, bonuses, note) {
    const t = totals(o);
    const lines = o.lines.map(function (x, i) {
      return '- ' + x.qty + ' x ' + x.name + (x.band >= 0 || x.tier ? ', ' + P.tierText(x.bandLabel) : '') + (x.unit && x.unit !== 'unit' ? ' (per ' + x.unit + ')' : '') +
        ': ' + ui.fmt(x.price) + ' each = ' + ui.fmt(lineTotal(x)) + ' aUEC' + (bonuses && bonuses[i] ? '\n  Bonuses: ' + bonuses[i] : '') +
        (x.sec > 0 ? '\n  Secondary bonuses at ' + CR.TIER_NAMES[x.sec] + ': +' + x.secPct + '% (' + ui.fmt(CR.splitUpcharge(x.price, x.secPct).up) + ' aUEC' + (x.qty > 1 ? ' each' : '') + ', included)' : '');
    });
    return ['Invoice'].concat(lines, [''], t.pct ? ['Subtotal: ' + ui.fmt(t.sub) + ' aUEC', 'Discount (' + t.pct + '%): -' + ui.fmt(t.off) + ' aUEC'] : [],
      ['Total: ' + ui.fmt(t.total) + ' aUEC'], note ? ['', note] : []).join('\n');
  }
  const CR = UEX.crafting;
  /** An order line for crafting.orderMaterials: secondary-only slots at the secondary tier the buyer pays for (500 when
   *  free), the rest at the line's band minimum. */
  function matLine(x, craft, name) { return { craft: craft, qty: x.qty, q: lineQ(x), secQ: CR.TIER_MINS[x.sec || 0], name: name || x.name }; }
  /** The band an order line is at: its listing's table, else the standard bands. */
  function lineBand(x) {
    if (x.tier) return x.tier;
    const l = x.listingId ? S.listings.find(function (y) { return y.id === x.listingId; }) : null, t = l ? L.effectiveTable(l) : null;
    const b = t ? t.bands[x.band >= 0 ? x.band : t.refBand] : !l ? P.STD_BANDS[x.band] : null;
    return b && (x.q == null || Number(x.q) === Number(b.min)) ? b : null; // the table changed since the line was added
  }
  /** An order's pickup: its own once you change it there, else your defaults (settings.pickup). */
  const pickupOf = function (o) { return o.pickup || PK.fresh(S.settings.pickup); };
  /** Called when an invoice is sent or copied: its location is suggested on later ones. */
  function rememberLocation(d, o) {
    const p = pickupOf(o);
    if (d.role !== 'seller' || !p.on || !p.location.trim()) return;
    S.settings.pickupLocations = PK.remember(S.settings.pickupLocations, p.location);
    bridge.saveSettings({ settings: { pickupLocations: S.settings.pickupLocations } });
  }
  /** The Pickup section of the Order card (Amr 2026-12-27, mockup approved): location, weekly days and time, and one-off
   *  (weekend) times that stay on this order. Text and zones come from core/pickup.js. */
  function pickupSection(o, save) {
    const box = h('div', { class: 'pickup' });
    draw();
    return box;

    function draw(message) {
      const p = JSON.parse(JSON.stringify(pickupOf(o)));
      const set = function () { o.pickup = p; save(); };
      const again = function () { set(); draw(); };
      const time = function (obj, key, paint, label) {
        const el = h('input', { type: 'time', value: obj[key], title: label });
        el.addEventListener('input', function () { obj[key] = el.value; set(); paint(); });
        return el;
      };
      const zones = function (date, x) {
        return PK.zoneText(date, x.from, x.to) || (x.from && x.from === x.to ? 'Start and end are the same: left out' : 'Not complete: left out');
      };
      box.textContent = '';
      const on = h('input', { type: 'checkbox', checked: !!p.on });
      on.addEventListener('change', function () { p.on = on.checked; set(); });
      box.appendChild(h('div', { class: 'row' }, h('h3', { text: 'Pickup' }), h('div', { class: 'spacer' }), h('label', { class: 'chk' }, on, 'Add to invoice')));

      const loc = h('input', { type: 'text', value: p.location, placeholder: 'Where the buyer picks it up', list: 'pickuplocs' });
      loc.addEventListener('input', function () { p.location = loc.value; set(); });
      box.appendChild(h('div', { class: 'row' }, h('span', { class: 'k', text: 'Location' }), loc,
        h('datalist', { id: 'pickuplocs' }, (S.settings.pickupLocations || []).map(function (x) { return h('option', { value: x }); }))));

      box.appendChild(h('div', { class: 'row' }, h('span', { class: 'k', text: 'Every week' }), h('span', { class: 'days' }, PK.WEEK.map(function (d) {
        const at = p.days.indexOf(d);
        return h('button', { class: 'b sm' + (at >= 0 ? ' on' : ''), text: PK.DAY_NAMES[d], 'aria-pressed': at >= 0 ? 'true' : 'false', onclick: function () { if (at >= 0) p.days.splice(at, 1); else p.days.push(d); again(); } });
      }))));

      const wz = h('span', { class: 'small muted' });
      const paintWeek = function () { wz.textContent = p.days.length ? zones(PK.today(), p) : 'No days picked: left out'; };
      box.appendChild(h('div', { class: 'row' }, h('span', { class: 'k', text: 'Eastern time' }), time(p, 'from', paintWeek, 'From (Eastern time)'), 'to', time(p, 'to', paintWeek, 'To (Eastern time)'), wz));
      paintWeek();

      // Available now for N hours (Amr 2026-12-27, mockup approved): counts from the tick or the last change of the hours.
      const nz = h('span', { class: 'small muted' }), live = !!PK.untilText(p.now);
      const nowOn = h('input', { type: 'checkbox', checked: live });
      const hrs = h('input', { type: 'number', min: 0.5, max: 24, step: 0.5, value: (p.now && p.now.hours) || 2, title: 'Hours from now' });
      const paintNow = function () {
        const t = PK.untilText(p.now);
        nz.textContent = t ? 'Until ' + t : p.now ? 'Time is up: left out' : nowOn.checked ? 'Type the hours: left out' : '';
      };
      const setNow = function () { p.now = nowOn.checked ? PK.startNow(hrs.value) : null; set(); paintNow(); };
      nowOn.addEventListener('change', setNow);
      hrs.addEventListener('input', function () { if (nowOn.checked) setNow(); });
      box.appendChild(h('div', { class: 'row' }, h('span', { class: 'k', text: 'Right now' }), h('label', { class: 'chk' }, nowOn, 'Available now for'), hrs, 'hours', nz));
      paintNow();

      p.extra.forEach(function (x, i) {
        const z = h('span', { class: 'small muted' });
        const paint = function () { z.textContent = PK.passed(x) ? 'Already passed: left out' : zones(x.date, x); };
        const date = h('input', { type: 'date', value: x.date, title: 'Date' });
        date.addEventListener('input', function () { x.date = date.value; set(); paint(); });
        box.appendChild(h('div', { class: 'row' }, h('span', { class: 'k', text: 'One-off' }), date, time(x, 'from', paint, 'From (Eastern time)'), 'to', time(x, 'to', paint, 'To (Eastern time)'),
          h('button', { class: 'b sm', text: '✕', title: 'Remove', onclick: function () { p.extra.splice(i, 1); again(); } }), z));
        paint();
      });

      box.appendChild(h('div', { class: 'row' },
        h('button', { class: 'b sm', text: '+ Add weekend time', onclick: function () { p.extra.push({ date: PK.nextWeekend(p.extra), from: PK.DEFAULTS.from, to: PK.DEFAULTS.to }); again(); } }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'b sm', text: 'Use my defaults', title: 'Puts your default location, days and time back and removes available now and the one-off times', onclick: function () { delete o.pickup; save(); draw(); } }),
        h('button', { class: 'b sm', text: 'Save as my defaults', title: 'New invoices start with this location, days and time', onclick: async function () {
          const def = PK.defaults(p), locs = PK.remember(S.settings.pickupLocations, p.location);
          const r = await bridge.saveSettings({ settings: { pickup: def, pickupLocations: locs } });
          if (!r.ok) { ui.toast(r.error, 'err'); return; }
          S.settings.pickup = def; S.settings.pickupLocations = locs;
          draw('Saved. New invoices start with this location, days and time.');
        } })));
      box.appendChild(h('div', { class: 'small muted', text: message || 'Available now and one-off times stay on this invoice only.' }));
    }
  }

  /** The invoice as sent: with the pickup details, the primary bonuses of items to be crafted, the secondary-bonus note and the sale agreement (Amr 2026-12-25) when you are selling and any line is still to be
   *  crafted. A line without a listing is looked up as a blueprint, owned ones first; if that fails, a toast says so. */
  async function fullInvoice(d, o) {
    if (d.role !== 'seller') return invoiceText(o);
    const owned = S.blueprintScan && !S.blueprintScan.error ? S.blueprintScan.rows || [] : [];
    const unchecked = [];
    const crafted = await Promise.all(o.lines.map(async function (x) {
      const l = x.listingId ? S.listings.find(function (y) { return y.id === x.listingId; }) : null;
      if (l) return D.toBeCrafted(l);
      const name = String(x.name).toLowerCase();
      if (owned.some(function (r) { return String(r.name).toLowerCase() === name; })) return D.toBeCrafted(null, true);
      try {
        const r = await market.craftByName(x.name);
        if (!r.craft && /failed/.test(r.why || '')) unchecked.push(x.name);
        return D.toBeCrafted(null, !!r.craft);
      } catch (e) { unchecked.push(x.name); return false; }
    }));
    const any = crafted.some(Boolean);
    if (!any && unchecked.length) ui.toast('No sale agreement added: could not check whether ' + unchecked.join(', ') + ' is crafted.', 'err');
    // Primary bonuses at the band ordered; not from a stand-in blueprint (`via`: another piece of the set).
    const lines = await Promise.all(o.lines.map(async function (x, i) {
      if (!crafted[i]) return { text: '', secondary: false };
      const c = await craftForLine(x);
      return D.lineBonuses(c.via ? null : c.craft, lineBand(x), UEX.crafting);
    }));
    const note = lines.some(function (b) { return b.secondary; }) ? UEX.crafting.secondaryNote() : '';
    const pickup = PK.text(pickupOf(o));
    return D.withAgreement(invoiceText(o, lines.map(function (b) { return b.text; }), note) + (pickup ? '\n\n' + pickup : ''), any);
  }

  function orderCard(d, dealListing, ta, sendText) {
    const card = h('div', { class: 'card order' });
    const o = orderOf(d.id);
    const save = function () { orderOf(d.id, o); };
    const sellable = S.listings.filter(function (l) { return Number(l.price) > 0; })
      .sort(function (a, b) { return listingName(a).localeCompare(listingName(b)); });
    draw();
    return card;

    function draw() {
      card.textContent = '';
      card.appendChild(h('div', { class: 'row' }, h('h2', { text: 'Order' }), h('div', { class: 'spacer' }),
        h('span', { class: 'small muted', text: 'Saved with this deal. Nothing goes to UEX until you send it.' })));
      // Item picker (Amr 2026-12-02: a plain list of listings missed the pieces inside set and "All Variants"
      // listings, and things not listed yet): search your listings, owned blueprints and the whole UEX catalog. A
      // piece covered by one of your listings takes that listing's band prices; anything else gets the standard
      // bands and a price you type. No match can still go on as a custom line.
      let pick = null;
      const search = h('input', { type: 'search', class: 'itemsearch', placeholder: 'Search your listings, blueprints or any UEX item…' });
      const results = h('div', { class: 'orderhits' });
      const bSel = h('select'), qty = h('input', { type: 'number', min: 1, step: 1, value: 1, class: 'qty', title: 'Quantity' });
      const priceIn = h('input', { type: 'number', min: 0, step: 1000, class: 'price', placeholder: 'Price each', title: 'Price each (aUEC)' });
      const note = h('span', { class: 'small muted' });
      // The deal's own listing goes at the prices it was opened at, not today's (Amr 2026-12-26).
      const atTerms = function (p) { return p && p.listing && p.listing === dealListing ? termsOf(d) : null; };
      const bandsFor = function (p) {
        if (atTerms(p)) return termOptions(p.listing, atTerms(p));
        if (p && p.listing) return bandOptions(p.listing);
        return P.STD_BANDS.map(function (b, i) { return { band: i, label: P.bandLabel(b, S.settings.bandNames), price: null }; });
      };
      const fillBands = function () {
        bSel.textContent = '';
        const opts = bandsFor(pick);
        opts.forEach(function (b, i) { bSel.appendChild(h('option', { value: i, text: b.label + (b.price ? ' · ' + ui.fmt(b.price) : '') })); });
        const t = pick && pick.listing ? L.effectiveTable(pick.listing) : null;
        const at = opts.findIndex(function (b) { return b.tier ? b.ref : b.band === (t ? t.refBand : P.STD_REF); }), want = String(Math.max(0, at));
        if ([].some.call(bSel.options, function (op) { return op.value === want; })) bSel.value = want;
        fillPrice();
      };
      const fillPrice = function () {
        const b = bandsFor(pick)[Number(bSel.value)];
        priceIn.value = b && b.price ? b.price : '';
        paintNote(b);
      };
      // Says when the price has to be typed: custom and unlisted items, and negotiable tiers of a listing (v1.9.50).
      const paintNote = function (b) {
        const from = !pick ? '' : pick.kind === 'custom' ? 'Custom item: type its price.' : !pick.listing ? 'Not in your listings: type its price.'
          : pick.kind === 'listing' ? '' : 'Prices from your listing ' + listingName(pick.listing);
        const own = pick && pick.listing && pick.listing === dealListing ? state().terms[d.id] : null;
        const when = own && own.tiers ? 'Prices from when this deal was opened.' : own === 'failed' ? 'Could not read the prices this deal was opened at from UEX: these are your current ones.' : '';
        note.textContent = [from, when, pick && pick.listing && b && !b.price ? b.label + ' is negotiable: type the price you agreed.' : ''].filter(Boolean).join(' · ');
      };
      bSel.addEventListener('change', fillPrice);
      const choose = function (p, quiet) {
        pick = p; search.value = p.name; results.textContent = '';
        fillBands(); if (!quiet) (priceIn.value ? qty : priceIn).focus();
      };
      const sources = function () {
        const sc = S.blueprintScan && !S.blueprintScan.error ? S.blueprintScan.rows || [] : [];
        return { listings: sellable.map(function (l) { return { name: listingName(l), listing: l }; }),
          blueprints: sc.map(function (r) { return r.name; }), catalog: (S.catalog && S.catalog.items) || [],
          cover: function (name, item) { return UEX.blueprints.listingFor(name, sellable, item); } };
      };
      const KIND = { listing: 'Your listing', blueprint: 'Blueprint', item: 'UEX item' };
      const showHits = function () {
        results.textContent = '';
        const q = search.value.trim();
        const hits = D.orderItems(q, sources(), 30);
        hits.forEach(function (x) {
          results.appendChild(h('div', { class: 'orderhit', onmousedown: function (e) { e.preventDefault(); choose(x); } },
            h('span', { text: x.name }), h('span', { class: 'small muted', text: KIND[x.kind] + (x.kind !== 'listing' && x.listing ? ' · priced by ' + listingName(x.listing) : '') })));
        });
        if (q) results.appendChild(h('div', { class: 'orderhit', onmousedown: function (e) { e.preventDefault(); choose({ name: q, kind: 'custom', listing: null }); } },
          h('span', { text: 'Add "' + q + '" as a custom item' })));
      };
      search.addEventListener('input', function () { pick = null; note.textContent = ''; showHits(); });
      search.addEventListener('focus', showHits);
      search.addEventListener('blur', function () { setTimeout(function () { results.textContent = ''; }, 150); });
      search.addEventListener('keydown', function (e) { if (e.key === 'Enter') { const first = results.querySelector('.orderhit'); if (first) { e.preventDefault(); first.dispatchEvent(new MouseEvent('mousedown')); } } });
      const addBtn = h('button', { class: 'b sm primary', text: 'Add', onclick: function () {
        if (!pick && search.value.trim()) choose({ name: search.value.trim(), kind: 'custom', listing: null });
        if (!pick) { search.focus(); return; }
        if (pick.listing && pick.listing === dealListing && d.role === 'seller' && state().terms[d.id] === undefined) { ui.toast('Still reading this deal’s prices from UEX. Try again in a moment.', 'err'); return; }
        const b = bandsFor(pick)[Number(bSel.value)];
        const l = pick.listing, price = D.typedPrice(priceIn.value);
        // A blank price used to go on the order as 0 (Amr 2026-12-26: a negotiable Pitman tier). A typed 0 is kept.
        if (price == null) { ui.toast('Type a price for ' + pick.name + ' first.', 'err'); priceIn.focus(); return; }
        if (!o.lines.length || !o.createdAt) o.createdAt = o.createdAt && o.lines.length ? o.createdAt : Date.now();
        o.lines.push({ listingId: l ? l.id : null, name: pick.name, band: b ? b.band : -1, bandLabel: b ? b.label : '', tier: b && b.tier ? b.tier : undefined, unit: (l && l.unit) || 'unit', q: b && b.tier ? b.tier.min : lineQ({ listingId: l ? l.id : null, band: b ? b.band : -1 }),
          qty: Math.max(1, Math.round(Number(qty.value) || 1)), price: price });
        save(); draw();
      } });
      card.appendChild(h('div', { class: 'row' }, h('div', { class: 'pickwrap' }, search, results), bSel, qty, priceIn, addBtn));
      card.appendChild(note);
      if (dealListing && sellable.indexOf(dealListing) >= 0) choose({ name: listingName(dealListing), kind: 'listing', listing: dealListing }, true);
      else fillBands();
      if (!S.blueprintScan && bridge.scanBlueprints) bridge.scanBlueprints().then(function (r) { if (r.ok && !S.blueprintScan) S.blueprintScan = r.data; });

      const sumEl = h('div', { class: 'ordersum' });
      const sum = function () {
        const t = totals(o); sumEl.textContent = '';
        if (t.pct) sumEl.appendChild(h('div', { class: 'small muted', text: 'Subtotal ' + ui.fmt(t.sub) + ' · discount ' + t.pct + '% -' + ui.fmt(t.off) }));
        sumEl.appendChild(h('div', { class: 'total', text: 'Total ' + ui.fmt(t.total) + ' aUEC' }));
      };
      const checks = o.lines.map(function () { return h('div'); });
      if (o.lines.length) {
        card.appendChild(h('table', { class: 'ordertbl' },
          h('tr', {}, ['Item', 'Quality', 'Secondary', 'Qty', 'Price each', 'Line total', ''].map(function (x) { return h('th', { text: x }); })),
          o.lines.map(function (x, i) {
            const lt = h('td', { class: 'num', text: ui.fmt(lineTotal(x)) });
            const upd = function () { lt.textContent = ui.fmt(lineTotal(x)); save(); sum(); mats(); };
            const q = h('input', { type: 'number', min: 1, step: 1, value: x.qty, class: 'qty' });
            q.addEventListener('input', function () { x.qty = Math.max(0, Math.round(Number(q.value) || 0)); upd(); });
            const pr = h('input', { type: 'number', min: 0, step: 1000, value: x.price, class: 'price' });
            pr.addEventListener('input', function () { x.price = Math.max(0, Number(pr.value) || 0); upd(); check(); });
            // Secondary tier (Amr 2026-12-25): adds its upcharge % to the price each, and warns when that does not cover
            // the extra material cost (x the cost floor in Settings). Only for items still to be crafted.
            const secTd = h('td'), l = x.listingId ? S.listings.find(function (y) { return y.id === x.listingId; }) : null;
            let craft = null;
            const check = function () {
              const el = checks[i]; el.textContent = ''; el.className = 'small';
              if (!craft || !(x.sec > 0)) return;
              const extra = UEX.valuation.secondaryExtraCost(craft, crafted.prices(), CR.TIER_MINS[x.sec], (l && l.valuation) || {});
              if (extra == null) return;
              const up = CR.splitUpcharge(x.price, x.secPct).up, ok = up >= crafted.floor() * extra;
              el.className = 'small ' + (ok ? 'ok' : 'warn');
              el.textContent = x.name + ': ' + (ok ? 'secondary upcharge ' : '⚠ secondary upcharge too low, ') + ui.fmt(up) + ' vs about ' + ui.fmt(Math.round(extra)) + ' in extra material cost' + (x.qty > 1 ? ' (each)' : '') + '.';
            };
            if (d.role === 'seller') craftForLine(x).then(function (c) {
              if (!c.craft || c.via || !CR.secondaryStats(c.craft).length || (!(x.sec > 0) && !D.toBeCrafted(l, true))) return;
              craft = c.craft;
              const pcts = CR.upcharges(l && l.upcharge);
              const sel = h('select', { title: 'Secondary bonuses: ' + CR.secondaryStats(craft).join(', ') }, CR.TIER_NAMES.map(function (n, k) {
                const p = k === x.sec ? x.secPct : pcts[k];
                return h('option', { value: k, text: n + (k ? ' (+' + p + '%)' : ' (free)'), selected: k === (x.sec || 0) });
              }));
              sel.addEventListener('change', function () {
                const base = x.sec > 0 ? CR.splitUpcharge(x.price, x.secPct).base : Number(x.price) || 0, k = Number(sel.value);
                x.sec = k; x.secPct = pcts[k]; x.price = base + Math.round(base * pcts[k] / 100); pr.value = x.price; upd(); check();
              });
              secTd.appendChild(sel); check();
              const wait = matprices.ensure([craft]);
              if (!crafted.data.prices || wait) Promise.all([crafted.load(false), wait]).then(check, function () { /* no prices: no check */ });
            });
            return h('tr', {}, h('td', { text: x.name + (x.unit && x.unit !== 'unit' ? ' (' + x.unit + ')' : '') }), h('td', { text: x.band >= 0 || x.tier ? x.bandLabel : '' }), secTd,
              h('td', {}, q), h('td', {}, pr), lt,
              h('td', { class: 'nowrap' }, h('button', { class: 'b sm', text: 'Source materials', title: 'Find UEX listings of the materials this line needs', onclick: function () { sourceDialog(x); } }),
                h('button', { class: 'b sm', text: '✕', title: 'Remove', onclick: function () { o.lines.splice(i, 1); save(); draw(); } })));
          })));
        checks.forEach(function (el) { card.appendChild(el); });
      }
      const disc = h('input', { type: 'number', min: 0, max: 100, step: 1, value: o.discountPct || 0, class: 'qty' });
      disc.addEventListener('input', function () { o.discountPct = Number(disc.value) || 0; save(); sum(); });
      card.appendChild(h('div', { class: 'row' }, h('label', { class: 'chk' }, 'Discount ', disc, ' %'), h('div', { class: 'spacer' }), sumEl));
      const sendBtn = h('button', { class: 'b sm primary', text: 'Send invoice…', disabled: !o.lines.length, onclick: async function () {
        sendBtn.disabled = true; // the blueprint check can take a moment; no second click meanwhile
        let text; try { text = await fullInvoice(d, o); } finally { sendBtn.disabled = false; }
        rememberLocation(d, o);
        sendText(text, sendBtn);
      } });
      if (d.role === 'seller') card.appendChild(pickupSection(o, save));
      card.appendChild(h('div', { class: 'row' }, h('div', { class: 'spacer' }),
        o.lines.length ? h('button', { class: 'b sm', text: 'Clear order', onclick: async function () {
          if (!(await ui.confirmBox('Clear this order?', 'Removes every line, the discount and any pickup changes for this deal.', 'Clear'))) return;
          o.lines = []; o.discountPct = 0; delete o.pickup; save(); draw();
        } }) : null,
        h('button', { class: 'b sm', text: 'Copy', disabled: !o.lines.length, onclick: async function () { ui.copy(await fullInvoice(d, o)); rememberLocation(d, o); } }),
        h('button', { class: 'b sm', text: 'Put in reply', disabled: !o.lines.length, title: 'Adds the invoice to the reply box to edit before sending', onclick: async function () {
          const text = await fullInvoice(d, o);
          ta.value = (ta.value.trim() ? ta.value.replace(/\s+$/, '') + '\n\n' : '') + text; draft(d.id, ta.value); ta.focus(); rememberLocation(d, o);
        } }), sendBtn));
      const matsEl = h('div', { class: 'ordermats' });
      card.appendChild(matsEl);
      let matsRun = 0;
      // Materials the order needs (Amr 2026-12-03): each line's blueprint × quantity, every material at the line's
      // band minimum (the app's usual crafting assumption). Blueprints resolve in the background, see craftForLine.
      const mats = function () {
        const run = ++matsRun;
        if (!o.lines.length) { matsEl.textContent = ''; return; }
        if (!matsEl.firstChild) matsEl.appendChild(h('div', { class: 'small muted', text: 'Working out materials…' }));
        Promise.all(o.lines.map(craftForLine)).then(function (crafts) {
          if (run !== matsRun) return;
          const rows = UEX.crafting.orderMaterials(o.lines.map(function (x, i) { return matLine(x, crafts[i].craft); }));
          matsEl.textContent = '';
          matsEl.appendChild(h('h3', { text: 'Materials needed' }));
          if (rows.length) {
            const tblEl = h('div');
            const paintMats = function (prices) {
              const c = D.matCosts(rows, prices || {});
              const costTd = function (r, k) {
                if (!prices) return h('td', { class: 'num muted', text: '…' });
                if (r[k] == null) return h('td', { class: 'num small muted', text: 'no price', title: r.price && r.price.none ? r.price.none : 'No usable UEX listings' });
                const p = r.price, per = fmtAmount(1, r.unit).replace(/^1 /, '');
                return h('td', { class: 'num' + (p.basis === 'curve' ? ' muted' : ''), text: (p.basis === 'curve' ? '~' : '') + ui.fmt(r[k]), title: ui.fmt(Math.round(p[k === 'minCost' ? 'min' : k === 'maxCost' ? 'max' : 'avg'])) + ' aUEC per ' + per + ' · ' +
                  p.asks + ' ask(s), ' + p.sold + ' sold out, ' + p.bids + ' buy order(s) · ' + p.note + (p.dropped ? ' · ' + p.dropped + ' outlier(s) left out' : '') });
              };
              tblEl.textContent = '';
              tblEl.appendChild(h('table', { class: 'ordertbl' },
                h('tr', {}, [['Material'], ['Quality'], ['Amount', 'num'], ['Min cost', 'num'], ['Avg cost', 'num'], ['Max cost', 'num'], ['For']].map(function (t) { return h('th', { text: t[0], class: t[1] || '' }); })),
                c.rows.map(function (r) {
                  return h('tr', {}, h('td', { text: r.material }), h('td', { text: r.q > 0 ? 'Q' + r.q + '+' : 'any' }),
                    h('td', { class: 'num', text: fmtAmount(r.quantity, r.unit) }), costTd(r, 'minCost'), costTd(r, 'avgCost'), costTd(r, 'maxCost'),
                    h('td', { class: 'small muted', text: r.items.join(', ') }));
                }),
                prices && c.rows.some(function (r) { return r.avgCost != null; }) ? h('tr', { class: 'reqtotal' }, h('td', { text: 'Cost to create', colspan: 3 }),
                  h('td', { class: 'num', text: ui.fmt(c.total.min) }), h('td', { class: 'num', text: ui.fmt(c.total.avg) }), h('td', { class: 'num', text: ui.fmt(c.total.max) }),
                  h('td', { class: 'small muted', text: 'aUEC' + (c.rows.some(function (r) { return r.price && r.price.basis === 'curve'; }) ? ' · ~ = estimated from a price curve' : '') + (c.total.complete ? '' : ' · rows without a price are not in the total') })) : null));
            };
            paintMats(null);
            matsEl.appendChild(tblEl);
            matsEl.appendChild(h('div', { class: 'small muted', text: 'Materials for primary bonuses at the lowest quality of the line’s band; those for secondary bonuses only at Q500, or at the secondary tier ordered. Costs come from other players’ UEX listings (asks and sold-outs, buy orders only when nothing else) in that quality’s tier (5xx, 6xx, 7xx, 8xx, 900-949, 950+) only; a tier with none is estimated (~) from a price curve through the tiers that have listings; listings over 30 days old, priced 0 or 1, naming several qualities or far off the rest are left out. Hover a cost for its basis.' }));
            marketPrices(rows).then(function (prices) { if (run === matsRun) paintMats(prices); });
          }
          const notes = [];
          o.lines.forEach(function (x, i) {
            const c = crafts[i];
            if (!c.craft) notes.push(x.name + ': no blueprint found' + (c.why ? ' (' + c.why + ')' : ''));
            else if (c.via) notes.push(x.name + ': using the ' + c.via + ' blueprint from its listing');
          });
          notes.forEach(function (t) { matsEl.appendChild(h('div', { class: 'small muted', text: t })); });
        });
      };
      mats();
      sum();
    }
  }

  /** Source materials (Amr 2026-12-04): for one order line, the materials its blueprint needs (× quantity, at the
   *  line's band minimum) and, per material, other sellers' active UEX listings, those at the quality needed first,
   *  then cheapest. UEX's API cannot start a negotiation (only list deals and read/post messages in existing ones),
   *  so Negotiate opens the listing on UEX, where its Negotiate button starts the deal. */
  async function sourceDialog(x) {
    const body = h('div', { class: 'sourcemats' }, h('div', { class: 'muted', text: 'Working out the materials…' }));
    const close = ui.modal(h('div', {}, h('div', { class: 'row' }, h('h1', { text: 'Source materials: ' + x.qty + ' × ' + x.name }), h('div', { class: 'spacer' }),
      h('button', { class: 'b sm', text: 'Close', onclick: function () { close(); } })), body));
    const c = await craftForLine(x);
    body.textContent = '';
    if (!c.craft) { body.appendChild(h('p', { text: 'No blueprint found for ' + x.name + (c.why ? ' (' + c.why + ')' : '') + ', so its materials are unknown.' })); return; }
    const need = UEX.crafting.orderMaterials([matLine(x, c.craft)]);
    if (!need.length) { body.appendChild(h('p', { text: 'The blueprint lists no materials.' })); return; }
    body.appendChild(h('p', { class: 'small muted', text: (c.via ? 'Using the ' + c.via + ' blueprint from its listing. ' : '') +
      'Materials at Q' + lineQ(x) + '+ (the lowest quality of the line’s band)' + (CR.secondarySlots(c.craft).some(Boolean) ? ', those for secondary bonuses at Q' + CR.TIER_MINS[x.sec || 0] + '+' : '') + '. Negotiate opens the listing on UEX: UEX’s API has no way to start a deal, so you press Negotiate there.' }));
    await offersFor(body, need);
  }
  /** Cost-to-craft prices for Materials needed rows: { matKey(row): D.matPrice(...) }, from the listings the crafted
   *  production cost uses too (matprices.js), read again when over 10 minutes old. */
  async function marketPrices(rows) {
    const out = {};
    for (const r of rows) {
      const k = D.matKey(r);
      if (out[k]) continue;
      const res = await matprices.listings(r.material, 600000);
      out[k] = res.rows ? D.matPrice(res.rows, r.q, r.unit) : { none: res.error };
    }
    return out;
  }
  /** Other sellers' UEX listings for each needed material ({ material, quantity, unit, q }), appended to `body`. */
  async function offersFor(body, need) {
    let catalog = (S.catalog && S.catalog.items) || [];
    for (const m of need) {
      const sec = h('div', { class: 'card' }, h('h3', { text: m.material + ' · ' + fmtAmount(m.quantity, m.unit) + (m.q > 0 ? ' · Q' + m.q + '+' : '') }));
      const out = h('div', { class: 'small muted', text: 'Searching UEX…' });
      sec.appendChild(out); body.appendChild(sec);
      let item = D.materialItem(m.material, catalog);
      if (!item && bridge.catalogItemsFor && !catalog.some(function (i) { return Number(i.id_category) === 36; })) {
        const r = await bridge.catalogItemsFor({ idCategory: 36 }); if (r.ok) { catalog = catalog.concat(r.data); item = D.materialItem(m.material, catalog); }
      }
      if (!item) { out.textContent = 'Not in the UEX catalog, so there is nothing to search.'; continue; }
      const r = await bridge.materialListings({ idItem: item.id });
      if (!r.ok) { out.textContent = 'Could not read UEX listings: ' + r.error; continue; }
      const offers = D.materialOffers(r.data, m.q);
      if (!offers.length) { out.textContent = 'No active listings for ' + item.name + ' on UEX right now.'; continue; }
      const meets = offers.filter(function (o) { return o.meets; }).length;
      out.textContent = offers.length + ' listing(s), ' + meets + ' at Q' + m.q + '+ by their stated quality.';
      sec.appendChild(h('table', { class: 'ordertbl' },
        h('tr', {}, ['Listing', 'Quality', 'Price', 'Seller', 'Where', ''].map(function (t) { return h('th', { text: t }); })),
        offers.slice(0, 25).map(function (o) {
          return h('tr', { class: o.meets ? '' : 'muted' }, h('td', { text: o.title }),
            h('td', { text: o.quality ? 'Q' + o.quality + (o.meets ? '' : ' (below)') : 'not stated' }),
            h('td', { class: 'num', text: ui.fmt(o.price) + ' ' + (o.currency === 'UEC' ? 'aUEC' : o.currency) + (o.unit ? ' / ' + o.unit : '') }),
            h('td', { text: o.seller }), h('td', { class: 'small', text: o.location }),
            h('td', {}, o.url ? ui.link('Negotiate', o.url) : null));
        })));
    }
  }

  // ---- Requisition list (Amr 2026-12-11): the materials for every open deal with an order (at least one line in
  // its Order card), added up. Includes hidden and older deals while they are open on UEX; a deal can be unticked
  // (uex.reqExcluded). Columns are ticked in the dialog and remembered (uex.reqCols); Copy and Save CSV export only
  // those. Costs use the Production cost formula (core deals.reqCosts) with the same mineral prices.
  const REQ_EXCL = 'uex.reqExcluded', REQ_COLS = 'uex.reqCols';
  const lsGet = function (k, d) { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
  const lsSet = function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full */ } };
  function requisitionDialog() {
    const st = state();
    const ordered = st.rows.filter(function (d) { return orderOf(d.id).lines.length; })
      .sort(function (a, b) { return (orderOf(a.id).createdAt || 0) - (orderOf(b.id).createdAt || 0); });
    const ids = ordered.map(function (d) { return d.id; });
    let excluded = lsGet(REQ_EXCL, []).filter(function (id) { return ids.indexOf(id) >= 0; });
    let cols = D.reqColumns(lsGet(REQ_COLS, null));
    let result = null, run = 0;
    const body = h('div', { class: 'reqbody' });
    const close = ui.modal(h('div', { class: 'reqdlg wide' }, h('div', { class: 'row' }, h('h1', { text: 'Requisition list' }), h('div', { class: 'spacer' }),
      h('button', { class: 'b sm', text: 'Copy', title: 'Copies the ticked columns, tab-separated (pastes into a spreadsheet)', onclick: function () {
        if (!result || !result.rows.length) return; ui.copy(D.reqText(D.reqExport(result.rows, cols, result.total))); ui.toast('Requisition list copied');
      } }),
      h('button', { class: 'b sm', text: 'Save CSV…', title: 'Saves the ticked columns as a CSV file', onclick: async function () {
        if (!result || !result.rows.length) return;
        const r = await bridge.saveText({ name: 'requisition-' + new Date().toISOString().slice(0, 10) + '.csv', text: UEX.csv.stringify(D.reqExport(result.rows, cols, result.total)) });
        if (r.ok && r.data) ui.toast('Saved ' + r.data); else if (!r.ok) ui.toast('Could not save: ' + r.error, 'err');
      } }),
      h('button', { class: 'b sm', text: 'Close', onclick: function () { close(); } })), body));
    if (!ordered.length) { body.appendChild(h('p', { class: 'muted', text: 'None of your open deals has an order yet. Add lines in a deal’s Order card and they show up here.' })); return; }
    const colsRow = h('div', { class: 'row reqcols' }, h('span', { class: 'small muted', text: 'Columns:' }),
      D.REQ_COLUMNS.map(function (c) {
        return h('label', { class: 'chk small' }, h('input', { type: 'checkbox', checked: cols.indexOf(c.key) >= 0, disabled: !!c.fixed, onchange: function (e) {
          const want = cols.filter(function (k) { return k !== c.key; }); if (e.currentTarget.checked) want.push(c.key);
          cols = D.reqColumns(want); lsSet(REQ_COLS, cols); paint();
        } }), c.label);
      }),
      h('span', { class: 'small muted', text: '· Copy and Save CSV include only the ticked columns.' }));
    const summary = h('p', { class: 'small muted' }), tableEl = h('div', { class: 'reqtable' }), notesEl = h('div');
    const dealsEl = h('div');
    body.appendChild(colsRow); body.appendChild(summary); body.appendChild(tableEl); body.appendChild(notesEl);
    body.appendChild(h('details', { class: 'card', open: true }, h('summary', { text: 'Orders included' }), dealsEl,
      h('p', { class: 'small muted', text: 'Untick a deal to leave it out. Hidden deals and deals with no activity for ' + ACTIVE_DAYS + '+ days are included while they are open on UEX.' })));
    const dealName = function (d) { return L.stripQualitySuffix(d.title) || 'Listing #' + d.idListing; };
    const paintDeals = function () {
      dealsEl.textContent = '';
      const inc = ordered.filter(function (d) { return excluded.indexOf(d.id) < 0; }).length;
      dealsEl.parentNode.querySelector('summary').textContent = 'Orders included (' + inc + ' of ' + ordered.length + ')';
      ordered.forEach(function (d) {
        const o = orderOf(d.id);
        dealsEl.appendChild(h('label', { class: 'chk reqdeal' }, h('input', { type: 'checkbox', checked: excluded.indexOf(d.id) < 0, onchange: function (e) {
          excluded = excluded.filter(function (x) { return x !== d.id; }); if (!e.currentTarget.checked) excluded.push(d.id);
          lsSet(REQ_EXCL, excluded); paintDeals(); compute();
        } }), h('span', {}, h('b', { text: d.other }), ' · ' + dealName(d), h('span', { class: 'small muted', text: ' · order ' + new Date(o.createdAt || d.opened).toLocaleDateString() + (d.role === 'buyer' ? ' · you are buying' : '') }),
          h('br'), h('span', { class: 'small muted', text: o.lines.map(function (x) { return x.qty + ' × ' + x.name + ((x.band >= 0 || x.tier) && x.bandLabel ? ', ' + x.bandLabel : ''); }).join('; ') }))));
      });
    };
    function paint() {
      tableEl.textContent = '';
      if (!result) { tableEl.appendChild(h('div', { class: 'small muted', text: 'Working out materials…' })); return; }
      const on = function (k) { return cols.indexOf(k) >= 0; };
      if (!result.rows.length) { tableEl.appendChild(h('div', { class: 'muted', text: result.lines ? 'The included orders have no known materials.' : 'No deals included.' })); return; }
      const head = ['Material'].concat(on('quality') ? ['Quality'] : [], on('amount') ? ['Amount'] : [], on('cost') ? ['Est. cost'] : [], on('for') ? ['For'] : [], on('source') ? [''] : []);
      tableEl.appendChild(h('table', { class: 'ordertbl' },
        h('tr', {}, head.map(function (t) { return h('th', { text: t, class: t === 'Amount' || t === 'Est. cost' ? 'num' : '' }); })),
        result.rows.map(function (r) {
          return h('tr', {}, h('td', { text: r.material }),
            on('quality') ? h('td', { text: D.reqQ(r.q) }) : null,
            on('amount') ? h('td', { class: 'num', text: fmtAmount(r.quantity, r.unit) }) : null,
            on('cost') ? h('td', { class: 'num', text: r.cost == null ? '' : ui.fmt(r.cost), title: r.cost == null ? 'No price known for ' + r.material + (r.priceNote ? ': ' + r.priceNote : '') : r.priceSource === 'player' ? 'Average player price on UEX at ' + D.reqQ(r.q) + ': ' + r.priceNote : (r.priceSource === 'own' ? 'Your own price' : 'UEX commodity price') + ', divided by the chance of rolling ' + D.reqQ(r.q) }) : null,
            on('for') ? h('td', { class: 'small muted', text: r.items.join(', ') }) : null,
            on('source') ? h('td', {}, h('button', { class: 'b sm', text: 'Source', title: 'Other sellers’ UEX listings of ' + r.material, onclick: function () { materialSource(r); } })) : null);
        }),
        on('cost') ? h('tr', { class: 'reqtotal' }, h('td', { text: 'Total estimated cost' }), on('quality') ? h('td') : null, on('amount') ? h('td') : null,
          h('td', { class: 'num', text: ui.fmt(result.total) + ' aUEC' }), on('for') ? h('td', { class: 'small muted', text: result.complete ? 'Player prices on UEX, as in the crafted cost' : 'Rows without a price are not in the total' }) : null, on('source') ? h('td') : null) : null));
    }
    async function compute() {
      const my = ++run; result = null; paint(); summary.textContent = ''; notesEl.textContent = '';
      const inc = ordered.filter(function (d) { return excluded.indexOf(d.id) < 0; });
      const lines = [];
      inc.forEach(function (d) { orderOf(d.id).lines.forEach(function (x) { if (Number(x.qty) > 0) lines.push({ d: d, x: x }); }); });
      if (!crafted.data.prices) await crafted.load(false).catch(function () { return null; });
      const crafts = await Promise.all(lines.map(function (e) { return craftForLine(e.x); }));
      if (my !== run) return;
      const mats = UEX.crafting.orderMaterials(lines.map(function (e, i) { return matLine(e.x, crafts[i].craft, e.x.name + ' (' + e.d.other + ')'); }));
      await matprices.ensure(crafts.map(function (k) { return k.craft; }));
      if (my !== run) return;
      const c = D.reqCosts(mats, crafted.prices(), UEX.valuation);
      result = { rows: c.rows, total: c.total, complete: c.complete, lines: lines.length };
      summary.textContent = 'Materials to craft ' + inc.length + ' deal' + (inc.length === 1 ? '' : 's') + ', ' + lines.length + ' order line' + (lines.length === 1 ? '' : 's') +
        '. Each material at the lowest quality of its line’s band (secondary bonuses: of the secondary tier ordered), the same assumption as each order’s own Materials needed.';
      lines.forEach(function (e, i) {
        const k = crafts[i];
        if (!k.craft) notesEl.appendChild(h('div', { class: 'small bad-text', text: e.x.name + ' (deal with ' + e.d.other + '): no blueprint found' + (k.why ? ' (' + k.why + ')' : '') + ', so its materials are not counted.' }));
        else if (k.via) notesEl.appendChild(h('div', { class: 'small muted', text: e.x.name + ' (deal with ' + e.d.other + '): using the ' + k.via + ' blueprint from its listing.' }));
      });
      paint();
    }
    paintDeals(); compute();
  }
  /** Source for one requisition row: the same listings search as an order line's Source materials. */
  async function materialSource(m) {
    const body = h('div', { class: 'sourcemats' });
    const close = ui.modal(h('div', { class: 'wide' }, h('div', { class: 'row' }, h('h1', { text: 'Source materials: ' + m.material }), h('div', { class: 'spacer' }),
      h('button', { class: 'b sm', text: 'Back', onclick: function () { close(); } })), body));
    body.appendChild(h('p', { class: 'small muted', text: fmtAmount(m.quantity, m.unit) + (m.q > 0 ? ' at Q' + m.q + '+' : '') + ' for ' + m.items.join(', ') + '. Negotiate opens the listing on UEX: UEX’s API has no way to start a deal, so you press Negotiate there.' }));
    await offersFor(body, [m]);
  }

  /** The quality an order line is crafted at: its band's minimum (from the listing's table, else the standard bands). */
  function lineQ(x) {
    if (x.q != null) return Number(x.q) || 0;
    const l = x.listingId ? S.listings.find(function (y) { return y.id === x.listingId; }) : null;
    const t = l ? L.effectiveTable(l) : null;
    if (t) { const b = t.bands[x.band >= 0 ? x.band : t.refBand]; return b ? Number(b.min) || 0 : 0; }
    const sb = P.STD_BANDS[x.band]; return sb ? sb.min : 0;
  }
  const fmtAmount = function (n, unit) {
    const v = Math.round(n * 1000) / 1000;
    return unit === 'unit' ? ui.fmt(v) + (v === 1 ? ' unit' : ' units') : v.toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' SCU';
  };
  // Blueprint per order line, cached for the session: the line's own listing's blueprint when the line is that
  // listing, else the sc-craft.tools blueprint named exactly like the line (a piece of a set), else the listing's
  // blueprint (one representative piece). Snapshots taken before v1.9.22 have no `materials` (every ingredient), so
  // they are re-read once by id.
  const craftCache = {}, byId = {};
  async function full(c) {
    if (!c || (c.materials && c.materials.length) || !c.id) return c;
    if (!byId[c.id]) byId[c.id] = bridge.craftBlueprint({ id: c.id }).then(function (r) { return r.ok && r.data ? r.data : c; }, function () { return c; });
    return byId[c.id];
  }
  function craftForLine(x) {
    const k = (x.listingId || '') + '|' + String(x.name).toLowerCase();
    if (!craftCache[k]) craftCache[k] = (async function () {
      const l = x.listingId ? S.listings.find(function (y) { return y.id === x.listingId; }) : null;
      if (l && l.craft && listingName(l) === x.name) return { craft: await full(l.craft) };
      let why = '';
      try { const r = await market.craftByName(x.name); if (r.craft) return { craft: await full(r.craft) }; why = r.why; } catch (e) { why = e.message; }
      if (l && l.craft) return { craft: await full(l.craft), via: l.craft.name || listingName(l) };
      return { craft: null, why: why };
    })();
    return craftCache[k];
  }

  /** Price by band and your cost/margin for the listing a deal is about, so a quote needs no tab switch. */
  function context(l, terms) {
    let t = L.effectiveTable(l), price = Number(l.price) || 0, fixed = null;
    // In a deal the prices are the ones it was opened at (Amr 2026-12-26), not today's.
    const at = terms ? terms.tiers.findIndex(function (x) { return x.ref; }) : -1;
    if (at >= 0) {
      t = { bands: terms.tiers.map(function (x) { return { min: x.min, max: x.max, mult: 1 }; }), refBand: at };
      price = terms.price; fixed = terms.tiers.map(function (x) { return x.price; });
    }
    const card = h('div', { class: 'card small' }, h('b', { text: 'Your listing: ' + (l.label || l.title) + (fixed ? ' · prices when this deal was opened' : '') }));
    if (t && price) {
      const step = l.priceStep != null ? l.priceStep : L.DEFAULT_PRICE_STEP;
      const prices = fixed || P.bandPrices(t, price, step);
      // Stats per tier to the right of the price (Amr 2026-12-25): primary bonuses, and for items with secondary ones what
      // they are at that tier and its upcharge.
      const cr = l.craft && (l.craft.effects || []).length ? l.craft : null, sec = cr ? CR.secondaryStats(cr) : [], pcts = CR.upcharges(l.upcharge);
      const stat = function (b, only) { return CR.bandLines(cr, b, { only: only, noSplit: true }).join(', '); };
      card.appendChild(h('div', { class: 'scrollx' }, h('table', { class: 'bandtbl' },
        cr ? h('tr', { class: 'muted' }, h('td'), h('td', { class: 'num', text: 'Price' }), h('td', { text: 'Primary bonus' }),
          sec.length ? h('td', { text: 'Secondary at this tier' }) : null, sec.length ? h('td', { class: 'num', text: 'Upcharge' }) : null) : null,
        t.bands.map(function (b, i) {
          const k = CR.tierOf(b.min);
          return h('tr', { class: i === t.refBand ? 'ref' : '' }, h('td', { text: P.bandLabel(b, S.settings.bandNames) + (i === t.refBand ? ' · listed' : '') }),
            h('td', { class: 'num', text: prices[i] == null ? 'negotiable' : ui.fmt(prices[i]) + ' aUEC' }),
            cr ? h('td', { text: stat(b, CR.primaryStats(cr)) }) : null, sec.length ? h('td', { text: stat(b, sec) }) : null,
            sec.length ? h('td', { class: 'num', text: k < 0 ? '' : k ? '+' + pcts[k] + '%' : 'free' }) : null);
        }))));
    } else if (price) card.appendChild(h('div', { text: 'Price: ' + ui.fmt(price) + ' aUEC' }));
    let cost = Number(l.unitCost) > 0 ? Number(l.unitCost) : null, missing = [];
    const V = UEX.valuation;
    if (!cost && V.isCrafted(l) && t) { const c = V.productionCost(l.craft, crafted.prices(), t.bands[t.refBand].min, l.valuation || {}); if (c && c.total > 0) cost = c.total; missing = c.missing; }
    if (cost && missing.length) card.appendChild(h('div', { text: 'Cost per item at least ' + ui.fmt(Math.round(cost)) + ' aUEC · no price for ' + missing.join(', ') + ' (listed band)' }));
    else if (cost && price) {
      const m = UEX.margin.of(price, cost);
      card.appendChild(h('div', { text: 'Cost per item ' + ui.fmt(Math.round(cost)) + ' aUEC · profit ' + ui.fmt(Math.round(m.profit)) + ' · markup x' + m.markup.toFixed(2) + ' (listed band)' }));
    }
    return card;
  }

  window.views.deals = view;
  window.deals = { refresh: refresh, start: start, badge: badge };
})();
