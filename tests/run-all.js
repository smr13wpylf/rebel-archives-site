/* Run every suite.   node tests/run-all.js            quick set
                      node tests/run-all.js --scale    also the 156 MB suites (minutes, ~1 GB RAM)
   The Node suites need nothing. The browser suites need Playwright and a
   Chromium: NODE_PATH=$(npm root -g) node tests/run-all.js  (CHROMIUM=/path to override). */
const { spawnSync } = require('child_process');
const path = require('path');

const scale = process.argv.includes('--scale');
const suites = [
  ['node', 'compare.test.js'],
  ['node', 'merge.test.js'],
  ['node', 'store.test.js'],
  ['node', 'generations.test.js'],
  ['node', 'staged.test.js'],
  ['node', 'batch.test.js'],
  ['node', 'backup.test.js'],
  ['node', 'device/serve.test.js'],
  ['node', 'launch0.test.js'],
  ['node', 'launcher.test.js'],
  ['browser', 'browser/smoke.browser.js'],
  ['browser', 'browser/import.browser.js'],
  ['browser', 'browser/bulk-import.browser.js'],
  ['browser', 'browser/docx.browser.js'],
  ['browser', 'browser/batches.browser.js'],
  ['browser', 'browser/auto-import.browser.js'],
  ['browser', 'browser/backup.browser.js'],
  ['browser', 'browser/merge.browser.js'],
  ['browser', 'browser/restore.browser.js'],
  ['browser', 'browser/security.browser.js'],
  ['browser', 'browser/editor-selection.browser.js'],
  ['browser', 'browser/diag.browser.js'],
  ['browser', 'browser/storage-legacy.browser.js'],
  ['browser', 'browser/storage-v2.browser.js'],
  ['browser', 'browser/l0.browser.js'],
  ['browser', 'browser/l0-progress.browser.js'],
  ['browser', 'browser/generations.browser.js'],
  ['browser', 'browser/staged.browser.js'],
  ['browser', 'browser/staged-crash.browser.js'],
  ['browser', 'browser/save-status.browser.js'],
  ['browser', 'browser/privacy.browser.js'],
  ['browser', 'browser/service-worker.browser.js'],
  ['browser', 'browser/device-check.browser.js']
];
if (scale) suites.push(['node', 'merge.scale.test.js'], ['node', 'backup.scale.test.js', ['--max-old-space-size=8192']], ['browser', 'browser/scale.browser.js'], ['browser', 'browser/storage-v2-scale.browser.js'], ['browser', 'browser/auto-import-scale.browser.js'], ['browser', 'browser/backup-scale.browser.js', ['--max-old-space-size=8192']], ['browser', 'browser/staged-scale.browser.js', ['--max-old-space-size=8192']]);

let playwright = true;
try { require.resolve('playwright'); } catch (e) { playwright = false; }

let failed = 0;
suites.forEach(([kind, file, extra]) => {
  if (kind === 'browser' && !playwright) { console.log(`SKIP  ${file}  (Playwright not found; set NODE_PATH)`); return; }
  process.stdout.write(`RUN   ${file} ... `);
  const r = spawnSync('node', (extra || []).concat([path.join(__dirname, file)]), { encoding: 'utf8', maxBuffer: 1 << 28 });
  const last = (r.stdout || '').trim().split('\n').filter(l => /passed/.test(l)).pop() || '(no summary)';
  console.log(r.status === 0 ? 'ok   ' + last : 'FAILED  ' + last);
  if (r.status !== 0) { failed++; console.log((r.stdout || '').split('\n').filter(l => /FAIL/.test(l)).join('\n') + (r.stderr || '')); }
});
console.log(failed ? `\n${failed} suite(s) failed` : '\nall suites passed');
process.exit(failed ? 1 : 0);
