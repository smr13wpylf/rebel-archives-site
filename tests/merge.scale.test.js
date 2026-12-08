/* Scale test for the merge engine — run with:  node tests/merge.scale.test.js
   Builds synthetic libraries of about 91 MB (this device) and 65 MB (a file),
   156 MB combined, merges them, and checks correctness and repeatability at
   that size. No dependencies; invented content only; deterministic.

   Two scenarios:
     overlap   the file shares books, chapters and titles with this device, so
               every merge path is exercised at scale
     disjoint  nothing in common, so the merged library really is ~156 MB
   Timings are from whatever machine runs this: they are a regression signal,
   not a claim about any device. */
const S = require('./fixtures/scale-library.js');
const M = require('../js/merge.js');

let pass = 0, fail = 0;
function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (detail ? `  (${detail})` : ''));
  ok ? pass++ : fail++;
}
const mb = n => (n / 1e6).toFixed(1) + ' MB';   // decimal megabytes
const BYTES = 253000;                       // per chapter: 60 books x 6 chapters ~ 91 MB
const time = (f) => { const t = Date.now(); const v = f(); return [v, Date.now() - t]; };

function opts() { let n = 0; return { now: 9000, label: 'file', makeId: () => 'fresh' + (n++) }; }

console.log('\n-- building synthetic libraries --');
const [left, tBuild] = time(() => S.make({ tag: 'L', books: 60, chapters: 6, bytes: BYTES, seed: 11 }));
const leftSize = S.sizeOf(left);
check('this device is about 91 MB', leftSize > 88e6 && leftSize < 94e6, mb(leftSize) + ', built in ' + tBuild + ' ms');

/* ---- overlap ---- */
console.log('\n-- overlap scenario --');
const fresh = S.make({ tag: 'R', books: 25, chapters: 3, bytes: BYTES, seed: 12 });   // 25 brand-new books
const right = { version: 1, settings: {}, books: [] };
for (let i = 0; i < 20; i++) {                 // same id as a book here: 4 identical chapters, 1 conflict, 1 new
  const lb = left.books[i], alt = S.chapterContent('R-conflict', i, 4, left.pad, BYTES), more = S.chapterContent('R-extra', i, 9, left.pad, BYTES);
  right.books.push(Object.assign({}, lb, { chapters: lb.chapters.slice(0, 4).concat([{ id: lb.chapters[4].id, title: lb.chapters[4].title, content: alt }, { id: 'extra' + i, title: 'Extra', content: more }]) }));
}
for (let i = 20; i < 30; i++) {                // complementary: same title, nothing else in common
  right.books.push(Object.assign({}, S.make({ tag: 'C' + i, books: 1, chapters: 3, bytes: BYTES, seed: 20 + i }).books[0], { title: left.books[i].title }));
}
for (let i = 30; i < 35; i++) right.books.push(Object.assign({}, left.books[i], { id: 'dup' + i })); // same title and text, new id
fresh.books.forEach(b => right.books.push(b));
const rightSize = S.sizeOf(right);
check('the file is about 65 MB', rightSize > 55e6 && rightSize < 75e6, mb(rightSize));
console.log('        combined inputs: ' + mb(leftSize + rightSize));

const [a, tAnalyze] = time(() => M.analyze(left, right, opts()));
console.log('        analyze: ' + tAnalyze + ' ms');
const decisions = { books: {} };
const probe = M.plan(a, {}, opts());
check('the 10 title-only books wait for a decision', probe.needsDecision.length === 10 && !probe.ready, probe.needsDecision.length + ' waiting');
probe.needsDecision.forEach(ri => { decisions.books[ri] = { action: 'merge', target: a.rightSum[ri].index >= 0 ? a.pairOfRight[ri].left.index : 0 }; });

const [plan, tPlan] = time(() => M.plan(a, decisions, opts()));
console.log('        plan: ' + tPlan + ' ms');
check('plan is ready', plan.ready && !plan.noop, JSON.stringify(plan.totals));
check('20 conflicts keep both versions, none overwritten', plan.totals.alternatesKept === 20 && plan.totals.chaptersReplaced === 0, plan.totals.alternatesKept + ' kept');
check('the 10 complementary books add their 30 chapters', plan.totals.chaptersAdded === 20 + 30, plan.totals.chaptersAdded + ' chapters added');
check('exact duplicates are not added (4x20 identical + 5 duplicate books)', plan.totals.chaptersIdentical >= 80 + 5 * 6);
check('every chapter text from both sides is in the result', (() => {
  const have = new Set(); plan.result.books.forEach(b => b.chapters.forEach(c => have.add(c.content)));
  return left.books.every(b => b.chapters.every(c => have.has(c.content))) && right.books.every(b => b.chapters.every(c => have.has(c.content)));
})());
const resultLib = { version: 1, settings: {}, books: plan.result.books };
const [again, tAgain] = time(() => M.planMerge(resultLib, right, decisions, opts()));
check('merging the same file again changes nothing', again.noop && again.ready, 'analyze + plan ' + tAgain + ' ms');
check('and every book is the very same object', again.result.books.every((b, i) => b === resultLib.books[i]));
const [json, tJson] = time(() => JSON.stringify(resultLib, null, 2));
console.log('        merged library: ' + mb(json.length) + ', serialised in ' + tJson + ' ms, heap ' + mb(process.memoryUsage().heapUsed));

/* ---- disjoint ---- */
console.log('\n-- disjoint scenario (merged library is the full 156 MB) --');
const other = S.make({ tag: 'D', books: 43, chapters: 6, bytes: BYTES, seed: 99, titlePrefix: 'Elsewhere' });
const otherSize = S.sizeOf(other);
check('the file is about 65 MB', otherSize > 60e6 && otherSize < 70e6, mb(otherSize));
const [dp, tD] = time(() => M.planMerge(left, other, {}, opts()));
const dsize = S.sizeOf({ version: 1, settings: {}, books: dp.result.books });
check('everything is added, nothing combined', dp.totals.booksAdded === 43 && dp.totals.booksMerged === 0, 'analyze + plan ' + tD + ' ms');
check('merged library is about 156 MB', dsize > 150e6 && dsize < 162e6, mb(dsize));
check('repeat is a no-op', M.planMerge({ books: dp.result.books }, other, {}, opts()).noop);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
