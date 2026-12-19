/* Image composer: places cut-out products, captions and an optional heading on the shared template (canvas), then
 * saves the PNG into the listing's folder and gallery. Geometry lives in core/compose.js; files go through the bridge. */
(function () {
  'use strict';
  const h = ui.h, CP = UEX.compose;
  const FONTS = ['Bahnschrift', 'Segoe UI', 'Arial', 'Impact'];

  // ---- full-resolution images for the canvas, keyed by path (data URLs come from the main process)
  const cache = new Map();
  function loadImage(p) {
    if (!p) return Promise.resolve(null);
    if (!cache.has(p)) {
      cache.set(p, bridge.imageData({ path: p }).then(function (r) {
        if (!r.ok || !r.data) return null;
        return new Promise(function (res) { const im = new Image(); im.onload = function () { res(im); }; im.onerror = function () { res(null); }; im.src = r.data; });
      }));
    }
    return cache.get(p);
  }

  // One IPC subscription per progress channel, routed to whichever caller is currently waiting.
  function progressRouter(subscribe) {
    let fn = null, on = false;
    return function (f) { if (!on) { subscribe(function (p) { if (fn) fn(p); }); on = true; } fn = f; };
  }
  const onProgress = progressRouter(function (cb) { bridge.onCutoutProgress(cb); });
  const onEnhanceProgress = progressRouter(function (cb) { bridge.onEnhanceProgress(cb); });

  function prettify(file) {
    return file.split(/[\\/]/).pop().replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  }

  // =============================================================== DRAWING
  function setFont(ctx, comp, px, weight) {
    ctx.font = (weight || 600) + ' ' + Math.round(px) + 'px "' + comp.font + '", "Segoe UI", sans-serif';
    if ('fontStretch' in ctx) ctx.fontStretch = comp.condensed ? 'condensed' : 'normal';
  }
  /** Sets the font, shrinking it until `text` fits in maxW. Returns the size used. */
  function fitText(ctx, comp, text, px, maxW, weight) {
    setFont(ctx, comp, px, weight);
    const w = ctx.measureText(text).width;
    if (w > maxW && w > 0) { px = px * maxW / w; setFont(ctx, comp, px, weight); }
    return px;
  }
  function textShadow(ctx, px) { ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = Math.max(4, px * 0.25); ctx.shadowOffsetX = 0; ctx.shadowOffsetY = Math.max(1, px * 0.05); }
  function noShadow(ctx) { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0; }
  function caseOf(comp, s) { return comp.uppercase ? String(s || '').toUpperCase() : String(s || ''); }

  /**
   * Canvas base: background (grid layer or plain colour), the emblem dimmer, then the frame layer when the border is on.
   * Falls back to the flat template when the template could not be split into layers. `dim` darkens the grid only.
   * Returns the content area (CP.safeFor) in pixels.
   */
  function paintBase(ctx, comp, imgs, dim) {
    const W = ctx.canvas.width, H = ctx.canvas.height, layered = imgs.frame && imgs.grid;
    const s = layered ? CP.safeFor(comp) : CP.SAFE;
    const safe = { x: W * s.l, y: H * s.t, w: W * (s.r - s.l), h: H * (s.b - s.t) };
    if (!layered) {
      ctx.drawImage(imgs.template, 0, 0, W, H);
      if (dim > 0) { ctx.fillStyle = 'rgba(2, 18, 22, ' + Math.min(1, dim) + ')'; ctx.fillRect(safe.x, safe.y, safe.w, safe.h); }
      return safe;
    }
    if (comp.background === 'plain') { ctx.fillStyle = comp.bgColor || '#002124'; ctx.fillRect(0, 0, W, H); }
    else {
      ctx.drawImage(imgs.grid, 0, 0, W, H);
      if (dim > 0) { ctx.fillStyle = 'rgba(2, 18, 22, ' + Math.min(1, dim) + ')'; ctx.fillRect(safe.x, safe.y, safe.w, safe.h); }
    }
    if (comp.border !== false) ctx.drawImage(imgs.frame, 0, 0, W, H);
    return safe;
  }

  /** imgs = { template, frame, grid, logo, items: [HTMLImageElement|null] } (items in comp.items order). */
  function draw(canvas, comp, imgs) {
    const t = imgs.template;
    canvas.width = t.naturalWidth; canvas.height = t.naturalHeight;
    const ctx = canvas.getContext('2d');
    const k = canvas.width / 1254; // sizes below are tuned on the 1254 px template
    paintBase(ctx, comp, imgs, comp.dim);
    const lay = CP.layout(comp, { w: canvas.width, h: canvas.height }, imgs.frame && imgs.grid ? CP.safeFor(comp) : CP.SAFE);

    if (lay.heading) drawHeading(ctx, comp, lay.heading, imgs.logo);

    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    lay.cells.forEach(function (c, i) {
      const item = comp.items[i], im = imgs.items[i];
      if (im) {
        const f = CP.fit(im.naturalWidth, im.naturalHeight, c.img, item.scale);
        if (comp.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 30 * k; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 10 * k; }
        ctx.drawImage(im, f.x, f.y, f.w, f.h);
        noShadow(ctx);
      } else {
        ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.setLineDash([12 * k, 8 * k]); ctx.lineWidth = 2 * k;
        ctx.strokeRect(c.img.x + 10 * k, c.img.y + 10 * k, c.img.w - 20 * k, c.img.h - 20 * k); ctx.setLineDash([]);
      }
      const label = caseOf(comp, item ? item.label : '');
      if (label) {
        const px = fitText(ctx, comp, label, comp.captionSize * c.fontScale, c.cap.w * 0.96);
        textShadow(ctx, px); ctx.fillStyle = comp.color;
        ctx.fillText(label, c.cap.x + c.cap.w / 2, c.cap.y + c.cap.h / 2);
        noShadow(ctx);
      }
    });
    const credits = [];
    comp.items.forEach(function (it) { if (it && it.credit && credits.indexOf(it.credit) < 0) credits.push(it.credit); });
    if (credits.length) drawCredit(ctx, canvas.width, canvas.height, credits.join(' · '));
  }

  /** Attribution for pictures from the Star Citizen Wiki (Amr: inside the image): small white text with a dark outline
   *  in the bottom-right corner. */
  function drawCredit(ctx, w, hgt, text) {
    const px = Math.max(12, Math.round(Math.min(w, hgt) * 0.018)), pad = Math.round(px * 1.2);
    ctx.save();
    ctx.font = '600 ' + px + 'px sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2, px * 0.25); ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.strokeText(text, w - pad, hgt - pad); ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillText(text, w - pad, hgt - pad);
    ctx.restore();
  }
  /** The credit recorded for an image path in l.imageCredits, or ''. */
  function creditFor(l, p) {
    const c = ((l && l.imageCredits) || []).find(function (x) { return x.path === p; });
    return c ? c.text : '';
  }
  /** A copy of the image at `p` with `text` drawn in, saved as <stem>-credited.png in the listing folder. */
  async function withCredit(folder, p, text) {
    const im = await loadImage(p);
    if (!im) { ui.toast('Could not load ' + prettify(p), 'err'); return null; }
    const cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight;
    const ctx = cv.getContext('2d'); ctx.drawImage(im, 0, 0);
    drawCredit(ctx, cv.width, cv.height, text);
    const stem = String(p).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    const s = await bridge.saveComposite({ folder: folder, name: stem + '-credited', overwrite: true, dataUrl: cv.toDataURL('image/png') });
    if (!s.ok) { ui.toast(s.error, 'err'); return null; }
    return s.data;
  }

  /** Logo on the left (if any), then line 1 / rule / line 2, like the NDB-30 image. */
  function drawHeading(ctx, comp, hb, logo) {
    const hd = comp.heading;
    if (hb.logo && logo) { const f = CP.fit(logo.naturalWidth, logo.naturalHeight, hb.logo, 0.9); ctx.drawImage(logo, f.x, f.y, f.w, f.h); }
    const lines = [hd.line1, hd.line2].map(function (s) { return caseOf(comp, s); }).filter(Boolean);
    if (!lines.length) return;
    const tb = hb.text, left = !!hb.logo;
    const sizes = lines.map(function (s, i) { return fitText(ctx, comp, s, i === 0 ? hd.size : hd.size * 0.85, tb.w * 0.92); });
    const rule = lines.length > 1 ? Math.max(3, hd.size * 0.08) : 0, ruleGap = rule ? hd.size * 0.25 : 0;
    const total = sizes.reduce(function (a, b) { return a + b * 1.15; }, 0) + rule + ruleGap * 2;
    let y = tb.y + (tb.h - total) / 2;
    const x = left ? tb.x + tb.w * 0.04 : tb.x + tb.w / 2;
    ctx.textAlign = left ? 'left' : 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = hd.color;
    let widest = 0;
    lines.forEach(function (s, i) {
      setFont(ctx, comp, sizes[i]); widest = Math.max(widest, ctx.measureText(s).width);
      textShadow(ctx, sizes[i]); ctx.fillText(s, x, y); noShadow(ctx);
      y += sizes[i] * 1.15;
      if (i === 0 && rule) { y += ruleGap; ctx.fillRect(left ? x : x - widest / 2, y, widest, rule); y += rule + ruleGap; }
    });
  }

  /** White text with a dark outline and shadow, readable over the grid (like the hand-made pricing images). */
  function heavyText(ctx, s, x, y, px) {
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2, px * 0.12); ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    textShadow(ctx, px); ctx.strokeText(s, x, y); noShadow(ctx);
    ctx.fillStyle = '#ffffff'; ctx.fillText(s, x, y);
  }

  /** Pricing-table image: data from CP.pricingRows; opt = { font, dim, comp }. Same base (border/background) as the cover. */
  function drawPricing(canvas, data, opt, imgs) {
    const template = imgs.template;
    canvas.width = template.naturalWidth; canvas.height = template.naturalHeight;
    const ctx = canvas.getContext('2d');
    const k = canvas.width / 1254;
    const f = { font: opt.font, condensed: false };
    paintBase(ctx, opt.comp || {}, imgs, opt.dim);
    const lay = CP.pricingLayout(data.rows.length, { w: canvas.width, h: canvas.height }, !!data.title, imgs.frame && imgs.grid ? CP.safeFor(opt.comp) : CP.SAFE);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (lay.title) {
      const px = fitText(ctx, f, data.title, lay.title.h * 0.62, lay.title.w * 0.9, 700);
      heavyText(ctx, data.title, lay.title.x + lay.title.w / 2, lay.title.y + lay.title.h / 2, px);
    }
    // cyan grid: outline, a line under every row, centre divider
    const t = lay.table, rh = lay.rowH, all = [data.header].concat(data.rows);
    ctx.strokeStyle = '#2ee6f2'; ctx.lineWidth = 3 * k; ctx.shadowColor = 'rgba(46, 230, 242, 0.55)'; ctx.shadowBlur = 8 * k;
    ctx.beginPath();
    ctx.rect(t.x, t.y, t.w, t.h);
    for (let i = 1; i < all.length; i++) { ctx.moveTo(t.x, t.y + i * rh); ctx.lineTo(t.x + t.w, t.y + i * rh); }
    ctx.moveTo(lay.colX, t.y); ctx.lineTo(lay.colX, t.y + t.h);
    ctx.stroke(); noShadow(ctx);
    const cx = [(t.x + lay.colX) / 2, (lay.colX + t.x + t.w) / 2], colW = (t.w / 2) * 0.86;
    all.forEach(function (row, i) {
      const y = t.y + i * rh + rh / 2;
      row.forEach(function (s, c) { heavyText(ctx, s, cx[c], y, fitText(ctx, f, s, rh * (i === 0 ? 0.5 : 0.56), colW, 700)); });
    });
  }

  async function loadAll(comp) {
    const ly = S.assets.layers;
    const r = await Promise.all([loadImage(S.assets.template), ly ? loadImage(ly.frame) : null, ly ? loadImage(ly.grid) : null,
      comp.heading.enabled ? loadImage(comp.heading.logo) : null]
      .concat(comp.items.map(function (it) { return loadImage(it.cutout || it.source); })));
    return { template: r[0], frame: r[1], grid: r[2], logo: r[3], items: r.slice(4) };
  }

  // =============================================================== SHARED STEPS
  // Used by the composer card and by the gallery's one-click "Recompose".
  // o = { changed(), ensureFolder(): string, add(entries, at) }  (at: true = cover, number = index, omitted = end)

  function ensureComposition(l) {
    if (!l.composer) l.composer = CP.newComposition({ pricing: CP.newPricing() });
    // a composition saved before it had a pricing setting keeps the old default (on)
    if (!l.composer.pricing) l.composer.pricing = CP.newPricing({ enabled: true });
    return l.composer;
  }

  /** Draws the cover, and the pricing image when enabled and the listing has a table. Returns whether it drew pricing. */
  function renderInto(l, imgs, canvas, pcanvas) {
    const comp = l.composer, pr = comp.pricing, tbl = UEX.listing.effectiveTable(l);
    draw(canvas, comp, imgs);
    const pricing = !!(pr.enabled && tbl);
    if (pricing) drawPricing(pcanvas, CP.pricingRows(tbl, Object.assign({ label: tbl.kind === 'pips' ? null : UEX.pricing.tierLabel }, pr, { price: Number(l.price) || 0, step: l.priceStep == null ? UEX.listing.DEFAULT_PRICE_STEP : l.priceStep, bandPrices: UEX.pricing.bandPrices })), { font: comp.font, dim: pr.dim, comp: comp }, imgs);
    return pricing;
  }

  /** Saves <folder>-cover.png as the cover and, if `pricing`, <folder>-pricing.png second. Both overwrite in place. */
  async function saveImages(o, canvas, pcanvas, pricing) {
    const folder = o.ensureFolder();
    const one = async function (cv, name) {
      const r = await bridge.saveComposite({ folder: folder, name: name, overwrite: true, dataUrl: cv.toDataURL('image/png') });
      if (!r.ok) { ui.toast(r.error, 'err'); return null; }
      return r.data;
    };
    const cover = await one(canvas, folder + '-cover'); if (!cover) return false;
    o.add([cover], true);
    if (pricing) { const p = await one(pcanvas, folder + '-pricing'); if (!p) return false; o.add([p], 1); }
    return true;
  }

  /** Background removal with progress messages; resolves to { path, width, height } or null (error toasted). */
  async function cutoutOf(src, folder, report) {
    report('Removing background from ' + prettify(src) + '…');
    onProgress(function (p) { if (p.progress != null) report('Downloading the background-removal model (first use only): ' + Math.round(p.progress) + '%'); });
    const r = await bridge.cutout({ path: src, folder: folder });
    if (!r.ok) { report(''); ui.toast(r.error, 'err'); return null; }
    return r.data;
  }

  /** 2x super-resolution with progress messages; resolves to { path, width, height } or null (error toasted). */
  async function enhanceOf(src, folder, report) {
    report('Enhancing ' + prettify(src) + '…');
    onEnhanceProgress(function (p) {
      if (p.stage === 'tiles') report('Enhancing ' + prettify(src) + ': ' + Math.round(p.done / p.total * 100) + '%');
      else if (p.progress != null) report('Downloading the enhancement model (first use only): ' + Math.round(p.progress) + '%');
    });
    const r = await bridge.enhance({ path: src, folder: folder });
    if (!r.ok) { report(''); ui.toast(r.error, 'err'); return null; }
    return r.data;
  }

  const SMALL = 700; // products smaller than this (long side, px) look soft on the 1254 px template

  /** With auto-enhance on, upscales small photos (up to 2 passes, so x4) before the background is removed. */
  async function prepareSource(comp, src, folder, report) {
    if (comp.autoEnhance === false) return src;
    let p = src;
    for (let pass = 0; pass < 2; pass++) {
      const im = await loadImage(p);
      if (!im || Math.max(im.naturalWidth, im.naturalHeight) >= SMALL) break;
      const r = await enhanceOf(p, folder, report); if (!r) break;
      p = r.path;
    }
    return p;
  }

  /** Background removal of a product photo, auto-enhancing it first when small. Resolves to the cut-out path or null. */
  async function cutoutProduct(comp, src, folder, report) {
    const prepared = await prepareSource(comp, src, folder, report);
    const cut = await cutoutOf(prepared, folder, report);
    return cut ? cut.path : null;
  }

  /** Drag a rectangle over the image; resolves to { x, y, w, h } in source pixels, or null if cancelled. */
  async function cropDialog(src) {
    const im = await loadImage(src);
    if (!im) { ui.toast('Could not load ' + prettify(src), 'err'); return null; }
    const cv = h('canvas', { class: 'cropcv' });
    const W = im.naturalWidth, H = im.naturalHeight;
    const k = Math.min(560 / W, 460 / H, 4); // display scale (small thumbnails are shown enlarged)
    cv.width = Math.round(W * k); cv.height = Math.round(H * k);
    const ctx = cv.getContext('2d');
    let r = null, start = null;
    const info = h('div', { class: 'small muted', text: 'Drag a box around the product only: inside any frame, above any text. ' + W + '×' + H + ' px.' });
    function paint() {
      ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(im, 0, 0, cv.width, cv.height);
      if (!r) return;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, 0, cv.width, r.y); ctx.fillRect(0, r.y + r.h, cv.width, cv.height - r.y - r.h);
      ctx.fillRect(0, r.y, r.x, r.h); ctx.fillRect(r.x + r.w, r.y, cv.width - r.x - r.w, r.h);
      ctx.strokeStyle = '#4da3ff'; ctx.lineWidth = 2; ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
      info.textContent = 'Selection: ' + Math.round(r.w / k) + '×' + Math.round(r.h / k) + ' px of ' + W + '×' + H + '.';
    }
    const pos = function (e) { const b = cv.getBoundingClientRect(); return { x: Math.max(0, Math.min(cv.width, (e.clientX - b.left) * cv.width / b.width)), y: Math.max(0, Math.min(cv.height, (e.clientY - b.top) * cv.height / b.height)) }; };
    cv.addEventListener('mousedown', function (e) { start = pos(e); r = null; paint(); });
    const move = function (e) {
      if (!start) return; const p = pos(e);
      r = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }; paint();
    };
    const up = function () { start = null; };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    paint();
    return new Promise(function (resolve) {
      const closeModal = ui.modal(h('div', {}, h('h1', { text: 'Crop ' + prettify(src) }), cv, info,
        h('div', { class: 'row' }, h('div', { class: 'spacer' }),
          h('button', { class: 'b', text: 'Cancel', onclick: function () { close(); resolve(null); } }),
          h('button', { class: 'b primary', text: 'Crop', onclick: function () {
            if (!r || r.w < 8 || r.h < 8) return ui.toast('Drag a box first.', 'err');
            close(); resolve({ x: r.x / k, y: r.y / k, w: r.w / k, h: r.h / k });
          } }))));
      function close() { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); closeModal(); }
    });
  }

  /** Crop dialog + save. Resolves to { path, width, height } of the cropped copy, or null. */
  async function cropImage(src, folder) {
    const rect = await cropDialog(src); if (!rect) return null;
    const r = await bridge.crop({ path: src, folder: folder, rect: rect });
    if (!r.ok) { ui.toast(r.error, 'err'); return null; }
    return r.data;
  }

  /** Images the app generated (cover, pricing image, framed copies): not offered for Crop/Enhance/Recompose/Border. */
  function isGenerated(p) { return /-(cover|pricing|framed)(-\d+)?\.png$/i.test(String(p)); }

  /**
   * Draws `im` inside the template's frame: background (grid or plain, per the listing's composer), the image fitted to
   * the frame's inner panel (filling it when the shapes are within 10% of each other, else whole), then the frame.
   */
  function drawFramed(canvas, comp, imgs, im, inner) {
    const W = imgs.frame.naturalWidth, H = imgs.frame.naturalHeight;
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (comp.background === 'plain') { ctx.fillStyle = comp.bgColor || '#002124'; ctx.fillRect(0, 0, W, H); }
    else ctx.drawImage(imgs.grid, 0, 0, W, H);
    const b = { x: W * inner.l, y: H * inner.t, w: W * (inner.r - inner.l), h: H * (inner.b - inner.t) };
    const ra = im.naturalWidth / im.naturalHeight, rb = b.w / b.h;
    const k = Math.abs(ra / rb - 1) <= 0.1 ? Math.max(b.w / im.naturalWidth, b.h / im.naturalHeight) : Math.min(b.w / im.naturalWidth, b.h / im.naturalHeight);
    const w = im.naturalWidth * k, h = im.naturalHeight * k;
    ctx.save(); ctx.beginPath(); ctx.rect(b.x, b.y, b.w, b.h); ctx.clip();
    ctx.drawImage(im, b.x + (b.w - w) / 2, b.y + (b.h - h) / 2, w, h);
    ctx.restore();
    ctx.drawImage(imgs.frame, 0, 0, W, H);
  }

  /** One click: put the existing image (enhanced first if small) inside the frame. Resolves to the saved entry or null. */
  async function applyBorder(l, o, src, report) {
    report = report || function (m) { if (m) ui.toast(m); };
    const ly = S.assets.layers;
    if (!ly) { ui.toast('The template could not be split into a frame layer, so there is no border to apply.', 'err'); return null; }
    const comp = ensureComposition(l), folder = o.ensureFolder();
    const p = await prepareSource(comp, src, folder, report);
    const r = await Promise.all([loadImage(ly.frame), loadImage(ly.grid), loadImage(p)]);
    if (!r[0] || !r[1] || !r[2]) { ui.toast('Could not load ' + (r[2] ? 'the template layers' : prettify(p)), 'err'); return null; }
    const cv = document.createElement('canvas');
    drawFramed(cv, comp, { frame: r[0], grid: r[1] }, r[2], ly.inner);
    const credit = creditFor(l, src);
    if (credit) drawCredit(cv.getContext('2d'), cv.width, cv.height, credit);
    const stem = String(src).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    const s = await bridge.saveComposite({ folder: folder, name: stem + '-framed', overwrite: true, dataUrl: cv.toDataURL('image/png') });
    if (!s.ok) { ui.toast(s.error, 'err'); return null; }
    report('');
    return s.data;
  }

  /** Caption for a single product: catalog item name, else preset name, else the listing's label/title. */
  function defaultCaption(l) {
    const cat = l.id_item && S.catalog.items.find(function (i) { return i.id === l.id_item; });
    const preset = l.presetKey && UEX.presets.items.find(function (i) { return i.key === l.presetKey; });
    return (cat && cat.name) || (preset && preset.name) || l.label || l.title || '';
  }

  /** One click: product photo → cut-out → single-item layout on the template with a caption → saved as the cover,
   *  plus the pricing image. Keeps the composer's styling; replaces its products with this one photo. */
  async function recompose(l, o, src) {
    if (/-(cover|pricing)(-\d+)?\.png$/i.test(src)) { ui.toast('That is a generated image. Recompose from the original product photo.', 'err'); return false; }
    const comp = ensureComposition(l);
    if (comp.items.length > 1 && !(await ui.confirmBox('Replace the composition?', 'Recompose uses just this photo, replacing the ' + comp.items.length + ' products in the composer. Your style settings are kept.', 'Recompose'))) return false;
    const cutPath = await cutoutProduct(comp, src, o.ensureFolder(), function (m) { if (m) ui.toast(m); });
    if (!cutPath) return false;
    const same = comp.items[0] && comp.items[0].source === src ? comp.items[0] : null; // keep caption/scale edits for the same photo
    comp.items = [CP.newItem({ source: src, cutout: cutPath, label: same ? same.label : defaultCaption(l), scale: same ? same.scale : 1 })];
    const credit = creditFor(l, src) || (same && same.credit);
    if (credit) comp.items[0].credit = credit;
    comp.layout = 'single';
    o.changed();
    const r = await renderAndSave(l, o);
    if (!r) return false;
    ui.toast('Recomposed: new cover' + (r.pricing ? ' and pricing image' : '') + ' saved. Tweak the caption in the composer and save again if needed.', 'ok');
    return true;
  }

  /** Renders the listing's composition off-screen and saves it as the cover (+ pricing image), like "Save images".
   *  coverToo = false saves only the pricing image (for listings whose cover is a photo). Resolves to
   *  { cover: entry|null, pricing: entry|null } or null on error. */
  async function renderAndSave(l, o, coverToo) {
    const comp = ensureComposition(l);
    const imgs = await loadAll(comp);
    if (!imgs.template) { ui.toast('Template not found: put template.png in ' + (S.assets.root || 'the assets folder') + '.', 'err'); return null; }
    const canvas = document.createElement('canvas'), pcanvas = document.createElement('canvas');
    const pricing = renderInto(l, imgs, canvas, pcanvas);
    const folder = o.ensureFolder(), out = { cover: null, pricing: null };
    const one = async function (cv, name) {
      const r = await bridge.saveComposite({ folder: folder, name: name, overwrite: true, dataUrl: cv.toDataURL('image/png') });
      if (!r.ok) { ui.toast(r.error, 'err'); return null; }
      return r.data;
    };
    if (coverToo !== false) { out.cover = await one(canvas, folder + '-cover'); if (!out.cover) return null; o.add([out.cover], true); }
    if (pricing) { out.pricing = await one(pcanvas, folder + '-pricing'); if (!out.pricing) return null; o.add([out.pricing], Math.min(1, l.images.length)); }
    return out;
  }

  // =============================================================== UI
  function card(l, o) {
    const comp = ensureComposition(l);
    const pr = comp.pricing;
    const canvas = h('canvas', { class: 'compose-preview' });
    const pcanvas = h('canvas', { class: 'compose-preview' });
    const pnote = h('div', { class: 'small muted' });
    const status = h('div', { class: 'small muted' });
    const controls = h('div', { class: 'cctl' });
    let seq = 0;

    // Draws both previews. Returns { cover, pricing } = whether each one could be drawn.
    async function renderNow() {
      const n = ++seq;
      const imgs = await loadAll(comp);
      if (n !== seq) return { cover: false, pricing: false };
      if (!imgs.template) { status.textContent = 'Template not found: put template.png in ' + (S.assets.root || 'the assets folder') + '.'; return { cover: false, pricing: false }; }
      const pricing = renderInto(l, imgs, canvas, pcanvas);
      pcanvas.classList.toggle('hidden', !pricing);
      pnote.textContent = !pr.enabled ? '' : pricing ? 'Pricing image (from this listing\'s multiplier table; saved second in the gallery).' : 'No multiplier table on this listing, so there is no pricing image.';
      return { cover: true, pricing: pricing };
    }
    const preview = ui.debounce(renderNow, 120);
    function save() { o.changed(); preview(); }
    function rebuild() { save(); drawControls(); }

    /** Cut-out for a product row (auto-enhancing small photos first). */
    async function cutItem(it) {
      const p = await cutoutProduct(comp, it.source, o.ensureFolder(), function (m) { status.textContent = m; });
      if (!p) return false;
      it.cutout = p; status.textContent = 'Background removed: ' + prettify(p);
      return true;
    }

    async function runCutout(target, key, src) {
      const r = await cutoutOf(src, o.ensureFolder(), function (m) { status.textContent = m; });
      if (!r) return false;
      target[key] = r.path; status.textContent = 'Background removed: ' + prettify(r.path) + ' (' + r.width + '×' + r.height + ')';
      return true;
    }

    const num = function (obj, key, opts) { return ui.bind(obj, key, Object.assign({ type: 'number', onchange: save }, opts)); };
    function pct(obj, key) {
      const el = h('input', { type: 'number', min: 0, max: 100, step: 5, value: Math.round((obj[key] || 0) * 100) });
      el.addEventListener('input', function () { obj[key] = Math.max(0, Math.min(100, Number(el.value) || 0)) / 100; save(); });
      return el;
    }
    function colour(obj, key) {
      const el = h('input', { type: 'color', value: obj[key] });
      el.addEventListener('input', function () { obj[key] = el.value; save(); }); return el;
    }

    function drawControls() {
      controls.textContent = '';
      controls.appendChild(h('div', { class: 'grid' },
        ui.field('Layout', ui.bind(comp, 'layout', { options: CP.LAYOUTS, onchange: rebuild }), '',
          'Single item: the first product only. Grid: every product in rows and columns, like the Novian crossbows. Featured + variants: the first product large in the middle, the rest down both sides, like the Dominion/Tailwind image.'),
        comp.layout === 'grid' ? ui.field('Columns (0 = auto)', num(comp, 'columns', { min: 0, max: 6 }), '', 'Products per row. Auto picks 2 for up to 4 products, 3 for up to 9, otherwise 4.') : null,
        ui.field('Darken emblem %', pct(comp, 'dim'), '', 'Darkens the inner panel so the eye emblem fades behind the products. 0 shows the template as is.'),
        ui.field('Caption size (px)', num(comp, 'captionSize', { min: 12, max: 120 }), '', 'Caption height in template pixels (the template is 1254 px wide). Long captions shrink to fit their cell.'),
        ui.field('Font', ui.bind(comp, 'font', { options: FONTS, onchange: save }), '', 'Bahnschrift matches the captions on your existing images; it ships with Windows 10 and later.'),
        ui.field('Caption colour', colour(comp, 'color')),
        ui.field('Background', ui.bind(comp, 'background', { options: [{ value: 'grid', label: 'Grid panel (with emblem)' }, { value: 'plain', label: 'Plain colour' }], onchange: rebuild }), '',
          'Grid panel: the template\'s teal grid with the eye emblem (use "Darken emblem" to fade it). Plain colour: a flat fill in the colour you pick. Applies to the pricing image too.'),
        comp.background === 'plain' ? ui.field('Background colour', colour(comp, 'bgColor')) : null));
      controls.appendChild(h('div', { class: 'row' },
        ui.check(comp, 'condensed', 'Condensed', save, 'Uses the narrow width of the font (Bahnschrift Condensed), like the Tailwind captions.'),
        ui.check(comp, 'uppercase', 'Uppercase', save),
        ui.check(comp, 'shadow', 'Product shadow', save, 'A soft drop shadow under each product so it sits on the panel instead of floating.'),
        ui.check(comp, 'border', 'Border', save, 'The metal Osiris\'s Arsenal frame with its two plaques. Without it the products can use almost the whole image.'),
        ui.check(comp, 'autoEnhance', 'Auto-enhance small photos', save, 'Before removing the background, photos under ' + SMALL + ' px are upscaled with the local enhancement model (2x, twice if needed), so small UEX thumbnails stay sharp on the template.')));

      // ---- heading
      const hd = comp.heading;
      controls.appendChild(ui.check(hd, 'enabled', 'Heading block (logo + spec text above the product)', rebuild,
        'Adds a band across the top with an optional manufacturer logo on the left and two lines of text on the right, separated by a rule, like the NDB-30 image.'));
      if (hd.enabled) {
        controls.appendChild(h('div', { class: 'grid' },
          ui.field('Line 1', ui.bind(hd, 'line1', { onchange: save, placeholder: 'NDB SERIES   NDB-30' })),
          ui.field('Line 2', ui.bind(hd, 'line2', { onchange: save, placeholder: 'NEUTRON REPEATER' })),
          ui.field('Heading size (px)', num(hd, 'size', { min: 16, max: 160 })),
          ui.field('Heading colour', colour(hd, 'color'))));
        controls.appendChild(h('div', { class: 'row' },
          h('span', { class: 'small muted', text: hd.logo ? 'Logo: ' + prettify(hd.logo) : 'No logo' }),
          h('button', { class: 'b sm', text: hd.logo ? 'Change logo…' : 'Add logo…', onclick: async function () {
            const r = await bridge.pickImage({ folder: o.ensureFolder(), sub: 'sources', source: true }); if (!r.ok) return ui.toast(r.error, 'err');
            if (r.data[0]) { hd.logo = r.data[0].path; rebuild(); }
          } }),
          hd.logo ? h('button', { class: 'b sm', text: 'Remove logo background', title: 'Runs the background remover on the logo and uses the transparent result.', onclick: async function () { if (await runCutout(hd, 'logo', hd.logo)) rebuild(); } }) : null,
          hd.logo ? h('button', { class: 'b sm', text: 'Remove logo', onclick: function () { hd.logo = ''; rebuild(); } }) : null));
      }

      // ---- products
      controls.appendChild(h('h3', { text: 'Products' + (comp.layout === 'single' && comp.items.length > 1 ? ' (single layout shows only the first)' : '') }));
      comp.items.forEach(function (it, i) {
        const thumb = h('img', { class: 'cthumb', alt: '' });
        loadImage(it.cutout || it.source).then(function (im) { if (im) thumb.src = im.src; });
        const move = function (d) { const x = comp.items.splice(i, 1)[0]; comp.items.splice(i + d, 0, x); rebuild(); };
        controls.appendChild(h('div', { class: 'citem' }, thumb,
          h('div', { class: 'cfields' },
            h('div', { class: 'grid' },
              ui.field('Caption', ui.bind(it, 'label', { onchange: save })),
              ui.field('Scale %', (function () {
                const el = h('input', { type: 'number', min: 20, max: 200, step: 5, value: Math.round((it.scale || 1) * 100) });
                el.addEventListener('input', function () { it.scale = Math.max(0.2, (Number(el.value) || 100) / 100); save(); }); return el;
              })(), '', 'Size inside its cell: 100% fills the cell as far as the product shape allows.')),
            h('div', { class: 'row' },
              h('span', { class: 'small muted', text: (it.cutout ? 'Cut-out of ' : 'Original: ') + prettify(it.source) }),
              it.cutout
                ? h('button', { class: 'b sm', text: 'Use original', title: 'Show the product with its original background.', onclick: function () { it.cutout = ''; rebuild(); } })
                : h('button', { class: 'b sm', text: 'Remove background', onclick: async function () { if (await cutItem(it)) rebuild(); } }),
              h('button', { class: 'b sm', text: 'Crop…', title: 'Crop the original photo first, e.g. to cut away a coloured frame or name text that the background remover keeps. Then removes the background again.', onclick: async function () {
                const c = await cropImage(it.source, o.ensureFolder()); if (!c) return;
                it.source = c.path; it.cutout = ''; rebuild();
                if (await cutItem(it)) rebuild();
              } }),
              h('button', { class: 'b sm', text: 'Enhance ×2', title: 'Doubles the resolution of ' + (it.cutout ? 'the cut-out' : 'the photo') + ' with the local enhancement model (about a minute for a large image).', onclick: async function () {
                const key = it.cutout ? 'cutout' : 'source';
                const r = await enhanceOf(it[key], o.ensureFolder(), function (m) { status.textContent = m; }); if (!r) return;
                it[key] = r.path; status.textContent = 'Enhanced to ' + r.width + '×' + r.height; rebuild();
              } }),
              h('button', { class: 'b sm', text: '▲', disabled: i === 0, title: 'Move up', onclick: function () { move(-1); } }),
              h('button', { class: 'b sm', text: '▼', disabled: i === comp.items.length - 1, title: 'Move down', onclick: function () { move(1); } }),
              h('button', { class: 'b sm danger', text: '✕', title: 'Remove from the composition (files stay in the folder)', onclick: function () { comp.items.splice(i, 1); rebuild(); } })))));
      });
      async function addProducts(entries, credit) {
        if (!entries.length) return;
        if (credit) { l.imageCredits = (l.imageCredits || []).concat([credit]); }
        const added = entries.map(function (f) {
          const it = CP.newItem({ source: f.path, label: comp.items.length === 0 && entries.length === 1 ? (l.label || l.title || prettify(f.path)) : prettify(f.path) });
          if (credit) it.credit = credit.text;
          comp.items.push(it); return it;
        });
        if (comp.items.length > 1 && comp.layout === 'single') comp.layout = 'grid';
        rebuild();
        for (const it of added) { if (await cutItem(it)) rebuild(); }
      }
      const inOpts = { folder: o.ensureFolder, sub: 'sources', source: true, onAdded: addProducts, query: function () { return defaultCaption(l); } };
      controls.appendChild(imagein.zone(h('div', { class: 'row' },
        h('button', { class: 'b', text: 'Add product image(s)…', title: 'Pick one or more product shots. Each is copied into the listing folder (sources/) and its background is removed automatically. You can also paste (Ctrl+V) or drop images here.', onclick: async function () {
          const r = await bridge.pickImage({ folder: o.ensureFolder(), sub: 'sources', source: true }); if (!r.ok) return ui.toast(r.error, 'err');
          addProducts(r.data, null);
        } }),
        imagein.wikiButton(inOpts),
        h('span', { class: 'small muted', text: 'or paste / drop images here' })), inOpts));

      // ---- pricing image
      controls.appendChild(h('h3', { text: 'Pricing image' }));
      controls.appendChild(ui.check(pr, 'enabled', 'Also create the pricing-table image', rebuild,
        'Draws this listing\'s multiplier table (quality band → multiplier) on the template and saves it next to the cover, second in the gallery. Re-save after editing the table so the image matches the description.'));
      if (pr.enabled) {
        controls.appendChild(h('div', { class: 'grid' },
          ui.field('Title', ui.bind(pr, 'title', { onchange: save, placeholder: CP.pricingRows(UEX.listing.effectiveTable(l) || { bands: [] }, {}).title || 'ITEM PRICING SCALE' }), '',
            'Heading above the table. Leave blank for "<item> PRICING SCALE" from the table\'s item noun.'),
          ui.field('Darken emblem %', pct(pr, 'dim'), '', 'How much to darken the panel behind the table. Higher keeps the numbers readable over the eye emblem.')));
        controls.appendChild(ui.check(pr, 'showTitle', 'Show title', save));
      }
    }

    const actions = h('div', { class: 'row' },
      h('button', { class: 'b primary', text: 'Save images to gallery', title: 'Saves <folder>-cover.png as the cover and, if enabled, <folder>-pricing.png second. Saving again overwrites both files in place.', onclick: async function () {
        if (!comp.items.length) return ui.toast('Add at least one product image first.', 'err');
        const done = await renderNow();
        if (!done.cover) return ui.toast('Nothing to save: ' + (status.textContent || 'preview failed'), 'err');
        if (await saveImages(o, canvas, pcanvas, done.pricing)) ui.toast('Saved the cover' + (done.pricing ? ' and pricing image' : ''), 'ok');
      } }),
      h('button', { class: 'b', text: 'Save pricing image only', onclick: async function () {
        const done = await renderNow();
        if (!done.pricing) return ui.toast(pnote.textContent || 'Turn on the pricing image first.', 'err');
        const r = await bridge.saveComposite({ folder: o.ensureFolder(), name: o.ensureFolder() + '-pricing', overwrite: true, dataUrl: pcanvas.toDataURL('image/png') });
        if (!r.ok) return ui.toast(r.error, 'err');
        o.add([r.data], Math.min(1, l.images.length)); ui.toast('Saved the pricing image', 'ok');
      } }));

    drawControls(); preview();
    return h('div', { class: 'cwrap' }, controls, h('div', { class: 'cprev' }, canvas, status, actions, pcanvas, pnote));
  }

  window.composer = { card, drawCredit, creditFor, withCredit, recompose, renderAndSave, applyBorder, cutoutProduct, ensureComposition, defaultCaption, isGenerated, enhanceOf, cropImage, draw, drawPricing, drawFramed, loadImage, prettify };
})();
