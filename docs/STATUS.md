# Status

> **DEVELOPMENT FROZEN (2026-12-08, owner's instruction).** Only [FREEZE.md](FREEZE.md) is current: the build to run, the shortest path to the working library, and the backlog. Everything below is backlog until the owner resumes.

**Branch:** `claude/library-manager` · **Base:** `main` at `a2926cd`
**Updated:** 2026-12-06 (fourth session: D-025 P2, staged Restore) · **Draft PR:** [#6](https://github.com/smr13wpylf/rebel-archives-site/pull/6)

Nothing on this branch is deployed. `main` is unchanged and the live site runs
the previously approved version. `CACHE_VERSION` is v34.

## Proposals awaiting review, and the D-029 fix (2026-12-06)

* **Windows launcher and update manager, two environments** — [LAUNCHER_PROPOSAL.md](LAUNCHER_PROPOSAL.md) (revision 2), [D-028](DECISIONS.md). The working origin is the LAN address `http://192.168.1.183:8081`; the design binds exactly that, refuses if it is not assigned, never substitutes anything. Recommended: Node core + control window + windowless shim. **Revision 5 (2026-12-08): LAUNCH-1a, the sandbox-only command-line launcher engine, is built in `tools/launcher/` and passes 156 synthetic checks in the container; it has not run on Windows. It separates launcher, build, backup, temp and (reference-only) browser storage, can keep builds on removable storage and refuses safely if that storage disappears, changes or is replaced, checks space on the destination volume, never deletes, never touches a browser profile, and cannot reach the working environment. Gate V does not block it; the missing LAN-origin entry may simply be an empty development environment. The Sandbox badge is approved as a separate task. Next gate: optional one-command device milestone, then the control panel (LAUNCH-1b).** **Revision 4 (2026-12-08): the owner's real-device run of the Node diagnostic succeeded with Smart App Control on (Windows 11 Home 26H2); Node architecture accepted; `conhost --headless` failed, so the minimised console is the entry; only 4.18 GB free (disk preflight, no deletion); DHCP and firewall facts documented and untouched; installed apps computed to be the GitHub Pages origin and the LAN origin, and the diagnostic's IndexedDB inventory is known incomplete (NOT data loss), so gate V blocks the working environment until the owner confirms origin, profile and app identity in the browser; revised LAUNCH-1a scope awaits review, no code.** **Revision 3 after a real-device failure: Smart App Control blocked the first LAUNCH-0 diagnostic (`.cmd`).** The launcher must work with Smart App Control on; scripts and locally built programs are ruled out; signed Node + Brave running data files is the design; the diagnostic now runs as `node tools/launch0/diagnose.js`. The Windows version (reported 10; Smart App Control is 11-only) is unverified until the owner's run. No LAUNCH-1 code.
* **"Saved" only after the transaction completes** — [SAVE_STATUS_FIX_PROPOSAL.md](SAVE_STATUS_FIX_PROPOSAL.md), [D-029](DECISIONS.md): **implemented** (headless Chromium on Linux): suite S1–S12 failed 33 checks on the unfixed code and passes 119/0 on the fixed code in both storages; write counts unchanged; `CACHE_VERSION` v35. Real-device check on Brave still to do; iPad unverified.
* D-025 P2's safety restrictions stand; P3, L1, deletion tooling, migration and any activation in the working library are not started.

## D-025 P2 — staged Restore (2026-12-06, owner-approved for synthetic libraries and isolated test profiles only)

Real-device report first: the owner reports five practical checks passed on Brave/Windows for `849569f` (existing v2 library appears, start-up feels faster, books/chapters open,
a test chapter edit saves and survives a refresh). Recorded as [Run 5](DEVICE_TEST_RESULTS.md#run-5--d-025-p1--d-026-l0-build-849569f-on-brave--windows-2026-12-06-owner-reported).
It is **not** integrity verification, measured performance or restore testing.

Built behind `?staged=1` (new storage only; per page load; never stored): plan → room check → recovery file → separate generation database in ≤48 MiB transactions → read back from
storage and checked against a manifest → review → typed `ACTIVATE` → atomic switch → reload; return to a kept library (typed `RETURN`); cancel/discard only what the operation made;
crash recovery. Decisions: [D-027](DECISIONS.md) (before building) and its addendum (what was built and measured). **Nothing activates in any real library, nothing is deleted or
migrated, nothing is deployed or merged.** All numbers are headless Chromium on Linux with synthetic libraries.

* **Scale (0.5 / 1 / 2 GB, 650 books, 9,016 chapters):** stage + verify 31 / 44 / 74 s; transactions 13 / 23 / 43, largest 48.0 MiB, none over 96 MiB; peak JS heap above idle 119 / 112 /
  131 MB (target ≤ 500); every book read back from storage; one changed character found; the library in use byte-identical until approval. All targets met.
* **Tests:** `staged.test.js` 46, `staged.browser.js` 194, `staged-crash.browser.js` 199 (SIGKILL at 20 boundaries + 10 random points + older builds), `staged-scale.browser.js` 33; **full run-all: 31 suites, all passed**.
* **L0 first edit:** 652 records / 11.4 MB in one transaction of 0.2–0.4 s (by `complete`), independent of size; the recount itself writes nothing. **Finding, not changed:** the
  "Saved" label is set when the write is queued, before the transaction completes (see the addendum).
* **Found and fixed during testing:** recount spuriously invalidating the recovery file; replaced duplicate ids not reported; manifest vs an edited generation.
* **Next:** the owner's isolated-profile run, [DEVICE_TESTING.md §M](DEVICE_TESTING.md#m-staged-restore-in-an-isolated-brave-profile-d-025-p2), then review. Known limitations: addendum.

## D-026 L0 and D-025 P1 (2026-12-05, owner-approved; separate commits)

The owner approved D-025 option F **as direction only** and two implementation phases: **D-026 L0** (app-only) and **D-025 P1** (reader and
instruments, no behaviour change). Standing restrictions: no deployment, no merge into `main`, no S2 migration, no S4, no automatic deletion,
no activation of a generation in a real library, no P2 or L1 without a further review. Everything below is **headless Chromium on Linux**, not
a device result.

* **L0** ([DECISIONS.md D-026 addendum](DECISIONS.md)): the shelf prints recorded counts and parses nothing at start-up (9,177 → 0
  `DOMParser` calls); start-up 7.5 / 11.4 / 19.8 s → 3.0 / 4.1 / 6.2 s at 0.5 / 1 / 2 GB; a background pass corrects counts **in memory only and never
  writes** (the first L0 commit did, and in the original storage that lost another tab's edit: found by the owner-requested validation and
  fixed in a separate commit); heap after closing Compare / cancelling Import returns to idle (was 2–3×). Backups before/after differ only
  in `lastTotalWords` (explained) and in the one book the harness edits on purpose, where the old build credited the whole stale count
  (≈36,000 words) as written today for one keystroke and the new one credits nothing.
* **P1** ([D-025 addendum](DECISIONS.md)): the storage module takes a database name and follows an anchor's pointer; older builds refuse
  schema 2; an operation lock (`meta/op`, Web Locks + heartbeat), an advisory storage-room check, leftover/incomplete/abandoned detection
  in plain words, unloaded-chapter stand-ins, and a **test-only** reference of the switch protocol that proves the final check and the
  fence are one transaction. **Nothing activates, migrates, deletes or writes schema 2 in any library.**
* **Tests:** 27 suites green (23 earlier + `generations.test.js`, `l0.browser.js`, `l0-progress.browser.js`, `generations.browser.js`).
* **Recommended next gate:** see [TASKS.md](TASKS.md) item 0000.

## D-024 — large-library backups (2026-12-05)

A real-device import of 241 files on Brave/Windows succeeded (165 books saved on the new storage), after which
**Backup all failed**: `RangeError: Invalid string length` in `JSON.stringify` (V8's string limit is 536,870,888
characters; the library was larger). Redesigned and built, **decision recorded first in [DECISIONS.md D-024](DECISIONS.md)**:
a backup is one file or a **set of ordinary v1 files with a per-book SHA-256 trailer**, written and read as bytes
(`js/backup.js`), never as one string; every part is read back and compared before download; Import, Compare, Check a
backup and every recovery file use the same engine; a damaged or tampered file cannot replace a library; downloads are
paced to a Blob budget; large additions to the new storage are saved in several transactions.
Verified in Node and **headless Chromium on Linux only** (the browser suite `backup.browser.js`; a 640 MB and a
1 GB library through the app; 700 MB and 1.1 GB in Node). **Not verified on Brave/Windows or the iPad** — see
[DEVICE_TESTING.md §L](DEVICE_TESTING.md#l-large-backups-and-restores-on-brave-windows-and-the-ipad). The manifest
CSV/JSON download failure is **not reproduced** (D-024 addendum): downloads now report failures visibly.

## Real-device result for D-024 (owner-reported, 2026-12-05) — [Run 4](DEVICE_TEST_RESULTS.md#run-4--d-024-backups-on-brave--windows-2026-12-05-owner-reported)

| Evidence kind | What |
| --- | --- |
| **Owner-reported (real device)** | On Brave/Windows, after D-024: a **five-part** backup, then (after expanding the library) a **nine-part backup over 1 GB**, were generated and downloaded. Inventory as reported: **649 books and collections, 9,396 chapters, ~24.4 million words, 2,199 image elements** (not independently counted) |
| **Verified here (synthetic, headless Chromium / Node on Linux)** | Backup, read-back, restore into an empty library and re-backup of 636 MB and 1,002 MB libraries; checksums catch a one-byte change; see D-024 addendum |
| **Not established** | Restoring any real backup on any device; restore into a nonempty >1 GB library; independent checksum verification; **original-document conversion fidelity**; iPad behaviour; memory, timing and prompts on the device; whether the manifest-download failure persists |

**Design consequence:** the real library is already >1 GB and growing, and sits on the experimental storage. The open risk is
no longer "can it be backed up" but **"can it be restored or merged into safely"**. Proposed, **not built**: [D-025](DECISIONS.md)
(staged, generation-based restore and consolidation), [D-026](DECISIONS.md) (lazy loading, S3, built on the same record access)
and [PHASE3_METADATA.md](PHASE3_METADATA.md) (book metadata, gated on D-025's protections). All three are for the owner's review.

## Start here (for a fresh session)

**What this is:** Rebel Archives Writing Studio, a free local-first writing PWA. Read
[CLAUDE.md](../CLAUDE.md) first (rules, conventions, how to test), then
[DATA_SCHEMA.md](DATA_SCHEMA.md) before touching library data.

**State.** Branch `claude/library-manager`, draft PR #6, **not deployed, `main` untouched.**
Built and tested: Library Manager (compare, import modes, merge, restore), the
imported-HTML security fix and remote-image block, the storage seam (S0) and the
separate-record storage (S1, **off by default**, `?storage=v2`), device-testing tooling.
**The footnote/caret bug is fixed for a collapsed caret on the iPad (repair 2, Run 3);
selected-word insertion and the other editor checks are still to confirm there.**
`node tests/run-all.js` (see CLAUDE.md for the
Playwright path) passes **23 suites** (Chromium only); `--scale` adds the 156 MB suites.

**Hard gates, do not cross without the owner:**
- **S2** (migrating an existing library to the new storage): needs explicit approval *and*
  a good real-device result. **Not started.**
- **S4** (image deduplication): separate approval.
- Never deploy to `main`; never put real library data in the repo or container.

**Open work, in order** (details in [TASKS.md](TASKS.md)):
0a. **Owner: the file list and batches on the iPad** ([DEVICE_TESTING.md §J](DEVICE_TESTING.md#j-the-file-list-and-batches-on-the-ipad)).
0. **Owner: Word import on the iPad** ([DEVICE_TESTING.md §I](DEVICE_TESTING.md#i-word-docx-import-on-the-ipad)): one file, a batch, then the 241. This is what unblocks the real consolidation. Then 1-4 below.
1. **Owner: the remaining manual editor checks on the iPad**: [DEVICE_TESTING.md §E](DEVICE_TESTING.md#e-footnotes-and-the-toolbar-on-the-ipad) (selected-word note first, then numbering between notes, Cancel, hardware shortcut, the other tools, the heading-on-a-footnoted-paragraph case, reload/backup/import). `?diag=1` stays available if anything misbehaves ([§E0](DEVICE_TESTING.md#e0-find-the-footnote-cause-with-diagnostics)).
2. Owner: re-run the device check page (tool v2) **on the iPad** at 91 and 156 MB; the
   iPad's original-storage edit time is the missing number.
3. Owner: manual app testing, then **large restore + merge on the original storage** ([DEVICE_TESTING.md §G](DEVICE_TESTING.md#g-library-manager-on-the-original-storage-rehearsal-for-the-real-consolidation), the rehearsal for consolidating real libraries) and **HTTPS + service worker + offline** ([§H](DEVICE_TESTING.md#h-https-the-service-worker-and-offline)). Container result 2026-12-02: the worker registers, caches all 11 shell files and works offline under the page policy in Chromium over `127.0.0.1`; this found and fixed a refused tab icon (D-018 addendum). **Open:** the Home Screen `apple-touch-icon` is refused by the policy in Chromium; iOS behaviour unknown, check in §H step 2.
4. Then decide S2, and plan S3 (lazy loading), whose motivation now includes the slower
   start-up of the new storage.

**Full handoff, lessons and a hardware-evidence table: [HANDOFF.md](HANDOFF.md).**

**Where evidence lives:** [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md) (real hardware,
owner-reported), [DECISIONS.md](DECISIONS.md) (D-014 to D-019 are the recent ones),
[STORAGE_MIGRATION_PROPOSAL.md](STORAGE_MIGRATION_PROPOSAL.md).

## Done

**Phase 1 — documentation and data protection.** Deploy allowlist, `.gitignore`,
README corrected to IndexedDB, documentation set, app measured at 91 MB.

**Phase 2.1 — read-only comparison.** `js/compare.js`, Compare button, report.

**Phase 2.2a — import modes and recovery.** Every import previews first.
Import as copies (default) or selected books. A recovery file in the "Backup
all" format must be downloaded *and* confirmed saved by the person
([D-013](DECISIONS.md)); the write is atomic.

**Bulk import (Markdown / text / HTML).** Pick several files at once in **Import**; each
becomes its own new book, split into chapters on its headings exactly as a single file is,
in natural file-name order (chapter2 before chapter10). Files that cannot be imported
(empty, a backup `.json`, not a text file, unreadable) are listed with the reason, never
silently dropped. It reuses the import dialog, so the preview, the recovery file, the atomic
write, the "pick which books" choice and the size warning all apply; a single file is
untouched. 26 Chromium checks; **not yet tried on the iPad** (multi-select in the Files app).
Backups are still imported one at a time (merge/restore need a decision per file).

**Word (.docx) import** ([D-020](DECISIONS.md)). Single or bulk, in the same **Import**: each document
becomes a book, split into chapters on its headings; formatting, lists, tables, links, pictures and
footnotes come across; the file name titles the book when the document has no Title. A native converter
(`js/docx.js`, no dependency; Mammoth evaluated and kept as the fallback) runs entirely on the device,
one file at a time, with a progress dialog (current file, converted, failed, Cancel) and a stop at
~96 MB so a big selection is imported in batches. Reuses the preview, selective import, recovery file
and atomic write, and the HTML cleaner. **Chromium only so far:** 108 checks; 60 pandoc-made documents
agree with Mammoth letter for letter; not yet tried on the iPad ([DEVICE_TESTING.md §I](DEVICE_TESTING.md#i-word-docx-import-on-the-ipad)),
**and never tried on a document saved by Word itself.** D-021 proposes "several documents as chapters
of one book" (not built).

**Import sessions** ([D-022](DECISIONS.md)). A selection of files, or one Word file or picture, opens a
searchable **file list**: every file with its original name, an editable proposed book title (reset
one or all to the file name), one of ten statuses (*Ready for import (not saved yet)* and *Saved to
library* are kept apart), and the reason for any file that was not imported. **Save batch and
continue** converts a selection in batches under the 96 MB safeguard (which shrinks as the library
grows) without reopening the file picker, with a recovery file and atomic write per batch. Each book
records its source file name, size and **SHA-256 fingerprints** (`sources`), so the same file or text
chosen again, in any later session, is reported as a **duplicate** and only added, as a separate book,
if ticked; nothing existing is ever replaced. A **CSV or JSON manifest** lists every file (no
manuscript text), and a **closing summary** accounts for every file selected. PNG/JPG/JPEG/WebP are
recognised and left alone (cover / image-collection proposal in D-022; PDF and EPUB are on the roadmap).
Chromium only: 52 + ~80 + the rewritten bulk and Word suites; **not yet tried on the iPad**
([§J](DEVICE_TESTING.md#j-the-file-list-and-batches-on-the-ipad)).

**Automatic bulk import** ([D-023](DECISIONS.md)). With two or more files the app asks **once** how to
import. *Automatic* (the default): choose naming (the document's title or the file name; a file-name
suffix when titles repeat), what to do with duplicates (skip, add as separate books, or ask, with "do the
same for the rest"), download and confirm **one** recovery file, and the session reads and saves every
batch itself within the same memory budget, each batch its own atomic write. A progress panel offers
**Pause / Resume / Cancel**, and **Close, continue later** while paused. It stops by itself only for a
genuine problem or decision: a batch that could not be saved (nothing changed, Retry), the library
changed outside the import (a fresh recovery file is asked for), a duplicate under "ask", many unreadable
files in a row, a size warning on the original storage. A **journal** in a separate IndexedDB database
(`rebelArchivesImports`, no manuscript text) records an intent before each batch is written and a commit
mark after, so an interrupted session shows a notice and **Resume** (choose the files again; matched by
name and size) settles any half-recorded batch by the book ids actually present and cannot import a file
twice; the fingerprints in `sources` are a second defence. **Roll back** (from the closing report, the
notice or *Import history*) previews, needs a fresh recovery file, and removes only the books this
session added **that are still exactly as imported**; edited books are kept and listed. *Review each
batch* (the earlier flow) is unchanged and remains an option. Chromium only: 93 checks in
`auto-import.browser.js`, a 110 MB library + 122 MB of files in `auto-import-scale.browser.js`
(`--scale`), 69 in `batch.test.js`; **not tried on the iPad**
([§K](DEVICE_TESTING.md#k-automatic-import-on-the-ipad)). Known limits: the original storage does not
detect a second tab (v2 does); the recovery file is valid only while the library changes through this
session (hence the per-batch check); a resume needs the files chosen again.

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

**Editor — footnotes and the caret: fixed on the iPad for a collapsed caret; rest to confirm**
([D-019](DECISIONS.md)). A new footnote always landed at the start of the chapter. Repair 1
failed on iPad Safari 27.2 (it had only passed in Chromium, with a simulated Safari that
shared its own assumption). Re-reading found a real flaw ("freshest wins"). **Repair 2**
commits the caret once at the first toolbar contact, with its text offset as a second
witness, refuses unexplained jumps to the start, and no longer depends on
`document.activeElement`. **iPad Run 3 (`9583a78`):** in three recorded insertions the
committed, insertion and marker offsets were identical (83, 142, 51) and the caret ended one
character after the marker; Safari loses the live selection when the note's text box gets
focus, and the committed bookmark survived it. **Not yet confirmed on the iPad:** a
long-press-selected word (the third case was a collapsed caret), numbering between notes,
Cancel, the hardware shortcut, the other tools, a heading on a paragraph holding a note,
and the reload/export/backup round trip. **Which part of repair 2 mattered is not
established.** The optional local diagnostics (`?diag=1`, `js/diag.js`: positions only, no
manuscript text, nothing sent) are **kept** for troubleshooting. Also fixed and tested:
paragraph style on a paragraph holding a footnote no longer splits it; scene breaks lose
`id="null"`; Ctrl/Cmd+Option+D; no hyperlink tool exists. Footnotes round-trip through save,
reload, export and a JSON backup (in Chromium); Markdown/HTML/text import has never
rebuilt them.

**Device testing** is set up: `tests/device/` (an isolated server, a synthetic check
page that runs on iPad Safari, sample-file generator) and
[DEVICE_TESTING.md](DEVICE_TESTING.md).

## Device results (owner-reported, real hardware) — [full record](DEVICE_TEST_RESULTS.md)

Automatic benchmarks of the new storage against `d614fb4`, synthetic data, isolated
LAN HTTP: **8 runs (25 / 50 / 91 / 156 MB on a Windows laptop with Chromium 158 and on
an iPad with Safari 27.2), 56 of 56 checks passed.** The 156.4 MB library (103 books,
722 records) saved and rebuilt on both; a chapter edit wrote one ~0.3 MB record
(laptop 21–57 ms at 91–156 MB; iPad 7–113 ms); interrupted transactions were
protected; conflicting saves were refused with `ConflictError`.

| 156 MB library | Save | Reload | One edit |
| --- | --- | --- | --- |
| Windows laptop, Chromium 158 | 2080 ms | 977 ms | 57 ms |
| iPad, Safari 27.2 | 975 ms | 624 ms | 113 ms |

**Surprise: both devices saved single-record payloads up to 170 MB**, where the
Linux Chromium used for development refuses anything above 133,169,152 bytes. The
payloads are equivalent (five shapes, three build modes and field trials on/off all
refuse here), so the cause is in the browser and is **unknown**; the earlier claim
that "Chromium refuses ~127 MiB" was over-general and has been corrected everywhere,
including the warning shown to users. See the
[investigation](DEVICE_TEST_RESULTS.md#investigation-133-mb-refused-here-170-mb-accepted-there).

**Still outstanding:** manual application testing; large-library restore and merge
through the app on a device; HTTPS and the service worker under the page policy;
migration of an existing library (S2, not started, gated).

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
| Browser: editor caret, footnotes and toolbar tools (incl. reads that go wrong at each moment, Range/DOM drift, a lying `activeElement`; 3 new cases fail on repair 1) | 51 passed |
| Browser: local caret diagnostics (off by default, three moments in order, positions only, no network) | 26 passed |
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

**Not exercised in the container:** a *real* storage quota (the override is not honoured for a `file://` origin here; an injected `QuotaExceededError` is used and the test says so); the service worker and policy over HTTPS (only `file://` was tested; an attempt to serve locally was declined by the sandbox, so it is unverified); the library changing between the recovery download and the
write (needs a second tab); a *real* quota failure other than the size ceiling;
anything on iPad or Safari.

## Blockers and decisions needed

**1 · PRIORITY ARCHITECTURAL ISSUE: write cost, and (in some builds) a single-record
ceiling** ([D-014](DECISIONS.md)). Re-weighed by the owner on device-check-v2 data: on
the owner's laptop one edit costs **11 ms in the new storage against 904 ms in the
original at 91 MB** (23 ms against 1358 ms at 156 MB), because every save of the
original rewrites the whole library. The ceiling itself is not universal (the owner's
devices saved 170 MB records; one Linux Chromium build refuses above ~127 MiB). Cost of
the new storage: library reconstruction ~6× slower at start, first save ~1.7× slower
(S3). The new storage is off by default, only for a library that starts there, and
**one-way** ([D-017](DECISIONS.md)). Existing libraries (S2) wait for explicit approval
and a good iPad run. [Proposal](STORAGE_MIGRATION_PROPOSAL.md).

**2 · No real-device testing is possible from the development container.**
iPad Safari, the installed Home Screen app, Safari's own limits (the ceiling in
blocker 1 is Chromium's), storage persistence and multi-tab behaviour are all
untested.

**3 · Saving still rewrites the whole library** (439 ms and 391 MB of heap at
91 MB). Not failing; part of the same decision as blocker 1.

**4 · Proposals (2026-12-05). D-026 L0 and D-025 P1 are implemented (see the section at the top); D-025 P2+, D-026 L1+ and Phase 3 are NOT approved.**
[D-025](DECISIONS.md): staged, generation-based restore/merge (approve direction; approve P1 only; accept ≈2× temporary disk;
say whether a second profile/device exists for the first real run). [D-026](DECISIONS.md): lazy loading in phases L0–L4 (L0
is app-only and low risk). [PHASE3_METADATA.md](PHASE3_METADATA.md): book metadata, gated on D-025 P1 and D-026 L1.
**Measured baseline that motivates them** (headless Chromium on Linux, synthetic 650-book libraries; not a device result): the app
holds the whole library (heap ≈ 1.0× its size: 0.5 / 1 / 2 GB → 0.53 / 1.04 / 2.0 GB); opening a same-size backup to compare or import
raises that to ≈ 2×, and the memory is **not released** when the dialog closes, so compare-then-import reaches ≈ 3×. A 1.5 GB library
loaded and backed up, then **crashed the tab** on opening its backup after a comparison. More than half of start-up time is parsing
chapter HTML only to print word counts. Backup all completed at every size tried (up to 2 GB, 16 files).

## Carried-forward risks

- Hostile chapters are stored as imported and cleaned when rendered (D-016); they
  are rewritten only if edited or replaced across the book. Remote images are
  blocked by the page policy (D-018); an HTML *export* has no policy, so opening one
  fetches any remote pictures it names.
- **Footnotes do not survive Markdown, HTML or text *import*** (only a JSON backup
  carries them). **The footnote repair failed once on the iPad; its replacement is confirmed there only
  for a collapsed caret (D-019).** Anything about Safari/iPad behaviour reported as
  working without a device run should be doubted.
- Notes are inserted with `Range.insertNode`, which the browser's own undo does not
  track: undo after adding a note does not remove it.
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
