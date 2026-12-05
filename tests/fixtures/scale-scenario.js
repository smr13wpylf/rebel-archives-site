/* The 156 MB consolidation scenario, built deterministically.
   left  = this device, ~91 MB  (60 books x 6 chapters)
   right = the file,   ~65 MB   (6 books sharing ids with 4 identical chapters, 1 conflict and 1 new chapter each;
                                 5 same-titled books with different chapters; newBooks brand-new books)
   Invented content only. */
const S = require('./scale-library.js');
const BYTES = 253000;

function build(newBooks) {
  const left = S.make({ tag: 'L', books: 60, chapters: 6, bytes: BYTES, seed: 11 });
  const right = { version: 1, settings: {}, books: [] };
  for (let i = 0; i < 6; i++) {
    const lb = left.books[i];
    right.books.push(Object.assign({}, lb, { chapters: lb.chapters.slice(0, 4).concat([
      { id: lb.chapters[4].id, title: lb.chapters[4].title, content: S.chapterContent('R-conflict', i, 4, left.pad, BYTES) },
      { id: 'extra' + i, title: 'Extra', content: S.chapterContent('R-extra', i, 9, left.pad, BYTES) }]) }));
  }
  for (let i = 20; i < 25; i++) right.books.push(Object.assign({}, S.make({ tag: 'C' + i, books: 1, chapters: 3, bytes: BYTES, seed: 20 + i }).books[0], { title: left.books[i].title }));
  S.make({ tag: 'R', books: newBooks, chapters: 3, bytes: BYTES, seed: 12, titlePrefix: 'Elsewhere' }).books.forEach(b => right.books.push(b));
  return { left, right };
}

module.exports = { build, BYTES };
