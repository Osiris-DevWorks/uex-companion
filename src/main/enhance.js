'use strict';
/* Local super-resolution with Swin2SR (Apache-2.0) through transformers.js + onnxruntime-node, on the CPU.
 * Two models, picked by input: JPEGs up to 1024 px (UEX thumbnails, screenshots) use the "realworld" x4 model, which
 * removes compression blocks instead of sharpening them; clean images (PNG renders, cut-outs) use the "classical" x2
 * model, which keeps the most detail. Each ~54 MB model downloads on first use and is cached in `cacheDir`.
 * Swin2SR's memory grows with pixel count, so the image is processed in overlapping tiles and stitched; each tile keeps
 * only its interior so seams fall inside the overlap. RGB goes through the model; alpha (cut-outs) is resized with
 * Lanczos so transparency survives. */
const fs = require('fs');
const path = require('path');

const MODELS = {
  clean: { id: 'Xenova/swin2SR-classical-sr-x2-64', scale: 2, maxSide: 2048 },
  jpeg: { id: 'Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr', scale: 4, maxSide: 1024 },
};
const TILE = 192, PAD = 16;     // interior size and overlap per side (padded tiles stay under ~50k px)

/** Which model suits a file: JPEG (by content, not extension) up to 1024 px -> 'jpeg', otherwise 'clean'. */
function modelFor(isJpeg, w, h) { return isJpeg && Math.max(w, h) <= MODELS.jpeg.maxSide ? 'jpeg' : 'clean'; }

const pending = {};
let listener = null;
function upscaler(kind, cacheDir) {
  if (!pending[kind]) {
    pending[kind] = (async () => {
      const T = require('@huggingface/transformers');
      T.env.cacheDir = cacheDir;
      T.env.allowLocalModels = false;
      return T.pipeline('image-to-image', MODELS[kind].id, { dtype: 'fp32', progress_callback: (p) => listener && listener(Object.assign({ stage: 'download' }, p)) });
    })().catch((e) => { delete pending[kind]; throw e; });
  }
  return pending[kind];
}

/** Interior tiles of size `tile` covering W x H, each padded by `pad` (clamped to the image). */
function tileGrid(W, H, tile, pad) {
  const out = [];
  for (let iy = 0; iy < H; iy += tile) {
    for (let ix = 0; ix < W; ix += tile) {
      const iw = Math.min(tile, W - ix), ih = Math.min(tile, H - iy);
      const x = Math.max(0, ix - pad), y = Math.max(0, iy - pad);
      out.push({ x: x, y: y, w: Math.min(W, ix + iw + pad) - x, h: Math.min(H, iy + ih + pad) - y, ix: ix, iy: iy, iw: iw, ih: ih });
    }
  }
  return out;
}

/** "photo" -> "photo-x2", "photo-x2" -> "photo-x4": keeps names short when enhancing repeatedly. */
function scaledName(base, scale) {
  const m = /^(.*)-x(\d+)$/.exec(base);
  return m ? m[1] + '-x' + Number(m[2]) * scale : base + '-x' + scale;
}

/** opts = { src, out | outFor(scale), cacheDir, onProgress? }. Resolves to { path, width, height, scale, model }. */
async function upscale(opts) {
  const sharp = require('sharp');
  const meta = await sharp(opts.src).metadata();
  const kind = modelFor(meta.format === 'jpeg', meta.width, meta.height), SCALE = MODELS[kind].scale;
  const { data, info } = await sharp(opts.src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  if (Math.max(W, H) > MODELS[kind].maxSide) throw new Error('Image is already ' + W + '×' + H + '; enhancement is for images up to ' + MODELS[kind].maxSide + ' px on a side.');
  const outPath = opts.out || opts.outFor(SCALE);
  listener = opts.onProgress || null;
  try {
    const up = await upscaler(kind, opts.cacheDir);
    const T = require('@huggingface/transformers');
    const OW = W * SCALE, OH = H * SCALE;
    const out = Buffer.alloc(OW * OH * 4);
    const tiles = tileGrid(W, H, TILE, PAD);
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const rgb = new Uint8ClampedArray(t.w * t.h * 3);
      for (let y = 0; y < t.h; y++) {
        for (let x = 0; x < t.w; x++) {
          const s = ((t.y + y) * W + t.x + x) * 4, d = (y * t.w + x) * 3;
          rgb[d] = data[s]; rgb[d + 1] = data[s + 1]; rgb[d + 2] = data[s + 2];
        }
      }
      const r = await up(new T.RawImage(rgb, t.w, t.h, 3)); // may come back padded: index by its own width
      const rc = r.channels, rw = r.width;
      for (let y = (t.iy - t.y) * SCALE; y < (t.iy - t.y + t.ih) * SCALE; y++) {
        for (let x = (t.ix - t.x) * SCALE; x < (t.ix - t.x + t.iw) * SCALE; x++) {
          const s = (y * rw + x) * rc, d = ((t.y * SCALE + y) * OW + t.x * SCALE + x) * 4;
          out[d] = r.data[s]; out[d + 1] = r.data[s + 1]; out[d + 2] = r.data[s + 2];
        }
      }
      if (listener) listener({ stage: 'tiles', done: i + 1, total: tiles.length });
    }
    const alpha = await sharp(data, { raw: { width: W, height: H, channels: 4 } }).extractChannel(3).resize(OW, OH, { kernel: 'lanczos3' }).raw().toBuffer();
    for (let i = 0; i < OW * OH; i++) out[i * 4 + 3] = alpha[i];
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await sharp(out, { raw: { width: OW, height: OH, channels: 4 } }).png().toFile(outPath);
    return { path: outPath, width: OW, height: OH, scale: SCALE, model: MODELS[kind].id };
  } finally { listener = null; }
}

module.exports = { upscale, modelFor, tileGrid, scaledName, MODELS };
