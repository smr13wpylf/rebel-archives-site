/* ============================================================
   Rebel Archives — library merge planning

   Pure: no storage, no DOM, no mutation of its inputs. Given the library you
   are merging into (left, the destination) and a library from a file (right),
   it works out what a merge would do and returns the resulting books for the
   caller to write. Usable in Node so it can be tested directly.

   Rules this module enforces (see DECISIONS.md D-007, D-010, D-011):

   - The merge unit is the chapter. A chapter that differs is never resolved
     by "newer" or "longer": the person keeps this one, the file's, or both,
     and the default is both, so nothing is lost without being asked for.
   - A title-only match is never merged on its own. It needs an explicit
     decision before the plan is ready.
   - Exact duplicates are never added. A file chapter whose text is already in
     the destination book, under any title or position, is skipped. That is
     also what makes a repeated merge a no-op.
   - Only the book's chapter list and updatedAt can change in a book that is
     merged into. Everything else about it stays as it is on the destination.

   Two phases keep it fast on a library of 100+ MB: analyze() does the heavy
   hashing and matching once; plan() is cheap and runs again on every
   decision the person changes.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./compare.js'));
  else root.RebelMerge = factory(root.RebelCompare);
}(typeof self !== 'undefined' ? self : this, function (Compare) {
  'use strict';

  function booksOf(library) {
    if (Array.isArray(library)) return library;
    return library && Array.isArray(library.books) ? library.books : [];
  }

  function keyOf(c) { return c.content.length + ':' + c.fingerprint; }

  /* ---------------- analysis (heavy, once) ---------------- */

  function analyze(leftLibrary, rightLibrary, options) {
    var report = Compare.compareLibraries(leftLibrary, rightLibrary, options);
    var leftSum = [], rightSum = [], pairOfRight = Object.create(null);
    report.pairs.forEach(function (p) {
      leftSum[p.left.index] = p.left;
      rightSum[p.right.index] = p.right;
      pairOfRight[p.right.index] = p;
    });
    report.leftOnly.forEach(function (b) { leftSum[b.index] = b; });
    report.rightOnly.forEach(function (b) { rightSum[b.index] = b; });

    // Every destination chapter by content key. Equality is always confirmed
    // against the text itself, so a hash collision cannot pass for a duplicate.
    var index = Object.create(null);
    leftSum.forEach(function (b, li) {
      b.chapters.forEach(function (c, ci) {
        var k = keyOf(c);
        (index[k] = index[k] || []).push({ li: li, ci: ci, c: c });
      });
    });

    return {
      report: report,
      leftBooks: booksOf(leftLibrary).slice(), rightBooks: booksOf(rightLibrary).slice(),   // copies of the lists, so later changes to a library cannot shift indexes
      leftSum: leftSum, rightSum: rightSum,
      pairOfRight: pairOfRight, index: index,
      chapterPairCache: Object.create(null)
    };
  }

  function exactIn(a, c, li) {
    var list = a.index[keyOf(c)] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].c.content === c.content && (li === undefined || list[i].li === li)) return list[i];
    }
    return null;
  }

  function exactElsewhere(a, c, li) {
    var list = a.index[keyOf(c)] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].li !== li && list[i].c.content === c.content) return list[i];
    }
    return null;
  }

  /* The destination book that already holds every chapter of this file book,
     or null. A book with nothing in it never counts: an empty book from a file
     is not a duplicate of whichever book happens to contain an empty chapter. */
  function containingBook(a, rb) {
    if (rb.isEmpty || !rb.chapters.length) return null;
    var first = a.index[keyOf(rb.chapters[0])] || [], tried = Object.create(null);
    for (var i = 0; i < first.length; i++) {
      var li = first[i].li;
      if (tried[li]) continue;
      tried[li] = true;
      var all = rb.chapters.every(function (c) { return !!exactIn(a, c, li); });
      if (all) return li;
    }
    return null;
  }

  /* Why a match is not enough to merge automatically, or null if it is.
     Only strong evidence merges by default: the same book id, shared chapter
     ids (ids are random, so sharing one means shared lineage), or identical
     chapter text under the same title. A title alone, text alone, or an id
     shared by otherwise unrelated books could each be a coincidence: a book
     that reuses one chapter is not the same book. */
  function doubtOf(pair) {
    var m = pair.matchedOn;
    if (pair.confidence === 'weak') return 'titleOnly';
    if (m.sameBookId && !m.sharedChapterIds && !m.identicalChapters && !m.sameTitle) return 'idCollision';
    if (!m.sameBookId && !m.sharedChapterIds && !m.sameTitle) return 'contentOnly';
    return null;
  }

  function chapterPairs(a, ri, li, pair) {
    if (pair && pair.left.index === li) return pair.chapters;
    var key = ri + ':' + li;
    return a.chapterPairCache[key] ||
      (a.chapterPairCache[key] = Compare.compareChapters(a.leftSum[li].chapters, a.rightSum[ri].chapters));
  }

  /* ---------------- planning (cheap, repeatable) ----------------

     decisions = {
       books:    { <rightIndex>: { action: 'merge' | 'add' | 'skip', target: <leftIndex> } },
       chapters: { '<rightIndex>:<rightChapterIndex>': 'include' | 'skip' | 'both' | 'this' | 'file' }
     }
     Anything not decided gets the safe default described above. */

  function plan(a, decisions, options) {
    decisions = decisions || {};
    var bookDecisions = decisions.books || {}, chapterDecisions = decisions.chapters || {};
    options = options || {};
    var now = options.now || Date.now();
    var counter = 0;
    var makeId = options.makeId || function () { return 'm' + now.toString(36) + (counter++).toString(36); };
    var finalize = options.finalizeBook || function (b) { return b; };
    var label = String(options.label || 'the file').slice(0, 40);

    var entries = [], needsDecision = [], problems = [], remaps = [];
    var targetTaken = Object.create(null);
    var replacements = Object.create(null);        // left index -> merged book
    var added = [];                                 // new books, in file order
    var usedBookIds = Object.create(null);
    a.leftBooks.forEach(function (b) { usedBookIds[b.id] = true; });

    var totals = { booksMerged: 0, booksAdded: 0, booksSkipped: 0, booksIdentical: 0,
      chaptersAdded: 0, alternatesKept: 0, chaptersReplaced: 0, duplicatesSkipped: 0, chaptersIdentical: 0 };

    a.rightSum.forEach(function (rb, ri) {
      var pair = a.pairOfRight[ri] || null;
      var entry = {
        ri: ri, title: rb.title, chapterCount: rb.chapterCount, words: rb.words,
        relation: pair ? pair.relation : 'unmatched',
        confidence: pair ? pair.confidence : null,
        matchedLi: pair ? pair.left.index : null,
        action: 'skip', requested: null, target: null, reason: null,
        rows: [], order: [], counts: { added: 0, alternates: 0, replaced: 0, duplicates: 0, identical: 0 }
      };

      // 1. what was asked for, or the safe default
      var d = bookDecisions[ri], action, target = null;
      if (d && (d.action === 'merge' || d.action === 'add' || d.action === 'skip')) {
        action = d.action; target = d.action === 'merge' ? d.target : null;
      } else if (pair && doubtOf(pair)) {
        action = null;          // see doubtOf(): weak evidence is never merged on its own
      } else if (pair) {
        action = 'merge'; target = pair.left.index;
      } else {
        action = 'add';
      }
      entry.requested = action;
      if (action === null) {
        needsDecision.push(ri);
        entry.reason = doubtOf(pair);
        entries.push(entry);
        return;
      }

      // 2. never add what is already there
      if (action === 'add') {
        var holder = containingBook(a, rb);
        if (holder !== null) {
          action = 'skip';
          entry.reason = 'alreadyHere';
          entry.target = holder;
        }
      }
      entry.action = action;

      if (action === 'skip') {
        totals.booksSkipped++;
        entries.push(entry);
        return;
      }

      // 3a. add as a separate book
      if (action === 'add') {
        var copy = Object.assign({}, a.rightBooks[ri]);
        if (!copy.id || usedBookIds[copy.id]) {
          var fresh = makeId();
          remaps.push({ kind: 'book', title: rb.title, from: copy.id, to: fresh });
          copy.id = fresh;
        }
        usedBookIds[copy.id] = true;
        added.push(copy);
        totals.booksAdded++;
        entry.counts.added = rb.chapterCount;
        entries.push(entry);
        return;
      }

      // 3b. merge into a destination book
      if (typeof target !== 'number' || !a.leftSum[target]) {
        problems.push('"' + rb.title + '": the book it should be combined with no longer exists.');
        entry.action = 'skip';
        entries.push(entry);
        return;
      }
      if (targetTaken[target] !== undefined) {
        problems.push('"' + rb.title + '" and "' + a.rightSum[targetTaken[target]].title +
          '" are both set to combine into "' + a.leftSum[target].title + '". Combine one, and add the other as a separate book.');
        entry.action = 'skip';
        entries.push(entry);
        return;
      }
      targetTaken[target] = ri;
      entry.target = target;

      var merged = mergeInto(a, ri, target, pair, chapterDecisions, entry, {
        makeId: makeId, label: label, now: now, finalize: finalize, remaps: remaps
      });
      if (merged) { replacements[target] = merged; totals.booksMerged++; }
      else if (!entry.counts.added && !entry.counts.alternates && !entry.counts.replaced) totals.booksIdentical++;
      totals.chaptersAdded += entry.counts.added;
      totals.alternatesKept += entry.counts.alternates;
      totals.chaptersReplaced += entry.counts.replaced;
      totals.duplicatesSkipped += entry.counts.duplicates;
      totals.chaptersIdentical += entry.counts.identical;
      entries.push(entry);
    });

    var resultBooks = a.leftBooks.map(function (b, li) { return replacements[li] || b; }).concat(added);
    var changed = totals.booksMerged + totals.booksAdded;

    return {
      entries: entries, totals: totals,
      needsDecision: needsDecision, problems: problems, remaps: remaps,
      ready: !needsDecision.length && !problems.length,
      noop: changed === 0,
      result: { books: resultBooks }
    };
  }

  function mergeInto(a, ri, li, pair, chapterDecisions, entry, env) {
    var rb = a.rightSum[ri], lb = a.leftSum[li];
    var leftRaw = a.leftBooks[li], rightRaw = a.rightBooks[ri];
    var pairs = chapterPairs(a, ri, li, pair);

    // Rows in the file's own order, one per file chapter.
    var rows = [];
    pairs.forEach(function (p) {
      if (p.relation === 'onlyLeft') return;
      var row = { right: p.right, left: p.left || null, state: null, choice: null, dupOf: null, elsewhere: null };
      var dup = null;
      if (p.relation === 'identical') {
        row.state = 'identical';
      } else {
        dup = p.right.isEmpty ? null : exactIn(a, p.right, li);
        if (dup) { row.state = 'duplicate'; row.dupOf = dup; }
        else if (p.relation === 'differs') row.state = 'differs';
        else {
          row.state = 'onlyFile';
          var other = p.right.isEmpty ? null : exactElsewhere(a, p.right, li);
          if (other) row.elsewhere = { book: a.leftSum[other.li].title, chapter: other.c.title };
        }
      }
      var want = chapterDecisions[ri + ':' + p.right.index];
      if (row.state === 'onlyFile') row.choice = want === 'skip' ? 'skip' : 'include';
      else if (row.state === 'differs') row.choice = (want === 'this' || want === 'file') ? want : 'both';
      rows.push(row);
    });
    rows.sort(function (x, y) { return x.right.index - y.right.index; });
    entry.rows = rows;

    // Where each insertion goes: after the destination chapter that precedes
    // it in the file. Anything before the first anchor goes ahead of that
    // anchor; with no anchor at all (complementary books) it goes on the end.
    var before = Object.create(null), after = Object.create(null), replaced = Object.create(null), replacedWords = Object.create(null);
    var leading = [], lastAnchor = -1;
    var usedChapterIds = Object.create(null);
    leftRaw.chapters.forEach(function (c) { usedChapterIds[c.id] = true; });

    function push(map, k, item) { (map[k] = map[k] || []).push(item); }

    rows.forEach(function (row) {
      var anchor = row.state === 'duplicate' ? row.dupOf.ci : (row.left ? row.left.index : null);
      var rawCh = rightRaw.chapters[row.right.index];

      if (anchor !== null) {
        if (leading.length) { before[anchor] = (before[anchor] || []).concat(leading); leading = []; }
        lastAnchor = anchor;
      }
      if (row.state === 'identical') entry.counts.identical++;
      else if (row.state === 'duplicate') entry.counts.duplicates++;
      else if (row.state === 'differs') {
        if (row.choice === 'both') {
          var baseTitle = rawCh.title || (row.left && row.left.title) || 'Untitled chapter';
          var alt = { id: env.makeId(), title: baseTitle + ' (version from ' + env.label + ')', content: rawCh.content };
          usedChapterIds[alt.id] = true;
          push(after, anchor, { tag: 'alternate', chapter: alt, row: row });
          entry.counts.alternates++;
        } else if (row.choice === 'file') {
          replaced[anchor] = { id: leftRaw.chapters[anchor].id, title: rawCh.title, content: rawCh.content };
          replacedWords[anchor] = row.right.words;
          entry.counts.replaced++;
        }
      } else if (row.state === 'onlyFile' && row.choice === 'include') {
        var ins = { id: rawCh.id, title: rawCh.title, content: rawCh.content };
        if (!ins.id || usedChapterIds[ins.id]) {
          var fresh = env.makeId();
          env.remaps.push({ kind: 'chapter', book: lb.title, title: rawCh.title, from: ins.id, to: fresh });
          ins.id = fresh;
        }
        usedChapterIds[ins.id] = true;
        var item = { tag: 'new', chapter: ins, row: row };
        if (lastAnchor >= 0) push(after, lastAnchor, item); else leading.push(item);
        entry.counts.added++;
      }
    });

    // Assemble the merged order, and the same list for the preview.
    var chapters = [], order = [];
    function emit(item) { chapters.push(item.chapter); order.push({ tag: item.tag, title: item.chapter.title, words: item.row.right.words }); }
    leftRaw.chapters.forEach(function (c, k) {
      (before[k] || []).forEach(emit);
      if (replaced[k]) { chapters.push(replaced[k]); order.push({ tag: 'replaced', title: replaced[k].title, words: replacedWords[k] }); }
      else { chapters.push(c); order.push({ tag: 'this', title: c.title, words: lb.chapters[k].words }); }
      (after[k] || []).forEach(emit);
    });
    leading.forEach(emit);
    entry.order = order;

    if (!entry.counts.added && !entry.counts.alternates && !entry.counts.replaced) return null;
    var book = Object.assign({}, leftRaw, { chapters: chapters, updatedAt: env.now });
    return env.finalize(book);
  }

  /* ---------------- restore: validate before anything is touched ----------

     Strict on shape, because a restore replaces everything: a structurally
     wrong file is rejected, never repaired. Colliding ids are not a rejection;
     uniqueIds() remaps them and reports it. */

  function validateBackup(raw) {
    var errors = [];
    function bad(msg) { if (errors.length < 20) errors.push(msg); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.books)) {
      return { ok: false, errors: ['This is not a Writing Studio backup: expected an object with a "books" list.'], books: 0, chapters: 0 };
    }
    if (!raw.books.length) bad('The backup contains no books, so restoring it would only empty this library.');

    var chapterTotal = 0;
    raw.books.forEach(function (b, i) {
      var where = 'Book ' + (i + 1);
      if (!b || typeof b !== 'object' || Array.isArray(b)) { bad(where + ' is not a book.'); return; }
      ['id', 'title', 'author'].forEach(function (f) {
        if (b[f] !== undefined && typeof b[f] !== 'string') bad(where + ': "' + f + '" is not text.');
      });
      if (!Array.isArray(b.chapters)) { bad(where + ' has no chapter list.'); return; }
      b.chapters.forEach(function (c, j) {
        chapterTotal++;
        var at = where + ', chapter ' + (j + 1);
        if (!c || typeof c !== 'object' || Array.isArray(c)) { bad(at + ' is not a chapter.'); return; }
        if (c.content !== undefined && typeof c.content !== 'string') bad(at + ': content is not text.');
        if (c.title !== undefined && typeof c.title !== 'string') bad(at + ': title is not text.');
        if (c.id !== undefined && typeof c.id !== 'string') bad(at + ': id is not text.');
      });
    });
    return { ok: errors.length === 0, errors: errors, books: raw.books.length, chapters: chapterTotal };
  }

  /* Give every book a unique id, and every chapter an id unique within its
     book, remapping only the ones that collide. Copy on write. */
  function uniqueIds(books, makeId) {
    var seen = Object.create(null), remaps = [];
    var out = books.map(function (b) {
      var book = b;
      if (!b.id || seen[b.id]) {
        var fresh = makeId();
        remaps.push({ kind: 'book', title: b.title, from: b.id, to: fresh });
        book = Object.assign({}, b, { id: fresh });
      }
      seen[book.id] = true;

      var chSeen = Object.create(null), changed = false;
      var chapters = book.chapters.map(function (c) {
        if (c.id && !chSeen[c.id]) { chSeen[c.id] = true; return c; }
        var id = makeId();
        remaps.push({ kind: 'chapter', book: book.title, title: c.title, from: c.id, to: id });
        chSeen[id] = true;
        changed = true;
        return Object.assign({}, c, { id: id });
      });
      return changed ? Object.assign({}, book, { chapters: chapters }) : book;
    });
    return { books: out, remaps: remaps };
  }

  return {
    analyze: analyze,
    plan: plan,
    planMerge: function (l, r, decisions, options) { return plan(analyze(l, r, options), decisions, options); },
    validateBackup: validateBackup,
    uniqueIds: uniqueIds
  };
}));
