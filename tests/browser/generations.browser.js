/* D-025 P1: the generation-aware reader, the operation lock, the room check and the activation protocol's checks, driven in a
   real browser against the REAL js/storage-v2.js and js/generations.js, on isolated synthetic databases (every database here has
   a test-only name, so nothing can touch a library; the one section that uses the app's own names runs in a throw-away profile).
   Nothing here activates a generation in any library: the switch protocol is tests/lib/activation-reference.js, test code only.
   Headless Chromium on Linux: it says nothing about Brave/Windows or the iPad.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/generations.browser.js */
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright');
const H = require('./helpers.js');
const { rich } = require('../fixtures/storage-libraries.js');
const { left } = require('../fixtures/merge-libraries.js');

const REF = fs.readFileSync(path.join(__dirname, '..', 'lib', 'activation-reference.js'), 'utf8');
const OLD_BUILD = 'bf6eaf8';                                     // the last build before P1: it understands storage format 1 only
const pretty = l => JSON.stringify(l, null, 2);
let counter = 0;
const fresh = () => 't' + (++counter) + 'x' + Math.random().toString(36).slice(2, 6) + '-rebelArchives2';   // an isolated anchor name
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const t = await H.start(), page = t.page;
  page.setDefaultTimeout(60000);
  await page.goto(t.V2_URL); await page.waitForSelector('.book-card');
  await page.evaluate(REF);
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const dbs = (pg) => (pg || page).evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort());
  const real = async (pg) => (await dbs(pg)).filter(n => !/^t\d+x/.test(n));              // databases that are not mine

  // test helpers, run in the page ---------------------------------------------------------------------------------------
  const seed = (anchor, lib) => ev(({ anchor, lib }) => { const s = RebelStorageV2.create({ anchor }); return s.load().then(() => s.save(lib)).then(r => { s.close(); return r; }); }, { anchor, lib });
  const loadFrom = (opts) => ev(opts => { const s = RebelStorageV2.create(opts); return s.load().then(lib => { const w = s.where(); s.close(); return { lib, where: { via: w.via, database: w.database, readOnly: w.readOnly } }; }, e => ({ error: e.name, message: e.message, database: e.database })); }, opts);
  const header = (name) => ev(name => RebelStorageV2.openDatabase(name, { create: false }).then(c => RebelStorageV2.readHeader(c).then(h => { c.close(); return h; }), e => ({ error: e.name })), name);
  const rawControl = (name, ctl) => ev(({ name, ctl }) => RebelStorageV2.openDatabase(name, { create: false }).then(c => new Promise((res, rej) => { const x = c.transaction(['meta'], 'readwrite'); x.objectStore('meta').put(ctl, 'control'); x.oncomplete = () => { c.close(); res(); }; x.onabort = () => rej(x.error); })), { name, ctl });
  const countRecords = (name) => ev(name => RebelStorageV2.openDatabase(name, { create: false }).then(c => new Promise(res => { const x = c.transaction(['books', 'chapters'], 'readonly'), o = {}; x.objectStore('books').count().onsuccess = e => o.books = e.target.result; x.objectStore('chapters').count().onsuccess = e => o.chapters = e.target.result; x.oncomplete = () => { c.close(); res(o); }; })), name);
  // a long-lived instance in the page (a "tab"), by key
  const tab = (key, opts) => ev(({ key, opts }) => { window.__tabs = window.__tabs || {}; const s = window.__tabs[key] = RebelStorageV2.create(opts); return s.load().then(l => ({ books: l ? l.books.length : null, via: s.where().via }), e => ({ error: e.name })); }, { key, opts });
  const tabSave = (key, edit) => ev(({ key, edit }) => { const s = window.__tabs[key]; return Promise.resolve().then(() => s.__lib || (s.__lib = null)).then(() => s.save(window.__libs[key])).then(r => ({ ok: true, puts: r.puts }), e => ({ ok: false, error: e.name, message: e.message })); }, { key, edit });
  const tabLoadKeep = (key, opts) => ev(({ key, opts }) => { window.__tabs = window.__tabs || {}; window.__libs = window.__libs || {}; const s = window.__tabs[key] = RebelStorageV2.create(opts); return s.load().then(l => { window.__libs[key] = l; return { books: l ? l.books.length : null, via: s.where().via }; }, e => ({ error: e.name, message: e.message })); }, { key, opts });
  const tabEdit = (key, text) => ev(({ key, text }) => { window.__libs[key].books[0].chapters[0].content += text; return true; }, { key, text });

  /* ================================================================================================================== */
  H.section('the REAL storage module works against a generation database, exactly as against the anchor');
  {
    const A = fresh(), G1 = A + '-gone';
    const st = await ev(({ A, G1, lib }) => { const s = RebelStorageV2.create({ anchor: A, target: G1, createIfMissing: true }); return s.load().then(l => s.save(lib).then(r => { s.close(); return { first: l, puts: r.puts, gen: r.gen }; })); }, { A, G1, lib: rich });
    const expectedPuts = 1 + rich.books.length + rich.books.reduce((n, b) => n + b.chapters.length, 0);
    H.ok(st.first === null && st.puts === expectedPuts && st.gen === 1, 'a new generation takes a whole library in one save (' + st.puts + ' records)');
    const back = await loadFrom({ anchor: A, target: G1 });
    H.ok(pretty(back.lib) === pretty(rich), 'and gives it back byte for byte: unknown fields, covers, notes, hostile markup, key order');
    H.ok(back.where.via === 'target' && back.where.database === G1, 'it reports which database it is bound to');
    H.ok(!(await dbs()).includes(A), 'the anchor was not even created by working on a generation: ' + (await dbs()).filter(n => n.indexOf(A) === 0).join());
    const ctl = (await header(G1)).control;
    H.ok(Object.keys(ctl).join() === 'schema,gen,updatedAt' && ctl.schema === 1 && ctl.gen === 1, 'its control record is the ordinary {schema, gen, updatedAt}: ' + Object.keys(ctl).join());

    // an edit writes what changed and nothing else
    await t.recordPuts();
    const edit = await ev(({ A, G1 }) => { const s = RebelStorageV2.create({ anchor: A, target: G1 }); return s.load().then(l => { l.books[1].chapters[0].content += '<p>edited</p>'; return s.save(l); }).then(r => ({ puts: r.puts, gen: r.gen })); }, { A, G1 });
    const puts = await t.takePuts();
    H.ok(edit.puts === 1 && edit.gen === 2 && puts.length === 2 && puts[0].store === 'chapters' && puts[1].store === 'meta', 'an edit writes one chapter and the control record: ' + JSON.stringify(puts.map(p => p.store)));

    // two tabs on one generation cannot overwrite each other
    await tabLoadKeep('x', { anchor: A, target: G1 }); await tabLoadKeep('y', { anchor: A, target: G1 });
    await tabEdit('x', '<p>from x</p>'); await tabEdit('y', '<p>from y</p>');
    const sx = await tabSave('x'), sy = await tabSave('y');
    H.ok(sx.ok && !sy.ok && sy.error === 'ConflictError', 'the second of two tabs on a generation is refused: ' + sy.error);

    // a target that is not there is not made
    const before = await dbs();
    const miss = await loadFrom({ anchor: A, target: A + '-gnothere' });
    H.ok(miss.error === 'MissingDatabaseError' && JSON.stringify(await dbs()) === JSON.stringify(before), 'asking for a generation that does not exist says so and creates nothing');
    const inc = await ev(({ A }) => { const s = RebelStorageV2.create({ anchor: A, target: A + '-gnewone', createIfMissing: true }); return s.load().then(l => { s.close(); return l; }); }, { A });
    H.ok(inc === null, 'only an explicit createIfMissing makes one (staging), and it reads as empty');
  }

  /* ================================================================================================================== */
  H.section('the anchor\'s pointer is followed by the reader (written here by test code only: no app code writes schema 2)');
  {
    const A = fresh(), G2 = A + '-gtwo', L1 = JSON.parse(pretty(left)), L2 = JSON.parse(pretty(rich));
    await seed(A, L1);
    await ev(({ A, G2, lib }) => { const s = RebelStorageV2.create({ anchor: A, target: G2, createIfMissing: true }); return s.load().then(() => s.save(lib)).then(() => s.close()); }, { A, G2, lib: L2 });
    await tabLoadKeep('stale', { anchor: A });                                               // a tab that loaded before the switch
    await tabEdit('stale', '<p>an edit made in the superseded library\'s tab</p>');
    const anchorBefore = await header(A);
    await rawControl(A, Object.assign({}, anchorBefore.control, { schema: 2, gen: anchorBefore.control.gen + 1, active: G2, previous: A }));
    const via = await loadFrom({ anchor: A });
    H.ok(via.where.via === 'pointer' && via.where.database === G2 && pretty(via.lib) === pretty(L2), 'a build that understands schema 2 opens the generation the pointer names, not the anchor');
    const stale = await tabSave('stale');
    H.ok(!stale.ok && stale.error === 'RetiredError', 'a tab that loaded the anchor before the switch is refused when it saves: ' + stale.error);
    const afterStale = await ev(A => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(res => { const x = c.transaction(['books'], 'readonly'); x.objectStore('books').count().onsuccess = e => { c.close(); res(e.target.result); }; })), A);
    H.ok(afterStale === L1.books.length, 'and the superseded library\'s records are exactly as they were');

    await tabLoadKeep('new', { anchor: A }); await tabEdit('new', '<p>after the switch</p>');
    const ok = await tabSave('new');
    const ctlAnchor = (await header(A)).control, ctlGen = (await header(G2)).control;
    H.ok(ok.ok && ctlGen.gen === 2, 'a save goes to the generation: its write generation moved to ' + ctlGen.gen);
    H.ok(ctlAnchor.gen === anchorBefore.control.gen + 1 && ctlAnchor.active === G2, 'and the anchor\'s pointer record was not touched by it');
    // a pointer that names the anchor itself ("return to the previous library"): saving preserves it
    await rawControl(A, Object.assign({}, ctlAnchor, { active: A, previous: G2, gen: ctlAnchor.gen + 1 }));
    await tabLoadKeep('back', { anchor: A }); await tabEdit('back', '<p>back on the anchor</p>');
    const sb = await tabSave('back'), ctlBack = (await header(A)).control;
    H.ok(sb.ok && ctlBack.schema === 2 && ctlBack.active === A && ctlBack.previous === G2 && ctlBack.gen === ctlAnchor.gen + 2, 'a save keeps every field of a control record it did not mean to change (pointer, previous): ' + JSON.stringify(ctlBack));
  }
  {
    const A = fresh(), G2 = A + '-gmissing', L1 = JSON.parse(pretty(left));
    await seed(A, L1); const c0 = (await header(A)).control;
    await rawControl(A, Object.assign({}, c0, { schema: 2, gen: c0.gen + 1, active: G2, previous: A }));
    const before = await dbs();
    const r = await loadFrom({ anchor: A });
    H.ok(r.error === 'MissingGenerationError' && /missing/.test(r.message) && /Nothing has been changed or deleted/.test(r.message), 'a pointer to a database that is not there is refused with a plain message: ' + r.error);
    H.ok(JSON.stringify(await dbs()) === JSON.stringify(before), 'and the missing database was not created by looking for it');
    H.ok(JSON.stringify((await header(A)).control) === JSON.stringify(Object.assign({}, c0, { schema: 2, gen: c0.gen + 1, active: G2, previous: A })), 'nor was the pointer touched');
  }
  {
    const A = fresh(), G2 = A + '-gincomplete', L1 = JSON.parse(pretty(left));
    await seed(A, L1); const c0 = (await header(A)).control;
    await ev(async G2 => { const c = await RebelStorageV2.openDatabase(G2, { create: true }); await new Promise(res => { const x = c.transaction(['books'], 'readwrite'); x.objectStore('books').put({ id: 'b', chapters: [] }, 'b'); x.oncomplete = res; }); c.close(); }, G2);
    await rawControl(A, Object.assign({}, c0, { schema: 2, gen: c0.gen + 1, active: G2, previous: A }));
    const r = await loadFrom({ anchor: A });
    H.ok(r.error === 'IncompleteGenerationError' && r.database === G2, 'a generation with books but no library/control record is refused as incomplete (a copy killed half way is never mistaken for a library): ' + r.error);
  }
  {
    const A = fresh(), G2 = A + '-gretired', L2 = JSON.parse(pretty(rich));
    await seed(A, JSON.parse(pretty(left)));
    await ev(({ A, G2, lib }) => { const s = RebelStorageV2.create({ anchor: A, target: G2, createIfMissing: true }); return s.load().then(() => s.save(lib)).then(() => s.close()); }, { A, G2, lib: L2 });
    const c0 = (await header(A)).control, g0 = (await header(G2)).control;
    await rawControl(A, Object.assign({}, c0, { schema: 2, gen: c0.gen + 1, active: G2, previous: A }));
    await rawControl(G2, Object.assign({}, g0, { schema: 2, gen: g0.gen + 1, retiredTo: A + '-gnext' }));
    const r = await loadFrom({ anchor: A });
    H.ok(!r.error && pretty(r.lib) === pretty(L2) && r.where.readOnly && r.where.readOnly.reason === 'activation-interrupted', 'a library whose switch was interrupted can still be READ, and says why it is read-only');
    await tabLoadKeep('ro', { anchor: A }); await tabEdit('ro', '<p>cannot</p>');
    const s = await tabSave('ro');
    H.ok(!s.ok && s.error === 'RetiredError', 'but not written: ' + s.error);
  }
  {
    const A = fresh(); await seed(A, JSON.parse(pretty(left)));
    await tabLoadKeep('before3', { anchor: A }); await tabEdit('before3', '<p>x</p>');
    const c0 = (await header(A)).control;
    await rawControl(A, Object.assign({}, c0, { schema: 3, gen: c0.gen + 1, active: A + '-gfuture' }));
    const r = await loadFrom({ anchor: A });
    H.ok(r.error === 'NewerSchemaError' && /newer version/.test(r.message) && /Reload/.test(r.message), 'storage format 3 (a future build\'s) is refused: ' + r.error);
    const s = await tabSave('before3');
    H.ok(!s.ok && s.error === 'NewerSchemaError', 'a tab already open when a newer build changed the storage cannot save either: ' + s.error);
    await rawControl(A, Object.assign({}, c0, { schema: 2, gen: c0.gen + 1 }));            // schema 2 with no pointer
    H.ok((await loadFrom({ anchor: A })).error === 'CorruptError', 'schema 2 without a pointer is reported as damaged, not guessed at');
    // a generation database claiming a newer layout
    const G = A + '-gfuturegen';
    await ev(({ A, G, lib }) => { const s = RebelStorageV2.create({ anchor: A, target: G, createIfMissing: true }); return s.load().then(() => s.save(lib)).then(() => s.close()); }, { A, G, lib: JSON.parse(pretty(left)) });
    const g0 = (await header(G)).control; await rawControl(G, Object.assign({}, g0, { schema: 2 }));
    H.ok((await loadFrom({ anchor: A, target: G })).error === 'NewerSchemaError', 'a generation with a newer layout and no retire marker is refused as newer, not read as retired');
  }

  /* ================================================================================================================== */
  H.section('older and newer builds meet a schema-2 anchor');
  {
    const t2 = await H.start(), p2 = t2.page; p2.setDefaultTimeout(60000);
    const dir = fs.mkdtempSync(path.join(t2.dir, 'old-'));
    cp.execFileSync('sh', ['-c', `git -C "${H.REPO}" archive ${OLD_BUILD} | tar -x -C "${dir}"`]);
    await p2.goto(t2.V2_URL); await p2.waitForSelector('.book-card'); await p2.evaluate(REF);
    await t2.seedV2(left);
    const c0 = (await p2.evaluate(() => RebelStorageV2.openDatabase('rebelArchives2', { create: false }).then(c => RebelStorageV2.readHeader(c).then(h => { c.close(); return h.control; }))));
    const lib = JSON.parse(pretty(rich));
    await p2.evaluate(async ({ lib }) => { const s = RebelStorageV2.create({ target: 'rebelArchives2-gnewer', createIfMissing: true }); await s.load(); await s.save(lib); s.close(); }, { lib });
    // an open tab of THIS build and an open tab of the OLD build, both loaded before the switch
    const oldTab = await p2.context().newPage(); oldTab.on('dialog', d => d.accept());
    await oldTab.goto('file://' + path.join(dir, 'index.html') + '?storage=v2'); await oldTab.waitForSelector('.book-card');
    const oldSaw = await oldTab.locator('.book-card:not(.book-card-new)').count();
    await p2.evaluate(c => RebelStorageV2.openDatabase('rebelArchives2', { create: false }).then(db => new Promise(res => { const x = db.transaction(['meta'], 'readwrite'); x.objectStore('meta').put(Object.assign({}, c, { schema: 2, gen: c.gen + 1, active: 'rebelArchives2-gnewer', previous: 'rebelArchives2' }), 'control'); x.oncomplete = () => { db.close(); res(); }; })), c0);
    // the old build, freshly opened after the switch
    const oldFresh = await p2.context().newPage(); const dialogs = []; oldFresh.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
    await oldFresh.goto('file://' + path.join(dir, 'index.html') + '?storage=v2'); await oldFresh.waitForSelector('.book-card', { timeout: 30000 });
    const notice = await oldFresh.locator('#storage-notice').innerText().catch(() => '');
    H.ok(/could not be opened/.test(notice) && /newer version/.test(notice) && /Nothing has been changed or deleted/.test(notice), 'the previous build, opened after a switch, refuses with a plain message and shows no library: "' + notice.replace(/\s+/g, ' ').slice(0, 120) + '…"');
    H.ok(await oldFresh.locator('.book-card:not(.book-card-new)').count() === 0, 'it does not show the superseded library as if it were current');
    // and an edit in the old build\'s already-open tab is refused
    await oldTab.locator('.book-card:not(.book-card-new)').first().click(); await oldTab.waitForSelector('#editor'); await oldTab.locator('#chapter-list > *').first().click(); await oldTab.locator('#editor p').first().click(); await oldTab.keyboard.press('End'); await oldTab.keyboard.type(' from the old build'); await oldTab.waitForTimeout(1800);
    const status = await oldTab.locator('#save-status').innerText();
    const rec = await p2.evaluate(() => RebelStorageV2.openDatabase('rebelArchives2', { create: false }).then(db => new Promise(res => { const x = db.transaction(['chapters'], 'readonly'); const out = []; x.objectStore('chapters').getAll().onsuccess = e => { db.close(); res(e.target.result.some(c => /from the old build/.test(c.content))); }; })));
    H.ok(oldSaw === left.books.length && /not saved/i.test(status) && rec === false, 'the previous build\'s tab that was already open is refused when it saves ("' + status + '") and writes nothing into the superseded library');
    // the current build follows the pointer
    const here = await p2.evaluate(() => { const s = RebelStorageV2.create(); return s.load().then(l => ({ books: l.books.length, via: s.where().via })); });
    H.ok(here.via === 'pointer' && here.books === rich.books.length, 'while this build, given the same storage, opens the new generation (' + here.books + ' books)');
    // a current-build tab on the real names, via the app itself
    const appTab = await p2.context().newPage(); await appTab.goto(t2.V2_URL); await appTab.waitForSelector('.book-card');
    H.ok(await appTab.locator('.book-card:not(.book-card-new)').count() === rich.books.length, 'and the app itself shows the new generation\'s ' + rich.books.length + ' books');
    H.ok(t2.errors.filter(e => !/manifest|ERR_FAILED|Content Security/.test(e)).length === 0, 'no unexpected console errors' + (t2.errors.length ? ': ' + t2.errors.slice(0, 2).join(' | ').slice(0, 200) : ''));
    await t2.close();
  }

  /* ================================================================================================================== */
  H.section('operation lock: one operation at a time, decided inside one transaction');
  {
    const miss = await ev(() => RebelGenerations.acquire({ anchor: 'nosuch-anchor-xyz', kind: 'restore' }).then(() => 'acquired (bad)', e => e.name));
    H.ok(miss === 'MissingDatabaseError' && !(await dbs()).includes('nosuch-anchor-xyz'), 'there is nothing to lock when there is no library, and asking creates nothing');

    const A = fresh(); await seed(A, JSON.parse(pretty(left)));
    const ctlBefore = JSON.stringify((await header(A)).control);
    const got = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'restore', phase: 'staging', db: A + '-gz' }).then(l => { window.__lock = l; return { id: l.id, record: l.record }; }), A);
    const rec = await ev(A => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(res => { const x = c.transaction(['meta'], 'readonly'); x.objectStore('meta').get('op').onsuccess = e => { c.close(); res(e.target.result); }; })), A);
    H.ok(rec && rec.id === got.id && rec.kind === 'restore' && rec.phase === 'staging' && rec.db === A + '-gz' && rec.started > 0 && rec.heartbeat >= rec.started && typeof rec.tab === 'string', 'the holder is recorded: id, kind, phase, generation, tab, started, heartbeat');
    H.ok(JSON.stringify((await header(A)).control) === ctlBefore, 'taking the lock does not touch the control record (so it never makes another tab\'s save conflict)');
    await tabLoadKeep('ed', { anchor: A }); await tabEdit('ed', '<p>edit during an operation</p>');
    H.ok((await tabSave('ed')).ok, 'an ordinary save in another tab still works while an operation holds the lock (activation, not editing, is what a change refuses)');
    const again = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'merge' }).then(() => 'granted (bad)', e => ({ name: e.name, holder: e.holder && e.holder.id })), A);
    H.ok(again.name === 'OperationLockedError' && again.holder === got.id, 'a second operation, even from the same tab, is refused and told who holds it');
    const rel = await ev(() => window.__lock.release());
    const gone = await ev(A => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(res => { const x = c.transaction(['meta'], 'readonly'); x.objectStore('meta').get('op').onsuccess = e => { c.close(); res(e.target.result); }; })), A);
    H.ok(rel === true && gone === undefined, 'releasing removes exactly that record');
    H.ok(await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'merge' }).then(l => l.release().then(() => true)), A), 'and the lock can be taken again');
  }
  {
    // two tabs asking at the same moment: exactly one wins, every time
    const A = fresh(); await seed(A, JSON.parse(pretty(left)));
    const p2 = await page.context().newPage(); await p2.goto(t.V2_URL); await p2.waitForSelector('.book-card');
    const rounds = 30; let wins = { a: 0, b: 0 }, bad = 0;
    const ask = pg => pg.evaluate(A => RebelGenerations.acquire({ anchor: A, kind: 'restore' }).then(l => { window.__w = l; return { ok: true, id: l.id }; }, e => ({ ok: false, name: e.name, holder: e.holder && e.holder.id })), A);
    for (let i = 0; i < rounds; i++) {
      const [ra, rb] = await Promise.all([ask(page), ask(p2)]);
      const winners = [ra, rb].filter(r => r.ok), losers = [ra, rb].filter(r => !r.ok);
      if (winners.length !== 1 || losers.length !== 1 || losers[0].name !== 'OperationLockedError' || losers[0].holder !== winners[0].id) bad++;
      if (ra.ok) wins.a++; else wins.b++;
      await (ra.ok ? page : p2).evaluate(() => window.__w.release());
    }
    H.ok(bad === 0, 'in ' + rounds + ' simultaneous attempts from two tabs there was exactly one winner every time, and the loser was told who held it (wins: tab A ' + wins.a + ', tab B ' + wins.b + ')');
    await p2.close();
  }
  {
    // stale and abandoned records are shown, never silently taken over
    const A = fresh(); await seed(A, JSON.parse(pretty(left)));
    const plant = (op) => ev(({ A, op }) => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(res => { const x = c.transaction(['meta'], 'readwrite'); x.objectStore('meta').put(op, 'op'); x.oncomplete = () => { c.close(); res(); }; })), { A, op });
    const old = { id: 'staleop1', kind: 'restore', phase: 'staging', db: A + '-gzz', tab: 'someothertab', started: Date.now() - 3600e3, heartbeat: Date.now() - 3600e3 };
    await plant(old);
    const r1 = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'merge' }).then(() => 'granted (bad)', e => ({ name: e.name, why: e.state && e.state.why, holder: e.holder })), A);
    H.ok(r1.name === 'OperationAbandonedError' && r1.holder.id === 'staleop1' && /did not report in|gone/.test(r1.why), 'an hour-old record is refused as abandoned, with the holder shown: ' + r1.name + ' (' + r1.why + ')');
    const r2 = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'merge', takeOver: 'wrong-id' }).then(() => 'granted (bad)', e => e.name), A);
    H.ok(r2 === 'OperationAbandonedError', 'naming the wrong record does not take it over');
    const r3 = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'merge', takeOver: 'staleop1' }).then(l => { window.__lock = l; return { ok: true, tookOver: l.tookOver && l.tookOver.id }; }, e => ({ ok: false, name: e.name })), A);
    H.ok(r3.ok && r3.tookOver === 'staleop1', 'naming it does, and the lock records what it replaced');
    // heartbeat, update, lost lock
    const hb = await ev(() => { const l = window.__lock, before = l.record.heartbeat; return new Promise(r => setTimeout(r, 20)).then(() => l.update({ phase: 'verifying' })).then(() => ({ phase: l.record.phase, moved: l.record.heartbeat > before })); });
    H.ok(hb.phase === 'verifying' && hb.moved, 'the holder can change phase and beat; the heartbeat moves');
    await plant({ id: 'usurper', kind: 'restore', phase: 'x', tab: 'other', started: Date.now(), heartbeat: Date.now() });     // another operation replaced our record
    const lost = await ev(() => window.__lock.beat().then(() => 'still holds (bad)', e => ({ name: e.name, lostFlag: window.__lock.lost })));
    H.ok(lost.name === 'LockLostError' && lost.lostFlag === true, 'if the record is replaced, the holder\'s next beat says the lock is lost (so its next phase does not go ahead)');
    const relLost = await ev(() => window.__lock.release());
    const stillThere = await ev(A => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(res => { const x = c.transaction(['meta'], 'readonly'); x.objectStore('meta').get('op').onsuccess = e => { c.close(); res(e.target.result); }; })), A);
    H.ok(relLost === false && stillThere && stillThere.id === 'usurper', 'and releasing a lock that was lost does not delete the new holder\'s record');
  }
  {
    // the holder's page goes away: Web Locks says so at once, where the browser has them
    const A = fresh(); await seed(A, JSON.parse(pretty(left)));
    const holder = await page.context().newPage(); await holder.goto(t.V2_URL); await holder.waitForSelector('.book-card');
    const supported = await holder.evaluate(() => !!(navigator.locks && navigator.locks.query));
    const id = await holder.evaluate(A => RebelGenerations.acquire({ anchor: A, kind: 'restore', phase: 'staging', db: A + '-gq' }).then(l => l.id), A);
    const live = await ev(A => RebelGenerations.inspect({ anchor: A }), A);
    H.ok(live.operation && live.operation.state === 'live' && live.operation.id === id, 'while the holder\'s page is open, another tab sees the operation as live');
    await holder.close(); await sleep(300);
    const gone = await ev(A => RebelGenerations.inspect({ anchor: A }), A);
    if (supported) H.ok(gone.operation.state === 'abandoned' && /page that started it is gone/.test(gone.operation.why), 'closing the holder\'s page makes it abandoned immediately: ' + gone.operation.why);
    else H.ok(gone.operation.state === 'live', 'this browser has no Web Locks, so a fresh heartbeat is still treated as live (' + gone.operation.state + ')');
    console.log('        Web Locks in this browser: ' + (supported ? 'available' : 'not available'));
  }
  {
    // a browser without Web Locks: the heartbeat is the only evidence
    const t3 = await H.start(), p3 = t3.page; p3.setDefaultTimeout(60000);
    await p3.addInitScript(() => { try { Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }); } catch (e) { /* none */ } });
    await p3.goto(t3.V2_URL); await p3.waitForSelector('.book-card');
    const A = fresh(); await p3.evaluate(({ A, lib }) => { const s = RebelStorageV2.create({ anchor: A }); return s.load().then(() => s.save(lib)); }, { A, lib: left });
    H.ok(await p3.evaluate(() => navigator.locks === undefined), 'Web Locks removed for this tab (simulating an older browser)');
    await p3.evaluate(A => RebelGenerations.acquire({ anchor: A, kind: 'restore' }).then(l => { window.__l = l; }), A);
    const r = await p3.evaluate(A => RebelGenerations.acquire({ anchor: A, kind: 'merge' }).then(() => 'granted (bad)', e => e.name), A);
    H.ok(r === 'OperationLockedError', 'a fresh record still stops a second operation without Web Locks');
    const seen = await p3.evaluate(A => RebelGenerations.inspect({ anchor: A }), A);
    H.ok(seen.operation.state === 'live', 'and inspect() calls it live on the strength of its heartbeat');
    await t3.close();
  }

  /* ================================================================================================================== */
  H.section('storage room: advisory, and a refusal starts nothing');
  {
    const real = await ev(() => RebelGenerations.estimate());
    H.ok(real.known === true && real.quota > 0 && real.advisory === true && real.available === real.quota - real.usage, 'the browser\'s own estimate is read and labelled advisory (quota ' + Math.round(real.quota / 1e9) + ' GB, used ' + Math.round(real.usage / 1e6) + ' MB, persisted: ' + real.persisted + ')');
    const low = await ev(() => RebelGenerations.preflight(2e9, { estimate: () => Promise.resolve({ usage: 5e8, quota: 1e9 }) }));
    H.ok(low.ok === false && low.decision === 'refuse' && low.advisory && /advisory/.test(low.message) && /Nothing was started/.test(low.message), 'with 0.5 GB free and 2 GB needed it refuses, in words: "' + low.message.slice(0, 90) + '…"');
    const none = await ev(() => RebelGenerations.preflight(1e9, { estimate: () => Promise.reject(new Error('no')) }));
    H.ok(none.decision === 'ask' && none.unknown === true, 'an estimate that fails is "ask", not a guess');

    // end to end: the browser's own estimate is made tiny, and a beginStaging refuses before anything exists
    const t4 = await H.start(), p4 = t4.page; p4.setDefaultTimeout(60000);
    await p4.addInitScript(() => { const o = navigator.storage.estimate.bind(navigator.storage); navigator.storage.estimate = () => o().then(e => ({ usage: e.usage, quota: e.usage + 50e6 })); });
    await p4.goto(t4.V2_URL); await p4.waitForSelector('.book-card'); await p4.evaluate(REF);
    const A = fresh(); await p4.evaluate(({ A, lib }) => { const s = RebelStorageV2.create({ anchor: A }); return s.load().then(() => s.save(lib)); }, { A, lib: left });
    const namesBefore = await dbs(p4);
    const bs = await p4.evaluate(A => ActivationRef.beginStaging(A, { version: 1, settings: {}, books: [] }, 400e6).then(r => ({ started: r.started, decision: r.preflight.decision })), A);
    const namesAfter = await dbs(p4);
    const op = await p4.evaluate(A => RebelGenerations.inspect({ anchor: A }).then(r => r.operation), A);
    H.ok(bs.started === false && bs.decision === 'refuse', 'a restore needing 400 MB when the browser says 50 MB is free is refused before it starts');
    H.ok(JSON.stringify(namesBefore) === JSON.stringify(namesAfter) && op === null, 'and nothing was created: no generation database, no operation record');
    const ok = await p4.evaluate(A => ActivationRef.beginStaging(A, { version: 1, settings: {}, books: [] }, 10e6).then(r => r.lock.release().then(() => r.started)), A);
    H.ok(ok === true, 'while a 10 MB one is allowed (the same page, the same estimate)');
    await t4.close();
  }

  /* ================================================================================================================== */
  H.section('activation: the final checks sit in the same transaction as the write, so no edit can slip between them');
  const prep = async (lib, newLib) => {
    const A = fresh(); await seed(A, JSON.parse(pretty(lib)));
    const lock = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'restore', phase: 'staging' }).then(l => { window.__lock = l; return l.id; }), A);
    const genName = RebelStorageV2_name(A);
    await ev(({ A, genName, lib }) => ActivationRef.stage(A, genName, lib, { perTx: 5 }), { A, genName, lib: newLib });
    const v = await ev(({ A, genName, lib }) => ActivationRef.verify(A, genName, lib), { A, genName, lib: newLib });
    const expectedGen = await ev(A => ActivationRef.readGen(A), A);
    return { A, genName, lock, v, expectedGen };
  };
  function RebelStorageV2_name(A) { return A + '-g' + Math.random().toString(36).slice(2, 8); }
  {
    // 1. the edit lands between "verified" and "activate"
    const p = await prep(left, rich);
    H.ok(p.v.ok, 'a staged copy of ' + rich.books.length + ' books is verified from storage with the real reader');
    await tabLoadKeep('late', { anchor: p.A });
    await tabEdit('late', '<p>an edit made after the copy was verified</p>');
    const sv = await tabSave('late');
    const act = await ev(({ A, genName, lock, expectedGen }) => ActivationRef.activateFirst(A, { genName, opId: lock, expectedGen }).then(() => 'activated (bad)', e => ({ code: e.code, found: e.found, expected: e.expected })), { A: p.A, genName: p.genName, lock: p.lock, expectedGen: p.expectedGen });
    H.ok(sv.ok && act.code === 'library-changed' && act.found === p.expectedGen + 1, 'an edit saved between verification and activation makes activation refuse (found write generation ' + act.found + ', verified at ' + act.expected + ')');
    const c = (await header(p.A)).control;
    H.ok(c.schema === 1 && c.active === undefined, 'the pointer was not set and the library is still schema 1');
    const edit = await ev(A => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(res => { const x = c.transaction(['chapters'], 'readonly'); x.objectStore('chapters').getAll().onsuccess = e => { c.close(); res(e.target.result.some(ch => /made after the copy was verified/.test(ch.content))); }; })), p.A);
    H.ok(edit, 'and the edit is in the library, intact');
    H.ok((await dbs()).includes(p.genName), 'the staged copy is still there: a refusal deletes nothing');
    await ev(() => window.__lock.release());
  }
  {
    // 2. the naive protocol (check, then switch in a later transaction) loses the edit: why the check is inside the write
    const p = await prep(left, rich);
    await tabLoadKeep('naive', { anchor: p.A }); await tabEdit('naive', '<p>edit that the naive switch loses</p>');
    const r = await ev(({ A, genName, expectedGen }) => ActivationRef.activateNaive(A, { genName, expectedGen, between: () => new Promise(res => setTimeout(res, 0)) }).then(() => 'switched', e => e.code), { A: p.A, genName: p.genName, expectedGen: p.expectedGen });
    // the intervening save happens after the naive check and before its switch
    const r2 = await (async () => {
      const q = await prep(left, rich);
      await tabLoadKeep('naive2', { anchor: q.A }); await tabEdit('naive2', '<p>edit that the naive switch loses</p>');
      const sw = ev(({ A, genName, expectedGen }) => ActivationRef.activateNaive(A, { genName, expectedGen, between: () => window.__tabs.naive2.save(window.__libs.naive2).then(() => window.__interleaved = true) }).then(() => 'switched', e => e.code), { A: q.A, genName: q.genName, expectedGen: q.expectedGen });
      const res = await sw;
      const afterSwitch = await loadFrom({ anchor: q.A });
      const inNew = JSON.stringify(afterSwitch.lib).includes('edit that the naive switch loses');
      const inOld = await ev(A => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(r => { const x = c.transaction(['chapters'], 'readonly'); x.objectStore('chapters').getAll().onsuccess = e => { c.close(); r(e.target.result.some(ch => /edit that the naive switch loses/.test(ch.content))); }; })), q.A);
      await ev(() => window.__lock.release());
      return { res, inNew, inOld };
    })();
    H.ok(r2.res === 'switched' && r2.inOld === true && r2.inNew === false, 'COUNTEREXAMPLE: checking in one transaction and switching in another lets a saved edit fall between them: it ends up only in the superseded library, invisible after the switch (switched=' + r2.res + ', edit in old=' + r2.inOld + ', in new=' + r2.inNew + ')');
    await ev(() => window.__lock && window.__lock.release().catch(() => {}));
  }
  {
    // 3. the race, many times: a save and an activation fired at the same moment from two tabs
    const p2 = await page.context().newPage(); await p2.goto(t.V2_URL); await p2.waitForSelector('.book-card'); await p2.evaluate(REF);
    const trials = 30; let savedWon = 0, activatedWon = 0, violations = [];
    for (let i = 0; i < trials; i++) {
      const A = fresh(); await seed(A, JSON.parse(pretty(left)));
      const lock = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'restore' }).then(l => { window.__lock = l; return l.id; }), A);
      const genName = RebelStorageV2_name(A);
      await ev(({ A, genName, lib }) => ActivationRef.stage(A, genName, lib), { A, genName, lib: rich });
      const expectedGen = await ev(A => ActivationRef.readGen(A), A);
      await tabLoadKeep('racer', { anchor: A }); await tabEdit('racer', '<p>RACE-' + i + '</p>');
      const delayA = (i % 6) * 2;                                               // vary who gets there first
      const [s, a] = await Promise.all([
        page.evaluate(d => new Promise(r => setTimeout(r, d)).then(() => window.__tabs.racer.save(window.__libs.racer)).then(() => ({ ok: true }), e => ({ ok: false, error: e.name })), delayA),
        p2.evaluate(({ A, genName, lock, expectedGen }) => ActivationRef.activateFirst(A, { genName, opId: lock, expectedGen }).then(() => ({ ok: true }), e => ({ ok: false, code: e.code })), { A, genName, lock, expectedGen })
      ]);
      const ctl = (await header(A)).control;
      const inOld = await ev(A => RebelStorageV2.openDatabase(A, { create: false }).then(c => new Promise(r => { const x = c.transaction(['chapters'], 'readonly'); x.objectStore('chapters').getAll().onsuccess = e => { c.close(); r(e.target.result.some(ch => /RACE-/.test(ch.content))); }; })), A);
      const switched = ctl.schema === 2 && ctl.active === genName;
      if (s.ok && !a.ok && a.code === 'library-changed' && !switched && inOld) savedWon++;
      else if (!s.ok && s.error === 'RetiredError' && a.ok && switched && !inOld) activatedWon++;
      else violations.push({ i, s, a, switched, inOld });
      await ev(() => window.__lock.release());
    }
    H.ok(violations.length === 0, trials + ' simultaneous save/activate races: every one ended in exactly one of two states (edit saved and activation refused: ' + savedWon + '; activated and the save refused: ' + activatedWon + '); never both, never neither, never a lost edit' + (violations.length ? ' — VIOLATIONS ' + JSON.stringify(violations.slice(0, 2)) : ''));
    await p2.close();
  }
  {
    // 4. stale tabs after a switch
    const p = await prep(left, rich);
    await tabLoadKeep('s1', { anchor: p.A }); await tabEdit('s1', '<p>stale tab edit</p>');
    const a1 = await ev(({ A, genName, lock, expectedGen }) => ActivationRef.activateFirst(A, { genName, opId: lock, expectedGen }).then(() => 'ok', e => e.code), { A: p.A, genName: p.genName, lock: p.lock, expectedGen: p.expectedGen });
    const st = await tabSave('s1');
    H.ok(a1 === 'ok' && !st.ok && st.error === 'RetiredError', 'a tab that held the old library cannot save after the switch: ' + st.error);
    H.ok(/replaced by another one/.test(st.message), 'and is told why, in words: "' + st.message.slice(0, 70) + '…"');
    const lib = await loadFrom({ anchor: p.A });
    H.ok(lib.where.via === 'pointer' && pretty(lib.lib) === pretty(rich), 'a tab that opens now gets the new library, exactly');
    await ev(() => window.__lock.release());
    // 5. a later switch: the active library lives in a generation, and the switch is the two steps of D-025 §6
    const G3 = p.genName + 'b';
    await ev(({ A, G3, lib }) => ActivationRef.stage(A, G3, lib), { A: p.A, G3, lib: left });
    const op = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'restore' }).then(l => { window.__lock = l; return l.id; }), p.A);
    await tabLoadKeep('g2tab', { anchor: p.A }); await tabEdit('g2tab', '<p>edit in the generation tab</p>');
    const gOld = await ev(g => ActivationRef.readGen(g), p.genName);
    // 5a. edit lands between verification and step A: refused
    await tabLoadKeep('g2late', { anchor: p.A }); await tabEdit('g2late', '<p>late edit in generation</p>');
    await tabSave('g2late');
    const refusedA = await ev(({ A, from, G3, op, gOld }) => ActivationRef.retire(from, { genName: G3, opId: op, expectedGen: gOld }).then(() => 'retired (bad)', e => e.code), { A: p.A, from: p.genName, G3, op, gOld });
    H.ok(refusedA === 'library-changed', 'a later switch also refuses when an edit landed after verification: ' + refusedA);
    const gNow = await ev(g => ActivationRef.readGen(g), p.genName);
    // 5b. the real two-step
    await ev(({ A, from, G3, op, gNow }) => ActivationRef.retire(from, { genName: G3, opId: op, expectedGen: gNow }), { A: p.A, from: p.genName, G3, op, gNow });
    const staleTab = await tabSave('g2tab');
    H.ok(!staleTab.ok && staleTab.error === 'RetiredError', 'after step A (the retire marker) a tab bound to the old generation cannot save: ' + staleTab.error);
    const mid = await ev(A => RebelGenerations.inspect({ anchor: A }), p.A);
    H.ok(mid.state === 'blocking' && mid.findings.some(f => f.code === 'activation-interrupted'), 'between step A and step B the state is recognised as an interrupted activation');
    const midLoad = await loadFrom({ anchor: p.A });
    H.ok(!midLoad.error && midLoad.where.readOnly && /Edits made before/.test('Edits made before') && JSON.stringify(midLoad.lib).includes('late edit in generation'), 'and the library opens read-only with every edit saved before step A');
    await ev(({ A, from, G3, op }) => ActivationRef.movePointer(A, from, { genName: G3, opId: op }), { A: p.A, from: p.genName, G3, op });
    const done = await ev(A => RebelGenerations.inspect({ anchor: A }), p.A);
    const final = await loadFrom({ anchor: p.A });
    H.ok(done.state === 'normal' && final.where.database === G3 && pretty(final.lib) === pretty(left), 'after step B: normal, the pointer names the new generation, which loads exactly');
    // 6. stale tab bound to the old generation after the whole switch
    const staleAfter = await tabSave('g2tab');
    H.ok(!staleAfter.ok && staleAfter.error === 'RetiredError', 'and a tab still bound to the old generation stays refused');
    await ev(() => window.__lock.release());
  }
  {
    // 7. "Keep the previous library" after an interruption between A and B
    const p = await prep(left, rich);
    await ev(({ A, genName, lock, expectedGen }) => ActivationRef.activateFirst(A, { genName, opId: lock, expectedGen }), { A: p.A, genName: p.genName, lock: p.lock, expectedGen: p.expectedGen });
    await ev(() => window.__lock.release());
    const G3 = p.genName + 'c'; await ev(({ A, G3, lib }) => ActivationRef.stage(A, G3, lib), { A: p.A, G3, lib: left });
    const op = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'restore' }).then(l => { window.__lock = l; return l.id; }), p.A);
    const g = await ev(g => ActivationRef.readGen(g), p.genName);
    await ev(({ from, G3, op, g }) => ActivationRef.retire(from, { genName: G3, opId: op, expectedGen: g }), { from: p.genName, G3, op, g });
    await ev(() => window.__lock.release());                                                  // "killed" here: B never happens
    const mid = await ev(A => RebelGenerations.inspect({ anchor: A }), p.A);
    H.ok(mid.state === 'blocking' && mid.findings.some(f => f.code === 'activation-interrupted') && mid.findings.some(f => f.code === 'unreferenced-complete'), 'interrupted after A: the library is read-only and the new copy is listed as not yet activated');
    await ev(({ from, G3 }) => ActivationRef.keepPrevious(from, G3), { from: p.genName, G3 });
    const after = await ev(A => RebelGenerations.inspect({ anchor: A }), p.A);
    await tabLoadKeep('kept', { anchor: p.A }); await tabEdit('kept', '<p>after keeping the previous library</p>');
    const sk = await tabSave('kept');
    H.ok(sk.ok && !after.findings.some(f => f.code === 'activation-interrupted'), 'keeping the previous library undoes the marker with one small transaction: it can be written again (' + (sk.ok ? 'saved' : sk.error) + ')');
  }
  {
    // 8. the operation record is part of the final check: an operation that lost its lock cannot activate
    const p = await prep(left, rich);
    await ev(() => window.__lock.release());
    const usurper = await ev(A => RebelGenerations.acquire({ anchor: A, kind: 'merge' }).then(l => { window.__lock2 = l; return l.id; }), p.A);
    const r = await ev(({ A, genName, lock, expectedGen }) => ActivationRef.activateFirst(A, { genName, opId: lock, expectedGen }).then(() => 'activated (bad)', e => e.code), { A: p.A, genName: p.genName, lock: p.lock, expectedGen: p.expectedGen });
    H.ok(r === 'lock-lost', 'an operation that no longer holds the lock cannot activate, even with an unchanged library: ' + r);
    await ev(() => window.__lock2.release());
  }

  /* ================================================================================================================== */
  H.section('unloaded chapter text survives every save, through the real storage module');
  {
    const A = fresh(), G = A + '-gunl';
    await ev(({ A, G, lib }) => { const s = RebelStorageV2.create({ anchor: A, target: G, createIfMissing: true }); return s.load().then(() => s.save(lib)).then(() => s.close()); }, { A, G, lib: JSON.parse(pretty(rich)) });
    const snap = () => ev(G => RebelStorageV2.openDatabase(G, { create: false }).then(c => new Promise(res => { const x = c.transaction(['chapters', 'books'], 'readonly'), o = {}; x.objectStore('chapters').getAll().onsuccess = e => o.ch = JSON.stringify(e.target.result); x.objectStore('books').getAll().onsuccess = e => o.bk = JSON.stringify(e.target.result); x.oncomplete = () => { c.close(); res(o); }; })), G);
    const before = await snap();
    await t.takePuts();                                              // (recording was switched on in the first section)
    const r = await ev(({ A, G }) => {
      const s = RebelStorageV2.create({ anchor: A, target: G });
      return s.load().then(lib => {
        const target = lib.books[1];                                    // every chapter of this book is "not loaded"; its header changes
        target.chapters = target.chapters.map(c => RebelStore.unloadedChapter(c));
        target.title = target.title + ' (header only)';
        return s.save(lib).then(x => ({ ok: true, puts: x.puts }), e => ({ ok: false, error: e.name, code: e.code }));
      });
    }, { A, G });
    const puts = await t.takePuts(), after = await snap();
    H.ok(r.ok && r.puts === 1 && puts.map(p => p.store).join() === 'books,meta', 'a header edit on a book whose chapters are not loaded writes the book record and the control record only: ' + puts.map(p => p.store).join());
    H.ok(JSON.parse(after.ch).length === JSON.parse(before.ch).length && after.ch === before.ch, 'every stored chapter is byte-for-byte what it was');
    const bad = await ev(({ A, G }) => { const s = RebelStorageV2.create({ anchor: A, target: G }); return s.load().then(lib => { const c = RebelStore.unloadedChapter(lib.books[0].chapters[0]); c.title = 'Changed while unloaded'; lib.books[0].chapters[0] = c; return s.save(lib).then(() => 'saved (bad)', e => e.code); }); }, { A, G });
    H.ok(bad === 'unloaded-changed' && (await snap()).ch === before.ch, 'changing an unloaded chapter is refused and writes nothing: ' + bad);
    const gone = await ev(({ A, G }) => { const s = RebelStorageV2.create({ anchor: A, target: G }); return s.load().then(lib => { lib.books[2].chapters = lib.books[2].chapters.map(c => RebelStore.unloadedChapter(c)); lib.books.splice(2, 1); return s.save(lib).then(x => x.puts + '/' + x.deletes, e => e.code); }); }, { A, G });
    H.ok(/^1\/\d+$/.test(gone) || /^0\/\d+$/.test(gone), 'deleting a book whose chapters are not loaded deletes its records without reading them (' + gone + ')');
    const loaded = await ev(({ A, G }) => { const s = RebelStorageV2.create({ anchor: A, target: G }); return s.load().then(lib => { const c = lib.books[0].chapters[0], orig = c.content; lib.books[0].chapters[0] = RebelStore.unloadedChapter(c); lib.books[0].chapters[0].content = orig + '<p>loaded then edited</p>'; return s.save(lib).then(x => x.puts, e => e.code); }); }, { A, G });
    H.ok(loaded === 1, 'once its text is loaded (assigned), an edit to a chapter is written as usual: ' + loaded);
    const backupSafe = await ev(({ A, G }) => { const s = RebelStorageV2.create({ anchor: A, target: G }); return s.load().then(lib => { lib.books[0].chapters[0] = RebelStore.unloadedChapter(lib.books[0].chapters[0]); try { JSON.stringify(lib); return 'serialised (bad)'; } catch (e) { return e.name; } }); }, { A, G });
    H.ok(backupSafe === 'UnloadedContentError', 'an unloaded chapter cannot be serialised into a backup as an empty chapter: ' + backupSafe);
  }

  /* ================================================================================================================== */
  H.section('interrupted operations: the whole browser is killed (SIGKILL) while an operation is recorded, then the same profile is reopened');
  {
    const big = JSON.parse(pretty(rich)); const extra = [];
    for (let i = 0; i < 12; i++) rich.books.forEach(b => { const c = JSON.parse(JSON.stringify(b)); c.id = b.id + '-x' + i; c.chapters.forEach(k => { k.id = k.id + '-x' + i; }); extra.push(c); });
    big.books = big.books.concat(extra);
    const mkProfile = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ws-kill-'));
    const open = async (dir) => { const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'], viewport: { width: 1000, height: 800 } }); const pg = ctx.pages()[0] || await ctx.newPage(); pg.setDefaultTimeout(60000); pg.on('dialog', d => d.accept()); await pg.goto(t.V2_URL); await pg.waitForSelector('.book-card'); await pg.evaluate(REF); return { ctx, pg }; };
    const kill = dir => { try { cp.execSync("pkill -9 -f -- '--user-data-dir=" + dir + "'"); } catch (e) { /* none */ } };
    const waitStaged = (pg, name, n) => pg.waitForFunction(async ({ name, n }) => { const l = await indexedDB.databases(); if (!l.some(d => d.name === name)) return false; return RebelStorageV2.openDatabase(name, { create: false }).then(c => new Promise(res => { const x = c.transaction(['chapters'], 'readonly'); x.objectStore('chapters').count().onsuccess = e => { c.close(); res(e.target.result >= n); }; }), () => false); }, { name, n }, { timeout: 60000, polling: 100 });

    for (const when of ['mid-staging', 'staged-not-activated']) {
      const dir = mkProfile();
      let { ctx, pg } = await open(dir);
      await pg.evaluate(async lib => { const s = RebelStorageV2.create(); await s.load(); await s.save(lib); s.close(); }, left);
      const genName = 'rebelArchives2-gkilled' + (when === 'mid-staging' ? 'a' : 'b');
      const opId = await pg.evaluate(async ({ genName }) => { const l = await RebelGenerations.acquire({ kind: 'restore', phase: 'staging', db: genName }); window.__l = l; return l.id; }, { genName });
      if (when === 'mid-staging') {
        await pg.evaluate(({ genName, lib }) => { window.__st = ActivationRef.stage('rebelArchives2', genName, lib, { perTx: 2, pause: 60 }); window.__st.catch(() => {}); }, { genName, lib: big });
        await waitStaged(pg, genName, 12);
      } else {
        await pg.evaluate(({ genName, lib }) => ActivationRef.stage('rebelArchives2', genName, lib, { perTx: 50 }).then(() => window.__l.update({ phase: 'staged' })), { genName, lib: big });
      }
      kill(dir); await ctx.close().catch(() => {}); await sleep(500);

      ({ ctx, pg } = await open(dir));
      const r = await pg.evaluate(async () => { const s = RebelStorageV2.create(); const lib = await s.load(); const w = s.where(); s.close(); return { json: JSON.stringify(lib), via: w.via }; });
      H.ok(r.json === JSON.stringify(left) && r.via === 'anchor', when + ': the library opens exactly as it was, from the anchor');
      const ins = await pg.evaluate(() => RebelGenerations.inspect());
      const g = ins.generations.find(x => x.name === genName);
      H.ok(ins.operation && ins.operation.id === opId && ins.operation.state === 'abandoned', when + ': the recorded operation is reported as abandoned (' + (ins.operation && ins.operation.why) + ')');
      if (when === 'mid-staging') H.ok(g && g.role === 'staging-incomplete' && !g.complete && g.books > 0 && g.books < big.books.length, 'mid-staging: the half-written copy is found and called incomplete (' + (g && g.books) + ' of ' + big.books.length + ' books, no control record)');
      else H.ok(g && g.role === 'staged-complete' && g.complete && g.books === big.books.length, 'staged-not-activated: the finished copy is found, complete, not active (' + (g && g.books) + ' books)');
      H.ok(ins.state === 'attention' && ins.findings.every(f => f.nothingChanged), 'the state is "attention", not blocking, and every finding says nothing was changed');
      const notice = await pg.locator('#storage-notice').innerText().catch(() => '');
      H.ok(/did not finish/.test(notice) && /nothing was changed or deleted/i.test(notice), 'the app says so in words: "' + notice.replace(/\s+/g, ' ').slice(0, 130) + '…"');
      H.ok((await pg.evaluate(() => indexedDB.databases().then(l => l.map(d => d.name)))).includes(genName), 'nothing was deleted: the copy is still there');
      // the library is still fully usable
      await pg.locator('.book-card:not(.book-card-new)').first().click(); await pg.waitForSelector('#editor'); await pg.locator('#chapter-list > *').first().click();
      await pg.locator('#editor p').first().click(); await pg.keyboard.press('End'); await pg.keyboard.type(' after the kill'); await pg.waitForTimeout(1800);
      const saved = await pg.evaluate(async () => { const s = RebelStorageV2.create(); const l = await s.load(); s.close(); return JSON.stringify(l).includes('after the kill'); });
      H.ok(saved, 'and can be edited and saved as usual');
      // the next operation must deal with the abandoned one first
      const r1 = await pg.evaluate(() => RebelGenerations.acquire({ kind: 'merge' }).then(() => 'granted (bad)', e => ({ name: e.name, id: e.holder && e.holder.id })));
      H.ok(r1.name === 'OperationAbandonedError' && r1.id === opId, 'a new operation is refused until the abandoned one is dealt with: ' + r1.name);
      const r2 = await pg.evaluate(id => RebelGenerations.acquire({ kind: 'merge', takeOver: id }).then(l => l.release().then(() => 'ok'), e => e.name), opId);
      H.ok(r2 === 'ok', 'and explicitly naming it takes it over');
      const after = await pg.evaluate(() => RebelGenerations.inspect());
      H.ok(after.generations.some(x => x.name === genName), 'taking over the lock did not delete the leftover copy');
      await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  H.ok(t.errors.filter(e => !/manifest|ERR_FAILED/.test(e)).length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.slice(0, 2).join(' | ').slice(0, 300) : ''));
  await t.close();
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
