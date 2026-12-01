# Status

**Branch:** `claude/library-manager` · **Base:** `main` at `a2926cd`
**Updated:** 2026-12-01

Nothing on this branch is deployed. `main` is unchanged and the live site runs
the previously approved version.

## Done

**Phase 1 — documentation and data protection.** Deploy restricted to an
allowlist of application assets (was publishing the whole repository);
`.gitignore` added; README corrected to IndexedDB; this documentation set
created; the app measured at a 91 MB library.

**Phase 2.1 — read-only library comparison.** `js/compare.js` plus a Compare
button and report dialog. Detects matching book and chapter ids, exact
duplicate content, matching titles, overlapping chapters, chapters citing the
same source, versions edited on both sides, records unique to each side, empty
and untitled records, and ids reused for different books. Writes nothing.

Why these behave as they do: [DECISIONS.md](DECISIONS.md).
What the data looks like: [DATA_SCHEMA.md](DATA_SCHEMA.md).

## Test results

All **simulated** — headless Chromium on Linux. Synthetic fixtures only; no
real library data has ever been used.

| Suite | Result | How to run |
| --- | --- | --- |
| Comparison engine, 38 assertions | 38 passed | `node tests/compare.test.js` |
| Comparison UI, 15 browser checks | 15 passed | Playwright, see below |
| Existing features after the change | editor, notes, find/replace, export, import all intact | Playwright |
| Deploy assembly | 7 expected assets, no docs | shell, see workflow |
| 91.4 MB library behaviour | usable; figures in DATA_SCHEMA | Playwright |

The engine suite needs nothing but Node and is the first thing to run after any
change to `js/compare.js`. Browser checks drive `file:///…/index.html` with
Playwright against headless Chromium; they are not committed because they need
a dependency the app itself does not have.

The single most important browser assertion, worth keeping in any future
suite: **stored data is byte-identical before and after a comparison.**

## Blockers

**1 · Three design questions must be answered before parts of Phase 2.2.**
Listed in [DECISIONS.md](DECISIONS.md#open-questions): whole-chapter versus
paragraph-level merging, whether restore may replace a non-empty library, and
how much of a differing chapter the report should show. The next assignment in
[TASKS.md](TASKS.md) is deliberately scoped to work that none of these block.

**2 · No real-device testing is possible from the development container.**
iPad Safari, the installed Home Screen app, Safari memory limits at 91 MB,
storage persistence and eviction, and multi-tab behaviour are all untested.
Phase 6 conclusions — particularly whether per-book storage records are needed
— cannot be reached without the owner running tests on their own devices.

**3 · Storage has no headroom.** Every save rewrites the entire library
(439 ms and 391 MB of heap at 91 MB). Not failing, but one scale step from it,
and an iPad would fail first. Deliberately deferred; see
[D-003](DECISIONS.md#d-003--measure-before-re-architecting-storage--2026-12-01).

## Carried-forward risks

- `sanitizeBook()` is a field whitelist: any new schema field is silently
  dropped on import unless added there in the same change. This will bite
  Phase 3 if forgotten.
- Imports mint fresh ids, so books already copied between devices no longer
  share an id. Comparison works around it; merging must handle it explicitly.
