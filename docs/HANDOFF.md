# Handoff

For a fresh session or a new contributor. Read [CLAUDE.md](../CLAUDE.md) first (rules,
conventions, how to run the tests), then [STATUS.md](STATUS.md) (current state) and
[TASKS.md](TASKS.md) (what is next). This page adds what those do not: how much each claim
is *worth*, and the traps already fallen into.

## Where things stand

- **Branch** `claude/library-manager`, **draft PR #6**. `main` is untouched and **nothing is
  deployed**. Never merge or deploy without the owner.
- **No existing library has ever been migrated, moved or deleted.** The new storage is off by
  default, one-way, and only for a library that starts in it.
- Built: Library Manager (compare, import modes, merge, restore), imported-HTML security fix
  and remote-image block, storage seam (S0), separate-record storage (S1), device-testing
  tooling, editor caret/footnote repair, optional local caret diagnostics.
- `node tests/run-all.js` (Playwright via `NODE_PATH=$(npm root -g)`) passes **23 suites**;
  `--scale` adds the 156 MB suites.

## D-025 P2: staged Restore (2026-12-06)

`js/staged.js` + the "Staged restore…" dialog (`?staged=1`, new storage only). Read [D-027 and its addendum](DECISIONS.md) first. Things that will cost time:
- **Everything is synthetic and headless Chromium on Linux.** The owner's Run 5 (`849569f`, five checks on Brave/Windows) says nothing about staged restore, which did not exist then. The
  first real run is to be in a separate Brave profile ([DEVICE_TESTING.md §M](DEVICE_TESTING.md#m-staged-restore-in-an-isolated-brave-profile-d-025-p2)); do not describe it as device-verified before then.
- **Nothing in a real library activates, deletes or migrates.** `?staged=1` is per page load and is never stored; the working library (port 8081) must never see it.
- The final check and the write that stops other tabs are **one** IndexedDB transaction; do not split them. The initiating tab holds its own write chain (`stagedHold`).
- Anything that discards a database must first confirm `meta/stage.opId`; discard deletes the database **first**, the operation record second; never discard what the anchor's control names.
- The manifest is used only while `manifest.gen === control.gen`; a later edit makes the check structural, by design.
- The L0 recount must stand aside for any dialog that compares the library with a recovery file (`recountBlocked`); a derived count changing under the dialog invalidated the recovery file.
- `sanitizeBook()` is still a whitelist: a Phase 3 field must be added there or staged restore drops it (the report names dropped fields).
- Tests: `tests/browser/staged*.browser.js` (`ONLY=a,b,…` selects sections; Chromium locks a killed profile: the crash suite removes `Singleton*`). Scale: `SIZES=500,1000,2000 node --max-old-space-size=8192 tests/browser/staged-scale.browser.js`.
- Open finding: the "Saved" label precedes the transaction's `complete` (addendum); unchanged, awaiting a decision.

## Real-device D-024 result and what is proposed next (2026-12-05, second session)

The owner reports (not verified by the assistant; no logs supplied) that Brave/Windows produced and downloaded a **five-part**
and then a **nine-part, >1 GB** backup; the library is now **649 books, 9,396 chapters, ~24.4 M words, 2,199 images** and
will keep growing to multi-gigabyte. See [DEVICE_TEST_RESULTS.md Run 4](DEVICE_TEST_RESULTS.md) for the table of what is
reported, synthetic, and unknown. **Do not say** that restoration, conversion fidelity or independent checksum
verification has been established: none has. Proposals awaiting review, none implemented: **D-025** (staged
restore/consolidation with generations), **D-026** (lazy loading), `PHASE3_METADATA.md`. The existing storage code is unchanged.

## D-024: large-library backup

A real Brave/Windows run (241 files, 165 books, new storage) ended with **Backup all failing on V8's string limit**.
The fix is a new engine, `js/backup.js` (streamed writer, per-book SHA-256 trailer, parts/sets, byte-span reader),
used by Backup all, recovery files, Import, Compare and the original-storage download. Read
[DECISIONS.md D-024](DECISIONS.md) before touching it. Things that cost time and will again:
- **Do not make a Blob bigger than ~384 MB or hold more than ~512 MB of Blobs at once** (headless Chromium returns
  `NotReadableError`; downloads are paced by a Blob budget in `app.js`). Brave/iPad limits are unknown.
- **One IndexedDB transaction of ~600 MB can be refused** ("Failed to write blobs" in a persistent profile,
  `QuotaExceededError` in an ephemeral one when the library already has books). Additions to the new storage are therefore
  committed in ≤96 MB transactions; *replacing* a library that has books is still one atomic transaction (staged restore is
  designed, not built).
- The reader never decodes a file as one string: do not "simplify" it to `Blob.text()` + `JSON.parse`.
- `integrity` is a file property, not library data: `sanitizeBook()` must never see it; tests that compare a downloaded
  backup with a library use `t.libraryOf()` / `t.withoutTrailer()`.

## How much to trust each thing

"Chromium" below means the Playwright Chromium in the development container (Linux, headless).
**It is not a Safari result, and not a Windows result.**

| Capability | Chromium (container) | Windows laptop (owner) | iPad Safari 27.2 (owner) |
| --- | --- | --- | --- |
| Library Manager: compare, import, merge, restore | tested, incl. 156 MB | not tested | **not tested** |
| Service worker + page policy + offline | tested over `http://127.0.0.1` (secure context): registers, caches 11 files, loads and saves offline | not tested | **not tested**; real HTTPS origin and Home Screen app untested ([§H](DEVICE_TESTING.md#h-https-the-service-worker-and-offline)). Home Screen `apple-touch-icon` refused by the policy in Chromium (D-018 addendum) |
| Imported-HTML security, remote-image block | tested (29 hostile vectors; the page policy alone stopped every script with the cleaner off; both off = hijacked) | not tested | **not tested**; HTTPS + service worker under the policy **not tested anywhere** |
| New storage (S1): saves, edits, aborts, two tabs, 156 MB | tested | **device check passed** (Runs 1-2) | **device check passed** (Run 1); v2 numbers not yet taken |
| Word (.docx) import, single and bulk (D-020) | tested: 108 checks, 241 files in ~9 s, hostile and damaged files; 60 pandoc docs match Mammoth letter for letter. **No document saved by Word/Pages/Google Docs has been tried** | not tested | **not tested**; `DecompressionStream('deflate-raw')` in Safari unverified ([§I](DEVICE_TESTING.md#i-word-docx-import-on-the-ipad)) |
| Bulk import of several text files | tested (38 checks) | not tested | **works** (owner: a 241-file selection; only the 2 non-Word files were recognised, which is why D-020 exists) |
| Import sessions: file list, batches, duplicates, manifest, reconciliation (D-022) | tested: `batches.browser.js` (~80 checks), `batch.test.js` (52); several batches from one picker use, duplicates across reloads, nothing existing changed | not tested | **not tested**: retained `File` handles between batches, hashing speed, the 192 MiB memory assumption ([§J](DEVICE_TESTING.md#j-the-file-list-and-batches-on-the-ipad)) |
| Automatic bulk import, journal, resume, rollback (D-023) | tested: `auto-import.browser.js` (93), `auto-import-scale.browser.js` (13, `--scale`: 110 MB library + 122 MB of files in 3 batches), `batch.test.js` (69); one recovery file, journal checkpoints, interruption + resume, rollback keeps edited books | not tested | **not tested**: files staying readable across many unattended batches, backgrounding the tab mid-run, the 192 MiB memory assumption ([§K](DEVICE_TESTING.md#k-automatic-import-on-the-ipad)) |
| Footnote lands at the caret | tested incl. emulations | not tested | **confirmed, collapsed caret** (Run 3); selected word **unconfirmed** |
| Other toolbar tools at the caret, numbering between notes, Cancel, hardware shortcut | tested | not tested | **unconfirmed** ([DEVICE_TESTING.md §E](DEVICE_TESTING.md#e-footnotes-and-the-toolbar-on-the-ipad)) |
| Whole-library single record > ~127 MiB | **refused** (that build) | **accepted** (170 MB) | **accepted** (170 MB) |
| D-024 backup of a >1 GB real library (5 then 9 parts) | tested synthetic to 1 GB | **owner-reported: generated and downloaded**; files not inspected, restore not tried | not tested |
| One edit at 91 MB, original vs new storage | 336-377 ms vs 3-5 ms | 904 ms vs 11 ms | original storage **not yet measured on the iPad** |

Evidence and provenance: [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md) (owner-reported;
the assistant ran none of the device tests).

## Open work, in order

0. **Owner:** Word import on the iPad ([§I](DEVICE_TESTING.md#i-word-docx-import-on-the-ipad)): the research collection is mostly `.docx`, so this is the gate to the real consolidation.
1. **Owner:** remaining manual editor checks on the iPad: [DEVICE_TESTING.md §E](DEVICE_TESTING.md#e-footnotes-and-the-toolbar-on-the-ipad)
   (selected word first).
2. **Owner:** device check page v2 on the **iPad** at 91 and 156 MB, then "Find the
   single-record limit" last.
3. **Owner:** large restore + merge through the app **on the original storage** ([§G](DEVICE_TESTING.md#g-library-manager-on-the-original-storage-rehearsal-for-the-real-consolidation)); HTTPS + service worker + Home Screen icon ([§H](DEVICE_TESTING.md#h-https-the-service-worker-and-offline)). There is no deployed preview of this branch: Pages deploys `main` only, so §H needs a tunnel or an approved deploy.
4. **Then decide S2** (migrating an existing library): explicit owner approval **and** a good
   result from 1-3. **Not started. Do not start it without both.**
5. Planning only: S3 (lazy loading; also the ~6x slower start-up of the new storage), S4
   (image deduplication, separate approval), Phase 3 (book metadata: remember `sanitizeBook()`).

Optional, not blocking: why 170 MB single records are accepted on the owner's devices (D-014);
rebuilding footnotes on Markdown/HTML/text import (never worked; D-019); note insertion is not
undoable (`Range.insertNode` bypasses the browser's undo).

## Tools worth keeping

- **`?diag=1`** (`js/diag.js`): local caret diagnostics. Positions only, no manuscript text,
  no network, in memory until you copy or save. `?diag=0` or **Turn off** removes it.
  [DEVICE_TESTING.md §E0](DEVICE_TESTING.md#e0-find-the-footnote-cause-with-diagnostics).
- **`tests/device/`**: an isolated static server, a self-running check page (also runs on an
  iPad), and a sample-file generator. [DEVICE_TESTING.md](DEVICE_TESTING.md).
- **`?storage=v2`**: the experimental storage (see CLAUDE.md for its rules).

## Lessons from this project (read before fixing something on a device)

1. **A simulation that shares the fix's assumption proves nothing.** The first footnote
   repair passed a simulated "WebKit resets the caret on focus" test and failed on the iPad.
   Until a device confirms a Safari behaviour, call it *unverified* in the commit, the docs
   and the report. Prefer a diagnostic that records the real device over a cleverer
   emulation.
2. **Make new tests fail on the old code.** Stash the fix (`git stash push -- js/app.js`),
   run the new suite, confirm it fails, pop. Several tests here were wrong the first time.
3. **Emulate by changing what the app reads, not where focus is.** Moving the selection into
   the editor steals focus from a dialog and makes the test driver type into the chapter.
4. **A generalisation from one measurement is a claim.** "Chromium refuses 127 MiB" was one
   build; the owner's Chromium 158 accepted 170 MB. Re-check the places it was repeated,
   including text shown to users.
5. **The page policy refuses inline scripts.** Tests must use `page.evaluate`, never
   `addScriptTag`. Blocked requests appear in DevTools as attempted-then-failed with reason
   `csp`: assert that none *reached* the network.
6. **Details that cost time:** Chromium turns a space at an insertion point into a non-breaking
   space (match `[\s ]`); `execCommand` with a `null` argument writes the text "null";
   `formatBlock` splits a paragraph that holds an uneditable inline (footnote marker);
   `selectionchange` is asynchronous, so record the caret on `blur`; `file://` resolves
   `//host/x` to `file://host/x` (a network share on Windows).
7. **The sandbox declined starting a background web server.** Use the in-process server test
   (`tests/device/serve.test.js`) rather than a long-running listener; the real HTTPS check
   needs the owner and the deployed preview.
8. **Say what you did not test.** Every report here lists it; keep doing that.

## Map

Files: see the tree in [CLAUDE.md](../CLAUDE.md). Decisions: [DECISIONS.md](DECISIONS.md)
(**D-014 to D-019** are the recent ones). Data layout: [DATA_SCHEMA.md](DATA_SCHEMA.md).
Storage plan: [STORAGE_MIGRATION_PROPOSAL.md](STORAGE_MIGRATION_PROPOSAL.md). Tests:
[../tests/README.md](../tests/README.md).
