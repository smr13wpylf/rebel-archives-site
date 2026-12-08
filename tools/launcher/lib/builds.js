/* LAUNCH-1a: the build store and the pointers.
   A build is a folder of the app's published files plus build.json (a manifest with the size and SHA-256 of every file), kept under the
   configured builds location (which may be on another volume). A pointer says which build an environment serves. Rules:
     - import copies only the published allowlist (what pages.yml publishes); anything else in the source folder is ignored, never copied
     - the destination volume is checked for space BEFORE anything is written; the location's marker is checked first
     - files are written into a ".partial-" folder, read back and re-hashed, and only then renamed into place; a ".partial-" folder is never served
     - there is NO delete in this module or anywhere in the launcher: a failed import leaves its partial folder (listed as incomplete)
     - pointers are replaced by write-temp, flush, rename, so a pointer is always the old one or the new one, never half of either
     - pointers live in the launcher's own (internal) folder, so they stay readable when the builds volume is unplugged */
'use strict';
const nodeCrypto = require('crypto');
const nodePath = require('path');
const V = require('./volume.js');
const D = require('./disk.js');

const REQUIRED = ['index.html', 'sw.js', 'manifest.webmanifest', 'js/app.js', 'css/styles.css'];
const ALLOW = [/^index\.html$/, /^sw\.js$/, /^manifest\.webmanifest$/, /^css\/[\w.-]+$/, /^js\/[\w.-]+\.js$/, /^icons\/[\w.-]+$/];
const isAllowed = rel => ALLOW.some(r => r.test(rel));
const PARTIAL = '.partial-';
const sha256 = buf => nodeCrypto.createHash('sha256').update(buf).digest('hex');
const refuse = (code, message) => V.refusal(code, message);

function cacheVersion(text) { const m = /CACHE_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(String(text || '')); return m ? m[1] : null; }
function commitOf(srcDir, given, api) {
  if (given) { if (!/^[0-9a-f]{7,40}$/i.test(given)) throw refuse('bad-commit', '--commit must be 7 to 40 hexadecimal characters'); return given.slice(0, 7).toLowerCase(); }
  const base = (api || nodePath).basename(srcDir), m = /(?:^|[-_.])([0-9a-f]{40})$/i.exec(base) || /-([0-9a-f]{7,10})$/i.exec(base);
  return m ? m[1].slice(0, 7).toLowerCase() : 'nocommit';
}

/* the allowlisted files of an extracted app folder, as { rel, abs, size } (symlinks and anything unexpected are refused) */
function scanSource(fs, srcDir, api) {
  api = api || nodePath;
  let st; try { st = fs.lstatSync(srcDir); } catch (e) { throw refuse('source-missing', 'The folder ' + srcDir + ' cannot be read (' + (e.code || 'error') + '). Nothing was changed.'); }
  if (!st.isDirectory()) throw refuse('source-not-folder', srcDir + ' is not a folder. Nothing was changed.');
  const out = [];
  const add = rel => {
    const abs = api.join(srcDir, ...rel.split('/'));
    let s; try { s = fs.lstatSync(abs); } catch (e) { return; }
    if (s.isSymbolicLink()) throw refuse('source-symlink', rel + ' is a link; links are not followed or copied. Nothing was changed.');
    if (!s.isFile()) return;
    if (!isAllowed(rel)) return;
    out.push({ rel, abs, size: s.size });
  };
  ['index.html', 'sw.js', 'manifest.webmanifest'].forEach(add);
  ['css', 'js', 'icons'].forEach(d => {
    let ents; try { ents = fs.readdirSync(api.join(srcDir, d), { withFileTypes: true }); } catch (e) { return; }
    ents.forEach(e => { if (e.isSymbolicLink()) throw refuse('source-symlink', d + '/' + e.name + ' is a link; links are not followed or copied. Nothing was changed.'); if (e.isFile()) add(d + '/' + e.name); });
  });
  const have = {}; out.forEach(f => { have[f.rel] = 1; });
  const missing = REQUIRED.filter(r => !have[r]);
  if (missing.length) throw refuse('source-incomplete', 'This folder is not an app build: missing ' + missing.join(', ') + '. Nothing was changed.');
  out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  return out;
}

function writeFileDurably(fs, file, buf) {
  const fd = fs.openSync(file, 'wx');
  try { fs.writeSync(fd, buf, 0, buf.length, 0); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/* Import an extracted app folder as a new build. opts: { fs, cfg, srcDir, commit, now, pathApi, pid }. Returns { id, dir, existing, bytes, files, space }. */
function importBuild(opts) {
  const fs = opts.fs, cfg = opts.cfg, api = opts.pathApi || nodePath, now = (opts.now || (() => new Date()))();
  const root = cfg.roots.builds.path;
  const vr = V.verifyRoot(fs, root, 'builds', cfg.roots.builds.volumeId, api);
  if (!vr.ok) throw refuse('storage-' + vr.code, vr.message);
  const files = scanSource(fs, opts.srcDir, api);
  const commit = commitOf(opts.srcDir, opts.commit, api);
  const pre = D.preflight(fs, root, files.map(f => f.size).concat([2048]), cfg.disk);       // 2048: build.json
  if (!pre.ok) { const e = refuse('space-' + pre.code, pre.message); e.space = pre; throw e; }

  const entries = files.map(f => { const buf = fs.readFileSync(f.abs); return { rel: f.rel, buf, size: buf.length, sha256: sha256(buf) }; });
  const sw = entries.filter(e => e.rel === 'sw.js')[0];
  const cv = cacheVersion(sw.buf.toString('utf8'));
  if (!cv) throw refuse('source-no-cache-version', 'sw.js has no CACHE_VERSION, so this is not a build the launcher can identify. Nothing was changed.');
  const content = sha256(Buffer.from(entries.map(e => e.rel + ' ' + e.sha256).join('\n'))).slice(0, 8);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');
  const id = stamp + '-' + commit + '-' + content;
  const finalDir = api.join(root, id);
  if (exists(fs, finalDir)) {
    const v = verifyBuild(fs, finalDir, api);
    if (v.ok) return { id, dir: finalDir, existing: true, bytes: entries.reduce((n, e) => n + e.size, 0), files: entries.length, space: pre };
    throw refuse('build-exists-damaged', 'A build named ' + id + ' already exists but does not verify (' + v.problems[0] + '). It was not replaced.');
  }
  const manifest = { schema: 1, id, commit, cacheVersion: cv, createdAt: now.toISOString(), sourceName: api.basename(opts.srcDir).replace(/[^\w.-]/g, '_').slice(0, 80), totalBytes: entries.reduce((n, e) => n + e.size, 0), files: entries.map(e => ({ path: e.rel, size: e.size, sha256: e.sha256 })) };
  const stage = api.join(root, PARTIAL + id + '-' + nodeCrypto.randomBytes(3).toString('hex'));
  try {
    fs.mkdirSync(stage);
    ['css', 'js', 'icons'].forEach(d => { if (entries.some(e => e.rel.indexOf(d + '/') === 0)) fs.mkdirSync(api.join(stage, d)); });
    entries.forEach(e => writeFileDurably(fs, api.join(stage, ...e.rel.split('/')), e.buf));
    writeFileDurably(fs, api.join(stage, 'build.json'), Buffer.from(JSON.stringify(manifest, null, 2)));
    const v = verifyBuild(fs, stage, api);                                   // read back what was just written
    if (!v.ok) throw refuse('verify-failed', 'The files written to ' + stage + ' did not read back correctly (' + v.problems[0] + ').');
    fs.renameSync(stage, finalDir);
  } catch (e) {
    const err = e.refusal ? e : refuse('import-failed', 'The import stopped (' + (e.code || e.message) + '). An incomplete folder may remain at ' + stage + '; it is never served and never deleted by the launcher (remove it by hand if you wish). Existing builds and pointers are untouched.');
    err.partial = stage; throw err;
  }
  return { id, dir: finalDir, existing: false, bytes: manifest.totalBytes, files: entries.length, space: pre };
}

function exists(fs, p) { try { fs.statSync(p); return true; } catch (e) { return false; } }

/* Re-hash a build folder against its manifest. -> { ok, manifest, problems[] } */
function verifyBuild(fs, dir, api) {
  api = api || nodePath;
  const problems = []; let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(api.join(dir, 'build.json'), 'utf8')); } catch (e) { return { ok: false, manifest: null, problems: ['build.json cannot be read'] }; }
  const shapeOk = manifest && manifest.schema === 1 && typeof manifest.id === 'string' && Array.isArray(manifest.files) && manifest.files.length > 0 && manifest.files.every(f => f && isAllowed(String(f.path)) && Number.isInteger(f.size) && /^[0-9a-f]{64}$/.test(f.sha256));
  if (!shapeOk) return { ok: false, manifest: null, problems: ['build.json is not a valid manifest'] };
  manifest.files.forEach(f => {
    let buf; try { buf = fs.readFileSync(api.join(dir, ...f.path.split('/'))); } catch (e) { problems.push(f.path + ' is missing or unreadable'); return; }
    if (buf.length !== f.size) problems.push(f.path + ' has the wrong size');
    else if (sha256(buf) !== f.sha256) problems.push(f.path + ' does not match its recorded hash');
  });
  REQUIRED.forEach(r => { if (!manifest.files.some(f => f.path === r)) problems.push('manifest lacks ' + r); });
  return { ok: problems.length === 0, manifest, problems };
}

/* Light read of the builds location: ids with status, newest first. Does not hash (use verifyBuild). */
function listBuilds(fs, root, cfgKeep, api) {
  api = api || nodePath;
  let ents; try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { throw refuse('storage-missing', 'The builds location ' + root + ' cannot be read (' + (e.code || 'error') + ').'); }
  const out = [];
  ents.forEach(e => {
    if (!e.isDirectory()) return;
    if (e.name.indexOf(PARTIAL) === 0) { out.push({ id: e.name, status: 'incomplete', note: 'left by an import that did not finish; never served; remove by hand if you wish' }); return; }
    let m = null; try { m = JSON.parse(fs.readFileSync(api.join(root, e.name, 'build.json'), 'utf8')); } catch (x) { /* damaged */ }
    out.push(m && m.schema === 1 && m.id === e.name ? { id: e.name, status: 'ok', commit: m.commit, cacheVersion: m.cacheVersion, createdAt: m.createdAt, bytes: m.totalBytes, files: m.files.length } : { id: e.name, status: 'damaged', note: 'no readable build.json' });
  });
  out.sort((a, b) => (a.id < b.id ? 1 : -1));
  let n = 0; out.forEach(b => { if (b.status === 'ok') { n++; b.olderThanKeep = n > cfgKeep; } });
  return out;
}

/* ---------- pointers ---------- */
const POINTER_ENVS = ['sandbox'];                 // the working pointer cannot be written by this engine
function pointerFile(home, env, api) { return (api || nodePath).join(home, 'pointers', env + '.json'); }

function readText(fs, file) {                                   // Windows can refuse a read for a few milliseconds while a rename replaces the file: retry briefly, never loop long
  for (let i = 0; ; i++) {
    try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (i >= 3 || (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES')) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * (i + 1)); }
  }
}

function readPointer(fs, home, env, api) {
  let text; try { text = readText(fs, pointerFile(home, env, api)); } catch (e) { return e.code === 'ENOENT' ? { ok: false, code: 'no-pointer', message: 'No build has been chosen for the ' + env + ' yet.' } : { ok: false, code: 'pointer-unreadable', message: 'The ' + env + ' pointer cannot be read (' + (e.code || 'error') + ').' }; }
  try { const p = JSON.parse(text); if (p && p.schema === 1 && p.env === env && /^[\w.-]+$/.test(p.build || '')) return { ok: true, pointer: p }; } catch (e) { /* damaged */ }
  return { ok: false, code: 'pointer-damaged', message: 'The ' + env + ' pointer is damaged. It is not repaired or guessed at: choose a build again with "builds use <id>". (The previous pointer is kept beside it as ' + env + '.prev.json.)' };
}

function writePointer(fs, home, env, buildId, o) {
  o = o || {}; const api = o.pathApi || nodePath, now = (o.now || (() => new Date()))();
  if (POINTER_ENVS.indexOf(env) < 0) throw refuse('pointer-blocked', 'The ' + env + ' pointer cannot be written by this engine (LAUNCH-1a handles the sandbox only).');
  if (!/^[\w.-]+$/.test(buildId) || buildId.indexOf(PARTIAL) === 0) throw refuse('bad-build-id', 'Not a build id: ' + buildId);
  const dir = api.join(home, 'pointers'); fs.mkdirSync(dir, { recursive: true });
  const file = pointerFile(home, env, api), tmp = file + '.tmp', prev = api.join(dir, env + '.prev.json'), prevTmp = prev + '.tmp';
  const old = readPointer(fs, home, env, api);
  const next = JSON.stringify({ schema: 1, env, build: buildId, previousBuild: old.ok ? old.pointer.build : null, setAt: now.toISOString() }, null, 2);
  fsWrite(fs, tmp, next);                                                       // 1. the new pointer, complete and flushed, under a temporary name
  if (old.ok) { fsWrite(fs, prevTmp, JSON.stringify(old.pointer, null, 2)); fs.renameSync(prevTmp, prev); }   // 2. keep the one being replaced
  fs.renameSync(tmp, file);                                                     // 3. the switch: one atomic rename
  return { build: buildId, previousBuild: old.ok ? old.pointer.build : null };
}
function fsWrite(fs, file, text) { const fd = fs.openSync(file, 'w'); try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }

/* The build an environment serves right now, checked end to end: pointer, builds location (marker), manifest. Read-only. */
function resolveBuild(fs, cfg, home, env, api) {
  api = api || nodePath;
  const p = readPointer(fs, home, env, api);
  if (!p.ok) return { ok: false, code: p.code, message: p.message };
  const root = cfg.roots.builds.path, vr = V.verifyRoot(fs, root, 'builds', cfg.roots.builds.volumeId, api);
  if (!vr.ok) return { ok: false, code: 'storage-' + vr.code, message: vr.message, build: p.pointer.build };
  const dir = api.join(root, p.pointer.build);
  let m = null; try { m = JSON.parse(fs.readFileSync(api.join(dir, 'build.json'), 'utf8')); } catch (e) { return { ok: false, code: e.code === 'ENOENT' ? 'build-missing' : 'build-damaged', message: 'The ' + env + ' build ' + p.pointer.build + ' cannot be read from ' + root + ' (' + (e.code || 'damaged') + '). The pointer was not changed.', build: p.pointer.build }; }
  if (!m || m.schema !== 1 || m.id !== p.pointer.build || !Array.isArray(m.files)) return { ok: false, code: 'build-damaged', message: 'The build ' + p.pointer.build + ' has an invalid manifest. The pointer was not changed.', build: p.pointer.build };
  const files = Object.create(null); m.files.forEach(f => { if (isAllowed(f.path)) files[f.path] = f; });
  return { ok: true, build: m.id, dir, manifest: m, files };
}

module.exports = { REQUIRED, PARTIAL, isAllowed, cacheVersion, commitOf, scanSource, importBuild, verifyBuild, listBuilds, readPointer, writePointer, resolveBuild, pointerFile, sha256 };
