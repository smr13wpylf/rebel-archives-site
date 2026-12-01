# Status

**Branch:** `claude/library-manager` · **Base:** `main` at `a2926cd`
**Updated:** 2026-12-01 · **Draft PR:** [#6](https://github.com/smr13wpylf/rebel-archives-site/pull/6)

Nothing on this branch is deployed. `main` is unchanged and the live site runs
the previously approved version. `CACHE_VERSION` is v21.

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

**Storage S1 — the separate-record backend, off by default** ([D-017](DECISIONS.md)).
`js/storage-v2.js` keeps a library in its own database (`rebelArchives2`), one
record per book and chapter, saved in one atomic transaction that writes only what
changed and checks a write generation so two tabs or a stale copy cannot overwrite
each other. Enabled only with `?storage=v2`, only in a browser with no library, and
never touching the original database. **No existing library is migrated, deleted or
moved.** A badge shows when it is in use.

**Privacy — remote images in imported content are no longer fetched** ([D-018](DECISIONS.md)).
Embedded pictures are untouched and original addresses stay in the stored text.

**Device testing** is set up: `tests/device/` (an isolated server, a synthetic check
page that runs on iPad Safari, sample-file generator) and
[DEVICE_TESTING.md](DEVICE_TESTING.md).

## Measurements (headless Chromium on Linux; **not** a device result)

91 MB library, synthetic, this machine:

| | Original storage | New storage |
| --- | --- | --- |
| Load | 0.7 s | 0.6 s |
| JS heap after load | 186 MB | 188 MB |
| One edit, transaction time | 336–377 ms (whole library) | 3–5 ms (3 records, largest 0.3 MB) |
| Merge 65 MB file in (156 MB combined, ~150 MB result) | **refused** | **saved**, 0.2–0.3 s, 626 records |
| Storage used (estimate) | — | 91.5 MB → 150.2 MB |
| Backup all of the 150 MB library | — | 1.4 s; 564 + 204 chapters checked character by character against their sources |
| Killed 15 / 60 / 120 ms into the save | — | library exactly as before, every time |
| Killed 1.5 s into the save | — | complete merge |

Memory is **not** improved by S1: the whole library is still held in memory
(S3 is the fix). Headless Chromium has no memory ceiling like an iPad's.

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
| Record layout (split / join / diff, 2,000-step simulation, mutation-checked) | 68 passed |
| Browser: original storage unchanged | 8 passed |
| Browser: new storage (off by default, byte-identical backup, minimal writes, aborts, retry, kill, quota, two tabs, stale builds, newer format) | 40 passed |
| Browser: remote images not fetched | 9 passed |
| Device tooling (server allow-list, check page) | 30 + 3 passed |
| 156 MB on the new storage (`--scale`) | 22 passed |
| Engine at 91 MB + 65 MB (156 MB combined) | 14 passed |
| Browser at 91 MB + 30 MB / + 65 MB | 18 passed |

Scale figures from this container (a regression signal, not a device claim):
analysing 156 MB of libraries took about 1.1 s in Node and about 1.3 s in the
page; building and verifying a 91 MB recovery file about 1 s; a 115 MB result
saved in under a second.

**Not exercised:** a *real* storage quota (the override is not honoured for a `file://` origin here; an injected `QuotaExceededError` is used and the test says so); the service worker and policy over HTTPS (only `file://` was tested; an attempt to serve locally was declined by the sandbox, so it is unverified); the library changing between the recovery download and the
write (needs a second tab); a *real* quota failure other than the size ceiling;
anything on iPad or Safari.

## Blockers and decisions needed

**1 · PRIORITY ARCHITECTURAL ISSUE: the library cannot exceed ~127 MiB in
Chromium** ([D-014](DECISIONS.md)). Mitigated, not solved: the new storage
(S1) has no such ceiling and saves the 156 MB case, but it is off by default,
only for a library that starts there, and **one-way** ([D-017](DECISIONS.md)).
Existing libraries (S2) wait for your explicit approval and a successful
iPad run of [DEVICE_TESTING.md](DEVICE_TESTING.md). Proposal:
[STORAGE_MIGRATION_PROPOSAL.md](STORAGE_MIGRATION_PROPOSAL.md).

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
