/* Import sessions (D-022): statuses, the searchable file list, editable titles, "Save batch and continue",
   converted-versus-saved, standalone pictures, provenance and duplicates across sessions, the shrinking
   memory budget, the manifest, and the closing reconciliation.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/batches.browser.js
   Synthetic files only. Headless Chromium on Linux: nothing here says anything about iPad Safari. */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const H = require('./helpers.js');
const D = require('../fixtures/make-docx.js');
const { left } = require('../fixtures/synthetic-libraries.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batches-'));
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };
const para = n => ('Distinct sentence number ' + n + ' about the archive and its odd habits. ').repeat(45);   // ~2.9 kB of text
const vol = n => '# Volume ' + n + '\n\n## Part A\n\n' + para(n) + '\n';
const estimate = lib => lib.books.reduce((n, b) => n + 1024 + (typeof b.cover === 'string' ? b.cover.length : 0) +
  b.chapters.reduce((m, c) => m + 64 + c.content.length + c.title.length, 0), 1024);   // the app's estimateLibraryBytes

(async () => {
  const t = await H.start(), page = t.page;
  const requests = [];
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) requests.push(r.url()); });

  const rx = n => new RegExp('^' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  const rowOf = name => page.locator('.inv-table tbody tr', { has: page.locator('.inv-file', { hasText: rx(name) }) });
  const statusOf = async name => (await rowOf(name).locator('.st').innerText()).trim();
  const detailOf = async name => (await rowOf(name).locator('.inv-detail').innerText()).trim();
  const chip = async label => Number(((await page.locator('.batch-chip', { hasText: label }).first().innerText().catch(() => '')).match(/(\d+)\s*$/) || [])[1] || 0);
  // The closing summary is a table, not chips.
  const recon = async label => Number((await page.locator('.recon tbody tr', { has: page.locator('.st', { hasText: label }) }).first().locator('td').nth(1).innerText().catch(() => '0')) || 0);
  const title = () => page.locator('#import-title').innerText();
  const pick = async files => { await page.setInputFiles('#import-file', files); await page.waitForFunction(() => !document.querySelector('#import-modal').hidden, null, { timeout: 120000 }); await t.setupManual(); await page.waitForFunction(() => document.querySelector('#progress-modal').hidden); };
  const lowerCaps = (cap, ceiling) => page.evaluate(([c, e]) => { const L = RebelBatch.LIMITS; L.batchCap = c; L.floor = 1000; L.ceiling = e; }, [cap, ceiling]);
  // Save the batch on screen and wait for the next screen (another batch, or the closing summary).
  const saveAndWait = async () => {
    const old = await title();
    const rec = await t.recover();
    await page.click('#import-apply');
    await page.waitForFunction(o => !document.querySelector('#import-modal').hidden && document.querySelector('#import-title').textContent !== o, old, { timeout: 120000 });
    return rec;
  };
  const finished = async () => page.waitForFunction(() => /every file accounted for/.test(document.querySelector('#import-title').textContent), null, { timeout: 60000 });
  const reopen = async lib => { await t.open(lib); };

  /* ---------------------------------------------------------------- */
  H.section('one selection, saved in batches, the picker opened once');
  const E0 = estimate(left);
  await t.open(left);
  const SEVEN = []; for (let n = 1; n <= 7; n++) SEVEN.push(write('vol-' + n + '.md', vol(n)));
  const hashes = SEVEN.map(sha);
  // Test-only: shrink the cap so seven small files need several batches. The real cap is asserted separately below.
  await page.evaluate(() => { window.__realCap = RebelBatch.LIMITS.batchCap; });
  await lowerCaps(7000, E0 + 15000);
  const before = await t.readDB();
  await pick(SEVEN);
  const sizes = [];
  let t1 = await title();
  H.ok(/Import 7 files · batch 1/.test(t1), 'the first batch is announced: ' + t1);
  sizes.push(await chip('Ready for import'));
  const waiting1 = await chip('Pending conversion');
  H.ok(sizes[0] >= 2 && sizes[0] <= 3 && sizes[0] + waiting1 === 7, 'only part of the selection is converted at a time (' + sizes[0] + ' ready, ' + waiting1 + ' waiting)');
  H.ok(/still waiting\. After you save this batch they are converted automatically/.test(await page.locator('#import-body').innerText()), 'the dialog says the rest follows without choosing files again');
  H.ok(new RegExp('Save ' + sizes[0] + ' books and continue').test(await page.locator('#import-apply').innerText()), 'the button says Save N books and continue');
  H.ok((await statusOf('vol-1.md')) === 'Ready for import (not saved yet)' && (await statusOf('vol-7.md')) === 'Pending conversion', 'converted is "ready", not "saved"; unconverted is "pending"');
  H.ok(await t.readDB() === before, 'nothing is written yet');
  const rec1 = await saveAndWait();
  H.ok(rec1.books.length === left.books.length, 'the first recovery file is the library as it was');

  // Batches 2.. : each needs its own fresh recovery file, because the library has changed.
  let batchNo = 2;
  while (!/every file accounted for/.test(await title())) {
    H.ok(new RegExp('batch ' + batchNo + '$').test(await title()), 'batch ' + batchNo + ' opened by itself, without the file picker: ' + await title());
    if (batchNo === 2) {
      H.ok((await statusOf('vol-1.md')) === 'Saved to library', 'earlier files now say "Saved to library"');
      H.ok(await page.locator('#import-apply').isDisabled(), 'saving this batch waits for a new recovery file (the library changed)');
    }
    sizes.push(await chip('Ready for import'));
    const rec = await saveAndWait();
    if (batchNo === 2) H.ok(rec.books.length === left.books.length + sizes[0], 'the second recovery file includes the first batch (' + rec.books.length + ' books)');
    batchNo++;
  }
  await finished();
  H.ok(sizes.reduce((a, b) => a + b, 0) === 7 && sizes.length >= 3, 'every file was converted once across ' + sizes.length + ' batches: ' + sizes.join(' + '));
  H.ok(sizes.slice(1).every(n => n === 1), 'the budget shrank as the library grew: later batches held one file each (' + sizes.join(', ') + ')');
  const books1 = await t.readBooks();
  H.ok(books1.length === left.books.length + 7, 'all seven are in the library');
  H.ok(JSON.stringify(books1.slice(0, left.books.length)) === JSON.stringify(JSON.parse(before).books), 'the existing books are untouched');
  H.ok(/7 files selected, 7 accounted for/.test(await page.locator('#import-body').innerText()) && await recon('Saved to library') === 7, 'the closing summary accounts for all seven');
  H.ok(SEVEN.every((f, i) => sha(f) === hashes[i]), 'the source files are byte-identical afterwards');
  H.ok(await page.evaluate(() => window.__realCap === 96 * 1048576), 'the real safeguard was 96 MiB throughout (only this test lowered it)');
  const added = books1.slice(left.books.length);
  H.ok(added.every((b, i) => b.sources && b.sources.length === 1 && b.sources[0].name === 'vol-' + (i + 1) + '.md' && b.sources[0].sha256 === hashes[i] && /^[0-9a-f]{64}$/.test(b.sources[0].contentSha256) && b.sources[0].size > 0 && b.sources[0].importedAt > 0), 'each book records its source file name, size and both fingerprints');
  H.ok(new Set(added.map(b => b.sources[0].session)).size === 1, 'all seven record the same import session');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('the same files again, in a new session: duplicates, never overwritten');
  await page.reload(); await page.waitForSelector('.book-card');
  const savedJSON = await t.readDB();
  // Same text, different bytes: a re-export with extra blank lines.
  const copy = write('vol-3 copy.md', vol(3) + '\n\n\n');
  const fresh = write('vol-8.md', vol(8));
  await pick([...SEVEN, copy, fresh]);
  H.ok(/Import 9 files/.test(await title()), '9 files are listed');
  H.ok(await chip('Duplicate') === 8 && await chip('Ready for import') === 1, 'seven re-selected files and the re-exported copy are duplicates, the new one is ready');
  H.ok(/The same file was imported before, as "Volume 2"/.test(await detailOf('vol-2.md')), 'a duplicate says what it matches: ' + await detailOf('vol-2.md'));
  H.ok(/same content was imported before|All of its text is already/.test(await detailOf('vol-3 copy.md')), 'different bytes with the same text are caught by content: ' + await detailOf('vol-3 copy.md'));
  H.ok(await page.locator('.inv-table tbody input[type=checkbox]:checked').count() === 1, 'only the genuinely new file is ticked');
  H.ok(await t.readDB() === savedJSON, 'nothing was written');

  H.section('search and filter the list');
  await page.fill('.inv-search', 'copy');
  H.ok(await page.locator('.inv-table tbody tr:not([hidden])').count() === 1 && /Showing 1 of 9 files/.test(await page.locator('.inv-count').innerText()), 'searching narrows the list and says how many: ' + await page.locator('.inv-count').innerText());
  await page.fill('.inv-search', '');
  await page.selectOption('.inv-filter', 'duplicate');
  H.ok(await page.locator('.inv-table tbody tr:not([hidden])').count() === 8, 'filtering by status shows only that status');
  await page.fill('.inv-search', 'vol-5');
  H.ok(await page.locator('.inv-table tbody tr:not([hidden])').count() === 1, 'search and filter combine');
  await page.fill('.inv-search', ''); await page.selectOption('.inv-filter', '');
  H.ok(await page.locator('.inv-table tbody tr:not([hidden])').count() === 9, 'clearing both shows everything');
  await page.fill('.inv-search', 'archive and its odd');
  H.ok(await page.locator('.inv-table tbody tr:not([hidden])').count() === 0, 'search covers names, titles and reasons only, never the manuscript text');
  await page.fill('.inv-search', '');

  H.section('titles: original name beside the proposal, edit one, reset one, reset all');
  const input = n => rowOf(n).locator('.inv-input');
  H.ok(await input('vol-8.md').inputValue() === 'Volume 8' && await rowOf('vol-8.md').locator('.inv-file').innerText() === 'vol-8.md', 'the file name and the proposed title are shown side by side');
  await input('vol-8.md').fill('The Eighth, renamed');
  await input('vol-8.md').dispatchEvent('change');
  H.ok(/The Eighth, renamed\s+←\s+vol-8\.md/.test(await page.locator('.import-titles').innerText()), 'the preview shows the new title next to its file');
  await rowOf('vol-8.md').locator('.inv-reset').click();
  H.ok(await input('vol-8.md').inputValue() === 'vol-8', 'the ↺ button puts that file’s name back as its title');
  await input('vol-8.md').fill('The Eighth, renamed'); await input('vol-8.md').dispatchEvent('change');
  await rowOf('vol-2.md').locator('input[type=checkbox]').check();
  H.ok((await statusOf('vol-2.md')) === 'Ready for import (not saved yet)' && /anyway, as a new book/.test(await detailOf('vol-2.md')), 'a duplicate can be imported anyway, only by ticking it, and says it will be a new book');
  await page.click('text=Use file names as titles');
  H.ok(await input('vol-8.md').inputValue() === 'vol-8' && await input('vol-2.md').inputValue() === 'vol-2', 'one button resets every title to its file name');
  await input('vol-8.md').fill('The Eighth, renamed'); await input('vol-8.md').dispatchEvent('change');

  H.section('the manifest: every file, fingerprints, no manuscript text');
  const [csvDl] = await Promise.all([page.waitForEvent('download'), page.click('text=Download list (CSV)')]);
  const csv = fs.readFileSync(await csvDl.path(), 'utf8');
  const [jsonDl] = await Promise.all([page.waitForEvent('download'), page.click('text=Download list (JSON)')]);
  const man = JSON.parse(fs.readFileSync(await jsonDl.path(), 'utf8'));
  H.ok(/^rebel-archives-import-manifest-\d{4}-\d\d-\d\d\.csv$/.test(csvDl.suggestedFilename()) && /\.json$/.test(jsonDl.suggestedFilename()), 'downloads are named as manifests: ' + csvDl.suggestedFilename());
  H.ok(csv.charCodeAt(0) === 0xFEFF && csv.trim().split('\r\n').length === 10 && /file_sha256/.test(csv.split('\r\n')[0]), 'the CSV has a header and one line per file (9 + header)');
  H.ok(man.selected === 9 && man.files.length === 9 && man.accountedFor === true, 'the JSON lists all nine and says they are accounted for');
  H.ok(man.files.filter(f => f.status === 'duplicate').length === 7 && man.files.filter(f => f.status === 'ready').length === 2, 'statuses match the screen (one forced duplicate counts as ready)');
  H.ok(man.files.find(f => f.file_name === 'vol-8.md').file_sha256 === sha(fresh) && man.files.find(f => f.file_name === 'vol-8.md').proposed_title === 'Volume 8' && man.files.find(f => f.file_name === 'vol-8.md').book_title === 'The Eighth, renamed', 'fingerprint, proposed title and edited title are recorded');
  H.ok(!/Distinct sentence/.test(csv) && !/Distinct sentence/.test(JSON.stringify(man)), 'no manuscript text is in either manifest');

  // A download the browser cannot start used to throw from the click handler and show nothing (a real-device report, D-024).
  await page.evaluate(() => { window.__c = URL.createObjectURL; URL.createObjectURL = function () { throw new Error('blocked by the browser'); }; });
  await page.click('text=Download list (CSV)');
  H.ok(/could not be started \(Error: blocked by the browser\)/.test(await page.locator('#import-status').innerText()), 'a list that cannot be downloaded says so on the page');
  await page.evaluate(() => { URL.createObjectURL = window.__c; });
  const [csvAgain] = await Promise.all([page.waitForEvent('download'), page.click('text=Download list (CSV)')]);
  H.ok(/Your browser was asked to download rebel-archives-import-manifest-.*\.csv \(\d+ KB\)/.test(await page.locator('#import-status').innerText()) && !!csvAgain, 'and when it works it says what was requested, not that it arrived');

  H.section('saving a forced duplicate appends; nothing existing changes');
  const rec3 = await t.recover();
  await page.click('#import-apply'); await finished();
  const books2 = await t.readBooks();
  H.ok(books2.length === books1.length + 2, 'two books were added: the new file and the forced duplicate');
  H.ok(JSON.stringify(books2.slice(0, books1.length)) === JSON.stringify(books1), 'every existing book is byte-identical: nothing was overwritten, merged or renamed');
  H.ok(books2[books2.length - 1].title === 'The Eighth, renamed' && books2.filter(b => b.title === 'Volume 2').length === 1 && books2.filter(b => b.title === 'vol-2').length === 1 && books2.filter(b => b.sources && b.sources[0].name === 'vol-2.md').length === 2, 'the edited title was saved, and the forced duplicate is a separate book that shares the first one’s fingerprint');
  H.ok(rec3.books.length === books1.length, 'the recovery file held the library before this save');
  H.ok(/9 files selected, 9 accounted for/.test(await page.locator('#import-body').innerText()) && await recon('Saved to library') === 2 && await recon('Duplicate') === 7, 'the summary: 2 saved, 7 duplicates');
  await page.click('#import-cancel');

  H.section('duplicates are still recognised after a reload (provenance is stored)');
  await page.reload(); await page.waitForSelector('.book-card');
  await t.choose('vol-1.md', vol(1));
  H.ok(/already imported|was imported before/.test(await page.locator('#import-body .compare-warning').first().innerText()) && /Import from vol-1\.md/.test(await title()), 'a single file chosen alone is checked too, and the person is told (the import is still theirs to make): ' + (await page.locator('#import-body .compare-warning').first().innerText()).slice(0, 90));
  H.ok(await page.locator('#import-apply').isDisabled(), 'and it still waits for the recovery file');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('standalone pictures, PDF and EPUB: listed, never imported or assigned');
  const base = await t.readDB();
  const png = write('cover-a.png', D.png(20, 30, [10, 120, 200]));
  const pics = [png, write('cover-b.jpg', 'jpeg bytes'), write('cover-c.jpeg', 'jpeg bytes 2'), write('cover-d.webp', 'webp bytes'),
    write('book.epub', 'PK'), write('scan.pdf', '%PDF-1.4'), write('=evil().md', vol(30)), write('+plus.md', vol(31))];
  await pick(pics);
  H.ok(await chip('Image (not imported)') === 4 && await chip('Unsupported format') === 2 && await chip('Ready for import') === 2, '4 pictures, 2 unsupported documents and 2 readable ones, counted apart');
  H.ok((await statusOf('cover-d.webp')) === 'Image (not imported)' && /Nothing was imported or assigned/.test(await detailOf('cover-d.webp')), 'WebP is recognised, and says nothing was assigned');
  H.ok(/PDF import is planned/.test(await detailOf('scan.pdf')) && /EPUB import is planned/.test(await detailOf('book.epub')), 'PDF and EPUB are named as planned, not as broken');
  H.ok(await rowOf('cover-a.png').locator('input[type=checkbox]').count() === 1 && await rowOf('cover-a.png').locator('input[type=checkbox]').isHidden(), 'a picture has no save tick');
  const [csv2] = await Promise.all([page.waitForEvent('download'), page.click('text=Download list (CSV)')]).then(async ([d]) => [fs.readFileSync(await d.path(), 'utf8')]);
  H.ok(/,"'=evil\(\)\.md"|,'=evil\(\)\.md/.test(csv2) && /,'\+plus\.md/.test(csv2), 'file names that would run as spreadsheet formulas are neutralised in the CSV');
  H.ok(/,image,image,/.test(csv2) || (csv2.match(/image/g) || []).length >= 8, 'the CSV records pictures as their own kind');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === base, 'closing the list changed nothing: no book, no cover, no stored picture');

  await pick(pics);
  await t.recover(); await page.click('#import-apply'); await finished();
  const books3 = await t.readBooks();
  H.ok(books3.length === books2.length + 2 && books3.every(b => b.cover === undefined || books2.some(o => o.id === b.id && o.cover === b.cover)), 'the two documents were saved; no picture became a book or a cover');
  H.ok(await recon('Image (not imported)') === 4 && await recon('Unsupported format') === 2 && await recon('Saved to library') === 2 && /8 files selected, 8 accounted for/.test(await page.locator('#import-body').innerText()), 'the closing summary keeps pictures, unsupported files and saved books apart');
  const [mj] = await Promise.all([page.waitForEvent('download'), page.click('text=Download list (JSON)')]);
  const manifest2 = JSON.parse(fs.readFileSync(await mj.path(), 'utf8'));
  H.ok(manifest2.files.filter(f => f.saved_book_id).length === 2 && manifest2.files.filter(f => f.status === 'image').length === 4, 'the manifest from the summary lists saved book ids and pictures');
  await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('cancelling between batches keeps what was saved and accounts for the rest');
  await reopen(left);
  await lowerCaps(7000, E0 + 15000);
  const more = []; for (let n = 40; n <= 46; n++) more.push(write('more-' + n + '.md', vol(n)));
  await pick(more);
  const firstBatch = await chip('Ready for import');
  await saveAndWait();
  H.ok(/batch 2/.test(await title()), 'the second batch is on screen');
  await page.click('#import-cancel');
  await finished();
  const cancelled = await t.readBooks();
  H.ok(cancelled.length === left.books.length + firstBatch, 'the first batch stays saved (' + firstBatch + ' books)');
  H.ok(await recon('Saved to library') === firstBatch && await recon('Pending conversion') === 7 - firstBatch && /7 files selected, 7 accounted for/.test(await page.locator('#import-body').innerText()), 'the rest are reported as pending (never reached), all seven accounted for');
  H.ok(/Not processed: you stopped/.test(await detailOf('more-46.md')), 'and each says why');
  await page.click('#import-cancel');

  H.section('cancelling before anything is saved changes nothing');
  await reopen(left);
  const untouched = await t.readDB();
  await pick(more.slice(0, 2));
  t.dialogs.length = 0;
  await page.click('#import-cancel');
  H.ok(await t.readDB() === untouched && !(await t.modalOpen()) && t.dialogs.length === 0, 'no write, no leftover dialog, no alert');
  await page.keyboard.press('Escape');

  H.section('a failed save in the middle of a session');
  await reopen(left);
  await lowerCaps(7000, E0 + 15000);
  const pre = await t.readDB();
  await pick(more);
  await t.recover(); await t.breakWrites();
  await page.click('#import-apply');
  await page.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  await t.fixWrites();
  H.ok(await t.readDB() === pre && await t.cards() === left.books.length, 'storage and the screen are unchanged');
  H.ok(await chip('Saved to library') === 0 && (await statusOf('more-40.md')) === 'Ready for import (not saved yet)', 'nothing is reported as saved');
  await page.click('#import-apply');
  await page.waitForFunction(() => /batch 2/.test(document.querySelector('#import-title').textContent) || /accounted/.test(document.querySelector('#import-title').textContent));
  H.ok((await t.readBooks()).length > left.books.length, 'retrying in the same dialog saves, and the session carries on');
  await page.click('#import-cancel'); await page.waitForTimeout(100);
  if (!(await t.modalOpen()) === false) await page.click('#import-cancel');

  /* ---------------------------------------------------------------- */
  H.section('word files through the same list, mixed with text');
  await reopen(left);
  const w = [write('a.docx', D.ordinary(1, {})), write('b.docx', D.ordinary(1, {})), write('c.docx', D.ordinary(2, {})), write('d.md', vol(60))];
  await pick(w);
  H.ok((await statusOf('a.docx')) === 'Ready for import (not saved yet)' && (await statusOf('b.docx')) === 'Duplicate' && /same file appears earlier in this selection/.test(await detailOf('b.docx')), 'two identical Word files in one selection: the second is a duplicate of the first, by name');
  H.ok((await statusOf('c.docx')) === 'Ready for import (not saved yet)' && (await statusOf('d.md')) === 'Ready for import (not saved yet)', 'a different Word file and a Markdown file are ready');
  await page.click('#import-cancel');

  H.section('provenance survives import, restore paths and hostile input');
  await reopen(left);
  const carried = JSON.stringify({ title: 'Carried', chapters: [{ title: 'c', content: '<p>' + para(77) + '</p>' }],
    sources: [{ name: 'x.docx', size: '12', sha256: 'a'.repeat(64), contentSha256: 'zz', evil: '<script>window.__pwned=1</script>', importedAt: 5, session: 's' }] });
  await t.choose('carried.json', carried);
  await t.recover(); await t.applyAndWait();
  const cb = (await t.readBooks()).pop();
  H.ok(cb.title === 'Carried' && cb.sources.length === 1 && cb.sources[0].sha256 === 'a'.repeat(64) && cb.sources[0].name === 'x.docx', 'a book imported from a backup keeps its source record');
  H.ok(cb.sources[0].contentSha256 === '' && cb.sources[0].size === 12 && cb.sources[0].evil === undefined && !/<script/.test(JSON.stringify(cb.sources)), 'a damaged or hostile record is rebuilt field by field');
  await t.choose('plain.json', JSON.stringify({ title: 'Plain', chapters: [{ title: 'c', content: '<p>' + para(78) + '</p>' }] }));
  await t.recover(); await t.applyAndWait();
  H.ok((await t.readBooks()).pop().sources === undefined, 'a book with no source record gets no empty field');

  H.section('overall');
  H.ok(requests.length === 0, 'no network request at any point: ' + requests.slice(0, 3));
  H.ok(await page.evaluate(() => window.__pwned === undefined), 'nothing ran');
  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.slice(0, 3).join(' | ') : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
