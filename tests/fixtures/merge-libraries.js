/* Synthetic libraries for merge and restore tests. Invented content only.

   left  = the library being merged INTO
   right = the file being merged FROM

   Covers: complementary books with a matching title only (needs a decision),
   a book on both sides whose chapter differs (and carries markup that would
   run if it were ever inserted as HTML), an identical book, and a book that
   exists only in the file. */
const { book, ch, P } = require('./synthetic-libraries.js');

const left = { version: 1, settings: { theme: 'dark' }, books: [
  book('bk-serial', 'Serial Volume', [ ch('s1', 'One', P('First part.')), ch('s2', 'Two', P('Second part.')), ch('s3', 'Three', P('Third part.')) ]),
  book('bk-div', 'Divergent Volume', [ ch('d1', 'Chapter One', P('The version on this device.')), ch('d2', 'Chapter Two', P('Unchanged on both sides.')) ]),
  book('bk-keep', 'Untouched Volume', [ ch('k1', 'Only chapter', P('Nothing to do here.')) ])
]};

const TRAP = '<img src="x" onerror="window.__pwned=1"><script>window.__pwned=1</script>';

const right = { version: 1, settings: { theme: 'light' }, books: [
  book('bk-serial-r', 'Serial Volume', [ ch('r4', 'Four', P('Fourth part.')), ch('r5', 'Five', P('Fifth part.')), ch('r6', 'Six', P('Sixth part.')) ]),
  book('bk-div', 'Divergent Volume', [ ch('d1', 'Chapter One', P('The version from the file.') + TRAP), ch('d2', 'Chapter Two', P('Unchanged on both sides.')),
                                       ch('d3', 'Chapter Three', P('Only in the file.')) ]),
  book('bk-new', 'Brand New Volume', [ ch('n1', 'Opening', P('A book this device has never seen.')) ]),
  book('bk-keep', 'Untouched Volume', [ ch('k1', 'Only chapter', P('Nothing to do here.')) ])
]};

module.exports = { left, right };
