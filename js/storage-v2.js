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

   D-025 P1 (generation-aware reader; nothing here writes a pointer, activates a
   generation or changes what an existing library looks like on disk):

   - The database name is a parameter. `rebelArchives2` is the ANCHOR: its `control`
     record may (after an approved activation, which does not exist yet) say
     {schema:2, active:"<generation database>"}. A build that understands that opens the
     named generation instead; an older build refuses schema 2 (NewerSchemaError).
   - A generation database has the same layout as the anchor, so the save path is the
     same code. It is opened only if it exists (never created by looking), complete
     (has `library` and `control`), and not retired (`control.retiredTo`).
   - A save preserves every field of the stored `control` it did not mean to change, so
     a pointer is never dropped by an ordinary save. For today's libraries (schema 1,
     no pointer) the record written is exactly what it always was.
   - A tab bound to a database that has been superseded (the anchor after a switch, or
     a generation after its retire marker) is refused with RetiredError.
   ============================================================ */
(function (root, factory) {
  root.RebelStorageV2 = factory(root.RebelStore);
}(typeof self !== 'undefined' ? self : this, function (Store) {
  'use strict';

  var DB_NAME = 'rebelArchives2';
  var SCHEMA = 1;                      // the record layout this build reads and writes inside a library database
  var ANCHOR_SCHEMA = 2;               // the highest control.schema it understands: 2 = the anchor names an active generation
  var STORES = ['meta', 'books', 'chapters'];

  function named(name, message, extra) {
    var e = new Error(message);
    e.name = name;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  /* Generation databases are named after their anchor: "<anchor>-g<id>". */
  function generationName(anchor, id) { return (anchor || DB_NAME) + '-g' + id; }
  function isGenerationName(anchor, name) {
    var a = anchor || DB_NAME;
    return typeof name === 'string' && name.length > a.length + 2 && name.slice(0, a.length + 2) === a + '-g' && /^[a-z0-9]+$/.test(name.slice(a.length + 2));
  }

  function available() { return typeof indexedDB !== 'undefined' && !!indexedDB && !!Store; }

  /* Whether the new database exists, WITHOUT creating it. null = this browser
     cannot say (older Safari), in which case only the person's own setting is known. */
  function exists(name) {
    if (!available()) return Promise.resolve(false);
    if (typeof indexedDB.databases !== 'function') return Promise.resolve(null);
    return indexedDB.databases().then(function (list) {
      return list.some(function (d) { return d.name === (name || DB_NAME); });
    }, function () { return null; });
  }

  /* Open a library database. With {create:false} a database that is not there is NOT created (indexedDB.open would
     create an empty one): the version-change that would create it is aborted, which leaves nothing behind, and the
     caller gets MissingDatabaseError. */
  function openDatabase(name, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var req, missing = false;
      try { req = indexedDB.open(name, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function (ev) {
        if (opts.create === false && ev.oldVersion === 0) {
          missing = true;
          try { req.transaction.abort(); } catch (e) { /* already ending */ }
          return;
        }
        STORES.forEach(function (n) { if (!req.result.objectStoreNames.contains(n)) req.result.createObjectStore(n); });
      };
      req.onsuccess = function () {
        var c = req.result;
        // Another tab wants to upgrade or delete the database: get out of its way.
        c.onversionchange = function () { c.close(); if (opts.onStale) opts.onStale(); };
        resolve(c);
      };
      req.onerror = function () {
        if (missing) reject(named('MissingDatabaseError', 'The database ' + name + ' does not exist.', { database: name }));
        else reject(req.error || named('OpenError', 'The new storage could not be opened.'));
      };
      req.onblocked = function () { /* an older connection elsewhere will close itself */ };
    });
  }

  /* The two small records that say what a database is: its library record and its control record (either may be absent). */
  function readHeader(conn) {
    return new Promise(function (resolve, reject) {
      var tx = conn.transaction(['meta'], 'readonly'), out = {};
      tx.objectStore('meta').get('library').onsuccess = function (e) { out.library = e.target.result; };
      tx.objectStore('meta').get('control').onsuccess = function (e) { out.control = e.target.result; };
      tx.oncomplete = function () { resolve(out); };
      tx.onerror = tx.onabort = function () { reject(tx.error || named('ReadError', 'The new storage could not be read.')); };
    });
  }

  function shallowCopy(o) { var out = {}; Object.keys(o).forEach(function (k) { out[k] = o[k]; }); return out; }

  /* options (all optional; with none this is exactly the storage of D-017):
       anchor    the anchor database's name (default rebelArchives2). Tests give isolated names.
       target    bind straight to this database and do not follow the anchor's pointer: how a generation is staged into,
                 verified, or inspected. It is opened only if it exists, unless createIfMissing is true.
       createIfMissing   with `target`: create the database (staging only).                                              */
  function create(options) {
    options = options || {};
    var anchorName = options.anchor || DB_NAME;
    var conn = null;
    var shadow = null;                  // what is stored, as of the last completed save
    var gen = 0;                        // the write generation this instance last saw
    var stale = false;
    var bound = null;                   // the database this instance reads and writes
    var readOnly = null;                // set when the library may be read but not written, with the reason
    var self = { name: 'v2', lastCommit: null, warnings: [], onStale: null, anchor: anchorName, database: null, via: null, control: null };

    function markStale() { stale = true; if (self.onStale) self.onStale(); }

    /* Which database holds the library: the anchor itself (every library today), the generation the anchor's pointer names,
       or an explicit target. Opens it; resolves { name, conn, via, control, library }. */
    function resolve() {
      if (options.target) {
        return openDatabase(options.target, { create: !!options.createIfMissing || options.target === anchorName, onStale: markStale }).then(function (c) {
          return readHeader(c).then(function (h) { return { name: options.target, conn: c, via: 'target', control: h.control, library: h.library }; });
        });
      }
      return openDatabase(anchorName, { create: true, onStale: markStale }).then(function (c) {
        return readHeader(c).then(function (h) {
          var ctl = h.control;
          if (ctl && ctl.schema > ANCHOR_SCHEMA) {
            c.close();
            throw named('NewerSchemaError', 'This library was saved by a newer version of Writing Studio (storage format ' + ctl.schema +
              '). This version understands format ' + ANCHOR_SCHEMA + ', so it will not open it. Reload to get the latest version.');
          }
          if (!ctl || !(ctl.schema >= 2)) return { name: anchorName, conn: c, via: 'anchor', control: ctl, library: h.library };
          // schema 2: the anchor is a pointer
          if (typeof ctl.active !== 'string' || !ctl.active) {
            c.close();
            throw named('CorruptError', 'The storage says its library moved but not where to (the pointer is missing).');
          }
          if (ctl.active === anchorName) return { name: anchorName, conn: c, via: 'anchor', control: ctl, library: h.library, pointer: ctl };
          c.close();
          return openDatabase(ctl.active, { create: false, onStale: markStale }).then(function (g) {
            return readHeader(g).then(function (gh) {
              if (!gh.control || !gh.library) {
                g.close();
                throw named('IncompleteGenerationError', 'The library this browser\'s storage points to (' + ctl.active + ') is incomplete. Nothing has been changed or deleted.', { database: ctl.active });
              }
              return { name: ctl.active, conn: g, via: 'pointer', control: gh.control, library: gh.library, pointer: ctl };
            });
          }, function (e) {
            if (e && e.name === 'MissingDatabaseError') throw named('MissingGenerationError', 'The library this browser\'s storage points to (' + ctl.active + ') is missing. Nothing has been changed or deleted.', { database: ctl.active });
            throw e;
          });
        });
      });
    }

    /* Resolves to the library, or null when nothing has been saved here yet. */
    self.load = function () {
      return resolve().then(function (r) {
        bound = r.name; conn = r.conn; self.database = r.name; self.via = r.via; self.control = r.control || null;
        var c = r.control;
        if (c && r.name !== anchorName && c.schema > SCHEMA && !c.retiredTo) {
          conn.close(); conn = null;
          throw named('NewerSchemaError', 'This library was saved by a newer version of Writing Studio (storage format ' + c.schema + ').');
        }
        // A generation that has been marked as replaced while the pointer still names it: an activation was interrupted
        // between its two steps. It can be read; nothing can be written to it until that is settled.
        if (c && c.retiredTo && r.name !== anchorName) readOnly = { reason: 'activation-interrupted', to: c.retiredTo };
        return new Promise(function (resolveRead, reject) {
          var tx = conn.transaction(STORES, 'readonly');
          var meta = tx.objectStore('meta'), books = tx.objectStore('books'), chapters = tx.objectStore('chapters');
          var out = {};
          meta.get('library').onsuccess = function (e) { out.library = e.target.result; };
          meta.get('control').onsuccess = function (e) { out.control = e.target.result; };
          books.getAll().onsuccess = function (e) { out.books = e.target.result; };
          books.getAllKeys().onsuccess = function (e) { out.bookKeys = e.target.result; };
          chapters.getAll().onsuccess = function (e) { out.chapters = e.target.result; };
          chapters.getAllKeys().onsuccess = function (e) { out.chapterKeys = e.target.result; };
          tx.oncomplete = function () { resolveRead(out); };
          tx.onerror = tx.onabort = function () { reject(tx.error || new Error('The new storage could not be read.')); };
        });
      }).then(function (r) {
        if (!r.library && !r.control) { shadow = null; gen = 0; return null; }       // nothing saved yet
        if (!r.library || !r.control) throw named('CorruptError', 'The new storage is incomplete (a record is missing).');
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
        self.control = r.control;
        return lib;
      });
    };

    /* Whether a save may go ahead, judged from the control record read INSIDE the save's own transaction. */
    function refusal(c) {
      if (!c) return null;
      if (c.schema > ANCHOR_SCHEMA) return named('NewerSchemaError', 'This library was saved by a newer version of Writing Studio.');
      if (bound === anchorName) {
        // The anchor after a switch: this tab is looking at the superseded library.
        if (c.schema >= 2 && typeof c.active === 'string' && c.active && c.active !== anchorName) {
          return named('RetiredError', 'This library was replaced by another one in this browser, so this save was refused rather than write into the old one. Reload this tab.', { to: c.active });
        }
        return null;
      }
      if (c.retiredTo) return named('RetiredError', 'This library was replaced by another one in this browser, so this save was refused rather than write into the old one. Reload this tab.', { to: c.retiredTo });
      if (c.schema > SCHEMA) return named('NewerSchemaError', 'This library was saved by a newer version of Writing Studio.');
      return null;
    }

    /* Make storage equal `library`. Resolves only after the transaction has
       completed; rejects, with nothing changed, otherwise. */
    self.save = function (library) {
      if (stale) return Promise.reject(named('StaleError', 'This tab was closed off from the library by another one. Reload it.'));
      if (readOnly) return Promise.reject(named('RetiredError', 'This library is waiting for an interrupted switch to be settled, so it cannot be changed. Nothing has been lost.', { to: readOnly.to }));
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
        var written = null;

        tx.oncomplete = function () {
          shadow = d.next;                         // adopted only now
          gen = nextGen;
          if (written) self.control = written;
          self.lastCommit = { puts: d.stats.puts, deletes: d.stats.deletes, bytes: d.stats.bytes, ms: Date.now() - t0, gen: gen };
          resolve(self.lastCommit);
        };
        tx.onabort = function () { reject(failure || tx.error || named('AbortError', 'The write was aborted.')); };
        tx.onerror = function (e) { if (!failure && e.target && e.target.error) failure = e.target.error; };

        function fail(err) { failure = failure || err; try { tx.abort(); } catch (e) { /* already finished */ } }

        var ctl = tx.objectStore('meta').get('control');
        ctl.onsuccess = function () {
          var c = ctl.result, stored = c ? c.gen : 0;
          var refused = refusal(c);
          if (refused) { fail(refused); return; }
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
                // Every field of the stored control that this save did not mean to change is kept (a pointer, a marker); for
                // a library without any it is the same {schema, gen, updatedAt} as ever.
                var next = c ? shallowCopy(c) : { schema: SCHEMA };
                next.gen = nextGen; next.updatedAt = Date.now();
                written = next;
                tx.objectStore('meta').put(next, 'control');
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

    /* Where this instance is bound, as of its last load: for notices and tests. */
    self.where = function () { return { anchor: anchorName, database: bound, via: self.via, readOnly: readOnly, control: self.control }; };

    self.close = function () { if (conn) { conn.close(); conn = null; } };
    return self;
  }

  return {
    NAME: DB_NAME, SCHEMA: SCHEMA, ANCHOR_SCHEMA: ANCHOR_SCHEMA, STORES: STORES,
    available: available, exists: exists, create: create,
    openDatabase: openDatabase, readHeader: readHeader, named: named, generationName: generationName, isGenerationName: isGenerationName
  };
}));
