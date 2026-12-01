/* The original single-record storage is unchanged by the storage seam (S0):
   same database, same record, no second database, same fallback.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/storage-legacy.browser.js */
const fs = require('fs');
const H = require('./helpers.js');
const { left } = require('../fixtures/merge-libraries.js');

(async () => {
  const t = await H.start(), page = t.page;
  await t.open(left);
  const dbs = () => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort());

  H.section('the original database is all that exists');
  H.ok(JSON.stringify(await dbs()) === JSON.stringify(['rebelArchives']), 'only rebelArchives: no second database is created by default');
  H.ok(await page.evaluate(() => localStorage.getItem('rebelArchives.storage')) === null, 'and no storage flag is set');

  H.section('edits still rewrite the single record');
  await page.locator('.book-card', { hasText: 'Untouched Volume' }).click();
  await page.locator('#chapter-list > *').first().click();
  await page.locator('#editor p').first().click(); await page.keyboard.press('End'); await page.keyboard.type(' edited');
  await page.waitForTimeout(1500);
  const stored = JSON.parse(await t.readDB());
  H.ok(stored.books.length === 3 && stored.books[2].chapters[0].content.includes(' edited'), 'the edit is in the one stored library record');
  await page.click('#btn-back');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#btn-backup')]);
  const backup = fs.readFileSync(await d.path(), 'utf8');
  H.ok(backup === JSON.stringify(JSON.parse(await t.readDB()), null, 2), 'Backup all is byte-for-byte the stored library');
  H.ok(JSON.stringify(await dbs()) === JSON.stringify(['rebelArchives']), 'still only the original database');

  H.section('with no IndexedDB, localStorage still works');
  const ls = await t.browser.newContext();
  const p2 = await ls.newPage();
  await p2.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); });
  await p2.goto(H.APP_URL);
  await p2.evaluate(lib => localStorage.setItem('rebelArchives.studio.v1', JSON.stringify(lib)), left);
  await p2.reload(); await p2.waitForSelector('.book-card');
  H.ok(await p2.locator('.book-card:not(.book-card-new)').count() === 3, 'the library loads from localStorage');
  await p2.locator('.book-card', { hasText: 'Untouched Volume' }).click();
  await p2.locator('#chapter-list > *').first().click();
  await p2.locator('#editor p').first().click(); await p2.keyboard.press('End'); await p2.keyboard.type(' ls-edit');
  await p2.waitForTimeout(1500);
  H.ok((await p2.evaluate(() => localStorage.getItem('rebelArchives.studio.v1'))).includes(' ls-edit'), 'and edits are saved there');
  await ls.close();

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ').slice(0, 200) : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
