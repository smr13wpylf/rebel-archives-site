/* ============================================================
   Rebel Archives — library record layout (pure)

   Turns the library object the whole app works with into separate records
   (one meta record, one per book, one per chapter) and back, and works out
   which records changed between two saves. No storage, no DOM: runs in Node,
   so the guarantees below are tested directly.

   Guarantees (tests/store.test.js):

   - join(split(library)) is the same library: every field, unknown fields
     included, in the same key order, with the same chapter and book order, so a
     JSON backup taken from it is byte-identical to one taken from the original.
   - Nothing is ever overwritten or dropped silently. Ids that would make two
     records share a key (missing, not text, duplicated) make split() throw
     instead.
   - diff() reports exactly what changed since the last save, and a changed
     value is copied at that moment, so a save in progress is a consistent
     picture even while the person keeps typing.

   Layout. Each record is the original object, verbatim, with only its list of
   children replaced, in the same key position, by the children's ids:

     meta      { version, settings, books:[bookId,…], …whatever else }
     book      { id, title, …, chapters:[chapterId,…], …whatever else }
     chapter   { id, title, content, …whatever else }       key [bookId, id]

   Chapter ids need only be unique within their book (D-015), hence the
   compound key.

   Chapters whose text has NOT been loaded (D-026, lazy loading; D-025 P1 lays the
   protection first). A chapter can be represented by unloadedChapter(record): the
   record's other fields, and a `content` that THROWS when read. The text is never
   read as '' and never rewritten as ''. diff() keeps the stored record of such a
   chapter exactly as it is, and refuses (throws) if anything else about it changed,
   because the record could only be written by inventing its text. Assigning a string
   to `content` is what loads it; from then on it is an ordinary chapter.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RebelStore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function StoreError(message, code, details) {
    var e = new Error(message);
    e.name = 'StoreError';
    e.code = code;
    e.details = details || [];
    return e;
  }

  function isObject(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function isId(x) { return typeof x === 'string' && x !== ''; }

  /* Problems that would make two records collide or vanish. Empty means the
     library can be split without losing anything. */
  function checkSplittable(library) {
    var problems = [];
    if (!isObject(library)) return ['The library is not an object.'];
    if (!Array.isArray(library.books)) return ['The library has no list of books.'];
    var seenBooks = Object.create(null);
    library.books.forEach(function (b, i) {
      var where = 'Book ' + (i + 1);
      if (!isObject(b)) { problems.push(where + ' is not a book.'); return; }
      if (!isId(b.id)) problems.push(where + ' has no usable id.');
      else if (seenBooks[b.id]) problems.push(where + ' reuses the id of another book (' + b.id + ').');
      else seenBooks[b.id] = true;
      if (!Array.isArray(b.chapters)) { problems.push(where + ' has no list of chapters.'); return; }
      var seen = Object.create(null);
      b.chapters.forEach(function (c, j) {
        var at = where + ', chapter ' + (j + 1);
        if (!isObject(c)) problems.push(at + ' is not a chapter.');
        else if (!isId(c.id)) problems.push(at + ' has no usable id.');
        else if (seen[c.id]) problems.push(at + ' reuses an id within its book (' + c.id + ').');
        else seen[c.id] = true;
      });
    });
    return problems.slice(0, 20);
  }

  function assertSplittable(library) {
    var problems = checkSplittable(library);
    if (problems.length) {
      throw StoreError('This library cannot be stored as separate records: ' + problems[0], 'unsplittable', problems);
    }
  }

  // Assigning to a key literally named __proto__ would change the prototype and drop the field.
  function setOwn(obj, key, value) {
    Object.defineProperty(obj, key, { value: value, writable: true, enumerable: true, configurable: true });
  }

  /* A copy of an object with one key's value swapped, key order unchanged. */
  function withKey(obj, key, value) {
    var out = {};
    Object.keys(obj).forEach(function (k) { setOwn(out, k, k === key ? value : obj[k]); });
    return out;
  }

  /* ---------------- chapters whose text is not loaded ---------------- */

  var unloadedMarks = new WeakSet();

  function isUnloaded(chapter) { return chapter !== null && typeof chapter === 'object' && unloadedMarks.has(chapter); }

  /* `record` is a stored chapter record, or just its fields without the text. Every field keeps its position; `content`
     is an accessor, so anything that walks the chapter (JSON.stringify, structuredClone, a naive copy, a word count)
     fails loudly instead of seeing an empty chapter. */
  function unloadedChapter(record) {
    if (!isObject(record) || !isId(record.id)) throw StoreError('An unloaded chapter needs the stored record\'s fields, including its id.', 'unloaded-bad');
    var stub = {}, placed = false;
    function placeContent() {
      placed = true;
      Object.defineProperty(stub, 'content', {
        enumerable: true, configurable: true,
        get: function () {
          var e = new Error('The text of chapter ' + record.id + ' has not been loaded. It was not read as empty and was not changed.');
          e.name = 'UnloadedContentError';
          throw e;
        },
        set: function (v) {
          if (typeof v !== 'string') throw StoreError('A chapter\'s text must be a string.', 'unloaded-bad');
          Object.defineProperty(stub, 'content', { value: v, writable: true, enumerable: true, configurable: true });
          unloadedMarks['delete'](stub);
        }
      });
    }
    Object.keys(record).forEach(function (k) {
      if (k === 'content') placeContent();
      else setOwn(stub, k, record[k]);
    });
    if (!placed) placeContent();
    unloadedMarks.add(stub);
    return stub;
  }

  function metaOf(library) {
    return withKey(library, 'books', library.books.map(function (b) { return b.id; }));
  }

  function bookRecordOf(book) {
    return withKey(book, 'chapters', book.chapters.map(function (c) { return c.id; }));
  }

  function split(library) {
    assertSplittable(library);
    var books = [], chapters = [];
    library.books.forEach(function (b) {
      books.push({ key: b.id, value: bookRecordOf(b) });
      b.chapters.forEach(function (c) {
        if (isUnloaded(c)) throw StoreError('A chapter whose text has not been loaded cannot be written as a new record (' + b.id + '/' + c.id + ').', 'unloaded-new');
        chapters.push({ key: [b.id, c.id], value: c });
      });
    });
    return { meta: metaOf(library), books: books, chapters: chapters };
  }

  /* records = { meta, books:[{key,value}], chapters:[{key:[bookId,id],value}] }.
     Throws if a record the layout refers to is missing. Records nothing refers
     to are ignored here and reported by orphansOf(). */
  function join(records) {
    if (!records || !isObject(records.meta) || !Array.isArray(records.meta.books)) {
      throw StoreError('The stored library has no meta record.', 'corrupt');
    }
    var bookById = Object.create(null), chaptersOf = Object.create(null);
    (records.books || []).forEach(function (r) { bookById[r.key] = r.value; });
    (records.chapters || []).forEach(function (r) {
      (chaptersOf[r.key[0]] = chaptersOf[r.key[0]] || Object.create(null))[r.key[1]] = r.value;
    });

    var books = records.meta.books.map(function (bookId) {
      var rec = bookById[bookId];
      if (!rec) throw StoreError('The stored library is missing the book ' + bookId + '.', 'corrupt');
      var chapters = rec.chapters.map(function (chapterId) {
        var ch = (chaptersOf[bookId] || {})[chapterId];
        if (!ch) throw StoreError('The stored library is missing a chapter of the book ' + bookId + '.', 'corrupt');
        return ch;
      });
      return withKey(rec, 'chapters', chapters);
    });
    return withKey(records.meta, 'books', books);
  }

  function orphansOf(records) {
    var bookIds = Object.create(null), chapterIds = Object.create(null), orphans = [];
    (records.meta.books || []).forEach(function (id) { bookIds[id] = true; });
    (records.books || []).forEach(function (r) {
      if (!bookIds[r.key]) { orphans.push(['books', r.key]); return; }
      var ids = chapterIds[r.key] = Object.create(null);
      (r.value.chapters || []).forEach(function (cid) { ids[cid] = true; });
    });
    (records.chapters || []).forEach(function (r) {
      if (!chapterIds[r.key[0]] || !chapterIds[r.key[0]][r.key[1]]) orphans.push(['chapters', r.key]);
    });
    return orphans;
  }

  /* ---------------- change detection ----------------
     A snapshot remembers what a record looked like when it was saved: text and
     numbers by value (a huge chapter is compared by reference when it has not
     been touched, which is O(1)), nested objects as JSON. Comparing against it
     cannot miss an in-place edit, whichever part of the app made it. */

  function snapOf(rec) {
    var keys = Object.keys(rec), vals = [];
    for (var i = 0; i < keys.length; i++) {
      var v = rec[keys[i]];
      vals.push(v !== null && typeof v === 'object' ? { json: JSON.stringify(v) } : { p: v });
    }
    return { keys: keys, vals: vals };
  }

  function sameAsSnap(snap, rec) {
    var keys = Object.keys(rec);
    if (!snap || keys.length !== snap.keys.length) return false;
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] !== snap.keys[i]) return false;
      var v = rec[keys[i]], s = snap.vals[i];
      if (v !== null && typeof v === 'object') {
        if (s.json === undefined || JSON.stringify(v) !== s.json) return false;
      } else if (s.json !== undefined || s.p !== v) {
        return false;
      }
    }
    return true;
  }

  /* Like sameAsSnap, for a chapter whose text is not loaded: every field except `content` (which must not be read). */
  function sameAsSnapExceptContent(snap, rec) {
    var keys = Object.keys(rec);
    if (!snap || keys.length !== snap.keys.length) return false;
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] !== snap.keys[i]) return false;
      if (keys[i] === 'content') continue;
      var v = rec[keys[i]], s = snap.vals[i];
      if (v !== null && typeof v === 'object') {
        if (s.json === undefined || JSON.stringify(v) !== s.json) return false;
      } else if (s.json !== undefined || s.p !== v) {
        return false;
      }
    }
    return true;
  }

  function clone(v) {
    if (v === null || typeof v !== 'object') return v;
    return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
  }

  // A point-in-time copy: strings are immutable, small nested objects are cloned.
  function frozenCopy(rec) {
    var out = {};
    Object.keys(rec).forEach(function (k) { setOwn(out, k, clone(rec[k])); });
    return out;
  }

  function approxBytes(rec) {
    var n = 0;
    Object.keys(rec).forEach(function (k) {
      var v = rec[k];
      if (typeof v === 'string') n += v.length;
    });
    return n;
  }

  /* shadow: what was last saved, or null for "nothing saved yet".
     Returns { puts, deletes, next, stats }. `next` is the shadow to adopt once,
     and only once, the write has completed. */
  function diff(shadow, library) {
    assertSplittable(library);
    shadow = shadow || { meta: null, books: Object.create(null), chapters: Object.create(null) };

    var puts = [], deletes = [], bytes = 0;
    var next = { meta: null, books: Object.create(null), chapters: Object.create(null) };

    var meta = metaOf(library);
    if (shadow.meta && sameAsSnap(shadow.meta, meta)) next.meta = shadow.meta;
    else { next.meta = snapOf(meta); puts.push({ store: 'meta', key: 'library', value: frozenCopy(meta) }); }

    library.books.forEach(function (b) {
      var rec = bookRecordOf(b), old = shadow.books[b.id];
      if (old && sameAsSnap(old, rec)) next.books[b.id] = old;
      else { next.books[b.id] = snapOf(rec); bytes += approxBytes(rec); puts.push({ store: 'books', key: b.id, value: frozenCopy(rec) }); }

      var oldChapters = shadow.chapters[b.id] || Object.create(null);
      var nextChapters = next.chapters[b.id] = Object.create(null);
      b.chapters.forEach(function (c) {
        var was = oldChapters[c.id];
        if (isUnloaded(c)) {
          // Never read, never written: the stored record stays exactly as it is. If it is not there, or anything else about
          // the chapter was changed, the only way to write it would be to invent its text, so refuse.
          if (!was) throw StoreError('A chapter whose text has not been loaded has no stored record to keep (' + b.id + '/' + c.id + ').', 'unloaded-new');
          if (!sameAsSnapExceptContent(was, c)) throw StoreError('A chapter whose text has not been loaded was changed (' + b.id + '/' + c.id + '). Load it first, so its text is written with the change.', 'unloaded-changed');
          nextChapters[c.id] = was;
          return;
        }
        if (was && sameAsSnap(was, c)) nextChapters[c.id] = was;
        else { nextChapters[c.id] = snapOf(c); bytes += approxBytes(c); puts.push({ store: 'chapters', key: [b.id, c.id], value: frozenCopy(c) }); }
      });
    });

    Object.keys(shadow.books).forEach(function (id) {
      if (!next.books[id]) deletes.push({ store: 'books', key: id });
    });
    Object.keys(shadow.chapters).forEach(function (bookId) {
      var kept = next.chapters[bookId];
      Object.keys(shadow.chapters[bookId]).forEach(function (chapterId) {
        if (!kept || !kept[chapterId]) deletes.push({ store: 'chapters', key: [bookId, chapterId] });
      });
    });

    return { puts: puts, deletes: deletes, next: next, stats: { puts: puts.length, deletes: deletes.length, bytes: bytes } };
  }

  /* The shadow that matches a library exactly as it was just loaded. */
  function shadowOf(library) { return diff(null, library).next; }

  return {
    StoreError: StoreError,
    checkSplittable: checkSplittable,
    split: split,
    join: join,
    orphansOf: orphansOf,
    diff: diff,
    shadowOf: shadowOf,
    unloadedChapter: unloadedChapter,
    isUnloaded: isUnloaded
  };
}));
