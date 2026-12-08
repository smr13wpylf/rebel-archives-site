/* ============================================================
   Rebel Archives — staged Restore (D-025 P2, decisions in D-027)

   Restoring a backup into a library that already has books is done WITHOUT touching that library until the person has seen,
   and approved, a verified copy:

     plan      read-only. The backup (one file or every file of a set) is read one book at a time and checked against its own
               checksums; only summaries are kept. Nothing is created.
     begin     storage-room check (advisory), the operation lock, a new generation database with an identity record.
     stage     the backup is read AGAIN, one book at a time (each book's bytes must still match what planning saw), passed
               through the same sanitizing a restore has always used, split into the ordinary records, hashed, and written in
               bounded transactions (default 48 MiB, never above 96 MiB). The generation's library, manifest and control
               records are written LAST: a generation without its control is incomplete by definition.
     verify    a fresh connection walks the generation record by record and compares what is STORED with the manifest.
     activate  one atomic switch of the anchor's pointer, whose last check (the library has not changed since staging began)
               is inside the same transaction as the write that makes every other tab refuse to save.
     discard   removes only the database this operation created, only after its identity is confirmed.

   Nothing here deletes a library that was ever active, ever merges, or ever runs without a person asking: the UI (app.js) is the
   only caller and is behind ?staged=1. The pure parts (sizing, batching, fingerprints, sanitization report) run in Node.
   ============================================================ */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports && typeof require === 'function';
  var api = factory(
    node ? null : root.RebelStorageV2, node ? null : root.RebelGenerations,
    node ? require('./backup.js') : root.RebelBackup, node ? require('./store.js') : root.RebelStore,
    node ? require('./merge.js') : root.RebelMerge, node ? require('./batch.js') : root.RebelBatch);
  if (node) module.exports = api; else root.RebelStaged = api;
}(typeof self !== 'undefined' ? self : this, function (V2, G, Backup, Store, Merge, Batch) {
  'use strict';

  var MIB = 1048576;
  var DEFAULT_BUDGET = 48 * MIB;          // D-025 R2: the usual transaction
  var HARD_LIMIT = 96 * MIB;              // D-025 R2: never above this
  var KIND = 'staged-restore';

  function named(name, message, extra) {
    var e = new Error(message);
    e.name = name;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }
  function refused(code, message, extra) { return named('ActivationRefused', message, Object.assign({ code: code }, extra || {})); }

  // Tests only: fn(name, info) -> optional promise, called at every boundary of an operation; budget/hard override the transaction sizes. All null in the app.
  var testHook = { fn: null, budget: null, hard: null };
  function hook(name, info) {
    if (!testHook.fn) return Promise.resolve();
    try { return Promise.resolve(testHook.fn(name, info)); } catch (e) { return Promise.reject(e); }
  }

  /* ---------------------------------------------------------------- pure: sizes, batches, fingerprints ---------------- */

  var WIDE = /[^\u0000-ÿ]/;
  /* What a value will weigh in a transaction: the length of its strings, doubled for a string with a character above U+00FF (the
     structured clone stores those as UTF-16), 8 for a number. A measure for budgeting, not an exact byte count. */
  function storedBytes(value) {
    var n = 0, stack = [value];
    while (stack.length) {
      var x = stack.pop();
      if (typeof x === 'string') n += x.length * (WIDE.test(x) ? 2 : 1);
      else if (typeof x === 'number') n += 8;
      else if (x && typeof x === 'object') {
        var keys = Object.keys(x);
        for (var i = 0; i < keys.length; i++) { n += keys[i].length; stack.push(x[keys[i]]); }
      }
    }
    return n;
  }

  /* units: [{ store, key, value, bytes }] in write order. Greedy: a transaction is closed as soon as the next record would push it
     past `budget`. A record larger than `hard` is refused (RecordTooLargeError) — it is never split or written over the limit. */
  function packBatches(units, budget, hard) {
    hard = hard || HARD_LIMIT; budget = Math.min(budget || DEFAULT_BUDGET, hard);
    var out = [], cur = [], size = 0;
    units.forEach(function (u) {
      if (u.bytes > hard) throw named('RecordTooLargeError', 'One record is ' + Math.round(u.bytes / MIB) + ' MB, which is more than the ' + Math.round(hard / MIB) + ' MB a single write may hold.', { key: u.key, bytes: u.bytes, store: u.store });
      if (cur.length && size + u.bytes > budget) { out.push({ units: cur, bytes: size }); cur = []; size = 0; }
      cur.push(u); size += u.bytes;
    });
    if (cur.length) out.push({ units: cur, bytes: size });
    return out;
  }

  function utf8(s) { return new TextEncoder().encode(s); }
  /* SHA-256 of a record's canonical JSON (the backup writer's own serializer: undefined fields are omitted, key order kept). */
  function recordHash(record) { return Batch.sha256Hex(utf8(Backup.stringify(record))); }
  function combine(hashes) { return Batch.sha256Hex(utf8(hashes.join(':'))); }

  /* The fingerprint of a book as stored: its record, then its chapters in the order the record lists them. */
  function fingerprintOf(bookRecord, chapterRecords) {
    var hashes = [];
    return recordHash(bookRecord).then(function (h) {
      hashes.push(h);
      return chapterRecords.reduce(function (p, c) { return p.then(function () { return recordHash(c).then(function (x) { hashes.push(x); }); }); }, Promise.resolve());
    }).then(function () { return combine(hashes); });
  }

  /* Which fields did sanitizing change, drop or add? Names only (never content), so it can be shown and counted. */
  function describeSanitization(raw, clean) {
    var out = {};
    function note(s) { out[s] = true; }
    Object.keys(raw).forEach(function (k) {
      if (k === 'chapters') return;
      if (clean[k] === undefined) note('dropped: ' + k);
      else if (!Backup.jsonEqual(raw[k], clean[k])) note('changed: ' + k);
    });
    Object.keys(clean).forEach(function (k) { if (k !== 'chapters' && clean[k] !== undefined && !(k in raw)) note('added: ' + k); });
    var rc = Array.isArray(raw.chapters) ? raw.chapters : [], cc = clean.chapters || [];
    if (rc.length !== cc.length) note('changed: number of chapters');
    for (var i = 0; i < Math.min(rc.length, cc.length); i++) {
      var r = rc[i], c = cc[i];
      if (typeof r === 'string') { note('changed: chapters given as bare text'); continue; }
      if (!r || typeof r !== 'object') { note('dropped: a chapter that was not an object'); continue; }
      Object.keys(r).forEach(function (k) {
        if (!(k in c)) note('dropped: chapter field ' + k);
        else if (!Backup.jsonEqual(r[k], c[k])) note('changed: chapter ' + k);
      });
    }
    return Object.keys(out).sort();
  }

  function sumBy(list, f) { return list.reduce(function (n, x) { return n + f(x); }, 0); }

  /* ---------------------------------------------------------------- planning (read-only) ---------------- */

  function validateBook(b) {
    var errors = [];
    if (!b || typeof b !== 'object' || Array.isArray(b)) return ['is not a book'];
    ['id', 'title', 'author'].forEach(function (f) { if (b[f] !== undefined && typeof b[f] !== 'string') errors.push('"' + f + '" is not text'); });
    if (!Array.isArray(b.chapters)) { errors.push('has no chapter list'); return errors; }
    b.chapters.forEach(function (c, j) {
      if (!c || typeof c !== 'object' || Array.isArray(c)) { if (typeof c !== 'string') errors.push('chapter ' + (j + 1) + ' is not a chapter'); return; }
      if (c.content !== undefined && typeof c.content !== 'string') errors.push('chapter ' + (j + 1) + ': content is not text');
      if (c.title !== undefined && typeof c.title !== 'string') errors.push('chapter ' + (j + 1) + ': title is not text');
      if (c.id !== undefined && typeof c.id !== 'string') errors.push('chapter ' + (j + 1) + ': id is not text');
    });
    return errors;
  }

  function summarize(book, info) {
    var chapters = Array.isArray(book && book.chapters) ? book.chapters : [];
    var head = 0, maxChapter = 0, chapterBytes = 0, seen = Object.create(null), dup = 0;
    if (book && typeof book === 'object') Object.keys(book).forEach(function (k) { if (k !== 'chapters') head += storedBytes(book[k]); });
    chapters.forEach(function (c) {
      var n = storedBytes(c);
      chapterBytes += n; if (n > maxChapter) maxChapter = n;
      var id = c && typeof c === 'object' ? c.id : null;
      if (typeof id !== 'string' || !id || seen[id]) dup++; else seen[id] = true;
    });
    return {
      id: book && typeof book.id === 'string' ? book.id : '', title: book && typeof book.title === 'string' ? book.title : '',
      chapters: chapters.length, sha256: info.sha256, bytes: info.bytes, stored: head + chapterBytes, maxRecord: Math.max(head, maxChapter), chapterIdProblems: dup,
      problems: validateBook(book)
    };
  }

  /* files: the Blobs/Files the person chose (a single backup, or every part of a set). Resolves a plan:
       { ok, blocking:[{code,message}], warnings:[…], order, fileNames, fileSizes, set, hasIntegrity, verified, unchecked,
         books:[{ srcId, id, title, chapters, sha256, bytes, stored, maxRecord }], totals, need, remappedBooks }
     It keeps no manuscript text. Opts: onProgress, cancelled, uid (to mint ids for colliding books), hardLimit. */
  function plan(files, o) {
    o = o || {};
    var items = [], chain = Promise.resolve();
    files.forEach(function (file, k) {
      chain = chain.then(function () {
        var sums = [];
        return Backup.read(Backup.sourceFromBlob(file), {
          cancelled: o.cancelled, hashAll: true, verify: true,
          onProgress: function (p) { if (o.onProgress) o.onProgress({ phase: p.phase, fileIndex: k, files: files.length, name: file.name, done: p.done, total: p.total }); },
          onBook: function (book, i, info) { sums.push(summarize(book, info)); }
        }).then(function (r) { items.push({ name: file.name, size: file.size, check: r.check, sums: sums }); },
          function (err) { err.fileName = file.name; throw err; });
      });
    });
    return chain.then(function () {
      var hard = o.hardLimit || HARD_LIMIT, blocking = [], warnings = [];
      var set = Backup.assembleSet(items.map(function (x) { return { name: x.name, check: x.check }; }));
      if (files.length > 1 && set.standalone) blocking.push({ code: 'set', message: 'These files are not parts of one backup. Choose a single backup file, or every file of one backup set together.' });
      else if (!set.ok) set.problems.forEach(function (p) { blocking.push({ code: 'set', message: p }); });
      var order = set.order && set.order.length ? set.order : items.map(function (_, i) { return i; });
      var first = items[order[0]];
      if (first && first.check.shape !== 'library') blocking.push({ code: 'not-library', message: 'This file is ' + (first.check.shape === 'array' ? 'a bare list of books' : 'a single book') + ', not a whole-library backup. A staged restore replaces the library, so it needs a file made by “Backup all”. Use “Import as copies” for this one.' });
      var problems = [];
      order.forEach(function (i) { items[i].check.problems.forEach(function (p) { problems.push(p); }); });
      if (problems.length) blocking.push({ code: 'integrity', message: 'Checksum problem: ' + problems.slice(0, 3).join(' ') + (problems.length > 3 ? ' …and ' + (problems.length - 3) + ' more.' : '') + ' The file was changed or damaged after it was made, so it cannot be restored.' });

      var books = [], seenIds = Object.create(null), remapped = 0, chIssues = 0, bad = [];
      order.forEach(function (i) { items[i].sums.forEach(function (s) { books.push(s); }); });
      if (!books.length) blocking.push({ code: 'empty', message: 'The backup contains no books, so restoring it would only empty this library.' });
      books.forEach(function (s, n) {
        s.srcId = s.id;
        if (s.problems.length && bad.length < 5) bad.push('Book ' + (n + 1) + ' ' + s.problems[0]);
        if (!s.id || seenIds[s.id]) { s.id = (o.uid || fallbackUid)(); remapped++; }
        seenIds[s.id] = true;
        chIssues += s.chapterIdProblems;
        if (s.maxRecord > hard) blocking.push({ code: 'record-too-large', message: 'In “' + (s.title || 'Book ' + (n + 1)) + '” one record (a chapter or the book’s own details) is about ' + Math.round(s.maxRecord / MIB) + ' MB, more than the ' + Math.round(hard / MIB) + ' MB limit for one write. It was refused before anything was created; a staged restore cannot hold a record that large.' });
      });
      if (bad.length) blocking.push({ code: 'invalid', message: 'The backup has damaged entries: ' + bad.join('; ') + '.' });
      var hasIntegrity = items.length > 0 && items.every(function (x) { return x.check.hasIntegrity; });
      if (!hasIntegrity && !problems.length && books.length) warnings.push('This backup was made before checksums were added. Its structure was checked and every book was fingerprinted for this restore, but there is nothing to compare the original bytes with.');
      if (remapped) warnings.push(remapped + ' book id' + (remapped === 1 ? '' : 's') + ' in the file were missing or repeated and will be renumbered.');
      if (chIssues) warnings.push(chIssues + ' chapter id' + (chIssues === 1 ? '' : 's') + ' were missing or repeated within their book and will be renumbered.');
      var stored = sumBy(books, function (s) { return s.stored; });
      return {
        ok: blocking.length === 0, blocking: blocking, warnings: warnings,
        order: order, fileNames: order.map(function (i) { return items[i].name; }), fileSizes: order.map(function (i) { return items[i].size; }),
        set: set.set || null, hasIntegrity: hasIntegrity, verified: sumBy(items, function (x) { return x.check.verified; }), unchecked: sumBy(items, function (x) { return x.check.unchecked; }),
        books: books, remappedBooks: remapped,
        totals: { books: books.length, chapters: sumBy(books, function (s) { return s.chapters; }), fileBytes: sumBy(items, function (x) { return x.size; }), stored: stored },
        need: stored, createdAt: Date.now()
      };
    });
  }
  function fallbackUid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /* ---------------------------------------------------------------- storage helpers (browser) ---------------- */

  function requireBrowser() { if (!V2 || !G) throw named('UnavailableError', 'Staged restore needs a browser with IndexedDB.'); }

  function txOn(conn, stores, mode, body) {
    return new Promise(function (resolve, reject) {
      var tx, out;
      try { tx = conn.transaction(stores, mode); } catch (e) { reject(e); return; }
      tx.oncomplete = function () { resolve(out); };
      tx.onabort = function () { reject(out && out.error ? out.error : (tx.error || named('AbortError', 'The transaction was aborted.'))); };
      body(tx, function (v) { out = v; }, function (err) { out = { error: err }; try { tx.abort(); } catch (e) { /* ended */ } });
    });
  }

  /* One small transaction on a database's meta store (the anchor, or a generation). */
  function metaTx(name, body) {
    return V2.openDatabase(name, { create: false }).then(function (c) {
      return txOn(c, ['meta'], 'readwrite', function (tx, done, abort) { body(tx.objectStore('meta'), done, abort); }).then(function (v) { c.close(); return v; }, function (e) { c.close(); throw e; });
    });
  }

  function copyOf(o) { var out = {}; Object.keys(o).forEach(function (k) { out[k] = o[k]; }); return out; }

  /* What holds the library now, read from storage: { state:'ok'|'empty'|'retiring'|'incomplete', name, gen, control, library, anchorControl }. */
  function readActive(anchor) {
    return V2.openDatabase(anchor, { create: false }).then(function (c) {
      return V2.readHeader(c).then(function (h) {
        c.close();
        var ctl = h.control;
        if (!ctl && !h.library) return { state: 'empty', name: anchor, gen: 0, control: null, library: null, anchorControl: null };
        if (ctl && ctl.schema > V2.ANCHOR_SCHEMA) throw named('NewerSchemaError', 'This library was saved by a newer version of Writing Studio.');
        if (ctl && ctl.schema >= 2 && ctl.active && ctl.active !== anchor) {
          return V2.openDatabase(ctl.active, { create: false }).then(function (g) {
            return V2.readHeader(g).then(function (gh) {
              g.close();
              var ok = gh.control && gh.library;
              return { state: !ok ? 'incomplete' : (gh.control.retiredTo ? 'retiring' : 'ok'), name: ctl.active, gen: gh.control ? gh.control.gen : 0, control: gh.control || null, library: gh.library || null, anchorControl: ctl };
            });
          }, function (e) { if (e && e.name === 'MissingDatabaseError') return { state: 'incomplete', name: ctl.active, gen: 0, control: null, library: null, anchorControl: ctl }; throw e; });
        }
        return { state: ctl && h.library ? 'ok' : 'incomplete', name: anchor, gen: ctl ? ctl.gen : 0, control: ctl, library: h.library || null, anchorControl: ctl };
      });
    });
  }

  function readOp(anchor) {
    return V2.openDatabase(anchor, { create: false }).then(function (c) {
      return txOn(c, ['meta'], 'readonly', function (tx, done) { tx.objectStore('meta').get('op').onsuccess = function (e) { done(e.target.result || null); }; }).then(function (v) { c.close(); return v; }, function (e) { c.close(); throw e; });
    });
  }

  function readStage(genName) {
    return V2.openDatabase(genName, { create: false }).then(function (c) {
      return txOn(c, ['meta', 'books', 'chapters'], 'readonly', function (tx, done) {
        var o = {};
        tx.objectStore('meta').get('stage').onsuccess = function (e) { o.stage = e.target.result || null; };
        tx.objectStore('meta').get('control').onsuccess = function (e) { o.control = e.target.result || null; };
        tx.objectStore('meta').get('library').onsuccess = function (e) { o.hasLibrary = !!e.target.result; };
        tx.objectStore('books').count().onsuccess = function (e) { o.books = e.target.result; };
        tx.objectStore('chapters').count().onsuccess = function (e) { o.chapters = e.target.result; };
        tx.objectStore('meta').count().onsuccess = function (e) { o.meta = e.target.result; };
        done(o);
      }).then(function (v) { c.close(); return v; }, function (e) { c.close(); throw e; });
    });
  }

  function readManifest(genName) {
    return V2.openDatabase(genName, { create: false }).then(function (c) {
      return txOn(c, ['meta'], 'readonly', function (tx, done) { tx.objectStore('meta').get('manifest').onsuccess = function (e) { done(e.target.result || null); }; }).then(function (v) { c.close(); return v; }, function (e) { c.close(); throw e; });
    });
  }

  function deleteDatabase(name, waitMs) {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.deleteDatabase(name), timer = setTimeout(function () { reject(named('DeleteBlockedError', 'The database ' + name + ' could not be removed because something still has it open.')); }, waitMs || 15000);
      req.onsuccess = function () { clearTimeout(timer); resolve(true); };
      req.onerror = function () { clearTimeout(timer); reject(req.error || named('DeleteError', 'The database could not be removed.')); };
      req.onblocked = function () { /* a connection of ours is still closing; the timer decides */ };
    });
  }

  function newerThan(c) { return !!c && c.schema > V2.ANCHOR_SCHEMA; }

  function notifySwitched(anchor, detail) {
    try { if (typeof BroadcastChannel === 'function') { var ch = new BroadcastChannel('rebel-archives-generations:' + anchor); ch.postMessage({ type: 'switched', detail: detail, at: Date.now() }); ch.close(); } } catch (e) { /* best effort: the storage refuses the stale tab anyway */ }
  }

  /* ---------------------------------------------------------------- confirming identity, discarding ---------------- */

  /* True only when `genName` is the generation THIS operation created: its stage record carries the operation's id, or it holds no
     records at all and the operation record names it. Anything else is reported, never removed. */
  function confirmIdentity(genName, opId) {
    return readStage(genName).then(function (s) {
      if (s.stage && s.stage.opId === opId) return { ok: true, why: 'stage record names this operation' };
      if (!s.stage && !s.control && !s.books && !s.chapters && !s.meta) return { ok: true, why: 'empty, named by the operation record' };
      return { ok: false, why: s.stage ? 'it belongs to a different operation (' + s.stage.opId + ')' : 'it has records but no record of which operation made it' };
    }, function (e) { if (e && e.name === 'MissingDatabaseError') return { ok: true, missing: true, why: 'already gone' }; throw e; });
  }

  /* ---------------------------------------------------------------- verification from storage ---------------- */

  /* Walk generation `genName` and compare what is STORED with its manifest (or, for a library without one, only its structure).
     Resolves { ok, mode, books, chapters, bytes, problems:[{book, title, problem}], ms }. Never loads the library whole; never
     reads an unreadable record as an empty one. opts: onProgress({done,total}), cancelled(). */
  function verifyStored(genName, o) {
    requireBrowser(); o = o || {};
    var t0 = Date.now(), problems = [], checkedChapters = 0, bytes = 0;
    function bad(id, title, text) { if (problems.length < 200) problems.push({ book: id, title: title || '', problem: text }); }
    return V2.openDatabase(genName, { create: false }).then(function (conn) {
      function fin(v) { conn.close(); return v; }
      return txOn(conn, ['meta', 'books', 'chapters'], 'readonly', function (tx, done) {
        var h = {};
        ['library', 'control', 'manifest', 'stage'].forEach(function (k) { tx.objectStore('meta').get(k).onsuccess = function (e) { h[k] = e.target.result || null; }; });
        tx.objectStore('books').count().onsuccess = function (e) { h.bookCount = e.target.result; };
        tx.objectStore('chapters').count().onsuccess = function (e) { h.chapterCount = e.target.result; };
        done(h);
      }).then(function (h) {
        if (!h.library || !h.control) { return fin({ ok: false, mode: 'none', books: 0, chapters: 0, bytes: 0, problems: [{ book: '', title: '', problem: 'The copy is incomplete: it has no ' + (!h.library ? 'library' : 'control') + ' record.' }], ms: Date.now() - t0 }); }
        // The manifest describes the copy as staged (write generation 1). Once the copy has been edited, or fenced and un-fenced by a
        // switch, its write generation has moved and the manifest no longer describes it: only its structure can be checked then.
        var man = h.manifest && h.manifest.gen === h.control.gen ? h.manifest : null;
        var ids = h.library.books || [], byId = Object.create(null), mode = man ? 'manifest' : 'structure';
        if (man) {
          man.books.forEach(function (m) { byId[m.id] = m; });
          if (man.books.length !== ids.length || man.books.some(function (m, i) { return m.id !== ids[i]; })) bad('', '', 'The library record does not list the same books, in the same order, as the manifest.');
          if (h.bookCount !== man.books.length) bad('', '', 'The copy holds ' + h.bookCount + ' book records; the manifest says ' + man.books.length + '.');
          if (h.chapterCount !== man.totals.chapters) bad('', '', 'The copy holds ' + h.chapterCount + ' chapter records; the manifest says ' + man.totals.chapters + '.');
        } else if (h.bookCount !== ids.length) bad('', '', 'The copy holds ' + h.bookCount + ' book records but its library lists ' + ids.length + '.');
        var seenChapters = 0;
        var chain = Promise.resolve();
        ids.forEach(function (id, n) {
          chain = chain.then(function () {
            if (o.cancelled && o.cancelled()) throw named('CancelledError', 'Stopped.');
            return hook('verify-book', { n: n, id: id }).then(function () {
              return txOn(conn, ['books', 'chapters'], 'readonly', function (tx, done) {
                var r = {};
                tx.objectStore('books').get(id).onsuccess = function (e) { r.book = e.target.result; };
                tx.objectStore('chapters').getAllKeys(IDBKeyRange.bound([id], [id, []])).onsuccess = function (e) { r.keys = e.target.result; };
                done(r);
              });
            }).then(function (r) {
              var title = r.book && r.book.title;
              if (!r.book) { bad(id, '', 'The book record is missing.'); return; }
              var listed = r.book.chapters || [], keyIds = r.keys.map(function (k) { return k[1]; });
              seenChapters += keyIds.length;
              var missing = listed.filter(function (c) { return keyIds.indexOf(c) < 0; }).length, extra = keyIds.length - (listed.length - missing);
              if (missing) bad(id, title, missing + ' chapter record(s) the book lists are missing.');
              if (extra > 0) bad(id, title, extra + ' chapter record(s) belong to no listed chapter.');
              var m = byId[id];
              if (m && listed.length !== m.chapters) bad(id, title, 'The book lists ' + listed.length + ' chapters; the manifest says ' + m.chapters + '.');
              if (missing && mode === 'manifest') return;
              // the chapters, in the order the book lists them, a few at a time
              var records = [], idx = 0;
              function more() {
                if (idx >= listed.length) return Promise.resolve();
                var from = listed[idx];
                return txOn(conn, ['chapters'], 'readonly', function (tx, done) {
                  var got = [], held = 0, store = tx.objectStore('chapters');
                  (function next() {
                    if (idx >= listed.length || held >= 16 * MIB) { done(got); return; }
                    var cid = listed[idx++];
                    store.get([id, cid]).onsuccess = function (e) { got.push({ id: cid, value: e.target.result }); held += e.target.result ? storedBytes(e.target.result) : 0; next(); };
                  }());
                }).then(function (got) {
                  var hashes = Promise.resolve();
                  got.forEach(function (g) {
                    hashes = hashes.then(function () {
                      if (g.value === undefined) return null;
                      checkedChapters++; bytes += storedBytes(g.value);
                      if (g.value.id !== g.id) bad(id, title, 'A chapter record holds a different id than its key (' + g.id + ').');
                      if (typeof g.value.content !== 'string') bad(id, title, 'A chapter has no text (' + g.id + ').');
                      return recordHash(g.value).then(function (hx) { records.push(hx); });
                    });
                  });
                  return hashes;
                }).then(more);
              }
              return more().then(function () {
                if (mode !== 'manifest' || !m) return null;
                return recordHash(r.book).then(function (hb) {
                  if (records.length === listed.length) return combine([hb].concat(records)).then(function (fp) { if (fp !== m.fingerprint) bad(id, title, 'What is stored does not match what was meant to be stored (fingerprint differs).'); });
                  return null;
                });
              });
            }).then(function () { if (o.onProgress) o.onProgress({ phase: 'verifying', done: n + 1, total: ids.length }); });
          });
        });
        return chain.then(function () {
          if (mode === 'manifest' && seenChapters !== h.chapterCount) bad('', '', 'The copy holds ' + (h.chapterCount - seenChapters) + ' chapter record(s) that no book lists.');
          if (mode !== 'manifest' && seenChapters !== h.chapterCount) bad('', '', 'The copy holds ' + (h.chapterCount - seenChapters) + ' chapter record(s) that no book lists.');
          return fin({ ok: problems.length === 0, mode: mode, books: ids.length, chapters: checkedChapters, bytes: bytes, problems: problems, ms: Date.now() - t0, control: h.control, stage: h.stage, manifestHash: man ? man.hash || null : null });
        });
      }).then(function (v) { return v; }, function (e) { try { conn.close(); } catch (x) { /* closed */ } throw e; });
    });
  }

  /* ---------------------------------------------------------------- the switch (D-025 addendum, D-027 §7) ---------------- */

  function uniqueNames(list) { var seen = {}, out = []; list.forEach(function (n) { if (n && !seen[n]) { seen[n] = true; out.push(n); } }); return out; }

  /* Make the target ready to be named by the pointer: complete, at the write generation the caller saw, and not carrying a retire
     marker (a library being returned to had one). One small transaction, only if something has to change. */
  function prepareTarget(anchor, to) {
    if (to.name === anchor) {
      return V2.openDatabase(anchor, { create: false }).then(function (c) { return V2.readHeader(c).then(function (h) { c.close(); if (!h.library || !h.control) throw refused('target-incomplete', 'The library to switch to is incomplete. Nothing was changed.'); return { gen: h.control.gen }; }); });
    }
    return metaTx(to.name, function (meta, done, abort) {
      meta.get('control').onsuccess = function (e1) {
        var c = e1.target.result;
        meta.get('library').onsuccess = function (e2) {
          if (!c || !e2.target.result) return abort(refused('target-incomplete', 'The library to switch to is incomplete. Nothing was changed.'));
          if (to.gen !== undefined && to.gen !== null && c.gen !== to.gen) return abort(refused('target-changed', 'The library to switch to changed after it was checked (write generation ' + c.gen + ', checked at ' + to.gen + '). Nothing was changed.'));
          if (!c.retiredTo) { if (c.schema > V2.SCHEMA) return abort(refused('target-newer', 'The library to switch to has a newer layout than this version understands.')); done({ gen: c.gen, changed: false }); return; }
          var next = copyOf(c); delete next.retiredTo; next.schema = V2.SCHEMA; next.gen = c.gen + 1; next.updatedAt = Date.now();
          meta.put(next, 'control'); done({ gen: next.gen, changed: true });
        };
      };
    });
  }

  /* The new control record for the anchor. */
  function pointerRecord(c, anchor, fromName, toName, extra) {
    var next = copyOf(c || {});
    next.schema = 2; next.gen = (c ? c.gen : 0) + 1; next.updatedAt = Date.now();
    next.active = toName; next.previous = fromName;
    next.retained = uniqueNames([fromName].concat(c && Array.isArray(c.retained) ? c.retained : []).filter(function (n) { return n !== toName; }));
    next.lastSwitch = Object.assign({ at: next.updatedAt, from: fromName, to: toName }, extra || {});
    return next;
  }

  /* o: { anchor, from:{name, gen}, to:{name, gen}, opId, extra }. Every check is in the same transaction as the write it guards. */
  function switchActive(o) {
    requireBrowser();
    var anchor = o.anchor, from = o.from, to = o.to;
    function checkOp(op) { if (o.opId && (!op || op.id !== o.opId)) throw refused('lock-lost', 'This operation no longer holds the lock, so nothing was switched.'); }
    function noPointerElsewhere(c) { if (c.schema >= 2 && c.active && c.active !== from.name) throw refused('pointer-moved', 'The library in use is no longer the one this operation was started on. Nothing was switched.'); }

    var preparing = prepareTarget(anchor, to);
    return preparing.then(function () { return hook('switch-prepared', { from: from.name, to: to.name }); }).then(function () {
      if (from.name === anchor) {
        // the library is the anchor itself: ONE transaction checks and switches
        return metaTx(anchor, function (meta, done, abort) {
          meta.get('control').onsuccess = function (e1) {
            var c = e1.target.result;
            meta.get('op').onsuccess = function (e2) {
              try {
                if (!c) throw refused('no-library', 'There is no saved library here to replace.');
                if (c.schema > V2.ANCHOR_SCHEMA) throw refused('newer', 'The storage was written by a newer version.');
                noPointerElsewhere(c);
                if (c.gen !== from.gen) throw refused('library-changed', 'The library changed after the copy was checked (write generation ' + c.gen + ', checked against ' + from.gen + '). Nothing was switched.', { found: c.gen, expected: from.gen });
                checkOp(e2.target.result);
              } catch (err) { return abort(err); }
              var next = pointerRecord(c, anchor, from.name, to.name, o.extra);
              meta.put(next, 'control'); if (o.opId) meta['delete']('op');
              done({ switched: true, gen: next.gen, steps: 1 });
            };
          };
        });
      }
      // the library is a generation: fence it (A), then move the pointer (B)
      return metaTx(from.name, function (meta, done, abort) {
        meta.get('control').onsuccess = function (e) {
          var c = e.target.result;
          if (!c) return abort(refused('no-library', 'There is no library here to retire.'));
          if (c.retiredTo) return abort(refused('already-retired', 'This library is already marked as replaced.'));
          if (c.gen !== from.gen) return abort(refused('library-changed', 'The library changed after the copy was checked (write generation ' + c.gen + ', checked against ' + from.gen + '). Nothing was switched.', { found: c.gen, expected: from.gen }));
          var next = copyOf(c); next.schema = 2; next.gen = c.gen + 1; next.updatedAt = Date.now(); next.retiredTo = to.name;
          meta.put(next, 'control'); done({ retired: true, gen: next.gen });
        };
      }).then(function () { return hook('switch-fenced', { from: from.name, to: to.name }); }).then(function () { return movePointer(anchor, from.name, to.name, o.opId, o.extra); });
    });
  }

  function movePointer(anchor, fromName, toName, opId, extra) {
    return metaTx(anchor, function (meta, done, abort) {
      meta.get('control').onsuccess = function (e1) {
        var c = e1.target.result;
        meta.get('op').onsuccess = function (e2) {
          var op = e2.target.result;
          if (!c || c.schema !== 2 || c.active !== fromName) return abort(refused('pointer-moved', 'The pointer no longer names the library that was retired. Nothing more was changed.'));
          if (opId && (!op || op.id !== opId)) return abort(refused('lock-lost', 'This operation no longer holds the lock.'));
          var next = pointerRecord(c, anchor, fromName, toName, extra);
          meta.put(next, 'control'); if (opId) meta['delete']('op');
          done({ switched: true, gen: next.gen, steps: 2 });
        };
      };
    });
  }

  /* After an interrupted activation: the active generation is marked as replaced but the pointer still names it. */
  function interruptedState(anchor) {
    return readActive(anchor).then(function (a) {
      if (a.state !== 'retiring') return null;
      return { from: a.name, to: a.control.retiredTo, control: a.control };
    });
  }
  /* Finish it: move the pointer. `takeOver` names the abandoned operation's record, if there is one. */
  function finishInterrupted(anchor, o) {
    o = o || {}; anchor = anchor || V2.NAME;
    return interruptedState(anchor).then(function (st) {
      if (!st) throw refused('nothing-to-finish', 'There is no interrupted switch to finish.');
      return prepareTarget(anchor, { name: st.to, gen: null }).then(function () {
        return readOp(anchor).then(function (op) { return movePointer(anchor, st.from, st.to, op && o.takeOver && op.id === o.takeOver ? op.id : null, { finished: 'after interruption' }); });
      }).then(function (r) { notifySwitched(anchor, { to: st.to }); return r; });
    });
  }
  /* Keep the previous library: remove the retire marker (one small transaction). */
  function keepAfterInterruption(anchor) {
    anchor = anchor || V2.NAME;
    return interruptedState(anchor).then(function (st) {
      if (!st) throw refused('nothing-to-undo', 'There is no interrupted switch to undo.');
      return metaTx(st.from, function (meta, done, abort) {
        meta.get('control').onsuccess = function (e) {
          var c = e.target.result;
          if (!c || c.retiredTo !== st.to) return abort(refused('not-retired', 'This library is not marked as replaced by that copy.'));
          var next = copyOf(c); delete next.retiredTo; next.schema = V2.SCHEMA; next.gen = c.gen + 1; next.updatedAt = Date.now();
          meta.put(next, 'control'); done({ kept: true, gen: next.gen });
        };
      });
    });
  }

  /* ---------------------------------------------------------------- an operation: begin, stage, verify, activate, discard ---------------- */

  function genId() { return G.newId().toLowerCase(); }

  function makeJob(o, lock, genName, base) {
    var job = { id: lock.id, originId: o.originId || lock.id, anchor: o.anchor, genName: genName, lock: lock, base: base, plan: o.plan || null, phase: 'created', lost: false, cancelRequested: false,
      stats: { transactions: 0, txBytes: [], maxTxBytes: 0, bytes: 0, books: 0, chapters: 0, ms: 0 }, report: null, staging: null };
    lock.onLost = function () { job.lost = true; };

    /* ---- stage ---- */
    job.stage = function (files, so) {
      so = so || {};
      var plan = job.plan, budget = so.budget || testHook.budget || DEFAULT_BUDGET, hard = so.hard || testHook.hard || HARD_LIMIT, t0 = Date.now();
      if (!plan || !plan.ok) return Promise.reject(named('PlanError', 'There is no usable plan to stage.'));
      var sourceFiles = plan.order.map(function (i) { return files[i]; });
      for (var f = 0; f < sourceFiles.length; f++) if (!sourceFiles[f] || sourceFiles[f].size !== plan.fileSizes[f]) return Promise.reject(named('FileChangedError', 'The backup files are not the ones that were checked (' + (plan.fileNames[f] || 'a file') + ' has a different size). Nothing was staged.'));
      var sanitize = so.sanitize, uid = so.uid || fallbackUid;
      var libraryRecord = base.library || {};
      var units = [], held = 0, entries = [], globalIndex = 0, conn = null;
      job.phase = 'staging';
      function stopIf() {
        if (job.cancelRequested) throw Backup.BackupError('Stopped.', 'cancelled');
        if (job.lost) throw named('LockLostError', 'This operation no longer holds the lock, so staging stopped.');
      }
      function writeUnits(batch, bytes) {
        return hook('before-batch', { n: job.stats.transactions, bytes: bytes }).then(function () {
          return txOn(conn, ['books', 'chapters'], 'readwrite', function (tx) { batch.forEach(function (u) { tx.objectStore(u.store).put(u.value, u.key); }); });
        }).then(function () {
          job.stats.transactions++; job.stats.txBytes.push(bytes); job.stats.bytes += bytes; if (bytes > job.stats.maxTxBytes) job.stats.maxTxBytes = bytes;
          return hook('after-batch', { n: job.stats.transactions, bytes: bytes });
        });
      }
      function flush() {
        if (!units.length) return Promise.resolve();
        var batch = units, bytes = held; units = []; held = 0;
        return writeUnits(batch, bytes);
      }
      function add(u) {
        if (u.bytes > hard) return Promise.reject(named('RecordTooLargeError', 'One record is about ' + Math.round(u.bytes / MIB) + ' MB, more than a single write may hold (' + Math.round(hard / MIB) + ' MB). Nothing was exceeded.', { key: u.key, bytes: u.bytes }));
        var pre = units.length && held + u.bytes > budget ? flush() : Promise.resolve();
        return pre.then(function () { units.push(u); held += u.bytes; });
      }

      return hook('stage-start', {}).then(function () {
        return V2.openDatabase(genName, { create: false });
      }).then(function (c) {
        conn = c;
        var p = Promise.resolve();
        sourceFiles.forEach(function (file, k) {
          p = p.then(function () {
            return Backup.read(Backup.sourceFromBlob(file), {
              cancelled: function () { return job.cancelRequested || job.lost; }, verify: true, hashAll: true,
              onProgress: function () { /* per-book progress is reported below */ },
              onBook: function (raw, i, info) {
                stopIf();
                var n = globalIndex++, planned = plan.books[n];
                if (!planned) throw named('FileChangedError', 'The backup holds more books than were checked. Nothing more was staged.');
                if (info.sha256 !== planned.sha256 || info.bytes !== planned.bytes) throw named('FileChangedError', 'Book ' + (n + 1) + ' in “' + file.name + '” is not the same as when it was checked (the file changed while this was going on). Nothing was activated.');
                var clean = sanitize(raw, n), changes = describeSanitization(raw, clean);
                clean = Merge.uniqueIds([Object.assign({}, clean, { id: planned.id })], uid).books[0];
                if (clean.id !== raw.id) changes.push('changed: book id (a repeated or missing id was replaced by a new one)');
                var parts = Store.split({ books: [clean] }), bookRec = parts.books[0].value, chapterRecs = parts.chapters;
                var bookUnit = { store: 'books', key: clean.id, value: bookRec, bytes: storedBytes(bookRec) };
                var chapterUnits = chapterRecs.map(function (r) { return { store: 'chapters', key: r.key, value: r.value, bytes: storedBytes(r.value) }; });
                return fingerprintOf(bookRec, chapterRecs.map(function (r) { return r.value; })).then(function (fp) {
                  entries.push({ id: clean.id, title: clean.title, chapters: chapterRecs.length, bytes: bookUnit.bytes + sumBy(chapterUnits, function (u) { return u.bytes; }), source: { sha256: info.sha256, bytes: info.bytes, checked: !!info.expected }, fingerprint: fp, sanitized: changes });
                  var q = add(bookUnit);
                  chapterUnits.forEach(function (u) { q = q.then(function () { stopIf(); return add(u); }); });
                  return q;
                }).then(function () {
                  job.stats.books++; job.stats.chapters += chapterRecs.length;
                  if (so.onProgress) so.onProgress({ phase: 'staging', books: job.stats.books, totalBooks: plan.books.length, bytes: job.stats.bytes + held, transactions: job.stats.transactions });
                  return hook('book-staged', { n: n });
                });
              }
            });
          });
        });
        return p;
      }).then(function () {
        stopIf();
        if (globalIndex !== plan.books.length) throw named('FileChangedError', 'The backup holds ' + globalIndex + ' books; ' + plan.books.length + ' were checked. Nothing was activated.');
        return flush();
      }).then(function () {
        return hook('before-final', {});
      }).then(function () {
        // the last transaction: library, manifest, stage, control
        var ids = entries.map(function (e) { return e.id; });
        var lib = {}, placed = false;
        Object.keys(libraryRecord).forEach(function (k) { lib[k] = k === 'books' ? ids : libraryRecord[k]; if (k === 'books') placed = true; });
        if (!placed) lib.books = ids;
        var manifest = { format: 1, gen: 1, created: Date.now(), books: entries, totals: { books: entries.length, chapters: sumBy(entries, function (e) { return e.chapters; }), bytes: sumBy(entries, function (e) { return e.bytes; }) } };
        return combine(entries.map(function (e) { return e.fingerprint; })).then(function (h) {
          manifest.hash = h; job.manifestHash = h;
          var stage = { opId: job.originId, kind: KIND, created: job.createdAt, phase: 'staged', staged: Date.now(), books: entries.length };
          var control = { schema: V2.SCHEMA, gen: 1, updatedAt: Date.now(), generation: { id: genName.slice(genName.lastIndexOf('-g') + 2), created: job.createdAt, kind: 'restore', opId: job.originId, from: base.name,
            source: { label: so.label || '', books: entries.length, chapters: manifest.totals.chapters, setId: plan.set ? plan.set.id : null, files: plan.fileNames.length, hasChecksums: !!plan.hasIntegrity }, manifest: h } };
          return txOn(conn, ['meta'], 'readwrite', function (tx) { var m = tx.objectStore('meta'); m.put(manifest, 'manifest'); m.put(stage, 'stage'); m.put(lib, 'library'); m.put(control, 'control'); });
        });
      }).then(function () {
        job.manifest = { books: entries.length, chapters: sumBy(entries, function (e) { return e.chapters; }), bytes: sumBy(entries, function (e) { return e.bytes; }) };
        job.sanitization = sanitizationSummary(entries);
        conn.close(); conn = null;
        job.stats.ms = Date.now() - t0;
        job.phase = 'staged';
        return hook('staged', {}).then(function () { return lock.update({ phase: 'staged', staged: { books: job.manifest.books, chapters: job.manifest.chapters, bytes: job.manifest.bytes, transactions: job.stats.transactions, maxTxBytes: job.stats.maxTxBytes, manifest: job.manifestHash } }); });
      }).then(function () { return job.stats; }, function (e) {
        if (conn) { try { conn.close(); } catch (x) { /* closed */ } conn = null; }
        job.phase = 'failed'; job.error = e;
        lock.update({ phase: 'staging-failed', error: String(e && e.name || 'error').slice(0, 60) }).catch(function () { /* the record may be gone */ });
        throw e;
      });
    };

    /* ---- verify ---- */
    job.verify = function (vo) {
      vo = vo || {};
      job.phase = 'verifying';
      return lock.update({ phase: 'verifying' }).then(function () { return hook('verify-start', {}); }).then(function () {
        return verifyStored(genName, { onProgress: vo.onProgress, cancelled: function () { return job.cancelRequested || job.lost; } });
      }).then(function (r) {
        job.report = r;
        var good = r.ok && r.mode === 'manifest';
        job.phase = good ? 'verified' : 'staged';
        return lock.update(good ? { phase: 'verified', verified: { at: Date.now(), gen: r.control && r.control.gen, books: r.books, chapters: r.chapters } } : { phase: 'staged', verifyFailed: { at: Date.now(), problems: r.problems.length } }).then(function () { return r; });
      }, function (e) { job.phase = 'staged'; throw e; });
    };

    /* ---- what activating would change, for the second approval ---- */
    job.comparison = function () {
      return readStage(genName).then(function (s) { return s; });
    };

    /* ---- activate ---- */
    job.activate = function () {
      if (job.phase !== 'verified' || !job.report || !job.report.ok) return Promise.reject(refused('not-verified', 'The copy has not been verified from storage, so it cannot be activated.'));
      var verifiedGen = job.report.control && job.report.control.gen;
      return lock.update({ phase: 'activating' }).then(function () { return hook('activate-start', {}); }).then(function () {
        // advisory re-checks (the guarantee is inside the switch)
        return readActive(o.anchor).then(function (a) {
          if (a.name !== base.name || a.state !== 'ok') throw refused('pointer-moved', 'The library in use is not the one this copy was made against. Nothing was switched.');
          if (a.gen !== base.gen) throw refused('library-changed', 'The library was changed after staging began (write generation ' + a.gen + ', staging began at ' + base.gen + '). Nothing was switched, and nothing you wrote was overwritten.', { found: a.gen, expected: base.gen });
          return readStage(genName);
        }).then(function (s) {
          if (!s.control || s.control.gen !== verifiedGen || s.books !== job.report.books || s.chapters !== job.report.chapters) throw refused('copy-changed', 'The staged copy is not as it was when it was verified. Nothing was switched.');
        });
      }).then(function () { return hook('activate-checked', {}); }).then(function () {
        return switchActive({ anchor: o.anchor, from: { name: base.name, gen: base.gen }, to: { name: genName, gen: verifiedGen }, opId: job.id,
          extra: { op: job.id, kind: 'restore', source: o.plan ? { books: o.plan.totals.books } : null } });
      }).then(function (r) {
        job.phase = 'activated';
        lock.stopBeat();
        return lock.release().then(function () { return null; }, function () { return null; }).then(function () { notifySwitched(o.anchor, { to: genName }); return r; });
      }, function (e) {
        if (e && e.name === 'ActivationRefused' && e.code !== 'lock-lost') { job.phase = 'staged'; lock.update({ phase: 'staged', lastRefusal: e.code }).catch(function () { /* ignore */ }); }
        throw e;
      });
    };

    /* ---- keep it for later: the record stays, this page lets go ---- */
    job.keep = function () { lock.stopBeat(); return lock.leave().then(function () { job.phase = 'kept'; }); };

    /* ---- discard: only what this operation made, only after confirming it ---- */
    job.discard = function () {
      job.cancelRequested = true;
      lock.stopBeat();
      return hook('discard-start', {}).then(function () {
        return V2.openDatabase(o.anchor, { create: false }).then(function (c) { return V2.readHeader(c).then(function (h) { c.close(); return h.control; }); });
      }).then(function (ctl) {
        var named_ = ctl && ctl.schema >= 2 ? [ctl.active, ctl.previous].concat(ctl.retained || []) : [];
        if (named_.indexOf(genName) >= 0) throw refused('referenced', 'That database is the library in use or a kept earlier library, so it will not be removed.');
        return confirmIdentity(genName, job.originId);
      }).then(function (id) {
        if (!id.ok) throw refused('identity', 'It could not be confirmed that this database was created by this operation (' + id.why + '), so it was left alone.');
        // by now job.stage() has stopped at its next boundary; a connection of its own is closed there
        return deleteDatabase(genName);
      }).then(function () { return hook('discard-deleted', {}); }).then(function () { return lock.release(); }).then(function () { job.phase = 'discarded'; return { discarded: true }; });
    };

    return job;
  }

  function sanitizationSummary(entries) {
    var counts = {}, changed = 0;
    entries.forEach(function (e) { if (e.sanitized && e.sanitized.length) changed++; (e.sanitized || []).forEach(function (s) { counts[s] = (counts[s] || 0) + 1; }); });
    return { booksChanged: changed, booksUnchanged: entries.length - changed, fields: counts };
  }

  /* Start an operation: check the room, take the lock, create the generation with its identity record. Does not stage.
     o: { anchor, plan, estimate (tests), allowUnknown, takeOver, beatMs }.
     Resolves { started:true, job, preflight, persistence } or { started:false, preflight } (nothing was created). */
  function begin(o) {
    requireBrowser();
    o.anchor = o.anchor || V2.NAME;
    if (!o.plan || !o.plan.ok) return Promise.reject(named('PlanError', 'There is no usable plan.'));
    return hook('begin', {}).then(function () { return readActive(o.anchor); }).then(function (a) {
      if (a.state === 'empty' || !a.control) throw refused('no-library', 'This library has nothing saved in it yet, so there is nothing to replace. Use the ordinary Restore for an empty library, or write a book first.');
      if (a.state !== 'ok') throw refused('active-unusable', a.state === 'retiring' ? 'A library switch was interrupted. Settle it first (the storage notice says how).' : 'The library in use is incomplete, so a copy cannot be staged against it.');
      return G.preflight(o.plan.need, { estimate: o.estimate, allowUnknown: o.allowUnknown }).then(function (pf) {
        if (!pf.ok) return { started: false, preflight: pf };
        return hook('preflight-ok', {}).then(function () { return G.requestPersistence(); }).then(function (persistence) {
          var genName = V2.generationName(o.anchor, genId());
          return G.acquire({ anchor: o.anchor, kind: KIND, phase: 'starting', db: genName, takeOver: o.takeOver }).then(function (lock) {
            return hook('locked', {}).then(function () { return readActive(o.anchor); }).then(function (a2) {
              var base = { name: a2.name, gen: a2.gen, library: a2.library };
              if (a2.state !== 'ok') throw refused('active-unusable', 'The library in use changed while the operation was starting.');
              return lock.update({ phase: 'creating', base: { name: base.name, gen: base.gen }, source: { label: o.label || '', books: o.plan.totals.books, chapters: o.plan.totals.chapters, setId: o.plan.set ? o.plan.set.id : null }, need: o.plan.need }).then(function () {
                lock.autoBeat(o.beatMs || 30000);
                var job = makeJob(o, lock, genName, base);
                job.createdAt = Date.now();
                return V2.openDatabase(genName, { create: true }).then(function (c) {
                  return txOn(c, ['meta'], 'readwrite', function (tx) { tx.objectStore('meta').put({ opId: job.originId, kind: KIND, created: job.createdAt, phase: 'staging', source: { books: o.plan.totals.books } }, 'stage'); }).then(function () { c.close(); }, function (e) { c.close(); throw e; });
                }).then(function () { return hook('created', { genName: genName }); }).then(function () { return lock.update({ phase: 'staging' }); }).then(function () {
                  return { started: true, job: job, preflight: pf, persistence: persistence };
                });
              });
            }).catch(function (e) { lock.stopBeat(); return lock.release().then(function () { throw e; }, function () { throw e; }); });
          });
        });
      });
    });
  }

  /* Pick up a staged operation that this page did not start (it was left for later, or its page was closed or killed), by taking
     over its record explicitly. Resolves a job in the phase the generation is really in. */
  function resume(o) {
    requireBrowser();
    var anchor = o.anchor || V2.NAME;
    return readOp(anchor).then(function (op) {
      if (!op || op.id !== o.opId) throw named('OperationGoneError', 'That operation is no longer recorded.');
      if (op.kind !== KIND) throw named('OperationKindError', 'That is not a staged restore.');
      return G.acquire({ anchor: anchor, kind: KIND, phase: op.phase, db: op.db, takeOver: op.id }).then(function (lock) {
        // the new record replaces the old one: carry over what the operation knew
        return lock.update({ phase: op.phase, base: op.base, source: op.source, need: op.need, staged: op.staged, origin: op.origin || op.id }).then(function () {
          lock.autoBeat(30000);
          var job = makeJob({ anchor: anchor, plan: null, originId: op.origin || op.id }, lock, op.db, { name: op.base && op.base.name, gen: op.base && op.base.gen, library: null });
          job.createdAt = op.started;
          job.resumed = true;
          return readStage(op.db).then(function (s) {
            job.phase = s.control && s.stage && s.stage.phase === 'staged' ? 'staged' : 'staging-incomplete';
            job.stageInfo = s;
            return job;
          }, function (e) { if (e && e.name === 'MissingDatabaseError') { job.phase = 'missing'; return job; } throw e; });
        });
      });
    });
  }

  /* ---------------------------------------------------------------- returning to a kept library (D-027 §9) ---------------- */

  /* o: { anchor, to: name, typed? } — a switch under its own operation record. Resolves { switched, from, to }. */
  function returnTo(o) {
    requireBrowser();
    var anchor = o.anchor || V2.NAME;
    return readActive(anchor).then(function (a) {
      // a missing or incomplete active generation cannot be fenced (there is nothing to write to), but the pointer can still be
      // moved back to a kept library; that is the way out of "the library this browser points to is missing"
      if (a.state !== 'ok' && a.state !== 'incomplete') throw refused('active-unusable', 'The library in use cannot be switched away from right now (' + a.state + ').');
      if (a.name === o.to) throw refused('already-active', 'That library is already the one in use.');
      var kept = a.anchorControl && a.anchorControl.retained || [];
      if (kept.indexOf(o.to) < 0) throw refused('not-kept', 'That library is not one of the kept earlier libraries.');
      return verifyStored(o.to, {}).then(function (v) {
        if (!v.ok) throw refused('target-damaged', 'The library to return to did not pass its structural check (' + (v.problems[0] && v.problems[0].problem || 'unknown') + '). Nothing was changed.');
        return G.acquire({ anchor: anchor, kind: 'return', phase: 'switching', db: o.to, takeOver: o.takeOver }).then(function (lock) {
          return readActive(anchor).then(function (a2) {
            if (a2.name !== a.name || a2.gen !== a.gen) throw refused('library-changed', 'The library changed while this was being prepared. Nothing was switched.');
            return V2.openDatabase(o.to, { create: false }).then(function (c) { return V2.readHeader(c).then(function (h) { c.close(); return h.control; }); }).then(function (tctl) {
              if (a2.state === 'incomplete') return prepareTarget(anchor, { name: o.to, gen: tctl.gen }).then(function () { return movePointer(anchor, a2.name, o.to, lock.id, { op: lock.id, kind: 'return', from: 'a missing library' }); });
              return switchActive({ anchor: anchor, from: { name: a2.name, gen: a2.gen }, to: { name: o.to, gen: tctl.gen }, opId: lock.id, extra: { op: lock.id, kind: 'return' } });
            });
          }).then(function (r) { return lock.release().then(function () { return null; }, function () { return null; }).then(function () { notifySwitched(anchor, { to: o.to }); return { switched: true, from: a.name, to: o.to, steps: r.steps }; }); },
            function (e) { return lock.release().then(function () { throw e; }, function () { throw e; }); });
        });
      });
    });
  }

  /* The libraries this browser holds, for the Storage panel: the one in use, kept earlier ones, and anything staged. */
  function libraries(anchor) {
    requireBrowser();
    return G.inspect({ anchor: anchor || V2.NAME }).then(function (ins) {
      var a = ins.anchor, list = [];
      var info = function (g) { return { name: g.name, role: g.role, books: g.books, chapters: g.chapters, gen: g.gen, complete: g.complete, retiredTo: g.retiredTo, info: g.info || null }; };
      var active = a.active || a.name;
      ins.generations.forEach(function (g) { list.push(info(g)); });
      if (!list.some(function (g) { return g.name === a.name; })) list.push({ name: a.name, role: a.active && a.active !== a.name ? (a.previous === a.name ? 'previous' : 'retained') : 'active', books: a.books, chapters: a.chapters, gen: a.gen, complete: true, retiredTo: null, info: null });
      return { active: active, previous: a.previous, retained: a.retained, libraries: list, inspect: ins };
    });
  }

  /* What a page that finds an unfinished operation may offer. Never an instruction to delete a library: only the operation's own
     staging data can be discarded, and only through the operation (job.discard). */
  function recoveryActions(ins) {
    var out = [], op = ins.operation;
    var gens = ins.generations || [];
    var interrupted = gens.filter(function (g) { return g.role === 'active-retiring'; })[0];
    if (interrupted) out.push({ code: 'interrupted-activation', message: 'Switching to another library was interrupted. Nothing was lost.', actions: ['finish', 'keep-previous'] });
    if (op && op.kind === KIND) {
      var g = gens.filter(function (x) { return x.name === op.db; })[0];
      if (!g) out.push({ code: 'staging-gone', message: 'A staged restore was recorded, but its copy is not there.', actions: ['clear'] });
      else if (g.complete) out.push({ code: 'staged-copy', message: 'A staged copy of ' + g.books + ' books is waiting. Your library is as it was.', actions: ['review', 'discard'] });
      else out.push({ code: 'staging-incomplete', message: 'An unfinished copy (' + g.books + ' books so far) was found. Your library is as it was.', actions: ['discard', 'keep'] });
    }
    return out;
  }

  /* An operation record whose copy is gone (or that never made one): clear it, once the person has said so. */
  function clearOperation(anchor, opId) {
    return G.acquire({ anchor: anchor || V2.NAME, kind: KIND, phase: 'clearing', takeOver: opId }).then(function (lock) { return lock.release(); });
  }

  return {
    KIND: KIND, DEFAULT_BUDGET: DEFAULT_BUDGET, HARD_LIMIT: HARD_LIMIT, testHook: testHook,
    storedBytes: storedBytes, packBatches: packBatches, recordHash: recordHash, fingerprintOf: fingerprintOf, combine: combine, describeSanitization: describeSanitization,
    plan: plan, begin: begin, resume: resume, verifyStored: verifyStored, returnTo: returnTo, libraries: libraries, recoveryActions: recoveryActions,
    finishInterrupted: finishInterrupted, keepAfterInterruption: keepAfterInterruption, interruptedState: interruptedState, clearOperation: clearOperation,
    readActive: readActive, readOp: readOp, readStage: readStage, readManifest: readManifest, confirmIdentity: confirmIdentity, switchActive: switchActive, sanitizationSummary: sanitizationSummary
  };
}));
