/* ============================================================
   Rebel Archives — generations: discovery, an operation lock, and a storage-room check (D-025 P1)

   Foundations for staged restore and merge (D-025). In P1 NOTHING here writes
   a pointer, activates a generation, deletes a database, or changes a library:
   the app only calls inspect(), which reads, and the rest is for the tests and
   for P2. What it provides:

   - snapshot()/inspect(): what databases exist beside the anchor, what each
     one is, and what an unfinished operation left behind, named in the plain
     words D-025 §3 promised. classify() is pure (runs in Node): the table of
     states is tested without a browser.
   - acquire(): the operation lock. One operation at a time, decided inside ONE
     IndexedDB transaction on the anchor, so two tabs cannot both win. The record
     (`meta/op`, its own key: it never touches `control`, so taking the lock does
     not make another tab's save conflict) carries a heartbeat; where the browser
     has Web Locks a lock held for the life of the holder's page also says,
     immediately and reliably, that a holder is gone. A stale or abandoned record
     is SHOWN and refused; only an explicit take-over naming that record's id
     replaces it.
   - estimate()/preflight(): the browser's storage estimate, labelled advisory
     everywhere it is shown, and a refusal when the new generation (plus a margin)
     does not fit. Where the browser cannot say, the answer is "ask", never a guess.

   The activation protocol itself (stage, verify, fence, switch) is specified in
   D-025's addendum and exercised by tests/lib/activation-reference.js against the
   real storage module. It is deliberately NOT shipped in the app in P1.
   ============================================================ */
(function (root, factory) {
  var api = factory(root.RebelStorageV2);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RebelGenerations = api;
}(typeof self !== 'undefined' ? self : this, function (V2) {
  'use strict';

  var STALE_MS = 10 * 60 * 1000;          // D-025 §5: a record with no heartbeat for 10 minutes is shown, not taken over silently
  var MARGIN = 0.10;                       // D-025 step 0: room for the new generation plus 10%
  var LOCK_PREFIX = 'rebel-archives-op:';

  function named(name, message, extra) {
    var e = new Error(message);
    e.name = name;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  var TAB = newId();                       // this page load; written into the operation record

  function sizeLabel(bytes) {
    if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
    if (bytes >= 1e6) return Math.round(bytes / 1e6) + ' MB';
    return Math.max(1, Math.round(bytes / 1e3)) + ' KB';
  }

  /* ---------------- the room check (pure part) ---------------- */

  var ADVISORY = 'The browser\'s own estimate of free room is advisory: it is not a guarantee, and it can change while an operation runs.';

  /* est: { known, usage, quota, available }. need: bytes the new generation will occupy. */
  function decidePreflight(est, need, opts) {
    opts = opts || {};
    var margin = typeof opts.margin === 'number' ? opts.margin : MARGIN;
    var required = Math.ceil(need * (1 + margin));
    var base = { advisory: true, advisoryNote: ADVISORY, need: need, margin: margin, required: required, usage: est ? est.usage : null, quota: est ? est.quota : null, available: est ? est.available : null, persisted: est ? est.persisted : null };
    if (!est || !est.known) {
      return Object.assign(base, opts.allowUnknown
        ? { ok: true, decision: 'proceed', unknown: true, message: 'This browser cannot say how much room there is; going ahead because you chose to. ' + ADVISORY }
        : { ok: false, decision: 'ask', unknown: true, message: 'This browser cannot say how much room there is for a second copy of about ' + sizeLabel(required) + '. Nothing was started. ' + ADVISORY });
    }
    if (est.available >= required) {
      return Object.assign(base, { ok: true, decision: 'proceed', message: 'About ' + sizeLabel(est.available) + ' is free and a second copy needs about ' + sizeLabel(required) + '. ' + ADVISORY });
    }
    return Object.assign(base, {
      ok: false, decision: 'refuse',
      message: 'There does not seem to be room: a second copy needs about ' + sizeLabel(required) + ' (' + sizeLabel(need) + ' plus ' + Math.round(margin * 100) + '%) and the browser reports about ' +
        sizeLabel(Math.max(0, est.available)) + ' free. Nothing was started and nothing was changed. ' + ADVISORY
    });
  }

  /* ---------------- the operation lock (pure part) ---------------- */

  /* What state is an existing operation record in? alive: true / false / null (Web Locks said held / not held / cannot say). */
  function operationState(op, now, alive, staleMs) {
    var age = Math.max(0, now - (op.heartbeat || op.started || 0));
    if (alive === true) return { state: 'live', ageMs: age };
    if (alive === false) return { state: 'abandoned', ageMs: age, why: 'the page that started it is gone' };
    if (age > (staleMs || STALE_MS)) return { state: 'abandoned', ageMs: age, why: 'it has not reported in for ' + Math.round(age / 60000) + ' minutes' };
    return { state: 'live', ageMs: age };
  }

  /* ctx: { now, staleMs, takeOver: id the caller explicitly accepts replacing, probed: {id, alive} }. */
  function decideAcquire(existing, ctx) {
    if (!existing) return { ok: true };
    var probed = ctx.probed && ctx.probed.id === existing.id ? ctx.probed.alive : null;   // a probe of another record says nothing about this one
    var st = operationState(existing, ctx.now, probed, ctx.staleMs);
    if (ctx.takeOver && ctx.takeOver === existing.id) {
      if (st.state === 'live') return { ok: false, code: 'OperationLockedError', holder: existing, state: st, message: 'That operation is still running in another tab.' };
      return { ok: true, tookOver: existing, state: st };
    }
    if (st.state === 'live') return { ok: false, code: 'OperationLockedError', holder: existing, state: st, message: 'Another ' + (existing.kind || 'operation') + ' is already in progress in this browser.' };
    return { ok: false, code: 'OperationAbandonedError', holder: existing, state: st,
      message: 'An earlier ' + (existing.kind || 'operation') + ' did not finish (' + st.why + '). It has to be dealt with before another starts; nothing was changed.' };
  }

  /* ---------------- classifying what was found (pure) ---------------- */

  /* snapshot: { now, listing:'ok'|'unavailable', anchor:{name, exists, control, hasLibrary, op}, databases:[{name, control, hasLibrary, books, chapters, error}],
                 locks:{ supported, held:{ [opId]: bool } } }
     Returns { state, findings, generations, operation, anchor }. Nothing in the answer is an instruction to delete anything. */
  function classify(snap, opts) {
    opts = opts || {};
    var now = typeof opts.now === 'number' ? opts.now : snap.now, stale = opts.staleMs || STALE_MS;
    var a = snap.anchor || {}, ctl = a.control || null, op = a.op || null;
    var findings = [];
    function add(code, severity, names, message) { findings.push({ code: code, severity: severity, names: names || [], message: message, nothingChanged: true }); }

    var byName = Object.create(null);
    (snap.databases || []).forEach(function (d) { byName[d.name] = d; });
    var pointer = ctl && ctl.schema >= 2 ? ctl : null;

    if (ctl && ctl.schema > 2) {
      add('newer-schema', 'blocking', [a.name], 'This library was saved by a newer version of Writing Studio (storage format ' + ctl.schema + '). This version will not open it. Reload to get the latest version.');
    } else if (ctl && ctl.schema === 2 && (typeof ctl.active !== 'string' || !ctl.active)) {
      add('pointer-missing', 'blocking', [a.name], 'The storage says its library moved but not where to. Nothing was changed.');
    }

    // an unfinished operation
    var operation = null;
    if (op) {
      var held = snap.locks && snap.locks.supported ? !!(snap.locks.held && snap.locks.held[op.id]) : null;
      var st = operationState(op, now, held, stale);
      operation = { id: op.id, kind: op.kind, phase: op.phase, db: op.db || null, tab: op.tab, started: op.started, heartbeat: op.heartbeat, state: st.state, ageMs: st.ageMs, why: st.why || null, byThisPage: op.tab === TAB };
      if (st.state === 'live') add('operation-live', 'info', op.db ? [op.db] : [], 'A ' + (op.kind || 'operation') + ' is in progress in this browser' + (op.tab === TAB ? ' (in this tab).' : ' (in another tab).'));
      else add('operation-abandoned', 'attention', op.db ? [op.db] : [], 'A ' + (op.kind || 'restore or merge') + ' that was started in this browser did not finish (' + st.why + '). Your library is as it was; nothing was changed or deleted.');
    }

    var generations = [];
    (snap.databases || []).forEach(function (d) {
      var complete = !!(d.control && d.hasLibrary), role;
      var isActive = !!(pointer && pointer.active === d.name), isPrev = !!(pointer && pointer.previous === d.name), inOp = !!(op && op.db === d.name);
      var isRetained = !!(pointer && Array.isArray(pointer.retained) && pointer.retained.indexOf(d.name) >= 0);   // D-027 §8
      if (d.error) { role = 'unreadable'; add('generation-unreadable', 'attention', [d.name], 'The database ' + d.name + ' could not be read (' + d.error + '). Nothing was changed.'); }
      else if (isActive) {
        role = 'active';
        if (!complete) add('active-incomplete', 'blocking', [d.name], 'The library this browser points to (' + d.name + ') is incomplete. Nothing was changed or deleted.');
        else if (d.control.retiredTo) { role = 'active-retiring'; add('activation-interrupted', 'blocking', [d.name, d.control.retiredTo], 'Switching to another library was interrupted half way. This library can be read but not changed until that is settled. Nothing has been lost.'); }
      } else if (isPrev || isRetained) { role = isPrev ? 'previous' : 'retained'; if (!complete) add('previous-incomplete', 'attention', [d.name], 'A kept earlier library (' + d.name + ') is incomplete.'); }
      else if (inOp) {
        role = complete ? 'staged-complete' : 'staging-incomplete';
        add(role, 'attention', [d.name], complete
          ? 'A copy of a library was made (' + (d.books || 0) + ' books) but never made active. Your library is as it was.'
          : 'An unfinished copy of a library was found (' + (d.books || 0) + ' books so far). It was never made active; your library is as it was.');
      } else if (complete) { role = 'unreferenced-complete'; add(role, 'attention', [d.name], 'A copy of a library (' + (d.books || 0) + ' books) is stored here and nothing refers to it. Your library is as it was.'); }
      else { role = 'unreferenced-incomplete'; add(role, 'attention', [d.name], 'An unfinished copy of a library (' + (d.books || 0) + ' books) is stored here and nothing refers to it. Your library is as it was.'); }
      generations.push({ name: d.name, role: role, complete: complete, books: d.books || 0, chapters: d.chapters || 0, gen: d.control ? d.control.gen : null, retiredTo: d.control && d.control.retiredTo || null, info: d.control && d.control.generation || null });
    });

    // the pointer names something that is not there
    if (pointer && typeof pointer.active === 'string' && pointer.active && pointer.active !== a.name && !byName[pointer.active]) {
      add('active-missing', 'blocking', [pointer.active], 'The library this browser points to (' + pointer.active + ') is missing. Nothing was changed or deleted; the previous library, if any, is untouched.');
    }

    var sev = findings.reduce(function (m, f) { return f.severity === 'blocking' ? 'blocking' : (f.severity === 'attention' && m !== 'blocking' ? 'attention' : m); }, 'normal');
    if (snap.listing === 'unavailable') findings.push({ code: 'listing-unavailable', severity: 'info', names: [], message: 'This browser cannot list its databases, so leftover copies cannot be searched for; only the ones named by the storage itself were checked.', nothingChanged: true });
    return { state: sev === 'normal' ? 'normal' : sev, findings: findings, generations: generations, operation: operation,
      anchor: { name: a.name, exists: !!a.exists, books: a.books || 0, chapters: a.chapters || 0, schema: ctl ? ctl.schema : null, gen: ctl ? ctl.gen : null, active: pointer ? pointer.active : null, previous: pointer ? pointer.previous || null : null, retained: pointer && Array.isArray(pointer.retained) ? pointer.retained.slice() : [] } };
  }

  /* ---------------- reading (IndexedDB; read-only) ---------------- */

  function listNames() {
    if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return Promise.resolve(null);
    return indexedDB.databases().then(function (l) { return l.map(function (d) { return d.name; }); }, function () { return null; });
  }

  function readInfo(name, withOp) {
    return V2.openDatabase(name, { create: false }).then(function (c) {
      return new Promise(function (resolve, reject) {
        var tx = c.transaction(['meta', 'books', 'chapters'], 'readonly'), out = { name: name, exists: true };
        tx.objectStore('meta').get('control').onsuccess = function (e) { out.control = e.target.result || null; };
        tx.objectStore('meta').get('library').onsuccess = function (e) { out.hasLibrary = !!e.target.result; };
        if (withOp) tx.objectStore('meta').get('op').onsuccess = function (e) { out.op = e.target.result || null; };
        tx.objectStore('books').count().onsuccess = function (e) { out.books = e.target.result; };
        tx.objectStore('chapters').count().onsuccess = function (e) { out.chapters = e.target.result; };
        tx.oncomplete = function () { c.close(); resolve(out); };
        tx.onerror = tx.onabort = function () { c.close(); reject(tx.error || named('ReadError', 'Could not read ' + name)); };
      });
    });
  }

  function lockSupport() { return typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.query === 'function'; }

  function heldLocks() {
    if (!lockSupport()) return Promise.resolve(null);
    return navigator.locks.query().then(function (s) {
      var held = {}; (s.held || []).forEach(function (l) { if (l.name && l.name.indexOf(LOCK_PREFIX) === 0) held[l.name.slice(LOCK_PREFIX.length)] = true; });
      return held;
    }, function () { return null; });
  }

  /* Everything classify() needs. Opens nothing for writing and creates nothing: a database that is not there is reported as
     absent, not made. */
  function snapshot(opts) {
    opts = opts || {};
    var anchor = opts.anchor || V2.NAME;
    return Promise.all([listNames(), heldLocks()]).then(function (r) {
      var names = r[0], held = r[1], snap = { now: Date.now(), listing: names ? 'ok' : 'unavailable', anchor: { name: anchor, exists: false, control: null, hasLibrary: false, op: null }, databases: [], locks: { supported: held !== null, held: held || {} } };
      var anchorHere = names ? names.indexOf(anchor) >= 0 : true;
      var chain = Promise.resolve();
      if (anchorHere) {
        chain = chain.then(function () { return readInfo(anchor, true); }).then(function (i) {
          snap.anchor = { name: anchor, exists: true, control: i.control, hasLibrary: i.hasLibrary, op: i.op, books: i.books, chapters: i.chapters };
        }, function (e) { if (!e || e.name !== 'MissingDatabaseError') snap.anchor.error = e && e.name; });
      }
      return chain.then(function () {
        var want = {};
        if (names) names.forEach(function (n) { if (n !== anchor && V2.isGenerationName(anchor, n)) want[n] = true; });
        // Without a listing, only what the storage itself names can be looked at.
        var c = snap.anchor.control, op = snap.anchor.op;
        [c && c.active, c && c.previous, op && op.db].concat(c && Array.isArray(c.retained) ? c.retained : []).forEach(function (n) { if (typeof n === 'string' && n && n !== anchor && (names ? names.indexOf(n) >= 0 : true)) want[n] = true; });
        return Object.keys(want).sort().reduce(function (p, n) {
          return p.then(function () {
            return readInfo(n, false).then(function (i) { snap.databases.push(i); }, function (e) {
              if (e && e.name === 'MissingDatabaseError') return;          // named but not there: classify() reports it
              snap.databases.push({ name: n, exists: true, error: e && e.name || 'error' });
            });
          });
        }, Promise.resolve());
      }).then(function () { return snap; });
    });
  }

  function inspect(opts) {
    return snapshot(opts).then(function (snap) { var r = classify(snap, opts); r.snapshotAt = snap.now; return r; });
  }

  /* ---------------- the room check (browser part) ---------------- */

  function estimate(opts) {
    opts = opts || {};
    var fn = opts.estimate || (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function' ? function () { return navigator.storage.estimate(); } : null);
    var persisted = typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persisted === 'function' ? navigator.storage.persisted().catch(function () { return null; }) : Promise.resolve(null);
    if (!fn) return persisted.then(function (p) { return { known: false, usage: null, quota: null, available: null, persisted: p, advisory: true, source: 'unavailable' }; });
    return Promise.all([Promise.resolve().then(fn).catch(function () { return null; }), persisted]).then(function (r) {
      var e = r[0];
      if (!e || typeof e.quota !== 'number' || !(e.quota > 0)) return { known: false, usage: e && e.usage || null, quota: null, available: null, persisted: r[1], advisory: true, source: opts.estimate ? 'injected' : 'navigator.storage.estimate' };
      var usage = typeof e.usage === 'number' ? e.usage : 0;
      return { known: true, usage: usage, quota: e.quota, available: Math.max(0, e.quota - usage), persisted: r[1], advisory: true, source: opts.estimate ? 'injected' : 'navigator.storage.estimate' };
    });
  }

  /* Whether a second copy of `need` bytes seems to fit. Never starts anything; the caller must act on `decision`. */
  function preflight(need, opts) {
    return estimate(opts).then(function (est) { return decidePreflight(est, need, opts); });
  }

  /* Ask the browser not to evict this origin's storage. Never called by the app in P1 (some browsers show a prompt for it);
     here so that P2 asks once, at the start of an operation, and says plainly if it was refused. */
  function requestPersistence() {
    if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.persist !== 'function') return Promise.resolve({ asked: false, persisted: null });
    return navigator.storage.persist().then(function (p) { return { asked: true, persisted: !!p }; }, function () { return { asked: true, persisted: false }; });
  }

  /* ---------------- the operation lock (IndexedDB) ---------------- */

  function withAnchor(anchor, fn) {
    return V2.openDatabase(anchor, { create: false }).then(function (c) {
      return new Promise(function (resolve, reject) {
        var tx = c.transaction(['meta'], 'readwrite'), out;
        function done(v) { out = v; }
        var result = fn(tx.objectStore('meta'), done, function (err) { try { tx.abort(); } catch (e) { /* done */ } reject(err); });
        tx.oncomplete = function () { c.close(); resolve(out); };
        tx.onabort = function () { c.close(); reject(tx.error || named('AbortError', 'The operation record could not be written.')); };
        return result;
      });
    });
  }

  /* Hold a Web Lock named for the operation until released, where the browser has Web Locks. Resolves to a releaser. */
  function takeWebLock(id) {
    if (typeof navigator === 'undefined' || !navigator.locks || typeof navigator.locks.request !== 'function') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var release;
      navigator.locks.request(LOCK_PREFIX + id, { mode: 'exclusive' }, function () {
        return new Promise(function (res) { release = res; resolve(function () { if (release) { release(); release = null; } }); });
      }).catch(function () { resolve(null); });
    });
  }

  /* acquire({ anchor, kind, phase, db, takeOver, staleMs }) resolves to a lock, or rejects with OperationLockedError
     (another operation is live), OperationAbandonedError (an unfinished one is recorded: show it, then pass takeOver: its id),
     or MissingDatabaseError (there is no library to lock). */
  function acquire(opts) {
    opts = opts || {};
    var anchor = opts.anchor || V2.NAME, id = newId(), now = Date.now();
    var record = { id: id, kind: opts.kind || 'operation', phase: opts.phase || 'starting', db: opts.db || null, tab: TAB, started: now, heartbeat: now };

    // Probe the existing holder BEFORE the transaction (a Web Lock query inside it would let it commit), then judge inside it.
    return readInfo(anchor, true).then(function (info) {
      var existing = info.op, probe = Promise.resolve(null);
      if (existing && lockSupport()) probe = heldLocks().then(function (h) { return h === null ? null : { id: existing.id, alive: !!h[existing.id] }; });
      return probe;
    }).then(function (probed) {
      return takeWebLock(id).then(function (releaseWeb) {
        function giveUpWeb() { if (releaseWeb) releaseWeb(); }
        return withAnchor(anchor, function (meta, done, abort) {
          meta.get('op').onsuccess = function (e) {
            var existing = e.target.result || null;
            var d = decideAcquire(existing, { now: Date.now(), staleMs: opts.staleMs, takeOver: opts.takeOver, probed: probed });
            if (!d.ok) { done({ refused: d }); return; }
            meta.put(record, 'op');
            done({ ok: true, tookOver: d.tookOver || null });
          };
        }).then(function (res) {
          if (res.refused) { giveUpWeb(); throw named(res.refused.code, res.refused.message, { holder: res.refused.holder, state: res.refused.state }); }
          return makeLock(anchor, record, releaseWeb, res.tookOver);
        }, function (e) { giveUpWeb(); throw e; });
      });
    });
  }

  function makeLock(anchor, record, releaseWeb, tookOver) {
    var lock = { id: record.id, anchor: anchor, kind: record.kind, record: record, tookOver: tookOver, lost: false, onLost: null, _timer: 0 };

    function mutate(fn) {   // read the record inside a transaction; only if it is still ours, change it
      return withAnchor(anchor, function (meta, done, abort) {
        meta.get('op').onsuccess = function (e) {
          var cur = e.target.result;
          if (!cur || cur.id !== record.id) { lock.lost = true; abort(named('LockLostError', 'This operation no longer holds the lock (another one replaced its record).')); return; }
          done(fn(meta, cur));
        };
      });
    }

    lock.beat = function () {
      return mutate(function (meta, cur) { cur.heartbeat = Date.now(); record.heartbeat = cur.heartbeat; meta.put(cur, 'op'); return true; });
    };
    /* Change the phase (or any field of the record) while still holding the lock. */
    lock.update = function (patch) {
      return mutate(function (meta, cur) {
        Object.keys(patch || {}).forEach(function (k) { cur[k] = patch[k]; record[k] = patch[k]; });
        cur.heartbeat = Date.now(); record.heartbeat = cur.heartbeat; meta.put(cur, 'op'); return true;
      });
    };
    /* Check, without changing anything, that the lock is still ours. */
    lock.check = function () { return mutate(function () { return true; }); };
    lock.autoBeat = function (ms) {
      lock.stopBeat();
      lock._timer = setInterval(function () { lock.beat().catch(function (e) { lock.stopBeat(); lock.lost = true; if (lock.onLost) lock.onLost(e); }); }, ms || 30000);
    };
    lock.stopBeat = function () { if (lock._timer) { clearInterval(lock._timer); lock._timer = 0; } };
    /* Let go without finishing: stop the heartbeat and release the Web Lock, but keep the record. It then reads as an unfinished
       operation (abandoned), which is how a staged copy that is being kept for later is found again (D-027 §1). */
    lock.leave = function () { lock.stopBeat(); if (releaseWeb) { releaseWeb(); releaseWeb = null; } return Promise.resolve(true); };
    lock.release = function () {
      lock.stopBeat();
      return withAnchor(anchor, function (meta, done) {
        meta.get('op').onsuccess = function (e) {
          var cur = e.target.result;
          if (cur && cur.id === record.id) meta['delete']('op');
          done(!!(cur && cur.id === record.id));
        };
      }).then(function (was) { if (releaseWeb) releaseWeb(); return was; }, function (e) { if (releaseWeb) releaseWeb(); throw e; });
    };
    return lock;
  }

  return {
    STALE_MS: STALE_MS, MARGIN: MARGIN, TAB: TAB,
    classify: classify, decideAcquire: decideAcquire, operationState: operationState, decidePreflight: decidePreflight,
    snapshot: snapshot, inspect: inspect, estimate: estimate, preflight: preflight, requestPersistence: requestPersistence,
    acquire: acquire, newId: newId, sizeLabel: sizeLabel
  };
}));
