/* Merge at the owner's scale, through the real UI. Synthetic and deterministic.
     A  ~91 MB library + a ~30 MB file: the result (~115 MB) fits, and must save.
     B  ~91 MB library + a ~65 MB file = ~156 MB combined: the result (~150 MB)
        exceeds the ~127 MiB that THIS Chromium build (Playwright's, Linux) allows for one IndexedDB value (D-014: other browsers saved more). It must
        either save, or warn beforehand, fail safely with the real reason, and
        leave everything unchanged. It must never hang. If storage is ever split
        per book, B should flip to "saved" and this test keeps passing.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/scale.browser.js
   Slow (minutes) and memory hungry, so it is not part of the quick set.
   Figures are headless Chromium on Linux: a regression signal, not an iPad result. */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const S = require('../fixtures/scale-library.js');

const BYTES = 253000;
const NEW_BOOKS = 68;          // brand-new books in the file (3 chapters each)
const mb = n => (n / 1e6).toFixed(1) + ' MB';
const sec = ms => (ms / 1000).toFixed(1) + ' s';


async function scenario(name, newBooks) {
  const t = await H.start(), page = t.page;
  page.setDefaultTimeout(300000);
  const clock = () => { const s = Date.now(); return () => Date.now() - s; };
  H.section(name);

  await page.goto(H.APP_URL);
  await page.evaluate(fs.readFileSync(path.join(H.REPO, 'tests', 'fixtures', 'scale-library.js'), 'utf8'));   // not addScriptTag: that is an inline script, which the CSP refuses
  let lap = clock();
  await page.evaluate(b => { window.__left = ScaleLibrary.make({ tag: 'L', books: 60, chapters: 6, bytes: b, seed: 11 }); }, BYTES);
  await t.seed(await page.evaluate(() => window.__left));
  await page.evaluate(() => { delete window.__left; });
  console.log('        91 MB library built and stored in ' + sec(lap()));
  const base = await H.stats(page);

  const left = S.make({ tag: 'L', books: 60, chapters: 6, bytes: BYTES, seed: 11 });
  const right = { version: 1, settings: {}, books: [] };
  for (let i = 0; i < 6; i++) {            // same ids: 4 identical chapters, 1 conflict, 1 new
    const lb = left.books[i];
    right.books.push(Object.assign({}, lb, { chapters: lb.chapters.slice(0, 4).concat([
      { id: lb.chapters[4].id, title: lb.chapters[4].title, content: S.chapterContent('R-conflict', i, 4, left.pad, BYTES) },
      { id: 'extra' + i, title: 'Extra', content: S.chapterContent('R-extra', i, 9, left.pad, BYTES) }]) }));
  }
  for (let i = 20; i < 25; i++) right.books.push(Object.assign({}, S.make({ tag: 'C' + i, books: 1, chapters: 3, bytes: BYTES, seed: 20 + i }).books[0], { title: left.books[i].title }));
  S.make({ tag: 'R', books: newBooks, chapters: 3, bytes: BYTES, seed: 12, titlePrefix: 'Elsewhere' }).books.forEach(b => right.books.push(b));
  const file = path.join(t.dir, 'file.json');
  fs.writeFileSync(file, JSON.stringify(right));
  const fileSize = fs.statSync(file).size;
  console.log('        file ' + mb(fileSize) + '; combined with this device about ' + mb(base.chars + fileSize));

  lap = clock();
  await page.reload(); await page.waitForSelector('.book-card');
  console.log('        app loaded the library in ' + sec(lap()) + ', JS heap ' + await H.heapMB(page) + ' MB');
  lap = clock();
  await page.setInputFiles('#import-file', file);
  await page.waitForSelector('#import-modal:not([hidden])');
  console.log('        file read, sanitised and analysed in ' + sec(lap()) + ', JS heap ' + await H.heapMB(page) + ' MB');
  await t.mode('merge');
  H.ok(await page.locator('.merge-undecided').count() === 5, '5 title-only books wait for a decision');
  while (await page.locator('.merge-undecided').count()) await page.locator('.merge-undecided .merge-select').first().selectOption({ index: 1 });
  const expectBooks = 60 + newBooks, expectChapters = base.chapters + 6 + 6 + 15 + 3 * newBooks;
  const warned = /refuse to store more than about/.test(await page.locator('#import-body').innerText());
  console.log('        size warning shown before the write: ' + warned);

  lap = clock();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Download recovery file')]);
  H.ok(fs.statSync(await dl.path()).size > 90e6, 'recovery file holds the whole current library');
  console.log('        recovery file built, verified, handed over in ' + sec(lap()) + ', JS heap ' + await H.heapMB(page) + ' MB');
  await page.check('.import-confirm input[type=checkbox]');

  H.section(name + ' — injected failure');
  await t.breakWrites();
  await page.click('#import-apply');
  await page.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  await t.fixWrites();
  H.ok(JSON.stringify(await H.stats(page)) === JSON.stringify(base), 'a failed write leaves storage unchanged');

  H.section(name + ' — the real write');
  lap = clock();
  await page.click('#import-apply');
  // Success closes the dialog; failure keeps it open with a reason. Wait for either.
  await page.waitForFunction(() => document.querySelector('#import-modal').hidden || /could not be saved/.test(document.querySelector('#import-status').textContent));
  const saved = await t.modalOpen() === false;
  console.log('        outcome: ' + (saved ? 'SAVED' : 'REFUSED') + ' after ' + sec(lap()));
  const after = await H.stats(page);
  if (saved) {
    H.ok(after.books === expectBooks && after.chapters === expectChapters, 'merged as planned: ' + after.books + ' books, ' + after.chapters + ' chapters, ' + mb(after.chars) + ' of text');
    await page.reload(); await page.waitForSelector('.book-card');
    H.ok(JSON.stringify(await H.stats(page)) === JSON.stringify(after) && await t.cards() === expectBooks, 'it survives a reload');
    await page.setInputFiles('#import-file', file);
    await page.waitForSelector('#import-modal:not([hidden])');
    await t.mode('merge');
    H.ok(/already here/.test(await page.locator('#import-body').innerText()) && await page.locator('#import-apply').isDisabled(), 'merging the same file again: nothing to do, Apply disabled');
    await page.click('#import-cancel');
    H.ok(JSON.stringify(await H.stats(page)) === JSON.stringify(after), 'storage unchanged by the repeat');
  } else {
    const msg = await page.locator('#import-status').innerText();
    H.ok(/larger than this browser can store/.test(msg) && /Nothing was changed/.test(msg), 'refused with the real reason: ' + msg.slice(0, 110) + '…');
    H.ok(warned, 'and the person was warned before the recovery step');
    H.ok(JSON.stringify(after) === JSON.stringify(base), 'storage unchanged');
    H.ok(await t.cards() === 60, 'the library on screen is unchanged');
    await page.click('#import-cancel');
    await page.reload(); await page.waitForSelector('.book-card');
    H.ok(JSON.stringify(await H.stats(page)) === JSON.stringify(base), 'and unchanged after a reload');
  }
  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ').slice(0, 300) : ''));
  await t.close();
  return saved ? 'saved' : 'refused';
}

(async () => {
  const a = await scenario('A: ~91 MB + ~30 MB', 22);
  H.ok(a === 'saved', 'scenario A (~115 MB result) saved');
  const b = await scenario('B: ~91 MB + ~65 MB = ~156 MB combined', 68);
  console.log('\nScenario B outcome in this browser: ' + b.toUpperCase());
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
