/* D-026 L0: are two Backup-all sets the same library, apart from the legitimately corrected word counts?
   Reads each set one file at a time (a part is ≤ ~128 MB), keys books by id, and compares a SHA-256 of every book with its
   `lastTotalWords` left out. Separately lists the books whose lastTotalWords differs and checks each new value against an
   independent recount (tags stripped, whitespace split: valid for the synthetic shape, whose chapters are <h2>/<p>/<img> only).
     node tests/design/backup-diff.js BEFORE_DIR AFTER_DIR                                                                       */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [a, b] = process.argv.slice(2);
const words = html => { const t = String(html || '').replace(/<[^>]*>/g, ' ').trim(); return t ? t.split(/\s+/).length : 0; };
function read(dir) {
  const books = new Map(); const files = fs.readdirSync(dir).filter(f => /\.json$/.test(f) && !/manifest/i.test(f)).sort();
  for (const f of files) {
    const o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); const list = Array.isArray(o) ? o : o.books;
    for (const bk of list) {
      const { lastTotalWords, ...rest } = bk;
      const fh = {}; Object.keys(rest).forEach(k => { fh[k] = k === 'chapters' ? rest.chapters.map(c => crypto.createHash('sha1').update(JSON.stringify(c)).digest('hex').slice(0, 10)).join() : crypto.createHash('sha1').update(JSON.stringify(rest[k])).digest('hex').slice(0, 10); });
      books.set(bk.id, { fh, hash: crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex'), last: lastTotalWords, recount: bk.chapters.reduce((n, c) => n + words(c.content), 0), updatedAt: bk.updatedAt, chapters: bk.chapters.length });
    }
  }
  return { books, files: files.length };
}
const A = read(a), B = read(b);
let same = 0, differ = 0, onlyA = 0, onlyB = 0, countChanged = 0, countRight = 0, countWrongInAfter = 0, beforeWrong = 0;
for (const [id, x] of A.books) {
  const y = B.books.get(id); if (!y) { onlyA++; continue; }
  if (x.hash === y.hash) same++; else { differ++; const keys = new Set(Object.keys(x.fh).concat(Object.keys(y.fh))); const d = []; keys.forEach(k => { if (x.fh[k] !== y.fh[k]) d.push(k); }); (globalThis.__diffs = globalThis.__diffs || []).push({ id, fields: d, values: d.filter(k => k !== 'chapters').map(k => k) }); }
  if (x.last !== y.last) { countChanged++; if (y.last === y.recount) countRight++; }
  if (y.last !== y.recount) countWrongInAfter++;
  if (x.last !== x.recount) beforeWrong++;
}
for (const id of B.books.keys()) if (!A.books.has(id)) onlyB++;
console.log(JSON.stringify({ filesBefore: A.files, filesAfter: B.files, booksBefore: A.books.size, booksAfter: B.books.size, identicalApartFromCount: same, differInOtherWays: differ, onlyInBefore: onlyA, onlyInAfter: onlyB,
  booksWhoseCountWasStaleBefore: beforeWrong, lastTotalWordsChanged: countChanged, changedAndEqualToIndependentRecount: countRight, booksStillWrongAfter: countWrongInAfter }));
if (globalThis.__diffs) console.log('DIFFERING BOOKS ' + JSON.stringify(globalThis.__diffs.slice(0, 10)));
process.exit(differ || onlyA || onlyB || countChanged !== countRight || countWrongInAfter ? 1 : 0);
