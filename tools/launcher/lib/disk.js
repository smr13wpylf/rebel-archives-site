/* LAUNCH-1a: disk-space preflight. Always asked of the volume that will actually receive the files (the configured destination, e.g. an SD card),
   never of the system drive by default. If the number cannot be read, the answer is "no" (fail safe). Nothing is ever deleted to make room. */
'use strict';

function roundUp(n, c) { return Math.ceil(n / c) * c; }

/* sizes: array of file sizes to be written. Each file occupies whole clusters; the margin is the larger of a fixed amount and a percentage. */
function estimate(sizes, disk) {
  const payload = sizes.reduce((n, s) => n + roundUp(Math.max(s, 1), disk.clusterBytes), 0);
  const margin = Math.max(disk.marginBytes, Math.ceil(payload * disk.marginPercent / 100));
  return { payload, margin, required: payload + margin };
}

function freeSpace(fs, dir) {
  try {
    const s = fs.statfsSync(dir), free = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(free) && free >= 0 ? { ok: true, free } : { ok: false, reason: 'the volume reported no usable number' };
  } catch (e) { return { ok: false, reason: e.code || e.message }; }
}

const mb = n => (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB';
const gb = n => (n / 1073741824).toFixed(2) + ' GB';
const human = n => n >= 1073741824 ? gb(n) : mb(n);

/* -> { ok, code, free, required, payload, margin, message } */
function preflight(fs, dir, sizes, disk) {
  const est = estimate(sizes, disk), f = freeSpace(fs, dir);
  if (!f.ok) return Object.assign({ ok: false, code: 'unreadable', free: null, message: 'The free space of ' + dir + ' could not be read (' + f.reason + '), so nothing was written. Needed about ' + human(est.required) + '.' }, est);
  if (f.free < est.required) return Object.assign({ ok: false, code: 'insufficient', free: f.free, message: 'Not enough free space on the volume holding ' + dir + ': this needs about ' + human(est.required) + ' (' + human(est.payload) + ' of files plus a ' + human(est.margin) + ' safety margin) and ' + human(f.free) + ' is free; ' + human(est.required - f.free) + ' more is needed. Nothing was written and nothing was deleted to make room.' }, est);
  return Object.assign({ ok: true, code: 'ok', free: f.free, message: 'Space check passed on the volume holding ' + dir + ': needs about ' + human(est.required) + ', ' + human(f.free) + ' free.' }, est);
}

module.exports = { estimate, freeSpace, preflight, human };
