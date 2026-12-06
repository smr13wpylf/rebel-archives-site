/* L0 follow-up (D-025 P2 approval): what the FIRST edit after a recount really costs.
   After a recount (L0) every book whose stored count was wrong is corrected in memory only; the next save a person causes
   writes all of them with it (the original owner measurement was 652 records: 650 book records + the library record + the chapter
   being edited). This measures that save by the only clock that matters, the IndexedDB transaction's own `complete` event, not the
   "Saved" label, at 0.5 / 1 / 2 GB, and then a second edit for comparison. It writes nothing but the one edit a person would make.
   It also checks the L0 rule: the recount itself opens NO read-write transaction.
   Synthetic library (tests/design/shape.js, stored counts deliberately stale, as in a library imported by an earlier version),
   headless Chromium on Linux with an on-disk profile. NOT Brave, NOT Windows, NOT an iPad.
   Run:  NODE_PATH=$(npm root -g) node tests/design/first-edit.js --mb 500,1000,2000 */
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright');
const H = require('../browser/helpers.js');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const SIZES = arg('mb', '500').split(',').map(Number);
const SHAPE = fs.readFileSync(path.join(__dirname, 'shape.js'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* page side ------------------------------------------------------------------------------------------------------------------- */
const SEED = async (spec, txMB) => {
  const limit = txMB * 1e6;
  const db = await RebelStorageV2.openDatabase('rebelArchives2', { create: true });
  const put = (items) => new Promise((res, rej) => { const t = db.transaction(['meta', 'books', 'chapters'], 'readwrite'); items.forEach(x => t.objectStore(x.s).put(x.v, x.k)); t.oncomplete = res; t.onabort = () => rej(t.error); });
  const ids = []; let batch = [], size = 0, chapters = 0, bytes = 0;
  for (let i = 0; i < spec.books; i++) {
    const b = DesignShape.book(spec, i), n = DesignShape.bytesOf(b); ids.push(b.id); chapters += b.chapters.length; bytes += n;
    const parts = RebelStore.split({ version: 1, settings: {}, books: [b] });
    if (size + n > limit && batch.length) { await put(batch); batch = []; size = 0; }
    batch.push({ s: 'books', k: b.id, v: parts.books[0].value }); parts.chapters.forEach(c => batch.push({ s: 'chapters', k: c.key, v: c.value })); size += n;
  }
  if (batch.length) await put(batch);
  const meta = RebelStore.split({ version: 1, settings: { theme: 'dark' }, books: [] }).meta; meta.books = ids;
  await put([{ s: 'meta', k: 'library', v: meta }, { s: 'meta', k: 'control', v: { schema: 1, gen: 1, updatedAt: Date.now() } }]);
  db.close(); return { books: ids.length, chapters, bytes };
};

/* every read-write transaction on the library database, timed from its creation to its own `complete` event */
const INSTRUMENT = () => {
  window.__txs = [];
  const tx = IDBDatabase.prototype.transaction, put = IDBObjectStore.prototype.put, del = IDBObjectStore.prototype.delete;
  const wide = /[^\u0000-ÿ]/;
  const measure = v => { if (typeof v === 'string') return v.length * (wide.test(v) ? 2 : 1); if (typeof v === 'number') return 8; if (v && typeof v === 'object') { let n = 0; for (const k of Object.keys(v)) n += k.length + measure(v[k]); return n; } return 1; };
  IDBDatabase.prototype.transaction = function (stores, mode) {
    const t = tx.apply(this, arguments);
    if (this.name === 'rebelArchives2' && mode === 'readwrite') {
      const rec = { t0: performance.now(), puts: 0, deletes: 0, bytes: 0, books: 0, chapters: 0, done: null, outcome: null };
      t.__rec = rec; window.__txs.push(rec);
      t.addEventListener('complete', () => { rec.done = performance.now(); rec.outcome = 'complete'; });
      t.addEventListener('abort', () => { rec.done = performance.now(); rec.outcome = 'abort'; });
    }
    return t;
  };
  IDBObjectStore.prototype.put = function (v, k) { const r = this.transaction.__rec; if (r) { r.puts++; r.bytes += measure(v); if (this.name === 'books') r.books++; if (this.name === 'chapters') r.chapters++; } return put.apply(this, arguments); };
  IDBObjectStore.prototype.delete = function () { const r = this.transaction.__rec; if (r) r.deletes++; return del.apply(this, arguments); };
  // when the label says Saved, by the page's own clock
  window.__saved = []; window.__labels = [];
  new MutationObserver(() => { const s = document.querySelector('#save-status'); if (!s) return; window.__labels.push({ t: performance.now(), text: s.textContent }); if (/Saved/.test(s.textContent)) window.__saved.push(performance.now()); }).observe(document.querySelector('#save-status'), { childList: true, characterData: true, subtree: true });
};

(async () => {
  const out = [];
  for (const mb of SIZES) {
    H.section('first edit after a recount, ' + (mb / 1000) + ' GB library');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-firstedit-'));
    const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox', '--enable-precise-memory-info'], viewport: { width: 1100, height: 900 } });
    const page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(30 * 60000); page.on('dialog', d => d.accept());
    await page.goto(H.APP_URL + '?storage=v2'); await page.waitForSelector('.book-card');
    await page.evaluate(SHAPE);
    const spec = await page.evaluate(m => { const s = DesignShape.specFor(m, 'F', 3); return s; }, mb);
    const t1 = Date.now(); const seeded = await page.evaluate(`(${SEED})(${JSON.stringify(spec)}, 40)`);
    console.log('  seeded ' + seeded.books + ' books, ' + seeded.chapters + ' chapters, ~' + Math.round(seeded.bytes / 1e6) + ' MB in ' + Math.round((Date.now() - t1) / 1000) + ' s; stored counts are all 0 (stale), as after an old import');

    await page.goto(H.APP_URL + '?storage=v2'); await page.waitForSelector('.book-card');
    await page.evaluate(`(${INSTRUMENT})()`);
    const tRecount = Date.now();
    await page.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 60 * 60000 });
    const recountSecs = (Date.now() - tRecount) / 1000;
    const duringRecount = await page.evaluate(() => window.__txs.length);
    H.ok(duringRecount === 0, 'the recount (' + recountSecs.toFixed(0) + ' s for ' + seeded.books + ' books) opened no read-write transaction: ' + duringRecount);

    async function oneEdit(label, first) {
      const before = await page.evaluate(() => ({ n: window.__txs.length, saved: window.__saved.length }));
      if (first) { await page.locator('.book-card:not(.book-card-new)').first().locator('.book-card-meta').click(); await page.waitForSelector('#editor'); await page.locator('#chapter-list > *').first().click(); await page.locator('#editor p').first().click(); await page.keyboard.press('End'); }
      await page.evaluate(() => { window.__editAt = performance.now(); });
      await page.keyboard.type(' x');
      await page.waitForFunction(b => window.__saved.some(x => x > window.__editAt) && window.__txs.length > b.n && window.__txs.slice(b.n).every(t => t.done), before, { timeout: 120000 });
      const r = await page.evaluate(b => { const t = window.__txs.slice(b.n); const last = t[t.length - 1]; return { txs: t.map(x => ({ puts: x.puts, books: x.books, chapters: x.chapters, deletes: x.deletes, MB: +(x.bytes / 1e6).toFixed(2), ms: Math.round(x.done - x.t0), outcome: x.outcome, startedAfterEditMs: Math.round(x.t0 - window.__editAt) })), labelAfterEditMs: Math.round(window.__saved.filter(x => x > window.__editAt)[0] - window.__editAt), completeAfterEditMs: Math.round(last.done - window.__editAt) }; }, before);
      r.labels = await page.evaluate(b => window.__labels.filter(l => l.t > window.__editAt - 50).map(l => Math.round(l.t - window.__editAt) + 'ms:' + JSON.stringify(l.text.slice(0, 40))), before);
      console.log('  label changes after the keystroke: ' + r.labels.join(' | '));
      const tx = r.txs[r.txs.length - 1];
      console.log('  ' + label + ': ' + r.txs.length + ' transaction(s); the save wrote ' + tx.puts + ' records (' + tx.books + ' book records, ' + tx.chapters + ' chapter record(s), ' + tx.MB + ' MB) and took ' + tx.ms + ' ms from open to complete (' + tx.outcome + '); it started ' + tx.startedAfterEditMs + ' ms after the keystroke (the save delay); the label said Saved ' + r.labelAfterEditMs + ' ms after it, the transaction completed ' + r.completeAfterEditMs + ' ms after it');
      return r;
    }
    const first = await oneEdit('FIRST edit after the recount', true);
    const second = await oneEdit('SECOND edit (steady state)', false);
    H.ok(first.txs.every(t => t.outcome === 'complete') && second.txs.every(t => t.outcome === 'complete'), 'both saves completed their transactions');
    out.push({ mb, books: seeded.books, chapters: seeded.chapters, recountSecs: Math.round(recountSecs), first: first.txs[first.txs.length - 1], firstLabelMs: first.labelAfterEditMs, firstCompleteMs: first.completeAfterEditMs, second: second.txs[second.txs.length - 1], secondLabelMs: second.labelAfterEditMs, secondCompleteMs: second.completeAfterEditMs });
    await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('\nRESULTS ' + JSON.stringify(out, null, 1));
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
