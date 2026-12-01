# Decisions

Durable decisions and the reasoning behind them, newest first. Also records the
questions that are genuinely open, so they are not silently decided by whoever
writes the next line of code.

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

These need the owner's answer and should not be settled by implementation
convenience.

1. **What counts as the same book across the two devices?** With IDs already
   diverged, matching falls back to title plus chapter content. Should a title
   match with no content overlap be offered as a merge candidate, or only
   reported?

2. **YouTube source identity.** The brief asks to detect chapters sharing a
   YouTube source. Sources currently appear as free text in chapter content
   (for example `https://youtu.be/…` under a video). Should Phase 2 extract and
   store a source URL per chapter — which touches the schema — or only detect
   and report what it finds in the text?

3. **Merging two edited versions of one chapter.** When both sides changed, the
   plan is to present both and let the owner choose, with no automatic winner.
   Is a side-by-side diff with whole-chapter selection enough, or is
   paragraph-level merging wanted?

4. **Restore semantics.** Should "restore entire library" replace the current
   library outright (after a recovery backup), or restore into an empty library
   only?

5. **Where do laptop and iPad libraries end up?** Is the goal one consolidated
   library that both devices then hold a copy of, or does each device keep its
   own scope?
