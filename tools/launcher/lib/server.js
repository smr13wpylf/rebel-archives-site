/* LAUNCH-1a: the sandbox server engine.
   - binds EXACTLY the configured addresses (never 0.0.0.0, never a substitute); refuses, binding nothing, if a required address is not assigned
   - answers only its own Host values (a request for any other name is refused with an explanation: no accidental second origin)
   - serves only the files named in the current build's manifest, from the pointer's build, read per request (switching builds is a pointer change)
   - identity endpoint so a second launch can recognise a running instance and reuse it; a foreign listener is REPORTED, never killed, never worked around
   - safe shutdown: stop accepting, let in-flight responses finish, then close; port released; state recorded
   It can serve the sandbox only. There is no code path that starts the working environment in this stage. No outbound connections: the only
   connections it makes are to the loopback address it is configured for (the identity probe). */
'use strict';
const http = require('http');
const os = require('os');
const nodePath = require('path');
const nodeCrypto = require('crypto');
const C = require('./config.js');
const B = require('./builds.js');
const V = require('./volume.js');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const APP = 'writing-studio-launcher';
const refuse = (code, message, extra) => Object.assign(V.refusal(code, message), extra || {});

/* Is this address one of this computer's? Loopback 127/8 is always the computer's own; everything else must be listed by the operating system. */
function isAssigned(address, nets) {
  if (/^127\.\d+\.\d+\.\d+$/.test(address)) return true;
  return Object.keys(nets || {}).some(n => (nets[n] || []).some(a => a.address === address));
}
function currentAddresses(nets) { const out = []; Object.keys(nets || {}).forEach(n => (nets[n] || []).forEach(a => out.push(a.address))); return out; }

function stateFile(home, env, api) { return (api || nodePath).join(home, 'state', env + '.lock.json'); }
function writeState(fs, home, env, obj, api) {
  api = api || nodePath; fs.mkdirSync(api.join(home, 'state'), { recursive: true });
  const f = stateFile(home, env, api), tmp = f + '.tmp', fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(obj, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, f);
}
function readState(fs, home, env, api) { try { return JSON.parse(fs.readFileSync(stateFile(home, env, api), 'utf8')); } catch (e) { return null; } }
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function plain(res, code, text, extra) { res.writeHead(code, Object.assign({ 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, extra || {})); res.end(text); }

/* ---------------------------------------------------------------- the engine */
function createEngine(o) {
  const fs = o.fs || require('fs'), api = o.pathApi || nodePath, cfg = o.cfg, home = o.home, env = o.env || 'sandbox', log = o.log || { info() {}, warn() {}, error() {} };
  if (env !== 'sandbox') throw refuse('env-blocked', 'The ' + env + ' environment cannot be started by this engine (LAUNCH-1a serves the Development Sandbox only). Nothing was started.');
  const sb = cfg.environments.sandbox;
  const port = o.port === undefined ? sb.port : o.port, binds = o.binds || sb.bind;
  const nets = o.nets || (() => os.networkInterfaces());
  const token = nodeCrypto.randomBytes(16).toString('hex'), startedAt = new Date().toISOString();
  let servers = [], hosts = null, inflight = 0, stopping = false, stopped = null, listening = [], warnings = [], onShutdown = o.onShutdown || null;
  const sockets = new Set();

  function allowedHosts() { return (o.hosts || sandboxHostsFor(binds, port, sb.hostNames)).map(h => h.toLowerCase()); }
  function sandboxHostsFor(bs, p, names) { const out = []; bs.forEach(b => out.push((b.address.indexOf(':') >= 0 ? '[' + b.address + ']' : b.address) + ':' + p)); if (bs.some(b => b.address === '127.0.0.1' || b.address === '::1')) (names || []).forEach(h => out.push(h + ':' + p)); return out; }   // "localhost" only means something when the loopback address it resolves to is one of the bound ones

  function identity() {
    const r = B.resolveBuild(fs, cfg, home, env, api);
    return { app: APP, env, build: r.ok ? r.build : null, buildState: r.ok ? 'ok' : r.code, pid: process.pid, startedAt, listening: listening.slice() };
  }

  function handle(req, res) {
    inflight++; res.on('close', () => { inflight--; });
    if (stopping) res.shouldKeepAlive = false;
    const host = String(req.headers.host || '').toLowerCase();
    if (!host) return plain(res, 400, 'No Host header. The Writing Studio sandbox answers only its own addresses.\n');
    if (hosts.indexOf(host) < 0) return plain(res, 421, 'This is the Writing Studio development sandbox. It answers only: ' + hosts.join(', ') + '.\nThe address you used is not one of them, so nothing was served. Nothing was changed.\n');
    if (typeof req.url !== 'string' || req.url[0] !== '/') return plain(res, 400, 'Bad request.\n');
    // judge the RAW path: the URL parser would quietly rewrite "\" to "/" and drop "." and ".." segments, which would turn a hostile path into a valid one
    const raw = req.url.split('?')[0].split('#')[0];
    if (/[\\\u0000-\u001f]|%5c|%00|%2e%2e|%2f/i.test(raw) || /(^|\/)\.{1,2}(\/|$)/.test(raw) || raw.indexOf('//') >= 0) return plain(res, 404, 'Not found.\n');
    let p; try { p = decodeURIComponent(raw); } catch (e) { return plain(res, 400, 'Bad request.\n'); }

    if (p === '/__ws/identity') { if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'Method not allowed.\n', { allow: 'GET, HEAD' }); const body = JSON.stringify(identity()); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) }); return res.end(req.method === 'HEAD' ? undefined : body); }
    if (p === '/__ws/shutdown') {
      if (req.method !== 'POST') return plain(res, 405, 'Method not allowed.\n', { allow: 'POST' });
      const given = String(req.headers['x-ws-token'] || '');
      if (given.length !== token.length || !nodeCrypto.timingSafeEqual(Buffer.from(given), Buffer.from(token))) return plain(res, 403, 'Refused.\n');
      res.shouldKeepAlive = false; res.writeHead(200, { 'content-type': 'application/json', 'connection': 'close' }); res.end('{"stopping":true}');
      setImmediate(() => { engine.stop().then(() => { if (onShutdown) onShutdown(); }); });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'Method not allowed.\n', { allow: 'GET, HEAD' });
    if (p.indexOf('/__ws/') === 0) return plain(res, 404, 'Not found.\n');
    if (p.indexOf('\u0000') >= 0 || p.indexOf('\\') >= 0 || p.split('/').some(s => s === '..' || s === '.')) return plain(res, 404, 'Not found.\n');
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const r = B.resolveBuild(fs, cfg, home, env, api);
    if (!r.ok) return plain(res, 503, 'The sandbox has nothing to serve right now: ' + r.message + '\nNothing was changed and no other location was used.\n');
    const f = r.files[rel];
    if (!f) return plain(res, 404, 'Not found.\n');
    const file = api.join(r.dir, ...rel.split('/'));
    let st; try { st = fs.statSync(file); } catch (e) { return plain(res, 503, 'The build ' + r.build + ' is not readable right now (' + (e.code || 'error') + '). Nothing was changed.\n'); }
    if (!st.isFile() || st.size !== f.size) return plain(res, 500, 'The file ' + rel + ' in build ' + r.build + ' does not match its manifest, so it was not served.\n');
    res.writeHead(200, { 'content-type': TYPES[api.extname(rel)] || 'application/octet-stream', 'content-length': f.size, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-ws-build': r.build });
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(file);
    rs.on('error', () => { res.destroy(); });
    rs.pipe(res);
  }

  function listen(address) {
    return new Promise((resolve, reject) => {
      const s = http.createServer(handle);
      s.keepAliveTimeout = 2000; s.headersTimeout = 10000;
      s.on('connection', sk => { sockets.add(sk); sk.on('close', () => sockets.delete(sk)); });
      s.once('error', reject);
      s.listen({ port, host: address, ipv6Only: address.indexOf(':') >= 0 }, () => { s.removeListener('error', reject); resolve(s); });
    });
  }

  const engine = {
    token, get port() { return port; }, get hosts() { return hosts; }, get warnings() { return warnings; }, get stopping() { return stopping; }, get inflight() { return inflight; },
    set onShutdown(f) { onShutdown = f; },
    /* binds nothing at all unless every REQUIRED address is assigned and free */
    async start() {
      hosts = allowedHosts();
      const have = nets(), missing = binds.filter(b => b.required && !isAssigned(b.address, have));
      if (missing.length) throw refuse('address-not-assigned', 'This computer does not have the address ' + missing.map(b => b.address).join(', ') + ' right now (it has: ' + (currentAddresses(have).join(', ') || 'none') + '). The sandbox did not start. It will not use any other address, host name or port; nothing was bound.');
      for (const b of binds) {
        if (!isAssigned(b.address, have)) { warnings.push(b.address + ' is not assigned on this computer; skipped (optional)'); log.warn('optional address ' + b.address + ' not assigned; skipped'); continue; }
        try { servers.push(await listen(b.address)); listening.push((b.address.indexOf(':') >= 0 ? '[' + b.address + ']' : b.address) + ':' + port); }
        catch (e) {
          if (b.required) { await closeAll(); throw refuse(e.code === 'EADDRINUSE' ? 'port-busy' : 'bind-failed', (e.code === 'EADDRINUSE' ? 'Port ' + port + ' on ' + b.address + ' is already in use' : 'Could not listen on ' + b.address + ':' + port + ' (' + (e.code || e.message) + ')') + '. The sandbox did not start, and it will not use another port or address. Nothing was changed.', { errno: e.code }); }
          warnings.push(b.address + ':' + port + ' could not be bound (' + (e.code || e.message) + '); skipped (optional)'); log.warn('optional bind ' + b.address + ':' + port + ' failed: ' + (e.code || e.message));
        }
      }
      if (!servers.length) throw refuse('bind-failed', 'No address could be bound. Nothing was started.');
      if (!o.noState) writeState(fs, home, env, { schema: 1, env, pid: process.pid, token, port, listening, startedAt, state: 'running' }, api);
      log.info('sandbox listening on ' + listening.join(', '));
      return { listening: listening.slice(), warnings: warnings.slice() };
    },
    stop(opts) {
      if (stopped) return stopped;
      const timeoutMs = (opts && opts.timeoutMs) || 10000;
      stopping = true;
      stopped = (async () => {
        const closed = servers.map(s => new Promise(r => s.close(() => r())));
        const sweep = setInterval(() => servers.forEach(s => s.closeIdleConnections && s.closeIdleConnections()), 25);
        const force = setTimeout(() => { servers.forEach(s => s.closeAllConnections && s.closeAllConnections()); sockets.forEach(s => s.destroy()); log.warn('shutdown: closed connections still open after ' + timeoutMs + ' ms'); }, timeoutMs);
        await Promise.all(closed); clearInterval(sweep); clearTimeout(force);
        try { if (!o.noState) writeState(fs, home, env, { schema: 1, env, pid: process.pid, port, listening, startedAt, state: 'stopped', stoppedAt: new Date().toISOString() }, api); } catch (e) { /* best effort */ }
        log.info('sandbox stopped');
      })();
      return stopped;
    }
  };
  async function closeAll() { await Promise.all(servers.map(s => new Promise(r => s.close(() => r())))); servers = []; listening = []; }
  return engine;
}

/* ---------------------------------------------------------------- probing and conflicts */
/* Ask an address who is there. { kind: free | ours | foreign | unresponsive | error } */
function probe(address, port, hostHeader, timeoutMs) {
  return new Promise(resolve => {
    const req = http.request({ host: address, port, path: '/__ws/identity', method: 'GET', headers: { host: hostHeader }, agent: false, timeout: timeoutMs || 1500 }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', c => { if (body.length < 4096) body += c; });
      res.on('end', () => { try { const j = JSON.parse(body); if (res.statusCode === 200 && j && j.app === APP) return resolve({ kind: 'ours', env: j.env, build: j.build, pid: j.pid, startedAt: j.startedAt }); } catch (e) { /* not ours */ } resolve({ kind: 'foreign', status: res.statusCode }); });
    });
    req.on('timeout', () => { req.destroy(); resolve({ kind: 'unresponsive' }); });
    req.on('error', e => resolve(e.code === 'ECONNREFUSED' ? { kind: 'free' } : { kind: 'error', code: e.code || e.message }));
    req.end();
  });
}

/* Who holds a port? Windows: signed system tools only (netstat, tasklist). Elsewhere: unknown. Never acts on the answer. */
function describeHolder(port, exec, platform) {
  platform = platform || process.platform;
  if (platform !== 'win32' || !exec) return null;
  try {
    const L = require('../../launch0/lib.js');
    const hit = L.parseNetstat(exec('netstat', ['-ano'])).filter(l => l.port === port)[0];
    if (!hit) return null;
    const names = L.parseTasklist(exec('tasklist', ['/FO', 'CSV', '/NH']));
    return { pid: hit.pid, image: names[hit.pid] || null, address: hit.address };
  } catch (e) { return null; }
}

/* Start the sandbox, or say exactly why not. Never kills a process, never changes address or port, binds nothing on refusal.
   -> { status: 'started', engine } | { status: 'reused', ... } | { status: 'refused'|'conflict', code, message } */
async function startSandbox(o) {
  const fs = o.fs || require('fs'), api = o.pathApi || nodePath, cfg = o.cfg, home = o.home, sb = cfg.environments.sandbox, log = o.log || { info() {}, warn() {}, error() {} };
  const port = o.port === undefined ? sb.port : o.port, binds = o.binds || sb.bind, nets = (o.nets || (() => os.networkInterfaces()))();
  const hostFor = b => (b.address.indexOf(':') >= 0 ? '[' + b.address + ']' : b.address) + ':' + port;
  const built = B.resolveBuild(fs, cfg, home, 'sandbox', api);
  if (!built.ok) return { status: 'refused', code: built.code, message: built.message + (built.code === 'no-pointer' ? ' Import a build and choose it first ("builds import <folder> --use").' : '') + ' The sandbox did not start.' };
  const missing = binds.filter(b => b.required && !isAssigned(b.address, nets));
  if (missing.length) return { status: 'refused', code: 'address-not-assigned', message: 'This computer does not have the address ' + missing.map(b => b.address).join(', ') + ' right now (it has: ' + (currentAddresses(nets).join(', ') || 'none') + '). The sandbox did not start. It will not use any other address, host name or port; nothing was bound.' };
  for (const b of binds) {
    if (!isAssigned(b.address, nets)) continue;
    const p = await probe(b.address, port, hostFor(b), o.probeTimeoutMs);
    if (p.kind === 'ours') {
      if (p.env !== 'sandbox') return { status: 'refused', code: 'other-environment', message: 'Port ' + port + ' on ' + b.address + ' is already answered by a Writing Studio launcher for the "' + p.env + '" environment (pid ' + p.pid + '). That is a configuration error; nothing was started or stopped.' };
      return { status: 'reused', pid: p.pid, build: p.build, startedAt: p.startedAt, address: b.address, port, message: 'The sandbox is already running (pid ' + p.pid + ', build ' + p.build + '). Nothing was started; no second instance.' };
    }
    if (p.kind === 'foreign' || p.kind === 'unresponsive') {
      if (!b.required) { log.warn('optional ' + b.address + ':' + port + ' is held by something else; skipped'); continue; }
      const holder = describeHolder(port, o.exec, o.platform);
      return { status: 'conflict', code: 'port-busy', address: b.address, port, holder, message: 'Port ' + port + ' on ' + b.address + ' is already in use by ' + (holder ? (holder.image || 'a program') + ' (pid ' + holder.pid + ')' : 'another program (it could not be identified)') + ', and it is not the Writing Studio sandbox. The sandbox did not start. Nothing was stopped, killed or changed, and no other port was tried. Close that program yourself, then start again.' };
    }
  }
  const engine = createEngine(Object.assign({}, o, { fs, cfg, home, nets: () => nets, log }));
  try { const r = await engine.start(); return { status: 'started', engine, listening: r.listening, warnings: r.warnings, build: built.build, token: engine.token }; }
  catch (e) { if (e.refusal) return { status: e.code === 'port-busy' ? 'conflict' : 'refused', code: e.code, message: e.message }; throw e; }
}

/* Ask a running instance to stop (token from its state file), then wait until its address is free. */
async function stopSandbox(o) {
  const fs = o.fs || require('fs'), api = o.pathApi || nodePath, cfg = o.cfg, home = o.home, sb = cfg.environments.sandbox, port = o.port === undefined ? sb.port : o.port;
  const st = readState(fs, home, 'sandbox', api), b = (o.binds || sb.bind)[0], host = (b.address.indexOf(':') >= 0 ? '[' + b.address + ']' : b.address) + ':' + port;
  const p = await probe(b.address, port, host, o.probeTimeoutMs);
  if (p.kind === 'free') {
    if (st && st.state === 'running') { try { writeState(fs, home, 'sandbox', Object.assign({}, st, { state: 'stopped', note: 'recorded stopped: the process was gone (not shut down cleanly)', stoppedAt: new Date().toISOString() }), api); } catch (e) { /* best effort */ } return { status: 'stale', message: 'The sandbox was not running; a previous run had not shut down cleanly (recorded as stopped).' }; }
    return { status: 'not-running', message: 'The sandbox is not running.' };
  }
  if (p.kind !== 'ours' || p.env !== 'sandbox') return { status: 'refused', message: 'What is listening on port ' + port + ' is not the Writing Studio sandbox, so nothing was stopped.' };
  if (!st || st.pid !== p.pid || !st.token) return { status: 'refused', message: 'The sandbox is running (pid ' + p.pid + ') but its state record does not match, so it was not stopped from here. Close its console window.' };
  await new Promise(resolve => { const r = http.request({ host: b.address, port, path: '/__ws/shutdown', method: 'POST', headers: { host, 'x-ws-token': st.token }, agent: false, timeout: 3000 }, res => { res.resume(); res.on('end', resolve); }); r.on('error', resolve); r.on('timeout', () => { r.destroy(); resolve(); }); r.end(); });
  const until = Date.now() + (o.waitMs || 12000);
  for (;;) { const q = await probe(b.address, port, host, 500); if (q.kind === 'free') return { status: 'stopped', message: 'The sandbox stopped and the port is free.' }; if (Date.now() > until) return { status: 'timeout', message: 'The sandbox was asked to stop but is still answering.' }; await new Promise(r => setTimeout(r, 100)); }
}

module.exports = { APP, isAssigned, currentAddresses, createEngine, probe, describeHolder, startSandbox, stopSandbox, readState, writeState, stateFile, pidAlive };
