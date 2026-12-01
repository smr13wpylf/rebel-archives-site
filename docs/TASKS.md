# Tasks

Phased plan for the library management upgrade. Phase 2 is prioritised because
consolidating the independently maintained laptop and iPad libraries is the
owner's immediate need.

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

## Phase 2 — Library Manager — **next, highest value**

The goal: merge the laptop and iPad libraries without losing or silently
overwriting anything.

### 2.1 Identity and comparison (read-only, nothing is modified)

- [ ] Content hashing for books and chapters, ignoring volatile fields
- [ ] A comparison engine producing, for two libraries:
  - matching book IDs · matching chapter IDs · exact duplicate content by hash
  - matching book titles · matching chapter titles · books with overlapping
    chapters · chapters sharing a YouTube source · independently edited versions
    (same identity, different content, both changed since any common ancestor)
  - unique books and chapters · empty and untitled records
- [ ] A comparison report view: side by side, nothing written to storage
- [ ] Tests over synthetic libraries covering every category above

A real obstacle, stated plainly: **today's imports mint fresh IDs**, so books
already imported on either device no longer share an ID with their origin.
Matching therefore cannot rely on IDs alone and must fall back to content and
title heuristics. Preserving IDs from now on helps future merges, not this one.

### 2.2 Import modes

- [ ] **Compare only** — report, change nothing (2.1)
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
- [ ] Vocabularies for type (living research collection, source anthology,
      monthly research journal, original manuscript, working draft, study
      notebook, reference volume, conversation archive, completed publication)
      and status (collecting, developing, writing, revising, complete,
      perpetual collection, on hold, archived)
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

## Phase 5 — Mnemosyne interoperability

- [ ] A versioned JSON interchange format: research source metadata, YouTube
      transcripts, source URLs, tags and categories, suggested destination
      books, analytical outputs, stable source identifiers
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
