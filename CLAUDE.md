# CLAUDE.md

Working instructions for Rebel Archives Writing Studio. Read
[docs/DATA_SCHEMA.md](docs/DATA_SCHEMA.md) before touching anything that reads
or writes library data.

## What this is

A general-purpose, free, local-first book-writing app, published for anyone to
use. Vanilla HTML, CSS and JavaScript — no framework, no build step, no server,
no accounts. It is an offline-capable PWA hosted on GitHub Pages, and for every
user it holds the only copy of work that matters.

Build every feature for any user and any compatible backup. Never hardcode a
particular person's book titles, categories, projects, devices or library
contents. Types, categories, tags, collections and statuses are user-defined;
no library is the master by default.

```
index.html           markup, toolbar, modals
js/app.js            the application, one IIFE
js/compare.js        read-only library comparison; pure, runs in Node too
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
  reference.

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

Use synthetic libraries, never real data. `js/compare.js` is dependency-free and
can be required directly in Node, which makes engine-level tests fast; the UI
still needs a browser. Drive the real app in a browser rather
than asserting on functions in isolation — most bugs here have been UI and
storage behaviour, not logic.

```bash
# headless Chromium is available at /opt/pw-browsers/chromium
node yourtest.js   # Playwright, pointed at file:///…/index.html
```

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
