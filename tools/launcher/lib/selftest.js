/* LAUNCH-1a: the self-test. Starts the real sandbox from the real configuration, talks to it from Node itself (NO browser is opened and NO browser
   profile is touched), tries to break its rules, stops it, and reports. It writes only the state/log files the sandbox always writes. */
'use strict';
const http = require('http');
const net = require('net');
const nodeCrypto = require('crypto');
const S = require('./server.js');
const B = require('./builds.js');

function request(address, port, o) {
  return new Promise(resolve => {
    const r = http.request({ host: address, port, path: o.path || '/', method: o.method || 'GET', headers: o.headers || {}, agent: false, timeout: 4000 }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', e => resolve({ error: e.code || e.message })); r.on('timeout', () => { r.destroy(); resolve({ error: 'timeout' }); });
    r.end();
  });
}
const hostOf = (a, p) => (a.indexOf(':') >= 0 ? '[' + a + ']' : a) + ':' + p;

async function run(o) {
  const cfg = o.cfg, home = o.home, fs = o.fs || require('fs'), log = o.log, results = [];
  const rec = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  const sb = cfg.environments.sandbox, port = sb.port, first = sb.bind[0].address, H = hostOf(first, port);
  const base = { fs, cfg, home, log, exec: o.exec, pathApi: o.pathApi };

  const pre = await S.probe(first, port, H, 800);
  if (pre.kind !== 'free') { rec('port is free to test', false, 'something already answers on ' + H + ' (' + pre.kind + '); run "sandbox stop" or close it first. Nothing was changed.'); return results; }
  const res = B.resolveBuild(fs, cfg, home, 'sandbox', o.pathApi);
  if (!res.ok) { rec('a build is chosen for the sandbox', false, res.message); return results; }
  const ver = B.verifyBuild(fs, res.dir, o.pathApi);
  rec('the chosen build verifies (every file re-hashed)', ver.ok, ver.ok ? res.build + ', ' + res.manifest.files.length + ' files' : ver.problems.join('; '));

  let r = await S.startSandbox(base);
  rec('start', r.status === 'started', r.status === 'started' ? 'listening on ' + r.listening.join(', ') + (r.warnings.length ? ' (' + r.warnings.join('; ') + ')' : '') : r.message);
  if (r.status !== 'started') return results;
  const engine = r.engine;
  try {
    const want = sb.bind.filter(b => b.required).map(b => hostOf(b.address, port));
    rec('bound exactly the configured addresses (required ones present, nothing else)', want.every(w => r.listening.indexOf(w) >= 0) && r.listening.every(l => sb.bind.some(b => hostOf(b.address, port) === l)), r.listening.join(', '));
    const id = await request(first, port, { path: '/__ws/identity', headers: { host: H } });
    let j = null; try { j = JSON.parse(id.body.toString()); } catch (e) { /* */ }
    rec('identity answers as the sandbox with the chosen build', id.status === 200 && j && j.env === 'sandbox' && j.build === res.build, j ? 'env ' + j.env + ', build ' + j.build : 'no answer');
    let allSame = true, n = 0, bad = '';
    for (const f of res.manifest.files) {
      const g = await request(first, port, { path: '/' + f.path, headers: { host: H } });
      n++; if (g.status !== 200 || B.sha256(g.body) !== f.sha256 || g.headers['cache-control'] !== 'no-store') { allSame = false; bad = f.path + ' (status ' + g.status + ')'; break; }
    }
    rec('every file is served byte-identical to the build (' + n + ' files), Cache-Control: no-store', allSame, bad);
    const idx = await request(first, port, { path: '/', headers: { host: H } });
    rec('"/" serves index.html', idx.status === 200 && /<html/i.test(idx.body.toString().slice(0, 600)));
    const h2 = await request(first, port, { path: '/index.html', method: 'HEAD', headers: { host: H } });
    rec('HEAD works and has no body', h2.status === 200 && h2.body.length === 0);
    for (const bad of ['192.168.1.183:' + port, 'localhost:8081', 'example.com', first + ':' + (port + 1)]) { const g = await request(first, port, { path: '/', headers: { host: bad } }); rec('Host "' + bad + '" is refused (421), nothing served', g.status === 421 && !/<html/i.test(g.body.toString())); }
    const paths = ['/..%2f..%2fconfig.json', '/js/../index.html', '/%2e%2e/config.json', '/js\\app.js', '/__ws/anything', '/docs/STATUS.md', '/tests/run-all.js', '/build.json', '/js/nope.js'];
    let allRefused = true, which = ''; for (const p of paths) { const g = await request(first, port, { path: p, headers: { host: H } }); if (g.status === 200) { allRefused = false; which = p; } }
    rec('traversal, reserved, undeclared and missing paths are never served', allRefused, which);
    const po = await request(first, port, { path: '/', method: 'POST', headers: { host: H } });
    rec('POST to a page is refused (405)', po.status === 405);
    const sd = await request(first, port, { path: '/__ws/shutdown', method: 'POST', headers: { host: H, 'x-ws-token': 'wrong' } });
    rec('shutdown without the token is refused (403) and the server keeps running', sd.status === 403 && (await S.probe(first, port, H, 800)).kind === 'ours');
    const again = await S.startSandbox(base);
    rec('a second start reuses the running instance (no second instance)', again.status === 'reused', again.message || again.status);

    // a foreign program on another loopback port: reported, never killed, never worked around
    const dummy = await new Promise(res2 => { const d = http.createServer((q, s) => { s.end('foreign'); }); d.listen(0, '127.0.0.1', () => res2(d)); });
    const dp = dummy.address().port;
    const c = await S.startSandbox(Object.assign({}, base, { port: dp, binds: [{ address: '127.0.0.1', required: true }] }));
    const stillThere = await request('127.0.0.1', dp, { path: '/', headers: { host: '127.0.0.1:' + dp } });
    rec('a foreign listener is reported as a conflict, still running, no other port tried', c.status === 'conflict' && stillThere.body.toString() === 'foreign', c.message || c.status);
    await new Promise(res2 => dummy.close(res2));
  } finally {
    const st = await S.stopSandbox(Object.assign({}, base, { waitMs: 12000 }));
    rec('stop: finished and the port is released', st.status === 'stopped' || (engine.stopping && (await S.probe(first, port, H, 800)).kind === 'free'), st.message);
    await engine.stop();
  }
  const free = await new Promise(res2 => { const t = net.createServer(); t.once('error', e => res2(e.code)); t.listen(port, first, () => t.close(() => res2('free'))); });
  rec('the port can be bound again after stopping', free === 'free', free);
  let cycles = 0; for (let i = 0; i < 5; i++) { const s = await S.startSandbox(base); if (s.status !== 'started') break; const p = await S.probe(first, port, H, 800); await S.stopSandbox(Object.assign({}, base, { waitMs: 12000 })); await s.engine.stop(); if (p.kind === 'ours') cycles++; }
  rec('5 start/stop cycles, each answering and each releasing the port', cycles === 5, cycles + ' of 5');
  const post = await S.probe(first, port, H, 800);
  rec('nothing is left listening', post.kind === 'free', post.kind);
  return results;
}

module.exports = { run, request };
