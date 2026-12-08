/* Tests for the pure and file-reading parts of js/staged.js (D-025 P2, D-027): sizing, transaction batching, fingerprints, the sanitization
   report, and planning a restore from backup files of every shape the app has ever written. No browser, no storage. Run:  node tests/staged.test.js
   Synthetic data only. The IndexedDB side (staging, verifying, switching) is tested in tests/browser/staged.browser.js. */
const fs = require('fs'), os = require('os'), path = require('path');
const S = require('../js/staged.js');
const Backup = require('../js/backup.js');
const { writeBackup } = require('./fixtures/staged-fixtures.js');
const { rich } = require('./fixtures/storage-libraries.js');

let pass = 0, fail = 0;
function check(label, ok, detail) { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          ${detail || ''}`)); ok ? pass++ : fail++; }
const MIB = 1048576;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-test-'));
const asFile = (f) => new File([fs.readFileSync(f)], path.basename(f));
const copy = o => JSON.parse(JSON.stringify(o));
const mk = (id, n, extra) => Object.assign({ id, title: 'Book ' + id, author: 'A', spine: '#123', createdAt: 1, updatedAt: 2, goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0,
  chapters: Array.from({ length: n }, (_, i) => ({ id: id + '-c' + i, title: 'C' + i, content: '<p>text ' + id + i + '</p>' })) }, extra || {});
const lib = (...books) => ({ version: 1, settings: {}, books });

(async () => {
  console.log('\n-- sizes and transaction batches (D-025 R2) --');
  check('a string weighs its length; a character above U+00FF doubles it', S.storedBytes('abc') === 3 && S.storedBytes('ab☃') === 6, S.storedBytes('ab☃'));
  check('objects add their keys and values', S.storedBytes({ ab: 'xyz', n: 1 }) === 2 + 3 + 1 + 8);
  const units = n => Array.from({ length: n }, (_, i) => ({ store: 'chapters', key: i, value: null, bytes: 10 * MIB }));
  let b = S.packBatches(units(10), 48 * MIB, 96 * MIB);
  check('ten 10 MiB records at a 48 MiB budget are three transactions of 40, 40, 20 MiB', b.length === 3 && b.map(x => x.bytes / MIB).join() === '40,40,20', b.map(x => x.bytes / MIB).join());
  check('no transaction exceeds the budget when every record fits', S.packBatches(units(37), 48 * MIB).every(x => x.bytes <= 48 * MIB));
  check('order is preserved and nothing is dropped', S.packBatches(units(37), 48 * MIB).reduce((a, x) => a.concat(x.units.map(u => u.key)), []).join() === Array.from({ length: 37 }, (_, i) => i).join());
  b = S.packBatches([{ key: 'big', bytes: 70 * MIB }, { key: 'x', bytes: 1 * MIB }], 48 * MIB, 96 * MIB);
  check('a record between the budget and the hard limit gets a transaction of its own, never shared', b.length === 2 && b[0].units.length === 1 && b[0].bytes === 70 * MIB);
  let err = null; try { S.packBatches([{ key: 'huge', bytes: 97 * MIB }], 48 * MIB, 96 * MIB); } catch (e) { err = e; }
  check('a record over the hard limit is refused, not split and not written over the limit', err && err.name === 'RecordTooLargeError' && err.bytes === 97 * MIB);
  check('the budget can never be set above the hard limit', S.packBatches(units(20), 500 * MIB, 96 * MIB).every(x => x.bytes <= 96 * MIB));

  console.log('\n-- fingerprints: what is stored must equal what was meant to be stored --');
  const rec = { id: 'c1', title: 'T', content: '<p>x</p>' };
  const h1 = await S.recordHash(rec), h2 = await S.recordHash(JSON.parse(JSON.stringify(rec)));
  check('the same record hashes the same, however it was copied', h1 === h2 && /^[0-9a-f]{64}$/.test(h1));
  check('one changed character changes the hash', (await S.recordHash(Object.assign({}, rec, { content: '<p>y</p>' }))) !== h1);
  check('key order is part of what is stored', (await S.recordHash({ title: 'T', id: 'c1', content: '<p>x</p>' })) !== h1);
  check('an undefined field (as sanitizing leaves for a missing cover) does not change the hash', (await S.recordHash(Object.assign({}, rec, { cover: undefined }))) === h1);
  const fp = await S.fingerprintOf({ id: 'b', chapters: ['c1', 'c2'] }, [rec, { id: 'c2', title: '', content: '' }]);
  check('a book fingerprint depends on chapter order', fp !== await S.fingerprintOf({ id: 'b', chapters: ['c1', 'c2'] }, [{ id: 'c2', title: '', content: '' }, rec]));
  check('…and on every chapter, including an empty one that might be mistaken for unloaded', fp !== await S.fingerprintOf({ id: 'b', chapters: ['c1', 'c2'] }, [rec, { id: 'c2', title: '', content: 'x' }]));

  console.log('\n-- the sanitization report names fields, never content --');
  const raw = { id: 'b', title: 'T', secret: 'private words', lastTotalWords: 5, chapters: [{ id: 'c', title: 't', content: 'c', extra: 1 }] };
  const clean = { id: 'b', title: 'T', lastTotalWords: 9, spine: '#1', chapters: [{ id: 'c', title: 't', content: 'c' }] };
  const d = S.describeSanitization(raw, clean);
  check('dropped, changed and added fields are listed', ['dropped: secret', 'changed: lastTotalWords', 'added: spine', 'dropped: chapter field extra'].every(x => d.includes(x)), d.join('|'));
  check('the report holds field names only (no value appears in it)', !JSON.stringify(d).includes('private words'));
  check('an unchanged book reports nothing', S.describeSanitization({ id: 'b', chapters: [{ id: 'c', title: '', content: 'z' }] }, { id: 'b', chapters: [{ id: 'c', title: '', content: 'z' }] }).length === 0);

  console.log('\n-- planning: every backup shape the app has written, read one book at a time, nothing created --');
  const L = lib(mk('a', 3), mk('b', 2, { cover: 'data:image/png;base64,AAAA' }), mk('c', 0));
  let files = (await writeBackup(dir, 'v1', L, { trailer: false })).map(asFile);
  let p = await S.plan(files, {});
  check('a v1 backup without checksums is accepted, said plainly, and every book is fingerprinted', p.ok && !p.hasIntegrity && p.warnings.some(w => /before checksums/.test(w)) && p.books.every(x => /^[0-9a-f]{64}$/.test(x.sha256)) && p.totals.books === 3 && p.totals.chapters === 5, JSON.stringify(p.blocking));
  files = (await writeBackup(dir, 'tr', L)).map(asFile);
  p = await S.plan(files, {});
  check('a backup with the D-024 trailer: every book checked against its checksum', p.ok && p.hasIntegrity && p.verified === 3 && p.warnings.length === 0, JSON.stringify(p));
  const again = await S.plan(files, {});
  check('planning twice gives the same fingerprints (what staging will compare against)', JSON.stringify(again.books.map(x => x.sha256)) === JSON.stringify(p.books.map(x => x.sha256)));
  check('the plan holds titles and counts, never chapter text', !JSON.stringify(p).includes('text a0') && p.books[0].title === 'Book a');
  files = (await writeBackup(dir, 'set', lib(...Array.from({ length: 9 }, (_, i) => mk('s' + i, 2))), { parts: 3 })).map(asFile);
  p = await S.plan(files.slice().reverse(), {});
  check('a set of three parts, chosen in the wrong order, is put together in part order', p.ok && p.totals.books === 9 && p.fileNames.join() === files.map(f => f.name).join() && p.books.map(x => x.id).join() === Array.from({ length: 9 }, (_, i) => 's' + i).join(), JSON.stringify(p.blocking));
  p = await S.plan(files.slice(0, 2), {});
  check('a set with a part missing is refused, naming it', !p.ok && p.blocking.some(x => /Missing part 3 of 3/.test(x.message)), JSON.stringify(p.blocking));
  const other = (await writeBackup(dir, 'other', lib(mk('z', 1)), { parts: 1 })).map(asFile);
  p = await S.plan([files[0], other[0]], {});
  check('files from different backups are refused', !p.ok, JSON.stringify(p.blocking));

  fs.writeFileSync(path.join(dir, 'bare.json'), JSON.stringify([mk('a', 1)]));
  p = await S.plan([asFile(path.join(dir, 'bare.json'))], {});
  check('a bare list of books is not a whole-library backup: refused, pointed to Import as copies', !p.ok && p.blocking[0].code === 'not-library' && /Import as copies/.test(p.blocking[0].message));
  fs.writeFileSync(path.join(dir, 'single.json'), JSON.stringify(mk('a', 1)));
  p = await S.plan([asFile(path.join(dir, 'single.json'))], {});
  check('a single book is refused the same way', !p.ok && p.blocking[0].code === 'not-library');
  fs.writeFileSync(path.join(dir, 'empty-lib.json'), JSON.stringify({ version: 1, books: [] }));
  p = await S.plan([asFile(path.join(dir, 'empty-lib.json'))], {});
  check('a backup with no books is refused (restoring it would only empty the library)', !p.ok && p.blocking.some(x => x.code === 'empty'));
  fs.writeFileSync(path.join(dir, 'damaged.json'), JSON.stringify(L, null, 2).slice(0, 300));
  err = null; try { await S.plan([asFile(path.join(dir, 'damaged.json'))], {}); } catch (e) { err = e; }
  check('a truncated file is an error that names the file, with nothing planned', err && err.fileName === 'damaged.json' && /ends in the middle|incomplete/i.test(err.message), err && err.message);
  fs.writeFileSync(path.join(dir, 'zero.json'), '');
  err = null; try { await S.plan([asFile(path.join(dir, 'zero.json'))], {}); } catch (e) { err = e; }
  check('an empty file is an error', !!err);
  fs.writeFileSync(path.join(dir, 'notjson.json'), 'hello there, I am not a backup at all');
  err = null; try { await S.plan([asFile(path.join(dir, 'notjson.json'))], {}); } catch (e) { err = e; }
  check('text that is not JSON is an error', !!err);

  // tamper: change one letter inside a book of a checksummed backup
  const tf = (await writeBackup(dir, 'tamper', L))[0];
  fs.writeFileSync(tf, fs.readFileSync(tf, 'utf8').replace('text a1', 'text a2'));
  p = await S.plan([asFile(tf)], {});
  check('a changed book in a checksummed backup is caught and cannot be staged', !p.ok && p.blocking.some(x => x.code === 'integrity') && /checksum/i.test(p.blocking[0].message), JSON.stringify(p.blocking));

  // duplicates
  const dups = lib(mk('d', 2), mk('d', 2), Object.assign(mk('e', 2), { chapters: [{ id: 'x', title: '', content: 'a' }, { id: 'x', title: '', content: 'b' }] }), Object.assign(mk('f', 1), { id: '' }));
  p = await S.plan((await writeBackup(dir, 'dups', dups, { trailer: false })).map(asFile), { uid: (() => { let n = 0; return () => 'fresh' + (++n); })() });
  check('repeated and missing ids are renumbered, and said so', p.ok && p.remappedBooks === 2 && new Set(p.books.map(x => x.id)).size === 4 && p.warnings.some(w => /book id/.test(w)) && p.warnings.some(w => /chapter id/.test(w)), JSON.stringify(p.warnings));
  check('the original id is remembered beside the new one', p.books[1].srcId === 'd' && p.books[1].id === 'fresh1');

  // damaged entries
  const odd = lib(mk('o', 1)); odd.books[0].chapters[0].content = 42;
  p = await S.plan((await writeBackup(dir, 'odd', odd, { trailer: false })).map(asFile), {});
  check('a chapter whose text is not text is refused as damaged, as a restore always has', !p.ok && p.blocking.some(x => x.code === 'invalid'), JSON.stringify(p.blocking));

  // oversized record
  const bigc = lib(mk('big', 1)); bigc.books[0].chapters[0].content = 'x'.repeat(3 * MIB);
  p = await S.plan((await writeBackup(dir, 'big', bigc, { trailer: false })).map(asFile), { hardLimit: 2 * MIB });
  check('one chapter over the write limit is refused at planning, naming the book, before anything exists', !p.ok && p.blocking.some(x => x.code === 'record-too-large' && /Book big/.test(x.message)), JSON.stringify(p.blocking));
  const wide = lib(mk('w', 1)); wide.books[0].chapters[0].content = '☃'.repeat(1.2 * MIB);
  p = await S.plan((await writeBackup(dir, 'wide', wide, { trailer: false })).map(asFile), { hardLimit: 2 * MIB });
  check('text with characters above U+00FF counts double (it is stored as UTF-16)', !p.ok && p.blocking.some(x => x.code === 'record-too-large'), JSON.stringify(p.blocking.map(x => x.code)));
  p = await S.plan((await writeBackup(dir, 'fits', bigc, { trailer: false })).map(asFile), { hardLimit: 4 * MIB });
  check('the same chapter is accepted under a bigger limit', p.ok);

  // the rich fixture
  p = await S.plan((await writeBackup(dir, 'rich', rich, { parts: 2 })).map(asFile), {});
  check('the rich synthetic library (hostile markup, covers, unknown fields) plans cleanly as a two-part set', p.ok && p.totals.books === rich.books.length, JSON.stringify(p.blocking));
  const cancel = { n: 0 };
  err = null; try { await S.plan(files, { cancelled: () => ++cancel.n > 2 }); } catch (e) { err = e; }
  check('planning can be stopped and then holds nothing', err && err.code === 'cancelled');

  console.log('\n-- what a page that finds an unfinished operation may offer --');
  const ins = (o) => Object.assign({ operation: null, generations: [] }, o);
  const A = 'rebelArchives2';
  let a = S.recoveryActions(ins({ operation: { id: 'o', kind: 'staged-restore', db: A + '-gx', state: 'abandoned' }, generations: [{ name: A + '-gx', role: 'staging-incomplete', complete: false, books: 12 }] }));
  check('an unfinished copy: discard it or keep it, nothing else', a.length === 1 && a[0].code === 'staging-incomplete' && a[0].actions.join() === 'discard,keep');
  a = S.recoveryActions(ins({ operation: { id: 'o', kind: 'staged-restore', db: A + '-gx' }, generations: [{ name: A + '-gx', role: 'staged-complete', complete: true, books: 650 }] }));
  check('a finished, unactivated copy: review or discard', a[0].code === 'staged-copy' && a[0].actions.join() === 'review,discard');
  a = S.recoveryActions(ins({ operation: { id: 'o', kind: 'staged-restore', db: A + '-gx' }, generations: [] }));
  check('a record whose copy is gone: clear the record', a[0].code === 'staging-gone' && a[0].actions.join() === 'clear');
  a = S.recoveryActions(ins({ generations: [{ name: A + '-g1', role: 'active-retiring', complete: true }] }));
  check('an interrupted switch: finish it or keep the previous library', a[0].code === 'interrupted-activation' && a[0].actions.join() === 'finish,keep-previous');
  a = S.recoveryActions(ins({ generations: [{ name: A + '-g9', role: 'unreferenced-complete', complete: true }] }));
  check('a leftover nothing names is never offered for discarding', a.length === 0);
  a = S.recoveryActions(ins({ generations: [{ name: A + '-g1', role: 'previous', complete: true }, { name: A + '-g0', role: 'retained', complete: true }] }));
  check('a kept earlier library is never offered for discarding', a.length === 0);
  a = S.recoveryActions(ins({ operation: { id: 'o', kind: 'merge', db: A + '-gx' }, generations: [{ name: A + '-gx', role: 'staged-complete', complete: true }] }));
  check('an operation of another kind is not this feature\'s to offer', a.length === 0);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
