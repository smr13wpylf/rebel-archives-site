/* Imported chapters cannot make the browser contact anyone (D-018): a remote
   picture is not fetched, so opening a chapter never tells a stranger's server
   that you did. Pictures embedded in the chapter are unaffected, and the
   original address stays in the stored text.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/privacy.browser.js */
const H = require('./helpers.js');
const F = require('../fixtures/hostile-chapters.js');
const { book, ch, P } = require('../fixtures/synthetic-libraries.js');

// A real, decodable 1x1 picture (the fixtures' shorter GIF is only a string stand-in).
const PICTURE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const REMOTE = ['https://tracker.invalid/pixel.png', 'http://tracker.invalid/plain.png', '//tracker.invalid/relative-scheme.png', 'https://tracker.invalid/a.png?srcset'];
const content = P('Before.') + REMOTE.map(u => '<img src="' + u + '" alt="remote">').join('') +
  '<img srcset="' + REMOTE[3] + ' 1x" alt="remote srcset">' + '<img src="' + PICTURE + '" alt="embedded">' + '<div style="background:url(' + REMOTE[0] + ')">styled</div>' + P('After.');
const lib = { version: 1, settings: { theme: null }, books: [ book('bk-priv', 'Privacy Book', [ch('p1', 'Pictures', content), ch('p2', 'Second', P('Other words.'))]) ] };

(async () => {
  const t = await H.start(), page = t.page;
  // Chromium reports a CSP-blocked request to DevTools as attempted-then-failed (reported as failed with reason csp).
  // What matters is whether any request to the remote host actually went out, i.e. was not blocked.
  const seen = [];
  page.on('request', r => { if (/tracker\.invalid/.test(r.url())) seen.push(r); });
  const contacted = { get length() { return this.list().length; }, list: () => seen.filter(r => !(r.failure() && /csp/i.test(r.failure().errorText))).map(r => r.url()), join: sep => contacted.list().join(sep) };
  await t.open(lib);

  H.section('opening and editing a chapter with remote pictures');
  await page.locator('.book-card', { hasText: 'Privacy Book' }).click(); await page.waitForSelector('#editor');
  await page.locator('#chapter-list > *').first().click();
  await page.waitForTimeout(800);
  H.ok(contacted.length === 0, 'no request reached the remote host' + (contacted.length ? ': ' + contacted.join(', ') : '') + '  (' + seen.length + ' attempts, all refused by the policy)');
  H.ok(seen.length >= 3, 'the policy was actually exercised: ' + seen.length + ' remote requests were attempted and blocked');
  H.ok(await page.locator('#editor img').count() === REMOTE.length + 2, 'the pictures are still in the chapter (' + (REMOTE.length + 2) + ' img elements)');
  const embedded = await page.locator('#editor img[alt=embedded]').evaluate(i => ({ w: i.naturalWidth, src: i.getAttribute('src') }));
  H.ok(embedded.w > 0 && embedded.src === PICTURE, 'the embedded picture renders');
  H.ok(t.csp.some(m => /img-src/.test(m)), 'the browser reported the refused requests (img-src)');
  await page.locator('#editor p').first().click(); await page.keyboard.press('End'); await page.keyboard.type(' edited'); await page.waitForTimeout(1500);
  const stored = JSON.parse(await t.readDB()).books[0].chapters[0].content;
  H.ok(REMOTE.every(u => stored.includes('src="' + u + '"')) && stored.includes(PICTURE) && stored.includes(' edited'), 'after an edit and save, every original address and the embedded picture are still in the stored text');
  H.ok(contacted.length === 0, 'and still no request reached it');

  H.section('the other places chapter HTML is shown');
  await page.click('#btn-find'); await page.check('#find-book'); await page.fill('#find-input', 'words'); await page.waitForTimeout(500);
  await page.click('#btn-back').catch(() => {});
  await t.choose('copy.json', JSON.stringify(lib));
  await t.mode('merge').catch(() => {});
  const cmp = page.locator('button', { hasText: 'Compare text' }).first();
  if (await cmp.count()) await cmp.click();
  await page.waitForTimeout(500);
  H.ok(contacted.length === 0, 'search, import preview and side-by-side text contacted no one');
  await page.click('#import-cancel').catch(() => {});

  H.ok(t.errors.filter(e => !/Failed to load resource/.test(e)).length === 0, 'no application errors');
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
