/* ============================================================
   Rebel Archives — batch import engine

   Pure: no DOM, no storage. Usable in Node so it can be tested directly.
   The app (app.js) owns the screen and the write; this file owns the rules that
   must stay true however the screen changes:

   - Every selected file has exactly one status, from a fixed list, so a
     selection can always be accounted for (reconcile()).
   - Files are fingerprinted (SHA-256 of the file, and of what it converted to)
     so the same material is recognised across separate import sessions, and a
     duplicate is flagged, never written over anything.
   - Provenance written into a book (`book.sources`) is validated here and kept
     small: names and numbers only, never manuscript text.
   - A batch's memory budget shrinks as the library grows (see budget()).
   - Manifests list files, statuses and fingerprints. They never contain
     manuscript text (D-012), and CSV cells are neutralised against spreadsheet
     formulas, because file names come from someone else's folder.

   See DECISIONS.md D-022.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RebelBatch = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var STATUS = {
    PENDING: 'pending', CONVERTING: 'converting', CONVERTED: 'converted', READY: 'ready', IMPORTED: 'imported',
    DUPLICATE: 'duplicate', UNSUPPORTED: 'unsupported', FAILED: 'failed', SKIPPED: 'skipped', IMAGE: 'image'
  };

  /* What the person reads. "Ready" and "Saved" are kept apart on purpose: converted text sits in
     memory and is lost if the page closes; only "Saved to library" has passed the IndexedDB
     transaction's oncomplete. */
  var LABEL = {
    pending: 'Pending conversion',
    converting: 'Converting',
    converted: 'Converted',
    ready: 'Ready for import (not saved yet)',
    imported: 'Saved to library',
    duplicate: 'Duplicate',
    unsupported: 'Unsupported format',
    failed: 'Failed conversion',
    skipped: 'Skipped by you',
    image: 'Image (not imported)'
  };

  var ORDER = ['pending', 'converting', 'converted', 'ready', 'imported', 'duplicate', 'unsupported', 'failed', 'skipped', 'image'];

  var MIB = 1048576;
  var LIMITS = {
    batchCap: 96 * MIB,        // the conversion safeguard (D-020): most text and pictures held in one batch
    ceiling: 192 * MIB,        // library in memory + one batch, never planned beyond this (2 x the cap; not measured on an iPad)
    floor: 16 * MIB,           // a batch can always hold something, however large the library has grown
    maxFile: 200 * MIB,        // a single document larger than this is not read
    sourcesPerBook: 100
  };

  /* ---------------- file kinds ---------------- */

  function ext(name) { var m = /\.([^.\/\\]+)$/.exec(String(name)); return m ? m[1].toLowerCase() : ''; }

  /* kind: word | text | image | other. status: where the file starts, and detail: why, when it is not pending.
     The wording of the generic reason is relied on by tests and by people reading older notes. */
  function classify(name, mime) {
    var e = ext(name), t = String(mime || '').toLowerCase();
    if (/^~\$/.test(name)) return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'a Word temporary lock file (it exists only while the document is open), not a document.' };
    if (e === 'docx' || e === 'docm') return { kind: 'word', status: STATUS.PENDING, detail: '' };
    var isBackup = e === 'json' || t === 'application/json';
    if (!isBackup && (/^(md|markdown|txt|text|html?)$/.test(e) || /^text\//.test(t))) return { kind: 'text', status: STATUS.PENDING, detail: '' };
    if (e === 'png' || e === 'jpg' || e === 'jpeg' || e === 'webp' || t === 'image/png' || t === 'image/jpeg' || t === 'image/webp') {
      return { kind: 'image', status: STATUS.IMAGE, detail: 'A picture, not a document. Nothing was imported or assigned. It could become a book cover or go into a future image collection, only if you choose (planned; see the roadmap).' };
    }
    if (isBackup) return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'a backup file. Import backups one at a time, because merging or restoring needs a choice.' };
    if (e === 'doc') return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'an old-format Word file (.doc). Open it in Word, use Save As → Word Document (.docx), and import that.' };
    if (e === 'dotx' || e === 'dotm') return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'a Word template, not a document. Open it in Word and save it as a .docx.' };
    if (e === 'pdf') return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'PDF import is planned (roadmap), not available yet. Save the document as .docx or Markdown and import that.' };
    if (e === 'epub') return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'EPUB import is planned (roadmap), not available yet.' };
    if (e === 'rtf' || e === 'odt' || e === 'pages') return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'not supported yet. Save it as .docx (or Markdown) and import that.' };
    if (e === 'heic' || e === 'heif' || e === 'gif' || e === 'bmp' || e === 'tif' || e === 'tiff' || e === 'svg') {
      return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'a picture format that is not a cover candidate (PNG, JPG and WebP are recognised).' };
    }
    return { kind: 'other', status: STATUS.UNSUPPORTED, detail: 'not a Word, Markdown, text or HTML file.' };
  }

  function naturalCompare(a, b) {   // chapter2 before chapter10
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  }

  function stem(name) { return String(name).replace(/\.[^.]+$/, '') || 'Imported book'; }

  /* ---------------- memory budget ---------------- */

  /* How much converted text and pictures one batch may hold, given what the library already weighs.
     Everything in the library lives in memory, and a save copies it, so a batch that was safe on an empty
     library is not safe on a large one. The cap (96 MiB) never grows; it shrinks so that library + batch
     stays within the ceiling, down to a floor so progress is always possible. */
  function budget(libraryBytes, limits) {
    var L = limits || LIMITS;
    var room = L.ceiling - Math.max(0, libraryBytes || 0);
    return Math.max(L.floor, Math.min(L.batchCap, room));
  }

  /* ---------------- SHA-256 ---------------- */

  var K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function sha256Sync(bytes) {
    var h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    var w = new Uint32Array(64), len = bytes.length;
    function block(b, o) {
      var i, s0, s1, a, bb, c, d, e, f, g, hh, t1, t2;
      for (i = 0; i < 16; i++) w[i] = (b[o + i * 4] << 24) | (b[o + i * 4 + 1] << 16) | (b[o + i * 4 + 2] << 8) | b[o + i * 4 + 3];
      for (i = 16; i < 64; i++) {
        s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      a = h[0]; bb = h[1]; c = h[2]; d = h[3]; e = h[4]; f = h[5]; g = h[6]; hh = h[7];
      for (i = 0; i < 64; i++) {
        s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        t1 = (hh + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        t2 = (s0 + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      h[0] += a; h[1] += bb; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }
    var full = len - (len % 64), o;
    for (o = 0; o < full; o += 64) block(bytes, o);          // whole blocks straight from the input: no copy of a big file
    var tail = new Uint8Array(len % 64 + 9 <= 64 ? 64 : 128), rest = len - full;
    tail.set(bytes.subarray(full), 0);
    tail[rest] = 0x80;
    var bits = len * 8, hi = Math.floor(bits / 4294967296), lo = bits >>> 0, n = tail.length;
    tail[n - 8] = hi >>> 24; tail[n - 7] = hi >>> 16; tail[n - 6] = hi >>> 8; tail[n - 5] = hi;
    tail[n - 4] = lo >>> 24; tail[n - 3] = lo >>> 16; tail[n - 2] = lo >>> 8; tail[n - 1] = lo;
    for (o = 0; o < n; o += 64) block(tail, o);
    var hex = '';
    for (var i = 0; i < 8; i++) hex += ('00000000' + h[i].toString(16)).slice(-8);
    return hex;
  }

  /* The browser's own SHA-256 where it exists (it needs a secure context, which a plain-http test
     address is not), otherwise the plain-JavaScript one above. Same answer either way. */
  function sha256Hex(bytes) {
    var subtle = typeof crypto !== 'undefined' && crypto && crypto.subtle && (typeof isSecureContext === 'undefined' || isSecureContext);
    if (subtle) {
      return crypto.subtle.digest('SHA-256', bytes).then(function (buf) {
        var v = new Uint8Array(buf), hex = '';
        for (var i = 0; i < v.length; i++) hex += (v[i] < 16 ? '0' : '') + v[i].toString(16);
        return hex;
      }, function () { return sha256Sync(bytes); });
    }
    return Promise.resolve(sha256Sync(bytes));
  }

  function utf8(text) { return new TextEncoder().encode(text); }

  /* Fingerprint of what a document converted to: chapter titles and text, in order. Not the book title,
     which the person may edit, and not ids or dates, which are minted fresh. */
  function contentKey(chapters) {
    return JSON.stringify(chapters.map(function (c) { return [c.title || '', c.content || '']; }));
  }

  /* ---------------- provenance on a book ---------------- */

  function cleanStr(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }
  function cleanNum(v) { v = Number(v); return isFinite(v) && v >= 0 ? v : 0; }
  function cleanHash(v) { return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : ''; }

  /* book.sources: where a book came from. Whatever arrives in a backup is rebuilt field by field, so a
     hostile or damaged file cannot smuggle anything else in. Never holds manuscript text. */
  function cleanSources(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.forEach(function (s) {
      if (!s || typeof s !== 'object' || out.length >= LIMITS.sourcesPerBook) return;
      var e = {
        name: cleanStr(s.name, 500), size: cleanNum(s.size), modified: cleanNum(s.modified),
        sha256: cleanHash(s.sha256), contentSha256: cleanHash(s.contentSha256),
        converter: cleanStr(s.converter, 40), importedAt: cleanNum(s.importedAt), session: cleanStr(s.session, 64)
      };
      if (e.name || e.sha256 || e.contentSha256) out.push(e);
    });
    return out;
  }

  /* ---------------- duplicate detection ---------------- */

  /* An index over a library's books: which file hashes and content hashes were imported before (from
     provenance), and which chapter texts exist now. Chapter texts are kept as the strings themselves, so
     nothing is copied. Very short chapters are ignored: "Chapter 1" is not evidence of anything. */
  var MIN_EVIDENCE = 40;

  function indexLibrary(books) {
    var idx = { byFile: Object.create(null), byContent: Object.create(null), chapters: new Map() };
    (books || []).forEach(function (b) {
      (b.sources || []).forEach(function (s) {
        if (s.sha256 && !idx.byFile[s.sha256]) idx.byFile[s.sha256] = b.title;
        if (s.contentSha256 && !idx.byContent[s.contentSha256]) idx.byContent[s.contentSha256] = b.title;
      });
      (b.chapters || []).forEach(function (c) {
        if (typeof c.content === 'string' && c.content.length >= MIN_EVIDENCE && !idx.chapters.has(c.content)) idx.chapters.set(c.content, b.title);
      });
    });
    return idx;
  }

  /* Is this entry something already in the library? Returns a sentence, or '' if not.
     fileSha / contentSha identify it; chapters are the converted chapters ({title, content}). */
  function duplicateOf(idx, fileSha, contentSha, chapters) {
    if (fileSha && idx.byFile[fileSha] !== undefined) return 'The same file was imported before, as "' + idx.byFile[fileSha] + '".';
    if (contentSha && idx.byContent[contentSha] !== undefined) return 'The same content was imported before, as "' + idx.byContent[contentSha] + '".';
    var evidence = (chapters || []).filter(function (c) { return typeof c.content === 'string' && c.content.length >= MIN_EVIDENCE; });
    if (evidence.length && evidence.every(function (c) { return idx.chapters.has(c.content); })) {
      return 'All of its text is already in your library, in "' + idx.chapters.get(evidence[0].content) + '".';
    }
    return '';
  }

  /* ---------------- accounting ---------------- */

  function reconcile(entries) {
    var counts = {};
    ORDER.forEach(function (s) { counts[s] = 0; });
    var unknown = 0;
    entries.forEach(function (e) { if (counts[e.status] !== undefined) counts[e.status]++; else unknown++; });
    var sum = ORDER.reduce(function (n, s) { return n + counts[s]; }, 0);
    return { total: entries.length, counts: counts, accounted: sum === entries.length && unknown === 0, unknown: unknown };
  }

  /* ---------------- manifest ---------------- */

  function iso(ms) { return ms ? new Date(ms).toISOString() : ''; }

  var COLUMNS = ['index', 'file_name', 'size_bytes', 'last_modified', 'kind', 'status', 'status_label', 'detail', 'proposed_title', 'book_title', 'chapters', 'words',
    'file_sha256', 'content_sha256', 'duplicate_of', 'batch', 'saved_book_id', 'saved_at'];

  function rowOf(e, i) {
    return {
      index: i + 1, file_name: e.name, size_bytes: e.size, last_modified: iso(e.modified), kind: e.kind, status: e.status, status_label: LABEL[e.status] || e.status,
      detail: e.detail || '', proposed_title: e.proposedTitle || '', book_title: e.title || '', chapters: e.chapters || '', words: e.words || '',
      file_sha256: e.fileSha || '', content_sha256: e.contentSha || '', duplicate_of: e.duplicateOf || '', batch: e.batch || '',
      saved_book_id: e.bookId || '', saved_at: iso(e.importedAt)
    };
  }

  function manifest(session, now) {
    var entries = session.entries, rec = reconcile(entries);
    return {
      format: 'rebel-archives-import-manifest', version: 1,
      note: 'A list of files and what happened to each. It contains no manuscript text.',
      generatedAt: iso(now || Date.now()), session: { id: session.id, startedAt: iso(session.startedAt), batches: session.batch || 0, mode: session.auto ? 'automatic' : 'review',
        options: session.auto && session.options || null, state: session.state || '', recoveryFile: session.recovery && session.recovery.filename || '' },
      selected: rec.total, accountedFor: rec.accounted, counts: rec.counts,
      files: entries.map(rowOf)
    };
  }

  /* A spreadsheet treats a cell that starts with = + - @ (or a tab/return) as a formula, and file names
     are not ours to trust. A leading apostrophe makes it plain text. */
  function csvCell(v) {
    if (typeof v === 'number') return String(v);
    var s = String(v === undefined || v === null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function manifestCSV(session, now) {
    var m = manifest(session, now);
    var lines = [COLUMNS.join(',')];
    m.files.forEach(function (r) { lines.push(COLUMNS.map(function (c) { return csvCell(r[c]); }).join(',')); });
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  /* ---------------- session journal (the pure parts; storage is js/journal.js) ---------------- */

  var JOURNAL_STATES = { running: 1, paused: 1, finished: 1, cancelled: 1, rolledback: 1 };
  var FINAL_STATES = { finished: 1, cancelled: 1, rolledback: 1 };
  var MAX_ENTRIES = 20000;

  function cleanText(v, n) { return typeof v === 'string' ? v.slice(0, n) : ''; }
  function cleanEntry(e) {
    return {
      name: cleanText(e.name, 500), size: cleanNum(e.size), modified: cleanNum(e.modified), kind: cleanText(e.kind, 12),
      status: ORDER.indexOf(e.status) >= 0 ? e.status : STATUS.PENDING, detail: cleanText(e.detail, 600),
      title: cleanText(e.title, 200), proposedTitle: cleanText(e.proposedTitle, 200), chapters: cleanNum(e.chapters), words: cleanNum(e.words),
      fileSha: cleanHash(e.fileSha), contentSha: cleanHash(e.contentSha), duplicateOf: cleanText(e.duplicateOf, 600),
      batch: cleanNum(e.batch), bookId: cleanText(e.bookId, 64), importedAt: cleanNum(e.importedAt), converter: cleanText(e.converter, 40),
      rolledBack: e.rolledBack === true
    };
  }
  function cleanBatch(b) {
    return {
      n: cleanNum(b.n), intentAt: cleanNum(b.intentAt), committedAt: cleanNum(b.committedAt), aborted: b.aborted === true,
      items: (Array.isArray(b.items) ? b.items : []).slice(0, 5000).map(function (i) {
        return { entry: cleanNum(i && i.entry), bookId: cleanText(i && i.bookId, 64), title: cleanText(i && i.title, 200), fp: cleanHash(i && i.fp) };
      }).filter(function (i) { return i.bookId; })
    };
  }

  /* What is written to the journal: everything about the session except files and text. */
  function journalRecord(s, now) {
    var o = s.options || {}, r = s.recovery;
    return {
      v: 1, id: String(s.id), startedAt: cleanNum(s.startedAt), updatedAt: now || Date.now(),
      state: JOURNAL_STATES[s.state] ? s.state : 'paused',
      options: { naming: o.naming === 'filename' ? 'filename' : 'document', unique: o.unique !== false, dup: o.dup === 'import' || o.dup === 'ask' ? o.dup : 'skip' },
      recovery: r && r.filename ? { filename: cleanText(r.filename, 200), bytes: cleanNum(r.bytes), books: cleanNum(r.books), at: cleanNum(r.at) } : null,
      saved: cleanNum(s.saved), batchCount: cleanNum(s.batch), note: cleanText(s.note, 600),
      entries: s.entries.slice(0, MAX_ENTRIES).map(cleanEntry),
      batches: (s.journalBatches || []).map(cleanBatch)
    };
  }

  /* A record read back from storage is rebuilt the same way: the journal is data too. */
  function cleanRecord(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || !Array.isArray(raw.entries)) return null;
    var r = journalRecord({
      id: raw.id, startedAt: raw.startedAt, state: raw.state, options: raw.options, recovery: raw.recovery, saved: raw.saved, batch: raw.batchCount,
      note: raw.note, entries: raw.entries.filter(function (e) { return e && typeof e === 'object'; }), journalBatches: Array.isArray(raw.batches) ? raw.batches.filter(Boolean) : []
    }, cleanNum(raw.updatedAt));
    return r;
  }

  function isFinal(record) { return !!FINAL_STATES[record.state]; }

  /* The book as it was written, as text to be hashed. Edit the title, a chapter, the author or the cover and it changes;
     ids, timestamps and word counts are left out because opening a book moves them. */
  function bookFingerprintText(book) {
    return JSON.stringify([String(book.title || ''), String(book.author || ''), typeof book.cover === 'string' ? book.cover : '', book.notePlacement === 'end' ? 'end' : 'foot',
      (book.chapters || []).map(function (c) { return [String(c.title || ''), String(c.content || '')]; })]);
  }

  /* A batch with an intent but no commit mark: did the library write happen? Judged only from what the library holds. */
  function settleBatches(record, presentIds) {
    var out = [];
    record.batches.forEach(function (b) {
      if (b.committedAt || b.aborted || !b.items.length) return;
      var here = b.items.filter(function (i) { return presentIds[i.bookId] === true; }).length;
      out.push({ n: b.n, outcome: here === b.items.length ? 'committed' : here === 0 ? 'notCommitted' : 'partial' });
    });
    return out;
  }

  /* Which books a rollback would remove. Only books this session wrote (by id), and only while they are still exactly as written.
     fpNow maps a present book's id to the fingerprint it has now. */
  function rollbackPlan(record, presentIds, fpNow) {
    var plan = { remove: [], keep: [], missing: [] }, seen = {};
    record.batches.forEach(function (b) {
      b.items.forEach(function (i) {
        if (seen[i.bookId]) return;
        seen[i.bookId] = true;
        if (presentIds[i.bookId] !== true) plan.missing.push({ id: i.bookId, title: i.title });
        else if (i.fp && fpNow[i.bookId] === i.fp) plan.remove.push({ id: i.bookId, title: i.title });
        else plan.keep.push({ id: i.bookId, title: i.title, reason: i.fp ? 'it has been edited since it was imported' : 'it has no record of how it was imported' });
      });
    });
    return plan;
  }

  /* Choose the files again to resume: pair them with the journal's entries by name and size, each file once. */
  function matchFiles(entries, files) {
    var pool = {}, byEntry = {}, used = {}, missing = [], extra = [];
    files.forEach(function (f, i) { var k = f.name + '\u0000' + f.size; (pool[k] = pool[k] || []).push(i); });
    entries.forEach(function (e, i) {
      var list = pool[e.name + '\u0000' + e.size];
      if (list && list.length) { byEntry[i] = list.shift(); used[byEntry[i]] = true; }
    });
    entries.forEach(function (e, i) { if (byEntry[i] === undefined) missing.push(i); });
    files.forEach(function (f, i) { if (!used[i]) extra.push(i); });
    return { byEntry: byEntry, missing: missing, extra: extra };
  }

  return {
    journalRecord: journalRecord, cleanRecord: cleanRecord, isFinal: isFinal, bookFingerprintText: bookFingerprintText,
    settleBatches: settleBatches, rollbackPlan: rollbackPlan, matchFiles: matchFiles,
    STATUS: STATUS, LABEL: LABEL, ORDER: ORDER, LIMITS: LIMITS, COLUMNS: COLUMNS,
    classify: classify, naturalCompare: naturalCompare, stem: stem, budget: budget,
    sha256Sync: sha256Sync, sha256Hex: sha256Hex, utf8: utf8, contentKey: contentKey,
    cleanSources: cleanSources, indexLibrary: indexLibrary, duplicateOf: duplicateOf,
    reconcile: reconcile, manifest: manifest, manifestCSV: manifestCSV, csvCell: csvCell
  };
}));
