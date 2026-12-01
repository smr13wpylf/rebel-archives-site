# Tasks

Phased plan for the library management upgrade. Phase 2 is prioritised because
consolidating two independently maintained libraries is the most pressing gap.

Writing Studio is a general-purpose application: every feature here is built
for any user with any two compatible backups. No personal titles, categories,
devices or library contents are hardcoded, and development uses synthetic
fixtures only.

Each phase is a reviewable unit: built on `claude/library-manager`, tested
against synthetic libraries, and not merged to `main` without approval.

---

## Phase 1 — Documentation and data protection — **done**

- [x] Restrict GitHub Pages to an allowlist of application assets
- [x] Add `.gitignore` covering backups, exports, research files and credentials
- [x] Update `README.md` to describe IndexedDB as primary storage
- [x] `CLAUDE.md` and `AGENTS.md` working instructions
- [x] `docs/DATA_SCHEMA.md` — the real v1 schema and import behaviour
- [x] `docs/STATUS.md`, `docs/TASKS.md`, `docs/DECISIONS.md`
- [x] Measure the app at the owner's 91 MB scale
- [x] Work on a separate branch, nothing deployed

---

## Phase 2 — Library Manager — **in progress**

The goal: let any user consolidate two compatible libraries without losing or
silently overwriting anything. No library is the master by default.

### 2.1 Identity and comparison (read-only) — **done**

- [x] Content fingerprints for books and chapters (`js/compare.js`)
- [x] A comparison engine detecting, for any two libraries:
  - [x] matching book IDs · matching chapter IDs
  - [x] exact duplicate content (hash-bucketed, confirmed by content equality)
  - [x] matching book titles · matching chapter titles
  - [x] books with overlapping chapters
  - [x] chapters citing the same source, including normalised video URLs
  - [x] independently edited versions, with neither side preferred
  - [x] unique books and chapters · empty and untitled records
  - [x] the same id used for different books on each side (a merge must remap)
- [x] Read-only report view; a saved report carries structure, not manuscripts
- [x] 38 engine tests and 15 browser tests over synthetic fixtures

Obstacle, stated plainly: **imports mint fresh IDs today**, so a book copied
between devices no longer shares an ID with its origin. Matching therefore
falls back to chapter content and then titles, each carrying a confidence.
Preserving IDs from Phase 2.2 onward helps future merges, not existing ones.

### 2.2 Import modes — next

- [x] **Compare only** — report, change nothing (2.1)
- [ ] **Import as copies** — today's behaviour, preserved verbatim as an
      explicit choice and kept as the default
- [ ] **Import selected books** — choose which books come across
- [ ] **Merge selected books and chapters** — per-conflict resolution
- [ ] **Restore entire library from backup** — replace, preserving IDs

### 2.3 Safety rails (non-negotiable)

- [ ] Preview of every proposed change before anything is applied
- [ ] Per-conflict controls; never auto-resolve by "newer" or "longer"
- [ ] A recovery backup downloaded before any modification is applied
- [ ] Apply inside one IndexedDB transaction; report success only after
      `oncomplete` actually fires
- [ ] Stable IDs preserved on restore and merge; any collision remapping
      recorded in the report and in `DECISIONS.md`

---

## Phase 3 — Book metadata

- [ ] Optional fields, all backward compatible and all absent by default:
      type · status · description · primary category · secondary categories ·
      tags · related books · research objectives · pinned · priority
- [ ] **User-defined** types, categories, tags and collections. Ships with
      suggested vocabularies — type (living research collection, source
      anthology, periodical journal, original manuscript, working draft, study
      notebook, reference volume, conversation archive, completed publication)
      and status (collecting, developing, writing, revising, complete,
      perpetual collection, on hold, archived) — which the user can edit,
      extend or ignore. None are fixed in code as the only options.
- [ ] Existing books stay unclassified until the owner assigns metadata
- [ ] **Update `sanitizeBook()` in the same change** — it is a whitelist, so new
      fields are dropped on import until it is taught about them
- [ ] Round-trip test: every new field survives export and re-import

---

## Phase 4 — Bookshelf

- [ ] Filter by metadata · sort controls · custom shelves · pinned books ·
      grid and list views · enhanced search · library statistics
- [ ] Existing visual identity preserved; the writing interface stays
      distraction-free

---

## Phase 5 — External tool interchange (Mnemosyne and others)

- [ ] A documented, versioned JSON interchange format any external tool can
      target: research source metadata, transcripts, source URLs, tags and
      categories, suggested destination books, analytical outputs, stable
      source identifiers
- [ ] The app stays fully functional without any external tool
- [ ] A Research Inbox for reviewing incoming material and assigning it to books
- [ ] Nothing is written into an existing manuscript automatically
- [ ] No cloud server, no API credentials in browser-side JavaScript

---

## Phase 6 — Performance and recovery

- [ ] **Real device testing on the iPad** — the gap simulation cannot close
- [ ] 91 MB import performance and memory ceilings in Safari
- [ ] IndexedDB transaction reliability and failed-write handling
- [ ] Storage persistence (`navigator.storage.persist()`) and eviction
- [ ] Recovery snapshots
- [ ] Exact image deduplication (identical images stored once)
- [ ] Multiple open tabs and conflicting saves
- [ ] Only then: decide whether per-book records are necessary. Deferred until
      demonstrated; the Phase 1 measurements are the starting evidence.

Every change to an application asset bumps `CACHE_VERSION` in `sw.js` and is
checked against the offline update path.

---

## Standing constraints

- No private library data in the repository, ever
- No deployment to `main` without approval
- No paid services, accounts or servers
- No destructive migration without approval and a recovery backup
- Preserve every working feature
