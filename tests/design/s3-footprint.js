/* S3 / D-026 measurement: how much of a library the CURRENT app holds in memory in each situation, on the new storage, for
   synthetic libraries shaped like the owner-reported inventory (650 books, ~9,000 chapters, images fill the rest).
   Nothing here changes the app. Headless Chromium on Linux: sizes and times are for THIS browser, not Brave/Windows or iPad.
     NODE_PATH=$(npm root -g) node tests/design/s3-footprint.js --mb 500 [--skip-backup] [--skip-compare]
   Options added for D-026 L0 (before/after): --repo DIR measures the app in another checkout (e.g. a git worktree of an earlier
   commit) with THIS harness; --keep DIR keeps the Backup-all files there; start-up is now reported twice (time to the first card,
   and DOMParser calls at that instant), and when the app has a background recount pass (data-recount) its duration, DOMParser
   calls, long tasks and the longest gap between animation frames while it ran are reported.                                    */
const fs = require('fs'), os = require('os'), path = require('path');
const { chromium } = require('playwright');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : (process.argv[i + 1] && !/^--/.test(process.argv[i + 1]) ? process.argv[i + 1] : true); };
const MB = Number(arg('mb', 500)), SKIP_BACKUP = !!arg('skip-backup', false), SKIP_COMPARE = !!arg('skip-compare', false), SKIP_IMPORT = !!arg('skip-import', false);
const REPO = path.resolve(arg('repo', path.join(__dirname, '..', '..')));
const KEEP = arg('keep', null);
const SHAPE = fs.readFileSync(path.join(__dirname, 'shape.js'), 'utf8');   // the harness's own shape, whichever checkout is measured
const APP = 'file://' + path.join(REPO, 'index.html') + '?storage=v2';
const out = o => console.log(JSON.stringify(o));
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's3-')), dl = fs.mkdtempSync(path.join(os.tmpdir(), 's3dl-'));
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'], viewport: { width: 1100, height: 900 }, acceptDownloads: true });
  // Time spent in DOMParser: the app counts words by parsing chapter HTML (countWordsInHTML), including when it draws the library.
  await ctx.addInitScript(() => {
    window.__lt = { n: 0, max: 0, ms: 0 }; try { new PerformanceObserver(l => l.getEntries().forEach(e => { window.__lt.n++; window.__lt.ms += e.duration; window.__lt.max = Math.max(window.__lt.max, e.duration); })).observe({ entryTypes: ['longtask'] }); } catch (e) {}
    window.__fg = { max: 0, last: 0, on: false }; (function loop(t) { if (window.__fg.on && window.__fg.last) window.__fg.max = Math.max(window.__fg.max, t - window.__fg.last); window.__fg.last = t; requestAnimationFrame(loop); })(0);
  });
  await ctx.addInitScript(() => { const o = DOMParser.prototype.parseFromString; window.__parse = { n: 0, ms: 0 }; DOMParser.prototype.parseFromString = function () { const t = performance.now(); const r = o.apply(this, arguments); window.__parse.n++; window.__parse.ms += performance.now() - t; return r; }; });
  const page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(arg('dbg', false) ? 20000 : 3600000);
  const errors = []; page.on('pageerror', e => errors.push(String(e).slice(0, 200))); page.on('console', m => { if (m.type() === 'error' && !/manifest|icon-192|ERR_FAILED/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  page.on('dialog', d => d.accept());
  const cdp = await ctx.newCDPSession(page); await cdp.send('Performance.enable'); await cdp.send('HeapProfiler.enable');
  const heap = async (gc) => { if (gc) { await cdp.send('HeapProfiler.collectGarbage'); } return Math.round((await cdp.send('Performance.getMetrics')).metrics.find(x => x.name === 'JSHeapUsedSize').value / 1e6); };
  const peak = () => { const s = { max: 0, stop: false }; (async () => { while (!s.stop) { try { s.max = Math.max(s.max, await heap(false)); } catch (e) {} await sleep(200); } })(); s.end = async () => { s.stop = true; await sleep(250); return s.max; }; return s; };

  /* seed the library directly into the new storage's layout (js/store.js), in bounded transactions, without the app */
  await page.goto(APP); await page.waitForSelector('.book-card'); await page.evaluate(SHAPE);
  const spec = await page.evaluate(mb => DesignShape.specFor(mb, 'A', 1), MB);
  const seed = await page.evaluate(async (spec) => {
    const t0 = performance.now(); const r = indexedDB.open('rebelArchives2'); const db = await new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = (stores, fn) => new Promise((res, rej) => { const t = db.transaction(stores, 'readwrite'); t.oncomplete = () => res(); t.onabort = () => rej(t.error); fn(t); });
    let batch = [], size = 0, bytes = 0, chapters = 0; const flush = async () => { if (!batch.length) return; const b = batch; batch = []; size = 0; await tx(['books', 'chapters'], t => b.forEach(bk => { t.objectStore('books').put(Object.assign({}, bk, { chapters: bk.chapters.map(c => c.id) }), bk.id); bk.chapters.forEach(c => t.objectStore('chapters').put(c, [bk.id, c.id])); })); };
    const ids = []; for (let i = 0; i < spec.books; i++) { const b = DesignShape.book(spec, i), n = DesignShape.bytesOf(b); if (size + n > 48e6 && batch.length) await flush(); batch.push(b); size += n; bytes += n; chapters += b.chapters.length; ids.push(b.id); }
    await flush(); await tx(['meta'], t => { t.objectStore('meta').put({ version: 1, settings: {}, books: ids }, 'library'); t.objectStore('meta').put({ schema: 1, gen: 1, updatedAt: Date.now() }, 'control'); });
    db.close(); return { bytes, chapters, books: ids.length, ms: Math.round(performance.now() - t0) };
  }, spec);
  out({ step: 'seeded', mb: MB, ...seed });

  /* 1. start-up */
  await page.goto('about:blank'); await sleep(500);
  let pk = peak(), t0 = Date.now();
  await page.goto(APP); await page.waitForSelector('.book-card:not(.book-card-new)', { timeout: 3600000 });
  const startMs = Date.now() - t0; const atFirstCard = await page.evaluate(() => ({ parses: window.__parse.n, parseMs: Math.round(window.__parse.ms), longTasks: window.__lt.n, longTaskMaxMs: Math.round(window.__lt.max) }));
  const startPeak = await pk.end(); await sleep(1000);
  out({ step: 'startup', ms: startMs, peakHeapMB: startPeak, heapAfterGC_MB: await heap(true), cards: await page.locator('.book-card:not(.book-card-new)').count(), domParserCallsAtFirstCard: atFirstCard.parses, domParserMsAtFirstCard: atFirstCard.parseMs, longTasksAtFirstCard: atFirstCard.longTasks, longestTaskMsAtFirstCard: atFirstCard.longTaskMaxMs, note: 'whole library loaded and joined; storage shadow built' });
  /* 1b. the background word-count pass, where the app has one */
  const hasPass = await page.evaluate(() => document.querySelector('#book-grid').hasAttribute('data-recount'));
  if (hasPass) {
    await page.evaluate(() => { window.__lt0 = { n: window.__lt.n, ms: window.__lt.ms }; window.__fg.max = 0; window.__fg.on = true; });
    const p0 = Date.now(), parsed0 = await page.evaluate(() => window.__parse.n); pk = peak();
    await page.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 7200000 });
    const passMs = Date.now() - p0, passPeak = await pk.end();
    const r = await page.evaluate(() => { window.__fg.on = false; return { parses: window.__parse.n, parseMs: Math.round(window.__parse.ms), longTasks: window.__lt.n - window.__lt0.n, longTaskTotalMs: Math.round(window.__lt.ms - window.__lt0.ms), longestTaskMs: Math.round(window.__lt.max), maxFrameGapMs: Math.round(window.__fg.max) }; });
    await sleep(3000);   // the corrections are saved at the end of the pass
    out({ step: 'background word-count pass', ms: passMs, domParserCalls: r.parses - parsed0, domParserMs: r.parseMs, peakHeapMB: passPeak, longTasks: r.longTasks, longTaskTotalMs: r.longTaskTotalMs, longestTaskMs: r.longestTaskMs, maxFrameGapMs: r.maxFrameGapMs, heapAfterGC_MB: await heap(true), saveStatus: await page.locator('#save-status').innerText().catch(() => '') });
  } else {
    // the same window without a pass, for reference: what the page does on its own
    await page.evaluate(() => { window.__fg.max = 0; window.__fg.on = true; }); await sleep(10000);
    out({ step: 'idle reference (no background pass in this build)', maxFrameGapMs: Math.round(await page.evaluate(() => { window.__fg.on = false; return window.__fg.max; })), domParserCallsTotal: await page.evaluate(() => window.__parse.n), domParserMsTotal: await page.evaluate(() => Math.round(window.__parse.ms)) });
  }

  /* 2. library search (title/author only in the current app) */
  t0 = Date.now(); await page.fill('#library-search', 'Synthetic book A12'); await sleep(300);
  out({ step: 'library search', ms: Date.now() - t0, matches: await page.locator('.book-card:not(.book-card-new)').count(), heapMB: await heap(true) });
  await page.fill('#library-search', ''); await sleep(300);

  /* 3. open a book, a second, a third */
  for (const n of [0, 1, 40]) {
    t0 = Date.now(); const card = page.locator('.book-card:not(.book-card-new)').nth(n);
    await card.locator('.book-card-meta').click(); await page.waitForSelector('#editor'); await sleep(400);
    out({ step: 'open book #' + n, ms: Date.now() - t0, heapMB: await heap(true), chapterListItems: await page.locator('#chapter-list > *').count() });
    await page.click('#btn-back');
    await page.waitForFunction(() => !document.querySelector('#view-library').hidden).catch(async e => { console.log('BACK FAILED errors=' + JSON.stringify(errors), JSON.stringify(await page.evaluate(() => ({ hash: location.hash, lib: document.querySelector('#view-library').hidden, ed: document.querySelector('#view-editor').hidden, modal: [...document.querySelectorAll('.modal')].filter(m => !m.hidden).map(m => m.id) })))); throw e; });
    await sleep(300);
  }

  /* 4. one edit: what is written and how long the transaction takes */
  await page.evaluate(() => { window.__w = []; const o = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v, k) { window.__w.push({ t: performance.now(), s: this.name, n: v && typeof v === 'object' ? Object.keys(v).reduce((a, f) => a + (typeof v[f] === 'string' ? v[f].length : 0), 0) : 0 }); return o.apply(this, arguments); }; });
  await page.locator('.book-card:not(.book-card-new)').nth(2).locator('.book-card-meta').click(); await page.waitForSelector('#editor'); await sleep(400);
  await page.click('#editor'); t0 = Date.now(); await page.keyboard.type('x'); let firstPutMs = null; 
  for (let i = 0; i < 200; i++) { const t = await page.evaluate(() => window.__w.length); if (t) { firstPutMs = Date.now() - t0; break; } await sleep(50); }
  // how long until the page says Saved (the transaction's oncomplete) and how many records the save wrote
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#save-status').textContent), null, { timeout: 120000 }); const savedMs = Date.now() - t0;
  await sleep(2500);
  out({ step: 'one edit', firstPutAfterMs: firstPutMs, savedAfterMs: savedMs, putCount: await page.evaluate(() => window.__w.length), putSpanMs: await page.evaluate(() => window.__w.length ? Math.round(window.__w[window.__w.length - 1].t - window.__w[0].t) : 0), putBytes: await page.evaluate(() => window.__w.reduce((n, x) => n + (x.n || 0), 0)), puts: await page.evaluate(() => window.__w.slice(0, 3).map(x => ({ s: x.s, n: x.n }))), heapMB: await heap(true), saveStatus: await page.locator('#save-status').innerText().catch(() => '') });
  await page.click('#btn-back'); await page.waitForSelector('.book-card');

  /* 5. export: Backup all */
  let files = [];
  if (!SKIP_BACKUP) {
    const got = []; page.on('download', d => got.push(d)); pk = peak(); t0 = Date.now();
    await page.click('#btn-backup'); await page.waitForSelector('#backup-go'); await page.click('#backup-go');
    await page.waitForFunction(() => /done|failed/.test(document.querySelector('#backup-title').textContent), null, { timeout: 3600000 });
    const ms = Date.now() - t0, pkMax = await pk.end(); const state = await page.locator('#backup-title').innerText();
    for (const d of got) { const f = path.join(dl, d.suggestedFilename()); await d.saveAs(f); files.push(f); }
    if (KEEP) { fs.mkdirSync(KEEP, { recursive: true }); files.forEach(f => fs.copyFileSync(f, path.join(KEEP, path.basename(f)))); }
    await page.click('#backup-close');
    out({ step: 'backup all', ms, peakHeapMB: pkMax, state, files: files.length, bytes: files.reduce((n, f) => n + fs.statSync(f).size, 0), heapAfterGC_MB: await heap(true) });
  }

  /* 6. compare with that backup (read-only) */
  if (files.length && !SKIP_COMPARE) {
    pk = peak(); t0 = Date.now();
    await page.setInputFiles('#compare-file', files);
    await page.waitForSelector('#compare-modal:not([hidden])', { timeout: 3600000 });
    out({ step: 'compare with own backup', ms: Date.now() - t0, peakHeapMB: await pk.end(), heapAfterGC_MB: await heap(true), pairs: await page.locator('#compare-body .compare-pair').count() });
    await page.click('#compare-close'); await sleep(1500);
    out({ step: 'after closing the comparison', heapAfterGC_MB: await heap(true) });
  }

  /* 7. open the same set to import: merge plan / import preview */
  if (files.length && !SKIP_IMPORT) {
    pk = peak(); t0 = Date.now();
    await page.setInputFiles('#import-file', files);
    for (let i = 0; i < 72000; i++) { if (await page.evaluate(() => !document.querySelector('#import-modal').hidden)) break; await sleep(50); }
    await sleep(500);
    const merge = await page.locator('input[name=import-mode][value=merge]').count();
    out({ step: 'open set in Import (preview)', ms: Date.now() - t0, peakHeapMB: await pk.end(), heapAfterGC_MB: await heap(true), mergeOffered: merge });
    if (merge) {
      pk = peak(); t0 = Date.now(); await page.check('input[name=import-mode][value=merge]');
      await page.waitForFunction(() => /merge|identical|nothing/i.test(document.querySelector('#import-body').innerText), null, { timeout: 3600000 }); await sleep(2000);
      out({ step: 'build merge plan (own backup into own library)', ms: Date.now() - t0, peakHeapMB: await pk.end(), heapAfterGC_MB: await heap(true) });
    }
    await page.evaluate(() => { const b = document.querySelector('#import-cancel, #import-close'); if (b) b.click(); });
    await sleep(2000);
    out({ step: 'after cancelling the import', modalHidden: await page.evaluate(() => document.querySelector('#import-modal').hidden), heapAfterGC_MB: await heap(true) });
  }
  out({ step: 'console errors', errors });
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dl, { recursive: true, force: true });
  out({ step: 'done' });
  process.exit(0);
})().catch(e => { console.error('FAILED', e); process.exit(1); });
