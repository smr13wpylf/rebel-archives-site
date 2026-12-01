# Tasks

Phased plan for the library management upgrade. Current state and test results
are in [STATUS.md](STATUS.md); the reasoning behind the design is in
[DECISIONS.md](DECISIONS.md).

---

# NEXT ASSIGNMENT — Phase 2.2a · Import modes, selective import, recovery

This is scoped so that none of the open questions in
[DECISIONS.md](DECISIONS.md#open-questions) block it. Merge and restore are
2.2b and wait on answers.

## Goal

Turn today's single Import action into an explicit choice of mode, add
selective import, and put the safety machinery in place that every later
writing mode will reuse.

## Build

**1 · An import mode dialog.** When a file is chosen for import, show the
comparison report first (reuse `RebelCompare.compareLibraries` and the existing
report rendering), then offer:

- **Import as copies** — today's behaviour exactly, via `sanitizeBook()`:
  fresh ids, appended, nothing existing touched. Keep this the default.
- **Import selected books** — checkboxes per book in the incoming file;
  selected books are imported as copies. Default every box to unchecked.
- *(Merge and Restore appear here in 2.2b — leave the slots out for now rather
  than shipping disabled buttons.)*

**2 · A recovery backup before any write.** Any mode that modifies the library
downloads a full backup of the current library first, using the same format as
**Backup all**, named `rebel-archives-recovery-<date>.json`. If the download
cannot be produced, stop and change nothing.

**3 · Honest success reporting.** Report success only after the IndexedDB
transaction fires `oncomplete`. On failure, say what failed, confirm nothing
was changed, and point at the recovery file. `idbPut` already resolves on
`oncomplete`; make sure the import path awaits it rather than assuming.

**4 · A preview of what will happen** before applying: how many books will be
added, their titles, and a clear statement that nothing existing is modified in
either of these two modes.

## Files

- `js/app.js` — import handler (currently around the `#import-file` change
  listener), new mode dialog, recovery backup helper
- `index.html` — the mode dialog markup
- `css/styles.css` — reuse `.modal` and `.compare-*` classes; add as little as
  possible
- `sw.js` — bump `CACHE_VERSION`

No new published asset is expected. If one is added it must go in `SHELL` in
`sw.js` **and** the allowlist in `.github/workflows/pages.yml`.

## Acceptance criteria

- [ ] Importing a v1 backup with **Import as copies** produces exactly today's
      result: books appended, fresh ids, existing books untouched
- [ ] **Import selected books** imports only the checked books
- [ ] Nothing is written until the user confirms in the preview
- [ ] A recovery backup is downloaded before any write, and a failure to
      produce one aborts the import
- [ ] Success is reported only after the transaction completes; a simulated
      write failure reports failure and leaves the library intact
- [ ] Markdown, text and HTML import still work unchanged
- [ ] Damaged JSON, valid JSON with no books, and an empty file still produce
      their existing distinct messages
- [ ] `node tests/compare.test.js` still passes; new engine logic gets tests
- [ ] Browser check: library byte-identical after a cancelled import

## Fixtures

`tests/fixtures/synthetic-libraries.js` provides two small libraries covering
every comparison relationship. Extend it rather than inventing new shapes
inline. Never use real library data.

---

# Plan

## Phase 1 — Documentation and data protection — **done**

Deploy allowlist · `.gitignore` · README corrected to IndexedDB · `CLAUDE.md`,
`AGENTS.md`, `docs/` · measured at 91 MB.

## Phase 2 — Library Manager — **in progress**

Let any user consolidate two compatible libraries without losing or silently
overwriting anything. No library is the master by default.

- **2.1 Comparison (read-only)** — **done**. Engine, report, 38 engine tests,
  15 browser checks.
- **2.2a Import modes, selective import, recovery** — **next**, specified above.
- **2.2b Merge and restore** — blocked on open questions 1 and 2.
  Merge selected books and chapters with per-conflict controls; restore an
  entire library from backup preserving ids. Never auto-resolve by newer or
  longer. Any id collision that forces a remap is recorded in the report and in
  `DECISIONS.md`.

## Phase 3 — Book metadata

Optional, backward-compatible, absent by default: type · status · description ·
primary category · secondary categories · tags · related books · research
objectives · pinned · priority.

User-defined vocabularies. Ships with suggested values for type (living
research collection, source anthology, periodical journal, original manuscript,
working draft, study notebook, reference volume, conversation archive,
completed publication) and status (collecting, developing, writing, revising,
complete, perpetual collection, on hold, archived), all editable; none fixed in
code as the only options. Existing books stay unclassified until the user
assigns metadata.

**Must update `sanitizeBook()` in the same change** or every new field is
dropped on import.

## Phase 4 — Bookshelf

Metadata filters · sort controls · custom shelves and collections · pinned
books · grid and list views · enhanced search · library statistics. Existing
visual identity preserved; the writing interface stays distraction-free.

## Phase 5 — External tool interchange

A documented, versioned JSON interchange format any external tool can target
(Mnemosyne is one such tool): source metadata, transcripts, source URLs, tags
and categories, suggested destination books, analytical outputs, stable source
identifiers. A Research Inbox for reviewing incoming material and assigning it
to books. Nothing is written into an existing manuscript automatically. No
cloud server, no API credentials in browser-side JavaScript. **The app stays
fully functional without any external tool.**

## Phase 6 — Performance and recovery

Real-device testing on iPad · 91 MB import performance and Safari memory
ceilings · IndexedDB transaction reliability and failed writes · storage
persistence and eviction · recovery snapshots · exact image deduplication ·
multiple tabs and conflicting saves. Only then decide whether per-book storage
records are necessary.

---

## Standing constraints

- No private library data in the repository, ever
- No deployment to `main` without approval
- No paid services, accounts, servers or runtime dependencies
- No destructive migration without approval and a recovery backup
- Preserve every working feature
- Bump `CACHE_VERSION` in `sw.js` for any change to a published asset
