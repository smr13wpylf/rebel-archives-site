/* D-026 L0: the library cards print the recorded word counts (nothing is parsed to draw the shelf), a background pass corrects
   stale counts without touching anything else, a closed comparison and a cancelled import give their memory back, and the
   report can still be saved. Synthetic data only.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/l0.browser.js */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const Compare = require('../../js/compare.js');

const P = t => '<p>' + t + '</p>';
const ch = (id, title, content) => ({ id, title, content });
const book = (id, title, chapters, extra) => Object.assign({ id, title, author: 'A. Author', spine: '#123456', createdAt: 1000, updatedAt: 2000 + id.length, goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0, chapters }, extra || {});
// exact word counts: 5, 12, 12, 0, 8 (11 chapters in all)
const lib = () => ({ version: 1, settings: { theme: null }, books: [
  book('b-ok', 'Accurate count', [ch('1', 'One', P('one two three')), ch('2', 'Two', P('four five'))], { lastTotalWords: 5, updatedAt: 5000 }),
  book('b-high', 'Stale high', [ch('1', 'One', P('a b c d')), ch('2', 'Two', P('e f g h')), ch('3', 'Three', P('i j k l'))], { lastTotalWords: 99, updatedAt: 4000 }),
  book('b-zero', 'Stale zero', [ch('1', 'One', P('m n o p')), ch('2', 'Two', P('q r s t')), ch('3', 'Three', P('u v w x'))], { lastTotalWords: 0, updatedAt: 3000 }),
  book('b-img', 'Only a picture', [ch('1', 'Pic', '<p><img src="data:image/png;base64,iVBORw0KGgo="></p>')], { lastTotalWords: 0, updatedAt: 2000 }),
  Object.assign(book('b-none', 'No recorded count', [ch('1', 'One', P('aa bb cc dd')), ch('2', 'Two', P('ee ff gg hh'))], { updatedAt: 1000 }), {}),
] });
const exact = { 'Accurate count': 5, 'Stale high': 12, 'Stale zero': 12, 'Only a picture': 0, 'No recorded count': 8 };
const withoutCounts = l => { const c = JSON.parse(JSON.stringify(l)); c.books.forEach(b => delete b.lastTotalWords); return JSON.stringify(c, null, 2); };

(async () => {
  const t = await H.start({ persistent: true }), page = t.page;
  await page.addInitScript(() => { const o = DOMParser.prototype.parseFromString; window.__parse = { n: 0 }; DOMParser.prototype.parseFromString = function () { window.__parse.n++; return o.apply(this, arguments); }; });
  const noCountField = l => { delete l.books[4].lastTotalWords; return l; };
  const seedLib = noCountField(lib());
  const cardText = title => page.locator('.book-card', { hasText: title }).first().locator('.book-card-meta').evaluate(e => e.firstChild.nodeValue);
  const cards = async () => { const o = {}; for (const k of Object.keys(exact)) o[k] = await cardText(k); return o; };
  const done = () => page.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 60000 });
  const stored = async () => (await t.readBooks()).reduce((o, b) => (o[b.title] = b.lastTotalWords, o), {});

  /* ------------------------------------------------------------ */
  H.section('the shelf prints recorded counts and parses nothing');
  await t.open(seedLib);
  const first = await cards();
  const parsedAtPaint = await page.evaluate(() => window.__parse.n);
  H.ok(parsedAtPaint === 0, 'no chapter HTML was parsed to draw the shelf (DOMParser calls: ' + parsedAtPaint + ')');
  H.ok(first['Accurate count'] === '2 chapters · 5 words', 'an accurate count is shown as recorded: ' + first['Accurate count']);
  H.ok(first['Stale high'] === '3 chapters · 99 words', 'a stale count is shown as recorded until the pass corrects it: ' + first['Stale high']);
  H.ok(first['No recorded count'] === '2 chapters · … words', 'a book with no recorded count shows a placeholder, not a guess: ' + first['No recorded count']);
  await t.recordPuts();

  H.section('the background pass corrects exactly the stale counts');
  await done();
  const after = await cards();
  H.ok(JSON.stringify(after) === JSON.stringify(Object.fromEntries(Object.keys(exact).map(k => [k, (/^\d+/.exec(first[k])[0]) + (/^1 /.test(first[k]) ? ' chapter · ' : ' chapters · ') + exact[k].toLocaleString() + ' words']))), 'every card now shows the exact count: ' + JSON.stringify(after));
  const parsedAfter = await page.evaluate(() => window.__parse.n);
  H.ok(parsedAfter === 11, 'each of the 11 chapters was parsed exactly once, by the pass (' + parsedAfter + ')');
  await page.waitForFunction(() => true); await page.waitForTimeout(500);
  const puts = await t.takePuts();
  H.ok(puts.length === 1, 'the corrections were saved in one write (original storage writes the whole library once): ' + puts.length);
  const s1 = await stored();
  H.ok(JSON.stringify(s1) === JSON.stringify(exact), 'stored counts equal the recount: ' + JSON.stringify(s1));
  const storedBooks = await t.readBooks();
  H.ok(withoutCounts({ version: 1, settings: { theme: null }, books: storedBooks }) === withoutCounts(seedLib), 'nothing but lastTotalWords changed: chapters, titles, updatedAt, order, every other field identical');
  H.ok(storedBooks.every((b, i) => b.updatedAt === seedLib.books[i].updatedAt), 'no book\'s updatedAt moved (it orders the shelf)');

  H.section('Backup all after the pass equals the seed, apart from the corrected counts');
  await page.reload(); await page.waitForSelector('.book-card'); await done();
  const backup = t.withoutTrailer(await t.backupText());
  const corrected = JSON.parse(JSON.stringify(seedLib)); corrected.books.forEach(b => { b.lastTotalWords = exact[b.title]; });
  // the fixture has no count on one book; the corrected seed has it appended last, as the app writes a missing field
  H.ok(withoutCounts(JSON.parse(backup)) === withoutCounts(seedLib), 'the backup minus lastTotalWords is byte-identical to the seed minus lastTotalWords');
  H.ok(JSON.parse(backup).books.map(b => b.lastTotalWords).join() === Object.values(exact).join(), 'and the counts in it are the exact ones: ' + JSON.parse(backup).books.map(b => b.lastTotalWords).join());

  H.section('an accurate library is not written to at all');
  await page.reload(); await page.waitForSelector('.book-card'); await t.recordPuts(); await done(); await page.waitForTimeout(700);
  H.ok((await t.takePuts()).length === 0, 'no write when every count was already right');

  /* ------------------------------------------------------------ */
  H.section('the pass stands aside while an import is open');
  await t.open(noCountField(lib()));
  const imp = path.join(t.dir, 'one.json'); fs.writeFileSync(imp, JSON.stringify({ version: 1, books: [book('x-1', 'Incoming', [ch('1', 'One', P('alpha beta'))])] }));
  await page.setInputFiles('#import-file', imp);
  await page.waitForFunction(() => !document.querySelector('#import-modal').hidden);
  await page.waitForTimeout(3500);                        // well past the pass's first delay
  H.ok((await cardText('Stale high')) === '3 chapters · 99 words', 'with an import dialog open, nothing was corrected');
  await page.click('#import-cancel');
  await done();
  H.ok((await cardText('Stale high')) === '3 chapters · 12 words', 'after Cancel the pass ran and corrected it');

  /* ------------------------------------------------------------ */
  H.section('a chapter deleted without a later save: the count is corrected when the shelf comes back');
  await page.locator('.book-card', { hasText: 'Accurate count' }).first().click(); await page.waitForSelector('#editor');
  await page.locator('#chapter-list > *').first().locator('.chapter-delete').click({ force: true });      // "One": 3 of the 5 words
  await page.waitForFunction(() => document.querySelectorAll('#chapter-list > *').length === 1);
  await page.click('#btn-back'); await page.waitForSelector('.book-card'); await done();
  H.ok((await cardText('Accurate count')) === '1 chapter · 2 words', 'one chapter left, 2 words: ' + await cardText('Accurate count'));
  await page.waitForTimeout(500);
  H.ok((await stored())['Accurate count'] === 2, 'and the stored count agrees: ' + (await stored())['Accurate count']);

  /* ------------------------------------------------------------ */
  H.section('editing: the first edit of a stale book credits only the words typed');
  await t.open(noCountField(lib()));
  await page.locator('.book-card', { hasText: 'Stale zero' }).first().click(); await page.waitForSelector('#editor');
  await page.waitForFunction(() => /^12 words in manuscript/.test(document.querySelector('#book-total-words').textContent), null, { timeout: 30000 });
  H.ok(true, 'the manuscript total reads 12 once the idle pass has counted this book');
  await page.locator('#editor p').first().click(); await page.keyboard.press('End'); await page.keyboard.type(' extra');
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#save-status').textContent)); await page.waitForTimeout(600);
  const bz = (await t.readBooks()).find(b => b.title === 'Stale zero');
  const today = Object.values(bz.dailyProgress).reduce((a, b) => a + b, 0);
  H.ok(bz.lastTotalWords === 13, 'stored count is 13 after one typed word: ' + bz.lastTotalWords);
  H.ok(today === 1, 'today\'s progress is the 1 word typed, not the whole book: ' + today);

  /* ------------------------------------------------------------ */
  H.section('Compare: the saved report is unchanged, and closing the dialog lets go of it');
  const right = JSON.parse(JSON.stringify(lib())); right.books[0].chapters[0].content = P('one two three CHANGED'); right.books.push(book('only-file', 'Only in file', [ch('z', 'Z', P('zz yy'))]));
  const rightFile = path.join(t.dir, 'other-device.json'); fs.writeFileSync(rightFile, JSON.stringify(right));
  await t.open(noCountField(lib()));
  await page.setInputFiles('#compare-file', rightFile);
  await page.waitForSelector('#compare-modal:not([hidden])');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#compare-save')]);
  const savedText = fs.readFileSync(await dl.path(), 'utf8');
  const leftNow = JSON.parse(await t.readDB());                 // what the app holds, as stored
  const strip = v => Array.isArray(v) ? v.map(strip) : (v && typeof v === 'object') ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'content').map(([k, x]) => [k, strip(x)])) : v;
  const rep = strip(Compare.compareLibraries(leftNow, right, { leftName: 'This device', rightName: path.basename(rightFile) }));
  rep.generatedAt = JSON.parse(savedText).generatedAt;            // the one field that is the time of the click
  const expected = JSON.stringify(rep, null, 2);
  H.ok(savedText === expected, 'the saved report is byte-identical to the engine\'s own report with content removed, apart from its timestamp (' + savedText.length + ' bytes)');
  H.ok(!/one two three/.test(savedText), 'and carries no manuscript text');
  await page.click('#compare-close');
  H.ok(await page.locator('#compare-body').evaluate(e => e.childNodes.length === 0), 'closing the dialog empties what was drawn from the report');
  H.ok(await page.locator('#compare-modal').evaluate(e => e.hidden), 'and hides it');

  const errs = e => e.filter(x => !/manifest|ERR_FAILED/.test(x));       // file:// cannot load the manifest; the same in every suite run this way
  H.section('a second tab: a refused background save is silent, a refused edit is not');
  const tt = await H.start(), A = tt.page;
  await A.goto(tt.V2_URL); await A.waitForSelector('.book-card'); await tt.seedV2(noCountField(lib()));
  await A.reload(); await A.waitForSelector('.book-card');
  const B = await A.context().newPage(); const bDialogs = []; B.on('dialog', d => { bDialogs.push(d.message()); d.accept(); });
  await B.goto(tt.V2_URL); await B.waitForSelector('.book-card');
  const settled = pg => pg.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 60000 });
  await settled(A); await settled(B); await B.waitForTimeout(1500);
  const sv = (await tt.readV2()).json; const cnt = JSON.parse(sv).books.map(b => b.lastTotalWords).join();
  H.ok(cnt === '5,12,12,0,8', 'one of the two tabs saved the corrections (the stored counts are exact): ' + cnt);
  H.ok(bDialogs.length === 0 && !/not saved/i.test(await B.locator('#save-status').innerText().catch(() => '')), 'the other tab was refused quietly: no alert, no "Not saved" (it did nothing wrong)');
  await B.locator('.book-card', { hasText: 'Accurate count' }).click(); await B.waitForSelector('#editor'); await B.locator('#chapter-list > *').first().click();
  await B.locator('#editor p').first().click(); await B.keyboard.press('End'); await B.keyboard.type(' mine'); await B.waitForTimeout(1500);
  const bPage = JSON.parse((await tt.readV2()).json);
  H.ok(bDialogs.some(m => /changed in another tab/.test(m)) && !bPage.books[0].chapters[0].content.includes('mine'), 'B\'s own edit is refused and reported in the usual way, and not saved');
  await tt.close();

  H.ok(errs(t.errors).length === 0, 'no console errors' + (errs(t.errors).length ? ': ' + errs(t.errors).slice(0, 2).join(' | ') : ''));
  await t.close();

  /* ------------------------------------------------------------ */
  /* memory: a library of ~24 MB, a backup of a DIFFERENT library of the same shape (fresh ids, fresh text, as a restore from
     another device is), measured with the garbage collector forced. Before L0 each of these left the whole file resident. */
  H.section('memory is given back after Compare is closed and after an import is cancelled');
  const words = 'archive source debate chapter account witness record letter claim margin reading evidence period translation argument reply review passage fragment testimony'.split(' ');
  const gen = (tag, seed) => { let s = seed >>> 0 || 1; const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
    const books = []; for (let b = 0; b < 20; b++) { const chapters = []; for (let c = 0; c < 12; c++) { let text = '', n = 0; while (n < 100000) { const w = words[r() % words.length]; text += w + ' '; n += w.length + 1; } chapters.push(ch(tag + b + 'c' + c, 'Chapter ' + c, P(text))); } books.push(book(tag + b, 'Book ' + tag + b, chapters, { lastTotalWords: 1 })); }
    return { version: 1, settings: { theme: null }, books }; };
  const mine = gen('m', 7), theirs = gen('t', 99);
  const t2 = await H.start({ persistent: true }), pg = t2.page;
  const theirsFile = path.join(t2.dir, 'different-library.json'); fs.writeFileSync(theirsFile, JSON.stringify(theirs));
  const MB = Math.round(fs.statSync(theirsFile).size / 1e6);
  await t2.open(mine);
  const cdp = await pg.context().newCDPSession(pg); await cdp.send('Performance.enable'); await cdp.send('HeapProfiler.enable');
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Performance.getMetrics')).metrics.find(x => x.name === 'JSHeapUsedSize').value / 1e6; };
  await pg.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 120000 });
  const idle = await heap();
  await pg.setInputFiles('#compare-file', theirsFile); await pg.waitForSelector('#compare-modal:not([hidden])', { timeout: 120000 });
  const open1 = await heap(); await pg.click('#compare-close'); await pg.waitForTimeout(500); const closed = await heap();
  H.ok(open1 - idle < MB * 0.5, 'while the comparison is open it holds only the content-free report (+' + Math.round(open1 - idle) + ' MB over idle, for a ' + MB + ' MB file)');
  H.ok(closed - idle < 6, 'after closing it the heap is back within 6 MB of idle (+' + (closed - idle).toFixed(1) + ' MB; before L0: +' + MB + ' MB)');
  await pg.setInputFiles('#import-file', theirsFile); await pg.waitForFunction(() => !document.querySelector('#import-modal').hidden, null, { timeout: 120000 }); await pg.waitForTimeout(500);
  const open2 = await heap(); await pg.click('#import-cancel'); await pg.waitForTimeout(800); const cancelled = await heap();
  H.ok(open2 - idle > MB * 0.5, 'sanity: the import preview does hold the file while it is open (+' + Math.round(open2 - idle) + ' MB)');
  H.ok(cancelled - idle < 6, 'after Cancel the heap is back within 6 MB of idle (+' + (cancelled - idle).toFixed(1) + ' MB; before L0: +' + MB + ' MB)');
  H.ok(errs(t2.errors).length === 0, 'no console errors');
  await t2.close();
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
