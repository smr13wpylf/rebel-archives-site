/* The local caret diagnostics (?diag=1): off by default, records where the caret
   is at the moments that matter, never records manuscript text, never sends anything.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/diag.browser.js */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const { book, ch } = require('../fixtures/synthetic-libraries.js');

const lib = { version: 1, settings: { theme: null }, books: [ book('b-d', 'Diag Book', [ch('c1', 'One', '<p>First paragraph with words.</p><p>Second paragraph, the middle one.</p><p>Third paragraph ends here.</p>')]) ] };

(async () => {
  const t = await H.start(), page = t.page;
  const remote = [];
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) remote.push(r.url()); });
  const panel = () => page.locator('.diag-panel');
  const enabledFlag = () => page.evaluate(() => localStorage.getItem('rebelArchives.diag'));

  H.section('off by default');
  await t.open(lib);
  H.ok(await panel().count() === 0 && await page.evaluate(() => window.RebelDiag && window.RebelDiag.enabled === false) && await enabledFlag() === null, 'no panel, not enabled, nothing stored');

  H.section('switching it on and off');
  await page.goto(H.APP_URL + '?diag=1'); await page.waitForSelector('.book-card');
  H.ok(await panel().isVisible() && await enabledFlag() === '1', '?diag=1 shows the panel and remembers the choice on this device');
  await page.goto(H.APP_URL); await page.waitForSelector('.book-card');
  H.ok(await panel().isVisible(), 'it stays on after a plain reload (no query), which is what a Home Screen app needs');
  await page.goto(H.APP_URL + '?diag=0'); await page.waitForSelector('.book-card');
  H.ok(await panel().count() === 0 && await enabledFlag() === null, '?diag=0 turns it off and forgets it');
  await page.goto(H.APP_URL + '?diag=1'); await page.waitForSelector('.book-card');

  /* ---------------------------------------------------------------- */
  H.section('the three moments, in order, with positions only');
  await page.locator('.book-card', { hasText: 'Diag Book' }).click(); await page.waitForSelector('#editor');
  await page.locator('#chapter-list > *').first().click();
  const pt = await page.evaluate(() => { const ed = document.getElementById('editor'); const tn = ed.children[1].firstChild; const r = document.createRange(); const i = tn.data.indexOf('middle'); r.setStart(tn, i); r.setEnd(tn, i + 1); const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 }; });
  await page.mouse.click(pt.x, pt.y);
  await page.keyboard.type('ZEBRAQUARTZ');                                      // typed text must never appear in the log
  await page.click('#btn-note');
  await page.fill('#note-modal-text', 'NOTESECRET');
  await page.click('#note-modal-save');
  await page.waitForTimeout(400);
  const save = async () => { const [d] = await Promise.all([page.waitForEvent('download'), panel().locator('button', { hasText: 'Save file' }).click()]); return { name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), 'utf8') }; };
  const { name, text: log } = await save();
  H.ok(name === 'caret-diagnostics.txt', 'Save file writes ' + name);
  const at = s => log.indexOf(s);
  const order = ['tool begins: pointerdown on the toolbar', 'note: position chosen', 'note dialog is open', 'note: immediately before insertion', 'note: inserted'];
  H.ok(order.every((s, i) => at(s) >= 0 && (i === 0 || at(s) > at(order[i - 1]))), 'before the toolbar tool, when the dialog opens, immediately before insertion, and after: all present, in order');
  const offsets = label => { const i = at(label), m = [...log.slice(i, i + 900).matchAll(/textOffset (\d+)/g)].map(x => Number(x[1])); return m; };
  const chosen = offsets('note: position chosen')[0], ins = offsets('note: immediately before insertion'), placed = offsets('note: inserted');
  H.ok(Number.isInteger(chosen) && chosen > 20 && ins.includes(chosen) && placed.includes(chosen), 'the position chosen (' + chosen + ') is the position inserted at and the position of the marker');
  for (const s of ['active element', 'LIVE selection', 'last learned', 'committed mark', 'tool in progress']) H.ok(log.includes(s), 'each snapshot lists "' + s + '"');
  H.ok(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'focusout', 'selectionchange'].every(e => log.includes(e)), 'the event sequence of the tap is recorded (pointer, mouse, click, focus, selectionchange)');
  const seq = [...log.matchAll(/^\+\s*\d+ms\s+(pointerdown|mousedown|pointerup|mouseup|click|focusout)\s+target=(\S+)/gm)].filter(m => m[2] === 'button#btn-note.tbtn').map(m => m[1]);
  console.log('        order seen for the note button in this browser: ' + seq.join(' → '));
  H.ok(/agent: /.test(log) && /viewport: /.test(log) && /touchPoints/.test(log), 'the header names the browser, platform, touch support and viewport');

  H.section('privacy: positions only, nothing leaves');
  H.ok(!/ZEBRAQUARTZ|NOTESECRET|middle|paragraph|Third|words/i.test(log), 'none of the chapter text, the typed text or the note text is in the log');
  H.ok((log.match(/key=char/g) || []).length >= 11, 'typed letters are logged only as "char" (' + (log.match(/key=char/g) || []).length + ' of them)');
  H.ok(remote.length === 0, 'no request left the page' + (remote.length ? ': ' + remote.join(', ') : ''));
  const src = fs.readFileSync(path.join(H.REPO, 'js', 'diag.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const net = ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource', 'new Image', 'importScripts', 'postMessage', 'navigator.share'].filter(x => src.includes(x));
  H.ok(net.length === 0, 'diag.js contains no network or sharing API' + (net.length ? ': ' + net.join(', ') : ''));
  H.ok(!/innerHTML/.test(src), 'and builds its panel without innerHTML');

  H.section('it does not change what the editor does');
  const where = await page.evaluate(() => { const m = document.querySelector('#editor sup.note-ref'); return { block: Array.from(document.getElementById('editor').children).indexOf(m.closest('#editor > *')), before: (m.previousSibling.data || '').slice(-12) }; });
  H.ok(where.block === 1 && /ZEBRAQUARTZ$/.test(where.before), 'the marker sits in the second paragraph, right after what was typed there: ' + JSON.stringify(where));

  H.section('it reports what it refuses');
  await t.open(lib);
  await page.goto(H.APP_URL + '?diag=1'); await page.waitForSelector('.book-card');
  await page.locator('.book-card', { hasText: 'Diag Book' }).click(); await page.locator('#chapter-list > *').first().click();
  await page.evaluate(() => {
    const ed = document.getElementById('editor'); ed.focus();
    const tn = ed.children[1].firstChild, r = document.createRange(); r.setStart(tn, tn.data.indexOf('middle')); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    window.__bad = false; const orig = Selection.prototype.getRangeAt;
    Selection.prototype.getRangeAt = function (i) { if (window.__bad) { const x = document.createRange(); x.setStart(ed, 0); x.collapse(true); return x; } return orig.call(this, i); };
    document.addEventListener('pointerdown', () => { window.__bad = true; }, true);
  });
  await page.waitForTimeout(80);
  await page.click('#btn-note'); await page.fill('#note-modal-text', 'x'); await page.click('#note-modal-save');
  const refused = (await save()).text;
  H.ok(/REFUSED a move to the very start of the chapter/.test(refused), 'a reset to the start that nobody asked for is logged as REFUSED, with why');

  H.section('the panel itself');
  await panel().locator('button', { hasText: 'Snapshot' }).click();
  H.ok((await save()).text.includes('manual snapshot (taken just after tapping this button)'), 'Snapshot records the selection right after tapping a button (shows whether a tap alone disturbs it)');
  await panel().locator('button', { hasText: 'Clear' }).click();
  H.ok(!(await save()).text.includes('REFUSED'), 'Clear empties the log');
  await panel().locator('button', { hasText: 'Hide' }).click();
  H.ok(await panel().locator('.diag-log').isHidden(), 'Hide folds the log away');
  await panel().locator('button', { hasText: 'Turn off' }).click();
  H.ok(await panel().count() === 0 && await enabledFlag() === null, 'Turn off removes the panel and forgets the setting');

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ').slice(0, 200) : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
