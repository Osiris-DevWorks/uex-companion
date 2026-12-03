'use strict';
// Release plumbing: the version files the release workflow checks, and the updater's pure helpers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { compare, notesText } = require('../src/main/updater');

const root = path.join(__dirname, '..');

test('VERSION.TXT matches package.json (release.yml refuses to publish otherwise)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(fs.readFileSync(path.join(root, 'VERSION.TXT'), 'utf8').trim(), pkg.version, 'bump VERSION.TXT together with package.json');
});

test('installer names line up with what release.yml uploads and the updater reads', () => {
  const b = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).build;
  assert.equal(b.nsis.artifactName, 'UEX-Companion-${version}-Setup.${ext}');
  assert.equal(b.portable.artifactName, 'UEX-Companion-Portable-v${version}.${ext}');
  assert.deepEqual(b.publish[0], { provider: 'github', owner: 'Osiris-DevWorks', repo: 'uex-companion', releaseType: 'release' });
});

test('updater compares versions numerically', () => {
  assert.equal(compare('1.10.0', '1.9.24'), 1);
  assert.equal(compare('v1.9.24', '1.9.24'), 0);
  assert.equal(compare('1.9.3', '1.9.24'), -1);
  assert.equal(compare('2.0.0-beta.1', '1.9.24'), 1);
});

test('release notes arrive as plain text', () => {
  assert.equal(notesText('<h2>New</h2><ul><li>Deals &amp; orders</li><li>Stock</li></ul>'), 'New\n- Deals & orders\n- Stock');
  assert.equal(notesText([{ version: '1', note: 'a' }, { version: '2', note: 'b' }]), 'a\n\nb');
  assert.equal(notesText(null), '');
});
