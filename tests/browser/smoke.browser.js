/* Existing features still work: Compare, Backup all, and editor saves.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/smoke.browser.js */
const fs = require('fs');
const H = require('./helpers.js');
const { left, right } = require('../fixtures/synthetic-libraries.js');

(async () => {
  const t = await H.start(), page = t.page;
  await t.open(left);
  const stored = await t.readDB();

  H.section('Compare is read-only and still renders');
  const f = require('path').join(t.dir, 'r.json'); fs.writeFileSync(f, JSON.stringify(right));
  await page.setInputFiles('#compare-file', f);
  await page.waitForSelector('#compare-modal:not([hidden])');
  H.ok(await page.locator('#compare-body .compare-pair').count() > 0, 'report rendered');
  await page.click('#compare-close');
  H.ok(await t.readDB() === stored, 'storage byte-identical after a comparison');

  H.section('Backup all');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#btn-backup')]);
  await page.waitForFunction(() => /done/.test(document.querySelector('#backup-title').textContent));
  await page.click('#backup-close');
  H.ok(JSON.stringify(t.libraryOf(fs.readFileSync(await d.path(), 'utf8'))) === JSON.stringify(left) && /^rebel-archives-backup-/.test(d.suggestedFilename()), 'backup is the whole library, same name pattern');

  H.section('editing still saves');
  await page.locator('.book-card:not(.book-card-new)').first().click();
  const ed = page.locator('[contenteditable=true]').first();
  await ed.click(); await page.keyboard.type(' smoke-test-text'); await page.waitForTimeout(1500);
  await page.reload();
  H.ok(/smoke-test-text/.test((await t.readDB())), 'typed text reached storage and survives a reload');

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ') : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
