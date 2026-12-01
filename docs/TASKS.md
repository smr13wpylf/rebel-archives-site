# Tasks

Phased plan for the library management upgrade. Current state and test results
are in [STATUS.md](STATUS.md); the reasoning behind the design is in
[DECISIONS.md](DECISIONS.md).

---

# NEXT ASSIGNMENT — Phase 2.2b · Merge and restore

No open questions block this; decisions are
[D-010](DECISIONS.md), [D-011](DECISIONS.md) and [D-012](DECISIONS.md), and the
safety machinery already exists from 2.2a — reuse it, do not rebuild it:
`buildRecoveryFile()` / `downloadRecovery()` (verified recovery file, confirmed
by the person), `libraryStamp()`, `commitNewBooks()` (atomic write; generalise it
to "commit a candidate library" for merge and restore), and the import dialog
pattern in `openImportDialog()`.

## Build

**1 · Merge** — pick the destination (no library is the master). Pair books using
the comparison report. Per differing chapter: keep this version, keep the file's,
or keep both (the other becomes a new chapter, fresh id, visibly labelled).
Never auto-resolve. Chapters unique to one side are added, never dropped.
Expandable side-by-side preview per differing chapter, built from extracted
text with `textContent`, never chapter HTML in `innerHTML`. Apply only after a
preview of the whole result, a confirmed recovery file, and an atomic commit.

**2 · Restore** — replace the whole library from a backup, ids preserved. Allowed
into a non-empty library only with explicit confirmation naming counts on both
sides, full validation first (reject, do not repair), a confirmed recovery file,
and an atomic commit. Report id collisions and any remap.

**3 · Reports** — saved comparison/merge reports keep excluding manuscript text
(`stripReportContent()`).

## Acceptance

- [ ] Nothing is written before the final confirmation; cancel leaves storage
      byte-identical
- [ ] Keep-this / keep-file / keep-both each verified on a divergent chapter
- [ ] Restore into a non-empty library blocked until validation passes and the
      recovery file is confirmed; invalid files rejected with storage untouched
- [ ] Simulated write failure leaves storage and memory unchanged, and says so
- [ ] Merge and restore results survive a reload
- [ ] `sanitizeBook()` and the schema doc updated if anything new is stored
- [ ] Existing 38 engine tests, the import dialog checks and smoke checks pass;
      new engine logic (pairing, chapter plan) is pure and tested in Node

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
- **2.2b Merge and restore** — **next**, specified above.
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
