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

**Phase 2.2a — import modes, selective import, recovery.** Every import now
opens a preview dialog instead of writing at once: the comparison report (when
the library is non-empty), **Import as copies** (default) or **Import selected
books** (every box starts unchecked), and a plain statement of what will be
added and that nothing existing is modified. A recovery file in the "Backup all"
format must be downloaded *and* confirmed saved by the person before the write;
the app proves it parses back to the same counts but cannot know the download
landed ([D-013](DECISIONS.md#d-013--a-download-request-is-not-a-saved-file-a-failed-import-changes-nothing--2026-12-01)).
The write goes through `commitNewBooks()`: memory changes only after the
transaction's `oncomplete`, and failure leaves storage and memory untouched.
Applies to Markdown, text and HTML imports too. `CACHE_VERSION` is now v17.

**Decisions recorded for 2.2b** (D-010 to D-012): whole-chapter merge keeping
either or both versions; restore allowed into a non-empty library under four
conditions; expandable side-by-side previews with manuscript text excluded from
saved reports by default. Nothing for 2.2b is built yet.

Why these behave as they do: [DECISIONS.md](DECISIONS.md).
What the data looks like: [DATA_SCHEMA.md](DATA_SCHEMA.md).

## Test results

All **simulated** — headless Chromium on Linux. Synthetic fixtures only; no
real library data has ever been used.

| Suite | Result | How to run |
| --- | --- | --- |
| Comparison engine, 38 assertions | 38 passed | `node tests/compare.test.js` |
| Comparison UI, 15 browser checks | 15 passed (Phase 2.1; a smoke re-check after the 2.2a refactor also passed) | Playwright, see below |
| Import dialog, 40 browser checks | 40 passed | Playwright, see below |
| Existing features after the change | editor, notes, find/replace, export, import all intact | Playwright |
| Deploy assembly | 7 expected assets, no docs | shell, see workflow |
| 91.4 MB library behaviour | usable; figures in DATA_SCHEMA | Playwright |

The engine suite needs nothing but Node and is the first thing to run after any
change to `js/compare.js`. Browser checks drive `file:///…/index.html` with
Playwright against headless Chromium; they are not committed because they need
a dependency the app itself does not have.

The 2.2a import checks covered: dialog opens and nothing is written until
confirm; storage byte-identical after a cancelled import; recovery file equals
the stored library; Import stays disabled after the download is *requested* and
enables only on the person's confirmation; copies append with fresh ids and
existing books untouched; selected mode imports only the ticked books; a
simulated aborted write (transaction aborted after `put`) reports failure, keeps
the dialog open and leaves storage, memory and a reload unchanged; a recovery
file that cannot be produced blocks the import; Markdown, damaged JSON, JSON
with no books and an empty file keep their messages; an empty library skips the
recovery step; the dialog fits 390 px. **Not exercised:** the library changing
between recovery download and import (the stamp check) — the modal prevents
editing, so it needs a second tab; and a real quota failure, only a simulated
abort.

The single most important browser assertion, worth keeping in any future
suite: **stored data is byte-identical before and after a comparison.**

## Blockers

**1 · No real-device testing is possible from the development container.**
iPad Safari, the installed Home Screen app, Safari memory limits at 91 MB,
storage persistence and eviction, and multi-tab behaviour are all untested.
Phase 6 conclusions — particularly whether per-book storage records are needed
— cannot be reached without the owner running tests on their own devices.

**2 · Storage has no headroom.** Every save rewrites the entire library
(439 ms and 391 MB of heap at 91 MB). Not failing, but one scale step from it,
and an iPad would fail first. Deliberately deferred; see
[D-003](DECISIONS.md#d-003--measure-before-re-architecting-storage--2026-12-01).

## Carried-forward risks

- `sanitizeBook()` is a field whitelist: any new schema field is silently
  dropped on import unless added there in the same change. This will bite
  Phase 3 if forgotten.
- The recovery file is built by serialising and re-parsing the whole library
  in memory. At 91 MB that roughly triples transient memory on top of the
  existing save cost; untested on iPad. A failure blocks the import safely, but
  could make importing into a very large library impossible there.
- Imports mint fresh ids, so books already copied between devices no longer
  share an id. Comparison works around it; merging must handle it explicitly.
