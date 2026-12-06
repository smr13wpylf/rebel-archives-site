/* D-025 P2: staged Restore, driven through the real dialog (and, where a race needs it, the real engine) in headless Chromium on Linux.
   Synthetic libraries only; every library here is invented. This says nothing about Brave/Windows or the iPad.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/staged.browser.js      (ONLY=a,b to run some sections) */
const fs = require('fs'), os = require('os'), path = require('path');
const H = require('./helpers.js');
const { writeBackup } = require('../fixtures/staged-fixtures.js');
const { rich } = require('../fixtures/storage-libraries.js');
const { left, right } = require('../fixtures/merge-libraries.js');

const PAGE = fs.readFileSync(path.join(__dirname, '..', 'lib', 'staged-page.js'), 'utf8');
const copy = o => JSON.parse(JSON.stringify(o));
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const want = k => !ONLY || ONLY.includes(k);
const ANCHOR = 'rebelArchives2';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* a library with every field restoring keeps present, so what comes back can be compared field for field */
function complete(lib) {
  const out = copy(lib);
  out.books.forEach((b, i) => {
    b.spine = b.spine || '#8c6d4a'; b.createdAt = b.createdAt || 1700000000000 + i; b.updatedAt = b.updatedAt || 1700000001000 + i; b.goalWords = b.goalWords || 500; b.notePlacement = b.notePlacement || 'foot';
    b.dailyProgress = b.dailyProgress || {}; b.lastTotalWords = 0; if (!b.chapters.length) b.chapters = [{ id: b.id + '-c0', title: 'Chapter 1', content: '<p></p>' }];
    b.chapters = b.chapters.map(c => ({ id: c.id, title: c.title || '', content: c.content || '' }));
    b.sources = [{ name: 'import-' + i + '.docx', size: 1000 + i, modified: 1700000000000 + i, sha256: 'ab'.repeat(32), contentSha256: 'cd'.repeat(32), converter: 'docx', importedAt: 1700000002000 + i, session: 'sess' + i }];
    delete b.futureBookField;
  });
  delete out.futureTopLevel;
  return out;
}

(async () => {
  const t = await H.start({ persistent: true }), page = t.page;
  page.setDefaultTimeout(60000);
  const URL = H.APP_URL + '?storage=v2&staged=1', PLAIN = H.APP_URL + '?storage=v2';
  const load = async (pg, url) => { await (pg || page).goto(url || URL); await (pg || page).waitForSelector('.book-card'); await (pg || page).evaluate(PAGE); };
  const files = (lib, name, o) => writeBackup(path.join(t.dir, 'src'), name, lib, o);
  const dbs = (pg) => (pg || page).evaluate(() => T.names());
  const gens = async (pg) => (await dbs(pg)).filter(n => n !== ANCHOR && n.indexOf(ANCHOR + '-g') === 0);
  const digestAnchor = (pg, o) => (pg || page).evaluate(o => T.digest('rebelArchives2', o), o);
  const body = (pg) => (pg || page).locator('#staged-body').innerText();
  const text = async (sel, pg) => (await (pg || page).locator(sel).innerText()).replace(/\s+/g, ' ');

  /* ---- drive the dialog ---- */
  async function openPlan(fs_, pg) {
    pg = pg || page;
    await pg.click('#btn-staged'); await pg.click('#staged-choose');
    await pg.setInputFiles('#staged-file', fs_);
    await pg.waitForSelector('#staged-plan-head, #staged-body .compare-warning, #staged-body .compare-note, #staged-status:not(:empty)', { timeout: 120000 });
  }
  async function recover(pg) {
    pg = pg || page;
    const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#staged-body >> text=Download recovery file')]);
    await pg.waitForSelector('#staged-body .import-confirm input[type=checkbox]'); await pg.check('#staged-body .import-confirm input[type=checkbox]');
    return JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  }
  async function toReview(fs_, o) {
    o = o || {}; const pg = o.page || page;
    await openPlan(fs_, pg); await recover(pg);
    await pg.click('#staged-start');
    await pg.waitForSelector('#staged-verified, #staged-body .compare-warning', { timeout: 300000 });
  }
  async function activate(pg) {
    pg = pg || page;
    await pg.fill('#staged-typed', 'ACTIVATE'); await pg.click('#staged-activate');
    await pg.waitForSelector('#staged-done, #staged-refused', { timeout: 120000 });
  }
  const reloadApp = async (pg, url) => { await load(pg, url); };

  /* ================================================================================================================== */
  if (want('a')) {
    H.section('A. the flag, and the new storage only');
    await load(page, PLAIN);
    H.ok(await page.locator('#btn-staged').isHidden(), 'without ?staged=1 there is no staged-restore button');
    await load(page, URL);
    H.ok(await page.locator('#btn-staged').isVisible(), 'with ?staged=1 it is there');
    await load(page, PLAIN);
    H.ok(await page.locator('#btn-staged').isHidden() && !(await page.evaluate(() => JSON.stringify(Object.keys(localStorage)))).includes('staged'), 'the flag is not remembered: the next page load without it has no button, and nothing was written to localStorage');

    H.section('A2. nothing saved yet: refused politely, nothing created');
    await load(page, URL);
    H.ok((await dbs()).join() === ANCHOR, 'an empty new storage: only the anchor exists');
    const f0 = await files(complete(rich), 'src-empty');
    await openPlan(f0);
    H.ok(await page.locator('#staged-start').isEnabled(), 'an empty library needs no recovery file');
    await page.click('#staged-start');
    await page.waitForSelector('#staged-body .compare-warning');
    H.ok(/nothing saved in it yet/.test(await body()), 'it says the library has nothing saved yet: ' + (await text('#staged-body')).slice(0, 120));
    H.ok((await gens()).length === 0 && await page.evaluate(() => RebelStaged.readOp('rebelArchives2')) === null, 'no generation and no operation record was created');
    await page.click('#staged-actions >> text=Close');
  }

  /* ================================================================================================================== */
  const SRC = complete(rich);
  let result = {};
  if (want('b')) {
    H.section('B. the whole flow on a library that has books: plan, copy, check from storage, approve, switch');
    await load(page, URL);
    await t.seedV2(left);
    await load(page, URL);
    const before = { all: await digestAnchor(), stores: await digestAnchor(page, { stores: ['books', 'chapters'], skipMeta: ['control'] }), control: await page.evaluate(() => T.meta('rebelArchives2', 'control')) };
    const srcFiles = await files(SRC, 'src-b', { parts: 2 });
    await openPlan(srcFiles);
    H.ok(/7 books, 42 chapters/.test(await text('#staged-plan-head')), 'the plan says what the backup holds: ' + await text('#staged-plan-head'));
    H.ok(/every one of the 7 books matches its checksum/.test(await body()), 'the set was checked against its checksums');
    H.ok(/A new, separate copy/.test(await body()) && /not touched and stays the one in use/.test(await body()) && /Nothing is deleted/.test(await body()), 'it states what will and will not happen');
    H.ok(await page.locator('#staged-start').isDisabled(), 'creating the copy is blocked until a recovery file is confirmed');
    const recovery = await recover();
    H.ok(recovery.books.length === left.books.length, 'the recovery file is a full copy of the library in use (' + recovery.books.length + ' books)');
    H.ok(await page.locator('#staged-start').isEnabled(), 'then it is enabled');
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('#staged-start');
    await page.waitForSelector('#staged-verified', { timeout: 120000 });
    const review = await text('#staged-body');
    H.ok(/7 books and 42 chapters were read back from the staged copy and every one matches/.test(review), 'checked from storage: ' + review.slice(0, 150));
    H.ok(/matched the checksum the backup was made with/.test(review), 'the source checksum is reported separately from the stored check');
    H.ok(/stored exactly as in the file|changed in ways restoring has always allowed/.test(review) && /lastTotalWords/.test(review), 'permitted changes are named, apart from the checksum claim: ' + (review.match(/changed in ways[^;]*/) || [''])[0]);
    H.ok(/In use now: 3 books\. Staged copy: 7 books\. In both: 3\. Only in the staged copy: 4\. Only here: 0\./.test(review), 'the difference from the library in use is stated');
    const g = (await gens());
    H.ok(g.length === 1, 'exactly one generation database exists beside the anchor: ' + g.join());
    H.ok(await digestAnchor() === before.all, 'THE LIBRARY IN USE IS BYTE-FOR-BYTE UNTOUCHED while the copy exists (every record of every store, control included, operation record aside)');
    const op = await page.evaluate(() => RebelStaged.readOp('rebelArchives2'));
    H.ok(op && op.kind === 'staged-restore' && op.phase === 'verified' && op.db === g[0] && op.base.gen === before.control.gen, 'the operation record says "verified" and which library it was made against: ' + JSON.stringify({ phase: op && op.phase, base: op && op.base }));
    H.ok(!/Heckel|secret/i.test(JSON.stringify(op)) && JSON.stringify(op).length < 1500, 'the operation record carries no manuscript text (' + JSON.stringify(op).length + ' bytes)');
    const tx = await page.evaluate(() => window.__tx.filter(x => x.puts > 1 || x.bytes > 0));
    H.ok(tx.length >= 2 && tx.every(x => x.bytes <= 48 * 1048576) && tx.every(x => /-g/.test(x.db)), 'every write went to the staged database, in ' + tx.length + ' transaction(s), none over the 48 MiB budget (largest ' + Math.max(...tx.map(x => x.bytes)) + ' bytes)');
    const stagedMan = await page.evaluate(g => T.meta(g, 'manifest'), g[0]);
    H.ok(stagedMan.books.length === 7 && stagedMan.books.every(b => /^[0-9a-f]{64}$/.test(b.fingerprint) && /^[0-9a-f]{64}$/.test(b.source.sha256) && b.source.checked === true), 'the manifest holds, per book, the source checksum (checked) and the stored fingerprint');
    const ctl = await page.evaluate(g => T.meta(g, 'control'), g[0]);
    H.ok(ctl.schema === 1 && ctl.gen === 1 && ctl.generation.kind === 'restore' && ctl.generation.from === ANCHOR && ctl.generation.source.books === 7, 'the copy\'s control record is an ordinary one (schema 1) plus where it came from');

    // approval 2
    H.ok(await page.locator('#staged-activate').isDisabled(), 'Activate is disabled until the word is typed');
    await page.fill('#staged-typed', 'activat'); H.ok(await page.locator('#staged-activate').isDisabled(), '…a wrong word keeps it disabled');
    await page.fill('#staged-typed', 'ACTIVATE'); H.ok(await page.locator('#staged-activate').isEnabled(), '…the right word enables it');
    await page.fill('#staged-typed', '');
    // a library in use is not changed by closing the dialog and reopening the app
    await page.click('#staged-later');
    await load(page, URL);
    H.ok(await digestAnchor() === before.all && (await t.cards()) === 3, 'closing the dialog ("decide later") leaves the library as it was: 3 books');
    const left_ = await page.evaluate(() => RebelGenerations.inspect().then(r => ({ state: r.state, op: r.operation && r.operation.state, gens: r.generations.map(g => g.role) })));
    H.ok(left_.op === 'abandoned' && left_.gens.includes('staged-complete'), 'the kept copy is found again, as a staged copy waiting: ' + JSON.stringify(left_));
    H.ok(/staged copy of 7 books/.test(await text('#storage-notice')) || /did not finish/.test(await text('#storage-notice')), 'and the page says so: ' + (await text('#storage-notice')).slice(0, 120));

    // review it again from storage, then activate
    await page.click('#btn-staged'); await page.click('#staged-recover');
    await page.waitForSelector('#staged-review');
    await page.click('#staged-review');
    await page.waitForSelector('#staged-verified', { timeout: 120000 });
    H.ok(/7 books and 42 chapters were read back/.test(await text('#staged-body')), 'it was re-verified from storage in a later session (nothing remembered in memory)');
    await activate();
    H.ok(/now the library in use/.test(await text('#staged-body')), 'activation reports success');
    const during = await page.evaluate(() => RebelStaged.readOp('rebelArchives2'));
    H.ok(during === null, 'the operation record was removed by the same transaction that switched the pointer');
    await reloadApp(page, URL);
    const act = await page.evaluate(() => T.loadActive());
    H.ok(act.via === 'pointer' && act.database === g[0], 'after a reload the app opens the staged generation through the anchor\'s pointer');
    const actl = JSON.parse(act.json);
    H.ok(await t.cards() === 7 && actl.books.map(b => b.id).join() === SRC.books.map(b => b.id).join(), 'it shows the restored 7 books, in the file\'s order, with the file\'s ids');
    const ac = await page.evaluate(() => T.meta('rebelArchives2', 'control'));
    H.ok(ac.schema === 2 && ac.active === g[0] && ac.previous === ANCHOR && ac.retained.join() === ANCHOR && ac.gen === before.control.gen + 1, 'the anchor\'s control: schema 2, active the copy, previous and retained the old library, gen +1: ' + JSON.stringify(ac));
    H.ok(await digestAnchor(page, { stores: ['books', 'chapters'], skipMeta: ['control'] }) === before.stores, 'the previous library\'s records (library, every book, every chapter) are byte-for-byte what they were');
    H.ok(actl.settings.theme === left.settings.theme, 'device settings were carried from the library in use (theme ' + actl.settings.theme + ')');
    result = { genName: g[0], lib: actl, before };
    await page.evaluate(() => { window.__tx.length = 0; });
  }

  /* ---- equivalence with today's restore ---- */
  if (want('b') && result.lib) {
    H.section('B2. the result is what today\'s restore gives, field for field');
    const t2 = await H.start(); const p2 = t2.page; p2.setDefaultTimeout(60000);
    await p2.goto(PLAIN); await p2.waitForSelector('.book-card'); await t2.seedV2(left); await p2.goto(PLAIN); await p2.waitForSelector('.book-card');
    const one = (await files(SRC, 'src-one'))[0];
    await t2.choose('full.json', fs.readFileSync(one, 'utf8')); await t2.mode('restore');
    await t2.recover(); await p2.fill('.import-typed', 'REPLACE'); await t2.applyAndWait();
    await p2.reload(); await p2.waitForSelector('.book-card');
    const classic = await p2.evaluate(async () => { const s = RebelStorageV2.create(); const l = await s.load(); s.close(); return JSON.stringify(l); });
    H.ok(classic === JSON.stringify(result.lib), 'the staged result and the ordinary restore are the SAME library, byte for byte (' + classic.length + ' characters)');
    await t2.close();

    H.section('B3. what is preserved');
    const L = result.lib;
    H.ok(L.books.every((b, i) => b.id === SRC.books[i].id && b.chapters.map(c => c.id).join() === SRC.books[i].chapters.map(c => c.id).join()), 'book and chapter ids and the chapter order');
    H.ok(L.books.every((b, i) => b.chapters.every((c, j) => c.content === SRC.books[i].chapters[j].content && c.title === SRC.books[i].chapters[j].title)), 'manuscript text, formatting, embedded images and footnote markup of every chapter, exactly');
    H.ok(L.books.every((b, i) => b.cover === SRC.books[i].cover), 'covers');
    H.ok(L.books.every((b, i) => JSON.stringify(b.sources) === JSON.stringify(SRC.books[i].sources)), 'source provenance');
    H.ok(L.books.every((b, i) => b.createdAt === SRC.books[i].createdAt && b.updatedAt === SRC.books[i].updatedAt), 'creation and modification dates');
    H.ok(L.books.every((b, i) => JSON.stringify(b.dailyProgress) === JSON.stringify(SRC.books[i].dailyProgress)), 'writing history');
    H.ok(L.books.every((b, i) => b.title === SRC.books[i].title && b.author === SRC.books[i].author && b.goalWords === SRC.books[i].goalWords && b.notePlacement === SRC.books[i].notePlacement && b.spine === SRC.books[i].spine), 'title, author, goal, notes placement, spine');
    H.ok(L.settings.theme === left.settings.theme && L.version === left.version, 'library settings stay as they were on this device (theme ' + L.settings.theme + ')');
    const diffs = L.books.filter((b, i) => b.lastTotalWords !== SRC.books[i].lastTotalWords).length;
    H.ok(diffs > 0 && L.books.every(b => typeof b.lastTotalWords === 'number'), 'the one permitted change, lastTotalWords recomputed exactly as a restore does, is named in the review (' + diffs + ' books)');
    const gen = result.genName;
    const meta = await page.evaluate(g => T.meta(g, 'manifest'), gen);
    H.ok(meta.books.some(b => b.sanitized.some(x => /lastTotalWords/.test(x))), 'and recorded per book in the manifest');
    // an edit now goes into the new library, one chapter and the control record, and survives a reload
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.locator('.book-card:not(.book-card-new)').first().locator('.book-card-meta').click(); await page.waitForSelector('#editor');
    await page.locator('#chapter-list > *').first().click(); await page.locator('#editor').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' after the switch');
    await page.waitForFunction(() => /Saved/.test(document.querySelector('#save-status').textContent)); await page.waitForTimeout(500);
    await reloadApp(page, URL);
    const after = JSON.parse((await page.evaluate(() => T.loadActive())).json);
    H.ok(JSON.stringify(after).includes('after the switch'), 'an edit made after the switch is saved into the new library and survives a reload');
    H.ok(await digestAnchor(page, { stores: ['books', 'chapters'], skipMeta: ['control'] }) === result.before.stores, 'while the previous library is still byte-identical');
    const ac2 = await page.evaluate(() => T.meta('rebelArchives2', 'control'));
    const gc = await page.evaluate(g => T.meta(g, 'control'), gen);
    H.ok(ac2.retained.join() === ANCHOR && gc.generation && gc.generation.kind === 'restore' && gc.gen > 1, 'an ordinary save preserved the pointer, the retained list and the copy\'s provenance');
  }


  /* ================================================================================================================== */
  /* helpers for the sections below */
  const wipe = async (pg) => { pg = pg || page; await pg.evaluate(async () => { for (const d of await indexedDB.databases()) await new Promise(r => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; }); }); };
  async function reset(lib) {
    await load(page, URL); await wipe(); await load(page, URL);
    if (lib) { await t.seedV2(lib); await load(page, URL); }
    await page.evaluate(() => { window.__tx.length = 0; });
  }
  const holdAt = (pg, key) => pg.evaluate(k => { window.__held = null; RebelStaged.testHook.fn = (name, info) => { (window.__seen = window.__seen || []).push(name + (info && info.n !== undefined ? ':' + info.n : '')); const key = name + (info && info.n !== undefined ? ':' + info.n : ''); if (key === k) { window.__held = key; return new Promise(r => { window.__resume = r; }); } }; }, key);
  const waitHeld = (pg) => pg.waitForFunction(() => window.__held, null, { timeout: 30000 }).catch(async e => { throw new Error('hold never reached; hooks seen: ' + JSON.stringify(await pg.evaluate(() => window.__seen)).slice(0, 600) + ' budget=' + await pg.evaluate(() => RebelStaged.testHook.budget)); });
  const unhold = (pg) => pg.evaluate(() => { RebelStaged.testHook.fn = null; if (window.__resume) window.__resume(); });
  const nothingLeft = async (label, before) => {
    H.ok((await gens()).length === 0, label + ': no generation database is left');
    H.ok(await page.evaluate(() => RebelStaged.readOp('rebelArchives2')) === null, label + ': no operation record is left');
    if (before) H.ok(await digestAnchor() === before, label + ': the library in use is byte-for-byte untouched');
  };
  const ctx = page.context();
  const newTab = async (url) => { const pg = await ctx.newPage(); pg.setDefaultTimeout(60000); pg.on('dialog', d => d.accept()); await load(pg, url || URL); return pg; };
  const small = (n, tag) => ({ version: 1, settings: { theme: 'dark' }, books: Array.from({ length: n }, (_, i) => ({ id: (tag || 'q') + i, title: 'Small ' + i, author: 'A', spine: '#123456', createdAt: 1, updatedAt: 2, goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 3, chapters: [{ id: (tag || 'q') + i + 'c0', title: 'One', content: '<p>alpha ' + i + '</p>' }, { id: (tag || 'q') + i + 'c1', title: 'Two', content: '<p>beta ' + i + '</p>' }] })) });
  const SMALL = small(12, 's');                      // many small records, so a tiny budget gives many transactions to stop between
  const BUDGET = () => page.evaluate(() => { RebelStaged.testHook.budget = 600; });

  /* ================================================================================================================== */
  if (want('c')) {
    H.section('C. cancellation at every phase leaves nothing behind and the library in use untouched');
    await reset(left);
    const base = await digestAnchor();
    const src = await files(SMALL, 'src-c');

    // C1: while the copy is being written
    await BUDGET();
    await openPlan(src); await recover(); await holdAt(page, 'before-batch:3'); await page.click('#staged-start'); await waitHeld(page);
    H.ok((await gens()).length === 1, 'C1 mid-staging: a partial copy exists');
    await page.click('#staged-cancel'); await unhold(page);
    await page.waitForSelector('#staged-body >> text=The staged copy was removed', { timeout: 60000 });
    await nothingLeft('C1 cancel while staging', base);
    H.ok(/Cancelled/.test(await page.locator('#staged-title').innerText()), 'C1: the dialog says it was cancelled');
    await page.click('#staged-actions >> text=Close');

    // C2: while it is being checked
    await load(page, URL); await BUDGET();
    await openPlan(src); await recover(); await holdAt(page, 'verify-book:2'); await page.click('#staged-start'); await waitHeld(page);
    H.ok((await gens()).length === 1, 'C2 mid-verification: the complete copy exists');
    await page.click('#staged-actions >> text=Cancel and discard the copy'); await unhold(page);
    await page.waitForSelector('#staged-body >> text=The staged copy was removed', { timeout: 60000 });
    await nothingLeft('C2 cancel while verifying', base);
    await page.click('#staged-actions >> text=Close');

    // C3: at the second approval
    await load(page, URL); await openPlan(src); await recover(); await page.click('#staged-start'); await page.waitForSelector('#staged-verified');
    await page.click('#staged-discard'); await page.waitForSelector('#staged-body >> text=The staged copy was removed');
    await nothingLeft('C3 discard at the review', base);
    await page.click('#staged-actions >> text=Close');

    // C4: kept for later, found again, discarded from the recovery screen
    await load(page, URL); await openPlan(src); await recover(); await page.click('#staged-start'); await page.waitForSelector('#staged-verified');
    await page.click('#staged-later'); await load(page, URL);
    H.ok((await gens()).length === 1, 'C4 a kept copy survives a reload');
    await page.click('#btn-staged'); await page.click('#staged-recover'); await page.waitForSelector('#staged-discard-found'); await page.click('#staged-discard-found');
    await page.waitForSelector('#staged-body >> text=The staged copy was removed');
    await nothingLeft('C4 discard a kept copy from the recovery screen', base);
    await page.click('#staged-actions >> text=Close');

    // C5: a write fails half way (as a full disk does): the copy is reported as unfinished, then discarded on request
    await load(page, URL);
    await page.evaluate(() => { RebelStaged.testHook.budget = 600; const put = IDBObjectStore.prototype.put; let n = 0; IDBObjectStore.prototype.put = function () { if (/-g[a-z0-9]+$/.test(this.transaction.db.name) && ++n === 6) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); return put.apply(this, arguments); }; window.__unput = () => { IDBObjectStore.prototype.put = put; }; });
    await openPlan(src); await recover(); await page.click('#staged-start'); await page.waitForSelector('#staged-title >> text=did not complete', { timeout: 30000 }).catch(async e => { throw new Error('no failure screen; dialog says: ' + (await text('#staged-body')).slice(0, 300) + ' | title: ' + await text('#staged-title')); });
    H.ok(/quota/i.test(await body()) && /exactly as it was/.test(await body()), 'C5 a failing write: "' + (await text('#staged-body')).slice(0, 110) + '…"');
    H.ok(await digestAnchor() === base, 'C5: the library in use is untouched by the failure');
    H.ok((await gens()).length === 1, 'C5: the unfinished copy is left (nothing deletes without being asked)');
    await page.evaluate(() => window.__unput()); await page.click('#staged-discard'); await page.waitForSelector('#staged-body >> text=The staged copy was removed');
    await nothingLeft('C5 discard after a failed write', base);
    await page.click('#staged-actions >> text=Close');
  }

  /* ================================================================================================================== */
  if (want('d')) {
    H.section('D. storage room: refused before anything is created');
    await reset(left);
    const base = await digestAnchor();
    const src = await files(SMALL, 'src-d');
    await page.evaluate(() => { window.__est = StorageManager.prototype.estimate; Object.defineProperty(StorageManager.prototype, 'estimate', { configurable: true, value: () => Promise.resolve({ usage: 449000, quota: 450000 }) }); });
    await openPlan(src);
    H.ok(/There does not seem to be room/.test(await text('#staged-room')) && /advisory/.test(await text('#staged-room')), 'the plan screen says there is not room, and that the estimate is advisory');
    await recover(); await page.click('#staged-start'); await page.waitForSelector('#staged-title >> text=There does not seem to be room');
    await nothingLeft('D1 refused for room', base);
    await page.click('#staged-actions >> text=Close');
    await page.evaluate(() => { Object.defineProperty(StorageManager.prototype, 'estimate', { configurable: true, value: () => Promise.reject(new Error('no estimate here')) }); });
    await openPlan(src); await recover(); await page.click('#staged-start'); await page.waitForSelector('#staged-title >> text=There does not seem to be room');
    H.ok(/cannot say how much room/.test(await body()), 'a browser that cannot say how much room there is: refused with that said (nothing is guessed)');
    await nothingLeft('D2 browser cannot say', base);
    await page.click('#staged-actions >> text=Close');
    await page.evaluate(() => { Object.defineProperty(StorageManager.prototype, 'estimate', { configurable: true, value: window.__est }); });
  }

  /* ================================================================================================================== */
  if (want('e')) {
    H.section('E. the operation lock between tabs');
    await reset(left);
    const base = await digestAnchor();
    const src = await files(SMALL, 'src-e');
    await BUDGET();
    await openPlan(src); await recover(); await holdAt(page, 'before-batch:2'); await page.click('#staged-start'); await waitHeld(page);
    const B = await newTab();
    await openPlan(src, B); await recover(B);
    await B.click('#staged-start');
    await B.waitForSelector('#staged-body .compare-warning', { timeout: 60000 });
    H.ok(/already in progress/.test(await body(B)), 'a second tab asking to start is told another staged restore is already in progress: "' + (await text('#staged-body', B)).slice(0, 120) + '"');
    H.ok((await gens()).length === 1, 'it created nothing: still exactly one copy');
    await B.close();
    await unhold(page); await page.waitForSelector('#staged-verified');
    await page.click('#staged-discard'); await page.waitForSelector('#staged-body >> text=removed');
    await nothingLeft('E1', base);
    await page.click('#staged-actions >> text=Close');

    H.section('E2. two tabs start at the same instant: exactly one wins, every time');
    await load(page, URL);
    const Bp = await newTab();
    const tally = { aWins: 0, bWins: 0, both: 0, neither: 0, wrongError: 0 };
    const go = (pg) => pg.evaluate(async () => { const p = await E.prepare(window.__lib); try { const r = await RebelStaged.begin({ plan: p.plan, label: 't' }); window.__jobs = { j: r.job }; return { ok: !!r.started }; } catch (e) { return { ok: false, name: e.name }; } });
    for (let i = 0; i < 14; i++) {
      await page.evaluate(l => { window.__lib = l; }, small(2)); await Bp.evaluate(l => { window.__lib = l; }, small(2));
      const [ra, rb] = await Promise.all([go(page), go(Bp)]);
      if (ra.ok && rb.ok) tally.both++; else if (!ra.ok && !rb.ok) tally.neither++; else if (ra.ok) tally.aWins++; else tally.bWins++;
      const winner = ra.ok ? page : Bp, loser = ra.ok ? rb : ra;
      if (!ra.ok !== !rb.ok && !/OperationLockedError|OperationAbandonedError/.test(loser.name || '')) tally.wrongError++;
      if (ra.ok !== rb.ok) await winner.evaluate(() => window.__jobs.j.discard());
    }
    H.ok(tally.both === 0 && tally.neither === 0 && tally.wrongError === 0 && tally.aWins + tally.bWins === 14, '14 simultaneous starts: exactly one winner each time (' + tally.aWins + ' / ' + tally.bWins + '), the loser told the lock is held, never two, never none');
    await Bp.close();
    await nothingLeft('E2', base);
  }

  /* ================================================================================================================== */
  if (want('f')) {
    H.section('F. an edit in another tab during staging stops the activation; nothing is overwritten');
    await reset(left);
    const src = await files(SMALL, 'src-f');
    await BUDGET();
    await openPlan(src); await recover(); await holdAt(page, 'before-batch:3'); await page.click('#staged-start'); await waitHeld(page);
    const B = await newTab(PLAIN);
    await B.locator('.book-card:not(.book-card-new)').first().locator('.book-card-meta').click(); await B.waitForSelector('#editor');
    await B.locator('#chapter-list > *').first().click(); await B.locator('#editor').click(); await B.keyboard.press('Control+End'); await B.keyboard.type(' written in the other tab during staging');
    await B.waitForFunction(() => /Saved/.test(document.querySelector('#save-status').textContent)); await B.waitForTimeout(700);
    await unhold(page); await page.waitForSelector('#staged-verified');
    const editedAnchor = await digestAnchor();
    await page.fill('#staged-typed', 'ACTIVATE'); await page.click('#staged-activate'); await page.waitForSelector('#staged-refused', { timeout: 60000 });
    H.ok(/changed after staging began/.test(await text('#staged-refused')) && /nothing you wrote was overwritten/.test(await text('#staged-refused')), 'activation refuses: "' + (await text('#staged-refused')).slice(0, 130) + '…"');
    const ctl = await page.evaluate(() => T.meta('rebelArchives2', 'control'));
    H.ok(ctl.schema === 1 && !ctl.active, 'the pointer was not set');
    H.ok(await digestAnchor() === editedAnchor, 'the library in use is exactly as the other tab left it');
    H.ok((await page.evaluate(() => T.loadActive())).json.includes('written in the other tab during staging'), 'the edit made in the other tab is in the library in use');
    H.ok((await gens()).length === 1 && await page.evaluate(() => RebelStaged.readOp('rebelArchives2').then(o => o && o.phase)) === 'staged', 'the staged copy is kept, not activated, and offered for discarding');
    await page.click('#staged-discard'); await page.waitForSelector('#staged-body >> text=removed');
    await B.close(); await page.click('#staged-actions >> text=Close');

    H.section('F2. a save and an activation at the same instant: one of them wins, the other is refused, nothing is lost');
    const tally = { activated: 0, saved: 0, lost: 0, both: 0 };
    const Bp = await newTab(PLAIN);
    for (let i = 0; i < 24; i++) {
      await reset(small(2, 'r' + i));
      await Bp.goto(PLAIN); await Bp.waitForSelector('.book-card'); await Bp.evaluate(PAGE);
      const st = await page.evaluate(async lib => { const r = await E.stage(lib, {}); return r.report.ok; }, small(3, 'n' + i));
      if (!st) throw new Error('staging for the race did not verify');
      await Bp.evaluate(async () => { window.__s = RebelStorageV2.create(); window.__l = await window.__s.load(); window.__l.books[0].chapters[0].content += '<p>RACE-EDIT</p>'; });
      const delay = (i % 8);
      const [act, sv] = await Promise.all([
        page.evaluate(async d => { await new Promise(r => setTimeout(r, d)); try { await E.job().activate(); return { ok: true }; } catch (e) { return { ok: false, name: e.name, code: e.code }; } }, 4 - Math.min(delay, 4)),
        Bp.evaluate(async d => { await new Promise(r => setTimeout(r, d)); try { await window.__s.save(window.__l); return { ok: true }; } catch (e) { return { ok: false, name: e.name }; } }, delay)
      ]);
      const inActive = (await page.evaluate(() => T.loadActive().then(r => r.json.includes('RACE-EDIT'))));
      const inAnchor = (await page.evaluate(() => RebelStorageV2.create({ anchor: 'rebelArchives2', target: 'rebelArchives2' }).load().then(l => JSON.stringify(l).includes('RACE-EDIT'))));
      if (act.ok && sv.ok) tally.both++;
      else if (act.ok && !sv.ok) tally.activated++;
      else if (!act.ok && sv.ok) tally.saved++;
      else tally.lost++;
      if (sv.ok && !inAnchor) tally.lost++;             // a save that said "saved" must be in the library it was saved to
      if (act.ok && inActive) tally.lost++;             // the new library must not contain an edit that was refused
    }
    H.ok(tally.both === 0 && tally.lost === 0 && tally.activated + tally.saved === 24, '24 races, varied offsets: ' + tally.saved + ' ended "edit saved, activation refused", ' + tally.activated + ' "activated, the save refused"; 0 both, 0 neither, 0 lost');
    await Bp.close();
  }

  /* ================================================================================================================== */
  if (want('g')) {
    H.section('G. stale tabs');
    await reset(left);
    const src = await files(SMALL, 'src-g');
    const B = await newTab(PLAIN);                       // opened BEFORE the switch, on the library in use
    await B.locator('.book-card:not(.book-card-new)').first().locator('.book-card-meta').click(); await B.waitForSelector('#editor');
    await B.locator('#chapter-list > *').first().click(); await B.locator('#editor').click();
    await openPlan(src); await recover(); await page.click('#staged-start'); await page.waitForSelector('#staged-verified', { timeout: 30000 }).catch(async e => { throw new Error('G: start-disabled=' + await page.locator('#staged-start').isDisabled().catch(() => 'n/a') + ' recovery: ' + (await text('#staged-body .import-section:last-of-type').catch(() => '?')).slice(0, 200) + ' status: ' + (await text('#staged-status')) + ' dialog: ' + (await text('#staged-title')) + ' / ' + (await text('#staged-body')).slice(0, 400)); }); await activate();
    const anchorBefore = await digestAnchor(); const genName = await page.evaluate(() => T.meta('rebelArchives2', 'control').then(c => c.active));
    const genBefore = await page.evaluate(g => T.digest(g), genName);
    await B.waitForSelector('#storage-notice:not([hidden])', { state: 'attached', timeout: 20000 }).catch(async e => { throw new Error('no notice in the stale tab; its state: ' + JSON.stringify(await B.evaluate(() => ({ html: document.querySelector('#storage-notice').outerHTML.slice(0, 200), url: location.href })))); });
    H.ok(/switched in another tab/.test(await text('#storage-notice', B)), 'the other tab is told: "' + (await text('#storage-notice', B)).slice(0, 110) + '"');
    await B.keyboard.press('Control+End'); await B.keyboard.type(' typed into a library that was replaced'); await B.waitForTimeout(2200);
    H.ok(/Not saved/i.test(await text('#save-status', B)), 'typing in it says "Not saved": ' + (await text('#save-status', B)));
    H.ok(await digestAnchor() === anchorBefore && await page.evaluate(g => T.digest(g), genName) === genBefore, 'and wrote NOTHING into either library');
    // a tab that missed the broadcast (opened from the cache, say): the storage itself refuses its save
    const C = await ctx.newPage(); await C.goto(PLAIN); await C.waitForSelector('.book-card'); await C.evaluate(PAGE);
    const r = await C.evaluate(async () => { const s = RebelStorageV2.create(); await s.load(); return { via: s.where().via }; });
    H.ok(r.via === 'pointer', 'a tab opened after the switch follows the pointer to the new library');
    await C.close(); await B.close();
  }


  /* ================================================================================================================== */
  if (want('h')) {
    H.section('H. a staged copy that was damaged after it was written is caught from storage, and cannot be activated');
    const lib = small(5, 'h');
    const damage = {
      'one character flipped in a chapter': (g, b, c) => T_put(g, 'chapters', [b, c], v => Object.assign({}, v, { content: v.content.replace('alpha', 'alphb') })),
      'a chapter record deleted': (g, b, c) => T_put(g, 'chapters', [b, c], () => undefined),
      'an extra chapter record nothing refers to': (g, b) => T_put(g, 'chapters', [b, 'orphan'], () => ({ id: 'orphan', title: 'x', content: '<p>x</p>' })),
      'a chapter emptied to an empty string': (g, b, c) => T_put(g, 'chapters', [b, c], v => Object.assign({}, v, { content: '' })),
      'a chapter whose content is not text': (g, b, c) => T_put(g, 'chapters', [b, c], v => Object.assign({}, v, { content: 5 })),
      'a book title changed': (g, b) => T_put(g, 'books', b, v => Object.assign({}, v, { title: 'Renamed' })),
      'two chapters swapped': (g, b, c, c2) => T_swap(g, b, c, c2),
      'a book record deleted': (g, b) => T_put(g, 'books', b, () => undefined),
      'a fingerprint in the manifest altered': (g) => T_put(g, 'meta', 'manifest', v => { const m = JSON.parse(JSON.stringify(v)); m.books[1].fingerprint = '0'.repeat(64); return m; }),
      'the book order in the library record changed': (g) => T_put(g, 'meta', 'library', v => Object.assign({}, v, { books: v.books.slice().reverse() })),
      'a book that the library record lists removed from it': (g) => T_put(g, 'meta', 'library', v => Object.assign({}, v, { books: v.books.slice(1) }))
    };
    const T_put = (g, store, key, fn) => page.evaluate(([g, store, key, fn]) => T.rawPut(g, store, key, eval('(' + fn + ')')), [g, store, key, fn.toString()]);
    const T_swap = (g, b, c, c2) => page.evaluate(async ([g, b, c, c2]) => { const x = await T.rawGet(g, 'chapters', [b, c]), y = await T.rawGet(g, 'chapters', [b, c2]); await T.rawPut(g, 'chapters', [b, c], () => Object.assign({}, x, { content: y.content })); await T.rawPut(g, 'chapters', [b, c2], () => Object.assign({}, y, { content: x.content })); }, [g, b, c, c2]);
    for (const name of Object.keys(damage)) {
      await reset(left);
      const base = await digestAnchor();
      const r = await page.evaluate(l => E.stage(l, {}), lib);
      H.ok(r.started && r.report.ok && r.report.mode === 'manifest', name + ': an undamaged copy passes first (manifest mode)');
      await damage[name](r.genName, 'h1', 'h1c0', 'h1c1');
      const v = await page.evaluate(() => E.job().verify().then(v => ({ ok: v.ok, p: v.problems.map(q => q.problem) })));
      H.ok(!v.ok && v.p.length > 0, name + ': caught — "' + (v.p[0] || '').slice(0, 90) + '"');
      const act = await page.evaluate(() => E.job().activate().then(() => 'activated', e => e.name + ':' + e.code));
      H.ok(act !== 'activated', name + ': activation refuses (' + act + ')');
      H.ok(await digestAnchor() === base, name + ': the library in use is untouched');
      await page.evaluate(() => E.job().discard());
    }

    H.section('H2. the same damage through the screen: the review says it did not pass and offers no activation');
    await reset(left);
    const src = await files(lib, 'src-h2');
    await openPlan(src); await recover();
    await holdAt(page, 'verify-start'); await page.click('#staged-start'); await waitHeld(page);
    const gname = (await gens())[0];
    await page.evaluate(g => T.rawPut(g, 'chapters', ['h2', 'h2c1'], v => Object.assign({}, v, { content: v.content + '<p>tampered</p>' })), gname);
    await unhold(page); await page.waitForSelector('#staged-body .compare-warning', { timeout: 60000 });
    H.ok(/did NOT pass checking from storage/.test(await body()) && await page.locator('#staged-activate').count() === 0, 'review: "did NOT pass", and there is no activate button');
    await page.click('#staged-discard'); await page.waitForSelector('#staged-title >> text=Discarded');
    H.ok((await gens()).length === 0, 'and the damaged copy can be discarded');
  }

  /* ================================================================================================================== */
  if (want('i')) {
    H.section('I. later switches, returning, kept libraries');
    await reset(left);
    const orig = await page.evaluate(() => T.loadActive().then(r => r.json));
    const ctl = () => page.evaluate(() => T.meta('rebelArchives2', 'control'));
    const A = small(3, 'a'), Bk = small(4, 'b');
    const ra = await page.evaluate(l => E.stage(l, { key: 'a' }), A);
    await page.evaluate(() => E.job('a').activate());
    let c = await ctl();
    H.ok(c.schema === 2 && c.active === ra.genName && c.previous === 'rebelArchives2', 'first switch: pointer names the new library, previous = the original');
    H.ok(await page.evaluate(() => RebelStaged.readOp('rebelArchives2')) === null, 'the operation record went with the switch');
    const rb = await page.evaluate(l => E.stage(l, { key: 'b' }), Bk);
    await page.evaluate(() => E.job('b').activate());
    c = await ctl();
    H.ok(c.active === rb.genName && c.previous === ra.genName, 'a later switch: previous = the library that was in use');
    H.ok(c.retained.indexOf('rebelArchives2') >= 0 && c.retained.indexOf(ra.genName) >= 0, 'both earlier libraries are kept (retained), nothing deleted: ' + JSON.stringify(c.retained));
    H.ok((await dbs()).length === 3 + 0 || (await dbs()).filter(n => /rebelArchives2/.test(n)).length === 3, 'three libraries exist side by side');
    const afterB = await page.evaluate(() => T.loadActive().then(r => JSON.parse(r.json).books.map(b => b.id)));
    H.ok(afterB.join() === 'b0,b1,b2,b3', 'the library in use is the second restore');

    // edit in the new library, then go back: the edit stays where it was made
    await page.evaluate(async () => { const s = RebelStorageV2.create(); const l = await s.load(); l.books[0].chapters[0].content += '<p>EDIT-IN-B</p>'; await s.save(l); s.close(); });
    const ret1 = await page.evaluate(n => RebelStaged.returnTo({ anchor: 'rebelArchives2', to: n }), ra.genName);
    H.ok(ret1.switched, 'return to the first restore: switched');
    const nowA = await page.evaluate(() => T.loadActive().then(r => JSON.parse(r.json).books.map(b => b.id)));
    H.ok(nowA.join() === 'a0,a1,a2', 'the library in use is the first restore again');
    H.ok(!(await page.evaluate(() => T.loadActive().then(r => r.json))).includes('EDIT-IN-B'), 'the edit made in the other library did not follow');
    const ret2 = await page.evaluate(() => RebelStaged.returnTo({ anchor: 'rebelArchives2', to: 'rebelArchives2' }));
    H.ok(ret2.switched && (await page.evaluate(() => T.loadActive().then(r => r.json))) === orig, 'return to the ORIGINAL library: byte-identical to what it was before any restore');
    const ret3 = await page.evaluate(n => RebelStaged.returnTo({ anchor: 'rebelArchives2', to: n }), rb.genName);
    H.ok(ret3.switched && (await page.evaluate(() => T.loadActive().then(r => r.json))).includes('EDIT-IN-B'), 'and forward again: the edit is still in that library');
    c = await ctl();
    H.ok(c.retained.length >= 2 && (await page.evaluate(() => RebelGenerations.inspect().then(i => i.generations.length))) === 2, 'nothing was deleted by any of it');

    H.section('I2. returning refuses what it should, and the way out of a missing library');
    const err = (to) => page.evaluate(n => RebelStaged.returnTo({ anchor: 'rebelArchives2', to: n }).then(() => 'ok', e => e.code + ' | ' + e.message.slice(0, 90)), to);
    H.ok(/^already-active/.test(await err(rb.genName)), 'return to the library already in use: refused');
    H.ok(/^not-kept/.test(await err('rebelArchives2-gzzzzzz')), 'return to something that is not a kept library: refused');
    await page.evaluate(([g]) => T.rawPut(g, 'chapters', ['a0', 'a0c0'], () => undefined), [ra.genName]);
    const dmg = await err(ra.genName);
    H.ok(/^target-damaged/.test(dmg), 'return to a kept library that is damaged: refused before anything moves — ' + dmg);
    H.ok((await ctl()).active === rb.genName, 'the pointer did not move');
    // the library in use disappears (browser storage lost it): the pointer can still be moved back to a kept one
    await page.evaluate(n => new Promise(r => { const q = indexedDB.deleteDatabase(n); q.onsuccess = q.onerror = q.onblocked = r; }), rb.genName);
    const ins = await page.evaluate(() => RebelGenerations.inspect().then(i => i.state));
    H.ok(ins === 'blocking', 'the app sees that the library it points to is gone and calls the state "' + ins + '" (it will not open it or make a new empty one)');
    const out = await err('rebelArchives2');
    H.ok(out === 'ok', 'the way out: return to the kept original — ' + out);
    H.ok((await page.evaluate(() => T.loadActive().then(r => r.json))) === orig, 'and it is byte-identical to the original');
  }

  /* ================================================================================================================== */
  if (want('j')) {
    H.section('J. backup compatibility: what the staged restore accepts, and what it refuses and says');
    const dir = path.join(t.dir, 'src-j'); fs.mkdirSync(dir, { recursive: true });
    const lib = small(6, 'j');
    const refuse = async (label, f, re) => {
      await reset(left); const base = await digestAnchor();
      await openPlan(Array.isArray(f) ? f : [f]);
      const txt = ((await body()) + ' ' + (await text('#staged-status'))).replace(/\s+/g, ' ');
      H.ok(re.test(txt) && await page.locator('#staged-start:not([disabled])').count() === 0, label + ': refused — "' + txt.replace(/^Staged restore:[^.]*\./, '').slice(0, 130) + '"');
      H.ok(await digestAnchor() === base && (await gens()).length === 0, label + ': nothing written, nothing created');
      await page.click('#staged-actions >> text=Close').catch(() => 0);
    };
    // accepted shapes, all the way through
    const full = async (label, f, n) => {
      await reset(left);
      await toReview(f); H.ok(await page.locator('#staged-verified').count() === 1, label + ': staged and verified from storage');
      await activate(); H.ok(await page.locator('#staged-done').count() === 1, label + ': activated');
      const ids = await page.evaluate(() => T.loadActive().then(r => JSON.parse(r.json).books.map(b => b.id)));
      H.ok(ids.length === n && ids[0] === 'j0', label + ': ' + n + ' books in the new library, in order');
    };
    await full('v1 backup without checksums', await files(lib, 'j-v1', { trailer: false }), 6);
    await full('single-file backup with checksums', await files(lib, 'j-one'), 6);
    await full('three-part set', await files(lib, 'j-set', { parts: 3 }), 6);

    const bare = path.join(dir, 'bare.json'); fs.writeFileSync(bare, JSON.stringify(lib.books));
    const single = path.join(dir, 'single.json'); fs.writeFileSync(single, JSON.stringify(lib.books[0]));
    const empty = path.join(dir, 'empty.json'); fs.writeFileSync(empty, '');
    const damaged = path.join(dir, 'damaged.json'); fs.writeFileSync(damaged, JSON.stringify(lib).slice(0, 400));
    const nobooks = path.join(dir, 'nobooks.json'); fs.writeFileSync(nobooks, JSON.stringify({ version: 1, books: [] }));
    await refuse('a bare list of books', bare, /bare list of books|Import as copies/i);
    await refuse('a single book', single, /single book|Import as copies/i);
    await refuse('an empty file', empty, /is empty/);
    await refuse('a damaged file', damaged, /\S/);
    await refuse('a backup with no books', nobooks, /no books/i);
    const one = (await files(lib, 'j-tamper'))[0];
    fs.writeFileSync(one, fs.readFileSync(one, 'utf8').replace('alpha 2', 'alpha X'));
    await refuse('a backup whose content no longer matches its checksum', one, /[Cc]hecksum/);
    const set3 = await files(lib, 'j-miss', { parts: 3 });
    await refuse('a set with a part missing', [set3[0], set3[2]], /part|set/i);
    const dup = { version: 1, books: [lib.books[0], Object.assign({}, lib.books[1], { id: lib.books[0].id })] };
    const dupf = path.join(dir, 'dup.json'); fs.writeFileSync(dupf, JSON.stringify(dup));
    await reset(left); await toReview([dupf]);
    const rv = (await text('#staged-body'));
    H.ok(await page.locator('#staged-verified').count() === 1 && /book id/i.test(rv), 'two books with the same id: staged and verified, and the change is reported in the review — "' + rv.slice(rv.indexOf('changed in ways') - 12, rv.indexOf('changed in ways') + 380) + '…"');
    await activate();
    const dids = await page.evaluate(() => T.loadActive().then(r => JSON.parse(r.json).books.map(b => b.id)));
    H.ok(dids.length === 2 && dids[0] === 'j0' && dids[1] !== 'j0', 'both books kept, the second under a new id: ' + dids.join());

    // a record over the hard limit, for real (about 100 MiB of text in one chapter)
    const big = path.join(dir, 'big.json');
    const fd = fs.openSync(big, 'w'); const head = JSON.stringify({ version: 1, books: [Object.assign({}, lib.books[0], { chapters: [{ id: 'bigc', title: 'Big', content: 'XXXX' }] })] }).split('XXXX');
    fs.writeSync(fd, head[0]); const chunk = Buffer.from('<p>' + 'a'.repeat(1 << 20) + '</p>'); for (let i = 0; i < 100; i++) fs.writeSync(fd, chunk); fs.writeSync(fd, head[1]); fs.closeSync(fd);
    await refuse('a single chapter of about 100 MiB (over the 96 MiB transaction limit)', big, /one record|too large|larger than|96/i);
  }

  H.ok(t.errors.filter(e => !/manifest|ERR_FAILED|ERR_INVALID_URL/.test(e)).length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.filter(e => !/manifest|ERR_FAILED|ERR_INVALID_URL/.test(e)).slice(0, 2).join(' | ').slice(0, 300) : ''));
  await t.close();
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
