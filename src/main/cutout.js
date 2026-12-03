'use strict';
/* Local background removal: BiRefNet-lite (MIT) through transformers.js + onnxruntime-node, on the CPU.
 * The ~224 MB model is downloaded from Hugging Face on first use and cached in `cacheDir`; later runs are offline.
 * Output is a transparent PNG trimmed to the product's bounds, ready to place on a template. */
const fs = require('fs');
const path = require('path');

const MODEL = 'onnx-community/BiRefNet_lite-ONNX';

let pending = null;      // the pipeline, loaded once and shared
let listener = null;     // progress callback for the current call (the pipeline binds one at load time)

function segmenter(cacheDir) {
  if (!pending) {
    pending = (async () => {
      const T = require('@huggingface/transformers');
      T.env.cacheDir = cacheDir;
      T.env.allowLocalModels = false;
      return T.pipeline('background-removal', MODEL, { dtype: 'fp32', progress_callback: (p) => listener && listener(p) });
    })().catch((e) => { pending = null; throw e; });
  }
  return pending;
}

/** Bounding box of pixels whose alpha exceeds `threshold` in an RGBA buffer, or null if fully transparent. */
function alphaBounds(data, width, height, threshold) {
  const t = threshold == null ? 10 : threshold;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] > t) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** opts = { src, out, cacheDir, onProgress? }. Resolves to { path, width, height }. */
async function removeBackground(opts) {
  listener = opts.onProgress || null;
  try {
    const seg = await segmenter(opts.cacheDir);
    const img = await seg(opts.src);
    const rgba = img.channels === 4 ? img : img.rgba();
    const b = alphaBounds(rgba.data, rgba.width, rgba.height);
    if (!b) throw new Error('No product found in that image (the whole picture was classed as background).');
    const sharp = require('sharp');
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    await sharp(Buffer.from(rgba.data.buffer, rgba.data.byteOffset, rgba.data.byteLength), { raw: { width: rgba.width, height: rgba.height, channels: 4 } })
      .extract(b).png().toFile(opts.out);
    return { path: opts.out, width: b.width, height: b.height };
  } finally { listener = null; }
}

module.exports = { removeBackground, alphaBounds, MODEL };
