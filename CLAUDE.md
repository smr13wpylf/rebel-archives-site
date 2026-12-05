# CLAUDE.md

Working instructions for Rebel Archives Writing Studio. Read
[docs/DATA_SCHEMA.md](docs/DATA_SCHEMA.md) before touching anything that reads
or writes library data.

## What this is

Writing Studio is a **general-purpose public application**: a free,
local-first book-writing PWA that anyone can install and use. Vanilla HTML, CSS
and JavaScript — no framework, no build step, no server, no accounts, no
runtime dependencies. Hosted on GitHub Pages.

**Every user's library is private and independent.** It lives only in that
browser's IndexedDB, on that device. There is no sync and no server copy, so
for each user the app holds the only copy of work that matters, and two
installations naturally drift apart. Backup files are the transport between
them — which is what the Library Manager exists to make safe.

So: build every feature for **any** user and **any** two compatible backups.
Never hardcode a particular person's book titles, categories, projects, devices
or library contents. Types, categories, tags, collections and statuses are
user-defined. No library is the master by default — the user chooses the
destination for any merge. Develop and test against synthetic fixtures only;
no real library is available in development, by design.

```
index.html           markup, toolbar, modals
js/app.js            the application, one IIFE
js/compare.js        read-only library comparison; pure, runs in Node too
js/docx.js           Word (.docx) import: zip + OOXML to chapters, client-side, no dependency (D-020)
js/journal.js        automatic-import progress journal: its own IndexedDB database, no manuscript text (D-023)
js/batch.js          import sessions: statuses, file classes, fingerprints, duplicates, memory budget, manifest; pure, runs in Node too (D-022)
js/backup.js         large-library backup: streaming writer, per-book checksums, parts, byte-span reader and set assembly; pure, runs in Node too (D-024)
js/merge.js          merge planning and restore validation; pure, runs in Node too
js/store.js          record layout (split/join/diff) for the new storage; pure, runs in Node too
js/storage-v2.js     the experimental separate-record storage; off by default; reads generation databases (D-025 P1), never writes a pointer
js/generations.js    generation discovery, the operation lock and the storage-room check (D-025 P1); read-only in the app, no activation
js/diag.js           optional local caret diagnostics (?diag=1); positions only, no network
tests/               fixtures, engine and browser suites (never published); tests/design/ = measurements for D-025/D-026, not in run-all
css/styles.css       all styling, themed with CSS custom properties
sw.js                service worker: network first, cache as offline fallback
manifest.webmanifest PWA manifest
icons/               app icons
docs/                schema, status, tasks, decisions
```

## The rules that matter

**The user's manuscripts are irreplaceable and exist nowhere else.** There is no
server-side copy. A bug that corrupts storage destroys work. Treat anything that
writes to IndexedDB as the highest-risk code in the repository.

**Never commit library data.** Backups contain a user's full manuscripts.
`.gitignore` covers the obvious names; do not work around it. No real backup
should be copied into this repository or a container — develop and test against
synthetic fixtures only.

**Never deploy without approval.** Work on a development branch. `main` deploys
to the live site on push.

**Preserve working features.** The app is in daily use. A refactor that loses
behaviour is a regression, however much cleaner it reads.

## Conventions

- ES5-style `var` and `function`, matching the existing file. No modules, no
  transpiler, no dependencies at runtime.
- Comments explain *why*, not what. Match the existing density.
- Changing any published asset means bumping `CACHE_VERSION` in `sw.js`,
  otherwise users keep the old version offline.
- Adding a new published asset means updating **three** places: `SHELL` in
  `sw.js`, the allowlist in `.github/workflows/pages.yml`, and any markup
  reference. The workflow copies whole `css/`, `js/` and `icons/` directories,
  so a new file inside one of those needs no workflow change.
- Chapter HTML is data, possibly from someone else's file. Pass it through
  `cleanHTML()` / `safeChapterHTML()` before it reaches a live element, parse
  with `DOMParser`, insert text with `textContent`, and never assign raw chapter
  HTML to `innerHTML` (D-016).
- `index.html` carries a Content-Security-Policy: no inline `<script>`, no
  inline `onclick=`/`onerror=`, no `eval`. Tests must not use `addScriptTag`.
- The original storage keeps the library as one IndexedDB value. One Chromium 158
  build refuses more than ~127 MiB of it; Chromium 158 on Windows and Safari on
  iPad saved 170 MB single records, and why they differ is unknown (D-014). The new storage (`?storage=v2`) has no
  such limit but is experimental, off by default, **one-way**, and must never be
  used to migrate an existing library without the owner's explicit approval and a
  real-device test (D-017). It never touches the original database.
- The caret is committed once at the first toolbar contact (`beginTool`) and nothing read later may replace it; do not go back to "take the live selection when asked" (D-019). Platform behaviour that cannot be reproduced here (iPad Safari) is **unverified until the device confirms it**: say so.
- Any tool that changes the editor must call `restoreSelection()` first (and insert through a Range captured *before* any dialog or picker opens), never `editor.focus()` alone: focusing a contenteditable with no selection puts the caret at the start of the chapter (D-019).
- **Nothing writes to storage unless a person caused it.** No background pass, timer or housekeeping may save: the original storage replaces the whole library with no conflict check (an idle tab with an older copy erases another tab's edit), and in the new storage any write moves the generation and makes another tab's real edit fail. Derived values (word counts, catalogue summaries) are corrected in memory and go out with the next save a person causes (D-026 L0). An operation that writes many records takes the operation lock (D-025 P1).
- A word-count change is not writing: recounting, importing, merging and classifying never touch `dailyProgress` or `updatedAt` (`tests/browser/l0-progress.browser.js`).
- Images in chapters must be embedded (`data:`): the policy refuses remote ones
  (D-018).

## Handling library content

- **Chapter content is HTML containing base64 images and note text in
  attributes.** Never search or replace it as a plain string — walk text nodes.
  A naive replace can rewrite a tag or corrupt an embedded photo.
- **Chapter array order is data.** There is no index field.
- **`sanitizeBook()` is a whitelist.** Any field not named in it is dropped on
  import. Adding a schema field means updating it in the same change, or the
  field silently disappears on the next round trip.
- **Report a save as successful only when the IndexedDB transaction's
  `oncomplete` has fired**, not when `put()` returns.

## Testing

Use synthetic libraries, never real data. `js/compare.js` and `js/merge.js` are
dependency-free and can be required directly in Node, which makes engine-level
tests fast; the UI still needs a browser. Drive the real app in a browser rather
than asserting on functions in isolation — most bugs here have been UI and
storage behaviour, not logic.

```bash
node tests/run-all.js                                  # engine suites, then browser suites if Playwright is found
NODE_PATH=$(npm root -g) node tests/run-all.js         # point it at a Playwright install
NODE_PATH=$(npm root -g) node tests/run-all.js --scale # adds the ~156 MB suites (minutes, about 1 GB RAM)
node tests/compare.test.js                             # or any single suite
```

The browser suites in `tests/browser/` drive `file:///…/index.html` with
Playwright against the Chromium at `/opt/pw-browsers/chromium` (override with
`CHROMIUM`). Playwright is a test-only tool, not an app dependency, and nothing
under `tests/` is published. See [tests/README.md](tests/README.md).

State plainly whether a result came from real hardware or from headless
Chromium. iPad and Safari behaviour **cannot** be established from a Linux
container, and several open questions depend on it.

## Verifying a change

1. Exercise the actual flow in a browser, not just the function.
2. Check the console for errors — the app logs none when healthy.
3. For storage changes, confirm the data survives a reload.
4. For anything touching import, test: v1 backup, bare array, single book,
   Markdown, damaged JSON, empty file.
5. For layout, check a narrow/split-screen width as well as full width.
