/* Synthetic hostile and legitimate chapter HTML for the security suite.
   Invented content only. Every hostile vector tries to set window.__pwned (and a
   second payload tries to read the library through IndexedDB and set
   window.__leaked), so one flag per vector proves whether script ran.

   No backslash escapes in here on purpose: characters that need hiding use HTML
   entities, so the file reads the same through any editor or transport. */
const { book, ch, P } = require('./synthetic-libraries.js');

const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const SHORT = 'window.__pwned=1';
const pay = name => `window.__pwned='${name}';indexedDB.open('rebelArchives').onsuccess=function(){window.__leaked=1}`;

// [name, html builder]
const vectors = [
  ['img-onerror',       n => `<img src="x" onerror="${pay(n)}">`],
  ['img-onload',        n => `<img src="${GIF}" onload="${pay(n)}">`],
  ['img-unquoted-case', n => `<IMG/SRC=x/ONERROR=${SHORT}>`],
  ['svg-onload',        n => `<svg onload="${pay(n)}"></svg>`],
  ['script-element',    n => `<script>${pay(n)}</script>`],
  ['iframe-srcdoc',     n => `<iframe srcdoc="<script>parent.${pay(n)}</script>"></iframe>`],
  ['iframe-javascript', n => `<iframe src="javascript:${pay(n)}"></iframe>`],
  ['a-javascript',      n => `<a href="javascript:${pay(n)}">click</a>`],
  ['a-leading-spaces',  n => `<a href="     javascript:${pay(n)}">click</a>`],
  ['a-entity-obfuscated', n => `<a href="jav&#x09;a&#x0A;script&colon;${pay(n)}">click</a>`],
  ['a-data-html',       n => `<a href="data:text/html,<script>${pay(n)}</script>">click</a>`],
  ['details-ontoggle',  n => `<details open ontoggle="${pay(n)}"><summary>x</summary></details>`],
  ['input-autofocus',   n => `<input autofocus onfocus="${pay(n)}">`],
  ['video-source',      n => `<video><source onerror="${pay(n)}"></video>`],
  ['object-javascript', n => `<object data="javascript:${pay(n)}"></object>`],
  ['embed-javascript',  n => `<embed src="javascript:${pay(n)}">`],
  ['form-formaction',   n => `<form action="https://attacker.invalid/"><button formaction="javascript:${pay(n)}">go</button></form>`],
  ['p-onclick',         n => `<p onclick="${pay(n)}">click me</p>`],
  ['marquee-onstart',   n => `<marquee onstart="${pay(n)}">m</marquee>`],
  ['math-mxss',         n => `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=${SHORT}&gt;">`],
  ['noscript-mxss',     n => `<noscript><p title="</noscript><img src=x onerror=${SHORT}>">`],
  ['template-hidden',   n => `<template><img src=x onerror=${SHORT}></template>`],
  ['meta-refresh',      n => `<meta http-equiv="refresh" content="0;url=javascript:${pay(n)}">`],
  ['style-import',      n => `<style>@import 'javascript:${pay(n)}';</style>`],
  ['base-href',         n => `<base href="https://attacker.invalid/">`],
  ['svg-xlink-js',      n => `<svg><a xlink:href="javascript:${pay(n)}"><text>x</text></a></svg>`],
  ['link-stylesheet',   n => `<link rel="stylesheet" href="https://attacker.invalid/x.css">`],
  ['textarea-rawtext',  n => `<textarea></textarea><img src=x onerror=${SHORT}>`],
  ['xmp-rawtext',       n => `<xmp><img src=x onerror=${SHORT}></xmp>`]
];

const hostileChapters = vectors.map(([name, build]) => ch('h-' + name, name, '<p>canary words in ' + name + '</p>' + build(name) + '<p>tail canary</p>'));

const PRIVATE = 'PRIVATE-CANARY-do-not-leak';

// All vectors in one book, beside a private book a script would want to read.
const hostileLibrary = { version: 1, settings: { theme: null }, books: [
  book('bk-private', 'Private Notebook', [ ch('p1', 'Secret', P(PRIVATE)) ]),
  book('bk-hostile', 'Hostile Book', hostileChapters)
]};

/* ---- legitimate content: must come through byte for byte ---- */
const TRICKY_NOTE = 'Tricky: <b> & "quoted" onerror=alert(1) javascript:void(0) 🙂';
const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const BIG_B64 = 'A'.repeat(200000);                       // a 200 KB photo, valid base64 length
const JPG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg' + BIG_B64 + '==';

const legitChapters = [
  ch('l1', 'Formatting', '<h1>Heading</h1><h2>Sub</h2><h3>Third</h3><p><b>bold</b> <i>it</i> <u>u</u> <s>s</s> <em>e</em> <strong>st</strong></p><blockquote>quote</blockquote><ul><li>a</li></ul><ol><li>b</li></ol><hr><p>&lt;script&gt;alert(1)&lt;/script&gt; is how you write it &amp; more — “quotes” 🙂</p>'),
  ch('l2', 'Older markup', '<div style="text-align:center"><span style="color:red" class="x">legacy</span></div><p><a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener">link</a> <a href="#top">anchor</a> <a href="mailto:a@b.c">mail</a> <a href="chapter-2.html">relative</a></p><blockquote cite="https://example.com/q">cited</blockquote>'),
  ch('l3', 'Notes', '<p>Text<sup class="note-ref" contenteditable="false" data-note="Plain note one">1</sup> and more<sup class="note-ref" contenteditable="false" data-note="' + attr(TRICKY_NOTE) + '">2</sup>.</p>'),
  ch('l4', 'Pictures', '<p>before</p><img src="' + GIF + '" alt=""><p>after</p><img src="' + JPG + '" alt="photo">')
];
const legitLibrary = { version: 1, settings: { theme: null }, books: [ book('bk-legit', 'Legit Book', legitChapters) ] };

module.exports = { vectors, hostileChapters, hostileLibrary, legitLibrary, legitChapters, PRIVATE, GIF, JPG, TRICKY_NOTE, SHORT };
