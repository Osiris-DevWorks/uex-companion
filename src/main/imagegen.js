'use strict';
/* Optional OpenAI image generation / editing. Needs an OPENAI API key (billed per image, separate from a
 * ChatGPT subscription). Output is saved to disk as a PNG so it can be attached to a listing like any image. */
const fs = require('fs');
const path = require('path');

async function call(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { /* ignore */ }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || text.slice(0, 300) || ('HTTP ' + res.status);
    throw new Error('OpenAI: ' + msg);
  }
  const b64 = json && json.data && json.data[0] && json.data[0].b64_json;
  if (!b64) throw new Error('OpenAI returned no image data.');
  return Buffer.from(b64, 'base64');
}

async function generate(opts) {
  const f = opts.fetch || globalThis.fetch;
  const buf = await call(f, 'https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + opts.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: opts.model || 'gpt-image-1', prompt: opts.prompt, size: opts.size || '1024x1024', n: 1 }),
  });
  return save(opts.outDir, buf);
}

/** Edit using one or more reference images (e.g. fix details in an existing promo image). */
async function edit(opts) {
  const f = opts.fetch || globalThis.fetch;
  const form = new FormData();
  form.append('model', opts.model || 'gpt-image-1');
  form.append('prompt', opts.prompt);
  form.append('size', opts.size || '1024x1024');
  for (const p of opts.imagePaths) {
    const ext = path.extname(p).toLowerCase();
    const type = ext === '.png' ? 'image/png' : 'image/jpeg';
    form.append('image[]', new Blob([fs.readFileSync(p)], { type }), path.basename(p));
  }
  const buf = await call(f, 'https://api.openai.com/v1/images/edits', {
    method: 'POST', headers: { Authorization: 'Bearer ' + opts.apiKey }, body: form,
  });
  return save(opts.outDir, buf);
}

function save(dir, buf) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'gen-' + Date.now() + '.png');
  fs.writeFileSync(file, buf);
  return file;
}

module.exports = { generate, edit };
