/* Tests for js/merge.js — run with:  node tests/merge.test.js
   No dependencies: plain Node, synthetic fixtures only, never real library data.

   Every library handed to the engine is deep-frozen, and the engine runs in
   strict mode, so any attempt to modify its input throws and fails the test. */

const M = require('../js/merge.js');
const { book, ch, P } = require('./fixtures/synthetic-libraries.js');

let pass = 0, fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          expected ${JSON.stringify(expected)}\n          got      ${JSON.stringify(actual)}`));
  ok ? pass++ : fail++;
}
function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); }
  return o;
}
const lib = books => deepFreeze({ version: 1, settings: { theme: null }, books });
const NOW = 5000;
function opts() { let n = 0; return { now: NOW, label: 'laptop', makeId: () => 'fresh' + (n++) }; }
const titles = b => b.chapters.map(c => c.title);
const run = (l, r, d) => M.planMerge(l, r, d, opts());

/* ---------- complementary books with matching titles ---------- */
console.log('\n-- complementary books, matching titles --');
{
  const l = lib([ book('s-l', 'Serial Volume', [ch('a1', 'One', P('one')), ch('a2', 'Two', P('two')), ch('a3', 'Three', P('three'))]),
                  book('other', 'Untouched', [ch('o1', 'Solo', P('solo'))]) ]);
  const r = lib([ book('s-r', 'Serial Volume', [ch('b4', 'Four', P('four')), ch('b5', 'Five', P('five')), ch('b6', 'Six', P('six'))]) ]);
  const p0 = run(l, r);
  check('title-only match is not merged on its own', [p0.ready, p0.needsDecision, p0.entries[0].reason], [false, [0], 'titleOnly']);
  check('nothing changes while undecided', p0.result.books.length, 2);

  const p = run(l, r, { books: { 0: { action: 'merge', target: 0 } } });
  check('combined once the person decides', [p.ready, p.noop], [true, false]);
  check('merged chapter order is 1..6', titles(p.result.books[0]), ['One', 'Two', 'Three', 'Four', 'Five', 'Six']);
  check('preview order matches the result', p.entries[0].order.map(o => o.title), titles(p.result.books[0]));
  check('preview tags new chapters', p.entries[0].order.map(o => o.tag), ['this', 'this', 'this', 'new', 'new', 'new']);
  check('file chapter ids preserved when free', p.result.books[0].chapters.slice(3).map(c => c.id), ['b4', 'b5', 'b6']);
  check('destination book keeps its own id and title', [p.result.books[0].id, p.result.books[0].title], ['s-l', 'Serial Volume']);
  check('only the changed book is rebuilt', [p.result.books[1] === l.books[1], p.result.books[0] === l.books[0]], [true, false]);
  check('changed book gets the merge time', p.result.books[0].updatedAt, NOW);
  check('input libraries are untouched', [l.books[0].chapters.length, r.books[0].chapters.length], [3, 3]);

  const skipped = run(l, r, { books: { 0: { action: 'merge', target: 0 } }, chapters: { '0:1': 'skip' } });
  check('individual chapters can be left out', titles(skipped.result.books[0]), ['One', 'Two', 'Three', 'Four', 'Six']);

  const sep = run(l, r, { books: { 0: { action: 'add' } } });
  check('or kept as a separate book', [sep.result.books.length, sep.result.books[2].id], [3, 's-r']);
}

/* ---------- conflicting versions are preserved ---------- */
console.log('\n-- conflicting chapter versions --');
{
  const l = lib([ book('d', 'Divergent', [ch('d1', 'Chapter One', P('Left version.')), ch('d2', 'Chapter Two', P('Same.'))]) ]);
  const r = lib([ book('d', 'Divergent', [ch('d1', 'Chapter One', P('File version.')), ch('d2', 'Chapter Two', P('Same.')), ch('d3', 'Chapter Three', P('Only in file.'))]) ]);

  const p = run(l, r);
  const out = p.result.books[0];
  check('default keeps both versions, no winner chosen', titles(out), ['Chapter One', 'Chapter One (version from laptop)', 'Chapter Two', 'Chapter Three']);
  check('original chapter is byte-identical', out.chapters[0], l.books[0].chapters[0]);
  check('alternate carries the file text exactly', out.chapters[1].content, P('File version.'));
  check('alternate has a fresh id', out.chapters[1].id !== 'd1' && out.chapters[1].id.startsWith('fresh'), true);
  check('counts', p.entries[0].counts, { added: 1, alternates: 1, replaced: 0, duplicates: 0, identical: 1 });

  const keepThis = run(l, r, { chapters: { '0:0': 'this' } });
  check('keep this version: conflict left alone', titles(keepThis.result.books[0]), ['Chapter One', 'Chapter Two', 'Chapter Three']);

  const keepFile = run(l, r, { chapters: { '0:0': 'file' } });
  check('use the file version: text replaced, destination id kept',
    [keepFile.result.books[0].chapters[0].id, keepFile.result.books[0].chapters[0].content], ['d1', P('File version.')]);
  check('replacement is counted so the UI can warn', keepFile.totals.chaptersReplaced, 1);
}

/* ---------- exact duplicates ---------- */
console.log('\n-- exact duplicate detection --');
{
  const l = lib([ book('a', 'Alpha', [ch('x1', 'Kept', P('Exactly this.')), ch('x2', 'Other', P('Second.'))]),
                  book('z', 'Zeta', [ch('z1', 'Shared text', P('Lives in Zeta.'))]) ]);
  const r = lib([ book('copy', 'Renamed Alpha', [ch('q1', 'Different title', P('Exactly this.')), ch('q2', 'Also', P('Second.'))]),
                  book('b', 'Beta', [ch('b1', 'Reused', P('Lives in Zeta.')), ch('b2', 'Fresh', P('New words.'))]) ]);
  const p0 = run(l, r);
  check('books matched only by reused text need a decision', [p0.needsDecision, p0.entries.map(e => e.reason)], [[0, 1], ['contentOnly', 'contentOnly']]);
  const p = run(l, r, { books: { 0: { action: 'add' }, 1: { action: 'add' } } });
  check('a file book wholly present is not added again', [p.entries[0].action, p.entries[0].reason, p.entries[0].target], ['skip', 'alreadyHere', 0]);
  check('a book that only reuses a chapter is still added', p.entries[1].action, 'add');
  check('so exactly one book is added', [p.result.books.length, p.result.books[0] === l.books[0], p.result.books[1] === l.books[1]], [3, true, true]);

  // duplicate inside a paired book, under a different title and position
  const l2 = lib([ book('m', 'Merge Me', [ch('m1', 'A', P('aaa')), ch('m2', 'Renamed', P('bbb'))]) ]);
  const r2 = lib([ book('m', 'Merge Me', [ch('m1', 'A', P('aaa')), ch('mX', 'Original name', P('bbb')), ch('m3', 'New', P('ccc'))]) ]);
  const p2 = run(l2, r2);
  check('same text under another title/id is a duplicate', p2.entries[0].counts.duplicates + p2.entries[0].counts.identical, 2);
  check('only the genuinely new chapter is added', titles(p2.result.books[0]), ['A', 'Renamed', 'New']);

  // text elsewhere in the library is flagged on the row
  const l3 = lib([ book('m', 'Merge Me', [ch('m1', 'A', P('aaa'))]), book('o', 'Other', [ch('o1', 'Has it', P('shared body'))]) ]);
  const r3 = lib([ book('m', 'Merge Me', [ch('m1', 'A', P('aaa')), ch('m9', 'Copy', P('shared body'))]) ]);
  const p3 = run(l3, r3);
  check('row notes the same text in another book', p3.entries[0].rows.find(x => x.state === 'onlyFile').elsewhere, { book: 'Other', chapter: 'Has it' });

  // empty content is never treated as a duplicate of other empties
  const l4 = lib([ book('e', 'Empties', [ch('e1', 'First', P('real')), ch('e2', 'Blank', '')]) ]);
  const r4 = lib([ book('e', 'Empties', [ch('e1', 'First', P('real')), ch('e3', 'Another blank', '')]) ]);
  const emptyRun = run(lib([book('x', 'X', [ch('x', 'C', P('t')), ch('y', 'Blank', '')])]),
    lib([book('n', 'Brand new empty', [ch('n1', 'Chapter 1', '')])]), { books: { 0: { action: 'add' } } });
  check('an empty file book is not "already here" just because a blank chapter exists', emptyRun.entries[0].action, 'add');
  void l4; void r4;
}

/* ---------- merged chapter order ---------- */
console.log('\n-- merged chapter order --');
{
  const L = [ch('A', 'A', P('a')), ch('B', 'B', P('b')), ch('C', 'C', P('c'))];
  const l = lib([ book('k', 'Order', L) ]);
  const mk = chs => lib([ book('k', 'Order', chs) ]);

  const p = run(l, mk([ch('Z', 'Z0', P('z')), L[0], ch('N1', 'N1', P('n1')), L[1], L[2], ch('N2', 'N2', P('n2'))]));
  check('inserted after the chapter that precedes it in the file', titles(p.result.books[0]), ['Z0', 'A', 'N1', 'B', 'C', 'N2']);

  const q = run(l, mk([ch('N', 'N', P('n')), ch('M', 'M', P('m')), L[0]]));
  check('chapters before the first shared one go ahead of it, in order', titles(q.result.books[0]), ['N', 'M', 'A', 'B', 'C']);

  const moved = run(l, mk([L[2], ch('N3', 'N3', P('n3')), L[0]]));
  check('destination order is never rearranged; insertions follow their anchor', titles(moved.result.books[0]), ['A', 'B', 'C', 'N3']);
}

/* ---------- id collisions ---------- */
console.log('\n-- id collisions --');
{
  const l = lib([ book('same-id', 'Mine', [ch('c1', 'One', P('mine'))]) ]);
  const r = lib([ book('same-id', 'Totally Different', [ch('c1x', 'Other', P('theirs'))]) ]);
  const p = run(l, r);
  check('same id on unrelated books needs a decision', [p.ready, p.entries[0].reason], [false, 'idCollision']);
  const added = run(l, r, { books: { 0: { action: 'add' } } });
  check('adding it renumbers the book and records why', [added.result.books[1].id.startsWith('fresh'), added.remaps.length, added.remaps[0].kind, added.remaps[0].from], [true, 1, 'book', 'same-id']);

  const l2 = lib([ book('b', 'B', [ch('c1', 'One', P('left')) ]) ]);
  const r2 = lib([ book('b', 'B', [ch('c1', 'One', P('right')), ch('c2', 'Two', P('two'))]) ]);
  check('no remap needed when ids are free', run(l2, r2).remaps.length, 0);

  const two = run(lib([ book('t', 'Target', [ch('t1', 'T', P('t'))]) ]),
    lib([ book('t', 'Target', [ch('t1', 'T', P('t')), ch('t2', 'U', P('u'))]), book('u', 'Target', [ch('u1', 'V', P('v'))]) ]),
    { books: { 1: { action: 'merge', target: 0 } } });
  check('two file books into one target is reported, not applied', [two.ready, two.problems.length], [false, 1]);
}

/* ---------- idempotence ---------- */
console.log('\n-- repeated merges --');
function applyAndReplan(l, r, decisions) {
  const first = run(l, r, decisions);
  const l1 = lib(first.result.books);
  const second = run(l1, r, decisions);
  return { first, second, l1 };
}
{
  const l = lib([ book('d', 'Divergent', [ch('d1', 'One', P('left')), ch('d2', 'Two', P('same'))]),
                  book('s', 'Serial', [ch('a1', 'A', P('a'))]) ]);
  const r = lib([ book('d', 'Divergent', [ch('d1', 'One', P('file')), ch('d2', 'Two', P('same')), ch('d3', 'Three', P('new'))]),
                  book('s2', 'Serial', [ch('b1', 'B', P('b'))]),
                  book('n', 'Brand New', [ch('n1', 'N', P('n'))]) ]);

  const sets = {
    'defaults (title-only pair decided)': { books: { 1: { action: 'merge', target: 1 } } },
    'separate book for the title match': { books: { 1: { action: 'add' } } },
    'use file version': { books: { 1: { action: 'merge', target: 1 } }, chapters: { '0:0': 'file' } },
    'keep this version': { books: { 1: { action: 'merge', target: 1 } }, chapters: { '0:0': 'this' } },
    'skip a chapter': { books: { 1: { action: 'merge', target: 1 } }, chapters: { '0:2': 'skip' } }
  };
  Object.keys(sets).forEach(name => {
    const { first, second, l1 } = applyAndReplan(l, r, sets[name]);
    const stable = JSON.stringify(second.result.books) === JSON.stringify(first.result.books);
    check(`${name}: second merge changes nothing`, [first.noop, second.noop, stable], [false, true, true]);
    check(`${name}: unchanged books are the very same objects`, second.result.books.every((b, i) => b === l1.books[i]), true);
  });

  // three repetitions, via the app's actual defaults after the title match is resolved
  let cur = l; const d = sets['defaults (title-only pair decided)'];
  for (let i = 0; i < 3; i++) cur = lib(run(cur, r, d).result.books);
  check('three runs equal one run', JSON.stringify(cur.books), JSON.stringify(run(l, r, d).result.books));

  // with no decisions at all: books matched by id merge by default, so a second pass is quiet
  const l0 = lib([ book('d', 'Divergent', [ch('d1', 'One', P('left'))]) ]);
  const r0 = lib([ book('d', 'Divergent', [ch('d1', 'One', P('file')), ch('d2', 'Two', P('new'))]), book('n', 'New', [ch('n1', 'N', P('n'))]) ]);
  const a1 = run(l0, r0), a2 = run(lib(a1.result.books), r0);
  check('defaults alone are idempotent', [a1.noop, a2.noop], [false, true]);

  // a renumbered book still matches by content next time
  const lc = lib([ book('same', 'Mine', [ch('c1', 'One', P('mine'))]) ]);
  const rc = lib([ book('same', 'Different', [ch('x1', 'Other', P('theirs'))]) ]);
  const dc = { books: { 0: { action: 'add' } } };
  const c1 = run(lc, rc, dc), c2 = run(lib(c1.result.books), rc, dc);
  check('a book added under a new id is not added twice', [c1.result.books.length, c2.noop], [2, true]);
}

/* ---------- nothing is ever lost ---------- */
console.log('\n-- randomised: every chapter text survives a default merge --');
{
  let seed = 12345;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const words = ['ash', 'bell', 'crow', 'dust', 'ember', 'fen', 'gale', 'hush'];
  const text = () => P(Array.from({ length: 3 }, () => words[rnd(words.length)]).join(' ') + ' ' + rnd(40));
  let violations = 0, notIdempotent = 0, trials = 60;
  for (let t = 0; t < trials; t++) {
    const mkBooks = tag => Array.from({ length: 1 + rnd(4) }, (_, bi) => {
      const id = rnd(3) ? 'b' + rnd(4) : tag + bi;       // overlapping and clashing ids on purpose
      return book(id, ['Alpha', 'Beta', 'Gamma'][rnd(3)], Array.from({ length: 1 + rnd(5) }, (_, ci) => ch(rnd(2) ? 'c' + rnd(6) : tag + bi + ci, ['One', 'Two', 'Three'][rnd(3)], text())));
    });
    let un = 0; const fix = bs => M.uniqueIds(bs, () => 'g' + (un++)).books;   // what the app does to a file before merging
    const l = lib(fix(mkBooks('L'))), r = lib(fix(mkBooks('R')));
    const decide = {};   // resolve every undecided title-only pair as "separate book"
    const probe = run(l, r);
    probe.needsDecision.forEach(ri => { decide[ri] = { action: 'add' }; });
    const d = { books: decide };
    const p = run(l, r, d);
    const have = new Set(); p.result.books.forEach(b => b.chapters.forEach(c => have.add(c.content)));
    l.books.forEach(b => b.chapters.forEach(c => { if (!have.has(c.content)) violations++; }));
    r.books.forEach(b => b.chapters.forEach(c => { if (!have.has(c.content)) violations++; }));
    p.result.books.forEach(b => { const ids = b.chapters.map(c => c.id); if (new Set(ids).size !== ids.length) violations++; });
    if (new Set(p.result.books.map(b => b.id)).size !== p.result.books.length) violations++;
    const p2 = run(lib(p.result.books), r, d);
    if (!p2.noop) notIdempotent++;
  }
  check(`${trials} random library pairs: no chapter text lost, ids unique`, violations, 0);
  check(`${trials} random library pairs: a second merge changes nothing`, notIdempotent, 0);
}

/* ---------- restore validation ---------- */
console.log('\n-- restore validation --');
{
  const ok = { version: 1, settings: {}, books: [book('a', 'A', [ch('c', 'C', P('x'))])] };
  check('a normal backup validates', [M.validateBackup(ok).ok, M.validateBackup(ok).books, M.validateBackup(ok).chapters], [true, 1, 1]);
  check('a bare array is not accepted for restore', M.validateBackup([ok.books[0]]).ok, false);
  check('a single book is not accepted for restore', M.validateBackup(ok.books[0]).ok, false);
  check('null / text / number are rejected', [null, 'x', 7].map(v => M.validateBackup(v).ok), [false, false, false]);
  check('an empty book list is rejected', M.validateBackup({ books: [] }).ok, false);
  check('chapter content that is not text is rejected', M.validateBackup({ books: [{ chapters: [{ content: 12 }] }] }).ok, false);
  check('a book without chapters is rejected', M.validateBackup({ books: [{ title: 'x' }] }).ok, false);
  check('a non-object book is rejected', M.validateBackup({ books: ['nope'] }).ok, false);
  check('errors are listed, capped', M.validateBackup({ books: Array(50).fill(7) }).errors.length, 20);

  let n = 0; const mk = () => 'u' + n++;
  const dup = [book('x', 'One', [ch('c', 'A', ''), ch('c', 'B', '')]), book('x', 'Two', [ch('c', 'C', '')])];
  const u = M.uniqueIds(dup, mk);
  check('duplicate book ids are remapped and reported', [u.books[0].id, u.books[1].id !== 'x', u.remaps.filter(r => r.kind === 'book').length], ['x', true, 1]);
  check('duplicate chapter ids within a book are remapped', [u.books[0].chapters.map(c => c.id)[0], u.books[0].chapters[1].id !== 'c'], ['c', true]);
  check('ids that were already unique are untouched', M.uniqueIds([ok.books[0]], mk).books[0] === ok.books[0], true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
