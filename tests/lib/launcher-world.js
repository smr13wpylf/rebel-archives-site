/* Shared helpers for the LAUNCH-1a tests: synthetic worlds (a fake app folder, a launcher home, "removable" storage), a file-system wrapper that
   records writes and can fail at the Nth mutating call, and a free-port finder. Synthetic data only. */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), nodeCrypto = require('crypto');

const roots = [];
function tmp(label) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-l1a-' + (label || 'x') + '-')); roots.push(d); return d; }

/* a minimal but valid app folder, plus things that must NOT be imported */
function makeSource(o) {
  o = o || {}; const dir = path.join(tmp('src'), o.name || 'rebel-archives-site-' + '0123456789abcdef0123456789abcdef01234567');
  const w = (rel, text) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w('index.html', '<!DOCTYPE html><html><head><title>Synthetic</title></head><body>hello</body></html>');
  w('sw.js', "var CACHE_VERSION = '" + (o.cache || 'rebel-archives-v1') + "';\n");
  w('manifest.webmanifest', '{"name":"x"}');
  w('js/app.js', 'var a = ' + (o.variant || 1) + ';'); w('css/styles.css', 'body{}'); w('icons/icon-192.png', 'PNG');
  if (o.big) w('js/big.js', '/*' + 'x'.repeat(o.big) + '*/');
  w('docs/STATUS.md', 'must not be imported'); w('tests/run-all.js', 'must not be imported'); w('backup-library.json', '{"private":"must not be imported"}'); w('.git/config', 'nope'); w('js/nested/deep.js', 'nope');
  return dir;
}

/* fs with every mutating call counted; failAt = throw EIO (or run onFail) at that call; `written` lists the paths written */
const MUTATORS = ['mkdirSync', 'openSync', 'writeSync', 'fsyncSync', 'closeSync', 'renameSync', 'writeFileSync', 'appendFileSync'];
function wrapFs(real, o) {
  o = o || {}; const w = Object.assign({}, real); const st = { count: 0, written: [], failAt: o.failAt === undefined ? -1 : o.failAt, onFail: o.onFail, statfs: o.statfs, calls: [] };
  MUTATORS.forEach(m => {
    w[m] = function () {
      const a = Array.prototype.slice.call(arguments);
      if (m === 'openSync' && !/[wa]|\+/.test(String(a[1] || 'r'))) return real[m].apply(real, a);                    // a read
      if (m === 'writeSync' || m === 'fsyncSync' || m === 'closeSync') { if (m === 'closeSync' && st.failAt === st.count) { /* let closes through when failing */ } }
      st.count++; if (typeof a[0] === 'string') { st.written.push(m === 'renameSync' ? a[1] : a[0]); st.calls.push(m + ' ' + a[0]); }
      if (st.failAt >= 0 && st.count === st.failAt + 1) { if (st.onFail) st.onFail(m, a); const e = new Error('simulated ' + (o.code || 'EIO') + ' in ' + m); e.code = o.code || 'EIO'; throw e; }
      return real[m].apply(real, a);
    };
  });
  if (o.statfs) w.statfsSync = p => o.statfs(p);
  w._st = st; return w;
}

function freePort() { return new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); }
const sha = b => nodeCrypto.createHash('sha256').update(b).digest('hex');
function cleanup() { roots.forEach(d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* temp */ } }); }   // test code removes only the temp folders it created itself

module.exports = { tmp, makeSource, wrapFs, MUTATORS, freePort, sha, roots, cleanup, fs, path };
