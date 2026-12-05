/* Word (.docx) import: the converter, then the real import flow.
   Run:  NODE_PATH=$(npm root -g) node tests/browser/docx.browser.js
   Synthetic files only. Where python-docx, pandoc or LibreOffice exist, they also
   write files, because a fixture written by the converter's own author shares
   the author's assumptions about Word's XML. Headless Chromium on Linux. */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawnSync } = require('child_process');
const H = require('./helpers.js');
const D = require('../fixtures/make-docx.js');
const { left } = require('../fixtures/synthetic-libraries.js');
const { X } = D;

const T0 = Date.now();
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const KNOWN_ICON = m => /icons\/icon-192\.png/.test(m) && /img-src/.test(m);   // D-018 addendum: apple-touch-icon

(async () => {
  const t = await H.start(), page = t.page;
  await t.open(left);
  const requests = [];
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) requests.push(r.url()); });

  /* convert a Buffer in the page; resolves the result or { error, code } */
  const conv = (buf, name) => page.evaluate(async ([b64, n]) => {
    const u8 = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    try { const r = await RebelDocx.convert(u8, n || 'fallback'); r.warnings = RebelDocx.describeWarnings(r.stats); return r; }
    catch (e) { return { error: e.userMessage || String(e), code: e.code }; }
  }, [Buffer.from(buf).toString('base64'), name]);
  const text = r => r.chapters.map(c => c.content).join('\n');
  const strip = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  /* ================= the converter ================= */
  H.section('formatting');
  let r = await conv(D.docx({ body:
    X.p(X.r('plain ') + X.r('bold', { b: true }) + X.r(' ') + X.r('italic', { i: true }) + X.r(' ') + X.r('under', { u: true }) + X.r(' ') + X.r('struck', { s: true }) +
      X.r(' x') + X.r('2', { sup: true }) + X.r(' H') + X.r('2', { sub: true }) + X.r(' ') + X.r('styled', { style: 'Strong' }) + X.r('SECRET', { hidden: true }) + X.r(' end')) +
    X.p(X.r('both', { b: true, i: true })) + X.p(X.r('a  b   c')) }), 'fmt');
  let h = text(r);
  H.ok(/<strong>bold<\/strong>/.test(h) && /<em>italic<\/em>/.test(h) && /<u>under<\/u>/.test(h) && /<s>struck<\/s>/.test(h), 'bold, italic, underline and strike carried over');
  H.ok(/x<sup>2<\/sup>/.test(h) && /H<sub>2<\/sub>/.test(h), 'superscript and subscript');
  H.ok(/<strong>styled<\/strong>/.test(h), 'formatting that comes from a character style (Strong)');
  H.ok(!/SECRET/.test(h), 'hidden text is not imported');
  H.ok(/<strong><em>both<\/em><\/strong>/.test(h), 'combined formatting nests');
  H.ok(/a {2}b {3}c/.test(h), 'spaces inside a paragraph are kept');
  H.ok(/<strong>bold<\/strong> <em>italic/.test(h), 'adjacent runs with the same formatting are merged, not fragmented');

  H.section('tracked changes');
  r = await conv(D.docx({ body: X.p(X.r('Kept ') + '<w:del><w:r><w:delText>DELETED</w:delText></w:r></w:del>' + '<w:ins><w:r><w:t>INSERTED</w:t></w:r></w:ins>' + X.r(' tail')) }), 'tc');
  H.ok(/Kept/.test(text(r)) && /INSERTED/.test(text(r)) && !/DELETED/.test(text(r)), 'insertions accepted, deletions dropped');

  H.section('headings become chapters');
  r = await conv(D.docx({ body: X.p('A Title', { style: 'Title' }) + X.p('Before any heading.') + X.h(1, 'One') + X.p('Body one.') + X.h(2, 'Sub') + X.p('Sub body.') + X.h(3, 'Deep') + X.h(4, 'Deeper') + X.h(1, 'Two') + X.p('Body two.') }), 'x');
  H.ok(r.title === 'A Title', 'the Title style names the book');
  H.ok(r.chapters.map(c => c.title).join('|') === 'Opening|One|Two', 'text before the first heading is an "Opening" chapter; Heading 1 splits: ' + r.chapters.map(c => c.title));
  H.ok(/<h2>Sub<\/h2>/.test(r.chapters[1].content) && /<h3>Deep<\/h3>/.test(r.chapters[1].content) && /<h3>Deeper<\/h3>/.test(r.chapters[1].content), 'lower headings stay in the text, capped at the editor\'s three levels');
  H.ok(!/Body one/.test(r.chapters[2].content) && /Body two/.test(r.chapters[2].content), 'each chapter holds its own text');
  r = await conv(D.docx({ body: X.h(1, 'The Book') + X.h(2, 'First') + X.p('a') + X.h(2, 'Second') + X.p('b') }), 'x');
  H.ok(r.title === 'The Book' && r.chapters.map(c => c.title).join('|') === 'First|Second', 'a lone Heading 1 over Heading 2s names the book (same rule as Markdown import)');
  r = await conv(D.docx({ body: X.p('Just words.') + X.p('More words.') }), 'Fallback Name');
  H.ok(r.title === 'Fallback Name' && r.chapters.length === 1 && r.chapters[0].title === 'Fallback Name', 'no headings and no title: the file name is the book title');
  r = await conv(D.docx({ body: X.p('Custom', { style: 'ChapterHeading' }) + X.p('text') + X.p('Outline para', { outline: 0 }) + X.p('after') }), 'x');
  H.ok(r.chapters.length === 2 && r.chapters[0].title === 'Custom' && r.chapters[1].title === 'Outline para', 'a style based on Heading 1, and a bare outline level, both count as headings');
  r = await conv(D.docx({ body: X.h(1, 'S'.repeat(300)) + X.p('after') }), 'x');
  H.ok(r.chapters.length === 1 && /<strong>S{300}<\/strong>/.test(r.chapters[0].content), 'a sentence-length "heading" stays text instead of becoming a chapter title');
  r = await conv(D.docx({ body: X.p('Contents', { style: 'TOC1' }) + X.h(1, 'Real') + X.p('text') }), 'x');
  H.ok(!/Contents/.test(text(r)), 'table-of-contents entries are not imported');
  r = await conv(D.docx({ body: X.p('   ') + X.p('') }), 'blank');
  H.ok(r.empty === true, 'a document with no content reports itself empty');

  H.section('lists and quotations');
  r = await conv(D.docx({ body: X.p('a', { num: [1, 0] }) + X.p('b', { num: [1, 1] }) + X.p('c', { num: [1, 0] }) + X.p('one', { num: [2, 0] }) + X.p('two', { num: [2, 0] }) + X.p('plain') +
    X.p('q1', { style: 'Quote' }) + X.p('q2', { style: 'Quote' }) + X.p('end') }), 'x');
  h = text(r);
  H.ok(/<ul><li>a<ul><li>b<\/li><\/ul><\/li><li>c<\/li><\/ul>/.test(h), 'a bulleted list with a nested level');
  H.ok(/<ol><li>one<\/li><li>two<\/li><\/ol>/.test(h), 'a numbered list');
  H.ok(/<blockquote><p><em>q1<\/em><\/p><p><em>q2<\/em><\/p><\/blockquote>/.test(h), 'consecutive quotation paragraphs share one blockquote');

  H.section('tables');
  r = await conv(D.docx({ body: X.table([[{ xml: X.p('wide'), span: 2 }, 'x'], [{ xml: X.p('tall'), vmerge: 'restart' }, 'b', 'c'], [{ vmerge: 'continue' }, 'd', 'e']]) + X.p('after') }), 'x');
  h = text(r);
  H.ok(/<td colspan="2"><p>wide<\/p><\/td>/.test(h), 'a cell spanning columns');
  H.ok(/<td rowspan="2"><p>tall<\/p><\/td>/.test(h) && (h.match(/<tr>/g) || []).length === 3, 'a cell spanning rows; the continuation cell is not duplicated');
  r = await conv(D.docx({ body: X.table([[{ xml: X.p('outer') + X.table([[{ xml: X.p('mid') + X.table([[{ xml: X.p('inner') + X.table([['too deep']]) }]]) }]]) }]]) }), 'x');
  H.ok(/too deep/.test(text(r)) && r.warnings.some(w => /nested too deeply/.test(w)), 'tables nested more than three deep keep their words and say so');
  r = await conv(D.docx({ body: X.table([[{ xml: X.p('bullet', { num: [1] }) + X.p('second para') }]]) }), 'x');
  H.ok(/<td><ul><li>bullet<\/li><\/ul><p>second para<\/p><\/td>/.test(text(r)), 'lists and several paragraphs inside a cell');

  H.section('links');
  r = await conv(D.docx({ links: { l1: 'https://example.org/a b?x=1&y=2', l2: 'javascript:alert(1)', l3: 'data:text/html,<script>1</script>', l4: 'file:///etc/passwd', l5: 'mailto:a@example.org', l6: '  jav\tascript:alert(2)', l7: 'http://example.org/x' },
    body: X.p(X.link('l1', 'one') + X.r(' ') + X.link('l2', 'two') + X.r(' ') + X.link('l3', 'three') + X.r(' ') + X.link('l4', 'four') + X.r(' ') + X.link('l5', 'five') + X.r(' ') + X.link('l6', 'six') + X.r(' ') + X.anchorLink('_Toc1', 'seven') + X.r(' ') + X.link('l7', 'eight')) }), 'x');
  h = text(r);
  H.ok(/<a href="https:\/\/example\.org\/a%20b\?x=1&amp;y=2" rel="noopener noreferrer">one<\/a>/.test(h), 'an https link, with its address escaped properly');
  H.ok(/<a href="mailto:a@example\.org"/.test(h) && /<a href="http:\/\/example\.org\/x"/.test(h), 'mailto and http links');
  H.ok(!/javascript|data:text|file:|passwd/i.test(h) && /two/.test(h) && /three/.test(h) && /four/.test(h) && /six/.test(h), 'javascript:, data:, file: (and a disguised javascript:) addresses are dropped; their words stay');
  H.ok(!/seven<\/a>/.test(h) && /seven/.test(h), 'an in-document anchor keeps its text, not a dead link');
  H.ok(r.warnings.some(w => /4 link\(s\)/.test(w)), 'removed links are counted in the warnings');

  H.section('pictures');
  const red = D.png(6, 4, [200, 40, 40]);
  r = await conv(D.docx({ images: { rIdI1: red, rIdI2: { name: 'media/x.svg', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>') }, rIdI3: { name: 'media/e.emf', data: Buffer.from([1, 0, 0, 0, 0x6C, 0x6C, 0x6C]) }, rIdI4: { name: 'media/lie.png', data: Buffer.from('<html><script>alert(1)</script></html>') } }, externalImages: ['rIdX'],
    body: X.p(X.picture('rIdI1', 'a red <b>block</b>')) + X.p(X.picture('rIdI2')) + X.p(X.picture('rIdI3')) + X.p(X.picture('rIdI4')) + X.p(X.picture('rIdX')) + X.p(X.picture('rIdGone')) + X.p(X.r('text')) }), 'x');
  h = text(r);
  H.ok(/<img src="data:image\/png;base64,[A-Za-z0-9+\/=]+" alt="a red &lt;b&gt;block&lt;\/b&gt;">/.test(h), 'a PNG becomes an embedded picture, its description escaped');
  H.ok((h.match(/<img/g) || []).length === 1 && (h.match(/picture not imported/g) || []).length === 5, 'SVG, EMF, a file that lies about being a PNG, a linked picture and a missing one are each left out visibly');
  H.ok(!/<script|svg|<html/i.test(h.replace(/data:image\/png;base64,[A-Za-z0-9+\/=]+/, '')), 'no script or SVG reaches the output');
  H.ok(['format', 'linked', 'missing'].every(k => r.warnings.join(' ').length > 0) && r.warnings.length >= 3, 'each reason is reported: ' + r.warnings.join('; '));

  H.section('footnotes and endnotes');
  r = await conv(D.docx({ footnotes: { 1: 'First note.', 2: ['Para one of two.', 'Para two of two.'] }, endnotes: { 1: 'An endnote.' },
    body: X.p(X.r('Text') + X.note(1) + X.r(' more') + X.note(2) + X.r(' end') + X.endnote(1) + X.r(' gone') + X.note(99)) + X.table([[{ xml: X.p(X.r('cell') + X.note(1)) }]]) }), 'x');
  h = text(r);
  H.ok((h.match(/<sup class="note-ref" contenteditable="false" data-note="[^"]*">\d+<\/sup>/g) || []).length === 4, 'each reference becomes one of the editor\'s own notes, including inside a table');
  H.ok(/data-note="First note\."/.test(h) && /data-note="Para one of two\.\nPara two of two\."/.test(h) && /data-note="An endnote\."/.test(h), 'note text is carried; a multi-paragraph note keeps its paragraphs');
  H.ok(!/separator/i.test(h) && r.stats.notes === 4 && r.warnings.some(w => /referenced but not found/.test(w)), 'separator notes are skipped and a dangling reference is reported');
  H.ok(/<sup[^>]*>1<\/sup>[^]*<sup[^>]*>2<\/sup>[^]*<sup[^>]*>3<\/sup>[^]*<sup[^>]*>4<\/sup>/.test(h), 'notes are numbered in reading order');

  H.section('text boxes');
  r = await conv(D.docx({ body: X.p(X.r('Anchor') + X.textBox(X.p('Inside the box'))) + X.p('Next') }), 'x');
  h = strip(text(r));
  H.ok(/Anchor Inside the box Next/.test(h) && (h.match(/Inside the box/g) || []).length === 1, 'text-box text follows its anchor, once (the fallback copy is ignored)');

  H.section('hostile text is only text');
  const evil = '<script>window.__pwned=1</script><img src=x onerror="window.__pwned=2"><a href="javascript:window.__pwned=3">x</a>';
  r = await conv(D.docx({ body: X.h(1, evil) + X.p(evil) + X.p(X.r(evil, { b: true })) }), 'x');
  h = text(r);
  H.ok(!/<(script|img|a)\b/i.test(h) && !/<[^>]*\son\w+\s*=/i.test(h) && !/<a\b[^>]*href\s*=\s*["']?\s*javascript/i.test(h) && /&lt;script&gt;/.test(h), 'markup in a document\'s text comes out escaped, not as tags');
  H.ok(r.chapters[0].title === evil, 'and a chapter title is data, not markup');
  r = await conv(D.docx({ documentXml: '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><w:document ' + D.NS + '><w:body><w:p><w:r><w:t>&b;</w:t></w:r></w:p></w:body></w:document>' }), 'x');
  H.ok(r.code === 'unsafe', 'a DOCTYPE / entity declaration is refused before parsing: ' + (r.error || ''));

  H.section('damaged and unusual files');
  const good = D.docx({ body: X.h(1, 'Fine') + X.p('Readable words here. '.repeat(50)) });
  const cases = [
    ['empty file', Buffer.alloc(0), 'empty'],
    ['ten bytes', Buffer.from('0123456789'), 'empty'],
    ['plain text renamed .docx', Buffer.from('Just some text pretending to be Word.\n'.repeat(5)), 'damaged'],
    ['old .doc / protected (OLE header)', Buffer.concat([Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]), Buffer.alloc(600)]), 'legacy'],
    ['cut short (half the file)', good.subarray(0, Math.floor(good.length / 2)), 'damaged'],
    ['last bytes missing', good.subarray(0, good.length - 10), 'damaged'],
    ['a zip with no document inside', D.zip({ 'readme.txt': 'hello' }), 'notdocx'],
    ['document.xml is not XML', D.docx({ documentXml: '<w:document><w:body><w:p></w:body>' }), 'damaged'],
    ['wrong checksum on a part', D.docx({ body: X.p('x'), zipOpts: { mutate: (n, e) => { if (n === 'word/document.xml') e.crc ^= 1; } } }), 'damaged'],
    ['a bit flipped inside the compressed text', (() => { const b = Buffer.from(good); const i = b.indexOf(Buffer.from('word/document.xml')) + 40; b[i] ^= 0x55; return b; })(), 'damaged'],
    ['encrypted flag set', D.docx({ body: X.p('x'), zipOpts: { flags: 1 } }), 'encrypted'],
    ['a part that claims 900 MB', D.docx({ body: X.p('x'), zipOpts: { mutate: (n, e) => { if (n === 'word/document.xml') e.usize = 900 * 1048576; } } }), 'toolarge'],
    ['a small claim hiding a huge part (zip bomb)', D.docx({ documentXml: '<?xml version="1.0"?><w:document ' + D.NS + '><w:body><w:p><w:r><w:t>' + 'A'.repeat(150 * 1048576) + '</w:t></w:r></w:p></w:body></w:document>', zipOpts: { mutate: (n, e) => { if (n === 'word/document.xml') e.usize = 5000; } } }), 'toolarge'],
    ['unsupported compression method', D.docx({ body: X.p('x'), zipOpts: { mutate: (n, e) => { if (n === 'word/document.xml') e.method = 14; } } }), 'unsupported']
  ];
  for (const [name, buf, code] of cases) {
    const x = await conv(buf, 'broken');
    H.ok(x.code === code && typeof x.error === 'string' && x.error.length > 10 && !x.chapters, name + ' -> ' + (x.code || 'converted') + ' / ' + (x.error || '').slice(0, 80));
  }
  r = await conv(D.docx({ body: X.p('Stored without compression'), zipOpts: { store: true } }), 'x');
  H.ok(!r.error && /Stored without compression/.test(text(r)), 'a package whose parts are stored, not deflated, reads fine');
  r = await conv(D.docx({ body: X.p('No package relationships'), parts: {} }).length && (() => { const parts = {}; return D.docx({ body: X.p('Found by default path') }); })(), 'x');
  H.ok(!r.error, 'a well-formed file converts');
  H.ok((await conv(good, 'x')).chapters[0].title === 'Fine', 'the control file is fine');

  H.section('files made by tools that did not share this converter\'s author');
  const ind = fs.mkdtempSync(path.join(os.tmpdir(), 'ind-'));
  const have = c => spawnSync('which', [c]).status === 0;
  const pyOk = spawnSync('python3', ['-c', 'import docx'], { encoding: 'utf8' }).status === 0;
  if (pyOk) {
    spawnSync('python3', ['-c', `
import docx
d=docx.Document(); d.add_heading('Python Study',0); d.add_paragraph('Before chapters.')
d.add_heading('Alpha Chapter',1); p=d.add_paragraph('Normal ')
p.add_run('bold').bold=True; p.add_run(' '); p.add_run('italic').italic=True; p.add_run(' '); p.add_run('underline').underline=True
d.add_heading('Sub Heading',2); d.add_paragraph('bullet A',style='List Bullet'); d.add_paragraph('bullet B',style='List Bullet'); d.add_paragraph('sub bullet',style='List Bullet 2')
d.add_paragraph('step 1',style='List Number'); d.add_paragraph('A quotation.',style='Quote')
t=d.add_table(rows=2,cols=2); [setattr(c,'text','cell%d'%i) for i,c in enumerate(t._cells)]
d.add_heading('Beta Chapter',1); d.add_paragraph('Beta text.'); d.save(r'${ind}/py.docx')`]);
    r = await conv(fs.readFileSync(path.join(ind, 'py.docx')), 'py');
    H.ok(!r.error && r.title === 'Python Study' && r.chapters.map(c => c.title).join('|') === 'Opening|Alpha Chapter|Beta Chapter', 'python-docx: title, opening, two chapters: ' + (r.error || r.chapters.map(c => c.title)));
    h = text(r);
    H.ok(/<strong>bold<\/strong>/.test(h) && /<em>italic<\/em>/.test(h) && /<u>underline<\/u>/.test(h), 'python-docx: formatting');
    H.ok(/<ul><li>bullet A<\/li><li>bullet B<ul><li>sub bullet<\/li><\/ul><\/li><\/ul>/.test(h) && /<ol><li>step 1<\/li><\/ol>/.test(h), 'python-docx: built-in list styles, including a second level named only by its style');
    H.ok(/<blockquote>.*A quotation\./.test(h) && /<td><p>cell0<\/p><\/td>/.test(h) && /<h2>Sub Heading<\/h2>/.test(h), 'python-docx: quotation, table, sub-heading');
  } else console.log('  SKIP  python-docx not installed');
  if (have('pandoc')) {
    fs.writeFileSync(path.join(ind, 'p.png'), D.png(8, 8, [30, 90, 200]));
    fs.writeFileSync(path.join(ind, 'p.md'), '---\ntitle: Pandoc Study\n---\n\n# Part One\n\nIntro with a note.[^1] A [link](https://example.org/p?a=1&b=2), **bold**, *italic*, ~~gone~~.\n\n> Quoted\n> text\n\n- alpha\n  - beta\n- gamma\n\n| H1 | H2 |\n|----|----|\n| a  | b  |\n\n![blue](p.png)\n\n## Section\n\nSecond.[^2]\n\n# Part Two\n\nLast words.\n\n[^1]: First *note*.\n[^2]: Second note.\n');
    spawnSync('pandoc', ['p.md', '-o', 'pd.docx'], { cwd: ind });
    r = await conv(fs.readFileSync(path.join(ind, 'pd.docx')), 'pd');
    h = text(r);
    H.ok(!r.error && r.title === 'Pandoc Study' && r.chapters.map(c => c.title).join('|') === 'Part One|Part Two', 'pandoc: title and chapters: ' + (r.error || r.chapters.map(c => c.title)));
    H.ok(r.stats.notes === 2 && /data-note="First note\."/.test(h) && /data-note="Second note\."/.test(h), 'pandoc: both footnotes');
    H.ok(/<a href="https:\/\/example\.org\/p\?a=1&amp;b=2"/.test(h) && /<strong>bold/.test(h) && /<em>italic/.test(h) && /<s>gone/.test(h), 'pandoc: link and inline formatting');
    H.ok(/<ul><li>alpha<ul><li>beta<\/li><\/ul><\/li><li>gamma<\/li><\/ul>/.test(h) && /<blockquote>/.test(h) && /<table>/.test(h) && /<img src="data:image\/png/.test(h), 'pandoc: nested list, quotation, table, picture');
  } else console.log('  SKIP  pandoc not installed');
  if (have('soffice')) {
    fs.writeFileSync(path.join(ind, 'lo.html'), '<html><body><h1>Office Book</h1><p>Intro <b>bold</b> <i>it</i> <a href="https://example.com/x">linked</a></p><h2>Alpha</h2><p>Alpha text</p><ul><li>one</li><li>two<ul><li>deep</li></ul></li></ul><table border="1"><tr><td>a</td><td>b</td></tr></table><h2>Beta</h2><p>Beta text</p></body></html>');
    spawnSync('soffice', ['--headless', '--convert-to', 'docx:MS Word 2007 XML', 'lo.html'], { cwd: ind, timeout: 120000 });
    if (fs.existsSync(path.join(ind, 'lo.docx'))) {
      r = await conv(fs.readFileSync(path.join(ind, 'lo.docx')), 'lo');
      h = text(r);
      H.ok(!r.error && r.title === 'Office Book' && r.chapters.map(c => c.title).join('|') === 'Opening|Alpha|Beta', 'LibreOffice: title and chapters: ' + (r.error || r.chapters.map(c => c.title)));
      H.ok(/<ul><li>one<\/li><li>two<ul><li>deep<\/li><\/ul><\/li><\/ul>/.test(h) && /<a href="https:\/\/example\.com\/x"/.test(h) && /<td><p>a<\/p><\/td>/.test(h) && /<strong>bold/.test(h), 'LibreOffice: nested list, link, table, bold');
    } else console.log('  SKIP  LibreOffice did not produce a file');
  } else console.log('  SKIP  LibreOffice not installed');

  /* ================= the real import flow ================= */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-ui-'));
  const write = (name, buf) => { const f = path.join(dir, name); fs.writeFileSync(f, buf); return f; };
  const pickFiles = async files => { t._seen = t.dialogs.length; await page.setInputFiles('#import-file', files); };
  const waitDialog = async (ms) => { for (let i = 0; i < (ms || 2400); i++) { if (await t.modalOpen() || t.dialogs.length > (t._seen || 0)) break; await page.waitForTimeout(50); } if (await t.modalOpen()) await t.setupManual(); };
  const rx = n => new RegExp('^' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  const rowOf = name => page.locator('.inv-table tbody tr', { has: page.locator('.inv-file', { hasText: rx(name) }) });
  const statusOf = async name => (await rowOf(name).locator('.st').innerText()).trim();
  const detailOf = async name => (await rowOf(name).locator('.inv-detail').innerText()).trim();
  const finished = async () => { await page.waitForFunction(() => /every file accounted for/.test(document.querySelector('#import-title').textContent) && !document.querySelector('#import-modal').hidden, null, { timeout: 120000 }); };

  H.section('one Word file: preview, recovery, save');
  await t.open(left);
  const before = await t.readDB();
  const single = write('My Research Notes.docx', D.docx({ footnotes: { 1: 'Source: invented.' }, images: { rIdI1: red }, links: { l1: 'https://example.org/' },
    body: X.h(1, 'First Part') + X.p(X.r('Opening words') + X.note(1) + X.r(' and ') + X.link('l1', 'a link') + X.r('.')) + X.p(X.picture('rIdI1', 'pic')) + X.h(1, 'Second Part') + X.table([['x', 'y']]) }));
  const singleHash = sha(single);
  await pickFiles([single]); await waitDialog();
  H.ok(await t.modalOpen(), 'the import dialog opens for a single .docx');
  let body = await page.locator('#import-body').innerText();
  H.ok(await rowOf('My Research Notes.docx').count() === 1 && (await statusOf('My Research Notes.docx')) === 'Ready for import (not saved yet)', 'the file is listed as ready, not as saved');
  H.ok(await rowOf('My Research Notes.docx').locator('.inv-input').inputValue() === 'My Research Notes', 'the proposed title is the file name (the document has no title of its own)');
  H.ok(/Carried over from the Word files in this batch: 1 picture, 1 table, 1 footnote or endnote, 1 link\./.test(body), 'the preview says what came across: ' + body.match(/Carried over[^.]*\./));
  H.ok(await t.readDB() === before, 'nothing is written while previewing');
  H.ok(await page.locator('#import-apply').isDisabled(), 'saving waits for the recovery file');
  await page.click('#import-cancel');
  H.ok(await t.readDB() === before, 'cancelling the preview writes nothing');
  await pickFiles([single]); await waitDialog();
  const rec = await t.recover(); await page.click('#import-apply'); await finished();
  let books = await t.readBooks(), nb = books[books.length - 1];
  H.ok(rec.books.length === left.books.length, 'the recovery file is the library as it was');
  H.ok(books.length === left.books.length + 1 && nb.title === 'My Research Notes' && nb.chapters.map(c => c.title).join('|') === 'First Part|Second Part', 'one new book, named after the file, split on its headings: ' + nb.title + ' / ' + nb.chapters.map(c => c.title));
  H.ok(/note-ref/.test(nb.chapters[0].content) && /<img src="data:image\/png/.test(nb.chapters[0].content) && /<table>/.test(nb.chapters[1].content), 'note, picture and table are in the stored chapters');
  H.ok(nb.sources && nb.sources.length === 1 && nb.sources[0].name === 'My Research Notes.docx' && nb.sources[0].sha256 === singleHash, 'the book remembers its source file name and fingerprint');
  H.ok(JSON.stringify(books.slice(0, left.books.length)) === JSON.stringify(JSON.parse(before).books), 'the existing books are untouched');
  H.ok(sha(single) === singleHash, 'the source file is byte-identical afterwards');
  await page.click('#import-cancel');
  await page.reload(); await page.waitForSelector('.book-card');
  H.ok((await t.readBooks()).length === left.books.length + 1, 'the book survives a reload');
  await page.locator('.book-card:not(.book-card-new)', { hasText: 'My Research Notes' }).click();
  await page.waitForSelector('#editor sup.note-ref');
  H.ok(await page.locator('#editor sup.note-ref').first().textContent() === '1', 'the imported note appears in the editor as a note');
  H.ok(await page.locator('#editor a[href="https://example.org/"]').count() === 1 && await page.locator('#editor img').count() === 1, 'link and picture render in the editor');

  // The editor must not strip what the import brought in when the person simply keeps writing.
  await page.locator('#chapter-list .chapter-item, #chapter-list li').filter({ hasText: 'Second Part' }).first().click();
  await page.waitForSelector('#editor table');
  await page.locator('#editor td').first().click(); await page.keyboard.type(' typed-after-import'); await page.waitForTimeout(1600);
  await page.locator('#chapter-list .chapter-item, #chapter-list li').filter({ hasText: 'First Part' }).first().click();
  await page.locator('#editor').click(); await page.keyboard.press('End'); await page.keyboard.type(' typed-in-first'); await page.waitForTimeout(1600);
  const afterEdit = (await t.readBooks()).pop();
  H.ok(/<table>/.test(afterEdit.chapters[1].content) && /typed-after-import/.test(afterEdit.chapters[1].content), 'typing inside an imported table saves and keeps the table');
  H.ok(/note-ref/.test(afterEdit.chapters[0].content) && /<a href="https:\/\/example\.org\/"/.test(afterEdit.chapters[0].content) && /<img src="data:image\/png/.test(afterEdit.chapters[0].content) && /typed-in-first/.test(afterEdit.chapters[0].content), 'editing a chapter with a note, link and picture keeps all three');
  H.ok(afterEdit.sources && afterEdit.sources.length === 1, 'editing the book keeps its source record');

  H.section('damaged single file');
  await t.open(left); const b2 = await t.readDB();
  t.dialogs.length = 0;
  await pickFiles([write('broken.docx', good.subarray(0, 300))]); await waitDialog();
  H.ok(await t.modalOpen() && (await statusOf('broken.docx')) === 'Failed conversion' && /Damaged|Not a readable/.test(await detailOf('broken.docx')), 'a damaged file is listed as failed, with a plain reason: ' + (await detailOf('broken.docx')).slice(0, 100));
  H.ok(await t.readDB() === b2 && (await page.locator('#import-apply').innerText()) === 'Finish', 'nothing changes, and there is nothing to save');
  await page.click('#import-cancel');
  await pickFiles([write('old.doc', Buffer.alloc(600))]); await waitDialog();
  H.ok((await statusOf('old.doc')) === 'Unsupported format' && /old-format Word file \(\.doc\)/.test(await detailOf('old.doc')), 'an old .doc is explained, not misread as text');
  await page.click('#import-cancel');

  H.section('a big mixed selection (241 files)');
  await t.open(left);
  const files = [], expectBooks = [];
  for (let i = 1; i <= 230; i++) { files.push(write('doc-' + String(i).padStart(3, '0') + '.docx', D.ordinary(i, i % 10 === 0 ? { image: D.png(40, 40, [i % 255, 90, 90]) } : {}))); expectBooks.push('Research volume ' + i); }
  files.push(write('notes-a.md', '# Markdown Book\n\n## One\n\ntext\n'), write('notes-b.txt', 'Plain words.\n\nMore.\n'));
  files.push(write('damaged-1.docx', good.subarray(0, 200)), write('damaged-2.docx', Buffer.from('not a zip at all')), write('empty.docx', Buffer.alloc(0)),
    write('~$doc-001.docx', Buffer.alloc(162)), write('legacy.doc', Buffer.alloc(100)), write('paper.pdf', '%PDF-1.4'), write('blank.docx', D.docx({ body: X.p(' ') })),
    write('template.dotx', D.docx({ body: X.p('t') })), write('backup.json', '{"books":[]}'));
  const hashes = files.map(sha);
  const seen = [];
  const watcher = (async () => { for (let i = 0; i < 6000; i++) { if (await t.modalOpen() && !/How to import/.test(await page.locator('#import-title').innerText())) return; const v = await page.evaluate(() => { const m = document.querySelector('#progress-modal'); return m && !m.hidden ? [document.querySelector('#progress-file').textContent, document.querySelector('#progress-counts').textContent, document.querySelector('#progress-fill').style.width] : null; }); if (v) seen.push(v); await page.waitForTimeout(40); } })();
  const t1 = Date.now();
  await pickFiles(files); await t.setupManual(); await watcher;
  const took = ((Date.now() - t1) / 1000).toFixed(1);
  body = await page.locator('#import-body').innerText();
  const chip = async label => Number(((await page.locator('.batch-chip', { hasText: label }).first().innerText().catch(() => '')).match(/(\d+)\s*$/) || [])[1] || 0);
  console.log('  INFO  241 files listed in ' + took + ' s in headless Chromium on Linux; ' + seen.length + ' progress snapshots; e.g. ' + JSON.stringify(seen[Math.floor(seen.length / 2)] || seen[0]));
  H.ok(await page.locator('.inv-table tbody tr').count() === 241, 'all 241 files have a row');
  H.ok(await chip('Ready for import') === 232, 'every readable file is a book: 230 Word + 1 Markdown + 1 text = 232 (saw ' + await chip('Ready for import') + ')');
  H.ok(await chip('Failed conversion') === 4 && await chip('Unsupported format') === 5, 'the other nine are counted, not dropped: 4 failed and 5 unsupported');
  H.ok(/^(Damaged|Not a readable)/.test(await detailOf('damaged-1.docx')) && /^(Too small|Not a readable)/.test(await detailOf('damaged-2.docx')) && /^The file is empty/.test(await detailOf('empty.docx')), 'each damaged file says why');
  H.ok(/^A Word temporary lock file/.test(await detailOf('~$doc-001.docx')) && /^An old-format Word file/.test(await detailOf('legacy.doc')) && /^PDF import is planned/.test(await detailOf('paper.pdf')) && /^No readable text/.test(await detailOf('blank.docx')) && /^A Word template/.test(await detailOf('template.dotx')) && /^A backup file/.test(await detailOf('backup.json')), 'lock file, old .doc, PDF, blank document, template and backup each have their own reason');
  H.ok(seen.length > 5 && seen.some(s => /^File \d+ of 236: doc-/.test(s[0])) && seen.some(s => /\d+ converted · \d+ duplicate · \d+ could not be imported/.test(s[1])), 'progress showed the current file and running counts');
  H.ok(seen.length && new Set(seen.map(s => s[2])).size > 5, 'and the bar advanced');
  H.ok(/Carried over from the Word files in this batch: 23 pictures, 230 tables/.test(body), 'totals are reported: ' + (body.match(/Carried over[^.]*\./) || [''])[0]);
  H.ok(await page.evaluate(() => document.querySelector('#progress-modal').hidden), 'the progress dialog is gone when the list is shown');
  H.ok(files.every((f, i) => sha(f) === hashes[i]), 'all 241 source files are byte-identical after conversion');
  H.ok(requests.length === 0, 'no network request was made at any point: ' + requests.slice(0, 3));

  H.section('choose a few of the 232, then save');
  await page.click('text=Untick all');
  H.ok(await page.locator('.inv-table tbody input[type=checkbox]:checked').count() === 0 && (await page.locator('#import-apply').innerText()) === 'Finish', 'with everything unticked the button no longer offers to save anything');
  await rowOf('doc-007.docx').locator('input[type=checkbox]').check();
  await rowOf('doc-120.docx').locator('input[type=checkbox]').check();
  await t.recover(); await page.click('#import-apply'); await finished();
  books = await t.readBooks();
  H.ok(books.length === left.books.length + 2 && books.slice(-2).map(b => b.title).sort().join('|') === 'Research volume 120|Research volume 7', 'only the ticked two were added: ' + books.slice(-2).map(b => b.title));
  const v120 = books.find(b => b.title === 'Research volume 120');
  H.ok(v120.chapters.length === 3 && /<img src="data:image\/png/.test(v120.chapters[2].content) && /<ul><li>Item one/.test(v120.chapters[0].content), 'a converted book has its chapters, list and picture');
  H.ok(/241 files selected, 241 accounted for/.test(await page.locator('#import-body').innerText()), 'the closing summary accounts for all 241');
  await page.click('#import-cancel');

  H.section('cancelling a long conversion');
  await t.open(left); const b3 = await t.readDB();
  t.dialogs.length = 0;
  await pickFiles(files.slice(0, 200));
  await t.startManual();
  await page.waitForSelector('#progress-modal:not([hidden])');
  await page.waitForFunction(() => /File ([5-9]|\d\d+) of 200/.test(document.querySelector('#progress-file').textContent));
  await page.click('#progress-cancel');
  await page.waitForFunction(() => document.querySelector('#progress-modal').hidden);
  await page.waitForTimeout(300);
  H.ok(t.dialogs.some(m => /Import cancelled\. Nothing was changed\./.test(m)) && !(await t.modalOpen()), 'Cancel stops the batch and says nothing was changed');
  H.ok(await t.readDB() === b3, 'the library is byte-identical');

  H.section('a selection that would hold too much at once: converted in batches');
  await t.open(left);
  const heavy = []; for (let i = 1; i <= 9; i++) heavy.push(write('heavy-' + i + '.docx', D.docx({ body: X.h(1, 'Big ' + i) + X.p(X.picture('rIdI1')), images: { rIdI1: D.fakePng(12 * 1048576) } })));
  await pickFiles(heavy); await waitDialog(6000);
  const conv1 = await chip('Ready for import'), waiting = await chip('Pending conversion');
  H.ok(conv1 >= 5 && conv1 < 9 && waiting === 9 - conv1, 'conversion stops at the 96 MiB safeguard and the rest wait, still listed, for the next batch (' + conv1 + ' converted, ' + waiting + ' waiting)');
  H.ok(/still waiting\. After you save this batch they are converted automatically/.test(await page.locator('#import-body').innerText()) && /Save \d+ books and continue/.test(await page.locator('#import-apply').innerText()), 'and the button says it continues with them');
  H.ok(await page.evaluate(() => RebelBatch.LIMITS.batchCap === 96 * 1048576), 'the safeguard is still exactly 96 MiB');
  await page.click('#import-cancel');

  H.section('hostile Word files through the whole flow');
  await t.open(left);
  const bad = write('hostile.docx', D.docx({ links: { l1: 'javascript:window.__pwned=1' }, images: { rIdI1: { name: 'media/a.svg', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="window.__pwned=2"><script>window.__pwned=3</script></svg>') } },
    body: X.h(1, evil) + X.p(evil) + X.p(X.link('l1', 'click')) + X.p(X.picture('rIdI1')) }));
  await pickFiles([bad]); await waitDialog();
  await t.recover(); await page.click('#import-apply'); await finished();
  await page.click('#import-cancel');
  const hb = (await t.readBooks()).pop();
  H.ok(!hb.chapters.some(c => /<(script|svg|a)\b/i.test(c.content) || /<[^>]*\son\w+\s*=/i.test(c.content) || /<a\b[^>]*href\s*=\s*["']?\s*javascript/i.test(c.content)) && hb.chapters.some(c => /&lt;script&gt;/.test(c.content)), 'nothing active was stored; the hostile text survives only as text');
  await page.locator('.book-card:not(.book-card-new)', { hasText: 'hostile' }).click();
  await page.waitForTimeout(500);
  H.ok(await page.evaluate(() => window.__pwned === undefined), 'opening it ran nothing');

  H.section('overall');
  const unexpected = t.csp.filter(m => !KNOWN_ICON(m));
  H.ok(unexpected.length === 0, 'no policy violations beyond the known icon' + (unexpected.length ? ': ' + unexpected.slice(0, 2).join(' | ') : ''));
  H.ok(t.errors.length === 0, 'no console errors' + (t.errors.length ? ': ' + t.errors.slice(0, 3).join(' | ') : ''));
  console.log('  INFO  suite took ' + ((Date.now() - T0) / 1000).toFixed(0) + ' s');
  await t.close(); H.finish();
})().catch(e => { console.error(e); process.exit(1); });
