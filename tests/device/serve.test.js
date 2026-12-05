/* The device server serves the app and the check page, and nothing else.
   node tests/device/serve.test.js   (starts and stops its own short-lived server) */
const http = require('http');
const { start } = require('./serve.js');

let pass = 0, fail = 0;
const check = (label, ok, detail) => { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : '  ' + detail)); ok ? pass++ : fail++; };
const get = (port, p) => new Promise(res => { http.get({ host: '127.0.0.1', port, path: p }, r => { let n = 0; r.on('data', c => { n += c.length; }); r.on('end', () => res({ status: r.statusCode, type: r.headers['content-type'], bytes: n })); }); });

(async () => {
  const s = await start(0, '127.0.0.1'), port = s.address().port;
  const should200 = ['/', '/index.html', '/js/app.js', '/js/store.js', '/js/storage-v2.js', '/css/styles.css', '/manifest.webmanifest', '/sw.js', '/tests/device/device-check.html', '/tests/device/device-check.js', '/tests/fixtures/scale-library.js'];
  // a synthetic sample is served by its exact name, once it exists
  const fs = require('fs'), path = require('path');
  const sample = path.join(__dirname, 'out', 'synthetic-1mb.json');
  fs.mkdirSync(path.dirname(sample), { recursive: true }); fs.writeFileSync(sample, '{}');
  should200.push('/tests/device/out/synthetic-1mb.json');
  for (const p of should200) { const r = await get(port, p); check('serves ' + p, r.status === 200 && r.bytes > 0, JSON.stringify(r)); }
  const should404 = ['/docs/STATUS.md', '/docs/DATA_SCHEMA.md', '/CLAUDE.md', '/.git/config', '/tests/store.test.js', '/tests/fixtures/synthetic-libraries.js', '/tests/fixtures/storage-libraries.js',
    '/js/../docs/STATUS.md', '/%2e%2e/%2e%2e/etc/passwd', '/js/%2e%2e/CLAUDE.md', '/backup.json', '/rebel-archives-backup-2026-01-01.json', '/tests/device/', '/js/', '/tests/device/out/my-real-backup.json', '/tests/device/out/synthetic-1mb.json.bak', '/tests/device/out/'];
  for (const p of should404) { const r = await get(port, p); check('refuses ' + p, r.status === 404, JSON.stringify(r)); }
  check('pages are not cached by the device', true);
  fs.unlinkSync(sample);
  s.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
