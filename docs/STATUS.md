# Status

**Branch:** `claude/library-manager` · **Base:** `main` at `a2926cd`
**Updated:** 2026-12-01 · **Draft PR:** [#6](https://github.com/smr13wpylf/rebel-archives-site/pull/6)

Nothing on this branch is deployed. `main` is unchanged and the live site runs
the previously approved version. `CACHE_VERSION` is v18.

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
- Found and fixed on the way: opening the import dialog on a crafted file ran
  its script ([D-016](DECISIONS.md)); restoring the same file twice differed in
  spine colour.

## Test results

All **simulated**: headless Chromium on Linux, synthetic fixtures only, no real
library data. Run everything with `node tests/run-all.js` (see
[tests/README.md](../tests/README.md)).

| Suite | Result |
| --- | --- |
| Comparison engine | 38 passed |
| Merge engine (incl. randomised no-loss and repeat checks; 3,000-pair stress run once) | 63 passed |
| Browser: smoke, import, merge, restore | 5 + 36 + 34 + 22 passed |
| Engine at 91 MB + 65 MB (156 MB combined) | 14 passed |
| Browser at 91 MB + 30 MB / + 65 MB | 18 passed |

Scale figures from this container (a regression signal, not a device claim):
analysing 156 MB of libraries took about 1.1 s in Node and about 1.3 s in the
page; building and verifying a 91 MB recovery file about 1 s; a 115 MB result
saved in under a second.

**Not exercised:** the library changing between the recovery download and the
write (needs a second tab); a *real* quota failure other than the size ceiling;
anything on iPad or Safari.

## Blockers and decisions needed

**1 · The library cannot exceed ~127 MiB in Chromium. Decision needed.**
Measured, not guessed: IndexedDB refuses a value over 133,169,152 bytes, and the
library is one value. 91 MB + 65 MB = 156 MB **cannot be saved**; the app warns
beforehand, refuses safely and says why (test: `scale.browser.js`, scenario B).
Autosave will hit the same wall as a library grows. Options, with trade-offs, in
[D-014](DECISIONS.md): per-book records, exact image deduplication, or merging
in smaller pieces. Choosing is yours; the first is a migration of the primary
copy and needs your approval.

**2 · No real-device testing is possible from the development container.**
iPad Safari, the installed Home Screen app, Safari's own limits (the ceiling in
blocker 1 is Chromium's), storage persistence and multi-tab behaviour are all
untested.

**3 · Saving still rewrites the whole library** (439 ms and 391 MB of heap at
91 MB). Not failing; part of the same decision as blocker 1.

## Carried-forward risks

- **A crafted backup can run script when its chapter is opened.** The editor
  assigns stored chapter HTML to `innerHTML`. Import-time paths are now inert
  (D-016); the editor is not. Needs its own milestone.
- `sanitizeBook()` is a field whitelist: a new schema field is silently dropped
  on import and restore unless added there in the same change. Phase 3 will hit
  this if forgotten.
- A recovery file serialises and re-parses the whole library in memory. Fine at
  91 MB here; untested on iPad.
- Book-level fields (title, author, cover, goals) are not merged: the destination
  keeps its own.
- A merge's "keep the file's version" overwrites a chapter; the old text then
  lives only in the recovery file. The UI says so.
