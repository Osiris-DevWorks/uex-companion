#!/usr/bin/env node
'use strict';
// Posts a release announcement to Discord (Smart Citizen's discord_notify.py, in Node).
// Usage: node scripts/discord-notify.js v1.9.24
// The webhook comes from DISCORD_RELEASE_WEBHOOK_URL (a GitHub secret in CI); without it this does nothing.
const fs = require('fs');
const path = require('path');

const REPO = 'Osiris-DevWorks/uex-companion';

async function main() {
  const tag = process.argv[2];
  if (!tag) { console.error('Usage: node scripts/discord-notify.js <tag>'); process.exit(2); }
  const hook = process.env.DISCORD_RELEASE_WEBHOOK_URL;
  if (!hook) { console.log('DISCORD_RELEASE_WEBHOOK_URL is not set: skipping the Discord post.'); return; }
  const version = tag.replace(/^v/, '');
  const notesFile = path.join(__dirname, '..', 'docs', version + '-RELEASE-NOTES.md');
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : '';
  const url = 'https://github.com/' + REPO + '/releases/tag/' + tag;
  const header = '🎉 **UEX Companion Release**\n';
  const footer = '\n📥 **[View Release](' + url + ')**';
  // Discord caps embed descriptions at 4096 characters: trim the notes, never the link.
  const budget = 4000 - header.length - footer.length - 2;
  let body = notes || 'Check the release page for more details.';
  if (body.length > budget) body = body.slice(0, budget - 3) + '...';
  const payload = {
    username: 'UEX Companion',
    embeds: [{ title: 'UEX Companion ' + tag, url: url, description: [header, body, footer].join('\n'), color: 0x2dd4bf }],
  };
  const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!r.ok) { console.error('Discord answered ' + r.status + ': ' + (await r.text())); process.exit(1); }
  console.log('Posted ' + tag + ' to Discord.');
}

main().catch((e) => { console.error(e); process.exit(1); });
