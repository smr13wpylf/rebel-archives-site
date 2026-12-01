/* Deterministic synthetic libraries of a chosen size, for scale tests.

   Chapters are mostly base64 "image" text, like a real illustrated library.
   The same seed always yields the same bytes, so a failure can be reproduced.
   Works in Node (require) and in the browser (adds window.ScaleLibrary), so a
   browser test can build the library inside the page instead of pushing
   100 MB through the test driver. Invented content only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ScaleLibrary = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function chunk(seed, length) {
    var r = rng(seed), parts = [], block = 4096;
    for (var made = 0; made < length; made += block) {
      var s = '';
      for (var i = 0; i < Math.min(block, length - made); i++) s += ALPHABET[(r() * 64) | 0];
      parts.push(s);
    }
    return parts.join('');
  }

  // Unique per (tag, book, chapter), so no two chapters share text by accident.
  function salt(tag, b, c) { return (tag + b + '.' + c + ':').padEnd(24, '#'); }

  function chapterContent(tag, b, c, pad, bytes) {
    return '<p>Synthetic chapter ' + tag + ' ' + b + '.' + c + '.</p><img src="data:image/png;base64,' +
      salt(tag, b, c) + pad.slice(0, Math.max(0, bytes - 24)) + '">';
  }

  /* books: how many; chapters: per book; bytes: per chapter. */
  function make(spec) {
    var pad = chunk(spec.seed || 1, spec.bytes);
    var books = [];
    for (var b = 0; b < spec.books; b++) {
      var chapters = [];
      for (var c = 0; c < spec.chapters; c++) {
        chapters.push({ id: spec.tag + '-b' + b + '-c' + c, title: spec.tag + ' chapter ' + (c + 1), content: chapterContent(spec.tag, b, c, pad, spec.bytes) });
      }
      books.push({ id: spec.tag + '-b' + b, title: (spec.titlePrefix || 'Volume') + ' ' + b, author: 'A. Author', createdAt: 1000, updatedAt: 2000,
        goalWords: 500, notePlacement: 'foot', dailyProgress: {}, lastTotalWords: 0, chapters: chapters });
    }
    var lib = { version: 1, settings: { theme: null }, books: books };
    Object.defineProperty(lib, 'pad', { value: pad });   // not enumerable: never serialised
    return lib;
  }

  function sizeOf(library) { return JSON.stringify(library).length; }

  return { make: make, chunk: chunk, chapterContent: chapterContent, sizeOf: sizeOf };
}));
