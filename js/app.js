/* ============================================================
   Rebel Archives — Writing Studio
   A personal, Reedsy-style book editor. All data stays in
   this browser via localStorage.
   ============================================================ */
(function () {
  'use strict';

  // js/diag.js is optional and off by default; if it is missing the app must not notice.
  var RebelDiag = window.RebelDiag || { enabled: false, log: function () {}, snapshot: function () {}, attach: function () {} };

  var STORAGE_KEY = 'rebelArchives.studio.v1';
  var SAVE_DEBOUNCE_MS = 700;

  var SPINE_COLORS = ['#b3502d', '#4a6d8c', '#4a8f5c', '#8c6d4a', '#7a5c8c', '#a8783c', '#5c8c8a', '#8c4a5e'];

  /* ---------------- State ---------------- */

  var db = blankDB();
  var currentBookId = null;
  var currentChapterId = null;
  var saveTimer = null;
  var counterTimer = null;
  var dirty = false;

  /* ---------------- Storage ----------------
     Manuscripts (and now cover art and inline images) live in IndexedDB:
     localStorage caps out around 5 MB, and hitting that cap used to break
     saving. localStorage is still read once, to migrate older libraries. */

  var DB_NAME = 'rebelArchives';
  var STORE = 'state';
  var idb = null;
  var storageFailed = false;
  var writeChain = Promise.resolve();

  function openIDB() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB blocked')); };
    });
  }

  function idbGet(key) {
    return new Promise(function (resolve, reject) {
      var tx = idb.transaction(STORE, 'readonly');
      var req = tx.objectStore(STORE).get(key);
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbPut(key, value) {
    return new Promise(function (resolve, reject) {
      var tx = idb.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error || new Error('write aborted')); };
    });
  }

  function blankDB() {
    return { version: 1, settings: { theme: null }, books: [] };
  }

  function legacyLoad() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.books)) return parsed;
      }
    } catch (e) { /* corrupted or unavailable: start fresh */ }
    return null;
  }

  /* ---------------- The storage seam ----------------
     Everything that reads or writes the whole library goes through `backend`:
       load()          → Promise of the library (or null for "none stored yet")
       save(library)   → Promise, resolves only once the write is durable
     The original single-record storage is the default and, today, the only one
     in use. Nothing else in the app knows which backend it is talking to. */

  var legacyBackend = {
    name: 'legacy',

    load: function () {
      return openIDB().then(function (conn) {
        idb = conn;
        return idbGet('db');
      }).then(function (stored) {
        if (stored && Array.isArray(stored.books)) return stored;
        var legacy = legacyLoad();
        if (legacy) {
          // One-time migration; the old copy stays put as a safety net.
          return idbPut('db', legacy).then(function () { return legacy; })
            .catch(function () { return legacy; });
        }
        return blankDB();
      }).catch(function () {
        // No IndexedDB (private mode, locked-down browser): fall back to
        // localStorage so the app still works, just with less room.
        idb = null;
        return legacyLoad() || blankDB();
      });
    },

    save: function (library) {
      if (idb) return idbPut('db', library);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(library));
      return Promise.resolve();
    }
  };

  var backend = legacyBackend;

  function load() { return backend.load(); }

  function reportStorageFailure(err) {
    if (storageFailed) return;
    storageFailed = true;
    setSaveStatus('Not saved', false, true);
    var name = err && err.name;
    if (name === 'ConflictError' || name === 'StaleError') {
      alert('This library was changed in another tab or window, so your latest edits here were NOT saved: saving them would have overwritten that work.\n\n' +
        'Nothing typed so far is lost — it is still open here. Use "Backup all" in the library to download a copy of what you see, then reload this tab.');
      return;
    }
    if (name === 'BlockedStorage') {
      alert(err.message + '\n\nNothing is being saved. Reload this tab, or use "Backup all" if you have anything open that you need to keep.');
      return;
    }
    alert('Your writing could not be saved to this device (' + (name ? name : 'storage error') + ').\n\n' +
      'Nothing typed so far is lost — it is still open here. Use "Backup all" in the library ' +
      'to download a copy right now, then reload the app.');
  }

  /* Writes are queued so a slow save can never overlap or clobber a newer one.
     The library is handed over as-is: IndexedDB copies it itself when the
     write starts, so there is no need to duplicate megabytes of images here
     on every save. A write already waiting will pick up the latest state, so
     rapid edits collapse into one. */
  var writeQueued = false;

  /* "Saved" is a fact about three things and is said only by refreshSaveStatus() (D-029): no edit still waiting in the editor
     (`dirty`), no write handed to storage and not yet settled (`inflight`: counted when persist() or commitBooks() is called,
     released when that write's promise settles, whatever the outcome), and no failure left unrecovered (`storageFailed`).
     A write queued behind another, held behind a staged restore, or collapsed into a waiting one therefore reads "Saving…" until
     the write that covers it has completed, never "Saved" early. */
  var inflight = 0;

  function refreshSaveStatus() {
    if (storageFailed) return;                          // "Not saved" stays until a write actually succeeds
    if (dirty || inflight > 0) setSaveStatus('Saving…', true);
    else setSaveStatus('Saved');
  }

  function persist() {
    if (writeQueued) return writeChain;
    writeQueued = true;
    inflight++;
    refreshSaveStatus();
    writeChain = writeChain.then(function () {
      writeQueued = false;
      return backend.save(db);
    }).then(function () {
      inflight--;
      storageFailed = false;                            // a completed write is the only thing that ends a failure
      refreshSaveStatus();
    }, function (err) {
      inflight--;
      reportStorageFailure(err);
    });
    return writeChain;
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function getBook(id) {
    for (var i = 0; i < db.books.length; i++) if (db.books[i].id === id) return db.books[i];
    return null;
  }

  function getChapter(book, id) {
    if (!book) return null;
    for (var i = 0; i < book.chapters.length; i++) if (book.chapters[i].id === id) return book.chapters[i];
    return null;
  }

  function newChapter(title) {
    return { id: uid(), title: title || '', content: '' };
  }

  function newBook() {
    var book = {
      id: uid(),
      title: 'Untitled book',
      author: '',
      spine: SPINE_COLORS[db.books.length % SPINE_COLORS.length],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      goalWords: 500,
      notePlacement: 'foot',
      dailyProgress: {},
      lastTotalWords: 0,
      chapters: [newChapter('Chapter 1')]
    };
    db.books.push(book);
    persist();
    return book;
  }

  /* ---------------- Word counting ---------------- */

  function countWordsInText(text) {
    var t = (text || '').trim();
    if (!t) return 0;
    return t.split(/\s+/).length;
  }

  function countWordsInHTML(html) {
    if (!html) return 0;
    // Parsed in an inert document: chapter HTML can come from an imported file,
    // and assigning it to a live element's innerHTML runs <img onerror=…> even
    // when the element is never attached to the page.
    var tmp = new DOMParser().parseFromString('<!doctype html><body>' + html, 'text/html').body;
    // Block elements need separating whitespace so "…end</p><p>Start…" isn't one word.
    var blocks = tmp.querySelectorAll('p,h1,h2,h3,blockquote,li,br,div');
    for (var i = 0; i < blocks.length; i++) blocks[i].insertAdjacentText('beforeend', ' ');
    return countWordsInText(tmp.textContent);
  }

  /* ---------------- Untrusted chapter HTML ----------------
     Chapter HTML can come from a backup or HTML file someone else made, and
     assigning it to a live element's innerHTML runs <img onerror=…> and the
     like. A script running here could read the whole library (it is all one
     IndexedDB record) and reach the network. So stored or imported HTML is
     passed through cleanHTML() before it reaches a live element.

     This removes only what can execute, not everything the editor does not
     produce: older chapters may hold div, span, links and styles, and
     rewriting them would silently change the user's work. When nothing needs
     removing the very same string comes back, byte for byte. A
     Content-Security-Policy in index.html is a second, independent layer. */

  var UNSAFE_ELEMENTS = 'script,style,iframe,frame,frameset,object,embed,applet,base,meta,link,form,input,button,' +
    'textarea,select,option,svg,math,noscript,noembed,noframes,xmp,plaintext,template,title,portal,audio,video,source,track,canvas,dialog';
  // The raw-text and foreign-content elements are also the ones mutation-XSS
  // tricks rely on, which is why they go even though most cannot run script alone.
  var URL_ATTRS = { href: 1, src: 1, action: 1, formaction: 1, 'xlink:href': 1, data: 1, poster: 1, background: 1, ping: 1, codebase: 1, longdesc: 1, cite: 1 };

  function urlIsSafe(el, name, value) {
    // A base64 photo is the common, enormous case: do not scan megabytes for it.
    if (el.tagName === 'IMG' && name === 'src' && value.slice(0, 11) === 'data:image/') return true;
    // Browsers ignore control characters and whitespace anywhere in a scheme.
    var v = '';
    for (var i = 0; i < value.length; i++) {
      var c = value.charCodeAt(i);
      var invisible = c <= 32 || (c >= 127 && c <= 159) || c === 173 || (c >= 8203 && c <= 8207) || c === 8232 || c === 8233 || c === 65279;
      if (!invisible) v += value.charAt(i);
    }
    v = v.toLowerCase();
    if (/^(javascript|vbscript|livescript|mocha):/.test(v)) return false;
    if (v.slice(0, 5) === 'data:') return el.tagName === 'IMG' && name === 'src' && v.slice(0, 11) === 'data:image/';
    return true;
  }

  function stripActiveContent(root) {
    var changed = false;
    root.querySelectorAll(UNSAFE_ELEMENTS).forEach(function (el) { el.remove(); changed = true; });
    root.querySelectorAll('*').forEach(function (el) {
      Array.prototype.slice.call(el.attributes).forEach(function (attr) {
        var name = attr.name.toLowerCase();
        if (name.slice(0, 2) === 'on' || name === 'srcdoc' || (URL_ATTRS[name] && !urlIsSafe(el, name, attr.value))) {
          el.removeAttribute(attr.name);
          changed = true;
        }
      });
    });
    return changed;
  }

  function inertBody(html) {
    return new DOMParser().parseFromString('<!doctype html><body>' + html, 'text/html').body;
  }

  function cleanHTML(html) {
    html = String(html == null ? '' : html);
    var body = inertBody(html);
    if (!stripActiveContent(body)) return html;            // nothing to remove: untouched
    // Serialising and re-parsing can differ, so keep going until it is stable,
    // and give up to plain text rather than ever return something unverified.
    for (var pass = 0; pass < 3; pass++) {
      var out = body.innerHTML;
      body = inertBody(out);
      if (!stripActiveContent(body)) return out;
    }
    return body.textContent.split(/\n{2,}/).map(function (t) {
      var d = document.createElement('div');
      d.textContent = t;
      return '<p>' + d.innerHTML + '</p>';
    }).join('');
  }

  /* Both caches below are keyed by the chapter OBJECT, not its id (D-026 L0). They used to be keyed by id in a plain object
     that nothing ever emptied: an import preview mints fresh ids for every chapter it reads, so each cancelled import left
     the whole file's text pinned in memory (measured: the retained heap equalled the file, and the heap snapshot's retainer
     path ended at wordCountCache). A WeakMap entry lives exactly as long as its chapter does. Chapter ids are also only
     unique within a book (D-015), so an id key made chapters of different books evict each other. */
  var cleanCache = new WeakMap();

  /* Cleaned HTML of a chapter, remembered until its text changes, so searching
     a whole book does not re-parse every chapter on every keystroke. */
  function safeChapterHTML(ch) {
    var html = ch.content || '';
    var hit = cleanCache.get(ch);
    if (hit && hit.html === html) return hit.clean;
    var clean = cleanHTML(html);
    cleanCache.set(ch, { html: html, clean: clean });
    return clean;
  }

  /* Counting words means parsing a chapter's HTML, which is far too slow to
     repeat for every chapter on every keystroke. Each count is kept until
     that chapter's text actually changes. */
  var wordCountCache = new WeakMap();

  function chapterWordCount(ch) {
    var hit = wordCountCache.get(ch);
    if (hit && hit.html === ch.content) return hit.words;
    var words = countWordsInHTML(ch.content);
    wordCountCache.set(ch, { html: ch.content, words: words });
    return words;
  }

  function bookTotalWords(book) {
    var total = 0;
    for (var i = 0; i < book.chapters.length; i++) total += chapterWordCount(book.chapters[i]);
    return total;
  }

  /* The count a book carries in its own record (kept up to date by every save of an edit), or null when it has none
     that can be believed. Never parses anything: this is what the library cards print. It can be stale (a chapter
     deleted, a book written by an older version); the background pass below finds and corrects those (D-026 L0). */
  function recordedWords(book) {
    var n = book.lastTotalWords;
    return (typeof n === 'number' && isFinite(n) && n >= 0) ? n : null;
  }

  /* The exact total when every chapter's count is already known (nothing is parsed to find out), else null. */
  function knownBookWords(book) {
    var total = 0;
    for (var i = 0; i < book.chapters.length; i++) {
      var ch = book.chapters[i], hit = wordCountCache.get(ch);
      if (!hit || hit.html !== ch.content) return null;
      total += hit.words;
    }
    return total;
  }

  /* ---------------- DOM handles ---------------- */

  var $ = function (sel) { return document.querySelector(sel); };

  var viewLibrary = $('#view-library');
  var viewEditor = $('#view-editor');
  var bookGrid = $('#book-grid');
  var chapterList = $('#chapter-list');
  var editor = $('#editor');
  var chapterTitleInput = $('#chapter-title-input');
  var bookTitleInput = $('#book-title-input');
  var bookAuthorInput = $('#book-author-input');
  var saveStatus = $('#save-status');
  var goalFill = $('#goal-fill');
  var goalText = $('#goal-text');
  var bookTotalEl = $('#book-total-words');
  var chapterWordsEl = $('#chapter-words');
  var sessionWordsEl = $('#session-words');
  var blockSelect = $('#block-select');
  var notesPanel = $('#notes-panel');
  var notePlacement = $('#note-placement');
  var librarySearch = $('#library-search');

  /* ---------------- Theme ---------------- */

  function applyTheme() {
    var theme = db.settings.theme;
    if (!theme) {
      theme = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', theme);
  }

  function toggleTheme() {
    var cur = document.documentElement.getAttribute('data-theme');
    db.settings.theme = (cur === 'dark') ? 'light' : 'dark';
    persist();
    applyTheme();
  }

  /* ---------------- Routing ---------------- */

  function route() {
    var hash = location.hash || '#/';
    var m = hash.match(/^#\/book\/([^/]+)/);
    if (m && getBook(m[1])) {
      showEditor(m[1]);
    } else {
      showLibrary();
    }
  }

  function showLibrary() {
    flushSave();
    var left = currentBookId && getBook(currentBookId);
    if (left) recount.verified.delete(left);     // a chapter may have been deleted without its count being rewritten
    currentBookId = null;
    currentChapterId = null;
    document.body.classList.remove('focus-mode');
    $('#btn-exit-focus').hidden = true;
    viewEditor.hidden = true;
    viewLibrary.hidden = false;
    // Always come back to the whole shelf; the book just edited is now first.
    librarySearch.value = '';
    if (findBar) findBar.hidden = true;
    renderLibrary();
  }

  function showEditor(bookId) {
    var book = getBook(bookId);
    currentBookId = bookId;
    viewLibrary.hidden = true;
    viewEditor.hidden = false;
    bookTitleInput.value = book.title;
    bookAuthorInput.value = book.author || '';
    notePlacement.value = notePlacementOf(book);
    if (!book.chapters.length) book.chapters.push(newChapter('Chapter 1'));
    selectChapter(book.chapters[0].id, true);
    renderChapterList();
    recountOpenBook(book);
    updateCounters();
    scheduleRecount();          // the rest of the shelf is counted in idle time when it is next shown
  }

  /* ---------------- Library rendering ---------------- */

  var cardCounts = Object.create(null);   // book id -> the text node holding that card's "N chapters · N words"

  function cardCountsText(book, words) {
    var n = book.chapters.length;
    return n + (n === 1 ? ' chapter · ' : ' chapters · ') + (words === null ? '…' : words.toLocaleString()) + ' words';
  }

  function renderLibrary() {
    cardCounts = Object.create(null);
    bookGrid.innerHTML = '';
    var stale = document.querySelector('.library-empty');
    if (stale) stale.remove();

    // Start a new book without hunting for the end of the shelf.
    var add = document.createElement('button');
    add.className = 'book-card book-card-new';
    add.innerHTML = '<span class="plus">＋</span><span>New book</span>';
    add.addEventListener('click', function () {
      var book = newBook();
      location.hash = '#/book/' + book.id;
    });
    bookGrid.appendChild(add);

    var query = (librarySearch.value || '').trim().toLowerCase();
    var shelf = db.books.filter(function (book) {
      if (!query) return true;
      return ((book.title || '') + ' ' + (book.author || '')).toLowerCase().indexOf(query) !== -1;
    }).sort(function (a, b) {
      return (b.updatedAt || 0) - (a.updatedAt || 0); // most recently worked on first
    });

    if (query && !shelf.length) {
      var empty = document.createElement('p');
      empty.className = 'library-empty';
      empty.textContent = 'No books match “' + query + '”.';
      bookGrid.parentNode.appendChild(empty);
    }

    shelf.forEach(function (book) {
      var card = document.createElement('div');
      card.className = 'book-card';
      card.tabIndex = 0;
      card.setAttribute('role', 'button');

      var cover = document.createElement('div');
      cover.className = 'book-cover' + (book.cover ? '' : ' book-cover-blank');
      if (book.cover) {
        var img = document.createElement('img');
        img.src = book.cover;
        img.alt = '';
        cover.appendChild(img);
      } else {
        var placeholder = document.createElement('span');
        placeholder.className = 'book-cover-letter';
        placeholder.textContent = (book.title || 'U').trim().charAt(0).toUpperCase();
        cover.appendChild(placeholder);
      }

      var coverBtn = document.createElement('button');
      coverBtn.className = 'book-cover-btn';
      coverBtn.textContent = book.cover ? 'Change cover' : 'Add cover';
      coverBtn.title = book.cover ? 'Replace or remove this cover' : 'Choose a cover image';
      coverBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        chooseCover(book);
      });
      cover.appendChild(coverBtn);
      card.appendChild(cover);

      var body = document.createElement('div');
      body.className = 'book-card-body';

      var title = document.createElement('h2');
      title.className = 'book-card-title';
      title.textContent = book.title || 'Untitled book';
      body.appendChild(title);

      var author = document.createElement('p');
      author.className = 'book-card-author';
      author.textContent = book.author ? 'by ' + book.author : ' ';
      body.appendChild(author);

      var meta = document.createElement('div');
      meta.className = 'book-card-meta';
      // The recorded count, not a recount: parsing every chapter of every book just to draw the shelf was most of
      // start-up (D-026). A text node of its own so the background pass can correct it in place.
      var counts = document.createTextNode(cardCountsText(book, recordedWords(book)));
      cardCounts[book.id] = counts;
      meta.appendChild(counts);
      var updated = document.createElement('div');
      updated.textContent = 'Edited ' + new Date(book.updatedAt).toLocaleDateString();
      meta.appendChild(updated);
      body.appendChild(meta);

      card.appendChild(body);

      var del = document.createElement('button');
      del.className = 'book-card-delete';
      del.title = 'Delete book';
      del.textContent = '🗑';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        var name = book.title || 'Untitled book';
        if (confirm('Delete "' + name + '" and all its chapters? This cannot be undone.')) {
          db.books = db.books.filter(function (b) { return b.id !== book.id; });
          persist();
          renderLibrary();
        }
      });
      card.appendChild(del);

      function open() { location.hash = '#/book/' + book.id; }
      card.addEventListener('click', open);
      card.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });

      bookGrid.appendChild(card);
    });
    scheduleRecount();
  }

  /* ---------------- Correcting word counts in the background (D-026 L0) ----------------
     The cards print the count each book already carries (lastTotalWords), so drawing the shelf parses nothing. That count
     can be wrong: a chapter deleted without a later edit, a book saved by an older version, a library made elsewhere.
     This pass finds those and fixes them without getting in the way:

       - It starts a moment after the library is on screen, works in the browser's idle time (requestIdleCallback, or small
         timed slices where that is missing), and does one chapter at a time, so typing, scrolling and clicking are never
         waiting on it. It only runs while the shelf is showing (or, in a book, for that book alone), and it stands aside
         for any import, restore, merge or backup.
       - It changes exactly one field, `lastTotalWords`, and only where the recount differs. Never `updatedAt` (it orders the
         shelf), never a chapter, never daily progress: a correction is not words the person wrote today.
       - A book is adopted only if its chapters are exactly the ones that were counted. If anything moved meanwhile, that book
         is simply counted again.
       - It NEVER WRITES. The corrected counts live in memory and go to storage with the next save the person causes (any edit,
         import or restore). A background write was tried and removed: the original storage replaces the whole library, so an
         idle tab with an older copy would have overwritten another tab's edits; and in the new storage any write moves the
         library's generation, so another tab's next real edit would be refused because of housekeeping it did not cause.
         The price is that a library that is only read keeps its stale counts on disk and recounts at each start, in idle
         time; the shelf and the first edit are right either way (recountOpenBook). */

  var RECOUNT_FIRST_DELAY_MS = 1500, RECOUNT_RETRY_MS = 1500, RECOUNT_SLICE_MS = 8;
  var recount = { timer: 0, idle: 0, started: false, queue: [], work: null, verified: new WeakSet(), corrected: 0, parsed: 0 };

  function recountBlocked() {
    return !!(pendingImport || importBusy || storageFailed || backend.name === 'blocked' ||
      (backupView && backupView.running) || (autoModal && !autoModal.hidden) || (progressModal && !progressModal.hidden) ||
      (stagedModal && !stagedModal.hidden));            // the staged restore's recovery file is checked against the library as it stood
  }

  function recountWorkFor(book) {
    var chs = book.chapters.slice();
    return { book: book, chs: chs, texts: chs.map(function (c) { return c.content; }), i: 0, sum: 0 };
  }

  /* The next book to count. Books with no usable count first, then the shelf's own order (most recently worked on first),
     so what the person is looking at is corrected first. In a book, only that book. */
  function recountNext() {
    if (currentBookId) {
      var cur = getBook(currentBookId);
      return cur && !recount.verified.has(cur) ? recountWorkFor(cur) : null;
    }
    while (recount.queue.length) {
      var b = recount.queue.shift();
      if (!recount.verified.has(b) && getBook(b.id) === b) return recountWorkFor(b);
    }
    return null;
  }

  function recountQueueBuild() {
    recount.queue = db.books.filter(function (b) { return !recount.verified.has(b); }).sort(function (a, b) {
      var an = recordedWords(a) === null ? 0 : 1, bn = recordedWords(b) === null ? 0 : 1;
      return an - bn || (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  /* Make the record's count equal a count that is known to be exact for the book as it is now. */
  function recountApply(book, total) {
    if (book.lastTotalWords !== total) {
      book.lastTotalWords = total;
      recount.corrected++;
      var node = cardCounts[book.id];
      if (node) node.nodeValue = cardCountsText(book, total);
      if (book.id === currentBookId) updateCounters();
    }
    recount.verified.add(book);
  }

  function recountAdopt(w) {
    var book = w.book;
    if (recountBlocked()) return;                                                // a dialog opened while this was being counted: leave the library as the dialog saw it
    if (getBook(book.id) !== book) return;                                       // replaced or removed meanwhile
    if (book.chapters.length !== w.chs.length) { return; }
    for (var k = 0; k < w.chs.length; k++) if (book.chapters[k] !== w.chs[k] || w.chs[k].content !== w.texts[k]) return;
    if (book.id === currentBookId && dirty) return;                              // the editor holds newer text than the record
    recountApply(book, w.sum);
  }

  /* Opening a book already counts every chapter (the chapter list prints each one's words), so its record can be made exact
     on the spot instead of waiting for idle time. Without this a first edit would be measured against a stale record and
     credit the whole book as words written today. */
  function recountOpenBook(book) {
    var known = knownBookWords(book);
    if (known !== null) recountApply(book, known);
  }

  function recountTick(deadline) {
    recount.idle = 0; recount.timer = 0;
    if (recountBlocked()) { recount.timer = setTimeout(recountTick, RECOUNT_RETRY_MS); return; }
    var t0 = performance.now();
    var budget = deadline && typeof deadline.timeRemaining === 'function' ? Math.max(4, deadline.timeRemaining() - 2) : RECOUNT_SLICE_MS;
    while (performance.now() - t0 < budget) {
      var w = recount.work || (recount.work = recountNext());
      if (!w) { recountFinish(); return; }
      if (w.i < w.chs.length) {
        var before = wordCountCache.get(w.chs[w.i]);
        w.sum += chapterWordCount(w.chs[w.i]);
        if (!before || before.html !== w.chs[w.i].content) recount.parsed++;
        w.i++;
      }
      if (w.i >= w.chs.length) { recount.work = null; recountAdopt(w); }
    }
    recountSchedule(0);
  }

  function recountFinish() {
    recount.work = null;
    bookGrid.setAttribute('data-recount', 'done');
  }

  function recountSchedule(delay) {
    if (recount.timer || recount.idle) return;
    if (delay) recount.timer = setTimeout(recountTick, delay);
    else if (window.requestIdleCallback) recount.idle = window.requestIdleCallback(recountTick, { timeout: 2000 });
    else recount.timer = setTimeout(recountTick, 30);
  }

  /* Called whenever the shelf is drawn (and when a book is opened). Cheap when there is nothing to do. */
  function scheduleRecount() {
    if (!db) return;
    if (!currentBookId) recountQueueBuild();
    var open = currentBookId && getBook(currentBookId);
    if (!recount.work && (open ? recount.verified.has(open) : !recount.queue.length)) { bookGrid.setAttribute('data-recount', 'done'); return; }
    bookGrid.setAttribute('data-recount', 'running');
    if (recount.timer || recount.idle) return;
    var first = !recount.started;
    recount.started = true;
    recountSchedule(first ? RECOUNT_FIRST_DELAY_MS : 250);
  }

  /* ---------------- The caret, kept safe ----------------
     Anything that moves focus out of the editor (the note dialog, the paragraph
     dropdown, a photo picker, a tap on a touch screen) can leave the selection
     somewhere else, and focusing a contenteditable that has none puts the caret
     at the very start of the chapter. That is how every footnote used to end up
     at the top. So the last place the person had the caret inside the editor is
     remembered, and every tool puts it back before it acts. A Range stays valid
     however focus moves, which a live selection does not. */

  /* Three pieces of state, each answering a different question:
       lastRange    where the person last had the caret, learned continuously
       bookmark     the position committed at the first sign of a tool being used
       interacting  a tool or dialog has begun, so the selection is no longer the
                    person's: whatever it reads now is a side effect of the tap

     The first version of this simply took the live selection every time it was
     asked ("freshest wins"). That fails if the platform resets the selection to the
     start of the chapter at any moment before the last read: the correct position
     is then overwritten by the reset. So the position is committed ONCE, at the
     earliest event (touch, pointer or mouse contact with the toolbar, before any
     blur), and nothing read after that may replace it. */

  var lastRange = null;
  var bookmark = null;          // { range, offset }
  var interacting = false;

  function rangeIsInEditor(r) {
    return !!r && editor.contains(r.startContainer) && editor.contains(r.endContainer);
  }

  /* Is this caret the very first position in the chapter? Cheap: looks only at
     what precedes it on the way up to the editor. */
  function atVeryStart(r) {
    var n = r.startContainer;
    if (n.nodeType === 3 && r.startOffset > 0) return false;
    if (n.nodeType !== 3) {
      for (var i = 0; i < r.startOffset; i++) {
        var c = n.childNodes[i];
        if (c.nodeType === 1 || (c.nodeType === 3 && c.data.length)) return false;
      }
    }
    while (n && n !== editor) {
      for (var p = n.previousSibling; p; p = p.previousSibling) {
        if (p.nodeType === 1 || (p.nodeType === 3 && p.data.length)) return false;
      }
      n = n.parentNode;
    }
    return true;
  }

  /* The caret as a character offset from the start of the text: a second witness
     that does not depend on a Range surviving whatever happens to the DOM. */
  function textOffsetOf(r) {
    var pre = document.createRange();
    pre.selectNodeContents(editor);
    pre.setEnd(r.startContainer, r.startOffset);
    return pre.toString().length;
  }

  function rangeAtOffset(n) {
    var walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
    var seen = 0, node, r = document.createRange();
    while ((node = walker.nextNode())) {
      if (seen + node.data.length >= n) {
        var marker = node.parentElement && node.parentElement.closest('sup.note-ref');
        if (marker && n > seen) { r.setStartAfter(marker); }   // a marker's own digits are not a place to put a caret
        else r.setStart(node, n - seen);
        r.collapse(true);
        return r;
      }
      seen += node.data.length;
    }
    return null;
  }

  /* Learn the caret from the live selection. `source` says why we are looking:
     'user' (they just touched or typed in the editor) is always believed; anything
     else is not allowed to replace a real position with "the very start" (the
     signature of a platform reset), nor to change anything once a tool has begun. */
  function learn(source) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) { if (RebelDiag.enabled) RebelDiag.log('learn(' + source + '): no selection'); return; }
    var r = sel.getRangeAt(0);
    if (!rangeIsInEditor(r)) return;
    if (source !== 'user') {
      if (interacting) { if (RebelDiag.enabled) RebelDiag.log('learn(' + source + '): ignored, a tool is in progress'); return; }
      if (atVeryStart(r) && lastRange && !atVeryStart(lastRange)) {
        if (RebelDiag.enabled) RebelDiag.log('learn(' + source + '): REFUSED a move to the very start of the chapter that no touch or key asked for');
        return;
      }
    }
    lastRange = r.cloneRange();
  }

  function rememberSelection() { learn('selectionchange'); }

  function commitBookmark() {
    bookmark = rangeIsInEditor(lastRange)
      ? { range: lastRange.cloneRange(), offset: textOffsetOf(lastRange), wasText: lastRange.startContainer.nodeType === 3 }
      : null;
  }

  /* A Range is live: text inserted earlier in the paragraph moves it along with
     its words, which is right. But if the node it sat in is REPLACED it collapses to
     the parent element and no longer means anything. Only then is the character
     offset (a second witness, recorded at the same moment) used to rebuild it. */
  function resolveRange(range, offset, wasText) {
    if (rangeIsInEditor(range) && (!wasText || range.startContainer.nodeType === 3)) return range.cloneRange();
    var rebuilt = offset >= 0 ? rangeAtOffset(offset) : null;
    if (RebelDiag.enabled) RebelDiag.log('Range lost its anchor; rebuilt from offset ' + offset + ': ' + (rebuilt ? 'ok' : 'not possible'));
    return rebuilt;
  }

  /* A tool is about to act (or a dialog is about to take focus). Commit the
     position first; from now on only the person touching the editor can change it. */
  function beginTool(why) {
    if (interacting) return;
    // Not gated on document.activeElement: whether a given iPad reports the editor as active is exactly
    // what is in doubt. A selection that is INSIDE the editor is the evidence that matters.
    learn('tool-start');
    commitBookmark();
    interacting = true;
    if (RebelDiag.enabled) RebelDiag.snapshot('tool begins: ' + why);
  }

  function finishTool() { interacting = false; bookmark = null; }

  /* The best position to act at: the committed Range if it still anchors where it
     did, else rebuilt from the offset, else the last learned caret. */
  function bestRange() {
    if (bookmark) return resolveRange(bookmark.range, bookmark.offset, bookmark.wasText);
    return !interacting && rangeIsInEditor(lastRange) ? lastRange.cloneRange() : null;
  }

  /* Focus the editor and put the caret back. preventScroll: focusing must not
     jump a long chapter to the top. Returns false if there was nothing to restore. */
  function restoreSelection() {
    var r = bestRange();
    editor.focus({ preventScroll: true });
    if (!r) return false;
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  /* With no remembered caret (a chapter just opened, nothing clicked yet) the
     sensible place for a tool to act is the end of the text, inside the last
     paragraph, never the top. */
  function endOfChapterRange() {
    var r = document.createRange();
    var last = editor.lastElementChild;
    if (last && /^(P|H1|H2|H3|BLOCKQUOTE|LI|DIV)$/.test(last.tagName)) r.selectNodeContents(last);
    else r.selectNodeContents(editor);
    r.collapse(false);
    return r;
  }

  /* A caret sitting directly in the editor, between blocks, would put a marker
     outside any paragraph. Move it into the end of the block before it, or the
     start of the one after. */
  function intoNearestBlock(r) {
    if (r.startContainer !== editor) return r;
    var before = editor.childNodes[r.startOffset - 1], after = editor.childNodes[r.startOffset];
    var out = document.createRange();
    if (before && before.nodeType === 1) { out.selectNodeContents(before); out.collapse(false); return out; }
    if (after && after.nodeType === 1) { out.selectNodeContents(after); out.collapse(true); return out; }
    return r;
  }

  /* ---------------- Notes (footnotes / endnotes) ----------------
     A note is a superscript marker carrying its own text, so the note can
     never drift away from the sentence it belongs to: cut, paste, reorder
     or delete the passage and the note goes with it. Numbers are display
     only and get recomputed, so they are always in reading order. */

  function noteMarkers(root) {
    return Array.prototype.slice.call((root || editor).querySelectorAll('sup.note-ref'));
  }

  function renumberNotes() {
    noteMarkers().forEach(function (el, i) {
      var n = String(i + 1);
      if (el.textContent !== n) el.textContent = n;
      el.setAttribute('contenteditable', 'false');
    });
  }

  function makeMarker(text) {
    var sup = document.createElement('sup');
    sup.className = 'note-ref';
    sup.setAttribute('contenteditable', 'false');
    sup.dataset.note = text;
    sup.textContent = '1';
    return sup;
  }

  /* Notes get a real editing panel rather than a one-line prompt: they run
     long, and punctuation is fiddly to fix in a box you cannot see. */
  var noteModal = $('#note-modal');
  var noteModalText = $('#note-modal-text');
  var noteModalTitle = $('#note-modal-title');
  var noteModalDelete = $('#note-modal-delete');
  var noteSession = null;

  function openNoteEditor(opts) {
    noteSession = opts;
    noteModalTitle.textContent = opts.title;
    noteModalText.value = opts.text || '';
    noteModalDelete.hidden = !opts.onDelete;
    noteModal.hidden = false;
    noteModalText.focus();
    // Caret at the end, so an existing note is ready to amend, not replace.
    var end = noteModalText.value.length;
    noteModalText.setSelectionRange(end, end);
  }

  function closeNoteEditor() {
    noteModal.hidden = true;
    noteSession = null;
    restoreSelection();   // cancelling must leave the caret where it was
    finishTool();
  }

  function saveNoteEditor() {
    if (!noteSession) return;
    var text = noteModalText.value.trim();
    var session = noteSession;
    closeNoteEditor();
    if (!text) {
      if (session.onDelete) session.onDelete();
      return;
    }
    session.onSave(text);
  }

  $('#note-modal-save').addEventListener('click', saveNoteEditor);
  $('#note-modal-cancel').addEventListener('click', closeNoteEditor);
  noteModalDelete.addEventListener('click', function () {
    var session = noteSession;
    closeNoteEditor();
    if (session && session.onDelete) session.onDelete();
  });
  noteModal.addEventListener('mousedown', function (e) {
    if (e.target === noteModal) closeNoteEditor(); // click the backdrop
  });
  noteModalText.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { e.preventDefault(); closeNoteEditor(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveNoteEditor(); }
  });

  function insertNote() {
    if (!noteModal.hidden) return;
    beginTool('note');                      // before the dialog takes focus (a no-op if the toolbar already did)
    var where = bestRange();                // a copy: the dialog cannot disturb it
    var whereOffset = bookmark ? bookmark.offset : -1, whereWasText = !!(bookmark && bookmark.wasText);
    if (RebelDiag.enabled) RebelDiag.snapshot('note: position chosen', { chosen: where });
    openNoteEditor({
      title: 'New note',
      text: '',
      onSave: function (text) { placeNote(text, where, whereOffset, whereWasText); }
    });
    if (RebelDiag.enabled) RebelDiag.snapshot('note dialog is open');
  }

  /* Inserts at the caret the person had when they asked for the note, not at
     whatever the selection has become since. The DOM is changed first, through
     the Range, so nothing depends on where focus has wandered. */
  function placeNote(text, where, whereOffset, whereWasText) {
    var marker = makeMarker(text);
    var range = where ? resolveRange(where, whereOffset, whereWasText) : null;   // re-checked now: the dialog was open a while
    if (!range) range = endOfChapterRange();
    if (RebelDiag.enabled) RebelDiag.snapshot('note: immediately before insertion', { inserting_at: range });
    range.collapse(false);                   // notes attach after the selection, like a citation
    range = intoNearestBlock(range);
    range.insertNode(marker);
    range.setStartAfter(marker);
    range.collapse(true);
    editor.focus({ preventScroll: true });
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);                     // caret just after the marker, ready to keep typing
    lastRange = range.cloneRange();
    finishTool();
    afterNoteChange();
    if (RebelDiag.enabled) RebelDiag.snapshot('note: inserted', { marker_at: (function () { var r = document.createRange(); r.setStartBefore(marker); r.collapse(true); return r; }()) });
  }

  function editNote(marker) {
    openNoteEditor({
      title: 'Edit note',
      text: marker.dataset.note || '',
      onSave: function (text) {
        marker.dataset.note = text;
        afterNoteChange();
      },
      onDelete: function () {
        marker.remove();
        afterNoteChange();
      }
    });
  }

  function afterNoteChange() {
    renumberNotes();
    renderNotesPanel();
    scheduleSave();
    updateCounters();
  }

  /* The notes for the open chapter, shown under the page as they will read. */
  function renderNotesPanel() {
    var markers = noteMarkers();
    notesPanel.innerHTML = '';
    notesPanel.hidden = markers.length === 0;
    if (!markers.length) return;

    var heading = document.createElement('div');
    heading.className = 'notes-panel-title';
    heading.textContent = 'Notes';
    notesPanel.appendChild(heading);

    markers.forEach(function (marker, i) {
      var row = document.createElement('div');
      row.className = 'note-row';

      var num = document.createElement('span');
      num.className = 'note-num';
      num.textContent = (i + 1) + '.';
      row.appendChild(num);

      var body = document.createElement('button');
      body.className = 'note-text';
      body.type = 'button';
      body.textContent = marker.dataset.note || '';
      body.title = 'Edit this note';
      body.addEventListener('click', function () { editNote(marker); });
      row.appendChild(body);

      notesPanel.appendChild(row);
    });
  }

  /* Reduce pasted markup to the small set of tags this editor uses, so a
     round trip through the clipboard cannot inject anything unexpected. */
  var ALLOWED_TAGS = {
    P: 1, BR: 1, B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, STRIKE: 1, DEL: 1,
    H1: 1, H2: 1, H3: 1, BLOCKQUOTE: 1, UL: 1, OL: 1, LI: 1, HR: 1, SUP: 1, IMG: 1
  };

  function sanitizeEditorHTML(html) {
    var tmp = inertBody(html);   // clipboard HTML is untrusted: never a live element
    tmp.querySelectorAll('script,style,meta,link,iframe,object,embed').forEach(function (el) { el.remove(); });

    Array.prototype.slice.call(tmp.querySelectorAll('*')).forEach(function (el) {
      if (!ALLOWED_TAGS[el.tagName]) {
        // Keep the words, drop the wrapper.
        while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
        el.remove();
        return;
      }
      var isNote = el.tagName === 'SUP' && el.classList.contains('note-ref');
      var src = el.tagName === 'IMG' ? el.getAttribute('src') : null;
      var note = isNote ? el.dataset.note : null;

      Array.prototype.slice.call(el.attributes).forEach(function (attr) {
        el.removeAttribute(attr.name);
      });
      if (isNote) {
        el.className = 'note-ref';
        el.setAttribute('contenteditable', 'false');
        el.dataset.note = note || '';
      }
      if (src && /^data:image\//.test(src)) el.setAttribute('src', src);
      else if (el.tagName === 'IMG') el.remove();
    });
    return tmp.innerHTML;
  }

  editor.addEventListener('click', function (e) {
    var marker = e.target.closest && e.target.closest('sup.note-ref');
    if (marker) {
      e.preventDefault();
      editNote(marker);
    }
  });

  /* ---------------- Find and replace ----------------
     Everything here works on text nodes, never on the HTML string: replacing
     in markup would happily rewrite a tag name, a note's stored text or the
     middle of an embedded photo. Block elements are separated by a newline
     in the flattened text so a match cannot run across a paragraph break. */

  var findBar = $('#find-bar');
  var findInput = $('#find-input');
  var replaceInput = $('#replace-input');
  var findCount = $('#find-count');
  var findCase = $('#find-case');
  var findWord = $('#find-word');
  var findBook = $('#find-book');
  var findTimer = null;
  var findHits = [];      // matches in the open chapter: [start, end] in flat text
  var findAt = -1;
  var findIndexCache = null;

  var BLOCKS = 'P,H1,H2,H3,H4,BLOCKQUOTE,LI,DIV,HR,UL,OL,IMG';

  function blockOf(node) {
    var el = node.parentElement;
    while (el && el !== editor) {
      if (BLOCKS.indexOf(el.tagName) !== -1) return el;
      el = el.parentElement;
    }
    return editor;
  }

  function buildTextIndex(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        // a note's superscript number is not part of the prose
        if (node.parentElement && node.parentElement.closest('sup.note-ref')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var text = '', map = [], node, lastBlock = null;
    while ((node = walker.nextNode())) {
      var block = blockOf(node);
      if (lastBlock && block !== lastBlock) text += '\n';
      lastBlock = block;
      map.push({ node: node, start: text.length });
      text += node.nodeValue;
    }
    return { text: text, map: map };
  }

  function isWordChar(ch) {
    return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
  }

  function findRanges(text, query, matchCase, wholeWord) {
    if (!query) return [];
    var hay = matchCase ? text : text.toLowerCase();
    var needle = matchCase ? query : query.toLowerCase();
    var out = [], i = 0;
    while ((i = hay.indexOf(needle, i)) !== -1) {
      var end = i + needle.length;
      if (!wholeWord || (!isWordChar(text[i - 1]) && !isWordChar(text[end]))) out.push([i, end]);
      i = end;
    }
    return out;
  }

  /* Turn a span of the flattened text back into a live DOM range. */
  function rangeFromOffsets(index, start, end) {
    function locate(offset) {
      for (var i = index.map.length - 1; i >= 0; i--) {
        var entry = index.map[i];
        if (offset >= entry.start && offset <= entry.start + entry.node.nodeValue.length) {
          return { node: entry.node, offset: offset - entry.start };
        }
      }
      return null;
    }
    var from = locate(start), to = locate(end);
    if (!from || !to) return null;
    var range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    return range;
  }

  function chapterMatchCount(ch, query) {
    var holder = document.createElement('div');
    holder.innerHTML = safeChapterHTML(ch);
    return findRanges(buildTextIndex(holder).text, query, findCase.checked, findWord.checked).length;
  }

  function refreshFind(keepPosition) {
    var query = findInput.value;
    findIndexCache = buildTextIndex(editor);
    findHits = findRanges(findIndexCache.text, query, findCase.checked, findWord.checked);
    if (!keepPosition || findAt >= findHits.length) findAt = findHits.length ? 0 : -1;

    var label;
    if (!query) {
      label = 'No results';
    } else if (findBook.checked) {
      var book = getBook(currentBookId);
      var total = 0, here = 0;
      book.chapters.forEach(function (ch) {
        var n = (ch.id === currentChapterId) ? findHits.length : chapterMatchCount(ch, query);
        if (ch.id === currentChapterId) here = n;
        total += n;
      });
      label = total ? (here ? (findAt + 1) + ' of ' + here + ' here · ' + total + ' in book'
                            : '0 here · ' + total + ' in book')
                    : 'No results';
    } else {
      label = findHits.length ? (findAt + 1) + ' of ' + findHits.length : 'No results';
    }
    findCount.textContent = label;
    if (findHits.length && findAt >= 0) showMatch(findAt);
  }

  function showMatch(i) {
    var hit = findHits[i];
    if (!hit) return;
    var range = rangeFromOffsets(findIndexCache, hit[0], hit[1]);
    if (!range) return;
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    var rect = range.getBoundingClientRect();
    var scroller = $('#page-scroll');
    var box = scroller.getBoundingClientRect();
    if (rect.top < box.top + 60 || rect.bottom > box.bottom - 60) {
      scroller.scrollTop += (rect.top - box.top) - scroller.clientHeight / 2;
    }
  }

  /* Step through matches, crossing into other chapters when searching the book. */
  function stepMatch(delta) {
    if (findHits.length) {
      var next = findAt + delta;
      if (next >= 0 && next < findHits.length) {
        findAt = next;
        refreshFind(true);
        return;
      }
    }
    if (!findBook.checked) {
      if (findHits.length) { findAt = delta > 0 ? 0 : findHits.length - 1; refreshFind(true); }
      return;
    }

    var book = getBook(currentBookId);
    var chapters = book.chapters;
    var from = chapters.findIndex(function (c) { return c.id === currentChapterId; });
    for (var step = 1; step <= chapters.length; step++) {
      var idx = (from + delta * step % chapters.length + chapters.length * 2) % chapters.length;
      var ch = chapters[idx];
      if (!chapterMatchCount(ch, findInput.value)) continue;
      selectChapter(ch.id);
      findAt = -1;
      findIndexCache = buildTextIndex(editor);
      findHits = findRanges(findIndexCache.text, findInput.value, findCase.checked, findWord.checked);
      findAt = delta > 0 ? 0 : findHits.length - 1;
      refreshFind(true);
      return;
    }
  }

  function replaceCurrent() {
    if (findAt < 0 || !findHits[findAt]) { stepMatch(1); return; }
    var hit = findHits[findAt];
    var range = rangeFromOffsets(findIndexCache, hit[0], hit[1]);
    if (!range) return;
    editor.focus();
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    // insertText keeps the editor's own undo history intact
    document.execCommand('insertText', false, replaceInput.value);
    scheduleSave();
    scheduleCounters();
    refreshFind(true);
    if (findHits.length && findAt >= 0) showMatch(findAt);
  }

  /* Replace inside a detached copy of a chapter that is not open. */
  function replaceAllInChapter(ch, query, replacement) {
    var holder = document.createElement('div');
    holder.innerHTML = safeChapterHTML(ch);
    var index = buildTextIndex(holder);
    var hits = findRanges(index.text, query, findCase.checked, findWord.checked);
    if (!hits.length) return 0;

    for (var i = hits.length - 1; i >= 0; i--) {   // backwards, so offsets stay valid
      var range = rangeFromOffsets(index, hits[i][0], hits[i][1]);
      if (!range) continue;
      range.deleteContents();
      if (replacement) range.insertNode(document.createTextNode(replacement));
    }
    ch.content = holder.innerHTML;
    return hits.length;
  }

  function replaceAll() {
    var query = findInput.value;
    if (!query) return;
    var replacement = replaceInput.value;
    var book = getBook(currentBookId);
    if (!book) return;

    var scope = findBook.checked ? book.chapters : [getChapter(book, currentChapterId)];
    var total = scope.reduce(function (sum, ch) {
      return sum + (ch.id === currentChapterId ? findHits.length : chapterMatchCount(ch, query));
    }, 0);
    if (!total) return;

    var where = findBook.checked ? 'the whole book' : 'this chapter';
    if (!confirm('Replace ' + total + ' match' + (total === 1 ? '' : 'es') + ' in ' + where + '?\n\n' +
        '“' + query + '” → “' + replacement + '”')) return;

    scope.forEach(function (ch) {
      if (!ch) return;
      if (ch.id === currentChapterId) {
        var holder = document.createElement('div');
        holder.innerHTML = editor.innerHTML;
        var fake = { id: ch.id, content: holder.innerHTML };
        replaceAllInChapter(fake, query, replacement);
        editor.innerHTML = fake.content;
        ch.content = fake.content;
        renumberNotes();
        renderNotesPanel();
      } else {
        replaceAllInChapter(ch, query, replacement);
      }
    });

    dirty = true;
    flushSave();
    renderChapterList();
    refreshFind(false);
  }

  function openFind() {
    findBar.hidden = false;
    var selected = String(window.getSelection() || '').trim();
    if (selected && selected.length < 80 && !selected.includes('\n')) findInput.value = selected;
    findInput.focus();
    findInput.select();
    refreshFind(false);
  }

  function closeFind() {
    findBar.hidden = true;
    findHits = [];
    findAt = -1;
    restoreSelection();   // back to where the caret was, not the top
    finishTool();
  }

  $('#btn-find').addEventListener('mousedown', function (e) { e.preventDefault(); });
  $('#btn-find').addEventListener('click', function () {
    if (findBar.hidden) openFind(); else closeFind();
  });
  $('#find-close').addEventListener('click', closeFind);
  $('#find-next').addEventListener('click', function () { stepMatch(1); });
  $('#find-prev').addEventListener('click', function () { stepMatch(-1); });
  $('#find-replace').addEventListener('click', replaceCurrent);
  $('#find-replace-all').addEventListener('click', replaceAll);
  [findCase, findWord, findBook].forEach(function (box) {
    box.addEventListener('change', function () { refreshFind(false); });
  });

  findInput.addEventListener('input', function () {
    clearTimeout(findTimer);
    findTimer = setTimeout(function () { refreshFind(false); }, 180);
  });
  findInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); stepMatch(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
  replaceInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); replaceCurrent(); }
    if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });

  /* ---------------- Narrow-screen sidebar ---------------- */

  function narrowLayout() {
    return window.matchMedia && window.matchMedia('(max-width: 860px)').matches;
  }

  function closeSidebar() {
    viewEditor.classList.remove('sidebar-open');
  }

  /* ---------------- Images ----------------
     Photos straight off a phone are several megabytes each, so everything is
     re-encoded down to a sane size before it is stored. */

  function readImageFile(file, maxW, maxH, quality) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type)) { reject(new Error('not an image')); return; }
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('could not read the file')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('that image could not be opened')); };
        img.onload = function () {
          var scale = Math.min(1, maxW / img.width, maxH / img.height);
          var w = Math.max(1, Math.round(img.width * scale));
          var h = Math.max(1, Math.round(img.height * scale));
          var canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext('2d');
          // PNG transparency would turn black on a JPEG, so paint the page colour first.
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          try {
            resolve(canvas.toDataURL('image/jpeg', quality));
          } catch (e) {
            reject(new Error('that image could not be converted'));
          }
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function pickImage() {
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        input.remove();
        resolve(file || null);
      });
      input.click();
    });
  }

  function chooseCover(book) {
    if (book.cover && !confirm('Replace the cover for "' + (book.title || 'this book') + '"?\n\n' +
        'Choose Cancel to remove the current cover instead.')) {
      delete book.cover;
      book.updatedAt = Date.now();
      persist();
      renderLibrary();
      return;
    }
    pickImage().then(function (file) {
      if (!file) return;
      return readImageFile(file, 600, 900, 0.82).then(function (dataUrl) {
        book.cover = dataUrl;
        book.updatedAt = Date.now();
        persist();
        renderLibrary();
      });
    }).catch(function (err) {
      alert('Could not use that image: ' + err.message);
    });
  }

  // For tools that act after a delay (a photo picker): back to the remembered caret, or the end of the chapter.
  function placeCaretForInsert() {
    if (restoreSelection()) return;
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(endOfChapterRange());
  }

  function insertImage() {
    beginTool('photo');
    pickImage().then(function (file) {
      if (!file) return;
      return readImageFile(file, 1400, 1400, 0.85).then(function (dataUrl) {
        placeCaretForInsert();
        document.execCommand('insertHTML', false, '<img src="' + dataUrl + '" alt="">');
        finishTool();
        learn('user');
        scheduleSave();
        updateCounters();
      });
    }).catch(function (err) {
      finishTool();
      alert('Could not insert that image: ' + err.message);
    });
  }

  /* ---------------- Chapter list ---------------- */

  function renderChapterList() {
    var book = getBook(currentBookId);
    if (!book) return;
    chapterList.innerHTML = '';

    book.chapters.forEach(function (ch, index) {
      var item = document.createElement('div');
      item.className = 'chapter-item' + (ch.id === currentChapterId ? ' active' : '');
      item.draggable = true;
      item.dataset.id = ch.id;

      var grip = document.createElement('span');
      grip.className = 'chapter-grip';
      grip.textContent = '⠿';
      item.appendChild(grip);

      var name = document.createElement('span');
      name.className = 'chapter-name';
      name.textContent = ch.title || 'Chapter ' + (index + 1);
      item.appendChild(name);

      var words = document.createElement('span');
      words.className = 'chapter-words';
      words.textContent = chapterWordCount(ch).toLocaleString();
      item.appendChild(words);

      var del = document.createElement('button');
      del.className = 'chapter-delete';
      del.title = 'Delete chapter';
      del.textContent = '✕';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        deleteChapter(ch.id);
      });
      item.appendChild(del);

      item.addEventListener('click', function () {
        if (ch.id !== currentChapterId) selectChapter(ch.id);
      });

      /* drag & drop reordering */
      item.addEventListener('dragstart', function (e) {
        e.dataTransfer.setData('text/plain', ch.id);
        e.dataTransfer.effectAllowed = 'move';
        item.classList.add('dragging');
      });
      item.addEventListener('dragend', function () { item.classList.remove('dragging'); });
      item.addEventListener('dragover', function (e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        item.classList.add('drag-over');
      });
      item.addEventListener('dragleave', function () { item.classList.remove('drag-over'); });
      item.addEventListener('drop', function (e) {
        e.preventDefault();
        item.classList.remove('drag-over');
        var draggedId = e.dataTransfer.getData('text/plain');
        if (!draggedId || draggedId === ch.id) return;
        var from = book.chapters.findIndex(function (c) { return c.id === draggedId; });
        var to = book.chapters.findIndex(function (c) { return c.id === ch.id; });
        if (from < 0 || to < 0) return;
        var moved = book.chapters.splice(from, 1)[0];
        book.chapters.splice(to, 0, moved);
        book.updatedAt = Date.now();
        persist();
        renderChapterList();
      });

      chapterList.appendChild(item);
    });
  }

  /* Only the open chapter changes while writing, so leave the other rows
     alone instead of rebuilding the whole list on every save. */
  function refreshActiveChapterRow() {
    var book = getBook(currentBookId);
    if (!book) return;
    var ch = getChapter(book, currentChapterId);
    if (!ch) return;
    var row = chapterList.querySelector('.chapter-item[data-id="' + ch.id + '"]');
    if (!row) { renderChapterList(); return; }

    var name = row.querySelector('.chapter-name');
    var label = ch.title || 'Chapter ' + (book.chapters.indexOf(ch) + 1);
    if (name && name.textContent !== label) name.textContent = label;

    var words = row.querySelector('.chapter-words');
    var count = chapterWordCount(ch).toLocaleString();
    if (words && words.textContent !== count) words.textContent = count;
  }

  function selectChapter(id, skipFlush) {
    if (!skipFlush) flushSave();
    var book = getBook(currentBookId);
    var ch = getChapter(book, id);
    if (!ch) return;
    currentChapterId = id;
    lastRange = null; bookmark = null; interacting = false;   // a caret from the previous chapter means nothing here
    chapterTitleInput.value = ch.title;
    editor.innerHTML = safeChapterHTML(ch);
    // Replacing the text leaves a phantom caret at offset 0; that is not a place the person chose.
    var open = window.getSelection();
    if (open && open.rangeCount && editor.contains(open.anchorNode)) open.removeAllRanges();
    renumberNotes();
    renderNotesPanel();
    renderChapterList();
    updateCounters();
    refreshSaveStatus();                             // opening a chapter must not hide a failed save, nor claim "Saved" while a write is still running
    // On a narrow screen the sidebar sits over the page: picking a chapter
    // means you want to read it, so get out of the way.
    if (narrowLayout()) closeSidebar();
  }

  function addChapter() {
    flushSave();
    var book = getBook(currentBookId);
    if (!book) return;
    var ch = newChapter('Chapter ' + (book.chapters.length + 1));
    book.chapters.push(ch);
    book.updatedAt = Date.now();
    persist();
    selectChapter(ch.id, true);
    chapterTitleInput.focus();
    chapterTitleInput.select();
  }

  function deleteChapter(id) {
    var book = getBook(currentBookId);
    if (!book) return;
    var ch = getChapter(book, id);
    var hasContent = ch && (countWordsInHTML(ch.content) > 0);
    if (hasContent && !confirm('Delete "' + (ch.title || 'this chapter') + '"? Its text will be lost.')) return;

    var idx = book.chapters.findIndex(function (c) { return c.id === id; });
    book.chapters.splice(idx, 1);
    if (!book.chapters.length) book.chapters.push(newChapter('Chapter 1'));
    book.updatedAt = Date.now();
    persist();

    if (id === currentChapterId) {
      var next = book.chapters[Math.min(idx, book.chapters.length - 1)];
      selectChapter(next.id, true);
    } else {
      renderChapterList();
    }
    updateCounters();
  }

  /* ---------------- Saving ---------------- */

  function setSaveStatus(text, saving, failed) {
    saveStatus.textContent = text;
    saveStatus.classList.toggle('saving', !!saving);
    saveStatus.classList.toggle('failed', !!failed);
  }

  function scheduleSave() {
    dirty = true;
    if (!storageFailed) setSaveStatus('Saving…', true);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
  }

  /* Nothing in here may leave the status stuck on "Saving…" or the sidebar
     stale, however the write itself turns out. */
  function flushSave() {
    try {
      commitEdits();
    } finally {
      refreshActiveChapterRow();
      updateCounters();
      refreshSaveStatus();
    }
  }

  function commitEdits() {
    clearTimeout(saveTimer);
    if (!dirty) return;
    renumberNotes();
    dirty = false;
    var book = getBook(currentBookId);
    if (!book) return;
    var ch = getChapter(book, currentChapterId);
    if (ch) {
      ch.title = chapterTitleInput.value;
      ch.content = editor.innerHTML;
    }
    book.title = bookTitleInput.value;
    book.author = bookAuthorInput.value;
    book.updatedAt = Date.now();

    /* daily progress: only additions count toward the goal */
    var total = bookTotalWords(book);
    var delta = total - (book.lastTotalWords || 0);
    if (delta > 0) {
      var key = todayKey();
      book.dailyProgress[key] = (book.dailyProgress[key] || 0) + delta;
    }
    book.lastTotalWords = total;

    persist();
  }

  function updateCounters() {
    clearTimeout(counterTimer);
    var book = getBook(currentBookId);
    if (!book) return;

    var chapterWords = countWordsInHTML(editor.innerHTML);
    chapterWordsEl.textContent = chapterWords.toLocaleString() + ' words in chapter';

    // The exact total when every chapter has been counted; until then (the book was just opened and the idle-time pass
    // has not reached it) the recorded total, which is right unless the record was stale. Nothing is parsed here but the
    // chapter being edited.
    var known = knownBookWords(book);
    var total = known !== null ? known : (recordedWords(book) || 0);
    // While editing, the stored chapter lags the live editor; adjust with the live count.
    var storedCh = getChapter(book, currentChapterId);
    if (storedCh) total = total - chapterWordCount(storedCh) + chapterWords;
    bookTotalEl.textContent = total.toLocaleString() + ' words in manuscript';

    var doneToday = book.dailyProgress[todayKey()] || 0;
    var liveDelta = total - (book.lastTotalWords || 0);
    if (liveDelta > 0) doneToday += liveDelta;
    var goal = book.goalWords || 500;
    var pct = Math.min(100, Math.round((doneToday / goal) * 100));
    goalFill.style.width = pct + '%';
    goalFill.classList.toggle('done', doneToday >= goal);
    goalText.textContent = doneToday.toLocaleString() + ' / ' + goal.toLocaleString() + ' words' + (doneToday >= goal ? ' — goal met! 🎉' : '');
    sessionWordsEl.textContent = doneToday.toLocaleString() + ' words today';
  }

  /* Counts settle a moment after typing stops; keystrokes stay free of work. */
  function scheduleCounters() {
    clearTimeout(counterTimer);
    counterTimer = setTimeout(updateCounters, 250);
  }

  /* ---------------- Formatting toolbar ---------------- */

  function exec(cmd, value) {
    beginTool(cmd);
    restoreSelection();
    // No value means no argument. Passing null becomes the text "null": a scene break
    // used to be written as <hr id="null">.
    if (value === undefined) document.execCommand(cmd, false);
    else document.execCommand(cmd, false, value);
    finishTool();
    learn('user');         // what the command left behind is the person's caret again
    scheduleSave();
    refreshToolbarState();
  }

  document.querySelectorAll('.tbtn[data-cmd]').forEach(function (btn) {
    btn.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep selection
    btn.addEventListener('click', function () { exec(btn.dataset.cmd); });
  });

  /* The browser's own paragraph-style command mishandles a paragraph that holds a
     footnote marker (an uneditable inline element): it splits the paragraph and
     leaves the marker outside, as <p><h2>…</h2><sup>…</sup>…</p>. For exactly those
     paragraphs the element is swapped by hand, every child moved across untouched,
     so notes keep their place. Anything else still goes through the browser. */
  var SWAPPABLE = /^(P|H1|H2|H3|BLOCKQUOTE|DIV)$/;

  function blocksInRange(range) {
    return Array.prototype.filter.call(editor.children, function (b) { return range.intersectsNode(b); });
  }

  function setBlockStyle(tag) {
    beginTool('paragraph style');
    restoreSelection();
    var sel = window.getSelection();
    var range = sel.rangeCount ? sel.getRangeAt(0) : null;
    var blocks = range ? blocksInRange(range) : [];
    var manual = blocks.length && blocks.every(function (b) { return SWAPPABLE.test(b.tagName); }) &&
      blocks.some(function (b) { return b.querySelector('sup.note-ref'); });
    if (!manual) { exec('formatBlock', '<' + tag + '>'); return; }

    var start = { node: range.startContainer, offset: range.startOffset };
    var end = { node: range.endContainer, offset: range.endOffset };
    blocks.forEach(function (old) {
      var fresh = document.createElement(tag);
      while (old.firstChild) fresh.appendChild(old.firstChild);
      editor.replaceChild(fresh, old);
      // A boundary that sat on the old element itself moves to the new one.
      if (start.node === old) start.node = fresh;
      if (end.node === old) end.node = fresh;
    });
    var after = document.createRange();
    after.setStart(start.node, start.offset);
    after.setEnd(end.node, end.offset);
    sel.removeAllRanges();
    sel.addRange(after);
    lastRange = after.cloneRange();
    finishTool();
    scheduleSave();
    refreshToolbarState();
  }

  blockSelect.addEventListener('change', function () {
    setBlockStyle(blockSelect.value);
  });

  $('#btn-note').addEventListener('mousedown', function (e) { e.preventDefault(); });
  $('#btn-note').addEventListener('click', insertNote);

  notePlacement.addEventListener('change', function () {
    var book = getBook(currentBookId);
    if (!book) return;
    book.notePlacement = notePlacement.value;
    book.updatedAt = Date.now();
    persist();
  });

  $('#btn-image').addEventListener('mousedown', function (e) { e.preventDefault(); });
  $('#btn-image').addEventListener('click', insertImage);

  $('#btn-scene-break').addEventListener('mousedown', function (e) { e.preventDefault(); });
  $('#btn-scene-break').addEventListener('click', function () {
    exec('insertHorizontalRule');
  });

  function refreshToolbarState() {
    if (viewEditor.hidden) return;
    ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList'].forEach(function (cmd) {
      var btn = document.querySelector('.tbtn[data-cmd="' + cmd + '"]');
      if (!btn) return;
      var on = false;
      try { on = document.queryCommandState(cmd); } catch (e) { /* unsupported */ }
      btn.classList.toggle('active', on);
    });
    var block = '';
    try { block = (document.queryCommandValue('formatBlock') || '').toUpperCase(); } catch (e) { /* unsupported */ }
    if (block === 'H1' || block === 'H2' || block === 'BLOCKQUOTE') blockSelect.value = block;
    else blockSelect.value = 'P';
  }

  document.addEventListener('selectionchange', function () {
    learn('selectionchange');              // ignored unless the selection is inside the editor
    if (document.activeElement === editor) refreshToolbarState();
  });

  RebelDiag.attach({ editor: editor, state: function () { return { lastRange: lastRange, bookmark: bookmark, interacting: interacting }; } });

  // Leaving the editor: the selection may already be a side effect of the leaving, so this only
  // learns when no tool has begun, and never accepts an unexplained jump to the start.
  editor.addEventListener('blur', function () { learn('blur'); });

  // The first sign of a toolbar tap. Touch, pointer and mouse contact all arrive before any blur.
  // Whichever comes first commits the position; later ones find a tool already in progress.
  var toolbarEl = $('.toolbar');
  ['touchstart', 'pointerdown', 'mousedown'].forEach(function (type) {
    toolbarEl.addEventListener(type, function () { beginTool(type + ' on the toolbar'); }, { capture: true, passive: true });
  });

  // The person touching or typing in the editor is the one thing that can move the caret again.
  ['touchstart', 'pointerdown', 'mousedown', 'keydown'].forEach(function (type) {
    editor.addEventListener(type, function () { finishTool(); }, { capture: true, passive: true });
  });
  ['touchend', 'pointerup', 'mouseup', 'keyup'].forEach(function (type) {
    editor.addEventListener(type, function () { setTimeout(function () { learn('user'); }, 0); }, { capture: true, passive: true });
  });

  /* ---------------- Editor events ---------------- */

  editor.addEventListener('input', function () {
    scheduleSave();
    scheduleCounters();
  });

  /* ---- Markdown paste support ----
     Pasted Markdown is converted to the editor's rich formatting on the
     spot, so it lands already rendered instead of as raw #/** markup. */

  function looksLikeMarkdown(text) {
    return /(^|\n)\s{0,3}(#{1,6}\s|>\s|[-*+]\s\S|\d+[.)]\s\S)/.test(text) ||
      /\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~/.test(text) ||
      /(^|\n)\s*(-{3,}|_{3,}|(\*\s*){3,})\s*(\n|$)/.test(text);
  }

  function mdInline(s) {
    var div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/__([^_\n]+)__/g, '<b>$1</b>')
      .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>')
      .replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<i>$2</i>');
  }

  function markdownToHtml(text) {
    var html = [], para = [], quote = [], listType = null, listItems = [];
    function flushPara() {
      if (para.length) { html.push('<p>' + mdInline(para.join(' ')) + '</p>'); para = []; }
    }
    function flushList() {
      if (listItems.length) {
        html.push('<' + listType + '>' + listItems.map(function (li) {
          return '<li>' + mdInline(li) + '</li>';
        }).join('') + '</' + listType + '>');
        listItems = [];
      }
      listType = null;
    }
    function flushQuote() {
      if (quote.length) { html.push('<blockquote>' + mdInline(quote.join(' ')) + '</blockquote>'); quote = []; }
    }
    function flushAll() { flushPara(); flushList(); flushQuote(); }

    text.split(/\r?\n/).forEach(function (line) {
      var t = line.trim(), m;
      if (!t) { flushAll(); return; }
      if (/^(-{3,}|_{3,}|(\*\s*){3,})$/.test(t)) { flushAll(); html.push('<hr>'); return; }
      if ((m = t.match(/^(#{1,6})\s+(.*)$/))) {
        flushAll();
        var tag = m[1].length === 1 ? 'h1' : 'h2';
        html.push('<' + tag + '>' + mdInline(m[2]) + '</' + tag + '>');
        return;
      }
      if ((m = t.match(/^>\s?(.*)$/))) { flushPara(); flushList(); quote.push(m[1]); return; }
      if ((m = t.match(/^[-*+]\s+(.*)$/))) {
        flushPara(); flushQuote();
        if (listType !== 'ul') flushList();
        listType = 'ul';
        listItems.push(m[1]);
        return;
      }
      if ((m = t.match(/^\d+[.)]\s+(.*)$/))) {
        flushPara(); flushQuote();
        if (listType !== 'ol') flushList();
        listType = 'ol';
        listItems.push(m[1]);
        return;
      }
      flushList(); flushQuote();
      para.push(t);
    });
    flushAll();
    return html.join('');
  }

  // Paste: images come in as pictures, Markdown renders as formatting,
  // anything else becomes clean paragraphs.
  editor.addEventListener('paste', function (e) {
    var clip = e.clipboardData || window.clipboardData;

    var imageFile = null;
    var items = clip && clip.items;
    for (var i = 0; items && i < items.length; i++) {
      if (items[i].kind === 'file' && /^image\//.test(items[i].type)) {
        imageFile = items[i].getAsFile();
        break;
      }
    }
    if (imageFile) {
      e.preventDefault();
      readImageFile(imageFile, 1400, 1400, 0.85).then(function (dataUrl) {
        placeCaretForInsert();
        document.execCommand('insertHTML', false, '<img src="' + dataUrl + '" alt="">');
        scheduleSave();
        updateCounters();
      }).catch(function (err) {
        alert('Could not paste that image: ' + err.message);
      });
      return;
    }

    e.preventDefault();

    // Moving a passage inside the book must carry its notes along, so keep
    // the markup in that one case (stripped back to what the editor uses).
    var asHtml = clip.getData && clip.getData('text/html');
    if (asHtml && /class="note-ref"|class='note-ref'/.test(asHtml)) {
      document.execCommand('insertHTML', false, sanitizeEditorHTML(asHtml));
      renumberNotes();
      renderNotesPanel();
      scheduleSave();
      updateCounters();
      return;
    }

    var text = clip.getData('text/plain');
    if (!text) return;
    var html;
    if (looksLikeMarkdown(text)) {
      html = markdownToHtml(text);
    } else {
      html = text.split(/\n{2,}/).map(function (p) {
        return p.replace(/\n/g, ' ').trim();
      }).filter(Boolean).map(function (p) {
        var div = document.createElement('div');
        div.textContent = p;
        return '<p>' + div.innerHTML + '</p>';
      }).join('');
    }
    document.execCommand('insertHTML', false, html || '');
    scheduleSave();
    updateCounters();
  });

  editor.addEventListener('keydown', function (e) {
    // Enter inside a heading/quote should return to a plain paragraph next line
    if (e.key === 'Enter' && !e.shiftKey) {
      var block = '';
      try { block = (document.queryCommandValue('formatBlock') || '').toUpperCase(); } catch (err) { /* ignore */ }
      if (block === 'H1' || block === 'H2') {
        setTimeout(function () { document.execCommand('formatBlock', false, '<P>'); }, 0);
      }
    }
  });

  chapterTitleInput.addEventListener('input', scheduleSave);
  bookTitleInput.addEventListener('input', scheduleSave);
  bookAuthorInput.addEventListener('input', scheduleSave);

  /* ---------------- Focus mode ---------------- */

  function setFocusMode(on) {
    document.body.classList.toggle('focus-mode', on);
    $('#btn-exit-focus').hidden = !on;
    if (on) editor.focus();
  }

  $('#btn-focus').addEventListener('click', function () { setFocusMode(true); });
  $('#btn-exit-focus').addEventListener('click', function () { setFocusMode(false); });

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f' && !viewEditor.hidden) {
      e.preventDefault();
      openFind();
      return;
    }
    if (e.key === 'Escape' && !noteModal.hidden) { closeNoteEditor(); return; }
    if (e.key === 'Escape' && !findBar.hidden) { closeFind(); return; }
    if (e.key === 'Escape' && document.body.classList.contains('focus-mode')) setFocusMode(false);
    else if (e.key === 'Escape' && viewEditor.classList.contains('sidebar-open')) closeSidebar();
    if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key.toLowerCase() === 'd' || e.code === 'KeyD')) {
      e.preventDefault();
      if (!viewEditor.hidden) insertNote();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!viewEditor.hidden) flushSave();
    }
  });

  /* ---------------- Goal editing ---------------- */

  $('#btn-edit-goal').addEventListener('click', function () {
    var book = getBook(currentBookId);
    if (!book) return;
    var input = prompt('Daily word goal:', String(book.goalWords || 500));
    if (input === null) return;
    var n = parseInt(input, 10);
    if (!isNaN(n) && n > 0) {
      book.goalWords = n;
      persist();
      updateCounters();
    }
  });

  /* ---------------- Export ---------------- */

  function escapeHtml(s) {
    var div = document.createElement('div');
    div.textContent = s || '';
    return div.innerHTML;
  }

  /* Pull the notes out of a chapter, swapping each marker for whatever the
     target format uses to reference it. */
  function splitNotes(chapterHtml, startNum, markerFor) {
    var tmp = document.createElement('div');
    tmp.innerHTML = cleanHTML(chapterHtml);
    var notes = [];
    noteMarkers(tmp).forEach(function (el) {
      var n = startNum + notes.length;
      notes.push(el.dataset.note || '');
      el.outerHTML = markerFor(n);
    });
    return { html: tmp.innerHTML, notes: notes };
  }

  function notePlacementOf(book) {
    return book.notePlacement === 'end' ? 'end' : 'foot';
  }

  function compileBookHTML(book) {
    var placement = notePlacementOf(book);
    var parts = [];
    parts.push('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + escapeHtml(book.title) + '</title><style>');
    parts.push('body{font-family:"Iowan Old Style",Palatino,Georgia,serif;max-width:640px;margin:0 auto;padding:48px 24px;color:#222;line-height:1.7;font-size:18px}');
    parts.push('.title-page{text-align:center;margin:30vh 0 40vh}.title-page h1{font-size:34px;margin:0 0 12px}.title-page p{color:#666}');
    parts.push('h2.chapter{font-size:24px;margin-top:0;text-align:center}section{page-break-before:always;padding-top:15vh}');
    parts.push('p{margin:0 0 .3em;text-indent:1.6em}h2+p,hr+p{text-indent:0}');
    parts.push('hr{border:none;text-align:center;margin:1.6em 0}hr:after{content:"\\2733\\00a0\\00a0\\2733\\00a0\\00a0\\2733";color:#999;font-size:13px}');
    parts.push('blockquote{margin:1em 1.4em;padding-left:14px;border-left:3px solid #3a6a4d;color:#555;font-style:italic}');
    parts.push('img{max-width:100%;height:auto;display:block;margin:1.2em auto;border-radius:4px}');
    parts.push('.cover{max-width:60%;margin:0 auto 2em;display:block;border-radius:6px}');
    parts.push('sup.fn a{text-decoration:none;color:#3a6a4d;font-size:.7em;padding:0 1px}');
    parts.push('.notes{margin-top:2.5em;padding-top:1em;border-top:1px solid #ccc;font-size:.82em;line-height:1.5;color:#444}');
    parts.push('.notes h3{font-size:1em;letter-spacing:.08em;text-transform:uppercase;color:#777;margin:0 0 .6em}');
    parts.push('.notes ol{margin:0;padding-left:1.4em}.notes li{margin-bottom:.35em}.notes li p{text-indent:0;margin:0}');
    parts.push('.notes a.back{text-decoration:none;color:#3a6a4d;margin-left:.3em}');
    parts.push('.endnotes h3{font-size:1em;margin:1.4em 0 .5em;text-align:left;color:#555}');
    parts.push('@media print{section{padding-top:10vh}.notes{page-break-inside:avoid}}');
    parts.push('</style></head><body>');
    parts.push('<div class="title-page">');
    if (book.cover) parts.push('<img class="cover" src="' + book.cover + '" alt="">');
    parts.push('<h1>' + escapeHtml(book.title || 'Untitled') + '</h1>');
    if (book.author) parts.push('<p>by ' + escapeHtml(book.author) + '</p>');
    parts.push('</div>');
    // Endnotes run in one sequence through the book; footnotes restart in
    // each chapter, as they do in print.
    var running = 1;
    var collected = [];

    book.chapters.forEach(function (ch, i) {
      var start = placement === 'end' ? running : 1;
      var split = splitNotes(ch.content, start, function (n) {
        return '<sup class="fn"><a id="fnref-' + i + '-' + n + '" href="#fn-' + i + '-' + n + '">' + n + '</a></sup>';
      });
      running += split.notes.length;

      parts.push('<section><h2 class="chapter">' + escapeHtml(ch.title || 'Chapter ' + (i + 1)) + '</h2>');
      parts.push(split.html);
      if (placement === 'foot' && split.notes.length) {
        parts.push(notesListHTML(split.notes, i, 1, true));
      }
      parts.push('</section>');
      collected.push({ title: ch.title || 'Chapter ' + (i + 1), notes: split.notes, start: start, index: i });
    });

    if (placement === 'end' && collected.some(function (c) { return c.notes.length; })) {
      parts.push('<section class="endnotes"><h2 class="chapter">Notes</h2>');
      collected.forEach(function (c) {
        if (!c.notes.length) return;
        parts.push('<h3>' + escapeHtml(c.title) + '</h3>');
        parts.push(notesListHTML(c.notes, c.index, c.start, false));
      });
      parts.push('</section>');
    }

    parts.push('</body></html>');
    return parts.join('\n');
  }

  function notesListHTML(notes, chapterIndex, start, withHeading) {
    var out = ['<div class="notes">'];
    if (withHeading) out.push('<h3>Notes</h3>');
    out.push('<ol start="' + start + '">');
    notes.forEach(function (text, k) {
      var n = start + k;
      out.push('<li id="fn-' + chapterIndex + '-' + n + '">' + escapeHtml(text).replace(/\n/g, '<br>') +
        '<a class="back" href="#fnref-' + chapterIndex + '-' + n + '" title="Back to the text">↩</a></li>');
    });
    out.push('</ol></div>');
    return out.join('');
  }

  function htmlToMarkdown(html) {
    var tmp = document.createElement('div');
    tmp.innerHTML = cleanHTML(html);   // imported HTML files arrive here as-is

    function walk(node) {
      var out = '';
      node.childNodes.forEach(function (child) {
        if (child.nodeType === Node.TEXT_NODE) { out += child.textContent; return; }
        if (child.nodeType !== Node.ELEMENT_NODE) return;
        var tag = child.tagName.toLowerCase();
        var inner = walk(child);
        switch (tag) {
          case 'p': case 'div': out += inner.trim() + '\n\n'; break;
          case 'h1': out += '# ' + inner.trim() + '\n\n'; break;
          case 'h2': out += '## ' + inner.trim() + '\n\n'; break;
          case 'h3': out += '### ' + inner.trim() + '\n\n'; break;
          case 'blockquote': out += '> ' + inner.trim().replace(/\n+/g, '\n> ') + '\n\n'; break;
          case 'b': case 'strong': out += '**' + inner + '**'; break;
          case 'i': case 'em': out += '*' + inner + '*'; break;
          case 'u': out += inner; break;
          case 's': case 'strike': case 'del': out += '~~' + inner + '~~'; break;
          case 'ul':
            child.querySelectorAll(':scope > li').forEach(function (li) { out += '- ' + walk(li).trim() + '\n'; });
            out += '\n';
            break;
          case 'ol':
            child.querySelectorAll(':scope > li').forEach(function (li, i) { out += (i + 1) + '. ' + walk(li).trim() + '\n'; });
            out += '\n';
            break;
          case 'hr': out += '* * *\n\n'; break;
          case 'br': out += '\n'; break;
          case 'img': out += '\n![' + (child.getAttribute('alt') || 'image') + '](' + child.getAttribute('src') + ')\n\n'; break;
          default: out += inner;
        }
      });
      return out;
    }
    return walk(tmp).replace(/\n{3,}/g, '\n\n').trim();
  }

  function compileBookMarkdown(book) {
    var placement = notePlacementOf(book);
    var out = '# ' + (book.title || 'Untitled') + '\n\n';
    if (book.author) out += 'by ' + book.author + '\n\n';

    // Markdown footnote labels have to be unique across the whole file, so
    // these stay in one sequence whichever way they are placed.
    var running = 1;
    var tail = [];

    book.chapters.forEach(function (ch, i) {
      var split = splitNotes(ch.content, running, function (n) { return '[^' + n + ']'; });
      var start = running;
      running += split.notes.length;

      out += '\n## ' + (ch.title || 'Chapter ' + (i + 1)) + '\n\n';
      out += htmlToMarkdown(split.html) + '\n';

      var defs = split.notes.map(function (text, k) {
        return '[^' + (start + k) + ']: ' + text.replace(/\n/g, '\n    ');
      });
      if (!defs.length) return;
      if (placement === 'foot') out += '\n' + defs.join('\n') + '\n';
      else tail.push('### ' + (ch.title || 'Chapter ' + (i + 1)) + '\n\n' + defs.join('\n'));
    });

    if (tail.length) out += '\n## Notes\n\n' + tail.join('\n\n') + '\n';
    return out;
  }

  function compileBookText(book) {
    var placement = notePlacementOf(book);
    var out = (book.title || 'Untitled').toUpperCase() + '\n';
    if (book.author) out += 'by ' + book.author + '\n';
    out += '\n';

    var running = 1;
    var tail = [];

    book.chapters.forEach(function (ch, i) {
      var split = splitNotes(ch.content, running, function (n) { return '[' + n + ']'; });
      var start = running;
      running += split.notes.length;

      var tmp = document.createElement('div');
      tmp.innerHTML = split.html;
      tmp.querySelectorAll('p,h1,h2,h3,blockquote,li,hr').forEach(function (el) {
        el.insertAdjacentText('beforeend', '\n\n');
      });
      out += '\n\n' + (ch.title || 'Chapter ' + (i + 1)) + '\n\n';
      out += tmp.textContent.replace(/\n{3,}/g, '\n\n').trim() + '\n';

      var lines = split.notes.map(function (text, k) {
        return '[' + (start + k) + '] ' + text.replace(/\n/g, '\n    ');
      });
      if (!lines.length) return;
      if (placement === 'foot') out += '\nNOTES\n' + lines.join('\n') + '\n';
      else tail.push((ch.title || 'Chapter ' + (i + 1)) + '\n' + lines.join('\n'));
    });

    if (tail.length) out += '\n\nNOTES\n\n' + tail.join('\n\n') + '\n';
    return out;
  }

  /* Hand a string or a Blob to the browser as a download. A failure is reported, never swallowed: the person must
     know that nothing was saved. Returns true when the download was started. */
  /* Large downloads are bounded, because browsers cap how much Blob data a page may hold at once: headless Chromium
     here failed with NotReadableError once about 512 MiB of Blobs were alive together, which is what stopped a
     640 MB library after three parts (D-024). A download's address is kept only while the browser starts reading it,
     then released, and a multi-part backup waits (blobRoom) until earlier parts have been released before it
     builds the next. Whether Brave on Windows or Safari on iPad has the same ceiling is not known. */
  var BLOB_BUDGET = 320 * 1048576, BLOB_HOLD_LARGE = 30000, BLOB_HOLD_SMALL = 120000;
  var blobLive = [];
  function blobLiveBytes() { return blobLive.reduce(function (n, x) { return n + x.bytes; }, 0); }
  function blobRoom(bytes, cancelled, waiting) {
    return new Promise(function (resolve, reject) {
      (function check() {
        if (cancelled && cancelled()) { reject(RebelBackup.BackupError('Stopped.', 'cancelled')); return; }
        if (!blobLive.length || blobLiveBytes() + bytes <= BLOB_BUDGET) { resolve(); return; }
        if (waiting) waiting();
        setTimeout(check, 250);
      })();
    });
  }

  function download(filename, mime, content, onError) {
    try {
      var blob = new Blob([content], { type: mime });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      var big = blob.size >= 8 * 1048576, entry = { url: url, bytes: big ? blob.size : 0 };
      if (big) blobLive.push(entry);
      setTimeout(function () {
        URL.revokeObjectURL(url);
        var at = blobLive.indexOf(entry); if (at >= 0) blobLive.splice(at, 1);
      }, big ? BLOB_HOLD_LARGE : BLOB_HOLD_SMALL);
      return true;
    } catch (e) {
      var msg = 'The download of ' + filename + ' could not be started (' + ((e && e.name) ? e.name + ': ' : '') + ((e && e.message) || 'unknown error') + '). Nothing was saved.';
      if (onError) onError(msg); else alert(msg);
      return false;
    }
  }

  function safeFilename(s) {
    return (s || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
  }

  document.querySelectorAll('[data-export]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      flushSave();
      var book = getBook(currentBookId);
      if (!book) return;
      var base = safeFilename(book.title);
      var kind = btn.dataset.export;
      if (kind === 'html') download(base + '.html', 'text/html;charset=utf-8', compileBookHTML(book));
      else if (kind === 'md') download(base + '.md', 'text/markdown;charset=utf-8', compileBookMarkdown(book));
      else if (kind === 'txt') download(base + '.txt', 'text/plain;charset=utf-8', compileBookText(book));
      else if (kind === 'print') {
        var w = window.open('', '_blank');
        if (!w) { alert('Please allow pop-ups to print.'); return; }
        w.document.write(compileBookHTML(book));
        w.document.close();
        w.focus();
        setTimeout(function () { w.print(); }, 300);
      }
    });
  });

  /* ---------------- Backup / import ---------------- */

  /* D-024. A backup is never one string. It is written as one file, or as a set of ordinary v1 backup files ("parts")
     when the library is larger than the chosen part size. Every part is read back and compared with the library
     before it is handed to the browser. One implementation serves "Backup all", every recovery file, and the
     original-storage download, so they can never drift apart. */
  var PART_CHOICES = [64, 128, 256, 384];            // MiB
  function preferredPartMiB() {
    var v = 0;
    try { v = Number(localStorage.getItem('rebel-backup-part-mib')); } catch (e) { /* a per-viewer convenience only */ }
    return PART_CHOICES.indexOf(v) >= 0 ? v : 128;
  }
  function rememberPartMiB(v) { try { localStorage.setItem('rebel-backup-part-mib', String(v)); } catch (e) { /* ignore */ } }

  function backupErrorText(err) {
    if (err && err.name === 'BackupError') return err.message;
    return ((err && err.name) ? err.name + ': ' : '') + ((err && err.message) || 'unknown error');
  }

  function backupPhaseText(p) {
    if (!p) return '';
    var where = p.parts > 1 ? 'Part ' + p.part + ' of ' + p.parts + ': ' : '';
    if (p.phase === 'verifying' || p.phase === 'scanning') return where + 'checking it by reading it back…';
    if (p.phase === 'saving') return where + 'handing it to your browser…';
    if (p.phase === 'waiting') return where + 'waiting for your browser to take the earlier files…';
    return where + 'writing…';
  }

  /* Make a backup of a library (default: the open one) and give each part to the browser as a download.
       o.library, o.prefix, o.partBytes, o.cancelled(), o.onProgress({part, parts, phase, fraction}), o.onFile(file)
       o.setId + o.only  rebuild only the listed parts (0-based) of an earlier set, so a "save again" never mixes sets
       o.deliver === false  build and check but do not download
     Resolves { files, parts, books, chapters, bytes, setId, plan } or rejects (code 'cancelled' when stopped). */
  function runBackup(o) {
    var lib = o.library || db;
    if (lib === db) flushSave();
    var books = lib.books.slice();
    var partBytes = o.partBytes || preferredPartMiB() * 1048576;
    var plan = o.plan || RebelBackup.planParts(books, partBytes), n = plan.length;
    var totalChapters = RebelBackup.countChapters(books);
    var setId = o.setId || (n > 1 ? RebelBackup.randomId() : '');
    var meta = {};
    Object.keys(lib).forEach(function (k) { meta[k] = k === 'books' ? [] : lib[k]; });
    if (!Object.prototype.hasOwnProperty.call(meta, 'books')) meta.books = [];
    var prefix = o.prefix || 'rebel-archives-backup', day = todayKey();
    var which = o.only || plan.map(function (_, i) { return i; });
    var files = [], total = 0, chain = Promise.resolve();
    function report(i, phase, frac) {
      if (o.onProgress) o.onProgress({ part: i + 1, parts: n, phase: phase, fraction: (which.indexOf(i) + frac) / which.length });
    }
    which.forEach(function (i) {
      chain = chain.then(function () {
        if (o.cancelled && o.cancelled()) throw RebelBackup.BackupError('Stopped.', 'cancelled');
        var sub = books.slice(plan[i].from, plan[i].to);
        report(i, 'writing', 0);
        var estimate = RebelBackup.estimateBook ? sub.reduce(function (n, b) { return n + RebelBackup.estimateBook(b); }, 0) : partBytes;
        return blobRoom(Math.min(estimate, partBytes), o.cancelled, function () { report(i, 'waiting', 0); }).then(function () {
          return RebelBackup.writePart({
          meta: meta, books: sub, cancelled: o.cancelled,
          set: n > 1 ? { id: setId, part: i + 1, parts: n, books: books.length, chapters: totalChapters } : null,
          onProgress: function (p) { report(i, 'writing', 0.5 * p.done / Math.max(1, p.total)); }
        }).then(function (w) {
          return RebelBackup.verifyWritten(w.blob, sub, w, {
            cancelled: o.cancelled,
            onProgress: function (p) { report(i, 'verifying', 0.5 + 0.5 * p.done / Math.max(1, p.total)); }
          }).then(function (v) {
            if (!v.ok) throw RebelBackup.BackupError((n > 1 ? 'Part ' + (i + 1) + ' of ' + n : 'The backup') + ' did not read back the same as the library (' + v.problems[0] + ')', 'verify');
            var name = n === 1 ? prefix + '-' + day + '.json' : prefix + '-' + day + '-part-' + (i + 1) + '-of-' + n + '.json';
            var f = { name: name, bytes: w.bytes, books: w.books, chapters: w.chapters, part: i + 1, parts: n };
            files.push(f); total += w.bytes;
            if (o.deliver !== false) {
              report(i, 'saving', 1);
              if (!download(name, 'application/json', w.blob, function (msg) { throw RebelBackup.BackupError(msg, 'download'); })) return null;
            }
            if (o.onFile) o.onFile(f);
            // Several downloads in a row: let the browser register this one before the next is prepared.
            return new Promise(function (r) { setTimeout(r, which.length > 1 ? 300 : 0); });
          });
        });
        });
      });
    });
    return chain.then(function () { return { files: files, parts: n, books: books.length, chapters: totalChapters, bytes: total, setId: setId, plan: plan }; });
  }

  /* ---- the Backup all dialog ---- */

  var backupModal = $('#backup-modal'), backupBody = $('#backup-body'), backupGo = $('#backup-go'), backupClose = $('#backup-close'), backupCheck = $('#backup-check');
  var backupView = null;

  function backupSummaryLine(books, bytes) { return plural(books.length, 'book') + ', about ' + sizeLabel(bytes) + ' of text and pictures'; }

  function openBackupDialog(opts) {
    opts = opts || {};
    var lib = opts.library || db;
    if (lib === db) flushSave();
    var v = backupView = { lib: lib, prefix: opts.prefix, title: opts.title || 'Backup all', running: false, cancelled: false, files: [], result: null, mib: preferredPartMiB(), error: '' };
    $('#backup-title').textContent = v.title;
    backupModal.hidden = false;
    var parts = RebelBackup.planParts(lib.books, v.mib * 1048576).length;
    if (parts === 1) startBackup(v); else renderBackupReady(v);
  }

  function renderBackupReady(v) {
    backupBody.innerHTML = '';
    var est = estimateLibraryBytes(v.lib.books);
    backupBody.appendChild(el('p', 'compare-note', backupSummaryLine(v.lib.books, est) + '.'));
    var plan = RebelBackup.planParts(v.lib.books, v.mib * 1048576);
    var info = el('p', 'compare-sub');
    info.id = 'backup-plan';
    info.textContent = 'A library this size is saved as a set of ' + plan.length + ' files (part 1 of ' + plan.length + ', and so on), each a complete backup of some of the books. Keep them together. To bring everything back, choose all of them at once in Import.';
    backupBody.appendChild(info);
    var row = el('div', 'import-section');
    var label = el('label', 'import-choice');
    label.appendChild(document.createTextNode('Largest file: '));
    var sel = document.createElement('select');
    sel.id = 'backup-part-size';
    PART_CHOICES.forEach(function (mib) {
      var o = document.createElement('option');
      o.value = String(mib); o.textContent = mib + ' MB' + (mib === 128 ? ' (recommended)' : '');
      o.selected = mib === v.mib;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () {
      v.mib = Number(sel.value); rememberPartMiB(v.mib);
      var n = RebelBackup.planParts(v.lib.books, v.mib * 1048576).length;
      info.textContent = n === 1 ? 'At this size the whole library fits in one file.' : 'A library this size is saved as a set of ' + n + ' files (part 1 of ' + n + ', and so on), each a complete backup of some of the books. Keep them together. To bring everything back, choose all of them at once in Import.';
    });
    label.appendChild(sel);
    row.appendChild(label);
    row.appendChild(el('p', 'compare-sub', 'Smaller files open on smaller devices and in older versions of this app. Larger files mean fewer to keep track of. A single book is never split.'));
    backupBody.appendChild(row);
    backupBody.appendChild(el('p', 'compare-sub', 'Each file is read back and compared with your library before it is handed to your browser. If the browser asks whether to allow several downloads, choose Allow.'));
    backupGo.hidden = false; backupGo.disabled = false; backupGo.textContent = 'Start backup';
    backupClose.textContent = 'Close'; backupClose.disabled = false;
    backupCheck.hidden = false;
  }

  function paintBackupProgress(v, p) {
    var fill = $('#backup-fill'), st = $('#backup-state');
    if (!fill || !st) return;
    fill.style.width = Math.round(((p && p.fraction) || 0) * 100) + '%';
    var bar = $('#backup-bar'); if (bar) bar.setAttribute('aria-valuenow', String(Math.round(((p && p.fraction) || 0) * 100)));
    st.textContent = v.cancelled ? 'Stopping…' : backupPhaseText(p);
  }

  function renderBackupRunning(v) {
    backupBody.innerHTML = '';
    backupBody.appendChild(el('p', 'compare-note', backupSummaryLine(v.lib.books, estimateLibraryBytes(v.lib.books)) + '.'));
    var bar = el('div', 'goal-bar'); bar.id = 'backup-bar';
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-label', 'Backup progress');
    var fill = el('div', 'goal-fill'); fill.id = 'backup-fill'; bar.appendChild(fill);
    backupBody.appendChild(bar);
    var st = el('p', 'auto-state'); st.id = 'backup-state'; st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
    backupBody.appendChild(st);
    var list = el('ul', 'auto-list'); list.id = 'backup-files'; backupBody.appendChild(list);
    backupBody.appendChild(el('p', 'compare-sub', 'Everything stays on this device. Your library is only read, never changed.'));
    backupGo.hidden = true; backupCheck.hidden = true;
    backupClose.textContent = 'Cancel'; backupClose.disabled = false;
  }

  function paintBackupFiles(v) {
    var list = $('#backup-files'); if (!list) return;
    list.innerHTML = '';
    v.files.forEach(function (f) { list.appendChild(el('li', null, f.name + ' — ' + plural(f.books, 'book') + ', ' + sizeLabel(f.bytes) + ' (checked)')); });
  }

  function startBackup(v) {
    if (v.running) return;
    v.running = true; v.cancelled = false; v.files = []; v.error = '';
    renderBackupRunning(v);
    paintBackupProgress(v, { phase: 'writing', fraction: 0, part: 1, parts: 1 });
    runBackup({
      library: v.lib, prefix: v.prefix, partBytes: v.mib * 1048576, cancelled: function () { return v.cancelled; },
      onProgress: function (p) { paintBackupProgress(v, p); },
      onFile: function (f) { v.files.push(f); paintBackupFiles(v); }
    }).then(function (res) {
      v.running = false; v.result = res; v.files = res.files;
      renderBackupDone(v);
    }, function (err) {
      v.running = false;
      v.error = err && err.code === 'cancelled' ? 'The backup was cancelled. Your library was not changed.' + (v.files.length ? ' ' + plural(v.files.length, 'file') + ' had already been handed to your browser; they are complete, but the set is not.' : '')
        : 'The backup could not be completed: ' + backupErrorText(err) + ' Your library was not changed.' + (v.files.length ? ' ' + plural(v.files.length, 'file') + ' had already been handed to your browser; the set is incomplete, do not rely on it.' : '');
      renderBackupFailed(v);
    });
  }

  function renderBackupDone(v) {
    var r = v.result;
    backupBody.innerHTML = '';
    $('#backup-title').textContent = v.title + ' · done';
    var h = el('p', 'compare-note', (r.parts === 1 ? 'Backup made: 1 file' : 'Backup made: ' + r.parts + ' files') + ' · ' + plural(r.books, 'book') + ' · ' + plural(r.chapters, 'chapter') + ' · ' + sizeLabel(r.bytes) + '.');
    h.id = 'backup-done'; backupBody.appendChild(h);
    backupBody.appendChild(el('p', 'compare-sub', 'Every book was read back from the finished file and compared with your library, and each has a checksum inside the file, so a damaged copy can be recognised later.'));
    var list = el('ul', 'auto-list'); list.id = 'backup-files';
    r.files.forEach(function (f, i) {
      var li = el('li', null, f.name + ' — ' + plural(f.books, 'book') + ', ' + sizeLabel(f.bytes) + ' ');
      var again = el('button', 'link-btn', 'Save again');
      again.type = 'button';
      again.addEventListener('click', function () { saveBackupPartAgain(v, i, again); });
      li.appendChild(again);
      list.appendChild(li);
    });
    backupBody.appendChild(list);
    backupBody.appendChild(el('p', 'compare-sub', 'Browsers do not tell this app whether a download finished or where it went: look for ' + (r.parts === 1 ? 'the file' : 'all ' + r.parts + ' files') + ' in your downloads before relying on ' + (r.parts === 1 ? 'it' : 'them') + (r.parts > 1 ? '. If only some arrived, use “Save again” beside the missing ones. Keep the whole set together.' : '.')));
    backupGo.hidden = true; backupCheck.hidden = false;
    backupClose.textContent = 'Close'; backupClose.disabled = false;
  }

  function saveBackupPartAgain(v, i, btn) {
    btn.disabled = true; btn.textContent = 'Saving…';
    runBackup({ library: v.lib, prefix: v.prefix, plan: v.result.plan, setId: v.result.setId, only: [i], cancelled: function () { return false; } }).then(function () {
      btn.textContent = 'Saved again'; setTimeout(function () { btn.disabled = false; btn.textContent = 'Save again'; }, 1500);
    }, function (err) { btn.disabled = false; btn.textContent = 'Save again'; alert('That file could not be made again (' + backupErrorText(err) + ').'); });
  }

  function renderBackupFailed(v) {
    backupBody.innerHTML = '';
    var p = el('p', 'compare-warning', v.error); p.id = 'backup-error'; p.setAttribute('role', 'alert');
    backupBody.appendChild(p);
    backupGo.hidden = false; backupGo.disabled = false; backupGo.textContent = 'Try again';
    backupCheck.hidden = false;
    backupClose.textContent = 'Close'; backupClose.disabled = false;
  }

  function closeBackupDialog() {
    var v = backupView;
    if (v && v.running) { v.cancelled = true; backupClose.disabled = true; var st = $('#backup-state'); if (st) st.textContent = 'Stopping…'; return; }
    backupModal.hidden = true; backupBody.innerHTML = ''; backupView = null;
    $('#backup-title').textContent = 'Backup all';
  }

  $('#btn-backup').addEventListener('click', function () { openBackupDialog(); });
  backupGo.addEventListener('click', function () { var v = backupView; if (v && !v.running) startBackup(v); });
  backupClose.addEventListener('click', closeBackupDialog);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !backupModal.hidden) closeBackupDialog(); });

  /* ---- checking backup files without opening them ---- */

  backupCheck.addEventListener('click', function () { $('#backup-check-file').click(); });
  $('#backup-check-file').addEventListener('change', function () {
    var files = Array.prototype.slice.call(this.files || []).sort(naturalByName);
    this.value = '';
    if (!files.length || !backupView || backupView.running) return;
    var v = backupView;
    v.running = true;
    backupBody.innerHTML = '';
    $('#backup-title').textContent = 'Check backup files';
    var bar = el('div', 'goal-bar'); bar.id = 'backup-bar'; var fill = el('div', 'goal-fill'); fill.id = 'backup-fill'; bar.appendChild(fill); backupBody.appendChild(bar);
    var st = el('p', 'auto-state'); st.id = 'backup-state'; st.setAttribute('role', 'status'); backupBody.appendChild(st);
    backupGo.hidden = true; backupCheck.hidden = true; backupClose.textContent = 'Cancel';
    var results = [], stop = false;
    v.cancelled = false;
    var chain = Promise.resolve();
    files.forEach(function (file, k) {
      chain = chain.then(function () {
        if (v.cancelled) throw RebelBackup.BackupError('Stopped.', 'cancelled');
        return RebelBackup.check(RebelBackup.sourceFromBlob(file), {
          cancelled: function () { return v.cancelled; },
          onProgress: function (p) { fill.style.width = Math.round(((k + (p.phase === 'scanning' ? 0.3 * p.done / p.total : 0.3 + 0.7 * p.done / p.total)) / files.length) * 100) + '%'; st.textContent = 'File ' + (k + 1) + ' of ' + files.length + ': ' + file.name + (p.phase === 'reading' ? ' · checking books…' : ' · scanning…'); }
        }).then(function (c) { results.push({ name: file.name, check: c }); }, function (err) { if (err.code === 'cancelled') throw err; results.push({ name: file.name, error: err }); });
      });
    });
    chain.then(function () { v.running = false; renderBackupChecked(v, results); }, function () {
      v.running = false; backupBody.innerHTML = ''; backupBody.appendChild(el('p', 'compare-note', 'Checking was cancelled.')); backupCheck.hidden = false; backupClose.textContent = 'Close';
    });
  });

  function renderBackupChecked(v, results) {
    backupBody.innerHTML = '';
    backupClose.textContent = 'Close'; backupClose.disabled = false; backupCheck.hidden = false;
    var good = true;
    var list = el('ul', 'auto-list'); list.id = 'backup-check-results';
    results.forEach(function (r) {
      var line;
      if (r.error) { good = false; line = r.name + ' — could not be read: ' + r.error.message; }
      else {
        var c = r.check;
        line = r.name + ' — ' + (c.set ? 'part ' + c.set.part + ' of ' + c.set.parts + ', ' : '') + plural(c.books, 'book') + ', ' + plural(c.chapters, 'chapter') + ', ' + sizeLabel(c.bytes) + '. ' +
          (c.hasIntegrity ? (c.problems.length ? 'CHECKSUM PROBLEM: ' + c.problems.slice(0, 3).join(' ') : 'Every book matches its checksum.') : 'Made by an earlier version: the structure is sound but there are no checksums.');
        if (c.problems.length) good = false;
      }
      list.appendChild(el('li', null, line));
    });
    var set = RebelBackup.assembleSet(results.filter(function (r) { return !r.error; }));
    var head = el('p', good && set.ok ? 'compare-note' : 'compare-warning', good && set.ok ? 'These files are readable' + (set.set ? ', and together they are a complete backup: ' + set.set.parts + ' parts, ' + plural(set.set.books, 'book') + '.' : '.') : 'Problems were found. See below.');
    head.id = 'backup-check-head';
    backupBody.appendChild(head);
    set.problems.forEach(function (p) { backupBody.appendChild(el('p', 'compare-warning', p)); });
    backupBody.appendChild(list);
    backupBody.appendChild(el('p', 'compare-sub', 'Nothing was opened into your library: each file was read one book at a time and discarded.'));
  }

  /* ---- reading backups: one file or a set, never as one string (D-024) ---- */

  var OPEN_BACKUP_WARN = 1.5 * 1073741824;     // backup files + this library, held together; beyond this, say so first

  function isBackupName(file) { return /\.json$/i.test(file.name) || file.type === 'application/json'; }

  function openReadProgress(title) {
    var st = { cancelled: false };
    $('#progress-title').textContent = title;
    $('#progress-fill').style.width = '0%';
    $('#progress-file').textContent = '';
    $('#progress-counts').textContent = '';
    var c = $('#progress-cancel');
    c.disabled = false;
    c.onclick = function () { st.cancelled = true; c.disabled = true; $('#progress-file').textContent = 'Stopping…'; };
    progressModal.hidden = false;
    return st;
  }
  function closeReadProgress() { progressModal.hidden = true; }

  /* Read and check each file, put a set together in part order, and resolve
       { parsed, names, problems, hasIntegrity, verified, set, shape }
     where `parsed` has the same shape the old whole-file JSON.parse gave (a library object, a bare array, or one book),
     so everything downstream is unchanged. Rejects with a BackupError; err.fileName names the file at fault. */
  function loadBackupFiles(files, ui) {
    var items = [], total = files.reduce(function (n, f) { return n + f.size; }, 0), doneBytes = 0;
    var chain = Promise.resolve();
    files.forEach(function (file, k) {
      chain = chain.then(function () {
        if (ui && ui.cancelled) throw RebelBackup.BackupError('Stopped.', 'cancelled');
        return RebelBackup.read(RebelBackup.sourceFromBlob(file), {
          cancelled: function () { return ui && ui.cancelled; },
          onProgress: function (p) {
            if (!ui) return;
            var frac = (doneBytes + file.size * (p.phase === 'scanning' ? 0.35 * p.done / p.total : 0.35 + 0.65 * p.done / p.total)) / Math.max(1, total);
            $('#progress-fill').style.width = Math.round(frac * 100) + '%';
            $('#progress-file').textContent = (files.length > 1 ? 'File ' + (k + 1) + ' of ' + files.length + ': ' : '') + file.name;
            $('#progress-counts').textContent = p.phase === 'scanning' ? 'Scanning the file…' : 'Checking book ' + p.done + ' of ' + p.total + '…';
          }
        }).then(function (r) {
          doneBytes += file.size;
          items.push({ name: file.name, data: r.data, check: r.check });
        }, function (err) { err.fileName = file.name; throw err; });
      });
    });
    return chain.then(function () {
      var set = RebelBackup.assembleSet(items.map(function (x) { return { name: x.name, check: x.check }; }));
      if (files.length > 1 && set.standalone) {
        throw RebelBackup.BackupError('These files are not parts of one backup. Choose a single backup file, or every file of one backup set together.', 'set');
      }
      if (!set.ok) throw RebelBackup.BackupError(set.problems.join(' '), 'set');
      var first = items[set.order[0]], books = [], problems = [], verified = 0, hasIntegrity = true;
      set.order.forEach(function (i) {
        var it = items[i];
        it.data.books.forEach(function (b) { books.push(b); });
        it.check.problems.forEach(function (p) { problems.push(p); });
        verified += it.check.verified;
        if (!it.check.hasIntegrity) hasIntegrity = false;
      });
      var shape = first.check.shape, parsed;
      if (shape === 'array') parsed = books;
      else if (shape === 'book') parsed = books[0];
      else { parsed = {}; Object.keys(first.data).forEach(function (k) { parsed[k] = first.data[k]; }); parsed.books = books; }
      return { parsed: parsed, names: files.map(function (f) { return f.name; }), problems: problems, hasIntegrity: hasIntegrity, verified: verified, set: set.set, shape: shape, books: books.length, items: items };
    });
  }

  function backupReadFailure(err, label) {
    var name = (err && err.fileName) || label;
    if (err && err.code === 'no-books') return '"' + name + '" is valid JSON but contains no books.\n\nMake sure you picked the file created by "Backup all".';
    if (err && err.code === 'set') return err.message;
    if (err && (err.code === 'book-too-large' || err.code === 'read')) return '"' + name + '" could not be opened: ' + err.message;
    return '"' + name + '" looks like a backup but is damaged, so it could not be read (' + (err && err.message) + ').\n\nIf the download was interrupted, make a fresh backup and try again.';
  }

  /* Open a backup file, or all the files of a set, in the import dialog. */
  function openBackupFiles(files) {
    var label = files.length > 1 ? 'Backup set of ' + files.length + ' files' : files[0].name;
    var empty = files.filter(function (f) { return f.size === 0; })[0];
    if (empty) { alert('"' + empty.name + '" is empty — there was nothing to import.'); return; }
    var bytes = files.reduce(function (n, f) { return n + f.size; }, 0), mine = estimateLibraryBytes(db.books);
    if (bytes + mine > OPEN_BACKUP_WARN &&
        !confirm('These backup files are ' + sizeLabel(bytes) + ' and the library on this device is about ' + sizeLabel(mine) + '. Opening them holds both in memory at once, about ' + sizeLabel(bytes + mine) + '.\n\nSome browsers, and every iPad, run out of memory well before that, and the page may stop responding. Nothing is written until you confirm on the next screen, and your library on this device is not changed by reading.\n\nContinue?')) return;
    var ui = openReadProgress('Reading ' + label);
    loadBackupFiles(files, ui).then(function (res) {
      closeReadProgress();
      var books = booksFromJSON(res.parsed);
      if (!books) { alert('"' + label + '" is valid JSON but contains no books.\n\nMake sure you picked the file created by "Backup all".'); return; }
      if (!books.length) {
        alert('Could not find any writing in "' + label + '".\n\n' +
          'To move books between devices, open the library on the device you wrote them on, ' +
          'tap "Backup all", and import the .json file it downloads. ' +
          'Markdown, text and HTML files can also be imported as a new book.');
        return;
      }
      openImportDialog(label, books, books.length && res.parsed ? res.parsed : null, { integrity: res });
    }, function (err) {
      closeReadProgress();
      if (err && err.code === 'cancelled') return;
      alert(backupReadFailure(err, label));
    });
  }

  librarySearch.addEventListener('input', renderLibrary);
  librarySearch.addEventListener('search', renderLibrary); // native clear button

  $('#btn-import').addEventListener('click', function () { $('#import-file').click(); });

  /* Rebuild a book from whatever an imported file happens to contain: fields
     may be missing, renamed, or of the wrong type. */
  function sanitizeBook(raw, index, keepIds) {
    // keepIds is for restore and merge, where ids are what let two libraries
    // recognise the same book. Plain import still always mints fresh ones.
    function idOf(x) { return keepIds && typeof x.id === 'string' && x.id ? x.id : uid(); }
    if (!raw || typeof raw !== 'object') return null;

    var chapters = (Array.isArray(raw.chapters) ? raw.chapters : []).map(function (ch) {
      if (typeof ch === 'string') return { id: uid(), title: '', content: ch };
      if (!ch || typeof ch !== 'object') return null;
      return {
        id: idOf(ch),
        title: typeof ch.title === 'string' ? ch.title : '',
        content: typeof ch.content === 'string' ? ch.content : ''
      };
    }).filter(Boolean);
    if (!chapters.length) chapters.push(newChapter('Chapter 1'));

    var book = {
      id: idOf(raw), // fresh unless keepIds, so a plain import can never overwrite a current book
      title: (typeof raw.title === 'string' && raw.title.trim()) ? raw.title : 'Untitled book',
      author: typeof raw.author === 'string' ? raw.author : '',
      spine: typeof raw.spine === 'string' ? raw.spine : SPINE_COLORS[((keepIds ? 0 : db.books.length) + index) % SPINE_COLORS.length],
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Date.now(),
      goalWords: Number(raw.goalWords) > 0 ? Number(raw.goalWords) : 500,
      notePlacement: raw.notePlacement === 'end' ? 'end' : 'foot',
      cover: typeof raw.cover === 'string' ? raw.cover : undefined,
      dailyProgress: (raw.dailyProgress && typeof raw.dailyProgress === 'object') ? raw.dailyProgress : {},
      lastTotalWords: 0,
      chapters: chapters
    };
    book.lastTotalWords = bookTotalWords(book);
    // Where the book came from (file name, size, fingerprints), kept so a later import of the same file is recognised.
    // Omitted when there is none, so books that were never imported from a file are byte-for-byte unchanged.
    var sources = RebelBatch.cleanSources(raw.sources);
    if (sources.length) book.sources = sources;
    return book;
  }

  /* Accept a full backup, a bare array of books, or a single book object. */
  function rawListFromJSON(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.books)) return data.books;
    if (data && Array.isArray(data.chapters)) return [data];
    return null;
  }

  function booksFromJSON(data) {
    var list = rawListFromJSON(data);
    if (!list) return null;
    return list.map(function (b, i) { return sanitizeBook(b, i); }).filter(Boolean);
  }

  /* Turn a Markdown / plain-text document into a book, splitting chapters on
     headings: "# Title" plus "## Chapter" means the H1 names the book. */
  function bookFromText(text, fallbackTitle) {
    var lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
    var heads = [];
    lines.forEach(function (line, i) {
      var m = /^(#{1,2})\s+(.*\S)\s*$/.exec(line);
      if (m) heads.push({ line: i, level: m[1].length, title: m[2] });
    });

    var bookTitle = fallbackTitle;
    var splitLevel = 0;
    if (heads.length) {
      var hasH2 = heads.some(function (h) { return h.level === 2; });
      if (heads[0].level === 1 && hasH2) {
        bookTitle = heads[0].title;
        splitLevel = 2;
      } else {
        splitLevel = heads[0].level;
      }
    }
    var bounds = heads.filter(function (h) { return h.level === splitLevel; });

    function chapterFrom(title, from, to) {
      var body = lines.slice(from, to).join('\n').trim();
      if (!body) return null;
      var ch = newChapter(title);
      ch.content = markdownToHtml(body);
      return ch;
    }

    var chapters = [];
    if (!bounds.length) {
      chapters.push(chapterFrom(fallbackTitle, 0, lines.length) || newChapter(fallbackTitle));
    } else {
      var preambleFrom = (bookTitle !== fallbackTitle) ? heads[0].line + 1 : 0;
      var opening = chapterFrom('Opening', preambleFrom, bounds[0].line);
      if (opening) chapters.push(opening);
      bounds.forEach(function (h, i) {
        var end = (i + 1 < bounds.length) ? bounds[i + 1].line : lines.length;
        chapters.push(chapterFrom(h.title, h.line + 1, end) || newChapter(h.title));
      });
    }

    return sanitizeBook({ title: bookTitle, chapters: chapters }, 0);
  }

  /* ---- Bulk import: several Markdown / text / HTML files at once ----
     Each becomes its own new book, split into chapters exactly as a single file
     is. It reuses the import dialog, so the preview, the recovery file, the
     atomic write and the "pick which books" choice all apply. Backups are not
     handled here: merging or restoring needs a decision per file. */

  function stripBOM(text) { return text.charCodeAt(0) === 65279 ? text.slice(1) : text; }

  function naturalByName(a, b) {   // chapter2 before chapter10
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  }

  /* ---- Import sessions: many files, converted in batches, saved batch by batch ----
     A selection becomes a session: one entry per file, each with exactly one status from the fixed list
     in js/batch.js, so every file can be accounted for at the end. Files are converted one at a time, and
     only until the batch's memory budget is reached (the 96 MiB safeguard of D-020, which shrinks as the
     library grows). The person then reviews the batch, edits titles, skips files, and saves it with the
     usual recovery file and atomic write; the next batch then starts by itself from the same selection, so
     the file picker is opened once. Nothing is written until a batch is saved, and cancelling changes
     nothing. The original files are only ever read. See D-022. */

  var S = RebelBatch.STATUS;
  var importSession = null;

  function readBytes(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(new Uint8Array(reader.result)); };
      reader.onerror = function () { var err = new Error('could not be read. Try copying it into the Files app first, or choose it again.'); err.readError = true; reject(err); };
      reader.readAsArrayBuffer(file);
    });
  }

  /* A converted document becomes a book through the same whitelist as every other import, and its HTML
     goes through the same cleaner as everything rendered (D-016), on top of the converter building only a
     fixed tag set. */
  function bookFromDocx(res) {
    var chapters = res.chapters.map(function (c) {
      return { title: String(c.title || '').slice(0, 200), content: cleanHTML(c.content) };
    });
    return sanitizeBook({ title: String(res.title || '').slice(0, 200), chapters: chapters }, 0);
  }

  function sentence(s) { s = String(s || ''); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function sizeLabel(n) {
    if (n < 1048576) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
  }

  var progressModal = $('#progress-modal');
  var progress = null;

  function openProgress(s) {
    progress = { cancel: $('#progress-cancel') };
    progress.cancel.disabled = false;
    progress.cancel.onclick = function () {
      s.cancelled = true;
      progress.cancel.disabled = true;
      $('#progress-file').textContent = 'Stopping after this file…';
    };
    $('#progress-title').textContent = 'Reading files · batch ' + s.batch;
    progressModal.hidden = false;
  }

  function showProgress(s, e) {
    var c = RebelBatch.reconcile(s.entries).counts;
    var total = s.entries.filter(function (x) { return x.kind === 'word' || x.kind === 'text'; }).length;
    var done = total - c.pending - c.converting;
    $('#progress-fill').style.width = Math.round(done / total * 100) + '%';
    $('#progress-file').textContent = 'File ' + Math.min(done + 1, total) + ' of ' + total + ': ' + e.name;
    var bad = c.failed + c.unsupported;
    $('#progress-counts').textContent = (c.converted + c.ready + c.imported) + ' converted · ' + c.duplicate + ' duplicate · ' + bad + ' could not be imported' +
      (c.image ? ' · ' + plural(c.image, 'image') + ' set aside' : '');
    $('#progress-bar').setAttribute('aria-valuenow', String(done));
    $('#progress-bar').setAttribute('aria-valuemax', String(total));
  }

  function closeProgress() { progressModal.hidden = true; progress = null; }

  function newEntry(file) {
    var c = RebelBatch.classify(file.name, file.type);
    return {
      file: file, name: file.name, size: file.size, modified: file.lastModified || 0, kind: c.kind,
      status: c.status, detail: sentence(c.detail), title: '', proposedTitle: '', chapters: 0, words: 0, chars: 0,
      fileSha: '', contentSha: '', duplicateOf: '', notes: [], carried: null, batch: 0, bookId: '', importedAt: 0, book: null, forced: false, decided: false, readFailed: false, converter: '', rolledBack: false
    };
  }

  function entriesWith(s, status) { return s.entries.filter(function (e) { return e.status === status; }); }

  var DEFAULT_OPTIONS = { naming: 'document', unique: true, dup: 'skip' };

  function startSession(files) {
    var s = importSession = {
      id: uid(), startedAt: Date.now(), batch: 0, saved: 0, cancelled: false, held: 0, budget: 0, cursor: 0, auto: false, state: 'running',
      options: { naming: DEFAULT_OPTIONS.naming, unique: DEFAULT_OPTIONS.unique, dup: DEFAULT_OPTIONS.dup }, journalBatches: [], batchOpen: false, readFails: 0,
      entries: files.slice().sort(naturalByName).map(newEntry)
    };
    // Two or more documents to read: ask once how to go about it. Fewer go straight to the file list.
    if (waitingEntries(s).length >= 2) { openSetupDialog(s); return; }
    if (!entriesWith(s, S.PENDING).length) { openSessionDialog(s); return; }
    runBatch(s);
  }

  /* Files still to be read. A resumed session can list files that were not chosen again; they wait, unread. */
  function waitingEntries(s) { return s.entries.filter(function (e) { return e.status === S.PENDING && e.file; }); }

  function beginBatch(s) {
    s.batch++;
    s.held = 0;
    s.cursor = 0;
    // Everything in the library is held in memory and a save copies it, so the room for a batch is what the
    // library leaves of the ceiling, recomputed now that earlier batches have been added to it.
    s.libraryBytes = estimateLibraryBytes(db.books);
    s.budget = RebelBatch.budget(s.libraryBytes);
    s.ctx = { index: RebelBatch.indexLibrary(db.books), file: Object.create(null), content: Object.create(null), converted: 0 };
  }

  function nextPending(s) {
    while (s.cursor < s.entries.length && !(s.entries[s.cursor].status === S.PENDING && s.entries[s.cursor].file)) s.cursor++;
    return s.cursor < s.entries.length ? s.entries[s.cursor] : null;
  }

  // Always convert at least one file, so a batch can never be empty while files wait.
  function batchDone(s) { return !nextPending(s) || (s.ctx.converted > 0 && s.held >= s.budget); }

  function convertNext(s) {
    var e = nextPending(s);
    s.cursor++;
    return convertEntry(s, e, s.ctx).then(function () { s.ctx.converted++; return e; });
  }

  function runBatch(s) {
    beginBatch(s);
    openProgress(s);

    function next() {
      if (s.cancelled) { endCancelled(s); return; }
      if (batchDone(s)) { closeProgress(); openSessionDialog(s); return; }
      var e = nextPending(s);
      showProgress(s, e);
      // Yield between files so the page can repaint and Cancel can be pressed.
      setTimeout(function () { convertNext(s).then(next); }, 0);
    }
    next();
  }

  function fail(e, why) { e.status = S.FAILED; e.detail = sentence(why); e.book = null; e.title = ''; }

  /* Always resolves: a failure is recorded against the file and the batch carries on. */
  function convertEntry(s, e, ctx) {
    e.status = S.CONVERTING;
    e.batch = s.batch;
    if (e.size > RebelBatch.LIMITS.maxFile) { fail(e, 'larger than ' + Math.round(RebelBatch.LIMITS.maxFile / 1048576) + ' MB, which is more than this app reads at once.'); return Promise.resolve(); }
    var base = RebelBatch.stem(e.name), converter = e.kind === 'word' ? 'docx-1' : 'text-1';

    return readBytes(e.file).then(function (bytes) {
      return RebelBatch.sha256Hex(bytes).then(function (sha) {
        e.fileSha = sha;
        if (e.kind === 'word') {
          return RebelDocx.convert(bytes, base).then(function (res) {
            if (res.empty) throw new Error('no readable text, pictures or tables in it.');
            e.notes = RebelDocx.describeWarnings(res.stats);
            e.carried = { images: res.stats.images, tables: res.stats.tables, notes: res.stats.notes, links: res.stats.links };
            return bookFromDocx(res);
          });
        }
        var raw = stripBOM(new TextDecoder('utf-8').decode(bytes));
        if (!raw.trim()) throw new Error('empty.');
        var text = /<\s*(html|body|section|p|h[1-6]|div)\b/i.test(raw) ? htmlToMarkdown(raw) : raw;
        return bookFromText(text, base);
      });
    }).then(function (book) {
      if (!book) throw new Error('no writing found.');
      e.book = book;
      e.status = S.CONVERTED;
      e.proposedTitle = book.title;
      e.title = s.options.naming === 'filename' ? base : book.title;
      e.chapters = book.chapters.length;
      e.words = bookTotalWords(book);
      e.chars = book.chapters.reduce(function (n, c) { return n + c.content.length; }, 0);
      s.held += e.chars;
      e.converter = converter;
      return RebelBatch.sha256Hex(RebelBatch.utf8(RebelBatch.contentKey(book.chapters)));
    }).then(function (contentSha) {
      e.contentSha = contentSha;
      // Against what the library already holds (earlier sessions, earlier batches), then against this batch.
      var why = RebelBatch.duplicateOf(ctx.index, e.fileSha, e.contentSha, e.book.chapters);
      if (!why && ctx.file[e.fileSha] !== undefined) why = 'The same file appears earlier in this selection, as "' + ctx.file[e.fileSha] + '".';
      if (!why && ctx.content[e.contentSha] !== undefined) why = 'The same content appears earlier in this selection, as "' + ctx.content[e.contentSha] + '".';
      if (why) { e.status = S.DUPLICATE; e.duplicateOf = why; e.detail = why + ' Not imported unless you tick it.'; return; }
      ctx.file[e.fileSha] = e.name;
      ctx.content[e.contentSha] = e.name;
      e.status = S.READY;
      e.detail = e.notes.length ? 'Notes: ' + e.notes.join('; ') + '.' : '';
    }).catch(function (err) {
      e.readFailed = !!(err && err.readError);
      fail(e, (err && (err.userMessage || err.message)) || 'could not be read.');
    });
  }

  /* Stopping during conversion: whatever this batch converted is discarded (it was never saved), and the
     files go back to waiting, so the accounting stays true. */
  function revertUnsaved(s) {
    s.entries.forEach(function (e) {
      if (e.batch !== s.batch) return;   // earlier batches were decided (saved, skipped or found duplicate) and stay so
      if (e.status === S.CONVERTING || e.status === S.CONVERTED || e.status === S.READY) {
        if (e.forced) { e.status = S.DUPLICATE; e.forced = false; e.detail = e.duplicateOf + ' Not imported.'; e.book = null; return; }
        e.status = S.PENDING; e.detail = 'Not saved: you stopped before this batch was saved. Choose the file again to import it.';
        e.book = null; e.title = ''; e.chapters = 0; e.words = 0; e.fileSha = ''; e.contentSha = ''; e.proposedTitle = '';
      }
    });
    s.entries.forEach(function (e) {
      if (e.status === S.PENDING && !e.detail) e.detail = 'Not processed: you stopped before this file was reached. Choose it again to import it.';
    });
  }

  /* A recovery file still being made must not finish and download after the screen that asked for it is gone. */
  function stopRecoveryBuild(r) { if (r && r.state === 'building' && r.cancel) r.cancel(); }

  function endSession(s) {
    stopRecoveryBuild(s.gate);
    s.entries.forEach(function (e) { e.file = null; e.book = null; });   // release the file handles and any text
    if (importSession === s) importSession = null;
  }

  function endCancelled(s) {
    closeProgress();
    revertUnsaved(s);
    if (s.saved > 0) { showReconciliation(s); return; }
    endSession(s);
    alert('Import cancelled. Nothing was changed.');
  }

  function continueSession(s) {
    if (waitingEntries(s).length) runBatch(s); else showReconciliation(s);
  }

  /* ---- the inventory: every file, searchable, with editable titles ---- */

  function statusBadge(status) {
    var b = el('span', 'st st-' + status, RebelBatch.LABEL[status] || status);
    return b;
  }

  function setRowStatus(e, status) { e.status = status; }

  function canEditTitle(e) { return !!e.book && (e.status === S.READY || e.status === S.DUPLICATE || e.status === S.SKIPPED || e.status === S.CONVERTED); }

  function buildInventory(p, readonly) {
    var s = p.session, box = el('div', 'inv');
    var bar = el('div', 'inv-bar');
    var search = document.createElement('input');
    search.type = 'search'; search.className = 'inv-search'; search.placeholder = 'Search file names, titles, reasons'; search.setAttribute('aria-label', 'Search the file list');
    var filter = document.createElement('select');
    filter.className = 'inv-filter'; filter.setAttribute('aria-label', 'Show files with this status');
    bar.appendChild(search); bar.appendChild(filter);
    box.appendChild(bar);

    var actions = el('div', 'inv-bar');
    function button(label, onClick, title) {
      var b = el('button', 'btn btn-small', label);
      b.type = 'button'; if (title) b.title = title;
      b.addEventListener('click', onClick);
      actions.appendChild(b);
      return b;
    }
    if (!readonly) {
      button('Tick all ready', function () {
        s.entries.forEach(function (e) { if (e.status === S.SKIPPED) { e.status = S.READY; e.detail = e.notes.length ? 'Notes: ' + e.notes.join('; ') + '.' : ''; } });
        refreshImport();
      });
      button('Untick all', function () {
        s.entries.forEach(function (e) { if (e.status === S.READY) untick(e); });
        refreshImport();
      });
      button('Use file names as titles', function () {
        s.entries.forEach(function (e) { if (e.book) e.title = RebelBatch.stem(e.name); });
        refreshImport();
      }, 'Reset every title in this list to its file name');
    }
    button('Download list (CSV)', function () { downloadManifest('csv', s); },
      'Every file, its status and fingerprints. No manuscript text.');
    button('Download list (JSON)', function () { downloadManifest('json', s); },
      'Every file, its status and fingerprints. No manuscript text.');
    box.appendChild(actions);

    p.count = el('p', 'compare-sub inv-count');
    box.appendChild(p.count);

    var wrap = el('div', 'inv-scroll');
    var table = document.createElement('table');
    table.className = 'inv-table';
    var head = document.createElement('thead'), hr = document.createElement('tr');
    (readonly ? [] : ['Save']).concat(['Original file', 'Book title', 'Status', 'Details', 'Size']).forEach(function (h) {
      var th = el('th', null, h); th.scope = 'col'; hr.appendChild(th);
    });
    head.appendChild(hr); table.appendChild(head);
    var body = document.createElement('tbody');
    p.rows = s.entries.map(function (e) {
      var tr = document.createElement('tr'), r = { e: e, tr: tr };
      if (!readonly) {
        var c0 = document.createElement('td'), cb = document.createElement('input');
        cb.type = 'checkbox'; cb.setAttribute('aria-label', 'Save ' + e.name);
        cb.addEventListener('change', function () {
          if (cb.checked) tick(e); else untick(e);
          refreshImport();
        });
        c0.appendChild(cb);
        r.cb = cb; tr.appendChild(c0);
      }
      tr.appendChild(el('td', 'inv-file', e.name));
      var c2 = document.createElement('td'); c2.className = 'inv-title';
      if (readonly) { r.title = el('span'); c2.appendChild(r.title); }
      else {
        var input = document.createElement('input');
        input.type = 'text'; input.className = 'inv-input'; input.setAttribute('aria-label', 'Book title for ' + e.name); input.maxLength = 200;
        input.addEventListener('input', function () { e.title = input.value; });
        input.addEventListener('change', function () { refreshImport(); });
        var reset = el('button', 'inv-reset', '↺');
        reset.type = 'button'; reset.title = 'Use the file name as the title'; reset.setAttribute('aria-label', 'Use the file name as the title for ' + e.name);
        reset.addEventListener('click', function () { e.title = RebelBatch.stem(e.name); input.value = e.title; refreshImport(); });
        c2.appendChild(input); c2.appendChild(reset);
        r.input = input; r.reset = reset;
      }
      tr.appendChild(c2);
      r.status = document.createElement('td'); tr.appendChild(r.status);
      r.detail = el('td', 'inv-detail'); tr.appendChild(r.detail);
      tr.appendChild(el('td', 'inv-size', sizeLabel(e.size)));
      body.appendChild(tr);
      return r;
    });
    table.appendChild(body); wrap.appendChild(table); box.appendChild(wrap);

    p.syncInventory = function () {
      var counts = RebelBatch.reconcile(s.entries).counts, keep = filter.value;
      filter.innerHTML = '';
      var all = document.createElement('option'); all.value = ''; all.textContent = 'All statuses (' + s.entries.length + ')'; filter.appendChild(all);
      RebelBatch.ORDER.forEach(function (st) {
        if (!counts[st]) return;
        var o = document.createElement('option'); o.value = st; o.textContent = RebelBatch.LABEL[st] + ' (' + counts[st] + ')'; filter.appendChild(o);
      });
      filter.value = counts[keep] ? keep : '';
      p.rows.forEach(function (r) {
        var e = r.e;
        r.status.innerHTML = ''; r.status.appendChild(statusBadge(e.status));
        if (e.rolledBack) r.status.appendChild(el('span', 'st st-skipped', 'rolled back'));
        r.detail.textContent = e.detail || '';
        if (r.cb) {
          var live = e.status === S.READY || e.status === S.SKIPPED || e.status === S.DUPLICATE;
          r.cb.checked = e.status === S.READY; r.cb.disabled = !live; r.cb.hidden = !live;
        }
        var editable = canEditTitle(e);
        if (readonly) r.title.textContent = e.status === S.IMPORTED || e.book ? e.title : '';
        else {
          r.input.disabled = !editable; r.reset.hidden = !editable;
          if (document.activeElement !== r.input) r.input.value = editable ? e.title : '';
          r.input.placeholder = editable ? '' : '—';
        }
      });
      applyFilter();
    };
    function applyFilter() {
      var q = search.value.trim().toLowerCase(), st = filter.value, shown = 0;
      p.rows.forEach(function (r) {
        var e = r.e, hay = (e.name + ' ' + e.title + ' ' + (RebelBatch.LABEL[e.status] || '') + ' ' + (e.detail || '')).toLowerCase();
        var hide = (st && e.status !== st) || (q && hay.indexOf(q) < 0);
        r.tr.hidden = hide;
        if (!hide) shown++;
      });
      p.count.textContent = shown === s.entries.length ? plural(s.entries.length, 'file') + ' listed.' : 'Showing ' + shown + ' of ' + s.entries.length + ' files.';
    }
    search.addEventListener('input', applyFilter);
    filter.addEventListener('change', applyFilter);
    return box;
  }

  function tick(e) {
    if (e.status === S.SKIPPED) { e.status = S.READY; e.detail = e.notes.length ? 'Notes: ' + e.notes.join('; ') + '.' : ''; }
    else if (e.status === S.DUPLICATE) { e.status = S.READY; e.forced = true; e.detail = e.duplicateOf + ' You chose to import it anyway, as a new book.'; }
  }

  function untick(e) {
    if (e.status !== S.READY) return;
    if (e.forced) { e.status = S.DUPLICATE; e.forced = false; e.detail = e.duplicateOf + ' Not imported unless you tick it.'; }
    else { e.status = S.SKIPPED; e.detail = 'Skipped by you. Not saved.'; }
  }

  function renderSummary(box, s) {
    var rec = RebelBatch.reconcile(s.entries);
    box.innerHTML = '';
    RebelBatch.ORDER.forEach(function (st) {
      if (!rec.counts[st]) return;
      var chip = el('span', 'batch-chip');
      chip.appendChild(statusBadge(st));
      chip.appendChild(el('strong', null, ' ' + rec.counts[st]));
      box.appendChild(chip);
    });
  }

  function resetImportChrome() {
    importApply.hidden = false;
    importCancel.textContent = 'Cancel';
  }

  function readyEntries(s) { return entriesWith(s, S.READY); }

  function titledBook(e) {
    var b = e.book;
    b.title = String(e.title || '').trim().slice(0, 200) || RebelBatch.stem(e.name);
    return b;
  }

  function openSessionDialog(s) {
    resetImportChrome();
    var p = pendingImport = { session: s, mode: 'copies', recovery: { state: 'none' }, stamp: libraryStamp(), rows: [] };
    importBody.innerHTML = '';
    setImportStatus('');
    importBusy = false;
    importCancel.disabled = false;
    $('#import-title').textContent = s.batch ? 'Import ' + plural(s.entries.length, 'file') + ' · batch ' + s.batch : 'Import ' + plural(s.entries.length, 'file');

    importBody.appendChild(el('p', 'compare-note',
      'Nothing is saved until you press the button at the bottom. Documents shown as “Ready” have been converted and are held in memory only; they are in your library once they show “Saved to library”. Your original files are never changed.'));
    p.summary = el('div', 'batch-summary');
    importBody.appendChild(p.summary);
    p.memo = el('p', 'compare-sub');
    importBody.appendChild(p.memo);
    p.carried = el('p', 'compare-sub');
    importBody.appendChild(p.carried);
    importBody.appendChild(buildInventory(p, false));

    var prev = el('div', 'import-section');
    prev.appendChild(el('h3', 'compare-group-title', 'What will happen'));
    p.preview = el('div');
    prev.appendChild(p.preview);
    importBody.appendChild(prev);
    p.sizeBox = el('div');
    importBody.appendChild(p.sizeBox);
    p.recoveryBox = el('div', 'import-section');
    importBody.appendChild(p.recoveryBox);

    refreshImport();
    importModal.hidden = false;
    importBody.scrollTop = 0;   // a new screen starts at its top, not where the last one was scrolled
  }

  function refreshSession(p) {
    var s = p.session, ready = readyEntries(s), waiting = entriesWith(s, S.PENDING).length;
    renderSummary(p.summary, s);
    p.syncInventory();
    p.memo.textContent = s.batch
      ? 'This batch holds about ' + sizeLabel(s.held) + ' of converted text and pictures. A batch may hold up to ' + sizeLabel(s.budget) + '; that limit shrinks as your library grows (the library is about ' + sizeLabel(s.libraryBytes) + ' now), to keep memory safe.'
      : '';

    // What the Word converter carried over, and what it left behind, so a batch can be judged before it is saved.
    var tot = { images: 0, tables: 0, notes: 0, links: 0 }, words = 0;
    s.entries.forEach(function (e) {
      if (e.batch !== s.batch || !e.carried || !e.book) return;
      words++;
      Object.keys(tot).forEach(function (k) { tot[k] += e.carried[k] || 0; });
    });
    p.carried.textContent = words ? 'Carried over from the Word files in this batch: ' + plural(tot.images, 'picture') + ', ' + plural(tot.tables, 'table') + ', ' +
      plural(tot.notes, 'footnote or endnote', 'footnotes and endnotes') + ', ' + plural(tot.links, 'link') + '.' : '';

    p.preview.innerHTML = '';
    if (!ready.length) {
      p.preview.appendChild(el('p', null, waiting ? 'No books are ticked in this batch.' : 'Nothing in this selection can be imported.'));
    } else {
      p.preview.appendChild(el('p', null, plural(ready.length, 'book') + ' will be added to this library as new books:'));
      var ul = el('ul', 'import-titles');
      ready.slice(0, 12).forEach(function (e) { ul.appendChild(el('li', null, (String(e.title || '').trim() || RebelBatch.stem(e.name)) + '  ←  ' + e.name)); });
      p.preview.appendChild(ul);
      if (ready.length > 12) p.preview.appendChild(el('div', 'compare-sub', '…and ' + (ready.length - 12) + ' more'));
    }
    if (waiting) {
      p.preview.appendChild(el('p', 'compare-sub', plural(waiting, 'file') + ' still waiting. After you save this batch they are converted automatically, in the same order, without choosing them again.'));
    }
    p.preview.appendChild(el('p', 'compare-sub', 'Nothing already in your library is changed, renamed, merged or removed. A duplicate is only added if you tick it, and then as a separate new book.'));

    var estimate = s.libraryBytes + ready.reduce(function (n, e) { return n + e.chars; }, 0);
    renderSizeBox(p, estimate);
    p.recoveryBox.hidden = !ready.length;
    if (ready.length) renderRecovery();
    importApply.disabled = !canApplyImport();
    importApply.className = 'btn btn-primary';
    importApply.textContent = !ready.length ? (waiting ? 'Skip this batch and continue' : 'Finish')
      : (waiting ? 'Save ' + plural(ready.length, 'book') + ' and continue' : 'Save ' + plural(ready.length, 'book'));
  }

  function applySession(p) {
    var s = p.session, ready = readyEntries(s);
    if (ready.length && needsRecovery() && libraryStamp() !== p.recovery.stamp) {
      p.recovery = { state: 'none' };
      setImportStatus('Your library changed after the recovery file was made, so that file no longer matches. Download a fresh one.', true);
      refreshImport();
      return;
    }
    function advance() {
      s.entries.forEach(function (e) { if (e.status !== S.READY && e.status !== S.PENDING) e.book = null; });   // skipped and duplicate text is released
      closeImportDialog();
      renderLibrary();
      continueSession(s);
    }
    if (!ready.length) { advance(); return; }

    var now = Date.now();
    var books = ready.map(function (e) {
      var b = titledBook(e);
      b.sources = [{ name: e.name, size: e.size, modified: e.modified, sha256: e.fileSha, contentSha256: e.contentSha, converter: e.converter, importedAt: now, session: s.id }];
      return b;
    });
    flushSave();
    importBusy = true;
    importApply.disabled = true;
    importCancel.disabled = true;
    setImportStatus('Saving…');

    // "Saved" is only said after the IndexedDB transaction's oncomplete (commitBooks resolves then).
    commitBooks(function (current) {
      books.forEach(function (b, n) { b.spine = SPINE_COLORS[(current.length + n) % SPINE_COLORS.length]; });
      return current.concat(books);
    }).then(function () {
      importBusy = false;
      ready.forEach(function (e, i) {
        e.status = S.IMPORTED; e.bookId = books[i].id; e.importedAt = now; e.batch = s.batch;
        e.detail = 'Saved to library.'; e.book = null;
      });
      s.saved += ready.length;
      advance();
    }, function (err) {
      importBusy = false;
      importCancel.disabled = false;
      var rec = p.recovery.state === 'confirmed' ? ' The recovery file you saved, ' + p.recovery.filename +
        ', is a complete copy of the library from before this attempt.' : '';
      setImportStatus('This batch could not be saved (' + describeWriteError(err) + '). ' +
        'Nothing was changed: your library is exactly as it was, and the files are still listed as ready.' + rec, true);
      importApply.disabled = !canApplyImport();
    });
  }

  var STATUS_NOTE = {
    imported: 'Written to this device and confirmed by the browser.',
    ready: 'Converted but not saved. These are not in your library.',
    converted: 'Converted, not yet checked or saved.',
    pending: 'Not processed: they are waiting, or you stopped before they were reached.',
    duplicate: 'The same file or text is already in your library (or earlier in this selection). Not imported.',
    unsupported: 'A format this importer does not read. See the reason in the list.',
    failed: 'Read but could not be converted. See the reason in the list.',
    skipped: 'You unticked them. Not saved.',
    image: 'Pictures. Nothing was imported, assigned or stored.',
    converting: 'In progress.'
  };

  function showReconciliation(s) {
    resetImportChrome();
    var p = pendingImport = { session: s, reconciliation: true, rows: [], recovery: { state: 'none' } };
    importBody.innerHTML = '';
    setImportStatus('');
    importBusy = false;
    importCancel.disabled = false;
    importCancel.textContent = 'Close';
    importApply.hidden = true;
    p.rollbackable = !!(s.auto && s.journalBatches && s.journalBatches.some(function (b) { return b.items.length; }) && s.saved > 0);
    $('#import-title').textContent = 'Import finished · every file accounted for';

    var rec = RebelBatch.reconcile(s.entries);
    importBody.appendChild(el('p', rec.accounted ? 'compare-note' : 'compare-warning',
      rec.accounted
        ? plural(rec.total, 'file') + ' selected, ' + rec.total + ' accounted for below.'
        : 'The counts below do not add up to the ' + rec.total + ' files selected. Download the list and keep it; this should not happen.'));
    var table = document.createElement('table');
    table.className = 'inv-table recon';
    var head = document.createElement('thead'), hr = document.createElement('tr');
    ['Status', 'Files', 'What it means'].forEach(function (h) { var th = el('th', null, h); th.scope = 'col'; hr.appendChild(th); });
    head.appendChild(hr); table.appendChild(head);
    var body = document.createElement('tbody');
    RebelBatch.ORDER.forEach(function (st) {
      if (!rec.counts[st]) return;
      var tr = document.createElement('tr'), c0 = document.createElement('td');
      c0.appendChild(statusBadge(st)); tr.appendChild(c0);
      tr.appendChild(el('td', 'inv-size', String(rec.counts[st])));
      tr.appendChild(el('td', 'inv-detail', STATUS_NOTE[st] || ''));
      body.appendChild(tr);
    });
    var tr = document.createElement('tr');
    tr.appendChild(el('th', null, 'Total')); tr.appendChild(el('th', 'inv-size', String(rec.total))); tr.appendChild(el('td', null, ''));
    body.appendChild(tr);
    table.appendChild(body);
    importBody.appendChild(table);
    importBody.appendChild(el('p', 'compare-sub', plural(s.saved, 'book') + ' saved to your library in ' + plural(s.batch, 'batch', 'batches') + '. Each book remembers its source file name, size and fingerprints, so choosing the same files again later reports them as duplicates instead of importing them twice.'));
    if (s.auto) {
      var o = s.options, committed = s.journalBatches.filter(function (b) { return b.committedAt; });
      importBody.appendChild(el('p', 'compare-sub', 'Automatic import. Titles: ' + (o.naming === 'filename' ? 'always the file name' : 'the document’s own title') + (o.unique ? ', made unique' : '') +
        '. Duplicates: ' + (o.dup === 'import' ? 'added as separate new books' : o.dup === 'ask' ? 'decided by you' : 'skipped') + '. ' +
        (s.recovery ? 'Recovery file: ' + s.recovery.filename + '. ' : 'The library was empty, so there was no recovery file. ') +
        (s.state === 'cancelled' ? 'Stopped before every file was done: what was saved stays saved. ' : '') +
        'Checkpoints: ' + (committed.length ? committed.map(function (b) { return 'batch ' + b.n + ' (' + plural(b.items.length, 'book') + ')'; }).join(', ') : 'none') + '.' +
        (s.note ? ' ' + s.note : '')));
      if (p.rollbackable) importBody.appendChild(el('p', 'compare-sub', '“Roll back this import…” removes only the books this import added, and only those you have not edited since.'));
    }
    if (p.rollbackable) {
      importApply.hidden = false;
      importApply.className = 'btn btn-danger-solid';
      importApply.textContent = 'Roll back this import…';
      importApply.disabled = false;
    }
    importBody.appendChild(buildInventory(p, true));
    p.syncInventory();
    importModal.hidden = false;
    importBody.scrollTop = 0;   // a new screen starts at its top, not where the last one was scrolled
  }

  /* ================= Automatic import (D-023) =================
     Choose the files once, state the preferences once, confirm one recovery file, and the session converts and saves
     batch after batch by itself. Every protection of the manual mode stays: each batch is one atomic write that only
     ever appends, the memory budget is recomputed before each batch, and the library must still be exactly as this
     session left it or the session pauses and asks for a fresh recovery file. A journal in its own database records an
     intent before each write and a commit mark after it, so an interruption can always be settled by looking at the
     library, a resume cannot import anything twice, and a rollback removes only this session's untouched books. */

  var autoModal = $('#auto-modal');
  var HEARTBEAT_MS = 5000, HEARTBEAT_STALE_MS = 15000, UNREADABLE_RUN = 5;

  function noop() {}

  function journalSave(s) {
    s.lastJournal = Date.now();
    return RebelJournal.put(RebelBatch.journalRecord(s));
  }

  function idsPresent() { var o = {}; db.books.forEach(function (b) { o[b.id] = true; }); return o; }

  function bookFingerprint(book) {
    return RebelBatch.sha256Hex(RebelBatch.utf8(RebelBatch.bookFingerprintText(book)));
  }

  function isTodo(e) { return e.status === S.PENDING || e.status === S.CONVERTING || e.status === S.CONVERTED || e.status === S.READY; }

  /* ---- the question asked once, before anything is read ---- */

  function section(title) {
    var d = el('div', 'import-section');
    d.appendChild(el('h3', 'compare-group-title', title));
    importBody.appendChild(d);
    return d;
  }

  function choice(box, name, value, label, hint, checked, onChange) {
    var l = el('label', 'import-choice'), r = document.createElement('input');
    r.type = 'radio'; r.name = name; r.value = value; r.checked = checked;
    r.addEventListener('change', function () { if (r.checked) onChange(value); });
    l.appendChild(r);
    l.appendChild(el('strong', null, ' ' + label));
    if (hint) l.appendChild(el('span', 'compare-sub', ' — ' + hint));
    box.appendChild(l);
    return r;
  }

  function openSetupDialog(s) {
    resetImportChrome();
    var p = pendingImport = { session: s, setup: true, mode: 'auto', recovery: { state: 'none' }, journalOK: null, rows: [] };
    importBody.innerHTML = '';
    setImportStatus('');
    importBusy = false;
    importCancel.disabled = false;
    $('#import-title').textContent = 'How to import ' + plural(s.entries.length, 'file');
    var waiting = waitingEntries(s).length, others = s.entries.length - waiting;
    importBody.appendChild(el('p', 'compare-note', plural(waiting, 'document') + ' to read' +
      (others ? ' and ' + plural(others, 'other file') + ' that will be listed but not imported (pictures, unsupported formats).' : '.') +
      ' Nothing is read into your library until you start.'));

    var modeBox = section('Mode');
    p.autoRadio = choice(modeBox, 'setup-mode', 'auto', 'Automatic', 'save each batch as soon as it is ready, using the choices below. Pauses by itself if anything needs you.', true, function (v) { p.mode = v; refreshImport(); });
    choice(modeBox, 'setup-mode', 'manual', 'Review each batch', 'look at every batch, edit titles and tick files before it is saved, with a recovery file each time.', false, function (v) { p.mode = v; refreshImport(); });

    var nameBox = section('Titles');
    choice(nameBox, 'setup-naming', 'document', 'The document’s own title', 'or its first heading; the file name if it has neither.', s.options.naming === 'document', function (v) { s.options.naming = v; });
    choice(nameBox, 'setup-naming', 'filename', 'Always the file name', 'without its extension.', s.options.naming === 'filename', function (v) { s.options.naming = v; });
    p.uniqueLabel = el('label', 'import-choice');
    var u = document.createElement('input');
    u.type = 'checkbox'; u.checked = s.options.unique;
    u.addEventListener('change', function () { s.options.unique = u.checked; });
    p.uniqueLabel.appendChild(u);
    p.uniqueLabel.appendChild(document.createTextNode(' If a title is already used, add the file name to it (automatic mode)'));
    nameBox.appendChild(p.uniqueLabel);

    p.dupBox = section('Duplicates');
    choice(p.dupBox, 'setup-dup', 'skip', 'Skip them', 'a file or text that is already in your library, or earlier in this selection, is listed and not imported.', s.options.dup === 'skip', function (v) { s.options.dup = v; });
    choice(p.dupBox, 'setup-dup', 'import', 'Add them as separate new books', 'never replacing or merging into the existing one.', s.options.dup === 'import', function (v) { s.options.dup = v; });
    choice(p.dupBox, 'setup-dup', 'ask', 'Pause and let me decide', 'the import waits whenever a batch contains duplicates.', s.options.dup === 'ask', function (v) { s.options.dup = v; });

    p.recoveryBox = el('div', 'import-section');
    importBody.appendChild(p.recoveryBox);
    p.note = el('p', 'compare-sub');
    importBody.appendChild(p.note);

    RebelJournal.available().then(function (ok) { p.journalOK = ok; if (!ok) { p.mode = 'manual'; p.autoRadio.disabled = true; p.autoRadio.checked = false; importBody.querySelector('input[name=setup-mode][value=manual]').checked = true; } if (pendingImport === p) refreshImport(); });
    refreshImport();
    importModal.hidden = false;
    importBody.scrollTop = 0;
  }

  function refreshSetup(p) {
    var auto = p.mode === 'auto';
    p.dupBox.hidden = !auto;
    p.uniqueLabel.hidden = !auto;
    p.recoveryBox.hidden = !auto;
    if (auto) renderRecoveryInto(p.recoveryBox, p.recovery, { download: downloadRecovery, changed: function () { importApply.disabled = !canApplyImport(); } });
    p.note.textContent = p.journalOK === false
      ? 'Automatic import keeps a progress record in this browser, and it cannot be opened here, so only “Review each batch” is available.'
      : auto ? 'Each batch is saved on its own and only ever adds books. You can pause, resume or cancel at any time, and roll the whole import back later from “Import history”.' : '';
    importApply.className = 'btn btn-primary';
    importApply.textContent = auto ? 'Start automatic import' : 'Start, and review each batch';
    importApply.disabled = !canApplyImport();
  }

  function applySetup(p) {
    var s = p.session;
    if (p.mode === 'manual') { s.auto = false; closeImportDialog(); runBatch(s); return; }
    if (needsRecovery() && libraryStamp() !== p.recovery.stamp) {
      p.recovery = { state: 'none' };
      setImportStatus('Your library changed after the recovery file was made, so that file no longer matches. Download a fresh one.', true);
      refreshImport();
      return;
    }
    flushSave();
    s.auto = true;
    s.state = 'running';
    s.recovery = needsRecovery() ? { filename: p.recovery.filename, bytes: p.recovery.bytes, books: p.recovery.books, at: p.recovery.at } : null;
    s.expectedStamp = libraryStamp();
    importBusy = true;
    importApply.disabled = true;
    setImportStatus('Starting…');
    journalSave(s).then(function () {
      importBusy = false;
      closeImportDialog();
      autoRun(s);
    }, function (err) {
      importBusy = false;
      s.auto = false;
      setImportStatus('The progress record could not be created (' + ((err && err.name) || 'storage error') + '), so automatic import was not started. Nothing was read or changed. “Review each batch” still works.', true);
      importApply.disabled = !canApplyImport();
    });
  }

  /* ---- the running session ---- */

  function titleSet(books) { var o = {}; books.forEach(function (b) { o[String(b.title || '').toLowerCase()] = true; }); return o; }

  function uniqueTitles(s, ready) {
    var used = titleSet(db.books);
    ready.forEach(function (e) {
      var t = String(e.title || '').trim().slice(0, 200) || RebelBatch.stem(e.name);
      if (used[t.toLowerCase()]) {
        var cand = (t + ' (' + RebelBatch.stem(e.name) + ')').slice(0, 200), n = 2;
        while (used[cand.toLowerCase()]) cand = (t + ' (' + RebelBatch.stem(e.name) + ') ' + n++).slice(0, 200);
        t = cand;
      }
      used[t.toLowerCase()] = true;
      e.title = t;
    });
  }

  function convertibleTotal(s) { return s.entries.filter(function (e) { return e.kind === 'word' || e.kind === 'text'; }).length; }
  function doneCount(s) {
    return s.entries.filter(function (e) {
      return (e.kind === 'word' || e.kind === 'text') && (e.status === S.IMPORTED || e.status === S.DUPLICATE || e.status === S.FAILED || e.status === S.SKIPPED);
    }).length;
  }

  function autoShow(s, current) {
    autoModal.hidden = false;
    var c = RebelBatch.reconcile(s.entries).counts, total = convertibleTotal(s), done = doneCount(s);
    $('#auto-title').textContent = 'Automatic import · ' + plural(s.entries.length, 'file');
    $('#auto-fill').style.width = (total ? Math.round(done / total * 100) : 100) + '%';
    $('#auto-bar').setAttribute('aria-valuenow', String(done));
    $('#auto-bar').setAttribute('aria-valuemax', String(total));
    var head = s.state === 'running' ? (s.cancelRequested ? 'Stopping after this step…' : s.pauseRequested ? 'Pausing after this step…' : 'Running · batch ' + s.batch)
      : s.state === 'paused' ? 'Paused. Nothing more is being read or saved.' : s.state === 'attention' ? 'Needs your attention' : 'Finishing…';
    var eta = '';
    var doneNow = done - (s.doneAtStart || 0);
    if (s.state === 'running' && doneNow >= 5 && s.runStart) {
      var mins = (Date.now() - s.runStart) / doneNow * (total - done) / 60000;
      eta = mins < 1 ? ' · under a minute left' : ' · about ' + Math.round(mins) + ' min left';
    }
    $('#auto-state').textContent = head + ' · ' + done + ' of ' + total + ' files done' + eta;
    $('#auto-file').textContent = s.saving ? 'Saving batch ' + s.batch + ' (' + plural(s.saving, 'book') + ')…' : current ? 'Reading ' + current.name : '';
    var bad = c.failed + c.unsupported;
    $('#auto-counts').textContent = 'Saved ' + plural(s.saved, 'book') + ' · ' + plural(c.duplicate, 'duplicate') + ' · ' + bad + ' could not be imported' + (c.image ? ' · ' + plural(c.image, 'picture') + ' set aside' : '') +
      (waitingEntries(s).length ? ' · ' + waitingEntries(s).length + ' waiting' : '');
    var attention = $('#auto-attention');
    attention.hidden = s.state !== 'attention';
    if (s.state === 'attention') renderAttention(s, attention);
    var pause = $('#auto-pause');
    pause.hidden = s.state === 'attention' || s.state === 'finishing';
    pause.textContent = s.state === 'paused' ? 'Resume' : s.pauseRequested ? 'Pausing…' : 'Pause';
    pause.disabled = s.pauseRequested || !!s.cancelRequested;
    $('#auto-cancel').disabled = !!s.cancelRequested && s.running;
    $('#auto-leave').hidden = s.state !== 'paused';
  }

  function renderAttention(s, box) {
    var a = s.attention;
    box.innerHTML = '';
    box.appendChild(el('p', null, a.message));
    if (a.items && a.items.length) {
      var ul = el('ul', 'auto-list');
      a.items.slice(0, 40).forEach(function (x) { ul.appendChild(el('li', null, x)); });
      if (a.items.length > 40) ul.appendChild(el('li', null, '…and ' + (a.items.length - 40) + ' more'));
      box.appendChild(ul);
    }
    if (a.remember) {
      var rl = el('label', 'import-confirm'), rc = document.createElement('input');
      rc.type = 'checkbox'; rc.checked = !!a.rememberChecked;
      rc.addEventListener('change', function () { a.rememberChecked = rc.checked; });
      rl.appendChild(rc);
      rl.appendChild(document.createTextNode(' Do the same for the rest of this import'));
      box.appendChild(rl);
    }
    var gated = !!a.gate && needsRecovery();
    if (a.gate) {
      var g = el('div', 'import-section');
      box.appendChild(g);
      renderRecoveryInto(g, s.gate, {
        download: function () { takeRecovery(s.gate, function (m) { a.status = m; }, function () { if (importSession === s && s.attention === a) renderAttention(s, box); }); renderAttention(s, box); },
        changed: function () { renderAttention(s, box); }
      });
    }
    if (a.status) box.appendChild(el('p', 'compare-sub', a.status));
    var row = el('div', 'modal-actions');
    row.appendChild(el('span', 'modal-spacer'));
    a.buttons.forEach(function (b) {
      var btn = el('button', 'btn' + (b.primary ? ' btn-primary' : ''), b.label);
      btn.type = 'button';
      btn.disabled = !!(b.needsGate && gated && s.gate.state !== 'confirmed');
      btn.addEventListener('click', b.run);
      row.appendChild(btn);
    });
    box.appendChild(row);
  }

  function needAttention(s, spec) {
    s.running = false;
    s.saving = 0;
    s.state = 'attention';
    s.attention = spec;
    s.gate = { state: 'none' };
    journalSave(s).catch(noop);
    autoShow(s);
  }

  function stopButton(s) { return { label: 'Stop here', run: function () { s.cancelRequested = true; finishCancel(s); } }; }

  function autoRun(s) {
    if (s.running) return;
    s.running = true;
    s.state = 'running';
    s.pauseRequested = false;
    s.attention = null;
    s.runStart = Date.now();
    s.doneAtStart = doneCount(s);
    autoShow(s);

    function step() {
      if (s.cancelRequested) { s.running = false; finishCancel(s); return; }
      if (s.pauseRequested) {
        s.running = false; s.state = 'paused'; s.pauseRequested = false;
        renderLibrary();
        journalSave(s).catch(noop);
        autoShow(s);
        return;
      }
      if (Date.now() - (s.lastJournal || 0) > HEARTBEAT_MS) journalSave(s).catch(noop);
      if (!s.batchOpen) {
        if (!waitingEntries(s).length) { finishAuto(s); return; }
        beginBatch(s);
        s.batchOpen = true;
      }
      if (!batchDone(s)) {
        var e = nextPending(s);
        autoShow(s, e);
        // Yield between files so the page can repaint and Pause or Cancel can be pressed.
        setTimeout(function () {
          convertNext(s).then(function (done) {
            s.readFails = done.readFailed ? s.readFails + 1 : 0;
            if (s.readFails >= UNREADABLE_RUN) {
              needAttention(s, {
                message: UNREADABLE_RUN + ' files in a row could not be read. On some devices the app loses access to chosen files after a while. What was saved is safe. You can continue (each unreadable file is listed as failed) or stop here and choose the remaining files again with Resume.',
                buttons: [{ label: 'Continue', primary: true, run: function () { s.readFails = 0; autoRun(s); } }, stopButton(s)]
              });
              return;
            }
            step();
          }).catch(unexpected);
        }, 0);
        return;
      }
      autoCommitBatch(s).then(function (res) {
        if (res === 'ok') { s.batchOpen = false; step(); }
      }).catch(unexpected);
    }

    // Anything not foreseen stops the session where it is, visibly, rather than leaving it silently half-running.
    function unexpected(err) {
      needAttention(s, {
        message: 'Something unexpected stopped the import (' + ((err && err.message) || 'error') + '). Anything already saved is safe, and nothing was written by the step that failed. Retry it, or stop here.',
        buttons: [{ label: 'Retry', primary: true, run: function () { autoRun(s); } }, stopButton(s)]
      });
    }
    step();
  }

  function applyDupDecision(s, list, mode) {
    list.forEach(function (e) {
      if (mode === 'import') { tick(e); e.detail = e.duplicateOf + ' Added as a separate new book, as you chose.'; }
      else { e.detail = e.duplicateOf + ' Skipped, as you chose.'; e.book = null; }
      e.decided = true;
    });
  }

  /* Save the batch that has just been converted. Resolves 'ok' when the loop may carry on, 'attention' when it has
     stopped for a decision (the panel is already showing). */
  function autoCommitBatch(s) {
    var dups = s.entries.filter(function (e) { return e.status === S.DUPLICATE && e.batch === s.batch && e.book && !e.decided; });
    if (dups.length) {
      if (s.options.dup === 'ask') {
        var spec = {
          message: plural(dups.length, 'file') + ' in this batch match what is already in your library or earlier in this selection. Skip them, or add them as separate new books? Nothing already in your library is changed either way.',
          items: dups.map(function (e) { return e.name + ' — ' + e.duplicateOf; }), remember: true, rememberChecked: false, buttons: []
        };
        [['Skip these', 'skip'], ['Add as separate new books', 'import']].forEach(function (b, i) {
          spec.buttons.push({ label: b[0], primary: i === 0, run: function () {
            if (spec.rememberChecked) s.options.dup = b[1];
            applyDupDecision(s, dups, b[1]);
            autoRun(s);
          } });
        });
        needAttention(s, spec);
        return Promise.resolve('attention');
      }
      applyDupDecision(s, dups, s.options.dup);
    }

    var ready = readyEntries(s);
    function release() { s.entries.forEach(function (e) { if (e.batch === s.batch) e.book = null; }); }
    if (!ready.length) { release(); return Promise.resolve('ok'); }

    flushSave();
    if (libraryStamp() !== s.expectedStamp) {
      var changed = {
        message: 'Your library has changed since this import last saved (an edit, or another import). Nothing was lost, but the recovery file made at the start no longer matches the library as it is now. Download a fresh one to continue, or stop here; what was already saved stays saved.',
        gate: true, buttons: [{ label: 'Continue', primary: true, needsGate: true, run: function () {
          if (needsRecovery() && libraryStamp() !== s.gate.stamp) { s.gate = { state: 'none' }; renderAttention(s, $('#auto-attention')); return; }
          if (needsRecovery()) s.recovery = { filename: s.gate.filename, bytes: s.gate.bytes, books: s.gate.books, at: s.gate.at };
          s.expectedStamp = libraryStamp();
          autoRun(s);
        } }, stopButton(s)]
      };
      needAttention(s, changed);
      return Promise.resolve('attention');
    }

    var estimate = estimateLibraryBytes(db.books) + ready.reduce(function (n, e) { return n + e.chars; }, 0);
    if (backend.name === 'legacy' && estimate > IDB_VALUE_LIMIT && !s.sizeAck) {
      needAttention(s, {
        message: 'After this batch the library would be about ' + Math.round(estimate / 1e6) + ' MB. Some browsers refuse to store more than about ' + Math.round(IDB_VALUE_LIMIT / 1048576) +
          ' MiB in one piece (one Chromium build was measured to; others, including Safari on iPad, saved more). If yours refuses, the batch is not saved and nothing changes. Continue, or stop here?',
        buttons: [{ label: 'Continue', primary: true, run: function () { s.sizeAck = true; autoRun(s); } }, stopButton(s)]
      });
      return Promise.resolve('attention');
    }

    if (s.options.unique) uniqueTitles(s, ready);
    var now = Date.now();
    var books = ready.map(function (e, i) {
      var b = titledBook(e);
      b.sources = [{ name: e.name, size: e.size, modified: e.modified, sha256: e.fileSha, contentSha256: e.contentSha, converter: e.converter, importedAt: now, session: s.id }];
      b.spine = SPINE_COLORS[(db.books.length + i) % SPINE_COLORS.length];
      return b;
    });
    s.saving = books.length;
    autoShow(s);

    // Write-ahead: the intent is durable before the library is touched, so any interruption can be settled afterwards.
    return Promise.all(books.map(bookFingerprint)).then(function (fps) {
      var batch = { n: s.batch, intentAt: now, committedAt: 0, aborted: false, items: ready.map(function (e, i) { return { entry: s.entries.indexOf(e), bookId: books[i].id, title: books[i].title, fp: fps[i] }; }) };
      s.journalBatches.push(batch);
      return journalSave(s).then(function () { return batch; }, function (err) {
        s.journalBatches.pop();
        throw { stage: 'intent', err: err };
      });
    }).then(function (batch) {
      return commitBooks(function (current) { return current.concat(books); }).then(function () {
        ready.forEach(function (e, i) { e.status = S.IMPORTED; e.bookId = books[i].id; e.importedAt = now; e.detail = 'Saved to library.'; });
        s.saved += ready.length;
        s.expectedStamp = libraryStamp();
        batch.committedAt = Date.now();
        s.saving = 0;
        release();
        return journalSave(s).then(function () { return 'ok'; }, function (err) {
          // The books are in; the next step must open a new batch rather than carry on filling this one.
          s.batchOpen = false;
          needAttention(s, {
            message: 'This batch was saved to your library, but the import’s progress record could not be updated (' + ((err && err.name) || 'storage error') + '). Your books are safe. Retry the record to continue.',
            buttons: [{ label: 'Retry', primary: true, run: function () { journalSave(s).then(function () { autoRun(s); }, function () { needAttention(s, s.attention); }); } }, stopButton(s)]
          });
          return 'attention';
        });
      }, function (err) { throw { stage: 'commit', err: err, batch: batch }; });
    }).catch(function (f) {
      if (!f || !f.stage) throw f;
      var err = f.err;
      if (f.stage === 'commit') { f.batch.aborted = true; journalSave(s).catch(noop); }
      var why = f.stage === 'intent'
        ? 'The import’s progress record could not be written (' + ((err && err.name) || 'storage error') + '), so this batch was not saved. Nothing was changed.'
        : err && (err.name === 'ConflictError' || err.name === 'StaleError')
          ? 'This library was changed in another tab or window, so this batch was not saved (saving it would have overwritten that work). Nothing was changed. Close the other tab and reload this one; the import can be resumed from “Import history”.'
          : 'This batch could not be saved (' + describeWriteError(err) + '). Nothing was changed: your library is exactly as it was.';
      needAttention(s, { message: why, buttons: [{ label: 'Retry', primary: true, run: function () { autoRun(s); } }, stopButton(s)] });
      return 'attention';
    });
  }

  function finishCancel(s) {
    s.cancelRequested = false;
    s.running = false;
    s.batchOpen = false;
    s.saving = 0;
    revertUnsaved(s);
    s.state = 'cancelled';
    s.note = 'Stopped before every file was done.';
    journalSave(s).then(function () { endAuto(s); }, function () { endAuto(s); });
  }

  function finishAuto(s) {
    s.running = false;
    s.batchOpen = false;
    s.state = 'finished';
    journalSave(s).then(function () { RebelJournal.prune(RebelBatch.isFinal).catch(noop); endAuto(s); },
      function () { s.note = 'The progress record could not be updated at the end.'; endAuto(s); });
  }

  function endAuto(s) {
    autoModal.hidden = true;
    $('#auto-attention').hidden = true;
    renderLibrary();
    showReconciliation(s);
    refreshImportNotice();
  }

  $('#auto-pause').addEventListener('click', function () {
    var s = importSession;
    if (!s || !s.auto) return;
    if (s.state === 'paused') { autoRun(s); return; }
    if (s.state === 'running') { s.pauseRequested = true; autoShow(s); }
  });
  // While paused the window blocks the rest of the app. This lets the person use the library (read, edit) and come
  // back through the notice on the library page; Resume then asks for the files again, like any interruption.
  $('#auto-leave').addEventListener('click', function () {
    var s = importSession;
    if (!s || !s.auto || s.state !== 'paused') return;
    var leave = function () { autoModal.hidden = true; endSession(s); renderLibrary(); refreshImportNotice(); };
    journalSave(s).then(leave, leave);
  });
  $('#auto-cancel').addEventListener('click', function () {
    var s = importSession;
    if (!s || !s.auto) return;
    if (s.running) { s.cancelRequested = true; autoShow(s); } else finishCancel(s);
  });
  window.addEventListener('beforeunload', function (e) {
    if (importSession && importSession.auto && importSession.state === 'running') { e.preventDefault(); e.returnValue = ''; }
  });

  /* ---- interrupted sessions, history, resume ---- */

  function readJournal() {
    return RebelJournal.peek().then(function (all) { return all.map(RebelBatch.cleanRecord).filter(Boolean); });
  }

  function refreshImportNotice() {
    var box = $('#import-notice'), link = $('#btn-import-history');
    readJournal().then(function (recs) {
      link.hidden = !recs.length;
      var open = recs.filter(function (r) { return !RebelBatch.isFinal(r) && !(importSession && importSession.id === r.id); });
      box.innerHTML = '';
      if (!open.length) { box.hidden = true; return; }
      var r = open[0], left = r.entries.filter(isTodo).length, live = r.state === 'running' && Date.now() - r.updatedAt < HEARTBEAT_STALE_MS;
      box.hidden = false;
      box.appendChild(el('strong', null, r.state === 'paused' ? 'An automatic import is paused. ' : 'An automatic import did not finish. '));
      box.appendChild(document.createTextNode(plural(r.saved, 'book') + ' saved so far, ' + left + ' of ' + plural(r.entries.length, 'file') + ' still to do. What was saved is safe.' +
        (live ? ' It was active a moment ago and may still be running in another tab or window: resume only if it is not.' : '')));
      box.appendChild(document.createElement('br'));
      [[live ? 'Resume anyway…' : 'Resume…', function () { startResume(r); }, true], ['Roll back…', function () { openRollback(r); }, false],
        ['Dismiss', function () { r.state = 'cancelled'; r.note = 'Dismissed from the library page.'; RebelJournal.put(RebelBatch.cleanRecord(r)).then(refreshImportNotice, noop); }, false]].forEach(function (b) {
        var btn = el('button', 'btn btn-small' + (b[2] ? ' btn-primary' : ''), b[0]);
        btn.type = 'button';
        btn.addEventListener('click', b[1]);
        box.appendChild(btn);
      });
    }, function () { box.hidden = true; link.hidden = true; });
  }

  var STATE_WORDS = { finished: 'finished', cancelled: 'stopped', rolledback: 'rolled back', running: 'interrupted', paused: 'interrupted' };

  function recordSession(r) {
    return { id: r.id, startedAt: r.startedAt, batch: r.batchCount, entries: r.entries, options: r.options, state: r.state, recovery: r.recovery, auto: true };
  }

  function openHistory() {
    resetImportChrome();
    pendingImport = { history: true, recovery: { state: 'none' }, rows: [] };
    importBody.innerHTML = '';
    setImportStatus('');
    importBusy = false;
    importCancel.disabled = false;
    importCancel.textContent = 'Close';
    importApply.hidden = true;
    $('#import-title').textContent = 'Import history';
    importBody.appendChild(el('p', 'compare-note', 'Automatic imports made in this browser. Each record holds file names, fingerprints and the ids of the books it added, never any writing. Rolling back removes only books an import added, and only while they are unchanged.'));
    var holder = el('div');
    importBody.appendChild(holder);
    importModal.hidden = false;
    importBody.scrollTop = 0;
    readJournal().then(function (recs) {
      if (!recs.length) { holder.appendChild(el('p', null, 'No automatic imports yet.')); return; }
      recs.forEach(function (r) {
        var row = el('div', 'hist-row'), live = importSession && importSession.id === r.id;
        row.appendChild(el('strong', null, new Date(r.startedAt).toLocaleString() + ' · ' + plural(r.entries.length, 'file')));
        row.appendChild(el('div', 'compare-sub', plural(r.saved, 'book') + ' saved · ' + (live ? 'in progress' : STATE_WORDS[r.state] || r.state) +
          (r.note ? ' · ' + r.note : '') + (r.recovery ? ' · recovery file ' + r.recovery.filename : '')));
        function act(label, fn) { var b = el('button', 'btn btn-small', label); b.type = 'button'; b.addEventListener('click', fn); row.appendChild(b); }
        if (!live) {
          if (!RebelBatch.isFinal(r) && r.entries.some(isTodo)) act('Resume…', function () { startResume(r); });
          if (r.batches.some(function (b) { return b.items.length; }) && r.state !== 'rolledback') act('Roll back…', function () { openRollback(r); });
          act('Download report (CSV)', function () { downloadManifest('csv', recordSession(r)); });
          act('Delete record', function () { RebelJournal.remove(r.id).then(function () { openHistory(); refreshImportNotice(); }, noop); });
        }
        holder.appendChild(row);
      });
    }, function () { holder.appendChild(el('p', 'compare-warning', 'The history could not be read in this browser.')); });
  }
  $('#btn-import-history').addEventListener('click', openHistory);

  function entryFromRecord(re) {
    return {
      file: null, name: re.name, size: re.size, modified: re.modified, kind: re.kind, status: re.status, detail: re.detail, title: re.title, proposedTitle: re.proposedTitle,
      chapters: re.chapters, words: re.words, chars: 0, fileSha: re.fileSha, contentSha: re.contentSha, duplicateOf: re.duplicateOf, notes: [], carried: null, batch: re.batch,
      bookId: re.bookId, importedAt: re.importedAt, book: null, forced: false, decided: false, readFailed: false, converter: re.converter, rolledBack: re.rolledBack
    };
  }

  function startResume(rec) {
    resetImportChrome();
    var p = pendingImport = { resume: true, rec: rec, files: null, match: null, recovery: { state: 'none' }, rows: [] };
    importBody.innerHTML = '';
    setImportStatus('');
    importBusy = false;
    importCancel.disabled = false;
    $('#import-title').textContent = 'Resume import';
    var todo = rec.entries.filter(isTodo).length;
    importBody.appendChild(el('p', 'compare-note', plural(rec.saved, 'book') + ' of this import were saved and stay saved. ' + plural(todo, 'file') +
      ' still need to be read. A browser cannot keep your chosen files across a reload, so choose the same files again (the whole selection is fine). Files already saved are recognised and not imported again.'));
    var pick = el('button', 'btn btn-primary', 'Choose the files again…');
    pick.type = 'button';
    pick.addEventListener('click', function () { $('#resume-file').click(); });
    importBody.appendChild(pick);
    p.matchBox = el('p', 'compare-sub');
    importBody.appendChild(p.matchBox);
    p.recoveryBox = el('div', 'import-section');
    importBody.appendChild(p.recoveryBox);
    p.preview = el('div');
    importModal.hidden = false;
    importBody.scrollTop = 0;
    refreshImport();
  }

  $('#resume-file').addEventListener('change', function () {
    var p = pendingImport, picked = Array.prototype.slice.call(this.files || []);
    this.value = '';
    if (!p || !p.resume || !picked.length) return;
    p.files = picked.sort(naturalByName);
    p.match = RebelBatch.matchFiles(p.rec.entries, p.files.map(function (f) { return { name: f.name, size: f.size }; }));
    refreshImport();
  });

  function refreshResume(p) {
    var todoMissing = p.match ? p.match.missing.filter(function (i) { return isTodo(p.rec.entries[i]); }).length : 0;
    p.matchBox.textContent = !p.match ? '' : plural(p.files.length, 'file') + ' chosen. ' +
      (p.rec.entries.filter(isTodo).length - todoMissing) + ' of the files still to do were found' + (todoMissing ? ', ' + todoMissing + ' were not (they stay waiting)' : '') +
      (p.match.extra.length ? '; ' + plural(p.match.extra.length, 'file') + ' not part of this import will be added to it' : '') + '.';
    renderRecoveryInto(p.recoveryBox, p.recovery, { download: downloadRecovery, changed: function () { importApply.disabled = !canApplyImport(); } });
    importApply.hidden = false;
    importApply.className = 'btn btn-primary';
    importApply.textContent = 'Resume import';
    importApply.disabled = !canApplyImport();
  }

  function applyResume(p) {
    var rec = p.rec, present = idsPresent(), settled = RebelBatch.settleBatches(rec, present);
    if (settled.some(function (x) { return x.outcome === 'partial'; })) {
      setImportStatus('The import’s record and the library disagree about batch ' + settled.filter(function (x) { return x.outcome === 'partial'; })[0].n + ', which should not be possible. Nothing was changed. Use “Roll back” in Import history, or keep what is there.', true);
      return;
    }
    if (needsRecovery() && libraryStamp() !== p.recovery.stamp) {
      p.recovery = { state: 'none' };
      setImportStatus('Your library changed after the recovery file was made. Download a fresh one.', true);
      refreshImport();
      return;
    }
    flushSave();
    var entries = rec.entries.map(entryFromRecord), journalBatches = JSON.parse(JSON.stringify(rec.batches));
    // A batch whose commit mark is missing is settled from the library: its books are there, or they are not.
    settled.forEach(function (x) {
      journalBatches.forEach(function (b) {
        if (b.n !== x.n || b.committedAt || b.aborted) return;
        if (x.outcome === 'committed') {
          b.committedAt = b.intentAt;
          b.items.forEach(function (i) { var e = entries[i.entry]; if (e) { e.status = S.IMPORTED; e.bookId = i.bookId; e.importedAt = b.intentAt; e.detail = 'Saved to library.'; } });
        } else b.aborted = true;
      });
    });
    entries.forEach(function (e) {
      if (isTodo(e)) { e.status = S.PENDING; e.detail = 'Not chosen again: choose this file to import it.'; e.title = ''; e.proposedTitle = ''; e.fileSha = ''; e.contentSha = ''; }
    });
    var m = p.match;
    Object.keys(m.byEntry).forEach(function (i) {
      var e = entries[i];
      e.file = p.files[m.byEntry[i]];
      if (e.status === S.PENDING) e.detail = '';
    });
    m.extra.forEach(function (fi) { var e = newEntry(p.files[fi]); entries.push(e); });
    var s = importSession = {
      id: rec.id, startedAt: rec.startedAt, batch: rec.batchCount, saved: 0, held: 0, budget: 0, cursor: 0, auto: true, state: 'running',
      options: { naming: rec.options.naming, unique: rec.options.unique, dup: rec.options.dup }, journalBatches: journalBatches, batchOpen: false, readFails: 0, entries: entries,
      recovery: needsRecovery() ? { filename: p.recovery.filename, bytes: p.recovery.bytes, books: p.recovery.books, at: p.recovery.at } : rec.recovery,
      expectedStamp: libraryStamp(), note: ''
    };
    s.saved = entries.filter(function (e) { return e.status === S.IMPORTED; }).length;
    importBusy = true;
    importApply.disabled = true;
    setImportStatus('Resuming…');
    journalSave(s).then(function () { importBusy = false; closeImportDialog(); autoRun(s); }, function (err) {
      importBusy = false;
      importSession = null;
      setImportStatus('The progress record could not be updated (' + ((err && err.name) || 'storage error') + '), so nothing was resumed.', true);
      importApply.disabled = !canApplyImport();
    });
  }

  /* ---- rollback ---- */

  function rollbackPlanFor(rec) {
    var want = {}, byId = {}, fp = {};
    rec.batches.forEach(function (b) { b.items.forEach(function (i) { want[i.bookId] = true; }); });
    db.books.forEach(function (b) { if (want[b.id]) byId[b.id] = b; });
    // One book at a time, so memory holds a book and its text, not all of them.
    return Object.keys(byId).reduce(function (chain, id) {
      return chain.then(function () { return bookFingerprint(byId[id]).then(function (h) { fp[id] = h; }); });
    }, Promise.resolve()).then(function () { return RebelBatch.rollbackPlan(rec, idsPresent(), fp); });
  }

  function openRollback(rec) {
    resetImportChrome();
    var p = pendingImport = { rollback: true, rec: rec, plan: null, recovery: { state: 'none' }, stamp: libraryStamp(), rows: [] };
    importBody.innerHTML = '';
    setImportStatus('');
    importBusy = false;
    importCancel.disabled = false;
    $('#import-title').textContent = 'Roll back this import';
    importBody.appendChild(el('p', 'compare-note', 'Checking which of the books this import added are still exactly as they were saved…'));
    importApply.className = 'btn btn-danger-solid';
    importApply.textContent = 'Remove books';
    importApply.disabled = true;
    importModal.hidden = false;
    importBody.scrollTop = 0;
    rollbackPlanFor(rec).then(function (plan) {
      if (pendingImport !== p) return;
      p.plan = plan;
      importBody.innerHTML = '';
      importBody.appendChild(el('p', 'compare-note', 'Rolling back removes only books this import added, and only those still exactly as they were saved. Every other book, and any book you have edited since, is left alone.'));
      function group(title, list, why) {
        if (!list.length) return;
        var box = section(title);
        var ul = el('ul', 'import-titles');
        list.slice(0, 30).forEach(function (x) { ul.appendChild(el('li', null, (x.title || 'Untitled') + (why ? ' — ' + (x.reason || why) : ''))); });
        box.appendChild(ul);
        if (list.length > 30) box.appendChild(el('div', 'compare-sub', '…and ' + (list.length - 30) + ' more'));
      }
      group(plural(plan.remove.length, 'book') + ' will be removed', plan.remove);
      group(plural(plan.keep.length, 'book') + ' will be kept', plan.keep, 'edited');
      group(plural(plan.missing.length, 'book') + ' not in the library (deleted since, or never saved)', plan.missing);
      if (!plan.remove.length) importBody.appendChild(el('p', null, 'Nothing can be rolled back.'));
      p.recoveryBox = el('div', 'import-section');
      importBody.appendChild(p.recoveryBox);
      refreshImport();
    }, function (err) { importBody.innerHTML = ''; importBody.appendChild(el('p', 'compare-warning', 'The books could not be checked (' + ((err && err.message) || 'error') + '). Nothing was changed.')); });
  }

  function refreshRollback(p) {
    if (!p.plan) return;
    if (p.plan.remove.length) renderRecoveryInto(p.recoveryBox, p.recovery, { download: downloadRecovery, changed: function () { importApply.disabled = !canApplyImport(); } });
    importApply.hidden = false;
    importApply.className = 'btn btn-danger-solid';
    importApply.textContent = 'Remove ' + plural(p.plan.remove.length, 'book');
    importApply.disabled = !canApplyImport();
  }

  function applyRollback(p) {
    var plan = p.plan, rec = p.rec;
    if (libraryStamp() !== p.stamp) { setImportStatus('Your library changed while this window was open. Close it and open the roll back again, so the list matches what is here now.', true); return; }
    if (needsRecovery() && libraryStamp() !== p.recovery.stamp) { p.recovery = { state: 'none' }; setImportStatus('Download a fresh recovery file first.', true); refreshImport(); return; }
    var ids = {};
    plan.remove.forEach(function (x) { ids[x.id] = true; });
    flushSave();
    importBusy = true;
    importApply.disabled = true;
    importCancel.disabled = true;
    setImportStatus('Removing…');
    commitBooks(function (current) {
      var next = current.filter(function (b) { return !ids[b.id]; });
      if (current.length - next.length !== plan.remove.length) throw new Error('the library no longer matches the plan');
      return next;
    }).then(function () {
      importBusy = false;
      var removed = {};
      plan.remove.forEach(function (x) { removed[x.id] = true; });
      rec.batches.forEach(function (b) { b.items.forEach(function (i) { if (removed[i.bookId] && rec.entries[i.entry]) rec.entries[i.entry].rolledBack = true; }); });
      rec.state = 'rolledback';
      rec.note = 'Rolled back: ' + plural(plan.remove.length, 'book') + ' removed, ' + plan.keep.length + ' kept.';
      renderLibrary();
      return RebelJournal.put(RebelBatch.cleanRecord(rec)).then(noop, noop).then(function () {
        refreshImportNotice();
        importBody.innerHTML = '';
        importBody.appendChild(el('p', 'compare-note', plural(plan.remove.length, 'book') + ' removed. ' + (plan.keep.length ? plural(plan.keep.length, 'book') + ' kept because you have edited ' + (plan.keep.length === 1 ? 'it' : 'them') + ' since: ' + plan.keep.slice(0, 10).map(function (x) { return x.title; }).join(', ') + '. ' : '') + 'Nothing else in your library was touched. The recovery file you saved can bring everything back as it was.'));
        importApply.hidden = true;
        importCancel.disabled = false;
        importCancel.textContent = 'Close';
        setImportStatus('');
      });
    }, function (err) {
      importBusy = false;
      importCancel.disabled = false;
      setImportStatus('The roll back could not be saved (' + describeWriteError(err) + '). Nothing was changed: your library is exactly as it was.', true);
      importApply.disabled = !canApplyImport();
    });
  }

  /* Fingerprint a file and the book made from it, attach the source record, and resolve to a sentence when the
     library already holds the file or its text ('' otherwise). */
  function recordSource(file, bytes, book, converter) {
    return RebelBatch.sha256Hex(bytes).then(function (fileSha) {
      return RebelBatch.sha256Hex(RebelBatch.utf8(RebelBatch.contentKey(book.chapters))).then(function (contentSha) {
        book.sources = [{ name: file.name, size: file.size, modified: file.lastModified || 0, sha256: fileSha, contentSha256: contentSha, converter: converter, importedAt: Date.now(), session: uid() }];
        book.sources = RebelBatch.cleanSources(book.sources);
        return RebelBatch.duplicateOf(RebelBatch.indexLibrary(db.books), fileSha, contentSha, book.chapters);
      });
    });
  }

  $('#import-file').addEventListener('change', function () {
    var picked = Array.prototype.slice.call(this.files || []);
    this.value = '';
    // Several .json files are the parts of one large backup (D-024): they are read, checked and put in order
    // together. Any other mix is a bulk import, as before.
    if (picked.length > 1 && picked.every(isBackupName)) { openBackupFiles(picked.sort(naturalByName)); return; }
    if (picked.length > 1) { startSession(picked); return; }
    var file = picked[0];
    if (!file) return;
    // A backup is read as bytes and checked book by book, never as one string, so a library larger than the
    // JavaScript string limit opens the same way as a small one (D-024).
    if (isBackupName(file)) { openBackupFiles([file]); return; }
    // One Word file, a picture, or a format that is known not to work gets the same file list as a bulk import,
    // so it is reported in the same words. Backups, prose and unknown names keep the original single-file path.
    var kind = RebelBatch.classify(file.name, file.type);
    if (kind.kind === 'word' || kind.kind === 'image' || (kind.status === S.UNSUPPORTED && !/\.json$/i.test(file.name) && file.type !== 'application/json' && !/^not a Word, Markdown/.test(kind.detail))) { startSession(picked); return; }
    var reader = new FileReader();

    reader.onerror = function () {
      alert('Could not read "' + file.name + '". Try copying it into the Files app first, then import it from there.');
    };

    reader.onload = function () {
      // Read as bytes so the file can be fingerprinted exactly as the file list does (D-022).
      var bytes = new Uint8Array(reader.result);
      var raw = stripBOM(new TextDecoder('utf-8').decode(bytes));
      var baseName = file.name.replace(/\.[^.]+$/, '') || 'Imported book';
      var fromProse = false;

      if (!raw.trim()) {
        alert('"' + file.name + '" is empty — there was nothing to import.');
        return;
      }

      // A file meant to be a backup should report damage rather than be
      // silently imported as prose.
      var claimsJSON = /\.json$/i.test(file.name) || /^[\[{]/.test(raw.trim());

      var books = null;
      var parsed = null; // kept so the dialog can compare the file with this library
      try {
        parsed = JSON.parse(raw);
        books = booksFromJSON(parsed);
        if (!books && claimsJSON) {
          alert('"' + file.name + '" is valid JSON but contains no books.\n\n' +
            'Make sure you picked the file created by "Backup all".');
          return;
        }
      } catch (e) {
        if (claimsJSON) {
          alert('"' + file.name + '" looks like a backup but is damaged, so it could not be read ' +
            '(' + e.message + ').\n\nIf the download was interrupted, make a fresh backup and try again.');
          return;
        }
        books = null; // not JSON at all: fall through to the document importers
      }

      if (!books) {
        // An HTML export round-trips through the Markdown converter.
        var text = /<\s*(html|body|section|p|h[1-6]|div)\b/i.test(raw) ? htmlToMarkdown(raw) : raw;
        var book = bookFromText(text, baseName);
        books = book ? [book] : null;
        parsed = null; // prose that merely parses as JSON is not a library to compare
        fromProse = !!book;
      }

      if (!books || !books.length) {
        alert('Could not find any writing in "' + file.name + '".\n\n' +
          'To move books between devices, open the library on the device you wrote them on, ' +
          'tap "Backup all", and import the .json file it downloads. ' +
          'Markdown, text and HTML files can also be imported as a new book.');
        return;
      }

      // Nothing is written here. The dialog previews, and only its confirm
      // button reaches commitNewBooks().
      if (fromProse) {
        // A single prose file is a session of one: remember where the book came from, and say so if the
        // library already holds this file or its text. The person decides; nothing is blocked or replaced.
        recordSource(file, bytes, books[0], 'text-1').then(function (note) {
          openImportDialog(file.name, books, null, { dupNote: note });
        }, function () { openImportDialog(file.name, books, null); });
        return;
      }
      openImportDialog(file.name, books, books.length && parsed ? parsed : null);
    };

    reader.readAsArrayBuffer(file);
  });

  /* ---------------- Import dialog (Phase 2.2) ----------------
     Modes:
       copies   every book in the file, appended as fresh-id copies
       selected the ticked books, appended as fresh-id copies
       merge    combine the file into this library, chapter by chapter
       restore  replace this library with the file's, ids preserved
     The first two only ever append, so nothing already here can change.
     Merge and restore can change what is here, so all four share one gate:
     a preview, a recovery file the person confirms they saved, and a single
     atomic write (commitBooks) that touches neither storage nor memory unless
     the IndexedDB transaction completes. */

  var importModal = $('#import-modal');
  var importBody = $('#import-body');
  var importStatus = $('#import-status');
  var importApply = $('#import-apply');
  var importCancel = $('#import-cancel');
  var pendingImport = null;
  var importBusy = false;

  /* The original storage keeps the library as one IndexedDB value. One Chromium
     158 build (Playwright's, on Linux) refuses a value larger than this: a
     121 MB library saved, a 144 MB one aborted with "serialized keys and/or
     value are too large", whatever the shape of the data. Chromium 158 on
     Windows and Safari 27 on iPad saved 170 MB single records, so this is NOT
     a limit of every browser, and the cause of the difference is unknown
     (D-014). It is a warning threshold, not a gate: where the limit applies a
     save past it fails safely, and it is better to say so before the person
     has downloaded a recovery file for nothing. */
  var IDB_VALUE_LIMIT = 133169152;

  function estimateLibraryBytes(books) {
    var n = 1024;
    books.forEach(function (b) {
      n += 1024 + (typeof b.cover === 'string' ? b.cover.length : 0);
      b.chapters.forEach(function (c) { n += 64 + c.content.length + c.title.length; });
    });
    return n;
  }

  function nextLibraryBooks(p) {
    if (p.mode === 'merge') return p.plan ? p.plan.result.books : db.books;
    if (p.mode === 'restore') return keptBooks(p);
    return db.books.concat(chosenImportBooks());
  }

  function describeWriteError(err) {
    if (err && /too large/i.test(err.message || '')) {
      return 'the library would be larger than this browser can store in one piece (' + err.message + ')';
    }
    return err && err.name ? err.name : 'storage error';
  }

  /* Cheap fingerprint of the library, to notice it changing between "download
     recovery" (or opening the dialog) and the write. */
  function libraryStamp() {
    return db.books.map(function (b) {
      return b.id + ':' + b.updatedAt + ':' + b.chapters.length + ':' + b.lastTotalWords;
    }).join('|');
  }

  /* The import list as a file. A download that fails must say so: this used to throw from a click handler, where
     nothing on the page showed it (a real-device report, cause not established; D-024). The browser never says whether
     the file arrived, so success is worded as a request. */
  function downloadManifest(kind, s) {
    var name = 'rebel-archives-import-manifest-' + todayKey() + '.' + kind, text;
    try { text = kind === 'csv' ? RebelBatch.manifestCSV(s) : JSON.stringify(RebelBatch.manifest(s), null, 2); }
    catch (e) { setImportStatus('The list could not be built (' + ((e && e.name) ? e.name + ': ' : '') + ((e && e.message) || 'unknown error') + '). Nothing was saved. Your imported books are not affected.', true); return; }
    if (download(name, kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json', text, function (m) { setImportStatus(m, true); })) {
      setImportStatus('Your browser was asked to download ' + name + ' (' + Math.max(1, Math.round(text.length / 1024)) + ' KB). If nothing arrives, check whether this browser is blocking downloads or asking to allow several, then try again.');
    }
  }

  function setImportStatus(text, bad) {
    importStatus.textContent = text || '';
    importStatus.className = 'import-status' + (bad ? ' import-status-bad' : '');
  }

  function chosenImportBooks() {
    var p = pendingImport;
    if (!p) return [];
    if (p.mode === 'copies') return p.books.slice();
    if (p.mode === 'selected') return p.books.filter(function (b, i) { return p.picked[i]; });
    return [];
  }

  function needsRecovery() { return db.books.length > 0; }

  function keptBooks(p) {
    // Ids preserved (restore and merge), made unique within the file.
    if (!p.kept) {
      var sane = p.rawList.map(function (b, i) { return sanitizeBook(b, i, true); }).filter(Boolean);
      var u = RebelMerge.uniqueIds(sane, uid);
      p.kept = u.books;
      p.keptRemaps = u.remaps;
    }
    return p.kept;
  }

  function canApplyImport() {
    var p = pendingImport;
    if (!p || importBusy) return false;
    if (p.history) return false;
    if (p.partial) return false;
    if (p.setup) return p.mode === 'manual' || (p.journalOK === true && (!needsRecovery() || p.recovery.state === 'confirmed'));
    if (p.resume) return !!p.files && (!needsRecovery() || p.recovery.state === 'confirmed');
    if (p.rollback) return !!p.plan && p.plan.remove.length > 0 && (!needsRecovery() || p.recovery.state === 'confirmed');
    if (p.session) {
      if (p.reconciliation) return !!p.rollbackable;
      if (!readyEntries(p.session).length) return true;   // skip this batch, or finish
      return !needsRecovery() || p.recovery.state === 'confirmed';
    }
    if (needsRecovery() && p.recovery.state !== 'confirmed') return false;
    if (p.mode === 'merge') return !!(p.plan && p.plan.ready && !p.plan.noop);
    if (p.mode === 'restore') {
      return !!(p.validation && p.validation.ok) &&
        (!needsRecovery() || p.typed.trim().toLowerCase() === 'replace');
    }
    return chosenImportBooks().length > 0;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }

  function renderSizeBox(p, estimate) {
    p.sizeBox.innerHTML = '';
    // Only the original storage keeps the library as one value; the new one has no such ceiling.
    if (backend.name === 'legacy' && estimate > IDB_VALUE_LIMIT) {
      p.sizeBox.appendChild(el('p', 'compare-warning',
        'The library after this would be about ' + Math.round(estimate / 1e6) + ' MB. Some browsers refuse to store more than about ' +
        Math.round(IDB_VALUE_LIMIT / 1048576) + ' MiB in one piece (one Chromium build was measured to; others, including Safari on iPad, saved more), ' +
        'and Writing Studio’s original storage keeps the library in one piece, so saving may fail here. ' +
        'If it does, nothing changes and no work is at risk, but this import cannot complete in that browser.'));
    }
  }

  function refreshImport() {
    var p = pendingImport;
    if (!p) return;
    if (p.setup) { refreshSetup(p); return; }
    if (p.resume) { refreshResume(p); return; }
    if (p.rollback) { refreshRollback(p); return; }
    if (p.session) { refreshSession(p); return; }
    p.listBox.hidden = p.mode !== 'selected';
    p.mergeBox.hidden = p.mode !== 'merge';
    p.restoreBox.hidden = p.mode !== 'restore';
    p.preview.parentNode.hidden = p.mode === 'merge' || p.mode === 'restore';

    if (p.mode === 'merge') renderMerge(p);
    else if (p.mode === 'restore') renderRestore(p);
    else {
      var chosen = chosenImportBooks();
      p.preview.innerHTML = '';
      if (!chosen.length) {
        p.preview.appendChild(el('p', null, 'No books selected yet.'));
      } else {
        p.preview.appendChild(el('p', null, plural(chosen.length, 'book') +
          ' will be added to this library as new copies:'));
        var ul = el('ul', 'import-titles');
        chosen.slice(0, 12).forEach(function (b) { ul.appendChild(el('li', null, b.title)); });
        p.preview.appendChild(ul);
        if (chosen.length > 12) p.preview.appendChild(el('div', 'compare-sub', '…and ' + (chosen.length - 12) + ' more'));
      }
      p.preview.appendChild(el('p', 'compare-sub',
        'Nothing already in your library is changed, renamed, merged or removed by this import.'));
    }

    if (!(p.mode === 'restore' && !p.validation.ok)) renderSizeBox(p, estimateLibraryBytes(nextLibraryBooks(p)));
    else p.sizeBox.innerHTML = '';

    renderRecovery();
    importApply.disabled = !canApplyImport();
    importApply.className = 'btn ' + (p.mode === 'restore' ? 'btn-danger-solid' : 'btn-primary');
    if (p.mode === 'merge') importApply.textContent = 'Apply merge';
    else if (p.mode === 'restore') importApply.textContent = 'Replace library with ' + plural(keptBooks(p).length, 'book');
    else importApply.textContent = chosenImportBooks().length > 1 ? 'Import ' + chosenImportBooks().length + ' books' : 'Import book';
  }

  /* The recovery gate, usable by any screen that is about to write: r is its state object ({state: none | started |
     confirmed, filename, bytes, stamp}). hooks.download starts a download; hooks.changed runs when the box is ticked. */
  function renderRecoveryInto(box, r, hooks) {
    box.innerHTML = '';
    r.paint = null;
    box.appendChild(el('h3', 'compare-group-title', 'Recovery file'));

    if (!needsRecovery()) {
      box.appendChild(el('p', 'compare-sub', 'This library is empty, so there is nothing to back up first.'));
      return;
    }
    box.appendChild(el('p', 'compare-sub',
      'Before anything is written, save a full copy of this library. It is the same backup "Backup all" makes' +
      (estimateLibraryBytes(db.books) > preferredPartMiB() * 1048576 ? ', here a set of several files because the library is large' : '') + '.'));

    if (r.state === 'building') {
      var bar = el('div', 'goal-bar'), fill = el('div', 'goal-fill');
      bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Recovery file progress');
      bar.appendChild(fill); box.appendChild(bar);
      var txt = el('p', 'compare-sub'); txt.setAttribute('role', 'status'); box.appendChild(txt);
      var stop = el('button', 'btn btn-small', 'Cancel');
      stop.type = 'button';
      stop.addEventListener('click', function () { if (r.cancel) r.cancel(); stop.disabled = true; });
      box.appendChild(stop);
      r.paint = function () {
        var pr = r.progress || {};
        fill.style.width = Math.round((pr.fraction || 0) * 100) + '%';
        txt.textContent = r.stopping ? 'Stopping…' : backupPhaseText(pr);
      };
      r.paint();
      return;
    }

    var row = el('div', 'import-recovery-row');
    var dl = el('button', 'btn' + (r.state === 'none' ? ' btn-primary' : ''), r.state === 'none' ? 'Download recovery file' : 'Download again');
    dl.type = 'button';
    dl.addEventListener('click', hooks.download);
    row.appendChild(dl);
    box.appendChild(row);

    if (r.state === 'none') return;

    // The browser reports that a download was requested, never that it finished
    // or where it went. So the app says only what it did, and asks the person.
    var many = r.files && r.files.length > 1;
    box.appendChild(el('p', 'compare-sub',
      'Your browser was asked to download ' + (many ? plural(r.files.length, 'file') + ' (' + r.filename + ')' : r.filename) + ' (' + Math.round(r.bytes / 1024).toLocaleString() +
      ' KB, ' + plural(db.books.length, 'book') + '), each read back and compared with the library first. ' +
      'Browsers do not tell this app whether a download finished or where it went — look for ' + (many ? 'all of the files' : 'the file') + ' in your downloads before continuing.' +
      (many ? ' If your browser asked to allow several downloads, choose Allow; if only some arrived, use “Download again”.' : '')));
    var label = el('label', 'import-confirm');
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = r.state === 'confirmed';
    cb.addEventListener('change', function () {
      r.state = cb.checked ? 'confirmed' : 'started';
      hooks.changed();
    });
    label.appendChild(cb);
    label.appendChild(document.createTextNode(many ? ' I have checked that all ' + r.files.length + ' recovery files are saved on this device' : ' I have checked that ' + r.filename + ' is saved on this device'));
    box.appendChild(label);
  }

  /* Make the recovery file (a set of files for a large library), check it by reading it back, and hand it to the
     browser, recording what was done in r. Asynchronous: r.state is 'building' meanwhile and r.paint shows progress.
     `say` reports a failure; `repaint` redraws the panel that owns r. Never leaves a half-made file looking complete. */
  function takeRecovery(r, say, repaint) {
    if (r.state === 'building') return;
    var stamp = libraryStamp(), job = { cancelled: false };
    r.state = 'building'; r.stopping = false; r.progress = { fraction: 0, phase: 'writing', part: 1, parts: 1 };
    r.cancel = function () { job.cancelled = true; r.stopping = true; if (r.paint) r.paint(); };
    say('');
    if (repaint) repaint();
    runBackup({ prefix: 'rebel-archives-recovery', cancelled: function () { return job.cancelled; },
      onProgress: function (p) { r.progress = p; if (r.paint) r.paint(); } }).then(function (res) {
      r.cancel = null;
      if (libraryStamp() !== stamp) throw RebelBackup.BackupError('the library changed while the file was being made', 'changed');
      r.state = 'started';
      r.files = res.files;
      r.filename = res.files.length === 1 ? res.files[0].name : res.files[0].name.replace(/-part-1-of-\d+\.json$/, '') + '-part-1-of-' + res.parts + ' … part-' + res.parts + '-of-' + res.parts;
      r.bytes = res.bytes; r.stamp = stamp; r.books = res.books; r.at = Date.now();
      say('');
      if (repaint) repaint();
    }).catch(function (err) {
      r.cancel = null; r.state = 'none'; r.files = [];
      say(err && err.code === 'cancelled' ? 'The recovery file was cancelled. Nothing was changed.'
        : 'The recovery file could not be created (' + backupErrorText(err) + '), so nothing can be written. Nothing was changed.', true);
      if (repaint) repaint();
    });
  }

  function renderRecovery() {
    var p = pendingImport;
    renderRecoveryInto(p.recoveryBox, p.recovery, { download: downloadRecovery, changed: function () { importApply.disabled = !canApplyImport(); } });
  }

  function downloadRecovery() {
    var p = pendingImport;
    if (!p || importBusy) return;
    if (!p.recovery || p.recovery.state === undefined) p.recovery = { state: 'none' };
    takeRecovery(p.recovery, setImportStatus, function () { if (pendingImport === p) refreshImport(); });
  }

  /* ---- merge panel ---- */

  var DOUBT_TEXT = {
    titleOnly: 'Same title only — nothing else in common, so this may be a different book.',
    idCollision: 'Shares an id with a book here but nothing else — probably a different book.',
    contentOnly: 'Shares some identical chapter text, but not the title — it may only reuse a chapter.'
  };
  var TAG_LABEL = { 'this': 'here', 'new': 'new from file', alternate: 'other version', replaced: 'file’s version' };

  /* Plain text of a chapter for side-by-side reading. Parsed by DOMParser,
     which never runs scripts or loads images, then read back through
     textContent: manuscript HTML is never inserted into the page. */
  function chapterPlainText(html) {
    var doc = new DOMParser().parseFromString('<!doctype html><body>' + html, 'text/html');
    doc.querySelectorAll('script,style').forEach(function (n) { n.remove(); });
    doc.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,blockquote,div,br').forEach(function (n) { n.append('\n\n'); });
    return doc.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
  }

  var PREVIEW_CHARS = 6000;
  function previewPane(title, summary) {
    var pane = el('div', 'merge-pane');
    pane.appendChild(el('div', 'merge-pane-head', title + ' — ' + summary.words.toLocaleString() + ' words'));
    var text = chapterPlainText(summary.content);
    var cut = text.length > PREVIEW_CHARS;
    pane.appendChild(el('div', 'merge-text', cut ? text.slice(0, PREVIEW_CHARS) + '…' : (text || '(no text)')));
    if (cut) pane.appendChild(el('div', 'compare-sub', 'Showing the first ' + PREVIEW_CHARS.toLocaleString() + ' characters.'));
    return pane;
  }

  function mergeOptions(p) {
    return {
      now: Date.now(), label: p.label, makeId: uid,
      finalizeBook: function (b) { b.lastTotalWords = bookTotalWords(b); return b; }
    };
  }

  function decideBook(p, ri, value) {
    var parts = String(value).split(':');
    p.decisions.books[ri] = parts[0] === 'merge' ? { action: 'merge', target: Number(parts[1]) } : { action: parts[0] };
    refreshImport();
  }

  function renderMerge(p) {
    var box = p.mergeBox;
    var scroll = importBody.scrollTop;
    var active = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
    box.innerHTML = '';

    var plan = p.plan = RebelMerge.plan(p.analysis, p.decisions, mergeOptions(p));
    var t = plan.totals;

    box.appendChild(el('h3', 'compare-group-title', 'Combine the file into this library'));
    box.appendChild(el('p', 'compare-sub',
      'This changes this library; the file is never modified. To merge the other way, run this on the device that should hold the result. ' +
      'Where two versions of a chapter differ, neither is assumed newer — by default both are kept.'));

    var sum = el('div', 'merge-summary');
    if (plan.needsDecision.length) {
      sum.appendChild(el('p', 'compare-warning', plural(plan.needsDecision.length, 'book') +
        ' could be the same as a book here but the evidence is weak. Choose what to do with each; nothing is merged until you do.'));
    }
    plan.problems.forEach(function (m) { sum.appendChild(el('p', 'compare-warning', m)); });
    if (plan.noop && plan.ready) {
      sum.appendChild(el('p', null, 'Nothing to merge — everything in this file is already here.'));
    } else if (!plan.noop) {
      sum.appendChild(el('p', null, 'This merge will: combine ' + plural(t.booksMerged, 'book') + ', add ' + plural(t.booksAdded, 'new book') +
        '; add ' + plural(t.chaptersAdded, 'chapter') + ' to combined books, keep ' + plural(t.alternatesKept, 'other version') +
        ' of differing chapters; skip ' + plural(t.duplicatesSkipped + t.chaptersIdentical, 'chapter') + ' already here. Nothing is deleted.'));
      if (t.chaptersReplaced) {
        sum.appendChild(el('p', 'compare-warning', plural(t.chaptersReplaced, 'chapter') +
          ' here will be overwritten with the file’s version. The old text will exist only in your recovery file.'));
      }
    }
    if (plan.remaps.length) {
      sum.appendChild(el('p', 'compare-sub', plural(plan.remaps.length, 'id') + ' were already in use here and received new ones, so nothing was overwritten.'));
    }
    if (p.keptRemaps.length) {
      sum.appendChild(el('p', 'compare-sub', plural(p.keptRemaps.length, 'id') + ' in the file collided with each other and were renumbered.'));
    }
    box.appendChild(sum);

    var quiet = [];
    var ordered = plan.entries.filter(function (e) { return e.requested === null; })
      .concat(plan.entries.filter(function (e) {
        var changes = e.action === 'add' || (e.action === 'merge' && (e.counts.added || e.counts.alternates || e.counts.replaced));
        if (e.requested !== null && !changes) quiet.push(e);
        return e.requested !== null && changes;
      }));
    ordered.forEach(function (e) { box.appendChild(mergeCard(p, plan, e)); });

    if (quiet.length) {
      var q = document.createElement('details');
      q.className = 'import-report';
      q.appendChild(el('summary', null, plural(quiet.length, 'book') + ' already here — nothing to do'));
      quiet.slice(0, 200).forEach(function (e) {
        var why = e.action === 'merge' ? 'identical' : e.action === 'skip' && e.reason === 'alreadyHere' ? 'already in “' + p.analysis.leftSum[e.target].title + '”' : 'skipped';
        q.appendChild(el('div', 'compare-chapter', (e.title || 'Untitled') + ' — ' + why));
      });
      if (quiet.length > 200) q.appendChild(el('div', 'compare-sub', '…and ' + (quiet.length - 200) + ' more'));
      box.appendChild(q);
    }

    importBody.scrollTop = scroll;
    if (active) {
      var again = box.querySelector('[data-key="' + active + '"]');
      if (again) again.focus();
    }
  }

  function mergeCard(p, plan, e) {
    var a = p.analysis;
    var card = el('div', 'compare-pair merge-card' + (e.requested === null ? ' merge-undecided' : ''));
    var head = el('div', 'compare-pair-head');
    head.appendChild(el('span', 'compare-pair-title', e.title || 'Untitled'));
    head.appendChild(el('span', 'compare-sub', ' ' + plural(e.chapterCount, 'chapter') + ', ' + e.words.toLocaleString() + ' words in the file'));
    card.appendChild(head);

    if (e.reason && DOUBT_TEXT[e.reason]) {
      var other = a.leftSum[e.matchedLi];
      card.appendChild(el('div', 'compare-sub', DOUBT_TEXT[e.reason] + (other ? ' (Closest here: “' + (other.title || 'Untitled') + '”.)' : '')));
    }

    var sel = document.createElement('select');
    sel.className = 'merge-select';
    sel.dataset.key = 'book:' + e.ri;
    sel.setAttribute('aria-label', 'What to do with ' + (e.title || 'this book'));
    function opt(value, text, picked) {
      var o = document.createElement('option');
      o.value = value; o.textContent = text; if (picked) o.selected = true;
      sel.appendChild(o);
    }
    var current = e.requested === null ? '' : e.requested === 'merge' ? 'merge:' + e.target : e.requested;
    if (e.requested === null) opt('', 'Choose…', true);
    function leftOption(li) {
      var lb = a.leftSum[li];
      if (lb) opt('merge:' + li, 'Combine into “' + (lb.title || 'Untitled') + '” here (' + plural(lb.chapterCount, 'chapter') + ')', current === 'merge:' + li);
    }
    if (e.matchedLi !== null) leftOption(e.matchedLi);
    if (e.target !== null && e.target !== e.matchedLi && e.requested === 'merge') leftOption(e.target);
    opt('add', 'Add as a separate book', current === 'add');
    opt('skip', 'Skip this book', current === 'skip');
    // Hundreds of options per card would be heavy; the full list loads when it is opened.
    sel.addEventListener('focus', function () {
      if (sel.dataset.full) return;
      sel.dataset.full = '1';
      var held = sel.value;
      a.leftSum.forEach(function (lb, li) {
        if (li !== e.matchedLi && li !== e.target) leftOption(li);
      });
      sel.value = held;
    });
    sel.addEventListener('change', function () { decideBook(p, e.ri, sel.value); });
    card.appendChild(sel);

    if (e.action === 'skip' && e.reason === 'alreadyHere') {
      card.appendChild(el('div', 'compare-sub', 'Everything in this book is already in “' + a.leftSum[e.target].title + '”, so nothing would be added.'));
    }
    if (e.action === 'merge') card.appendChild(mergeChapters(p, e));
    return card;
  }

  function mergeChapters(p, e) {
    var a = p.analysis;
    var box = el('div', 'compare-chapters');
    var rows = e.rows.filter(function (r) { return r.state !== 'identical'; });
    box.appendChild(el('div', 'compare-sub',
      e.counts.identical + ' chapter' + (e.counts.identical === 1 ? '' : 's') + ' already here and identical' +
      (e.counts.duplicates ? ' · ' + e.counts.duplicates + ' with text already here under another title' : '')));

    rows.forEach(function (r) {
      var key = e.ri + ':' + r.right.index;
      var line = el('div', 'merge-row');
      var name = r.right.title || 'Untitled chapter';

      if (r.state === 'duplicate') {
        line.appendChild(el('span', 'compare-chapter-state', 'duplicate'));
        line.appendChild(el('span', 'compare-chapter-name', name));
        line.appendChild(el('span', 'compare-sub', ' — same text as “' + (r.dupOf.c.title || 'Untitled') + '”, skipped'));
        box.appendChild(line);
        return;
      }
      if (r.state === 'onlyFile') {
        var lab = el('label', 'merge-check');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = r.choice === 'include';
        cb.dataset.key = 'ch:' + key;
        cb.addEventListener('change', function () { p.decisions.chapters[key] = cb.checked ? 'include' : 'skip'; refreshImport(); });
        lab.appendChild(cb);
        lab.appendChild(document.createTextNode(' Add “' + name + '”'));
        line.appendChild(lab);
        line.appendChild(el('span', 'compare-sub', ' — ' + r.right.words.toLocaleString() + ' words, only in the file' +
          (r.elsewhere ? ' · same text as “' + (r.elsewhere.chapter || 'Untitled') + '” in “' + r.elsewhere.book + '”' : '')));
        box.appendChild(line);
        return;
      }

      // differs
      line.appendChild(el('span', 'compare-chapter-state', 'differs'));
      line.appendChild(el('span', 'compare-chapter-name', name));
      line.appendChild(el('span', 'compare-sub', ' — here ' + r.left.words.toLocaleString() + ' words, file ' + r.right.words.toLocaleString() + ' words'));
      var pick = document.createElement('select');
      pick.className = 'merge-select';
      pick.dataset.key = 'ch:' + key;
      pick.setAttribute('aria-label', 'Which version of ' + name);
      [['both', 'Keep both versions'], ['this', 'Keep the version here'], ['file', 'Use the file’s version (overwrites here)']].forEach(function (o) {
        var op = document.createElement('option');
        op.value = o[0]; op.textContent = o[1]; op.selected = r.choice === o[0];
        pick.appendChild(op);
      });
      pick.addEventListener('change', function () { p.decisions.chapters[key] = pick.value; refreshImport(); });
      line.appendChild(pick);

      var cmpKey = 'cmp:' + key;
      var tog = el('button', 'btn btn-small', p.open[cmpKey] ? 'Hide text' : 'Compare text');
      tog.type = 'button';
      tog.dataset.key = cmpKey;
      tog.addEventListener('click', function () { p.open[cmpKey] = !p.open[cmpKey]; refreshImport(); });
      line.appendChild(tog);
      if (p.open[cmpKey]) {
        var grid = el('div', 'merge-sidebyside');
        grid.appendChild(previewPane('Here: ' + (r.left.title || 'Untitled'), r.left));
        grid.appendChild(previewPane('File: ' + (r.right.title || 'Untitled'), r.right));
        line.appendChild(grid);
      }
      box.appendChild(line);
    });

    var det = document.createElement('details');
    det.className = 'merge-order';
    var changed = e.counts.added + e.counts.alternates + e.counts.replaced;
    det.open = p.open['ord:' + e.ri] !== undefined ? p.open['ord:' + e.ri] : (changed > 0 && e.order.length <= 40);
    det.addEventListener('toggle', function () { p.open['ord:' + e.ri] = det.open; });
    det.appendChild(el('summary', null, 'Merged chapter order — ' + plural(e.order.length, 'chapter') + ' (was ' + a.leftSum[e.target].chapterCount + ')'));
    var ol = el('ol', 'merge-order-list');
    e.order.slice(0, 300).forEach(function (o) {
      var li = el('li', 'merge-order-' + o.tag);
      li.appendChild(document.createTextNode((o.title || 'Untitled chapter') + ' '));
      li.appendChild(el('span', 'merge-tag merge-tag-' + o.tag, TAG_LABEL[o.tag]));
      ol.appendChild(li);
    });
    det.appendChild(ol);
    if (e.order.length > 300) det.appendChild(el('div', 'compare-sub', '…and ' + (e.order.length - 300) + ' more'));
    box.appendChild(det);
    return box;
  }

  /* ---- restore panel ---- */

  function renderRestore(p) {
    var box = p.restoreBox;
    box.innerHTML = '';
    box.appendChild(el('h3', 'compare-group-title', 'Replace this library with the file’s'));
    var v = p.validation;
    if (!v.ok) {
      box.appendChild(el('p', 'compare-warning', 'This file cannot be restored. It was checked before anything was touched, and nothing was changed:'));
      var ul = el('ul', 'import-titles');
      v.errors.forEach(function (m) { ul.appendChild(el('li', null, m)); });
      box.appendChild(ul);
      return;
    }
    var kept = keptBooks(p);
    var words = kept.reduce(function (n, b) { return n + (b.lastTotalWords || 0); }, 0);
    var hereWords = db.books.reduce(function (n, b) { return n + (b.lastTotalWords || 0); }, 0);
    box.appendChild(el('p', null, 'The file passed validation: ' + plural(kept.length, 'book') + ', ' +
      plural(v.chapters, 'chapter') + ', about ' + words.toLocaleString() + ' words. Book and chapter ids are kept as they are in the file.'));
    if (needsRecovery()) {
      box.appendChild(el('p', 'compare-warning', 'This will remove all ' + plural(db.books.length, 'book') + ' (about ' + hereWords.toLocaleString() +
        ' words) now in this library and put the file’s books in their place. The current library will exist only in your recovery file.'));
      box.appendChild(el('p', 'compare-sub', 'Settings such as the theme stay as they are on this device.'));
    }
    if (p.keptRemaps.length) {
      box.appendChild(el('p', 'compare-sub', plural(p.keptRemaps.length, 'id') + ' in the file collided with each other and were renumbered.'));
    }
    var ids = kept.slice(0, 12);
    var tl = el('ul', 'import-titles');
    ids.forEach(function (b) { tl.appendChild(el('li', null, b.title)); });
    box.appendChild(tl);
    if (kept.length > 12) box.appendChild(el('div', 'compare-sub', '…and ' + (kept.length - 12) + ' more'));

    if (needsRecovery()) {
      var label = el('label', 'import-confirm');
      label.appendChild(document.createTextNode('To confirm, type REPLACE: '));
      var input = document.createElement('input');
      input.type = 'text';
      input.className = 'import-typed';
      input.value = p.typed;
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('autocapitalize', 'off');
      input.dataset.key = 'typed';
      input.addEventListener('input', function () { p.typed = input.value; importApply.disabled = !canApplyImport(); });
      label.appendChild(input);
      box.appendChild(label);
    }
  }

  function openImportDialog(fileName, books, parsed, extra) {
    var rawList = parsed ? rawListFromJSON(parsed) : null;
    var p = pendingImport = {
      fileName: fileName,
      label: fileName.replace(/\.[^.]+$/, '') || 'the file',
      books: books,
      rawList: rawList,
      mode: 'copies',
      picked: books.map(function () { return false; }), // every box starts unchecked
      recovery: { state: 'none' },
      decisions: { books: {}, chapters: {} },
      open: {}, typed: '',
      stamp: libraryStamp(),
      analysis: null, plan: null, validation: null, kept: null, keptRemaps: []
    };
    var ig = extra && extra.integrity;
    // A backup whose checksums do not match must not replace the library: copies and merging still show the person
    // exactly what is in it, but "Restore entire library" is withdrawn (D-024).
    p.integrityBad = !!(ig && ig.problems && ig.problems.length);
    resetImportChrome();
    importBody.innerHTML = '';
    setImportStatus('');
    importBusy = false;
    importCancel.disabled = false;
    $('#import-title').textContent = 'Import from ' + fileName;

    importBody.appendChild(el('p', 'compare-note',
      plural(books.length, 'book') + ' found. Nothing is written until you confirm below.'));
    if (ig) {
      if (ig.set && ig.set.parts > 1) importBody.appendChild(el('p', 'compare-sub', 'These ' + ig.set.parts + ' files are one backup set: ' + plural(ig.books, 'book') + ' in all, put together in part order.'));
      if (p.integrityBad) {
        importBody.appendChild(el('p', 'compare-warning', 'Checksum problem: ' + ig.problems.slice(0, 5).join(' ') +
          (ig.problems.length > 5 ? ' …and ' + (ig.problems.length - 5) + ' more.' : '') +
          ' The file was changed or damaged after it was made, so “Restore entire library” is not offered. You can still look at what it holds, import copies of books you can open, or merge.'));
      } else if (ig.hasIntegrity) {
        importBody.appendChild(el('p', 'compare-sub', 'Checked: ' + (ig.verified === 1 ? 'the book matches its checksum' : 'every one of the ' + ig.verified + ' books matches its checksum') + '.'));
      } else {
        importBody.appendChild(el('p', 'compare-sub', 'The structure was checked. This backup was made before checksums were added, so its contents cannot be compared with a checksum.'));
      }
    }
    if (extra && extra.dupNote) {
      importBody.appendChild(el('p', 'compare-warning', extra.dupNote + ' It is only added again if you import it here, and then as a separate new book; nothing already in your library is changed.'));
    }

    // The analysis feeds both the comparison shown here and the merge. A failure
    // there must not block a plain import.
    if (rawList && db.books.length) {
      try {
        p.analysis = RebelMerge.analyze(db, { books: keptBooks(p) }, { leftName: 'This device', rightName: fileName });
        var details = document.createElement('details');
        details.className = 'import-report';
        details.open = true;
        details.appendChild(el('summary', null, 'How this file relates to your library'));
        var holder = el('div', 'import-report-body');
        renderCompareReport(p.analysis.report, holder);
        details.appendChild(holder);
        importBody.appendChild(details);
      } catch (e) {
        p.analysis = null;
        importBody.appendChild(el('p', 'compare-sub', 'The comparison could not be produced (' + e.message + '). Merging is unavailable; a plain import is unaffected.'));
      }
    }
    if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.books)) p.validation = RebelMerge.validateBackup(parsed);

    var modes = [['copies', 'Import as copies', books.length > 1 ? 'Add every book in the file as a new copy.' : 'Add it as a new book.']];
    if (books.length > 1) modes.push(['selected', 'Import selected books', 'Choose which books to add as new copies.']);
    if (p.analysis) modes.push(['merge', 'Merge into this library', 'Combine matching books chapter by chapter, keeping every version you choose to keep.']);
    if (p.validation && !p.integrityBad) modes.push(['restore', 'Restore entire library', 'Replace this library with the file’s. Needs a recovery file and a typed confirmation.']);

    if (modes.length > 1) {
      var modeBox = el('div', 'import-section');
      modeBox.appendChild(el('h3', 'compare-group-title', 'How to import'));
      modes.forEach(function (m) {
        var label = el('label', 'import-mode');
        var radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'import-mode';
        radio.value = m[0];
        radio.checked = m[0] === p.mode;
        radio.addEventListener('change', function () { p.mode = m[0]; setImportStatus(''); refreshImport(); });
        label.appendChild(radio);
        label.appendChild(el('strong', null, ' ' + m[1]));
        label.appendChild(el('span', 'compare-sub', ' — ' + m[2]));
        modeBox.appendChild(label);
      });
      importBody.appendChild(modeBox);
    }

    p.listBox = el('div', 'import-section');
    if (books.length > 1) {
      var tools = el('div', 'import-recovery-row');
      [['Select all', true], ['Clear', false]].forEach(function (t) {
        var b = el('button', 'btn btn-small', t[0]);
        b.type = 'button';
        b.addEventListener('click', function () {
          p.picked = p.picked.map(function () { return t[1]; });
          p.listBox.querySelectorAll('input[type=checkbox]').forEach(function (c) { c.checked = t[1]; });
          refreshImport();
        });
        tools.appendChild(b);
      });
      p.listBox.appendChild(tools);
      books.forEach(function (b, i) {
        var label = el('label', 'import-pick');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.addEventListener('change', function () { p.picked[i] = cb.checked; refreshImport(); });
        label.appendChild(cb);
        label.appendChild(el('span', null, ' ' + b.title));
        label.appendChild(el('span', 'compare-sub', ' — ' + plural(b.chapters.length, 'chapter') +
          ', ' + bookTotalWords(b).toLocaleString() + ' words'));
        p.listBox.appendChild(label);
      });
    }
    importBody.appendChild(p.listBox);

    p.mergeBox = el('div', 'import-section');
    importBody.appendChild(p.mergeBox);
    p.restoreBox = el('div', 'import-section');
    importBody.appendChild(p.restoreBox);

    var prev = el('div', 'import-section');
    prev.appendChild(el('h3', 'compare-group-title', 'What will happen'));
    p.preview = el('div');
    prev.appendChild(p.preview);
    importBody.appendChild(prev);

    p.sizeBox = el('div');
    importBody.appendChild(p.sizeBox);

    p.recoveryBox = el('div', 'import-section');
    importBody.appendChild(p.recoveryBox);

    refreshImport();
    importModal.hidden = false;
    importBody.scrollTop = 0;   // a new screen starts at its top, not where the last one was scrolled
  }

  function closeImportDialog() {
    if (importBusy) return;
    if (pendingImport) { stopRecoveryBuild(pendingImport.recovery); if (pendingImport.session) stopRecoveryBuild(pendingImport.session.gate); }
    importModal.hidden = true;
    importBody.innerHTML = '';
    pendingImport = null;
  }

  /* Replace the book list so that storage and memory change together or not
     at all. build() receives the current books and returns the next list. The
     candidate library is written first; memory is updated only after the
     transaction's oncomplete. Queued behind earlier saves so it never overlaps
     one, and unlike persist() it reports failure to the caller instead of
     swallowing it. */
  function commitBooks(build) {
    var result = writeChain.then(function () {
      var next = {};
      Object.keys(db).forEach(function (k) { next[k] = db[k]; });
      next.books = build(db.books);
      return backend.save(next).then(function () {
        db.books.length = 0;
        next.books.forEach(function (b) { db.books.push(b); });
      });
    });
    writeChain = result.catch(function () { /* the caller handles it; keep the queue alive */ });
    inflight++; refreshSaveStatus();                    // a library-wide write is a write: the editor's label must not say "Saved" meanwhile
    var settled = function () { inflight--; refreshSaveStatus(); };
    result.then(settled, settled);
    return result;
  }

  function applyImport() {
    var p = pendingImport;
    if (!p || importBusy || !canApplyImport()) return;
    if (p.setup) { applySetup(p); return; }
    if (p.resume) { applyResume(p); return; }
    if (p.rollback) { applyRollback(p); return; }
    if (p.session) {
      if (p.reconciliation) { var rec = RebelBatch.journalRecord(p.session); endSession(p.session); openRollback(rec); return; }
      applySession(p);
      return;
    }

    if (needsRecovery()) {
      if (libraryStamp() !== p.recovery.stamp) {
        p.recovery = { state: 'none' };
        setImportStatus('Your library changed after the recovery file was made, so that file no longer matches. Download a fresh one.', true);
        refreshImport();
        return;
      }
    }
    if ((p.mode === 'merge' || p.mode === 'restore') && libraryStamp() !== p.stamp) {
      setImportStatus('Your library changed while this window was open. Close it and open the file again, so the preview matches what is here now.', true);
      return;
    }

    var build, done;
    if (p.mode === 'merge') {
      var plan = p.plan, t = plan.totals;
      build = function () { return plan.result.books; };
      done = 'Merged: ' + plural(t.booksMerged, 'book') + ' combined, ' + plural(t.booksAdded, 'book') + ' added, ' +
        plural(t.chaptersAdded, 'chapter') + ' added, ' + plural(t.alternatesKept, 'other version') + ' kept.';
    } else if (p.mode === 'restore') {
      var restored = keptBooks(p);
      build = function () { return restored.slice(); };
      done = 'Restored ' + plural(restored.length, 'book') + '.';
    } else {
      var chosen = chosenImportBooks();
      build = function (current) { return current.concat(chosen); };
      done = 'Imported ' + plural(chosen.length, 'book') + '.';
    }

    flushSave();
    importBusy = true;
    importApply.disabled = true;
    importCancel.disabled = true;
    setImportStatus('Saving…');

    var groups = null, saved = 0, total = 0;
    if (backend.name === 'v2' && (p.mode === 'copies' || p.mode === 'selected' || (p.mode === 'restore' && !db.books.length))) {
      // D-024: one transaction holding hundreds of megabytes can be refused by the browser (headless Chromium fails
      // with "Failed to write blobs" at about 640 MB). Adding books never changes the ones already here, so a large
      // addition is saved in several transactions, each complete or not at all; if one fails, the books before it
      // stay saved and the message says exactly how many. Replacing a library that has books in it stays one transaction.
      var list = p.mode === 'restore' ? keptBooks(p) : chosenImportBooks();
      total = list.length;
      groups = groupBooksByBytes(list, TX_BYTES);
      if (groups.length < 2) groups = null;
    }
    var run;
    if (groups) {
      run = groups.reduce(function (chain, group, k) {
        return chain.then(function () {
          setImportStatus('Saving… ' + (k + 1) + ' of ' + groups.length + ' parts (' + saved + ' of ' + total + ' books so far)');
          return commitBooks(function (current) { return current.concat(group); }).then(function () { saved += group.length; });
        });
      }, Promise.resolve());
    } else run = commitBooks(build);

    run.then(function () {
      importBusy = false;
      closeImportDialog();
      renderLibrary();
      alert(done);
    }, function (err) {
      importBusy = false;
      importCancel.disabled = false;
      var rec = p.recovery.state === 'confirmed' ? ' The recovery file you saved, ' + p.recovery.filename +
        ', is a complete copy of the library from before this attempt.' : '';
      if (saved > 0) {
        // Some parts are saved and stay saved; nothing that was here before has been changed. Applying again would add
        // those books a second time, so this window is finished: close it and import the books that are missing.
        p.partial = true;
        renderLibrary();
        setImportStatus('Only part of this was saved (' + describeWriteError(err) + '). ' + plural(saved, 'book') + ' of ' + total +
          ' were added and are safe; the rest were not added. Nothing that was already here was changed. Close this window, then use “Import selected books” to add the rest.' + rec, true);
      } else {
        var big = (p.mode === 'merge' || p.mode === 'restore') && estimateLibraryBytes(nextLibraryBooks(p)) > TX_BYTES;
        setImportStatus('This could not be saved (' + describeWriteError(err) + '). ' +
          'Nothing was changed: your library is exactly as it was.' + rec +
          (big ? ' A library this large can be refused by the browser when it is replaced in one piece. “Import as copies” saves in several parts and can be used instead; so can restoring into an empty library.' : ''), true);
      }
      importApply.disabled = !canApplyImport();
    });
  }

  /* Books in order, grouped so that each group's text is at most `limit` characters (a book is never split). */
  var TX_BYTES = 96 * 1048576;
  function groupBooksByBytes(books, limit) {
    var groups = [], cur = [], size = 0;
    books.forEach(function (b) {
      var n = estimateLibraryBytes([b]);
      if (cur.length && size + n > limit) { groups.push(cur); cur = []; size = 0; }
      cur.push(b); size += n;
    });
    if (cur.length) groups.push(cur);
    return groups;
  }

  /* Closing a file list before it is saved discards this batch's conversions (they were only ever in memory);
     batches already saved stay saved, and the final accounting says so. */
  function cancelImport() {
    var p = pendingImport;
    if (importBusy) return;
    if (p && p.setup) { endSession(p.session); closeImportDialog(); return; }
    if (p && p.session && !p.reconciliation) {
      var s = p.session;
      closeImportDialog();
      revertUnsaved(s);
      if (s.saved > 0) showReconciliation(s); else endSession(s);
      return;
    }
    if (p && p.session) endSession(p.session);
    closeImportDialog();
  }

  importApply.addEventListener('click', applyImport);
  importCancel.addEventListener('click', cancelImport);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !importModal.hidden) cancelImport();
  });

  /* ---------------- Library comparison (read only) ----------------
     Phase 2.1: report how this library relates to a backup file. It writes
     nothing. Merging is a later, separate step with its own safeguards. */

  var compareModal = $('#compare-modal');
  var compareBody = $('#compare-body');
  var lastReport = null;

  $('#btn-compare').addEventListener('click', function () { $('#compare-file').click(); });
  // Closing the dialog lets go of the report and what was drawn from it; "Save report" is a button of this dialog, so
  // nothing that can still be asked for needs it.
  function closeCompare() { compareModal.hidden = true; lastReport = null; compareBody.innerHTML = ''; }
  $('#compare-close').addEventListener('click', closeCompare);
  compareModal.addEventListener('mousedown', function (e) {
    if (e.target === compareModal) closeCompare();
  });

  $('#compare-file').addEventListener('change', function () {
    var picked = Array.prototype.slice.call(this.files || []).sort(naturalByName);
    this.value = '';
    if (!picked.length) return;
    var label = picked.length > 1 ? 'Backup set of ' + picked.length + ' files' : picked[0].name;
    var ui = openReadProgress('Reading ' + label);
    loadBackupFiles(picked, ui).then(function (res) {
      closeReadProgress();
      var other = res.parsed;
      if (!other || (!Array.isArray(other.books) && !Array.isArray(other))) {
        alert('"' + label + '" does not contain a library to compare.');
        return;
      }
      try {
        // The engine's report carries every chapter of both sides (it compares text), which for the file's side is a
        // second copy of the manuscripts. Nothing on screen or in "Save report" uses it, so only the content-free copy is
        // kept, and the file's books are let go as soon as the comparison is done (D-026 L0: they used to stay for the
        // life of the page).
        lastReport = stripReportContent(RebelCompare.compareLibraries(db, other, { leftName: 'This device', rightName: label }));
      } catch (e) {
        alert('Could not compare that file: ' + e.message);
        return;
      } finally {
        other = null; res = null;
      }
      renderCompareReport(lastReport);
      compareModal.hidden = false;
    }, function (err) {
      closeReadProgress();
      if (err && err.code === 'cancelled') return;
      if (err && err.code === 'no-books') { alert('"' + ((err && err.fileName) || label) + '" does not contain a library to compare.'); return; }
      if (err && err.code === 'set') { alert(err.message); return; }
      alert('"' + ((err && err.fileName) || label) + '" is not readable as a backup file (' + (err && err.message) + ').');
    });
  });

  $('#compare-save').addEventListener('click', function () {
    if (!lastReport) return;
    var text;
    try { text = JSON.stringify(lastReport, null, 2); }
    catch (e) { alert('The comparison report could not be saved (' + e.message + ').'); return; }
    download('library-comparison-' + todayKey() + '.json', 'application/json', text);
  });

  /* The report holds whole chapters for comparison; a saved copy does not
     need the manuscripts themselves. */
  function stripReportContent(report) {
    // A copy built by walking the report, rather than a stringify/parse round trip of text that still holds
    // every chapter: a large library's report would hit the string limit before the content was dropped.
    function copy(v) {
      if (Array.isArray(v)) return v.map(copy);
      if (v && typeof v === 'object') {
        var o = {};
        Object.keys(v).forEach(function (k) { if (k !== 'content') o[k] = copy(v[k]); });
        return o;
      }
      return v;
    }
    return copy(report);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  var RELATION_LABEL = {
    identical: 'Identical',
    divergent: 'Both sides edited',
    leftHasMore: 'This device has more',
    rightHasMore: 'The file has more'
  };

  function renderCompareReport(report, target) {
    var out = target || compareBody;
    out.innerHTML = '';

    var head = el('div', 'compare-summary');
    head.appendChild(el('p', null,
      report.totals.left.books + ' books here (' + report.totals.left.words.toLocaleString() + ' words) · ' +
      report.totals.right.books + ' in the file (' + report.totals.right.words.toLocaleString() + ' words)'));
    var s = report.summary;
    head.appendChild(el('p', 'compare-counts',
      s.identicalBooks + ' identical · ' + s.divergentBooks + ' edited on both sides · ' +
      (s.leftHasMore + s.rightHasMore) + ' one side ahead · ' +
      s.booksOnlyLeft + ' only here · ' + s.booksOnlyRight + ' only in the file'));
    out.appendChild(head);

    if (s.divergentBooks) {
      out.appendChild(el('p', 'compare-warning',
        'Where both sides changed, neither is assumed to be the newer one — there is no shared history to tell them apart. Both versions are listed for you to judge.'));
    }

    report.pairs.forEach(function (pair) { out.appendChild(pairRow(pair)); });

    if (report.leftOnly.length) out.appendChild(onlyList('Only on this device', report.leftOnly));
    if (report.rightOnly.length) out.appendChild(onlyList('Only in the file', report.rightOnly));

    if (report.sharedSources.length) {
      var box = el('div', 'compare-group');
      box.appendChild(el('h3', 'compare-group-title', 'Same source cited on both sides (' + report.sharedSources.length + ')'));
      report.sharedSources.slice(0, 40).forEach(function (entry) {
        var row = el('div', 'compare-source');
        row.appendChild(el('div', 'compare-source-id', entry.url));
        row.appendChild(el('div', 'compare-sub',
          'here: ' + entry.left.map(function (x) { return x.book + ' › ' + (x.chapter || 'untitled'); }).join(', ') +
          '  ·  file: ' + entry.right.map(function (x) { return x.book + ' › ' + (x.chapter || 'untitled'); }).join(', ')));
        box.appendChild(row);
      });
      out.appendChild(box);
    }

    var issues = report.issues;
    var issueCount = issues.emptyBooks.length + issues.untitledBooks.length +
      issues.emptyChapters.length + issues.untitledChapters.length + issues.idCollisions.length;
    if (issueCount) {
      var ibox = el('div', 'compare-group');
      ibox.appendChild(el('h3', 'compare-group-title', 'Records worth a look (' + issueCount + ')'));
      function line(label, list) {
        if (list.length) ibox.appendChild(el('div', 'compare-sub', label + ': ' + list.length));
      }
      line('Empty books', issues.emptyBooks);
      line('Untitled books', issues.untitledBooks);
      line('Empty chapters', issues.emptyChapters);
      line('Untitled chapters', issues.untitledChapters);
      if (issues.idCollisions.length) {
        ibox.appendChild(el('div', 'compare-sub',
          'Same id used for different books: ' + issues.idCollisions.length + ' (a merge would have to renumber these)'));
      }
      out.appendChild(ibox);
    }

    if (!report.pairs.length && !report.leftOnly.length && !report.rightOnly.length) {
      out.appendChild(el('p', 'compare-sub', 'Both libraries are empty.'));
    }
  }

  function pairRow(pair) {
    var row = el('div', 'compare-pair compare-' + pair.relation);

    var header = el('div', 'compare-pair-head');
    header.appendChild(el('span', 'compare-badge', RELATION_LABEL[pair.relation] || pair.relation));
    if (pair.confidence !== 'high') {
      header.appendChild(el('span', 'compare-badge compare-badge-' + pair.confidence,
        pair.confidence === 'weak' ? 'weak match — title only' : 'matched by content'));
    }
    header.appendChild(el('span', 'compare-pair-title', pair.left.title || 'Untitled'));
    if (pair.right.title && pair.right.title !== pair.left.title) {
      header.appendChild(el('span', 'compare-sub', ' / in file: ' + pair.right.title));
    }
    row.appendChild(header);

    row.appendChild(el('div', 'compare-sub',
      pair.counts.identical + ' identical · ' + pair.counts.differs + ' differ · ' +
      pair.counts.onlyLeft + ' only here · ' + pair.counts.onlyRight + ' only in the file' +
      (pair.counts.moved ? ' · ' + pair.counts.moved + ' moved' : '')));

    var notable = pair.chapters.filter(function (c) { return c.relation !== 'identical'; });
    if (notable.length) {
      var list = el('div', 'compare-chapters');
      notable.slice(0, 12).forEach(function (c) {
        var line = el('div', 'compare-chapter');
        var which = c.relation === 'onlyLeft' ? 'only here'
                  : c.relation === 'onlyRight' ? 'only in the file'
                  : 'differs';
        line.appendChild(el('span', 'compare-chapter-state', which));
        var side = c.left || c.right;
        line.appendChild(el('span', 'compare-chapter-name', side.title || 'Untitled chapter'));
        if (c.relation === 'differs') {
          line.appendChild(el('span', 'compare-sub',
            ' — here ' + c.left.words.toLocaleString() + ' words, file ' + c.right.words.toLocaleString() + ' words'));
        } else {
          line.appendChild(el('span', 'compare-sub', ' — ' + side.words.toLocaleString() + ' words'));
        }
        list.appendChild(line);
      });
      if (notable.length > 12) list.appendChild(el('div', 'compare-sub', '…and ' + (notable.length - 12) + ' more'));
      row.appendChild(list);
    }
    return row;
  }

  function onlyList(title, books) {
    var box = el('div', 'compare-group');
    box.appendChild(el('h3', 'compare-group-title', title + ' (' + books.length + ')'));
    books.slice(0, 30).forEach(function (b) {
      box.appendChild(el('div', 'compare-chapter',
        (b.title || 'Untitled') + ' — ' + b.chapterCount + ' chapters, ' + b.words.toLocaleString() + ' words'));
    });
    if (books.length > 30) box.appendChild(el('div', 'compare-sub', '…and ' + (books.length - 30) + ' more'));
    return box;
  }

  /* ---------------- Wiring ---------------- */

  $('#btn-add-chapter').addEventListener('click', addChapter);
  $('#btn-sidebar-toggle').addEventListener('click', function () {
    viewEditor.classList.toggle('sidebar-open');
  });
  $('#btn-sidebar-close').addEventListener('click', closeSidebar);
  $('#sidebar-scrim').addEventListener('click', closeSidebar);
  $('#btn-back').addEventListener('click', function () { location.hash = '#/'; });
  $('#btn-theme').addEventListener('click', toggleTheme);
  $('#btn-theme-lib').addEventListener('click', toggleTheme);

  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', flushSave);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushSave();
  });

  // Default paragraph separator so plain typing produces <p> blocks.
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) { /* unsupported */ }

  // Offline support: service workers need http(s); file:// already works offline.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    // The cached copy is served first, so a page opened before an update shows
    // the old version. When a newer worker takes over, pick up its files right
    // away rather than leaving the reader on a stale build.
    var hadController = !!navigator.serviceWorker.controller;
    var reloading = false;

    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloading) return; // first install: nothing stale to replace
      reloading = true;
      try { flushSave(); } catch (e) { /* nothing open to save */ }
      location.reload();
    });

    navigator.serviceWorker.register('sw.js').then(function (reg) {
      reg.update();
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') reg.update();
      });
    }).catch(function () { /* offline install is best-effort */ });
  }

  /* ---------------- Staged restore (D-025 P2, D-027) ----------------
     Only with ?staged=1 on this page load (never remembered), and only in the new storage. The dialog walks one operation:
     choose the backup, see the plan (read-only), approve creating a staged copy, watch it staged and verified from storage,
     then decide: activate, keep it for later, or discard it. Nothing replaces or deletes the library in use until the typed
     confirmation at the end, and nothing is ever deleted afterwards. The engine is js/staged.js. */

  var STAGED = /[?&]staged=1(&|$)/.test(location.search) && !!window.RebelStaged;
  var stagedModal = $('#staged-modal'), stagedBody = $('#staged-body'), stagedStatus = $('#staged-status'), stagedActions = $('#staged-actions');
  var staged = { view: '', plan: null, files: null, job: null, recovery: { state: 'none' }, typed: '', busy: false, hold: null, preflight: null, report: null, names: '' };

  function stagedSay(text, bad) { stagedStatus.textContent = text || ''; stagedStatus.className = 'import-status' + (bad ? ' import-status-bad' : ''); }
  function stagedButtons(list) {
    stagedActions.innerHTML = '';
    stagedActions.appendChild(el('span', 'modal-spacer'));
    list.forEach(function (b) {
      var btn = el('button', 'btn' + (b.cls ? ' ' + b.cls : ''), b.label);
      btn.type = 'button'; if (b.id) btn.id = b.id; btn.disabled = !!b.disabled;
      btn.addEventListener('click', b.run);
      stagedActions.appendChild(btn);
    });
  }
  function stagedShow(title, view) {
    $('#staged-title').textContent = title; staged.view = view; stagedBody.innerHTML = ''; stagedSay('');
    stagedModal.hidden = false; stagedBody.scrollTop = 0;
  }
  function stagedClose() { if (staged.busy) return; stagedModal.hidden = true; stagedBody.innerHTML = ''; }
  function stagedProgress(text) {
    var bar = el('div', 'goal-bar'), fill = el('div', 'goal-fill'); bar.setAttribute('role', 'progressbar'); bar.appendChild(fill); bar.id = 'staged-bar'; fill.id = 'staged-fill';
    var st = el('p', 'auto-state', text); st.id = 'staged-state'; st.setAttribute('role', 'status');
    stagedBody.appendChild(bar); stagedBody.appendChild(st);
    return function (frac, t) { fill.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%'; if (t) st.textContent = t; };
  }
  function stagedError(err) { return err && err.message ? err.message : (err && err.name) || 'an error'; }

  /* This tab may not write while an operation runs: its saves wait behind the operation (D-027 §6). */
  function stagedHold() {
    var rel, gate = new Promise(function (r) { rel = r; }), before = writeChain;
    writeChain = before.then(function () { return gate; });
    return { ready: before.catch(function () { /* a failed earlier save is reported by itself */ }), release: rel };
  }

  /* ---- the menu ---- */
  function stagedMenu() {
    stagedShow('Staged restore (experimental)', 'menu');
    if (backend.name !== 'v2' && backend.name !== 'blocked') {
      stagedBody.appendChild(el('p', 'compare-warning', 'Staged restore works only on the new storage (this page was opened without ?storage=v2, or this browser’s library lives in the original storage). Nothing was changed.'));
      stagedButtons([{ label: 'Close', run: stagedClose }]);
      return;
    }
    stagedBody.appendChild(el('p', 'compare-note', 'A staged restore builds the backup as a separate, verified copy first. The library you are using stays exactly as it is, and stays active, until you approve the switch at the end. Nothing is deleted.'));
    stagedBody.appendChild(el('p', 'compare-sub', 'This is the new storage only, and only in a test profile for now. Your recovery file stays the safety net: it is a download, independent of this browser’s storage.'));
    var finder = el('div', 'import-section');
    stagedBody.appendChild(finder);
    RebelStaged.libraries().then(function (r) {
      var ops = RebelStaged.recoveryActions(r.inspect);
      if (ops.length) { var w = el('p', 'compare-warning', ops.map(function (o) { return o.message; }).join(' ')); w.id = 'staged-found'; finder.appendChild(w); }
    }, function () { /* a failed look says nothing */ });
    var list = [{ label: 'Close', run: stagedClose }, { label: 'Libraries on this device…', id: 'staged-libraries', run: stagedLibraries }];
    list.push({ label: 'Review an unfinished operation…', id: 'staged-recover', run: stagedRecovery });
    list.push({ label: 'Choose a backup to restore…', id: 'staged-choose', cls: 'btn-primary', run: function () { stagedChoose(); } });
    stagedButtons(list);
  }

  /* ---- choose and plan ---- */
  function stagedChoose() {
    stagedShow('Staged restore: choose the backup', 'choose');
    stagedBody.appendChild(el('p', null, 'Choose a backup file made by “Backup all”, or every file of a backup set together. It is read one book at a time and checked against its own checksums. Nothing is written yet.'));
    var input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.accept = '.json,application/json'; input.id = 'staged-file';
    input.addEventListener('change', function () { var f = Array.prototype.slice.call(input.files || []).sort(naturalByName); input.value = ''; if (f.length) stagedPlan(f); });
    stagedBody.appendChild(input);
    stagedButtons([{ label: 'Back', run: stagedMenu }]);
  }

  function stagedPlan(files) {
    var empty = files.filter(function (f) { return f.size === 0; })[0];
    if (empty) { stagedSay('“' + empty.name + '” is empty — there was nothing to restore.', true); return; }
    staged.busy = true; staged.files = files; staged.plan = null; staged.recovery = { state: 'none' }; staged.typed = '';
    stagedShow('Reading the backup', 'planning');
    var set = stagedProgress('Reading…'), cancelled = false;
    stagedButtons([{ label: 'Cancel', id: 'staged-cancel', run: function () { cancelled = true; stagedSay('Stopping…'); } }]);
    RebelStaged.plan(files, { uid: uid, cancelled: function () { return cancelled; }, onProgress: function (p) {
      var f = (p.fileIndex + (p.phase === 'scanning' ? 0.3 * p.done / p.total : 0.3 + 0.7 * p.done / p.total)) / p.files;
      set(f, (p.files > 1 ? 'File ' + (p.fileIndex + 1) + ' of ' + p.files + ': ' : '') + p.name + (p.phase === 'scanning' ? ' · scanning…' : ' · checking book ' + p.done + ' of ' + p.total + '…'));
    } }).then(function (plan) {
      staged.busy = false; staged.plan = plan; staged.names = files.length > 1 ? files.length + ' files' : files[0].name;
      stagedViewPlan();
    }, function (err) {
      staged.busy = false;
      if (err && err.code === 'cancelled') { stagedChoose(); return; }
      stagedShow('The backup could not be read', 'plan-failed');
      stagedBody.appendChild(el('p', 'compare-warning', backupReadFailure(err, (err && err.fileName) || 'The backup')));
      stagedBody.appendChild(el('p', 'compare-sub', 'Nothing was created and nothing was changed.'));
      stagedButtons([{ label: 'Choose another…', run: stagedChoose }, { label: 'Close', run: stagedClose }]);
    });
  }

  function stagedCanStart() {
    var p = staged.plan;
    if (!p || !p.ok || staged.busy) return false;
    if (needsRecovery() && !(staged.recovery.state === 'confirmed')) return false;
    return true;
  }

  function stagedViewPlan() {
    var p = staged.plan;
    stagedShow('Staged restore: what the backup holds', 'plan');
    var s = el('div', 'import-section'); stagedBody.appendChild(s);
    if (!p.ok) {
      s.appendChild(el('p', 'compare-warning', 'This backup cannot be staged. It was checked before anything was created, and nothing was changed:'));
      var ul = el('ul', 'import-titles'); p.blocking.forEach(function (b) { ul.appendChild(el('li', null, b.message)); }); s.appendChild(ul);
      stagedButtons([{ label: 'Choose another…', run: stagedChoose }, { label: 'Close', run: stagedClose }]);
      return;
    }
    var t = p.totals;
    var head = el('p', null, plural(t.books, 'book') + ', ' + plural(t.chapters, 'chapter') + ', about ' + sizeLabel(t.stored) + ' once stored (' + p.fileNames.length + ' file' + (p.fileNames.length === 1 ? '' : 's') + ', ' + sizeLabel(t.fileBytes) + ').');
    head.id = 'staged-plan-head'; s.appendChild(head);
    s.appendChild(el('p', 'compare-sub', p.hasIntegrity ? 'Checked: every one of the ' + p.verified + ' books matches its checksum.' : 'This backup has no checksums (it was made by an earlier version). Its structure is sound and every book has been fingerprinted for this restore.'));
    p.warnings.forEach(function (w) { s.appendChild(el('p', 'compare-sub', w)); });
    var tl = el('ul', 'import-titles'); p.books.slice(0, 8).forEach(function (b) { tl.appendChild(el('li', null, b.title || '(untitled)')); }); s.appendChild(tl);
    if (p.books.length > 8) s.appendChild(el('div', 'compare-sub', '…and ' + (p.books.length - 8) + ' more'));

    var room = el('div', 'import-section'); room.id = 'staged-room'; stagedBody.appendChild(room);
    RebelGenerations.preflight(p.need).then(function (pf) {
      staged.preflight = pf;
      room.appendChild(el('p', pf.ok ? 'compare-sub' : 'compare-warning', pf.message));
      if (!pf.ok) room.appendChild(el('p', 'compare-sub', 'Free some space on this device (this app deletes nothing for you), or restore on a device with more room. A staged copy needs room for the whole new library beside the current one.'));
    });

    var what = el('div', 'import-section'); stagedBody.appendChild(what);
    what.appendChild(el('h3', 'compare-group-title', 'What will happen'));
    [
      'A new, separate copy of these books is built beside your library, in bounded steps, and then read back from storage and checked.',
      'Your current library (' + plural(db.books.length, 'book') + ') is not touched and stays the one in use.',
      'Nothing is deleted. After you approve the switch, your current library is kept, and you can return to it.',
      'Device settings such as the theme stay as they are on this device.'
    ].forEach(function (l) { what.appendChild(el('p', 'compare-sub', l)); });

    var rec = el('div', 'import-section'); stagedBody.appendChild(rec);
    renderRecoveryInto(rec, staged.recovery, { download: function () { takeRecovery(staged.recovery, stagedSay, function () { if (staged.view === 'plan') stagedViewPlan(); }); }, changed: function () { var b = $('#staged-start'); if (b) b.disabled = !stagedCanStart(); } });
    stagedButtons([{ label: 'Choose another…', run: stagedChoose }, { label: 'Close', run: stagedClose },
      { label: 'Create the staged copy', id: 'staged-start', cls: 'btn-primary', disabled: !stagedCanStart(), run: stagedStart }]);
  }

  /* ---- Approval 1: stage and verify ---- */
  function stagedStart() {
    if (!stagedCanStart()) return;
    if (needsRecovery() && libraryStamp() !== staged.recovery.stamp) { staged.recovery = { state: 'none' }; stagedSay('Your library changed after the recovery file was made, so that file no longer matches. Download a fresh one.', true); stagedViewPlan(); return; }
    staged.busy = true;
    try { flushSave(); } catch (e) { /* nothing open */ }
    staged.hold = stagedHold();
    stagedShow('Staged restore: building the copy', 'staging');
    var set = stagedProgress('Preparing…');
    stagedButtons([{ label: 'Cancel and discard the copy', id: 'staged-cancel', cls: 'btn-danger-solid', run: function () { if (staged.job) staged.job.cancelRequested = true; stagedSay('Stopping…'); } }]);
    var job = null;
    staged.hold.ready.then(function () { return RebelStaged.begin({ plan: staged.plan, label: staged.names }); }).then(function (r) {
      if (!r.started) { stagedEnd(); stagedShow('There does not seem to be room', 'noroom'); stagedBody.appendChild(el('p', 'compare-warning', r.preflight.message)); stagedBody.appendChild(el('p', 'compare-sub', 'Nothing was started and nothing was changed.')); stagedButtons([{ label: 'Close', run: stagedClose }]); return null; }
      job = staged.job = r.job;
      staged.persistence = r.persistence;
      set(0, 'Building the copy…');
      return job.stage(staged.files, { sanitize: function (raw, i) { return sanitizeBook(raw, i, true); }, uid: uid, label: staged.names, onProgress: function (p) { set(p.books / p.totalBooks, 'Copying book ' + p.books + ' of ' + p.totalBooks + ' · ' + p.transactions + ' writes so far'); } }).then(function () {
        set(0, 'Reading the copy back from storage to check it…');
        stagedButtons([{ label: 'Cancel and discard the copy', cls: 'btn-danger-solid', run: function () { job.cancelRequested = true; stagedSay('Stopping…'); } }]);
        return job.verify({ onProgress: function (p) { set(p.done / p.total, 'Checking book ' + p.done + ' of ' + p.total + ' as stored…'); } });
      }).then(function (rep) { staged.report = rep; stagedEnd(); return stagedReview(); });
    }).catch(function (err) {
      if (!job) { stagedEnd(); stagedShow('The staged copy could not be started', 'start-failed'); stagedBody.appendChild(el('p', 'compare-warning', stagedError(err))); stagedBody.appendChild(el('p', 'compare-sub', 'Nothing was changed.')); stagedButtons([{ label: 'Close', run: stagedClose }]); return; }
      if ((err && (err.code === 'cancelled' || err.name === 'CancelledError')) || job.cancelRequested) {
        return job.discard().then(function () { stagedEnd(); stagedShow('Cancelled', 'cancelled'); stagedBody.appendChild(el('p', null, 'The staged copy was removed. Your library was never touched.')); stagedButtons([{ label: 'Close', run: stagedClose }]); },
          function (e) { stagedEnd(); stagedFailed(job, 'The copy was stopped, but could not be removed: ' + stagedError(e)); });
      }
      stagedEnd(); stagedFailed(job, stagedError(err));
    });
  }
  function stagedEnd() { staged.busy = false; if (staged.hold) { staged.hold.release(); staged.hold = null; } }

  function stagedFailed(job, message) {
    stagedShow('The staged copy did not complete', 'failed');
    stagedBody.appendChild(el('p', 'compare-warning', message));
    stagedBody.appendChild(el('p', 'compare-sub', 'Your library is exactly as it was. An unfinished copy may be left behind; it is never used, and you can discard it now (only the copy this operation made is removed).'));
    stagedButtons([{ label: 'Keep it for now', run: function () { job.keep().then(stagedClose, stagedClose); } },
      { label: 'Discard the unfinished copy', id: 'staged-discard', cls: 'btn-danger-solid', run: function () { stagedDiscard(job); } }]);
  }

  function stagedDiscard(job) {
    staged.busy = true; stagedSay('Removing the copy this operation made…');
    job.discard().then(function () { staged.busy = false; staged.job = null; stagedShow('Discarded', 'discarded'); stagedBody.appendChild(el('p', null, 'The staged copy was removed. Your library was never touched.')); stagedButtons([{ label: 'Close', run: stagedClose }]); },
      function (e) { staged.busy = false; stagedSay('It was left in place: ' + stagedError(e), true); });
  }

  /* ---- Approval 2 ---- */
  function stagedReview() {
    var job = staged.job, rep = staged.report;
    stagedShow('Staged restore: review before switching', 'review');
    if (!rep.ok || rep.mode !== 'manifest') {
      stagedBody.appendChild(el('p', 'compare-warning', 'The staged copy did NOT pass checking from storage, so it cannot be activated:'));
      var ul = el('ul', 'import-titles'); rep.problems.slice(0, 8).forEach(function (q) { ul.appendChild(el('li', null, (q.title ? '“' + q.title + '”: ' : '') + q.problem)); }); stagedBody.appendChild(ul);
      if (rep.problems.length > 8) stagedBody.appendChild(el('div', 'compare-sub', '…and ' + (rep.problems.length - 8) + ' more'));
      stagedBody.appendChild(el('p', 'compare-sub', 'Your library is exactly as it was. Discard this copy and try again; the backup file itself was not changed.'));
      stagedButtons([{ label: 'Keep it for now', run: function () { job.keep().then(stagedClose, stagedClose); } }, { label: 'Discard the staged copy', id: 'staged-discard', cls: 'btn-danger-solid', run: function () { stagedDiscard(job); } }]);
      return Promise.resolve();
    }
    return RebelStaged.readManifest(job.genName).then(function (man) {
      var here = {}; db.books.forEach(function (b) { here[b.id] = b; });
      var there = {}; man.books.forEach(function (m) { there[m.id] = m; });
      var both = man.books.filter(function (m) { return here[m.id]; }).length, onlyNew = man.books.length - both, onlyHere = db.books.filter(function (b) { return !there[b.id]; });
      var sum = RebelStaged.sanitizationSummary(man.books);
      var box = el('div', 'import-section'); stagedBody.appendChild(box);
      var ok = el('p', null, 'Checked from storage, not from memory: ' + plural(rep.books, 'book') + ' and ' + plural(rep.chapters, 'chapter') + ' were read back from the staged copy and every one matches what was meant to be stored.'); ok.id = 'staged-verified'; box.appendChild(ok);
      box.appendChild(el('p', 'compare-sub', staged.plan && staged.plan.hasIntegrity ? 'Source: every book read from the file matched the checksum the backup was made with.' : 'Source: this backup has no checksums; every book was read twice and was identical.'));
      box.appendChild(el('p', 'compare-sub', sum.booksChanged ? plural(sum.booksChanged, 'book') + ' changed in ways restoring has always allowed (' + Object.keys(sum.fields).map(function (k) { return k + ' — ' + sum.fields[k]; }).slice(0, 6).join('; ') + '); the other ' + sum.booksUnchanged + ' are stored exactly as in the file.' : 'Every book is stored exactly as it is in the file.'));
      var diff = el('div', 'import-section'); stagedBody.appendChild(diff); diff.id = 'staged-diff';
      diff.appendChild(el('h3', 'compare-group-title', 'How it differs from the library in use'));
      diff.appendChild(el('p', null, 'In use now: ' + plural(db.books.length, 'book') + '. Staged copy: ' + plural(man.books.length, 'book') + '. In both: ' + both + '. Only in the staged copy: ' + onlyNew + '. Only here: ' + onlyHere.length + '.'));
      if (onlyHere.length) { var l = el('ul', 'import-titles'); onlyHere.slice(0, 6).forEach(function (b) { l.appendChild(el('li', null, b.title)); }); diff.appendChild(l); diff.appendChild(el('p', 'compare-sub', 'Books only here are not in the staged copy. They stay in your current library, which is kept; you can return to it.')); }
      var warn = el('div', 'import-section'); stagedBody.appendChild(warn);
      warn.appendChild(el('p', 'compare-warning', 'Switching makes the staged copy the library this browser opens. Your current library is kept (nothing is deleted) and can be returned to from “Libraries on this device”, but anything you write afterwards stays in the library you wrote it in.'));
      var label = el('label', 'import-confirm'); label.appendChild(document.createTextNode('To confirm, type ACTIVATE: '));
      var input = document.createElement('input'); input.type = 'text'; input.className = 'import-typed'; input.id = 'staged-typed'; input.value = staged.typed; input.setAttribute('autocomplete', 'off'); input.setAttribute('autocapitalize', 'off');
      input.addEventListener('input', function () { staged.typed = input.value; var b = $('#staged-activate'); if (b) b.disabled = staged.typed.trim().toUpperCase() !== 'ACTIVATE'; });
      label.appendChild(input); box.appendChild(label);
      stagedButtons([{ label: 'Keep it staged and decide later', id: 'staged-later', run: function () { job.keep().then(stagedClose, stagedClose); } },
        { label: 'Discard the staged copy', id: 'staged-discard', run: function () { stagedDiscard(job); } },
        { label: 'Activate the staged copy', id: 'staged-activate', cls: 'btn-danger-solid', disabled: staged.typed.trim().toUpperCase() !== 'ACTIVATE', run: stagedActivate }]);
    });
  }

  function stagedActivate() {
    var job = staged.job;
    if (!job || staged.typed.trim().toUpperCase() !== 'ACTIVATE') return;
    staged.busy = true; staged.hold = staged.hold || stagedHold();
    try { flushSave(); } catch (e) { /* nothing open */ }
    stagedSay('Switching…');
    staged.hold.ready.then(function () { return job.activate(); }).then(function (r) {
      staged.busy = false;                                    // the write hold stays: this page must not save into the old library
      stagedShow('Switched', 'activated');
      var p = el('p', null, 'The staged copy is now the library in use. Your previous library is kept. Reload to open it.'); p.id = 'staged-done'; stagedBody.appendChild(p);
      stagedButtons([{ label: 'Reload now', id: 'staged-reload', cls: 'btn-primary', run: function () { location.reload(); } }]);
    }, function (err) {
      staged.busy = false; if (staged.hold) { staged.hold.release(); staged.hold = null; }
      stagedShow('Nothing was switched', 'refused');
      var p = el('p', 'compare-warning', stagedError(err)); p.id = 'staged-refused'; stagedBody.appendChild(p);
      stagedBody.appendChild(el('p', 'compare-sub', 'Your library is as it was and nothing was overwritten. You can discard the staged copy and start again from the backup file.'));
      stagedButtons([{ label: 'Keep it staged', run: function () { job.keep().then(stagedClose, stagedClose); } }, { label: 'Discard the staged copy', id: 'staged-discard', cls: 'btn-danger-solid', run: function () { stagedDiscard(job); } }]);
    });
  }

  /* ---- libraries kept on this device, and returning to one ---- */
  function stagedLibraries() {
    stagedShow('Libraries on this device', 'libraries');
    stagedBody.appendChild(el('p', 'compare-sub', 'Nothing here deletes a library. “Return” switches back; what you wrote since stays in the library you wrote it in.'));
    var box = el('div', 'import-section'); box.id = 'staged-library-list'; stagedBody.appendChild(box);
    stagedButtons([{ label: 'Back', run: stagedMenu }]);
    RebelStaged.libraries().then(function (r) {
      r.libraries.forEach(function (l) {
        var row = el('div', 'import-recovery-row');
        var inUse = l.name === r.active;
        var src = l.info && l.info.source && l.info.source.label ? ' · from ' + l.info.source.label : '';
        var when = l.info && l.info.created ? ' · made ' + new Date(l.info.created).toLocaleString() : '';
        row.appendChild(el('span', null, (inUse ? 'In use' : (l.role === 'staged-complete' || l.role === 'staging-incomplete' ? 'Staged, not in use' : 'Kept')) + ': ' + plural(l.books, 'book') + ', ' + plural(l.chapters, 'chapter') + src + when + (l.complete ? '' : ' (incomplete)') + ' [' + l.name + ']'));
        if (!inUse && r.retained.indexOf(l.name) >= 0 && l.complete) {
          var b = el('button', 'btn btn-small', 'Return to this library…'); b.type = 'button'; b.className += ' staged-return'; b.dataset.name = l.name;
          b.addEventListener('click', function () { stagedReturn(l); }); row.appendChild(b);
        }
        box.appendChild(row);
      });
      if (!r.libraries.length) box.appendChild(el('p', null, 'No other libraries are kept on this device.'));
    }, function (e) { stagedSay('Could not look: ' + stagedError(e), true); });
  }

  function stagedReturn(lib) {
    stagedShow('Return to a kept library', 'return');
    staged.recovery = { state: 'none' }; staged.typed = '';
    var s = el('div', 'import-section'); stagedBody.appendChild(s);
    s.appendChild(el('p', null, 'This switches the library this browser opens back to ' + plural(lib.books, 'book') + ' (' + lib.name + ').'));
    s.appendChild(el('p', 'compare-warning', 'The library in use now (' + plural(db.books.length, 'book') + ') is kept, not deleted. Anything you have written in it since the switch will not be in the library you return to; it stays in the one you wrote it in.'));
    var rec = el('div', 'import-section'); stagedBody.appendChild(rec);
    renderRecoveryInto(rec, staged.recovery, { download: function () { takeRecovery(staged.recovery, stagedSay, function () { stagedReturn(lib); }); }, changed: function () { var b = $('#staged-return-go'); if (b) b.disabled = !canReturn(); } });
    var label = el('label', 'import-confirm'); label.appendChild(document.createTextNode('To confirm, type RETURN: '));
    var input = document.createElement('input'); input.type = 'text'; input.className = 'import-typed'; input.id = 'staged-typed'; input.setAttribute('autocomplete', 'off');
    input.addEventListener('input', function () { staged.typed = input.value; var b = $('#staged-return-go'); if (b) b.disabled = !canReturn(); });
    label.appendChild(input); s.appendChild(label);
    function canReturn() { return staged.typed.trim().toUpperCase() === 'RETURN' && (!needsRecovery() || staged.recovery.state === 'confirmed') && !staged.busy; }
    stagedButtons([{ label: 'Back', run: stagedLibraries }, { label: 'Return to this library', id: 'staged-return-go', cls: 'btn-danger-solid', disabled: true, run: function () {
      if (!canReturn()) return;
      staged.busy = true; staged.hold = stagedHold(); try { flushSave(); } catch (e) { /* none */ }
      stagedSay('Checking the library to return to, then switching…');
      staged.hold.ready.then(function () { return RebelStaged.returnTo({ to: lib.name }); }).then(function () {
        staged.busy = false; stagedShow('Switched', 'returned'); var p = el('p', null, 'The earlier library is now the one in use. Reload to open it.'); p.id = 'staged-done'; stagedBody.appendChild(p);
        stagedButtons([{ label: 'Reload now', id: 'staged-reload', cls: 'btn-primary', run: function () { location.reload(); } }]);
      }, function (e) { staged.busy = false; if (staged.hold) { staged.hold.release(); staged.hold = null; } stagedSay('Nothing was switched: ' + stagedError(e), true); });
    } }]);
  }

  /* ---- finding an unfinished operation ---- */
  function stagedRecovery() {
    stagedShow('Unfinished operations', 'recovery');
    var box = el('div', 'import-section'); box.id = 'staged-recovery-list'; stagedBody.appendChild(box);
    stagedButtons([{ label: 'Back', run: stagedMenu }]);
    RebelStaged.libraries().then(function (r) {
      var ins = r.inspect, found = RebelStaged.recoveryActions(ins), op = ins.operation;
      if (!found.length) { box.appendChild(el('p', null, 'Nothing unfinished was found.')); return; }
      found.forEach(function (f) {
        box.appendChild(el('p', 'compare-warning', f.message));
        var row = el('div', 'import-recovery-row'); box.appendChild(row);
        function act(label, id, cls, run) { var b = el('button', 'btn btn-small' + (cls ? ' ' + cls : ''), label); b.type = 'button'; b.id = id; b.addEventListener('click', function () { b.disabled = true; run().then(null, function (e) { b.disabled = false; stagedSay(stagedError(e), true); }); }); row.appendChild(b); }
        if (f.actions.indexOf('review') >= 0) act('Verify and review the staged copy', 'staged-review', 'btn-primary', function () {
          staged.busy = true; staged.hold = stagedHold();
          return staged.hold.ready.then(function () { return RebelStaged.resume({ opId: op.id }); }).then(function (job) {
            staged.job = job; stagedShow('Checking the staged copy', 'verifying'); var set = stagedProgress('Reading the copy back from storage…');
            stagedButtons([{ label: 'Stop', run: function () { job.cancelRequested = true; } }]);
            return job.verify({ onProgress: function (p) { set(p.done / p.total, 'Checking book ' + p.done + ' of ' + p.total + ' as stored…'); } }).then(function (rep) {
              staged.report = rep; staged.plan = null; stagedEnd(); return stagedReview();
            });
          }).catch(function (e) { stagedEnd(); throw e; });
        });
        if (f.actions.indexOf('discard') >= 0) act('Discard it', 'staged-discard-found', 'btn-danger-solid', function () {
          return RebelStaged.resume({ opId: op.id }).then(function (job) { staged.job = job; stagedDiscard(job); });
        });
        if (f.actions.indexOf('keep') >= 0) act('Keep it', 'staged-keep-found', '', function () { stagedClose(); return Promise.resolve(); });
        if (f.actions.indexOf('clear') >= 0) act('Clear the record', 'staged-clear-found', '', function () { return RebelStaged.clearOperation(null, op.id).then(stagedRecovery); });
        if (f.actions.indexOf('finish') >= 0) act('Finish switching', 'staged-finish', 'btn-primary', function () { return RebelStaged.finishInterrupted(null, { takeOver: op && op.id }).then(function () { stagedShow('Switched', 'finished'); var p = el('p', null, 'The switch was finished. Reload to open the library.'); p.id = 'staged-done'; stagedBody.appendChild(p); stagedButtons([{ label: 'Reload now', cls: 'btn-primary', run: function () { location.reload(); } }]); }); });
        if (f.actions.indexOf('keep-previous') >= 0) act('Keep the previous library', 'staged-keep-previous', '', function () { return RebelStaged.keepAfterInterruption(null).then(function () { stagedShow('Kept', 'kept'); var p = el('p', null, 'The previous library stays in use. Reload to continue.'); p.id = 'staged-done'; stagedBody.appendChild(p); stagedButtons([{ label: 'Reload now', cls: 'btn-primary', run: function () { location.reload(); } }]); }); });
      });
    }, function (e) { stagedSay('Could not look: ' + stagedError(e), true); });
  }

  if (STAGED) {
    $('#btn-staged').hidden = false;
    $('#btn-staged').addEventListener('click', stagedMenu);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !stagedModal.hidden) stagedClose(); });
  }

  /* Another tab switched the library: this one must not save into the old one (the storage would refuse it anyway). */
  (function () {
    if (typeof BroadcastChannel !== 'function') return;
    try {
      var ch = new BroadcastChannel('rebel-archives-generations:rebelArchives2');
      ch.onmessage = function (e) {
        if (!e.data || e.data.type !== 'switched' || (staged && staged.busy) || (staged && staged.view === 'activated')) return;
        backend = blockedBackend('The library was switched in another tab, so this tab stopped saving.');
        setStorageNotice({ sticky: true, text: 'The library was switched in another tab. Reload this tab to see it; nothing here will be saved into the old one.', buttons: [{ label: 'Reload', run: function () { location.reload(); } }] });
      };
    } catch (e) { /* best effort */ }
  }());

  /* ---------------- Choosing the storage backend ----------------
     Default: the original single-record storage, exactly as before.
     The separate-record storage (js/storage-v2.js) is experimental and off. It
     can only be turned on, deliberately, with ?storage=v2, and only in a browser
     that has no library yet: this app never moves or copies an existing library
     into it. Once a library lives there the app keeps using it, because falling
     back to the original storage would show an empty library and let a second,
     diverging one begin. */

  var STORAGE_FLAG = 'rebelArchives.storage';
  var storageUI = { notice: null };

  function readFlag() { try { return localStorage.getItem(STORAGE_FLAG); } catch (e) { return null; } }
  function writeFlag(v) {
    try { if (v) localStorage.setItem(STORAGE_FLAG, v); else localStorage.removeItem(STORAGE_FLAG); } catch (e) { /* private mode */ }
  }

  function requestedStorage() {
    var m = /[?&]storage=(v2|legacy)(&|$)/.exec(location.search);
    return m ? m[1] : null;
  }

  /* Read-only look at the original storage: never creates, migrates or writes
     anything. Says how many books it holds, or that it cannot tell. */
  function peekLegacy(wantLibrary) {
    var fromLocal = legacyLoad();                       // localStorage copy, read only
    var local = fromLocal ? { books: fromLocal.books.length, library: fromLocal } : { books: 0, library: null };
    if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.databases !== 'function') {
      return Promise.resolve({ books: local.books, library: local.library, unreadable: true });
    }
    return indexedDB.databases().then(function (list) {
      if (!list.some(function (d) { return d.name === DB_NAME; })) return local;
      return new Promise(function (resolve) {
        var req = indexedDB.open(DB_NAME, 1);
        req.onerror = req.onblocked = function () { resolve({ books: local.books, library: local.library, unreadable: true }); };
        req.onsuccess = function () {
          var conn = req.result;
          try {
            var get = conn.transaction(STORE, 'readonly').objectStore(STORE).get('db');
            get.onsuccess = function () {
              var lib = get.result && Array.isArray(get.result.books) ? get.result : null;
              conn.close();
              var n = Math.max(lib ? lib.books.length : 0, local.books);
              resolve({ books: n, library: wantLibrary ? (lib || local.library) : null });
            };
            get.onerror = function () { conn.close(); resolve({ books: local.books, library: local.library, unreadable: true }); };
          } catch (e) { conn.close(); resolve({ books: local.books, library: local.library, unreadable: true }); }
        };
      });
    }, function () { return { books: local.books, library: local.library, unreadable: true }; });
  }

  function setStorageNotice(notice) { storageUI.notice = notice; renderStorageNotice(); }

  function renderStorageNotice() {
    var box = $('#storage-notice');
    if (!box) return;
    box.innerHTML = '';
    var n = storageUI.notice;
    box.hidden = !n;
    if (!n) return;
    box.appendChild(el('span', null, n.text));
    (n.buttons || []).forEach(function (b) {
      var btn = el('button', 'btn btn-small', b.label);
      btn.type = 'button';
      btn.addEventListener('click', b.run);
      box.appendChild(btn);
    });
    if (!n.sticky) {
      var x = el('button', 'btn btn-small', 'Dismiss');
      x.type = 'button';
      x.addEventListener('click', function () { setStorageNotice(null); });
      box.appendChild(x);
    }
  }

  function blockedBackend(message) {
    var err = new Error(message);
    err.name = 'BlockedStorage';
    return {
      name: 'blocked',
      load: function () { return Promise.resolve(blankDB()); },
      save: function () { return Promise.reject(err); }
    };
  }

  function useV2() {
    var b = RebelStorageV2.create();
    b.onStale = function () {
      backend = blockedBackend('Another tab or window is upgrading this library\'s storage, so this tab has been closed off from it.');
      setStorageNotice({ sticky: true, text: 'Another tab is upgrading the storage. Reload this tab to continue; nothing here is being saved.' });
    };
    return b;
  }

  function chooseBackend() {
    var V2 = window.RebelStorageV2;
    var want = requestedStorage();
    if (want) writeFlag(want);                                   // explicit and deliberate
    var supported = !!(V2 && V2.available() && typeof indexedDB.databases === 'function');

    if (!supported) {
      if (readFlag() === 'v2') {
        writeFlag(null);
        setStorageNotice({ text: 'The new storage needs a browser that can list its databases (Chrome, Edge, Firefox 126+, Safari 14+). It was not turned on.' });
      }
      return Promise.resolve(legacyBackend);
    }

    return V2.exists().then(function (exists) {
      if (exists) {
        if (want === 'legacy') {
          setStorageNotice({ text: 'This browser’s library already lives in the new storage, so it keeps using it. Going back is not offered: the original storage would show an empty library. Use “Backup all” to keep a portable copy.' });
        }
        return useV2();
      }
      if (readFlag() !== 'v2') return legacyBackend;             // THE DEFAULT
      return peekLegacy(false).then(function (p) {
        if (p.books || p.unreadable) {
          writeFlag(null);
          setStorageNotice({ text: 'The new storage was not turned on: this browser already has a library in the original storage' +
            (p.unreadable && !p.books ? ' (or cannot say whether it does)' : ' (' + p.books + ' book' + (p.books === 1 ? '' : 's') + ')') +
            '. It is only for a library that starts in it; nothing was moved or changed.' });
          return legacyBackend;
        }
        return useV2();
      });
    }).catch(function () {
      // Could not even ask. Never guess in favour of the new storage.
      return legacyBackend;
    });
  }

  function afterStorageChosen() {
    var badge = $('#storage-badge');
    if (badge) badge.hidden = backend.name !== 'v2';
    if (backend.name !== 'v2') return;
    /* D-025 P1: say, in words, what an interrupted restore or merge left behind. Read-only: it opens nothing for writing, creates
       nothing, deletes nothing and offers no button; the staged copies themselves arrive in a later phase. Silent when there is
       nothing to say, and it never replaces a notice that is already showing. */
    if (window.RebelGenerations) {
      window.RebelGenerations.inspect().then(function (r) {
        var say = r.findings.filter(function (f) { return f.severity !== 'info'; });
        if (!say.length || storageUI.notice) return;
        var staging = window.RebelStaged ? window.RebelStaged.recoveryActions(r) : [];
        setStorageNotice({ text: say.slice(0, 2).map(function (f) { return f.message; }).join(' ') + (say.length > 2 ? ' (' + (say.length - 2) + ' more.)' : '') + (staging.length && !STAGED ? ' To review it, open this page with ?staged=1.' : ''),
          buttons: staging.length && STAGED ? [{ label: 'Review…', run: function () { stagedRecovery(); } }] : [] });
      }, function () { /* a look that failed says nothing */ });
    }
    // The original database must not quietly grow a second library.
    peekLegacy(false).then(function (p) {
      if (!p.books) return;
      setStorageNotice({
        text: 'A copy of a library (' + p.books + ' book' + (p.books === 1 ? '' : 's') + ') also exists in this browser’s original storage and is not kept in sync with this one. ' +
          'Download it to compare it here with “Compare” or bring parts in with “Import”. Nothing has been changed.',
        buttons: [{ label: 'Download the original-storage copy', run: function () {
          peekLegacy(true).then(function (q) {
            if (q.library) openBackupDialog({ library: q.library, prefix: 'rebel-archives-original-storage', title: 'Original-storage copy' });
          });
        } }]
      });
    });
  }

  // Storage is asynchronous now, so the first paint waits for the library.
  chooseBackend().then(function (chosen) {
    backend = chosen;
    return backend.load().then(function (lib) { return lib || blankDB(); }, function (err) {
      // Never fall back to another storage, and never save a blank library over what could not be read.
      backend = blockedBackend('Your library could not be opened (' + (err && err.message ? err.message : 'storage error') + ').');
      setStorageNotice({ sticky: true, text: 'Your library could not be opened: ' + (err && err.message ? err.message : 'storage error') +
        ' Nothing has been changed or deleted, and nothing will be saved until this is resolved.' });
      return blankDB();
    });
  }).then(function (loaded) {
    db = loaded;
    applyTheme();
    route();
    afterStorageChosen();
    refreshImportNotice();
  });
})();
