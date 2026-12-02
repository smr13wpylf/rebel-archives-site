# Storage migration proposal

**Status: S0 and S1 APPROVED; S4 approved as a future milestone needing its own approval; S2 (migrating existing libraries) must wait for explicit approval and a successful real-device test.** The separate-database approach is approved. **Built so far: S0 and S1** (D-017). See [STATUS.md](STATUS.md).
Raised by [D-014](DECISIONS.md): the library is one IndexedDB value, and Chromium
refused a value over 133,169,152 bytes (~127 MiB) in the build where it was measured
(Playwright's Chromium 158 on Linux). **That is not universal**: Chromium 158 on the
owner's Windows laptop and Safari on iPad saved 170 MB records (cause unknown, see
[DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md)). A 91 MB library plus a 65 MB
file cannot be saved. This document proposes how to remove that ceiling without
risking the only copy of anyone's work. It needs an explicit decision before any
of it is built, and the migration itself ([Phase S2](#4-phases)) additionally needs
the owner's approval and a real-device test.

All figures below are from headless Chromium on Linux. Safari's limits are unknown.

---

## 1. What is wrong today, precisely

- `db = { version, settings, books:[{…, chapters:[{id,title,content}]}] }` is
  written as **one value** under key `db` in object store `state` of database
  `rebelArchives` (version 1).
- Every save rewrites all of it: 439 ms and ~391 MB of heap at 91 MB.
- Where the limit applies (~127 MiB in one measured build), the write aborts above it. Autosave included.
- Roughly 33% of the size is base64 overhead; the same photo pasted twice is
  stored twice.
- The in-memory model is the whole library, so memory scales with it too (an
  iPad would fail first; untested).

What must **not** change: the portable `version: 1` JSON backup (Backup all,
import, compare, merge, restore), the Library Manager's behaviour, and the
promise that nothing is lost.

## 2. Two measured facts that shape the design

Both from this container, with the current build:

1. **Raising the database version is blocked while the app is open in another
   tab** (`onblocked`; the current code never closes its connection or handles
   `versionchange`).
2. **The current build, run against a version-2 database, shows an empty
   library.** Its `open(name, 1)` fails with a version error and `load()` falls
   back to `legacyLoad() || blankDB()`. The data is intact and invisible.

So a normal "bump the version" upgrade would make any older build (a stale
service-worker cache, a rolled-back release, an old tab) look like total data
loss. **The proposal therefore never touches `rebelArchives` version 1.** The new
layout lives in a **separate database**, and the old one is left exactly as it is.

## 3. Target architecture

### 3.1 Records

New database `rebelArchives2` (schema version tracked in a `meta` record, not by
bumping the IndexedDB version):

| Store | Key | Value | Notes |
| --- | --- | --- | --- |
| `meta` | `'library'` | **the library object, verbatim**, with `books` replaced in place by the list of book ids | small; read first |
| `meta` | `'control'` | `{ schema, gen, … }` | schema version and a write generation, kept out of the library so it never leaks into a backup |
| `books` | `bookId` | **the book object, verbatim**, with `chapters` replaced *in the same key position* by the list of chapter ids | unknown fields kept, so nothing is silently dropped |
| `chapters` | `[bookId, chapterId]` | **the chapter object, verbatim** | chapter ids are unique only within a book (D-015), so the key is compound. Verbatim, so unknown fields and key order survive and a backup is byte-identical. Length/fingerprints for S3 will live in a separate store, not in this value |
| `assets` | `sha256` | `{ hash, mime, blob, size }` | **Phase S4 only**; images as Blobs, deduplicated |

Chapter order is data, so it is stored explicitly (`chapterOrder`, `bookOrder`),
never inferred from key order.

The largest value any write ever contains is one chapter (or one image), not the
library. The ceiling stops being a function of library size.

### 3.2 The seam

A small storage interface, the same for both backends:

```
load()                      → library object (same shape as today)
commit(changes)             → Promise, resolves on transaction oncomplete
commitBooks(build)          → the Library Manager's atomic replace (D-013)
```

**S0 deviation, deliberate:** `persist()` still writes the whole record in S0, and the diff is *not* used to skip or shrink writes there. Skipping a write on the strength of new code is the one way S0 could lose data, and S0's promise is no behaviour change. The diff drives writes only in the new backend (S1). In the new backend `persist()` computes **what changed** itself: it keeps a shadow
of what was last saved (per chapter: the content string reference and title; per
book: its small fields) and compares on each save, which is O(chapters) and
cannot miss a mutation site. No call site in the 3,000-line app needs to know
which record it touched. A typing session then writes one chapter.

### 3.3 Atomicity

Normal edits: one `readwrite` transaction over `books`+`chapters`.

Large commits (merge, restore, migration): still **one** transaction, so IndexedDB
guarantees all-or-nothing even if the tab is killed. Puts are issued from the
previous request's `onsuccess`, which keeps the transaction alive while holding at
most a chapter in flight, instead of cloning 156 MB at once. The rule from
CLAUDE.md is unchanged: success is reported only after `oncomplete`.

If real-device testing shows a browser caps transaction size, fall back to
write-new-then-flip: write under a staging generation, then switch a pointer in
`meta` in one tiny transaction. Not preferred (every read must be generation-aware).

### 3.4 Portable JSON is unchanged

`join(records)` rebuilds exactly today's library object; `Backup all` serialises
that. Property: **a backup taken immediately before and after migration is
byte-identical.** Export can also stream (build a `Blob` from per-book parts
rather than one 156 MB string), same bytes, less memory. Import, compare, merge
and restore keep operating on library objects; `sanitizeBook()` and the
whitelist rule are untouched. `version: 1` stays the portable format's version;
storage schema is separate.

### 3.5 In-memory model

- **S1/S2 keep it as is**: load everything into `db` at start. Behaviour and the
  whole Library Manager are unchanged, and the ceiling is gone. Memory is not
  improved.
- **S3 makes it lazy**: books and chapter titles in memory, content loaded on
  open, comparison using the stored `len`/`fp`. This is the iPad memory fix and
  is separable.

## 4. Phases

Each phase ships on its own, can be switched off, and has its own acceptance
tests. Only S2 touches existing users' data.

| Phase | What | Touches existing data? | Gate |
| --- | --- | --- | --- |
| **S0 — done** | Add the storage seam; make `persist()` diff-based; add pure `split` / `join` / `diff` with tests. **Still writes the single record.** | No | tests only; no behaviour change |
| **S1 — done, off by default** | The `rebelArchives2` backend, **for new libraries only**, behind a flag. No migration. A differential test runs the same operations on both backends and requires identical libraries. | No | flag off by default |
| **S2** | Migrate an existing library: copy, verify, switch (§5). | **Yes** | owner approval, recovery file, **real-device test on iPad** |
| **S3** | Lazy chapter loading; fingerprints at rest for compare and merge. | No (reads v2) | memory budget on device |
| **S4** | Images as deduplicated Blobs; export rehydrates data URLs. | Yes (content shape) | separate approval; see risks |
| **S5** | Remove the legacy copy, only on the owner's request, after a recovery file. | Yes (deletes) | explicit |

S0 and S1 deliver nothing the owner can see, by design: they are how S2 becomes a
copy-and-verify of well-tested code rather than a leap. **S4 is the riskiest** (it
changes how every image is stored and rendered, interacts with the CSP's `blob:`
rule, and needs the editor to map object URLs back to hashes on save); it is not
needed to remove the ceiling and should be decided separately.

## 5. Migration safeguards (S2)

1. **Copy, never move.** The legacy record is read, never written, deleted or
   renamed. `rebelArchives` v1 stays exactly as it was.
2. **Preconditions, all checked before the first write:** (a) a recovery file
   downloaded, read back and *confirmed saved by the person* (the D-013 flow);
   (b) `navigator.storage.estimate()` shows room for ~1.2× the library; (c) no
   other tab holds the old database open; (d) `navigator.storage.persist()` has
   been requested.
3. **State machine in `meta.migration`**, each transition its own transaction:
   `none → copying → verifying → ready`. The app keeps running on the legacy
   record until `ready`. Anything found in `copying` or `verifying` at startup is
   an interrupted attempt: its v2 records are discarded and the legacy record is
   used. The copy is disposable; the original is not.
4. **Verify exactly, not approximately.** For every book and chapter, read the v2
   record back and compare to the legacy one with `===` on `content` (one chapter
   in memory at a time), plus book/chapter counts, chapter order, every non-content
   field, and a byte-identical `Backup all` serialisation. Any mismatch aborts and
   keeps the legacy record. Anything that migrates *from* v1 necessarily fits in
   v1, so the source can always be read.
5. **Switch is one tiny write** (`meta.activeStorage = 2`), made only after
   verification passed.
6. **Visible, honest UI.** "Moving your library to new storage. Your current copy
   stays untouched until you choose to remove it." Failure says what failed and
   that nothing changed. Never "done" before the final transaction's `oncomplete`.
7. **Second-device drift is already handled.** If both databases exist and the
   legacy one has edits newer than the switch (someone ran an older build), the
   app offers the existing **Compare / Merge** between them. The Library Manager
   was built for exactly this.

## 6. Rollback strategy

| Situation | Response |
| --- | --- |
| Migration fails or is interrupted | Automatic: stay on the legacy record; v2 copy discarded. Nothing to roll back. |
| Verification mismatch | Same. The mismatch is reported with the first differing record. |
| A bug found after the switch | Ship a build that reads v2 and, on request, **writes the legacy record back** (possible while the library fits the ceiling), or the person restores from the recovery file / any later `Backup all`. |
| An *older build* is opened after the switch (stale cache, rollback) | It opens `rebelArchives` v1 untouched and shows the pre-migration library. It never sees v2, so it cannot corrupt it. Edits made there are caught by §5.7. This is the reason for a separate database name. |
| Library now above 127 MiB | **Rollback to the single record is impossible by definition wherever the original storage cannot hold it** (a library above the browser's single-record limit, if it has one). Backup (JSON) is the only way back, which is why its format must not change and is tested byte for byte. The same is true of any library that has been in the new storage long enough to outgrow the old one, so the new storage should be treated as one-way for real libraries. |
| Remove the legacy copy (S5) | Only on request, behind a fresh recovery file; never automatic. |

Rolling back *code* is safe at every phase; rolling back *data* is safe until S5.

## 7. Testing requirements

**Pure (Node, no dependencies):**
- `join(split(lib))` deep-equals `lib` for every fixture and for thousands of
  random libraries, including unknown book fields, absent optional fields
  (`cover`), empty chapters, 1-chapter books, duplicate-looking titles, and
  chapter order.
- `diff` reports exactly the changed records, and nothing for an unchanged library.
- Backup serialisation before and after `split`/`join` is byte-identical.

**Browser (real IndexedDB, the existing Playwright suites):**
- Run the entire existing suite (comparison, import, merge, restore, security,
  smoke) **against both backends**; results must be identical.
- A **differential** test: a scripted sequence of edits, imports, merges and
  restores applied to both backends must leave identical libraries.
- **Failure injection at every step:** abort during `copying`, during
  `verifying`, during the switch; a `put` that throws; a quota error; reload
  mid-migration at each state; two tabs. After each, the library is complete and
  on the legacy record.
- **Write-size assertions:** after typing, the transaction contains one chapter
  and not the library (instrument `put`).
- **Old-build compatibility:** check out the pre-migration commit, run it against
  a migrated profile, and assert it shows the full original library and writes
  nothing to v2.
- **Scale:** migrate the 91 MB fixture, then merge the 65 MB file. The D-014
  scenario B in `scale.browser.js` must flip from *refused* to *saved*, and the
  save time for a single-chapter edit must be a small fraction of today's 439 ms (a budget to be set from measurement, not assumed).
- Security and CSP suites unchanged.

**Real devices (owner, not simulable here):** iPad Safari and the installed Home
Screen app: migrate a library of ≥ 90 MB; kill the app mid-migration and
relaunch; low-storage behaviour; storage persistence/eviction; two tabs; whether
Safari has its own value or transaction limits; memory at S3. **S2 does not ship
without this.**

## 8. Risks and open questions

- **Disk use doubles** during and after migration (legacy kept). On a device near
  quota this blocks migration; S5 or the person's own cleanup reclaims it.
- **Transaction limits in Safari** are unmeasured; §3.3's fallback exists for that.
- **S4 (images)** changes the shape of stored chapter HTML. Keep it out of the
  first approval.
- `crypto.subtle` needs a secure context; fingerprints use the existing
  dependency-free hash plus exact comparison, so nothing depends on it.
- A user with several tabs open is told to close them before S2; the new code
  also adds a `versionchange` handler so future upgrades are never blocked.

**Decisions requested:** (1) approve S0 and S1 (no effect on existing data) as
the next work; (2) confirm the separate-database approach over a version bump;
(3) decide whether S4 is in scope at all; (4) agree that S2 waits for an iPad
test you run.
