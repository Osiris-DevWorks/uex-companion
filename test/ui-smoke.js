// Browser smoke test of the renderer against the mock bridge. Run: node test/ui-smoke.js
const path = require('path');
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('/usr/lib/node_modules/playwright')); }
(async () => {
  const exe = process.env.CHROMIUM || undefined;
  const browser = await chromium.launch({ executablePath: exe });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push('pageerror: ' + e.message)); page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('file://' + path.resolve(__dirname, '../src/renderer/index.html') + '?mock=1');
  await page.waitForSelector('.navbtn.active');
  const out = {};
  // new listing from preset
  await page.selectOption('.listcol select', 'novian');
  await page.waitForSelector('.editor h1');
  out.title = await page.textContent('.editor h1');
  out.rows = await page.$$eval('.editor table.t tbody tr', r => r.length);
  out.price600 = await page.$$eval('.editor table.t tbody tr', rows => rows.map(r => r.cells[5].textContent));
  out.desc = await page.$eval('.editor textarea[readonly]', t => t.value);
  // change list price -> prices update
  await page.fill('.editor input[type=number] >> nth=2', '1000000').catch(() => {});
  out.preview = null;
  await page.click('text=Validate & preview payload');
  await page.waitForSelector('pre.code');
  out.payload = JSON.parse(await page.textContent('pre.code'));
  out.msgs = await page.$$eval('.msg', m => m.map(x => x.textContent));
  await page.screenshot({ path: process.env.SHOT || '/tmp/ui-listing.png', fullPage: false });
  // post in sandbox
  await page.click('text=/Post new listing/');
  await page.waitForSelector('text=Posting history');
  out.posted = await page.$$eval('.editor table.t tbody tr', r => r.length);
  // tables view
  await page.click('.navbtn[data-view=tables]'); await page.waitForSelector('text=Quality calculator');
  out.calc = await page.textContent('.msg.ok');
  // env toggle requires confirmation
  await page.click('#envbtn'); await page.waitForSelector('.modalbox');
  out.modal = await page.textContent('.modalbox h1');
  await page.click('.modalbox >> text=Cancel');
  out.env = await page.textContent('#envbtn');
  // bulk reprice: +10% on all posted listings, repost
  await page.click('.navbtn[data-view=listings]'); await page.waitForSelector('text=Reprice…');
  await page.click('text=Reprice…'); await page.waitForSelector('.modalbox table');
  await page.click('.modalbox >> text=Apply to all');
  out.newPrice = await page.$eval('.modalbox tbody input', i => i.value);
  await page.click('.modalbox >> text=Repost changed listings');
  await page.waitForSelector('.modalbox .msg.ok');
  out.bulk = await page.textContent('.modalbox .msg.ok');
  await page.click('.modalbox >> text=Close');
  out.priceAfter = await page.$eval('.litem .s', e => e.textContent);
  // market fit in the pricing tables view
  await page.click('.navbtn[data-view=tables]'); await page.waitForSelector('text=Fit from UEX listings');
  await page.fill('label:has-text("Item id") input', '5819');
  await page.click('text=Fit from UEX listings'); await page.waitForSelector('text=Fit result');
  out.fit = await page.$$eval('.card table.t tbody tr', r => r.slice(-11).map(x => x.cells[0] ? x.cells[0].textContent + ':' + x.cells[1].textContent : ''));
  await page.click('text=Apply fitted multipliers');
  out.afterFit = await page.$$eval('table.t tbody tr', rows => rows.slice(0, 11).map(r => r.querySelector('td:nth-child(5) input') ? r.querySelector('td:nth-child(5) input').value : ''));
  out.calls = await page.evaluate(() => window.__mockCalls.map(c => c.n));
  out.errors = errors;
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
