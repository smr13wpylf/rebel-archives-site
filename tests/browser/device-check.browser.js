/* The device check page itself runs to completion and passes in Chromium, so a
   failure on a device means something about the device.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/device-check.browser.js */
const path = require('path');
const H = require('./helpers.js');

(async () => {
  const t = await H.start(), page = t.page;
  await page.goto('file://' + path.join(H.REPO, 'tests', 'device', 'device-check.html'));
  await page.selectOption('#size', '10');
  await page.click('#run');
  await page.waitForFunction(() => /Finished|The check stopped/.test(document.querySelector('#rows').innerText), null, { timeout: 120000 });
  const rows = await page.locator('#rows tr').evaluateAll(a => a.map(r => Array.from(r.children).map(c => c.innerText)));
  rows.forEach(r => console.log('        ' + r[1].padEnd(5) + ' ' + r[0] + (r[2] ? ' — ' + r[2].slice(0, 100) : '')));
  H.ok(rows.length >= 10 && rows.every(r => r[1] !== 'FAIL'), 'every check passed (' + rows.filter(r => r[1] === 'PASS').length + ' passes, ' + rows.filter(r => r[1] === 'INFO').length + ' notes)');
  const report = JSON.parse(await page.locator('#out').inputValue());
  H.ok(report.results.length === rows.length && report.sizeMB === 10 && /Chrome|HeadlessChrome/.test(report.agent), 'the copyable results hold the same rows, with the browser named');
  // The limit finder: whatever the browser's limit is, it must find a refusal and bracket it to within 1 MB.
  await page.click('#limit');
  await page.waitForFunction(() => /Single-record limit search/.test(document.querySelector('#rows').innerText), null, { timeout: 180000 });
  const found = (await page.locator('#rows tr', { hasText: 'Single-record limit search' }).innerText()).replace(/\s+/g, ' ');
  console.log('        ' + found);
  const m = /about ([\d.]+) MB; refused at ([\d.]+) MB/.exec(found);
  H.ok(m && Number(m[2]) - Number(m[1]) <= 1.01, 'the limit finder brackets the limit to within 1 MB (this browser: ' + (m ? m[1] + ' to ' + m[2] + ' MB' : 'no limit found') + ')');
  await page.click('#wipe');
  H.ok(JSON.stringify(await t.dbNames()) === '[]', 'and Delete removes every database the page made');
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
