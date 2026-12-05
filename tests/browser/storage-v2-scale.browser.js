/* The 156 MB consolidation on the new storage, with measurements.
   91 MB on this device + 65 MB file; synthetic and deterministic.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/storage-v2-scale.browser.js
   Slow (minutes) and memory hungry. Numbers are headless Chromium on Linux: a
   regression signal and a comparison between the two storages, not a device claim. */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const S = require('../fixtures/scale-library.js');
const scenario = require('../fixtures/scale-scenario.js');

const BYTES = 253000, NEW_BOOKS = 68;
const mb = n => (n / 1e6).toFixed(1) + ' MB';
const sec = ms => (ms / 1000).toFixed(1) + ' s';
const GEN_SRC = fs.readFileSync(path.join(H.REPO, 'tests', 'fixtures', 'scale-library.js'), 'utf8');   // evaluated, not injected: the page policy refuses inline scripts

const buildFile = () => scenario.build(NEW_BOOKS);

const usage = page => page.evaluate(async () => { try { const e = await navigator.storage.estimate(); return { usage: e.usage, quota: e.quota }; } catch (x) { return null; } });
const instrument = page => page.evaluate(() => {
  window.__tx = [];
  const orig = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (stores, mode) {
    const tx = orig.apply(this, arguments);
    if (mode === 'readwrite') { const t0 = performance.now(); tx.addEventListener('complete', () => window.__tx.push({ stores: [].concat(stores).join('+'), ms: Math.round(performance.now() - t0) })); }
    return tx;
  };
});

async function typeAndMeasure(t, label) {
  const page = t.page;
  // a book the file does not contain, so the later merge is unaffected by this edit
  await page.locator('.book-card', { hasText: 'Volume 40' }).click(); await page.waitForSelector('#editor');
  await page.locator('#chapter-list > *').nth(2).click();
  await instrument(page); await t.recordPuts();
  await page.locator('#editor p, #editor').first().click(); await page.keyboard.press('End');
  const t0 = Date.now();
  await page.keyboard.type(' timing');
  await page.waitForFunction(() => /^Saved/.test(document.querySelector('#save-status').textContent));
  await page.waitForTimeout(400);
  const txs = await page.evaluate(() => window.__tx), puts = await t.takePuts();
  const biggest = puts.reduce((m, p) => Math.max(m, p.size), 0);
  console.log(`        ${label}: transaction ${txs.map(x => x.ms + ' ms (' + x.stores + ')').join(', ')}; ${puts.length} record(s) written, largest ${mb(biggest)}`);
  return { txMs: txs.reduce((n, x) => n + x.ms, 0), puts: puts.length, biggest };
}

(async () => {
  const { left, right } = buildFile();
  const file = path.join(require('os').tmpdir(), 'ws-scale-file-' + process.pid + '.json');
  fs.writeFileSync(file, JSON.stringify(right));
  console.log('file ' + mb(fs.statSync(file).size) + ' + this device ' + mb(S.sizeOf(left)) + ' = ' + mb(fs.statSync(file).size + S.sizeOf(left)) + ' combined');
  const expectBooks = 60 + NEW_BOOKS, expectChapters = 360 + 6 + 6 + 15 + 3 * NEW_BOOKS;
  const results = {};

  /* ---------------- legacy, for comparison ---------------- */
  H.section('the original storage at 91 MB (comparison)');
  {
    const t = await H.start(), page = t.page; page.setDefaultTimeout(300000);
    await page.goto(H.APP_URL); await page.evaluate(GEN_SRC);
    let t0 = Date.now();
    await page.evaluate(b => new Promise((res, rej) => {
      const lib = ScaleLibrary.make({ tag: 'L', books: 60, chapters: 6, bytes: b, seed: 11 });
      const r = indexedDB.open('rebelArchives', 1); r.onupgradeneeded = () => r.result.createObjectStore('state');
      r.onsuccess = () => { const tx = r.result.transaction('state', 'readwrite'); tx.objectStore('state').put(lib, 'db'); tx.oncomplete = () => { r.result.close(); res(); }; tx.onabort = () => rej(tx.error); };
    }), BYTES);
    console.log('        seeded in ' + sec(Date.now() - t0));
    t0 = Date.now(); await page.reload(); await page.waitForSelector('.book-card');
    results.legacyLoad = Date.now() - t0;
    results.legacyHeap = await H.heapMB(page);
    console.log('        app loaded it in ' + sec(results.legacyLoad) + ', JS heap ' + results.legacyHeap + ' MB');
    results.legacyUsage = await usage(page);
    results.legacyEdit = await typeAndMeasure(t, 'one edit, original storage');
    await t.close();
  }

  /* ---------------- the new storage ---------------- */
  H.section('the new storage at 91 MB');
  const t = await H.start(); let page = t.page; page.setDefaultTimeout(300000);
  await page.goto(t.V2_URL); await page.waitForSelector('.book-card'); await page.evaluate(GEN_SRC);
  const u0 = await usage(page);
  let t0 = Date.now();
  const seeded = await page.evaluate(b => { const lib = ScaleLibrary.make({ tag: 'L', books: 60, chapters: 6, bytes: b, seed: 11 }); const s = RebelStorageV2.create(); return s.load().then(() => s.save(lib)).then(r => { s.close(); return r; }); }, BYTES);
  console.log(`        first save: ${seeded.puts} records, ${mb(seeded.bytes)}, ${sec(Date.now() - t0)} in one transaction`);
  H.ok(seeded.puts === 1 + 60 + 360, 'every record was written: ' + seeded.puts);
  const u1 = await usage(page);
  t0 = Date.now(); await page.reload(); await page.waitForSelector('.book-card');
  results.v2Load = Date.now() - t0; results.v2Heap = await H.heapMB(page); results.v2Usage = await usage(page);
  console.log('        app loaded it in ' + sec(results.v2Load) + ', JS heap ' + results.v2Heap + ' MB');
  H.ok(await t.cards() === 60, 'all 60 books load');
  results.v2Edit = await typeAndMeasure(t, 'one edit, new storage');
  H.ok(results.v2Edit.puts <= 3 && results.v2Edit.biggest < 500000, 'one edit wrote ' + results.v2Edit.puts + ' small records, not the library');
  H.ok(results.v2Edit.txMs < 100, 'and its transaction took ' + results.v2Edit.txMs + ' ms (original storage: ' + results.legacyEdit.txMs + ' ms)');
  await page.click('#btn-back');

  H.section('the 156 MB consolidation on the new storage');
  await page.setInputFiles('#import-file', file);
  await page.waitForSelector('#import-modal:not([hidden])');
  await t.mode('merge');
  while (await page.locator('.merge-undecided').count()) await page.locator('.merge-undecided .merge-select').first().selectOption({ index: 1 });
  H.ok(!/refuse to store more than about/.test(await page.locator('#import-body').innerText()), 'no size warning: the new storage has no single-record ceiling (the original storage shows one at this size)');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Download recovery file')]);
  H.ok(fs.statSync(await dl.path()).size > 90e6, 'recovery file holds the whole current library');
  await page.check('.import-confirm input[type=checkbox]');
  const heapBefore = await H.heapMB(page);
  await instrument(page); await t.recordPuts();
  t0 = Date.now();
  await page.click('#import-apply');
  await page.waitForFunction(() => document.querySelector('#import-modal').hidden || /could not be saved/.test(document.querySelector('#import-status').textContent));
  results.mergeMs = Date.now() - t0;
  const saved = !(await t.modalOpen());
  H.ok(saved, 'the merge SAVED (the original storage refuses this size) in ' + sec(results.mergeMs));
  const txs = await page.evaluate(() => window.__tx), puts = await t.takePuts();
  console.log(`        ${puts.length} records written in ${txs.map(x => x.ms + ' ms').join(', ')}; JS heap ${heapBefore} MB before, ${await H.heapMB(page)} MB after`);
  results.mergeHeap = await H.heapMB(page); results.mergeUsage = await usage(page);
  const stored = await H.stats(page, 'rebelArchives2');
  H.ok(stored.books === expectBooks && stored.chapters === expectChapters, `stored as planned: ${stored.books} books, ${stored.chapters} chapters, ${mb(stored.chars)} of text`);
  H.ok(stored.chars > 145e6, 'about 150 MB of chapter text in one library');

  H.section('what comes back after a reload, and a repeat merge');
  t0 = Date.now(); await page.reload(); await page.waitForSelector('.book-card');
  console.log('        app loaded the 150 MB library in ' + sec(Date.now() - t0) + ', JS heap ' + await H.heapMB(page) + ' MB');
  H.ok(await t.cards() === expectBooks, 'all ' + expectBooks + ' books are there');
  await page.setInputFiles('#import-file', file); await page.waitForSelector('#import-modal:not([hidden])'); await t.mode('merge');
  H.ok(/already here/.test(await page.locator('#import-body').innerText()) && await page.locator('#import-apply').isDisabled(), 'merging the same file again: nothing to do');
  await page.click('#import-cancel');

  H.section('a full backup of it, checked against the sources');
  t0 = Date.now();
  // 150 MB is more than the default part size, so Backup all offers a set of parts (D-024) and waits for Start.
  const got = []; page.on('download', d => got.push(d));
  await page.click('#btn-backup');
  await page.waitForSelector('#backup-go:not([hidden])');
  await page.click('#backup-go');
  await page.waitForFunction(() => /done|failed/.test(document.querySelector('#backup-title').textContent), null, { timeout: 600000 });
  await page.click('#backup-close');
  const parts = []; for (const d of got) parts.push(await d.path());
  const backup = { books: [] };
  parts.forEach(f => { const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.books.forEach(b => backup.books.push(b)); });   // each part is under the string limit
  const backupPath = parts[0], backupBytes = parts.reduce((n, f) => n + fs.statSync(f).size, 0);
  console.log('        Backup all: ' + parts.length + ' files, ' + mb(backupBytes) + ' in ' + sec(Date.now() - t0));
  const want = new Map();
  [left, S.make({ tag: 'R', books: NEW_BOOKS, chapters: 3, bytes: BYTES, seed: 12, titlePrefix: 'Elsewhere' })].forEach(lib => lib.books.forEach(b => b.chapters.forEach(c => want.set(b.id + '/' + c.id, c.content))));
  let compared = 0, wrong = 0;
  backup.books.forEach(b => b.chapters.forEach(c => { const w = want.get(b.id + '/' + c.id); if (w !== undefined) { compared++; if (w !== c.content) wrong++; } }));
  // the one chapter edited above (Volume 40) legitimately differs from its generated source
  H.ok(backup.books.length === expectBooks && compared === 360 + 3 * NEW_BOOKS && wrong === 1, `${compared} chapters compared character by character with their sources: ${wrong} difference (the one chapter edited during the timing step)`);
  const ids = backup.books.map(b => b.id); H.ok(new Set(ids).size === ids.length, 'book ids are unique');
  results.backupBytes = backupBytes;
  H.ok(t.errors.filter(e => !/Failed to load resource/.test(e)).length === 0, 'no application errors');
  const storageEnd = await usage(page);
  await t.close();

  /* ---------------- killed mid-save ---------------- */
  H.section('a tab killed in the middle of the 156 MB save');
  const outcomes = [];
  for (const delay of [15, 60, 120, 1500]) {
    const k = await H.start(); const kp = k.page; kp.setDefaultTimeout(300000);
    await kp.goto(k.V2_URL); await kp.waitForSelector('.book-card'); await kp.evaluate(GEN_SRC);
    await kp.evaluate(b => { const lib = ScaleLibrary.make({ tag: 'L', books: 60, chapters: 6, bytes: b, seed: 11 }); const s = RebelStorageV2.create(); return s.load().then(() => s.save(lib)).then(() => s.close()); }, BYTES);
    await kp.reload(); await kp.waitForSelector('.book-card');
    await kp.setInputFiles('#import-file', file); await kp.waitForSelector('#import-modal:not([hidden])'); await k.mode('merge');
    while (await kp.locator('.merge-undecided').count()) await kp.locator('.merge-undecided .merge-select').first().selectOption({ index: 1 });
    await Promise.all([kp.waitForEvent('download'), kp.click('text=Download recovery file')]); await kp.check('.import-confirm input[type=checkbox]');
    await kp.evaluate(() => document.querySelector('#import-apply').click());
    await kp.waitForTimeout(delay);
    const ctx = kp.context(); await kp.close({ runBeforeUnload: false });
    const np = await ctx.newPage(); np.setDefaultTimeout(300000); k.page = np;
    await np.goto(k.V2_URL); await np.waitForSelector('.book-card');
    const st = await H.stats(np, 'rebelArchives2');
    const ok = (st.books === 60 && st.chapters === 360) || (st.books === expectBooks && st.chapters === expectChapters);
    outcomes.push(st.books === 60 ? 'not saved' : 'fully saved');
    H.ok(ok, `killed ${delay} ms in: the library is ${st.books === 60 ? 'exactly as before (60 books, 360 chapters)' : 'the complete merge (' + st.books + ' books, ' + st.chapters + ' chapters)'}, never part of each`);
    H.ok(await k.cards() === st.books, 'and the app opens it normally');
    await k.close();
  }

  console.log('\n---- measurements (headless Chromium, Linux; not a device result) ----');
  const fmt = n => n == null ? 'n/a' : mb(n);
  console.log(`load 91 MB library:       original ${sec(results.legacyLoad)}  |  new ${sec(results.v2Load)}`);
  console.log(`JS heap after load:       original ${results.legacyHeap} MB  |  new ${results.v2Heap} MB`);
  console.log(`one edit, transaction:    original ${results.legacyEdit.txMs} ms (${results.legacyEdit.puts} record, ${fmt(results.legacyEdit.biggest)})  |  new ${results.v2Edit.txMs} ms (${results.v2Edit.puts} records, largest ${fmt(results.v2Edit.biggest)})`);
  console.log(`156 MB merge:             original REFUSED (see scale.browser.js)  |  new saved in ${sec(results.mergeMs)}, heap ${results.mergeHeap} MB`);
  console.log(`storage usage (estimate): empty ${u0 ? fmt(u0.usage) : 'n/a'} → 91 MB library ${results.v2Usage ? fmt(results.v2Usage.usage) : 'n/a'} → 150 MB library ${results.mergeUsage ? fmt(results.mergeUsage.usage) : 'n/a'}${storageEnd ? ' (quota ' + fmt(storageEnd.quota) + ')' : ''}`);
  console.log(`kill mid-save outcomes:   ${outcomes.join(', ')}`);
  fs.unlinkSync(file);
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
