/* ============================================================
   Rebel Archives — library comparison

   Pure, read-only analysis of two libraries. Nothing here touches storage,
   the DOM or the open document: it takes two library objects and returns a
   report describing how they relate.

   It is deliberately usable outside the browser so it can be tested directly.

   Two principles shape the whole module:

   - Neither side is ever assumed authoritative. There is no common ancestor
     to diff against, so when two versions of a chapter differ the report says
     so and stops. It never prefers the newer, the longer or the left-hand one.
   - Evidence is reported, not collapsed. Every match carries the signals that
     produced it and a confidence, so a weak title-only match is never
     presented as the same book.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RebelCompare = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------------- text and identity helpers ---------------- */

  /* A chapter's prose, without markup. Note text lives in data-note
     attributes and is dropped with the rest of the markup, which matches how
     the editor treats notes everywhere else. */
  function textOf(html) {
    return String(html || '')
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#0?39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function wordCount(html) {
    var t = textOf(html);
    return t ? t.split(/\s+/).length : 0;
  }

  function normalizeTitle(title) {
    return String(title || '')
      .toLowerCase()
      .replace(/[‘’‛']/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  /* cyrb53: a fast, well-distributed 53-bit hash. Used for display
     fingerprints and for bucketing candidates. Equality is always confirmed
     by comparing the content itself, so a collision can never be mistaken for
     a duplicate. */
  function fingerprint(str) {
    var s = String(str == null ? '' : str);
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  /* ---------------- sources cited in a chapter ----------------
     Reads links already present in the prose. It adds no schema field and
     assumes nothing about where a source came from. Common video URL forms
     are reduced to a single id so the same source written two ways matches. */

  var URL_PATTERN = /https?:\/\/[^\s<>"'\)\]]+/gi;

  function canonicalSource(raw) {
    var url = String(raw).replace(/[.,;:!?)\]]+$/, '');
    var yt = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/))([A-Za-z0-9_-]{6,})/i);
    if (yt) return { kind: 'youtube', id: 'youtube:' + yt[1], url: url };
    var vimeo = url.match(/vimeo\.com\/(\d{6,})/i);
    if (vimeo) return { kind: 'vimeo', id: 'vimeo:' + vimeo[1], url: url };
    return { kind: 'url', id: url.toLowerCase().replace(/\/+$/, ''), url: url };
  }

  function extractSources(html) {
    var text = textOf(html), seen = Object.create(null), out = [], m;
    URL_PATTERN.lastIndex = 0;
    while ((m = URL_PATTERN.exec(text)) !== null) {
      var src = canonicalSource(m[0]);
      if (!seen[src.id]) { seen[src.id] = true; out.push(src); }
    }
    return out;
  }

  /* ---------------- summaries ---------------- */

  function chapterSummary(ch, index) {
    var content = typeof ch.content === 'string' ? ch.content : '';
    var words = wordCount(content);
    return {
      id: ch.id,
      index: index,
      title: typeof ch.title === 'string' ? ch.title : '',
      normalizedTitle: normalizeTitle(ch.title),
      words: words,
      bytes: content.length,
      images: (content.match(/<img\b/gi) || []).length,
      notes: (content.match(/class="note-ref"/gi) || []).length,
      fingerprint: fingerprint(content),
      sources: extractSources(content),
      isEmpty: words === 0 && !/<img\b/i.test(content),
      isUntitled: !String(ch.title || '').trim(),
      content: content
    };
  }

  function bookSummary(book, index) {
    var chapters = (Array.isArray(book.chapters) ? book.chapters : []).map(chapterSummary);
    var words = chapters.reduce(function (n, c) { return n + c.words; }, 0);
    return {
      id: book.id,
      index: index,   // position in its library; lets a merge map a summary back to the book
      title: typeof book.title === 'string' ? book.title : '',
      normalizedTitle: normalizeTitle(book.title),
      author: typeof book.author === 'string' ? book.author : '',
      updatedAt: Number(book.updatedAt) || 0,
      createdAt: Number(book.createdAt) || 0,
      chapters: chapters,
      chapterCount: chapters.length,
      words: words,
      hasCover: typeof book.cover === 'string' && !!book.cover,
      fingerprint: fingerprint(chapters.map(function (c) { return c.fingerprint; }).join('|')),
      isEmpty: words === 0 && chapters.every(function (c) { return c.isEmpty; }),
      isUntitled: !String(book.title || '').trim()
    };
  }

  function libraryBooks(library) {
    if (!library) return [];
    if (Array.isArray(library)) return library;
    if (Array.isArray(library.books)) return library.books;
    if (Array.isArray(library.chapters)) return [library];
    return [];
  }

  /* ---------------- chapter level comparison ----------------
     Chapters are paired by the strongest available signal: id, then identical
     content, then title. Whatever is left over is unique to its side. */

  function compareChapters(leftChapters, rightChapters) {
    var pairs = [], usedRight = Object.create(null);

    function takeRight(predicate) {
      for (var i = 0; i < rightChapters.length; i++) {
        if (usedRight[i]) continue;
        if (predicate(rightChapters[i])) { usedRight[i] = true; return { chapter: rightChapters[i], at: i }; }
      }
      return null;
    }

    leftChapters.forEach(function (lc) {
      var found =
        takeRight(function (rc) { return rc.id === lc.id; }) ||
        takeRight(function (rc) { return rc.content === lc.content; }) ||
        (lc.normalizedTitle ? takeRight(function (rc) { return rc.normalizedTitle === lc.normalizedTitle; }) : null);

      if (!found) { pairs.push({ relation: 'onlyLeft', left: lc, right: null, signals: [] }); return; }

      var rc = found.chapter, signals = [];
      if (rc.id === lc.id) signals.push('sameId');
      if (rc.content === lc.content) signals.push('identicalContent');
      if (lc.normalizedTitle && rc.normalizedTitle === lc.normalizedTitle) signals.push('sameTitle');
      var shared = sharedSources(lc, rc);
      if (shared.length) signals.push('sameSource');

      pairs.push({
        relation: rc.content === lc.content ? 'identical' : 'differs',
        left: lc, right: rc, signals: signals, sharedSources: shared,
        movedBy: rc.index - lc.index
      });
    });

    rightChapters.forEach(function (rc, i) {
      if (!usedRight[i]) pairs.push({ relation: 'onlyRight', left: null, right: rc, signals: [] });
    });

    return pairs;
  }

  function sharedSources(a, b) {
    var ids = Object.create(null);
    b.sources.forEach(function (s) { ids[s.id] = s; });
    return a.sources.filter(function (s) { return ids[s.id]; }).map(function (s) { return s.id; });
  }

  /* ---------------- book level matching ----------------
     Every candidate is scored by the evidence behind it, and the strongest
     wins. A title-only match scores low on purpose: it is surfaced as a weak
     candidate for a person to judge, never treated as the same book. */

  function scorePair(lb, rb) {
    var signals = [], score = 0;

    if (lb.id === rb.id) { score += 100; signals.push('sameId'); }

    var rightIds = Object.create(null), rightContent = Object.create(null);
    rb.chapters.forEach(function (c) {
      rightIds[c.id] = true;
      rightContent[c.fingerprint] = (rightContent[c.fingerprint] || []).concat([c]);
    });

    var idHits = 0, contentHits = 0;
    lb.chapters.forEach(function (c) {
      if (rightIds[c.id]) idHits++;
      var bucket = rightContent[c.fingerprint];
      if (bucket && bucket.some(function (r) { return r.content === c.content; })) contentHits++;
    });

    var denom = Math.max(1, Math.min(lb.chapterCount, rb.chapterCount));
    if (idHits) { score += 50 + Math.round(20 * idHits / denom); signals.push('sharedChapterIds'); }
    if (contentHits) { score += 40 + Math.round(20 * contentHits / denom); signals.push('sharedChapterContent'); }
    if (lb.normalizedTitle && lb.normalizedTitle === rb.normalizedTitle) { score += 30; signals.push('sameTitle'); }

    return { score: score, signals: signals, idHits: idHits, contentHits: contentHits };
  }

  function confidenceOf(signals) {
    if (signals.indexOf('sameId') !== -1) return 'high';
    if (signals.indexOf('sharedChapterIds') !== -1 || signals.indexOf('sharedChapterContent') !== -1) return 'medium';
    return 'weak';   // title alone
  }

  /* ---------------- the report ---------------- */

  function compareLibraries(leftLibrary, rightLibrary, options) {
    options = options || {};
    var left = libraryBooks(leftLibrary).map(bookSummary);
    var right = libraryBooks(rightLibrary).map(bookSummary);

    var candidates = [];
    left.forEach(function (lb, li) {
      right.forEach(function (rb, ri) {
        var s = scorePair(lb, rb);
        if (s.score > 0) candidates.push({ li: li, ri: ri, score: s.score, signals: s.signals, detail: s });
      });
    });
    candidates.sort(function (a, b) { return b.score - a.score; });

    var takenLeft = Object.create(null), takenRight = Object.create(null), matches = [];
    candidates.forEach(function (c) {
      if (takenLeft[c.li] || takenRight[c.ri]) return;
      takenLeft[c.li] = takenRight[c.ri] = true;
      matches.push(c);
    });

    var pairs = matches.map(function (c) {
      var lb = left[c.li], rb = right[c.ri];
      var chapterPairs = compareChapters(lb.chapters, rb.chapters);
      var counts = { identical: 0, differs: 0, onlyLeft: 0, onlyRight: 0, moved: 0 };
      chapterPairs.forEach(function (p) {
        counts[p.relation]++;
        if (p.relation !== 'onlyLeft' && p.relation !== 'onlyRight' && p.movedBy) counts.moved++;
      });

      var relation;
      if (counts.differs === 0 && counts.onlyLeft === 0 && counts.onlyRight === 0 && counts.moved === 0 &&
          lb.normalizedTitle === rb.normalizedTitle) {
        relation = 'identical';
      } else if (counts.differs === 0 && counts.onlyLeft === 0 && counts.onlyRight > 0) {
        relation = 'rightHasMore';
      } else if (counts.differs === 0 && counts.onlyRight === 0 && counts.onlyLeft > 0) {
        relation = 'leftHasMore';
      } else {
        // Both sides carry work the other does not. There is no common
        // ancestor, so neither version is treated as the newer one.
        relation = 'divergent';
      }

      return {
        relation: relation,
        confidence: confidenceOf(c.signals),
        signals: c.signals,
        matchedOn: {
          sameBookId: lb.id === rb.id,
          sharedChapterIds: c.detail.idHits,
          identicalChapters: c.detail.contentHits,
          sameTitle: lb.normalizedTitle === rb.normalizedTitle && !!lb.normalizedTitle
        },
        left: lb, right: rb,
        chapters: chapterPairs,
        counts: counts
      };
    });

    var leftOnly = left.filter(function (_, i) { return !takenLeft[i]; });
    var rightOnly = right.filter(function (_, i) { return !takenRight[i]; });

    return {
      generatedAt: Date.now(),
      leftName: options.leftName || 'This library',
      rightName: options.rightName || 'Imported file',
      totals: {
        left: { books: left.length, chapters: countChapters(left), words: countWords(left) },
        right: { books: right.length, chapters: countChapters(right), words: countWords(right) }
      },
      pairs: pairs,
      leftOnly: leftOnly,
      rightOnly: rightOnly,
      sharedSources: crossSources(left, right),
      issues: collectIssues(left, right),
      summary: summarize(pairs, leftOnly, rightOnly)
    };
  }

  function countChapters(books) {
    return books.reduce(function (n, b) { return n + b.chapterCount; }, 0);
  }
  function countWords(books) {
    return books.reduce(function (n, b) { return n + b.words; }, 0);
  }

  /* Chapters on opposite sides citing the same source, wherever they live.
     Useful for spotting the same research filed under two different books. */
  function crossSources(left, right) {
    var index = Object.create(null);
    function add(side, book, chapter) {
      chapter.sources.forEach(function (s) {
        var entry = index[s.id] || (index[s.id] = { source: s.id, kind: s.kind, url: s.url, left: [], right: [] });
        entry[side].push({ book: book.title, bookId: book.id, chapter: chapter.title, chapterId: chapter.id });
      });
    }
    left.forEach(function (b) { b.chapters.forEach(function (c) { add('left', b, c); }); });
    right.forEach(function (b) { b.chapters.forEach(function (c) { add('right', b, c); }); });

    return Object.keys(index)
      .map(function (k) { return index[k]; })
      .filter(function (e) { return e.left.length && e.right.length; });
  }

  function collectIssues(left, right) {
    var issues = {
      emptyBooks: [], untitledBooks: [], emptyChapters: [], untitledChapters: [],
      duplicateIdsWithinLeft: [], duplicateIdsWithinRight: [], idCollisions: []
    };

    function scan(side, books) {
      var seenBooks = Object.create(null), seenChapters = Object.create(null);
      books.forEach(function (b) {
        if (b.isEmpty) issues.emptyBooks.push({ side: side, id: b.id, title: b.title });
        if (b.isUntitled) issues.untitledBooks.push({ side: side, id: b.id, chapters: b.chapterCount });
        if (seenBooks[b.id]) {
          issues[side === 'left' ? 'duplicateIdsWithinLeft' : 'duplicateIdsWithinRight'].push({ kind: 'book', id: b.id });
        }
        seenBooks[b.id] = true;
        b.chapters.forEach(function (c) {
          if (c.isEmpty) issues.emptyChapters.push({ side: side, book: b.title, id: c.id, title: c.title });
          if (c.isUntitled) issues.untitledChapters.push({ side: side, book: b.title, id: c.id });
          if (seenChapters[c.id]) {
            issues[side === 'left' ? 'duplicateIdsWithinLeft' : 'duplicateIdsWithinRight'].push({ kind: 'chapter', id: c.id });
          }
          seenChapters[c.id] = true;
        });
      });
      return { books: seenBooks, chapters: seenChapters };
    }

    var l = scan('left', left), r = scan('right', right);

    /* The same id used for genuinely different things on each side: this is
       what a merge would have to remap rather than silently overwrite. */
    Object.keys(l.books).forEach(function (id) {
      if (!r.books[id]) return;
      var lb = findById(left, id), rb = findById(right, id);
      if (lb && rb && lb.normalizedTitle !== rb.normalizedTitle && lb.fingerprint !== rb.fingerprint) {
        issues.idCollisions.push({ kind: 'book', id: id, leftTitle: lb.title, rightTitle: rb.title });
      }
    });

    return issues;
  }

  function findById(books, id) {
    for (var i = 0; i < books.length; i++) if (books[i].id === id) return books[i];
    return null;
  }

  function summarize(pairs, leftOnly, rightOnly) {
    var s = {
      matchedBooks: pairs.length,
      identicalBooks: 0, divergentBooks: 0, leftHasMore: 0, rightHasMore: 0,
      weakMatches: 0,
      booksOnlyLeft: leftOnly.length, booksOnlyRight: rightOnly.length,
      chaptersIdentical: 0, chaptersDiffering: 0, chaptersOnlyLeft: 0, chaptersOnlyRight: 0
    };
    pairs.forEach(function (p) {
      if (p.relation === 'identical') s.identicalBooks++;
      else if (p.relation === 'divergent') s.divergentBooks++;
      else if (p.relation === 'leftHasMore') s.leftHasMore++;
      else if (p.relation === 'rightHasMore') s.rightHasMore++;
      if (p.confidence === 'weak') s.weakMatches++;
      s.chaptersIdentical += p.counts.identical;
      s.chaptersDiffering += p.counts.differs;
      s.chaptersOnlyLeft += p.counts.onlyLeft;
      s.chaptersOnlyRight += p.counts.onlyRight;
    });
    leftOnly.forEach(function (b) { s.chaptersOnlyLeft += b.chapterCount; });
    rightOnly.forEach(function (b) { s.chaptersOnlyRight += b.chapterCount; });
    return s;
  }

  return {
    compareLibraries: compareLibraries,
    bookSummary: bookSummary,
    chapterSummary: chapterSummary,
    compareChapters: compareChapters,
    extractSources: extractSources,
    normalizeTitle: normalizeTitle,
    fingerprint: fingerprint,
    textOf: textOf,
    wordCount: wordCount
  };
}));
