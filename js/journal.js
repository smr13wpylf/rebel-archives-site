/* Import-session journal (D-023): a small record of what an automatic import is doing and has done, kept in its OWN
   IndexedDB database so the library's database is never touched and a journal failure cannot corrupt it. Records come
   from RebelBatch.journalRecord and hold names, fingerprints and ids, never manuscript text. Every write resolves only
   at the transaction's oncomplete. */
(function (root) {
  'use strict';
  var DB_NAME = 'rebelArchivesImports', STORE = 'sessions', KEEP_FINAL = 30;
  var opening = null;

  function open() {
    if (opening) return opening;
    opening = new Promise(function (resolve, reject) {
      if (!root.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
      var req;
      try { req = root.indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE, { keyPath: 'id' }); };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () { db.close(); opening = null; };
        resolve(db);
      };
      req.onerror = function () { reject(req.error || new Error('could not open')); };
      req.onblocked = function () { reject(new Error('blocked')); };
    });
    opening.catch(function () { opening = null; });
    return opening;
  }

  function run(mode, work) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, mode), out;
        try { out = work(tx.objectStore(STORE)); } catch (e) { reject(e); return; }
        tx.oncomplete = function () { resolve(out && out.result !== undefined ? out.result : undefined); };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error('aborted')); };
      });
    });
  }

  function put(record) { return run('readwrite', function (s) { s.put(record); }); }
  function get(id) { return run('readonly', function (s) { return s.get(id); }); }
  function list() {
    return run('readonly', function (s) { return s.getAll(); }).then(function (all) {
      return (all || []).sort(function (a, b) { return (b.startedAt || 0) - (a.startedAt || 0); });
    });
  }
  /* Read without creating: opening the database would create it for everyone who has never used automatic import
     (and the library page reads it at every start). Where the browser cannot list databases, fall back to list(). */
  function peek() {
    if (!root.indexedDB || typeof root.indexedDB.databases !== 'function') return list();
    return root.indexedDB.databases().then(function (all) {
      return all.some(function (d) { return d.name === DB_NAME; }) ? list() : [];
    }, list);
  }
  function remove(id) { return run('readwrite', function (s) { s.delete(id); }); }

  /* Keep the newest KEEP_FINAL finished sessions; an unfinished one is never pruned. */
  function prune(isFinal) {
    return list().then(function (all) {
      var gone = all.filter(function (r) { return isFinal(r); }).slice(KEEP_FINAL);
      return Promise.all(gone.map(function (r) { return remove(r.id); }));
    });
  }

  root.RebelJournal = { available: function () { return open().then(function () { return true; }, function () { return false; }); }, put: put, get: get, list: list, peek: peek, remove: remove, prune: prune };
})(typeof window !== 'undefined' ? window : this);
