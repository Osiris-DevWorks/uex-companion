'use strict';
// Item images from the Star Citizen Wiki (starcitizen.tools, a MediaWiki): "Fetch from starcitizen.tools" in the
// image pickers. Licences are per file and vary (most in-game item images are CIG's, some files are CC BY-SA, some
// non-commercial), so every result carries the file's own licence and author from its extmetadata, and the listing
// records them as a credit line (Amr: give attribution). Non-commercial files are flagged: a sales listing is
// commercial use.
const API = 'https://starcitizen.tools/api.php';
const HOST = /(^|\.)starcitizen\.tools$/;

const strip = (html) => String(html || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();

function allowed(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !HOST.test(u.hostname)) throw new Error('Only starcitizen.tools images can be fetched: ' + u.hostname);
  return u.toString();
}

async function api(params, fetchImpl) {
  const u = new URL(API);
  Object.entries(Object.assign({ format: 'json', formatversion: '2', origin: '*' }, params)).forEach(([k, v]) => u.searchParams.set(k, v));
  const res = await fetchImpl(u.toString(), { headers: { 'User-Agent': 'UEXCompanion/1.0 (desktop app)' } });
  if (!res.ok) throw new Error('starcitizen.tools: HTTP ' + res.status);
  return res.json();
}

/** File info → { file, descUrl, url, license, artist, nonCommercial }. */
function fileInfo(p) {
  const ii = (p.imageinfo || [])[0] || {}, m = ii.extmetadata || {};
  const license = strip((m.LicenseShortName || m.License || {}).value);
  return {
    file: String(p.title || '').replace(/^File:/, ''), descUrl: ii.descriptionurl || '', url: ii.url || '', thumbUrl: ii.thumburl || ii.url || '',
    license: license, artist: strip((m.Artist || {}).value), nonCommercial: /\bNC\b|non-?commercial/i.test(license + ' ' + strip((m.UsageTerms || {}).value)),
  };
}

/**
 * Searches article pages for `query` and returns up to `limit` candidates with their main image:
 * [{ page, pageUrl, file, descUrl, url, thumbUrl, license, artist, nonCommercial }].
 */
async function search(query, opts) {
  opts = opts || {};
  const f = opts.fetch || globalThis.fetch, limit = opts.limit || 6;
  const s = await api({ action: 'query', list: 'search', srsearch: query, srnamespace: '0', srlimit: String(limit) }, f);
  const titles = ((s.query && s.query.search) || []).map((r) => r.title);
  if (!titles.length) return [];
  const pi = await api({ action: 'query', titles: titles.join('|'), prop: 'pageimages', piprop: 'name', redirects: '1' }, f);
  const pages = (pi.query && pi.query.pages) || [];
  const byTitle = {}; pages.forEach((p) => { if (p.pageimage) byTitle[p.title] = p.pageimage; });
  const files = titles.map((t) => byTitle[t]).filter(Boolean);
  if (!files.length) return [];
  const info = await api({ action: 'query', titles: files.map((n) => 'File:' + n).join('|'), prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: '320' }, f);
  const fi = {}; ((info.query && info.query.pages) || []).forEach((p) => { const x = fileInfo(p); fi[x.file.replace(/_/g, ' ')] = x; });
  return titles.filter((t) => byTitle[t]).map((t) => {
    const x = fi[String(byTitle[t]).replace(/_/g, ' ')];
    return x && x.url ? Object.assign({ page: t, pageUrl: 'https://starcitizen.tools/' + encodeURIComponent(t.replace(/ /g, '_')) }, x) : null;
  }).filter(Boolean);
}

/** Downloads a starcitizen.tools URL → Buffer. */
async function download(url, opts) {
  const f = (opts && opts.fetch) || globalThis.fetch;
  const res = await f(allowed(url), { headers: { 'User-Agent': 'UEXCompanion/1.0 (desktop app)' } });
  if (!res.ok) throw new Error('Image download failed: HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { API, allowed, search, download, fileInfo, strip };
