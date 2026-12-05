/* Deterministic, realistically shaped synthetic library for the D-025 / D-026 design measurements (nothing here is real
   content). Shape comes from the owner-reported inventory figures only: hundreds of books, ~14 chapters per book,
   mostly small text chapters, a few thousand embedded images of a few hundred KB. Runs in the browser page: the library is
   never built whole, a book is generated, used and dropped, so the prototypes can walk multi-gigabyte libraries.
   Window global: DesignShape. */
(function (root) {
  'use strict';
  var ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', CODES = new Uint8Array(64);
  for (var i = 0; i < 64; i++) CODES[i] = ALPH.charCodeAt(i);
  var WORDS = ('archive source debate chapter account witness record letter claim margin reading evidence period ' +
    'translation argument reply review passage fragment testimony version dispute context custom ledger notes').split(' ');
  var dec = new TextDecoder('latin1');

  function xs(seed) { var s = (seed >>> 0) || 1; return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; }; }
  function unit(r) { return r() / 4294967296; }

  // n characters of base64-alphabet noise: incompressible enough that disk numbers are honest.
  function noise(n, r) {
    var u = new Uint8Array(n), w = new Uint32Array(u.buffer, 0, n >> 2), k;
    for (k = 0; k < w.length; k++) w[k] = r();
    for (k = 0; k < n; k++) u[k] = CODES[u[k] & 63];
    return dec.decode(u);
  }
  function prose(n, r) {
    var out = [], len = 0;
    while (len < n) { var w = WORDS[r() % WORDS.length]; out.push(w); len += w.length + 1; }
    return out.join(' ');
  }

  /* spec: { books, tag, seed, chaptersMean, textBytes, images (total), imageBytes (mean) } */
  function book(spec, i) {
    var r = xs(spec.seed * 7919 + i * 104729 + 17), n = 6 + (r() % ((spec.chaptersMean - 6) * 2 + 1)), pImg = spec.images / (spec.books * spec.chaptersMean), chapters = [];
    for (var c = 0; c < n; c++) {
      var html = '<h2>Chapter ' + (c + 1) + '</h2><p>' + prose(Math.round(spec.textBytes * (0.4 + unit(r) * 1.2)), r) + '</p>';
      var imgs = unit(r) < pImg ? 1 + (r() % 2 === 0 ? 0 : 1) : 0;
      for (var k = 0; k < imgs; k++) html += '<img src="data:image/png;base64,' + noise(Math.round(spec.imageBytes * (0.4 + unit(r) * 1.2)), r) + '">';
      chapters.push({ id: spec.tag + 'b' + i + 'c' + c, title: 'Chapter ' + (c + 1) + ' of ' + spec.tag + i, content: html, updatedAt: 1700000000000 + c });
    }
    var b = { id: spec.tag + 'b' + i, title: 'Synthetic book ' + spec.tag + i, author: 'Fixture', spine: '#7a5c3e', goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0, createdAt: 1700000000000, updatedAt: 1700000000000 + i,
      chapters: chapters, sources: [{ name: 'f' + i + '.docx', size: 1000 + i, sha256: 'ab'.repeat(32) }] };
    if (i % 7 === 0) b.cover = 'data:image/jpeg;base64,' + noise(120000, r);
    return b;
  }

  function bytesOf(b) { var n = (b.cover || '').length; for (var i = 0; i < b.chapters.length; i++) n += b.chapters[i].content.length + 80; return n; }

  function hex(buf) { var a = new Uint8Array(buf), s = ''; for (var i = 0; i < a.length; i++) s += (a[i] < 16 ? '0' : '') + a[i].toString(16); return s; }
  // Per-book checksum over what the records hold, the stand-in for the D-024 per-book SHA-256.
  function sum(parts) {
    var enc = new TextEncoder(), p = Promise.resolve([]);
    return parts.reduce(function (q, s) { return q.then(function (acc) { return crypto.subtle.digest('SHA-256', enc.encode(s)).then(function (d) { acc.push(hex(d)); return acc; }); }); }, p)
      .then(function (list) { return crypto.subtle.digest('SHA-256', enc.encode(list.join(''))).then(hex); });
  }
  function bookSum(b) { return sum([b.title].concat(b.cover ? [b.cover] : [], b.chapters.map(function (c) { return c.id + '\n' + c.content; }))); }

  /* Spec for a target size in MB, keeping the owner's shape: ~650 books, ~14 chapters, images fill the rest. */
  function specFor(mb, tag, seed) {
    var books = 650, textBytes = 16000, chaptersMean = 14, textTotal = books * chaptersMean * textBytes, coverTotal = Math.ceil(books / 7) * 120000;
    var imageBytes = 380000, images = Math.max(0, Math.round((mb * 1e6 - textTotal - coverTotal) / imageBytes / 1.5));
    return { books: books, tag: tag || 'S', seed: seed || 1, chaptersMean: chaptersMean, textBytes: textBytes, images: images, imageBytes: imageBytes };
  }
  root.DesignShape = { book: book, bytesOf: bytesOf, bookSum: bookSum, sum: sum, specFor: specFor, noise: noise, xs: xs };
}(typeof self !== 'undefined' ? self : this));
