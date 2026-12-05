# Phase 3 — Book metadata and classification: schema and UI proposal

**Status: PROPOSAL (2026-12-05). Nothing here is built.** Written so classification and bookshelves can start *as soon as*
the storage protections they depend on exist (see "Dependencies"). Reasons and constraints: [DECISIONS.md D-025, D-026](DECISIONS.md),
[TASKS.md Phase 3–4](TASKS.md). Applies to **any** user's library: every type, status, category and tag below is a
user-defined string; the suggested values are suggestions, never fixed in code as the only options, and no particular
person's books, projects or taxonomy appears in the code, the tests or this proposal.

**Why it is needed.** The owner-reported library has 649 books and collections. A flat shelf sorted by "most recently worked
on" (today's only order, `renderLibrary()`) stops being usable at that count; search covers title and author only.

---

## 1. Principles

1. **Optional and absent by default.** A book with no classification is byte-for-byte what it is today, exactly as `sources`
   is written only when present (D-022). Existing libraries, backups and older builds are unaffected; nothing is guessed or
   auto-assigned from titles.
2. **Labels are the data.** A book stores the *text* of its type, status, category and tags, not an id into a table. A
   vocabulary list is therefore a convenience (autocomplete, ordering, colours), **not** authoritative data. This is what makes
   restore, merge and compare trivial: a book that arrives with a status the destination has never seen simply shows it.
3. **One namespaced field.** Everything lives under a single optional `meta` object on the book, so `sanitizeBook()` gains
   exactly one whitelist entry and one validator, and a future key cannot be silently dropped by an older round trip *inside*
   that object (the validator keeps unknown keys of the right shape, see §3).
4. **Nothing automatic, nothing destructive.** Bulk actions are previewed, bounded, undoable in-session and preceded by the
   recovery-file gate when they touch many books.

## 2. The schema

Added to the book object (`docs/DATA_SCHEMA.md` gets a section when this is built). Omitted entirely when empty.

```jsonc
"meta": {
  "v": 1,                              // meta format version, for this object only
  "type": "Source anthology",          // free text, ≤ 80 chars; one value
  "status": "Collecting",              // free text, ≤ 80 chars; one value
  "description": "…",                  // plain text, ≤ 4,000 chars (never HTML: it is shown with textContent)
  "primary": "History / Late antiquity",   // one category, ≤ 120 chars; "/" is only a display convention
  "secondary": ["…", "…"],             // ≤ 20 categories
  "tags": ["…", "…"],                  // ≤ 50 tags, each ≤ 60 chars
  "related": [{ "id": "<bookId>", "note": "…" }],   // ≤ 100; ids of books in the same library; note ≤ 200 chars
  "objectives": "…",                   // plain text, ≤ 4,000 chars: what this book is for
  "pinned": true,                      // boolean; omitted when false
  "priority": 2                        // integer 1–5 (1 = highest); omitted when unset
}
```

**Not in `meta` on purpose:** word counts, chapter counts, last-modified (derived, see D-026 catalogue), and the cover
(already `book.cover`).

**Suggested values (ship as defaults for the autocomplete only; all editable, none enforced).**
Type: living research collection, source anthology, periodical journal, original manuscript, working draft, study notebook,
reference volume, conversation archive, completed publication.
Status: collecting, developing, writing, revising, complete, perpetual collection, on hold, archived.
A library with a different working vocabulary just types its own; whatever is in use becomes a suggestion.

**Where the vocabulary lives.** *Derived*: defaults ∪ every value in use in the library ∪ values the person added in
Settings (`settings.vocab`, a convenience list; losing it loses only suggestions). Renaming a term is a bulk edit of the books
that use it (§5), never a rewrite of an authoritative table. Matching is case-insensitive and Unicode-normalised (NFC) for
suggestions and filters; the stored text keeps the case the person typed.

## 3. Validation (`sanitizeMeta`, called from `sanitizeBook`)

- Strings are trimmed, control characters removed, length-clamped (above); non-strings dropped.
- Lists are de-duplicated case-insensitively, clamped, and keep order. `related` entries whose id is not a string are dropped;
  an id that points to a book the library does not (yet) have is **kept** (a merge or later restore may bring it) and shown as
  "not in this library".
- `priority` outside 1–5, `pinned` not boolean → dropped. An all-empty `meta` is omitted.
- Unknown keys inside `meta` of type string/number/boolean/short array are **kept** under the same clamps, so a newer build's
  additions survive a round trip through an older one (the failure `sanitizeBook` exists to prevent). Everything else is dropped.
- Must ship **in the same change** as the field: `sanitizeBook()` (js/app.js), the backup writer's validation of imported
  books, `compare.js` and `merge.js` book-level handling, DATA_SCHEMA.md, tests (round trip, hostile values, older backup
  without `meta`, newer-key survival).

## 4. How it travels (backup, restore, compare, merge)

- **Backup/restore:** `meta` is part of the book, so it is inside that book's bytes and its per-book SHA-256 (D-024). An older
  build opening a newer backup ignores it only where it already drops unknown book fields; this is why §3's "unknown keys
  survive" matters and why the compatibility test uses a build without `meta`.
- **Compare:** a metadata difference is reported as its own line ("same book, classified differently"), never as a content
  difference, and never counted as a reason two books are or are not the same book (identity stays id, then sources, then
  content fingerprint, D-007/D-008).
- **Merge** (D-015 principle: never auto-resolve by newer or longer): for a book present on both sides —
  scalars (`type`, `status`, `primary`, `description`, `objectives`, `priority`, `pinned`): keep the destination's value;
  fill it from the other side only when the destination's is empty; if both are set and differ, list it as a conflict with both
  values and let the person choose. Lists (`secondary`, `tags`, `related`): union, destination first. A merge **never** blanks
  a field. The preview shows each metadata decision per book, and the report records it.
- **Restore (replace):** replaces everything, `meta` included, as it replaces chapters. Settings (theme, `vocab`) stay the
  device's, as today.

## 5. UI proposal

All of it is small DOM built with `textContent` (D-016), works at split-screen width, and keeps the writing view
distraction-free: metadata is never shown inside the editor.

1. **Details panel** per book (a "Details" button on the card and in the book header): the fields above, with suggestions
   as a `<datalist>`. Saves through the normal book save (one small record on the new storage).
2. **Library toolbar** (replacing a single sort order): *Sort* (recent, title, status, priority, words, chapters), *Filter*
   chips for type / status / category / tag with counts, a *Pinned* shelf on top, an *Unclassified* filter (the starting
   point: all 649 begin there), and search that can include description/tags (still never chapter text until D-026 L3).
3. **Bulk classify mode** (the 649-book case): select cards (shift-click ranges, "select all matching the current filter"),
   then *Set type / status / category*, *Add tag*, *Remove tag*, *Pin*. Shows "N books will change" with a before/after count
   per value, requires the confirm step, writes in bounded transactions (books only, no chapters), and offers **Undo** for the
   last action in this session (previous `meta` of each touched book held in memory, ~KB per book). Above 25 books it asks for
   the recovery file first (existing gate, D-024 writer).
4. **Rename / merge a term** (Settings → Vocabulary): shows how many books use it; applies as a bulk edit (3).
5. **Nothing is suggested automatically** in the first release. A later, optional "suggestions" view may propose a type or
   category from patterns (file extension in `sources`, title words) *as a list the person accepts book by book*; it is
   deliberately not part of this proposal.
6. **Phase 4 bookshelf** (custom shelves, list view, statistics) builds on `meta` plus the derived catalogue (word and chapter
   counts), not on any new book field.

## 6. Dependencies on the storage architecture, and the recommended order

| Concern | Why it matters here | Needs |
| --- | --- | --- |
| **Cost of a metadata edit** | `meta` lives in the book record. On the **original** storage every edit rewrites the whole library (D-014): bulk classifying 649 books there is unusable above ~100 MB. On the **new** storage it is one book record (the cover, if embedded, is in that record: ~100 KB typical) | The owner's library is already on the new storage. Keep **book header records small**: D-026 L1 moves the cover and `meta` into a header separate from chapter text |
| **Listing/filtering/sorting 649+ books without loading 1–2 GB** | Filters need word and chapter counts and `meta` for every book at start-up | D-026 **catalogue** (L1): per-book header + per-chapter summary, no chapter text |
| **Bulk writes** | 649 book records × cover ≈ tens of MB: fine in one bounded transaction, but a *bulk edit concurrent with a staged restore or another tab* must not interleave | D-025 **operation lock + generation check** (P1) |
| **Stale tabs** | Two tabs classifying at once | Existing `ConflictError` on `control.gen` (kept by D-025) |
| **Restore / merge carrying `meta`** | Replacement or merge must not lose or invent classification | `sanitizeBook` whitelist change + D-025 staged restore verifying per-book checksums (which cover `meta`) |
| **Journal for undo beyond the session** | Optional | Not required; the recovery file is the real undo |

**Recommended order** (each step independently shippable and reversible):

1. **Now, safe without storage work:** this document; tests-first for `sanitizeMeta` and the round trip; DATA_SCHEMA entry. *Not* the editing UI.
2. After **D-025 P1** (journal, operation lock, approval gate, compatibility tests — no behaviour change to saves) and
   **D-026 L1** (catalogue): the Details panel, filters, sort, pinned, Unclassified, **single-book** classification.
3. After **D-025 P2** (staged restore/merge for large libraries): **bulk classify**, vocabulary rename, merge metadata rules,
   because those are the operations that write many records and must obey the same protections.
4. Phase 4 bookshelf on top.

If the owner prefers to start classification earlier on the new storage, steps 1–2's UI can ship before D-025 P2; the only
risk accepted would be that a bulk edit is one bounded transaction without the new operation lock. That is a decision for the
owner, not assumed here.

## 7. What this proposal does not decide

Colour-coding, shelf layouts, and the Phase 5 interchange mapping (a research tool's tags/categories → `meta`) are separate.
Whether `related` should be a symmetric link (editing A updates B) is left **off** in the first release: a one-sided
list is simpler, mergeable and cannot rewrite a second book unexpectedly.
