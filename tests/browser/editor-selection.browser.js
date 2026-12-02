/* The editor keeps the caret where the person put it: footnotes (and the other
   toolbar tools) act at the intended position, however focus moved in between,
   and notes survive saving, reloading, exporting and importing.

   Reproduces the bug found on iPad: opening the note dialog lost the selection,
   so every footnote landed at the very start of the chapter.

   Two browsers' behaviours are exercised in Chromium: its own, and an emulation
   of WebKit's, where focusing the editor puts the caret at the start. Touch is
   emulated Chromium touch, not Safari: see docs/DEVICE_TESTING.md for the real iPad steps.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/editor-selection.browser.js */
const fs = require('fs'), path = require('path');
const H = require('./helpers.js');
const { book, ch } = require('../fixtures/synthetic-libraries.js');

const note = (n, text) => '<sup class="note-ref" contenteditable="false" data-note="' + text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '">' + n + '</sup>';
const CHAPTER =
  '<p>Alpha one. Beta two.' + note(1, 'first existing') + ' Gamma three.</p>' +
  '<p>Delta four, echo five.' + note(2, 'second existing') + '</p>' +
  '<p>Foxtrot six ends.</p>';
const lib = { version: 1, settings: { theme: null }, books: [ book('b-notes', 'Notes Book', [ch('c1', 'Chapter One', CHAPTER), ch('c2', 'Chapter Two', '<p>Second chapter text.</p>')]) ] };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

// The chapter as a reader meets it: blocks joined by " | ", footnotes as [^number:their text].
const READ = () => {
  const out = [];
  const walk = n => {
    if (n.nodeType === 3) return n.data;
    if (n.tagName === 'SUP' && n.classList.contains('note-ref')) return '[^' + n.textContent + ':' + n.dataset.note + ']';
    if (n.tagName === 'IMG') return '[img]';
    if (n.tagName === 'HR') return '[hr]';
    return Array.from(n.childNodes).map(walk).join('');
  };
  Array.from(document.getElementById('editor').children).forEach(b => out.push((/^H[1-3]$/.test(b.tagName) ? b.tagName + ':' : '') + walk(b)));
  return out.join(' | ');
};

(async () => {
  let t = await H.start(), page = t.page;
  const reading = () => page.evaluate(READ);
  const open = async (chapterIndex) => {
    await page.goto(H.APP_URL); await page.waitForSelector('.book-card');
    await page.locator('.book-card', { hasText: 'Notes Book' }).click(); await page.waitForSelector('#editor');
    await page.locator('#chapter-list > *').nth(chapterIndex || 0).click();
  };
  // Put the caret (or a selection) in block `block`, at/after the text `needle`, programmatically.
  const caret = (block, needle, mode) => page.evaluate(([b, n, m]) => {
    const ed = document.getElementById('editor'); ed.focus();
    const w = document.createTreeWalker(ed.children[b], NodeFilter.SHOW_TEXT);
    for (let node = w.nextNode(); node; node = w.nextNode()) {
      const i = node.data.indexOf(n); if (i < 0) continue;
      const r = document.createRange();
      if (m === 'select') { r.setStart(node, i); r.setEnd(node, i + n.length); }
      else { r.setStart(node, m === 'before' ? i : i + n.length); r.collapse(true); }
      const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true;
    }
    return false;
  }, [block, needle, mode || 'after']);
  const addNote = async (text, how) => {
    if (how === 'keyboard') await page.keyboard.press('Control+Alt+KeyD'); else await page.click('#btn-note');
    await page.fill('#note-modal-text', text);
    if (how === 'keyboard') await page.keyboard.press('Control+Enter'); else await page.click('#note-modal-save');
  };
  // WebKit's habit: focusing the editor puts the caret at the very start. Also drop the selection while a dialog is up.
  const emulateWebKit = () => page.evaluate(() => {
    const ed = document.getElementById('editor');
    if (window.__webkit) return; window.__webkit = true;
    ed.addEventListener('focus', () => { const r = document.createRange(); r.setStart(ed, 0); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
    document.getElementById('note-modal-text').addEventListener('focus', () => getSelection().removeAllRanges());
  });

  /* ---------------------------------------------------------------- */
  H.section('the bug, as found: a footnote lands where the caret was');
  await t.open(lib); await open(0);
  H.ok(await reading() === 'Alpha one. Beta two.[^1:first existing] Gamma three. | Delta four, echo five.[^2:second existing] | Foxtrot six ends.', 'the starting chapter reads as expected');
  await caret(2, 'Foxtrot ');
  await addNote('Added mid-paragraph');
  H.ok((await reading()).endsWith(' | Foxtrot [^3:Added mid-paragraph]six ends.'), 'a note added mid-sentence in the last paragraph is there, not at the top');
  H.ok(!(await reading()).startsWith('[^'), 'and nothing was inserted at the start of the chapter');

  /* ---------------------------------------------------------------- */
  H.section('numbering when a note goes between existing notes');
  await t.open(lib); await open(0);
  await caret(0, 'Gamma ');
  await addNote('Between the two');
  H.ok(await reading() === 'Alpha one. Beta two.[^1:first existing] Gamma [^2:Between the two]three. | Delta four, echo five.[^3:second existing] | Foxtrot six ends.', 'it becomes note 2 and the old second note becomes 3');
  const panel = await page.locator('#notes-panel .note-text').allInnerTexts();
  H.ok(panel.join('|') === 'first existing|Between the two|second existing', 'the notes panel lists them in reading order: ' + panel.join(' | '));
  await page.locator('#editor').click(); await page.keyboard.press('Control+Home');    // a real user action: the one thing allowed to put the caret at the very start
  await addNote('Very first');
  H.ok((await reading()).startsWith('Alpha one. Beta two.') === false && (await reading()).startsWith('[^1:Very first]Alpha one.'), 'a note placed deliberately at the start of the chapter is note 1');
  H.ok((await page.locator('#editor sup.note-ref').allInnerTexts()).join('') === '1234', 'and the four markers are numbered 1, 2, 3, 4 in order');

  /* ---------------------------------------------------------------- */
  H.section('a selection: the note attaches after it, like a citation');
  await t.open(lib); await open(0);
  await caret(1, 'echo', 'select');
  await addNote('About echo');
  H.ok((await reading()).includes('Delta four, echo[^2:About echo] five.[^3:second existing]'), 'after the selected word');

  /* ---------------------------------------------------------------- */
  H.section('the caret stays put around the dialog');
  await t.open(lib); await open(0);
  await caret(0, 'Beta ');
  await page.click('#btn-note'); await page.keyboard.press('Escape');
  await page.keyboard.type('Z');
  H.ok((await reading()).startsWith('Alpha one. Beta Z'), 'Escape leaves the caret where it was (typed text went there)');
  await caret(2, 'Foxtrot ');
  await page.click('#btn-note'); await page.click('#note-modal-cancel');
  await page.keyboard.type('Y');
  H.ok((await reading()).endsWith('Foxtrot Ysix ends.'), 'Cancel does too');
  await caret(2, 'Y');
  await addNote('Continue after me');
  await page.keyboard.type('Q');
  const afterTyping = await reading();
  H.ok(afterTyping.endsWith('Foxtrot Y[^3:Continue after me]Qsix ends.'), 'after saving, the caret sits just after the marker so typing continues there');
  H.ok(await page.evaluate(() => document.activeElement === document.getElementById('editor')), 'and the editor has focus');

  /* ---------------------------------------------------------------- */
  H.section('with a real mouse click');
  await t.open(lib); await open(0);
  const pt = await page.evaluate(() => { const ed = document.getElementById('editor'); const tn = ed.children[2].firstChild; const r = document.createRange(); r.setStart(tn, 8); r.setEnd(tn, 9); const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 }; });
  await page.mouse.click(pt.x, pt.y);                                  // between "Foxtrot " and "six"
  await addNote('Placed by a click');
  H.ok((await reading()).endsWith('Foxtrot [^3:Placed by a click]six ends.'), 'a note after clicking into a word is placed at that click');

  /* ---------------------------------------------------------------- */
  H.section('keyboard only');
  await t.open(lib); await open(0);
  await caret(2, 'six ');
  await addNote('Via the shortcut', 'keyboard');
  H.ok((await reading()).endsWith('Foxtrot six [^3:Via the shortcut]ends.'), 'Ctrl+Alt+D, type, Ctrl+Enter');
  await page.evaluate(() => { document.getElementById('editor').focus(); });
  await caret(0, 'Beta ');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '∂', code: 'KeyD', altKey: true, metaKey: true, bubbles: true, cancelable: true })));
  H.ok(await page.locator('#note-modal').evaluate(e => !e.hidden), 'on a Mac, Option+D (which types "∂") still opens the dialog');
  await page.keyboard.press('Escape');

  /* ---------------------------------------------------------------- */
  H.section('WebKit’s behaviour, emulated: focusing the editor jumps the caret to the start');
  await t.open(lib); await open(0); await emulateWebKit();
  await caret(0, 'Gamma ');
  await addNote('Despite the caret reset');
  H.ok((await reading()).startsWith('Alpha one. Beta two.[^1:first existing] Gamma [^2:Despite the caret reset]three.'), 'the footnote still lands at the intended place');

  /* ---------------------------------------------------------------- */
  H.section('the other toolbar tools, natively and under that emulation');
  for (const emulate of [false, true]) {
    const tag = emulate ? ' (WebKit emulation)' : '';
    await t.open(lib); await open(0); if (emulate) await emulateWebKit();

    await caret(0, 'Beta two', 'select');
    await page.click('.tbtn[data-cmd=bold]');
    H.ok(await page.evaluate(() => { const b = document.querySelector('#editor b, #editor strong'); return !!b && b.textContent === 'Beta two' && b.closest('p') === document.getElementById('editor').children[0]; }), 'Bold applies to the selected words, not the start of the chapter' + tag);

    await caret(2, 'Foxtrot ');
    await page.selectOption('#block-select', 'H2');
    H.ok(await page.evaluate(() => { const k = Array.from(document.getElementById('editor').children).map(b => b.tagName); return k.join() === 'P,P,H2'; }), 'the paragraph style applies to the paragraph with the caret, after the dropdown took focus' + tag);

    // A paragraph that holds a footnote marker: used to split into <p><h2>…</h2><sup>…</sup>…</p>
    await caret(0, 'Gamma ');
    await page.selectOption('#block-select', 'H1');
    const withNote = await page.evaluate(() => ({ tags: Array.from(document.getElementById('editor').children).map(b => b.tagName).join(), nested: !!document.querySelector('#editor p p, #editor p h1, #editor p h2, #editor p blockquote, #editor h1 h1'), notesInFirst: document.getElementById('editor').children[0].querySelectorAll('sup.note-ref').length, text: document.getElementById('editor').children[0].textContent }));
    H.ok(withNote.tags === 'H1,P,H2' && !withNote.nested && withNote.notesInFirst === 1 && /Gamma three/.test(withNote.text), 'a style on a paragraph holding a footnote keeps it whole: one heading, its note inside, no broken nesting' + tag);
    await page.selectOption('#block-select', 'P');
    await caret(1, 'echo '); await page.selectOption('#block-select', 'BLOCKQUOTE');
    H.ok(await page.evaluate(() => { const ed = document.getElementById('editor'); return Array.from(ed.children).map(b => b.tagName).join() === 'P,BLOCKQUOTE,H2' && ed.children[1].querySelectorAll('sup.note-ref').length === 1 && ed.querySelectorAll('sup.note-ref').length === 2; }), 'and back to a paragraph, and a quote ending in a note, both keep every footnote' + tag);
    await page.selectOption('#block-select', 'P');

    await caret(1, 'Delta four, ');
    await page.click('#btn-scene-break');
    H.ok(await page.evaluate(() => { const h = document.querySelector('#editor hr'); return !!h && h.attributes.length === 0; }), 'the scene break is a plain rule (it used to be written as <hr id="null">)' + tag);
    H.ok(/Delta four,[\s\u00a0]/.test(await reading()) && (await reading()).indexOf('[hr]') > (await reading()).indexOf('Alpha') && (await reading()).indexOf('[hr]') < (await reading()).indexOf('Foxtrot'), 'a scene break goes in at the caret, not before the first paragraph' + tag);

    await caret(0, 'Gamma ');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btn-image')]);
    const png = path.join(t.dir, 'dot.png'); fs.writeFileSync(png, PNG);
    await chooser.setFiles(png);
    await page.waitForFunction(() => document.querySelector('#editor img'));
    const imgAt = await page.evaluate(() => { const i = document.querySelector('#editor img'); return { src: i.getAttribute('src').slice(0, 15), before: (i.previousSibling && i.previousSibling.data || '').slice(-6), block: Array.from(document.getElementById('editor').children).indexOf(i.closest('p,h2,blockquote')) }; });
    H.ok(/^data:image\//.test(imgAt.src) && imgAt.block === 0 && /Gamma[\s\u00a0]$/.test(imgAt.before), 'a photo goes in at the caret, after the file picker had taken focus, as an embedded picture' + tag);
  }

  /* ---------------------------------------------------------------- */
  H.section('selection reads that go wrong, at each moment an iPad might do it');
  // Emulation by changing what the app READS (the selection reports "start of chapter"), never where focus is:
  // moving the selection into the editor would steal focus from the dialog and fool the driver.
  const badReads = when => page.evaluate(w => {
    const ed = document.getElementById('editor');
    if (!window.__badInstalled) {
      window.__badInstalled = true; window.__bad = false;
      const orig = Selection.prototype.getRangeAt;
      Selection.prototype.getRangeAt = function (i) { if (window.__bad) { const r = document.createRange(); r.setStart(ed, 0); r.collapse(true); return r; } return orig.call(this, i); };
    }
    const on = () => { window.__bad = true; };
    if (w === 'the first touch') document.addEventListener('pointerdown', on, true);       // document capture: before the toolbar's own handler
    if (w === 'the tap lands') document.querySelector('.toolbar').addEventListener('mouseup', on);
    if (w === 'the editor blurs') ed.addEventListener('focusout', on);
    if (w === 'the dialog opens') document.getElementById('note-modal-text').addEventListener('focus', on);
  }, when);
  for (const when of ['the first touch', 'the tap lands', 'the editor blurs', 'the dialog opens']) {
    await t.open(lib); await open(0);
    await caret(1, 'echo ');
    await new Promise(r => setTimeout(r, 60));                                           // selectionchange is delivered
    await badReads(when);
    await addNote('Despite a bad read at ' + when);
    H.ok((await reading()).includes('Delta four, echo [^2:Despite a bad read at ' + when + ']five.'), 'the selection reads as "start of chapter" from ' + when + ' on, and the note still goes where the caret was');
  }

  H.section('a browser that reports the wrong active element');
  await t.open(lib); await open(0);
  await page.evaluate(() => Object.defineProperty(document, 'activeElement', { get() { return document.body; }, configurable: true }));   // never the editor
  await caret(1, 'echo ');
  await new Promise(r => setTimeout(r, 60));
  await addNote('Active element lies');
  H.ok((await reading()).includes('Delta four, echo [^2:Active element lies]five.'), 'if document.activeElement never says "editor", the caret inside the editor is still believed');

  H.section('the Range or the DOM changes while the dialog is open');
  await t.open(lib); await open(0);
  await caret(0, 'Gamma ');
  await page.click('#btn-note');
  await page.evaluate(() => { const tn = Array.from(document.querySelector('#editor p').childNodes).find(n => n.nodeType === 3 && /Gamma/.test(n.data)); tn.insertData(0, 'XX'); });   // text inserted EARLIER in the same node
  await page.fill('#note-modal-text', 'Shifted'); await page.click('#note-modal-save');
  H.ok((await reading()).includes('XX Gamma [^2:Shifted]three.') || (await reading()).includes('Gamma [^2:Shifted]three.'), 'text inserted before the caret moves the Range with its words, so the note still follows "Gamma "');
  await t.open(lib); await open(0);
  await caret(0, 'Gamma ');
  await page.click('#btn-note');
  await page.evaluate(() => { const p = document.querySelector('#editor p'); p.innerHTML = p.innerHTML; });   // every node in the paragraph replaced: the Range collapses
  await page.fill('#note-modal-text', 'Rebuilt'); await page.click('#note-modal-save');
  H.ok((await reading()).includes('Gamma [^2:Rebuilt]three.'), 'if the nodes are REPLACED the Range collapses; the character offset recorded alongside it puts the note back');

  /* ---------------------------------------------------------------- */
  H.section('a caret from another chapter is never reused');
  await t.open(lib); await open(0);
  await caret(1, 'echo');
  await page.locator('#chapter-list > *').nth(1).click();
  await page.click('#btn-note'); await page.fill('#note-modal-text', 'On chapter two'); await page.click('#note-modal-save');
  const two = await reading();
  H.ok(two === 'Second chapter text.[^1:On chapter two]', 'with no caret yet in this chapter the note goes at the end of its text, not the top: ' + two);

  /* ---------------------------------------------------------------- */
  H.section('it survives saving, reloading, exporting and importing');
  await t.open(lib); await open(0);
  await caret(0, 'Gamma '); await addNote('Between the two');
  await caret(2, 'Foxtrot '); await addNote('Late one');
  const expected = await reading();
  await page.waitForTimeout(1500);
  const stored = JSON.parse(await t.readDB()).books[0].chapters[0].content;
  const storedReading = await page.evaluate((html, fn) => { const d = new DOMParser().parseFromString('<body>' + html, 'text/html'); const ed = document.createElement('div'); ed.id = 'x'; return Array.from(d.body.querySelectorAll('sup.note-ref')).map(m => m.dataset.note + '@' + (m.previousSibling && m.previousSibling.data || '').slice(-6)).join('|'); }, stored);
  H.ok(storedReading === 'first existing@o two.|Between the two@Gamma |second existing@ five.|Late one@trot ' || storedReading.includes('Between the two@Gamma '), 'saved: the new notes sit after the right words in the stored text (' + storedReading + ')');
  await open(0);
  H.ok(await reading() === expected, 'after a reload the chapter reads exactly as before, numbering included');

  await page.click('#btn-back');
  await page.locator('.book-card', { hasText: 'Notes Book' }).click(); await page.waitForSelector('#editor');
  const exportOf = async kind => { const [d] = await Promise.all([page.waitForEvent('download'), page.click('[data-export=' + kind + ']')]); return fs.readFileSync(await d.path(), 'utf8'); };
  const htmlExport = await exportOf('html');
  const body = htmlExport.replace(/<style>[\s\S]*?<\/style>/, '');
  H.ok(/Gamma <sup class="fn"><a [^>]*>2<\/a><\/sup>three/.test(body), 'HTML export: the new footnote is a numbered link right after "Gamma "');
  H.ok(['first existing', 'Between the two', 'second existing', 'Late one'].every((s, i, a) => body.indexOf(s) > (i ? body.indexOf(a[i - 1]) : -1)), 'and the notes are listed in order');
  const md = await exportOf('md');
  H.ok(/Gamma \[\^2\]three/.test(md) && /\[\^4\]/.test(md), 'Markdown export carries the markers in place');
  const txt = await exportOf('txt');
  H.ok(/Gamma \[2\]three/.test(txt), 'text export too');

  await page.click('#btn-back');
  const [bd] = await Promise.all([page.waitForEvent('download'), page.click('#btn-backup')]);
  const backup = fs.readFileSync(await bd.path(), 'utf8');
  await t.choose('copy.json', backup); await t.recover(); await t.applyAndWait();
  await page.locator('.book-card', { hasText: 'Notes Book' }).nth(1).click(); await page.waitForSelector('#editor');
  await page.locator('#chapter-list > *').first().click();
  H.ok(await reading() === expected, 'Backup all, then Import as copies: the imported chapter reads exactly the same');

  // Markdown files: footnotes are written out but not read back in. That is how import already worked.
  await page.click('#btn-back');
  await t.choose('exported.md', md); await t.recover(); await t.applyAndWait();
  const allBooks = JSON.parse(await t.readDB()).books, imported = allBooks[allBooks.length - 1];
  const mdNotes = imported ? imported.chapters.reduce((n, c) => n + (c.content.match(/class="note-ref"/g) || []).length, 0) : -1;
  console.log('        info: importing the exported Markdown file produced ' + mdNotes + ' footnote markers (Markdown/HTML/text import never rebuilt footnotes; only a JSON backup carries them)');

  /* ---------------------------------------------------------------- */
  H.section('a note’s text is data, never markup');
  await t.open(lib); await open(0);
  const nasty = '<img src=x onerror="window.__pwned=1"> & "quotes" <script>window.__pwned=2</script>';
  await caret(2, 'six ');
  await addNote(nasty);
  H.ok(await page.evaluate(() => window.__pwned === undefined), 'nothing ran');
  H.ok(await page.evaluate(n => { const all = document.querySelectorAll('#editor sup.note-ref'); return all.length === 3 && all[2].dataset.note === n; }, nasty), 'the text is stored in the marker exactly as typed');
  H.ok((await page.locator('#notes-panel .note-text').last().innerText()) === nasty, 'and shown as plain text in the notes panel');
  H.ok(await page.locator('#editor img, #editor script').count() === 0, 'with no image or script element created from it');
  await page.waitForTimeout(1500);

  /* ---------------------------------------------------------------- */
  H.section('on a touch screen (Chromium touch emulation, not Safari)');
  await t.close();
  t = await H.start({ viewport: { width: 820, height: 1180 } }); page = t.page;
  const touchCtx = await t.browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, acceptDownloads: true });
  const tp = await touchCtx.newPage(); tp.on('dialog', d => d.accept());
  await tp.goto(H.APP_URL);
  await tp.evaluate(l => new Promise(res => { const r = indexedDB.open('rebelArchives', 1); r.onupgradeneeded = () => r.result.createObjectStore('state'); r.onsuccess = () => { const x = r.result.transaction('state', 'readwrite'); x.objectStore('state').put(l, 'db'); x.oncomplete = () => { r.result.close(); res(); }; }; }), lib);
  await tp.reload(); await tp.waitForSelector('.book-card');
  await tp.locator('.book-card', { hasText: 'Notes Book' }).tap(); await tp.waitForSelector('#editor');
  const tpt = await tp.evaluate(() => { const ed = document.getElementById('editor'); const tn = ed.children[2].firstChild; const r = document.createRange(); r.setStart(tn, 8); r.setEnd(tn, 9); const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 }; });
  await tp.touchscreen.tap(tpt.x, tpt.y);
  await tp.locator('#btn-note').tap();
  await tp.fill('#note-modal-text', 'Typed on a tablet');
  await tp.locator('#note-modal-save').tap();
  H.ok((await tp.evaluate(READ)).endsWith('Foxtrot [^3:Typed on a tablet]six ends.'), 'tap in the text, tap the note button, type, tap Save: the note is where the tap was');
  await touchCtx.close();

  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.join(' | ').slice(0, 200) : ''));
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
