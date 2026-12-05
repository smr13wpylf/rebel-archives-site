/* Tests for js/batch.js — run with:  node tests/batch.test.js
   Plain Node, no dependencies, invented data only. */
const crypto = require('crypto');
const B = require('../js/batch.js');
const { book, ch, P } = require('./fixtures/synthetic-libraries.js');

let pass = 0, fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          expected ${JSON.stringify(expected)}\n          got      ${JSON.stringify(actual)}`));
  ok ? pass++ : fail++;
}
const ok = (label, cond) => check(label, !!cond, true);
const section = s => console.log('\n-- ' + s + ' --');

section('SHA-256 (the fallback used where the browser has none)');
let same = true;
[0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 121, 1000, 65536, 300001].forEach(n => {
  const b = crypto.randomBytes(n);
  if (B.sha256Sync(new Uint8Array(b)) !== crypto.createHash('sha256').update(b).digest('hex')) { same = false; console.log('   differs at ' + n + ' bytes'); }
});
ok('agrees with Node at every block boundary and for 300 kB', same);
check('the empty input', B.sha256Sync(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
check('"abc"', B.sha256Sync(B.utf8('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
B.sha256Hex(B.utf8('abc')).then(h => check('sha256Hex agrees with the synchronous one', h, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));

section('classifying files');
const k = (n, m) => { const c = B.classify(n, m || ''); return c.kind + '/' + c.status; };
check('Word and macro-enabled Word', [k('a.docx'), k('A.DOCM')], ['word/pending', 'word/pending']);
check('Markdown, text, HTML', [k('a.md'), k('a.txt'), k('a.html'), k('a.htm'), k('a.markdown'), k('x', 'text/plain')], ['text/pending', 'text/pending', 'text/pending', 'text/pending', 'text/pending', 'text/pending']);
check('PNG, JPG, JPEG and WebP are images, kept apart from documents', [k('a.png'), k('a.JPG'), k('a.jpeg'), k('a.webp'), k('x', 'image/webp')], Array(5).fill('image/image'));
check('other picture formats are not cover candidates', [k('a.heic'), k('a.gif'), k('a.svg'), k('a.tiff')], Array(4).fill('other/unsupported'));
check('a backup is never converted, even with a text type', [k('b.json'), k('b.json', 'text/plain'), k('x', 'application/json')], Array(3).fill('other/unsupported'));
check('lock file, old .doc, template, rtf, odt', [k('~$a.docx'), k('a.doc'), k('a.dotx'), k('a.rtf'), k('a.odt')], Array(5).fill('other/unsupported'));
ok('PDF and EPUB are named as planned, not as broken', /planned/.test(B.classify('a.pdf').detail) && /planned/.test(B.classify('a.epub').detail));
ok('an image is never described as assigned', /Nothing was imported or assigned/.test(B.classify('a.png').detail));
check('unknown types keep the established wording', B.classify('x.xyz').detail, 'not a Word, Markdown, text or HTML file.');
check('natural order', ['chapter10', 'chapter2', 'chapter1'].sort(B.naturalCompare), ['chapter1', 'chapter2', 'chapter10']);
check('stem', [B.stem('My Notes.docx'), B.stem('a.b.md'), B.stem('.docx')], ['My Notes', 'a.b', 'Imported book']);

section('the memory budget shrinks as the library grows, and never exceeds the cap');
const MB = 1048576;
check('empty library: the full 96 MiB', B.budget(0) / MB, 96);
check('a 91 MB library still gets the full cap', B.budget(91 * MB) / MB, 96);
check('a 150 MB library: what is left of the ceiling', B.budget(150 * MB) / MB, 42);
check('a 187 MB library: the floor', B.budget(187 * MB) / MB, 16);
check('a library beyond the ceiling still gets the floor, so work can continue', B.budget(900 * MB) / MB, 16);
let mono = true, prev = Infinity;
for (let l = 0; l <= 300; l += 5) { const b = B.budget(l * MB); if (b > prev || b > B.LIMITS.batchCap || b < B.LIMITS.floor) mono = false; prev = b; }
ok('never grows with the library, never above the cap, never below the floor', mono);
ok('the safeguard itself is unchanged: 96 MiB', B.LIMITS.batchCap === 96 * MB);

section('provenance on a book is rebuilt field by field');
const H = 'a'.repeat(64);
check('a good record survives', B.cleanSources([{ name: 'a.docx', size: 10, modified: 5, sha256: H, contentSha256: H, converter: 'docx-1', importedAt: 7, session: 's1' }]),
  [{ name: 'a.docx', size: 10, modified: 5, sha256: H, contentSha256: H, converter: 'docx-1', importedAt: 7, session: 's1' }]);
check('extra fields, bad hashes and wrong types are dropped', B.cleanSources([{ name: 'a', sha256: 'XYZ', size: -4, evil: '<script>', text: 'manuscript', importedAt: 'soon' }]),
  [{ name: 'a', size: 0, modified: 0, sha256: '', contentSha256: '', converter: '', importedAt: 0, session: '' }]);
check('not an array, or junk entries', [B.cleanSources(null), B.cleanSources('x'), B.cleanSources([null, 3, 'x', {}])], [[], [], []]);
check('at most 100 entries per book', B.cleanSources(Array.from({ length: 150 }, (_, i) => ({ name: 'f' + i }))).length, 100);
check('a very long name is cut', B.cleanSources([{ name: 'n'.repeat(900) }])[0].name.length, 500);

section('duplicate detection');
const LONG = n => P('A sentence long enough to count as evidence, number ' + n + '.');
const lib = [
  Object.assign(book('b1', 'Imported Volume', [ch('c1', 'One', LONG(1)), ch('c2', 'Two', LONG(2)), ch('c3', 'Short', P('Hi'))]), { sources: [{ name: 'vol.docx', sha256: 'f'.repeat(64), contentSha256: 'e'.repeat(64) }] }),
  book('b2', 'Typed Book', [ch('d1', 'Typed', LONG(9))])
];
const idx = B.indexLibrary(lib);
check('the same file bytes, under any name', !!B.duplicateOf(idx, 'f'.repeat(64), '', []), true);
check('the same converted content, from different bytes', !!B.duplicateOf(idx, '0'.repeat(64), 'e'.repeat(64), []), true);
check('the sentence names the book it matches', /"Imported Volume"/.test(B.duplicateOf(idx, 'f'.repeat(64), '', [])), true);
check('every substantial chapter already present: a duplicate', !!B.duplicateOf(idx, '', '', [{ title: 'x', content: LONG(1) }, { title: 'y', content: LONG(2) }]), true);
check('even when the library book was never imported from a file', !!B.duplicateOf(idx, '', '', [{ title: 'x', content: LONG(9) }]), true);
check('one new chapter among old ones is NOT a duplicate', B.duplicateOf(idx, '', '', [{ title: 'x', content: LONG(1) }, { title: 'y', content: LONG(77) }]), '');
check('unknown file, unknown content', B.duplicateOf(idx, '1'.repeat(64), '2'.repeat(64), [{ title: 'x', content: LONG(5) }]), '');
check('trivially short chapters are no evidence', B.duplicateOf(idx, '', '', [{ title: 'Short', content: P('Hi') }]), '');
check('an empty document matches nothing', B.duplicateOf(idx, '', '', []), '');
check('an empty library matches nothing', B.duplicateOf(B.indexLibrary([]), 'f'.repeat(64), 'e'.repeat(64), [{ content: LONG(1) }]), '');

section('reconciliation accounts for every file');
const E = statuses => statuses.map((s, i) => ({ name: 'f' + i, status: s }));
let r = B.reconcile(E(['imported', 'imported', 'duplicate', 'failed', 'unsupported', 'image', 'skipped', 'pending', 'ready', 'converting', 'converted']));
ok('every status of the fixed list is counted, and the counts add up to the selection', r.accounted && r.total === 11 && Object.values(r.counts).reduce((a, b) => a + b, 0) === 11);
check('counts', [r.counts.imported, r.counts.duplicate, r.counts.image, r.counts.pending], [2, 1, 1, 1]);
r = B.reconcile(E(['imported', 'mystery']));
ok('a status outside the list is reported, not hidden', !r.accounted && r.unknown === 1);
ok('an empty selection is trivially accounted for', B.reconcile([]).accounted);
check('the labels keep "ready" and "saved" apart', [B.LABEL.ready, B.LABEL.imported], ['Ready for import (not saved yet)', 'Saved to library']);
check('ten statuses, each with a label', B.ORDER.every(s => typeof B.LABEL[s] === 'string' && B.LABEL[s]) && B.ORDER.length === 10, true);

section('the manifest');
const session = { id: 'sess1', startedAt: 1700000000000, batch: 2, entries: [
  { name: 'Normal, with "quotes".docx', size: 100, modified: 1700000000000, kind: 'word', status: 'imported', title: 'A Book', proposedTitle: 'A Book', chapters: 3, words: 900, fileSha: H, contentSha: H, batch: 1, bookId: 'bk1', importedAt: 1700000001000 },
  { name: '=HYPERLINK("http://evil.invalid","x").docx', size: 5, kind: 'word', status: 'failed', detail: 'Damaged: a part inside it failed its checksum.' },
  { name: '+cmd|calc.md', size: 1, kind: 'text', status: 'duplicate', duplicateOf: 'The same file was imported before, as "A Book".' },
  { name: '@sum.png', size: 2, kind: 'image', status: 'image' }
] };
const m = B.manifest(session, 1700000002000);
check('format and totals', [m.format, m.version, m.selected, m.accountedFor, m.files.length], ['rebel-archives-import-manifest', 1, 4, true, 4]);
ok('fingerprints and the saved book id are recorded', m.files[0].file_sha256 === H && m.files[0].content_sha256 === H && m.files[0].saved_book_id === 'bk1');
ok('the manifest holds no manuscript text: only these columns', Object.keys(m.files[0]).join() === B.COLUMNS.join());
const csv = B.manifestCSV(session, 1700000002000);
ok('CSV starts with a byte-order mark (so a spreadsheet reads the UTF-8) and has a header', csv.charCodeAt(0) === 0xFEFF && /^﻿index,file_name,/.test(csv));
const rows = csv.trim().split('\r\n');
check('one line per file plus the header', rows.length, 5);
ok('quotes and commas are escaped', /"Normal, with ""quotes""\.docx"/.test(csv));
ok('a file name that would run as a formula is neutralised', /,"'=HYPERLINK/.test(csv) && /,'\+cmd\|calc\.md/.test(csv) && /,'@sum\.png/.test(csv));
ok('no cell in the file starts with = + - @ unquoted', rows.slice(1).every(line => !/(^|,)[=+@]/.test(line.replace(/"[^"]*"/g, '""'))));
check('csvCell of numbers and empties', [B.csvCell(5), B.csvCell(''), B.csvCell(undefined)], ['5', '', '']);

section('the session journal: what is written, and what is rebuilt on reading');
const sess = { id: 'S1', startedAt: 1700000000000, state: 'running', options: { naming: 'filename', unique: false, dup: 'ask' }, recovery: { filename: 'rec.json', bytes: 99, books: 4, at: 5 },
  saved: 2, batch: 1, entries: [{ name: 'a.docx', size: 5, kind: 'word', status: 'imported', title: 'A', fileSha: H, bookId: 'bk1', manuscript: 'SECRET TEXT', file: {} }, { name: 'b.md', size: 6, kind: 'text', status: 'weird' }],
  journalBatches: [{ n: 1, intentAt: 9, items: [{ entry: 0, bookId: 'bk1', title: 'A', fp: H, text: 'SECRET' }, { entry: 1, bookId: '', title: 'x' }] }] };
const rec = B.journalRecord(sess, 77);
ok('only the named fields are written: no file, no text', !/SECRET|manuscript/.test(JSON.stringify(rec)) && rec.entries[0].file === undefined);
check('options, state and counts', [rec.state, rec.options.naming, rec.options.unique, rec.options.dup, rec.saved, rec.batchCount, rec.updatedAt], ['running', 'filename', false, 'ask', 2, 1, 77]);
check('an unknown status is read back as pending, never as saved', rec.entries[1].status, 'pending');
check('an item without a book id is dropped', rec.batches[0].items.length, 1);
const back = B.cleanRecord(JSON.parse(JSON.stringify(rec)));
check('a record survives storage unchanged', JSON.stringify(back), JSON.stringify(rec));
check('junk is refused, not guessed at', [B.cleanRecord(null), B.cleanRecord({ id: 'x' }), B.cleanRecord({ entries: [] }), B.cleanRecord('s')], [null, null, null, null]);
ok('a hostile record is rebuilt', (r => r && r.entries[0].name.length === 500 && r.state === 'paused' && r.entries[0].fileSha === '')(B.cleanRecord({ id: 'z', state: '<script>', entries: [{ name: 'n'.repeat(900), fileSha: 'nothex' }] })));
check('final states', [B.isFinal({ state: 'finished' }), B.isFinal({ state: 'cancelled' }), B.isFinal({ state: 'rolledback' }), B.isFinal({ state: 'running' }), B.isFinal({ state: 'paused' })], [true, true, true, false, false]);

section('book fingerprint: any edit changes it, bookkeeping does not');
const bk = (o) => Object.assign({ id: 'i', title: 'T', author: '', notePlacement: 'foot', updatedAt: 1, lastTotalWords: 3, chapters: [{ id: 'c', title: 'One', content: '<p>x</p>' }] }, o);
const f0 = B.bookFingerprintText(bk({}));
check('ids, times, word counts and spine are ignored', B.bookFingerprintText(bk({ id: 'other', updatedAt: 99, lastTotalWords: 7, spine: '#fff', chapters: [{ id: 'zz', title: 'One', content: '<p>x</p>' }] })), f0);
ok('title, author, cover, note placement, chapter text, chapter title and chapter count each change it',
  [bk({ title: 'U' }), bk({ author: 'a' }), bk({ cover: 'data:x' }), bk({ notePlacement: 'end' }), bk({ chapters: [{ title: 'One', content: '<p>y</p>' }] }), bk({ chapters: [{ title: 'Uno', content: '<p>x</p>' }] }),
    bk({ chapters: [{ title: 'One', content: '<p>x</p>' }, { title: '', content: '' }] })].every(b => B.bookFingerprintText(b) !== f0));

section('settling a batch whose commit mark is missing');
const jr = { batches: [{ n: 1, committedAt: 5, items: [{ bookId: 'a' }] }, { n: 2, items: [{ bookId: 'b' }, { bookId: 'c' }] }, { n: 3, items: [{ bookId: 'd' }] }, { n: 4, items: [{ bookId: 'e' }, { bookId: 'f' }] }, { n: 5, aborted: true, items: [{ bookId: 'g' }] }] };
check('present = committed, absent = not committed, mixed = flagged; marked and aborted batches are left alone',
  B.settleBatches(jr, { b: true, c: true, e: true }), [{ n: 2, outcome: 'committed' }, { n: 3, outcome: 'notCommitted' }, { n: 4, outcome: 'partial' }]);

section('rollback plan: only this session’s books, only if unchanged');
const rb = { batches: [{ n: 1, committedAt: 1, items: [{ bookId: 'a', title: 'A', fp: 'F1' }, { bookId: 'b', title: 'B', fp: 'F2' }, { bookId: 'c', title: 'C', fp: 'F3' }, { bookId: 'n', title: 'N', fp: '' }] }, { n: 2, items: [{ bookId: 'a', title: 'A', fp: 'F1' }, { bookId: 'd', title: 'D', fp: 'F4' }] }] };
const plan = B.rollbackPlan(rb, { a: true, b: true, n: true, zzz: true }, { a: 'F1', b: 'CHANGED', n: 'whatever', zzz: 'F9' });
check('unchanged is removed', plan.remove.map(x => x.id), ['a']);
check('edited, or with no record of its state, is kept with a reason', plan.keep.map(x => x.id + ':' + /edited|no record/.exec(x.reason)[0]), ['b:edited', 'n:no record']);
check('absent is reported, a book of someone else’s is never touched', [plan.missing.map(x => x.id), [...plan.remove, ...plan.keep, ...plan.missing].some(x => x.id === 'zzz')], [['c', 'd'], false]);
check('a book named twice is planned once', [...plan.remove, ...plan.keep, ...plan.missing].filter(x => x.id === 'a').length, 1);

section('choosing the files again to resume');
const ents = [{ name: 'a.docx', size: 1 }, { name: 'b.docx', size: 2 }, { name: 'b.docx', size: 2 }, { name: 'c.md', size: 3 }];
const mf = B.matchFiles(ents, [{ name: 'b.docx', size: 2 }, { name: 'a.docx', size: 1 }, { name: 'new.md', size: 9 }, { name: 'c.md', size: 4 }]);
check('paired by name and size, each file once', [mf.byEntry[0], mf.byEntry[1], mf.byEntry[2], mf.byEntry[3]], [1, 0, undefined, undefined]);
check('entries with no file, and files with no entry', [mf.missing, mf.extra], [[2, 3], [2, 3]]);

setTimeout(() => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }, 50);
