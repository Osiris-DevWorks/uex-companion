/* First-run guided tour (coach marks), modelled on Smart Citizen's src/gui/coach_mark.py: the window is dimmed, one
 * element at a time is spotlighted with a gold outline, and a callout beside it carries the title, the text, a step
 * counter and Skip / Back / Next. The "UEX access" step is interactive: it saves the access token and secret key
 * (through the same creds:set as Settings) and checks them against UEX (creds:test, GET /user).
 *
 * Shown automatically while settings.tourSeen < TOUR_VERSION; Finish and Skip both record it, as in Smart Citizen.
 * Bump TOUR_VERSION when the tour gains steps worth showing to existing users. The Tutorial button in the header
 * replays it at any time. The tour never switches views (opening the wizard would start a session). */
(function () {
  'use strict';
  const h = ui.h;
  const TOUR_VERSION = 1;
  const PAD = 6, GAP = 16, EDGE = 16;

  function nav(view) { return function () { return document.querySelector('.navbtn[data-view="' + view + '"]'); }; }

  // Step content. target: a function returning the element to spotlight (null = centred callout, no spotlight).
  const STEPS = [
    { id: 'welcome', title: 'Welcome to UEX Companion',
      text: 'This quick tour sets up your UEX access and shows where everything lives: building listings with quality-band prices, keeping your live posts up to date, and answering deals. You can skip it at any time and replay it from the Tutorial button at the top.' },
    { id: 'keys', title: '1. Connect your UEX account', body: keysBody,
      text: 'Posting, reposting and reading your deals need two keys from UEX. They are stored encrypted by Windows, never shown again, and only ever sent to UEX.' },
    { id: 'env', title: '2. Live or sandbox', target: function () { return document.getElementById('envbox'); }, side: 'below',
      text: 'The app always starts on LIVE, so posts are real and go public once UEX staff approve them. Every live post, repost and delete asks you to confirm first. Switch to SANDBOX to test: nothing visible is created on UEX.' },
    { id: 'wizard', title: '3. Listing wizard', target: nav('wizard'), side: 'below',
      text: 'The quickest way to a new listing: pick the item, add or compose the images, then choose a price. The wizard looks up UEX prices, builds the quality-band table and writes a description that tells buyers the price of every band. Unfinished sessions are kept as drafts.' },
    { id: 'blueprints', title: '4. Blueprints', target: nav('blueprints'), side: 'below',
      text: 'If you use Smart Citizen, this lists the blueprints you own, which of them you already sell, and how the market for each looks. "New listing" starts the wizard on that item.' },
    { id: 'listings', title: '5. Listings', target: nav('listings'), side: 'below',
      text: 'Everything you have not posted yet (and sandbox posts). Each listing has its editor: title, description, pricing table, images and the post button.' },
    { id: 'live', title: '6. Live posts', target: nav('live'), side: 'below',
      text: 'Your listings that are up on UEX. Start with "Sync from UEX" to bring in the listings you already have there. From here you replace changed listings in one go, set stock without reposting, and see margin, demand and 30-day market prices.' },
    { id: 'deals', title: '7. Deals', target: nav('deals'), side: 'below',
      text: 'Your open UEX negotiations, with the ones waiting on your reply first and their count on this tab. Read and answer the chat, build an order with band prices, and set up auto-responses for quiet deals.' },
    { id: 'tables', title: '8. Pricing tables', target: nav('tables'), side: 'below',
      text: 'The multiplier tables behind every listing: one list price for the listed band, and a multiplier for each other quality band. Edit the built-in ones or build your own from market data.' },
    { id: 'settings', title: '9. Settings and the post log', target: nav('settings'), side: 'below',
      text: 'Settings holds your keys, the item catalog, band names, margin ratings and folders. The Post log next to it records every post, repost and delete.' },
    { id: 'done', title: 'You are set', target: function () { return document.getElementById('tourbtn'); }, side: 'below',
      text: 'That is the tour. Click Tutorial here whenever you want to see it again. Happy trading!' },
  ];

  let cur = null; // { idx, root, spot, callout, done, onResize, onKey }

  // ---- the interactive UEX access step ----
  function keysBody() {
    const f = { token: '', secret: '' };
    const status = h('div', { class: 'small tourstatus' });
    const pw = function (k, hint) {
      return h('input', { type: 'password', autocomplete: 'off', placeholder: S.creds[k] ? '•••••• saved (leave blank to keep)' : hint, oninput: function (e) { f[k] = e.target.value.trim(); } });
    };
    function paint(kind, text) { status.className = 'small tourstatus ' + (kind || ''); status.textContent = text; }
    if (S.creds.token && S.creds.secret) paint('ok', 'Both keys are saved. Check them, or paste new ones to replace them.');
    async function saveAndCheck() {
      const tokenIn = f.token.replace(/^Bearer\s+/i, '');
      if (tokenIn || f.secret) {
        if (f.secret && f.secret.length !== 40) return paint('err', 'The secret key should be 40 characters long; this one has ' + f.secret.length + '.');
        const r = await bridge.setCreds({ token: tokenIn || undefined, secret: f.secret || undefined });
        if (!r.ok) return paint('err', r.error);
        S.creds = r.data;
      }
      if (!S.creds.token || !S.creds.secret) return paint('err', 'Paste ' + (!S.creds.token && !S.creds.secret ? 'both keys' : !S.creds.token ? 'the access token' : 'the secret key') + ' first.');
      paint('', 'Checking with UEX…');
      const t = await bridge.testCreds();
      if (!t.ok) return paint('err', 'Saved, but UEX did not accept them: ' + t.error);
      paint('ok', 'Connected' + (t.data && t.data.username ? ' as ' + t.data.username : '') + '. You are ready to post.');
      if (S.paintStatus) S.paintStatus();
    }
    return h('div', { class: 'tourkeys' },
      h('ol', { class: 'small' },
        h('li', {}, 'Sign in on uexcorp.space and open ', ui.link('API → My Apps', 'https://uexcorp.space/api/apps'), '. Create an app (any name) and copy its access token.'),
        h('li', {}, 'Copy your personal secret key (40 characters) from your UEX profile. It belongs to your account, not to the app.')),
      ui.field('Access token', pw('token', 'paste the app token (without "Bearer")')),
      ui.field('Secret key', pw('secret', 'paste the 40-character secret key')),
      h('div', { class: 'row' },
        h('button', { class: 'b primary sm', text: 'Save and check', onclick: saveAndCheck }),
        h('span', { class: 'small muted', text: 'Optional now: you can add them later in Settings.' })),
      status);
  }

  // ---- overlay ----
  function build() {
    const spot = h('div', { class: 'tourspot' });
    const callout = h('div', { class: 'tourcallout', role: 'dialog', 'aria-modal': 'true' });
    const root = h('div', { class: 'tour' }, spot, callout);
    document.body.appendChild(root);
    return { root: root, spot: spot, callout: callout };
  }

  function show() {
    const step = STEPS[cur.idx], last = cur.idx === STEPS.length - 1;
    const c = cur.callout; c.textContent = '';
    c.appendChild(h('div', { class: 'tourtitle', text: step.title }));
    c.appendChild(h('div', { class: 'tourtext', text: step.text }));
    if (step.body) c.appendChild(step.body());
    c.appendChild(h('div', { class: 'tourfoot' },
      h('span', { class: 'tourcount', text: 'Step ' + (cur.idx + 1) + ' of ' + STEPS.length }),
      h('div', { class: 'spacer' }),
      last ? null : h('button', { class: 'b sm tourskip', text: 'Skip tour', onclick: function () { finish(false); } }),
      h('button', { class: 'b sm', text: 'Back', disabled: cur.idx === 0, onclick: back }),
      h('button', { class: 'b sm primary', text: last ? 'Finish' : 'Next', onclick: next })));
    place();
    const first = c.querySelector('input') || c.querySelector('button.primary');
    if (first) first.focus();
  }

  // Spotlight the target (if visible) and put the callout on its preferred side, else right / below / above / left,
  // else centred: the same placement order as Smart Citizen's _position_callout.
  function place() {
    const step = STEPS[cur.idx];
    let el = null;
    try { el = step.target ? step.target() : null; } catch (e) { el = null; }
    const r = el && el.getBoundingClientRect();
    const W = window.innerWidth, H = window.innerHeight, c = cur.callout;
    const cw = c.offsetWidth, ch = c.offsetHeight;
    let spot = null;
    if (r && r.width && r.height) {
      spot = { left: r.left - PAD, top: r.top - PAD, right: r.right + PAD, bottom: r.bottom + PAD };
      Object.assign(cur.spot.style, { display: 'block', left: spot.left + 'px', top: spot.top + 'px', width: (spot.right - spot.left) + 'px', height: (spot.bottom - spot.top) + 'px' });
      cur.root.classList.remove('dim');
    } else {
      cur.spot.style.display = 'none';
      cur.root.classList.add('dim'); // no spotlight: the overlay itself carries the dim
    }
    const clamp = function (x, y) { return { x: Math.max(EDGE, Math.min(x, W - EDGE - cw)), y: Math.max(EDGE, Math.min(y, H - EDGE - ch)) }; };
    const hits = function (p) { return spot && !(p.x + cw <= spot.left || p.x >= spot.right || p.y + ch <= spot.top || p.y >= spot.bottom); };
    let pos = null;
    if (spot) {
      const cand = { right: [spot.right + GAP, spot.top], below: [spot.left, spot.bottom + GAP], above: [spot.left, spot.top - GAP - ch], left: [spot.left - GAP - cw, spot.top] };
      const order = ['right', 'below', 'above', 'left'];
      if (step.side && order.indexOf(step.side) >= 0) { order.splice(order.indexOf(step.side), 1); order.unshift(step.side); }
      for (let i = 0; i < order.length && !pos; i++) { const p = clamp(cand[order[i]][0], cand[order[i]][1]); if (!hits(p)) pos = p; }
    }
    if (!pos) {
      pos = clamp((W - cw) / 2, (H - ch) / 2);
      if (hits(pos)) pos = clamp(pos.x, (spot.top + spot.bottom) / 2 < H / 2 ? spot.bottom + GAP : spot.top - GAP - ch);
    }
    c.style.left = Math.round(pos.x) + 'px'; c.style.top = Math.round(pos.y) + 'px';
  }

  function next() { if (cur.idx + 1 >= STEPS.length) finish(true); else { cur.idx++; show(); } }
  function back() { if (cur.idx > 0) { cur.idx--; show(); } }

  async function finish(completed) {
    const t = cur; if (!t) return;
    cur = null;
    t.root.remove();
    window.removeEventListener('resize', t.onResize); document.removeEventListener('keydown', t.onKey, true);
    // Finish and Skip both count as seen (Smart Citizen does the same); the Tutorial button replays it.
    if (!(S.settings.tourSeen >= TOUR_VERSION)) {
      S.settings.tourSeen = TOUR_VERSION;
      try { await bridge.saveSettings({ settings: { tourSeen: TOUR_VERSION } }); } catch (e) { /* not worth an error */ }
    }
    if (!S.creds.token && completed) ui.toast('Add your UEX access token and secret key in Settings to start posting.', '');
    t.done(completed);
  }

  /** Starts the tour; resolves with true (finished) or false (skipped) when it closes. */
  function start() {
    if (cur) return cur.promise;
    const parts = build();
    cur = Object.assign(parts, { idx: 0 });
    cur.promise = new Promise(function (resolve) { cur.done = resolve; });
    cur.onResize = ui.debounce(function () { if (cur) place(); }, 60);
    cur.onKey = function (e) {
      if (!cur) return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '');
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      else if (!typing && e.key === 'ArrowRight') { e.preventDefault(); next(); }
      else if (!typing && e.key === 'ArrowLeft') { e.preventDefault(); back(); }
    };
    window.addEventListener('resize', cur.onResize); document.addEventListener('keydown', cur.onKey, true);
    show();
    return cur.promise;
  }

  /** First run (or a newer tour): start it. Resolves once it is closed, at once when it is not due. */
  function maybeStart() {
    if (S.settings.tourSeen >= TOUR_VERSION) return Promise.resolve(null);
    return new Promise(function (resolve) { setTimeout(function () { start().then(resolve); }, 400); });
  }

  window.tour = { start: start, maybeStart: maybeStart, running: function () { return !!cur; }, STEPS: STEPS, TOUR_VERSION: TOUR_VERSION };
})();
