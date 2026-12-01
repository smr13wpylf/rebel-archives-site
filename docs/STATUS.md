# Status

Last updated: 2026-12-01 · Branch: `claude/library-manager`

## Where things stand

Writing Studio is a general-purpose, free, local-first writing PWA. Phase 1
(documentation and data protection) and Phase 2.1 (read-only library
comparison) are done. Phases 2.2–6 are planned — see [TASKS.md](TASKS.md).

Nothing in this branch has been deployed. `main` is unchanged and the live site
still runs the previously approved version.

## What the app does today

Compare two libraries without changing either · library of books · chapter
editor with formatting, scene breaks, inline images
and footnotes · autosave to IndexedDB · per-chapter and manuscript word counts
with a daily goal · find and replace across a chapter or the whole book · focus
mode · light and dark themes · book covers · export to HTML, Markdown, plain
text and print/PDF · JSON backup and import · installable offline PWA.

## Audit findings

Checked against the upgrade brief. Four issues were found and three are fixed in
this branch.

### 1. The deploy published the entire repository — fixed

`.github/workflows/pages.yml` uploaded `path: .`, so every file in the
repository became publicly downloadable from the site. Nothing private was
exposed, because the repository has only ever held application assets — but the
moment documentation, notes or a mistakenly committed backup landed in the repo,
it would have been published. Given a 91 MB private research library and an
explicit requirement that backups never be published, this was the most serious
finding.

The workflow now assembles an explicit allowlist (`index.html`, `sw.js`,
`manifest.webmanifest`, `css/`, `js/`, `icons/`) into `_site` and publishes only
that, failing the build if a required asset is missing or if anything
backup-shaped or credential-shaped is staged. Verified: the assembled directory
contains exactly the seven application files, excludes all documentation, and
runs correctly standalone.

### 2. No `.gitignore` — fixed

Nothing stopped a `rebel-archives-backup-*.json` from being committed. Added
exclusions for backups, exports, research directories, credentials, local
working files and OS noise.

### 3. README described localStorage as primary storage — fixed

Storage moved to IndexedDB in August 2026; the README was never updated.

### 4. Import cannot support consolidation — partly addressed, Phase 2.2 remains

`sanitizeBook()` mints fresh IDs for every book and chapter on import and always
appends. That is deliberately safe but makes it impossible to recognise that the
laptop and iPad hold the same book. It is also a field whitelist, so any field
Phase 3 adds will be silently dropped on import unless it is updated in step.
Both are documented in [DATA_SCHEMA.md](DATA_SCHEMA.md#the-two-behaviours-phase-2-must-change).

Phase 2.1 now lets a user *see* the relationship between two libraries without
changing either, which is the prerequisite for merging safely. The import modes
themselves are Phase 2.2.

## Measurements at the owner's scale

A synthetic 91.4 MB library (65 books, 1,625 chapters, images throughout) was
built and exercised. Full table in
[DATA_SCHEMA.md](DATA_SCHEMA.md#performance-characteristics). The headline:

- The app remains usable — typing is fast, a book opens in ~130 ms, cold start
  ~1.3 s.
- **Every autosave rewrites all 91 MB (439 ms)** and the whole library sits in
  memory (**391 MB heap**).

So the current single-record storage design is not yet failing, but it has no
headroom, and an iPad is where it would fail first.

## Testing status — simulated vs. real device

Everything below was run in **headless Chromium on Linux**. It is simulation.

| Tested | How |
| --- | --- |
| App loads, edits, saves from the assembled deploy directory | Simulated |
| Deploy allowlist excludes docs and includes every cached asset | Simulated |
| 91.4 MB library: save, parse, backup, cold start, typing, memory | Simulated |
| Comparison engine: 38 unit tests over synthetic fixtures | Simulated |
| Comparison UI: 15 browser checks, including that storage is untouched | Simulated |
| Existing features after the change: editor, notes, find/replace, export | Simulated |

**Not yet tested on real hardware.** Specifically untested: iPad Safari and the
installed Home Screen app, the owner's real laptop library, Safari memory limits
at 91 MB, storage persistence and eviction, and behaviour with multiple tabs
open. These matter most for Phase 6 and cannot be established from this
container — they need the owner's devices.

No real library data has been used. All tests use synthetic libraries.
