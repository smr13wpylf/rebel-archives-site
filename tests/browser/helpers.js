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
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: options.viewport || { width: 1100, height: 900 } });
  const page = await ctx.newPage();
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

  t.readDB = () => page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('rebelArchives', 1);
    r.onsuccess = () => { const g = r.result.transaction('state').objectStore('state').get('db'); g.onsuccess = () => { res(JSON.stringify(g.result)); r.result.close(); }; };
    r.onerror = () => rej(r.error);
  }));
  t.readBooks = async () => JSON.parse(await t.readDB()).books;
  t.seed = lib => page.evaluate(l => new Promise((res, rej) => {
    const r = indexedDB.open('rebelArchives', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('state');
    r.onsuccess = () => { const tx = r.result.transaction('state', 'readwrite'); tx.objectStore('state').put(l, 'db'); tx.oncomplete = () => { r.result.close(); res(); }; };
    r.onerror = () => rej(r.error);
  }), lib);
  t.load = async () => { await page.goto(APP_URL); await page.waitForSelector('.book-card'); };
  t.open = async lib => { await page.goto(APP_URL); await t.seed(lib); await t.load(); };
  t.cards = () => page.locator('.book-card:not(.book-card-new)').count();
  t.modalOpen = () => page.locator('#import-modal').evaluate(e => !e.hidden);
  // Choose a file, then wait until the app has answered: the dialog opened, or an alert was shown.
  t.choose = async (name, content) => {
    const f = path.join(t.dir, name); fs.writeFileSync(f, content);
    const seen = t.dialogs.length;
    await page.setInputFiles('#import-file', f);
    for (let i = 0; i < 2400; i++) {            // up to two minutes for very large files
      if (t.dialogs.length > seen || await t.modalOpen()) return;
      await page.waitForTimeout(50);
    }
  };
  t.mode = value => page.check('input[name=import-mode][value=' + value + ']');
  t.recover = async () => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Download recovery file')]);
    await page.check('.import-confirm input[type=checkbox]');
    return JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  };
  t.applyAndWait = async () => {
    await page.click('#import-apply');
    await page.waitForFunction(() => document.querySelector('#import-modal').hidden, null, { timeout: 300000 });
  };
  /* Make the next IndexedDB write abort after put(), as a quota failure would:
     the transaction never fires oncomplete. */
  t.breakWrites = () => page.evaluate(() => { window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { const r = window.__put.apply(this, arguments); this.transaction.abort(); return r; }; });
  t.fixWrites = () => page.evaluate(() => { IDBObjectStore.prototype.put = window.__put; });
  t.close = () => t.browser.close();
  return t;
}

module.exports = { start, ok, section, finish, REPO, APP_URL };

/* Size and shape of the stored library without shipping it to the test driver. */
module.exports.stats = page => page.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('rebelArchives', 1);
  r.onsuccess = () => {
    const g = r.result.transaction('state').objectStore('state').get('db');
    g.onsuccess = () => {
      const db = g.result; let chapters = 0, chars = 0, sig = 0;
      db.books.forEach(b => { sig = (sig * 31 + b.id.length + b.chapters.length) % 1000003; b.chapters.forEach(c => { chapters++; chars += c.content.length; sig = (sig * 31 + c.content.length) % 1000003; }); });
      r.result.close(); res({ books: db.books.length, chapters, chars, sig });
    };
  };
  r.onerror = () => rej(r.error);
}));
// performance.memory is bucketed too coarsely to be useful; ask the DevTools protocol.
module.exports.heapMB = async page => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const m = (await cdp.send('Performance.getMetrics')).metrics.find(x => x.name === 'JSHeapUsedSize');
  await cdp.detach();
  return Math.round(m.value / 1e6);
};
