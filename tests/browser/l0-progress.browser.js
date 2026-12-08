/* D-026 L0, owner's validation points (2026-12-05): the background recount must not turn stale or imported material into "words
   written today", must not touch timestamps or writing history, must leave real writing recorded exactly, must not be able to
   overwrite (or make fail) an edit made in another tab, and must leave a backup different from the seed only where explained.
   Synthetic data. Headless Chromium on Linux.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/l0-progress.browser.js [--repo DIR]   (--repo: test another checkout, e.g. the first L0 commit) */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');

const P = t => '<p>' + t + '</p>';
const ch = (id, title, content) => ({ id, title, content });
const w = (n, tag) => Array.from({ length: n }, (_, i) => (tag || 'w') + i).join(' ');           // n words
const book = (id, title, chapters, extra) => Object.assign({ id, title, author: 'A. Author', spine: '#123456', createdAt: 1000, updatedAt: 2000, goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0, chapters }, extra || {});
const HIST = { '2026-01-01': 500, '2026-01-02': 40 };
const seed = () => ({ version: 1, settings: { theme: null }, books: [
  book('b-low', 'Imported low', [ch('1', 'One', P(w(30, 'a'))), ch('2', 'Two', P(w(30, 'b')))], { lastTotalWords: 0, updatedAt: 7777, dailyProgress: Object.assign({}, HIST) }),   // what an import or merge by an older build leaves
  book('b-high', 'Imported high', [ch('1', 'One', P(w(12, 'c'))), ch('2', 'Two', P(w(8, 'd')))], { lastTotalWords: 9999, updatedAt: 6666 }),
  book('b-ok', 'Accurate', [ch('1', 'One', P(w(10, 'e')))], { lastTotalWords: 10, updatedAt: 5555 }),
] });
const noCounts = l => { const c = JSON.parse(JSON.stringify(l)); c.books.forEach(b => delete b.lastTotalWords); return JSON.stringify(c, null, 2); };
const sumNew = b => Object.entries(b.dailyProgress).filter(([k]) => !(k in HIST)).reduce((n, [, v]) => n + v, 0);
const repoArg = process.argv.indexOf('--repo') > 0 ? path.resolve(process.argv[process.argv.indexOf('--repo') + 1]) : null;
if (repoArg) { process.env.RA_REPO = repoArg; }

(async () => {
  const mk = async (opts) => { const t = await H.start(Object.assign({ persistent: true }, opts || {})); if (repoArg) { t.APP = 'file://' + path.join(repoArg, 'index.html'); } else t.APP = H.APP_URL; t.V2 = t.APP + '?storage=v2'; return t; };
  const done = pg => pg.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 60000 });
  const card = (pg, title) => pg.locator('.book-card', { hasText: title }).first();
  const cardText = (pg, title) => card(pg, title).locator('.book-card-meta').evaluate(e => e.firstChild.nodeValue);
  const countPuts = pg => pg.addInitScript(() => { window.__w = 0; const o = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { window.__w++; return o.apply(this, arguments); }; });
  const typeAtEnd = async (pg, text) => { await pg.locator('#editor p').first().click(); await pg.keyboard.press('End'); await pg.keyboard.type(text); await pg.waitForFunction(() => /Saved/.test(document.querySelector('#save-status').textContent)); await pg.waitForTimeout(500); };
  const openBook = async (pg, title) => { await card(pg, title).click(); await pg.waitForSelector('#editor'); await pg.locator('#chapter-list > *').first().click(); };

  const t = await mk(), page = t.page;
  await page.goto(t.APP); await t.seed(seed()); await page.goto(t.APP); await page.waitForSelector('.book-card');

  /* ------------------------------------------------------------ */
  H.section('1. a stale or inflated count is corrected without crediting anything or touching any history');
  await done(page);
  H.ok((await cardText(page, 'Imported low')) === '2 chapters · 60 words' && (await cardText(page, 'Imported high')) === '2 chapters · 20 words', 'the shelf shows the exact counts (60 and 20)');
  await page.waitForTimeout(800);
  H.ok((await t.readDB()) === JSON.stringify(JSON.parse(JSON.stringify(seed()))), 'storage is byte-for-byte what was seeded: the pass wrote nothing (counts, updatedAt, dailyProgress, every chapter)');
  const bk = JSON.parse(t.withoutTrailer(await t.backupText()));
  H.ok(noCounts(bk) === noCounts(seed()), 'a backup taken after the pass equals the seed in everything but lastTotalWords');
  H.ok(bk.books.map(b => b.lastTotalWords).join() === '60,20,10', 'and carries the exact counts: ' + bk.books.map(b => b.lastTotalWords).join());
  H.ok(JSON.stringify(bk.books[0].dailyProgress) === JSON.stringify(HIST) && bk.books.every((b, i) => b.updatedAt === seed().books[i].updatedAt), 'writing history and every updatedAt are exactly as they were');

  /* ------------------------------------------------------------ */
  H.section('2. importing material credits nothing, before or after the pass');
  const incoming = path.join(t.dir, 'incoming.json'); fs.writeFileSync(incoming, JSON.stringify({ version: 1, books: [book('in-1', 'Incoming', [ch('1', 'One', P(w(40, 'i')))])] }));
  await t.choose('incoming.json', fs.readFileSync(incoming, 'utf8')); await t.recover(); await t.applyAndWait();
  await page.waitForSelector('.book-card:has-text("Incoming")');
  let bIn = (await t.readBooks()).find(b => b.title === 'Incoming');
  H.ok(bIn && bIn.lastTotalWords === 40 && Object.keys(bIn.dailyProgress).length === 0, 'the imported book is stored with its exact count (40) and no progress: ' + JSON.stringify(bIn && bIn.dailyProgress));
  await done(page); await page.waitForTimeout(800);
  bIn = (await t.readBooks()).find(b => b.title === 'Incoming');
  H.ok(Object.keys(bIn.dailyProgress).length === 0, 'and the pass leaves it that way');

  /* ------------------------------------------------------------ */
  H.section('3. real writing is recorded exactly, even in a book whose stored count was stale, even before the pass has run');
  await page.reload(); await page.waitForSelector('.book-card');
  await openBook(page, 'Imported low');                                      // the pass starts 1.5 s after the shelf; this is well before it
  await typeAtEnd(page, ' one two three');
  let low = (await t.readBooks()).find(b => b.title === 'Imported low');
  H.ok(sumNew(low) === 3 && low.lastTotalWords === 63, 'three typed words credit 3 (not the 60 already there): credited ' + sumNew(low) + ', count ' + low.lastTotalWords);
  H.ok(low.dailyProgress['2026-01-01'] === 500 && low.dailyProgress['2026-01-02'] === 40, 'earlier days are untouched');
  H.ok(low.updatedAt > 7777, 'a real edit moves updatedAt, as it always did');
  await typeAtEnd(page, ' four five');
  low = (await t.readBooks()).find(b => b.title === 'Imported low');
  H.ok(sumNew(low) === 5 && low.lastTotalWords === 65, 'two more words make today 5: ' + sumNew(low));
  // deleting words credits nothing and never lowers the day's total
  await page.click('#btn-back'); await page.waitForSelector('.book-card'); await openBook(page, 'Imported high');
  await page.locator('#editor p').first().click(); await page.keyboard.press('Control+a'); await page.keyboard.type('short');
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#save-status').textContent)); await page.waitForTimeout(500);
  const high = (await t.readBooks()).find(b => b.title === 'Imported high');
  H.ok(sumNew(high) === 0 && high.lastTotalWords === 9, 'replacing a 12-word chapter with 1 word credits nothing and the count becomes exact (8 + 1): credited ' + sumNew(high) + ', count ' + high.lastTotalWords);
  const okb = (await t.readBooks()).find(b => b.title === 'Accurate');
  H.ok(okb.lastTotalWords === 10 && Object.keys(okb.dailyProgress).length === 0 && okb.updatedAt === 5555, 'a book nobody wrote in is unchanged by all of this (the corrections ride along in whole-library saves, nothing else)');
  await t.close();

  /* ------------------------------------------------------------ */
  H.section('4. original storage: an idle tab with an older copy cannot overwrite another tab\'s edit');
  {
    const t4 = await mk(), A = t4.page; await A.goto(t4.APP); await t4.seed(seed()); await A.goto(t4.APP); await A.waitForSelector('.book-card');
    const B = await A.context().newPage(); await countPuts(B); await B.goto(t4.APP); await B.waitForSelector('.book-card');   // B loads while the counts are still stale on disk
    const f = path.join(t4.dir, 'hold.json'); fs.writeFileSync(f, JSON.stringify({ version: 1, books: [book('h-1', 'Held', [ch('1', 'One', P('x y'))])] }));
    await B.setInputFiles('#import-file', f); await B.waitForFunction(() => !document.querySelector('#import-modal').hidden);   // keeps B's pass waiting while A works
    await done(A);
    await openBook(A, 'Imported high'); await typeAtEnd(A, ' AEDIT');
    H.ok((await t4.readDB()).includes('AEDIT'), 'tab A saved an edit');
    await B.click('#import-cancel'); await done(B); await B.waitForTimeout(1500);
    H.ok((await B.evaluate(() => window.__w)) === 0, 'tab B, holding the older copy, finished its pass with ZERO writes');
    H.ok((await t4.readDB()).includes('AEDIT'), 'so A\'s edit is still in storage');
    await typeAtEnd(A, ' AEDIT2');
    H.ok((await t4.readDB()).includes('AEDIT2') && t4.dialogs.length === 0, 'and A\'s next edit saves normally, with no alert');
    await t4.close();
  }
  H.section('5. new storage: another tab\'s housekeeping must not make this tab\'s next real edit fail');
  {
    // A holds the library as loaded (its pass is held back by an open import); B, the other tab, runs its whole pass.
    // Before the pass stopped writing, B's corrections moved the library's generation and A's next edit was refused.
    const t5 = await mk(), A = t5.page; await A.goto(t5.V2); await t5.seedV2(seed()); await A.goto(t5.V2); await A.waitForSelector('.book-card');
    const f = path.join(t5.dir, 'hold.json'); fs.writeFileSync(f, JSON.stringify({ version: 1, books: [book('h-1', 'Held', [ch('1', 'One', P('x y'))])] }));
    await A.setInputFiles('#import-file', f); await A.waitForFunction(() => !document.querySelector('#import-modal').hidden);
    const B = await A.context().newPage(); await countPuts(B); const bDialogs = []; B.on('dialog', d => { bDialogs.push(d.message()); d.accept(); });
    await B.goto(t5.V2); await B.waitForSelector('.book-card'); await done(B); await B.waitForTimeout(1500);
    H.ok((await B.evaluate(() => window.__w)) === 0, 'tab B finished its whole pass with ZERO writes');
    await A.click('#import-cancel'); await done(A);
    await openBook(A, 'Imported high'); await typeAtEnd(A, ' AEDIT');
    const js = (await t5.readV2()).json;
    H.ok(js.includes('AEDIT') && t5.dialogs.length === 0, 'A\'s edit is saved with no "changed in another tab" alert: ' + t5.dialogs.length + ' alerts');
    H.ok(bDialogs.length === 0, 'and B showed nothing either');
    await t5.close();
  }
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
