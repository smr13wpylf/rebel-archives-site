# Tasks

> **DEVELOPMENT FROZEN (2026-12-08, owner's instruction).** Only [FREEZE.md](FREEZE.md) is current: the build to run, the shortest path to the working library, and the backlog. Everything below is backlog until the owner resumes.

Phased plan for the library management upgrade. Current state and test results
are in [STATUS.md](STATUS.md); the reasoning behind the design is in
[DECISIONS.md](DECISIONS.md).

---

# NEXT — owner verification on the iPad, then decide S2

LAUNCH. **High priority (owner, 2026-12-06): a Windows launcher and update manager, two environments, exact LAN origin.** Proposal revision 2 and acceptance criteria written, **not built**:
   [LAUNCHER_PROPOSAL.md](LAUNCHER_PROPOSAL.md) / [D-028](DECISIONS.md). The working library is at `http://192.168.1.183:8081` (not `localhost`): the design binds that exact address, refuses if it is not assigned (DHCP), never substitutes
   another host/IP/port, opens the installed Brave app in the existing profile, keeps the sandbox (`localhost:8082`, own profile, SANDBOX badge) completely separate, installs approved ZIP updates to the sandbox first, retains the five most recent builds and
   deletes nothing. Recommended architecture: **Node core + control window in Brave app mode + `wscript` windowless shim** (not a C# server). **(Revision 5, 2026-12-08: LAUNCH-1a APPROVED WITH AMENDMENTS and BUILT in the container only: `tools/launcher/`, sandbox-only command-line engine (exact-address binding, configuration validation, conflict detection, safe shutdown, build store, configurable build location with independent storage roles and removable-storage failure handling, disk-space preflight on the destination volume, atomic pointers, read-only diagnostics), 156 synthetic checks, nothing run on Windows yet. Gate V is retained for working-library integration but is NOT a prerequisite for the sandbox engine; the missing LAN-origin inventory entry may just be an empty development environment, not loss. Sandbox badge approved as a separate task (D-030). Deferred: more diagnostics, gate V, iPad test, large device restores, ZIP install/promotion, updates, migration, desktop server, P3, L1. Next gate: optional one-command device milestone, then LAUNCH-1b (graphical control panel).) (Revision 4, 2026-12-08: LAUNCH-0 attempt 2 SUCCEEDED on the real device with Smart App Control ON: Windows 11 Home 26H2, Node and Brave signed, exact-LAN-address bind worked without admin rights, `conhost --headless` failed, 4.18 GB free, DHCP, firewall Allow(Public)/Block(Private). The Node architecture and a minimised-console entry are accepted. **Gate V blocks the working environment**: the inventory did not list the LAN origin (an incomplete inventory, NOT data loss); the two installed apps are the GitHub Pages origin and the LAN origin, so the owner must confirm in the browser which holds the working library. Diagnostic version 3 (98 tests) and the revised LAUNCH-1a engine scope (proposal section 12) are ready for review; **nothing built**.)** **LAUNCH-0 attempt 1 FAILED on the real device: Smart App Control blocked `run-diagnostic.cmd` (recorded in DEVICE_TEST_RESULTS). Requirement: the launcher must work with Smart App Control ON, no exceptions.** Version 2 ([tools/launch0](../tools/launch0/README.md), 80 tests) runs as `node tools/launch0/diagnose.js` (signed Node, JavaScript as data), reads the Windows build and Smart App Control state, and waits for the owner to run it once and paste the report. `wscript`/`.cmd`/`.ps1` and the C# option are withdrawn; the proposal (revision 3) adds Smart App Control criteria 19–25 and a signing assessment (§11: not proposed). Next gate: review that report, decide the Sandbox badge, approve LAUNCH-1a (engine, sandbox first). **No LAUNCH-1 code exists.**
SAVE. **D-029 "Saved" only after the transaction completes: DONE.** Suite S1–S12 written first; baseline on the unfixed code 33 premature-"Saved" findings; the fix (an `inflight` counter and one `refreshSaveStatus()`, `CACHE_VERSION` v35) gives 119 passed / 0 failed in both storages; write counts unchanged. See [SAVE_STATUS_FIX_PROPOSAL.md](SAVE_STATUS_FIX_PROPOSAL.md) §5.1–5.2. Needs the owner's real-device look (Brave: type, watch "Saving…" then "Saved"); iPad unverified.
**Standing restrictions (unchanged):** no P3, L1, S2/S4, metadata UI, AI, destructive migration, deletion tooling, deployment or merge; no activation in the working library; all P2 safety restrictions retained.

00000. **Next approval gate (recommended): D-025 P2 real-device run, then P3 review.** P2 (staged Restore, `?staged=1`, new storage only) is built and
   green on **synthetic libraries in headless Chromium on Linux only** (results in [STATUS.md](STATUS.md) and the D-027 addendum in
   [DECISIONS.md](DECISIONS.md)). In this order: (a) the owner runs [DEVICE_TESTING.md §M](DEVICE_TESTING.md#m-staged-restore-in-an-isolated-brave-profile-d-025-p2)
   in a **separate Brave profile on `localhost:8082`** (Part A small round trip, then Part B the private nine-part backup, *in that profile only*; nothing is
   uploaded) and reports what happened; (b) review that report and the "known limitations" in the D-027 addendum; (c) only then consider **P3 (staged
   Merge)**, still behind `?staged=1`, or **activation in a real library** (a separate, explicit approval; the working research library stays untouched
   until then). Not approved and not built: P3, L1, S2, S4, deletion tooling, Phase 3 UI, any migration of an existing library, any deployment.
   Owner-reported Run 5 (`849569f`, five checks passed on Brave/Windows) is recorded in [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md#run-5--d-025-p1--d-026-l0-build-849569f-on-brave--windows-2026-12-06-owner-reported); it is **not** integrity verification, measured performance or restore testing.
0000. *(done 2026-12-06, superseded by the item above)* D-025 P2 review, scoped: the owner approved P2 for staged Restore into synthetic or test-profile
   libraries behind `?staged=1`; activation in a real library still requires its own approval. L0 and P1 were built earlier. D-026 L1 (catalogue read path)
   follows P2 as D-026 already orders.
000. **Review D-025 / D-026 / Phase 3 proposals** (written 2026-12-05, **not implemented**): [DECISIONS.md D-025, D-026](DECISIONS.md), [PHASE3_METADATA.md](PHASE3_METADATA.md). Nothing in the storage layer may change until the owner approves D-025's phases.
00. **Large backups on the real device** ([DEVICE_TESTING.md §L](DEVICE_TESTING.md#l-large-backups-and-restores-on-brave-windows-and-the-ipad), D-024). **Owner-reported done for generation**: Brave/Windows produced a five-part and then a nine-part >1 GB backup ([Run 4](DEVICE_TEST_RESULTS.md)). **Still open on the device:** run **Check a backup…** on the nine files; restore them into a *separate profile*; note any multiple-downloads prompt and the manifest-download message; the iPad. **Not established:** that a real backup restores, that the files verify independently, that the import converted the source documents faithfully. The staged restore is now designed as **D-025** (proposal).

Built and passing in Chromium: everything in [STATUS.md](STATUS.md). What remains is
**verification on real hardware and decisions**, in this order:

0b. **Automatic import on the iPad** ([DEVICE_TESTING.md §K](DEVICE_TESTING.md#k-automatic-import-on-the-ipad)): one setup question, one recovery file, then many batches unattended; resume after the page is killed; rollback. Built and passing in Chromium (D-023); the iPad (file handles across many batches, backgrounding) is the open question.
0a. **Batch import on the iPad** ([DEVICE_TESTING.md §J](DEVICE_TESTING.md#j-the-file-list-and-batches-on-the-ipad)): the file list, "Save batch and continue", duplicates. Built and passing in Chromium (D-022); the iPad is the open question.
0. **Word import on the iPad** ([DEVICE_TESTING.md §I](DEVICE_TESTING.md#i-word-docx-import-on-the-ipad)):
   one file, a batch of 10-20, then the 241. Built and passing in Chromium (D-020); the iPad
   (Safari's unzip support, real Word-saved documents, memory) is the open question. Proposed next,
   not built: **D-021**, several documents as chapters of one book.
1. **Finish the manual editor checks on the iPad**: [DEVICE_TESTING.md §E](DEVICE_TESTING.md#e-footnotes-and-the-toolbar-on-the-ipad)
   has the status table. Confirmed so far (Run 3): a footnote lands at the tapped place for a
   collapsed caret. **Next: a long-press-selected word**, then numbering between notes,
   Cancel, the hardware shortcut, the other tools, a heading on a paragraph with a note, and
   reload / Backup all / Import. If anything misbehaves, turn on `?diag=1` (§E0) and send the
   saved log with where you tapped and where the result landed.
1b. **Try bulk import on the iPad**: [DEVICE_TESTING.md §F](DEVICE_TESTING.md#f-bulk-import-on-the-ipad) (multi-select in the Files app is the part only the device can show).
2. **Re-run the device check page (tool v2) on the iPad** at 91 and 156 MB, then "Find
   the single-record limit" last. The iPad's *original-storage* one-edit time is the
   missing number for deciding priority there. (Laptop v2 results are in
   [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md).)
3. **Manual application testing on the original storage** (DEVICE_TESTING.md **G**): restore
   the 91 MB file, cancel, merge the 65 MB file, re-merge, recovery file, undo by restore.
   (B and C cover the experimental storage and are optional now.) Do G before touching real libraries.
4. **HTTPS + offline** (DEVICE_TESTING.md **H**). There is no deployed preview of this branch
   (Pages deploys `main` only): use a tunnel to the test server, or ask for an approved deploy.
   Container-side check done (127.0.0.1, Chromium). Check the Home Screen icon (D-018 addendum).
5. **Only then** decide **S2** (migrating an existing library). Needs explicit approval
   and a good result from 1-4. **Do not start it before both.**

Planning: **S3 (lazy loading)** now has two motivations: iPad memory and
the ~6× slower library reconstruction at start-up measured on the laptop; **proposed in
[D-026](DECISIONS.md)** (phases L0–L4, with measured baselines), not built. S4 (image
deduplication) needs its own approval. Phase 3 (book metadata): schema and UI **proposed in
[PHASE3_METADATA.md](PHASE3_METADATA.md)**, to start after the storage protections it lists
(D-025 P1, D-026 L1); remember `sanitizeBook()`.

Optional, not blocking: the exact cause of 170 MB single records being accepted on the
owner's devices (D-014); rebuilding footnotes on Markdown/HTML import (D-019).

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
- **2.2a Import modes, selective import, recovery** — **done**. Import dialog,
  recovery file confirmed by the person, atomic commit, 40 browser checks.
- **Security fix (D-016)** — **done**. Imported HTML can no longer run script.
- **Editor caret and footnotes (D-019)** — **fixed on the iPad for a collapsed caret** (Run 3); selected-word and the other editor checks to confirm. Diagnostics (`?diag=1`) kept.
- **Storage S0 + S1** — **done**, off by default (D-017). S2 and S4 gated.
- **2.2b Merge and restore** — **done**. Chapter-level merge with previews and
  repeatability, restore behind four gates, 198 quick checks plus the 156 MB
  suites. Surfaced the storage ceiling (D-014).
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
dropped on import. Schema, validation, merge rules, UI and the order of work (what must exist in
storage first) are proposed in [PHASE3_METADATA.md](PHASE3_METADATA.md).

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

## Roadmap — more import formats and pictures (not started; none of it is built)

- **PDF import.** Text-layer PDFs only at first (no OCR); page text to chapters. Needs a decision on
  dependencies: a PDF reader is far larger than the Word converter, and the app has none. Until
  then a PDF is listed as "planned", never as broken.
- **EPUB import.** An EPUB is a zip of XHTML, so it can reuse `docx.js`'s zip reader and the HTML
  cleaner; chapters follow the spine, the cover and title come from the package file.
- **Pictures: cover assignment and an image collection** (D-022 proposal). Standalone PNG/JPG/JPEG/WebP
  are recognised today and left alone. Proposed: a *cover* action per picture, never automatic; a
  separate image store so pictures do not inflate the single library value; a name-match
  *suggestion* only.
- **Several documents as chapters of one book** (D-021).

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
