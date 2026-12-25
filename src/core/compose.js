/* Image composer geometry: where cut-out products, captions and the optional heading go on a template.
 * Pure math (no DOM) so it is shared by the renderer and the tests. All boxes are in template pixels. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.UEX = root.UEX || {}; root.UEX.compose = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LAYOUTS = [
    { value: 'single', label: 'Single item' },
    { value: 'grid', label: 'Grid of variants' },
    { value: 'featured', label: 'Featured + variants' },
  ];

  // Inside of the Osiris's Arsenal frame (between the side rails and the two plaques), as fractions of the size.
  const SAFE = { l: 0.065, t: 0.09, r: 0.935, b: 0.91 };
  // Without the border the content can use nearly the whole canvas.
  const SAFE_NO_BORDER = { l: 0.035, t: 0.035, r: 0.965, b: 0.965 };
  /** Content area for a composition: inside the frame when the border is drawn, near the edges otherwise. */
  function safeFor(comp) { return comp && comp.border === false ? SAFE_NO_BORDER : SAFE; }

  function newComposition(over) {
    return Object.assign({
      layout: 'single', columns: 0,           // grid columns; 0 = auto
      dim: 0.45,                               // darkens the template's emblem behind the products (0-1)
      font: 'Bahnschrift', condensed: true, uppercase: false, captionSize: 44, color: '#ffffff',
      border: true,                            // draw the metal frame (template's border layer)
      background: 'grid',                      // 'grid' = the template's grid panel, 'plain' = bgColor
      bgColor: '#002124',
      shadow: true,                            // soft drop shadow under products
      autoEnhance: true,                       // upscale small photos before removing the background
      heading: { enabled: false, logo: '', line1: '', line2: '', size: 56, color: '#ffffff' },
      items: [],                               // [{ source, cutout, label, scale }]
    }, over || {});
  }
  function newItem(over) { return Object.assign({ source: '', cutout: '', label: '', scale: 1 }, over || {}); }

  function autoColumns(n) { return n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4; }

  function box(x, y, w, h) { return { x: x, y: y, w: w, h: h }; }

  /** A cell = product box with its caption strip underneath. */
  function cell(b, capH, gap) {
    const imgH = Math.max(0, b.h - capH - gap);
    return { img: box(b.x, b.y, b.w, imgH), cap: box(b.x, b.y + imgH + gap, b.w, capH) };
  }

  /**
   * comp: composition; size: { w, h } of the template. Returns
   * { safe, heading: null | { logo, text }, cells: [{ img, cap, fontScale }] } with one cell per item (in order).
   */
  function layout(comp, size, safe) {
    const s = safe || safeFor(comp);
    const area = box(size.w * s.l, size.h * s.t, size.w * (s.r - s.l), size.h * (s.b - s.t));
    const n = Math.max(1, (comp.items || []).length);
    const gap = Math.round(size.w * 0.02);
    const capH = Math.round(comp.captionSize * 1.4);
    const out = { safe: area, heading: null, cells: [] };

    let body = area;
    const hd = comp.heading;
    if (hd && hd.enabled) {
      const hh = Math.round(area.h * 0.22);
      const hasLogo = !!hd.logo;
      const logoW = hasLogo ? Math.round(area.w * 0.48) : 0;
      out.heading = {
        logo: hasLogo ? box(area.x, area.y, logoW - gap, hh) : null,
        text: box(area.x + logoW, area.y, area.w - logoW, hh),
      };
      body = box(area.x, area.y + hh + gap, area.w, area.h - hh - gap);
    }

    if (comp.layout === 'featured' && n > 1) {
      const centerW = Math.round(body.w * 0.44);
      const sideW = (body.w - centerW - 2 * gap) / 2;
      const center = box(body.x + sideW + gap, body.y, centerW, body.h);
      const rest = n - 1, leftN = Math.ceil(rest / 2), rightN = rest - leftN;
      const sideCap = Math.round(capH * 0.8);
      out.cells.push(Object.assign(cell(center, capH, gap), { fontScale: 1 }));
      const column = function (x, count) {
        const ch = (body.h - gap * (count - 1)) / count;
        for (let i = 0; i < count; i++) out.cells.push(Object.assign(cell(box(x, body.y + i * (ch + gap), sideW, ch), sideCap, gap / 2), { fontScale: 0.8 }));
      };
      // variants alternate left/right so item order reads left column then right column
      column(body.x, leftN);
      if (rightN) column(body.x + sideW + gap + centerW + gap, rightN);
      return out;
    }

    const cols = comp.layout === 'grid' ? Math.min(n, comp.columns > 0 ? comp.columns : autoColumns(n)) : 1;
    const rows = comp.layout === 'grid' ? Math.ceil(n / cols) : 1;
    const cw = (body.w - gap * (cols - 1)) / cols, ch = (body.h - gap * (rows - 1)) / rows;
    const count = comp.layout === 'grid' ? n : 1;
    for (let i = 0; i < count; i++) {
      const r = Math.floor(i / cols), c = i % cols;
      // centre a short last row
      const inRow = r === rows - 1 ? count - r * cols : cols;
      const offset = (cols - inRow) * (cw + gap) / 2;
      out.cells.push(Object.assign(cell(box(body.x + offset + c * (cw + gap), body.y + r * (ch + gap), cw, ch), capH, gap / 2), { fontScale: 1 }));
    }
    return out;
  }

  /** Fit an image of natural size w x h inside b (contain), scaled by s, centred. */
  function fit(w, h, b, s) {
    if (!(w > 0 && h > 0)) return box(b.x, b.y, 0, 0);
    const k = Math.min(b.w / w, b.h / h) * (s > 0 ? s : 1);
    const fw = w * k, fh = h * k;
    return box(b.x + (b.w - fw) / 2, b.y + (b.h - fh) / 2, fw, fh);
  }

  // ---------------------------------------------------------------- pricing-table image
  // Off by default for new listings (Amr, 2026-12-12); saved compositions keep their own setting.
  function newPricing(over) {
    return Object.assign({ enabled: false, showTitle: true, title: '', dim: 0.8 }, over || {});
  }

  /** Decimals shared by every multiplier, so the column lines up: 1 for 0.7/5.7/15, 2 for 0.15/2.25 (min 1). */
  function multDecimals(bands) {
    let d = 1;
    bands.forEach(function (b) {
      if (b.negotiable) return;
      const s = String(Math.round(b.mult * 1000) / 1000), i = s.indexOf('.');
      if (i >= 0) d = Math.max(d, s.length - i - 1);
    });
    return Math.min(d, 3);
  }

  /** Text for the pricing image: { title, header: [a, b], rows: [[band, '×1.0'], ...] }. */
  function pricingRows(table, opts) {
    opts = opts || {};
    const d = multDecimals(table.bands);
    const label = opts.label || function (b) { return b.label ? b.label : b.min === b.max ? String(b.min) : b.min + '-' + b.max; };
    const prices = opts.price > 0 && opts.bandPrices ? opts.bandPrices(table, opts.price, opts.step) : null;
    const fmt = function (v) { return Math.round(v).toLocaleString('en-US'); };
    return {
      title: opts.showTitle === false ? '' : (opts.title || ((table.itemNoun || 'item') + ' pricing scale')).toUpperCase(),
      // opts.price (the list price, with opts.step): prices instead of multipliers (Amr, 2026-11-30), as in the description
      header: [table.kind === 'pips' ? 'Upgrade' : 'Quality band', prices ? 'Price (aUEC)' : 'Multiplier'],
      rows: table.bands.map(function (b, i) { return [label(b), b.negotiable ? 'Negotiable' : prices ? fmt(prices[i]) : '×' + b.mult.toFixed(d)]; }),
    };
  }

  /** Boxes for the pricing image: { safe, title: box|null, table: box, rowH, colX } (header row + one per band). */
  function pricingLayout(rowCount, size, hasTitle, safe) {
    const s = safe || SAFE;
    const area = box(size.w * s.l, size.h * s.t, size.w * (s.r - s.l), size.h * (s.b - s.t));
    const titleH = hasTitle ? Math.round(area.h * 0.1) : 0;
    const padX = Math.round(area.w * 0.02);
    const avail = area.h - titleH - Math.round(area.h * 0.04);
    const rowH = Math.min(Math.round(size.h * 0.104), Math.floor(avail / (rowCount + 1)));
    const tableH = rowH * (rowCount + 1);
    const top = area.y + titleH + Math.round((area.h - titleH - tableH) / 2);
    return {
      safe: area,
      title: hasTitle ? box(area.x, area.y + Math.round(area.h * 0.02), area.w, titleH) : null,
      table: box(area.x + padX, top, area.w - 2 * padX, tableH),
      rowH: rowH,
      colX: area.x + area.w / 2,
    };
  }

  return { LAYOUTS, SAFE, SAFE_NO_BORDER, safeFor, newComposition, newItem, autoColumns, layout, fit, newPricing, multDecimals, pricingRows, pricingLayout };
});
