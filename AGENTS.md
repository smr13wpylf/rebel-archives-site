# AGENTS.md

Instructions for any coding agent working in this repository. Identical in
substance to [CLAUDE.md](CLAUDE.md); read that for the fuller version and
[docs/DATA_SCHEMA.md](docs/DATA_SCHEMA.md) before touching library data.

## Project

A general-purpose, free, local-first book-writing PWA, published for anyone to
use: vanilla HTML/CSS/JS, no build step, no server, no dependencies. Build every
feature for any user and any compatible backup — never hardcode a particular
person's titles, categories, projects, devices or library contents.

Storage is IndexedDB (`rebelArchives` → store `state` → key `db`), with a
legacy `localStorage` key migrated on first load. Hosted on GitHub Pages.

- `index.html` · `js/app.js` (app, one IIFE) · `js/compare.js` (pure, read-only
  comparison; requirable in Node) · `css/styles.css` · `sw.js` ·
  `manifest.webmanifest` · `icons/` · `docs/`

## Hard constraints

1. **The library is irreplaceable.** No server copy exists. Code that writes to
   IndexedDB is the highest-risk code here.
2. **Never commit or publish library data.** Backups hold a user's full
   manuscripts. Develop and test against synthetic fixtures only.
3. **Never push to `main` or deploy without explicit approval.** Push to `main`
   deploys to production. Use a development branch.
4. **Preserve existing features.** The app is in daily use.
5. **No new runtime dependencies, build steps, servers, accounts or paid
   services.**

## When changing code

- Match the existing style: ES5 `var`/`function`, no modules.
- Bump `CACHE_VERSION` in `sw.js` for any change to a published asset.
- A new published asset must be added to `SHELL` in `sw.js` **and** the
  allowlist in `.github/workflows/pages.yml`.
- `sanitizeBook()` is a field whitelist — new schema fields must be added to it
  or they are dropped on import.
- Chapter content is HTML with base64 images and note text in `data-note`
  attributes. Process it via text nodes, never as a plain string.
- Chapter array order is meaningful; there is no index field.
- A save is successful only when the IndexedDB transaction fires `oncomplete`.

## Testing

Synthetic libraries only — never real data. Drive the app in headless Chromium
(`/opt/pw-browsers/chromium`, Playwright available) against
`file:///…/index.html`.

Always label results as **simulated** (headless Chromium on Linux) or **real
device**. iPad and Safari behaviour cannot be determined from this container;
do not imply otherwise.

Before reporting a change as done: exercise the flow in a browser, confirm no
console errors, confirm data survives a reload, and check a narrow width for
layout work.
