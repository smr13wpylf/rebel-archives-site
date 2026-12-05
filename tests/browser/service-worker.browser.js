/* Service worker + Content-Security-Policy + offline, over http://127.0.0.1.
   Chromium treats localhost as a secure context, so this exercises the same
   code path as https: registration under the page policy, install, caching of
   every shell file, and loading with the network gone. It is NOT Safari, NOT a
   real HTTPS origin and NOT the installed Home Screen app (D-016 still wants
   one look on the real origin). Run:  NODE_PATH=$(npm root -g) node tests/browser/service-worker.browser.js */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const server = require('../device/serve.js');
const { left } = require('../fixtures/synthetic-libraries.js');

const REPO = path.resolve(__dirname, '..', '..');

(async () => {
  const sw = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
  const shell = [...sw.match(/var SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1].replace(/^\.\//, '')).filter(Boolean);
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/pages.yml'), 'utf8');

  H.section('shell list agrees with the files and the deploy allowlist');
  H.ok(shell.length > 5, 'parsed ' + shell.length + ' shell entries');
  const missing = shell.filter(f => f !== '' && !fs.existsSync(path.join(REPO, f)));
  H.ok(missing.length === 0, 'every shell file exists' + (missing.length ? ': ' + missing : ''));
  const unpublished = shell.filter(f => {
    const top = f.split('/')[0];
    return f.includes('/') ? !new RegExp('for d in [^\\n]*\\b' + top + '\\b').test(workflow) : !new RegExp('for f in [^\\n]*\\b' + f.replace('.', '\\.') + '\\b').test(workflow);
  });
  H.ok(unpublished.length === 0, 'every shell file is in the deploy allowlist' + (unpublished.length ? ': ' + unpublished : ''));
  const scripts = [...fs.readFileSync(path.join(REPO, 'index.html'), 'utf8').matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1]);
  H.ok(scripts.every(s => shell.includes(s)), 'every script index.html loads is in the shell: ' + scripts.join(', '));

  const srv = await server.start(0, '127.0.0.1');
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const t = await H.start(), page = t.page;
  const failed = [];
  // KNOWN, OPEN: <link rel="apple-touch-icon" href="icons/icon-192.png"> is a same-origin image and the
  // page policy (img-src data: blob:, D-018) refuses it in Chromium. Whether iOS Safari applies the page
  // policy to the Home Screen icon is UNVERIFIED (DEVICE_TESTING.md §H). Anything else still fails.
  const knownIcon = m => /icons\/icon-192\.png/.test(m) && /img-src/.test(m);
  const unexpectedCsp = () => t.csp.filter(m => !knownIcon(m));
  page.on('requestfailed', r => failed.push(r.url() + ' ' + (r.failure() || {}).errorText));

  H.section('registers and installs under the page policy');
  await page.goto(origin + '/index.html');
  await t.seed(left);
  await page.reload(); await page.waitForSelector('.book-card');
  const state = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return { active: !!reg.active, scope: reg.scope };
  });
  H.ok(state.active, 'service worker active (scope ' + state.scope + ')');
  const cached = await page.evaluate(async () => {
    const names = await caches.keys(); const out = { names, urls: [] };
    for (const n of names) out.urls = out.urls.concat((await (await caches.open(n)).keys()).map(r => new URL(r.url).pathname));
    return out;
  });
  H.ok(cached.names.length === 1 && /^rebel-archives-v\d+$/.test(cached.names[0]), 'exactly one cache, current version: ' + cached.names);
  const notCached = shell.filter(f => !cached.urls.includes('/' + f) && !(f === '' && cached.urls.includes('/')));
  H.ok(notCached.length === 0, 'every shell file is cached' + (notCached.length ? ' — missing: ' + notCached : ''));
  H.ok(unexpectedCsp().length === 0, 'no Content-Security-Policy violations beyond the known apple-touch-icon one' + (unexpectedCsp().length ? ': ' + unexpectedCsp().join(' | ') : ''));
  H.ok(await page.evaluate(() => /^data:image\/png/.test(document.querySelector('link[rel=icon]').getAttribute('href'))), 'the tab icon is embedded, so the policy cannot refuse it');
  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ') : ''));
  const badFail = failed.filter(u => !/icons\/icon-192\.png csp/.test(u));
  H.ok(badFail.length === 0, 'no failed requests beyond the known icon' + (badFail.length ? ': ' + badFail.join(' | ') : ''));

  H.section('loads and shows the library with the network gone');
  const before = await t.readDB();
  await page.reload(); await page.waitForSelector('.book-card');           // controlled by the worker now
  H.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'page is controlled by the worker');
  await new Promise(r => srv.close(r));                                    // server really gone
  await page.context().setOffline(true);
  await page.reload(); await page.waitForSelector('.book-card', { timeout: 15000 });
  H.ok(await t.cards() === left.books.length, 'offline: all ' + left.books.length + ' books listed');
  H.ok(await t.readDB() === before, 'offline: stored library byte-identical');
  await page.locator('.book-card:not(.book-card-new)').first().click();
  const ed = page.locator('[contenteditable=true]').first();
  await ed.click(); await page.keyboard.type(' offline-edit'); await page.waitForTimeout(1500);
  await page.reload(); await page.waitForSelector('[contenteditable=true]');   // reload stays on the open book
  H.ok(/offline-edit/.test(await t.readDB()), 'offline: an edit saves and survives a reload');
  H.ok(unexpectedCsp().length === 0 && t.errors.length === 0, 'offline: still no new policy violations or console errors' + ((t.errors.concat(unexpectedCsp())).length ? ': ' + t.errors.concat(unexpectedCsp()).join(' | ') : ''));

  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
