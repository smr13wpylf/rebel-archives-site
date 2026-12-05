/* Automatic import into a LARGE library, with the real memory safeguards (D-023).
   A synthetic ~110 MB library on the new storage (the original storage's ~127 MiB single-record ceiling is not the
   subject here), then 12 documents of about 10 MB each, 120 MB in all. With the library this big the per-batch budget
   shrinks, so the selection cannot fit in one batch: it must be split, and each batch committed by itself.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/auto-import-scale.browser.js
   Slow and memory hungry; run only under  node tests/run-all.js --scale.
   Numbers are headless Chromium on Linux: a regression signal, not a claim about an iPad. */
const fs = require('fs'), os = require('os'), path = require('path');
const H = require('./helpers.js');

const GEN_SRC = fs.readFileSync(path.join(H.REPO, 'tests', 'fixtures', 'scale-library.js'), 'utf8');
const BOOKS = 60, CHAPTERS = 6, BYTES = 305000, FILES = 12, FILE_CHARS = 10e6;
const mb = n => (n / 1e6).toFixed(1) + ' MB';
const sec = ms => (ms / 1000).toFixed(1) + ' s';

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-scale-'));
  const files = [];
  for (let i = 1; i <= FILES; i++) {
    const parts = ['# Large volume ' + i + '\n\n'];
    let n = 0;
    for (let c = 1; n < FILE_CHARS; c++) {
      let section = '## Part ' + c + '\n\n', k = 0;
      while (section.length < 600000) section += 'Volume ' + i + ' part ' + c + ' paragraph ' + (k++) + ': invented prose about nothing in particular, kept unique so no two files match.\n\n';
      parts.push(section); n += section.length;
    }
    const f = path.join(dir, 'large-' + String(i).padStart(2, '0') + '.md');
    fs.writeFileSync(f, parts.join(''));
    files.push(f);
  }
  const fileBytes = files.reduce((n, f) => n + fs.statSync(f).size, 0);
  console.log('  INFO  ' + FILES + ' files, ' + mb(fileBytes) + ' in all');

  const t = await H.start(), page = t.page;
  page.setDefaultTimeout(300000);
  const downloads = [], requests = [];
  page.on('download', d => downloads.push(d.suggestedFilename()));
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) requests.push(r.url()); });

  H.section('a large library, on the new storage');
  await page.goto(t.V2_URL); await page.waitForSelector('.book-card'); await page.evaluate(GEN_SRC);
  let t0 = Date.now();
  const seeded = await page.evaluate(a => { const lib = ScaleLibrary.make({ tag: 'L', books: a[0], chapters: a[1], bytes: a[2], seed: 11 }); const s = RebelStorageV2.create(); return s.load().then(() => s.save(lib)).then(r => { s.close(); return r; }); }, [BOOKS, CHAPTERS, BYTES]);
  console.log('  INFO  seeded ' + mb(seeded.bytes) + ' in ' + sec(Date.now() - t0));
  await page.reload(); await page.waitForSelector('.book-card');
  const before = await H.stats(page, 'rebelArchives2');
  H.ok(before.books === BOOKS && before.chapters === BOOKS * CHAPTERS && before.chars > 105e6, 'the library is ' + before.books + ' books, ' + mb(before.chars) + ' of text');
  console.log('  INFO  JS heap with the library loaded: ' + await H.heapMB(page) + ' MB');

  H.section('the real caps split the selection into several batches, automatically');
  const budget = await page.evaluate(() => { const L = RebelBatch.LIMITS, MIB = 1048576; return { cap: L.batchCap / MIB, left: Math.max(L.floor, Math.min(L.batchCap, L.ceiling - 110e6)) / MIB }; });
  console.log('  INFO  caps in force: batch cap ' + budget.cap + ' MiB; about ' + Math.round(budget.left) + ' MiB per batch with this library');
  t0 = Date.now();
  await page.setInputFiles('#import-file', files);
  await page.waitForFunction(() => /How to import/.test(document.querySelector('#import-title').textContent) && !document.querySelector('input[name=setup-mode][value=auto]').disabled);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Download recovery file')]);
  const recBytes = fs.statSync(await dl.path()).size;
  H.ok(recBytes > 105e6, 'one recovery file holds the whole library (' + mb(recBytes) + ')');
  await page.check('.import-confirm input[type=checkbox]');
  let peakHeap = 0, sawBatches = new Set();
  await page.click('#import-apply');
  for (let i = 0; i < 6000; i++) {
    const s = await page.evaluate(() => ({ done: /every file accounted for/.test(document.querySelector('#import-title').textContent) && !document.querySelector('#import-modal').hidden, st: document.querySelector('#auto-state').textContent, attention: !document.querySelector('#auto-attention').hidden && !document.querySelector('#auto-modal').hidden }));
    const m = /batch (\d+)/.exec(s.st); if (m) sawBatches.add(m[1]);
    if (s.attention) { console.log('  INFO  stopped for attention: ' + (await page.locator('#auto-attention').innerText()).slice(0, 300)); break; }
    if (s.done) break;
    if (i % 40 === 0) peakHeap = Math.max(peakHeap, await H.heapMB(page));
    await page.waitForTimeout(100);
  }
  const ms = Date.now() - t0;
  H.ok(/every file accounted for/.test(await page.locator('#import-title').innerText()), 'the whole selection ran to the end by itself in ' + sec(ms));
  console.log('  INFO  peak JS heap sampled during the run: ' + peakHeap + ' MB; batches seen on screen: ' + [...sawBatches].join(', '));

  H.section('every batch committed on its own; nothing lost');
  const j = await page.evaluate(() => new Promise((res, rej) => { const r = indexedDB.open('rebelArchivesImports'); r.onsuccess = () => { const g = r.result.transaction('sessions').objectStore('sessions').getAll(); g.onsuccess = () => { res(g.result); r.result.close(); }; }; r.onerror = () => rej(r.error); }));
  H.ok(j.length === 1 && j[0].state === 'finished' && j[0].saved === FILES, 'journal: finished, ' + (j[0] && j[0].saved) + ' of ' + FILES + ' saved');
  H.ok(j[0].batches.length >= 2 && j[0].batches.every(b => b.committedAt && !b.aborted), 'it needed ' + j[0].batches.length + ' batches (' + j[0].batches.map(b => b.items.length).join(' + ') + ' books), each with intent and commit mark');
  H.ok(downloads.length === 1, 'one recovery download for the whole session (' + downloads.length + ')');
  const after = await H.stats(page, 'rebelArchives2');
  H.ok(after.books === BOOKS + FILES && after.chapters > before.chapters + FILES * 8, 'stored: ' + after.books + ' books, ' + after.chapters + ' chapters');
  H.ok(after.chars >= before.chars + fileBytes * 0.95 && after.chars <= before.chars + fileBytes * 1.10, 'the text of all ' + FILES + ' files arrived (' + mb(after.chars - before.chars) + ' of ' + mb(fileBytes) + ')');
  H.ok(/12 files selected, 12 accounted for/.test(await page.locator('#import-body').innerText()), 'the closing report accounts for all 12');
  await page.click('#import-cancel');

  H.section('after a reload');
  t0 = Date.now(); await page.reload(); await page.waitForSelector('.book-card');
  H.ok(await t.cards() === BOOKS + FILES, 'all ' + (BOOKS + FILES) + ' books load (' + sec(Date.now() - t0) + ')');
  const again = await H.stats(page, 'rebelArchives2');
  H.ok(again.chars === after.chars && again.chapters === after.chapters, 'the stored library is identical after the reload');
  H.ok(requests.length === 0, 'no network request');
  H.ok(t.errors.filter(e => !/Failed to load resource/.test(e)).length === 0, 'no application errors' + (t.errors.length ? ': ' + t.errors.slice(0, 3).join(' | ') : ''));
  fs.rmSync(dir, { recursive: true, force: true });
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
