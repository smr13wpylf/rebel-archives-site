/* LAUNCH-1a: the launcher's log. Ports, build ids, file names and errors only: never library data or manuscript text (the engine never
   reads any). Best effort: a log that cannot be written never stops an operation. Capped, because nothing is ever deleted or rotated away. */
'use strict';
const nodePath = require('path');
const CAP = 5 * 1024 * 1024;

function createLogger(fs, home, o) {
  o = o || {}; const api = o.pathApi || nodePath, now = o.now || (() => new Date());
  let ready = false, full = false;
  function write(level, msg) {
    try {
      if (full) return;
      const dir = api.join(home, 'logs'), file = api.join(dir, 'launcher.log');
      if (!ready) { try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return; } ready = true; }
      let size = 0; try { size = fs.statSync(file).size; } catch (e) { /* new */ }
      if (size > CAP) { full = true; fs.appendFileSync(file, now().toISOString() + ' WARN log is full (5 MB); further lines are not written. It is never deleted automatically.\n'); return; }
      const clean = String(msg).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 500);
      fs.appendFileSync(file, now().toISOString() + ' ' + level + ' ' + clean + '\n');
    } catch (e) { /* never throws */ }
  }
  return { info: m => write('INFO', m), warn: m => write('WARN', m), error: m => write('ERROR', m) };
}
module.exports = { createLogger };
