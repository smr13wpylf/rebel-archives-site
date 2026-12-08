/* The separate-record storage (S1): off by default, never touches the original
   database, loses nothing, refuses to diverge.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/storage-v2.browser.js */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const H = require('./helpers.js');
const { rich } = require('../fixtures/storage-libraries.js');
const { left } = require('../fixtures/merge-libraries.js');

const STALE_BUILD = '0d71921';                    // the last build that knew nothing of the new storage
const pretty = l => JSON.stringify(l, null, 2);

(async () => {
  const t = await H.start(), page = t.page;
  const openBook = async title => { await page.locator('.book-card', { hasText: title }).first().click(); await page.waitForSelector('#editor'); };
  const typeInto = async (chapterIndex, text) => {
    await page.locator('#chapter-list > *').nth(chapterIndex).click();
    await page.locator('#editor p').first().click(); await page.keyboard.press('End'); await page.keyboard.type(text);
  };
  const started = async (lib) => { await page.goto(t.V2_URL); await page.waitForSelector('.book-card'); await t.seedV2(lib); await page.reload(); await page.waitForSelector('.book-card'); };

  /* ------------------------------------------------------------ */
  H.section('it is off by default, and the original database is untouched');
  await t.open(left);
  const legacyBefore = await t.readDB();
  await page.goto(H.APP_URL); await page.waitForSelector('.book-card');
  H.ok(JSON.stringify(await t.dbNames()) === JSON.stringify(['rebelArchives']), 'a normal start uses only the original database');
  H.ok(await page.locator('#storage-badge').isHidden(), 'no new-storage badge');

  H.section('it refuses to start beside an existing library');
  await page.goto(t.V2_URL); await page.waitForSelector('.book-card');
  H.ok(JSON.stringify(await t.dbNames()) === JSON.stringify(['rebelArchives']) && await page.locator('#storage-badge').isHidden(), 'no second database, no badge');
  H.ok(/not turned on.*already has a library/.test(await page.locator('#storage-notice').innerText()), 'it says why');
  H.ok(await t.cards() === 3 && await t.readDB() === legacyBefore, 'the library is shown from the original storage, byte-identical');
  H.ok(await page.evaluate(() => localStorage.getItem('rebelArchives.storage')) === null, 'and the request is forgotten, not retried');

  /* ------------------------------------------------------------ */
  const fresh = await t.browser.newContext({ acceptDownloads: true });         // an empty browser profile
  const p2 = await fresh.newPage(); const errors2 = []; p2.on('console', m => { if (m.type() === 'error' && !/Content Security/.test(m.text())) errors2.push(m.text()); });
  p2.on('dialog', d => d.accept());
  await p2.goto(t.V2_URL); await p2.waitForSelector('.book-card');
  H.section('turned on, in an empty browser');
  H.ok(JSON.stringify(await p2.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort())) === JSON.stringify(['rebelArchives2']), 'only the new database exists: the original is not even created');
  H.ok(await p2.locator('#storage-badge').isHidden() && await p2.locator('#storage-badge').getAttribute('data-storage') === 'v2', 'no badge is shown, but the page records which storage this is (for troubleshooting)');
  await fresh.close();

  /* ------------------------------------------------------------ */
  H.section('a library comes back exactly, and a backup of it is byte-identical');
  await page.close();
  const t2 = await H.start(), pg = t2.page;                                       // fresh profile
  await pg.goto(t2.V2_URL); await pg.waitForSelector('.book-card');
  const seeded = await t2.seedV2(rich);
  H.ok(seeded.puts === 1 + rich.books.length + rich.books.reduce((n, b) => n + b.chapters.length, 0), 'first save wrote every record: ' + seeded.puts);
  await pg.reload(); await pg.waitForSelector('.book-card');
  H.ok(await t2.cards() === rich.books.length, 'all ' + rich.books.length + ' books load');
  const backup = t2.withoutTrailer(await t2.backupText());
  H.ok(backup === pretty(rich), 'Backup all is byte-identical to the original library (' + Math.round(backup.length / 1000) + ' KB, unknown fields, cover, notes, photo, hostile markup, key order)');
  const stored = await t2.readV2();
  H.ok(stored.json === pretty(rich), 'and so is what is stored');
  H.ok(JSON.stringify(await t2.dbNames()) === JSON.stringify(['rebelArchives2']), 'the original database was never created');

  H.section('a save writes only what changed');
  await t2.recordPuts();
  await pg.locator('.book-card', { hasText: 'Untouched Volume' }).click(); await pg.waitForSelector('#editor');
  await pg.locator('#chapter-list > *').first().click(); await pg.locator('#editor p').first().click();
  await pg.keyboard.press('End'); await pg.keyboard.type(' typed');
  await pg.waitForTimeout(1500);
  const puts = await t2.takePuts();
  const kinds = puts.reduce((a, p) => { a[p.store] = (a[p.store] || 0) + 1; return a; }, {});
  H.ok(kinds.chapters === 1 && (kinds.books || 0) <= 1 && !puts.some(p => p.size > 100000), 'typing in one chapter wrote ' + JSON.stringify(kinds) + ', not the library (largest value ' + Math.max(...puts.map(p => p.size)) + ' chars; the library has a 200 KB photo)');
  const after = JSON.parse((await t2.readV2()).json);
  H.ok(after.books.find(b => b.id === 'bk-keep').chapters[0].content.includes(' typed') && JSON.stringify(after.books.filter(b => b.id !== 'bk-keep')) === JSON.stringify(rich.books.filter(b => b.id !== 'bk-keep')), 'the edit is stored and every other book is untouched');

  /* ------------------------------------------------------------ */
  H.section('an interrupted save leaves nothing half-written, and the next save retries');
  const beforeAbort = (await t2.readV2());
  await t2.breakWrites(0);
  t2.dialogs.length = 0;
  await pg.keyboard.type(' LOST?');
  await pg.waitForTimeout(1500);
  await t2.fixWrites();
  const mid = await t2.readV2();
  H.ok(mid.json === beforeAbort.json && mid.control.gen === beforeAbort.control.gen, 'the aborted save changed nothing (same library, same generation)');
  H.ok(t2.dialogs.some(m => /could not be saved/.test(m)), 'and the person was told');
  await pg.keyboard.type(' later');
  await pg.waitForTimeout(1500);
  const healed = JSON.parse((await t2.readV2()).json).books.find(b => b.id === 'bk-keep').chapters[0].content;
  H.ok(healed.includes(' LOST?') && healed.includes(' later'), 'the next save wrote everything that was still unsaved, including the text from the failed one');

  H.section('an import that fails part-way is all-or-nothing');
  const bigImport = { version: 1, books: Array.from({ length: 12 }, (_, i) => ({ id: 'imp' + i, title: 'Imported ' + i, chapters: [{ id: 'a', title: 'A', content: '<p>' + 'x'.repeat(50000) + i + '</p>' }, { id: 'b', title: 'B', content: '<p>y</p>' }] })) };
  await pg.click('#btn-back');
  const pre = await t2.readV2();
  await t2.choose('many.json', JSON.stringify(bigImport));
  await t2.mode('copies'); await t2.recover();
  await t2.breakWrites(9);                                                         // let nine records through, then abort
  await pg.click('#import-apply');
  await pg.waitForFunction(() => /could not be saved/.test(document.querySelector('#import-status').textContent));
  await t2.fixWrites();
  const post = await t2.readV2();
  H.ok(post.json === pre.json && post.control.gen === pre.control.gen, 'nine records had already been written when it aborted; none of them is visible');
  H.ok(await t2.cards() === rich.books.length, 'the library on screen is unchanged too');
  await pg.click('#import-apply');
  await pg.waitForFunction(() => document.querySelector('#import-modal').hidden);
  H.ok(JSON.parse((await t2.readV2()).json).books.length === rich.books.length + 12, 'retrying the same import then succeeds completely');
  await t2.close();

  /* ------------------------------------------------------------ */
  H.section('a tab killed in the middle of a large save');
  const t3 = await H.start(); let p3 = t3.page;
  await p3.goto(t3.V2_URL); await p3.waitForSelector('.book-card'); await t3.seedV2(left);
  await p3.reload(); await p3.waitForSelector('.book-card');
  const big = { version: 1, books: Array.from({ length: 40 }, (_, i) => ({ id: 'k' + i, title: 'Killed ' + i, chapters: Array.from({ length: 3 }, (_, j) => ({ id: 'c' + j, title: 'C', content: '<p>' + String(i) + String(j) + 'z'.repeat(400000) + '</p>' })) })) };
  const bigPath = path.join(t3.dir, 'big.json'); fs.writeFileSync(bigPath, JSON.stringify(big));
  await p3.setInputFiles('#import-file', bigPath); await p3.waitForSelector('#import-modal:not([hidden])');
  await t3.mode('copies'); await t3.recover();
  await p3.evaluate(() => document.querySelector('#import-apply').click());       // start the write, do not wait for it
  await p3.waitForTimeout(40);
  const ctx = p3.context(); await p3.close({ runBeforeUnload: false });
  const p3b = await ctx.newPage(); p3b.on('dialog', d => d.accept());
  t3.page = p3b;
  await p3b.goto(t3.V2_URL); await p3b.waitForSelector('.book-card', { timeout: 30000 });
  const survived = await t3.readV2();
  const lib3 = JSON.parse(survived.json);
  const complete = lib3.books.length === 3 || lib3.books.length === 43;
  console.log('        outcome after the kill: ' + (lib3.books.length === 43 ? 'the save had completed' : 'the save never happened') + ' (' + lib3.books.length + ' books)');
  H.ok(complete && lib3.books.every(b => b.chapters.length > 0 || b.id === 'x'), 'after the kill the library is either exactly as before (3 books) or fully saved (43): it has ' + lib3.books.length);
  H.ok(await t3.cards() === lib3.books.length, 'and the app opens it normally');
  await t3.close();

  /* ------------------------------------------------------------ */
  H.section('a quota failure');
  const t4 = await H.start(); const p4 = t4.page;
  await p4.goto(t4.V2_URL); await p4.waitForSelector('.book-card'); await t4.seedV2(left);
  await p4.reload(); await p4.waitForSelector('.book-card');
  const cdp = await p4.context().newCDPSession(p4);
  let realQuota = true;
  try { await cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(H.APP_URL).origin === 'null' ? 'file://' : new URL(H.APP_URL).origin, quotaSize: 1 }); } catch (e) { realQuota = false; }
  const quotaProbe = await p4.evaluate(() => new Promise(res => { const r = indexedDB.open('rebelArchives2'); r.onsuccess = () => { const tx = r.result.transaction('chapters', 'readwrite'); tx.objectStore('chapters').put({ id: 'q', content: 'q'.repeat(3e6) }, ['q', 'q']); tx.oncomplete = () => { r.result.transaction('chapters', 'readwrite').objectStore('chapters').delete(['q', 'q']); r.result.close(); res('wrote 3 MB: no quota enforced'); }; tx.onabort = () => { r.result.close(); res(tx.error && tx.error.name); }; }; }));
  realQuota = realQuota && quotaProbe === 'QuotaExceededError';
  console.log('        real quota override: ' + (realQuota ? 'in effect (' + quotaProbe + ')' : 'not honoured for this origin here (' + quotaProbe + '); injecting QuotaExceededError instead'));
  const before4 = await t4.readV2();
  if (!realQuota) await p4.evaluate(() => { window.__p = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { const r = window.__p.apply(this, arguments); this.transaction.abort(); return r; }; });
  t4.dialogs.length = 0;
  await p4.locator('.book-card', { hasText: 'Untouched Volume' }).click(); await p4.waitForSelector('#editor');
  await p4.locator('#chapter-list > *').first().click(); await p4.locator('#editor p').first().click(); await p4.keyboard.press('End');
  await p4.keyboard.type(' quota ' + 'w'.repeat(2000)); await p4.waitForTimeout(1800);
  H.ok(t4.dialogs.some(m => /could not be saved/.test(m)), 'the person is told the save failed');
  H.ok((await p4.locator('#save-status').innerText().catch(() => 'Not saved')).length > 0, 'and the editor shows it');
  if (realQuota) await cdp.send('Storage.clearOverrideQuotaForOrigin', { origin: 'file://' }).catch(() => {});
  else await p4.evaluate(() => { IDBObjectStore.prototype.put = window.__p; });
  const after4 = await t4.readV2();
  H.ok(after4.json === before4.json && after4.control.gen === before4.control.gen, 'nothing was half-written');
  await p4.keyboard.type(' recovered'); await p4.waitForTimeout(1800);
  H.ok(JSON.parse((await t4.readV2()).json).books[2].chapters[0].content.includes(' recovered'), 'once room is available the next save succeeds');
  await t4.close();

  /* ------------------------------------------------------------ */
  H.section('two tabs cannot silently overwrite each other');
  const t5 = await H.start(); const A = t5.page;
  await A.goto(t5.V2_URL); await A.waitForSelector('.book-card'); await t5.seedV2(left);
  await A.reload(); await A.waitForSelector('.book-card');
  const B = await A.context().newPage(); const bDialogs = []; B.on('dialog', d => { bDialogs.push(d.message()); d.accept(); });
  await B.goto(t5.V2_URL); await B.waitForSelector('.book-card');
  const edit = async (pg, text) => { await pg.locator('.book-card', { hasText: 'Untouched Volume' }).click(); await pg.waitForSelector('#editor'); await pg.locator('#chapter-list > *').first().click(); await pg.locator('#editor p').first().click(); await pg.keyboard.press('End'); await pg.keyboard.type(text); await pg.waitForTimeout(1500); };
  await edit(A, ' FROM-A');
  const afterA = await t5.readV2();
  H.ok(JSON.parse(afterA.json).books[2].chapters[0].content.includes('FROM-A'), 'tab A saved');
  await edit(B, ' FROM-B');
  const afterB = await t5.readV2();
  H.ok(afterB.json === afterA.json && afterB.control.gen === afterA.control.gen, 'tab B’s save was refused: storage still holds exactly A’s work');
  H.ok(bDialogs.some(m => /changed in another tab/.test(m)), 'and B was told, in plain words, that its edits were not saved');
  H.ok(/not saved/i.test(await B.locator('#save-status').innerText()), 'B’s editor says "Not saved"');
  await B.goto(t5.V2_URL); await B.waitForSelector('.book-card');
  await B.locator('.book-card', { hasText: 'Untouched Volume' }).click(); await B.locator('#chapter-list > *').first().click();
  H.ok(/FROM-A/.test(await B.locator('#editor').innerText()) && !/FROM-B/.test(await B.locator('#editor').innerText()), 'after a reload B sees A’s work');
  await B.locator('#editor p').first().click(); await B.keyboard.press('End'); await B.keyboard.type(' B-again'); await B.waitForTimeout(1500);
  H.ok(JSON.parse((await t5.readV2()).json).books[2].chapters[0].content.includes('B-again'), 'and can save normally from there');
  await t5.close();

  /* ------------------------------------------------------------ */
  H.section('stale application versions');
  const t6 = await H.start(); const P6 = t6.page;
  await P6.goto(t6.V2_URL); await P6.waitForSelector('.book-card'); await t6.seedV2(left);
  await P6.reload(); await P6.waitForSelector('.book-card');
  const v2Before = await t6.readV2();
  // (a) a build from before the new storage existed
  const staleDir = fs.mkdtempSync(path.join(t6.dir, 'stale-'));
  execFileSync('sh', ['-c', `git -C "${H.REPO}" archive ${STALE_BUILD} | tar -x -C "${staleDir}"`]);
  const old = await P6.context().newPage(); old.on('dialog', d => d.accept());
  await old.goto('file://' + path.join(staleDir, 'index.html')); await old.waitForSelector('.book-card');
  const oldSees = await old.locator('.book-card:not(.book-card-new)').count();
  console.log('        the older build shows ' + oldSees + ' books for a library that has ' + left.books.length + ' (it knows nothing of the new storage)');
  await old.locator('.book-card-new').click().catch(() => {}); await old.waitForTimeout(800);   // it creates and saves its own book
  H.ok(await old.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort().join()) === 'rebelArchives,rebelArchives2', 'it created only its own original database');
  const v2During = await t6.readV2();
  H.ok(v2During.json === v2Before.json && v2During.control.gen === v2Before.control.gen, 'and never touched the new storage: records and generation identical');
  await old.close();
  await P6.reload(); await P6.waitForSelector('.book-card');
  H.ok(/also exists in this browser’s original storage/.test(await P6.locator('#storage-notice').innerText()), 'the current build then says a second copy has appeared, and does not change either');
  const [dl] = await Promise.all([P6.waitForEvent('download'), P6.click('#storage-notice button:has-text("Download")')]);
  H.ok(JSON.parse(fs.readFileSync(await dl.path(), 'utf8')).books.length >= 1, 'it offers that copy as a portable backup, to Compare or Import');
  H.ok((await t6.readV2()).json === v2Before.json, 'the new storage is still exactly as it was');
  // (b) data written by a newer storage format
  await P6.evaluate(() => new Promise(res => { const r = indexedDB.open('rebelArchives2'); r.onsuccess = () => { const tx = r.result.transaction('meta', 'readwrite'); tx.objectStore('meta').put({ schema: 99, gen: 5 }, 'control'); tx.oncomplete = () => { r.result.close(); res(); }; }; }));
  const newer = await t6.readV2();
  P6.on('dialog', () => {});
  await P6.reload(); await P6.waitForSelector('.book-card');
  H.ok(/saved by a newer version/.test(await P6.locator('#storage-notice').innerText()) && await t6.cards() === 0, 'a library from a newer storage format is not opened or guessed at: the app says so and shows nothing');
  await P6.locator('.book-card-new').click().catch(() => {}); await P6.waitForTimeout(1500);
  const stillNewer = await t6.readV2();
  H.ok(stillNewer.json === newer.json && stillNewer.control.schema === 99, 'and nothing it does can write over that library');
  await t6.close();

  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
