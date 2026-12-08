/* Tests for js/backup.js (D-024) — run with:  node tests/backup.test.js
   Plain Node, no dependencies, invented data only. The browser behaviour is in tests/browser/backup.browser.js and
   the libraries past the string limit are in backup.scale.test.js. */
const B = require('../js/backup.js');
const { left, right, book, ch } = require('./fixtures/synthetic-libraries.js');

let pass = 0, fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          expected ${JSON.stringify(expected)}\n          got      ${JSON.stringify(actual)}`));
  ok ? pass++ : fail++;
}
const ok = (label, cond) => check(label, !!cond, true);
const section = s => console.log('\n-- ' + s + ' --');

// A small deterministic generator, so a failure can be reproduced.
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)];
const NASTY = ['', 'plain', 'say "hi"', 'back\\slash', 'a\\"b', '\\\\', 'line\nbreak', 'tab\t', '\u0000\u001f', 'é ü 漢字', '😀 emoji', '\ud800 lone', '</script>', '{"fake":[1,2]}', '[', ']', '}', ',', '"', '\\', '\u2028\u2029', 'x'.repeat(5000), '<img src=\\"data:image/png;base64,AAAA\\">'];
function randValue(depth) {
  const r = rnd();
  if (depth > 4 || r < 0.35) return pick([null, true, false, 0, -0, 1, -1.5, 1e21, 123456789012, 0.1 + 0.2, NaN, Infinity, undefined, pick(NASTY), pick(NASTY) + pick(NASTY)]);
  if (r < 0.65) return Array.from({ length: Math.floor(rnd() * 5) }, () => randValue(depth + 1));
  const o = {};
  for (let i = Math.floor(rnd() * 5); i > 0; i--) o[pick(['a', 'b c', 'é', '"q"', 'books', 'x'.repeat(30), '0', ''])] = randValue(depth + 1);
  return o;
}
const asBytes = text => new Uint8Array(Buffer.from(text, 'utf8'));
const textOf = async blob => Buffer.from(await blob.arrayBuffer()).toString('utf8');
const sourceOf = text => B.sourceFromBytes(asBytes(text));
const bytesOfBlob = async blob => new Uint8Array(await blob.arrayBuffer());

(async () => {
  /* ---------------------------------------------------------------- */
  section('the streaming writer gives exactly what JSON.stringify(value, null, 2) gives');
  let same = 0, differs = 0;
  for (let i = 0; i < 4000; i++) {
    const v = randValue(0);
    if (v === undefined) continue;
    const want = JSON.stringify(v, null, 2);
    if (B.stringify(v) === want) same++; else { differs++; if (differs < 3) console.log('   differs for', want.slice(0, 80)); }
  }
  ok('4000 random values, including NaN, undefined, lone surrogates, control characters: ' + same + ' identical', differs === 0 && same > 3500);
  check('toJSON is honoured', B.stringify({ d: { toJSON() { return 'x'; } } }), JSON.stringify({ d: { toJSON() { return 'x'; } } }, null, 2));
  check('undefined in arrays is null, in objects is dropped', B.stringify([undefined, { a: undefined, b: 1 }]), JSON.stringify([undefined, { a: undefined, b: 1 }], null, 2));
  let threw = false; try { const c = {}; c.c = c; B.stringify(c); } catch (e) { threw = e instanceof TypeError; }
  ok('a circular value is an error, not an endless loop', threw);

  /* ---------------------------------------------------------------- */
  section('a written part is the old file plus one trailing member');
  const hash = B.writePart;
  const part = await B.writePart({ meta: { version: 1, settings: left.settings, books: [] }, books: left.books });
  const text = await textOf(part.blob);
  const expected = JSON.stringify(Object.assign({}, left, { integrity: part.integrity }), null, 2);
  ok('byte for byte JSON.stringify({ ...library, integrity }, null, 2)', text === expected);
  ok('up to the trailer it is exactly what Backup all wrote before', text.startsWith(JSON.stringify(left, null, 2).slice(0, -2)));
  check('the trailer counts books and chapters', [part.integrity.books, part.integrity.chapters], [left.books.length, left.books.reduce((n, b) => n + b.chapters.length, 0)]);
  ok('one checksum per book, each 64 hex characters', part.integrity.items.length === left.books.length && part.integrity.items.every(x => /^[0-9a-f]{64}$/.test(x.sha256) && x.bytes > 0));
  const emptyPart = await B.writePart({ meta: { version: 1, settings: {}, books: [] }, books: [] });
  const emptyText = await textOf(emptyPart.blob);
  ok('an empty library is a valid file with "books": []', JSON.parse(emptyText).books.length === 0 && /"books": \[\]/.test(emptyText));
  const keyed = await B.writePart({ meta: { version: 1, extra: { deep: [1, 2] }, settings: { theme: 'x' }, books: [] }, books: left.books.slice(0, 1) });
  const kp = JSON.parse(await textOf(keyed.blob));
  ok('other members (any key) are kept, in order', JSON.stringify(Object.keys(kp)) === JSON.stringify(['version', 'extra', 'settings', 'books', 'integrity']) && kp.extra.deep[1] === 2);

  /* ---------------------------------------------------------------- */
  section('reading: every book is found by its byte span, whatever the layout and the slice size');
  const tricky = {
    version: 1, settings: { theme: null, note: '}{][,"' },
    books: [
      book('b1', 'Quotes "and" \\ slashes', [ch('c1', 'One', '<p>say \\"hi\\" } ] , {</p>'), ch('c2', 'Two', '\\\\"')]),
      book('b2', 'é 漢字 😀', [ch('c1', 'Ünï', '<p>' + '😀é'.repeat(300) + '</p>')]),
      book('b3', 'Empty', []),
      book('b4', 'Esc at the end \\', [ch('c1', 'x', 'ends with a backslash \\')])
    ]
  };
  const layouts = {
    pretty: JSON.stringify(tricky, null, 2), compact: JSON.stringify(tricky), tabs: JSON.stringify(tricky, null, '\t'),
    crlf: JSON.stringify(tricky, null, 2).replace(/\n/g, '\r\n'), bom: '\ufeff' + JSON.stringify(tricky, null, 2),
    spacey: JSON.stringify(tricky, null, 2).replace(/,\n/g, '  ,  \n').replace(/: /g, ' :   ') + '\n\n   '
  };
  for (const [name, t] of Object.entries(layouts)) {
    let good = true;
    for (const slice of [1, 2, 3, 5, 7, 13, 64, 1000, 8 * 1048576]) {
      const src = sourceOf(t);
      const st = await B.scan(src, { sliceBytes: slice });
      const spans = B.bookSpans(st);
      if (!spans || spans.length !== tricky.books.length) { good = false; break; }
      for (let i = 0; i < spans.length; i++) {
        const got = JSON.parse(Buffer.from(await src.read(spans[i].start, spans[i].end)).toString('utf8'));
        if (JSON.stringify(got) !== JSON.stringify(tricky.books[i])) { good = false; break; }
      }
      if (!good) break;
    }
    ok(name + ': 4 books found and equal to the originals at slice sizes from 1 byte to 8 MiB', good);
  }
  const r1 = await B.read(sourceOf(layouts.pretty), {});
  ok('read() gives the books and the other members back', JSON.stringify(r1.data.books) === JSON.stringify(tricky.books) && r1.data.settings.note === '}{][,"');
  check('a file made by the old Backup all has no checksums, and says so', [r1.check.hasIntegrity, r1.check.unchecked, r1.check.problems, r1.check.shape], [false, 4, [], 'library']);

  const old = JSON.stringify(left, null, 2);
  const r2 = await B.read(sourceOf(old), { sliceBytes: 4096 });
  ok('an existing v1 backup (synthetic library) reads unchanged', JSON.stringify(r2.data) === JSON.stringify(left));

  const bare = JSON.stringify(tricky.books, null, 2);
  const r3 = await B.read(sourceOf(bare), { sliceBytes: 11 });
  ok('a bare array of books reads (shape: array)', JSON.stringify(r3.data.books) === JSON.stringify(tricky.books) && r3.check.shape === 'array');
  const one = JSON.stringify(tricky.books[0]);
  const r4 = await B.read(sourceOf(one), {});
  ok('a single book reads as one book (shape: book)', r4.data.books.length === 1 && r4.data.books[0].id === 'b1' && r4.check.shape === 'book');
  let nb = null; try { await B.read(sourceOf('{"version":1,"settings":{}}'), {}); } catch (e) { nb = e; }
  ok('an object with no books is "no books", not a crash', nb && nb.code === 'no-books');

  // Random shapes: the scanner's spans for the members and elements must match JSON.parse.
  let shapes = 0, shapeBad = 0;
  for (let i = 0; i < 400; i++) {
    const lib = { version: 1, other: randValue(1), books: Array.from({ length: Math.floor(rnd() * 5) }, () => randValue(1)).map(v => v === undefined ? null : v), tail: randValue(1) };
    const t = JSON.stringify(lib, null, rnd() < 0.5 ? 2 : 0);
    const want = JSON.parse(t);
    const src = sourceOf(t);
    try {
      const st = await B.scan(src, { sliceBytes: 1 + Math.floor(rnd() * 50) });
      const m = st.members.find(x => x.key === 'books');
      const elems = m.elems || [];
      const ok1 = elems.length === want.books.length;
      let ok2 = true;
      for (let k = 0; k < elems.length; k++) ok2 = ok2 && JSON.stringify(JSON.parse(Buffer.from(await src.read(elems[k].start, elems[k].end)).toString('utf8'))) === JSON.stringify(want.books[k]);
      shapes++; if (!(ok1 && ok2)) shapeBad++;
    } catch (e) { shapes++; shapeBad++; if (shapeBad < 3) console.log('   ', e.message, t.slice(0, 80)); }
  }
  ok('400 random documents: every element span parses to the right value (' + shapes + ' checked)', shapeBad === 0);

  /* ---------------------------------------------------------------- */
  section('damage is found, with a place, and never read as good');
  const good = text;
  const failsWith = async (t, codes) => { try { await B.read(sourceOf(t), { sliceBytes: 97 }); return false; } catch (e) { return !codes || codes.indexOf(e.code) >= 0; } };
  let allCut = true, cuts = 0;
  for (let cut = 1; cut < good.length; cut += Math.max(1, Math.floor(good.length / 120))) { cuts++; if (!(await failsWith(good.slice(0, cut)))) { allCut = false; console.log('   cut at', cut, 'was accepted'); break; } }
  ok('a file cut off at any of ' + cuts + ' places is refused (it never reads as a shorter backup)', allCut);
  let trunc = null; try { await B.read(sourceOf(good.slice(0, 500)), {}); } catch (e) { trunc = e; }
  ok('and says it is incomplete, with the byte it ended at', trunc && trunc.code === 'truncated' && /incomplete/.test(trunc.message) && trunc.offset === 500);
  ok('trailing text after the end is refused', await failsWith(good + 'x', ['damaged']));
  ok('a missing comma between books is refused', await failsWith(good.replace('},\n    {', '}\n    {'), ['damaged']));
  ok('a trailing comma is refused', await failsWith(good.replace('\n  ]', ',\n  ]'), ['damaged']));
  ok('text that is not a backup is refused as such', await failsWith('hello world', ['not-backup']));
  ok('an empty file is refused as empty', await failsWith('  \n ', ['empty']));
  let dmg = null; try { await B.read(sourceOf(good.replace('"title": "' + left.books[1].title + '"', '"title": ' + left.books[1].title)), {}); } catch (e) { dmg = e; }
  ok('damage inside a book names the book', dmg && /Book \d+ is damaged/.test(dmg.message));

  // Silent corruption: one character changed inside a book's text. JSON still parses; the checksum does not.
  const flipAt = good.indexOf('Distinct') >= 0 ? good.indexOf('Distinct') : good.indexOf('<p>') + 3;
  const flipped = good.slice(0, flipAt) + (good[flipAt] === 'Q' ? 'R' : 'Q') + good.slice(flipAt + 1);
  const rf = await B.read(sourceOf(flipped), { sliceBytes: 500 });
  ok('one changed character in a book is reported against its checksum, naming the book', rf.check.problems.length === 1 && /does not match its checksum/.test(rf.check.problems[0]) && rf.check.verified === left.books.length - 1);
  const ok2 = await B.read(sourceOf(good), {});
  check('an untouched file verifies every book', [ok2.check.hasIntegrity, ok2.check.verified, ok2.check.problems], [true, left.books.length, []]);
  const noVerify = await B.read(sourceOf(flipped), { verify: false });
  ok('verification can be skipped (and then reports nothing)', noVerify.check.problems.length === 0);
  const chk = await B.check(sourceOf(good), {});
  ok('check() verifies without keeping the books', chk.verified === left.books.length && chk.books === left.books.length);

  /* ---------------------------------------------------------------- */
  section('a written file is verified by reading it back, book by book');
  const v1 = await B.verifyWritten(part.blob, left.books, part, {});
  ok('the file just written verifies', v1.ok && v1.check.verified === left.books.length);
  const altered = left.books.map(b => b);
  altered[2] = Object.assign({}, altered[2], { chapters: altered[2].chapters.map((c, i) => i ? c : Object.assign({}, c, { content: c.content + 'x' })) });
  const v2 = await B.verifyWritten(part.blob, altered, part, {});
  ok('a book that differs from the library in one character is caught', !v2.ok && /does not read back the same/.test(v2.problems.join(' ')));
  const v3 = await B.verifyWritten(part.blob, left.books.slice(0, 3), part, {});
  ok('a different number of books is caught', !v3.ok);
  const brokenBlob = new Blob([(await textOf(part.blob)).slice(0, -40)]);
  const v4 = await B.verifyWritten(brokenBlob, left.books, part, {}).then(r => r, e => ({ ok: false, error: e }));
  ok('a short file fails verification', !v4.ok);
  ok('jsonEqual treats NaN as null and ignores undefined, like a file does', B.jsonEqual({ a: NaN, b: undefined, c: [undefined] }, { a: null, c: [null] }) && !B.jsonEqual({ a: 1 }, { a: 2 }) && !B.jsonEqual({ a: 1 }, { a: 1, b: 2 }));
  let progress = [];
  await B.verifyWritten(part.blob, left.books, part, { onProgress: p => progress.push(p.phase) });
  ok('progress is reported while verifying', progress.includes('scanning') && progress.includes('verifying'));
  let stopped = null; try { await B.writePart({ meta: { version: 1, books: [] }, books: left.books, cancelled: () => true }); } catch (e) { stopped = e; }
  ok('a cancelled write stops with a "cancelled" error', stopped && stopped.code === 'cancelled');

  /* ---------------------------------------------------------------- */
  section('parts: grouping, and sets that must be complete');
  const bigBooks = Array.from({ length: 10 }, (_, i) => book('p' + i, 'Part book ' + i, [ch('c', 'c', 'x'.repeat(1000))]));
  const plan = B.planParts(bigBooks, 4000);
  ok('books are grouped in order, none split, none lost: ' + plan.map(p => p.to - p.from).join('+'), plan[0].from === 0 && plan[plan.length - 1].to === 10 && plan.every((p, i) => !i || p.from === plan[i - 1].to) && plan.length >= 3);
  const one1 = B.planParts(bigBooks, 1e9);
  ok('a library that fits is one part', one1.length === 1 && one1[0].to === 10);
  const huge = B.planParts([book('h', 'huge', [ch('c', 'c', 'x'.repeat(50000))]), book('s', 'small', [ch('c', 'c', 'x')])], 1000);
  ok('a book bigger than a part gets a part to itself', huge.length === 2 && huge[0].to === 1);
  check('no books still gives one (empty) part', B.planParts([], 100).length, 1);

  const setId = B.randomId();
  const mk = async (i, n, books) => {
    const w = await B.writePart({ meta: { version: 1, settings: {}, books: [] }, books, set: { id: setId, part: i, parts: n, books: 10, chapters: 10 } });
    return { name: 'part-' + i, check: (await B.read(B.sourceFromBlob(w.blob), {})).check };
  };
  const p1 = await mk(1, 3, bigBooks.slice(0, 4)), p2 = await mk(2, 3, bigBooks.slice(4, 8)), p3 = await mk(3, 3, bigBooks.slice(8));
  const full = B.assembleSet([p3, p1, p2]);
  ok('three parts, chosen in any order, make a complete set, put in part order', full.ok && full.complete && full.order.map(i => [p3, p1, p2][i].name).join() === 'part-1,part-2,part-3');
  const miss = B.assembleSet([p1, p3]);
  ok('a missing part is named', !miss.ok && !miss.complete && /Missing part 2 of 3/.test(miss.problems[0]));
  const dup = B.assembleSet([p1, p1, p2, p3]);
  ok('a part chosen twice is named', !dup.ok && /Part 1 of 3 was chosen twice/.test(dup.problems.join(' ')));
  const other = await B.writePart({ meta: { version: 1, books: [] }, books: bigBooks.slice(0, 1), set: { id: B.randomId(), part: 1, parts: 3, books: 10, chapters: 10 } });
  const foreign = { name: 'other', check: (await B.read(B.sourceFromBlob(other.blob), {})).check };
  ok('a part from another backup is named', !B.assembleSet([p1, p2, foreign]).ok && /different backup/.test(B.assembleSet([p1, p2, foreign]).problems.join(' ')));
  const lone = B.assembleSet([{ name: 'plain.json', check: r1.check }]);
  ok('an ordinary backup (no set) is complete on its own', lone.ok && lone.standalone);
  const mixedSet = B.assembleSet([p1, { name: 'plain.json', check: r1.check }]);
  ok('a plain file mixed into a set is named', !mixedSet.ok && /not part of this backup set/.test(mixedSet.problems.join(' ')));

  /* ---------------------------------------------------------------- */
  section('a book too large to read as one piece is reported, not attempted');
  const big = await B.writePart({ meta: { version: 1, books: [] }, books: [book('big', 'Big', [ch('c', 'c', 'y'.repeat(5000))])] });
  let tooBig = null; try { await B.read(B.sourceFromBlob(big.blob), { maxBookBytes: 1000 }); } catch (e) { tooBig = e; }
  ok('with a limit lower than the book, the error says so', tooBig && tooBig.code === 'book-too-large');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
