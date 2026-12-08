/* D-025 P2: crash recovery for the staged Restore. The whole browser process is killed (SIGKILL) at each boundary of the
   operation, the same on-disk profile is reopened, and what the person is shown and can do is checked. Every library is
   synthetic. Headless Chromium on Linux: this says nothing about Brave/Windows, an iPad, or a real power cut (a kill leaves the
   disk as the operating system had it; a power cut can lose the last, uncommitted write on top of that).
   Run:  NODE_PATH=$(npm root -g) node tests/browser/staged-crash.browser.js     (ONLY=boundary,old to run some; RANDOM_POINTS=10) */
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright');
const H = require('./helpers.js');
const { writeBackup } = require('../fixtures/staged-fixtures.js');
const { left } = require('../fixtures/merge-libraries.js');

const PAGE = fs.readFileSync(path.join(__dirname, '..', 'lib', 'staged-page.js'), 'utf8');
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const want = k => !ONLY || ONLY.includes(k);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const APP = H.APP_URL + '?storage=v2&staged=1';
const BUILDS = { previous: 'bf6eaf8', p1: '849569f' };    // before P1 (storage format 1 only); the P1 reader, validated on a real device

const small = (n, tag) => ({ version: 1, settings: { theme: 'dark' }, books: Array.from({ length: n }, (_, i) => ({ id: tag + i, title: 'Crash ' + tag + i, author: 'A', spine: '#123456', createdAt: 1, updatedAt: 2, goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 3, chapters: [{ id: tag + i + 'c0', title: 'One', content: '<p>alpha ' + i + '</p>' }, { id: tag + i + 'c1', title: 'Two', content: '<p>beta ' + i + '</p>' }] })) });

const open = async (dir, url) => {
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'], viewport: { width: 1000, height: 800 }, acceptDownloads: true });
  const pg = ctx.pages()[0] || await ctx.newPage(); pg.setDefaultTimeout(60000); pg.on('dialog', d => d.accept());
  const errors = []; pg.on('pageerror', e => errors.push(String(e)));
  await pg.goto(url || APP); await pg.waitForSelector('.book-card'); await pg.evaluate(PAGE);
  return { ctx, pg, errors };
};
const kill = dir => { try { cp.execSync("pkill -9 -f -- '--user-data-dir=" + dir + "'"); } catch (e) { /* none left */ } };
const profile = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ws-crash-'));
const unlock = d => ['SingletonLock', 'SingletonCookie', 'SingletonSocket'].forEach(n => fs.rmSync(path.join(d, n), { force: true }));   // a killed browser leaves its lock behind
const clone = dir => { const d = profile(); fs.rmSync(d, { recursive: true, force: true }); fs.cpSync(dir, d, { recursive: true, verbatimSymlinks: true }); unlock(d); return d; };
const loadJson = pg => pg.evaluate(() => T.loadActive().then(r => r.json));

/* Everything a scenario needs in the page: a way to run the whole staged flow, halting for ever at one hook. */
const SETUP = `
  window.__runStaged = function (lib, haltAt, mode) {
    RebelStaged.testHook.budget = 600;
    RebelStaged.testHook.fn = function (name, info) { var key = name + (info && info.n !== undefined ? ':' + info.n : ''); window.__seen = (window.__seen || []); window.__seen.push(key); if (key === haltAt) { window.__held = key; return new Promise(function () {}); } };
    window.__flow = (async function () {
      var p = await E.prepare(lib), r = await RebelStaged.begin({ plan: p.plan, label: 't' });
      if (!r.started) return;
      window.__job = r.job;
      await r.job.stage(p.files, { sanitize: E.sanitize, uid: E.uid, label: 't' });
      var v = await r.job.verify();
      if (mode === 'discard') { await r.job.discard(); return; }
      if (v.ok) await r.job.activate();
      window.__done = true;
    })().catch(function (e) { window.__err = e.name + ': ' + e.message; });
  };`;

/* where each boundary leaves things, and what the person is offered (recoveryActions codes) */
const EXPECT = (b) => {
  if (/^(begin|preflight-ok)$/.test(b)) return { op: false, gens: 0, code: null };
  if (b === 'locked') return { op: true, gens: 0, code: 'staging-gone' };
  if (/^(created|stage-start|before-batch|after-batch|book-staged|before-final)/.test(b)) return { op: true, gens: 1, code: 'staging-incomplete' };
  if (/^(staged|verify-start|verify-book|activate-start|activate-checked|switch-prepared|discard-start)/.test(b)) return { op: true, gens: 1, code: 'staged-copy' };
  if (b === 'discard-deleted') return { op: true, gens: 0, code: 'staging-gone' };
  if (b === 'switch-fenced') return { op: true, gens: 2, code: 'interrupted-activation' };
  return null;
};

(async () => {
  const t = await H.start(); const dirs = [];
  const mk = () => { const d = profile(); dirs.push(d); return d; };
  const srcDir = path.join(t.dir, 'src');

  const boundaries = ['begin', 'preflight-ok', 'locked', 'created', 'stage-start', 'before-batch:1', 'after-batch:1', 'book-staged:3', 'before-batch:4', 'after-batch:5', 'before-final', 'staged', 'verify-start', 'verify-book:5', 'activate-start', 'activate-checked', 'switch-prepared'];
  const afterOps = ['discard-start', 'discard-deleted'];

  async function scenario(boundary, mode, later) {
    const dir = mk(); let { ctx, pg } = await open(dir);
    const lib = small(12, 's'), orig = later ? small(3, 'o') : left;
    await pg.evaluate(async lib => { const s = RebelStorageV2.create(); await s.load(); await s.save(lib); s.close(); }, orig);
    let firstJson = null, firstGen = null;
    if (later) {
      // a first real restore, so the crashed one is a LATER switch (the pointer already names a generation)
      const r = await pg.evaluate(async l => { const r = await E.stage(l, { key: 'first' }); await E.job('first').activate(); return r.genName; }, small(4, 'p'));
      firstGen = r; firstJson = await loadJson(pg);
    }
    const origJson = later ? firstJson : await loadJson(pg);
    const anchorDigest = await pg.evaluate(() => T.digest('rebelArchives2'));
    await pg.evaluate(SETUP);
    await pg.evaluate(([l, b, m]) => window.__runStaged(l, b, m), [lib, boundary, mode || 'activate']);
    await pg.waitForFunction(() => window.__held, null, { timeout: 120000 });
    kill(dir); await ctx.close().catch(() => {}); await sleep(400); unlock(dir);
    return { dir, origJson, anchorDigest, lib, firstGen };
  }

  async function reopen(dir) { return open(dir); }
  const actionsOf = pg => pg.evaluate(() => RebelGenerations.inspect().then(ins => ({ ins: { state: ins.state, op: ins.operation && { id: ins.operation.id, state: ins.operation.state, kind: ins.operation.kind, phase: ins.operation.phase }, gens: ins.generations.map(g => ({ name: g.name, role: g.role, complete: g.complete, books: g.books })) }, codes: RebelStaged.recoveryActions(ins).map(a => a.code) })));

  /* ----------------------------------------------------------------------------------------------------------------- */
  if (want('boundary')) {
    const all = boundaries.map(b => [b, 'activate', false]).concat(afterOps.map(b => [b, 'discard', false])).concat([['switch-fenced', 'activate', true]]);
    for (const [b, mode, later] of all) {
      H.section('kill at "' + b + '"' + (later ? ' (a later switch)' : ''));
      const exp = EXPECT(b);
      const run = await scenario(b, mode, later);
      const dirB = clone(run.dir);                                   // the same killed state, for the second recovery path

      // ---- reopen: the library is whole, and the state is told as it is
      let { ctx, pg, errors } = await reopen(run.dir);
      const json = await loadJson(pg);
      H.ok(json === run.origJson, b + ': the library in use opens exactly as it was');
      const a = await actionsOf(pg);
      const gensOther = a.ins.gens.filter(g => !/^(active|previous|retained|anchor)/.test(g.role));
      if (exp.code === null) H.ok(a.codes.length === 0 && !a.ins.op, b + ': nothing was recorded, nothing to recover');
      else {
        H.ok(a.codes.indexOf(exp.code) >= 0, b + ': the person is offered "' + exp.code + '" (got ' + JSON.stringify(a.codes) + ')');
        H.ok(!a.ins.op || a.ins.op.state === 'abandoned', b + ': the record is called abandoned, not live (' + (a.ins.op && a.ins.op.state) + ')');
      }
      // usable meanwhile: the library can be edited (except where the interrupted switch fenced it, which says so)
      const note = await pg.locator('#storage-notice').innerText().catch(() => '');
      if (exp.code) H.ok(/did not finish|interrupted|switch/i.test(note) || b === 'locked' || b === 'discard-deleted', b + ': the app says something is unfinished: "' + note.replace(/\s+/g, ' ').slice(0, 90) + '"');
      H.ok(errors.length === 0, b + ': no script errors on reopening' + (errors.length ? ' — ' + errors[0] : ''));

      // ---- recovery 1: the cleanup path
      const opId = a.ins.op && a.ins.op.id;
      if (exp.code === 'staging-gone') {
        await pg.evaluate(id => RebelStaged.clearOperation('rebelArchives2', id), opId);
        H.ok((await actionsOf(pg)).codes.length === 0, b + ': "clear" removes the dangling record');
      } else if (exp.code === 'staging-incomplete' || exp.code === 'staged-copy') {
        const r = await pg.evaluate(async id => { const j = await RebelStaged.resume({ anchor: 'rebelArchives2', opId: id }); await j.discard(); return { ok: true }; }, opId);
        const after = await actionsOf(pg);
        H.ok(after.ins.gens.filter(g => /staging|staged/.test(g.role)).length === 0 && !after.ins.op, b + ': discarding removes only the copy and the record');
        H.ok(await loadJson(pg) === run.origJson, b + ': and the library in use is untouched by it');
        if (!run.firstGen) H.ok(await pg.evaluate(() => T.digest('rebelArchives2')) === run.anchorDigest, b + ': the anchor database is byte-for-byte as before the operation');
      } else if (exp.code === 'interrupted-activation') {
        const r = await pg.evaluate(async id => { await RebelStaged.keepAfterInterruption('rebelArchives2'); return 1; }, opId);
        H.ok(await loadJson(pg) === run.origJson, b + ': "keep the previous library" restores the library in use');
        await pg.evaluate(async () => { const s = RebelStorageV2.create(); const l = await s.load(); l.books[0].chapters[0].content += '<p>EDIT-AFTER-KEEP</p>'; await s.save(l); s.close(); });
        H.ok((await loadJson(pg)).includes('EDIT-AFTER-KEEP'), b + ': and it can be edited and saved again');
      }
      await ctx.close(); await sleep(300);

      // ---- recovery 2: carry on to the end (review, verify, activate / finish)
      ({ ctx, pg } = await reopen(dirB));
      const a2 = await actionsOf(pg);
      if (exp.code === 'staged-copy') {
        const out = await pg.evaluate(async id => { const j = await RebelStaged.resume({ anchor: 'rebelArchives2', opId: id }); const v = await j.verify(); if (!v.ok) return { ok: false, p: v.problems }; await j.activate(); return { ok: true, mode: v.mode }; }, a2.ins.op.id);
        H.ok(out.ok, b + ': the staged copy is found, verified again from storage (' + out.mode + '), and activated');
        const ids = await pg.evaluate(() => T.loadActive().then(r => JSON.parse(r.json).books.map(x => x.id)));
        H.ok(ids.length === 12 && ids[0] === 's0', b + ': the library in use is now the staged copy, 12 books in order');
        const ctl = await pg.evaluate(() => T.meta('rebelArchives2', 'control'));
        H.ok(ctl.retained && ctl.retained.length >= 1 && !await pg.evaluate(() => RebelStaged.readOp('rebelArchives2')), b + ': the earlier library is kept and the record is gone');
      } else if (exp.code === 'interrupted-activation') {
        await pg.evaluate(async id => { await RebelStaged.finishInterrupted('rebelArchives2', { takeOver: id }); }, a2.ins.op.id);
        const ids = await pg.evaluate(() => T.loadActive().then(r => JSON.parse(r.json).books.map(x => x.id)));
        H.ok(ids.length === 12 && ids[0] === 's0', b + ': "finish the switch" completes it: the staged copy is in use, 12 books');
        H.ok(!(await pg.evaluate(() => RebelStaged.readOp('rebelArchives2'))), b + ': and the record is gone');
      } else if (exp.code === 'staging-incomplete') {
        const op = await pg.evaluate(async id => { const j = await RebelStaged.resume({ anchor: 'rebelArchives2', opId: id }); const ph = j.phase; await j.keep(); return ph; }, a2.ins.op.id);
        H.ok(op === 'staging-incomplete', b + ': an unfinished copy resumes as unfinished (never as complete): ' + op);
        H.ok(!!(await actionsOf(pg)).codes.length, b + ': and "keep" leaves it recorded, nothing deleted');
      }
      await ctx.close();
    }
  }

  /* ----------------------------------------------------------------------------------------------------------------- */
  if (want('random')) {
    const N = +process.env.RANDOM_POINTS || 10;
    H.section('kill at ' + N + ' random points while the copy is being written');
    for (let i = 0; i < N; i++) {
      const kinds = ['before-batch', 'after-batch', 'book-staged'];
      const k = kinds[Math.floor(Math.random() * 3)], b = k + ':' + (k === 'book-staged' ? Math.floor(Math.random() * 11) : 1 + Math.floor(Math.random() * 3));   // only points that are always reached
      const run = await scenario(b, 'activate', false);
      const { ctx, pg } = await reopen(run.dir);
      const a = await actionsOf(pg);
      const ok = (await loadJson(pg)) === run.origJson && await pg.evaluate(() => T.digest('rebelArchives2')) === run.anchorDigest;
      const inc = a.ins.gens.filter(g => g.role === 'staging-incomplete').length === 1;
      const out = await pg.evaluate(async id => { const j = await RebelStaged.resume({ anchor: 'rebelArchives2', opId: id }); await j.discard(); return RebelGenerations.inspect().then(x => ({ gens: x.generations.length, op: !!x.operation })); }, a.ins.op && a.ins.op.id);
      H.ok(ok && inc && out.gens === 0 && !out.op, 'random point ' + (i + 1) + ' (' + b + '): library untouched, one unfinished copy found, discarded cleanly');
      await ctx.close();
    }
  }

  /* ----------------------------------------------------------------------------------------------------------------- */
  if (want('old')) {
    H.section('older builds meet a library that a staged restore switched');
    const dir = mk(); let { ctx, pg } = await open(dir);
    const stagedLib = small(5, 'n');
    await pg.evaluate(async lib => { const s = RebelStorageV2.create(); await s.load(); await s.save(lib); s.close(); }, left);
    await pg.evaluate(async l => { await E.stage(l, { key: 'x' }); await E.job('x').activate(); }, stagedLib);
    const ctlBefore = await pg.evaluate(() => T.meta('rebelArchives2', 'control'));
    const gname = ctlBefore.active;
    const gBefore = await pg.evaluate(g => T.digest(g), gname), aBefore = await pg.evaluate(() => T.digest('rebelArchives2'));
    const builds = {};
    for (const [label, rev] of Object.entries(BUILDS)) {
      const d = path.join(t.dir, 'build-' + label); fs.mkdirSync(d, { recursive: true });
      cp.execFileSync('sh', ['-c', `git -C "${H.REPO}" archive ${rev} | tar -x -C "${d}"`]); builds[label] = d;
    }
    // the build from before P1
    const old = await ctx.newPage(); old.on('dialog', d => d.accept());
    await old.goto('file://' + path.join(builds.previous, 'index.html') + '?storage=v2'); await old.waitForSelector('.book-card', { timeout: 30000 });
    const notice = await old.locator('#storage-notice').innerText().catch(() => '');
    H.ok(/newer version|could not be opened/i.test(notice) && await old.locator('.book-card:not(.book-card-new)').count() === 0, 'the build from before P1 refuses plainly and shows no superseded books: "' + notice.replace(/\s+/g, ' ').slice(0, 110) + '"');
    await old.close();
    // the P1 build (the one validated on a real device)
    const p1 = await ctx.newPage(); p1.on('dialog', d => d.accept());
    await p1.goto('file://' + path.join(builds.p1, 'index.html') + '?storage=v2'); await p1.waitForSelector('.book-card', { timeout: 30000 });
    const shown = await p1.locator('.book-card:not(.book-card-new)').count();
    H.ok(shown === 5, 'the P1 build follows the pointer and shows the staged library (' + shown + ' books)');
    await p1.locator('.book-card:not(.book-card-new)').first().locator('.book-card-meta').click(); await p1.waitForSelector('#editor');
    await p1.locator('#chapter-list > *').first().click(); await p1.locator('#editor').click(); await p1.keyboard.press('Control+End'); await p1.keyboard.type(' typed by the P1 build'); await p1.waitForTimeout(2200);
    const ctlAfter = await pg.evaluate(() => T.meta('rebelArchives2', 'control'));
    H.ok(JSON.stringify(ctlAfter) === JSON.stringify(ctlBefore), 'the P1 build did not change the anchor\'s control record (pointer, retained list and all unknown fields preserved)');
    H.ok(await pg.evaluate(() => T.digest('rebelArchives2')) === aBefore, 'the original library (kept) is byte-for-byte untouched by either old build');
    const saved = (await pg.evaluate(() => T.loadActive().then(r => r.json))).includes('typed by the P1 build');
    H.ok(saved, 'an edit made in the P1 build lands in the library the pointer names (and nowhere else)');
    await p1.close(); await ctx.close();
  }

  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  await t.close();
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
