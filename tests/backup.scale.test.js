/* Backup engine past the JavaScript string limit (D-024). Run:  node tests/backup.scale.test.js
   Slow (a minute or two) and uses a few GB of disk in the temp folder and some GB of RAM; run under --scale.
   Synthetic, deterministic data. This is Node on Linux: it proves the engine, not any browser's Blob or download.

   Two libraries: about 700 MB (written as a set of 128 MiB parts) and about 1.1 GB (written as ONE file, streamed to
   disk piece by piece). Both are larger than the 536,870,888-character string limit, which the test demonstrates
   with the very call that failed on the real device. */
const fs = require('fs'), os = require('os'), path = require('path');
const B = require('../js/backup.js');
const S = require('./fixtures/scale-library.js');

let pass = 0, fail = 0;
const ok = (label, cond) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}`); cond ? pass++ : fail++; };
const section = s => console.log('\n-- ' + s + ' --');
const info = s => console.log('  INFO  ' + s);
const MIB = 1048576, mb = n => (n / 1e6).toFixed(0) + ' MB', sec = ms => (ms / 1000).toFixed(1) + ' s', rss = () => Math.round(process.memoryUsage().rss / 1e6) + ' MB';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-scale-'));
const fdSource = file => {
  const fd = fs.openSync(file, 'r'), size = fs.fstatSync(fd).size;
  return { size, name: path.basename(file), close: () => fs.closeSync(fd), read: (a, b) => new Promise((res, rej) => { const buf = Buffer.alloc(b - a); fs.read(fd, buf, 0, b - a, a, (e, n) => e ? rej(e) : res(new Uint8Array(buf.buffer, buf.byteOffset, n))); }) };
};
const writeBlob = async (blob, file) => {
  const fd = fs.openSync(file, 'w'); let at = 0;
  for (let off = 0; off < blob.size; off += 32 * MIB) { const b = Buffer.from(await blob.slice(off, Math.min(blob.size, off + 32 * MIB)).arrayBuffer()); fs.writeSync(fd, b, 0, b.length, at); at += b.length; }
  fs.closeSync(fd);
};

async function scenario(label, books, chapters, bytes, mode) {
  section(label);
  let t0 = Date.now();
  const lib = S.make({ tag: label[0], books, chapters, bytes, seed: 7 });
  lib.books.forEach((b, i) => { b.sources = [{ name: 'f' + i + '.docx', size: 1 + i, sha256: 'ab'.repeat(32) }]; b.cover = i % 5 ? undefined : 'data:image/png;base64,' + 'A'.repeat(2000); });
  const chars = S.sizeOf(lib.books.slice(0, 1)) * books;
  info('library about ' + mb(chars) + ' of JSON, ' + books + ' books, ' + books * chapters + ' chapters (built in ' + sec(Date.now() - t0) + ')');
  ok('the original call, JSON.stringify(library), fails with "Invalid string length" (the real-device error)', (() => { try { JSON.stringify(lib, null, 2); return false; } catch (e) { return e instanceof RangeError && /Invalid string length/.test(e.message); } })());

  const files = [];
  let written;
  if (mode === 'parts') {
    const plan = B.planParts(lib.books, 128 * MIB);
    const setId = B.randomId(), totalCh = B.countChapters(lib.books);
    t0 = Date.now();
    for (let i = 0; i < plan.length; i++) {
      const sub = lib.books.slice(plan[i].from, plan[i].to);
      const w = await B.writePart({ meta: { version: lib.version, settings: lib.settings, books: [] }, books: sub, set: { id: setId, part: i + 1, parts: plan.length, books: books, chapters: totalCh } });
      const v = await B.verifyWritten(w.blob, sub, w, {});
      ok('part ' + (i + 1) + ' of ' + plan.length + ': ' + sub.length + ' books, ' + mb(w.bytes) + ', verified by reading it back' + (v.ok ? '' : ' :: ' + v.problems.join('; ')), v.ok && w.bytes < 400 * MIB);
      const f = path.join(dir, label[0] + '-part-' + (i + 1) + '.json');
      await writeBlob(w.blob, f); files.push(f);
    }
    info('wrote and verified ' + plan.length + ' parts in ' + sec(Date.now() - t0) + '; RSS ' + rss());
  } else {
    const f = path.join(dir, label[0] + '-single.json'), fd = fs.openSync(f, 'w'); let at = 0;
    t0 = Date.now();
    written = await B.writePart({ meta: { version: lib.version, settings: lib.settings, books: [] }, books: lib.books, collect: false,
      onSegment: async blob => { for (let off = 0; off < blob.size; off += 32 * MIB) { const b = Buffer.from(await blob.slice(off, Math.min(blob.size, off + 32 * MIB)).arrayBuffer()); fs.writeSync(fd, b, 0, b.length, at); at += b.length; } } });
    fs.closeSync(fd); files.push(f);
    info('one file of ' + mb(at) + ' streamed to disk in ' + sec(Date.now() - t0) + ', no piece larger than a book; RSS ' + rss());
    ok('the single file is larger than the string limit (' + mb(at) + ' > 536 MB)', at > 536870888);
  }

  // Read every file back from disk, book by book, against the library in memory.
  t0 = Date.now();
  const checks = [], seenBooks = [];
  let books_read = 0, equal = 0, peak = 0, firstIndex = 0;
  for (const f of files) {
    const src = fdSource(f);
    const start = firstIndex;
    const r = await B.read(src, { onBook: (b, i) => { books_read++; if (B.jsonEqual(lib.books[start + i], b)) equal++; peak = Math.max(peak, process.memoryUsage().rss); } });
    firstIndex += r.check.books;
    checks.push({ name: path.basename(f), check: r.check });
    ok(path.basename(f) + ': ' + r.check.books + ' books, every checksum verified (' + r.check.verified + '), no problems', r.check.hasIntegrity && r.check.verified === r.check.books && r.check.problems.length === 0);
    src.close();
  }
  ok('every one of the ' + books + ' books read back from disk is identical to the library (' + equal + ' equal of ' + books_read + ')', books_read === books && equal === books);
  info('read, checked and compared in ' + sec(Date.now() - t0) + '; peak RSS ' + Math.round(peak / 1e6) + ' MB');
  if (mode === 'parts') {
    const set = B.assembleSet(checks);
    ok('the parts form one complete set: ' + set.set.parts + ' parts, ' + set.set.books + ' books', set.ok && set.complete && set.set.books === books);
    ok('leaving one part out is named', !B.assembleSet(checks.slice(1)).ok && /Missing part 1/.test(B.assembleSet(checks.slice(1)).problems.join(' ')));
  }
  const totalChapters = checks.reduce((n, c) => n + c.check.chapters, 0);
  ok('every chapter is accounted for (' + totalChapters + ' of ' + books * chapters + ')', totalChapters === books * chapters);

  // One character changed in the middle of the biggest file: JSON stays valid; the checksum must catch it.
  const target = files[Math.floor(files.length / 2)], size = fs.statSync(target).size;
  const fd = fs.openSync(target, 'r+'); const at = Math.floor(size * 0.37); const one = Buffer.alloc(1);
  fs.readSync(fd, one, 0, 1, at);
  const orig = one[0]; one[0] = orig === 0x41 ? 0x42 : 0x41; fs.writeSync(fd, one, 0, 1, at); fs.closeSync(fd);
  const s2 = fdSource(target);
  const damaged = await B.check(s2, {});
  s2.close();
  ok('one changed byte at 37% of ' + path.basename(target) + ' is caught: ' + damaged.problems.length + ' book(s) fail their checksum, ' + damaged.verified + ' pass', damaged.problems.length === 1 && damaged.verified === damaged.books - 1);
  // Cut the file short.
  fs.truncateSync(target, Math.floor(size * 0.8));
  const s3 = fdSource(target);
  let err = null; try { await B.check(s3, {}); } catch (e) { err = e; }
  s3.close();
  ok('the same file cut off at 80% is refused: ' + (err && err.code), err && err.code === 'truncated');
  files.forEach(f => fs.rmSync(f, { force: true }));
}

(async () => {
  console.log('V8 string limit here: ' + (2 ** 29 - 24).toLocaleString() + ' characters');
  await scenario('700 MB library, as a set of parts', 40, 6, 2900000, 'parts');
  await scenario('1.1 GB library, as one streamed file', 64, 6, 2900000, 'single');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
