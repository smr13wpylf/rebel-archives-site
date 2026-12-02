# Tasks

Phased plan for the library management upgrade. Current state and test results
are in [STATUS.md](STATUS.md); the reasoning behind the design is in
[DECISIONS.md](DECISIONS.md).

---

# NEXT — finish device validation, then decide S2

Run 1 (automatic benchmarks, both devices) passed: [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md).
Outstanding, in order:

1. **Re-run the check page (tool version 2)** at 91 and 156 MB on both devices, then
   "Find the single-record limit" last; send `chrome://version` (or `edge://version`)
   from the laptop. This settles why 170 MB was accepted and measures the original
   storage's whole-library cost on the devices.
2. **Manual application testing** (DEVICE_TESTING.md sections B and C): typing,
   footnote, photo, kill the app, two tabs; then restore the 91 MB file and merge the
   65 MB file through the app, on the iPad especially.
3. **HTTPS**: open the deployed preview once and confirm the app and service worker
   load under the Content-Security-Policy (D-016).
4. **Only then** decide **S2** (migrating an existing library). It needs your explicit
   approval and a good result from 1–3. **Do not start it before both.**

Re-weigh D-014's "priority" once step 1 is in. S4 stays a future milestone needing
separate approval. S3 (lazy loading) is unblocked but waits on device memory data.
Phase 3 (book metadata) can proceed; remember `sanitizeBook()`.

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
