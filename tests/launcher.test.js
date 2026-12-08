/* LAUNCH-1a: the launcher engine (tools/launcher). Synthetic data only; everything runs in this container on stand-in addresses (127.0.0.x, a
   non-assigned 192.0.2.x) and temporary folders that play the part of internal and removable storage.
     node tests/launcher.test.js
   What cannot be established here (Windows tools, the real 192.168.1.183, an actual SD card, Smart App Control) is not claimed: see docs/LAUNCHER_PROPOSAL.md section 12. */
'use strict';
const W = require('./lib/launcher-world.js');
const { fs, path } = W;
const http = require('http'), net = require('net'), cp = require('child_process');
const C = require('../tools/launcher/lib/config.js'), V = require('../tools/launcher/lib/volume.js'), D = require('../tools/launcher/lib/disk.js'), B = require('../tools/launcher/lib/builds.js'), S = require('../tools/launcher/lib/server.js'), SYS = require('../tools/launcher/lib/sys.js'), ST = require('../tools/launcher/lib/selftest.js');
const CLI = require('../tools/launcher/launcher.js');
const LAUNCHER = path.join(__dirname, '..', 'tools', 'launcher', 'launcher.js');

let pass = 0, fail = 0;
function check(label, ok, detail) { console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + label + (ok ? '' : '\n          ' + (detail === undefined ? '' : String(detail).slice(0, 400)))); ok ? pass++ : fail++; }
const section = t => console.log('\n' + t);
const clone = o => JSON.parse(JSON.stringify(o));
const nets0 = () => ({ lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }], eth0: [{ address: '10.0.0.5', family: 'IPv4', internal: false }] });

/* a configured launcher home. builds may live on separate "removable" storage. */
async function world(o) {
  o = o || {}; const home = W.tmp('home'), card = o.card ? W.tmp('card') : null;
  const builds = card ? path.join(card, 'WritingStudioBuilds') : path.join(home, 'builds');
  const cfg = C.defaultConfig(home, { builds }); cfg.environments.sandbox.port = o.port || await W.freePort();
  fs.mkdirSync(home, { recursive: true });
  ['builds', 'backups', 'temp'].forEach(k => { cfg.roots[k].volumeId = V.initRoot(fs, cfg.roots[k].path, k); });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg, null, 2));
  return { home, card, cfg, builds };
}
const req = (address, port, p, o) => ST.request(address, port, Object.assign({ path: p, headers: { host: (address.indexOf(':') >= 0 ? '[' + address + ']' : address) + ':' + port } }, o || {}));
const lsTree = dir => { const out = []; (function walk(d) { fs.readdirSync(d, { withFileTypes: true }).forEach(e => { const q = path.join(d, e.name); out.push(path.relative(dir, q) + (e.isDirectory() ? '/' : ':' + fs.statSync(q).size)); if (e.isDirectory()) walk(q); }); }(dir)); return out.sort(); };

(async () => {
  /* ======================================================================== A. configuration */
  section('A. configuration validation');
  const home0 = path.resolve('/tmp/ws-cfg-home');
  const good = () => C.defaultConfig(home0);
  check('the default configuration is valid', C.validate(good(), { home: home0 }).ok, C.validate(good(), { home: home0 }).errors);
  const bad = (mut, re, label) => { const c = good(); mut(c); const r = C.validate(c, { home: home0 }); check(label, !r.ok && r.errors.some(e => re.test(e)), JSON.stringify(r.errors)); };
  bad(c => { c.extra = 1; }, /unknown key "extra"/, 'unknown top-level key refused (never ignored)');
  bad(c => { c.environments.sandbox.bogus = 1; }, /unknown key "bogus"/, 'unknown sandbox key refused');
  bad(c => { c.roots.builds.path = 'relative/builds'; }, /absolute path/, 'relative builds path refused');
  bad(c => { c.roots.backups.path = c.roots.builds.path; }, /must not be the same as, or inside/, 'backups equal to builds refused');
  bad(c => { c.roots.temp.path = path.join(c.roots.builds.path, 'tmp'); }, /roots\.temp must not be the same as, or inside, roots\.builds/, 'temp inside builds refused');
  bad(c => { c.roots.builds.path = path.join(home0, 'logs', 'b'); }, /inside the launcher's own logs folder/, 'builds inside the launcher logs folder refused');
  bad(c => { c.environments.sandbox.port = 80; }, /1024 to 65535/, 'privileged port refused');
  bad(c => { c.environments.sandbox.port = 8081; }, /ports must differ/, 'sandbox port equal to the working port refused');
  bad(c => { c.environments.sandbox.bind = [{ address: '0.0.0.0', required: true }]; }, /every interface/, 'sandbox on 0.0.0.0 refused');
  bad(c => { c.environments.sandbox.bind = [{ address: '::', required: true }]; }, /every interface/, 'sandbox on :: refused');
  bad(c => { c.environments.sandbox.bind = [{ address: '192.168.1.183', required: true }]; }, /loopback only/, 'a LAN address for the sandbox refused (that belongs to a different environment)');
  bad(c => { c.environments.sandbox.bind = [{ address: 'localhost', required: true }]; }, /literal IP address/, 'a host name instead of an IP refused');
  bad(c => { c.environments.sandbox.bind = [{ address: '127.0.0.1', required: false }]; }, /at least one required address/, 'no required address refused');
  bad(c => { c.environments.sandbox.bind = [{ address: '127.0.0.1', required: true }, { address: '127.0.0.1', required: false }]; }, /twice/, 'duplicate address refused');
  bad(c => { c.environments.sandbox.hostNames = ['example.com']; }, /only "localhost"/, 'other host names refused');
  bad(c => { c.environments.working.verified = true; }, /verified must be false/, 'working.verified = true refused: the engine cannot mark the working environment verified');
  bad(c => { c.version = 2; }, /version must be 1/, 'wrong version refused');
  bad(c => { c.keep = 0; }, /keep must be/, 'keep out of range refused');
  bad(c => { c.disk.clusterBytes = 0; }, /clusterBytes/, 'cluster size 0 refused');
  bad(c => { c.roots.builds.volumeId = 'not-hex'; }, /volumeId/, 'malformed volumeId refused');
  bad(c => { c.roots.launcher = path.resolve('/elsewhere'); }, /not the folder this configuration was loaded from/, 'a launcher root that is not the loaded home refused');
  const br = path.resolve('/tmp/ws-brave/User Data');
  bad(c => { c.browser.workingUserData = br; c.roots.builds.path = path.join(br, 'Default', 'builds'); }, /inside the browser's active storage/, 'builds inside the browser\'s active storage refused');
  bad(c => { c.browser.workingUserData = br; c.roots.temp.path = br; }, /inside the browser's active storage|contain the browser/, 'temp equal to the browser storage refused');
  bad(c => { c.browser.workingUserData = path.join(c.roots.builds.path, 'brave'); }, /roots\.builds must not contain the browser's active storage/, 'a root that would contain the browser storage refused');
  bad(c => { c.browser.workingUserData = br; c.environments.sandbox.userDataDir = path.join(br, 'Default'); }, /sandbox\.userDataDir must not equal, lie inside/, 'sandbox user-data inside the working browser storage refused');
  bad(c => { c.browser.workingUserData = br; c.environments.sandbox.userDataDir = path.resolve('/tmp'); }, /sandbox\.userDataDir must not equal, lie inside, or contain/, 'sandbox user-data containing the working browser storage refused');
  bad(c => { c.environments.sandbox.userDataDir = path.join(c.roots.builds.path, 'profile'); }, /overlap roots\.builds/, 'sandbox user-data inside builds refused');
  check('the sandbox answers only its own hosts', JSON.stringify(C.sandboxHosts(clone(good()))) === JSON.stringify(['127.0.0.1:8082', '[::1]:8082', 'localhost:8082']), JSON.stringify(C.sandboxHosts(good())));
  { // Windows path rules, checked with the Windows path module: drive letters and case
    const w = path.win32, wh = 'C:\\Users\\x\\AppData\\Local\\WritingStudio', wb = 'C:\\Users\\x\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data';
    const wc = C.defaultConfig(wh, { pathApi: w, builds: 'E:\\WritingStudio\\builds', backups: 'E:\\WritingStudio\\backups', temp: 'C:\\Users\\x\\AppData\\Local\\WritingStudio\\tmp', workingUserData: wb });
    check('Windows: builds on E: with the browser storage on C: is valid', C.validate(wc, { pathApi: w, home: wh }).ok, C.validate(wc, { pathApi: w, home: wh }).errors);
    const w2 = clone(wc); w2.roots.builds.path = 'c:\\users\\X\\appdata\\local\\bravesoftware\\brave-browser\\user data\\Default\\b';
    check('Windows: a builds path inside the browser storage is refused even with different letter case', !C.validate(w2, { pathApi: w, home: wh }).ok);
    const w3 = clone(wc); w3.roots.backups.path = 'E:\\WritingStudio\\builds\\backups';
    check('Windows: backups inside builds on the same drive refused', !C.validate(w3, { pathApi: w, home: wh }).ok);
    check('isInside: a different drive is never inside', !C.isInside(w, 'C:\\a', 'E:\\a\\b') && C.isInside(w, 'C:\\a', 'C:\\a\\b') && !C.isInside(w, 'C:\\a', 'C:\\ab'));
  }

  /* ======================================================================== B. storage locations and removable media */
  section('B. storage roles, removable storage that disappears or changes');
  {
    const w = await world({ card: true });
    check('config is valid with builds on a separate "card"', C.validate(w.cfg, { home: w.home }).ok);
    check('builds, backups and temp each carry their own marker id', ['builds', 'backups', 'temp'].every(k => /^[0-9a-f]{32}$/.test(w.cfg.roots[k].volumeId)) && new Set(['builds', 'backups', 'temp'].map(k => w.cfg.roots[k].volumeId)).size === 3);
    check('the active browser database storage is never given a marker or any file', !fs.existsSync(path.join(w.home, 'config.json.browser')) && w.cfg.browser.workingUserData === null);
    const src = W.makeSource();
    const r1 = B.importBuild({ fs, cfg: w.cfg, srcDir: src }); B.writePointer(fs, w.home, 'sandbox', r1.id);
    check('import onto the card works; the build lives on the card, not the internal drive', r1.dir.indexOf(w.card) === 0 && !fs.existsSync(path.join(w.home, 'builds')));
    check('a successful space check names the card as the volume checked', r1.space.message.indexOf(w.builds) >= 0, r1.space.message);

    // (1) disconnected: the card folder vanishes
    const gone = w.card + '.unplugged'; fs.renameSync(w.card, gone);
    const homeBefore = lsTree(w.home), ptrBefore = fs.readFileSync(B.pointerFile(w.home, 'sandbox'), 'utf8');
    let e1 = null; try { B.importBuild({ fs, cfg: w.cfg, srcDir: src }); } catch (e) { e1 = e; }
    check('disconnected card: import refused, says it is not available and that no other location was used', e1 && e1.refusal && e1.code === 'storage-missing' && /no other location was used/.test(e1.message), e1 && e1.message);
    check('disconnected card: nothing was created at the old path, nothing substituted on the internal drive', !fs.existsSync(w.card) && !fs.existsSync(path.join(w.home, 'builds')));
    const rs = await S.startSandbox({ fs, cfg: w.cfg, home: w.home, nets: nets0 });
    check('disconnected card: the sandbox refuses to start (storage-missing), binds nothing', rs.status === 'refused' && rs.code === 'storage-missing', JSON.stringify(rs).slice(0, 300));
    check('disconnected card: pointer and launcher home are byte-for-byte unchanged', fs.readFileSync(B.pointerFile(w.home, 'sandbox'), 'utf8') === ptrBefore && JSON.stringify(lsTree(w.home).filter(x => x.indexOf('logs') < 0)) === JSON.stringify(homeBefore.filter(x => x.indexOf('logs') < 0)));
    check('disconnected card: the location check itself reports "missing" (what every command asks first)', V.verifyRoot(fs, w.cfg.roots.builds.path, 'builds', w.cfg.roots.builds.volumeId).code === 'missing');

    // (2) it comes back under another drive letter (another path): the configuration is NOT silently re-pointed
    const letter2 = W.tmp('otherletter'); const moved = path.join(letter2, 'WritingStudioBuilds'); fs.renameSync(path.join(gone, 'WritingStudioBuilds'), moved);
    let e2 = null; try { B.importBuild({ fs, cfg: w.cfg, srcDir: src }); } catch (e) { e2 = e; }
    check('card returns under another path: still refused (the configured path is the only path); data untouched there', e2 && e2.code === 'storage-missing' && fs.existsSync(path.join(moved, '.writing-studio-volume.json')) && !fs.existsSync(w.builds));
    // (3) a different card mounted at the SAME path
    fs.mkdirSync(w.builds, { recursive: true });
    check('a different, empty volume at the same path: refused (no marker)', V.verifyRoot(fs, w.builds, 'builds', w.cfg.roots.builds.volumeId).code === 'no-marker');
    const otherId = V.initRoot(fs, w.builds, 'builds');
    check('a different volume with its own marker at the same path: refused (wrong volume)', V.verifyRoot(fs, w.builds, 'builds', w.cfg.roots.builds.volumeId).code === 'wrong-volume' && otherId !== w.cfg.roots.builds.volumeId);
    let e3 = null; try { B.importBuild({ fs, cfg: w.cfg, srcDir: src }); } catch (e) { e3 = e; }
    check('import onto the wrong volume refused, nothing written to it', e3 && /storage-wrong-volume/.test(e3.code) && fs.readdirSync(w.builds).join() === '.writing-studio-volume.json');
    // (4) reconnect properly: put it back
    fs.renameSync(w.builds, w.builds + '.impostor'); fs.renameSync(moved, w.builds);
    check('reconnected at the configured path: verifies again, the old build is intact and serves', V.verifyRoot(fs, w.builds, 'builds', w.cfg.roots.builds.volumeId).ok && B.verifyBuild(fs, r1.dir).ok && B.resolveBuild(fs, w.cfg, w.home, 'sandbox').ok);
    check('a marker with the wrong role is refused', V.verifyRoot(fs, w.cfg.roots.builds.path, 'backups', w.cfg.roots.builds.volumeId).code === 'wrong-role');
    // init refuses a missing parent (a missing drive is not conjured up)
    let e4 = null; try { V.initRoot(fs, path.join(W.tmp('p'), 'nodrive', 'builds'), 'builds'); } catch (e) { e4 = e; }
    check('setting up a location whose parent (drive) is missing is refused, nothing created', e4 && e4.code === 'missing-parent');
    // disconnect WHILE SERVING
    const eng = S.createEngine({ fs, cfg: w.cfg, home: w.home, nets: nets0 }); await eng.start();
    const addr = '127.0.0.1', port = eng.port;
    const ok1 = await req(addr, port, '/index.html');
    fs.renameSync(w.builds, w.builds + '.pulled');
    const down = await req(addr, port, '/index.html'), dres = await req(addr, port, '/__ws/identity');
    check('card pulled while serving: requests get 503 with the reason (not 200 from anywhere else), identity says storage unavailable, process alive', ok1.status === 200 && down.status === 503 && /no other location was used/.test(down.body.toString()) && JSON.parse(dres.body.toString()).buildState === 'storage-missing');
    fs.renameSync(w.builds + '.pulled', w.builds);
    const back = await req(addr, port, '/index.html');
    check('card plugged back in: serving resumes without a restart, same bytes', back.status === 200 && back.body.equals(ok1.body));
    await eng.stop();
  }
  {
    // disconnect DURING an import, at every file-system step: the old build and pointer are intact, a partial is never served, a later import works
    const w = await world({ card: true }), src = W.makeSource(), src2 = W.makeSource({ variant: 2 });
    const first = B.importBuild({ fs, cfg: w.cfg, srcDir: src }); B.writePointer(fs, w.home, 'sandbox', first.id);
    const probeFs = W.wrapFs(fs); B.importBuild({ fs: probeFs, cfg: w.cfg, srcDir: src2 }); const steps = probeFs._st.count;
    // (that probe run created a second build; start the fault runs from a fresh world so each step has the same starting point)
    let bad = [], ran = 0;
    for (let k = 0; k < steps; k++) {
      const x = await world({ card: true }); const a = B.importBuild({ fs, cfg: x.cfg, srcDir: src }); B.writePointer(fs, x.home, 'sandbox', a.id);
      const ptr0 = fs.readFileSync(B.pointerFile(x.home, 'sandbox'), 'utf8');
      const wf = W.wrapFs(fs, { failAt: k, code: k % 2 ? 'EIO' : 'ENOENT' }); let err = null;
      try { B.importBuild({ fs: wf, cfg: x.cfg, srcDir: src2 }); } catch (e) { err = e; }
      ran++;
      const list = B.listBuilds(fs, x.cfg.roots.builds.path, 5), okBuilds = list.filter(b => b.status === 'ok'), partial = list.filter(b => b.status === 'incomplete');
      const finished = !err;
      const problems = [];
      if (!err) problems.push('no error at step ' + k);
      if (!(err && err.refusal && /Existing builds and pointers are untouched|did not read back/.test(err.message))) problems.push('error text');
      if (okBuilds.length !== (finished ? 2 : 1)) problems.push('good builds ' + okBuilds.length);
      if (!B.verifyBuild(fs, a.dir).ok) problems.push('old build damaged');
      if (fs.readFileSync(B.pointerFile(x.home, 'sandbox'), 'utf8') !== ptr0) problems.push('pointer changed');
      const res = B.resolveBuild(fs, x.cfg, x.home, 'sandbox'); if (!res.ok || res.build !== a.id) problems.push('not serving the old build');
      if (res.ok && Object.keys(res.files).some(f => f.indexOf('.partial') >= 0)) problems.push('partial served');
      const after = B.importBuild({ fs, cfg: x.cfg, srcDir: src2 });                                         // "reconnected": the same import now succeeds
      if (after.existing || !B.verifyBuild(fs, after.dir).ok) problems.push('retry failed');
      if (problems.length) bad.push('step ' + k + ': ' + problems.join(', '));
    }
    check('import with a failure injected at each of the ' + steps + ' file-system steps (alternating EIO and ENOENT): old build verifies, pointer byte-identical, still serving the old build, partial never listed as a build, retry succeeds', bad.length === 0 && ran === steps, bad.slice(0, 3).join(' | '));
    check('a failed import leaves its partial folder in place and says so (the launcher has no delete)', (() => { const x = W.wrapFs(fs, { failAt: 20 }); try { B.importBuild({ fs: x, cfg: w.cfg, srcDir: W.makeSource({ variant: 7 }) }); } catch (e) { return !!e.partial && /never deleted by the launcher/.test(e.message) && fs.existsSync(e.partial) && B.listBuilds(fs, w.cfg.roots.builds.path, 5).some(b => b.status === 'incomplete'); } return false; })());
  }
  {
    // the same, with a REAL process kill (SIGKILL) at sampled steps, in a child process
    const w = await world({ card: true }), src = W.makeSource();
    const a = B.importBuild({ fs, cfg: w.cfg, srcDir: src }); B.writePointer(fs, w.home, 'sandbox', a.id);
    const ptr0 = fs.readFileSync(B.pointerFile(w.home, 'sandbox'), 'utf8'), src2 = W.makeSource({ variant: 3 });
    const probeFs = W.wrapFs(fs); B.importBuild({ fs: probeFs, cfg: w.cfg, srcDir: W.makeSource({ variant: 4 }) }); const n = probeFs._st.count;
    const ks = []; for (let k = 0; k < n; k += 5) ks.push(k); ks.push(n - 2, n - 1);
    let bad = [];
    for (const k of ks) {
      const r = cp.spawnSync(process.execPath, [path.join(__dirname, 'lib', 'launcher-kill-child.js'), 'import', JSON.stringify({ home: w.home, src: src2, killAt: k })], { encoding: 'utf8' });
      const killed = r.signal === 'SIGKILL';
      const res = B.resolveBuild(fs, w.cfg, w.home, 'sandbox'), oks = B.listBuilds(fs, w.cfg.roots.builds.path, 5).filter(b => b.status === 'ok');
      const complete = oks.length >= 2 && oks.every(b => B.verifyBuild(fs, path.join(w.cfg.roots.builds.path, b.id)).ok);
      if (!killed && r.status !== 0) bad.push('step ' + k + ' child ' + r.status + ' ' + r.stderr.slice(0, 100));
      if (!res.ok || res.build !== a.id || fs.readFileSync(B.pointerFile(w.home, 'sandbox'), 'utf8') !== ptr0) bad.push('step ' + k + ' pointer/serving changed');
      if (!oks.every(b => B.verifyBuild(fs, path.join(w.cfg.roots.builds.path, b.id)).ok)) bad.push('step ' + k + ' a listed build does not verify');
      void complete;
    }
    check('import killed with SIGKILL at ' + ks.length + ' sampled steps of ' + n + ': every listed build verifies, the pointer is unchanged, the old build still serves', bad.length === 0, bad.slice(0, 3).join(' | '));
  }

  /* ======================================================================== C. disk-space preflight */
  section('C. disk-space preflight (on the destination volume)');
  {
    const disk = C.DEFAULT_DISK, sizes = [1000, 5000, 700000];
    const e = D.estimate(sizes, disk);
    check('estimate rounds each file up to whole clusters and adds the larger of the fixed and percentage margin', e.payload === 4096 + 8192 + Math.ceil(700000 / 4096) * 4096 && e.margin === Math.max(disk.marginBytes, Math.ceil(e.payload * 0.1)) && e.required === e.payload + e.margin, JSON.stringify(e));
    const big = D.estimate([2 * 1024 * 1024 * 1024], disk); check('a large payload uses the percentage margin', big.margin === Math.ceil(big.payload * 0.1) && big.margin > disk.marginBytes);
    const st = free => ({ statfsSync: () => ({ bavail: Math.floor(free / 4096), bsize: 4096 }) });
    const need = e.required;
    check('exactly at the required space passes', D.preflight(st(need), '/x', sizes, disk).ok && D.preflight(st(need - 4096), '/x', sizes, disk).code === 'insufficient');
    const lo = D.preflight(st(1024 * 1024), '/x', sizes, disk); check('below: refused with how much more is needed, and "nothing was deleted"', !lo.ok && lo.code === 'insufficient' && /more is needed/.test(lo.message) && /nothing was deleted to make room/.test(lo.message), lo.message);
    check('unreadable free space is refused (fails safe)', D.preflight({ statfsSync: () => { throw Object.assign(new Error('x'), { code: 'EIO' }); } }, '/x', sizes, disk).code === 'unreadable' && D.preflight({ statfsSync: () => ({ bavail: NaN, bsize: 4096 }) }, '/x', sizes, disk).code === 'unreadable');
    // the volume asked is the builds volume, not the system drive
    const w = await world({ card: true }), src = W.makeSource(); const asked = [];
    const sf = W.wrapFs(fs, { statfs: p => { asked.push(p); return p.indexOf(w.card) === 0 ? { bavail: 10, bsize: 4096 } : { bavail: 1e9, bsize: 4096 }; } });
    let eb = null; try { B.importBuild({ fs: sf, cfg: w.cfg, srcDir: src }); } catch (x) { eb = x; }
    check('import asks the CARD\'s volume (not the system drive) and is refused when the card is full, even though the system drive has room', eb && eb.code === 'space-insufficient' && asked.length === 1 && asked[0] === w.builds, JSON.stringify(asked));
    check('refused for space: nothing written to the card, not even a partial folder', fs.readdirSync(w.builds).join() === '.writing-studio-volume.json');
    const sf2 = W.wrapFs(fs, { statfs: p => (p.indexOf(w.card) === 0 ? { bavail: 1e9, bsize: 4096 } : { bavail: 1, bsize: 4096 }) });
    check('the reverse (full system drive, roomy card) imports: only the card\'s space matters', (() => { try { return !!B.importBuild({ fs: sf2, cfg: w.cfg, srcDir: src }).id; } catch (x) { return x.message; } })() === true);
    const sf3 = W.wrapFs(fs, { statfs: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } });
    let eu = null; try { B.importBuild({ fs: sf3, cfg: w.cfg, srcDir: W.makeSource({ variant: 9 }) }); } catch (x) { eu = x; }
    check('the card disappearing between the marker check and the space check is refused (unreadable), nothing written', eu && eu.code === 'space-unreadable');
  }

  /* ======================================================================== D. build store and pointers */
  section('D. build import, verification and pointers');
  {
    const w = await world(), src = W.makeSource();
    const r = B.importBuild({ fs, cfg: w.cfg, srcDir: src, now: () => new Date('2026-12-08T10:11:12.345Z') });
    const m = JSON.parse(fs.readFileSync(path.join(r.dir, 'build.json'), 'utf8'));
    check('id = UTC time + commit (from the folder name) + content hash', /^20261208-101112-0123456-[0-9a-f]{8}$/.test(r.id), r.id);
    check('only the published allowlist is imported (no docs, tests, backups, .git, nested files)', JSON.stringify(m.files.map(f => f.path)) === JSON.stringify(['css/styles.css', 'icons/icon-192.png', 'index.html', 'js/app.js', 'manifest.webmanifest', 'sw.js']), JSON.stringify(m.files.map(f => f.path)));
    check('build.json records cache version, commit, sizes and sha-256 of every file; no absolute source path', m.cacheVersion === 'rebel-archives-v1' && m.commit === '0123456' && m.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256) && f.size > 0) && !/\/tmp\//.test(JSON.stringify(m)));
    check('served files are the source bytes', m.files.every(f => W.sha(fs.readFileSync(path.join(r.dir, ...f.path.split('/')))) === f.sha256 && W.sha(fs.readFileSync(path.join(src, ...f.path.split('/')))) === f.sha256));
    const again = B.importBuild({ fs, cfg: w.cfg, srcDir: src, now: () => new Date('2026-12-08T10:11:12.999Z') });
    check('importing the same content again is recognised (no duplicate)', again.existing && again.id === r.id && B.listBuilds(fs, w.cfg.roots.builds.path, 5).length === 1);
    const incompleteSrc = W.makeSource({ name: 'x' }); fs.renameSync(path.join(incompleteSrc, 'sw.js'), path.join(incompleteSrc, 'sw.js.off'));
    const refuseCode = (srcDir, extra) => { try { B.importBuild(Object.assign({ fs, cfg: w.cfg, srcDir }, extra || {})); return null; } catch (e) { return e.code; } };
    check('a folder that is not an app build is refused (missing required file)', refuseCode(incompleteSrc) === 'source-incomplete');
    const nocv = W.makeSource({ name: 'y' }); fs.writeFileSync(path.join(nocv, 'sw.js'), 'var x = 1;'); check('sw.js without CACHE_VERSION refused', refuseCode(nocv) === 'source-no-cache-version');
    check('a missing source folder refused', refuseCode(path.join(w.home, 'nope')) === 'source-missing');
    const link = W.makeSource({ name: 'z' }); fs.symlinkSync('/etc/hostname', path.join(link, 'js', 'evil.js')); check('a symbolic link in the source is refused, not followed', refuseCode(link) === 'source-symlink');
    check('a malformed --commit refused', refuseCode(W.makeSource({ name: 'q' }), { commit: 'zz' }) === 'bad-commit');
    check('commit from a repository-ZIP style folder name, and "nocommit" otherwise', B.commitOf('/x/rebel-archives-site-11813afe1b4f53dac6340e7df720323b4cba57d1') === '11813af' && B.commitOf('/x/something') === 'nocommit');
    check('verify detects a changed byte, a missing file, and a changed size', (() => { const x = B.importBuild({ fs, cfg: w.cfg, srcDir: W.makeSource({ variant: 11 }) }); const f = path.join(x.dir, 'js', 'app.js'); const orig = fs.readFileSync(f); fs.writeFileSync(f, 'var a = 99;'); const v1 = B.verifyBuild(fs, x.dir); fs.writeFileSync(f, orig); const v2 = B.verifyBuild(fs, x.dir); fs.renameSync(f, f + '.x'); const v3 = B.verifyBuild(fs, x.dir); fs.renameSync(f + '.x', f); return !v1.ok && /hash|size/.test(v1.problems[0]) && v2.ok && !v3.ok && /missing/.test(v3.problems[0]); })());
    // pointers
    const p1 = B.writePointer(fs, w.home, 'sandbox', r.id, { now: () => new Date('2026-12-08T10:00:00Z') });
    const r2 = B.importBuild({ fs, cfg: w.cfg, srcDir: W.makeSource({ variant: 12 }) });
    const p2 = B.writePointer(fs, w.home, 'sandbox', r2.id);
    check('pointer records the previous build and keeps the replaced pointer as sandbox.prev.json', p2.previousBuild === r.id && JSON.parse(fs.readFileSync(path.join(w.home, 'pointers', 'sandbox.prev.json'), 'utf8')).build === r.id && p1.previousBuild === null);
    check('the working pointer cannot be written by the engine', (() => { try { B.writePointer(fs, w.home, 'working', r.id); return false; } catch (e) { return e.code === 'pointer-blocked' && !fs.existsSync(path.join(w.home, 'pointers', 'working.json')); } })());
    check('a partial-folder name and a path are not accepted as build ids', ['.partial-x', '../x', 'a/b'].every(id => { try { B.writePointer(fs, w.home, 'sandbox', id); return false; } catch (e) { return e.code === 'bad-build-id'; } }));
    // atomicity: fail at each step of a pointer write
    const wp0 = await world(), a0 = B.importBuild({ fs, cfg: wp0.cfg, srcDir: W.makeSource({ variant: 21 }) }), b0 = B.importBuild({ fs, cfg: wp0.cfg, srcDir: W.makeSource({ variant: 22 }) });
    const pf = W.wrapFs(fs); B.writePointer(pf, wp0.home, 'sandbox', a0.id); const c0 = pf._st.count; B.writePointer(pf, wp0.home, 'sandbox', b0.id);
    const steps = pf._st.count - c0; let badp = [];
    for (let k = 0; k < steps + 2; k++) {
      const y = await world(), ya = B.importBuild({ fs, cfg: y.cfg, srcDir: W.makeSource({ variant: 21 }) }), yb = B.importBuild({ fs, cfg: y.cfg, srcDir: W.makeSource({ variant: 22 }) });
      B.writePointer(fs, y.home, 'sandbox', ya.id); const wf = W.wrapFs(fs, { failAt: k }); try { B.writePointer(wf, y.home, 'sandbox', yb.id); } catch (e) { /* injected */ }
      const rp = B.readPointer(fs, y.home, 'sandbox');
      if (!rp.ok || (rp.pointer.build !== ya.id && rp.pointer.build !== yb.id)) badp.push('step ' + k + ': ' + JSON.stringify(rp));
    }
    check('pointer write failing at each of its ' + steps + ' steps: the pointer is always readable and is exactly the old or the new build, never half', badp.length === 0, badp[0]);
    fs.writeFileSync(B.pointerFile(w.home, 'sandbox'), '{"schema":1,"env":"sandb'); const dm = B.readPointer(fs, w.home, 'sandbox');
    check('a damaged pointer is reported (not repaired, not guessed); the server will not serve from it; the previous one is kept beside it', !dm.ok && dm.code === 'pointer-damaged' && !B.resolveBuild(fs, w.cfg, w.home, 'sandbox').ok && fs.existsSync(path.join(w.home, 'pointers', 'sandbox.prev.json')));
    B.writePointer(fs, w.home, 'sandbox', r2.id);
    // listing and "keep"
    const wl = await world(); const ids = []; for (let i = 1; i <= 7; i++) ids.push(B.importBuild({ fs, cfg: wl.cfg, srcDir: W.makeSource({ variant: 30 + i }), now: () => new Date(Date.UTC(2026, 11, 8, 10, i)) }).id);
    const list = B.listBuilds(fs, wl.cfg.roots.builds.path, 5);
    check('7 builds: newest first, the 2 beyond the 5 most recent are marked older, and all 7 stay on disk', list.length === 7 && list[0].id === ids[6] && list.filter(b => b.olderThanKeep).length === 2 && ids.every(id => fs.existsSync(path.join(wl.cfg.roots.builds.path, id))));
    fs.mkdirSync(path.join(wl.cfg.roots.builds.path, 'junk')); check('a folder without a manifest is listed as damaged, never served', B.listBuilds(fs, wl.cfg.roots.builds.path, 5).some(b => b.id === 'junk' && b.status === 'damaged'));
  }

  /* ======================================================================== E. the server */
  section('E. server: exact binding, Host check, identity, conflicts, shutdown');
  {
    const w = await world(), src = W.makeSource({ big: 6 * 1024 * 1024 }); const b = B.importBuild({ fs, cfg: w.cfg, srcDir: src }); B.writePointer(fs, w.home, 'sandbox', b.id);
    const port = await W.freePort();
    // exact-address bind on a stand-in address
    const e1 = S.createEngine({ fs, cfg: w.cfg, home: w.home, port, binds: [{ address: '127.0.0.2', required: true }], nets: nets0 }); await e1.start();
    const a2 = await req('127.0.0.2', port, '/index.html'), a1 = await req('127.0.0.1', port, '/index.html', { headers: { host: '127.0.0.1:' + port } });
    check('bound exactly the stand-in address: answers on 127.0.0.2, nothing answers on 127.0.0.1 or elsewhere', a2.status === 200 && a1.error === 'ECONNREFUSED', JSON.stringify([a2.status, a1.error]));
    const hm = await req('127.0.0.2', port, '/', { headers: { host: '127.0.0.1:' + port } });
    check('Host check: a request for another name or port at the right address is refused (421) and serves nothing', hm.status === 421 && !/<html/.test(hm.body.toString()));
    const lh = await req('127.0.0.2', port, '/', { headers: { host: 'localhost:' + port } });
    check('the configured host names are the only ones: "localhost" is not answered when the server was given only 127.0.0.2', lh.status === 421, lh.status);
    for (const h of ['127.0.0.2:' + port, '127.0.0.2:' + (port + 1), '127.0.0.2', 'EVIL.example:' + port]) { const x = await req('127.0.0.2', port, '/', { headers: { host: h } }); if (h === '127.0.0.2:' + port) check('Host exact match is served', x.status === 200); else check('Host "' + h.trim() + '" refused', x.status === 421); }
    const big = await req('127.0.0.2', port, '/js/big.js'); check('a 6 MB file is served complete and identical', big.status === 200 && W.sha(big.body) === W.sha(fs.readFileSync(path.join(src, 'js', 'big.js'))));
    await e1.stop();
    // address missing: nothing is bound at all
    let listens = 0; const origListen = http.Server.prototype.listen; http.Server.prototype.listen = function () { listens++; return origListen.apply(this, arguments); };
    const e2 = S.createEngine({ fs, cfg: w.cfg, home: w.home, port, binds: [{ address: '192.0.2.77', required: true }, { address: '127.0.0.1', required: true }], nets: nets0 });
    let err2 = null; try { await e2.start(); } catch (e) { err2 = e; }
    check('a required address that is not assigned: refused, names the address and what the computer has, NOTHING bound (not even the other, valid address)', err2 && err2.code === 'address-not-assigned' && /192\.0\.2\.77/.test(err2.message) && /10\.0\.0\.5/.test(err2.message) && /will not use any other address/.test(err2.message) && listens === 0, err2 && err2.message);
    const sr = await S.startSandbox({ fs, cfg: w.cfg, home: w.home, port, binds: [{ address: '192.0.2.77', required: true }], nets: nets0 });
    check('startSandbox: the same refusal, no listener created, no probe fallbacks', sr.status === 'refused' && sr.code === 'address-not-assigned' && listens === 0);
    const e3 = S.createEngine({ fs, cfg: w.cfg, home: w.home, port, binds: [{ address: '127.0.0.1', required: true }, { address: '::1', required: false }], nets: nets0 }); const st3 = await e3.start(); await e3.stop();
    check('an optional address that is not assigned is skipped with a warning (the required one still binds)', st3.listening.length === 1 && /::1 is not assigned/.test(st3.warnings[0]) && listens === 1, JSON.stringify(st3));
    http.Server.prototype.listen = origListen;
    // address assigned check
    check('isAssigned: 127.x always, ::1 only if listed, others only if listed', S.isAssigned('127.4.5.6', {}) && !S.isAssigned('::1', nets0()) && S.isAssigned('10.0.0.5', nets0()) && !S.isAssigned('10.0.0.6', nets0()));

    // start, identity, reuse (20 launches), conflicts
    const base = { fs, cfg: w.cfg, home: w.home, nets: nets0, port, binds: [{ address: '127.0.0.1', required: true }] };
    const s1 = await S.startSandbox(base); check('start: started, serving the pointer\'s build', s1.status === 'started' && s1.build === b.id);
    let reused = 0, others = 0; for (let i = 0; i < 20; i++) { const r = await S.startSandbox(base); if (r.status === 'reused' && r.pid === process.pid) reused++; else others++; }
    check('20 repeated launches: all reuse the one running instance, no second server, no second port', reused === 20 && others === 0);
    const idj = JSON.parse((await req('127.0.0.1', port, '/__ws/identity')).body.toString());
    check('identity: app, environment "sandbox", build, pid', idj.app === 'writing-studio-launcher' && idj.env === 'sandbox' && idj.build === b.id && idj.pid === process.pid);
    check('state file records running + a token (not the token in the identity answer)', S.readState(fs, w.home, 'sandbox').state === 'running' && !JSON.stringify(idj).includes(S.readState(fs, w.home, 'sandbox').token));
    const wrongTok = await req('127.0.0.1', port, '/__ws/shutdown', { method: 'POST', headers: { host: '127.0.0.1:' + port, 'x-ws-token': 'x'.repeat(32) } });
    const noTok = await req('127.0.0.1', port, '/__ws/shutdown', { method: 'POST' }), getSd = await req('127.0.0.1', port, '/__ws/shutdown');
    check('shutdown endpoint: wrong token 403, no token 403, GET 405, wrong Host 421; still running', wrongTok.status === 403 && noTok.status === 403 && getSd.status === 405 && (await req('127.0.0.1', port, '/__ws/shutdown', { method: 'POST', headers: { host: 'evil:1', 'x-ws-token': s1.token } })).status === 421 && (await S.probe('127.0.0.1', port, '127.0.0.1:' + port)).kind === 'ours');
    const hostile = ['/..%2f..%2fconfig.json', '/js/../index.html', '/%2e%2e/config.json', '/js\\app.js', '/js%5capp.js', '//etc/passwd', '/js//app.js', '/__ws/anything', '/docs/STATUS.md', '/tests/run-all.js', '/backup-library.json', '/.git/config', '/build.json', '/js/nested/deep.js', '/js/nope.js', '/index.html%00.png', '/%'];
    const results = []; for (const p of hostile) results.push([p, (await req('127.0.0.1', port, p)).status]);
    check('hostile and undeclared paths are never served (' + hostile.length + ' tried)', results.every(r => r[0] === '/%' ? r[1] === 400 || r[1] === 404 : r[1] === 404), JSON.stringify(results.filter(r => r[1] !== 404)));
    check('POST/PUT/DELETE to pages refused (405), HEAD has no body, files carry no-store + nosniff', (await Promise.all(['POST', 'PUT', 'DELETE'].map(m => req('127.0.0.1', port, '/', { method: m })))).every(x => x.status === 405) && (await req('127.0.0.1', port, '/', { method: 'HEAD' })).body.length === 0 && (await req('127.0.0.1', port, '/')).headers['cache-control'] === 'no-store' && (await req('127.0.0.1', port, '/')).headers['x-content-type-options'] === 'nosniff');
    // switching builds is a pointer change, no restart
    const b2 = B.importBuild({ fs, cfg: w.cfg, srcDir: W.makeSource({ variant: 5 }) }); B.writePointer(fs, w.home, 'sandbox', b2.id);
    const sw = await req('127.0.0.1', port, '/js/app.js'); check('pointer change takes effect on the next request without a restart', sw.body.toString() === 'var a = 5;' && JSON.parse((await req('127.0.0.1', port, '/__ws/identity')).body.toString()).build === b2.id);
    B.writePointer(fs, w.home, 'sandbox', b.id);

    // safe shutdown with a response in flight
    const inflightGet = () => new Promise(resolve => { const r = http.get({ host: '127.0.0.1', port, path: '/js/big.js', headers: { host: '127.0.0.1:' + port }, agent: false }, res => { res.pause(); resolve({ res }); }); });
    const slow = await inflightGet(); await new Promise(r => setTimeout(r, 100));
    let stopped = false; const stopP = s1.engine.stop().then(() => { stopped = true; });
    await new Promise(r => setTimeout(r, 300));
    const refusedNew = await req('127.0.0.1', port, '/'), stoppedEarly = stopped;
    let got = 0; const chunks = []; slow.res.on('data', c => { got += c.length; chunks.push(c); }); await new Promise(r => { slow.res.on('end', r); slow.res.on('close', r); slow.res.resume(); }); await stopP;
    check('safe shutdown: a response in flight is finished completely (identical bytes), new connections are refused meanwhile, then the server closes', !stoppedEarly && refusedNew.error === 'ECONNREFUSED' && stopped && W.sha(Buffer.concat(chunks)) === W.sha(fs.readFileSync(path.join(src, 'js', 'big.js'))), JSON.stringify([stoppedEarly, refusedNew.error, got]));
    check('after stopping: the port is released and the state records "stopped"', await new Promise(res => { const t = net.createServer(); t.once('error', () => res(false)); t.listen(port, '127.0.0.1', () => t.close(() => res(true))); }) && S.readState(fs, w.home, 'sandbox').state === 'stopped');
    // a client that never reads cannot hold the shutdown forever
    const s2 = await S.startSandbox(base); const stall = await inflightGet(); const t0 = Date.now(); await s2.engine.stop({ timeoutMs: 400 }); const dt = Date.now() - t0;
    check('a stalled client is cut off after the timeout (here 400 ms) and the port is released', dt >= 350 && dt < 3000 && (await S.probe('127.0.0.1', port, '127.0.0.1:' + port, 300)).kind === 'free', dt); stall.res.destroy();
    // conflicts
    const dummy = await new Promise(res => { const d = http.createServer((q, s) => s.end('not ours')); d.listen(port, '127.0.0.1', () => res(d)); });
    const listensBefore = [0]; const oL = http.Server.prototype.listen; http.Server.prototype.listen = function () { listensBefore[0]++; return oL.apply(this, arguments); };
    const cf = await S.startSandbox(Object.assign({}, base, { exec: (c) => (c === 'netstat' ? '  TCP    127.0.0.1:' + port + '    0.0.0.0:0    LISTENING    4321\r\n' : '"node.exe","4321","Console","1","1 K"\r\n'), platform: 'win32' }));
    http.Server.prototype.listen = oL;
    check('a foreign listener on the port: conflict reported with the holder\'s identity, nothing bound, no other port tried', cf.status === 'conflict' && cf.port === port && cf.holder && cf.holder.pid === 4321 && cf.holder.image === 'node.exe' && listensBefore[0] === 0 && /did not start/.test(cf.message) && /no other port was tried/.test(cf.message), JSON.stringify(cf).slice(0, 300));
    check('the foreign program is untouched (still running, still answering)', (await req('127.0.0.1', port, '/')).body.toString() === 'not ours');
    await new Promise(r => dummy.close(r));
    // an instance of the OTHER environment
    const fake = await new Promise(res => { const d = http.createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ app: 'writing-studio-launcher', env: 'working', build: 'x', pid: 77 })); }); d.listen(port, '127.0.0.1', () => res(d)); });
    const oe = await S.startSandbox(base); check('another environment answering on the sandbox port: configuration error, nothing started or stopped', oe.status === 'refused' && oe.code === 'other-environment', JSON.stringify(oe)); await new Promise(r => fake.close(r));
    check('startSandbox with no build chosen refuses and says what to do', (await (async () => { const nw = await world(); return S.startSandbox({ fs, cfg: nw.cfg, home: nw.home, nets: nets0 }); })()).code === 'no-pointer');
    // the working environment cannot be started by the engine
    check('the working environment cannot be created by the engine', (() => { try { S.createEngine({ fs, cfg: w.cfg, home: w.home, env: 'working' }); return false; } catch (e) { return e.code === 'env-blocked'; } })());
    // stop via the endpoint, from "another process" (stopSandbox), stale handling
    const s3 = await S.startSandbox(base); const stopR = await S.stopSandbox(base); await s3.engine.stop();
    check('stopSandbox asks via the token endpoint and waits until the port is free', stopR.status === 'stopped', JSON.stringify(stopR));
    check('stopSandbox when nothing is running says so; a state left "running" by a crash is recorded as stopped', (await S.stopSandbox(base)).status === 'not-running' && (() => { S.writeState(fs, w.home, 'sandbox', { schema: 1, env: 'sandbox', pid: 99999999, port, state: 'running', token: 'x' }); return true; })() && (await S.stopSandbox(base)).status === 'stale' && S.readState(fs, w.home, 'sandbox').state === 'stopped');
    const stoppingNow = S.createEngine({ fs, cfg: w.cfg, home: w.home, nets: nets0, port, binds: [{ address: '127.0.0.1', required: true }] }); await stoppingNow.start(); await stoppingNow.stop(); await stoppingNow.stop();
    check('stop is idempotent', true);
  }
  /* second-level: required bind failing after another succeeded rolls back */
  {
    const w = await world(), b = B.importBuild({ fs, cfg: w.cfg, srcDir: W.makeSource() }); B.writePointer(fs, w.home, 'sandbox', b.id);
    const port = await W.freePort(); const hold = await new Promise(res => { const d = net.createServer(); d.listen(port, '127.0.0.3', () => res(d)); });
    const e = S.createEngine({ fs, cfg: w.cfg, home: w.home, port, nets: nets0, binds: [{ address: '127.0.0.1', required: true }, { address: '127.0.0.3', required: true }] }); let er = null; try { await e.start(); } catch (x) { er = x; }
    check('if a later required address cannot be bound, the earlier one is released too (all or nothing)', er && er.code === 'port-busy' && (await S.probe('127.0.0.1', port, '127.0.0.1:' + port, 300)).kind === 'free', er && er.message);
    await new Promise(r => hold.close(r));
  }

  /* ======================================================================== F. command line */
  section('F. command line');
  {
    const run = async (argv, io) => { const lines = []; const code = await CLI.main(argv, Object.assign({ out: s => lines.push(s), env: {}, platform: 'linux', nets: nets0 }, io || {})); return { code, text: lines.join('\n') }; };
    const home = path.join(W.tmp('cli'), 'WS'), src = W.makeSource();
    const i1 = await run(['init', '--home', home]); check('init sets up the home, three roots with markers, and a valid config', i1.code === 0 && fs.existsSync(path.join(home, 'config.json')) && /Nothing was written to any browser profile/.test(i1.text) && C.validate(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')), { home }).ok, i1.text);
    const before = fs.readFileSync(path.join(home, 'config.json'), 'utf8');
    const i2 = await run(['init', '--home', home]); check('init over an existing set-up is refused and changes nothing', i2.code === 1 && fs.readFileSync(path.join(home, 'config.json'), 'utf8') === before && /Already set up/.test(i2.text));
    const nodrive = path.join(W.tmp('nd'), 'gone', 'sub', 'builds'), h2 = path.join(W.tmp('cli2'), 'WS');
    const i3 = await run(['init', '--home', h2, '--builds', nodrive]); check('init with builds on a drive that is not there: refused, no config written, nothing created at that path', i3.code !== 0 && !fs.existsSync(path.join(h2, 'config.json')) && !fs.existsSync(path.dirname(nodrive)), i3.text);
    const i4 = await run(['init', '--home', path.join(W.tmp('cli3'), 'WS'), '--brave-user-data', path.resolve('/tmp/zz/User Data'), '--builds', path.resolve('/tmp/zz/User Data/Default/builds')]); check('init with builds inside the browser\'s storage: refused before touching anything', i4.code === 2 && /inside the browser's active storage/.test(i4.text));
    // choose a free sandbox port in the config for the live tests
    const cfgP = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); cfgP.environments.sandbox.port = await W.freePort(); fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfgP, null, 2));
    const imp = await run(['builds', 'import', src, '--home', home, '--use']); check('builds import --use: verified, space reported, pointer set', imp.code === 0 && /Imported and verified/.test(imp.text) && /Space check passed/.test(imp.text) && /sandbox now serves/.test(imp.text), imp.text);
    const imp2 = await run(['builds', 'import', src, '--home', home]); check('importing again says already imported and does not touch the pointer', imp2.code === 0 && /Already imported/.test(imp2.text) && /pointer was not changed/.test(imp2.text));
    const ls = await run(['builds', 'list', '--home', home]); check('builds list shows the build, its cache version and the sandbox marker', /rebel-archives-v1/.test(ls.text) && /<- sandbox/.test(ls.text), ls.text);
    const vf = await run(['builds', 'verify', '--home', home]); check('builds verify re-hashes everything', vf.code === 0 && /^ok /.test(vf.text), vf.text);
    const ub = await run(['builds', 'use', 'nope', '--home', home]); check('builds use an unknown build refused, pointer unchanged', ub.code === 1 && /does not verify/.test(ub.text));
    const cv = await run(['config', 'validate', '--home', home]), cs = await run(['config', 'show', '--home', home]); check('config validate / show', cv.code === 0 && JSON.parse(cs.text).version === 1);
    const ck = await run(['check', '--home', home]); check('check (read-only) runs here: reports Windows checks skipped, every storage location with its own free space', /Not Windows/.test(ck.text) && /builds: .* marker ok; .* free on its volume/.test(ck.text) && /Browser storage \(reference only/.test(ck.text), ck.text);
    // a hand-edited bad config is refused, not repaired
    const bc = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); bc.environments.working.verified = true; const raw = JSON.stringify(bc, null, 2); fs.writeFileSync(path.join(home, 'config.json'), raw);
    const bv = await run(['sandbox', 'status', '--home', home]); check('a configuration that claims the working environment is verified is refused by every command, and left as it was', bv.code === 2 && /verified must be false/.test(bv.text) && fs.readFileSync(path.join(home, 'config.json'), 'utf8') === raw);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfgP, null, 2));
    // the working environment is unreachable
    const wk = []; for (const sub of ['start', 'open', 'stop', 'status', 'promote', 'verify', 'use', 'configure', 'verified']) wk.push(await run(['working', sub, '--home', home]));
    check('every "working ..." command is refused (exit 3), nothing started', wk.every(r => r.code === 3 && /cannot be started, opened, configured or promoted/.test(r.text)) && !fs.existsSync(path.join(home, 'pointers', 'working.json')));
    const unk = await run(['frobnicate', '--home', home]); check('an unknown command is refused', unk.code === 2);
    // real processes: start, status, reuse x19, SIGKILL -> stale, restart, stop
    const spawnStart = () => { const c = cp.spawn(process.execPath, [LAUNCHER, 'sandbox', 'start', '--home', home], { stdio: ['ignore', 'pipe', 'pipe'] }); c.out = ''; c.stdout.on('data', d => { c.out += d; }); c.stderr.on('data', d => { c.out += d; }); return c; };
    const waitFor = async (f, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 8000)) { if (await f()) return true; await new Promise(r => setTimeout(r, 40)); } return false; };
    const cmd = (...a) => new Promise(res => { const c = cp.spawn(process.execPath, [LAUNCHER, ...a, '--home', home], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', d => { o += d; }); c.on('close', code => res({ code, text: o })); });
    const p0 = spawnStart(); const up = await waitFor(async () => /is running/.test(p0.out)); check('"sandbox start" as a real process: running, prints the addresses', up && /127\.0\.0\.1/.test(p0.out), p0.out);
    const st = await cmd('sandbox', 'status'); check('"sandbox status" from another process sees it', /Running \(pid \d+/.test(st.text), st.text);
    const reuse = []; for (let i = 0; i < 19; i++) reuse.push(await cmd('sandbox', 'start')); check('19 more "sandbox start" processes: each reports "already running" and exits 0; the single running instance is unchanged', reuse.every(r => r.code === 0 && /already running/.test(r.text)) && /Running \(pid /.test((await cmd('sandbox', 'status')).text));
    const pidRun = Number((/pid (\d+)/.exec(st.text) || [])[1]); check('that pid is the first process', pidRun === p0.pid);
    p0.kill('SIGKILL'); await new Promise(r => p0.on('close', r));
    const st2 = await cmd('sandbox', 'status'); check('after SIGKILL: not running, and says the last run did not shut down cleanly', /Not running \(the last run did not shut down cleanly\)/.test(st2.text), st2.text);
    const p1 = spawnStart(); const up1 = await waitFor(async () => /is running/.test(p1.out)); check('a new start after a crash works', up1);
    const stp = await cmd('sandbox', 'stop'); const closed = await waitFor(() => p1.exitCode !== null, 6000);
    check('"sandbox stop" from another process: stops it cleanly (exit 0), port released', /stopped/.test(stp.text) && closed && p1.exitCode === 0 && /Stopped\. The port is released/.test(p1.out), stp.text + p1.out);
    const p2 = spawnStart(); await waitFor(async () => /is running/.test(p2.out)); p2.kill('SIGINT'); await waitFor(() => p2.exitCode !== null, 6000);
    check('Ctrl+C (SIGINT) stops it cleanly and releases the port', p2.exitCode === 0 && /Stopped/.test(p2.out) && (await cmd('sandbox', 'status')).text.indexOf('Not running') === 0);
    // selftest + the whole device milestone, in process
    const stR = await run(['selftest', '--home', home]); check('selftest passes end to end', stR.code === 0 && /All \d+ self-test checks passed/.test(stR.text), stR.text.split('\n').filter(l => /FAIL/.test(l)).join('|'));
    const dh = path.join(W.tmp('dev'), 'WS'); const dpre = await run(['init', '--home', dh]); const dc = JSON.parse(fs.readFileSync(path.join(dh, 'config.json'), 'utf8')); dc.environments.sandbox.port = await W.freePort(); fs.writeFileSync(path.join(dh, 'config.json'), JSON.stringify(dc, null, 2));
    const dt = await run(['device-test', '--home', dh]); check('device-test: the whole milestone in one command (import this repository folder, space simulation, check, selftest) passes and writes its report to the temp location', dpre.code === 0 && dt.code === 0 && /ALL PASSED/.test(dt.text) && /Report saved to/.test(dt.text) && /PASS  a full volume is refused/.test(dt.text) && !/FAIL/.test(dt.text), dt.text.split('\n').filter(l => /FAIL|Refused/.test(l)).join('|'));
  }

  /* ======================================================================== G. whole-flow guarantees */
  section('G. whole-flow guarantees (writes, outbound connections, deletion, working environment, Smart App Control)');
  {
    // every write goes to a configured root; every connection goes to loopback
    const home = path.join(W.tmp('g'), 'WS'), card = W.tmp('gcard'), builds = path.join(card, 'B');
    const conns = []; const oc = net.Socket.prototype.connect; net.Socket.prototype.connect = function () { const a = arguments[0]; conns.push(a && typeof a === 'object' ? (a.host || a.path || 'localhost') : String(a)); return oc.apply(this, arguments); };
    const wf = W.wrapFs(fs); const lines = []; const io = { fs: wf, out: s => lines.push(s), env: {}, platform: 'linux', nets: nets0 };
    await CLI.main(['init', '--home', home, '--builds', builds], io);
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); cfg.environments.sandbox.port = await W.freePort(); fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg, null, 2));
    await CLI.main(['builds', 'import', W.makeSource(), '--home', home, '--use'], io); await CLI.main(['builds', 'verify', '--home', home], io); await CLI.main(['check', '--home', home], io); await CLI.main(['selftest', '--home', home], io);
    net.Socket.prototype.connect = oc;
    const allowed = [home, builds, cfg.roots.backups.path, cfg.roots.temp.path, path.dirname(home)];
    const outside = wf._st.written.filter(p => !allowed.some(a => C.isInside(path, a, p)) || (C.isInside(path, path.dirname(home), p) && !C.isInside(path, home, p) && p !== home));
    check('init + import + verify + check + selftest wrote only inside the launcher home and the configured builds location (' + wf._st.written.length + ' writes)', outside.length === 0, outside.slice(0, 4).join(', '));
    check('nothing at all was written into a folder that looks like browser storage', !wf._st.written.some(p => /BraveSoftware|User Data/i.test(p)));
    check('every connection made while doing all that was to the loopback address (' + conns.length + ' connections)', conns.length > 0 && conns.every(c => /^(127\.\d+\.\d+\.\d+|::1|localhost)$/.test(c)), JSON.stringify([...new Set(conns)]));
    check('the unrelated sibling folders next to the home were not touched', fs.readdirSync(path.dirname(home)).join() === 'WS');
  }
  {
    // static checks over the launcher's source
    const root = path.join(__dirname, '..', 'tools', 'launcher'), files = []; (function walk(d) { fs.readdirSync(d, { withFileTypes: true }).forEach(e => { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else files.push(q); }); }(root));
    const src = files.map(f => [path.relative(root, f), fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')]);
    const hit = re => src.filter(([, t]) => re.test(t)).map(([f]) => f);
    check('static: only .js and .md files ship in the launcher (nothing executable or scriptable; Smart App Control criterion 20)', files.every(f => /\.(js|md)$/.test(f)) && !hit(/['"`]powershell(\.exe)?['"`]|pwsh|Start-Process|Invoke-Expression|\.vbs|wscript|cscript|\.cmd['"`]|\.bat['"`]/i).length, files.filter(f => !/\.(js|md)$/.test(f)).join());
    check('static: no delete or remove call anywhere in the launcher (unlink, rm, rmdir, rimraf, truncate)', hit(/\b(unlink(Sync)?|rm(Sync)?|rmdir(Sync)?|rimraf|truncate(Sync)?|emptyDir|removeSync|taskkill)\b/).length === 0, hit(/\b(unlink(Sync)?|rm(Sync)?|rmdir(Sync)?|rimraf|truncate(Sync)?)\b/).join());
    check('static: every netsh and reg command is a read (show / query); nothing adds, sets or deletes', src.every(([, t]) => t.split('\n').filter(l => /exec\(\s*'(netsh|reg)'/.test(l)).every(l => /'(show|query)'/.test(l))) && !hit(/netsh[^\n]*'(add|set|delete)'|reg[^\n]*'(add|delete|import)'|Set-Net|New-NetFirewall|Remove-NetFirewall|runas|requireAdministrator|icacls|takeown|schtasks|sc\.exe/i).length);
    check('static: no network module beyond http/net (no https, dgram, dns, tls, http2); no fetch; no WebSocket', !hit(/require\(\s*'(https|dgram|dns|tls|http2|dns\/promises)'\s*\)|\bfetch\(|WebSocket/).length);
    check('static: processes are only ever signalled with signal 0 (liveness); no kill of another program', src.every(([, t]) => (t.match(/process\.kill\([^)]*\)/g) || []).every(m => /, 0\)/.test(m))));
    check('static: no listener on 0.0.0.0 or ::, and no listen() on a host name', !hit(/listen\([^)]*['"](0\.0\.0\.0|::)['"]/).length);
    check('static: child_process is used only by sys.js and launcher.js (read-only Windows tools, clip)', hit(/require\(\s*'child_process'\s*\)/).sort().join() === 'launcher.js,lib/sys.js');
    check('static: the launcher never reads a browser profile (no profile paths, no IndexedDB, no Local State)', !hit(/IndexedDB|Local State|leveldb|Default\\\\|Brave-Browser/i).length);
    check('static: the only environment the engine can start is the sandbox', hit(/env\s*!==\s*'sandbox'/).includes('lib/server.js') && /POINTER_ENVS\s*=\s*\['sandbox'\]/.test(src.filter(([f]) => f === 'lib/builds.js')[0][1]));
    check('static: the launch0 parsers it relies on resolve (launcher is installed together with tools/launch0)', typeof require('../tools/launch0/lib.js').parseNetstat === 'function');
    check('no PowerShell is spawned by the system check (it uses reg, ipconfig, netsh, netstat, tasklist)', SYS.check({ cfg: C.defaultConfig('/tmp/x'), home: '/tmp/x', exec: () => { throw new Error('exec must not be reached on linux'); }, platform: 'linux' }).findings.length > 0);
    let seen = []; SYS.check({ cfg: C.defaultConfig('/tmp/x'), home: '/tmp/x', platform: 'win32', exec: (c, a) => { seen.push(c); return ''; } });
    check('on Windows the check runs only these signed tools: ' + [...new Set(seen)].join(', '), seen.every(c => ['reg', 'ipconfig', 'netsh', 'netstat', 'tasklist'].indexOf(c) >= 0) && seen.length > 0);
    const nl = SYS.parseNetworkList(['', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\NetworkList\\Profiles\\{AAA}', '    ProfileName    REG_SZ    Home Wi-Fi', '    Category    REG_DWORD    0x0', '', 'HKEY_LOCAL_MACHINE\\...\\{BBB}', '    ProfileName    REG_SZ    Office', '    Category    REG_DWORD    0x1', ''].join('\r\n'));
    check('network-list parser (registry, no PowerShell): public / private', nl.length === 2 && nl[0].category === 'Public' && nl[1].category === 'Private');
  }
  W.cleanup();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
