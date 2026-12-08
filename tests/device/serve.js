/* A tiny static server for testing on another device, e.g. an iPad on the same
   Wi-Fi as your laptop.   node tests/device/serve.js [port]
   No dependencies.

   Why it isolates your real work: browser storage belongs to an origin
   (scheme + host + port). This serves from an address of its own, e.g.
   http://192.168.1.20:8080, so everything saved there is separate from the
   live site and from anything else on that device. Nothing here can read or
   write your real library.

   It serves only the app's files, the device check page, and the synthetic
   files from make-sample.js (matched by exact name). Docs, tests,
   fixtures and anything else in the repository are refused. Over plain HTTP the
   page is not a "secure context", so the service worker is not registered and a
   few APIs are missing; IndexedDB, which is what is being tested, works. */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const ALLOWED = [/^\/$/, /^\/index\.html$/, /^\/manifest\.webmanifest$/, /^\/sw\.js$/, /^\/css\/[\w.-]+$/, /^\/js\/[\w.-]+\.js$/, /^\/icons\/[\w.-]+$/,
  /^\/tests\/device\/[\w.-]+\.(html|js)$/, /^\/tests\/fixtures\/scale-library\.js$/, /^\/tests\/device\/out\/synthetic-\d+mb\.json$/];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function handler(req, res) {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = url === '/' ? '/index.html' : url;
  const target = path.resolve(ROOT, '.' + file);
  const allowed = ALLOWED.some(r => r.test(url)) && target.startsWith(ROOT + path.sep);
  if (!allowed || !fs.existsSync(target) || !fs.statSync(target).isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(target)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(target).pipe(res);
}

function start(port, host) {
  return new Promise(resolve => { const s = http.createServer(handler); s.listen(port, host, () => resolve(s)); });
}

module.exports = { start, handler };

if (require.main === module) {
  const port = Number(process.argv[2]) || 8080;
  start(port, '0.0.0.0').then(() => {
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log('Serving the app for device testing. Open on the device:\n');
    (ips.length ? ips : ['localhost']).forEach(ip => {
      console.log('  device check page   http://' + ip + ':' + port + '/tests/device/device-check.html');
      console.log('  the app, new storage http://' + ip + ':' + port + '/index.html?storage=v2');
    });
    console.log('\nThese addresses have storage of their own: your real library is not reachable from them.');
    console.log('Press Ctrl+C to stop.');
  });
}
