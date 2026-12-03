'use strict';
/* Splits the flat template.png into two layers so the composer can use them separately:
 *   frame: the metal border with a transparent centre;
 *   grid:  the teal grid panel (emblem included) stretched to the full canvas.
 * Panel pixels are dark teal/cyan (almost no red); the frame is brown/olive metal. The panel is flood-filled from
 * inside, anything it encloses (the eye emblem) is panel too, and whatever still connects to the image edge is frame.
 * Layers are cached next to the template and rebuilt when the template is newer. */
const fs = require('fs');
const path = require('path');

/** Teal/cyan panel colour: red channel near zero, some green and blue. */
function isPanel(r, g, b) { return r <= 14 && b >= 20 && g >= 16; }

/** 1 = panel (inside), 0 = frame, for a W x H RGB(A) buffer with `ch` channels. */
function panelMask(data, W, H, ch) {
  const N = W * H, teal = new Uint8Array(N);
  for (let i = 0; i < N; i++) teal[i] = isPanel(data[i * ch], data[i * ch + 1], data[i * ch + 2]) ? 1 : 0;
  const stack = [];
  const flood = function (mark, ok, value) {
    let count = 0;
    while (stack.length) {
      const i = stack.pop(), x = i % W, y = (i - x) / W; count++;
      if (x > 0 && !mark[i - 1] && ok(i - 1)) { mark[i - 1] = value; stack.push(i - 1); }
      if (x < W - 1 && !mark[i + 1] && ok(i + 1)) { mark[i + 1] = value; stack.push(i + 1); }
      if (y > 0 && !mark[i - W] && ok(i - W)) { mark[i - W] = value; stack.push(i - W); }
      if (y < H - 1 && !mark[i + W] && ok(i + W)) { mark[i + W] = value; stack.push(i + W); }
    }
    return count;
  };
  // 1. the panel is the largest connected teal region (the emblem splits off small teal islands inside it)
  const label = new Int32Array(N); let best = 0, bestSize = 0, next = 0;
  const isTeal = function (i) { return teal[i] === 1; };
  for (let i = 0; i < N; i++) {
    if (!teal[i] || label[i]) continue;
    next++; label[i] = next; stack.push(i);
    const size = flood(label, isTeal, next);
    if (size > bestSize) { bestSize = size; best = next; }
  }
  if (!best) return null;
  const panel = new Uint8Array(N);
  for (let i = 0; i < N; i++) panel[i] = label[i] === best ? 1 : 0;
  // 2. outside = everything reachable from the image edge without crossing the panel; the rest is inside
  const outside = new Uint8Array(N);
  for (let x = 0; x < W; x++) for (const y of [0, H - 1]) { const i = y * W + x; if (!panel[i] && !outside[i]) { outside[i] = 1; stack.push(i); } }
  for (let y = 0; y < H; y++) for (const x of [0, W - 1]) { const i = y * W + x; if (!panel[i] && !outside[i]) { outside[i] = 1; stack.push(i); } }
  flood(outside, function (i) { return !panel[i]; }, 1);
  const inside = new Uint8Array(N);
  for (let i = 0; i < N; i++) inside[i] = outside[i] ? 0 : 1;
  return inside;
}

/** Bounding box of the inside region. */
function bounds(mask, W, H) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mask[y * W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Writes frame + grid layers for `src`. Returns { frame, grid, inner } (inner = panel box as fractions) or null. */
async function split(src, outFrame, outGrid) {
  const sharp = require('sharp');
  const { data, info } = await sharp(src).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  const inside = panelMask(data, W, H, ch);
  if (!inside) return null;
  const b = bounds(inside, W, H);
  // frame: original pixels, centre transparent (alpha softened by a 1 px blur so the inner edge stays smooth)
  const alpha = Buffer.alloc(W * H);
  for (let i = 0; i < W * H; i++) alpha[i] = inside[i] ? 0 : 255;
  // (sharp promotes a 1-channel raw input to 3 channels on output; take one back)
  const soft = await sharp(alpha, { raw: { width: W, height: H, channels: 1 } }).blur(0.8).extractChannel(0).raw().toBuffer();
  await sharp(data, { raw: { width: W, height: H, channels: ch } }).joinChannel(soft, { raw: { width: W, height: H, channels: 1 } }).png().toFile(outFrame);
  // grid: the panel box, with frame pixels inside it (corner braces) painted the panel's base colour, stretched to W x H
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let i = 0; i < W * H; i += 7) if (inside[i] && isPanel(data[i * ch], data[i * ch + 1], data[i * ch + 2])) { sr += data[i * ch]; sg += data[i * ch + 1]; sb += data[i * ch + 2]; n++; }
  const base = [Math.round(sr / n), Math.round(sg / n), Math.round(sb / n)];
  const box = Buffer.alloc(b.w * b.h * 3);
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const si = ((b.y + y) * W + b.x + x), d = (y * b.w + x) * 3;
      const use = inside[si];
      box[d] = use ? data[si * ch] : base[0]; box[d + 1] = use ? data[si * ch + 1] : base[1]; box[d + 2] = use ? data[si * ch + 2] : base[2];
    }
  }
  await sharp(box, { raw: { width: b.w, height: b.h, channels: 3 } }).resize(W, H, { fit: 'fill', kernel: 'lanczos3' }).png().toFile(outGrid);
  return { frame: outFrame, grid: outGrid, inner: { l: b.x / W, t: b.y / H, r: (b.x + b.w) / W, b: (b.y + b.h) / H }, base: '#' + base.map((v) => v.toString(16).padStart(2, '0')).join('') };
}

/** Layers for the template at `src`, cached in `cacheDir` (the template may sit in a read-only app bundle) and
 *  rebuilt whenever the template file changes. Resolves to null if the template has no recognisable panel. */
async function layersFor(src, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const st = fs.statSync(src);
  const key = require('crypto').createHash('sha1').update(path.resolve(src) + '|' + st.mtimeMs + '|' + st.size).digest('hex').slice(0, 12);
  const frame = path.join(cacheDir, 'frame-' + key + '.png'), grid = path.join(cacheDir, 'grid-' + key + '.png'), meta = path.join(cacheDir, 'layers-' + key + '.json');
  if ([frame, grid, meta].every((f) => fs.existsSync(f))) return JSON.parse(fs.readFileSync(meta, 'utf8'));
  const r = await split(src, frame, grid);
  fs.writeFileSync(meta, JSON.stringify(r, null, 1));
  return r;
}

module.exports = { split, layersFor, panelMask, isPanel };
