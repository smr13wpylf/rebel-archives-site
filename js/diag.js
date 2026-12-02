/* ============================================================
   Rebel Archives — local caret diagnostics (off by default)

   Exists to find out what an iPad actually does between "the person put the
   caret here" and "the footnote is inserted", because that could not be
   established from a Linux container. It writes a log you can read on screen,
   copy, or save as a file. It is switched on with ?diag=1 and off with ?diag=0.

   PRIVACY. Everything stays on this device:
   - it contains no network call of any kind (tests assert that on this file);
   - it records positions only: which paragraph, which node, which offset, how
     long. It never records the text of the chapter, of a note, or what you type
     (printable keys are logged as the word "char");
   - the log lives in memory and is gone on reload. Copy or Save is the only way
     it leaves the page, and that is you doing it.

   Nothing here changes what the editor does: listeners are passive and only
   read.
   ============================================================ */
(function (root) {
  'use strict';

  var FLAG = 'rebelArchives.diag';
  var m = /[?&]diag=(0|1)(&|$)/.exec(root.location ? root.location.search : '');
  try {
    if (m && m[1] === '1') localStorage.setItem(FLAG, '1');
    if (m && m[1] === '0') localStorage.removeItem(FLAG);
  } catch (e) { /* private mode: the query string alone decides */ }
  var enabled = !!(m ? m[1] === '1' : (function () { try { return localStorage.getItem(FLAG) === '1'; } catch (e) { return false; } }()));

  var API = { enabled: enabled, log: noop, snapshot: noop, attach: noop, describe: function () { return null; } };
  function noop() {}
  if (!enabled) { root.RebelDiag = API; return; }

  var MAX_LINES = 600;
  var lines = [];
  var t0 = Date.now();
  var editor = null, getState = null, panel = null, view = null, paintTimer = null;

  /* Where a boundary is, without saying what is there. */
  function where(node, offset) {
    if (!node) return 'none';
    if (!editor.contains(node) && node !== editor) return 'outside-editor(' + (node.nodeName || '?').toLowerCase() + (node.id ? '#' + node.id : '') + ')';
    var path = [], n = node;
    while (n && n !== editor) { path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n)); n = n.parentNode; }
    var block = path.length ? path[0] : -1;
    var pre;
    try { pre = document.createRange(); pre.selectNodeContents(editor); pre.setEnd(node, offset); } catch (e) { pre = null; }
    var kind = node.nodeType === 3 ? 'text(len ' + node.data.length + ')' : node.nodeName.toLowerCase();
    return 'block ' + block + ' path ' + (path.join('/') || '-') + ' ' + kind + ' @' + offset + ' textOffset ' + (pre ? pre.toString().length : '?');
  }

  function describe(r) {
    if (!r) return 'none';
    var s = where(r.startContainer, r.startOffset);
    return r.collapsed ? s : s + '  TO  ' + where(r.endContainer, r.endOffset);
  }

  function liveSelection() {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return 'none (rangeCount 0)';
    return describe(sel.getRangeAt(0)) + ' [type ' + sel.type + ']';
  }

  function elementName(t) {
    if (!t || !t.nodeType) return String(t);
    if (t.nodeType === 3) t = t.parentElement;
    if (!t) return '?';
    if (panel && panel.contains(t)) return 'diag-panel';
    if (t === document) return 'document';
    if (t === editor) return 'editor';
    if (editor && editor.contains(t)) return 'editor>' + t.tagName.toLowerCase();
    return t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') + (t.className && typeof t.className === 'string' ? '.' + t.className.split(' ')[0] : '');
  }

  function active() {
    var a = document.activeElement;
    return a === editor ? 'editor' : (a ? a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') : 'none') + (document.hasFocus() ? '' : ' (document NOT focused)');
  }

  function log(text) {
    lines.push('+' + String(Date.now() - t0).padStart(6, ' ') + 'ms  ' + text);
    if (lines.length > MAX_LINES) lines.shift();
    paint();
  }

  /* All the places the app could take "the caret" from, side by side. */
  function snapshot(label, extra) {
    var st = getState ? getState() : {};
    log('=== ' + label + ' ===');
    log('   active element : ' + active());
    log('   LIVE selection : ' + liveSelection());
    log('   last learned   : ' + describe(st.lastRange));
    log('   committed mark : ' + (st.bookmark ? describe(st.bookmark.range) + '  (offset ' + st.bookmark.offset + ')' : 'none'));
    log('   tool in progress: ' + !!st.interacting);
    if (extra) Object.keys(extra).forEach(function (k) { log('   ' + k.padEnd(15) + ': ' + (extra[k] && extra[k].startContainer ? describe(extra[k]) : extra[k])); });
  }

  function key(e) { return e.key && e.key.length > 1 ? e.key : 'char'; }   // never what was typed

  function paint() {
    if (!view || paintTimer) return;
    paintTimer = setTimeout(function () {
      paintTimer = null;
      view.textContent = lines.slice(-80).join('\n');
      view.scrollTop = view.scrollHeight;
    }, 200);
  }

  function fullText() {
    var head = ['Writing Studio caret diagnostics (local; positions only, no manuscript text)',
      'when: ' + new Date().toISOString(),
      'agent: ' + navigator.userAgent,
      'platform: ' + navigator.platform + ' touchPoints ' + navigator.maxTouchPoints + ' pointerEvents ' + !!window.PointerEvent + ' touchEvents ' + ('ontouchstart' in window),
      'viewport: ' + window.innerWidth + 'x' + window.innerHeight + ' visual ' + (window.visualViewport ? Math.round(window.visualViewport.width) + 'x' + Math.round(window.visualViewport.height) + ' scale ' + window.visualViewport.scale : 'n/a') + ' dpr ' + window.devicePixelRatio,
      ''];
    return head.concat(lines).join('\n');
  }

  function saveFile() {
    var blob = new Blob([fullText()], { type: 'text/plain' });
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = 'caret-diagnostics.txt'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function copy() {
    var text = fullText();
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(function () { log('(copied to the clipboard)'); }, fallbackCopy); return; }
    fallbackCopy();
    function fallbackCopy() {
      var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); log('(copied)'); } catch (e) { log('(copy failed: use Save file)'); }
      ta.remove();
    }
  }

  function button(label, fn) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-small'; b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.className = 'diag-panel';
    panel.setAttribute('aria-label', 'Caret diagnostics (local only)');
    var head = document.createElement('div'); head.className = 'diag-head';
    var title = document.createElement('strong'); title.textContent = 'Caret diagnostics — local only, nothing is sent';
    head.appendChild(title);
    head.appendChild(button('Snapshot', function () { snapshot('manual snapshot (taken just after tapping this button)'); }));
    head.appendChild(button('Copy', copy));
    head.appendChild(button('Save file', saveFile));
    head.appendChild(button('Clear', function () { lines.length = 0; log('(cleared)'); }));
    var hide = button('Hide', function () { view.hidden = !view.hidden; hide.textContent = view.hidden ? 'Show' : 'Hide'; });
    head.appendChild(hide);
    head.appendChild(button('Turn off', function () { try { localStorage.removeItem(FLAG); } catch (e) { /* nothing */ } panel.remove(); enabled = false; }));
    view = document.createElement('pre'); view.className = 'diag-log';
    panel.appendChild(head); panel.appendChild(view);
    document.body.appendChild(panel);
  }

  var EVENTS = ['touchstart', 'touchend', 'touchcancel', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'focusin', 'focusout', 'keydown', 'keyup', 'selectionchange', 'visibilitychange'];

  function attach(opts) {
    editor = opts.editor; getState = opts.state;
    buildPanel();
    log('diagnostics on. Positions only; no text is recorded.');
    log('agent ' + navigator.userAgent);
    EVENTS.forEach(function (type) {
      var target = (type === 'selectionchange' || type === 'visibilitychange') ? document : document;
      target.addEventListener(type, function (e) {
        if (panel && e.target && e.target.nodeType && panel.contains(e.target) && type !== 'click') return;
        if (type === 'selectionchange') { log('selectionchange  active=' + active() + '  live=' + liveSelection()); return; }
        if (type === 'visibilitychange') { log('visibilitychange  ' + document.visibilityState); return; }
        var extra = '';
        if (type === 'keydown' || type === 'keyup') extra = ' key=' + key(e);
        log(type.padEnd(16) + ' target=' + elementName(e.target) + extra + '  active=' + active());
      }, { capture: true, passive: true });
    });
    editor.addEventListener('blur', function () { log('editor BLUR       live=' + liveSelection()); }, true);
    editor.addEventListener('focus', function () { log('editor FOCUS      live=' + liveSelection()); }, true);
  }

  API.attach = attach; API.log = log; API.snapshot = snapshot; API.describe = describe;
  root.RebelDiag = API;
}(typeof self !== 'undefined' ? self : this));
