/* Automatic import (D-023): preferences chosen once, one recovery file, batches saved by themselves, a write-ahead
   journal, Pause / Resume / Cancel, pauses for real problems, resume after an interruption without importing
   anything twice, and rollback that protects unrelated edits.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/auto-import.browser.js
   Synthetic files only. Headless Chromium on Linux: nothing here says anything about iPad Safari. */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const H = require('./helpers.js');
const { left } = require('../fixtures/synthetic-libraries.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-'));
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };
const para = (n, reps) => ('Distinct sentence number ' + n + ' about the archive and its odd habits. ').repeat(reps || 45);
const vol = n => '# Volume ' + n + '\n\n## Part A\n\n' + para(n) + '\n';
const small = n => '# Small ' + n + '\n\n## A\n\n' + para(n, 9) + '\n';       // ~700 characters
const many = (prefix, count, make) => Array.from({ length: count }, (_, i) => write(prefix + String(i + 1).padStart(3, '0') + '.md', make(i + 1)));

(async () => {
  const t = await H.start(), page = t.page;
  const requests = [], downloads = [];
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) requests.push(r.url()); });
  page.on('download', d => downloads.push(d.suggestedFilename()));

  const stateText = () => page.locator('#auto-state').innerText();
  const savedNow = async () => Number(((await page.locator('#auto-counts').innerText()).match(/Saved (\d+)/) || [])[1] || 0);
  const lowerCaps = (cap) => page.evaluate(c => { const L = RebelBatch.LIMITS; L.batchCap = c; L.floor = 500; L.ceiling = 1e12; }, cap);
  const installHooks = () => page.evaluate(() => {
    if (window.__hooked) return;
    window.__hooked = true;
    const orig = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v) {
      let kill = false;
      if (this.name === 'state' && window.__failLib) kill = true;
      if (this.name === 'sessions' && window.__failJournal && window.__failJournal(v)) kill = true;
      const r = orig.apply(this, arguments);
      if (kill) this.transaction.abort();
      return r;
    };
  });
  const journal = () => page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('rebelArchivesImports');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => { const g = r.result.transaction('sessions').objectStore('sessions').getAll(); g.onsuccess = () => { res(g.result.sort((a, b) => b.startedAt - a.startedAt)); r.result.close(); }; };
  }));
  const clearJournal = () => page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('rebelArchivesImports');
    r.onupgradeneeded = () => r.result.createObjectStore('sessions', { keyPath: 'id' });
    r.onerror = () => rej(r.error);
    r.onsuccess = () => { const tx = r.result.transaction('sessions', 'readwrite'); tx.objectStore('sessions').clear(); tx.oncomplete = () => { r.result.close(); res(); }; };
  }));
  const journalIs = async state => { for (let i = 0; i < 60; i++) { const j = await journal(); if (j[0] && j[0].state === state) return true; await page.waitForTimeout(50); } return false; };
  const fresh = async (lib, cap) => { await t.open(lib || left); await clearJournal(); await installHooks(); if (cap) await lowerCaps(cap); };

  // Choose files, then answer the one question. opts: naming, unique, dup, manual.
  const choose = async (files, opts) => {
    opts = opts || {};
    await page.setInputFiles('#import-file', files);
    await page.waitForFunction(() => /How to import/.test(document.querySelector('#import-title').textContent) && !document.querySelector('#import-modal').hidden);
    await page.waitForFunction(() => !document.querySelector('input[name=setup-mode][value=auto]').disabled);
    if (opts.naming) await page.check('input[name=setup-naming][value=' + opts.naming + ']');
    if (opts.unique === false) await page.uncheck('.import-choice input[type=checkbox]');
    if (opts.dup) await page.check('input[name=setup-dup][value=' + opts.dup + ']');
  };
  const start = async () => { const rec = (await page.locator('.import-confirm').count()) || (await page.locator('text=Download recovery file').count()) ? await t.recover() : null; await page.click('#import-apply'); return rec; };
  const finished = () => page.waitForFunction(() => /every file accounted for/.test(document.querySelector('#import-title').textContent) && !document.querySelector('#import-modal').hidden, null, { timeout: 180000 });
  const attention = () => page.waitForFunction(() => !document.querySelector('#auto-attention').hidden, null, { timeout: 120000 });
  const recon = async label => Number((await page.locator('.recon tbody tr', { has: page.locator('.st', { hasText: label }) }).first().locator('td').nth(1).innerText().catch(() => '0')) || 0);
  const run = async (files, opts) => { await choose(files, opts); const rec = await start(); await finished(); return rec; };
  const btn = label => page.locator('#auto-attention button', { hasText: new RegExp('^' + label + '$') });
  const sourceNames = books => books.flatMap(b => (b.sources || []).map(s => s.name));

  /* ---------------------------------------------------------------- */
  H.section('the one question, asked once');
  await fresh(left);
  const six = many('q', 6, vol);
  const baseline = await t.readDB();
  await choose(six);
  H.ok(/How to import 6 files/.test(await page.locator('#import-title').innerText()), 'two or more documents open "How to import" before anything is read');
  H.ok(await page.locator('input[name=setup-mode][value=auto]').isChecked(), 'automatic is the default');
  H.ok(await page.locator('input[name=setup-naming]').count() === 2 && await page.locator('input[name=setup-dup]').count() === 3, 'naming and duplicate preferences are offered');
  H.ok(await page.locator('input[name=setup-dup][value=skip]').isChecked() && await page.locator('input[name=setup-naming][value=document]').isChecked(), 'duplicates are skipped and the document’s title is used by default');
  H.ok(await page.locator('#import-apply').isDisabled(), 'starting waits for the recovery file');
  H.ok(await t.readDB() === baseline && (await journal()).length === 0, 'nothing is written, and no progress record exists yet');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === baseline && (await journal()).length === 0 && !(await t.modalOpen()), 'cancelling at this point changes nothing');
  await choose(six);
  await page.check('input[name=setup-mode][value=manual]');
  H.ok(await page.locator('input[name=setup-dup]').first().isHidden() && (await page.locator('#import-apply').innerText()) === 'Start, and review each batch' && await page.locator('#import-apply').isEnabled(), 'review mode hides the automatic-only choices and needs no up-front recovery file');
  await page.click('#import-apply');
  await page.waitForFunction(() => /Import 6 files · batch 1/.test(document.querySelector('#import-title').textContent) && !document.querySelector('#import-modal').hidden);
  H.ok(await page.locator('.inv-table tbody tr').count() === 6 && (await journal()).length === 0, 'manual review is still there: the batch list opens, and it keeps no journal');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('a whole selection, one recovery file, no further prompts');
  await fresh(left, 7000);
  const files24 = many('v', 24, vol);
  const hashes = files24.map(sha);
  const before = await t.readDB();
  downloads.length = 0;
  await choose(files24);
  const rec = await start();
  const snaps = new Set(), widths = new Set();
  let sawAuto = false;
  for (let i = 0; i < 4000; i++) {
    const seen = await page.evaluate(() => ({ auto: !document.querySelector('#auto-modal').hidden, w: document.querySelector('#auto-fill').style.width, st: document.querySelector('#auto-state').textContent, done: /every file accounted for/.test(document.querySelector('#import-title').textContent) && !document.querySelector('#import-modal').hidden }));
    if (seen.auto) { sawAuto = true; snaps.add(seen.st.replace(/\d+ of/, 'N of')); widths.add(seen.w); }
    if (seen.done) break;
  }
  await finished();
  H.ok(sawAuto && [...snaps].some(x => /Running · batch \d+/.test(x)), 'a progress panel showed the running batch');
  H.ok(widths.size >= 3, 'overall progress advanced (' + [...widths].slice(0, 6).join(', ') + ')');
  H.ok(downloads.length === 1 && /recovery/.test(downloads[0]), 'exactly one download in the whole session: the recovery file (' + downloads.join(', ') + ')');
  H.ok(rec.books.length === left.books.length, 'the recovery file is the library as it was');
  const books = await t.readBooks();
  const added = books.slice(left.books.length);
  H.ok(added.length === 24 && JSON.stringify(books.slice(0, left.books.length)) === JSON.stringify(JSON.parse(before).books), '24 books were added and every existing book is byte-identical');
  H.ok(added.every((b, i) => b.sources && b.sources[0].name === 'v' + String(i + 1).padStart(3, '0') + '.md' && b.sources[0].sha256 === hashes[i]), 'each records its source file and fingerprint, in selection order');
  H.ok(/24 files selected, 24 accounted for/.test(await page.locator('#import-body').innerText()) && await recon('Saved to library') === 24, 'the closing report accounts for all 24');
  let j = await journal();
  H.ok(j.length === 1 && j[0].state === 'finished' && j[0].saved === 24 && j[0].batches.length >= 6, 'the journal recorded the session: finished, 24 saved, ' + (j[0] && j[0].batches.length) + ' checkpoints');
  H.ok(j[0].batches.every(b => b.committedAt && !b.aborted && b.items.length >= 1 && b.items.every(i => /^[0-9a-f]{64}$/.test(i.fp))), 'every batch has an intent, a commit mark and a fingerprint per book');
  H.ok(j[0].batches.reduce((n, b) => n + b.items.length, 0) === 24 && new Set(j[0].batches.flatMap(b => b.items.map(i => i.bookId))).size === 24, 'the journal’s book ids are the 24 books');
  H.ok(!/Distinct sentence/.test(JSON.stringify(j)), 'the journal holds no manuscript text');
  H.ok(j[0].recovery && j[0].recovery.filename === downloads[0] && j[0].options.dup === 'skip', 'it names the recovery file and the preferences used');
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map(d => d.name + '@' + d.version).sort());
  H.ok(dbs.includes('rebelArchives@1') && dbs.includes('rebelArchivesImports@1'), 'the journal is a separate database; the library’s is untouched: ' + dbs.join(', '));
  H.ok(files24.every((f, i) => sha(f) === hashes[i]), 'the source files are byte-identical afterwards');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('naming preferences are chosen once and kept');
  const same = ['a.md', 'b.md', 'c.md'].map((n, i) => write('n-' + n, '# Notes\n\n## Part\n\n' + para(500 + i)));
  await fresh(left);
  await run(same);
  H.ok((await t.readBooks()).slice(left.books.length).map(b => b.title).join('|') === 'Notes|Notes (n-b)|Notes (n-c)', 'documents with the same title get the file name added to it: ' + (await t.readBooks()).slice(left.books.length).map(b => b.title).join(' | '));
  await page.click('#import-cancel');
  await fresh(left);
  await run(same.map((f, i) => write('m-' + i + '.md', '# Notes\n\n## Part\n\n' + para(600 + i))), { unique: false });
  H.ok((await t.readBooks()).slice(left.books.length).map(b => b.title).join('|') === 'Notes|Notes|Notes', 'with that unticked, titles are left as the documents have them');
  await page.click('#import-cancel');
  await fresh(left);
  await run(same.map((f, i) => write('Chapter ' + (i + 1) + '.md', '# Notes\n\n## Part\n\n' + para(700 + i))), { naming: 'filename' });
  H.ok((await t.readBooks()).slice(left.books.length).map(b => b.title).join('|') === 'Chapter 1|Chapter 2|Chapter 3', '“always the file name” applies to every file, with no title to reset by hand');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('duplicate preferences');
  await fresh(left);
  const four = many('d', 4, vol);
  await run(four);
  await page.click('#import-cancel');
  const afterFour = await t.readDB();
  const again = [...four.slice(0, 2), write('d-new.md', vol(90))];
  await run(again);
  let bs = await t.readBooks();
  H.ok(bs.length === JSON.parse(afterFour).books.length + 1 && await recon('Duplicate') === 2 && await recon('Saved to library') === 1, 'skip (default): the two seen before are reported and not imported, the new one is saved');
  H.ok(JSON.stringify(bs.slice(0, JSON.parse(afterFour).books.length)) === JSON.stringify(JSON.parse(afterFour).books), 'and nothing already in the library changed');
  await page.click('#import-cancel');
  const beforeImport = bs.length;
  await run([...four.slice(0, 2), write('d-new2.md', vol(91))], { dup: 'import' });
  bs = await t.readBooks();
  H.ok(bs.length === beforeImport + 3 && bs.slice(-3).map(b => b.title).sort().join('|') === 'Volume 1 (d001)|Volume 2 (d002)|Volume 91', '“add as separate new books”: all three added; the title is made unique, nothing is merged: ' + bs.slice(-3).map(b => b.title).join(' | '));
  await page.click('#import-cancel');
  // Ask, with a decision remembered for the rest of the session.
  await fresh(left, 1500);
  await run(four);
  await page.click('#import-cancel');
  await lowerCaps(1500);
  const mixed = [write('a1.md', vol(1)), write('b-new.md', vol(95)), write('c1.md', vol(2)), write('d-new.md', vol(96))];
  const lenBefore = (await t.readBooks()).length;
  await page.evaluate(() => { window.__big = true; });
  await lowerCaps(3000);
  await choose(mixed, { dup: 'ask' });
  await start();
  await attention();
  const ask = await page.locator('#auto-attention').innerText();
  H.ok(/match what is already in your library/.test(ask) && /a1\.md/.test(ask), 'ask: the import waits and lists the duplicates in the batch');
  H.ok(/Needs your attention/.test(await stateText()), 'the state says it needs you');
  await page.locator('#auto-attention .import-confirm input').check();
  await btn('Skip these').click();
  await finished();
  H.ok((await t.readBooks()).length === lenBefore + 2 && await recon('Duplicate') === 2, 'the decision was applied, and remembered: the later duplicate was skipped without asking again');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('pause, resume and cancel');
  await fresh(left, 1500);
  const long1 = many('p', 120, small);
  await choose(long1);
  await start();
  await page.waitForFunction(() => /Saved ([1-9]|\d\d) book/.test(document.querySelector('#auto-counts').textContent));
  await page.click('#auto-pause');
  await page.waitForFunction(() => /^Paused/.test(document.querySelector('#auto-state').textContent));
  const heldBooks = (await t.readBooks()).length, heldSaved = await savedNow();
  H.ok(heldSaved > 0 && heldSaved < 120 && heldBooks === left.books.length + heldSaved, 'paused part-way with ' + heldSaved + ' of 120 saved, and the library agrees');
  await page.waitForTimeout(700);
  H.ok((await t.readBooks()).length === heldBooks && await savedNow() === heldSaved, 'nothing is read or saved while paused');
  H.ok(await journalIs('paused'), 'the journal says paused');
  H.ok((await page.locator('#auto-pause').innerText()) === 'Resume', 'the button now says Resume');
  await page.click('#auto-pause');
  await finished();
  H.ok((await t.readBooks()).length === left.books.length + 120 && await recon('Saved to library') === 120, 'resuming carried on to the end: all 120 saved');
  await page.click('#import-cancel');

  await fresh(left, 1500);
  await choose(many('x', 120, small));
  await start();
  await page.waitForFunction(() => /Saved ([3-9]|\d\d) book/.test(document.querySelector('#auto-counts').textContent));
  await page.click('#auto-cancel');
  await finished();
  const kept = (await t.readBooks()).length - left.books.length;
  H.ok(kept >= 3 && kept < 120 && await recon('Saved to library') === kept, 'Cancel keeps every batch already saved (' + kept + ')');
  H.ok(await recon('Pending conversion') === 120 - kept && /120 files selected, 120 accounted for/.test(await page.locator('#import-body').innerText()), 'and the rest are reported as not processed; all 120 are accounted for');
  H.ok(await journalIs('cancelled'), 'the journal says cancelled');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('it stops for real problems, and loses nothing');
  await fresh(left, 7000);
  const f24 = many('e', 24, vol);
  await page.evaluate(() => { window.__failLib = true; });
  const pre = await t.readDB();
  await choose(f24);
  await start();
  await attention();
  H.ok(/could not be saved/.test(await page.locator('#auto-attention').innerText()) && /Nothing was changed/.test(await page.locator('#auto-attention').innerText()), 'a batch that cannot be written stops the import and says nothing changed');
  H.ok(await t.readDB() === pre && await t.cards() === left.books.length, 'the library is exactly as it was');
  await page.waitForTimeout(300);
  let jj = (await journal())[0];
  H.ok(jj.batches.length === 1 && jj.batches[0].aborted === true && !jj.batches[0].committedAt, 'the journal marks that batch aborted, not committed');
  await page.evaluate(() => { window.__failLib = false; });
  await btn('Retry').click();
  await finished();
  bs = await t.readBooks();
  H.ok(bs.length === left.books.length + 24 && new Set(sourceNames(bs)).size === 24 && sourceNames(bs).length === 24, 'Retry carried on, and each of the 24 files is in exactly once');
  await page.click('#import-cancel');

  await fresh(left, 7000);
  await page.evaluate(() => { window.__failJournal = v => v.batches.length === 2 && !v.batches[1].committedAt && !v.batches[1].aborted; });
  await choose(many('j', 24, vol));
  await start();
  await attention();
  H.ok(/progress record could not be written/.test(await page.locator('#auto-attention').innerText()), 'if the journal cannot record the next batch, the batch is not written');
  const partial = (await t.readBooks()).length - left.books.length;
  H.ok(partial >= 2 && partial < 24, 'only the first batch is in the library (' + partial + ')');
  await page.evaluate(() => { window.__failJournal = null; });
  await btn('Retry').click();
  await finished();
  H.ok((await t.readBooks()).length === left.books.length + 24, 'after Retry all 24 are saved');
  await page.click('#import-cancel');

  await fresh(left, 7000);
  await page.evaluate(() => { window.__failJournal = v => v.batches.length === 1 && !!v.batches[0].committedAt; });
  await choose(many('k', 24, vol));
  await start();
  await attention();
  H.ok(/saved to your library, but the import’s progress record could not be updated/.test(await page.locator('#auto-attention').innerText()) && (await t.readBooks()).length > left.books.length, 'a saved batch whose record could not be updated says so: the books are safe');
  await page.evaluate(() => { window.__failJournal = null; });
  await btn('Retry').click();
  await finished();
  bs = await t.readBooks();
  H.ok(bs.length === left.books.length + 24 && new Set(sourceNames(bs)).size === 24, 'it carries on without importing that batch again');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('the library changed outside the import');
  await fresh(left, 1500);
  await choose(many('c', 120, small));
  await start();
  await page.waitForFunction(() => /Saved ([1-9]|\d\d) book/.test(document.querySelector('#auto-counts').textContent));
  await page.click('#auto-pause');
  await page.waitForFunction(() => /^Paused/.test(document.querySelector('#auto-state').textContent));
  // An unrelated edit, made the way a person would, in a book that was already here.
  // The window is modal, so a change like this has to arrive some other way; a click sent straight to the card stands in for it.
  await page.evaluate(title => { [...document.querySelectorAll('.book-card')].find(c => c.textContent.includes(title)).click(); }, left.books[0].title);
  await page.waitForSelector('#editor');
  await page.evaluate(() => { const e = document.querySelector('#editor'); e.focus(); const r = document.createRange(); r.selectNodeContents(e); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.execCommand('insertText', false, ' UNRELATED-EDIT'); });
  await page.waitForTimeout(1700);
  await page.evaluate(() => { location.hash = '#/'; });
  await page.waitForSelector('.book-card');
  H.ok(/UNRELATED-EDIT/.test(await t.readDB()), 'the edit was saved while the import was paused');
  await page.click('#auto-pause');
  await attention();
  const chg = await page.locator('#auto-attention').innerText();
  H.ok(/Your library has changed since this import last saved/.test(chg) && /fresh one/.test(chg), 'on the next write the import notices and asks for a fresh recovery file');
  H.ok(await btn('Continue').isDisabled(), 'Continue waits for that file');
  const downloadsBefore = downloads.length;
  const rec2 = await (async () => { const [dl] = await Promise.all([page.waitForEvent('download'), btn('Download recovery file').click()]); await page.check('#auto-attention .import-confirm input'); return t.libraryOf(fs.readFileSync(await dl.path(), 'utf8')); })();
  H.ok(JSON.stringify(rec2).includes('UNRELATED-EDIT') && rec2.books.length > left.books.length, 'the new recovery file includes the edit and the books saved so far');
  await btn('Continue').click();
  await finished();
  bs = await t.readBooks();
  H.ok(bs.length === left.books.length + 120 && /UNRELATED-EDIT/.test(JSON.stringify(bs.slice(0, left.books.length))), 'it finished, and the edit is still there (' + bs.length + ' books, edit found ' + (JSON.stringify(bs).match(/UNRELATED-EDIT/g) || []).length + 'x)');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('pausing and leaving the window open to the library');
  await fresh(left, 1500);
  const f90 = many('o', 90, small);
  await choose(f90);
  await start();
  await page.waitForFunction(() => /Saved ([1-9]|\d\d) book/.test(document.querySelector('#auto-counts').textContent));
  H.ok(await page.locator('#auto-leave').isHidden(), 'the leave button is not offered while it is running');
  await page.click('#auto-pause');
  await page.waitForFunction(() => /^Paused/.test(document.querySelector('#auto-state').textContent));
  await page.click('#auto-leave');
  await page.waitForSelector('#import-notice:not([hidden])');
  H.ok(/is paused/.test(await page.locator('#import-notice').innerText()) && await page.locator('#auto-modal').evaluate(e => e.hidden), '"Close, continue later" frees the app and leaves the paused import to resume from the library page');
  const heldAt = (await t.readBooks()).length - left.books.length;
  await page.locator('.book-card', { hasText: left.books[0].title }).first().click();
  await page.waitForSelector('#editor');
  H.ok(heldAt > 0 && heldAt < 90, 'the library can be opened and used meanwhile (' + heldAt + ' of 90 saved)');
  await page.click('#btn-back'); await page.waitForSelector('.book-card');
  await page.click('#import-notice >> text=/^Resume/');
  await page.setInputFiles('#resume-file', f90);
  await page.waitForFunction(() => /files chosen/.test(document.querySelector('#import-body').textContent));
  await lowerCaps(1500); await start(); await finished();
  bs = await t.readBooks();
  H.ok(bs.length === left.books.length + 90 && new Set(sourceNames(bs)).size === 90, 'resuming from the notice finishes the other files, each in once');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('an interruption, and a resume that cannot import anything twice');
  // (a) the commit mark was lost: the books are in the library, the journal says "intent".
  await fresh(left, 7000);
  const f24b = many('r', 24, vol);
  await page.evaluate(() => { window.__failJournal = v => v.batches.length === 2 && !!v.batches[1].committedAt; });
  await choose(f24b);
  await start();
  await attention();
  const mid = (await t.readBooks()).length - left.books.length;
  H.ok(mid >= 4, 'two batches are in the library (' + mid + ' books) but the journal never got the second commit mark');
  jj = (await journal())[0];
  H.ok(jj.batches.length === 2 && !jj.batches[1].committedAt, 'the journal holds an intent with no commit mark');
  await page.reload(); await page.waitForSelector('.book-card'); await installHooks();
  await page.waitForSelector('#import-notice:not([hidden])');
  const note = await page.locator('#import-notice').innerText();
  H.ok(/did not finish/.test(note) && /saved so far/.test(note), 'on the next visit the library says an import did not finish: ' + note.split('\n')[0]);
  await page.click('#import-notice >> text=/^Resume/');
  await page.waitForFunction(() => /Resume import/.test(document.querySelector('#import-title').textContent));
  H.ok(await page.locator('#import-apply').isDisabled(), 'resuming needs the files chosen again');
  await page.setInputFiles('#resume-file', f24b);
  await page.waitForFunction(() => /files chosen/.test(document.querySelector('#import-body').textContent));
  H.ok(/files still to do were found/.test(await page.locator('#import-body').innerText()), 'the chosen files are matched to the record');
  H.ok(await page.locator('#import-apply').isDisabled(), 'and a new recovery file is required, because the library has changed since');
  const rec3 = await t.recover();
  H.ok(rec3.books.length === left.books.length + mid, 'it holds the library as it is now');
  await page.click('#import-apply');
  await lowerCaps(7000);
  await finished();
  bs = await t.readBooks();
  H.ok(bs.length === left.books.length + 24 && sourceNames(bs).length === 24 && new Set(sourceNames(bs)).size === 24, 'all 24 are in, each exactly once: the batch whose mark was lost was recognised, not repeated');
  jj = (await journal())[0];
  H.ok(jj.state === 'finished' && jj.saved === 24 && jj.batches.every(b => b.committedAt || b.aborted), 'the journal ends finished, with every checkpoint settled');
  H.ok(/24 files selected, 24 accounted for/.test(await page.locator('#import-body').innerText()) && await recon('Saved to library') === 24, 'the final report accounts for all 24, including those saved before the interruption');
  await page.click('#import-cancel');
  H.ok(await page.locator('#import-notice').evaluate(e => e.hidden), 'the notice is gone');

  // (b) the tab goes away while it is running.
  await fresh(left, 1500);
  const f60 = many('s', 60, small);
  await choose(f60);
  await start();
  await page.waitForFunction(() => /Saved ([5-9]|\d\d) book/.test(document.querySelector('#auto-counts').textContent));
  await page.reload(); await page.waitForSelector('.book-card');
  const atCrash = (await t.readBooks()).length - left.books.length;
  H.ok(atCrash >= 5 && atCrash < 60, 'the page was reloaded mid-run with ' + atCrash + ' of 60 saved, and they are still saved');
  await page.waitForSelector('#import-notice:not([hidden])');
  await page.click('#import-notice >> text=/^Resume/');
  await page.setInputFiles('#resume-file', f60);
  await page.waitForFunction(() => /files chosen/.test(document.querySelector('#import-body').textContent));
  await t.recover();
  await lowerCaps(1500);
  await page.click('#import-apply');
  await finished();
  bs = await t.readBooks();
  H.ok(bs.length === left.books.length + 60 && new Set(sourceNames(bs)).size === 60, 'all 60 are in, each once, after the interruption');
  await page.click('#import-cancel');

  // (c) only some of the files are chosen again.
  await fresh(left, 1500);
  const f30 = many('h', 30, small);
  await choose(f30);
  await start();
  await page.waitForFunction(() => /Saved ([4-9]|\d\d) book/.test(document.querySelector('#auto-counts').textContent));
  await page.reload(); await page.waitForSelector('.book-card');
  await page.waitForSelector('#import-notice:not([hidden])');
  await page.click('#import-notice >> text=/^Resume/');
  await page.setInputFiles('#resume-file', f30.slice(0, 20));
  await page.waitForFunction(() => /files chosen/.test(document.querySelector('#import-body').textContent));
  await t.recover(); await lowerCaps(1500);
  await page.click('#import-apply');
  await finished();
  H.ok(/30 files selected, 30 accounted for/.test(await page.locator('#import-body').innerText()), 'with only 20 of 30 chosen again, all 30 are still accounted for');
  const pend = await recon('Pending conversion'), savedAll = await recon('Saved to library');
  H.ok(pend > 0 && pend + savedAll === 30 && /Not chosen again/.test(await page.locator('.inv-table tbody tr', { hasText: 'h030.md' }).locator('.inv-detail').innerText()), 'the ones not chosen wait, and say why (' + pend + ' waiting, ' + savedAll + ' saved)');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('rollback removes this import’s books and nothing else');
  await fresh(left, 7000);
  await run(many('b', 12, vol));
  const afterImport = await t.readDB();
  const importedIds = (await t.readBooks()).slice(left.books.length).map(b => b.id);
  await page.click('#import-cancel');
  // Edit one of the imported books, and one that was here before, the way a person would.
  const typeInto = async title => {
    await page.locator('.book-card:not(.book-card-new)', { hasText: title }).first().click();
    await page.waitForSelector('#editor');
    await page.locator('#editor').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' LATER-EDIT');
    await page.waitForTimeout(1700);
    await page.click('#btn-back'); await page.waitForSelector('.book-card');
  };
  await typeInto('Volume 5');
  await typeInto(left.books[0].title);
  const edited = await t.readDB();
  H.ok(/LATER-EDIT/.test(JSON.stringify((await t.readBooks()).find(b => b.title === 'Volume 5'))), 'a book from the import was edited afterwards');
  await page.click('#btn-import-history');
  await page.waitForSelector('.hist-row');
  H.ok(/12 files/.test(await page.locator('.hist-row').first().innerText()) && /finished/.test(await page.locator('.hist-row').first().innerText()), 'Import history lists the session');
  await page.click('.hist-row >> text=Roll back');
  await page.waitForFunction(() => /will be removed/.test(document.querySelector('#import-body').textContent));
  const rb = await page.locator('#import-body').innerText();
  H.ok(/11 books will be removed/i.test(rb) && /1 book will be kept/i.test(rb) && /Volume 5/.test(rb.split(/will be kept/i)[1] || ''), 'the preview: 11 removed, the edited one kept :: ' + rb.replace(/\s+/g, ' ').slice(0, 700));
  H.ok(await page.locator('#import-apply').isDisabled(), 'rolling back needs a fresh recovery file first');
  const rec4 = await t.recover();
  H.ok(rec4.books.length === left.books.length + 12 && JSON.stringify(rec4).includes('LATER-EDIT'), 'it holds the library as it is now, edits included');
  await page.click('#import-apply');
  await page.waitForFunction(() => /removed/.test(document.querySelector('#import-body').textContent));
  const rolled = await t.readBooks();
  H.ok(rolled.length === left.books.length + 1 && rolled.filter(b => importedIds.includes(b.id)).map(b => b.title).join() === 'Volume 5', '11 imported books are gone; the edited one stays');
  H.ok(JSON.stringify(rolled.slice(0, left.books.length)).includes('LATER-EDIT') && rolled.slice(0, left.books.length).map(b => b.id).join() === left.books.map(b => b.id).join(), 'every book that was here before is untouched, including the one edited since');
  await page.click('#import-cancel');
  jj = (await journal())[0];
  H.ok(jj.state === 'rolledback' && /11 books removed, 1 kept/.test(jj.note) && jj.entries.filter(e => e.rolledBack).length === 11, 'the journal records it');
  await page.click('#btn-import-history'); await page.waitForSelector('.hist-row');
  H.ok(!(await page.locator('.hist-row >> text=Roll back').count()), 'a rolled-back session offers no second roll back');
  await page.click('#import-cancel');
  // Rolled back files are no longer in the library, so choosing them again imports them (no stale "duplicate").
  await run([path.join(dir, 'b005.md'), path.join(dir, 'b006.md')]);
  H.ok(await recon('Duplicate') === 1 && await recon('Saved to library') === 1, 'choosing the files again: the kept (edited) book is still recognised as a duplicate; the removed ones import afresh (dup ' + await recon('Duplicate') + ', saved ' + await recon('Saved to library') + ')');
  await page.click('#import-cancel');

  // Straight from the closing report.
  await fresh(left, 7000);
  await run(many('z', 6, vol));
  H.ok(await page.locator('#import-apply').isVisible() && /Roll back this import/.test(await page.locator('#import-apply').innerText()), 'the closing report offers the roll back');
  await page.click('#import-apply');
  await page.waitForFunction(() => /will be removed/.test(document.querySelector('#import-body').textContent));
  await t.recover(); await page.click('#import-apply');
  await page.waitForFunction(() => /6 books removed/.test(document.querySelector('#import-body').textContent));
  H.ok((await t.readBooks()).length === left.books.length && JSON.stringify((await t.readBooks()).map(b => b.id)) === JSON.stringify(left.books.map(b => b.id)), 'six removed; the library is as it was');
  await page.click('#import-cancel');

  H.section('history: report and delete');
  await page.click('#btn-import-history'); await page.waitForSelector('.hist-row');
  const [rep] = await Promise.all([page.waitForEvent('download'), page.click('.hist-row >> text=Download report')]);
  const csv = fs.readFileSync(await rep.path(), 'utf8');
  H.ok(/z001\.md/.test(csv) && !/Distinct sentence/.test(csv), 'the report lists the files and holds no writing');
  await page.click('.hist-row >> text=Delete record');
  await page.waitForFunction(() => /No automatic imports yet/.test(document.querySelector('#import-body').textContent));
  H.ok((await journal()).filter(r => /z001/.test(JSON.stringify(r))).length === 0 && (await t.readBooks()).length === left.books.length, 'deleting a record removes only the record');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('a long selection');
  await fresh(left, 2500);
  const f150 = many('L', 150, small);
  const t0 = Date.now();
  await run(f150);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  bs = await t.readBooks();
  jj = (await journal())[0];
  H.ok(bs.length === left.books.length + 150 && new Set(sourceNames(bs)).size === 150, '150 files in ' + jj.batches.length + ' batches (' + secs + ' s), each in once');
  H.ok(jj.batches.length >= 30 && jj.batches.every(b => b.committedAt) && /24 books/.test('24 books') && jj.entries.length === 150, 'one checkpoint per batch, every one committed');
  console.log('  INFO  journal record for 150 files: ' + Math.round(JSON.stringify(jj).length / 1024) + ' KB');
  H.ok(await recon('Saved to library') === 150, 'the report accounts for all 150');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('no progress record available: only manual review is offered');
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = function (name) {
      if (name === 'rebelArchivesImports') { const req = {}; setTimeout(() => { req.error = new Error('denied'); req.onerror && req.onerror({ target: req }); }, 0); return req; }
      return open.apply(indexedDB, arguments);
    };
  });
  await page.reload(); await page.waitForSelector('.book-card');
  await page.setInputFiles('#import-file', many('u', 3, vol));
  await page.waitForFunction(() => /How to import/.test(document.querySelector('#import-title').textContent));
  await page.waitForFunction(() => document.querySelector('input[name=setup-mode][value=auto]').disabled);
  H.ok(/cannot be opened here/.test(await page.locator('#import-body').innerText()) && await page.locator('input[name=setup-mode][value=manual]').isChecked() && await page.locator('#import-apply').isEnabled(), 'it says so, and offers “Review each batch” instead of starting something it cannot record');
  await page.click('#import-cancel');

  H.section('overall');
  H.ok(requests.length === 0, 'no network request at any point: ' + requests.slice(0, 3));
  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.slice(0, 4).join(' | ') : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
