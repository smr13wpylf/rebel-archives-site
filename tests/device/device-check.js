/* Synthetic checks of the new storage, run in the browser under test.
   Everything lives in databases named below; "Delete" removes them. */
(function () {
  'use strict';
  var PROBE_DB = 'ws-device-probe', V2_DB = 'rebelArchives2';
  var rows = document.getElementById('rows'), out = document.getElementById('out');
  // toolVersion 2 adds: read-back verification and timing of every single-record probe, exact browser identity,
  // the original storage's whole-library cost at the chosen size, and an optional limit finder.
  var report = { toolVersion: 2, when: new Date().toISOString(), agent: navigator.userAgent, results: [] };

  function line(status, name, detail) {
    report.results.push({ status: status, name: name, detail: detail || '' });
    var tr = document.createElement('tr');
    [['', name], [status, status.toUpperCase()], ['info', detail || '']].forEach(function (c, i) {
      var td = document.createElement('td'); td.textContent = c[1]; if (i === 1) td.className = c[0]; if (i === 2) td.className = 'info'; tr.appendChild(td);
    });
    rows.appendChild(tr);
    out.value = JSON.stringify(report, null, 2);
  }
  function mb(n) { return (n / 1e6).toFixed(1) + ' MB'; }
  function deleteDb(name) { return new Promise(function (res) { var r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = function () { res(); }; }); }
  function usage() { return (navigator.storage && navigator.storage.estimate) ? navigator.storage.estimate().then(function (e) { return e; }, function () { return null; }) : Promise.resolve(null); }
  function timed(fn) { var t = performance.now(); return Promise.resolve(fn()).then(function (v) { return { ms: Math.round(performance.now() - t), value: v }; }); }

  /* One value of `bytes` characters in one record: how big can a single record be here?
     Reports how long it took and whether reading it back returns every character, because a
     write that "completes" but cannot be read back would be worse than a refusal. */
  function probeSingleRecord(bytes) {
    return new Promise(function (resolve) {
      var t0 = performance.now();
      var open = indexedDB.open(PROBE_DB, 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('s'); };
      open.onerror = function () { resolve({ ok: false, text: 'could not open: ' + (open.error && open.error.name) }); };
      open.onsuccess = function () {
        var db = open.result, value = 'x'.repeat(bytes), done = false;
        function end(r) { if (done) return; done = true; db.close(); resolve(r); }
        try {
          var tx = db.transaction('s', 'readwrite'); tx.objectStore('s').put({ v: value }, 'k');
          tx.oncomplete = function () {
            var wrote = Math.round(performance.now() - t0);
            var t1 = performance.now(), rd = db.transaction('s', 'readonly').objectStore('s').get('k');
            rd.onsuccess = function () {
              var back = rd.result && rd.result.v, good = typeof back === 'string' && back.length === bytes;
              end({ ok: good, wroteMs: wrote, readMs: Math.round(performance.now() - t1), text: good ? 'saved in ' + wrote + ' ms, read back in full in ' + Math.round(performance.now() - t1) + ' ms' : 'WRITE COMPLETED BUT READ-BACK WAS WRONG (' + (back ? back.length : 'nothing') + ' of ' + bytes + ')' });
            };
            rd.onerror = function () { end({ ok: false, text: 'saved, but reading it back failed: ' + (rd.error && rd.error.name) }); };
          };
          tx.onabort = function () { end({ ok: false, refused: true, text: (tx.error && tx.error.name) + ': ' + (tx.error && tx.error.message || '').slice(0, 140) }); };
        } catch (e) { end({ ok: false, refused: true, text: 'threw ' + e.name + ': ' + String(e.message).slice(0, 140) }); }
      };
    });
  }

  /* Whole-library-as-one-record, the way the ORIGINAL storage works, at the chosen size:
     first save, read, and the cost of one small edit (which rewrites everything). */
  function originalStorageCost(lib) {
    function put(db, v) { return new Promise(function (res, rej) { var t = performance.now(), tx = db.transaction('s', 'readwrite'); tx.objectStore('s').put(v, 'db'); tx.oncomplete = function () { res(Math.round(performance.now() - t)); }; tx.onabort = function () { rej(tx.error); }; }); }
    function get(db) { return new Promise(function (res, rej) { var t = performance.now(), r = db.transaction('s', 'readonly').objectStore('s').get('db'); r.onsuccess = function () { res({ ms: Math.round(performance.now() - t), v: r.result }); }; r.onerror = function () { rej(r.error); }; }); }
    return new Promise(function (resolve, reject) {
      var open = indexedDB.open(PROBE_DB, 1);
      open.onupgradeneeded = function () { if (!open.result.objectStoreNames.contains('s')) open.result.createObjectStore('s'); };
      open.onerror = function () { reject(open.error); };
      open.onsuccess = function () {
        var db = open.result, out = {};
        put(db, lib).then(function (ms) { out.saveMs = ms; return get(db); })
          .then(function (r) { out.loadMs = r.ms; out.intact = r.v && r.v.books.length === lib.books.length; lib.books[0].chapters[1].content += '<p>one edit</p>'; return put(db, lib); })
          .then(function (ms) { out.editMs = ms; db.close(); resolve(out); }, function (e) { db.close(); resolve({ refused: (e && e.name) + ': ' + (e && e.message || '').slice(0, 140) }); });
      };
    });
  }

  /* Finds, to the nearest megabyte, the largest single record this browser will take. Memory-hungry:
     only on request. Stops at 400 MB. */
  function findLimit(update) {
    var lo = 0, hi = null, n = 100e6;
    function step() {
      if (hi !== null && hi - lo <= 1e6) return Promise.resolve({ lo: lo, hi: hi });
      if (hi === null && n > 400e6) return Promise.resolve({ lo: lo, hi: null });
      var probeAt = hi === null ? n : Math.round((lo + hi) / 2);
      update('trying ' + mb(probeAt) + '…');
      return probeSingleRecord(probeAt).then(function (r) {
        if (r.ok) { lo = probeAt; if (hi === null) n = Math.round(n * 1.25); } else hi = probeAt;
        return deleteDb(PROBE_DB).then(step);
      });
    }
    return step();
  }

  function run() {
    rows.innerHTML = ''; report.results = []; report.sizeMB = Number(document.getElementById('size').value);
    var size = report.sizeMB, chaptersPerBook = 6, bytes = 253000;
    var books = Math.max(1, Math.round(size * 1e6 / (chaptersPerBook * bytes)));
    var state = {};

    return Promise.resolve()
      .then(function () { return usage(); })
      .then(function (u) {
        line('info', 'Browser', navigator.userAgent);
        var uad = navigator.userAgentData;
        line('info', 'Exact identity', (uad ? 'brands ' + uad.brands.map(function (b) { return b.brand + ' ' + b.version; }).join(', ') + '; platform ' + uad.platform + '; mobile ' + uad.mobile : 'userAgentData not available') + '; navigator.platform ' + navigator.platform);
        report.identity = uad ? { brands: uad.brands, platform: uad.platform, mobile: uad.mobile } : null;
        line('info', 'Secure context / service worker', (window.isSecureContext ? 'secure' : 'not secure (plain HTTP: expected on a LAN address)') + ' / ' + ('serviceWorker' in navigator));
        line('info', 'Storage estimate', u ? 'usage ' + mb(u.usage) + ', quota ' + mb(u.quota) : 'not available');
        line(typeof indexedDB.databases === 'function' ? 'pass' : 'fail', 'indexedDB.databases() is available', 'the new storage needs it to avoid creating a database by accident');
        line(typeof structuredClone === 'function' ? 'pass' : 'info', 'structuredClone', typeof structuredClone === 'function' ? '' : 'missing: falls back to JSON copies');
        return navigator.storage && navigator.storage.persisted ? navigator.storage.persisted() : null;
      })
      .then(function (p) { line('info', 'Storage marked persistent', String(p)); })

      // 1. where does a SINGLE record stop working here? (what the original storage depends on)
      .then(function () {
        var sizes = [25e6, 60e6, 100e6, 130e6, 140e6, 170e6].filter(function (n) { return n <= Math.max(size, 60) * 1.2e6 + 40e6; });
        return sizes.reduce(function (chain, n) {
          return chain.then(function () {
            return probeSingleRecord(n).then(function (r) {
              state.singleOk = r.ok ? n : state.singleOk;
              line('info', 'One single record of ' + mb(n), r.ok ? r.text : (r.refused ? 'REFUSED — ' : '') + r.text);
              return deleteDb(PROBE_DB);
            });
          });
        }, Promise.resolve());
      })
      .then(function () { return deleteDb(PROBE_DB); })

      // 2. the new storage at the chosen size
      .then(function () { return deleteDb(V2_DB); })
      .then(function () {
        var lib = ScaleLibrary.make({ tag: 'D', books: books, chapters: chaptersPerBook, bytes: bytes, seed: 3 });
        state.lib = lib; state.records = 1 + books + books * chaptersPerBook;
        var s = RebelStorageV2.create(); state.s = s;
        return timed(function () { return s.load().then(function () { return s.save(lib); }); });
      })
      .then(function (r) {
        line(r.value.puts === state.records ? 'pass' : 'fail', 'First save of ' + mb(ScaleLibrary.sizeOf(state.lib)), r.ms + ' ms, ' + r.value.puts + ' records in one transaction');
        state.s.close();
        var s2 = RebelStorageV2.create(); state.s2 = s2;
        return timed(function () { return s2.load(); });
      })
      .then(function (r) {
        var back = r.value, same = back && JSON.stringify(back).length === JSON.stringify(state.lib).length && back.books.length === state.lib.books.length;
        line(same ? 'pass' : 'fail', 'Reload and rebuild the library', r.ms + ' ms; ' + (back ? back.books.length : 0) + ' books');
        state.back = back;
        back.books[0].chapters[1].content += '<p>one edit</p>';
        return timed(function () { return state.s2.save(back); });
      })
      .then(function (r) {
        line(r.value.puts >= 1 && r.value.puts <= 3 ? 'pass' : 'fail', 'One edit', r.ms + ' ms; wrote ' + r.value.puts + ' records (' + mb(r.value.bytes) + '), not the whole library');
        return usage();
      })
      .then(function (u) { if (u) line('info', 'Storage used now', mb(u.usage) + ' of ' + mb(u.quota)); })

      // 3. a save that fails part-way changes nothing
      .then(function () {
        var s2 = state.s2, lib = state.back, before = JSON.stringify(lib.books[1].chapters[0].content.length);
        lib.books[1].chapters[0].content += '<p>will be aborted</p>'; lib.books[2].chapters[0].content += '<p>will be aborted</p>';
        var orig = IDBObjectStore.prototype.put, n = 0;
        IDBObjectStore.prototype.put = function () { var r = orig.apply(this, arguments); if (n++ === 1) this.transaction.abort(); return r; };
        return s2.save(lib).then(function () { return 'saved?!'; }, function (e) { return 'refused'; })
          .then(function (outcome) { IDBObjectStore.prototype.put = orig; return outcome; });
      })
      .then(function (outcome) {
        state.abortOutcome = outcome;
        var fresh = RebelStorageV2.create();
        return fresh.load().then(function (lib) {
          var clean = lib.books[1].chapters[0].content.indexOf('will be aborted') === -1 && lib.books[2].chapters[0].content.indexOf('will be aborted') === -1;
          line(outcome === 'refused' && clean ? 'pass' : 'fail', 'A save aborted part-way', outcome + '; nothing from it is visible after reload');
          fresh.close();
        });
      })

      // 4. two instances: the second must be refused, not overwrite
      .then(function () {
        var a = RebelStorageV2.create(), b = RebelStorageV2.create();
        return a.load().then(function (la) { return b.load().then(function (lb) { return { a: a, b: b, la: la, lb: lb }; }); }).then(function (x) {
          x.la.books[0].title += ' A'; x.lb.books[0].title += ' B';
          return x.a.save(x.la).then(function () { return x.b.save(x.lb).then(function () { return 'overwrote!'; }, function (e) { return e.name; }); })
            .then(function (r) { line(r === 'ConflictError' ? 'pass' : 'fail', 'Two tabs saving', 'second save: ' + r); x.a.close(); x.b.close(); });
        });
      })

      // 5. what the ORIGINAL storage would cost at this size, for comparison with the rows above
      .then(function () { return deleteDb(PROBE_DB); })
      .then(function () { return originalStorageCost(state.lib); })
      .then(function (c) {
        line('info', 'Original storage shape: the whole ' + mb(ScaleLibrary.sizeOf(state.lib)) + ' library as ONE record',
          c.refused ? 'REFUSED — ' + c.refused : 'first save ' + c.saveMs + ' ms; load ' + c.loadMs + ' ms; one small edit rewrites it all: ' + c.editMs + ' ms' + (c.intact ? '' : '; READ-BACK DID NOT MATCH'));
        if (c.saveMs !== undefined && c.intact === false) report.results[report.results.length - 1].status = 'fail';
      })
      .then(function () { return deleteDb(PROBE_DB); })
      .then(function () { return deleteDb(V2_DB); })
      .then(function () { line('info', 'Finished', 'test data deleted'); })
      .catch(function (e) { line('fail', 'The check stopped', (e && e.name) + ': ' + (e && e.message)); });
  }

  document.getElementById('run').onclick = function () { this.disabled = true; var b = this; run().then(function () { b.disabled = false; }); };
  document.getElementById('limit').onclick = function () {
    var b = this; b.disabled = true; var note = document.getElementById('limitnote');
    findLimit(function (m) { note.textContent = m; }).then(function (r) {
      var msg = r.hi === null ? 'no limit found up to ' + mb(r.lo) + ' (stopped at 400 MB)' : 'largest single record that saved: about ' + mb(r.lo) + '; refused at ' + mb(r.hi);
      note.textContent = msg; line('info', 'Single-record limit search', msg); b.disabled = false;
    });
  };
  document.getElementById('wipe').onclick = function () { Promise.all([deleteDb(PROBE_DB), deleteDb(V2_DB)]).then(function () { line('info', 'Deleted', 'test data removed'); }); };
  document.getElementById('copy').onclick = function () { out.select(); try { document.execCommand('copy'); } catch (e) { /* select-all is enough */ } };
  window.__deviceCheck = { run: run, report: report };
})();
