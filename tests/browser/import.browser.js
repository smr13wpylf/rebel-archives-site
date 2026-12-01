/* Import dialog: copies, selected books, recovery file, failed writes.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/import.browser.js */
const fs = require('fs');
const H = require('./helpers.js');
const { left, right } = require('../fixtures/synthetic-libraries.js');

(async () => {
  const t = await H.start(), page = t.page;
  const nLeft = left.books.length;
  await t.open(left);
  H.ok(await t.cards() === nLeft, 'seeded library shows ' + nLeft + ' books');

  H.section('cancelled import writes nothing');
  const before = await t.readDB();
  await t.choose('right.json', JSON.stringify(right));
  H.ok(await t.modalOpen(), 'dialog opens for a v1 backup');
  H.ok(await page.locator('.import-report .compare-pair').count() > 0, 'comparison report is shown first');
  H.ok(await t.readDB() === before, 'nothing written while the dialog is open');
  H.ok(await page.locator('#import-apply').isDisabled(), 'Import disabled before a recovery file');
  await page.click('#import-cancel');
  H.ok(!(await t.modalOpen()) && await t.readDB() === before, 'storage byte-identical after a cancelled import');
  H.ok(await t.cards() === nLeft, 'library unchanged in memory after cancel');

  H.section('recovery file, then import as copies');
  await t.choose('right.json', JSON.stringify(right));
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Download recovery file')]);
  H.ok(/^rebel-archives-recovery-\d{4}-\d{2}-\d{2}\.json$/.test(dl.suggestedFilename()), 'recovery file name: ' + dl.suggestedFilename());
  H.ok(JSON.stringify(JSON.parse(fs.readFileSync(await dl.path(), 'utf8'))) === JSON.stringify(JSON.parse(before)), 'recovery file equals the stored library');
  H.ok(await page.locator('#import-apply').isDisabled(), 'a download that was only requested does not enable Import');
  H.ok(/do not tell this app whether a download finished/.test(await page.locator('#import-body').innerText()), 'UI says the browser cannot confirm the download');
  await page.check('.import-confirm input');
  H.ok(await page.locator('#import-apply').isEnabled(), 'Import enables only after the person confirms');
  t.dialogs.length = 0;
  await t.applyAndWait();
  const after = await t.readBooks();
  H.ok(after.length === nLeft + right.books.length, 'all books appended (' + after.length + ')');
  H.ok(JSON.stringify(after.slice(0, nLeft)) === JSON.stringify(left.books), 'existing books untouched and in order');
  const rightIds = new Set(right.books.map(b => b.id));
  H.ok(after.slice(nLeft).every(b => !rightIds.has(b.id)), 'imported copies have fresh ids');
  H.ok(t.dialogs.some(m => /Imported \d+ books/.test(m)), 'success reported only after the write: ' + t.dialogs.join(' | '));

  H.section('selected books');
  await page.reload(); await page.waitForSelector('.book-card');
  const base = (await t.readBooks()).length;
  await t.choose('right.json', JSON.stringify(right));
  H.ok(await page.locator('.import-pick input:checked').count() === 0, 'every box starts unchecked');
  await t.mode('selected');
  H.ok(await page.locator('#import-apply').isDisabled(), 'nothing selected: Import disabled');
  await page.locator('.import-pick input').nth(0).check();
  await page.locator('.import-pick input').nth(2).check();
  await t.recover();
  await t.applyAndWait();
  const sel = await t.readBooks();
  H.ok(sel.length === base + 2 && sel[base].title === right.books[0].title && sel[base + 1].title === right.books[2].title, 'only the two ticked books were imported');

  H.section('a failed write changes nothing');
  await page.reload(); await page.waitForSelector('.book-card');
  const preFail = await t.readDB(), nCards = await t.cards();
  await t.choose('right.json', JSON.stringify(right));
  await t.recover();
  await t.breakWrites();
  t.dialogs.length = 0;
  await page.click('#import-apply');
  await page.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  const msg = await page.locator('#import-status').innerText();
  H.ok(/Nothing was changed/.test(msg) && /recovery file you saved/.test(msg), 'failure says nothing changed and names the recovery file');
  H.ok(await t.modalOpen() && !t.dialogs.some(m => /Imported/.test(m)), 'dialog stays open, no success alert');
  await t.fixWrites();
  H.ok(await t.readDB() === preFail, 'storage unchanged');
  await page.click('#import-cancel');
  H.ok(await t.cards() === nCards, 'in-memory library unchanged');
  await page.reload(); await page.waitForSelector('.book-card');
  H.ok(await t.cards() === nCards, 'still unchanged after a reload');

  H.section('recovery file cannot be produced');
  await t.choose('right.json', JSON.stringify(right));
  await page.evaluate(() => { window.__s = JSON.stringify; JSON.stringify = function (v, r, i) { if (i === 2) throw new Error('out of memory'); return window.__s.apply(this, arguments); }; });
  await page.click('text=Download recovery file');
  H.ok(/recovery file could not be created/.test(await page.locator('#import-status').innerText()), 'blocked, with an explanation');
  H.ok(await page.locator('#import-apply').isDisabled() && await page.locator('.import-confirm').count() === 0, 'Import stays blocked');
  await page.evaluate(() => { JSON.stringify = window.__s; });
  await page.click('#import-cancel');
  H.ok(await t.readDB() === preFail, 'storage unchanged');

  H.section('other formats and bad input');
  await t.choose('note.md', '# My Book\n\n## One\n\nHello world.\n\n## Two\n\nMore.\n');
  H.ok(await t.modalOpen() && await page.locator('input[name=import-mode]').count() === 0, 'Markdown: one book, no mode choice');
  await t.recover(); await t.applyAndWait();
  const md = await t.readBooks(), last = md[md.length - 1];
  H.ok(last.title === 'My Book' && last.chapters.length === 2, 'Markdown split into two chapters');
  for (const [name, body, re] of [['bad.json', '{"books": [', /damaged/], ['none.json', '{"x":1}', /no books/], ['empty.json', '   ', /is empty/]]) {
    t.dialogs.length = 0; await t.choose(name, body);
    H.ok(t.dialogs.some(m => re.test(m)) && !(await t.modalOpen()), name + ' keeps its own message');
  }

  H.section('empty library, narrow screen');
  await t.seed({ version: 1, settings: { theme: null }, books: [] }); await page.reload(); await page.waitForSelector('.book-card');
  await t.choose('right.json', JSON.stringify(right));
  H.ok(/nothing to back up/.test(await page.locator('#import-body').innerText()) && await page.locator('#import-apply').isEnabled(), 'empty library: no recovery step, Import enabled');
  await t.applyAndWait();
  H.ok((await t.readBooks()).length === right.books.length, 'imported into the empty library');
  await page.setViewportSize({ width: 390, height: 780 });
  await t.seed(left); await page.reload(); await page.waitForSelector('.book-card');
  await t.choose('right.json', JSON.stringify(right));
  const box = await page.locator('#import-modal .modal-card').boundingBox();
  H.ok(box.x >= 0 && box.x + box.width <= 390 && await page.evaluate(() => document.documentElement.scrollWidth <= 390), 'dialog fits 390 px without horizontal scroll');

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ') : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
