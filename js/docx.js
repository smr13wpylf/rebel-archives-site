/* ============================================================
   Rebel Archives — Word (.docx) import

   Turns one .docx into { title, chapters:[{ title, content }], stats } entirely
   in the browser: no network, no library, nothing written anywhere. The caller
   (app.js) owns what happens next; this file only reads bytes and returns text.

   Why native rather than a bundled converter: see DECISIONS.md D-020. In short,
   the app has no runtime dependencies, a .docx is a zip of XML, the browser can
   already inflate and parse both, and a converter that targets this editor's own
   model (notes carried in data-note, a small tag set) is smaller than adapting
   a general one.

   Safety, in the order a hostile file would meet it:
   - Zip: only the central directory and the parts actually needed are read.
     Every part is size-capped while it inflates (a small file cannot expand
     into gigabytes), checksummed, and encrypted/zip64 archives are refused.
   - XML: a DOCTYPE or ENTITY declaration is refused outright (Word writes
     neither), so entity-expansion tricks never reach the parser.
   - Output: built with DOM calls from a fixed set of tags, never by joining
     strings, so document text cannot become markup. Link addresses are limited
     to http, https and mailto. Images must start with the magic bytes of a
     PNG, JPEG, GIF, BMP or WebP, whatever the file says, and become data: URLs.
     app.js additionally runs every chapter through cleanHTML().

   Not converted, by design (each is counted in stats.warnings when it occurs):
   headers and footers, comments, fields other than their displayed result,
   page layout, colours, fonts, sizes, equations, charts, SmartArt, and images
   in EMF/WMF/TIFF/SVG form. Text in a text box is kept, placed after the
   paragraph that anchors it. Tracked changes are accepted (deleted text is
   dropped). Footnotes and endnotes become this editor's notes, as plain text.
   ============================================================ */
(function (root) {
  'use strict';

  var LIMITS = {
    entries: 20000,
    xmlBytes: 128 * 1024 * 1024,     // inflated size of any one XML part
    imageBytes: 40 * 1024 * 1024,    // inflated size of any one picture
    tableDepth: 3
  };

  function fail(code, message) {
    var e = new Error(message);
    e.code = code;
    e.userMessage = message;
    return e;
  }

  /* ---------------- zip ---------------- */

  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  var crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function decodeName(bytes) {
    try { return new TextDecoder('utf-8').decode(bytes); } catch (e) { return String.fromCharCode.apply(null, bytes); }
  }

  function openZip(bytes) {
    if (bytes.length < 22) throw fail('empty', bytes.length ? 'Too small to be a Word document.' : 'The file is empty.');
    // The end-of-central-directory record sits in the last 64 KB + 22 bytes.
    var end = -1;
    for (var i = bytes.length - 22, stop = Math.max(0, bytes.length - 22 - 65535); i >= stop; i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4B && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { end = i; break; }
    }
    if (end < 0) {
      if (bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) {
        throw fail('legacy', 'An old-format Word file (.doc), or a password-protected document. Open it in Word, use Save As → Word Document (.docx), and import that.');
      }
      throw fail('damaged', 'Not a readable Word document: its index is missing, so the file may be damaged or cut short.');
    }
    var total = u16(bytes, end + 10), cdSize = u32(bytes, end + 12), cdOffset = u32(bytes, end + 16);
    if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) throw fail('zip64', 'Uses a zip format this importer does not support.');
    if (total > LIMITS.entries) throw fail('damaged', 'Damaged: it claims an implausible number of parts.');
    if (cdOffset + cdSize > bytes.length) throw fail('damaged', 'Damaged: its index points past the end of the file.');

    var entries = Object.create(null), lower = Object.create(null), p = cdOffset;
    for (var n = 0; n < total; n++) {
      if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014B50) throw fail('damaged', 'Damaged: its index is corrupt.');
      var nameLen = u16(bytes, p + 28), extraLen = u16(bytes, p + 30), commentLen = u16(bytes, p + 32);
      if (p + 46 + nameLen > bytes.length) throw fail('damaged', 'Damaged: its index is corrupt.');
      var name = decodeName(bytes.subarray(p + 46, p + 46 + nameLen));
      var entry = {
        name: name, flags: u16(bytes, p + 8), method: u16(bytes, p + 10), crc: u32(bytes, p + 16),
        csize: u32(bytes, p + 20), usize: u32(bytes, p + 24), offset: u32(bytes, p + 42)
      };
      entries[name] = entry;
      lower[name.toLowerCase()] = entry;
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { bytes: bytes, entries: entries, lower: lower };
  }

  function findEntry(zip, name) {
    name = String(name).replace(/^\//, '');
    return zip.entries[name] || zip.lower[name.toLowerCase()] || null;
  }

  function inflateRaw(data, cap) {
    if (typeof DecompressionStream !== 'function') {
      return Promise.reject(fail('unsupported', 'This browser cannot unzip files. Update it (Safari 16.4 or later, or a current Chrome, Edge or Firefox).'));
    }
    var reader;
    try {
      reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    } catch (e) {
      return Promise.reject(fail('unsupported', 'This browser cannot unzip files. Update it (Safari 16.4 or later, or a current Chrome, Edge or Firefox).'));
    }
    var chunks = [], size = 0;
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) return;
        size += r.value.length;
        if (size > cap) { try { reader.cancel(); } catch (e) { /* already stopping */ } throw fail('toolarge', 'A part inside it expands far beyond a plausible size, so it was not opened.'); }
        chunks.push(r.value);
        return pump();
      });
    }
    return pump().then(function () {
      var out = new Uint8Array(size), at = 0;
      chunks.forEach(function (c) { out.set(c, at); at += c.length; });
      return out;
    }, function (err) {
      if (err && err.code) throw err;
      throw fail('damaged', 'Damaged: a part inside it could not be unzipped.');
    });
  }

  /* Read one part, fully verified. Resolves null when the part does not exist. */
  function readPart(zip, name, cap) {
    var e = findEntry(zip, name);
    if (!e) return Promise.resolve(null);
    if (e.flags & 1) return Promise.reject(fail('encrypted', 'Encrypted, so it cannot be read. Remove the password in Word and save a copy.'));
    var b = zip.bytes;
    if (e.offset + 30 > b.length || u32(b, e.offset) !== 0x04034B50) return Promise.reject(fail('damaged', 'Damaged: a part inside it is missing.'));
    var start = e.offset + 30 + u16(b, e.offset + 26) + u16(b, e.offset + 28);
    if (start + e.csize > b.length) return Promise.reject(fail('damaged', 'Damaged or cut short: a part inside it is incomplete.'));
    if (e.usize > cap) return Promise.reject(fail('toolarge', 'A part inside it is too large to open safely.'));
    var raw = b.subarray(start, start + e.csize), got;
    if (e.method === 0) got = Promise.resolve(raw);
    else if (e.method === 8) got = inflateRaw(raw, Math.min(cap, e.usize + 1024));
    else return Promise.reject(fail('unsupported', 'Uses a compression method this importer does not support.'));
    return got.then(function (data) {
      if (data.length !== e.usize || crc32(data) !== e.crc) throw fail('damaged', 'Damaged: a part inside it failed its checksum.');
      return data;
    });
  }

  /* ---------------- xml ---------------- */

  function decodeXml(bytes) {
    var enc = 'utf-8';
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) enc = 'utf-16le';
    else if (bytes[0] === 0xFE && bytes[1] === 0xFF) enc = 'utf-16be';
    return new TextDecoder(enc).decode(bytes);
  }

  function parseXml(bytes, what) {
    var text = decodeXml(bytes);
    // Word writes neither. Refusing them removes the entity-expansion family of attacks.
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw fail('unsafe', 'Contains XML that Word documents never contain (' + what + '), so it was not opened.');
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (!doc.documentElement || doc.getElementsByTagName('parsererror').length) throw fail('damaged', 'Damaged: ' + what + ' is not valid XML.');
    return doc;
  }

  function kids(el) {
    var out = [], n = el ? el.firstElementChild : null;
    while (n) { out.push(n); n = n.nextElementSibling; }
    return out;
  }
  function ln(el) { return el.localName; }
  function child(el, name) {
    var n = el ? el.firstElementChild : null;
    while (n) { if (n.localName === name) return n; n = n.nextElementSibling; }
    return null;
  }
  function attr(el, name) {
    if (!el) return null;
    var a = el.attributes;
    for (var i = 0; i < a.length; i++) if (a[i].localName === name) return a[i].value;
    return null;
  }
  function descendants(el, name, out) {
    out = out || [];
    var n = el.firstElementChild;
    while (n) { if (n.localName === name) out.push(n); descendants(n, name, out); n = n.nextElementSibling; }
    return out;
  }
  // A Word on/off element: present with no value means on.
  function onOff(el) {
    if (!el) return null;
    var v = attr(el, 'val');
    if (v === null) return true;
    v = String(v).toLowerCase();
    return !(v === '0' || v === 'false' || v === 'off' || v === 'none');
  }

  /* ---------------- package: relationships, styles, numbering, notes ---------------- */

  function dirOf(path) { var i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i + 1); }

  function resolveTarget(base, target) {
    if (/^\//.test(target)) return target.slice(1);
    var parts = (dirOf(base) + target).split('/'), out = [];
    parts.forEach(function (s) { if (s === '..') out.pop(); else if (s !== '.' && s !== '') out.push(s); });
    return out.join('/');
  }

  function readRelsAt(zip, relPath) {
    var rels = Object.create(null);
    return readPart(zip, relPath, LIMITS.xmlBytes).then(function (bytes) {
      if (!bytes) return rels;
      var doc = parseXml(bytes, 'a relationships part');
      kids(doc.documentElement).forEach(function (r) {
        if (ln(r) !== 'Relationship') return;
        var id = r.getAttribute('Id');
        if (!id) return;
        rels[id] = {
          type: r.getAttribute('Type') || '',
          target: r.getAttribute('Target') || '',
          external: /^external$/i.test(r.getAttribute('TargetMode') || '')
        };
      });
      return rels;
    });
  }

  function relsPathOf(part) { return dirOf(part) + '_rels/' + part.slice(dirOf(part).length) + '.rels'; }

  function relOfType(rels, suffix) {
    for (var id in rels) if (new RegExp('/' + suffix + '$').test(rels[id].type)) return rels[id];
    return null;
  }

  function readStyles(doc) {
    var styles = Object.create(null);
    if (!doc) return styles;
    kids(doc.documentElement).forEach(function (s) {
      if (ln(s) !== 'style') return;
      var id = attr(s, 'styleId');
      if (!id) return;
      var nameEl = child(s, 'name'), based = child(s, 'basedOn'), pPr = child(s, 'pPr'), rPr = child(s, 'rPr');
      var numPr = pPr && child(pPr, 'numPr'), outline = pPr && child(pPr, 'outlineLvl');
      styles[id] = {
        id: id, type: attr(s, 'type'),
        name: nameEl ? String(attr(nameEl, 'val') || '') : '',
        basedOn: based ? attr(based, 'val') : null,
        numId: numPr && child(numPr, 'numId') ? attr(child(numPr, 'numId'), 'val') : null,
        ilvl: numPr && child(numPr, 'ilvl') ? attr(child(numPr, 'ilvl'), 'val') : null,
        outline: outline ? parseInt(attr(outline, 'val'), 10) : null,
        run: runFlags(rPr)
      };
    });
    return styles;
  }

  function runFlags(rPr) {
    var f = {};
    if (!rPr) return f;
    var b = onOff(child(rPr, 'b')), i = onOff(child(rPr, 'i')), s = onOff(child(rPr, 'strike'));
    var u = child(rPr, 'u'), va = child(rPr, 'vertAlign');
    if (b !== null) f.b = b;
    if (i !== null) f.i = i;
    if (s !== null) f.s = s;
    else if (onOff(child(rPr, 'dstrike')) !== null) f.s = onOff(child(rPr, 'dstrike'));
    if (u) f.u = onOff(u);
    if (va) { var v = attr(va, 'val'); f.sup = v === 'superscript'; f.sub = v === 'subscript'; }
    if (child(rPr, 'vanish') && onOff(child(rPr, 'vanish'))) f.hidden = true;
    return f;
  }

  function readNumbering(doc) {
    var abstract = Object.create(null), nums = Object.create(null);
    if (!doc) return { abstract: abstract, nums: nums };
    kids(doc.documentElement).forEach(function (n) {
      if (ln(n) === 'abstractNum') {
        var levels = Object.create(null);
        kids(n).forEach(function (l) {
          if (ln(l) !== 'lvl') return;
          var fmt = child(l, 'numFmt');
          levels[attr(l, 'ilvl')] = fmt ? attr(fmt, 'val') : 'decimal';
        });
        abstract[attr(n, 'abstractNumId')] = levels;
      } else if (ln(n) === 'num') {
        var a = child(n, 'abstractNumId');
        if (a) nums[attr(n, 'numId')] = attr(a, 'val');
      }
    });
    return { abstract: abstract, nums: nums };
  }

  function readNotes(doc, kind) {
    var notes = Object.create(null);
    if (!doc) return notes;
    kids(doc.documentElement).forEach(function (n) {
      if (ln(n) !== kind) return;
      var type = attr(n, 'type');
      if (type === 'separator' || type === 'continuationSeparator' || type === 'continuationNotice') return;
      var paras = descendants(n, 'p').map(function (p) {
        return descendants(p, 't').map(function (t) { return t.textContent; }).join('');
      }).map(function (s) { return s.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
      notes[attr(n, 'id')] = paras.join('\n');
    });
    return notes;
  }

  /* ---------------- images ---------------- */

  function sniffImage(b) {
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
    if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
    if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
    if (b.length > 2 && b[0] === 0x42 && b[1] === 0x4D) return 'image/bmp';
    if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    return null;
  }

  function toDataUrl(bytes, mime) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(fail('damaged', 'Could not read a picture inside it.')); };
      r.readAsDataURL(new Blob([bytes], { type: mime }));
    });
  }

  /* Load every picture the document refers to before converting, so the
     conversion itself stays synchronous. Resolves { relId: {url} | {why} }. */
  function loadImages(zip, mainPart, rels, docXml, stats) {
    var ids = Object.create(null);
    descendants(docXml.documentElement, 'blip').forEach(function (b) { var e = attr(b, 'embed'); if (e) ids[e] = 1; if (attr(b, 'link')) ids['link:' + attr(b, 'link')] = 1; });
    descendants(docXml.documentElement, 'imagedata').forEach(function (b) { var e = attr(b, 'id'); if (e) ids[e] = 1; });
    var out = Object.create(null), list = Object.keys(ids);
    return list.reduce(function (chain, id) {
      return chain.then(function () {
        if (id.indexOf('link:') === 0) { out[id.slice(5)] = { why: 'linked' }; return; }
        var rel = rels[id];
        if (!rel || rel.external) { out[id] = { why: rel && rel.external ? 'linked' : 'missing' }; return; }
        return readPart(zip, resolveTarget(mainPart, rel.target), LIMITS.imageBytes).then(function (bytes) {
          if (!bytes) { out[id] = { why: 'missing' }; return; }
          var mime = sniffImage(bytes);
          if (!mime) { out[id] = { why: 'format' }; return; }
          return toDataUrl(bytes, mime).then(function (url) { out[id] = { url: url }; stats.imageBytes += bytes.length; });
        }, function (err) {
          if (err.code === 'toolarge') { out[id] = { why: 'large' }; return; }
          throw err;
        });
      });
    }, Promise.resolve()).then(function () { return out; });
  }

  /* ---------------- conversion ---------------- */

  function Converter(pkg) {
    this.pkg = pkg;
    this.doc = document.implementation.createHTMLDocument('');
    this.stats = pkg.stats;
    this.noteNo = 0;
    this.styleMemo = Object.create(null);
  }

  var C = Converter.prototype;

  C.warn = function (key, n) { this.stats.warn[key] = (this.stats.warn[key] || 0) + (n || 1); };
  C.make = function (tag) { return this.doc.createElement(tag); };

  /* A paragraph style or character style with everything it inherits resolved. */
  C.style = function (id, seen) {
    if (!id) return { run: {}, name: '', numId: null, ilvl: null, outline: null };
    if (this.styleMemo[id]) return this.styleMemo[id];
    var s = this.pkg.styles[id];
    seen = seen || {};
    if (!s || seen[id]) return { run: {}, name: '', numId: null, ilvl: null, outline: null };
    seen[id] = 1;
    var base = s.basedOn ? this.style(s.basedOn, seen) : { run: {}, numId: null, ilvl: null, outline: null };
    var run = {};
    for (var k in base.run) run[k] = base.run[k];
    for (var j in s.run) run[j] = s.run[j];
    var r = {
      name: s.name,
      run: run,
      numId: s.numId !== null ? s.numId : base.numId,
      ilvl: s.ilvl !== null ? s.ilvl : base.ilvl,
      outline: (s.outline !== null && !isNaN(s.outline)) ? s.outline : base.outline
    };
    this.styleMemo[id] = r;
    return r;
  };

  C.safeHref = function (rel) {
    if (!rel || !rel.external) return null;
    var h = String(rel.target || '').replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim().replace(/ /g, '%20').slice(0, 2048);
    if (!/^(https?:|mailto:)/i.test(h)) { this.warn('linkRemoved'); return null; }
    return h;
  };

  /* ---- inline content: a flat list of segments, then rendered ---- */

  C.runSegments = function (r, ctx, segs) {
    var rPr = child(r, 'rPr');
    var own = runFlags(rPr);
    var rs = rPr && child(rPr, 'rStyle') ? this.style(attr(child(rPr, 'rStyle'), 'val')).run : {};
    var fmt = {};
    [ctx.base, rs, own].forEach(function (layer) { for (var k in layer) fmt[k] = layer[k]; });
    if (fmt.hidden) return;
    var flags = (fmt.b ? 'b' : '') + (fmt.i ? 'i' : '') + (fmt.u ? 'u' : '') + (fmt.s ? 's' : '') + (fmt.sup ? 'p' : '') + (fmt.sub ? 'q' : '');
    var self = this;

    kids(r).forEach(function (c) {
      switch (ln(c)) {
        case 't': segs.push({ t: 'text', f: flags, s: c.textContent, href: ctx.href }); break;
        case 'tab': segs.push({ t: 'text', f: flags, s: '    ', href: ctx.href }); break;
        case 'noBreakHyphen': segs.push({ t: 'text', f: flags, s: '‑', href: ctx.href }); break;
        case 'br': case 'cr':
          if (attr(c, 'type') !== 'page' && attr(c, 'type') !== 'column') segs.push({ t: 'br' });
          break;
        case 'footnoteReference': case 'endnoteReference':
          var isFoot = ln(c) === 'footnoteReference';
          var text = (isFoot ? self.pkg.footnotes : self.pkg.endnotes)[attr(c, 'id')];
          if (text) { segs.push({ t: 'note', s: text }); self.stats.notes++; }
          else self.warn('noteMissing');
          break;
        case 'drawing': case 'pict': case 'object':
          self.pictureSegments(c, ctx, segs);
          break;
        case 'AlternateContent':   // the modern drawing is in Choice; Fallback repeats it for old readers
          var choice = child(c, 'Choice');
          if (choice) self.pictureSegments(choice, ctx, segs);
          break;
        default: break;
      }
    });
  };

  function insideTextBox(node, stop) {
    for (var n = node.parentNode; n && n !== stop; n = n.parentNode) if (n.localName === 'txbxContent') return true;
    return false;
  }

  C.pictureSegments = function (el, ctx, segs) {
    var self = this;
    var blips = descendants(el, 'blip').concat(descendants(el, 'imagedata')).filter(function (b) { return !insideTextBox(b, el); });
    blips.forEach(function (b) {
      var id = ln(b) === 'blip' ? (attr(b, 'embed') || attr(b, 'link')) : attr(b, 'id');
      var img = id ? self.pkg.images[id] : null;
      if (img && img.url) {
        var node = { t: 'img', src: img.url, alt: '', href: ctx.href };
        var dp = descendants(el, 'docPr')[0];
        if (dp && attr(dp, 'descr')) node.alt = String(attr(dp, 'descr')).slice(0, 500);
        segs.push(node);
        self.stats.images++;
      } else {
        self.warn(img && img.why === 'format' ? 'imageFormat' : img && img.why === 'large' ? 'imageLarge' : img && img.why === 'linked' ? 'imageLinked' : 'imageMissing');
        segs.push({ t: 'text', f: '', s: '[picture not imported]', href: ctx.href });
      }
    });
    // Text boxes: their paragraphs follow the paragraph that anchors them.
    descendants(el, 'txbxContent').forEach(function (box) {
      if (insideTextBox(box, el)) return;   // a box inside a box is converted with its parent
      ctx.after.push(box);
      self.warn('textBox');
    });
  };

  C.inlineSegments = function (parent, ctx, segs) {
    var self = this;
    kids(parent).forEach(function (c) {
      switch (ln(c)) {
        case 'r': self.runSegments(c, ctx, segs); break;
        case 'hyperlink':
          var rid = attr(c, 'id'), href = rid ? self.safeHref(self.pkg.rels[rid]) : null;
          if (rid && href) self.stats.links++;
          self.inlineSegments(c, { base: ctx.base, href: href || ctx.href, after: ctx.after }, segs);
          break;
        case 'ins': case 'moveTo': case 'smartTag': case 'fldSimple': case 'customXml': case 'sdt': case 'sdtContent': case 'dir': case 'bdo':
          self.inlineSegments(c, ctx, segs);
          break;
        case 'AlternateContent':
          var choice = child(c, 'Choice');
          if (choice) self.inlineSegments(choice, ctx, segs);
          break;
        default: break;   // del, moveFrom, proofErr, bookmarks, comments, properties
      }
    });
  };

  C.renderSegments = function (segs, into) {
    var self = this, i = 0;
    function wrap(f, node) {
      var order = [['b', 'strong'], ['i', 'em'], ['u', 'u'], ['s', 's'], ['p', 'sup'], ['q', 'sub']];
      for (var k = order.length - 1; k >= 0; k--) {
        if (f.indexOf(order[k][0]) >= 0) { var w = self.make(order[k][1]); w.appendChild(node); node = w; }
      }
      return node;
    }
    while (i < segs.length) {
      var href = segs[i].href || null, group = self.make(href ? 'a' : 'span'), j = i;
      while (j < segs.length && (segs[j].href || null) === href) j++;
      for (var k = i; k < j; ) {
        var s = segs[k];
        if (s.t === 'text') {
          var text = s.s, f = href ? s.f.replace('u', '') : s.f, m = k + 1;
          while (m < j && segs[m].t === 'text' && (href ? segs[m].f.replace('u', '') : segs[m].f) === f) { text += segs[m].s; m++; }
          group.appendChild(wrap(f, self.doc.createTextNode(text)));
          k = m;
        } else if (s.t === 'br') { group.appendChild(self.make('br')); k++; }
        else if (s.t === 'img') {
          var im = self.make('img'); im.setAttribute('src', s.src); im.setAttribute('alt', s.alt || '');
          group.appendChild(im); k++;
        } else if (s.t === 'note') {
          var sup = self.make('sup'); sup.className = 'note-ref'; sup.setAttribute('contenteditable', 'false');
          sup.setAttribute('data-note', s.s); sup.textContent = String(++self.noteNo);
          group.appendChild(sup); k++;
        } else k++;
      }
      if (href) {
        group.setAttribute('href', href);
        group.setAttribute('rel', 'noopener noreferrer');
        into.appendChild(group);
      } else {
        while (group.firstChild) into.appendChild(group.firstChild);
      }
      i = j;
    }
  };

  function segsText(segs) {
    return segs.filter(function (s) { return s.t === 'text'; }).map(function (s) { return s.s; }).join('').replace(/\s+/g, ' ').trim();
  }
  function segsHaveContent(segs) {
    return segs.some(function (s) { return (s.t === 'text' && /\S/.test(s.s)) || s.t === 'img' || s.t === 'note'; });
  }

  /* ---- blocks ---- */

  C.paragraphInfo = function (p) {
    var pPr = child(p, 'pPr');
    var styleId = pPr && child(pPr, 'pStyle') ? attr(child(pPr, 'pStyle'), 'val') : null;
    var st = this.style(styleId);
    var name = (st.name || '').toLowerCase();
    var info = { st: st, name: name, level: 0, title: false, quote: false, list: null, toc: false };

    info.toc = /^(toc \d|toc heading|table of (contents|figures)|index \d)/.test(name);
    info.title = name === 'title';

    var m = /^heading\s*(\d)$/.exec(name);
    if (m) info.level = parseInt(m[1], 10);
    else {
      var o = pPr && child(pPr, 'outlineLvl') ? parseInt(attr(child(pPr, 'outlineLvl'), 'val'), 10) : st.outline;
      if (o !== null && !isNaN(o) && o >= 0 && o <= 8 && !info.toc) info.level = o + 1;
    }
    info.quote = /^(quote|intense quote|block text|block quotation|quotation)$/.test(name);

    var numPr = pPr && child(pPr, 'numPr');
    var numId = numPr && child(numPr, 'numId') ? attr(child(numPr, 'numId'), 'val') : st.numId;
    var ilvl = numPr && child(numPr, 'ilvl') ? attr(child(numPr, 'ilvl'), 'val') : st.ilvl;
    if (numId && numId !== '0' && !info.level) {
      var abs = this.pkg.numbering.nums[numId];
      var levels = abs !== undefined ? this.pkg.numbering.abstract[abs] : null;
      var lv = Math.max(0, Math.min(8, parseInt(ilvl || '0', 10) || 0));
      var fmt = levels ? (levels[String(lv)] || 'decimal') : (/bullet/i.test(name) ? 'bullet' : 'decimal');
      // Built-in "List Bullet 2" carries its depth in the style's name, not in an ilvl.
      var byName = ilvl === null || ilvl === undefined ? /^list (?:bullet|number)\s*(\d)$/.exec(name) : null;
      if (byName) lv = Math.max(0, Math.min(8, parseInt(byName[1], 10) - 1));
      info.list = { level: lv, bullet: fmt === 'bullet' || fmt === 'none' };
    } else if (!info.level && /^list (bullet|number)/.test(name)) {
      // Built-in "List Bullet 2" / "List Number 3": the level is in the style's name.
      var depth = /(\d)$/.exec(name);
      info.list = { level: depth ? Math.max(0, Math.min(8, parseInt(depth[1], 10) - 1)) : 0, bullet: /^list bullet/.test(name) };
    }
    return info;
  };

  C.paragraphSegments = function (p, info, ctx) {
    var segs = [];
    // A heading's own bold/size is the style's job, not formatting to carry over.
    var base = (info.level || info.title || info.toc) ? {} : info.st.run;
    this.inlineSegments(p, { base: base, href: null, after: ctx.after }, segs);
    return segs;
  };

  /* Convert a run of block-level children into DOM nodes appended to `into`.
     `top` is set for the document body, where headings and the title are kept
     apart as items so the caller can split chapters. Returns the item list. */
  C.blocks = function (parent, into, top, depth) {
    var self = this, items = [], lists = [], quote = null;

    function closeRuns() { lists.length = 0; quote = null; }
    function emit(node, item) {
      if (top) items.push(item || { k: 'node', node: node }); else into.appendChild(node);
    }

    function paragraph(p) {
      var info = self.paragraphInfo(p);
      if (info.toc) return;
      var ctx = { after: [] }, segs = self.paragraphSegments(p, info, ctx);
      var hasText = segsHaveContent(segs), hasBreak = segs.some(function (s) { return s.t === 'br'; });

      if (info.list && (hasText || hasBreak)) {
        quote = null;
        var li = self.make('li');
        self.renderSegments(segs, li);
        var lv = info.list.level, tag = info.list.bullet ? 'ul' : 'ol';
        while (lists.length > lv + 1) lists.pop();
        if (lists.length === lv + 1 && lists[lv].tag !== tag) lists.pop();   // a bullet list followed by a numbered one
        while (lists.length < lv + 1) {
          // Skipped levels get plain bullet lists so the nesting still reads right.
          var el = self.make(lists.length === lv ? tag : 'ul');
          var holder = lists.length ? lists[lists.length - 1].el.lastElementChild : null;
          if (lists.length && !holder) { holder = self.make('li'); lists[lists.length - 1].el.appendChild(holder); }
          if (holder) holder.appendChild(el); else emit(el);
          lists.push({ el: el, tag: el.localName });
        }
        lists[lists.length - 1].el.appendChild(li);
        self.stats.listItems++;
      } else if (info.level && hasText && (top || false)) {
        var text = segsText(segs);
        if (text.length > 200) {      // a sentence in a heading style: keep it as text, not as a chapter boundary
          closeRuns();
          var long = self.make('p'), st = self.make('strong');
          self.renderSegments(segs, st); long.appendChild(st); emit(long);
        } else {
          closeRuns();
          var h = self.make('h' + Math.min(info.level, 3));
          self.renderSegments(segs, h);
          emit(h, { k: 'h', level: info.level, text: text, node: h });
        }
      } else if (info.title && hasText && top) {
        closeRuns();
        emit(null, { k: 'title', text: segsText(segs) });
      } else if (hasText || hasBreak) {
        lists.length = 0;
        var para = self.make('p');
        self.renderSegments(segs, para);
        if (info.quote) {
          if (!quote) { quote = self.make('blockquote'); emit(quote); }
          quote.appendChild(para);
        } else { quote = null; emit(para); }
      } else if (!top && into.localName === 'td') {
        // An empty paragraph in a table cell keeps the cell's line height; elsewhere blank lines are dropped.
      }
      ctx.after.forEach(function (box) {
        // A text box is never a chapter boundary: convert it on its own and place the result after its anchor.
        var tmp = self.make('div');
        self.blocks(box, tmp, false, depth + 1);
        while (tmp.firstChild) emit(tmp.removeChild(tmp.firstChild));
      });
    }

    function walk(node) {
      kids(node).forEach(function (c) {
        switch (ln(c)) {
          case 'p': paragraph(c); break;
          case 'tbl': closeRuns(); table(c); break;
          case 'sdt':
            var pr = child(c, 'sdtPr'), gal = pr && child(pr, 'docPartObj') && child(child(pr, 'docPartObj'), 'docPartGallery');
            if (gal && /table of contents/i.test(attr(gal, 'val') || '')) break;
            if (child(c, 'sdtContent')) walk(child(c, 'sdtContent'));
            break;
          case 'ins': case 'moveTo': case 'customXml': case 'smartTag': walk(c); break;
          default: break;
        }
      });
    }

    function table(tbl) {
      if (depth >= LIMITS.tableDepth) {
        // Too deeply nested to be worth a table: keep the words.
        self.warn('tableFlattened');
        descendants(tbl, 'p').forEach(function (p) { paragraph(p); });
        return;
      }
      var t = self.make('table'), tb = self.make('tbody'), open = [];
      t.appendChild(tb);
      kids(tbl).forEach(function (row) {
        if (ln(row) !== 'tr') return;
        var tr = self.make('tr'), col = 0, trPr = child(row, 'trPr'), gb = trPr && child(trPr, 'gridBefore');
        if (gb) col = parseInt(attr(gb, 'val'), 10) || 0;
        kids(row).forEach(function (cell) {
          if (ln(cell) !== 'tc') return;
          var tcPr = child(cell, 'tcPr'), gs = tcPr && child(tcPr, 'gridSpan'), vm = tcPr && child(tcPr, 'vMerge');
          var span = gs ? Math.max(1, parseInt(attr(gs, 'val'), 10) || 1) : 1;
          if (vm && (attr(vm, 'val') || 'continue') !== 'restart' && open[col]) {
            open[col].__rows++;
            open[col].setAttribute('rowspan', String(open[col].__rows));
            col += span;
            return;
          }
          var td = self.make('td');
          if (span > 1) td.setAttribute('colspan', String(span));
          td.__rows = 1;
          self.blocks(cell, td, false, depth + 1);
          tr.appendChild(td);
          if (vm) open[col] = td; else delete open[col];
          col += span;
        });
        tb.appendChild(tr);
      });
      self.stats.tables++;
      emit(t);
    }

    walk(parent);
    closeRuns();
    return items;
  };

  /* ---- chapters ---- */

  function chaptersFrom(items, fallbackTitle, doc) {
    var titleItem = null, bookTitle = fallbackTitle;
    items.forEach(function (it) { if (!titleItem && it.k === 'title' && it.text) titleItem = it; });
    if (titleItem) bookTitle = titleItem.text;

    var heads = items.filter(function (it) { return it.k === 'h' && it.level <= 2 && it.text; });
    var splitLevel = 0, consumed = null;
    if (heads.length) {
      var hasH2 = heads.some(function (h) { return h.level === 2; });
      if (!titleItem && heads[0].level === 1 && hasH2) { bookTitle = heads[0].text; consumed = heads[0]; splitLevel = 2; }
      else splitLevel = heads[0].level;
    }

    var chapters = [], current = null, preamble = [];
    function html(nodes) {
      var box = doc.createElement('div');
      nodes.forEach(function (n) { box.appendChild(n); });
      return box.innerHTML;
    }
    function close() { if (current) { current.content = html(current.nodes); delete current.nodes; chapters.push(current); } }

    items.forEach(function (it) {
      if (it === titleItem || it === consumed) return;
      if (it.k === 'title') { var h = doc.createElement('h1'); h.textContent = it.text; it = { k: 'node', node: h }; }
      if (it.k === 'h' && it.level === splitLevel && it.text) {
        close(); current = { title: it.text.slice(0, 200), nodes: [] };
        return;
      }
      if (!it.node) return;
      if (current) current.nodes.push(it.node); else preamble.push(it.node);
    });
    close();

    if (!splitLevel) {
      return { title: bookTitle, chapters: [{ title: bookTitle, content: html(preamble) }] };
    }
    if (preamble.length) {
      var opening = html(preamble);
      if (/\S/.test(opening)) chapters.unshift({ title: 'Opening', content: opening });
    }
    return { title: bookTitle, chapters: chapters };
  }

  /* ---------------- entry point ---------------- */

  /* bytes: Uint8Array of the whole file. Resolves the converted book, or rejects
     with an Error whose .userMessage is a complete sentence for the person. */
  function convert(bytes, fallbackTitle) {
    var stats = { images: 0, imageBytes: 0, notes: 0, tables: 0, links: 0, listItems: 0, warn: Object.create(null) };
    var zip = openZip(bytes), mainPart = 'word/document.xml', pkg = { stats: stats };

    return readRelsAt(zip, '_rels/.rels').then(function (pkgRels) {
      var r = relOfType(pkgRels, 'officeDocument');
      if (r && !r.external) mainPart = resolveTarget('', r.target);
      return readPart(zip, mainPart, LIMITS.xmlBytes);
    }).then(function (docBytes) {
      if (!docBytes) throw fail('notdocx', 'A zip file, but not a Word document (it has no document text).');
      pkg.docXml = parseXml(docBytes, 'the document text');
      var body = child(pkg.docXml.documentElement, 'body');
      if (!body) throw fail('notdocx', 'Not a Word document (it has no body).');
      pkg.body = body;
      return readRelsAt(zip, relsPathOf(mainPart));
    }).then(function (rels) {
      pkg.rels = rels;
      function part(suffix, fallback) {
        var rel = relOfType(rels, suffix), name = rel && !rel.external ? resolveTarget(mainPart, rel.target) : fallback;
        return readPart(zip, name, LIMITS.xmlBytes).then(function (b) { return b ? parseXml(b, name) : null; });
      }
      return Promise.all([part('styles', 'word/styles.xml'), part('numbering', 'word/numbering.xml'),
        part('footnotes', 'word/footnotes.xml'), part('endnotes', 'word/endnotes.xml')]);
    }).then(function (parts) {
      pkg.styles = readStyles(parts[0]);
      pkg.numbering = readNumbering(parts[1]);
      pkg.footnotes = readNotes(parts[2], 'footnote');
      pkg.endnotes = readNotes(parts[3], 'endnote');
      return loadImages(zip, mainPart, pkg.rels, pkg.docXml, stats);
    }).then(function (images) {
      pkg.images = images;
      var conv = new Converter(pkg);
      var items = conv.blocks(pkg.body, null, true, 0);
      var result = chaptersFrom(items, fallbackTitle, conv.doc);
      result.stats = stats;
      // Nothing to read: no text, no pictures, no tables, no headings.
      result.empty = !items.some(function (it) { return it.k === 'h' || it.k === 'title' || (it.node && (/\S/.test(it.node.textContent) || it.node.querySelector('img,table'))); });
      return result;
    });
  }

  /* Sentences for the warnings kept in stats.warn, for display. */
  var WARNINGS = {
    imageFormat: 'picture(s) in a format browsers cannot show (EMF, WMF, TIFF, SVG) were left out',
    imageLarge: 'very large picture(s) were left out',
    imageLinked: 'picture(s) linked from elsewhere (not stored in the file) were left out',
    imageMissing: 'picture(s) could not be found inside the file',
    linkRemoved: 'link(s) with an address other than http, https or mail were turned into plain text',
    noteMissing: 'note(s) were referenced but not found in the file',
    textBox: 'text box(es): their text follows the paragraph they were anchored to',
    tableFlattened: 'table(s) nested too deeply were turned into plain paragraphs'
  };

  function describeWarnings(stats) {
    return Object.keys(stats.warn).map(function (k) { return stats.warn[k] + ' ' + (WARNINGS[k] || k); });
  }

  root.RebelDocx = { convert: convert, describeWarnings: describeWarnings, LIMITS: LIMITS };
}(typeof window !== 'undefined' ? window : this));
