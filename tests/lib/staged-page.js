/* Evaluated inside the page by the staged-restore suites: small instruments and an engine driver. Test code only; not published. */
(function () {
  const enc = new TextEncoder();
  async function sha(s) { const b = await crypto.subtle.digest('SHA-256', enc.encode(s)); return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join(''); }
  const open = (name) => new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const tx = (c, stores, body) => new Promise((res, rej) => { const t = c.transaction(stores, 'readonly'); let out; t.oncomplete = () => res(out); t.onabort = () => rej(t.error); body(t, v => { out = v; }); });

  window.T = {
    names: async () => (await indexedDB.databases()).map(d => d.name).sort(),
    /* A digest of everything stored in a database (meta/op excluded unless asked): same bytes in, same string out. */
    digest: async (name, o) => {
      o = o || {}; const c = await open(name), parts = [];
      const stores = o.stores || ['meta', 'books', 'chapters'];
      for (const store of stores) {
        const keys = await tx(c, [store], (t, done) => { t.objectStore(store).getAllKeys().onsuccess = e => done(e.target.result); });
        for (let i = 0; i < keys.length; i += 8) {
          const slice = keys.slice(i, i + 8);
          const vals = await tx(c, [store], (t, done) => { const out = []; let n = 0; slice.forEach((k, j) => { t.objectStore(store).get(k).onsuccess = e => { out[j] = e.target.result; if (++n === slice.length) done(out); }; }); });
          for (let j = 0; j < slice.length; j++) {
            if (store === 'meta' && (slice[j] === 'op' && !o.withOp)) continue;
            if (store === 'meta' && o.skipMeta && o.skipMeta.includes(slice[j])) continue;
            parts.push(store + '|' + JSON.stringify(slice[j]) + '|' + await sha(JSON.stringify(vals[j])));
          }
        }
      }
      c.close(); return await sha(parts.join('\n'));
    },
    counts: async (name) => { const c = await open(name); const o = await tx(c, ['books', 'chapters', 'meta'], (t, done) => { const r = {}; t.objectStore('books').count().onsuccess = e => r.books = e.target.result; t.objectStore('chapters').count().onsuccess = e => r.chapters = e.target.result; t.objectStore('meta').count().onsuccess = e => { r.meta = e.target.result; done(r); }; }); c.close(); return o; },
    meta: async (name, key) => { const c = await open(name); const v = await tx(c, ['meta'], (t, done) => { t.objectStore('meta').get(key).onsuccess = e => done(e.target.result === undefined ? null : e.target.result); }); c.close(); return v; },
    exists: async (name) => (await indexedDB.databases()).some(d => d.name === name),
    loadActive: async () => { const s = RebelStorageV2.create(); const lib = await s.load(); const w = s.where(); s.close(); return { json: JSON.stringify(lib), via: w.via, database: w.database }; },
    /* raw edits to a stored record, to damage a staged copy on purpose */
    rawPut: async (name, store, key, fn) => { const c = await open(name); await new Promise((res, rej) => { const t = c.transaction([store], 'readwrite'); t.objectStore(store).get(key).onsuccess = e => { const v = fn(e.target.result); if (v === undefined) t.objectStore(store).delete(key); else t.objectStore(store).put(v, key); }; t.oncomplete = res; t.onabort = () => rej(t.error); }); c.close(); },
    rawKeys: async (name, store) => { const c = await open(name); const k = await tx(c, [store], (t, done) => { t.objectStore(store).getAllKeys().onsuccess = e => done(e.target.result); }); c.close(); return k; },
    rawGet: async (name, store, key) => { const c = await open(name); const v = await tx(c, [store], (t, done) => { t.objectStore(store).get(key).onsuccess = e => done(e.target.result); }); c.close(); return v; }
  };

  /* The engine without the dialog: stage a library object (as a backup file made in the page) and verify it. */
  window.E = {
    uid: () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    sanitize: raw => JSON.parse(JSON.stringify(raw)),
    file: (lib, name) => new File([JSON.stringify(lib, null, 2)], name || 'src.json'),
    prepare: async (lib) => { const files = [E.file(lib)]; const plan = await RebelStaged.plan(files, { uid: E.uid }); return { files, plan }; },
    stage: async (lib, o) => {
      o = o || {}; const p = await E.prepare(lib);
      const r = await RebelStaged.begin({ plan: p.plan, label: 't', estimate: o.estimate });
      if (!r.started) return { started: false, message: r.preflight.message };
      (window.__jobs = window.__jobs || {})[o.key || 'j'] = r.job;
      await r.job.stage(p.files, { sanitize: E.sanitize, uid: E.uid, label: 't' });
      if (o.verify !== false) { const v = await r.job.verify(); return { started: true, genName: r.job.genName, id: r.job.id, report: { ok: v.ok, mode: v.mode, books: v.books, chapters: v.chapters, problems: v.problems } }; }
      return { started: true, genName: r.job.genName, id: r.job.id };
    },
    job: key => (window.__jobs || {})[key || 'j']
  };

  /* Independent count of what each transaction on a generation database is given: its own walk of every value, not the engine's. */
  window.__tx = [];
  const wide = /[^\u0000-ÿ]/;
  function measure(v) { if (typeof v === 'string') return v.length * (wide.test(v) ? 2 : 1); if (typeof v === 'number') return 8; if (v && typeof v === 'object') { let n = 0; for (const k of Object.keys(v)) n += k.length + measure(v[k]); return n; } return 0; }
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (v, k) {
    const t = this.transaction;
    if (/-g[a-z0-9]+$/.test(t.db.name) && t.mode === 'readwrite') {
      if (!t.__rec) { t.__rec = { db: t.db.name, bytes: 0, puts: 0 }; window.__tx.push(t.__rec); }
      t.__rec.bytes += measure(v); t.__rec.puts++;
    }
    return put.apply(this, arguments);
  };
}());
