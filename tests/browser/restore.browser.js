/* Restore: replaces the library, but only after validation, a recovery file the
   person confirms, and a typed confirmation; and only all-or-nothing.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/restore.browser.js */
const H = require('./helpers.js');
const { left, right } = require('../fixtures/merge-libraries.js');

(async () => {
  const t = await H.start(), page = t.page;
  await t.open(left);
  const before = await t.readDB();
  const strip = b => ({ id: b.id, title: b.title, chapters: b.chapters.map(c => ({ id: c.id, title: c.title, content: c.content })) });

  H.section('invalid files are rejected before anything is touched');
  await t.choose('bad.json', JSON.stringify({ books: [{ title: 'x', chapters: [{ id: 'c', content: 12 }] }] }));
  await t.mode('restore');
  H.ok(/cannot be restored/.test(await page.locator('#import-body').innerText()) && /content is not text/.test(await page.locator('#import-body').innerText()), 'the problem is listed');
  H.ok(await page.locator('#import-apply').isDisabled(), 'Replace is disabled');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === before, 'storage untouched');
  await t.choose('array.json', JSON.stringify(right.books));
  H.ok(await page.locator('input[name=import-mode][value=restore]').count() === 0, 'a bare array of books is not offered for restore');
  await page.click('#import-cancel');

  H.section('every gate must be passed');
  await t.choose('full.json', JSON.stringify(right));
  await t.mode('restore');
  H.ok(/will remove all 3 books/.test(await page.locator('#import-body').innerText()), 'it states what will be removed');
  H.ok(await page.locator('#import-apply').isDisabled(), 'blocked: no recovery file yet');
  const recovery = await t.recover();
  H.ok(await page.locator('#import-apply').isDisabled(), 'blocked: recovery confirmed but nothing typed');
  await page.fill('.import-typed', 'replac');
  H.ok(await page.locator('#import-apply').isDisabled(), 'blocked: the wrong word');
  await page.fill('.import-typed', 'REPLACE');
  H.ok(await page.locator('#import-apply').isEnabled(), 'enabled once all three are done');

  H.section('a failed restore changes nothing');
  await t.breakWrites();
  await page.click('#import-apply');
  await page.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  await t.fixWrites();
  H.ok(await t.readDB() === before && await t.cards() === left.books.length, 'storage and the library on screen are unchanged');

  H.section('restore');
  t.dialogs.length = 0;
  await t.applyAndWait();
  const stored = JSON.parse(await t.readDB());
  H.ok(JSON.stringify(stored.books.map(strip)) === JSON.stringify(right.books.map(strip)), 'books, chapter order, ids and text equal the file’s');
  H.ok(stored.books.every((b, i) => b.createdAt === right.books[i].createdAt && b.goalWords === right.books[i].goalWords), 'book fields kept');
  H.ok(stored.settings.theme === 'dark', 'device settings (theme) stay as they were');
  H.ok(JSON.stringify(recovery) === before, 'the recovery file holds the library that was replaced');
  H.ok(t.dialogs.some(m => /^Restored 4 books/.test(m)), 'success reported: ' + t.dialogs.join(' | '));
  await page.reload(); await page.waitForSelector('.book-card');
  H.ok(await t.cards() === 4 && JSON.stringify((await t.readBooks()).map(strip)) === JSON.stringify(right.books.map(strip)), 'it survives a reload');

  H.section('restoring the same file again gives the same library');
  const once = await t.readDB();
  await t.choose('full.json', JSON.stringify(right)); await t.mode('restore');
  await t.recover(); await page.fill('.import-typed', 'replace'); await t.applyAndWait();
  H.ok(await t.readDB() === once, 'byte-identical');

  H.section('colliding ids inside the file are renumbered and reported');
  const dup = { version: 1, books: [right.books[0], Object.assign({}, right.books[2], { id: right.books[0].id })] };
  await t.choose('dup.json', JSON.stringify(dup)); await t.mode('restore');
  H.ok(/collided with each other and were renumbered/.test(await page.locator('#import-body').innerText()), 'the dialog reports it');
  await t.recover(); await page.fill('.import-typed', 'replace'); await t.applyAndWait();
  const ids = (await t.readBooks()).map(b => b.id);
  H.ok(ids.length === 2 && new Set(ids).size === 2 && ids[0] === right.books[0].id, 'two books with unique ids; the first keeps its own');

  H.section('restore into an empty library needs no recovery or typing');
  await t.seed({ version: 1, settings: { theme: null }, books: [] }); await page.reload(); await page.waitForSelector('.book-card');
  await t.choose('full.json', JSON.stringify(right)); await t.mode('restore');
  H.ok(await page.locator('.import-typed').count() === 0 && await page.locator('#import-apply').isEnabled(), 'enabled directly');
  await t.applyAndWait();
  H.ok((await t.readBooks()).length === 4, 'restored');

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ') : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
