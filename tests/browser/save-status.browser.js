/* D-029: the save-status label ("Saving…" / "Saved" / "Not saved") must say "Saved" only when every relevant write has completed.
   S1–S12, in the original storage and in the new storage (?storage=v2; S6, S7 and S10 need it). Written BEFORE the fix: on the unfixed
   code the scenarios that exercise the premature "Saved" are expected to FAIL; the guards (marked "guard") are expected to pass both before and after.
   One instrument records every label change and every read-write transaction in a single ordered log (tests/lib/save-status-log.js decides).
   Headless Chromium on Linux, synthetic libraries. Says nothing about Brave/Windows or the iPad.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/save-status.browser.js      (ONLY=s1,s5 to run some; MODES=legacy or v2) */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const { analyse } = require('../lib/save-status-log.js');
const { left } = require('../fixtures/merge-libraries.js');

const ONLY = process.env.ONLY ? process.env.ONLY.split(',').map(s => s.toLowerCase()) : null;
const MODES = (process.env.MODES || 'legacy,v2').split(',');
const want = k => !ONLY || ONLY.includes(k);
const copy = o => JSON.parse(JSON.stringify(o));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'lib', 'staged-page.js'), 'utf8');
const BOOK = 'Untouched Volume';

/* ---- page side: the instrument ------------------------------------------------------------------------------------------------ */
const INSTRUMENT = () => {
  window.__log = []; window.__seq = 0; window.__open = 0; window.__fault = null; window.__delay = 0;
  const L = o => { o.n = ++window.__seq; o.t = performance.now(); window.__log.push(o); };
  window.__want = why => L({ k: 'want', why });
  // every text the label is given, synchronously (a MutationObserver would coalesce two changes in one task)
  const el = document.querySelector('#save-status'), d = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(el, 'textContent', { configurable: true, get() { return d.get.call(this); }, set(v) { d.set.call(this, v); L({ k: 'label', text: String(v) }); } });
  // any person-caused edit asks for a save
  document.addEventListener('input', e => { if (e.target && (e.target.id === 'editor' || e.target.closest && e.target.closest('#editor') || /^(book|chapter)-/.test(e.target.id || ''))) L({ k: 'want', why: 'input' }); }, true);
  // every read-write transaction on the library database (not the journal, not generation databases)
  const APP = ['rebelArchives', 'rebelArchives2'], tx0 = IDBDatabase.prototype.transaction, put0 = IDBObjectStore.prototype.put; let ids = 0;
  IDBDatabase.prototype.transaction = function (stores, mode) {
    const t = tx0.apply(this, arguments);
    if (mode === 'readwrite' && APP.indexOf(this.name) >= 0 && [].concat(stores).some(n => n === 'books' || n === 'state')) {   // the library's own saves, not the restore's lock records
      const id = ++ids; t.__id = id; t.__puts = 0; L({ k: 'tx0', id });
      t.addEventListener('complete', () => L({ k: 'txdone', id, ok: true, puts: t.__puts }));
      t.addEventListener('abort', () => L({ k: 'txdone', id, ok: false, puts: t.__puts }));
      if (window.__delay) {                    // hand the app its completion later; the transaction itself completes on time
        let h = null; const ms = window.__delay;
        Object.defineProperty(t, 'oncomplete', { configurable: true, get() { return h; }, set(f) { h = f; t.addEventListener('complete', e => { setTimeout(() => { if (h) h.call(t, e); }, ms); }); } });
      }
    }
    return t;
  };
  IDBObjectStore.prototype.put = function () {
    const t = this.transaction;
    if (t && t.__id) {
      if (window.__fault === 'throw') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      const r = put0.apply(this, arguments); t.__puts++;
      if (window.__fault === 'abort') t.abort();
      return r;
    }
    return put0.apply(this, arguments);
  };
};

/* ---- driver ------------------------------------------------------------------------------------------------------------------ */
function url(mode, extra) { return H.APP_URL + (mode === 'v2' ? '?storage=v2' + (extra || '') : (extra ? '?' + extra.slice(1) : '')); }

async function boot(mode, lib, o) {
  o = o || {};
  const t = await H.start(); const page = t.page; page.setDefaultTimeout(30000);
  if (mode === 'v2') { await page.goto(url(mode, o.extra)); await page.waitForSelector('.book-card'); await t.seedV2(lib); await page.reload(); await page.waitForSelector('.book-card'); }
  else { await page.goto(H.APP_URL); await t.seed(lib); await page.goto(url(mode, o.extra)); await page.waitForSelector('.book-card'); }
  t.mode = mode;
  t.stored = async () => mode === 'v2' ? (await t.readV2()).json : t.readDB();
  return t;
}
async function openBook(page, title, chapter) {
  await page.locator('.book-card', { hasText: title }).first().click(); await page.waitForSelector('#editor');
  await page.locator('#chapter-list > *').nth(chapter || 0).click();
}
const instrument = page => page.evaluate('(' + INSTRUMENT + ')()');
const typeInto = async (page, text) => { await page.locator('#editor p').first().click(); await page.keyboard.press('End'); await page.keyboard.type(text); };
const log = page => page.evaluate(() => window.__log);
const labelText = page => page.locator('#save-status').innerText();
/* quiet = nothing logged for `ms` and no write open: the page has settled */
const settle = async (page, ms) => { ms = ms || 1700; await page.waitForFunction(m => { const l = window.__log; if (!l.length) return false; let open = 0; l.forEach(e => { if (e.k === 'tx0') open++; if (e.k === 'txdone') open--; }); return open === 0 && performance.now() - l[l.length - 1].t > m; }, ms, { timeout: 60000 }); };
/* the app reopens the book named in the URL hash after a reload, so wait for either view */
const reloadApp = async page => { await page.reload(); await page.waitForSelector('.book-card, #editor'); };
const labelIs = (page, re) => page.waitForFunction(r => new RegExp(r).test(document.querySelector('#save-status').textContent), re.source, { timeout: 30000 });

let rows = [];
function report(id, mode, a, extra) {
  const txs = a.txs.map(x => (x.ok ? 'ok' : 'ABORT') + '/' + x.puts + 'p').join(' ');
  console.log('        ' + id + ' [' + mode + '] labels: ' + a.path + '   writes: ' + (txs || 'none') + (extra ? '   ' + extra : ''));
  rows.push({ id, mode, path: a.path, violations: a.violations.length });
}
function noEarlySaved(id, mode, a, what) {
  H.ok(a.violations.length === 0, id + ' [' + mode + '] ' + what + (a.violations.length ? ' — PREMATURE "Saved": ' + a.violations.map(v => v.why).slice(0, 2).join(' | ') + (a.violations.length > 2 ? ' (+' + (a.violations.length - 2) + ' more)' : '') : ''));
}

(async () => {
  /* ======================================================================================================================== */
  H.section('S0. the detector itself (so a green result means something)');
  {
    const ev = (k, o) => Object.assign({ k }, o);
    let n = 0; const seq = list => list.map(e => Object.assign({ n: ++n, t: n * 10 }, e));
    const premature = analyse(seq([ev('want'), ev('label', { text: 'Saving…' }), ev('label', { text: 'Saved' }), ev('tx0', { id: 1 }), ev('txdone', { id: 1, ok: true, puts: 1 })]));
    H.ok(premature.violations.length === 1 && /no completed write/.test(premature.violations[0].why), 'a "Saved" before the write has even started is flagged');
    const open = analyse(seq([ev('want'), ev('tx0', { id: 1 }), ev('label', { text: 'Saved' }), ev('txdone', { id: 1, ok: true, puts: 1 })]));
    H.ok(open.violations.length === 1 && /still open/.test(open.violations[0].why), 'a "Saved" while the transaction is open is flagged');
    const good = analyse(seq([ev('want'), ev('label', { text: 'Saving…' }), ev('tx0', { id: 1 }), ev('txdone', { id: 1, ok: true, puts: 3 }), ev('label', { text: 'Saved' })]));
    H.ok(good.violations.length === 0 && good.path === 'Saving… > Saved', 'the honest sequence passes');
    const aborted = analyse(seq([ev('want'), ev('tx0', { id: 1 }), ev('txdone', { id: 1, ok: false, puts: 1 }), ev('label', { text: 'Saved' })]));
    H.ok(aborted.violations.length === 1, 'a "Saved" after an aborted write is flagged');
    const empty = analyse(seq([ev('want'), ev('tx0', { id: 1 }), ev('txdone', { id: 1, ok: true, puts: 0 }), ev('label', { text: 'Saved' })]));
    H.ok(empty.violations.length === 1, 'a "complete" that put nothing (a put that threw) does not count as a save');
    const ol = seq([ev('want'), ev('tx0', { id: 1 }), ev('want'), ev('txdone', { id: 1, ok: true, puts: 1 }), ev('label', { text: 'Saved' }), ev('tx0', { id: 2 }), ev('txdone', { id: 2, ok: true, puts: 1 }), ev('label', { text: 'Saved' })]);
    const overlap = analyse(ol);
    H.ok(overlap.violations.length === 1 && overlap.violations[0].n === ol[4].n, 'an edit typed during a write is not covered by that write: the first "Saved" is flagged, the one after the second write is not');
    const lag = analyse(seq([ev('want'), ev('tx0', { id: 1 }), ev('txdone', { id: 1, ok: true, puts: 1 }), ev('label', { text: 'Saved' })]), { minLagAfterDone: 50 });
    H.ok(lag.violations.length === 1 && /follow the app/.test(lag.violations[0].why), 'a "Saved" that ignores a delayed completion is flagged when a delay is configured');
    const flick = analyse(seq([ev('want'), ev('label', { text: 'Saved' }), ev('label', { text: 'Saving…' }), ev('tx0', { id: 1 }), ev('txdone', { id: 1, ok: true, puts: 1 }), ev('label', { text: 'Saved' })]).map((e, i) => Object.assign(e, { t: 100 + (i === 2 ? 0.2 : i) * (i < 2 ? 50 : 1) })));
    H.ok(flick.violations.length === 0 && flick.unpainted === 1, 'a "Saved" replaced within the same task (0.2 ms) is not counted: it is never painted');
    const slow = analyse(seq([ev('want'), ev('label', { text: 'Saved' }), ev('label', { text: 'Saving…' }), ev('tx0', { id: 1 }), ev('txdone', { id: 1, ok: true, puts: 1 }), ev('label', { text: 'Saved' })]));
    H.ok(slow.violations.length === 1, 'but a "Saved" that stays for a while (10 ms) before "Saving…" is flagged');
    const none = analyse(seq([ev('label', { text: 'Saved' })]));
    H.ok(none.violations.length === 0, 'opening something with nothing outstanding may say "Saved"');
  }

  for (const mode of MODES) {
    console.log('\n################ storage: ' + (mode === 'v2' ? 'new (?storage=v2)' : 'original') + ' ################');

    /* ====================================================================================================================== */
    if (want('s1')) {
      H.section('S1. a successful save [' + mode + ']');
      const t = await boot(mode, left), page = t.page;
      await openBook(page, BOOK); await instrument(page);
      await typeInto(page, ' typed-s1'); await settle(page);
      const a = analyse(await log(page)); report('S1', mode, a);
      noEarlySaved('S1', mode, a, 'the label never says "Saved" before the write completes');
      H.ok(a.txs.length >= 1 && a.txs.every(x => x.ok), 'S1 [' + mode + '] the write(s) completed: ' + a.txs.length);
      H.ok(a.finalLabel === 'Saved', 'S1 [' + mode + '] and the label ends on "Saved" (guard)');
      H.ok((await t.stored()).includes('typed-s1'), 'S1 [' + mode + '] the text is in storage (guard)');
      H.ok(t.errors.length === 0, 'S1 [' + mode + '] no console errors: ' + t.errors.slice(0, 2).join(' | '));
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s2')) {
      H.section('S2. the first save after a recount (stale counts, many records) [' + mode + ']');
      const lib = { version: 1, settings: {}, books: [] };
      for (let i = 0; i < 40; i++) { const b = copy(left.books[2]); b.id = 'bk-s2-' + i; b.title = 'Book ' + String(i).padStart(2, '0') + (i === 0 ? ' ' + BOOK : ''); b.lastTotalWords = 7; b.chapters = [0, 1, 2].map(c => ({ id: b.id + '-c' + c, title: 'Ch ' + c, content: '<p>' + 'alpha beta gamma delta '.repeat(40) + '</p>' })); lib.books.push(b); }
      const t = await boot(mode, lib), page = t.page;
      await page.waitForFunction(() => document.querySelector('#book-grid').getAttribute('data-recount') === 'done', null, { timeout: 60000 });
      await openBook(page, 'Book 00'); await instrument(page);
      await typeInto(page, ' typed-s2'); await settle(page);
      const a = analyse(await log(page)); report('S2', mode, a);
      noEarlySaved('S2', mode, a, 'no early "Saved" on the large first save');
      const big = a.txs.reduce((m, x) => Math.max(m, x.puts), 0);
      H.ok(mode === 'legacy' ? a.txs.length >= 1 : big > 30, 'S2 [' + mode + '] the first save carried the recount corrections out with it (largest write: ' + big + ' records) (guard)');
      H.ok(a.finalLabel === 'Saved' && a.txs.every(x => x.ok), 'S2 [' + mode + '] ends "Saved" after completed writes (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s3')) {
      H.section('S3. a delayed transaction: the app is told of completion 700 ms late [' + mode + ']');
      const t = await boot(mode, left), page = t.page;
      await openBook(page, BOOK); await instrument(page);
      await page.evaluate(() => { window.__delay = 700; });
      await typeInto(page, ' typed-s3'); await settle(page, 2500);
      const a = analyse(await log(page), { minLagAfterDone: 560 }); report('S3', mode, a);
      noEarlySaved('S3', mode, a, 'the label follows the app\'s own write promise, not the write being merely started or merely complete');
      H.ok(a.finalLabel === 'Saved' && a.txs.every(x => x.ok), 'S3 [' + mode + '] ends "Saved" (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s4')) {
      H.section('S4. edits typed while a write is running [' + mode + ']');
      const t = await boot(mode, left), page = t.page;
      await openBook(page, BOOK); await instrument(page);
      await page.evaluate(() => { window.__delay = 1000; });
      await typeInto(page, ' first-s4');
      await page.waitForFunction(() => window.__log.some(e => e.k === 'tx0'), null, { timeout: 15000 });   // the first write is now running (its completion is held back)
      await page.keyboard.type(' second-s4');
      await settle(page, 3000);
      const a = analyse(await log(page), { minLagAfterDone: 800 }); report('S4', mode, a);
      noEarlySaved('S4', mode, a, '"Saved" only after the write that covers the LATEST edit');
      H.ok(a.txs.length >= 2, 'S4 [' + mode + '] a second write was made for the later edit: ' + a.txs.length + ' (guard)');
      const s = await t.stored();
      H.ok(s.includes('first-s4') && s.includes('second-s4'), 'S4 [' + mode + '] both edits are in storage (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    for (const fault of ['abort', 'throw']) {
      if (!want('s5')) break;
      H.section('S5. a failed transaction (' + (fault === 'abort' ? 'aborted after the put' : 'QuotaExceededError thrown by the put') + ') [' + mode + ']');
      const t = await boot(mode, left), page = t.page;
      await openBook(page, BOOK); await instrument(page);
      await page.evaluate(f => { window.__fault = f; }, fault);
      await typeInto(page, ' typed-s5a'); await labelIs(page, /Not saved/); await settle(page);
      const a = analyse(await log(page)); report('S5', mode + '/' + fault, a);
      noEarlySaved('S5', mode + '/' + fault, a, 'no "Saved" before "Not saved"');
      H.ok(a.finalLabel === 'Not saved' && await page.locator('#save-status.failed').count() === 1, 'S5 [' + mode + '/' + fault + '] the label ends "Not saved", with the failed styling (guard)');
      H.ok(t.dialogs.some(m => /could not be saved/.test(m)), 'S5 [' + mode + '/' + fault + '] the person is told (alert) (guard)');
      H.ok((await page.locator('#editor').innerText()).includes('typed-s5a'), 'S5 [' + mode + '/' + fault + '] the typed text is still in the editor (guard)');
      await page.evaluate(() => { window.__fault = null; });
      const before = (await log(page)).length;
      await page.keyboard.type(' typed-s5b'); await settle(page);
      const all = await log(page), b = analyse(all.slice(before));
      noEarlySaved('S5', mode + '/' + fault + ' recovery', b, 'after the fault is gone the next write returns the label to "Saved" only after it completes');
      H.ok(b.finalLabel === 'Saved', 'S5 [' + mode + '/' + fault + '] recovery: ends "Saved" (guard); sequence ' + b.path);
      await reloadApp(page);
      const s = await t.stored();
      H.ok(s.includes('typed-s5a') && s.includes('typed-s5b'), 'S5 [' + mode + '/' + fault + '] after the recovery write and a reload, BOTH the failed edit and the later one are in storage (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s6') && mode === 'v2') {
      H.section('S6. a concurrent edit from another tab: the save is refused [' + mode + ']');
      const t = await boot(mode, left), A = t.page, B = await A.context().newPage(); const bDialogs = []; B.on('dialog', d => { bDialogs.push(d.message()); d.accept(); });
      await B.goto(url(mode)); await B.waitForSelector('.book-card');
      await openBook(A, BOOK); await openBook(B, BOOK); await instrument(A); await instrument(B);
      await typeInto(A, ' from-A-s6'); await settle(A);
      const a = analyse(await log(A)); report('S6a', mode, a);
      noEarlySaved('S6a', mode, a, 'tab A (no conflict) never says "Saved" early');
      await typeInto(B, ' from-B-s6'); await labelIs(B, /Not saved/); await settle(B);
      const b = analyse(await log(B)); report('S6b', mode, b);
      noEarlySaved('S6b', mode, b, 'tab B (conflict) never says "Saved" before "Not saved"');
      H.ok(b.finalLabel === 'Not saved', 'S6 [' + mode + '] B ends "Not saved" (guard)');
      H.ok(bDialogs.some(m => /changed in another tab/.test(m)), 'S6 [' + mode + '] B is told why (guard)');
      H.ok((await B.locator('#editor').innerText()).includes('from-B-s6'), 'S6 [' + mode + '] B still holds what was typed (guard)');
      const s = await t.stored();
      H.ok(s.includes('from-A-s6') && !s.includes('from-B-s6'), 'S6 [' + mode + '] storage holds A\'s work and nothing of B\'s (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s7') && mode === 'v2') {
      H.section('S7. the library was switched by a staged restore in another tab: blocked storage [' + mode + ']');
      const t = await boot(mode, left), B = t.page, A = await B.context().newPage(); A.on('dialog', d => d.accept());
      await openBook(B, BOOK); await instrument(B);
      await A.goto(url(mode)); await A.waitForSelector('.book-card'); await A.evaluate(PAGE);
      const small = { version: 1, settings: {}, books: [0, 1, 2].map(i => ({ id: 'bk-s7-' + i, title: 'Switched ' + i, author: '', createdAt: 1700000000000 + i, updatedAt: 1700000001000 + i, goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0, chapters: [{ id: 'c' + i, title: 'One', content: '<p>replacement text</p>' }] })) };
      const sw = await A.evaluate(async lib => { const r = await E.stage(lib, { key: 's7' }); if (!r.started || !r.report.ok) return { ok: false, r }; await E.job('s7').activate(); return { ok: true }; }, small);
      H.ok(sw.ok, 'S7 [' + mode + '] a staged copy was verified and activated from the other tab (setup)');
      await typeInto(B, ' typed-s7'); await labelIs(B, /Not saved/); await settle(B);
      const a = analyse(await log(B)); report('S7', mode, a);
      noEarlySaved('S7', mode, a, 'no "Saved" before "Not saved" in the stale tab');
      H.ok(a.finalLabel === 'Not saved', 'S7 [' + mode + '] the stale tab ends "Not saved" (guard)');
      H.ok((await B.locator('#editor').innerText()).includes('typed-s7'), 'S7 [' + mode + '] what was typed is still in the stale tab (guard)');
      H.ok(!(await t.stored()).includes('typed-s7'), 'S7 [' + mode + '] and was written to neither library (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s8')) {
      H.section('S8. unsaved editor content is preserved after a failure [' + mode + ']');
      const t = await boot(mode, left), page = t.page;
      await openBook(page, 'Divergent Volume'); await instrument(page);
      await page.evaluate(() => { window.__fault = 'abort'; });
      await typeInto(page, ' typed-s8'); await labelIs(page, /Not saved/);
      const html = await page.locator('#editor').innerHTML();
      await page.locator('#chapter-list > *').nth(1).click(); await page.locator('#chapter-list > *').nth(0).click();
      H.ok(await page.locator('#editor').innerHTML() === html, 'S8 [' + mode + '] switching chapters away and back shows exactly the typed HTML (guard)');
      H.ok(/Not saved/.test(await labelText(page)), 'S8 [' + mode + '] opening a chapter does not hide the failure (guard): ' + await labelText(page));
      const a = analyse(await log(page)); report('S8', mode, a);
      noEarlySaved('S8', mode, a, 'no "Saved" at any point after the failure, including after opening chapters');
      await page.click('#btn-back'); await page.waitForSelector('.book-card');     // "Backup all" lives in the library view
      const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#btn-backup')]);
      await page.waitForFunction(() => /done|failed/.test(document.querySelector('#backup-title').textContent), null, { timeout: 60000 });
      const text = fs.readFileSync(await d.path(), 'utf8'); await page.click('#backup-close');
      H.ok(text.includes('typed-s8'), 'S8 [' + mode + '] "Backup all" while not saved contains the typed text (guard)');
      await page.evaluate(() => { window.__fault = null; });
      await openBook(page, 'Divergent Volume'); await page.locator('#editor p').first().click(); await page.keyboard.press('End'); await page.keyboard.type(' later-s8'); await settle(page);
      await reloadApp(page);
      const s = await t.stored();
      H.ok(s.includes('typed-s8') && s.includes('later-s8'), 'S8 [' + mode + '] the next successful write stored the earlier unsaved text too (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s9')) {
      H.section('S9. non-editor changes: add, rename, delete [' + mode + ']');
      const t = await boot(mode, left), page = t.page;
      await openBook(page, 'Divergent Volume'); await instrument(page);
      const step = async (name, act) => {                                              // each step is judged on its own slice of the log
        const mark = (await log(page)).length; await page.evaluate(w => window.__want(w), name); await act(); await settle(page);
        const a = analyse((await log(page)).slice(mark)); report('S9 ' + name, mode, a);
        noEarlySaved('S9', mode, a, name);
        H.ok(/Saving…/.test(a.path), 'S9 [' + mode + '] ' + name + ': the label says "Saving…" for the change, not only "Saved" (path: ' + a.path + ')');
        return a;
      };
      await step('add chapter', () => page.click('#btn-add-chapter'));
      await step('rename book', () => page.locator('#book-title-input').fill('Renamed s9'));
      const a3 = await step('delete chapter', async () => { await page.locator('#chapter-list > *').last().hover(); await page.locator('#chapter-list .chapter-delete').last().click({ force: true }); });
      H.ok(a3.finalLabel === 'Saved' && a3.txs.every(x => x.ok), 'S9 [' + mode + '] ends "Saved" after completed writes (guard)');
      const s = await t.stored();
      H.ok(s.includes('Renamed s9'), 'S9 [' + mode + '] the rename is stored (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s10') && mode === 'v2') {
      H.section('S10. a write held behind a staged restore [' + mode + ']');
      const t = await boot(mode, left, { extra: '&staged=1' }), page = t.page;
      await page.evaluate(PAGE);
      const { writeBackup } = require('../fixtures/staged-fixtures.js');
      const books = Array.from({ length: 12 }, (_, i) => ({ id: 'bk-s10-' + i, title: 'Staged ' + i, author: '', createdAt: 1700000000000 + i, updatedAt: 1700000001000 + i, goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0, chapters: [{ id: 'c' + i, title: 'One', content: '<p>staged text</p>' }] }));
      const src = await writeBackup(path.join(t.dir, 'src'), 's10', { version: 1, settings: {}, books });
      await openBook(page, BOOK); await instrument(page);
      await page.evaluate(() => document.querySelector('#btn-staged').click());      // the button lives in the library toolbar; the book stays open behind the dialog
      await page.click('#staged-choose'); await page.setInputFiles('#staged-file', src);
      await page.waitForSelector('#staged-plan-head, #staged-body .compare-warning', { timeout: 60000 });
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#staged-body >> text=Download recovery file')]);
      await page.waitForSelector('#staged-body .import-confirm input[type=checkbox]'); await page.check('#staged-body .import-confirm input[type=checkbox]');
      await page.evaluate(() => { RebelStaged.testHook.budget = 600; window.__held = null; RebelStaged.testHook.fn = (name, info) => { const key = name + (info && info.n !== undefined ? ':' + info.n : ''); if (key === 'before-batch:3') { window.__held = key; return new Promise(r => { window.__resume = r; }); } }; });
      await page.click('#staged-start'); await page.waitForFunction(() => window.__held, null, { timeout: 30000 });
      // the restore is mid-build and this page's writes are held; a person edits (the modal does not stop a caret already in the editor)
      await page.evaluate(() => { const e = document.querySelector('#editor'); e.focus(); const r = document.createRange(); r.selectNodeContents(e); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); window.__ins = document.execCommand('insertText', false, ' typed-s10'); });
      console.log('        S10 scripted edit: inserted=' + await page.evaluate(() => window.__ins) + ' editorHasText=' + (await page.locator('#editor').innerText()).includes('typed-s10') + ' wants=' + (await log(page)).filter(e => e.k === 'want').length);
      await page.waitForTimeout(1800);
      const mid = analyse(await log(page)); report('S10 (held)', mode, mid);
      noEarlySaved('S10', mode, mid, 'while the write is held behind the restore the label never says "Saved"');
      H.ok(mid.txs.length === 0, 'S10 [' + mode + '] and no write has been made to the library yet (guard): ' + mid.txs.length);
      H.ok(/Saving/.test(await labelText(page)), 'S10 [' + mode + '] the label reads "Saving…" while held: "' + (await labelText(page)) + '"');
      await page.evaluate(() => window.__resume()); await page.click('#staged-cancel').catch(() => {});
      await page.waitForFunction(() => window.__log.some(e => e.k === 'txdone'), null, { timeout: 60000 }).catch(() => {});
      await settle(page, 2500);
      const end = analyse(await log(page)); report('S10 (released)', mode, end);
      noEarlySaved('S10', mode + ' released', end, 'after the hold is released, "Saved" only after the held write completes');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s11')) {
      H.section('S11. the same edits make the same writes (count and content) [' + mode + ']');
      const t = await boot(mode, left), page = t.page;
      await openBook(page, BOOK); await instrument(page);
      await typeInto(page, ' one-s11'); await settle(page);
      await page.keyboard.type(' two-s11'); await settle(page);
      await page.evaluate(() => window.__want('add chapter')); await page.click('#btn-add-chapter'); await settle(page);
      const a = analyse(await log(page)); report('S11', mode, a);
      const counts = a.txs.map(x => x.puts).join(',');
      console.log('        S11 [' + mode + '] fingerprint: ' + a.txs.length + ' write transaction(s), records per write: ' + counts);
      const EXPECT = { legacy: { n: 3, puts: '1,1,1' }, v2: { n: 3, puts: '3,3,3' } };
      H.ok(a.txs.length === EXPECT[mode].n, 'S11 [' + mode + '] exactly ' + EXPECT[mode].n + ' write transactions for two typing bursts and one new chapter (guard): ' + a.txs.length);
      if (EXPECT[mode].puts) H.ok(counts === EXPECT[mode].puts, 'S11 [' + mode + '] records per write ' + EXPECT[mode].puts + ' (guard): ' + counts);
      const s = JSON.parse(await t.stored()), book = s.books.find(b => b.title === BOOK);
      H.ok(book.chapters.length === 2 && /one-s11 two-s11/.test(book.chapters[0].content), 'S11 [' + mode + '] stored content: both bursts in chapter 1 and a second chapter (guard)');
      await t.close();
    }

    /* ====================================================================================================================== */
    if (want('s12')) {
      H.section('S12. opening a chapter while a write is running, and while failed [' + mode + ']');
      let t = await boot(mode, left), page = t.page;
      await openBook(page, 'Divergent Volume'); await instrument(page);
      await page.evaluate(() => { window.__delay = 1200; });
      await typeInto(page, ' typed-s12');
      await page.waitForFunction(() => window.__log.some(e => e.k === 'tx0'), null, { timeout: 15000 });
      await page.locator('#chapter-list > *').nth(1).click();                         // open another chapter while the write is still in flight
      await settle(page, 3000);
      const a = analyse(await log(page), { minLagAfterDone: 960 }); report('S12a', mode, a);
      noEarlySaved('S12a', mode, a, 'opening a chapter during a write does not force "Saved"');
      H.ok((await t.stored()).includes('typed-s12') && a.finalLabel === 'Saved', 'S12a [' + mode + '] the write finished and the label ends "Saved" (guard)');
      await t.close();

      t = await boot(mode, left); page = t.page;
      await openBook(page, 'Divergent Volume'); await instrument(page);
      await page.evaluate(() => { window.__fault = 'abort'; });
      await typeInto(page, ' typed-s12b'); await labelIs(page, /Not saved/);
      await page.locator('#chapter-list > *').nth(1).click(); await page.waitForTimeout(300);
      H.ok(/Not saved/.test(await labelText(page)), 'S12b [' + mode + '] opening a chapter while failed keeps "Not saved" (guard): ' + await labelText(page));
      const b = analyse(await log(page)); report('S12b', mode, b);
      noEarlySaved('S12b', mode, b, 'no "Saved" at any point on the way to and after the failure');
      await t.close();
    }
  }

  console.log('\nSUMMARY (label paths per scenario; "violations" = premature "Saved" events):');
  rows.forEach(r => console.log('  ' + (r.id + ' [' + r.mode + ']').padEnd(26) + String(r.violations).padStart(3) + ' violation(s)   ' + r.path));
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
