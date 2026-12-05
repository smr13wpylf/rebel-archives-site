/* A library larger than the JavaScript string limit, backed up and restored through the real app (D-024).
   Default about 640 MB (the one that failed on the real device was about 600 MB of text); set BACKUP_SCALE_MB=1000 for
   about 1 GB. Slow (minutes) and memory hungry: run under --scale, ideally with  node --max-old-space-size=8192.
   Run:  NODE_PATH=$(npm root -g) node --max-old-space-size=8192 tests/browser/backup-scale.browser.js
   Synthetic and deterministic. Headless Chromium on Linux: it shows the design works at this size in that browser, not that
   Brave on Windows or Safari on iPad will manage it, and neither has been tried. */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const B = require('../../js/backup.js');
const S = require('../fixtures/scale-library.js');
const { left } = require('../fixtures/synthetic-libraries.js');

// BACKUP_SCALE_PERSISTENT=0 uses the throw-away in-memory profile, which refuses ~850 MB of IndexedDB in total (QuotaExceededError);
// the default is an on-disk profile, which is what a real browser has.
const PERSIST = process.env.BACKUP_SCALE_PERSISTENT !== '0';
const TARGET_MB = Number(process.env.BACKUP_SCALE_MB || 640);
const CHAPTERS = 6, BYTES = 2650000, BOOKS = Math.round(TARGET_MB * 1e6 / (CHAPTERS * BYTES));
const SPEC = { tag: 'Q', books: BOOKS, chapters: CHAPTERS, bytes: BYTES, seed: 9 };
const GEN_SRC = fs.readFileSync(path.join(H.REPO, 'tests', 'fixtures', 'scale-library.js'), 'utf8');
// An on-disk Chromium profile also logs that file:// may not fetch the web app manifest; that is the test setup, not the app.
const realErrors = t => t.errors.filter(e => !/manifest\.webmanifest|icon-192|net::ERR_FAILED/.test(e));
const mb = n => (n / 1e6).toFixed(0) + ' MB', sec = ms => (ms / 1000).toFixed(1) + ' s';
const fdSource = file => {
  const fd = fs.openSync(file, 'r'), size = fs.fstatSync(fd).size;
  return { size, name: path.basename(file), close: () => fs.closeSync(fd), read: (a, b) => new Promise((res, rej) => { const buf = Buffer.alloc(b - a); fs.read(fd, buf, 0, b - a, a, (e, n) => e ? rej(e) : res(new Uint8Array(buf.buffer, buf.byteOffset, n))); }) };
};
const decorate = lib => lib.books.forEach((b, i) => { b.sources = [{ name: 'f' + i + '.docx', size: 10 + i, sha256: 'ef'.repeat(32) }]; if (i % 7 === 0) b.cover = 'data:image/png;base64,' + 'A'.repeat(3000); });
const sameChapters = (a, b) => a.title === b.title && a.chapters.length === b.chapters.length && a.chapters.every((c, j) => c.id === b.chapters[j].id && c.title === b.chapters[j].title && c.content === b.chapters[j].content);

async function backupAll(t, dir, tag) {
  const page = t.page, got = []; const on = d => got.push(d); page.on('download', on);
  const t0 = Date.now();
  await page.click('#btn-backup');
  await page.waitForSelector('#backup-state, #backup-part-size');
  if (await page.locator('#backup-part-size').count()) await page.click('#backup-go');
  await page.waitForFunction(() => /done|failed/.test(document.querySelector('#backup-title').textContent), null, { timeout: 1800000 });
  const ms = Date.now() - t0, heap = await H.heapMB(page);
  const ok = /done/.test(await page.locator('#backup-title').innerText());
  const files = []; for (const d of got) { const f = path.join(dir, tag + '-' + d.suggestedFilename()); await d.saveAs(f); files.push(f); }
  page.off('download', on);
  await page.click('#backup-close');
  return { ok, files, ms, heap };
}

async function verifyFiles(files, source, label) {
  let n = 0, same = 0, first = 0, probs = 0; const checks = [];
  for (const f of files) {
    const s0 = first, src = fdSource(f);
    const r = await B.read(src, { onBook: (b, i) => { n++; if (sameChapters(b, source.books[s0 + i])) same++; } });
    src.close(); first += r.check.books; probs += r.check.problems.length; checks.push({ name: path.basename(f), check: r.check });
  }
  const set = B.assembleSet(checks);
  H.ok(n === source.books.length && same === n && probs === 0, label + ': all ' + n + ' books, every chapter and image identical to the source, every checksum good (' + same + ' of ' + n + ')');
  H.ok(files.length === 1 || (set.ok && set.complete), label + ': the ' + files.length + ' files form one complete set');
}

(async () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bscale-'));
  console.log('target ' + TARGET_MB + ' MB: ' + BOOKS + ' books × ' + CHAPTERS + ' chapters × ' + mb(BYTES));
  console.log('V8 string limit: ' + (2 ** 29 - 24).toLocaleString() + ' characters');
  let t0 = Date.now();
  const source = S.make(SPEC); decorate(source);
  const chars = S.sizeOf({ version: 1, settings: {}, books: source.books.slice(0, 1) }) * BOOKS;
  console.log('source library built in Node: about ' + mb(chars) + ' of JSON (' + sec(Date.now() - t0) + ')');
  H.ok(chars > 536870888, 'the library is larger than the string limit, so the old Backup all could not work');

  /* ---- device A: the library that failed on the real device ---- */
  H.section('device A: Backup all of ' + mb(chars));
  const A = await H.start({ persistent: PERSIST }); const pa = A.page; pa.setDefaultTimeout(900000);
  const net = []; pa.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) net.push(r.url()); });
  await pa.goto(A.V2_URL); await pa.waitForSelector('.book-card'); await pa.evaluate(GEN_SRC);
  t0 = Date.now();
  await pa.evaluate(spec => { const lib = ScaleLibrary.make(spec); lib.books.forEach((b, i) => { b.sources = [{ name: 'f' + i + '.docx', size: 10 + i, sha256: 'ef'.repeat(32) }]; if (i % 7 === 0) b.cover = 'data:image/png;base64,' + 'A'.repeat(3000); }); const s = RebelStorageV2.create(); let at = 0; const step = () => { at = Math.min(lib.books.length, at + 8); return s.save({ version: lib.version, settings: lib.settings, books: lib.books.slice(0, at) }).then(() => at < lib.books.length ? step() : null); }; return s.load().then(step).then(() => { s.close(); }); }, SPEC);   // in steps: one transaction this large is refused by the browser
  console.log('        seeded in ' + sec(Date.now() - t0));
  t0 = Date.now(); await pa.reload(); await pa.waitForSelector('.book-card');
  console.log('        app loaded it in ' + sec(Date.now() - t0) + ', JS heap ' + await H.heapMB(pa) + ' MB');
  H.ok(await A.cards() === BOOKS, 'the app opens all ' + BOOKS + ' books');
  const whole = await pa.evaluate(() => { try { JSON.stringify(db); return 'no error'; } catch (e) { return e.name + ': ' + e.message; } }).catch(() => 'n/a');
  const r1 = await backupAll(A, dir, 'a');
  console.log('        ' + r1.files.length + ' files, ' + r1.files.map(f => mb(fs.statSync(f).size)).join(' + ') + ' = ' + mb(r1.files.reduce((n, f) => n + fs.statSync(f).size, 0)) + ' in ' + sec(r1.ms) + ', JS heap ' + r1.heap + ' MB');
  H.ok(r1.ok && r1.files.length >= 2, 'Backup all completed as ' + r1.files.length + ' parts, each read back and compared before download');
  H.ok(r1.files.every(f => fs.statSync(f).size < 450e6), 'no file is larger than a string or a single Blob could be trusted to hold');
  await verifyFiles(r1.files, source, 'device A parts');
  H.ok(await A.cards() === BOOKS, 'the library on device A is unchanged');
  H.ok(net.length === 0, 'no network request');
  H.ok(realErrors(A).length === 0, 'no console errors' + (realErrors(A).length ? ': ' + realErrors(A).join(' | ').slice(0, 300) : ''));
  await A.close();

  /* ---- device B: an empty library; restore the whole set (saved in several transactions) ---- */
  H.section('device B (empty): Import the set, then Restore entire library');
  const Bt = await H.start({ persistent: PERSIST }); const pb = Bt.page; pb.setDefaultTimeout(900000);
  await pb.goto(Bt.V2_URL); await pb.waitForSelector('.book-card');
  t0 = Date.now();
  await pb.setInputFiles('#import-file', r1.files);
  await pb.waitForFunction(() => !document.querySelector('#import-modal').hidden, null, { timeout: 1800000 });
  console.log('        read and checked ' + r1.files.length + ' files in ' + sec(Date.now() - t0) + ', JS heap ' + await H.heapMB(pb) + ' MB');
  const body = await pb.locator('#import-body').innerText();
  H.ok(/one backup set/.test(body) && /matches its checksum/.test(body), 'the dialog reports a complete set with every book matching its checksum');
  H.ok(await pb.locator('input[name=import-mode][value=restore]').count() === 1, 'Restore entire library is offered');
  await pb.check('input[name=import-mode][value=restore]');
  if (await pb.locator('.import-typed').count()) await pb.fill('.import-typed', 'REPLACE');   // an empty library has nothing to confirm replacing
  const seenStates = new Set();
  const watch = setInterval(() => pb.locator('#import-status').innerText({ timeout: 500 }).then(x => { if (/Saving/.test(x)) seenStates.add(x.replace(/\d+ of \d+ books/, 'N books').replace(/^Saving… \d+ of/, 'Saving… k of')); }, () => {}), 150);
  t0 = Date.now();
  await pb.click('#import-apply');
  await pb.waitForFunction(() => document.querySelector('#import-modal').hidden || /could not be saved|Only part/.test(document.querySelector('#import-status').textContent), null, { timeout: 1800000 });
  clearInterval(watch);
  const saved = !(await Bt.modalOpen());
  H.ok(saved, 'the restore saved (' + sec(Date.now() - t0) + '), JS heap ' + await H.heapMB(pb) + ' MB' + (saved ? '' : ' :: ' + await pb.locator('#import-status').innerText()));
  H.ok(seenStates.size > 0, 'it saved in several transactions and said so while it worked: ' + [...seenStates][0]);
  await pb.reload(); await pb.waitForSelector('.book-card');
  H.ok(await Bt.cards() === BOOKS, 'after a reload device B holds all ' + BOOKS + ' books');
  const st = await H.stats(pb, 'rebelArchives2');
  H.ok(st.books === BOOKS && st.chapters === BOOKS * CHAPTERS, 'stored: ' + st.books + ' books, ' + st.chapters + ' chapters, ' + mb(st.chars) + ' of chapter text');

  H.section('device B: Backup all again, and compare with the original source');
  const r2 = await backupAll(Bt, dir, 'b');
  console.log('        ' + r2.files.length + ' files in ' + sec(r2.ms) + ', JS heap ' + r2.heap + ' MB');
  H.ok(r2.ok, 'Backup all of the restored library completed');
  await verifyFiles(r2.files, source, 'device B parts');
  H.ok(realErrors(Bt).length === 0, 'no console errors' + (realErrors(Bt).length ? ': ' + realErrors(Bt).join(' | ').slice(0, 300) : ''));
  await Bt.close();

  /* ---- device C: a library that already has books; replacing it is one transaction, which the browser may refuse ---- */
  H.section('device C (has books): Restore entire library is all-or-nothing');
  const Ct = await H.start({ persistent: PERSIST }); const pc = Ct.page; pc.setDefaultTimeout(900000);
  await pc.goto(Ct.V2_URL); await pc.waitForSelector('.book-card'); await Ct.seedV2(left); await pc.reload(); await pc.waitForSelector('.book-card');
  const nLeft = await Ct.cards(), v2Before = JSON.stringify((await Ct.readV2()).control);
  await pc.setInputFiles('#import-file', r1.files);
  await pc.waitForFunction(() => !document.querySelector('#import-modal').hidden, null, { timeout: 1800000 });
  await pc.check('input[name=import-mode][value=restore]');
  const rec = await (async () => { const [d] = await Promise.all([pc.waitForEvent('download'), pc.click('text=Download recovery file')]); await pc.check('.import-confirm input[type=checkbox]'); return fs.readFileSync(await d.path(), 'utf8'); })();
  H.ok(Ct.libraryOf(rec).books.length === nLeft, 'the recovery file taken first holds the ' + nLeft + ' books about to be replaced');
  await pc.fill('.import-typed', 'REPLACE'); await pc.click('#import-apply');
  await pc.waitForFunction(() => document.querySelector('#import-modal').hidden || /could not be saved/.test(document.querySelector('#import-status').textContent), null, { timeout: 1800000 });
  const savedC = !(await Ct.modalOpen());
  await pc.reload(); await pc.waitForSelector('.book-card');
  if (savedC) H.ok(await Ct.cards() === BOOKS, 'this browser accepted the whole replacement in one transaction: ' + BOOKS + ' books');
  else {
    H.ok(await Ct.cards() === nLeft && JSON.stringify((await Ct.readV2()).control) === v2Before, 'this browser refused the replacement in one piece, and the library is exactly as it was (' + nLeft + ' books, storage untouched)');
    console.log('        (headless Chromium here refuses a single write of this size; whether Brave on Windows or Safari on iPad do is not known)');
  }
  await Ct.close();
  fs.rmSync(dir, { recursive: true, force: true });
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
