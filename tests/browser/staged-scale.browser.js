/* D-025 P2 acceptance at scale: a staged Restore of a synthetic 650-book library (~14 chapters a book, embedded images, covers) at
   0.5 / 1 / 2 GB, through the real dialog, with an on-disk profile. Every byte is invented (tests/design/shape.js).
   Measures what the approval asks for: the size of every write transaction (default ≈ 48 MB, none over 96 MB), the renderer's JS heap
   above its idle level, the browser's total resident memory, time per phase, disk used by the second copy, that every staged book
   is read back from storage, that one deliberately damaged byte is found, and that the library in use is untouched before approval.
   Headless Chromium on Linux with an on-disk profile: NOT Brave, NOT Windows, NOT an iPad.
   Run:  NODE_PATH=$(npm root -g) SIZES=500,1000,2000 node --max-old-space-size=8192 tests/browser/staged-scale.browser.js
         (default SIZES=500; the source sets are kept in $TMPDIR/ws-staged-sets and reused; KEEP=1 keeps profiles) */
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright');
const H = require('./helpers.js');
const Backup = require('../../js/backup.js');
const { DesignShape } = require('../design/shape.js');
const { left } = require('../fixtures/merge-libraries.js');

const PAGE = fs.readFileSync(path.join(__dirname, '..', 'lib', 'staged-page.js'), 'utf8');
const SIZES = (process.env.SIZES || '500').split(',').map(Number);
const APP = H.APP_URL + '?storage=v2&staged=1';
const SETS = path.join(os.tmpdir(), 'ws-staged-sets');
const MiB = 1048576;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now(); const stamp = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
const say = (...a) => console.log('  [' + stamp() + ']', ...a);

/* the source: a multi-part backup set written exactly as Backup all writes it, books generated one part at a time */
async function makeSet(mb) {
  const dir = path.join(SETS, String(mb)), mark = path.join(dir, 'COMPLETE.json');
  if (fs.existsSync(mark)) return Object.assign(JSON.parse(fs.readFileSync(mark, 'utf8')), { dir, reused: true });
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const spec = DesignShape.specFor(mb, 'B', 2), parts = Math.max(1, Math.ceil(mb / 200)), per = Math.ceil(spec.books / parts);
  let chapters = 0;
  for (let i = 0; i < spec.books; i++) { const r = DesignShape.xs(spec.seed * 7919 + i * 104729 + 17); chapters += 6 + (r() % ((spec.chaptersMean - 6) * 2 + 1)); }
  const setId = Backup.randomId(), files = []; let bytes = 0; const t1 = Date.now();
  for (let p = 0; p < parts; p++) {
    const books = []; for (let i = p * per; i < Math.min(spec.books, (p + 1) * per); i++) books.push(DesignShape.book(spec, i));
    const r = await Backup.writePart({ meta: { version: 1, settings: { theme: 'dark' } }, books, set: parts > 1 ? { id: setId, part: p + 1, parts, books: spec.books, chapters } : null });
    const f = path.join(dir, 'scale-' + mb + '-part-' + (p + 1) + '-of-' + parts + '.json');
    fs.writeFileSync(f, Buffer.from(await r.blob.arrayBuffer())); bytes += fs.statSync(f).size; files.push(f);
    say('set ' + mb + ' MB: part ' + (p + 1) + '/' + parts + ' written (' + Math.round(bytes / 1e6) + ' MB so far)');
  }
  const info = { books: spec.books, chapters, parts, bytes, files, secs: Math.round((Date.now() - t1) / 1000) };
  fs.writeFileSync(mark, JSON.stringify(info)); return Object.assign(info, { dir });
}

const rssMB = dir => { try { const out = cp.execSync("ps -eo rss=,args= | grep -F -- '--user-data-dir=" + dir + "' | grep -v grep | awk '{s+=$1} END {print s+0}'", { encoding: 'utf8' }); return Math.round(+out / 1024); } catch (e) { return 0; } };
const duMB = dir => { try { return Math.round(+cp.execSync("du -sk '" + dir + "' | cut -f1", { encoding: 'utf8' }) / 1024); } catch (e) { return 0; } };

(async () => {
  fs.mkdirSync(SETS, { recursive: true });
  const results = [];
  for (const mb of SIZES) {
    H.section('staged restore of a synthetic ' + (mb / 1000) + ' GB library (650 books)');
    const src = await makeSet(mb);
    say('source set: ' + src.parts + ' files, ' + (src.bytes / 1e6).toFixed(0) + ' MB, ' + src.books + ' books, ' + src.chapters + ' chapters' + (src.reused ? ' (reused)' : ' (built in ' + src.secs + ' s)'));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-scale-profile-'));
    const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox', '--enable-precise-memory-info', '--js-flags=--expose-gc'], viewport: { width: 1100, height: 900 }, acceptDownloads: true });
    const page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(30 * 60000);
    const errors = []; page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error' && !/manifest|ERR_FAILED|ERR_INVALID_URL|Content Security Policy/.test(m.text())) errors.push(m.text()); }); page.on('dialog', d => d.accept());
    await page.goto(APP); await page.waitForSelector('.book-card'); await page.evaluate(PAGE);
    await page.evaluate(async lib => { const s = RebelStorageV2.create(); await s.load(); await s.save(lib); s.close(); }, left);
    await page.reload(); await page.waitForSelector('.book-card'); await page.evaluate(PAGE);
    const cdp = await ctx.newCDPSession(page); await cdp.send('Performance.enable');
    const heap = async () => (await cdp.send('Performance.getMetrics')).metrics.find(x => x.name === 'JSHeapUsedSize').value / 1e6;
    await cdp.send('HeapProfiler.collectGarbage'); await sleep(500); await cdp.send('HeapProfiler.collectGarbage');
    const idle = await heap(), rssIdle = rssMB(dir);
    const base = await page.evaluate(() => T.digest('rebelArchives2'));
    const diskBefore = duMB(dir);
    say('idle: JS heap ' + idle.toFixed(0) + ' MB, browser RSS ' + rssIdle + ' MB, profile ' + diskBefore + ' MB');

    // sample the renderer's heap and the whole browser's memory for the entire operation
    let peakHeap = idle, peakRss = rssIdle, sampling = true;
    (async () => { while (sampling) { try { peakHeap = Math.max(peakHeap, await heap()); } catch (e) { /* page busy */ } await sleep(250); } })();
    (async () => { while (sampling) { peakRss = Math.max(peakRss, rssMB(dir)); await sleep(2000); } })();

    await page.evaluate(() => { window.__marks = {}; RebelStaged.testHook.fn = (name, info) => { const k = name + (name === 'verify-book' ? '' : ''); window.__marks[k] = performance.now(); if (name === 'verify-book') window.__marks.lastVerify = info.n; }; });
    const files = src.files;
    const tPlan = Date.now();
    await page.click('#btn-staged'); await page.click('#staged-choose'); await page.setInputFiles('#staged-file', files);
    await page.waitForSelector('#staged-plan-head, #staged-body .compare-warning', { timeout: 60 * 60000 });
    const planSecs = (Date.now() - tPlan) / 1000;
    const planText = (await page.locator('#staged-body').innerText()).replace(/\s+/g, ' ');
    H.ok(await page.locator('#staged-plan-head').count() === 1, 'the plan is accepted: ' + (await page.locator('#staged-plan-head').innerText().catch(() => planText.slice(0, 200))).replace(/\s+/g, ' '));
    say('planning (every book read and checked against its checksum): ' + planSecs.toFixed(0) + ' s');
    // the recovery file for the (small) library in use
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#staged-body >> text=Download recovery file')]);
    await dl.path(); await page.check('#staged-body .import-confirm input[type=checkbox]');

    const tStage = Date.now();
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('#staged-start');
    await page.waitForSelector('#staged-verified, #staged-body .compare-warning', { timeout: 120 * 60000 });
    const stageSecs = (Date.now() - tStage) / 1000;
    sampling = false; await sleep(600);
    const marks = await page.evaluate(() => window.__marks);
    const review = (await page.locator('#staged-body').innerText()).replace(/\s+/g, ' ');
    H.ok(await page.locator('#staged-verified').count() === 1, 'the staged copy reached the review, verified from storage');
    const m = /(\d+) books and (\d+) chapters were read back/.exec(review);
    H.ok(m && +m[1] === src.books && +m[2] === src.chapters, 'EVERY staged book was read back from storage and matched: ' + (m ? m[1] + ' books, ' + m[2] + ' chapters' : review.slice(0, 200)));
    const stagingSecs = marks.staged && marks['stage-start'] ? (marks.staged - marks['stage-start']) / 1000 : null;
    say('stage + verify: ' + stageSecs.toFixed(0) + ' s' + (stagingSecs ? ' (writing ' + stagingSecs.toFixed(0) + ' s)' : ''));

    const tx = await page.evaluate(() => window.__tx.map(x => x.bytes));
    tx.sort((a, b) => a - b);
    const max = tx[tx.length - 1] || 0, p50 = tx[Math.floor(tx.length / 2)] || 0, over96 = tx.filter(b => b > 96 * MiB).length, big = tx.filter(b => b > 40 * MiB).length;
    H.ok(over96 === 0 && max <= 96 * MiB, 'no write transaction over 96 MiB: ' + tx.length + ' transactions, largest ' + (max / MiB).toFixed(1) + ' MiB, median ' + (p50 / MiB).toFixed(1) + ' MiB, ' + big + ' of them above 40 MiB (default target ≈ 48 MiB)');
    const extraHeap = peakHeap - idle;
    H.ok(extraHeap <= 500, 'peak JS heap above idle ' + extraHeap.toFixed(0) + ' MB (target ≤ 500 MB; idle ' + idle.toFixed(0) + ', peak ' + peakHeap.toFixed(0) + ')');
    say('browser resident memory (all processes, sum of RSS, an upper bound): idle ' + rssIdle + ' MB, peak ' + peakRss + ' MB');
    const diskAfter = duMB(dir);
    say('disk: profile grew by ' + (diskAfter - diskBefore) + ' MB for a ' + (src.bytes / 1e6).toFixed(0) + ' MB backup');
    H.ok(await page.evaluate(() => T.digest('rebelArchives2')) === base, 'the library in use is byte-for-byte untouched by staging and verification');
    const anchorCtl = await page.evaluate(() => T.meta('rebelArchives2', 'control'));
    H.ok(anchorCtl.schema === 1 && !anchorCtl.active, 'and no pointer was set: nothing was activated');

    // one damaged byte, in the middle of the library, found by reading the copy back
    const gen = (await page.evaluate(() => T.names())).filter(n => /-g[a-z0-9]+$/.test(n))[0];
    const keys = await page.evaluate(g => T.rawKeys(g, 'chapters'), gen); const key = keys[Math.floor(keys.length / 2)];
    const orig = await page.evaluate(([g, k]) => T.rawGet(g, 'chapters', k).then(v => ({ n: v.content.length, c: v.content[40] })), [gen, key]);
    await page.evaluate(([g, k]) => T.rawPut(g, 'chapters', k, v => Object.assign({}, v, { content: v.content.slice(0, 40) + (v.content[40] === 'Z' ? 'Y' : 'Z') + v.content.slice(41) })), [gen, key]);
    const tV = Date.now();
    const bad = await page.evaluate(g => RebelStaged.verifyStored(g, {}).then(v => ({ ok: v.ok, p: v.problems.slice(0, 2).map(q => q.problem) })), gen);
    const vSecs = (Date.now() - tV) / 1000;
    H.ok(!bad.ok && bad.p.length > 0, 'ONE changed character in one of ' + keys.length + ' chapters is found (' + vSecs.toFixed(0) + ' s to read everything back): "' + (bad.p[0] || '').slice(0, 80) + '"');
    await page.evaluate(([g, k, c]) => T.rawPut(g, 'chapters', k, v => Object.assign({}, v, { content: v.content.slice(0, 40) + c + v.content.slice(41) })), [gen, key, orig.c]);
    const good = await page.evaluate(g => RebelStaged.verifyStored(g, {}).then(v => v.ok), gen);
    H.ok(good, 'putting the character back makes the same copy pass again (so the failure was that one byte)');

    // cancel and remove only what this operation made
    await page.click('#staged-discard'); await page.waitForSelector('#staged-title >> text=Discarded', { timeout: 30 * 60000 });
    H.ok((await page.evaluate(() => T.names())).filter(n => /-g[a-z0-9]+$/.test(n)).length === 0 && await page.evaluate(() => T.digest('rebelArchives2')) === base, 'discarding removes only the staged copy; the library in use is still byte-for-byte as it was');
    H.ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors[0].slice(0, 200) : ''));

    results.push({ mb, bytes: src.bytes, books: src.books, chapters: src.chapters, parts: src.parts, planSecs, stageSecs, verifyFullSecs: vSecs, txCount: tx.length, txMax: max / MiB, txMedian: p50 / MiB, idleHeap: idle, peakHeap, extraHeap, rssIdle, peakRss, diskGrowMB: diskAfter - diskBefore });
    await ctx.close(); if (!process.env.KEEP) fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('\nRESULTS ' + JSON.stringify(results.map(r => Object.assign({}, r, { txMax: +r.txMax.toFixed(1), txMedian: +r.txMedian.toFixed(1), idleHeap: Math.round(r.idleHeap), peakHeap: Math.round(r.peakHeap), extraHeap: Math.round(r.extraHeap), planSecs: Math.round(r.planSecs), stageSecs: Math.round(r.stageSecs), verifyFullSecs: Math.round(r.verifyFullSecs) })), null, 1));
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
