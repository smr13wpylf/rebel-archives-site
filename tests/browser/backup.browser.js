/* Large-library backups (D-024): Backup all and every recovery file are written as one file or a set of ordinary
   v1 backup files, read back and compared before they are handed to the browser; opening, comparing and restoring
   read a file or a whole set book by book, checking each book against the checksum inside the file.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/backup.browser.js
   Synthetic data only. Headless Chromium on Linux with the Chromium Playwright ships: nothing here says anything about
   Brave on Windows or Safari on iPad, which are the browsers that matter and are unverified. The part-size choice is the
   smallest the app offers (64 MiB), so the multi-part cases use a real ~150 MB library built inside the page. */
const fs = require('fs'), os = require('os'), path = require('path');
const H = require('./helpers.js');
const B = require('../../js/backup.js');
const S = require('../fixtures/scale-library.js');
const { left, right } = require('../fixtures/synthetic-libraries.js');
const { legitLibrary } = require('../fixtures/hostile-chapters.js');
// Notes in attributes, base64 photos, older markup, plus ordinary books: content that must come through untouched.
const rich = { version: 1, settings: { theme: null }, books: legitLibrary.books.concat(left.books.slice(0, 3)) };

const GEN_SRC = fs.readFileSync(path.join(H.REPO, 'tests', 'fixtures', 'scale-library.js'), 'utf8');
const MB = n => (n / 1e6).toFixed(0) + ' MB', sec = ms => (ms / 1000).toFixed(1) + ' s';
const fdSource = file => {
  const fd = fs.openSync(file, 'r'), size = fs.fstatSync(fd).size;
  return { size, name: path.basename(file), close: () => fs.closeSync(fd), read: (a, b) => new Promise((res, rej) => { const buf = Buffer.alloc(b - a); fs.read(fd, buf, 0, b - a, a, (e, n) => e ? rej(e) : res(new Uint8Array(buf.buffer, buf.byteOffset, n))); }) };
};
const readFile = async (file, onBook) => { const s = fdSource(file); try { return await B.read(s, { onBook }); } finally { s.close(); } };

(async () => {
  const net = [];
  /* ------------------------------------------------------------------ */
  H.section('Backup all on an ordinary library');
  let t = await H.start(); let page = t.page;
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) net.push(r.url()); });
  await t.open(rich);
  const before = await t.readDB();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-backup')]);
  await page.waitForFunction(() => /done/.test(document.querySelector('#backup-title').textContent));
  const text = fs.readFileSync(await dl.path(), 'utf8');
  H.ok(/^rebel-archives-backup-\d{4}-\d\d-\d\d\.json$/.test(dl.suggestedFilename()), 'one file, the usual name: ' + dl.suggestedFilename());
  H.ok(t.withoutTrailer(text) === JSON.stringify(JSON.parse(before), null, 2), 'the file is exactly what the old backup wrote, with a checksum trailer added');
  const trailer = JSON.parse(text).integrity;
  H.ok(trailer && trailer.format === 'writing-studio-backup' && trailer.algorithm === 'sha256' && trailer.items.length === rich.books.length && trailer.set === null, 'the trailer lists a checksum per book and is not part of a set');
  const done = await page.locator('#backup-done').innerText();
  H.ok(new RegExp(rich.books.length + ' books').test(done) && /1 file/.test(done), 'the dialog says what was made: ' + done.replace(/\s+/g, ' ').slice(0, 90));
  H.ok(await page.locator('#backup-files li').count() === 1 && /Save again/.test(await page.locator('#backup-files').innerText()), 'it lists the file and offers Save again');
  H.ok(await t.readDB() === before, 'the library was not changed by making a backup');
  const [again] = await Promise.all([page.waitForEvent('download'), page.click('#backup-files .link-btn')]);
  H.ok(fs.readFileSync(await again.path(), 'utf8') === text, 'Save again produces the same bytes');
  await page.click('#backup-close');
  H.ok(await page.locator('#backup-modal').evaluate(e => e.hidden), 'the dialog closes');

  H.section('the file carries every field, chapter, note and image through a restore');
  const lib = JSON.parse(before);
  await t.choose('own.json', text);
  H.ok(await t.modalOpen() && /every one of the \d+ books matches its checksum|matches its checksum/.test(await page.locator('#import-body').innerText()), 'importing it reports that every book matches its checksum');
  await t.mode('restore');
  const rec = await t.recover();
  H.ok(JSON.stringify(rec) === JSON.stringify(lib), 'the recovery file taken first is the library as it was');
  await page.fill('.import-typed', 'REPLACE'); await t.applyAndWait();
  // The app's own import whitelist (sanitizeBook) decides which fields a restore keeps, as it always has, so the
  // comparison is of what matters here: every book, chapter, its text, notes and images, and every id.
  const core = L => JSON.stringify(L.books.map(b => [b.id, b.title, b.author, b.chapters.map(c => [c.id, c.title, c.content])]));
  H.ok(core(JSON.parse(await t.readDB())) === core(lib) && JSON.parse(await t.readDB()).books.length === lib.books.length, 'restoring a backup of this library gives back every book, chapter id, text, note and image exactly');
  const settled = await t.readDB();

  H.section('Check a backup');
  await page.click('#btn-backup'); await page.waitForFunction(() => /done/.test(document.querySelector('#backup-title').textContent));
  const goodFile = path.join(t.dir, 'good.json'); fs.writeFileSync(goodFile, text);
  await page.setInputFiles('#backup-check-file', goodFile);
  await page.waitForSelector('#backup-check-head');
  H.ok(/readable/.test(await page.locator('#backup-check-head').innerText()) && /matches its checksum/.test(await page.locator('#backup-check-results').innerText()), 'a good file checks out');
  await page.click('#backup-close');

  // One character of one chapter changed. The JSON is still valid; only the checksum can tell.
  const needle = lib.books[0].chapters[0].content.slice(0, 40);
  const tampered = text.replace(JSON.stringify(needle).slice(1, -1), JSON.stringify(needle.replace(/^(.)/, c => c === 'X' ? 'Y' : 'X')).slice(1, -1));
  H.ok(tampered !== text && JSON.parse(tampered).books.length === lib.books.length, 'fixture: a one-character change that is still valid JSON');
  await page.click('#btn-backup'); await page.waitForFunction(() => /done/.test(document.querySelector('#backup-title').textContent));
  const badFile = path.join(t.dir, 'bad.json'); fs.writeFileSync(badFile, tampered);
  await page.setInputFiles('#backup-check-file', badFile);
  await page.waitForSelector('#backup-check-head');
  H.ok(/CHECKSUM PROBLEM/.test(await page.locator('#backup-check-results').innerText()) && !/readable/.test(await page.locator('#backup-check-head').innerText()), 'the changed file is flagged by name');
  await page.click('#backup-close');

  H.section('a backup that fails its checksum cannot replace the library');
  await t.choose('tampered.json', tampered);
  const body = await page.locator('#import-body').innerText();
  H.ok(await t.modalOpen() && /Checksum problem/.test(body), 'the dialog says the file was changed or damaged');
  const modes = await page.locator('input[name=import-mode]').evaluateAll(a => a.map(x => x.value));
  H.ok(modes.indexOf('restore') < 0 && modes.indexOf('copies') >= 0, 'Restore entire library is withdrawn; copies are still offered: ' + modes.join(', '));
  await page.click('#import-cancel');
  H.ok(await t.readDB() === settled, 'nothing was written');

  H.section('every older way of opening a file still behaves');
  const A = JSON.stringify;
  await t.choose('v1.json', A(left, null, 2)); H.ok(await t.modalOpen() && /structure was checked|checksum/.test(await page.locator('#import-body').innerText()) && /not have checksums|before checksums|structure was checked/.test(await page.locator('#import-body').innerText()), 'a v1 backup without a trailer opens, and says it has no checksums to compare'); await page.click('#import-cancel');
  await t.choose('bare.json', A(left.books)); H.ok(await t.modalOpen() && /\d+ books? found/.test(await page.locator('#import-body').innerText()), 'a bare array of books opens'); await page.click('#import-cancel');
  await t.choose('one.json', A(left.books[0])); H.ok(await t.modalOpen() && /1 book found/.test(await page.locator('#import-body').innerText()), 'a single book opens'); await page.click('#import-cancel');
  await t.choose('note.md', '# Note\n\n## One\n\nHello.\n'); H.ok(await t.modalOpen(), 'Markdown opens'); await page.click('#import-cancel');
  const seen = t.dialogs.length;
  await t.choose('damaged.json', A(left).slice(0, 300)); H.ok(/looks like a backup but is damaged/.test(t.dialogs[t.dialogs.length - 1] || '') && t.dialogs.length > seen, 'a cut-off file is refused as damaged');
  await t.choose('empty.json', ''); H.ok(/is empty/.test(t.dialogs[t.dialogs.length - 1] || ''), 'an empty file is refused');
  await t.choose('nobooks.json', '{"hello": 1}'); H.ok(/no books/.test(t.dialogs[t.dialogs.length - 1] || ''), 'valid JSON with no books is refused');
  H.ok(await t.readDB() === settled, 'none of it changed the library');

  H.section('Compare reads the same files');
  await page.click('#btn-back').catch(() => {});
  const cf = path.join(t.dir, 'cmp.json'); fs.writeFileSync(cf, text);
  await page.setInputFiles('#compare-file', cf);
  await page.waitForSelector('#compare-modal:not([hidden])');
  H.ok(await page.locator('#compare-body .compare-pair').count() > 0, 'a comparison report is produced');
  await page.click('#compare-close');
  const [rep] = await Promise.all([page.waitForEvent('download'), (async () => { await page.click('#compare-save').catch(() => {}); })()]).catch(() => [null]);

  H.section('a failed download is reported, never silent');
  await page.evaluate(() => { window.__c = URL.createObjectURL; URL.createObjectURL = function () { throw new Error('blocked by the browser'); }; });
  await page.click('#btn-backup');
  await page.waitForSelector('#backup-error', { timeout: 60000 });
  H.ok(/blocked by the browser/.test(await page.locator('#backup-error').innerText()), 'the backup says it could not be handed to the browser: ' + (await page.locator('#backup-error').innerText()).slice(0, 110));
  H.ok(await t.readDB() === settled, 'and nothing was changed');
  await page.evaluate(() => { URL.createObjectURL = window.__c; });
  await page.click('#backup-close');
  H.ok(net.length === 0, 'no network request was made' + (net.length ? ': ' + net[0] : ''));
  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ') : ''));
  await t.close();

  /* ------------------------------------------------------------------ */
  H.section('a library of about 150 MB, as a set of parts (new storage)');
  const SPEC = { tag: 'P', books: 20, chapters: 6, bytes: 1250000, seed: 5 };
  const BOOKS = SPEC.books;
  const src = S.make(SPEC);
  src.books.forEach((b, i) => { b.sources = [{ name: 'f' + i + '.docx', size: 10 + i, sha256: 'cd'.repeat(32) }]; });
  t = await H.start(); page = t.page; page.setDefaultTimeout(300000);
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) net.push(r.url()); });
  await page.goto(t.V2_URL); await page.waitForSelector('.book-card'); await page.evaluate(GEN_SRC);
  let t0 = Date.now();
  await page.evaluate(spec => { const lib = ScaleLibrary.make(spec); lib.books.forEach((b, i) => { b.sources = [{ name: 'f' + i + '.docx', size: 10 + i, sha256: 'cd'.repeat(32) }]; }); const s = RebelStorageV2.create(); return s.load().then(() => s.save(lib)).then(r => { s.close(); return r; }); }, SPEC);
  await page.reload(); await page.waitForSelector('.book-card');
  console.log('        seeded and loaded in ' + sec(Date.now() - t0) + '; JS heap ' + await H.heapMB(page) + ' MB');
  H.ok(await t.cards() === BOOKS, 'the app opens the library: ' + BOOKS + ' books');

  await page.click('#btn-backup');
  await page.waitForSelector('#backup-part-size');
  H.ok(/set of 2 files|set of 3 files|set of 4 files/.test(await page.locator('#backup-plan').innerText()), 'a library this size is offered as a set: ' + (await page.locator('#backup-plan').innerText()).slice(0, 80));
  await page.selectOption('#backup-part-size', '64');
  const planText = await page.locator('#backup-plan').innerText();
  const nParts = Number((planText.match(/set of (\d+) files/) || [])[1]);
  H.ok(nParts >= 2, 'at 64 MB: ' + nParts + ' parts');
  const got = [];
  page.on('download', d => got.push(d));
  t0 = Date.now();
  await page.click('#backup-go');
  await page.waitForFunction(() => /done|failed/.test(document.querySelector('#backup-title').textContent) || document.querySelector('#backup-error'), null, { timeout: 600000 });
  console.log('        wrote, verified and downloaded in ' + sec(Date.now() - t0) + '; JS heap ' + await H.heapMB(page) + ' MB');
  H.ok(/done/.test(await page.locator('#backup-title').innerText()) && got.length === nParts, nParts + ' files were handed to the browser (' + got.length + ')');
  H.ok(/-part-1-of-\d+\.json$/.test(got[0].suggestedFilename()), 'named part by part: ' + got.map(d => d.suggestedFilename().replace(/^rebel-archives-backup-[\d-]+/, '…')).join(', '));
  const files = [];
  for (const d of got) { const f = path.join(t.dir, d.suggestedFilename()); await d.saveAs(f); files.push(f); }
  const total = files.reduce((n, f) => n + fs.statSync(f).size, 0);
  console.log('        ' + files.map(f => MB(fs.statSync(f).size)).join(' + ') + ' = ' + MB(total));
  H.ok(files.every(f => fs.statSync(f).size < 200e6), 'no part is larger than a JavaScript string could hold, or the part size chosen by much');
  await page.click('#backup-close');

  H.section('every part read back from disk, against the source library');
  let equal = 0, seenBooks = 0, firstBook = 0; const checks = [];
  for (const f of files) {
    const start = firstBook;
    const r = await readFile(f, (b, i) => { seenBooks++; if (B.jsonEqual(src.books[start + i], b)) equal++; });
    firstBook += r.check.books; checks.push({ name: path.basename(f), check: r.check });
    H.ok(r.check.hasIntegrity && r.check.verified === r.check.books && r.check.problems.length === 0, path.basename(f).replace(/^rebel-archives-backup-[\d-]+/, '…') + ': ' + r.check.books + ' books, every checksum verified');
  }
  H.ok(seenBooks === BOOKS && equal === BOOKS, 'all ' + BOOKS + ' books, every chapter and every embedded image identical to the source (' + equal + ' of ' + seenBooks + ')');
  const set = B.assembleSet(checks);
  H.ok(set.ok && set.complete && set.set.books === BOOKS && set.set.chapters === BOOKS * SPEC.chapters, 'the parts form one complete set: ' + set.set.parts + ' parts, ' + set.set.chapters + ' chapters');
  H.ok(checks.every(c => c.check.set && c.check.set.id === checks[0].check.set.id), 'all parts carry the same set id');

  H.section('Check a backup, on the set');
  await page.click('#btn-backup'); await page.waitForSelector('#backup-part-size');
  await page.setInputFiles('#backup-check-file', files);
  await page.waitForSelector('#backup-check-head', { timeout: 300000 });
  H.ok(/complete backup/.test(await page.locator('#backup-check-head').innerText()), 'the set is reported complete: ' + (await page.locator('#backup-check-head').innerText()).slice(0, 100));
  await page.setInputFiles('#backup-check-file', files.slice(1));
  await page.waitForSelector('#backup-check-head', { timeout: 300000 });
  H.ok(/Missing part 1/.test(await page.locator('#backup-modal').innerText()), 'a missing part is named');
  await page.click('#backup-close');

  H.section('opening a set: missing, duplicate and foreign parts are named, nothing is written');
  // The fixture's recorded word counts are stale, so the background pass (D-026 L0) saves corrections once, shortly after
  // start-up. That is a legitimate write by design; this check is about what OPENING A BAD SET writes, so it starts from after it.
  await page.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 60000 });
  await page.waitForTimeout(800);
  const storedBefore = JSON.stringify((await t.readV2()).control);
  const seenDialogs = () => t.dialogs.length;
  const tryOpen = async list => { const n = seenDialogs(); await page.setInputFiles('#import-file', list); for (let i = 0; i < 1200 && t.dialogs.length === n && !(await t.modalOpen()); i++) await page.waitForTimeout(100); return t.dialogs[t.dialogs.length - 1] || ''; };
  H.ok(/Missing part 1/.test(await tryOpen(files.slice(1))), 'part 1 left out: named');
  H.ok(/more than once|twice|duplicate|Duplicate/.test(await tryOpen([files[0], files[0], files[1]])), 'a part given twice: named');
  const foreign = path.join(t.dir, 'foreign.json'); fs.writeFileSync(foreign, JSON.stringify(left));
  H.ok(/not part of this backup set/.test(await tryOpen([files[0], foreign])), 'a file from somewhere else mixed in: refused');
  H.ok(JSON.stringify((await t.readV2()).control) === storedBefore, 'storage untouched by all of that');

  H.section('restoring the whole set into an empty library, and a damaged part blocks it');
  // Corrupt one character in the middle of the last part, keeping it valid JSON.
  const dmg = files.slice(); const last = files[files.length - 1], dmgCopy = path.join(t.dir, 'dmg-' + path.basename(last));
  const buf = fs.readFileSync(last); let k = Math.floor(buf.length * 0.5); while (buf[k] !== 0x41 && buf[k] !== 0x42) k++; buf[k] = buf[k] === 0x41 ? 0x42 : 0x41; fs.writeFileSync(dmgCopy, buf); dmg[dmg.length - 1] = dmgCopy;
  await page.setInputFiles('#import-file', dmg);
  await page.waitForFunction(() => !document.querySelector('#import-modal').hidden, null, { timeout: 300000 });
  H.ok(/Checksum problem/.test(await page.locator('#import-body').innerText()) && await page.locator('input[name=import-mode][value=restore]').count() === 0, 'one changed character in the last part: the set cannot be restored from, and the dialog says why');
  await page.click('#import-cancel');

  // A clean device: new context, empty library, restore the set.
  await t.close();
  const t2 = await H.start(); const p2 = t2.page; p2.setDefaultTimeout(300000);
  await p2.goto(t2.V2_URL); await p2.waitForSelector('.book-card');
  t0 = Date.now();
  await p2.setInputFiles('#import-file', files);
  await p2.waitForFunction(() => !document.querySelector('#import-modal').hidden, null, { timeout: 600000 });
  console.log('        read and checked ' + files.length + ' files in ' + sec(Date.now() - t0) + '; JS heap ' + await H.heapMB(p2) + ' MB');
  const dlg = await p2.locator('#import-body').innerText();
  H.ok(new RegExp('These ' + files.length + ' files are one backup set').test(dlg) && /every one of the \d+ books matches its checksum/.test(dlg), 'the dialog reports one set, every book matching its checksum');
  await p2.check('input[name=import-mode][value=copies]');
  t0 = Date.now();
  await p2.click('#import-apply').catch(() => {});
  await p2.waitForFunction(() => document.querySelector('#import-modal').hidden || /could not be saved/.test(document.querySelector('#import-status').textContent), null, { timeout: 600000 });
  H.ok(!(await t2.modalOpen()), 'imported all books into the empty library in ' + sec(Date.now() - t0));
  await p2.reload(); await p2.waitForSelector('.book-card');
  H.ok(await t2.cards() === BOOKS, 'after a reload all ' + BOOKS + ' books are there');
  const st = await H.stats(p2, 'rebelArchives2');
  H.ok(st.books === BOOKS && st.chapters === BOOKS * SPEC.chapters, 'stored: ' + st.books + ' books, ' + st.chapters + ' chapters, ' + MB(st.chars) + ' of chapter text');

  H.section('now Backup all of the restored library, and compare with the source');
  const got2 = []; p2.on('download', d => got2.push(d));
  await p2.click('#btn-backup'); await p2.waitForSelector('#backup-part-size');
  await p2.selectOption('#backup-part-size', '64'); await p2.click('#backup-go');
  await p2.waitForFunction(() => /done|failed/.test(document.querySelector('#backup-title').textContent), null, { timeout: 600000 });
  const files2 = []; for (const d of got2) { const f = path.join(t2.dir, 'again-' + d.suggestedFilename()); await d.saveAs(f); files2.push(f); }
  let eq2 = 0, n2 = 0, fb = 0;
  for (const f of files2) { const s0 = fb; const r = await readFile(f, (b, i) => { n2++; const want = src.books[s0 + i]; const a = Object.assign({}, b); const w = Object.assign({}, want); delete a.id; delete w.id; a.chapters = b.chapters.map(c => c.content); w.chapters = want.chapters.map(c => c.content); if (a.chapters.every((c, j) => c === w.chapters[j]) && b.chapters.length === want.chapters.length && b.title === want.title) eq2++; }); fb += r.check.books; }
  H.ok(n2 === BOOKS && eq2 === BOOKS, 'the library restored from the set backs up to the same chapters and images (' + eq2 + ' of ' + n2 + ' books identical)');
  await p2.click('#backup-close');
  H.ok(t2.errors.length === 0, 'no console errors' + (t2.errors.length ? ': ' + t2.errors.join(' | ') : ''));

  H.section('a large addition that fails part-way keeps what was saved and says exactly what');
  await t2.close();
  const t3 = await H.start(); const p3 = t3.page; p3.setDefaultTimeout(300000);
  await p3.goto(t3.V2_URL); await p3.waitForSelector('.book-card');
  await p3.setInputFiles('#import-file', files);
  await p3.waitForFunction(() => !document.querySelector('#import-modal').hidden, null, { timeout: 300000 });
  await p3.check('input[name=import-mode][value=copies]');
  await t3.breakWrites(110);         // the first transaction (about 90 records) is allowed; the second is aborted part-way, as a full disk would
  await p3.click('#import-apply');
  await p3.waitForFunction(() => /Only part of this was saved|could not be saved/.test(document.querySelector('#import-status').textContent), null, { timeout: 300000 });
  const part = await p3.locator('#import-status').innerText();
  await t3.fixWrites();
  const kept = await t3.cards();
  H.ok(/Only part of this was saved/.test(part) && kept > 0 && kept < BOOKS && new RegExp('^Only part of this was saved \\(\\w+\\)\\. ' + kept + ' book').test(part), 'it says how many of the ' + BOOKS + ' books were added (' + kept + ') and that the rest were not: ' + part.slice(0, 120));
  H.ok(await p3.locator('#import-apply').isDisabled(), 'applying again is not offered, so nothing is added twice');
  await p3.reload(); await p3.waitForSelector('.book-card');
  H.ok(await t3.cards() === kept, 'after a reload the ' + kept + ' saved books are there and nothing else');
  await t3.close();
  H.ok(net.length === 0, 'no network request was made in the large cases either');
  H.ok(t3.errors.length === 0, 'no console errors' + (t3.errors.length ? ': ' + t3.errors.join(' | ') : ''));
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
