/* REFERENCE implementation of D-025's staging and switch protocol, for tests only. It is NOT part of the app and NOT published
   (nothing under tests/ is): P1 ships the reader, the lock and the instruments, and deliberately no code that activates a
   generation. P2 will build the real thing; this exists so the protocol's one hard property can be PROVEN against the real
   storage module today:

     The check that nothing changed since the copy was verified, and the write that makes every other tab refuse to save, are
     the SAME IndexedDB transaction. No write can fall between them, because IndexedDB runs two read-write transactions that
     share an object store one after the other. Every earlier check is advisory; this one is the guarantee.

   Evaluated inside the page (so it uses the page's RebelStorageV2, RebelGenerations and RebelStore):
       page.evaluate(fs.readFileSync('tests/lib/activation-reference.js', 'utf8'))   →  window.ActivationRef                    */
(function () {
  var V2 = window.RebelStorageV2, G = window.RebelGenerations, Store = window.RebelStore;

  function refused(code, message, extra) { var e = new Error(message); e.name = 'ActivationRefused'; e.code = code; if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; }); return e; }

  /* One small transaction on `dbName`'s meta store. `body(meta, done, abort)` runs inside it. Resolves with what done() was given. */
  function metaTx(dbName, body) {
    return V2.openDatabase(dbName, { create: false }).then(function (c) {
      return new Promise(function (resolve, reject) {
        var t = c.transaction(['meta'], 'readwrite'), out, finished = false;
        t.oncomplete = function () { c.close(); resolve(out); };
        t.onabort = function () { c.close(); reject(out && out.error ? out.error : (t.error || new Error('aborted'))); };
        body(t.objectStore('meta'), function (v) { out = v; }, function (err) { out = { error: err }; try { t.abort(); } catch (e) { /* ended */ } });
      });
    });
  }

  /* Step 3, stage: write `library` into a NEW generation database through the real record layout, in bounded transactions,
     with its `library` and `control` records LAST: a generation without its control is by definition incomplete. */
  function stage(anchor, genName, library, o) {
    o = o || {};
    var parts = Store.split(library), perTx = o.perTx || 8, pause = o.pause || 0;
    return V2.openDatabase(genName, { create: true }).then(function (c) {
      var units = [];
      parts.books.forEach(function (b) { units.push({ s: 'books', k: b.key, v: b.value }); });
      parts.chapters.forEach(function (ch) { units.push({ s: 'chapters', k: ch.key, v: ch.value }); });
      function batch(i) {
        if (i >= units.length) return Promise.resolve();
        return new Promise(function (res, rej) {
          var t = c.transaction(['books', 'chapters'], 'readwrite');
          units.slice(i, i + perTx).forEach(function (u) { t.objectStore(u.s).put(u.v, u.k); });
          t.oncomplete = res; t.onabort = function () { rej(t.error); };
        }).then(function () { return pause ? new Promise(function (r) { setTimeout(r, pause); }) : null; }).then(function () { if (o.onBatch) o.onBatch(i); return batch(i + perTx); });
      }
      return batch(0).then(function () {
        return new Promise(function (res, rej) {
          var t = c.transaction(['meta'], 'readwrite');
          t.objectStore('meta').put(parts.meta, 'library');
          t.objectStore('meta').put({ schema: 1, gen: 1, updatedAt: Date.now(), generation: { created: Date.now(), from: o.from || null } }, 'control');
          t.oncomplete = res; t.onabort = function () { rej(t.error); };
        });
      }).then(function () { c.close(); return { books: parts.books.length, chapters: parts.chapters.length }; }, function (e) { c.close(); throw e; });
    });
  }

  /* Step 4, verify from storage: load the generation with the REAL reader and compare it, structurally and in key order, with
     what it should hold. Returns { ok, bad:[…] }. */
  function verify(anchor, genName, expected) {
    var s = V2.create({ anchor: anchor, target: genName });
    return s.load().then(function (lib) {
      s.close();
      var ok = JSON.stringify(lib) === JSON.stringify(expected);
      return { ok: ok, books: lib ? lib.books.length : 0, gen: s.control && s.control.gen };
    });
  }

  /* The generation of whichever database currently holds the library, as the reader sees it (the number a plan records). */
  function readGen(dbName) {
    return V2.openDatabase(dbName, { create: false }).then(function (c) {
      return V2.readHeader(c).then(function (h) { c.close(); return h.control ? h.control.gen : 0; });
    });
  }

  /* Step 6, FIRST switch (the library being replaced lives in the anchor itself): ONE transaction on the anchor.
     Inside it: the library's write generation is still the one the plan was made against, the pointer is still unset, and the
     operation record is still ours. Then the pointer, gen+1 and schema 2 are written. Any save to the old library after this
     reads schema 2 + a pointer elsewhere and is refused; any save before it moved gen and makes THIS refuse. */
  function activateFirst(anchor, plan) {
    return metaTx(anchor, function (meta, done, abort) {
      meta.get('control').onsuccess = function (e1) {
        var c = e1.target.result;
        meta.get('op').onsuccess = function (e2) {
          var op = e2.target.result;
          if (!c) return abort(refused('no-library', 'There is no library here to replace.'));
          if (c.schema >= 2) return abort(refused('already-switched', 'The library was already switched by something else.'));
          if (c.gen !== plan.expectedGen) return abort(refused('library-changed', 'The library changed after this copy was checked (write generation ' + c.gen + ', checked against ' + plan.expectedGen + '). Nothing was switched.', { found: c.gen, expected: plan.expectedGen }));
          if (!op || op.id !== plan.opId) return abort(refused('lock-lost', 'This operation no longer holds the lock.'));
          var next = {}; Object.keys(c).forEach(function (k) { next[k] = c[k]; });
          next.schema = 2; next.gen = c.gen + 1; next.updatedAt = Date.now(); next.active = plan.genName; next.previous = anchor;
          meta.put(next, 'control');
          done({ switched: true, gen: next.gen });
        };
      };
    });
  }

  /* Step 6, LATER switch (the library lives in generation `from`, which the pointer names). Transaction A fences `from`: the
     expected write generation is checked and the retire marker written in the same transaction, so after A nothing can write
     there and nothing written before A is missed by the check. Transaction B moves the pointer, checking inside it that the
     pointer still names `from` and the operation is still ours. A crash between A and B is a state the reader and inspect() know. */
  function retire(from, plan) {
    return metaTx(from, function (meta, done, abort) {
      meta.get('control').onsuccess = function (e) {
        var c = e.target.result;
        if (!c) return abort(refused('no-library', 'There is no library here to retire.'));
        if (c.retiredTo) return abort(refused('already-retired', 'This library is already marked as replaced.'));
        if (c.gen !== plan.expectedGen) return abort(refused('library-changed', 'The library changed after this copy was checked (write generation ' + c.gen + ', checked against ' + plan.expectedGen + '). Nothing was switched.', { found: c.gen, expected: plan.expectedGen }));
        var next = {}; Object.keys(c).forEach(function (k) { next[k] = c[k]; });
        next.schema = 2; next.gen = c.gen + 1; next.updatedAt = Date.now(); next.retiredTo = plan.genName;
        meta.put(next, 'control'); done({ retired: true, gen: next.gen });
      };
    });
  }
  function movePointer(anchor, from, plan) {
    return metaTx(anchor, function (meta, done, abort) {
      meta.get('control').onsuccess = function (e1) {
        var c = e1.target.result;
        meta.get('op').onsuccess = function (e2) {
          var op = e2.target.result;
          if (!c || c.schema !== 2 || c.active !== from) return abort(refused('pointer-moved', 'The pointer no longer names the library that was retired.'));
          if (!op || op.id !== plan.opId) return abort(refused('lock-lost', 'This operation no longer holds the lock.'));
          var next = {}; Object.keys(c).forEach(function (k) { next[k] = c[k]; });
          next.gen = c.gen + 1; next.updatedAt = Date.now(); next.active = plan.genName; next.previous = from;
          meta.put(next, 'control'); done({ switched: true, gen: next.gen });
        };
      };
    });
  }
  function activateLater(anchor, from, plan) { return retire(from, plan).then(function () { return movePointer(anchor, from, plan); }); }

  /* "Keep the previous library" after an interrupted switch: undo the retire marker (one small transaction). */
  function keepPrevious(from, genName) {
    return metaTx(from, function (meta, done, abort) {
      meta.get('control').onsuccess = function (e) {
        var c = e.target.result;
        if (!c || c.retiredTo !== genName) return abort(refused('not-retired', 'This library is not marked as replaced by that copy.'));
        var next = {}; Object.keys(c).forEach(function (k) { if (k !== 'retiredTo') next[k] = c[k]; });
        next.schema = 1; next.gen = c.gen + 1; next.updatedAt = Date.now();
        meta.put(next, 'control'); done({ kept: true, gen: next.gen });
      };
    });
  }

  /* The wrong way, kept so a test can show what it costs: the check in one transaction, the switch in a later one. */
  function activateNaive(anchor, plan) {
    return readGen(anchor).then(function (g) {
      if (g !== plan.expectedGen) throw refused('library-changed', 'changed');
      return plan.between ? plan.between().then(function () { return g; }) : g;
    }).then(function () {
      return metaTx(anchor, function (meta, done) {
        meta.get('control').onsuccess = function (e) {
          var c = e.target.result, next = {}; Object.keys(c).forEach(function (k) { next[k] = c[k]; });
          next.schema = 2; next.gen = c.gen + 1; next.updatedAt = Date.now(); next.active = plan.genName; next.previous = anchor;
          meta.put(next, 'control'); done({ switched: true });
        };
      });
    });
  }

  /* Preflight, then lock, then stage (what P2's step 0 and 3 do), so a test can show a refusal leaves NOTHING behind. */
  function beginStaging(anchor, library, need, o) {
    o = o || {};
    return G.preflight(need, o).then(function (pf) {
      if (!pf.ok) return { started: false, preflight: pf };
      var genName = V2.generationName(anchor, G.newId().toLowerCase());
      return G.acquire({ anchor: anchor, kind: 'restore', phase: 'staging', db: genName }).then(function (lock) {
        return stage(anchor, genName, library, o).then(function (r) { return lock.update({ phase: 'staged' }).then(function () { return { started: true, genName: genName, lock: lock, staged: r, preflight: pf }; }); });
      });
    });
  }

  window.ActivationRef = { stage: stage, verify: verify, readGen: readGen, activateFirst: activateFirst, retire: retire, movePointer: movePointer, activateLater: activateLater, keepPrevious: keepPrevious, activateNaive: activateNaive, beginStaging: beginStaging };
}());
