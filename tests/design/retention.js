/* D-026 L0 investigation: WHAT holds memory after a comparison is closed or an import is cancelled?
   Seeds a small synthetic library (new storage), makes a backup of it, opens the backup in Compare / Import, closes it, forces GC,
   takes a V8 heap snapshot and walks the retainer graph from the biggest strings back to a GC root, printing the path.
   Not part of run-all. Headless Chromium on Linux; says nothing about Brave/Windows or iPad.
     NODE_PATH=$(npm root -g) node tests/design/retention.js [--books 60] [--scenario compare|import|both] [--different]
   --different: the backup is a *different* library of the same shape (as a real restore from another device would be), instead of
   the library's own backup (whose chapter strings equal the library's). */
const fs = require('fs'), os = require('os'), path = require('path');
const { chromium } = require('playwright');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : (process.argv[i + 1] && !/^--/.test(process.argv[i + 1]) ? process.argv[i + 1] : true); };
const BOOKS = Number(arg('books', 60)), SCEN = arg('scenario', 'both'), DIFFERENT = !!arg('different', false);
const REPO = path.resolve(__dirname, '..', '..'), SHAPE = fs.readFileSync(path.join(__dirname, 'shape.js'), 'utf8');
const APP = 'file://' + path.join(REPO, 'index.html') + '?storage=v2';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const out = o => console.log(JSON.stringify(o));

/* ---- heap snapshot analysis: shortest retainer path from a GC root to each of the biggest strings ---- */
function analyse(file, top) {
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  const m = snap.snapshot.meta, nf = m.node_fields.length, ef = m.edge_fields.length;
  const nodes = snap.nodes, edges = snap.edges, strings = snap.strings, N = nodes.length / nf;
  const T = m.node_types[0], ET = m.edge_types[0];
  const iType = m.node_fields.indexOf('type'), iName = m.node_fields.indexOf('name'), iSize = m.node_fields.indexOf('self_size'), iEC = m.node_fields.indexOf('edge_count');
  const eType = m.edge_fields.indexOf('type'), eName = m.edge_fields.indexOf('name_or_index'), eTo = m.edge_fields.indexOf('to_node');
  const first = new Uint32Array(N + 1); let e = 0; for (let i = 0; i < N; i++) { first[i] = e; e += nodes[i * nf + iEC]; } first[N] = e;
  // BFS from the root (node 0) over strong edges only (skip weak/shortcut), remembering the parent edge.
  const parent = new Int32Array(N).fill(-1), pedge = new Int32Array(N).fill(-1), seen = new Uint8Array(N); const q = new Int32Array(N); let h = 0, t = 0; q[t++] = 0; seen[0] = 1;
  while (h < t) { const n = q[h++]; for (let k = first[n]; k < first[n + 1]; k++) { const ty = T && ET[edges[k * ef + eType]]; if (ty === 'weak' || ty === 'shortcut') continue; const to = edges[k * ef + eTo] / nf; if (!seen[to]) { seen[to] = 1; parent[to] = n; pedge[to] = k; q[t++] = to; } } }
  const nm = i => { const ty = T[nodes[i * nf + iType]]; let s = strings[nodes[i * nf + iName]] || ''; if (s.length > 60) s = s.slice(0, 60) + '…(' + s.length + ')'; return ty + ':' + s.replace(/\s+/g, ' '); };
  const en = k => { const ty = ET[edges[k * ef + eType]], v = edges[k * ef + eName]; return ty === 'element' || ty === 'hidden' ? '[' + v + ']' : '.' + strings[v]; };
  const big = []; for (let i = 0; i < N; i++) { const ty = T[nodes[i * nf + iType]]; if ((ty === 'string' || ty === 'concatenated string' || ty === 'sliced string') && nodes[i * nf + iSize] > 20000) big.push(i); }
  // group strings by the path to them (compressed): report path of the first few, and totals by "first object below the root with a name"
  const total = big.reduce((a, i) => a + nodes[i * nf + iSize], 0);
  const paths = new Map();
  big.forEach(i => { const p = []; let n = i, guard = 0; while (n > 0 && guard++ < 40) { p.push(en(pedge[n]) + ' <- ' + nm(parent[n])); n = parent[n]; } const key = p.slice(0, 12).map(s => s.replace(/\[\d+\]/g, '[]').replace(/^\.(?=[A-Za-z]*\d)[A-Za-z0-9]{4,}/, '.<key>')).join(' | '); const r = paths.get(key) || { n: 0, bytes: 0 }; r.n++; r.bytes += nodes[i * nf + iSize]; paths.set(key, r); });
  const ranked = [...paths.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, top);
  return { strings: big.length, stringMB: Math.round(total / 1e6), groups: ranked.map(([k, v]) => ({ MB: Math.round(v.bytes / 1e6), n: v.n, path: k.split(' | ').slice(0, 9).map(x => x.replace(/<- object:Object$/, '').slice(0, 70)) })) };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ret-')), dl = fs.mkdtempSync(path.join(os.tmpdir(), 'retdl-'));
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'], viewport: { width: 1100, height: 900 }, acceptDownloads: true });
  const page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(600000); page.on('dialog', d => d.accept());
  page.on('pageerror', e => out({ pageerror: String(e).slice(0, 200) }));
  const cdp = await ctx.newCDPSession(page); await cdp.send('Performance.enable'); await cdp.send('HeapProfiler.enable');
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage'); return Math.round((await cdp.send('Performance.getMetrics')).metrics.find(x => x.name === 'JSHeapUsedSize').value / 1e6); };
  const snapshot = async (name) => { const f = path.join(dir, name + '.heapsnapshot'); const chunks = []; cdp.on('HeapProfiler.addHeapSnapshotChunk', c => chunks.push(c.chunk)); await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }); cdp.removeAllListeners('HeapProfiler.addHeapSnapshotChunk'); fs.writeFileSync(f, chunks.join('')); return f; };

  await page.goto(APP); await page.waitForSelector('.book-card'); await page.evaluate(SHAPE);
  const spec = { books: BOOKS, tag: 'S', seed: 1, chaptersMean: 14, textBytes: 16000, images: Math.round(BOOKS * 14 * 0.25), imageBytes: 120000 };
  const seed = (tag, seedNo) => page.evaluate(async ({ spec, tag, seedNo }) => {
    const s = Object.assign({}, spec, { tag, seed: seedNo }); const r = indexedDB.open('rebelArchives2'); const db = await new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = (stores, fn) => new Promise((res, rej) => { const t = db.transaction(stores, 'readwrite'); t.oncomplete = () => res(); t.onabort = () => rej(t.error); fn(t); });
    const ids = []; let bytes = 0; for (let i = 0; i < s.books; i++) { const b = DesignShape.book(s, i); bytes += DesignShape.bytesOf(b); ids.push(b.id); await tx(['books', 'chapters'], t => { t.objectStore('books').put(Object.assign({}, b, { chapters: b.chapters.map(c => c.id) }), b.id); b.chapters.forEach(c => t.objectStore('chapters').put(c, [b.id, c.id])); }); }
    await tx(['meta'], t => { t.objectStore('meta').put({ version: 1, settings: {}, books: ids }, 'library'); t.objectStore('meta').put({ schema: 1, gen: 1, updatedAt: Date.now() }, 'control'); }); db.close(); return bytes;
  }, { spec, tag, seedNo });
  const bytes = await seed('S', 1); out({ step: 'seeded', books: BOOKS, MB: Math.round(bytes / 1e6) });
  await page.goto('about:blank'); await page.goto(APP); await page.waitForSelector('.book-card:not(.book-card-new)');

  // the backup file: of the library itself, or of a different library (what a restore from another device is)
  let files = [];
  if (DIFFERENT) {
    // Different library = same shape, other ids and other text. Build it as a plain JSON backup in the page, hand it back in chunks.
    const text = await page.evaluate((spec) => { const s = Object.assign({}, spec, { tag: 'D', seed: 99 }); const books = []; for (let i = 0; i < s.books; i++) books.push(DesignShape.book(s, i)); return JSON.stringify({ version: 1, settings: {}, books }); }, spec);
    const f = path.join(dl, 'different-backup.json'); fs.writeFileSync(f, text); files = [f]; out({ step: 'different backup file', MB: Math.round(text.length / 1e6) });
  } else {
    const got = []; page.on('download', d => got.push(d));
    await page.click('#btn-backup'); // a one-part library starts at once; a larger one waits for "Start backup"
    await page.waitForFunction(() => { const g = document.querySelector('#backup-go'); if (g && !g.hidden) g.click(); return /done|failed/.test(document.querySelector('#backup-title').textContent); }); for (const d of got) { const f = path.join(dl, d.suggestedFilename()); await d.saveAs(f); files.push(f); }
    await page.click('#backup-close'); out({ step: 'own backup', files: files.length, MB: Math.round(files.reduce((n, f) => n + fs.statSync(f).size, 0) / 1e6) });
  }
  await sleep(1000); const idle = await heap(); out({ step: 'idle (library on screen)', heapMB: idle });

  if (SCEN === 'compare' || SCEN === 'both') {
    await page.setInputFiles('#compare-file', files); await page.waitForSelector('#compare-modal:not([hidden])'); out({ step: 'compare open', heapMB: await heap() });
    await page.click('#compare-close'); await sleep(1000); out({ step: 'compare closed', heapMB: await heap(), overIdleMB: (await heap()) - idle });
  }
  if (SCEN === 'import' || SCEN === 'both') {
    const base = await heap();
    await page.setInputFiles('#import-file', files); await page.waitForFunction(() => !document.querySelector('#import-modal').hidden); await sleep(500); out({ step: 'import preview open', heapMB: await heap() });
    await page.click('#import-cancel'); await sleep(1500); out({ step: 'import cancelled', modalHidden: await page.evaluate(() => document.querySelector('#import-modal').hidden), heapMB: await heap(), overBeforeMB: (await heap()) - base });
  }
  const f = await snapshot('after'); out({ step: 'snapshot', MB: Math.round(fs.statSync(f).size / 1e6) });
  const r = analyse(f, 8); out({ step: 'big strings still alive', ...r });
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dl, { recursive: true, force: true }); process.exit(0);
})().catch(e => { console.error('FAILED', e); process.exit(1); });
