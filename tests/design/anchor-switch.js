/* D-025 check, with the REAL js/storage-v2.js (unchanged): what an older build does when the root database's control record is
   switched to point at another generation. Writes only the `control` record, exactly as the proposed single-transaction switch would.
     NODE_PATH=$(npm root -g) node tests/design/anchor-switch.js
   Headless Chromium on Linux: shows the existing refusal logic, not any other browser's or device's behaviour. */
const path = require('path');
const H = require('../browser/helpers.js');
(async () => {
  const t = await H.start(); const A = t.page; A.setDefaultTimeout(60000);
  await A.goto(t.V2_URL); await A.waitForSelector('.book-card');
  const lib = { version: 1, settings: {}, books: [{ id: 'b1', title: 'One', author: '', chapters: [{ id: 'c1', title: 'C', content: '<p>a</p>' }] }] };
  await A.evaluate(l => { window.S = RebelStorageV2.create(); return window.S.load().then(() => window.S.save(l)); }, lib);   // tab A: a normal, older-build-style session
  const pageB = await A.context().newPage(); await pageB.goto(t.V2_URL); await pageB.waitForSelector('.book-card');

  // the proposed switch: ONE transaction on the root database's control record
  const before = await pageB.evaluate(() => new Promise(res => { const r = indexedDB.open('rebelArchives2'); r.onsuccess = () => { const c = r.result, q = c.transaction(['books', 'chapters', 'meta']); const o = {}; q.objectStore('books').count().onsuccess = e => o.books = e.target.result; q.objectStore('chapters').count().onsuccess = e => o.chapters = e.target.result; q.objectStore('meta').get('control').onsuccess = e => o.control = e.target.result; q.oncomplete = () => { c.close(); res(o); }; }; }));
  await pageB.evaluate(c => new Promise((res, rej) => { const r = indexedDB.open('rebelArchives2'); r.onsuccess = () => { const db = r.result, q = db.transaction(['meta'], 'readwrite'); q.objectStore('meta').put({ schema: 2, gen: c.gen + 1, updatedAt: Date.now(), active: 'rebelArchives2-g2', previous: 'rebelArchives2' }, 'control'); q.oncomplete = () => { db.close(); res(); }; q.onabort = () => rej(q.error); }; }), before.control);

  const stale = await A.evaluate(l => { const edited = JSON.parse(JSON.stringify(l)); edited.books[0].chapters[0].content = '<p>edited after the switch</p>'; return window.S.save(edited).then(() => 'SAVED (bad)', e => e.name + ': ' + e.message.slice(0, 90)); }, lib);
  const fresh = await pageB.evaluate(() => { const s = RebelStorageV2.create(); return s.load().then(() => 'LOADED (bad)', e => e.name + ': ' + e.message.slice(0, 90)); });
  const after = await pageB.evaluate(() => new Promise(res => { const r = indexedDB.open('rebelArchives2'); r.onsuccess = () => { const c = r.result, q = c.transaction(['books', 'chapters']); const o = {}; q.objectStore('chapters').get(['b1', 'c1']).onsuccess = e => o.content = e.target.result.content; q.oncomplete = () => { c.close(); res(o); }; }; }));
  console.log(JSON.stringify({ before, staleTabSave: stale, freshBuildLoad: fresh, rootRecordsUntouched: after.content === '<p>a</p>' }, null, 2));
  H.ok(/^(ConflictError|NewerSchemaError)/.test(stale), 'a tab that loaded before the switch cannot save after it: ' + stale);
  H.ok(/^NewerSchemaError/.test(fresh), 'an unchanged build that opens the root after the switch refuses it, it does not show the old library: ' + fresh);
  H.ok(after.content === '<p>a</p>', 'the old generation\'s records were not touched by the switch or by the refused save');
  await t.close(); H.finish();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
