/* Synthetic library fixtures for tests.

   Two small libraries that exercise every relationship the comparison engine
   has to detect: identical books, books edited on both sides, books whose ids
   diverged but whose content matches, one side ahead, a title-only
   coincidence, books unique to each side, the same source cited from
   different books, and empty/untitled records.

   Invented content only — never real library data. */
function ch(id, title, content) { return { id: id, title: title, content: content }; }
function book(id, title, chapters, extra) {
  return Object.assign({ id: id, title: title, author: 'A. Author', createdAt: 1000, updatedAt: 2000,
    goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0, chapters: chapters }, extra || {});
}
const P = t => '<p>' + t + '</p>';

// LEFT library
const left = { version: 1, settings: { theme: null }, books: [
  // 1. identical on both sides, same ids
  book('bk-same', 'Shared Volume', [ ch('c1', 'Opening', P('Alpha beta gamma.')), ch('c2', 'Second', P('Delta epsilon.')) ]),

  // 2. same ids, both sides edited differently -> divergent
  book('bk-div', 'Divergent Volume', [ ch('d1', 'Chapter One', P('Left version of the text.')),
                                       ch('d2', 'Chapter Two', P('Unchanged on both sides.')) ]),

  // 3. ids diverged (re-imported copies) but content identical -> must still match
  book('bk-left-ids', 'Reimported Volume', [ ch('L1', 'Alpha', P('Identical content one.')),
                                             ch('L2', 'Beta',  P('Identical content two.')) ]),

  // 4. left has an extra chapter the right lacks
  book('bk-more', 'Growing Volume', [ ch('g1', 'Kept', P('Kept text.')), ch('g2', 'Extra on left', P('Only on the left.')) ]),

  // 5. same title only, nothing else in common -> weak candidate
  book('bk-title-l', 'Title Only Match', [ ch('t1', 'Left chapter', P('Completely different words here.')) ]),

  // 6. unique to left
  book('bk-unique-l', 'Left Exclusive', [ ch('u1', 'Solo', P('Only in the left library.')) ]),

  // 7. a source cited on both sides, filed under different books
  book('bk-src-l', 'Source Notes A', [ ch('s1', 'Interview', P('Notes. https://www.youtube.com/watch?v=dQw4w9WgXcQ')) ]),

  // 8. empty and untitled records
  book('bk-empty', '', [ ch('e1', '', '') ])
]};

// RIGHT library (a backup from another device)
const right = { version: 1, settings: { theme: 'dark' }, books: [
  book('bk-same', 'Shared Volume', [ ch('c1', 'Opening', P('Alpha beta gamma.')), ch('c2', 'Second', P('Delta epsilon.')) ]),

  book('bk-div', 'Divergent Volume', [ ch('d1', 'Chapter One', P('Right version of the text, edited separately.')),
                                       ch('d2', 'Chapter Two', P('Unchanged on both sides.')),
                                       ch('d3', 'Chapter Three', P('Added only on the right.')) ]),

  book('bk-right-ids', 'Reimported Volume', [ ch('R1', 'Alpha', P('Identical content one.')),
                                              ch('R2', 'Beta',  P('Identical content two.')) ]),

  book('bk-more', 'Growing Volume', [ ch('g1', 'Kept', P('Kept text.')) ]),

  book('bk-title-r', 'Title Only Match', [ ch('t9', 'Right chapter', P('Entirely unrelated prose.')) ]),

  book('bk-unique-r', 'Right Exclusive', [ ch('u9', 'Solo', P('Only in the right library.')) ]),

  // same video, different URL form, different book
  book('bk-src-r', 'Source Notes B', [ ch('s9', 'Same interview', P('More notes. https://youtu.be/dQw4w9WgXcQ')) ])
]};

module.exports = { left, right, book, ch, P };
