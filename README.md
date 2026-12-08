# Rebel Archives — Writing Studio

A personal, Reedsy-style book writing app. No accounts, no server, no build
step — your manuscripts are stored privately on your own device.

Live app: https://smr13wpylf.github.io/rebel-archives-site/

## Run it

Open `index.html` in any modern browser, or serve the folder:

```sh
python3 -m http.server 8000
# then visit http://localhost:8000
```

## Use it offline / install as an app

Opening `index.html` straight from a local folder works fully offline — the
app has zero network dependencies.

The app is also a PWA: a service worker caches it, so once installed it keeps
working with no internet connection. Your browser will offer **Install app**
(address bar icon or main menu on desktop Chrome/Edge/Brave, "Add to Home
Screen" on iPad and mobile), which gives it its own window and launcher icon
like a native app.

Note that manuscripts are stored per browser *and* per origin: the installed
GitHub Pages app, a local `file://` copy and a different browser each hold a
separate library. There is no sync. Use **Backup all** / **Import** to move
books between them.

## Features

- **Library** — books shown with cover thumbnails, ordered by most recently
  worked on, with search by title or author
- **Chapter editor** — clean serif page: headings, bold/italic/underline/
  strikethrough, quotes, lists, scene breaks (`✳︎ ✳︎ ✳︎`), inline photos,
  undo/redo
- **Footnotes** — insert with the toolbar or Ctrl+Alt+D, placed either at the
  foot of each chapter or in a Notes section at the back of the book
- **Find and replace** — Ctrl/⌘+F, with match case, whole word, and a
  whole-book toggle that steps across chapters
- **Chapters sidebar** — add, rename, delete, drag to reorder
- **Autosave** — every change is saved automatically (Ctrl+S forces a save);
  a failed save says so instead of failing quietly
- **Word counts & daily goal** — per-chapter and manuscript totals with a
  configurable daily goal
- **Book covers** — add a cover image per book
- **Focus mode** — hides all chrome for distraction-free writing (Esc to exit)
- **Light & dark themes**
- **Export** — styled HTML, Markdown, plain text, or a print-ready copy to save
  as PDF; notes and images come through
- **Backup / import** — download the whole library as JSON; import a backup, or
  a Markdown, text or HTML file as a new book
- **Compare libraries** — check this library against a backup from another
  device and see what matches, what differs and what is unique to each, without
  changing either. Where both sides have been edited, neither is assumed to be
  the newer one

## Where the data lives

The library is stored in **IndexedDB** — database `rebelArchives`, object store
`state`, under the key `db`. An older `localStorage` key
(`rebelArchives.studio.v1`) is migrated automatically on first load and left in
place as a safety net.

Nothing is sent anywhere. The repository and the published site contain only the
application itself; your writing never leaves your device.

**Back up regularly.** Use **Backup all** in the library header — clearing
browser data clears the manuscripts too. Keep backup files somewhere private;
they contain your full manuscripts and must never be committed to this
repository.

## Documentation

- [docs/DATA_SCHEMA.md](docs/DATA_SCHEMA.md) — storage format, backup schema,
  import behaviour, performance at scale
- [docs/STATUS.md](docs/STATUS.md) — current state and audit findings
- [docs/TASKS.md](docs/TASKS.md) — phased plan
- [docs/DECISIONS.md](docs/DECISIONS.md) — decisions and open questions
- [CLAUDE.md](CLAUDE.md) / [AGENTS.md](AGENTS.md) — working instructions

## Deployment

Pushing to `main` deploys to GitHub Pages. The workflow publishes an explicit
allowlist of application assets only — documentation and anything else in the
repository is never published.
