/* Merge mode: decisions, chapter selection, side-by-side preview, merged order,
   recovery gate, atomic write, repeated merges.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/merge.browser.js */
const H = require('./helpers.js');
const { left, right } = require('../fixtures/merge-libraries.js');

(async () => {
  const t = await H.start(), page = t.page;
  await t.open(left);
  const before = await t.readDB();
  const card = title => page.locator('.merge-card', { hasText: title }).first();

  H.section('title-only match waits for a decision');
  await t.choose('file.json', JSON.stringify(right));
  H.ok(await page.locator('input[name=import-mode][value=merge]').count() === 1, 'Merge is offered for a library file');
  await t.mode('merge');
  const serial = card('Serial Volume');
  H.ok(await serial.locator('.merge-select').first().inputValue() === '', 'the title-only book has no choice made for it');
  H.ok(/Same title only/.test(await serial.innerText()), 'it explains why it is not merged automatically');
  await t.recover();
  H.ok(await page.locator('#import-apply').isDisabled(), 'Apply is blocked while a decision is outstanding');
  H.ok(/nothing is merged until you do/i.test(await page.locator('#import-body').innerText()), 'the summary says so');

  H.section('combining complementary books, chapter selection and order');
  await serial.locator('.merge-select').first().selectOption('merge:0');
  H.ok(await page.locator('#import-apply').isEnabled(), 'Apply enables once decided');
  const order = () => serial.locator('.merge-order-list li').allInnerTexts().then(a => a.map(x => x.replace(/\s+(here|new from file|other version|file’s version)$/, '')));
  H.ok(JSON.stringify(await order()) === JSON.stringify(['One', 'Two', 'Three', 'Four', 'Five', 'Six']), 'merged chapter order previews as One..Six');
  await serial.locator('input[type=checkbox]', { hasText: '' }).nth(1).uncheck();   // Five
  H.ok(JSON.stringify(await order()) === JSON.stringify(['One', 'Two', 'Three', 'Four', 'Six']), 'unticking a chapter removes it from the preview');
  await serial.locator('input[type=checkbox]').nth(1).check();

  H.section('conflicting versions: side by side, and markup stays inert');
  const div = card('Divergent Volume');
  H.ok(await div.locator('.merge-row select').inputValue() === 'both', 'a differing chapter defaults to keeping both');
  H.ok(await page.locator('.merge-text').count() === 0, 'no text is shown until asked');
  await div.locator('button', { hasText: 'Compare text' }).click();
  const panes = await page.locator('.merge-text').allInnerTexts();
  H.ok(panes.length === 2 && /version on this device/.test(panes[0]) && /version from the file/.test(panes[1]), 'both versions side by side');
  H.ok(await page.evaluate(() => window.__pwned === undefined), 'hostile markup in the chapter did not run');
  H.ok(await page.locator('#import-body img[src="x"], #import-body script').count() === 0, 'and was never inserted into the page');
  H.ok(/Chapter One \(version from file\)/.test(await div.locator('.merge-order-list').innerText()), 'the other version is previewed in order, labelled');

  H.section('cancel leaves storage untouched');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === before, 'storage byte-identical after a cancelled merge');

  H.section('a failed merge changes nothing');
  await t.choose('file.json', JSON.stringify(right)); await t.mode('merge');
  await card('Serial Volume').locator('.merge-select').first().selectOption('merge:0');
  await t.recover(); await t.breakWrites();
  await page.click('#import-apply');
  await page.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  await t.fixWrites();
  H.ok(await t.readDB() === before && await t.cards() === left.books.length, 'storage and the library on screen unchanged after a failed write');
  await page.click('#import-cancel');

  H.section('apply');
  await t.choose('file.json', JSON.stringify(right)); await t.mode('merge');
  await card('Serial Volume').locator('.merge-select').first().selectOption('merge:0');
  const recovery = await t.recover();
  H.ok(JSON.stringify(recovery) === JSON.stringify(JSON.parse(before)), 'recovery file is the pre-merge library');
  t.dialogs.length = 0;
  await t.applyAndWait();
  const merged = await t.readBooks(), by = id => merged.find(b => b.id === id);
  H.ok(by('bk-serial').chapters.map(c => c.title).join() === 'One,Two,Three,Four,Five,Six', 'complementary books combined in order');
  H.ok(by('bk-serial').chapters.slice(0, 3).every((c, i) => JSON.stringify(c) === JSON.stringify(left.books[0].chapters[i])), 'existing chapters byte-identical');
  H.ok(!merged.some(b => b.id === 'bk-serial-r'), 'the file’s copy of the title-only book was not added separately');
  const d = by('bk-div').chapters;
  H.ok(d.length === 4 && d[0].content === left.books[1].chapters[0].content, 'the version here is preserved');
  H.ok(d[1].title === 'Chapter One (version from file)' && d[1].content === right.books[1].chapters[0].content, 'the file’s version is kept beside it, exactly');
  H.ok(d[3].title === 'Chapter Three', 'the file-only chapter was added at the end');
  H.ok(JSON.stringify(by('bk-keep')) === JSON.stringify(left.books[2]), 'an identical book is untouched');
  H.ok(by('bk-new') && merged.length === 4, 'the new book was added');
  H.ok(t.dialogs.some(m => /^Merged:/.test(m)), 'success reported: ' + t.dialogs.join(' | '));
  await page.reload(); await page.waitForSelector('.book-card');
  H.ok(await t.readDB() === JSON.stringify(JSON.parse(await t.readDB())) && (await t.readBooks()).length === 4 && await t.cards() === 4, 'the result survives a reload');

  H.section('repeating the same merge changes nothing');
  const afterOnce = await t.readDB();
  await t.choose('file.json', JSON.stringify(right)); await t.mode('merge');
  H.ok(/already here/.test(await page.locator('#import-body').innerText()), 'the dialog says everything is already here');
  H.ok(await page.locator('#import-apply').isDisabled(), 'Apply is disabled: there is nothing to apply');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === afterOnce, 'storage byte-identical');

  H.section('overwriting needs a clear warning');
  await t.seed(left); await page.reload(); await page.waitForSelector('.book-card');
  await t.choose('file.json', JSON.stringify(right)); await t.mode('merge');
  await card('Divergent Volume').locator('.merge-row select').selectOption('file');
  H.ok(/overwritten with the file’s version/.test(await page.locator('#import-body').innerText()), 'using the file’s version warns that the old text only survives in the recovery file');
  await page.click('#import-cancel');

  H.section('narrow screen');
  await page.setViewportSize({ width: 390, height: 780 });
  await t.choose('file.json', JSON.stringify(right)); await t.mode('merge');
  await card('Divergent Volume').locator('button', { hasText: 'Compare text' }).click();
  const narrow = await page.locator('#import-modal .modal-card').boundingBox();
  H.ok(narrow.x >= 0 && narrow.x + narrow.width <= 390 && await page.evaluate(() => document.documentElement.scrollWidth <= 390), 'merge dialog fits 390 px with the side-by-side open');
  const grid = await page.locator('.merge-sidebyside').evaluate(e => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  H.ok(grid === 1, 'the two versions stack instead of squeezing side by side');
  await page.click('#import-cancel');

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ') : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
