/* Bulk import: several Markdown / text / HTML files at once, each a new book.
   Goes through the file list (D-022), so the preview, recovery file and atomic write apply.
   The batch and provenance behaviour has its own suite: batches.browser.js.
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
const waitDialog = async t => { for (let i = 0; i < 100; i++) { if (await t.modalOpen() || t.dialogs.length > (t._seen || 0)) break; await t.page.waitForTimeout(50); } if (await t.modalOpen()) await t.setupManual(); };

(async () => {
  const t = await H.start(), page = t.page;
  const rowOf = name => page.locator('.inv-table tbody tr', { has: page.locator('.inv-file', { hasText: new RegExp('^' + name.replace(/[.]/g, '\\.') + '$') }) });
  const statusOf = async name => (await rowOf(name).locator('.st').innerText()).trim();
  const detailOf = async name => (await rowOf(name).locator('.inv-detail').innerText()).trim();
  const finished = async () => { await page.waitForFunction(() => /every file accounted for/.test(document.querySelector('#import-title').textContent) && !document.querySelector('#import-modal').hidden, null, { timeout: 60000 }); };

  H.section('several files, one book each, every file listed');
  await t.open(left);
  const before = await t.readDB();
  await pick(t, ['chapter10.md', 'chapter2.md', 'chapter1.txt', 'notes.html', 'empty.md', 'backup.json', 'photo.png', 'archive.pdf']);
  await waitDialog(t);
  H.ok(await t.modalOpen(), 'the import dialog opens');
  H.ok(/Import 8 files/.test(await page.locator('#import-title').innerText()), 'titled with the number of files selected');
  H.ok(await page.locator('.inv-table tbody tr').count() === 8, 'every one of the 8 files has a row (none dropped, none truncated)');
  H.ok((await statusOf('chapter10.md')) === 'Ready for import (not saved yet)', 'a converted file says it is ready, not saved: ' + await statusOf('chapter10.md'));
  H.ok((await statusOf('empty.md')) === 'Failed conversion' && /Empty/.test(await detailOf('empty.md')), 'an empty file failed, with its reason');
  H.ok((await statusOf('backup.json')) === 'Unsupported format' && /backup file/.test(await detailOf('backup.json')), 'a backup is unsupported here, with its reason');
  H.ok((await statusOf('photo.png')) === 'Image (not imported)' && /Nothing was imported or assigned/.test(await detailOf('photo.png')), 'a picture is recognised as a picture, not as a failed document');
  H.ok((await statusOf('archive.pdf')) === 'Unsupported format' && /PDF import is planned/.test(await detailOf('archive.pdf')), 'a PDF is named as planned');
  H.ok(await t.readDB() === before, 'nothing is written while the dialog is open');
  H.ok(await page.locator('#import-apply').isDisabled(), 'saving waits for the recovery file');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === before && !(await t.modalOpen()), 'cancelling writes nothing and closes the list');

  H.section('save, in natural file-name order; converted is not the same as saved');
  await pick(t, ['chapter10.md', 'chapter2.md', 'chapter1.txt', 'notes.html', 'empty.md']);
  await waitDialog(t);
  H.ok(/Ready for import \(not saved yet\)/.test(await page.locator('.batch-summary').innerText()) && !/Saved to library/.test(await page.locator('.batch-summary').innerText()), 'before saving, nothing is called saved');
  await t.recover();
  await page.click('#import-apply');
  await finished();
  const after = await t.readBooks();
  const added = after.slice(left.books.length);
  H.ok(JSON.stringify(after.slice(0, left.books.length)) === JSON.stringify(JSON.parse(before).books), 'the existing books are untouched');
  H.ok(added.map(b => b.title).join('|') === 'chapter1|Second|Tenth|From HTML', 'files go in as chapter1, chapter2, chapter10, then notes (not 1, 10, 2): ' + added.map(b => b.title).join(' | '));
  H.ok(added[2].chapters.length === 2 && added[1].chapters.length === 1 && added[3].chapters.length === 2, 'each is split into chapters on its headings like a single import (' + added.map(b => b.chapters.length).join(', ') + ')');
  H.ok(new Set(after.map(b => b.id)).size === after.length, 'every book has its own fresh id');
  H.ok(new Set(added.map(b => b.spine)).size > 1, 'the new books do not all share one spine colour');
  H.ok((await statusOf('chapter10.md')) === 'Saved to library' && (await statusOf('empty.md')) === 'Failed conversion', 'after the write the saved ones say so, the failed one still says failed');
  H.ok(/5 files selected, 5 accounted for/.test(await page.locator('#import-body').innerText()), 'the closing summary accounts for every file');
  H.ok(await page.evaluate(() => window.__pwned === undefined) && !added.some(b => b.chapters.some(c => /<script|onerror/i.test(c.content))), 'the hostile HTML file ran nothing and left no active markup');
  await page.click('#import-cancel');

  H.section('choosing which of them: untick, and only the rest is saved');
  await t.open(left);
  await pick(t, ['chapter10.md', 'chapter2.md', 'chapter1.txt']);
  await waitDialog(t);
  H.ok(await page.locator('.inv-table tbody input[type=checkbox]:checked').count() === 3, 'usable files start ticked');
  await page.locator('.inv-table tbody input[type=checkbox]').nth(0).uncheck();
  await page.locator('.inv-table tbody input[type=checkbox]').nth(2).uncheck();
  H.ok((await statusOf('chapter1.txt')) === 'Skipped by you', 'an unticked file is "Skipped by you"');
  await t.recover(); await page.click('#import-apply'); await finished();
  const sel = await t.readBooks();
  H.ok(sel.length === left.books.length + 1 && sel[sel.length - 1].title === 'Second', 'only the ticked book was added');
  H.ok((await statusOf('chapter1.txt')) === 'Skipped by you' && (await statusOf('chapter2.md')) === 'Saved to library', 'the skipped file is still reported as skipped after saving');
  await page.click('#import-cancel');

  H.section('a failed write changes nothing, and can be retried');
  await t.open(left);
  const pre = await t.readDB();
  await pick(t, ['chapter10.md', 'chapter2.md']);
  await waitDialog(t);
  await t.recover(); await t.breakWrites();
  await page.click('#import-apply');
  await page.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  await t.fixWrites();
  H.ok(await t.readDB() === pre && await t.cards() === left.books.length, 'storage and the library on screen are unchanged');
  H.ok((await statusOf('chapter2.md')) === 'Ready for import (not saved yet)', 'the files are still listed as ready, not saved');
  await page.click('#import-apply'); await finished();
  H.ok((await t.readBooks()).length === left.books.length + 2, 'the same dialog saves them once writes work again');
  await page.click('#import-cancel');

  H.section('an empty library needs no recovery file; nothing usable is said plainly');
  await t.seed({ version: 1, settings: { theme: null }, books: [] }); await page.reload(); await page.waitForSelector('.book-card');
  await pick(t, ['chapter2.md', 'chapter1.txt']);
  await waitDialog(t);
  H.ok(/nothing to back up/.test(await page.locator('#import-body').innerText()) && await page.locator('#import-apply').isEnabled(), 'no recovery step for an empty library');
  await page.click('#import-apply'); await finished();
  H.ok((await t.readBooks()).length === 2, 'both imported');
  await page.click('#import-cancel');
  await pick(t, ['photo.png', 'backup.json']);
  await waitDialog(t);
  H.ok(await t.modalOpen() && (await page.locator('#import-apply').innerText()) === 'Finish', 'if none are usable the list still opens, so each file can be read, and offers Finish');
  await page.click('#import-apply'); await finished();
  H.ok(/2 files selected, 2 accounted for/.test(await page.locator('#import-body').innerText()) && /0 books saved/.test(await page.locator('#import-body').innerText()), 'and the summary says nothing was saved');
  await page.click('#import-cancel');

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
  H.ok(await page.locator('.inv-table tbody tr').count() === 60 && /Ready for import[^\n]*\s*60/.test((await page.locator('.batch-summary').innerText()).replace(/\n/g, ' ')), '60 files read and listed in ' + readMs + ' ms');
  const box = await page.locator('#import-modal .modal-card').boundingBox();
  H.ok(box.x >= 0 && box.x + box.width <= 390 && await page.evaluate(() => document.documentElement.scrollWidth <= 390), 'the dialog fits a 390 px screen');
  H.ok(await page.evaluate(() => { const w = document.querySelector('.inv-scroll'); return w.scrollWidth <= w.clientWidth + 1; }), 'the file list does not scroll sideways at 390 px (one card per file)');
  await t.recover(); await page.click('#import-apply'); await finished();
  const v2 = JSON.parse((await t.readV2()).json);
  H.ok(v2.books.length === left.books.length + 60 && /file1/.test(v2.books[left.books.length].title) && /file60/.test(v2.books[v2.books.length - 1].title), 'all 60 were saved in the new storage, in order (' + v2.books.length + ' books)');

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ').slice(0, 200) : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
