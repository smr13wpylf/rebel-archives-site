/* LAUNCH-1a: knowing that a storage location is the one we set up. Removable storage (an SD card) can disappear, come back under another
   drive letter, or be replaced by a different card at the same letter. A path alone cannot tell these apart, so each data location carries a
   small marker file written when it was set up, and the configuration records that marker's id. Every operation checks it first.
   Failure is always a refusal naming the location and saying that nothing was changed and no other location was used. */
'use strict';
const nodeCrypto = require('crypto');
const nodePath = require('path');
const MARKER = '.writing-studio-volume.json';

/* create the location if its PARENT exists (a missing drive is not conjured up), write the marker if there is none, return its id */
function initRoot(fs, dir, role, api) {
  api = api || nodePath;
  let st = null; try { st = fs.statSync(dir); } catch (e) { /* absent */ }
  if (!st) {
    const parent = api.dirname(dir);
    let ps = null; try { ps = fs.statSync(parent); } catch (e) { /* absent */ }
    if (!ps || !ps.isDirectory()) throw refusal('missing-parent', 'The folder ' + parent + ' does not exist (is the drive connected?), so ' + dir + ' was not created. Nothing was changed.');
    fs.mkdirSync(dir);
  } else if (!st.isDirectory()) throw refusal('not-directory', dir + ' exists but is not a folder. Nothing was changed.');
  const m = readMarker(fs, dir, api);
  if (m.marker) {
    if (m.marker.role !== role) throw refusal('wrong-role', dir + ' was set up for "' + m.marker.role + '", not "' + role + '". Nothing was changed.');
    return m.marker.volumeId;
  }
  if (m.problem === 'damaged') throw refusal('marker-damaged', 'The marker file in ' + dir + ' cannot be read. It is not replaced automatically. Nothing was changed.');
  const marker = { app: 'writing-studio-launcher', role, volumeId: nodeCrypto.randomBytes(16).toString('hex'), created: new Date().toISOString() };
  const fd = fs.openSync(api.join(dir, MARKER), 'wx'); fs.writeSync(fd, JSON.stringify(marker, null, 2)); fs.fsyncSync(fd); fs.closeSync(fd);
  return marker.volumeId;
}

function readMarker(fs, dir, api) {
  api = api || nodePath;
  let text; try { text = fs.readFileSync(api.join(dir, MARKER), 'utf8'); } catch (e) { return { marker: null, problem: e.code === 'ENOENT' ? 'absent' : 'unreadable' }; }
  try { const m = JSON.parse(text); if (m && m.app === 'writing-studio-launcher' && /^[0-9a-f]{32}$/.test(m.volumeId || '') && typeof m.role === 'string') return { marker: m }; } catch (e) { /* damaged */ }
  return { marker: null, problem: 'damaged' };
}

/* -> { ok } or { ok:false, code, message }.  `expectedId` is what the configuration recorded. */
function verifyRoot(fs, dir, role, expectedId, api) {
  const none = ' Nothing was changed and no other location was used.';
  let st; try { st = fs.statSync(dir); } catch (e) { return fail('missing', 'The storage location ' + dir + ' is not available (' + (e.code || 'error') + '). If it is on a removable drive, reconnect it; if the drive now has another letter, the setting has to be changed deliberately.' + none); }
  if (!st.isDirectory()) return fail('not-directory', dir + ' is not a folder.' + none);
  if (!expectedId) return fail('not-set-up', 'The storage location ' + dir + ' has not been set up yet (run "init").' + none);
  const m = readMarker(fs, dir, api);
  if (!m.marker) return fail('no-marker', 'The folder ' + dir + ' exists but is not the storage this launcher was set up with (its marker is ' + (m.problem === 'absent' ? 'missing: a different drive or an empty folder at the same path?' : m.problem) + ').' + none);
  if (m.marker.role !== role) return fail('wrong-role', dir + ' is marked for "' + m.marker.role + '", not "' + role + '".' + none);
  if (m.marker.volumeId !== expectedId) return fail('wrong-volume', 'The folder ' + dir + ' belongs to a different storage than the one in the configuration (different marker id).' + none);
  return { ok: true };
  function fail(code, message) { return { ok: false, code, message }; }
}

function refusal(code, message) { const e = new Error(message); e.code = code; e.refusal = true; return e; }

module.exports = { MARKER, initRoot, readMarker, verifyRoot, refusal };
