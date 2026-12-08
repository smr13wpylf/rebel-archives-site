# Tests

Synthetic data only. Nothing here is published (the deploy workflow copies
named application directories, not `tests/`).

| Suite | Needs | What it covers |
| --- | --- | --- |
| `compare.test.js` | Node | the read-only comparison engine |
| `merge.test.js` | Node | merge planning, restore validation, idempotence, a randomised no-loss check |
| `merge.scale.test.js` | Node, ~1 GB RAM | the engine on ~91 MB + ~65 MB (156 MB) |
| `backup.test.js` | Node | the large-library backup engine (D-024): the writer equals `JSON.stringify` byte for byte, the byte-span reader at every slice size, per-book checksums, truncation, parts and sets (missing, duplicate, foreign), a book too large |
| `backup.scale.test.js` | Node, `--scale`, ~4 GB RAM, `--max-old-space-size=8192` | a 700 MB library as parts and a 1.1 GB library as one streamed file: written, read back from disk and compared; one changed byte caught; the string limit shown with the call that failed on the device |
| `browser/backup.browser.js` | Playwright | Backup all as one file and as a 150 MB set of parts, Save again, Check a backup, tampered file blocks restore, v1 / bare / single / Markdown / damaged / empty paths unchanged, missing/duplicate/foreign parts named, restore from a set into a clean device, failed download reported, no network |
| `browser/backup-scale.browser.js` | Playwright, `--scale`, minutes | a 640 MB library (set `BACKUP_SCALE_MB=1000` for ~1 GB) backed up through the app as parts, read back from disk, restored on an empty device, backed up again and compared with the source; and the all-or-nothing replacement of a library that already has books |
| `browser/smoke.browser.js` | Playwright | Compare, Backup all, editor save |
| `browser/import.browser.js` | Playwright | import dialog, recovery gate, failed writes |
| `browser/docx.browser.js` | Playwright | Word import: formatting, headings to chapters, lists, tables, links, pictures, notes, text boxes, hostile and damaged files, files from python-docx / pandoc / LibreOffice when installed, a 241-file mixed selection, progress, Cancel, the batch size stop, source files unchanged |
| `batch.test.js` | Node | `js/batch.js`: SHA-256 against Node's, file classes, the memory budget curve, provenance cleaning, duplicate detection, reconciliation, manifest and CSV formula guard |
| `browser/batches.browser.js` | Playwright | import sessions: statuses, search/filter, title edit and reset, manifest contents, several batches from one picker use, a new recovery file per batch, the budget shrinking, converted vs saved, pictures untouched, duplicates across reloads, forced duplicate appended, cancel between batches, failed save mid-session |
| `browser/auto-import.browser.js` | Playwright | automatic import (D-023): the one setup question, one recovery file, batches saved unattended, journal intent/commit checkpoints, naming and duplicate preferences, Pause / Resume / Cancel / Close-and-continue-later, pauses for write and journal failures and for a changed library, resume after a reload without double imports, rollback that keeps edited books, history, no network. Mutation-checked: dropping the stamp guard, writing before the intent, or rollback ignoring edits each fail it |
| `browser/auto-import-scale.browser.js` | Playwright, `--scale` | a synthetic 110 MB library on the new storage + twelve ~10 MB documents with the real caps: split into 3 batches automatically, one recovery download, every batch journalled, library intact after reload |
| `browser/service-worker.browser.js` | Playwright | the service worker under the page policy over `127.0.0.1`: installs, caches every shell file, loads and saves offline |
| `browser/bulk-import.browser.js` | Playwright | several Markdown/text/HTML files at once through the file list: one book each, natural order, every file listed with its reason, untick, recovery and atomic write, 60 files on the new storage at 390 px |
| `browser/merge.browser.js` | Playwright | merge UI, side-by-side, inert markup, atomic write, repeat |
| `browser/restore.browser.js` | Playwright | restore gates, validation, id preservation |
| `browser/security.browser.js` | Playwright | 29 hostile vectors through every render path; legitimate content unchanged; both defence layers |
| `store.test.js` | Node | record layout: split/join/diff, byte-identical backup, 2,000-step simulation; unloaded-chapter stand-ins (never written, never changed, never serialised) |
| `device/serve.test.js` | Node | the device server serves only what it should |
| `browser/editor-selection.browser.js` | Playwright | footnotes and toolbar tools act at the caret (natively, under WebKit's focus behaviour, with touch); numbering; save/reload/export/backup round trip |
| `browser/diag.browser.js` | Playwright | the local caret diagnostics: off by default, the three moments in order, positions only, no network |
| `browser/storage-legacy.browser.js` | Playwright | the original storage is unchanged |
| `browser/storage-v2.browser.js` | Playwright | the new storage: off by default, atomic, two tabs, stale builds, quota |
| `browser/l0.browser.js` | Playwright | D-026 L0: cards print recorded counts and parse nothing, the background pass corrects counts in memory and writes nothing, Compare and a cancelled import give their memory back, the saved report is unchanged |
| `browser/l0-progress.browser.js` | Playwright | L0 validation: stale/imported counts credit nothing and leave `updatedAt`, `dailyProgress` and every chapter untouched; real typing credits exactly the typed words; an idle tab cannot overwrite or break another tab's edit, on both storages. `--repo DIR` runs it against another checkout |
| `browser/generations.browser.js` | Playwright | D-025 P1: the real storage module on generation databases, the pointer reader, the operation lock (30 simultaneous races), the room check, the activation reference's final-check-in-the-write (30 races, a counterexample), SIGKILL while an operation is recorded, the real `bf6eaf8` build meeting a schema-2 anchor, unloaded chapters |
| `staged.test.js` | Node | D-025 P2 pure parts: stored-size accounting, transaction batching (48 MiB default, 96 MiB hard), record fingerprints, the sanitization report, backup-set planning (v1 / checksum trailer / multi-part / bare / single / empty / damaged / tampered / duplicate ids / oversized record), the recovery actions table |
| `browser/staged.browser.js` | Playwright | D-025 P2 through the real dialog: the flag, the whole flow, equivalence with ordinary Restore, preservation (ids, content, images, covers, notes, provenance, dates, history, settings), cancellation at every phase, storage room, the lock between tabs (14 simultaneous starts), an edit in another tab during staging, 24 save-vs-activation races, stale tabs, 11 kinds of stored-record corruption, later switches and returning, backup compatibility shapes (incl. a real ~100 MiB record). `ONLY=a,b,…` selects sections |
| `launch0.test.js` | Node | the LAUNCH-0 diagnostic's parsers and plain-words conclusions (`tools/launch0/lib.js`) on Windows-style sample text; the Windows commands themselves can only run on Windows |
| `launcher.test.js` | Node | LAUNCH-1a engine (`tools/launcher`): configuration validation, storage roles and removable-storage failures, disk-space preflight on the destination volume, build import with a failure injected at every file-system step and real SIGKILLs, atomic pointers, exact-address binding on stand-in addresses, Host check, conflicts, safe shutdown, the CLI as real processes, and static no-delete / no-PowerShell / no-network-change / no-outbound / sandbox-only checks. Support: `lib/launcher-world.js`, `lib/launcher-kill-child.js` |
| `browser/save-status.browser.js` | Playwright | D-029 S1–S12: when the save-status label says "Saved" versus when the IndexedDB transaction completed, both storages. In `run-all.js`. It failed 33 checks on the code before the D-029 fix and passes 119/0 after. `ONLY=s1,s5`, `MODES=legacy` or `v2` |
| `browser/staged-crash.browser.js` | Playwright | D-025 P2 crash recovery: SIGKILL of the whole browser at 20 named boundaries and 10 random mid-staging points, the same profile reopened, recovery by every offered path; the build before P1 and the P1 build against a switched library |
| `browser/staged-scale.browser.js` | Playwright | D-025 P2 at 0.5 / 1 / 2 GB (650 books, ~9,000 chapters, embedded media), on-disk profile, real dialog: transaction sizes, JS heap and browser memory, time per phase, disk, every book read back, one damaged character found. Not in `run-all` (minutes, ~6 GB disk); `SIZES=500,1000,2000 node --max-old-space-size=8192 …` |
| `generations.test.js` | Node | the table of states `classify()` reports, lock decisions, room decisions (pure) |
| `browser/privacy.browser.js` | Playwright | remote images are not fetched; embedded ones are |
| `browser/device-check.browser.js` | Playwright | the iPad check page runs and passes in Chromium |
| `browser/storage-v2-scale.browser.js` | Playwright, minutes | the 156 MB case on the new storage, with measurements |
| `browser/scale.browser.js` | Playwright, minutes | the 156 MB case through the UI |

`node tests/run-all.js [--scale]` runs them. Browser suites resolve `playwright`
through `NODE_PATH` and a Chromium at `/opt/pw-browsers/chromium` (or `CHROMIUM`).

Fixtures: `fixtures/synthetic-libraries.js` (comparison), `fixtures/merge-libraries.js`
(merge and restore, includes hostile markup), `fixtures/hostile-chapters.js` (29 hostile
vectors and the legitimate content that must survive), `fixtures/scale-library.js`
(deterministic libraries of a chosen size; also loads in the page).

All results are headless Chromium on Linux. They say nothing about iPad or Safari.

Device testing (laptop and iPad): see [../docs/DEVICE_TESTING.md](../docs/DEVICE_TESTING.md).

## Design measurements (not suites)

`tests/design/` holds the prototypes and footprint measurements behind D-025 and D-026. They are not run by `run-all.js`, change no app
code, and say nothing about devices. See [design/README.md](design/README.md).
