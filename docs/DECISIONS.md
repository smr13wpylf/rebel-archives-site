# Decisions

Durable decisions and the reasoning behind them, newest first. Also records the
questions that are genuinely open, so they are not silently decided by whoever
writes the next line of code.

---

## D-013 · A download request is not a saved file; a failed import changes nothing — 2026-12-01

**Decision.** Two rules for every mode that writes to the library, built in
Phase 2.2a and reused by 2.2b:

1. **Initiating a download and confirming it are different facts.** A browser
   reports that a download was requested, never that it finished or where it
   went. The app therefore says only what it did ("your browser was asked to
   download…"), and the write stays blocked until the person ticks "I have
   checked that this file is saved". The app does verify what it *can*: the
   recovery text is parsed back and must match the library's book and chapter
   counts, or the import is blocked and nothing is changed. A fingerprint of the
   library is stored with the recovery file; if the library differs at apply
   time the file no longer counts and a fresh one is required. An empty library
   has nothing to protect, so no recovery file is asked for.
2. **Storage and memory change together or not at all.** `commitNewBooks()`
   writes a candidate library first and updates the in-memory library only after
   the IndexedDB transaction's `oncomplete`. Failure rejects to the caller (unlike
   `persist()`, which swallows errors), leaves both untouched, says so, and
   points at the recovery file.

**Why.** "Download clicked" reported as "backup saved" is the exact false
assurance that turns a recoverable failure into lost work.

**Applies to** every import, including Markdown, text and HTML, which also
append a book.

---

## D-012 · Chapter previews are side by side and expandable; reports omit manuscript text — 2026-12-01

**Decision.** For a chapter that differs, the merge view lets the person expand a
side-by-side preview of the two versions. Previews are built from text
extracted from text nodes and inserted with `textContent`, never by assigning
chapter HTML to `innerHTML` — chapters embed base64 images and note text in
attributes, and the preview is not the place to execute or inflate them. Saved
or exported comparison reports **exclude manuscript content by default**, as
`stripReportContent()` does today. Including text in an export, if ever offered,
is a separate explicit choice with a warning, not a default.

**Why.** Judging a conflict needs the words; a file that circulates does not.
Answers open question 3.

---

## D-011 · Restore may replace a non-empty library, under four conditions — 2026-12-01

**Decision.** "Restore entire library" may target a library that already has
content. It proceeds only with all of:

1. **Explicit confirmation** that names what will be replaced and what replaces
   it (book and word counts on each side), as a deliberate action separate from
   choosing the file.
2. **Validated incoming data.** The file is checked in full before anything is
   touched; a structurally invalid file is rejected, not quietly repaired.
   Preserved ids that collide are reported, and any remap is recorded in the
   report.
3. **A verified recovery backup** under D-013: built, read back, counted, and
   confirmed saved by the person.
4. **An atomic write** under D-013: all of the library or none of it.

**Why.** Replacing is the useful case (a new device, a damaged library) and the
dangerous one. Each condition removes one way for it to destroy the only copy.
Answers open question 2.

---

## D-010 · Merge whole chapters; keep either version or both — 2026-12-01

**Decision.** The merge unit is the chapter. For a chapter that differs between
the two libraries the person may keep this library's version, keep the file's
version, or keep both. Keeping both adds the other version as a new chapter with
a fresh id and a label that distinguishes it, and overwrites nothing. There is
never an automatic winner: not newer, not longer. Paragraph-level merging is
deferred; revisit only if real use shows whole-chapter choice is not enough.

**Why.** Chapter content is HTML with embedded images and note anchors.
Whole-chapter choice cannot corrupt that structure; a paragraph-level merge can.
It is also the form whose outcome a person can predict at a glance. Answers open
question 1.

---

## D-009 · User libraries are independent by design; backups are the transport — 2026-12-01

**Decision.** Each installation keeps its own library, local to that browser and
origin. There is no sync, no account and no server copy. Moving work between
installations is done with backup files, and the Library Manager exists to make
that safe.

**Why.** It is what keeps the app free, private and offline-capable: nothing
leaves the device unless the user exports it. The cost is that two
installations drift apart, which is precisely the problem Phase 2 solves rather
than a defect to engineer away.

**Consequence.** Comparison and merge operate on *any two compatible backups*,
not on a privileged pair of devices, and no library is the master by default.
Storage locations are listed in
[DATA_SCHEMA.md](DATA_SCHEMA.md#where-data-lives).

---

## D-008 · Sources are read from the prose, not stored as a field — 2026-12-01

**Decision.** Comparison finds sources by extracting links already present in
chapter text. No schema field is added. Common video URL forms are reduced to a
single id so the same source written two ways matches; everything else is
compared as a normalised URL.

**Why.** It works on libraries that exist today, with no migration and no new
field for `sanitizeBook()` to learn. A stored source field is a reasonable
Phase 3 or Phase 5 addition if structured source metadata is wanted, and this
costs nothing if that happens.

**Limit, stated plainly.** Links inside a note's text are not seen — notes are
stripped with the rest of the markup, matching how the editor treats them
elsewhere.

---

## D-007 · A title-only match is a weak candidate, never a merge — 2026-12-01

**Decision.** Book matches carry a confidence. A shared id is `high`, shared
chapter ids or identical chapter content is `medium`, and a matching title with
nothing else in common is `weak` and labelled as such in the report.

**Why.** Two books can share a title and be unrelated, especially across people
and devices. Collapsing that into "the same book" is how a merge quietly
destroys work. Surfacing it as a candidate for a person to judge costs nothing
and is safe.

---

## D-006 · General-purpose application, personal library as workload — 2026-12-01

**Decision.** Every feature is built for any user with any two compatible
backups. No personal titles, categories, projects, device names or library
contents are hardcoded. Book types, categories, tags, collections and statuses
are user-defined. No library is treated as the master by default; the user
chooses the destination for any merge.

**Why.** The owner's clarification: Writing Studio is a public, free,
local-first app that happens to have one demanding user. The 91 MB figure is a
representative performance requirement, not a description of what the app
contains. Development and testing use synthetic fixtures only.

**Consequence.** Mnemosyne interoperability becomes a documented, general
interchange format any external tool can target, and the app must remain fully
functional without it.

---

## D-005 · Deploy an allowlist, not the repository — 2026-12-01

**Decision.** The Pages workflow assembles named application assets into `_site`
and publishes only that, and fails the build if anything backup- or
credential-shaped is staged.

**Why.** `path: .` published every committed file. The repository happens to
contain only app assets today, so nothing private was exposed, but the
protection was circumstantial rather than structural — and this project is about
to add documentation to the same repository that holds a 91 MB private research
library's tooling.

**Cost.** A new application asset must be added in two places: the workflow
allowlist and `SHELL` in `sw.js`. Noted in `CLAUDE.md`.

---

## D-004 · Import keeps minting fresh IDs until Phase 2 replaces it — 2026-12-01

**Decision.** `sanitizeBook()` is left exactly as it is for now. "Import as
copies" will keep this behaviour permanently as an explicit, default option.

**Why.** It cannot destroy existing work — an import can only ever append. That
property is worth keeping as the safe default even once merging exists. The cost
is that it cannot recognise two copies of the same book, which is the whole
problem Phase 2 exists to solve.

**Consequence to accept.** Books already copied between the laptop and iPad no
longer share IDs. The first consolidation must match on content and titles, not
IDs. Preserving IDs from Phase 2 onward improves future merges, not this one.

---

## D-003 · Measure before re-architecting storage — 2026-12-01

**Decision.** The library stays one IndexedDB record for now. A per-book layout
is not attempted until a real device test shows it is needed.

**Why.** At 91.4 MB the app is slow in places but working: 439 ms per save,
391 MB heap, 1.3 s cold start on desktop. That is not yet a failure, and the
brief asks for major storage changes to be deferred until necessity is
demonstrated. Splitting the store is a migration of the owner's primary copy of
irreplaceable work; it needs stronger justification than a hunch.

**What would change this.** An iPad test showing save latency, memory pressure
or tab termination at the owner's real library size. That test is Phase 6 and
cannot be run from this container.

---

## D-002 · Simulated results are labelled as simulated — 2026-12-01

**Decision.** Every measurement states whether it came from real hardware or
headless Chromium on Linux. Nothing from this container is described as an iPad
or Safari result.

**Why.** The riskiest claims in this project are about Safari memory limits and
IndexedDB reliability on an iPad, and those are exactly the claims a Linux
container cannot support. Blurring the two would make the Phase 6 decision on
storage architecture rest on evidence that does not exist.

---

## D-001 · Synthetic libraries only — 2026-12-01

**Decision.** All testing uses generated libraries. No real backup is copied
into this repository or this container, and `.gitignore` plus the deploy
allowlist both assume a real one may appear locally by accident.

---

## Open questions

None at present. The three that blocked Phase 2.2b are answered by D-010
(merge), D-011 (restore) and D-012 (previews and reports). Earlier ones were
settled by D-007, D-008 and D-009.

Add new questions here rather than settling them by implementation convenience.
