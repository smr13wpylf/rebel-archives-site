/* Tests for js/compare.js — run with:  node tests/compare.test.js
   No dependencies: plain Node, synthetic fixtures only, never real library data. */

const C = require('../js/compare.js');
const { left, right } = require('./fixtures/synthetic-libraries.js');

let pass = 0, fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          expected ${JSON.stringify(expected)}\n          got      ${JSON.stringify(actual)}`));
  ok ? pass++ : fail++;
}

const r = C.compareLibraries(left, right, { leftName: 'Laptop', rightName: 'Tablet' });
const pairFor = t => r.pairs.find(p => p.left.title === t);

console.log('\n-- required detections --');
check('matching book IDs detected', pairFor('Shared Volume').matchedOn.sameBookId, true);
check('matching chapter IDs counted', pairFor('Shared Volume').matchedOn.sharedChapterIds, 2);
check('exact duplicate content by hash', pairFor('Shared Volume').counts.identical, 2);
check('identical book relation', pairFor('Shared Volume').relation, 'identical');

check('divergent book detected', pairFor('Divergent Volume').relation, 'divergent');
check('  - one chapter differs', pairFor('Divergent Volume').counts.differs, 1);
check('  - one chapter only on right', pairFor('Divergent Volume').counts.onlyRight, 1);
check('  - unchanged chapter still identical', pairFor('Divergent Volume').counts.identical, 1);

check('matched despite different IDs (content)', pairFor('Reimported Volume').matchedOn.identicalChapters, 2);
check('  - matched with no shared ids', pairFor('Reimported Volume').matchedOn.sharedChapterIds, 0);
check('  - confidence is medium not high', pairFor('Reimported Volume').confidence, 'medium');

check('book with overlapping chapters (left has more)', pairFor('Growing Volume').relation, 'leftHasMore');
check('  - extra chapter attributed to left', pairFor('Growing Volume').counts.onlyLeft, 1);

check('title-only match is weak', pairFor('Title Only Match').confidence, 'weak');
check('  - and marked divergent, not identical', pairFor('Title Only Match').relation, 'divergent');

// Books that merely cite the same source are NOT matched as the same book --
// the shared source is reported separately. The empty book has no counterpart.
check('unique books on left', r.leftOnly.map(b => b.title), ['Left Exclusive', 'Source Notes A', '']);
check('unique books on right', r.rightOnly.map(b => b.title), ['Right Exclusive', 'Source Notes B']);
check('shared source does not force a book match',
  r.pairs.some(p => p.left.title === 'Source Notes A'), false);

check('same source across libraries', r.sharedSources.length, 1);
check('  - normalised youtube id', r.sharedSources[0].source, 'youtube:dQw4w9WgXcQ');
check('  - found in different books', [r.sharedSources[0].left[0].book, r.sharedSources[0].right[0].book], ['Source Notes A','Source Notes B']);

check('empty book flagged', r.issues.emptyBooks.map(b => b.id), ['bk-empty']);
check('untitled book flagged', r.issues.untitledBooks.map(b => b.id), ['bk-empty']);
check('empty chapter flagged', r.issues.emptyChapters.map(c => c.id), ['e1']);
check('untitled chapter flagged', r.issues.untitledChapters.map(c => c.id), ['e1']);

console.log('\n-- safety properties --');
const before = JSON.stringify({ left, right });
C.compareLibraries(left, right);
check('comparison mutates neither library', JSON.stringify({ left, right }), before);

const divPair = pairFor('Divergent Volume');
check('no winner is chosen for a differing chapter',
  divPair.chapters.filter(c => c.relation === 'differs').every(c => c.left && c.right && !('preferred' in c)), true);

console.log('\n-- totals --');
check('left totals', r.totals.left.books, 8);
check('right totals', r.totals.right.books, 7);
check('summary divergent count', r.summary.divergentBooks, 2);
check('summary weak matches', r.summary.weakMatches, 1);

console.log('\n-- edge cases --');
const empty = C.compareLibraries({ version:1, books: [] }, { version:1, books: [] });
check('two empty libraries', [empty.pairs.length, empty.leftOnly.length, empty.rightOnly.length], [0,0,0]);
const oneSided = C.compareLibraries(left, { version:1, books: [] });
check('empty right: everything is left-only', oneSided.leftOnly.length, 8);
check('bare array accepted', C.compareLibraries(left.books, right.books).pairs.length, r.pairs.length);
check('hash is stable', C.fingerprint('abc') === C.fingerprint('abc'), true);
check('hash differs for different input', C.fingerprint('abc') !== C.fingerprint('abd'), true);
check('note text excluded from prose', C.textOf('<p>Body<sup class="note-ref" data-note="HIDDEN">1</sup></p>').includes('HIDDEN'), false);
check('base64 image not mistaken for a source',
  C.extractSources('<img src="data:image/jpeg;base64,AAAAhttpBBB" alt=""><p>text</p>').length, 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
