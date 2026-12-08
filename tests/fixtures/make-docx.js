/* Synthetic .docx builder for tests. No dependencies; Node only.

   Writes small, valid Word packages from invented content, plus deliberately
   broken ones. Because the person who wrote the converter also wrote this, it
   shares that person's assumptions about Word's XML: the browser suite
   therefore ALSO converts files made by tools that did not (python-docx,
   pandoc, LibreOffice) when they are installed. This file is for what those
   cannot produce: hostile content, corruption, edge shapes and scale.

   Never use a real document here. */
const zlib = require('zlib');

/* ---------- zip ---------- */
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

/* parts: { 'path': string | Buffer }. opts.store: keep uncompressed. opts.mutate(name, entry) can lie
   about sizes or checksums; opts.flags sets the general-purpose flag (bit 0 = encrypted). */
function zip(parts, opts) {
  opts = opts || {};
  const locals = [], central = [];
  let offset = 0;
  Object.keys(parts).forEach(name => {
    const data = Buffer.isBuffer(parts[name]) ? parts[name] : Buffer.from(parts[name], 'utf8');
    const store = opts.store === true || (opts.store && opts.store(name));
    const body = store ? data : zlib.deflateRawSync(data, { level: 6 });
    const e = { name: Buffer.from(name, 'utf8'), method: store ? 0 : 8, crc: crc32(data), csize: body.length, usize: data.length, flags: opts.flags || 0 };
    if (opts.mutate) opts.mutate(name, e);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034B50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.flags, 6); lh.writeUInt16LE(e.method, 8);
    lh.writeUInt32LE(e.crc, 14); lh.writeUInt32LE(e.csize, 18); lh.writeUInt32LE(e.usize, 22); lh.writeUInt16LE(e.name.length, 26);
    locals.push(lh, e.name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014B50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.flags, 8); ch.writeUInt16LE(e.method, 10);
    ch.writeUInt32LE(e.crc, 16); ch.writeUInt32LE(e.csize, 20); ch.writeUInt32LE(e.usize, 24); ch.writeUInt16LE(e.name.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, e.name);
    offset += 30 + e.name.length + body.length;
  });
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0); end.writeUInt16LE(Object.keys(parts).length, 8); end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat(locals.concat([cd, end]));
}

/* ---------- pictures ---------- */
function png(w, h, rgb) {
  function chunk(type, data) { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'ascii'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// Not a picture at all, but starts like one: for size tests (does not compress, so it weighs what it says).
function fakePng(bytes) { return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), require('crypto').randomBytes(bytes - 8)]); }

/* ---------- word xml ---------- */
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml"';

const X = {
  r(text, f) {
    f = f || {};
    const pr = (f.b ? '<w:b/>' : '') + (f.i ? '<w:i/>' : '') + (f.u ? '<w:u w:val="single"/>' : '') + (f.s ? '<w:strike/>' : '') +
      (f.sup ? '<w:vertAlign w:val="superscript"/>' : '') + (f.sub ? '<w:vertAlign w:val="subscript"/>' : '') + (f.style ? '<w:rStyle w:val="' + f.style + '"/>' : '') + (f.hidden ? '<w:vanish/>' : '');
    return '<w:r>' + (pr ? '<w:rPr>' + pr + '</w:rPr>' : '') + '<w:t xml:space="preserve">' + esc(text) + '</w:t></w:r>';
  },
  p(content, o) {
    o = o || {};
    const inner = typeof content === 'string' && !/^<w:/.test(content) ? X.r(content) : content;   // raw XML always starts with <w:
    const pr = (o.style ? '<w:pStyle w:val="' + o.style + '"/>' : '') + (o.num ? '<w:numPr><w:ilvl w:val="' + (o.num[1] || 0) + '"/><w:numId w:val="' + o.num[0] + '"/></w:numPr>' : '') + (o.outline !== undefined ? '<w:outlineLvl w:val="' + o.outline + '"/>' : '');
    return '<w:p>' + (pr ? '<w:pPr>' + pr + '</w:pPr>' : '') + inner + '</w:p>';
  },
  h(level, text) { return X.p(text, { style: 'Heading' + level }); },
  link(rid, text) { return '<w:hyperlink r:id="' + rid + '">' + X.r(text, { style: 'Hyperlink' }) + '</w:hyperlink>'; },
  anchorLink(name, text) { return '<w:hyperlink w:anchor="' + name + '">' + X.r(text) + '</w:hyperlink>'; },
  note(id) { return '<w:r><w:footnoteReference w:id="' + id + '"/></w:r>'; },
  endnote(id) { return '<w:r><w:endnoteReference w:id="' + id + '"/></w:r>'; },
  picture(rid, alt) {
    return '<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="' + esc(alt || '') + '"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="' + rid + '"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  },
  textBox(paragraphsXml) {
    return '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>' + paragraphsXml +
      '</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>' + paragraphsXml +
      '</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>';
  },
  table(rows) {   // rows: [[cell...]], a cell is a string or { xml, span, vmerge: 'restart'|'continue' }
    return '<w:tbl><w:tblPr/><w:tblGrid/>' + rows.map(r => '<w:tr>' + r.map(c => {
      c = typeof c === 'string' ? { xml: X.p(c) } : c;
      return '<w:tc><w:tcPr>' + (c.span ? '<w:gridSpan w:val="' + c.span + '"/>' : '') + (c.vmerge ? '<w:vMerge' + (c.vmerge === 'restart' ? ' w:val="restart"' : '') + '/>' : '') + '</w:tcPr>' + (c.xml || '<w:p/>') + '</w:tc>';
    }).join('') + '</w:tr>').join('') + '</w:tbl>';
  }
};

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ' + NS + '>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>' +
  [1, 2, 3, 4].map(n => '<w:style w:type="paragraph" w:styleId="Heading' + n + '"><w:name w:val="heading ' + n + '"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="' + (n - 1) + '"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>').join('') +
  '<w:style w:type="paragraph" w:styleId="ChapterHeading"><w:name w:val="Chapter Heading"/><w:basedOn w:val="Heading1"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:rPr><w:i/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:u w:val="single"/></w:rPr></w:style></w:styles>';

const NUMBERING = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ' + NS + '>' +
  '<w:abstractNum w:abstractNumId="0">' + [0, 1, 2].map(i => '<w:lvl w:ilvl="' + i + '"><w:numFmt w:val="bullet"/></w:lvl>').join('') + '</w:abstractNum>' +
  '<w:abstractNum w:abstractNumId="1">' + [0, 1, 2].map(i => '<w:lvl w:ilvl="' + i + '"><w:numFmt w:val="decimal"/></w:lvl>').join('') + '</w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>';

function notesXml(kind, list) {
  const tag = kind === 'footnote' ? 'footnote' : 'endnote';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:' + tag + 's ' + NS + '>' +
    '<w:' + tag + ' w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:' + tag + '>' +
    '<w:' + tag + ' w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:' + tag + '>' +
    Object.keys(list).map(id => '<w:' + tag + ' w:id="' + id + '">' + [].concat(list[id]).map(t => '<w:p><w:r><w:' + tag + 'Ref/></w:r>' + X.r(' ' + t) + '</w:p>').join('') + '</w:' + tag + '>').join('') + '</w:' + tag + 's>';
}

/* spec: { body (xml), footnotes:{id:text|[text]}, endnotes, links:{rId:url}, images:{rId:Buffer|{name,data}}, styles, numbering, zipOpts, parts (extra files) } */
function docx(spec) {
  spec = spec || {};
  const rels = [];
  const parts = {};
  parts['[Content_Types].xml'] = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  parts['_rels/.rels'] = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  rels.push('<Relationship Id="rIdS" Type="' + R + 'styles" Target="styles.xml"/>');
  parts['word/styles.xml'] = spec.styles || STYLES;
  if (spec.numbering !== false) { rels.push('<Relationship Id="rIdN" Type="' + R + 'numbering" Target="numbering.xml"/>'); parts['word/numbering.xml'] = spec.numbering || NUMBERING; }
  if (spec.footnotes) { rels.push('<Relationship Id="rIdF" Type="' + R + 'footnotes" Target="footnotes.xml"/>'); parts['word/footnotes.xml'] = notesXml('footnote', spec.footnotes); }
  if (spec.endnotes) { rels.push('<Relationship Id="rIdE" Type="' + R + 'endnotes" Target="endnotes.xml"/>'); parts['word/endnotes.xml'] = notesXml('endnote', spec.endnotes); }
  Object.keys(spec.links || {}).forEach(id => rels.push('<Relationship Id="' + id + '" Type="' + R + 'hyperlink" Target="' + esc(spec.links[id]) + '" TargetMode="External"/>'));
  Object.keys(spec.images || {}).forEach(id => {
    const im = spec.images[id], name = (im.name) || ('media/' + id + '.png'), data = im.data || im;
    rels.push('<Relationship Id="' + id + '" Type="' + R + 'image" Target="' + name + '"/>');
    parts['word/' + name] = data;
  });
  (spec.externalImages || []).forEach(id => rels.push('<Relationship Id="' + id + '" Type="' + R + 'image" Target="https://tracker.invalid/p.png" TargetMode="External"/>'));
  parts['word/_rels/document.xml.rels'] = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels.join('') + '</Relationships>';
  parts['word/document.xml'] = spec.documentXml || ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ' + NS + '><w:body>' + (spec.body || '') + '<w:sectPr/></w:body></w:document>');
  Object.assign(parts, spec.parts || {});
  return zip(parts, spec.zipOpts);
}

/* A modest, ordinary document for scale tests: title, three chapters, formatting, a list and a table. */
function ordinary(n, o) {
  o = o || {};
  const body = X.p('Research volume ' + n, { style: 'Title' }) + X.h(1, 'Chapter A of ' + n) +
    X.p(X.r('Plain and ') + X.r('bold', { b: true }) + X.r(' and ') + X.r('italic', { i: true }) + X.r(' words for document ' + n + '.')) +
    X.p('Item one', { num: [1] }) + X.p('Item two', { num: [1] }) +
    X.h(1, 'Chapter B of ' + n) + X.p('More text. ' + 'Lorem ipsum dolor sit amet. '.repeat(40)) + X.table([['a', 'b'], ['c', 'd']]) +
    X.h(1, 'Chapter C of ' + n) + X.p('Closing words for document ' + n + '.') + (o.image ? X.p(X.picture('rIdI1', 'figure ' + n)) : '');
  return docx({ body, images: o.image ? { rIdI1: o.image } : null });
}

module.exports = { zip, crc32, png, fakePng, X, docx, ordinary, STYLES, NUMBERING, NS };
