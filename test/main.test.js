'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../src/main/store');
const { readForUpload } = require('../src/main/image');
const imagegen = require('../src/main/imagegen');
const { alphaBounds } = require('../src/main/cutout');
const enhance = require('../src/main/enhance');
const { Logger, redact, MAX_BYTES } = require('../src/main/logger');

const fakeSafe = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from('ENC:' + Buffer.from(s).toString('base64')), decryptString: b => Buffer.from(b.toString().slice(4), 'base64').toString() };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'uexl-'));

test('credentials are encrypted on disk, never plaintext, and survive reload', () => {
  const d = tmp(); const s = new Store(d, fakeSafe);
  s.setCreds({ token: 'TOKEN123', secret: 'S'.repeat(40) });
  const raw = fs.readFileSync(path.join(d, 'creds.bin')).toString();
  assert.ok(!raw.includes('TOKEN123'));
  assert.equal(new Store(d, fakeSafe).secret('token'), 'TOKEN123');
  assert.deepEqual(s.credStatus(), { token: true, secret: true, openai: false, encrypted: true });
});

test('blank fields keep existing creds; null clears; no encryption -> refuses to store', () => {
  const d = tmp(); const s = new Store(d, fakeSafe);
  s.setCreds({ token: 'A', secret: 'B' });
  s.setCreds({ token: '', secret: null });
  assert.equal(s.secret('token'), 'A'); assert.equal(s.secret('secret'), '');
  const s2 = new Store(tmp(), { isEncryptionAvailable: () => false });
  assert.throws(() => s2.setCreds({ token: 'x' }), /encryption is not available/);
});

test('env vars override stored credentials', () => {
  const s = new Store(tmp(), fakeSafe); s.setCreds({ token: 'stored' });
  process.env.UEX_TOKEN = 'fromenv'; assert.equal(s.secret('token'), 'fromenv'); delete process.env.UEX_TOKEN;
});

test('data survives restart and falls back to backup on corruption', () => {
  const d = tmp(); let s = new Store(d, fakeSafe);
  s.data.listings = [{ id: 1 }]; s.save(); s.data.listings = [{ id: 1 }, { id: 2 }]; s.save();
  fs.writeFileSync(path.join(d, 'data.json'), '{corrupt');
  s = new Store(d, fakeSafe);
  assert.equal(s.data.listings.length, 1);
});

test('image: real PNG/JPEG accepted, wrong content and >10MB rejected', () => {
  const d = tmp();
  const png = path.join(d, 'a.png'); fs.writeFileSync(png, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]), Buffer.alloc(10)]));
  assert.equal(readForUpload(png).mime, 'image/png');
  const fake = path.join(d, 'b.png'); fs.writeFileSync(fake, 'not an image at all');
  assert.throws(() => readForUpload(fake), /real JPG or PNG/);
  const big = path.join(d, 'c.jpg'); fs.writeFileSync(big, Buffer.alloc(10 * 1024 * 1024 + 1, 0xff));
  assert.throws(() => readForUpload(big), /at most 10 MB/);
});

test('imagegen: generate and edit call OpenAI endpoints and save the PNG', async () => {
  const calls = []; const d = tmp();
  const f = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ b64_json: Buffer.from('PNGDATA').toString('base64') }] }) }; };
  const p = await imagegen.generate({ apiKey: 'K', prompt: 'a crossbow', outDir: d, fetch: f });
  assert.equal(fs.readFileSync(p).toString(), 'PNGDATA');
  assert.match(calls[0].url, /images\/generations$/); assert.equal(calls[0].init.headers.Authorization, 'Bearer K');
  const ref = path.join(d, 'ref.png'); fs.writeFileSync(ref, 'x');
  await imagegen.edit({ apiKey: 'K', prompt: 'fix stocks', imagePaths: [ref], outDir: d, fetch: f });
  assert.match(calls[1].url, /images\/edits$/); assert.ok(calls[1].init.body instanceof FormData);
});

test('imagegen: API errors surface the message', async () => {
  const f = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: { message: 'bad prompt' } }) });
  await assert.rejects(() => imagegen.generate({ apiKey: 'K', prompt: 'x', outDir: tmp(), fetch: f }), /bad prompt/);
});

test('cutout: alphaBounds finds the opaque region, null when fully transparent', () => {
  const w = 6, h = 5, px = new Uint8ClampedArray(w * h * 4);
  const set = (x, y, a) => { px[(y * w + x) * 4 + 3] = a; };
  assert.equal(alphaBounds(px, w, h), null);
  set(1, 1, 255); set(4, 3, 200); set(5, 4, 5); // last one is below the threshold (soft halo)
  assert.deepEqual(alphaBounds(px, w, h), { left: 1, top: 1, width: 4, height: 3 });
});

test('enhance: tile interiors cover the image exactly once; padded tiles stay in bounds', () => {
  for (const [W, H] of [[240, 240], [608, 1080], [100, 30], [193, 385]]) {
    const hits = new Uint8Array(W * H);
    for (const t of enhance.tileGrid(W, H, 192, 16)) {
      assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= W && t.y + t.h <= H);
      assert.ok(t.ix >= t.x && t.iy >= t.y && t.ix + t.iw <= t.x + t.w && t.iy + t.ih <= t.y + t.h);
      for (let y = t.iy; y < t.iy + t.ih; y++) for (let x = t.ix; x < t.ix + t.iw; x++) hits[y * W + x]++;
    }
    assert.ok(hits.every((v) => v === 1), W + 'x' + H);
  }
});

test('enhance: repeated passes keep names short (photo -> photo-x2 -> photo-x4)', () => {
  assert.equal(enhance.scaledName('uex-1-1', 2), 'uex-1-1-x2');
  assert.equal(enhance.scaledName('uex-1-1-x2', 2), 'uex-1-1-x4');
});

test('enhance: JPEGs up to 1024 px get the JPEG-aware x4 model, everything else the clean x2 model', () => {
  assert.equal(enhance.modelFor(true, 240, 240), 'jpeg');
  assert.equal(enhance.modelFor(true, 1600, 900), 'clean');
  assert.equal(enhance.modelFor(false, 240, 240), 'clean');
  assert.equal(enhance.MODELS.jpeg.scale, 4); assert.equal(enhance.MODELS.clean.scale, 2);
});

test('logger: JSON lines with code/http/stack, secrets and image blobs redacted, rolls over past the size cap', () => {
  const d = tmp(); const log = new Logger(d);
  const e = Object.assign(new Error('UEX said no'), { code: 'invalid_secret_key', http: 403, body: { status: 'invalid_secret_key' } });
  log.error('ipc:listing:post', e, { listing: { title: 'x' }, token: 'TOP-SECRET', secret: 'S'.repeat(40), image_data: 'A'.repeat(5000), dataUrl: 'data:image/png;base64,' + 'B'.repeat(900) });
  const raw = fs.readFileSync(log.file, 'utf8');
  assert.ok(!raw.includes('TOP-SECRET') && !raw.includes('SSSSSSSS') && !raw.includes('AAAAAAAA') && !raw.includes('BBBBBBBB'));
  const [entry] = log.tail(1);
  assert.equal(entry.level, 'error'); assert.equal(entry.source, 'ipc:listing:post'); assert.equal(entry.message, 'UEX said no');
  assert.equal(entry.code, 'invalid_secret_key'); assert.equal(entry.http, 403); assert.match(entry.stack, /UEX said no/);
  assert.equal(entry.context.token, '[redacted]'); assert.equal(entry.context.image_data, '[5000 chars]');
  assert.equal(redact('z'.repeat(600)).length < 600, true);
  fs.writeFileSync(log.file, 'x'.repeat(MAX_BYTES + 1));
  log.warn('test', 'after rollover');
  assert.ok(fs.existsSync(log.file + '.1'));
  assert.equal(log.tail(5).length, 1);
});

test('template split: the real template yields a full-size frame (transparent centre) and grid layer, cached', async () => {
  const tpl = require('../src/main/template');
  const sharp = require('sharp');
  const d = tmp();
  const r = await tpl.layersFor(path.join(__dirname, '..', 'assets', 'template.png'), d);
  assert.ok(r.inner.l < 0.06 && r.inner.t < 0.06 && r.inner.r > 0.94 && r.inner.b > 0.94, JSON.stringify(r.inner));
  const f = await sharp(r.frame).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alphaAt = (x, y) => f.data[(y * f.info.width + x) * 4 + 3];
  assert.equal(alphaAt(627, 627), 0, 'centre (emblem) is transparent');
  assert.equal(alphaAt(300, 300), 0, 'grid area is transparent');
  assert.equal(alphaAt(10, 627), 255, 'side rail is opaque');
  assert.equal(alphaAt(627, 30), 255, 'top plaque is opaque');
  const g = await sharp(r.grid).metadata();
  assert.deepEqual([g.width, g.height], [f.info.width, f.info.height]);
  const again = await tpl.layersFor(path.join(__dirname, '..', 'assets', 'template.png'), d);
  assert.deepEqual(again, r, 'second call reads the cache');
});

test('craft client: newest live version, search and blueprint snapshot', async () => {
  const { CraftClient } = require('../src/main/craft');
  const urls = [];
  const fetch = async (u) => {
    urls.push(u);
    const body = /\/versions$/.test(u) ? [
      { version: 'LIVE-4.10.0-1', channel: 'live', active: 0, created_at: '2026-09-01' },
      { version: 'PTU-4.11.0-9', channel: 'ptu', active: 1, created_at: '2026-11-01' },
      { version: 'LIVE-4.10.2-2', channel: 'live', active: 1, created_at: '2026-10-09' }]
      : /\/blueprints\?/.test(u) ? { items: [{ id: 3518, name: 'NDB-30 Repeater', category: 'Vehiclegear', item_stats: {} }] }
      : { id: 3518, name: 'NDB-30 Repeater', version: 'LIVE-4.10.2-2', ingredients: [{ quality_effects: [{ stat: 'Integrity', quality_min: 0, quality_max: 1000, modifier_at_min: 0.9, modifier_at_max: 1.1, type: 'multiplicative' }] }] };
    return { ok: true, status: 200, json: async () => body };
  };
  const c = new CraftClient({ fetch });
  assert.deepEqual(await c.search('NDB-30'), [{ id: 3518, name: 'NDB-30 Repeater', category: 'Vehiclegear' }]);
  assert.match(urls[1], /search=NDB-30&limit=15&version=LIVE-4.10.2-2$/);
  const bp = await c.blueprint(3518);
  assert.equal(bp.version, 'LIVE-4.10.2-2'); assert.equal(bp.effects[0].atMax, 1.1);
  assert.equal(urls.filter((u) => /versions/.test(u)).length, 1, 'version looked up once');
  const down = new CraftClient({ fetch: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(down.search('x'), /HTTP 503/);
});
