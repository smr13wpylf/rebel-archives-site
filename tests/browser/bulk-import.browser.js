/* Bulk import: several Markdown / text / HTML files at once, each a new book.
   Reuses the import dialog, so the preview, recovery file and atomic write apply.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/bulk-import.browser.js */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const { left } = require('../fixtures/synthetic-libraries.js');

const FILES = {
  'chapter10.md': '# Tenth\n\n## Part A\n\nText of the tenth.\n\n## Part B\n\nMore of the tenth.\n',
  'chapter2.md': '# Second\n\n## Only part\n\nText of the second.\n',
  'chapter1.txt': 'Plain text with no headings at all.\n\nA second paragraph.\n',
  'notes.html': '<html><body><h1>From HTML</h1><h2>One</h2><p>HTML words.</p><h2>Two</h2><p>More words.</p><img src="x" onerror="window.__pwned=1"><script>window.__pwned=2</script></body></html>',
  'empty.md': '   \n',
  'backup.json': JSON.stringify({ version: 1, books: [] }),
  'photo.png': 'not really a picture',
  'archive.pdf': '%PDF-1.4 not text'
};
const write = (dir, name, content) => { const f = path.join(dir, name); fs.writeFileSync(f, content); return f; };
const pick = (t, names) => { t._seen = t.dialogs.length; return t.page.setInputFiles('#import-file', names.map(n => write(t.dir, n, FILES[n] !== undefined ? FILES[n] : 'Body of ' + n + '\n'))); };
const waitDialog = async t => { for (let i = 0; i < 100; i++) { if (await t.modalOpen() || t.dialogs.length > (t._seen || 0)) return; await t.page.waitForTimeout(50); } };

(async () => {
  const t = await H.start(), page = t.page;

  H.section('several files, one book each');
  await t.open(left);
  const before = await t.readDB();
  await pick(t, ['chapter10.md', 'chapter2.md', 'chapter1.txt', 'notes.html', 'empty.md', 'backup.json', 'photo.png', 'archive.pdf']);
  await waitDialog(t);
  H.ok(await t.modalOpen(), 'the import dialog opens');
  const body = await page.locator('#import-body').innerText();
  H.ok(/4 books found in 8 files/.test(body), 'four usable files are four books: ' + (body.match(/\d+ books? found[^.]*/) || [''])[0]);
  H.ok(/4 files not imported/.test(body), 'the other four are listed, not silently dropped');
  H.ok(/empty\.md: empty/.test(body) && /backup\.json: a backup file/.test(body) && /photo\.png: not a Word, Markdown, text or HTML file/.test(body) && /archive\.pdf: not supported yet/.test(body), 'each with its own reason');
  H.ok(await t.readDB() === before, 'nothing is written while the dialog is open');
  H.ok(await page.locator('#import-apply').isDisabled(), 'Import waits for the recovery file');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === before, 'cancelling writes nothing');

  H.section('apply, in natural file-name order');
  await pick(t, ['chapter10.md', 'chapter2.md', 'chapter1.txt', 'notes.html', 'empty.md']);
  await waitDialog(t);
  await t.recover();
  t.dialogs.length = 0;
  await t.applyAndWait();
  const after = await t.readBooks();
  const added = after.slice(left.books.length);
  H.ok(JSON.stringify(after.slice(0, left.books.length)) === JSON.stringify(JSON.parse(before).books), 'the existing books are untouched');
  H.ok(added.map(b => b.title).join('|') === 'chapter1|Second|Tenth|From HTML'.replace('chapter1', 'chapter1'), 'files go in as chapter1, chapter2, chapter10, then notes (not 1, 10, 2): ' + added.map(b => b.title).join(' | '));
  H.ok(added[2].chapters.length === 2 && added[1].chapters.length === 1 && added[3].chapters.length === 2, 'each is split into chapters on its headings like a single import (' + added.map(b => b.chapters.length).join(', ') + ')');
  H.ok(new Set(after.map(b => b.id)).size === after.length, 'every book has its own fresh id');
  H.ok(new Set(added.map(b => b.spine)).size > 1, 'the new books do not all share one spine colour');
  H.ok(t.dialogs.some(m => /Imported 4 books/.test(m)), 'success reported only after the write: ' + t.dialogs.join(' | '));
  H.ok(await page.evaluate(() => window.__pwned === undefined) && !added.some(b => b.chapters.some(c => /<script|onerror/i.test(c.content))), 'the hostile HTML file ran nothing and left no active markup');

  H.section('choosing which of them');
  await t.open(left);
  await pick(t, ['chapter10.md', 'chapter2.md', 'chapter1.txt']);
  await waitDialog(t);
  await t.mode('selected');
  H.ok(await page.locator('.import-pick input:checked').count() === 0 && await page.locator('#import-apply').isDisabled(), 'selection starts empty, so nothing is imported by accident');
  await page.locator('.import-pick input').nth(1).check();
  await t.recover(); await t.applyAndWait();
  const sel = await t.readBooks();
  H.ok(sel.length === left.books.length + 1 && sel[sel.length - 1].title === 'Second', 'only the ticked book was added');

  H.section('a failed write changes nothing');
  await t.open(left);
  const pre = await t.readDB();
  await pick(t, ['chapter10.md', 'chapter2.md']);
  await waitDialog(t);
  await t.recover(); await t.breakWrites();
  await page.click('#import-apply');
  await page.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  await t.fixWrites();
  H.ok(await t.readDB() === pre && await t.cards() === left.books.length, 'storage and the library on screen are unchanged');
  await page.click('#import-cancel');

  H.section('an empty library needs no recovery file; nothing usable is said plainly');
  await t.seed({ version: 1, settings: { theme: null }, books: [] }); await page.reload(); await page.waitForSelector('.book-card');
  await pick(t, ['chapter2.md', 'chapter1.txt']);
  await waitDialog(t);
  H.ok(/nothing to back up/.test(await page.locator('#import-body').innerText()) && await page.locator('#import-apply').isEnabled(), 'no recovery step for an empty library');
  await t.applyAndWait();
  H.ok((await t.readBooks()).length === 2, 'both imported');
  t.dialogs.length = 0;
  await pick(t, ['photo.png', 'backup.json']);
  await waitDialog(t);
  H.ok(t.dialogs.some(m => /Nothing could be imported from these 2 files/.test(m) && /photo\.png/.test(m)) && !(await t.modalOpen()), 'if none are usable it says why for each file and opens nothing');

  H.section('one file still works exactly as before');
  await t.open(left);
  await t.choose('single.md', '# Solo\n\n## A\n\nWords.\n');
  H.ok(await t.modalOpen() && /Import from single\.md/.test(await page.locator('#import-modal h2').innerText()), 'a single file opens the dialog titled with its own name');
  await page.click('#import-cancel');
  t.dialogs.length = 0;
  await t.choose('damaged.json', '{"books": [');
  H.ok(t.dialogs.some(m => /damaged/.test(m)), 'a single damaged backup still reports damage');

  H.section('sixty files, and the new storage');
  const many = Array.from({ length: 60 }, (_, i) => 'file' + String(i + 1) + '.md');
  many.forEach(n => { FILES[n] = '# Book ' + n + '\n\n## One\n\nWords in ' + n + '.\n'; });
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto(t.V2_URL); await page.waitForSelector('.book-card');
  await t.seedV2(left); await page.reload(); await page.waitForSelector('.book-card');
  const t0 = Date.now();
  await pick(t, many);
  await waitDialog(t);
  const readMs = Date.now() - t0;
  H.ok(/60 books found in 60 files/.test(await page.locator('#import-body').innerText()), '60 files read and previewed in ' + readMs + ' ms');
  const box = await page.locator('#import-modal .modal-card').boundingBox();
  H.ok(box.x >= 0 && box.x + box.width <= 390 && await page.evaluate(() => document.documentElement.scrollWidth <= 390), 'the dialog fits a 390 px screen');
  await t.recover(); await t.applyAndWait();
  const v2 = JSON.parse((await t.readV2()).json);
  H.ok(v2.books.length === left.books.length + 60 && /Book file1\.md|file1/.test(v2.books[left.books.length].title) && /file60/.test(v2.books[v2.books.length - 1].title), 'all 60 were saved in the new storage, in order (' + v2.books.length + ' books)');

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ').slice(0, 200) : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
