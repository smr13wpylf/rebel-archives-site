/* Shared helpers for the browser suites. These drive the real app in headless
   Chromium over file://. They need Playwright, which the app itself does not:
   run with NODE_PATH pointing at an install (e.g. NODE_PATH=$(npm root -g)).
   Set CHROMIUM to use a different browser binary. Synthetic data only. */
const fs = require('fs'), os = require('os'), path = require('path');
const { chromium } = require('playwright');

const REPO = path.resolve(__dirname, '..', '..');
const APP_URL = 'file://' + path.join(REPO, 'index.html');

let pass = 0, fail = 0;
function ok(cond, message) {
  cond ? pass++ : fail++;
  console.log((cond ? '  PASS  ' : '  FAIL  ') + message);
}
function section(name) { console.log('\n-- ' + name + ' --'); }
function finish(extra) {
  console.log(`\n${pass} passed, ${fail} failed` + (extra ? ' ' + extra : ''));
  process.exit(fail ? 1 : 0);
}

async function start(options) {
  options = options || {};
  // options.persistent: a real on-disk profile, as Brave or Chrome use, instead of the throw-away in-memory one. Large
  // IndexedDB and Blob behaviour differs between the two, so the scale suites say which they used.
  const launch = { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] };
  const view = { acceptDownloads: true, viewport: options.viewport || { width: 1100, height: 900 } };
  let browser, ctx;
  if (options.persistent) {
    ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-profile-')), Object.assign({}, launch, view));
    browser = { close: () => ctx.close() };
  } else {
    browser = await chromium.launch(launch);
    ctx = await browser.newContext(view);
  }
  const page = ctx.pages()[0] || await ctx.newPage();
  const t = { browser, page, errors: [], csp: [], dialogs: [], dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ws-test-')) };
  // The page's Content-Security-Policy reports every inline handler its parser meets, even in an
  // inert document where nothing runs. That is the policy working, not an app error, so it is
  // kept apart: suites that expect it assert on t.csp, the rest never see it in t.errors.
  page.on('console', m => {
    if (/Content Security Policy/.test(m.text())) t.csp.push(m.text());
    else if (m.type() === 'error') t.errors.push(m.text());
  });
  page.on('pageerror', e => t.errors.push(String(e)));
  page.on('dialog', d => { t.dialogs.push(d.message()); d.accept(); });

  t.readDB = () => t.page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('rebelArchives', 1);
    r.onsuccess = () => { const g = r.result.transaction('state').objectStore('state').get('db'); g.onsuccess = () => { res(JSON.stringify(g.result)); r.result.close(); }; };
    r.onerror = () => rej(r.error);
  }));
  t.readBooks = async () => JSON.parse(await t.readDB()).books;
  t.seed = lib => t.page.evaluate(l => new Promise((res, rej) => {
    const r = indexedDB.open('rebelArchives', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('state');
    r.onsuccess = () => { const tx = r.result.transaction('state', 'readwrite'); tx.objectStore('state').put(l, 'db'); tx.oncomplete = () => { r.result.close(); res(); }; };
    r.onerror = () => rej(r.error);
  }), lib);
  t.load = async () => { await page.goto(APP_URL); await page.waitForSelector('.book-card'); };
  t.open = async lib => { await page.goto(APP_URL); await t.seed(lib); await t.load(); };
  t.cards = () => t.page.locator('.book-card:not(.book-card-new)').count();
  t.modalOpen = () => t.page.locator('#import-modal').evaluate(e => !e.hidden);
  // Choose a file, then wait until the app has answered: the dialog opened, or an alert was shown.
  t.choose = async (name, content) => {
    const f = path.join(t.dir, name); fs.writeFileSync(f, content);
    const seen = t.dialogs.length;
    await t.page.setInputFiles('#import-file', f);
    for (let i = 0; i < 2400; i++) {            // up to two minutes for very large files
      if (t.dialogs.length > seen || await t.modalOpen()) return;
      await t.page.waitForTimeout(50);
    }
  };
  // Two or more documents open "How to import" first. These choose the manual, batch-by-batch review, as the earlier suites expect.
  t.startManual = async () => {
    await t.page.waitForFunction(() => !document.querySelector('#import-modal').hidden);
    if (!/How to import/.test(await t.page.locator('#import-title').innerText())) return false;
    await t.page.check('input[name=setup-mode][value=manual]');
    await t.page.click('#import-apply');
    return true;
  };
  t.setupManual = async () => {
    if (!(await t.startManual())) return;
    await t.page.waitForFunction(() => !/How to import/.test(document.querySelector('#import-title').textContent) && document.querySelector('#progress-modal').hidden && !document.querySelector('#import-modal').hidden, null, { timeout: 120000 });
  };
  t.mode = value => t.page.check('input[name=import-mode][value=' + value + ']');
  // A backup file as the library it holds: the `integrity` trailer (D-024) is the file's own, not library data.
  t.libraryOf = text => { const o = JSON.parse(text); if (o && !Array.isArray(o)) delete o.integrity; return o; };
  t.recover = async () => {
    const [dl] = await Promise.all([t.page.waitForEvent('download'), t.page.click('text=Download recovery file')]);
    await t.page.check('.import-confirm input[type=checkbox]');
    return t.libraryOf(fs.readFileSync(await dl.path(), 'utf8'));
  };
  t.applyAndWait = async () => {
    await t.page.click('#import-apply');
    await t.page.waitForFunction(() => document.querySelector('#import-modal').hidden, null, { timeout: 300000 });
  };
  /* Make the next IndexedDB write abort after put(), as a quota failure would:
     the transaction never fires oncomplete. */
  // afterPuts: let that many puts through (in any transaction) before aborting the one that issues the next.
  t.breakWrites = (afterPuts) => t.page.evaluate(n => { window.__put = IDBObjectStore.prototype.put; let seen = 0; IDBObjectStore.prototype.put = function () { const r = window.__put.apply(this, arguments); if (seen++ >= (n || 0)) this.transaction.abort(); return r; }; }, afterPuts);
  t.fixWrites = () => t.page.evaluate(() => { IDBObjectStore.prototype.put = window.__put; });
  // ---- the separate-record storage (experimental) ----
  t.V2_URL = APP_URL + '?storage=v2';
  t.dbNames = () => t.page.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort());
  t.seedV2 = lib => t.page.evaluate(l => { const b = RebelStorageV2.create(); return b.load().then(() => b.save(l)).then(r => { b.close(); return r; }); }, lib);
  // The stored library as the app would load it, plus the control record.
  t.readV2 = () => t.page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('rebelArchives2');
    r.onsuccess = () => {
      const c = r.result, tx = c.transaction(['meta', 'books', 'chapters'], 'readonly'), out = {};
      tx.objectStore('meta').get('library').onsuccess = e => { out.meta = e.target.result; };
      tx.objectStore('meta').get('control').onsuccess = e => { out.control = e.target.result; };
      tx.objectStore('books').getAll().onsuccess = e => { out.books = e.target.result; };
      tx.objectStore('books').getAllKeys().onsuccess = e => { out.bookKeys = e.target.result; };
      tx.objectStore('chapters').getAll().onsuccess = e => { out.chapters = e.target.result; };
      tx.objectStore('chapters').getAllKeys().onsuccess = e => { out.chapterKeys = e.target.result; };
      tx.oncomplete = () => {
        c.close();
        const records = { meta: out.meta, books: out.bookKeys.map((k, i) => ({ key: k, value: out.books[i] })), chapters: out.chapterKeys.map((k, i) => ({ key: k, value: out.chapters[i] })) };
        res({ json: out.meta ? JSON.stringify(RebelStore.join(records), null, 2) : null, control: out.control, records: out.chapterKeys.length + out.bookKeys.length + 1 });
      };
      tx.onerror = () => rej(tx.error);
    };
    r.onerror = () => rej(r.error);
  }));
  // Record every put (store, key, size) so a test can say exactly what a save wrote.
  t.recordPuts = () => t.page.evaluate(() => {
    window.__puts = []; const orig = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v, k) { window.__puts.push({ store: this.name, key: Array.isArray(k) ? k.join('/') : k, size: v && typeof v === 'object' ? Object.keys(v).reduce((n, f) => n + (typeof v[f] === 'string' ? v[f].length : 0), 0) : 0 }); return orig.apply(this, arguments); };
  });
  t.takePuts = () => t.page.evaluate(() => { const p = window.__puts; window.__puts = []; return p; });
  // "Backup all" opens a dialog that reports completion and stays until closed (D-024). These click it, return the
  // downloaded file's text, and close the dialog. A one-part backup is the old file plus a trailing `integrity` member.
  t.backupText = async () => {
    const [d] = await Promise.all([t.page.waitForEvent('download', { timeout: 600000 }), t.page.click('#btn-backup')]);
    await t.page.waitForFunction(() => /done|failed/.test(document.querySelector('#backup-title').textContent), null, { timeout: 600000 });
    await t.page.click('#backup-close');
    return fs.readFileSync(await d.path(), 'utf8');
  };
  // The text exactly as JSON.stringify(library, null, 2) would have written it, with the trailer removed.
  t.withoutTrailer = text => { const i = text.lastIndexOf(',\n  "integrity": '); return i < 0 ? text : text.slice(0, i) + '\n}'; };
  t.close = () => t.browser.close();
  return t;
}

module.exports = { start, ok, section, finish, REPO, APP_URL };

/* Size and shape of the stored library without shipping it to the test driver. */
module.exports.stats = (page, dbName) => page.evaluate(name => new Promise((res, rej) => {
  const r = indexedDB.open(name || 'rebelArchives');
  r.onsuccess = () => {
    const c = r.result;
    const summarise = books => { let chapters = 0, chars = 0, sig = 0; books.forEach(b => { sig = (sig * 31 + b.id.length + b.chapters.length) % 1000003; b.chapters.forEach(x => { chapters++; chars += x.content.length; sig = (sig * 31 + x.content.length) % 1000003; }); }); return { books: books.length, chapters, chars, sig }; };
    if (name === 'rebelArchives2') {
      // count and size without joining: books list their chapter ids, chapters hold the text
      const tx = c.transaction(['meta', 'books', 'chapters'], 'readonly'); const out = {};
      tx.objectStore('meta').get('library').onsuccess = e => { out.meta = e.target.result; };
      tx.objectStore('books').getAll().onsuccess = e => { out.books = e.target.result; };
      let chapters = 0, chars = 0;
      tx.objectStore('chapters').openCursor().onsuccess = e => { const cur = e.target.result; if (cur) { chapters++; chars += cur.value.content.length; cur.continue(); } };
      tx.oncomplete = () => { c.close(); res({ books: out.meta ? out.meta.books.length : 0, chapters, chars, sig: 0 }); };
      tx.onerror = () => rej(tx.error);
      return;
    }
    const g = c.transaction('state').objectStore('state').get('db');
    g.onsuccess = () => { c.close(); res(summarise(g.result.books)); };
  };
  r.onerror = () => rej(r.error);
}), dbName);
// performance.memory is bucketed too coarsely to be useful; ask the DevTools protocol.
module.exports.heapMB = async page => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const m = (await cdp.send('Performance.getMetrics')).metrics.find(x => x.name === 'JSHeapUsedSize');
  await cdp.detach();
  return Math.round(m.value / 1e6);
};
