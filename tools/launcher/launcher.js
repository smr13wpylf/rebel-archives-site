/* Writing Studio launcher engine, stage LAUNCH-1a (docs/LAUNCHER_PROPOSAL.md section 12, D-028). COMMAND LINE ONLY. SANDBOX ONLY.
       node tools/launcher/launcher.js <command>
   No browser is opened, no shortcut is made, no browser profile is touched, nothing is downloaded, nothing is deleted, no PowerShell is used.
   It is JavaScript run as data by the signed node.exe, so Smart App Control needs no exception.
   Commands:
     init [--home D] [--builds D] [--backups D] [--temp D] [--brave-user-data D]   set up the storage locations and write config.json
     config show | validate
     builds import <folder> [--use] [--commit abc1234]   copy an extracted app folder into the builds location (space checked first)
     builds list | verify [id] | use <id>               list, re-hash, or choose the sandbox's build (atomic pointer)
     sandbox start | stop | status                       serve the chosen build on the configured loopback address
     check                                               read-only report: Windows, firewall, DHCP, listeners, every storage location's free space
     selftest                                            start the sandbox, try to break its rules from Node itself, stop it
     device-test [--builds D]                            ONE command for the whole device milestone: init (if needed), import this folder, check, selftest
   The working environment cannot be reached from here: every "working ..." command is refused. */
'use strict';
const nodeFs = require('fs');
const nodePath = require('path');
const os = require('os');
const cp = require('child_process');
const C = require('./lib/config.js');
const V = require('./lib/volume.js');
const D = require('./lib/disk.js');
const B = require('./lib/builds.js');
const S = require('./lib/server.js');
const SYS = require('./lib/sys.js');
const ST = require('./lib/selftest.js');
const { createLogger } = require('./lib/log.js');

function parseArgs(argv) {
  const pos = [], opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.indexOf('--') === 0) { const k = a.slice(2); if (['use', 'help'].indexOf(k) >= 0) opts[k] = true; else { if (i + 1 >= argv.length || argv[i + 1].indexOf('--') === 0) throw new Error('--' + k + ' needs a value'); opts[k] = argv[++i]; } }
    else pos.push(a);
  }
  return { pos, opts };
}

function defaultHome(env, platform) {
  if (platform === 'win32') return nodePath.join(env.LOCALAPPDATA || nodePath.join(os.homedir(), 'AppData', 'Local'), 'WritingStudio');
  return nodePath.join(os.homedir(), '.local', 'share', 'writing-studio');
}

/* io: { out(text), fs, env, platform, exec, nets, now }. Returns an exit code (a promise). */
async function main(argv, io) {
  io = io || {};
  const fs = io.fs || nodeFs, env = io.env || process.env, platform = io.platform || process.platform, exec = io.exec || SYS.realExec;
  const out = io.out || (s => process.stdout.write(s + '\n'));
  let a; try { a = parseArgs(argv); } catch (e) { out(e.message); return 2; }
  const home = nodePath.resolve(a.opts.home || env.WRITING_STUDIO_HOME || defaultHome(env, platform));
  const cmd = a.pos[0], sub = a.pos[1];
  const common = { fs, home, exec, platform, nets: io.nets, now: io.now };

  if (!cmd || a.opts.help) { out(require('fs').readFileSync(__filename, 'utf8').split('*/')[0].replace(/^\/\*\s?/, '')); return cmd ? 0 : 2; }
  if (cmd === 'working') { out('Refused: the working environment cannot be started, opened, configured or promoted by this engine (LAUNCH-1a serves the Development Sandbox only). Nothing was changed.'); return 3; }

  const logger = () => createLogger(fs, home);
  const load = () => {
    let text; try { text = fs.readFileSync(nodePath.join(home, 'config.json'), 'utf8'); } catch (e) { out('No configuration at ' + nodePath.join(home, 'config.json') + '. Run "init" first. Nothing was changed.'); return null; }
    let cfg; try { cfg = JSON.parse(text); } catch (e) { out('config.json is not valid JSON (' + e.message + '). It was not changed or replaced.'); return null; }
    const v = C.validate(cfg, { home });
    if (!v.ok) { out('The configuration is not valid; nothing was done:'); v.errors.forEach(x => out('  - ' + x)); return null; }
    return cfg;
  };

  try {
    if (cmd === 'init') return init();
    if (cmd === 'device-test') return deviceTest();
    const cfg = load(); if (!cfg) return 2;
    if (cmd === 'config') {
      if (sub === 'show') { out(JSON.stringify(cfg, null, 2)); return 0; }
      if (sub === 'validate') { out('The configuration is valid.'); return 0; }
    }
    if (cmd === 'builds') return builds(cfg);
    if (cmd === 'sandbox') return sandbox(cfg);
    if (cmd === 'check') { const r = SYS.check({ exec, platform, fs, cfg, home }); r.lines.forEach(out); return r.findings.some(f => f.level === 'attention') ? 1 : 0; }
    if (cmd === 'selftest') return selftest(cfg);
  } catch (e) {
    if (e.refusal) { out('Refused: ' + e.message); return 1; }
    out('Unexpected error: ' + (e && e.message)); return 4;
  }
  out('Unknown command. Run with --help.'); return 2;

  /* ------------------------------------------------ init */
  function init() {
    const file = nodePath.join(home, 'config.json');
    if (exists(file)) { out('Already set up (' + file + '). It was not changed. To change a location, edit config.json deliberately and run "config validate"; to use a different drive, the new location must be set up, which this command will not do over an existing configuration.'); return 1; }
    const cfg = C.defaultConfig(home, { builds: a.opts.builds && nodePath.resolve(a.opts.builds), backups: a.opts.backups && nodePath.resolve(a.opts.backups), temp: a.opts.temp && nodePath.resolve(a.opts.temp), workingUserData: a.opts['brave-user-data'] && nodePath.resolve(a.opts['brave-user-data']) });
    const v = C.validate(cfg, { home }); if (!v.ok) { out('The requested locations are not valid; nothing was done:'); v.errors.forEach(x => out('  - ' + x)); return 2; }
    fs.mkdirSync(home, { recursive: true });
    ['builds', 'backups', 'temp'].forEach(k => { cfg.roots[k].volumeId = V.initRoot(fs, cfg.roots[k].path, k); });
    const fd = fs.openSync(file, 'wx'); fs.writeSync(fd, JSON.stringify(cfg, null, 2)); fs.fsyncSync(fd); fs.closeSync(fd);
    out('Set up. Configuration: ' + file);
    ['builds', 'backups', 'temp'].forEach(k => { const f = D.freeSpace(fs, cfg.roots[k].path); out('  ' + k + ': ' + cfg.roots[k].path + '  (' + (f.ok ? D.human(f.free) + ' free on that volume' : 'free space not readable') + ')'); });
    out('Nothing was written to any browser profile, and the working environment was not touched.');
    return 0;
  }

  /* ------------------------------------------------ builds */
  function builds(cfg) {
    const log = logger(), api = nodePath;
    if (sub === 'import') {
      const src = a.pos[2]; if (!src) { out('builds import needs the extracted app folder.'); return 2; }
      let r; try { r = B.importBuild({ fs, cfg, srcDir: nodePath.resolve(src), commit: a.opts.commit, now: io.now }); } catch (e) { if (e.refusal) { log.warn('import refused: ' + e.code); out('Refused: ' + e.message); if (e.partial) out('  (left in place, never served: ' + e.partial + ')'); return 1; } throw e; }
      out((r.existing ? 'Already imported and verified: ' : 'Imported and verified: ') + r.id + '  (' + r.files + ' files, ' + D.human(r.bytes) + ')');
      out('  ' + r.space.message);
      log.info('import ' + r.id + (r.existing ? ' (existing)' : ''));
      if (a.opts.use) { const p = B.writePointer(fs, home, 'sandbox', r.id, { now: io.now }); out('The sandbox now serves ' + p.build + (p.previousBuild ? ' (previous: ' + p.previousBuild + ')' : '') + '.'); log.info('sandbox pointer -> ' + r.id); }
      else out('The sandbox pointer was not changed (use "builds use ' + r.id + '").');
      return 0;
    }
    if (sub === 'list') {
      const vr = V.verifyRoot(fs, cfg.roots.builds.path, 'builds', cfg.roots.builds.volumeId); if (!vr.ok) { out('Refused: ' + vr.message); return 1; }
      const list = B.listBuilds(fs, cfg.roots.builds.path, cfg.keep), p = B.readPointer(fs, home, 'sandbox');
      out('Builds in ' + cfg.roots.builds.path + ' (' + list.length + '):');
      list.forEach(b => out('  ' + b.id + '  ' + (b.status === 'ok' ? b.cacheVersion + ', commit ' + b.commit + ', ' + D.human(b.bytes) + (p.ok && p.pointer.build === b.id ? '   <- sandbox' : '') + (b.olderThanKeep ? '   (older than the ' + cfg.keep + ' most recent; kept: nothing is deleted automatically)' : '') : b.status.toUpperCase() + ' - ' + b.note)));
      if (!list.length) out('  (none)');
      out('Sandbox pointer: ' + (p.ok ? p.pointer.build : p.message));
      return 0;
    }
    if (sub === 'verify') {
      const vr = V.verifyRoot(fs, cfg.roots.builds.path, 'builds', cfg.roots.builds.volumeId); if (!vr.ok) { out('Refused: ' + vr.message); return 1; }
      const ids = a.pos[2] ? [a.pos[2]] : B.listBuilds(fs, cfg.roots.builds.path, cfg.keep).filter(b => b.status === 'ok').map(b => b.id);
      let bad = 0; ids.forEach(id => { const v = B.verifyBuild(fs, nodePath.join(cfg.roots.builds.path, id)); out((v.ok ? 'ok       ' : 'DAMAGED  ') + id + (v.ok ? '' : ': ' + v.problems.join('; '))); if (!v.ok) bad++; });
      return bad ? 1 : 0;
    }
    if (sub === 'use') {
      const id = a.pos[2]; if (!id) { out('builds use needs a build id (see "builds list").'); return 2; }
      const vr = V.verifyRoot(fs, cfg.roots.builds.path, 'builds', cfg.roots.builds.volumeId); if (!vr.ok) { out('Refused: ' + vr.message); return 1; }
      const v = B.verifyBuild(fs, nodePath.join(cfg.roots.builds.path, id)); if (!v.ok) { out('Refused: ' + id + ' does not verify (' + v.problems[0] + '). The pointer was not changed.'); return 1; }
      const p = B.writePointer(fs, home, 'sandbox', id, { now: io.now }); out('The sandbox now serves ' + p.build + (p.previousBuild ? ' (previous: ' + p.previousBuild + ')' : '') + '.'); logger().info('sandbox pointer -> ' + id); return 0;
    }
    out('builds: import <folder> | list | verify [id] | use <id>'); return 2;
  }

  /* ------------------------------------------------ sandbox */
  async function sandbox(cfg) {
    const log = logger(), base = { fs, cfg, home, log, exec, platform, nets: io.nets };
    if (sub === 'start') {
      const r = await S.startSandbox(base);
      if (r.status === 'reused') { out(r.message); return 0; }
      if (r.status !== 'started') { out('Refused: ' + r.message); log.warn('start refused: ' + r.code); return 1; }
      out('The Development Sandbox is running (build ' + r.build + ') on: ' + r.listening.map(l => 'http://' + l + '/').join('  '));
      if (r.warnings.length) out('Note: ' + r.warnings.join('; '));
      out('It serves only the sandbox build, only on these addresses. Press Ctrl+C in this window, or run "sandbox stop", to stop it. Closing this window also stops it; nothing is lost (the server holds no library data).');
      await new Promise(resolve => {
        r.engine.onShutdown = resolve;
        const stop = () => { out('Stopping...'); r.engine.stop().then(resolve); };
        process.once('SIGINT', stop); process.once('SIGTERM', stop);
      });
      out('Stopped. The port is released.'); return 0;
    }
    if (sub === 'stop') { const r = await S.stopSandbox(base); out(r.message); return ['stopped', 'not-running', 'stale'].indexOf(r.status) >= 0 ? 0 : 1; }
    if (sub === 'status') {
      const sb = cfg.environments.sandbox, b = sb.bind[0], p = await S.probe(b.address, sb.port, (b.address.indexOf(':') >= 0 ? '[' + b.address + ']' : b.address) + ':' + sb.port, 1000), st = S.readState(fs, home, 'sandbox');
      out(p.kind === 'ours' ? 'Running (pid ' + p.pid + ', env ' + p.env + ', build ' + p.build + ').' : p.kind === 'free' ? 'Not running' + (st && st.state === 'running' ? ' (the last run did not shut down cleanly)' : '') + '.' : 'Port ' + sb.port + ' is held by something that is not the sandbox (' + p.kind + ').');
      return 0;
    }
    out('sandbox: start | stop | status'); return 2;
  }

  async function selftest(cfg) {
    const res = await ST.run({ fs, cfg, home, log: logger(), exec });
    let bad = 0; res.forEach(r => { out((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : '')); if (!r.ok) bad++; });
    out(bad ? bad + ' check(s) failed.' : 'All ' + res.length + ' self-test checks passed (run from Node itself on this computer: no browser was opened, no profile touched).');
    return bad ? 1 : 0;
  }

  /* ------------------------------------------------ the whole device milestone in one command */
  async function deviceTest() {
    const lines = []; let cfgRef = null; const say = s => { lines.push(s); out(s); };
    say('Writing Studio launcher, LAUNCH-1a device test. ' + new Date().toISOString());
    say('Real-hardware run of the command-line engine. It writes only under ' + home + (a.opts.builds ? ' and ' + a.opts.builds : '') + '. No browser is opened, no browser profile is touched, nothing is deleted.');
    let rc = 0;
    if (!exists(nodePath.join(home, 'config.json'))) { say('\n== Set-up =='); const save = out; const code = await main(['init', '--home', home].concat(a.opts.builds ? ['--builds', a.opts.builds] : []), Object.assign({}, io, { out: s => { lines.push(s); save(s); } })); if (code) return finish(code); }
    const cfg = load(); if (!cfg) return finish(2);
    cfgRef = cfg;
    say('\n== Builds: import this folder as a build and choose it for the sandbox ==');
    const src = nodePath.resolve(__dirname, '..', '..');
    let r; try { r = B.importBuild({ fs, cfg, srcDir: src, now: io.now }); } catch (e) { if (e.refusal) { say('Refused: ' + e.message); return finish(1); } throw e; }
    say((r.existing ? 'Already imported and verified: ' : 'Imported and verified: ') + r.id + '  (' + r.files + ' files, ' + D.human(r.bytes) + ')'); say('  ' + r.space.message);
    const pt = B.readPointer(fs, home, 'sandbox'); if (!pt.ok || pt.pointer.build !== r.id) { const p = B.writePointer(fs, home, 'sandbox', r.id, { now: io.now }); say('The sandbox now serves ' + p.build + '.'); }
    say('\n== Disk-space preflight, simulated ==');
    const tiny = { statfsSync: () => ({ bavail: 1, bsize: 4096 }) }, big = { statfsSync: () => ({ bavail: 1e9, bsize: 4096 }), };
    const sizes = [700000];
    const a1 = D.preflight(tiny, cfg.roots.builds.path, sizes, cfg.disk), a2 = D.preflight(big, cfg.roots.builds.path, sizes, cfg.disk), a3 = D.preflight({ statfsSync: () => { throw Object.assign(new Error('x'), { code: 'EIO' }); } }, cfg.roots.builds.path, sizes, cfg.disk);
    say('  ' + (!a1.ok && a1.code === 'insufficient' ? 'PASS' : 'FAIL') + '  a full volume is refused before anything is written'); say('  ' + (a2.ok ? 'PASS' : 'FAIL') + '  plenty of space passes'); say('  ' + (!a3.ok && a3.code === 'unreadable' ? 'PASS' : 'FAIL') + '  unreadable free space is refused');
    if (!(a1.code === 'insufficient' && a2.ok && a3.code === 'unreadable')) rc = 1;
    say('\n== Read-only system report (real) ==');
    const sc = SYS.check({ exec, platform, fs, cfg, home }); sc.lines.forEach(say);
    say('\n== Self-test (real sandbox, from Node itself) ==');
    const res = await ST.run({ fs, cfg, home, log: logger(), exec }); let bad = 0; res.forEach(x => { say((x.ok ? '  PASS  ' : '  FAIL  ') + x.name + (x.detail ? '  [' + x.detail + ']' : '')); if (!x.ok) bad++; });
    say(bad ? '\n' + bad + ' self-test check(s) FAILED.' : '\nAll ' + res.length + ' self-test checks passed.');
    return finish(rc || (bad ? 1 : 0));

    function finish(code) {
      say('\nResult: ' + (code === 0 ? 'ALL PASSED' : 'SEE THE FAILURES ABOVE') + '. Nothing was deleted, no browser was opened, the working environment was not touched.');
      try { const dir = cfgRef ? cfgRef.roots.temp.path : home; const f = nodePath.join(dir, 'launcher-device-test-report.txt'); fs.writeFileSync(f, lines.join('\r\n')); out('Report saved to ' + f); } catch (e) { out('(report file could not be written)'); }
      if (platform === 'win32') { try { cp.execFileSync('clip', { input: lines.join('\r\n'), windowsHide: true }); out('The report is also on your clipboard: paste it into the chat.'); } catch (e) { /* no clipboard */ } }
      return code;
    }
  }
}

function exists(p) { try { nodeFs.statSync(p); return true; } catch (e) { return false; } }

module.exports = { main, parseArgs, defaultHome };
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e && e.stack || e); process.exitCode = 4; });
