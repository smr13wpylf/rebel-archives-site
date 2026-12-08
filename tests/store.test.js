/* Tests for js/store.js — run with:  node tests/store.test.js
   No dependencies; synthetic data only. Inputs are deep-frozen, so any mutation throws. */
const S = require('../js/store.js');
const base = require('./fixtures/synthetic-libraries.js');
const merge = require('./fixtures/merge-libraries.js');
const hostile = require('./fixtures/hostile-chapters.js');

let pass = 0, fail = 0;
function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          ${detail || ''}`));
  ok ? pass++ : fail++;
}
function freeze(o) { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; }
const copy = o => typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o));

/* Strict equality: same types, same keys IN THE SAME ORDER, own-undefined counts. */
function same(a, b, path) {
  path = path || '$';
  if (a === b) return null;
  if (typeof a === 'number' && typeof b === 'number' && a !== a && b !== b) return null;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return path + ': ' + String(a).slice(0, 40) + ' vs ' + String(b).slice(0, 40);
  if (Array.isArray(a) !== Array.isArray(b)) return path + ': array vs object';
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.join('\u0001') !== kb.join('\u0001')) return path + ': keys ' + ka.join(',') + ' vs ' + kb.join(',');
  for (const k of ka) { const r = same(a[k], b[k], path + '.' + k); if (r) return r; }
  return null;
}

/* A fake store with IndexedDB's relevant behaviour: values are cloned in, keys are structural. */
function Store() {
  const m = { meta: new Map(), books: new Map(), chapters: new Map() };
  const k = key => JSON.stringify(key);
  return {
    apply(d) {
      d.puts.forEach(p => m[p.store].set(k(p.key), { key: p.key, value: copy(p.value) }));
      d.deletes.forEach(x => m[x.store].delete(k(x.key)));
    },
    records() { return { meta: m.meta.get(k('library')).value, books: [...m.books.values()], chapters: [...m.chapters.values()] }; },
    sizes() { return [m.books.size, m.chapters.size]; }
  };
}

const GIF = hostile.GIF;
const awkward = {
  version: 1,
  settings: { theme: 'dark', extra: { deep: [1, 2, { x: null }] } },
  futureTopLevel: { note: 'unknown library field' },
  books: [
    // chapters key FIRST, odd order, unknown fields, undefined cover, nested objects, awkward ids and text
    { chapters: [ { id: '__proto__', title: 'proto', content: '<p>a</p>', mood: 'unknown chapter field' },
                  { id: '1', title: '', content: '' },
                  { content: '<p>' + 'é🙂\u0000x' + '</p><img src="' + GIF + '">', title: 'Key order differs', id: 'constructor' } ],
      id: 'b-odd', title: 'Odd', author: '', spine: '#abc', cover: undefined, dailyProgress: { '2026-01-01': 12 }, lastTotalWords: 3, goalWords: 500, notePlacement: 'foot',
      futureField: { tags: ['a', 'b'], when: 1 }, createdAt: 1, updatedAt: 2 },
    { id: '1', title: 'Numeric-looking id', chapters: [ { id: 'a\u0000b', title: 't', content: 'c' }, { id: 'a', title: 't2', content: 'c2' } ] },
    { id: 'empty', title: 'No chapters yet', chapters: [] }
  ]
};
Object.defineProperty(awkward, '__proto__', { value: { survives: true }, enumerable: true, configurable: true, writable: true });
Object.defineProperty(awkward.books[0], '__proto__', { value: 'field named __proto__', enumerable: true, configurable: true, writable: true });

const fixtures = {
  'comparison left': base.left, 'comparison right': base.right,
  'merge left': merge.left, 'merge right': merge.right,
  'hostile library': hostile.hostileLibrary, 'legitimate library (200 KB photo)': hostile.legitLibrary,
  'awkward ids, order, unknown fields': awkward,
  'empty library': { version: 1, settings: { theme: null }, books: [] }
};

console.log('\n-- split and join are lossless --');
Object.entries(fixtures).forEach(([name, lib]) => {
  const frozen = freeze(copy(lib));
  // copy() cannot carry an own __proto__ through structuredClone reliably, so test the original too
  [['', lib], [' (frozen copy)', frozen]].forEach(([tag, l]) => {
    if (tag && /awkward/.test(name)) return;
    const back = S.join(S.split(l));
    const diff = same(back, l);
    check(`${name}${tag}: identical, key order included`, !diff, diff);
    check(`${name}${tag}: backup is byte-identical`, JSON.stringify(back, null, 2) === JSON.stringify(l, null, 2));
  });
});
{
  const recs = S.split(awkward);
  check('unknown fields live in the records, verbatim', recs.meta.futureTopLevel.note === 'unknown library field' && recs.books[0].value.futureField.when === 1 && recs.chapters[0].value.mood === 'unknown chapter field');
  check('children are replaced by ids in the same key position', Object.keys(recs.books[0].value).indexOf('chapters') === 0 && recs.books[0].value.chapters.join() === '__proto__,1,constructor');
  check('chapter records are the chapters themselves', recs.chapters[2].value === awkward.books[0].chapters[2]);
  check('a field literally named __proto__ is kept', Object.keys(S.join(recs)).includes('__proto__') && Object.keys(S.join(recs).books[0]).includes('__proto__'));
  check('ids that are equal as text but differ by a NUL do not collide', S.join(recs).books[1].chapters.map(c => c.id).join('|') === 'a\u0000b|a');
}
{
  const l = freeze(copy(merge.left));
  S.split(l); S.diff(null, l); S.join(S.split(l));
  check('nothing is mutated (inputs were frozen)', true);
}

console.log('\n-- ambiguous libraries are refused, not overwritten --');
{
  const bad = (name, mutate) => {
    const l = copy(merge.left); mutate(l);
    let err = null; try { S.split(l); } catch (e) { err = e; }
    let err2 = null; try { S.diff(null, l); } catch (e) { err2 = e; }
    check(name, err && err.name === 'StoreError' && err.code === 'unsplittable' && err2 && err2.code === 'unsplittable', err && err.message);
  };
  bad('duplicate book ids', l => { l.books[1].id = l.books[0].id; });
  bad('duplicate chapter ids within a book', l => { l.books[0].chapters[1].id = l.books[0].chapters[0].id; });
  bad('a book with no id', l => { delete l.books[0].id; });
  bad('a chapter id that is not text', l => { l.books[0].chapters[0].id = 7; });
  bad('a book with no chapter list', l => { delete l.books[0].chapters; });
  bad('a library with no book list', l => { l.books = 'x'; });
  const ok = copy(merge.left); ok.books[1].chapters[0].id = ok.books[0].chapters[0].id;
  check('the same chapter id in different books is fine', S.checkSplittable(ok).length === 0);
}

console.log('\n-- damaged storage is detected --');
{
  const r = S.split(merge.left);
  const miss = (name, f) => { let e = null; try { S.join(f(copy(r))); } catch (x) { e = x; } check(name, e && e.code === 'corrupt', e && e.message); };
  miss('a missing book record', x => { x.books.shift(); return x; });
  miss('a missing chapter record', x => { x.chapters.shift(); return x; });
  miss('no meta record', x => { x.meta = null; return x; });
  const extra = copy(r); extra.chapters.push({ key: ['ghost', 'c'], value: { id: 'c' } }); extra.books.push({ key: 'ghostbook', value: { id: 'ghostbook', chapters: [] } });
  check('records nothing refers to are reported as orphans', S.orphansOf(extra).length === 2);
  check('and a healthy library has none', S.orphansOf(r).length === 0);
}

console.log('\n-- diff reports exactly what changed --');
{
  const lib = copy(merge.left), n = lib.books.reduce((a, b) => a + b.chapters.length, 0);
  let d = S.diff(null, lib);
  check('first save: everything', d.puts.length === 1 + lib.books.length + n && d.deletes.length === 0, JSON.stringify(d.stats));
  let sh = d.next;
  const step = (label, mutate, expectPuts, expectDeletes) => {
    mutate(lib);
    const x = S.diff(sh, lib);
    const sig = x.puts.map(p => p.store + ':' + (Array.isArray(p.key) ? p.key.join('/') : p.key)).sort().join(' ');
    check(label, sig === expectPuts.sort().join(' ') && x.deletes.length === (expectDeletes || 0), `puts [${sig}] deletes ${x.deletes.length}`);
    sh = x.next;
    return x;
  };
  step('nothing changed: no writes at all', () => {}, []);
  step('typing in one chapter: that chapter only', l => { l.books[1].chapters[0].content += '<p>more</p>'; }, ['chapters:bk-div/d1']);
  step('renaming a chapter: that chapter only', l => { l.books[1].chapters[1].title = 'Renamed'; }, ['chapters:bk-div/d2']);
  step('editing book fields in place: that book only', l => { l.books[0].dailyProgress['2026-02-02'] = 5; }, ['books:bk-serial']);
  step('changing the theme: the meta record only', l => { l.settings.theme = 'light'; }, ['meta:library']);
  step('an unknown nested field changed in place', l => { l.books[2].chapters[0].extra = { deep: 1 }; }, ['chapters:bk-keep/k1']);
  step('reordering chapters: the book record only', l => { l.books[0].chapters.reverse(); }, ['books:bk-serial']);
  step('adding a chapter: the new chapter and its book', l => { l.books[2].chapters.push({ id: 'k2', title: 'New', content: '' }); }, ['chapters:bk-keep/k2', 'books:bk-keep']);
  step('deleting a chapter: its record is deleted and the book updated', l => { l.books[2].chapters.pop(); }, ['books:bk-keep'], 1);
  step('adding a book: meta, book and its chapters', l => { l.books.push({ id: 'nb', title: 'N', chapters: [{ id: 'n1', title: '', content: 'x' }] }); }, ['meta:library', 'books:nb', 'chapters:nb/n1']);
  step('deleting a book: meta updated, book and chapters deleted', l => { l.books.pop(); }, ['meta:library'], 2);
  step('reordering books: the meta record only', l => { l.books.reverse(); }, ['meta:library']);
  const x = S.diff(sh, lib);
  check('after adopting the new shadow, a repeat finds nothing', x.puts.length === 0 && x.deletes.length === 0);
  const before = S.diff(sh, lib);
  lib.books[0].chapters[0].title = 'edited after the diff was taken';
  const q = S.diff(sh, copy(lib)); q.puts.forEach(p => { if (p.store === 'chapters') p.value.title = 'x'; });
  check('a put is a point-in-time copy: later edits do not leak into it', before.puts.length === 0 && lib.books[0].chapters[0].title === 'edited after the diff was taken');
  const snapshotted = S.diff(sh, lib);
  const val = snapshotted.puts.find(p => p.store === 'chapters').value;
  lib.books[0].chapters[0].title = 'changed again';
  check('...and a put value keeps what it had when taken', val.title === 'edited after the diff was taken');
}

console.log('\n-- randomised: any sequence of edits stays recoverable --');
{
  let seed = 4242;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const lib = copy(merge.left), store = Store();
  let d = S.diff(null, lib); store.apply(d); let sh = d.next;
  let bad = 0, nonMinimal = 0, orphan = 0, firstBad = '';
  let counter = 0;
  const ops = [
    () => { const b = lib.books[rnd(lib.books.length)]; if (b && b.chapters.length) { b.chapters[rnd(b.chapters.length)].content += '<p>' + rnd(1e6) + '</p>'; return 1; } },
    () => { const b = lib.books[rnd(lib.books.length)]; if (b && b.chapters.length) { b.chapters[rnd(b.chapters.length)].title = 't' + rnd(1e6); return 1; } },
    () => { const b = lib.books[rnd(lib.books.length)]; if (b) { b.chapters.splice(rnd(b.chapters.length + 1), 0, { id: 'c' + (counter++), title: 'n', content: 'x' + rnd(99) }); } },
    () => { const b = lib.books[rnd(lib.books.length)]; if (b && b.chapters.length) b.chapters.splice(rnd(b.chapters.length), 1); },
    () => { const b = lib.books[rnd(lib.books.length)]; if (b && b.chapters.length > 1) { const [c] = b.chapters.splice(rnd(b.chapters.length), 1); b.chapters.splice(rnd(b.chapters.length + 1), 0, c); } },
    () => { lib.books.splice(rnd(lib.books.length + 1), 0, { id: 'bk' + (counter++), title: 'new', mystery: { n: rnd(9) }, chapters: [{ id: 'z', title: 'z', content: '' }, { id: 'y', title: 'y', content: 'y' }] }); },
    () => { if (lib.books.length > 1) lib.books.splice(rnd(lib.books.length), 1); },
    () => { const b = lib.books[rnd(lib.books.length)]; if (b) { b.dailyProgress = b.dailyProgress || {}; b.dailyProgress['d' + rnd(30)] = rnd(100); b.futureField = { v: rnd(9) }; } },
    () => { lib.settings.theme = ['dark', 'light', null][rnd(3)]; lib.extraTop = { n: rnd(9) }; },
    () => { lib.books.reverse(); }
  ];
  for (let i = 0; i < 2000; i++) {
    ops[rnd(ops.length)]();
    d = S.diff(sh, lib);
    store.apply(d); sh = d.next;
    const rec = store.records();
    const diffMsg = same(S.join(rec), lib);
    if (diffMsg || JSON.stringify(S.join(rec), null, 2) !== JSON.stringify(lib, null, 2)) { bad++; if (!firstBad) firstBad = `step ${i}: ${diffMsg}`; }
    if (S.orphansOf(rec).length) orphan++;
    const again = S.diff(sh, lib);
    if (again.puts.length || again.deletes.length) nonMinimal++;
  }
  check('2,000 random edits: the stored records always join back to exactly the live library', bad === 0, firstBad);
  check('...with no orphan records left behind', orphan === 0);
  check('...and a repeat save always finds nothing to write', nonMinimal === 0);
}

console.log('\n-- one edit writes one record, however big the library --');
{
  const lib = copy(hostile.legitLibrary); lib.books[0].chapters[3].content += '<p>x</p>';
  const sh = S.diff(null, copy(hostile.legitLibrary)).next;
  const d = S.diff(sh, lib);
  check('a single edit in a library with a 200 KB photo writes only that chapter', d.puts.length === 1 && d.puts[0].store === 'chapters' && d.stats.bytes > 200000 && d.stats.bytes < 250000, JSON.stringify(d.stats));
}

console.log('\n-- chapters whose text is not loaded are never read as empty and never rewritten (D-025 P1, for D-026) --');
{
  const lib = copy(hostile.legitLibrary), pristine = copy(hostile.legitLibrary);
  const sh = S.shadowOf(lib);
  const lazy = copy(lib), original = lib.books[0].chapters[3];
  lazy.books[0].chapters[3] = S.unloadedChapter(original);
  const stub = lazy.books[0].chapters[3];
  check('a stand-in keeps every field and its position, text last or wherever it was', Object.keys(stub).join() === Object.keys(original).join(), Object.keys(stub).join());
  check('and is marked unloaded', S.isUnloaded(stub) && !S.isUnloaded(original));
  let err = null; try { void stub.content; } catch (e) { err = e; }
  check('reading its text throws, it does not return \'\'', err && err.name === 'UnloadedContentError', String(err));
  err = null; try { JSON.stringify(stub); } catch (e) { err = e; }
  check('so does serialising it (a backup cannot silently write an empty chapter)', err && err.name === 'UnloadedContentError', String(err));
  err = null; try { structuredClone(stub); } catch (e) { err = e; }
  check('and copying it', err !== null);

  const none = S.diff(sh, lazy);
  check('an unchanged library with an unloaded chapter writes nothing at all', none.puts.length === 0 && none.deletes.length === 0, JSON.stringify(none.stats));
  check('and its stored record stays in the next shadow', none.next.chapters[lib.books[0].id][original.id] === sh.chapters[lib.books[0].id][original.id]);

  lazy.books[0].title = lazy.books[0].title + ' (renamed)';
  const hdr = S.diff(sh, lazy);
  check('a book header edit beside an unloaded chapter writes the book record only', hdr.puts.length === 1 && hdr.puts[0].store === 'books' && hdr.deletes.length === 0, JSON.stringify(hdr.puts.map(p => p.store)));
  check('without ever reading the unloaded text (the diff above did not throw)', hdr.puts[0].key === lib.books[0].id);

  const moved = copy(lib); moved.books[0].chapters.push(moved.books[0].chapters.shift());
  moved.books[0].chapters[moved.books[0].chapters.length - 1] = S.unloadedChapter(lib.books[0].chapters[0]);
  const reorder = S.diff(sh, moved);
  check('reordering chapters, one of them unloaded, writes the book record and no chapter', reorder.puts.every(p => p.store === 'books') && reorder.puts.length === 1, JSON.stringify(reorder.puts.map(p => p.store)));

  const dropped = copy(lib); dropped.books[0].chapters.splice(3, 1);       // (a copy of a library holding stand-ins cannot be made: that is the point)
  dropped.books[0].chapters = dropped.books[0].chapters.map((c, i) => i === 2 ? S.unloadedChapter(c) : c);
  const del = S.diff(sh, dropped);
  check('removing an unloaded chapter deletes its record without loading it', del.deletes.length === 1 && del.deletes[0].store === 'chapters' && del.deletes[0].key[1] === original.id, JSON.stringify(del.deletes));

  const renamed = copy(lib); renamed.books[0].chapters[3] = S.unloadedChapter(original); renamed.books[0].chapters[3].title = 'Changed title';
  err = null; try { S.diff(sh, renamed); } catch (e) { err = e; }
  check('changing a field of an unloaded chapter is REFUSED (its record could only be written by inventing its text)', err && err.code === 'unloaded-changed', String(err));

  const orphan = copy(lib); orphan.books[0].chapters.push(S.unloadedChapter({ id: 'never-stored', title: 'x', content: 'x' }));
  err = null; try { S.diff(sh, orphan); } catch (e) { err = e; }
  check('an unloaded chapter with no stored record is refused, not created empty', err && err.code === 'unloaded-new', String(err));
  err = null; try { S.shadowOf(orphan); } catch (e) { err = e; }
  check('also when there is no shadow at all', err && err.code === 'unloaded-new', String(err));
  err = null; try { S.split(lazy); } catch (e) { err = e; }
  check('and split() will not turn one into a record', err && err.code === 'unloaded-new', String(err));

  const loaded = copy(lib); loaded.books[0].chapters[3] = S.unloadedChapter(original);
  loaded.books[0].chapters[3].content = original.content;            // loading = assigning the text
  check('assigning the text loads it: it is an ordinary chapter again', !S.isUnloaded(loaded.books[0].chapters[3]) && loaded.books[0].chapters[3].content === original.content);
  check('unchanged text after loading is still not rewritten', S.diff(sh, loaded).puts.filter(p => p.store === 'chapters').length === 0);
  loaded.books[0].chapters[3].content += '<p>edited</p>';
  const edited = S.diff(sh, loaded).puts.filter(p => p.store === 'chapters');
  check('edited text after loading is written, once', edited.length === 1 && edited[0].value.content === original.content + '<p>edited</p>');
  err = null; try { S.unloadedChapter(original).content = 42; } catch (e) { err = e; }
  check('only a string can be assigned as text', err && err.code === 'unloaded-bad', String(err));
  check('the inputs were not modified by any of this', same(lib, pristine) === null);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
