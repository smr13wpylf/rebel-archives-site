/* D-026 L0: are two Backup-all sets the same library, apart from the legitimately corrected word counts?
   Reads each set one file at a time (a part is ≤ ~128 MB), keys books by id, and compares a SHA-256 of every book with its
   `lastTotalWords` left out. Separately lists the books whose lastTotalWords differs and checks each new value against an
   independent recount (tags stripped, whitespace split: valid for the synthetic shape, whose chapters are <h2>/<p>/<img> only).
     node tests/design/backup-diff.js BEFORE_DIR AFTER_DIR [--edited BOOK_ID --max-credit N]
   --edited names the one book the harness deliberately edited in both runs. Its updatedAt and dailyProgress may differ (a real edit
   moves updatedAt; the build before L0 credited the whole stale count as written today, the new one only the typed words) and the
   words credited in AFTER may not exceed N. Any other difference, in any other book or field, exits non-zero.                    */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [a, b] = process.argv.slice(2).filter(x => !/^--/.test(x) || true).slice(0, 2);
const opt = k => { const i = process.argv.indexOf('--' + k); return i < 0 ? null : process.argv[i + 1]; };
const EDITED = opt('edited'), MAXCREDIT = opt('max-credit') === null ? null : Number(opt('max-credit'));
const credit = o => Object.values(o || {}).reduce((n, v) => n + v, 0);
const words = html => { const t = String(html || '').replace(/<[^>]*>/g, ' ').trim(); return t ? t.split(/\s+/).length : 0; };
function read(dir) {
  const books = new Map(); const files = fs.readdirSync(dir).filter(f => /\.json$/.test(f) && !/manifest/i.test(f)).sort();
  for (const f of files) {
    const o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); const list = Array.isArray(o) ? o : o.books;
    for (const bk of list) {
      const { lastTotalWords, ...rest } = bk;
      const fh = {}; Object.keys(rest).forEach(k => { fh[k] = k === 'chapters' ? rest.chapters.map(c => crypto.createHash('sha1').update(JSON.stringify(c)).digest('hex').slice(0, 10)).join() : crypto.createHash('sha1').update(JSON.stringify(rest[k])).digest('hex').slice(0, 10); });
      books.set(bk.id, { fh, hash: crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex'), last: lastTotalWords, recount: bk.chapters.reduce((n, c) => n + words(c.content), 0), updatedAt: bk.updatedAt, chapters: bk.chapters.length, dp: bk.dailyProgress });
    }
  }
  return { books, files: files.length };
}
const A = read(a), B = read(b);
let same = 0, differ = 0, onlyA = 0, onlyB = 0, countChanged = 0, countRight = 0, countWrongInAfter = 0, beforeWrong = 0;
for (const [id, x] of A.books) {
  const y = B.books.get(id); if (!y) { onlyA++; continue; }
  if (x.hash === y.hash) same++; else { differ++; const keys = new Set(Object.keys(x.fh).concat(Object.keys(y.fh))); const d = []; keys.forEach(k => { if (x.fh[k] !== y.fh[k]) d.push(k); }); (globalThis.__diffs = globalThis.__diffs || []).push({ id, fields: d, creditBefore: credit(x.dp), creditAfter: credit(y.dp) }); }
  if (x.last !== y.last) { countChanged++; if (y.last === y.recount) countRight++; }
  if (y.last !== y.recount) countWrongInAfter++;
  if (x.last !== x.recount) beforeWrong++;
}
for (const id of B.books.keys()) if (!A.books.has(id)) onlyB++;
console.log(JSON.stringify({ filesBefore: A.files, filesAfter: B.files, booksBefore: A.books.size, booksAfter: B.books.size, identicalApartFromCount: same, differInOtherWays: differ, onlyInBefore: onlyA, onlyInAfter: onlyB,
  booksWhoseCountWasStaleBefore: beforeWrong, lastTotalWordsChanged: countChanged, changedAndEqualToIndependentRecount: countRight, booksStillWrongAfter: countWrongInAfter }));
const diffs = globalThis.__diffs || [];
const explained = diffs.filter(d => EDITED && d.id === EDITED && d.fields.every(f => f === 'updatedAt' || f === 'dailyProgress') && (MAXCREDIT === null || d.creditAfter <= MAXCREDIT));
if (diffs.length) console.log('DIFFERING BOOKS ' + JSON.stringify(diffs.slice(0, 10)) + '\nEXPLAINED (the deliberately edited book: updatedAt and dailyProgress only, credit after <= ' + MAXCREDIT + '): ' + explained.length + ' of ' + diffs.length);
const unexplained = diffs.length - explained.length;
console.log(JSON.stringify({ unexplainedDifferences: unexplained }));
process.exit(unexplained || onlyA || onlyB || countChanged !== countRight || countWrongInAfter ? 1 : 0);
