/* ============================================================
   Rebel Archives: large-library backup engine (D-024)

   A library is never turned into one string. It is written as a SET of ordinary v1 backup files, each small
   enough for a Blob and for JSON.parse, laid out exactly as JSON.stringify(library, null, 2) lays out a library
   plus one trailing "integrity" member (per-book SHA-256). It is read by walking the file in slices and noting
   where each book starts and ends, then parsing ONE book at a time. Nothing here touches storage or the DOM, so it
   runs in Node and the tests can push libraries past the 536,870,888-character string limit through it.

   Source interface (reading):  { size: bytes, read(start, end) -> Promise<Uint8Array> }
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(typeof require === 'function' ? require('./batch.js') : null);
  else root.RebelBackup = factory(root.RebelBatch);
}(typeof self !== 'undefined' ? self : this, function (Batch) {
  'use strict';

  var MIB = 1048576;
  var FORMAT = 'writing-studio-backup';
  var DEFAULTS = {
    partBytes: 128 * MIB,      // aim for parts about this big (D-024); a single bigger book gets a part to itself
    sliceBytes: 8 * MIB,       // how much of a file is looked at once while scanning
    maxBookBytes: 400 * MIB    // a book whose JSON is larger than this cannot be decoded as one string; it is reported, not attempted
  };

  function BackupError(message, code, extra) {
    var e = new Error(message);
    e.name = 'BackupError'; e.code = code || 'backup';
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  var tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };
  function Yielder() {
    var last = Date.now();
    return function () { if (Date.now() - last < 40) return Promise.resolve(); last = Date.now(); return tick(); };
  }

  function sha256Hex(bytes) {
    if (Batch && Batch.sha256Hex) return Batch.sha256Hex(bytes);
    return Promise.reject(BackupError('No SHA-256 is available here.', 'no-hash'));
  }

  /* ---------------------------------------------------------------- *
   * Writing: a streaming JSON.stringify(value, null, 2)
   * ---------------------------------------------------------------- */

  /* Collects pieces without ever joining them: small strings are merged up to 64 KiB, a big string (a chapter's text,
     a picture) is kept as its own piece, so it is passed through rather than copied into a larger string. */
  function Out() { this.parts = []; this.buf = ''; }
  Out.prototype.add = function (s) {
    if (s.length > 65536) { if (this.buf) { this.parts.push(this.buf); this.buf = ''; } this.parts.push(s); }
    else { this.buf += s; if (this.buf.length > 65536) { this.parts.push(this.buf); this.buf = ''; } }
  };
  Out.prototype.done = function () { if (this.buf) { this.parts.push(this.buf); this.buf = ''; } return this.parts; };

  var INDENT = [''];
  function pad(depth) { while (INDENT.length <= depth) INDENT.push(INDENT[INDENT.length - 1] + '  '); return INDENT[depth]; }

  /* Same output as JSON.stringify(value, null, 2) for the value placed at `depth` (0 = top level). */
  function writeValue(out, value, depth, path) {
    if (depth > 64) throw new TypeError('Converting circular structure to JSON (or nesting deeper than 64)');
    if (value && typeof value.toJSON === 'function') value = value.toJSON();
    if (value && typeof value === 'object') {
      var tag = Object.prototype.toString.call(value);
      if (tag === '[object Number]' || tag === '[object String]' || tag === '[object Boolean]') value = value.valueOf();
    }
    if (value === null) { out.add('null'); return true; }
    var t = typeof value;
    if (t === 'undefined' || t === 'function' || t === 'symbol') return false;
    if (t === 'string') {
      try { out.add(JSON.stringify(value)); }
      catch (e) { throw BackupError('A piece of text is too large to write (' + value.length.toLocaleString() + ' characters)' + (path ? ' in ' + path : '') + '.', 'too-large', { path: path }); }
      return true;
    }
    if (t === 'number') { out.add(isFinite(value) ? String(value) : 'null'); return true; }
    if (t === 'boolean') { out.add(value ? 'true' : 'false'); return true; }
    if (t === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
    var inner = pad(depth + 1), close = pad(depth);
    if (Array.isArray(value)) {
      if (!value.length) { out.add('[]'); return true; }
      out.add('[');
      for (var i = 0; i < value.length; i++) {
        out.add((i ? ',\n' : '\n') + inner);
        if (!writeValue(out, value[i], depth + 1, path)) out.add('null');
      }
      out.add('\n' + close + ']');
      return true;
    }
    var keys = Object.keys(value), first = true;
    for (var k = 0; k < keys.length; k++) {
      var v = value[keys[k]];
      var tv = typeof v;
      if (v === undefined || tv === 'function' || tv === 'symbol') continue;
      out.add((first ? '{\n' : ',\n') + inner + JSON.stringify(keys[k]) + ': ');
      first = false;
      writeValue(out, v, depth + 1, path ? path + '.' + keys[k] : keys[k]);
    }
    out.add(first ? '{}' : '\n' + close + '}');
    return true;
  }

  function stringifySmall(value, depth) { var o = new Out(); writeValue(o, value, depth || 0); return o.done().join(''); }

  /* How much a book will weigh in a file, without serializing it. Text is counted in characters (UTF-8 is never
     fewer bytes), plus a little for every field and chapter. */
  function estimateBook(b) {
    var n = 1024 + (typeof b.cover === 'string' ? b.cover.length : 0);
    (b.chapters || []).forEach(function (c) { n += 160 + String(c.content || '').length + String(c.title || '').length; });
    return n;
  }

  /* Group the books, in library order, into parts of about partBytes. A book is never split. */
  function planParts(books, partBytes) {
    var limit = partBytes || DEFAULTS.partBytes, parts = [], from = 0, size = 0;
    books.forEach(function (b, i) {
      var e = estimateBook(b);
      if (i > from && size + e > limit) { parts.push({ from: from, to: i, bytes: size }); from = i; size = 0; }
      size += e;
    });
    if (books.length || !parts.length) parts.push({ from: from, to: books.length, bytes: size });
    return parts;
  }

  function countChapters(books) { return books.reduce(function (n, b) { return n + (b && Array.isArray(b.chapters) ? b.chapters.length : 0); }, 0); }

  function randomId() {
    var a = '';
    for (var i = 0; i < 4; i++) a += Math.floor(Math.random() * 4294967296).toString(16).padStart(8, '0');
    return a;
  }

  /* Write one file of a backup: the books from `books`, laid out as JSON.stringify(library, null, 2) would lay them
     out, with the integrity trailer last. Resolves { blob, bytes, books, chapters, integrity }.
       o.meta        the library's other members, in order (version, settings, ...). Books go where `books` is, or last.
       o.books       the books for THIS file
       o.set         null, or { id, part, parts, books, chapters } describing the whole backup
       o.onProgress  ({ phase: 'writing', done, total }) after each book
       o.cancelled   () -> true to stop (rejects with code 'cancelled')
       o.collect     false: hand every finished piece, in order, to o.onSegment(blob) (it may return a promise) instead of
                     composing a Blob: for writing a file of any size with bounded memory */
  function writePart(o) {
    var meta = o.meta || { version: 1 }, books = o.books || [], yieldNow = Yielder();
    var before = [], after = [], booksAt = Object.keys(meta).indexOf('books');
    Object.keys(meta).forEach(function (k, i) {
      if (k === 'books' || k === 'integrity') return;
      (booksAt >= 0 && i > booksAt ? after : before).push(k);
    });
    var segments = [], entries = [], total = books.length;

    var head = new Out();
    head.add('{');
    var first = true;
    function member(out, key, value) {
      var probe = new Out();
      if (!writeValue(probe, value, 1, key)) return;
      out.add((first ? '\n' : ',\n') + '  ' + JSON.stringify(key) + ': ');
      first = false;
      probe.done().forEach(function (p) { out.add(p); });
    }
    before.forEach(function (k) { member(head, k, meta[k]); });
    head.add((first ? '\n' : ',\n') + '  "books": ' + (books.length ? '[' : '[]'));
    first = false;
    var headBlob = new Blob(head.done());
    var headDone = o.collect === false && o.onSegment ? Promise.resolve(o.onSegment(headBlob)) : (segments.push(headBlob), Promise.resolve());

    var chain = headDone;
    books.forEach(function (book, i) {
      chain = chain.then(function () {
        if (o.cancelled && o.cancelled()) throw BackupError('Stopped.', 'cancelled');
        var out = new Out();
        out.add('\n    ');
        var at = 'book ' + (i + 1) + (book && book.title ? ' (“' + String(book.title).slice(0, 40) + '”)' : '');
        // The book's own bytes, from its "{" to its "}": exactly what a reader will later find between the separators.
        var bookOut = new Out();
        writeValue(bookOut, book, 2, at);
        var bookBlob = new Blob(bookOut.done());
        return bookBlob.arrayBuffer().then(function (buf) { return sha256Hex(new Uint8Array(buf)); }).then(function (hex) {
          entries.push({ id: book && typeof book.id === 'string' ? book.id : '', bytes: bookBlob.size, sha256: hex });
          var lead = new Blob([i ? ',\n    ' : '\n    ']);
          var handed = o.collect === false && o.onSegment
            ? Promise.resolve(o.onSegment(lead)).then(function () { return o.onSegment(bookBlob); })
            : (segments.push(lead), segments.push(bookBlob), null);
          return Promise.resolve(handed).then(function () {
            if (o.onProgress) o.onProgress({ phase: 'writing', done: i + 1, total: total });
            return yieldNow();
          });
        });
      });
    });

    return chain.then(function () {
      var tail = new Out();
      tail.add((books.length ? '\n  ]' : ''));
      var f2 = false;
      after.forEach(function (k) { var pr = new Out(); if (!writeValue(pr, meta[k], 1, k)) return; tail.add(',\n  ' + JSON.stringify(k) + ': '); pr.done().forEach(function (p) { tail.add(p); }); f2 = true; });
      var integrity = {
        format: FORMAT, formatVersion: 1, algorithm: 'sha256',
        books: entries.length, chapters: countChapters(books),
        totalBooks: o.set ? o.set.books : entries.length, totalChapters: o.set ? o.set.chapters : countChapters(books),
        set: o.set || null,
        items: entries
      };
      tail.add(',\n  "integrity": ');
      writeValue(tail, integrity, 1, 'integrity');
      tail.add('\n}');
      var tailBlob = new Blob(tail.done());
      if (o.collect === false) {
        return Promise.resolve(o.onSegment && o.onSegment(tailBlob)).then(function () {
          return { blob: null, bytes: 0, books: entries.length, chapters: integrity.chapters, integrity: integrity };
        });
      }
      segments.push(tailBlob);
      var blob = new Blob(segments);
      return { blob: blob, bytes: blob.size, books: entries.length, chapters: integrity.chapters, integrity: integrity };
    });
  }

  /* ---------------------------------------------------------------- *
   * Reading: find where everything is without decoding the file
   * ---------------------------------------------------------------- */

  function sourceFromBlob(blob) {
    return { size: blob.size, name: blob.name || '', read: function (a, b) { return blob.slice(a, b).arrayBuffer().then(function (x) { return new Uint8Array(x); }); } };
  }
  function sourceFromBytes(bytes) {
    return { size: bytes.length, name: '', read: function (a, b) { return Promise.resolve(bytes.subarray(a, b)); } };
  }

  var WS = { 32: 1, 9: 1, 10: 1, 13: 1 };
  var BOM = [0xEF, 0xBB, 0xBF];

  function describeByte(c) { return c >= 32 && c < 127 ? '“' + String.fromCharCode(c) + '”' : 'a byte (0x' + c.toString(16) + ')'; }

  /* A scanner for the part of JSON that matters here: the root, its members, and the elements of a member that is an
     array (the books). Strings are skipped with native indexOf, so the cost is dominated by the file read, not by
     JavaScript looking at every byte. Everything else inside a value is only counted for nesting. */
  function Scanner() {
    this.depth = 0; this.frames = []; this.inStr = false; this.esc = false; this.strKind = '';
    this.prim = false; this.primStart = 0; this.val = []; this.rootType = ''; this.done = false;
    this.members = []; this.rootElems = []; this.cur = null; this.keyStart = 0; this.lastSig = 0;
    this.bs = -1; this.q = -1; this.bomDone = false; this.bomPos = 0; this.bom = 0;
  }
  Scanner.prototype.fail = function (msg, abs, code) { throw BackupError(msg + ' (at byte ' + abs.toLocaleString() + ').', code || 'damaged', { offset: abs }); };

  Scanner.prototype.valueStart = function (abs) { this.val[this.frames.length] = abs; var f = this.frames[this.frames.length - 1]; if (f) f.state = 'inval'; };
  Scanner.prototype.valueEnd = function (end) {
    var level = this.frames.length, start = this.val[level], f = this.frames[level - 1];
    if (f) f.state = 'comma';
    if (level === 1) {
      if (this.rootType === 'o') { this.cur.start = start; this.cur.end = end; this.members.push(this.cur); this.cur = null; }
      else this.rootElems.push({ start: start, end: end });
    } else if (level === 2 && this.cur && this.cur.isArray) {
      this.cur.elems.push({ start: start, end: end });
    }
  };

  Scanner.prototype.open = function (c, abs) {
    var opaque = this.depth - this.frames.length;
    if (opaque > 0) { this.depth++; return; }
    var f = this.frames[this.frames.length - 1];
    if (f) {
      if (f.state !== 'value' && f.state !== 'value0') this.fail('Unexpected ' + describeByte(c), abs);
      this.valueStart(abs);
    }
    var isArray = c === 91;
    if (!f) { this.rootType = isArray ? 'a' : 'o'; this.frames.push({ type: isArray ? 'a' : 'o', state: isArray ? 'value0' : 'key' }); }
    else if (this.frames.length === 1 && this.rootType === 'o' && isArray) {
      this.cur.isArray = true; this.cur.elems = [];
      this.frames.push({ type: 'a', state: 'value0' });
    }
    this.depth++;
  };

  Scanner.prototype.close = function (c, abs) {
    var opaque = this.depth - this.frames.length;
    if (opaque > 0) {
      this.depth--;
      if (this.depth === this.frames.length) this.valueEnd(abs + 1);
      return;
    }
    var f = this.frames[this.frames.length - 1];
    if (!f) this.fail('Unexpected ' + describeByte(c), abs);
    var want = f.type === 'o' ? 125 : 93;
    if (c !== want) this.fail('Unexpected ' + describeByte(c), abs);
    var ok = f.type === 'o' ? ((f.state === 'key' && !f.afterComma) || f.state === 'comma') : (f.state === 'value0' || f.state === 'comma');
    if (!ok) this.fail(f.state === 'key' || f.state === 'value' ? 'A comma with nothing after it' : 'Unexpected ' + describeByte(c), abs);
    this.frames.pop(); this.depth--;
    if (this.frames.length) this.valueEnd(abs + 1); else { this.done = true; this.rootEnd = abs + 1; }
  };

  Scanner.prototype.primEnd = function (abs) { this.prim = false; this.valueEnd(abs); };

  Scanner.prototype.structural = function (c, abs) {
    var opaque = this.depth - this.frames.length;
    if (opaque > 0) { if (c === 123 || c === 91) this.depth++; else if (c === 125 || c === 93) this.close(c, abs); return; }
    if (this.done) this.fail('Unexpected data after the end of the backup: ' + describeByte(c), abs);
    var f = this.frames[this.frames.length - 1];
    if (c === 123 || c === 91) { this.open(c, abs); return; }
    if (c === 125 || c === 93) { if (this.prim) this.primEnd(abs); this.close(c, abs); return; }
    if (!f) this.fail('The file does not start with a backup (found ' + describeByte(c) + ')', abs, 'not-backup');
    if (c === 44) {                                   // ,
      if (this.prim) this.primEnd(abs);
      if (f.state !== 'comma') this.fail('Unexpected comma', abs);
      f.state = f.type === 'o' ? 'key' : 'value'; f.afterComma = true;
      return;
    }
    if (c === 58) {                                   // :
      if (f.type !== 'o' || f.state !== 'colon') this.fail('Unexpected colon', abs);
      f.state = 'value';
      return;
    }
  };

  Scanner.prototype.feed = function (buf, base) {
    var n = buf.length, i = 0, c, q, b;
    this.q = -1; this.bs = -1;                    // positions are relative to this slice
    if (!this.bomDone) {                           // a UTF-8 byte order mark, possibly split across slices
      while (i < n && this.bomPos < 3 && buf[i] === BOM[this.bomPos]) { this.bomPos++; i++; }
      if (this.bomPos === 3) { this.bom = 3; this.bomDone = true; }
      else if (i < n) { if (this.bomPos > 0) this.fail('The file starts with a damaged byte order mark', base + i); this.bomDone = true; }
    }
    while (i < n) {
      if (this.inStr) {
        if (this.esc) { this.esc = false; i++; continue; }
        if (this.q < i) { q = buf.indexOf(34, i); this.q = q < 0 ? n : q; }
        if (this.bs < i) { b = buf.indexOf(92, i); this.bs = b < 0 ? n : b; }
        if (this.bs < this.q) { i = this.bs + 1; if (i >= n) { this.esc = true; i = n; } else i++; continue; }
        if (this.q >= n) { i = n; break; }
        this.inStr = false; this.lastSig = base + this.q;
        this.strEnd(base + this.q);
        i = this.q + 1;
        continue;
      }
      c = buf[i];
      if (WS[c]) { if (this.prim) this.primEnd(base + i); i++; continue; }
      if (this.depth - this.frames.length > 0 && !this.prim) {
        // inside a value nobody needs the detail of: only strings and nesting matter
        if (c === 34) { this.inStr = true; this.strKind = 'opaque'; this.q = -1; this.bs = -1; }
        else if (c === 123 || c === 91 || c === 125 || c === 93) this.structural(c, base + i);
        i++;
        continue;
      }
      if (this.done) this.fail('Unexpected data after the end of the backup: ' + describeByte(c), base + i);
      if (c === 34) {
        var f = this.frames[this.frames.length - 1];
        if (!f) this.fail('The file does not start with a backup (found ' + describeByte(c) + ')', base + i, 'not-backup');
        if (f.type === 'o' && f.state === 'key') { this.strKind = 'key'; this.keyStart = base + i; f.afterComma = false; }
        else if (f.state === 'value' || f.state === 'value0') { this.strKind = 'value'; this.valueStart(base + i); }
        else this.fail('Unexpected text', base + i);
        this.inStr = true; this.q = -1; this.bs = -1; i++; continue;
      }
      if (c === 123 || c === 91 || c === 125 || c === 93 || c === 44 || c === 58) { this.structural(c, base + i); i++; continue; }
      // a number, true, false or null
      if (this.prim) { i++; continue; }
      var g = this.frames[this.frames.length - 1];
      if (!g) this.fail('The file does not start with a backup (found ' + describeByte(c) + ')', base + i, 'not-backup');
      if (g.state !== 'value' && g.state !== 'value0') this.fail('Unexpected ' + describeByte(c), base + i);
      this.valueStart(base + i); this.prim = true; i++;
    }
  };

  Scanner.prototype.strEnd = function (abs) {
    if (this.strKind === 'key') {
      var f = this.frames[this.frames.length - 1];
      f.state = 'colon';
      this.cur = { keyStart: this.keyStart, keyEnd: abs + 1, start: 0, end: 0, isArray: false, elems: null };
    } else if (this.strKind === 'value') this.valueEnd(abs + 1);
    this.strKind = '';
  };

  /* Walk the whole file. Resolves { size, bom, rootType, members: [{ key, start, end, elems }], elems } with byte spans.
     members' keys are decoded here (they are short); books are the elems of the member named "books" (or the root
     elements when the file is a bare array). */
  function scan(source, o) {
    o = o || {};
    var sc = new Scanner(), slice = o.sliceBytes || DEFAULTS.sliceBytes, yieldNow = Yielder();
    function step(pos) {
      if (pos >= source.size) return Promise.resolve();
      if (o.cancelled && o.cancelled()) return Promise.reject(BackupError('Stopped.', 'cancelled'));
      return source.read(pos, Math.min(source.size, pos + slice)).then(function (buf) {
        if (!buf.length) throw BackupError('The file could not be read to the end (a read returned nothing at byte ' + pos.toLocaleString() + ').', 'read', { offset: pos });
        sc.feed(buf, pos);
        if (o.onProgress) o.onProgress({ phase: 'scanning', done: pos + buf.length, total: source.size });
        return yieldNow().then(function () { return step(pos + buf.length); });
      });
    }
    return step(0).then(function () {
      if (!sc.rootType) throw BackupError('The file is empty.', 'empty', { offset: 0 });
      if (!sc.done) throw BackupError('The file ends in the middle of the backup (at byte ' + source.size.toLocaleString() + '). It is incomplete, probably because a download or copy was interrupted.', 'truncated', { offset: source.size });
      var keyReads = sc.members.map(function (m) {
        return source.read(m.keyStart, m.keyEnd).then(function (kb) { m.key = JSON.parse(new TextDecoder('utf-8').decode(kb)); });
      });
      return Promise.all(keyReads).then(function () {
        return { size: source.size, bom: sc.bom, rootType: sc.rootType, rootStart: sc.bom, rootEnd: sc.rootEnd, members: sc.members, elems: sc.rootElems };
      });
    });
  }

  function bookSpans(structure) {
    if (structure.rootType === 'a') return structure.elems;
    var m = structure.members.filter(function (x) { return x.key === 'books' && x.isArray; })[0];
    if (m) return m.elems;
    var single = structure.members.filter(function (x) { return x.key === 'chapters' && x.isArray; })[0];
    if (single) return [{ start: structure.rootStart, end: structure.rootEnd }];   // one book on its own
    return null;
  }

  function decode(bytes) { return new TextDecoder('utf-8').decode(bytes); }

  /* Read a backup (or a bare array of books, or one book): resolves
       { data, check }   data = { <other members>, books: [...] }  (books parsed, one at a time)
                         check = { hasIntegrity, verified, unchecked, problems: [..], set, bytes, books, chapters }
     o.onBook(book, index) may be given to stream books out instead of collecting them (data.books is then []).
     o.verify (default true) checks every book's bytes against the trailer. A mismatch is a problem, not an exception:
     the caller decides, because a damaged book in an otherwise good backup is worth knowing about. */
  function read(source, o) {
    o = o || {};
    var yieldNow = Yielder();
    return scan(source, o).then(function (st) {
      var spans = bookSpans(st);
      if (!spans) throw BackupError('This does not look like a Writing Studio backup: there is no list of books in it.', 'no-books');
      var data = {}, integrity = null, problems = [];
      // Keep the file's own order of members, so what comes back is laid out like what went in.
      var hasBooks = st.members.some(function (m) { return m.key === 'books' && m.isArray; });
      var singleBook = st.rootType === 'o' && !hasBooks;          // the root IS a book: its fields are not library members
      if (!singleBook) st.members.forEach(function (m) { data[m.key] = m.key === 'books' && m.isArray ? [] : undefined; });
      if (singleBook || !hasBooks) data.books = [];
      var others = singleBook ? [] : st.members.filter(function (m) { return m.key !== 'books' || !m.isArray; });
      var chain = Promise.all(others.map(function (m) {
        if (m.end - m.start > 64 * MIB) { data[m.key] = undefined; problems.push('The member “' + m.key + '” is too large to read here and was skipped.'); return null; }
        return source.read(m.start, m.end).then(function (b) {
          try { data[m.key] = JSON.parse(decode(b)); }
          catch (e) { throw BackupError('The member “' + m.key + '” is damaged: ' + e.message, 'damaged', { offset: m.start }); }
        });
      })).then(function () {
        integrity = data.integrity && data.integrity.format === FORMAT ? data.integrity : null;
        delete data.integrity;
        if (integrity && Array.isArray(integrity.items) && integrity.items.length !== spans.length) {
          problems.push('The backup says it holds ' + integrity.items.length + ' books but ' + spans.length + ' were found in it.');
        }
      });
      var verified = 0, unchecked = 0, chapters = 0, doVerify = o.verify !== false;
      spans.forEach(function (sp, i) {
        chain = chain.then(function () {
          if (o.cancelled && o.cancelled()) throw BackupError('Stopped.', 'cancelled');
          var label = 'Book ' + (i + 1);
          if (sp.end - sp.start > (o.maxBookBytes || DEFAULTS.maxBookBytes)) {
            throw BackupError(label + ' is ' + Math.round((sp.end - sp.start) / MIB).toLocaleString() + ' MiB on its own, which is more than this browser can read as one piece.', 'book-too-large', { offset: sp.start, index: i });
          }
          return source.read(sp.start, sp.end).then(function (bytes) {
            var entry = integrity && integrity.items && integrity.items[i];
            // o.hashAll (D-027): hash every book even when the file has no checksums, so a later pass can tell whether the file changed.
            var hashed = (doVerify && entry) || o.hashAll ? sha256Hex(bytes) : Promise.resolve(null);
            return hashed.then(function (hex) {
              if (entry && doVerify) {
                if (hex === entry.sha256 && bytes.length === entry.bytes) verified++;
                else problems.push(label + (entry.id ? ' (' + entry.id + ')' : '') + ' does not match its checksum: it was changed or damaged after the backup was made.');
              } else unchecked++;
              var book;
              try { book = JSON.parse(decode(bytes)); }
              catch (e) { throw BackupError(label + ' is damaged and could not be read (' + e.message + ').', 'damaged', { offset: sp.start, index: i }); }
              if (book && Array.isArray(book.chapters)) chapters += book.chapters.length;
              // onBook may return a promise (D-027: staging writes each book before the next is read); `info` says what the bytes were.
              var handled = o.onBook ? o.onBook(book, i, { sha256: hex, bytes: bytes.length, expected: entry || null }) : (data.books.push(book), null);
              if (o.onProgress) o.onProgress({ phase: 'reading', done: i + 1, total: spans.length });
              return Promise.resolve(handled).then(function () { return yieldNow(); });
            });
          });
        });
      });
      return chain.then(function () {
        var set = integrity && integrity.set ? integrity.set : null;
        return {
          data: data,
          check: { shape: st.rootType === 'a' ? 'array' : (singleBook ? 'book' : 'library'), hasIntegrity: !!integrity, verified: verified, unchecked: unchecked, problems: problems, set: set, bytes: source.size, books: spans.length, chapters: chapters,
            totalBooks: integrity ? integrity.totalBooks : spans.length }
        };
      });
    });
  }

  /* Check a file without keeping anything: every book is hashed and parsed, then dropped. */
  function check(source, o) {
    var opts = {}; Object.keys(o || {}).forEach(function (k) { opts[k] = o[k]; });
    opts.onBook = function () {};
    return read(source, opts).then(function (r) { return r.check; });
  }

  /* ---------------------------------------------------------------- *
   * Verifying what was just written: read it back, book by book, against the library in memory
   * ---------------------------------------------------------------- */

  /* Deep equality as JSON would see it: what a round trip through a file must give back. */
  function jsonEqual(a, b) {
    if (a && typeof a.toJSON === 'function') a = a.toJSON();
    var ta = typeof a;
    if (ta === 'number') return isFinite(a) ? a === b : b === null;
    if (a === null || b === null) return a === b;
    if (ta !== 'object') return a === b;
    if (typeof b !== 'object') return false;
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) {
        var x = a[i];
        if (x === undefined || typeof x === 'function' || typeof x === 'symbol') { if (b[i] !== null) return false; }
        else if (!jsonEqual(x, b[i])) return false;
      }
      return true;
    }
    if (Array.isArray(b)) return false;
    var ka = Object.keys(a).filter(function (k) { var v = a[k], t = typeof v; return v !== undefined && t !== 'function' && t !== 'symbol'; });
    var kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var j = 0; j < ka.length; j++) {
      if (!Object.prototype.hasOwnProperty.call(b, ka[j])) return false;
      if (!jsonEqual(a[ka[j]], b[ka[j]])) return false;
    }
    return true;
  }

  /* Resolves { ok, problems }. `written` is writePart's result. Never parses more than one book at a time. */
  function verifyWritten(blob, books, written, o) {
    o = o || {};
    var problems = [], i = 0;
    return read(sourceFromBlob(blob), { verify: true, cancelled: o.cancelled,
      onProgress: o.onProgress ? function (p) { o.onProgress({ phase: p.phase === 'reading' ? 'verifying' : p.phase, done: p.done, total: p.total }); } : null,
      onBook: function (book, idx) {
        var orig = books[idx];
        if (!orig) problems.push('Book ' + (idx + 1) + ' was written but is not in the library.');
        else if (!jsonEqual(orig, book)) problems.push('Book ' + (idx + 1) + ' (“' + String(orig.title || '').slice(0, 40) + '”) does not read back the same as it is in the library.');
        i++;
      } }).then(function (r) {
      r.check.problems.forEach(function (p) { problems.push(p); });
      if (i !== books.length) problems.push('The file holds ' + i + ' books but the library has ' + books.length + ' for it.');
      if (written && written.integrity && r.check.verified !== books.length) problems.push('Only ' + r.check.verified + ' of ' + books.length + ' books could be checked against their checksums.');
      return { ok: problems.length === 0, problems: problems, check: r.check };
    });
  }

  /* ---------------------------------------------------------------- *
   * Sets: several files that are one backup
   * ---------------------------------------------------------------- */

  /* checks: [{ name, check }] as returned by check()/read(). Resolves { ok, complete, problems, order, set }. */
  function assembleSet(items) {
    var problems = [], withSet = items.filter(function (x) { return x.check && x.check.set; });
    if (!withSet.length) return { ok: true, complete: true, problems: problems, order: items.map(function (_, i) { return i; }), set: null, standalone: true };
    var id = withSet[0].check.set.id, parts = withSet[0].check.set.parts;
    var seen = {}, order = [];
    items.forEach(function (x, i) {
      var s = x.check && x.check.set;
      if (!s) { problems.push('“' + x.name + '” is not part of this backup set (it has no part number).'); return; }
      if (s.id !== id) { problems.push('“' + x.name + '” belongs to a different backup (made at another time).'); return; }
      if (seen[s.part] !== undefined) { problems.push('Part ' + s.part + ' of ' + parts + ' was chosen twice (“' + items[seen[s.part]].name + '” and “' + x.name + '”).'); return; }
      seen[s.part] = i;
    });
    var missing = [];
    for (var p = 1; p <= parts; p++) { if (seen[p] === undefined) missing.push(p); else order.push(seen[p]); }
    if (missing.length) problems.push('Missing ' + (missing.length === 1 ? 'part ' : 'parts ') + missing.join(', ') + ' of ' + parts + '. Choose every file of the backup together.');
    return { ok: problems.length === 0, complete: !missing.length, problems: problems, order: order, set: { id: id, parts: parts, books: withSet[0].check.set.books, chapters: withSet[0].check.set.chapters }, standalone: false };
  }

  return {
    FORMAT: FORMAT, DEFAULTS: DEFAULTS, BackupError: BackupError,
    writeValue: writeValue, stringify: stringifySmall, estimateBook: estimateBook, planParts: planParts, countChapters: countChapters, randomId: randomId,
    writePart: writePart, sourceFromBlob: sourceFromBlob, sourceFromBytes: sourceFromBytes,
    scan: scan, bookSpans: bookSpans, read: read, check: check, verifyWritten: verifyWritten, jsonEqual: jsonEqual, assembleSet: assembleSet
  };
}));
