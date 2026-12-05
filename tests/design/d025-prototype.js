/* D-025 prototype: measures the generation-database restore design against synthetic libraries of 0.5, 1 and 2 GB, in raw
   IndexedDB, WITHOUT touching js/storage-v2.js or the app. Not part of run-all; not published. Headless Chromium on Linux.
     NODE_PATH=$(npm root -g) node tests/design/d025-prototype.js --mb 1000 [--crash] [--keyed]
   Prints JSON lines. What it can show: write/verify/switch/delete cost, heap, disk, recovery after SIGKILL in THIS browser.
   What it cannot show: Brave/Windows or iPad behaviour (unmeasured). */
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : (process.argv[i + 1] && !/^--/.test(process.argv[i + 1]) ? process.argv[i + 1] : true); };
const MB = Number(arg('mb', 500)), CRASH = !!arg('crash', false), KEYED = !!arg('keyed', false);
const TX_MB = Number(arg('txmb', 48));
const SHAPE = fs.readFileSync(path.join(__dirname, 'shape.js'), 'utf8');
const BLANK = 'file://' + path.join(__dirname, 'blank.html');
const out = o => console.log(JSON.stringify(o));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const du = d => { try { return Number(cp.execSync('du -sb ' + JSON.stringify(d), { stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\t')[0]); } catch (e) { return -1; } };

const HELPERS = `// The helpers every phase uses, defined in the page.
window.P = {
    open(name, stores, ver) { return new Promise((res, rej) => { const r = indexedDB.open(name, ver || 1); r.onupgradeneeded = () => stores.forEach(s => { if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    tx(db, stores, mode, fn) { return new Promise((res, rej) => { const t = db.transaction(stores, mode); let v; t.oncomplete = () => res(v); t.onabort = t.onerror = () => rej(t.error); v = fn(t); }); },
    del(name) { return new Promise((res, rej) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = () => res(); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked')); }); },
    names() { return indexedDB.databases().then(l => l.map(d => d.name).sort()); },
    est() { return navigator.storage.estimate().then(e => ({ usage: e.usage, quota: e.quota })); }
  };
`;
async function launch(dir) {
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'], viewport: { width: 800, height: 600 } });
  const page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(3600000);
  await page.goto(BLANK); await page.evaluate(SHAPE);
  await page.evaluate(HELPERS);
  return { ctx, page };
}
// Heap sampler on the driver side while a long page.evaluate runs.
async function sampler(page) {
  const cdp = await page.context().newCDPSession(page); await cdp.send('Performance.enable');
  const s = { max: 0, stop: false }; const get = async () => (await cdp.send('Performance.getMetrics')).metrics.find(x => x.name === 'JSHeapUsedSize').value;
  (async () => { while (!s.stop) { try { s.max = Math.max(s.max, await get()); } catch (e) { /* page gone */ } await sleep(250); } })();
  s.finish = async () => { s.stop = true; await sleep(300); try { await cdp.detach(); } catch (e) {} return Math.round(s.max / 1e6); };
  s.now = async () => Math.round(await get() / 1e6);
  return s;
}
const killChromium = dir => { try { cp.execSync("pkill -9 -f -- '--user-data-dir=" + dir + "'"); } catch (e) { /* none */ } };

/* page-side phases: each is a function of (name, spec, ...) that streams books and never holds the library. */
const SEED = async (name, specIn, txMB, onlyHalf) => {
  const spec = specIn, db = await P.open(name, ['meta', 'books', 'chapters']); const limit = txMB * 1e6;
  let bytes = 0, chapters = 0, txs = 0, batch = [], size = 0; const t0 = performance.now(); const sums = [];
  async function flush() {
    if (!batch.length) return; const b = batch; batch = []; size = 0; txs++;
    await P.tx(db, ['books', 'chapters'], 'readwrite', t => { b.forEach(bk => { const rec = Object.assign({}, bk, { chapters: bk.chapters.map(c => c.id) }); t.objectStore('books').put(rec, bk.id); bk.chapters.forEach(c => t.objectStore('chapters').put(c, [bk.id, c.id])); }); });
  }
  const stopAt = onlyHalf ? Math.floor(spec.books / 2) : spec.books;
  for (let i = 0; i < stopAt; i++) {
    const b = DesignShape.book(spec, i), n = DesignShape.bytesOf(b); sums.push(await DesignShape.bookSum(b));
    if (size + n > limit && batch.length) await flush();
    batch.push(b); size += n; bytes += n; chapters += b.chapters.length;
  }
  await flush();
  const ids = []; for (let i = 0; i < spec.books; i++) ids.push(spec.tag + 'b' + i);
  await P.tx(db, ['meta'], 'readwrite', t => { t.objectStore('meta').put({ version: 1, settings: {}, books: ids.slice(0, stopAt) }, 'library'); t.objectStore('meta').put({ schema: 1, gen: 1, updatedAt: Date.now() }, 'control'); });
  db.close();
  return { bytes, chapters, txs, ms: Math.round(performance.now() - t0), sums };
};
const VERIFY = async (name, spec, expected) => {
  const db = await P.open(name, ['meta', 'books', 'chapters']); const t0 = performance.now(); let books = 0, chapters = 0, bad = 0, bytes = 0, maxHeld = 0;
  const lib = await P.tx(db, ['meta'], 'readonly', t => new Promise(r => { t.objectStore('meta').get('library').onsuccess = e => r(e.target.result); }));
  const bookKeys = lib.books;
  for (let i = 0; i < bookKeys.length; i++) {
    const rec = await P.tx(db, ['books'], 'readonly', t => new Promise(r => { t.objectStore('books').get(bookKeys[i]).onsuccess = e => r(e.target.result); }));
    const chs = await P.tx(db, ['chapters'], 'readonly', t => new Promise(r => { t.objectStore('chapters').getAll(IDBKeyRange.bound([bookKeys[i]], [bookKeys[i], []])).onsuccess = e => r(e.target.result); }));
    const byId = {}; chs.forEach(c => { byId[c.id] = c; });
    const full = Object.assign({}, rec, { chapters: rec.chapters.map(id => byId[id]) });
    if (full.chapters.some(c => !c)) bad++; else { const s = await DesignShape.bookSum(full); if (expected && expected[i] !== s) bad++; }
    books++; chapters += chs.length; bytes += DesignShape.bytesOf(full);
  }
  db.close(); return { books, chapters, bad, bytes, ms: Math.round(performance.now() - t0) };
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd025-')); const idb = () => du(path.join(dir, 'Default', 'IndexedDB'));
  let { ctx, page } = await launch(dir);
  const specA = await page.evaluate(mb => DesignShape.specFor(mb, 'A', 1), MB), specB = await page.evaluate(mb => DesignShape.specFor(mb, 'B', 2), MB);
  out({ step: 'start', mb: MB, txMB: TX_MB, books: specA.books, imagesA: specA.images, quota: await page.evaluate(() => P.est()) });

  /* 1. the active library ("generation 1"), written in bounded transactions */
  let s = await sampler(page);
  const seed = await page.evaluate(`(${SEED})('gen1', ${JSON.stringify(specA)}, ${TX_MB})`);
  out({ step: 'seed gen1', bytes: seed.bytes, chapters: seed.chapters, txs: seed.txs, ms: seed.ms, peakHeapMB: await s.finish(), idbDiskBytes: idb(), est: await page.evaluate(() => P.est()) });
  await page.evaluate(() => P.open('registry', ['kv']).then(db => P.tx(db, ['kv'], 'readwrite', t => t.objectStore('kv').put({ active: 'gen1', previous: null, staging: null, seq: 1 }, 'state')).then(() => db.close())));

  if (!CRASH && !KEYED) {
    /* 2. stage generation 2 (a different library of the same size) in a second database, checkpointing the registry */
    s = await sampler(page);
    await page.evaluate(() => P.open('registry', ['kv']).then(db => P.tx(db, ['kv'], 'readwrite', t => t.objectStore('kv').put({ active: 'gen1', previous: null, staging: { name: 'gen2', startedAt: Date.now() }, seq: 2 }, 'state')).then(() => db.close())));
    const st = await page.evaluate(`(${SEED})('gen2', ${JSON.stringify(specB)}, ${TX_MB})`);
    out({ step: 'stage gen2', bytes: st.bytes, txs: st.txs, ms: st.ms, peakHeapMB: await s.finish(), idbDiskBytes: idb(), est: await page.evaluate(() => P.est()), dbs: await page.evaluate(() => P.names()) });

    /* 3. verify the staged generation against the expected per-book checksums, record by record, bounded memory */
    s = await sampler(page);
    const v = await page.evaluate(`(${VERIFY})('gen2', ${JSON.stringify(specB)}, ${JSON.stringify(st.sums)})`);
    out({ step: 'verify gen2', books: v.books, chapters: v.chapters, bad: v.bad, bytes: v.bytes, ms: v.ms, peakHeapMB: await s.finish() });

    /* 4. the switch: one small transaction */
    const sw = await page.evaluate(async () => { const db = await P.open('registry', ['kv']); const t0 = performance.now(); await P.tx(db, ['kv'], 'readwrite', t => t.objectStore('kv').put({ active: 'gen2', previous: 'gen1', staging: null, seq: 3 }, 'state')); db.close(); return Math.round((performance.now() - t0) * 10) / 10; });
    out({ step: 'switch', ms: sw });

    /* 5. a fresh page opens the new active generation: catalogue-only read, as the lazy design would */
    await page.reload(); await page.evaluate(SHAPE); await page.evaluate(HELPERS);
    const op = await page.evaluate(async () => { const t0 = performance.now(); const st = await P.open('registry', ['kv']).then(db => P.tx(db, ['kv'], 'readonly', t => new Promise(r => { t.objectStore('kv').get('state').onsuccess = e => r(e.target.result); })).then(x => { db.close(); return x; }));
      const db = await P.open(st.active, ['meta', 'books', 'chapters']); const ids = await P.tx(db, ['meta'], 'readonly', t => new Promise(r => { t.objectStore('meta').get('library').onsuccess = e => r(e.target.result.books); }));
      const books = await P.tx(db, ['books'], 'readonly', t => new Promise(r => { t.objectStore('books').getAll().onsuccess = e => r(e.target.result); }));
      const keys = await P.tx(db, ['chapters'], 'readonly', t => new Promise(r => { t.objectStore('chapters').getAllKeys().onsuccess = e => r(e.target.result); }));
      db.close(); return { active: st.active, books: ids.length, bookRecords: books.length, chapterKeys: keys.length, ms: Math.round(performance.now() - t0) }; });
    out({ step: 'open active (catalogue + keys only)', ...op, heapMB: await (await sampler(page)).now() });

    /* 6. the old generation stays until the owner approves; then it is removed with deleteDatabase, which needs no huge transaction */
    out({ step: 'before delete', idbDiskBytes: idb(), est: await page.evaluate(() => P.est()) });
    const dl = await page.evaluate(async () => { const t0 = performance.now(); await P.del('gen1'); return Math.round(performance.now() - t0); });
    const before = idb(); let after = before, waited = 0;
    while (waited < 60000 && after > before * 0.6) { await sleep(2000); waited += 2000; after = idb(); }   // is the disk given back, and how soon?
    out({ step: 'delete gen1 (deleteDatabase)', ms: dl, diskReclaimedAfterMs: waited, idbDiskBytes: after, est: await page.evaluate(() => P.est()), dbs: await page.evaluate(() => P.names()) });
  }

  if (CRASH) {
    /* SIGKILL the whole browser half way through staging, then reopen the same profile. */
    await page.evaluate(() => P.open('registry', ['kv']).then(db => P.tx(db, ['kv'], 'readwrite', t => t.objectStore('kv').put({ active: 'gen1', previous: null, staging: { name: 'gen2', startedAt: Date.now() }, seq: 2 }, 'state')).then(() => db.close())));
    const running = page.evaluate(`(${SEED})('gen2', ${JSON.stringify(specB)}, ${TX_MB})`).catch(e => 'killed: ' + String(e).slice(0, 60));
    const t0 = Date.now(); const want = Number(arg('killafter', 20)) * 1000; await sleep(want);
    killChromium(dir); out({ step: 'SIGKILL', afterMs: Date.now() - t0, result: await running });
    await sleep(1500);
    ({ ctx, page } = await launch(dir));
    const rec = await page.evaluate(async () => {
      const st = await P.open('registry', ['kv']).then(db => P.tx(db, ['kv'], 'readonly', t => new Promise(r => { t.objectStore('kv').get('state').onsuccess = e => r(e.target.result); })).then(x => { db.close(); return x; }));
      const names = await P.names(); const info = {};
      for (const n of ['gen1', 'gen2']) { if (!names.includes(n)) continue; const db = await P.open(n, ['meta', 'books', 'chapters']); info[n] = await P.tx(db, ['meta', 'books', 'chapters'], 'readonly', t => { const o = {}; t.objectStore('meta').get('control').onsuccess = e => { o.control = !!e.target.result; }; t.objectStore('books').count().onsuccess = e => { o.books = e.target.result; }; t.objectStore('chapters').count().onsuccess = e => { o.chapters = e.target.result; }; return o; }); db.close(); }
      return { registry: st, names, info };
    });
    out({ step: 'after restart', ...rec });
    const sp = await page.evaluate(s => s, specA);
    const chk = await page.evaluate(`(${VERIFY})('gen1', ${JSON.stringify(specA)}, null)`);
    out({ step: 'verify active gen1 after the crash', books: chk.books, chapters: chk.chapters, bad: chk.bad, ms: chk.ms });
    const cl = await page.evaluate(async () => { const t0 = performance.now(); await P.del('gen2'); return Math.round(performance.now() - t0); });
    out({ step: 'discard partial gen2 (cancel/cleanup)', ms: cl, dbs: await page.evaluate(() => P.names()), idbDiskBytes: idb() });
  }

  if (KEYED) {
    /* Alternative: generations as key prefixes in ONE database. Same data written, then the old generation removed. */
    const dbname = 'keyed';
    const seedKeyed = async (name, spec, gen, txMB) => { const db = await P.open(name, ['books', 'chapters']); const limit = txMB * 1e6; let batch = [], size = 0, bytes = 0, txs = 0; const t0 = performance.now();
      const flush = async () => { if (!batch.length) return; const b = batch; batch = []; size = 0; txs++; await P.tx(db, ['books', 'chapters'], 'readwrite', t => b.forEach(bk => { t.objectStore('books').put(Object.assign({}, bk, { chapters: bk.chapters.map(c => c.id) }), [gen, bk.id]); bk.chapters.forEach(c => t.objectStore('chapters').put(c, [gen, bk.id, c.id])); })); };
      for (let i = 0; i < spec.books; i++) { const b = DesignShape.book(spec, i), n = DesignShape.bytesOf(b); if (size + n > limit && batch.length) await flush(); batch.push(b); size += n; bytes += n; }
      await flush(); db.close(); return { bytes, txs, ms: Math.round(performance.now() - t0) }; };
    s = await sampler(page);
    const a = await page.evaluate(`(${seedKeyed})('keyed', ${JSON.stringify(specA)}, 1, ${TX_MB})`);
    const b = await page.evaluate(`(${seedKeyed})('keyed', ${JSON.stringify(specB)}, 2, ${TX_MB})`);
    out({ step: 'keyed: write gen1 + gen2 in one database', a, b, peakHeapMB: await s.finish(), idbDiskBytes: idb(), est: await page.evaluate(() => P.est()) });
    // remove generation 1: per-book range deletes in bounded transactions
    const rm = await page.evaluate(async (txMB) => { const db = await P.open('keyed', ['books', 'chapters']); const t0 = performance.now(); let txs = 0;
      const keys = await P.tx(db, ['books'], 'readonly', t => new Promise(r => { t.objectStore('books').getAllKeys(IDBKeyRange.bound([1], [1, []])).onsuccess = e => r(e.target.result); }));
      for (let i = 0; i < keys.length; i += 12) { const part = keys.slice(i, i + 12); txs++; await P.tx(db, ['books', 'chapters'], 'readwrite', t => part.forEach(k => { t.objectStore('books').delete(k); t.objectStore('chapters').delete(IDBKeyRange.bound([1, k[1]], [1, k[1], []])); })); }
      db.close(); return { ms: Math.round(performance.now() - t0), txs, books: keys.length }; }, TX_MB);
    await sleep(3000);
    out({ step: 'keyed: delete generation 1 by key range (bounded transactions)', ...rm, idbDiskBytes: idb(), est: await page.evaluate(() => P.est()) });
    await page.evaluate(() => P.del('keyed')); await sleep(1500);
    out({ step: 'keyed: deleteDatabase of the rest', idbDiskBytes: idb() });
  }
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  out({ step: 'done' });
  process.exit(0);   // a heap sampler may still be polling; nothing else is pending
})().catch(e => { console.error('FAILED', e); process.exit(1); });
