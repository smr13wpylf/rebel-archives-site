/* A deliberately rich synthetic library for storage tests: unknown fields at
   every level, a cover image, footnotes, a 200 KB photo, hostile markup stored
   verbatim, odd ids and key order. Whatever goes into storage must come back
   byte for byte. Invented content only. */
const { book, ch, P } = require('./synthetic-libraries.js');
const merge = require('./merge-libraries.js');
const hostile = require('./hostile-chapters.js');
const copy = o => JSON.parse(JSON.stringify(o));

const rich = copy({ version: 1, settings: { theme: 'dark', futureSetting: { a: [1, 2] } }, futureTopLevel: 'kept', books: [] });
const legit = copy(hostile.legitLibrary.books[0]);
legit.cover = 'data:image/gif;base64,' + 'R0lGODlhAQABAAAAACw='.repeat(500);
legit.futureBookField = { tags: ['x', 'y'], rating: 4 };
legit.dailyProgress = { '2026-01-01': 120, '2026-01-02': 340 };
legit.chapters[0].futureChapterField = 'kept too';

const reordered = { chapters: [ ch('r1', 'First', P('one')), ch('r2', 'Second', P('two')) ] };
Object.assign(reordered, { id: 'bk-keyorder', title: 'Chapters key first', author: 'A', spine: '#123456', createdAt: 5, updatedAt: 6, goalWords: 500, notePlacement: 'end', lastTotalWords: 2 });

rich.books.push(legit, ...copy(merge.left.books), copy(hostile.hostileLibrary.books[1]), reordered,
  book('bk-empty', 'No chapters yet', []));
rich.books.forEach(b => { if (!b.chapters.length) b.chapters = []; });

module.exports = { rich };
