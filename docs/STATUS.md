# Status

**Branch:** `claude/library-manager` · **Base:** `main` at `a2926cd`
**Updated:** 2026-12-01 · **Draft PR:** [#6](https://github.com/smr13wpylf/rebel-archives-site/pull/6)

Nothing on this branch is deployed. `main` is unchanged and the live site runs
the previously approved version. `CACHE_VERSION` is v20.

## Done

**Phase 1 — documentation and data protection.** Deploy allowlist, `.gitignore`,
README corrected to IndexedDB, documentation set, app measured at 91 MB.

**Phase 2.1 — read-only comparison.** `js/compare.js`, Compare button, report.

**Phase 2.2a — import modes and recovery.** Every import previews first.
Import as copies (default) or selected books. A recovery file in the "Backup
all" format must be downloaded *and* confirmed saved by the person
([D-013](DECISIONS.md)); the write is atomic.

**Phase 2.2b — merge and restore.** `js/merge.js` plus modes in the same dialog.

- *Merge:* combine a file into this library chapter by chapter. Complementary
  books with a matching title are offered but need an explicit choice; chapters
  can be ticked individually; differing chapters keep both versions by default,
  with an expandable side-by-side text preview; exact duplicates are never
  added; the merged chapter order is previewed per book; repeating a merge
  changes nothing ([D-010](DECISIONS.md), [D-015](DECISIONS.md)).
- *Restore:* replace the library from a full backup, ids preserved, only after
  strict validation, a confirmed recovery file and a typed confirmation
  ([D-011](DECISIONS.md)).
- Saved comparison reports still exclude manuscript text ([D-012](DECISIONS.md)).
- Found and fixed on the way: restoring the same file twice differed in spine
  colour.

**Security — imported chapter HTML can no longer run script** ([D-016](DECISIONS.md)).
Two independent layers: `cleanHTML()` before any chapter HTML reaches a live
element (editor, find/replace, exports, print, HTML-file import, paste), and a
Content-Security-Policy in `index.html`. Legitimate content is returned
byte-for-byte. Proven by mutation: with the cleaner off, active markup reaches
the editor in 29 of 29 hostile chapters and script runs in none (the policy
held alone); with both off the page is hijacked.

**Storage S0 — the seam and the record layout** ([proposal](STORAGE_MIGRATION_PROPOSAL.md)).
`js/store.js` (pure, Node-testable): `split` / `join` / `diff` turn the library into
meta, book and chapter records and back, losslessly (unknown fields, key order,
ids, `__proto__`, NUL, byte-identical backup), refuse ambiguous ids instead of
overwriting, and report exactly what changed. The app now reaches storage only
through a `backend` object whose only implementation is the original
single-record storage, with **identical writes**. No second database exists, and
a test asserts that.

## Test results

All **simulated**: headless Chromium on Linux, synthetic fixtures only, no real
library data. Run everything with `node tests/run-all.js` (see
[tests/README.md](../tests/README.md)).

| Suite | Result |
| --- | --- |
| Comparison engine | 38 passed |
| Merge engine (incl. randomised no-loss and repeat checks; 3,000-pair stress run once) | 63 passed |
| Browser: smoke, import, merge, restore | 5 + 36 + 34 + 22 passed |
| Browser: security (29 hostile vectors × every render path; legitimate content unchanged) | 64 passed |
| Engine at 91 MB + 65 MB (156 MB combined) | 14 passed |
| Browser at 91 MB + 30 MB / + 65 MB | 18 passed |

Scale figures from this container (a regression signal, not a device claim):
analysing 156 MB of libraries took about 1.1 s in Node and about 1.3 s in the
page; building and verifying a 91 MB recovery file about 1 s; a 115 MB result
saved in under a second.

**Not exercised:** the service worker and policy over HTTPS (only `file://` was tested; an attempt to serve locally was declined by the sandbox, so it is unverified); the library changing between the recovery download and the
write (needs a second tab); a *real* quota failure other than the size ceiling;
anything on iPad or Safari.

## Blockers and decisions needed

**1 · PRIORITY ARCHITECTURAL ISSUE: the library cannot exceed ~127 MiB in
Chromium.** Measured: IndexedDB refuses a value over 133,169,152 bytes, and the
library is one value. 91 MB + 65 MB = 156 MB **cannot be saved**; the app warns
beforehand, refuses safely and says why (`scale.browser.js`, scenario B).
Autosave hits the same wall as a library grows, and every save already rewrites
everything. A phased migration to separate book, chapter and image records, with
the portable JSON unchanged, is **proposed, not approved**:
[STORAGE_MIGRATION_PROPOSAL.md](STORAGE_MIGRATION_PROPOSAL.md). Two measured
facts shape it: raising the database version is blocked while the app is open in
another tab, and the current build shows an *empty* library against a version-2
database, so the proposal uses a separate database and never touches the old one.

**2 · No real-device testing is possible from the development container.**
iPad Safari, the installed Home Screen app, Safari's own limits (the ceiling in
blocker 1 is Chromium's), storage persistence and multi-tab behaviour are all
untested.

**3 · Saving still rewrites the whole library** (439 ms and 391 MB of heap at
91 MB). Not failing; part of the same decision as blocker 1.

## Carried-forward risks

- Hostile chapters are stored as imported and cleaned when rendered (D-016); they
  are rewritten only if edited or replaced across the book. Remote images are
  still allowed, so a hostile file can cause a picture request on open.
- Chromium logs a console error per inline handler it parses under the policy,
  even in an inert document.
- `sanitizeBook()` is a field whitelist: a new schema field is silently dropped
  on import and restore unless added there in the same change. Phase 3 will hit
  this if forgotten.
- A recovery file serialises and re-parses the whole library in memory. Fine at
  91 MB here; untested on iPad.
- Book-level fields (title, author, cover, goals) are not merged: the destination
  keeps its own.
- A merge's "keep the file's version" overwrites a chapter; the old text then
  lives only in the recovery file. The UI says so.
