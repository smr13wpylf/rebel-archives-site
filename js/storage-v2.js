/* ============================================================
   Rebel Archives — separate-record storage (experimental, off by default)

   Keeps the library in its own database, `rebelArchives2`, as one record per
   book and per chapter (layout and guarantees: js/store.js). The original
   database, `rebelArchives`, is never opened, written or altered here, so a
   library of any size is no longer a single value that the browser may refuse
   (one Chromium build refuses one above ~127 MiB, others do not; see D-014).

   What this file guarantees, and tests/browser/storage-v2.browser.js proves:

   - A save is ONE transaction, so it either happens completely or not at all,
     even if the tab is killed. It reports success only on `oncomplete`.
   - Its in-memory shadow of what is stored is adopted only after that, so a
     failed save leaves the next save to retry everything that is still unsaved.
   - A save writes only what changed since the last one.
   - Two tabs, or a stale copy of the app, cannot silently overwrite each other:
     every save checks a write generation inside its own transaction and aborts
     with ConflictError if the stored one has moved on.
   - Data written by a newer version of this storage is refused, not misread.

   Only used for a library that starts in it. Moving an existing library is a
   separate, later, explicitly approved step (S2) and is not here.
   ============================================================ */
(function (root, factory) {
  root.RebelStorageV2 = factory(root.RebelStore);
}(typeof self !== 'undefined' ? self : this, function (Store) {
  'use strict';

  var DB_NAME = 'rebelArchives2';
  var SCHEMA = 1;                      // what this build can read and write
  var STORES = ['meta', 'books', 'chapters'];

  function named(name, message, extra) {
    var e = new Error(message);
    e.name = name;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  function available() { return typeof indexedDB !== 'undefined' && !!indexedDB && !!Store; }

  /* Whether the new database exists, WITHOUT creating it. null = this browser
     cannot say (older Safari), in which case only the person's own setting is known. */
  function exists() {
    if (!available()) return Promise.resolve(false);
    if (typeof indexedDB.databases !== 'function') return Promise.resolve(null);
    return indexedDB.databases().then(function (list) {
      return list.some(function (d) { return d.name === DB_NAME; });
    }, function () { return null; });
  }

  function create() {
    var conn = null;
    var shadow = null;                  // what is stored, as of the last completed save
    var gen = 0;                        // the write generation this instance last saw
    var stale = false;
    var self = { name: 'v2', lastCommit: null, warnings: [], onStale: null };

    function open() {
      return new Promise(function (resolve, reject) {
        var req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () {
          STORES.forEach(function (n) { if (!req.result.objectStoreNames.contains(n)) req.result.createObjectStore(n); });
        };
        req.onsuccess = function () {
          var c = req.result;
          // Another tab wants to upgrade or delete the database: get out of its way.
          c.onversionchange = function () {
            c.close();
            stale = true;
            if (self.onStale) self.onStale();
          };
          resolve(c);
        };
        req.onerror = function () { reject(req.error || new Error('The new storage could not be opened.')); };
        req.onblocked = function () { /* an older connection elsewhere will close itself */ };
      });
    }

    /* Resolves to the library, or null when nothing has been saved here yet. */
    self.load = function () {
      return open().then(function (c) {
        conn = c;
        return new Promise(function (resolve, reject) {
          var tx = c.transaction(STORES, 'readonly');
          var meta = tx.objectStore('meta'), books = tx.objectStore('books'), chapters = tx.objectStore('chapters');
          var out = {};
          meta.get('library').onsuccess = function (e) { out.library = e.target.result; };
          meta.get('control').onsuccess = function (e) { out.control = e.target.result; };
          books.getAll().onsuccess = function (e) { out.books = e.target.result; };
          books.getAllKeys().onsuccess = function (e) { out.bookKeys = e.target.result; };
          chapters.getAll().onsuccess = function (e) { out.chapters = e.target.result; };
          chapters.getAllKeys().onsuccess = function (e) { out.chapterKeys = e.target.result; };
          tx.oncomplete = function () { resolve(out); };
          tx.onerror = tx.onabort = function () { reject(tx.error || new Error('The new storage could not be read.')); };
        });
      }).then(function (r) {
        if (!r.library && !r.control) { shadow = null; gen = 0; return null; }       // nothing saved yet
        if (!r.library || !r.control) throw named('CorruptError', 'The new storage is incomplete (a record is missing).');
        if (r.control.schema > SCHEMA) {
          throw named('NewerSchemaError', 'This library was saved by a newer version of Writing Studio (storage format ' + r.control.schema +
            '). This version understands format ' + SCHEMA + ', so it will not open it. Reload to get the latest version.');
        }
        var records = {
          meta: r.library,
          books: r.bookKeys.map(function (k, i) { return { key: k, value: r.books[i] }; }),
          chapters: r.chapterKeys.map(function (k, i) { return { key: k, value: r.chapters[i] }; })
        };
        var lib;
        try { lib = Store.join(records); }
        catch (e) { throw named('CorruptError', e.message); }
        var orphans = Store.orphansOf(records);
        if (orphans.length) self.warnings.push(orphans.length + ' stored record(s) belong to nothing and were ignored.');
        shadow = Store.shadowOf(lib);
        gen = r.control.gen;
        return lib;
      });
    };

    /* Make storage equal `library`. Resolves only after the transaction has
       completed; rejects, with nothing changed, otherwise. */
    self.save = function (library) {
      if (stale) return Promise.reject(named('StaleError', 'This tab was closed off from the library by another one. Reload it.'));
      var d;
      try { d = Store.diff(shadow, library); } catch (e) { return Promise.reject(e); }
      var firstSave = shadow === null;
      if (!firstSave && !d.puts.length && !d.deletes.length) {
        return Promise.resolve({ puts: 0, deletes: 0, bytes: 0, ms: 0, gen: gen, skipped: true });
      }

      return new Promise(function (resolve, reject) {
        var t0 = Date.now();
        var failure = null;
        var tx;
        try { tx = conn.transaction(STORES, 'readwrite'); } catch (e) { reject(e); return; }
        var nextGen = gen + 1;

        tx.oncomplete = function () {
          shadow = d.next;                         // adopted only now
          gen = nextGen;
          self.lastCommit = { puts: d.stats.puts, deletes: d.stats.deletes, bytes: d.stats.bytes, ms: Date.now() - t0, gen: gen };
          resolve(self.lastCommit);
        };
        tx.onabort = function () { reject(failure || tx.error || named('AbortError', 'The write was aborted.')); };
        tx.onerror = function (e) { if (!failure && e.target && e.target.error) failure = e.target.error; };

        function fail(err) { failure = failure || err; try { tx.abort(); } catch (e) { /* already finished */ } }

        var ctl = tx.objectStore('meta').get('control');
        ctl.onsuccess = function () {
          var c = ctl.result, stored = c ? c.gen : 0;
          if (c && c.schema > SCHEMA) { fail(named('NewerSchemaError', 'This library was saved by a newer version of Writing Studio.')); return; }
          if (stored !== gen) {
            fail(named('ConflictError', 'This library was changed in another tab or window since this one loaded it, so this save was refused rather than overwrite that work.'));
            return;
          }
          var ops = d.deletes.map(function (x) { return { del: true, store: x.store, key: x.key }; })
            .concat(d.puts.map(function (x) { return { store: x.store, key: x.key, value: x.value }; }));
          var i = 0;
          // One request in flight at a time: the transaction stays open and
          // atomic, but never holds more than one chapter being copied.
          function step() {
            try {
              if (i >= ops.length) {
                tx.objectStore('meta').put({ schema: SCHEMA, gen: nextGen, updatedAt: Date.now() }, 'control');
                return;
              }
              var op = ops[i++], store = tx.objectStore(op.store);
              var req = op.del ? store.delete(op.key) : store.put(op.value, op.key);
              req.onsuccess = step;
            } catch (e) { fail(e); }
          }
          step();
        };
      });
    };

    self.close = function () { if (conn) { conn.close(); conn = null; } };
    return self;
  }

  return { NAME: DB_NAME, SCHEMA: SCHEMA, available: available, exists: exists, create: create };
}));
