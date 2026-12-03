'use strict';
// starcitizen.tools image search (src/main/wiki.js) with a stubbed fetch, and the composer credit text.
const test = require('node:test');
const assert = require('node:assert/strict');
const wiki = require('../src/main/wiki');

function stubFetch(routes) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const key = u.searchParams.get('list') || u.searchParams.get('prop') || 'download';
    const body = routes[key];
    if (body === undefined) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => body, arrayBuffer: async () => Buffer.from(String(body)) };
  };
  f.calls = calls;
  return f;
}

test('wiki.search: pages -> their main image with licence, author and a non-commercial flag', async () => {
  const f = stubFetch({
    search: { query: { search: [{ title: 'AD6B Ballistic Gatling' }, { title: 'No Picture Page' }] } },
    pageimages: { query: { pages: [{ title: 'AD6B Ballistic Gatling', pageimage: 'AD6B_Ballistic_Gatling.jpg' }, { title: 'No Picture Page' }] } },
    imageinfo: { query: { pages: [{ title: 'File:AD6B Ballistic Gatling.jpg', imageinfo: [{ url: 'https://media.starcitizen.tools/a/AD6B.jpg', thumburl: 'https://media.starcitizen.tools/thumb/a.jpg', descriptionurl: 'https://starcitizen.tools/File:AD6B_Ballistic_Gatling.jpg',
      extmetadata: { LicenseShortName: { value: 'CC BY-NC-SA 2.0' }, Artist: { value: '<a href="/User:X">Wiki Editor</a>' } } }] }] } },
  });
  const r = await wiki.search('AD6B', { fetch: f });
  assert.equal(r.length, 1, 'pages without a picture are dropped');
  assert.equal(r[0].page, 'AD6B Ballistic Gatling');
  assert.equal(r[0].url, 'https://media.starcitizen.tools/a/AD6B.jpg');
  assert.equal(r[0].license, 'CC BY-NC-SA 2.0');
  assert.equal(r[0].artist, 'Wiki Editor', 'HTML stripped');
  assert.equal(r[0].nonCommercial, true);
  assert.ok(f.calls.every((u) => u.startsWith('https://starcitizen.tools/api.php?')));
});

test('wiki.download only fetches https starcitizen.tools hosts', async () => {
  const f = stubFetch({ download: 'bytes' });
  assert.equal(String(await wiki.download('https://media.starcitizen.tools/x.png', { fetch: f })), 'bytes');
  await assert.rejects(wiki.download('https://evil.example.com/x.png', { fetch: f }), /Only starcitizen\.tools/);
  await assert.rejects(wiki.download('http://starcitizen.tools/x.png', { fetch: f }), /Only starcitizen\.tools/);
});
