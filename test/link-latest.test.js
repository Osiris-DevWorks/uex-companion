'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { linkLatest } = require('../scripts/link-latest.js');

test('link-latest: follows the newest build, keeps old builds, leaves a real folder alone', (t) => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'uex-dist-'));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  assert.equal(linkLatest(dist), null, 'nothing built');
  const build = (rel, at) => {
    const f = path.join(dist, rel, 'win-unpacked', 'resources', 'app.asar');
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, rel || 'root'); fs.utimesSync(f, at, at);
  };
  const seen = () => fs.readFileSync(path.join(dist, 'latest', 'resources', 'app.asar'), 'utf8');
  build('', 1000); linkLatest(dist); assert.equal(seen(), 'root');
  build('1.9.9', 3000); build('1.9.10', 2000); linkLatest(dist);
  assert.equal(seen(), '1.9.9', 'by build time');
  linkLatest(dist); assert.equal(seen(), '1.9.9', 'running it again is fine');
  assert.ok(fs.existsSync(path.join(dist, 'win-unpacked', 'resources', 'app.asar')), 'the old build is still there');
  fs.unlinkSync(path.join(dist, 'latest')); fs.mkdirSync(path.join(dist, 'latest'));
  assert.throws(() => linkLatest(dist), /real folder/);
});
