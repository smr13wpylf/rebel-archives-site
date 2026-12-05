# Decisions

Durable decisions and the reasoning behind them, newest first. Also records the
questions that are genuinely open, so they are not silently decided by whoever
writes the next line of code.

---

## D-024 · Large-library backup: no whole-library string, backups are sets of ordinary files with per-book integrity — 2026-12-05

**Status: decided before implementation. An addendum at the end records what was measured and built.**

**Why.** Real-device failure, confirmed with a console trace. After an automatic import on Windows (Brave,
`?storage=v2`, commit `6805518`) the library held 241 files' worth of new books (165 saved, 23 batches) and
**Backup all** threw `RangeError: Invalid string length` at `JSON.stringify` in `backupText()`. The library had
grown past what a single JavaScript string can hold. This is not a bug in one function: it is a property of the
whole design, which assumes a library is one string at every point it is saved, checked or read.

**What the limit is (measured here, Node 22 / V8).** A string may hold at most 2^29 − 24 = **536,870,888
characters**; one more throws exactly this error. A library of base64 images reaches that at about 512 MiB of
text. It applies to `JSON.stringify`, `JSON.parse`'s input, `TextDecoder.decode`, `FileReader.readAsText`,
`Blob.text()` and string concatenation. Arrays and objects have no such limit; neither does a Blob or a file.
So the cure is never "a bigger string": it is **never building one**.

**Where the app builds or consumes a whole-library string today** (all found by reading the code):

| Site | What it does | Fails at ~512 MiB? |
| --- | --- | --- |
| `backupText()` / **Backup all** | `JSON.stringify(db, null, 2)` | **yes (the confirmed failure)** |
| `buildRecoveryFile()` (every recovery gate: import, merge, restore, automatic import, rollback) | same text, then `JSON.parse(text)` to "prove" it, which also holds the library twice | yes, and the check is expensive |
| "Download original storage" (quarantine) | `JSON.stringify(q.library, null, 2)` | yes |
| Import / restore / merge reading a backup | `readAsArrayBuffer` → `TextDecoder.decode` → `JSON.parse` | yes, and reported as "damaged" |
| Compare reading a backup | `readAsText` → `JSON.parse` | yes |
| `IDB_VALUE_LIMIT` warning (original storage only) | one IndexedDB value | separate issue (D-014), unchanged |
| Manifest CSV/JSON download (D-022) | small (a few hundred rows) | **no: a different, still unexplained failure (see below)** |
| localStorage fallback | `JSON.stringify(library)` | only where IndexedDB is unavailable; unchanged |

**Measured in the container before deciding (headless Chromium 1243, Linux, 16 GB RAM).** A `Blob` built from
in-memory strings read back correctly at 256 and 384 MiB and was **unreadable (`NotReadableError`) at 512 MiB,
1 GiB and 1.5 GiB**, in an ordinary context and in a persistent-profile context. Whether Brave on Windows has the
same blob-storage quota is **unknown**: that failure was not reproduced on the device, and the container is not
the device. The design must therefore not depend on one giant Blob, and must say so rather than assume it.

**Options considered.**

| Option | For | Against | Verdict |
| --- | --- | --- | --- |
| A. One streamed file (same JSON, assembled as Blob parts) | Same format; one file | Needs a Blob over 512 MiB, which failed in the container and is unproven on the device and on Safari; a >512 MiB file can be read only by a streaming reader (not by old builds or `JSON.parse`) | **Kept only as the case "everything fits in one part"** |
| B. File System Access API (`showSaveFilePicker`) streaming to disk | No Blob at all | Not in Safari or Firefox; disabled by default in Brave | Possible later enhancement; not relied on |
| C. Service-worker streamed download | No Blob | Fragile, needs a worker round-trip, hard to test, platform-dependent | Rejected |
| D. **A set of ordinary backup files, each ≤ a chosen size, each a complete v1 backup of some of the books** | Every file is small enough for a Blob, for `JSON.parse`, for the *deployed* app and for any JSON tool; each is independently restorable, mergeable, comparable and checkable; a missing or damaged part loses only its own books | More than one file to keep; browsers may ask once to allow several downloads | **Chosen** |
| E. A zip container with one JSON per book | One file, per-entry checksums | Needs a zip writer with zip64, still one huge Blob to download, new format | Rejected: it moves the Blob problem, it does not remove it |
| F. A new binary or line-delimited format | Streams naturally | Breaks compatibility with every existing backup and every tool; needs a converter | Rejected |

**Decision.**

1. **The backup format stays JSON v1.** A backup is one or more files; each file is
   `{ "version": 1, "settings": …, "books": [ … ], "integrity": { … } }`, laid out exactly as
   `JSON.stringify(db, null, 2)` lays out a library (verified byte for byte on small libraries), with one new
   **trailing** member, `integrity`. Every reader that existed before (`booksFromJSON`, merge, compare, restore)
   uses only `books` and `settings`, so **existing backups still restore unchanged and new files still open in
   older builds** as long as the part is small enough for them.
2. **Backup all writes a set of parts.** Books are grouped in library order until a part would exceed the chosen
   size (default **128 MiB**, selectable 64 / 128 / 256 / 384 MiB). A library that fits is one file, exactly as
   today. Parts are named `rebel-archives-backup-DATE-part-2-of-5.json`. A single book is never split across
   parts: if one book alone is larger than the size it gets a part of its own, and the dialog says so.
3. **The writer never builds a library, a book or a chapter string larger than the data itself.** A streaming
   serializer walks the object tree and emits small pieces; a chapter's text is passed through untouched as its
   own piece. Pieces become Blob parts in bounded groups (about 32 MiB), so peak extra memory is one group plus
   one part's Blob, never a copy of the library.
4. **Integrity is per book, in the trailer.** `integrity` lists, for each book in the file, `id`, `bytes` and
   `sha256` of that book's exact serialized bytes, plus totals and, for a part of a set, `set: { id, part, parts,
   books, chapters }`. A file without it (every backup made before this change) is read as before and reported as
   "structure checked, no checksums".
5. **Reading never decodes a whole file.** A scanner walks the file in 8 MiB slices (`File.slice`, so memory is
   bounded and a file may be any size), tracking only string and nesting state, and records the byte span of every
   member of `books`. Each book is then read alone: its bytes are hashed and checked against the trailer, decoded,
   parsed and handed on. Damage is found with a byte offset and the book it falls in, not as "damaged JSON".
6. **A written backup is verified by reading it back, one book at a time**, and comparing every book to the
   library in memory: ids, every field, every chapter's text exactly. This replaces the old check (parse the
   whole text, compare two counts), which was both too weak (a flipped character in an image passed) and, at this
   size, impossible. The recovery gate's "I have checked the file is saved" checkbox stays; for a set it lists
   every file.
7. **Restore, merge, compare and import read a file or a set through the same scanner.** Choosing all the parts
   of a set at once restores or merges the whole library; the dialog names any part that is missing, repeated or
   from a different set, and any book whose checksum does not match, **before** anything is written. The existing
   preview, recovery file, stamp check and single atomic write are unchanged.
8. **Rollback and every recovery gate use the same writer and verifier.** There is one implementation of
   "make a backup" in the codebase, as there was one serializer before.
9. **Progress, errors and completion.** Building, verifying and saving each show a labelled progress bar, part
   by part, with Cancel; a failure names the part and the cause and leaves the library untouched; completion says
   how many files, how many books and chapters, how many bytes, and that every book was checked after writing.
10. **Nothing about storage changes.** The library is only read. No field is added to a book or the library, no
    database is touched, nothing is migrated, deleted or reset. `sanitizeBook` is unchanged (the trailer is not
    library data). S2 and S4 remain gated.

**Restore architecture, and its honest limit.** What this change removes is the *string* limit everywhere: a file
or set of any size can be read, checked and parsed book by book. What it does **not** remove is that a restore
or merge holds the backup's books in memory next to the library's, and that `commitBooks` writes the result in one
atomic transaction. For a ~1 GB library that is roughly 2–3× the data in the JavaScript heap, which a desktop
Chromium-based browser tolerates and an iPad will not; the app says so before reading rather than failing midway
(`RebelBatch`-style budget, as for import). A **staged restore** (write the new books' records in bounded batches
under the old library, then one small atomic switch of the library record) would make restore bounded-memory on
the new storage. It is designed here and **deliberately not built in this change**: it alters the highest-risk
write path of an experimental storage that holds the only copy of the owner's work, and the immediate need is a
library that can be backed up, verified and restored today. It becomes the next step if the measured restore
below runs out of memory.

**Manifest CSV and JSON download failures.** Reported, cause **not established**. They carry a few hundred
rows, so size is not the explanation, and the string limit does not apply. They are investigated separately in
the addendum: reproduce, then make the failure visible (a named error and a recovery path) instead of guessing.

**What is not claimed.** Brave/Windows Blob limits, real download behaviour for several files, memory on an iPad
and the speed of hashing on a device are **unverified until the device confirms them**. Everything measured in
this change is headless Chromium or Node on Linux.

### D-024 addendum — what was built and measured (2026-12-05)

**Built.** `js/backup.js` (writer, reader, checksums, parts, sets), the Backup dialog, **Check a backup…**, set-aware
Import and Compare, the asynchronous recovery gate (progress, Cancel, sets), the original-storage download, and
bounded transactions for large additions. **Nothing in the stored library, `sanitizeBook()` or the storage layer's
format changed**; the only write-path change is that an *addition* to the new storage larger than 96 MB is committed as
several transactions (below). Cache version v30.

**Measured. Node on Linux** (`tests/backup.scale.test.js`): a 700 MB library as six parts and a 1.1 GB library as one
streamed file, each written, read back from disk book by book and compared with the source; the very call that
failed on the device (`JSON.stringify(library, null, 2)`) fails with `Invalid string length` on both; one changed
byte at 37 % is caught by exactly one book's checksum; the same file cut at 80 % is refused as truncated.
**Headless Chromium on Linux, through the app** (`tests/browser/backup-scale.browser.js`, persistent on-disk profile):
a library of 636 MB (40 books) and one of 1,002 MB (63 books, 378 chapters, images and covers) were each backed up as
5 and 8 parts of ≤127 MB (66 s and 99 s, JS heap about 660 MB and 1.08 GB), every part read back from disk and every
book, chapter and image identical to the source, every checksum good; then restored from the files into an empty
profile (read and checked 8 files in about 12 s), saved in 11 transactions, reloaded, backed up again and
compared again: identical. Peak heap while holding the 1 GB library about 1.0 GB, and about 2 GB for the app just
after loading it on the new storage (the storage keeps a snapshot of every record).

**Findings that changed the design after the engine was done.**
1. **Blob data is bounded per page, not just per Blob.** Headless Chromium returned `NotReadableError` once about
   512 MiB of Blobs were alive together; three 128 MiB parts were fine and the fourth failed, because each finished
   part's download address stayed alive (the first version held it for 120 s) and the browser only frees Blob data
   when both the address and the script's references are gone. Now an address is released 30 s after the click, and
   a multi-part backup waits (`blobRoom`, budget 320 MiB) until earlier parts have been released before building the
   next. Cost: about 30 s of waiting per part beyond the first two, shown as "waiting for your browser to take the
   earlier files…". Brave and Safari may have different limits; unmeasured.
2. **A single IndexedDB transaction of ~640 MB is refused by Chromium.** In an on-disk profile with `Failed to write
   blobs (InvalidBlob)` (reported by the app as DataError); in the throw-away in-memory profile as `QuotaExceededError`
   when the library already had books, and at about 860 MB in total even when it did not (so the scale suite uses an
   on-disk profile unless told otherwise). The seeding in the test and any large addition therefore use several
   transactions. In the app: **adding** books to the new storage (Import as copies, Import selected books, Restore
   into an empty library) is split into transactions of at most ~96 MB each; if one fails, the books before it stay
   saved, nothing that was already there changes, the message says how many of how many were added, and applying again is
   withdrawn so nothing is added twice. **Replacing** a library that already has books (Restore) and Merge stay a single
   atomic transaction, so they keep "nothing changed" on failure; in headless Chromium a 640 MB replacement is refused
   and leaves the library exactly as it was, with advice to use Import as copies. Whether Brave on Windows or the iPad
   accept one write that large is **unknown**. The staged restore described above is the fix if they do not.
3. **A checksum catches what parsing cannot.** One changed character inside a chapter leaves valid JSON; the
   per-book SHA-256 flags it and the dialog withdraws "Restore entire library" (copies and merge stay available so the
   person can still read what the file holds).

**Compare, merge, rollback, journal.** Compare and Import read sets the same way. The saved comparison report no longer
round-trips through a whole-report string (it is copied by walking the object). Merge and rollback hold library objects,
never a serialised library; the auto-import journal never held manuscript text. `JSON.stringify` of anything large no
longer happens anywhere in the app; the remaining calls are per record (each chapter in the new storage, each book for a
checksum) or small (manifests, the journal, `localStorage`).

**Manifest CSV / JSON failures: not reproduced, cause not established.** A 241-file mixed selection (165 Word and
Markdown documents, 65 copies, 6 PDFs, 1 damaged file, 4 pictures) was run through the real automatic import on both
storages in headless Chromium and both lists downloaded correctly (CSV 80 KB, JSON 176 KB, no console error). What is
known: the lists are small, so neither the string limit nor Blob budget applies; the old download helper revoked its
address after 2 s with no error handling, so a failure inside the click handler was silent. What is *not* known: the
reason on Brave/Windows (a blocked "download multiple files" prompt, Shields, memory pressure from the 1 GB heap, or
something else). Changed: every download now reports a failure on the page (`download()` returns false and shows
the browser's own error text), the manifest buttons build the list inside a guard, say "Your browser was asked to
download … (N KB)" on success, and keep the address alive longer. **Stated plainly: this may not fix it.** The
device checklist (DEVICE_TESTING §L step 5) asks for the exact message.

**Still unverified, on purpose.** Brave/Windows and the iPad: Blob limits, several downloads at once, the
"allow multiple downloads" prompt, one large IndexedDB write, memory when opening a set, hashing speed. Restore memory
for a library that already has a large library on the device (backup books held next to the library, about 2–3× the
data) — the app asks before opening a set larger than 1.5 GB combined, and has not been exercised past 1 GB.

## D-023 · Automatic import: one recovery file per session, a write-ahead journal, and rollback by id — 2026-12-05

**Why.** Manual batch review (D-022) works, but a long selection costs a recovery download, a
checkbox and a review per batch. The request is an automatic mode that keeps every protection that
matters. Before building it I reviewed what each existing protection actually guards, because
"fewer prompts" must not mean "fewer guarantees".

**Review: what the existing safeguards protect, and what survives automation.**

| Safeguard (manual mode) | What it really guards | In automatic mode |
| --- | --- | --- |
| Recovery file, confirmed, before any write | The library as it was, if anything goes wrong | **Kept, once per session**, before the first batch. Valid for the whole session only while the next two rows hold. |
| Stamp check at write time (`libraryStamp`) | A write built on a library that changed after the recovery file was made | **Kept, per batch**: after each commit the session records the new stamp; before the next commit the library must still match it. If not (an edit, another import, anything) the session **pauses** and a new recovery file is required before it continues. So a single recovery file is only ever relied on for a library that changed only through this session. |
| Append-only build (`current.concat(new)`) | Existing books can never be altered, merged or replaced by an import | **Unchanged.** Auto mode has no other kind of write. This is why one recovery file can cover many batches: every batch only adds. |
| Atomic `commitBooks` per batch | A failed write changes nothing | **Unchanged**, one transaction per batch, memory updated only after `oncomplete`. |
| 96 MiB cap, shrinking with the library | Memory | **Unchanged**, recomputed before every batch. |
| Duplicate detection from `sources` fingerprints | Importing the same file twice | **Kept, and now the second line of defence** (see resume). |
| Preview and per-file untick | A human looked | **Replaced by up-front preferences** (naming, duplicates) and by pauses for genuine problems. Manual review stays as an option. |

**The new problem: two stores, no shared transaction.** The library lives in one IndexedDB
database; a journal of the session needs somewhere durable too. The journal goes in its **own
database** (`rebelArchivesImports`, `js/journal.js`): the library's database is never altered, and a
journal failure cannot corrupt it. But a library write and a journal write cannot be one transaction,
so a crash can fall between them. The ordering that makes every interruption recoverable
(**write-ahead intent**):

1. *Intent*, durable (`oncomplete`) **before** the library write: batch number, and for every book
   its pre-minted id, title, file name, fingerprints and a **fingerprint of the book as written**.
2. The library commit (atomic).
3. *Commit mark* in the journal.

On resume, a batch with an intent and no commit mark is settled by **looking at the library**: all of
its book ids present means the commit happened (mark it); none means it did not (redo it); anything
in between is impossible, because the library write is one value or one transaction, and would be
reported as an error, not guessed at. If the journal is lost entirely, the library's own `sources`
records still stop a second import of the same files, and the recovery file still exists; only
rollback by id is gone, and nothing is destroyed by its absence.

**The journal** holds, per session: state (running, paused, finished, cancelled, rolled back), the
preferences, the recovery file's name, size and book count, every file's entry (name, size, status,
reason, fingerprints, title, saved book id), and the batches with their intents and commit marks. It
holds **no manuscript text**. It is written at every checkpoint (session start, each intent, each
commit, pause, finish, cancel, rollback). The newest 30 finished sessions are kept; an unfinished
one is never pruned. If the journal cannot be written the session **pauses** rather than going on
unrecorded, and automatic mode is not offered where the journal cannot be opened.

**Interrupted sessions and resume.** A tab closed, crashed or reloaded mid-session leaves the
journal in a non-final state, and the app offers **Resume**, **Roll back** or **Dismiss** next time. A
`File` cannot be kept across a reload (keeping its bytes would copy the whole selection), so Resume
asks for the same files again (the whole selection is fine): they are matched to the journal by name
and size, anything already saved is **not converted again**, and fingerprints stop a mismatch.
Because the library may have been changed since the interruption, **Resume asks for a new recovery
file** (the old one no longer matches).

**Rollback by id, protecting unrelated edits.** Rolling back removes **only books this session
added**, found by the ids in the journal, and only **if the book is still exactly as it was written**
(its fingerprint matches). A book the person has since edited, retitled or given a cover is
**kept and reported**; a book that is already gone is reported; every other book is untouched. It is
previewed, needs a **new recovery file** (confirmed), is guarded by the same stamp check, and is one
atomic write that changes nothing if it fails. The recovery file is also the way to undo a rollback.
Restoring the session's *own* recovery file instead would erase unrelated edits made since, which is
exactly what rollback-by-id avoids.

**Pauses.** Pause and Resume are buttons; Cancel keeps every batch already saved and discards only
the unsaved one. The session also **pauses by itself** for: a batch that could not be saved (nothing
changed; Retry or Stop); the journal could not be written; the library changed outside the session;
the library about to exceed the size where one Chromium build refuses a write (once, then it carries
on if told to); five files in a row that could not even be read (the signal that a device has
dropped its file handles); and, if chosen, duplicates ("Pause and let me decide").

**Preferences chosen once:** titles from the document or always from the file name, and whether to
make a title unique by adding the file name when it is already used; duplicates skipped (default),
added as separate new books, or ask. Naming applies to manual review too.

**Not covered, said plainly.** A second tab on the original storage can still overwrite (an existing
limitation: the new storage detects it and the session pauses); the journal is per browser, like the
library; the iPad behaviour of everything here, including file handles surviving many batches, is
unverified; "Roll back" cannot recover a book the person edited, by design, and cannot bring back
a book already deleted.

**Verified (headless Chromium, Linux, not iPad).** `tests/browser/auto-import.browser.js` and, with
`--scale`, `auto-import-scale.browser.js` on a synthetic ~150 MB library. See STATUS.md for counts.

---

## D-022 · Bulk import runs as a session of batches, with a complete file list, provenance and fingerprints — 2026-12-02

**Problem.** The first real bulk import (241 files) showed that a long selection needs more than a
preview: a status for every file, a complete record of what happened to each, a way to continue past
the 96 MB conversion safeguard without picking the files again, and some memory of what has already
been imported, so that doing it twice does not make twice the books.

**Decision.** A selection of several files, or a single Word file, picture or known-unsupported
format, becomes an **import session** (`js/batch.js` holds the pure parts; `js/app.js` the UI).

- **Ten statuses, one per file, always exactly one:** Pending conversion · Converting · Successfully
  converted · *Ready for import (not saved yet)* · *Saved to library* · Duplicate · Unsupported
  format · Failed conversion · Skipped by you · Image (not imported). "Ready" and "Saved" are
  deliberately different words: a file is **Saved** only after the IndexedDB transaction's
  `oncomplete` (the same rule as every other write); until then it exists only in memory.
- **A complete, searchable file list** replaces the truncated report: every file, its original name
  beside its proposed book title (editable per file, resettable per file or in bulk to the file
  name), status, reason, size; search over names, titles and reasons (never the manuscript);
  filter by status. **Download list (CSV / JSON)** writes the same list as an import manifest: name,
  size, modified time, kind, status, reason, titles, chapters, words, **SHA-256 of the file and of the
  converted text**, what it duplicated, batch, the id of the saved book. **No manuscript text** is in a
  manifest; CSV cells that start with `= + - @` are neutralised so a hostile file name cannot become a
  spreadsheet formula.
- **Save batch and continue.** Files are converted one at a time until the batch holds its memory
  budget; the dialog lists them, the person edits and unticks, downloads a recovery file and saves;
  the next batch then starts by itself from the same selection. **The file picker is opened once.**
  Each batch has its own recovery file (the library has changed, so the previous one no longer
  matches) and its own atomic `commitBooks`. Closing between batches keeps what was saved and reports
  the rest as *Pending conversion* ("not processed").
- **Final reconciliation.** When the session ends, a table accounts for every selected file by status
  and says so ("241 files selected, 241 accounted for"). A count that does not add up is reported as
  a fault, not hidden.
- **Provenance.** A book made from a file records `sources: [{name, size, modified, sha256,
  contentSha256, converter, importedAt, session}]` (max 100 per book). It is rebuilt field by field
  on import (`cleanSources`, a whitelist; an unknown or hostile field is dropped) and **omitted when
  empty**, so books that were never imported from a file are byte-for-byte unchanged. It travels in
  backups, so merging and restoring keep it. **New field: `sources`; `sanitizeBook()` updated**
  (DATA_SCHEMA.md).
- **Duplicates, never silently overwritten.** Against the library (any earlier session, found through
  `sources`) and against the rest of the selection: the same file bytes; the same converted text; or
  every substantial chapter (40+ characters) already present in one book. A duplicate is **not
  imported unless the person ticks it, and then it is added as a separate new book**; nothing in the
  library is ever changed, renamed or replaced by an import session. A single Markdown/text file
  chosen alone gets the same check as a warning in the existing dialog.
- **The 96 MB safeguard is kept, and shrinks.** `budget(library) = max(16 MiB, min(96 MiB, 192 MiB −
  library))`, recomputed before every batch, because the library is held in memory and a save copies
  it. **The 192 MiB ceiling (twice the cap) is an assumption, not a measurement, and has not been
  checked on an iPad.** The cap never grows. A batch always converts at least one file, so progress
  is never blocked, and a single file over 200 MB is refused. Not a limit of IndexedDB: see D-014.
- **Pictures are recognised, not imported.** PNG, JPG, JPEG and WebP are listed as *Image (not
  imported)*; nothing is stored, assigned or changed (HEIC, GIF, BMP, TIFF and SVG are "unsupported",
  not cover candidates). **Proposal, not built:** (1) a *cover* action on a picture row that, for a
  chosen existing or newly imported book, previews the picture through the existing cover resizer
  (max 600×900 JPEG, the same path "set cover" uses) and writes `cover` only after a confirmation and
  a recovery file; (2) a future *image collection* (a separate store, so pictures are not forced into
  one library value) fed from the same row; (3) a **suggestion** only, never an automatic assignment,
  when a picture's file name equals a book's title or source name. No part of this is built.
- **Roadmap, not built:** PDF and EPUB import. They are named as *planned* in the list, never as
  broken. See TASKS.md.

**Why not.** *One long preview of everything*: 241 documents of any size do not fit in memory at once
on a device with a hard process limit, and a single save would be one enormous, un-undoable write.
*Silently skipping duplicates*: a hash match proves identical bytes, not intent, so the person is
told and decides. *Merging a duplicate into the existing book*: that changes existing work; the
merge engine (D-015) is the place for that, with its own gates.

**What was verified (Chromium 158, Linux, headless; not iPad).** `tests/batch.test.js` (52 checks),
`tests/browser/batches.browser.js`, and the rewritten bulk-import and docx suites: statuses, search,
title edit/reset, manifest contents, a selection saved in several batches with one picker use, a new
recovery file per batch, the budget shrinking with the library, converted-versus-saved, pictures
untouched, duplicates across sessions and after a reload, a forced duplicate appended with every existing
book byte-identical, cancel between batches, a failed save mid-session, and no network request.
**Unverified:** that an iPad keeps the chosen `File` handles valid between batches (a handle that
cannot be read again fails that file with a message and the batch carries on), hashing speed there,
and the 192 MiB assumption. See DEVICE_TESTING.md §J.

---

## D-020 · Word (.docx) import is a native converter in `js/docx.js`, with no dependency — 2026-12-02

**Decision.** A `.docx` is converted in the browser by a small converter written for this
app (`js/docx.js`, about 830 lines, 38 KB, no library), and enters the existing import dialog like
any other source: preview, selective import, recovery file the person confirms, one atomic
write. Nothing about the dialog or the write path changed.

**Why this was needed.** Bulk import of 241 files on the iPad recognised two: the research
collection is mostly Word documents, which the importer rejected by extension.

**Options weighed.**

| | Mammoth.js 1.13 (vendored) | Native converter (chosen) |
| --- | --- | --- |
| Size added | 405 KB minified (101 KB gzipped) bundle, cached by the service worker | ~38 KB source |
| Licence | BSD-2 plus bundled JSZip "MIT OR GPL-3.0-or-later", underscore, xmldom, lop… | none to track |
| Fit with CLAUDE.md ("no runtime dependencies", no build) | A committed, un-auditable minified blob that needs re-vendoring for fixes | Plain readable source |
| Output fits this editor | No: footnotes become an HTML list with back-links, not `sup.note-ref[data-note]`; underline ignored unless mapped; style-defined bold/italic ignored | Yes: built for the editor's own model |
| Memory | JSZip holds the whole archive; ours inflates only the parts it needs, each size-capped | |
| Maturity on messy Word files | Years of fixes | **New: the real risk** |

The native route was chosen because a .docx is only a zip of XML, the browser already
inflates (`DecompressionStream`) and parses (`DOMParser`) both, and the output must match
this editor's model anyway. **Mammoth stays the documented fallback**: the converter is one
function (`RebelDocx.convert`), so swapping it is a local change if real documents show gaps
this one cannot close cheaply. Not chosen: LibreOffice/pandoc (not browser software), a
server (the app has none), a CDN (offline-first, private).

**What it carries over.** Headings (including styles based on Heading 1 and bare outline
levels) → chapters; the Title style → the book's title; paragraphs; bold, italic, underline,
strike, super/subscript (direct, or from character and paragraph styles); bulleted and
numbered lists to nine levels; quotation styles; tables with merged cells and nested content
(to three deep); hyperlinks (http, https, mailto only); pictures (PNG, JPEG, GIF, BMP, WebP,
embedded as `data:` URLs); footnotes and endnotes as the editor's own notes; text-box text;
tracked changes accepted.

**Chapter structure** reuses the Markdown importer's rules, so a Word file and the same text
as Markdown give the same book: a Title paragraph names the book; otherwise a lone Heading 1
over Heading 2s names it; the first heading's level splits chapters; text before it becomes
"Opening"; no headings means one chapter titled with the book's name. The book title falls
back to the **file name** when the document has no Title style. The document's metadata title
and author are deliberately not used: they are usually a template or a machine name, not a
title (an easy later addition if wanted).

**Deliberately not converted** (counted, shown in the preview, never silent): headers and
footers, comments, page layout, fonts, colours, equations, charts, SmartArt, and pictures in
EMF/WMF/TIFF/SVG form (a visible `[picture not imported]` is left in place). A link inside a
heading that becomes a chapter title is plain text, because a chapter title is a text field.
Notes keep their words, not their formatting. Code blocks lose their monospace face. Blank
paragraphs are dropped. A "heading" longer than 200 characters is treated as text, not a chapter
boundary. Table-of-contents entries are not imported. A table's first row is not marked a header.

**Security.** (1) The zip reader reads only the index and the parts it needs, caps each part
while it inflates (a small file cannot expand into gigabytes), verifies the checksum, and refuses
encrypted and zip64 archives. (2) A `DOCTYPE` or `ENTITY` in any XML part is refused before
parsing. (3) The output is built with DOM calls from a fixed tag set, never by joining strings, so
document text cannot become markup; it is then run through the same `cleanHTML` as everything
rendered (D-016), and the page policy (D-016, D-018) still applies on top. (4) Link addresses are
allow-listed; pictures must start with the magic bytes of an image format whatever their
extension says, so an SVG or HTML file renamed `.png` is refused. Tested with hostile text, a
`javascript:` link, SVG-as-picture, an entity bomb, a lying size field, a flipped bit, a wrong
checksum, an encrypted flag and an old OLE `.doc`.

**Memory and large batches.** Files are read, converted and released one at a time (the page
yields between files so progress paints and Cancel works). Memory holds the books made so far plus
one file, never the selection. Converting stops once about 96 MB of text and pictures is held; the
remaining files are listed as "not converted yet", in order, to import in a next batch. Cancelling
changes nothing. Measured in headless Chromium on Linux: 241 text-heavy documents converted and
previewed in about 9 s; renderer memory 151 MB → 278 MB peak → 192 MB after. **Not measured on an
iPad.**

**Validation, and how far it can be trusted.** 108 browser checks (`tests/browser/docx.browser.js`)
on synthetic files, which share the author's assumptions about Word's XML. So the suite also
converts files written by **python-docx, pandoc and LibreOffice**. And, outside the repository
(it needs Mammoth), 60 documents made by pandoc from real-world Markdown files were converted and
compared with Mammoth: **identical letters and digits in all 60 (≈520,000 characters)**; tables, rows,
cells and list items identical (13 / 91 / 196 / 3,539); the only differences were the intended ones
(links in headings, relative and in-document links, style-defined emphasis Mammoth ignores).
**Not tested at all: a document actually saved by Microsoft Word, Pages or Google Docs.** That
is the largest remaining uncertainty, and the reason the conversion summary in the preview exists.

**Not verified on Safari / iPad (owner to confirm, DEVICE_TESTING.md §I).** That
`DecompressionStream('deflate-raw')` is available (if it is not, the importer says so in plain words
rather than failing silently, and a small JavaScript inflater is the follow-up); the 241-file
selection; the memory behaviour; the time per file.

**Consequences.** One new published asset (`js/docx.js`, in `SHELL`; the deploy allowlist already
copies `js/`); `CACHE_VERSION` v27; progress dialog and table/link styles added; the single-file
import path routes a `.docx` through the bulk pipeline. **Original files are never written**: the
app only reads them (checked by hash in the tests).

**D-021 below proposes the next step (several documents as chapters of one book). Not built.**

---

## D-021 · PROPOSAL (not built): import several documents as chapters of one book — 2026-12-02

**Problem.** Bulk import makes one book per file. A research collection is often the opposite
shape: forty short documents that are really the chapters of one volume, or documents to append
to a book that already exists.

**Proposed mode**, shown in the bulk import dialog next to "Import as copies / selected":

- **One book per file** (today's behaviour, stays the default).
- **All files as chapters of a new book**: name the book (default: the common start of the
  file names, or "Imported documents"); one chapter per file, **titled by the document's own title
  or first heading, else its file name**; files in natural file-name order, with up / down controls
  to reorder before saving.
- **Add as chapters to an existing book**: choose a book; the chapters are **appended after the
  existing ones**; no existing chapter is changed, reordered or removed.

**Decisions to make before building** (none is blocking this proposal):
1. *A document's own headings:* keep them as headings inside its single chapter (**recommended**:
   the file is the unit the person chose), or split the document into several chapters as the
   one-book-per-file mode does. Possibly a checkbox.
2. *Duplicates when appending to an existing book:* reuse the merge engine's exact-text check, so
   importing the same files twice adds nothing the second time (the same repeatability as D-015).
3. *Order:* natural file-name order, as bulk import does today, with manual reordering.
4. *Where the chosen mode applies:* Word, Markdown, text and HTML files alike; backups are
   not eligible (they need merge/restore decisions).

**Safety.** Reuses the preview, recovery file, typed confirmations and atomic write unchanged. The
"existing book" variant is the only one that changes a book already in the library, so it follows the
merge rules: previewed, recovery file required, only the chosen book's chapter list and `updatedAt`
change, and a failed write changes nothing. **New fields: none**, so `sanitizeBook()` is unaffected.

**Cost.** About a day: a mode and book chooser in the dialog, a chapter-per-document builder (the
converters already return chapters), reorder controls, and tests on top of the existing import and
merge fixtures. **Waiting on:** the owner's choice on questions 1 and 2, and a real-device result
for Word import (D-020) so the two are not debugged together.

---

## D-019 · The editor remembers the caret, and every tool puts it back — 2026-12-02 (repair 1 failed on iPad; repair 2 confirmed there for a collapsed caret)

**Latest (iPad Run 3, `9583a78`).** Repair 2 holds the position on a real iPad Safari 27.2:
in three recorded insertions the committed offset, insertion offset and marker offset were
identical (83, 142, 51), with the caret finishing one character after the marker. Safari
loses its live editor selection when the note's text box gets focus, which is why the
position is committed before the dialog opens. **Still unconfirmed on the device:** a
selected word (the third case was a collapsed caret), the other tools, numbering between
notes, Cancel, the hardware shortcut, and the reload/export/backup round trip. **Which part
of repair 2 mattered is not established** (repair 1 was never logged). The diagnostic mode
stays in the app, off by default, for the next time. See
[DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md).

**Status (amended).** Repair 1 (below) **failed on iPad Safari 27.2**: both test
footnotes still landed at the start. Its tests were Chromium-only, including a WebKit
emulation that shared the repair's own assumption, so they could not catch a different
failure. Reading the code again found a real flaw: every path took "freshest wins", so a
platform reset of the selection at *any* moment before the last read overwrote the
correct caret (reproduced in Chromium by changing what the app reads). **Repair 2:** the
position is committed once, at the first toolbar contact (touch, pointer or mouse, all
before any blur), with its character offset as a second witness; nothing read afterwards
replaces it; a move to the very start of the chapter that no touch or key asked for is
refused and logged; learning no longer depends on `document.activeElement`. **This is a
plausible fix for a flaw that exists, not a demonstrated fix for the iPad's cause.** The
optional local diagnostic mode (`?diag=1`, positions only, nothing leaves the device,
`js/diag.js`) exists so the cause is established on the device. See
[DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md#manual-ipad-finding--footnotes-landed-at-the-top-of-the-chapter).
**Rule going forward:** a platform behaviour that cannot be reproduced here is not
"fixed" until the device confirms it; say "unverified" in the commit and the report.

**Bug (found on iPad).** A new footnote was always inserted at the start of the
chapter. Reproduced in desktop Chromium as well. **Cause:** the note dialog's textarea
takes focus, so the editor's selection is lost; on save the app called
`editor.focus()`, which puts the caret at position 0 of a contenteditable that has no
selection, and inserted "at the selection".

**Decision.** `rememberSelection()` records the last caret or selection inside the
editor (on selection changes, **synchronously on blur**, and at the first touch,
pointer or mouse event on the toolbar). `restoreSelection()` focuses the editor
*without scrolling* and puts that range back; every tool that acts on the editor
(formatting buttons, the paragraph dropdown, scene break, photo insert and paste,
closing find, the note dialog's Cancel) calls it first. Footnotes are inserted
through a Range copied **before** the dialog opens, so nothing depends on where
focus wanders. With no caret (a chapter just opened) tools act at the **end** of the
text, never the top; a caret from another chapter is never reused, and opening a
chapter clears the phantom caret the DOM swap leaves behind.

**Also fixed, found while testing.**
- A race: `selectionchange` is asynchronous, so the remembered caret could be one move
  behind when focus left the editor quickly.
- **Paragraph style on a paragraph holding a footnote** (pre-existing; identical on the
  old code): the browser's `formatBlock` split the paragraph into `<p><h2>…</h2><sup>…`
  and left the marker outside. Such paragraphs are now converted by swapping the
  element and moving every child across. Everything else still uses the browser.
- A scene break was written as `<hr id="null">` (a `null` passed as the command
  argument). Existing chapters keep the stray attribute; it is harmless.
- Ctrl/Cmd+Option+D would not have worked on a Mac, where Option+D types "∂" so `e.key`
  is not `d`; it now also checks `e.code`. Verified with a simulated key event, not on a Mac.

**Undo.** A note is inserted through a Range, which the browser's undo does not track:
Ctrl+Z after adding a note does not remove it (tested). Unchanged from before.

**Hyperlinks.** There is no hyperlink tool in the editor, so there was nothing to repair.

**Footnotes and portability.** Footnotes survive saving, reloading, HTML/Markdown/text
export (markers and the note list, in order) and a **JSON backup** import. **Markdown,
HTML and text *import* have never rebuilt footnotes** (tested: an exported Markdown
file imports with 0 footnote markers). Only a JSON backup carries them. Not changed.

**Not verified.** Safari/iPad. Chromium is exercised natively, with WebKit's
focus-resets-the-caret behaviour emulated, and with emulated touch.

---

## D-018 · Remote images in imported content are not fetched — 2026-12-01

**Decision.** The page's Content-Security-Policy allows images only from
`data:` (embedded) and `blob:` (in-page): `img-src data: blob:`. A chapter that
points at a picture on someone else's server shows a broken picture instead of
contacting that server.

**Why.** Loading a remote image tells its owner your IP address, roughly when,
and that you opened that chapter. For content that arrived in a file from
somewhere else, that is a privacy leak with no benefit: the app's own pictures
(photos you insert, covers) are all embedded. It is a separate concern from
D-016 (script), found while testing it.

**What it preserves.** Embedded pictures render. The original address stays in
the stored text, so nothing is lost and a block can be lifted later; editing and
saving does not strip it (tested). Nothing can be rewritten silently, because
nothing is rewritten.

**Details found by testing.** `'self'` is deliberately absent: on a `file://` page
a protocol-relative address (`//host/x.png`) resolves to `file://host/x.png`, a
network share on Windows, and the app loads no images from its own origin anyway.
A blocked `srcset` candidate also suppresses its `src`. Chromium reports a blocked
request to DevTools as attempted-then-failed; what is asserted is that none
*reached* the network.

**Addendum, 2026-12-02: the premise was wrong over http(s).** "The app loads no images from
its own origin" is true on `file://` only: `<link rel="icon">` is a same-origin image, and
`img-src data: blob:` refused it on any served origin (a console error on every load, and a
lost tab icon the live site has today). Fixed without touching the policy: the tab icon is a
48 px embedded `data:` PNG. **Still open:** `<link rel="apple-touch-icon">` is refused the same
way in Chromium. iOS's handling of the Home Screen icon under a page policy is unverified, and
a `data:` icon there is also unverified, so it is left as a file reference until the iPad shows
what happens (DEVICE_TESTING.md §H step 2). If it fails, the choice is a data: icon or
`'self'` in `img-src`; `'self'` reopens the `file://` network-share concern above.

**Not covered.** An HTML *export* has no policy of its own, so opening one
fetches any remote pictures in it. Remote pictures in older chapters will show as
broken until a deliberate "load remote images" choice is built (not built).

---

## D-017 · Storage S0 and S1 approved; S2 and S4 gated — 2026-12-01

**Decisions (the owner's).** (1) S0 and S1 approved. (2) The separate
`rebelArchives2` database is approved over a version bump. (3) S4 image
deduplication is retained as a future milestone that needs separate approval.
(4) S2, migrating existing libraries, must wait for explicit approval *and* a
successful real-device test.

**What S0 and S1 are.** S0: `js/store.js` (record layout, pure) and a storage
seam in the app with identical writes. S1: `js/storage-v2.js`, a second backend
in its own database, **off by default**, for a library that *starts* there.

**Rules built in so the two storages cannot silently diverge.**
- Off unless asked for, with `?storage=v2`.
- Refused in any browser that already holds a library (or cannot say), and the
  request is forgotten. Nothing is ever copied or moved.
- Once a library lives in the new storage the app keeps using it, whatever the
  setting: falling back would show an empty library and let a second one begin.
- If a library appears in the original storage later (a stale build in another
  tab), the app says so and offers it as a portable backup for Compare/Import. It
  never merges or writes either.
- The original database is never created, opened for writing, altered or deleted
  by the new backend, and with the new storage on it is only *read*, and only if
  it already exists (tested: it is not even created).

**Safety properties, each tested.** A save is one transaction and reports success
only on `oncomplete`. Two tabs, or a stale copy, cannot overwrite each other:
every save checks a write generation inside its own transaction. A newer storage
format is refused, not misread. Killing a tab mid-save leaves the library exactly
as before or fully saved, never half (15–120 ms into a 150 MB save: as before;
1.5 s: complete).

**What cannot be undone — read this.** There is no way back from the new storage
to the original one in the app. For a library below the original storage's
single-record limit it would be possible to build one; **for a library above it
(~127 MiB in the Chromium build where it was measured; not a limit on the owner's
two devices at 170 MB) reverting is impossible by definition**, because the
original storage cannot hold it. The portable `version: 1` JSON backup remains
the escape hatch at any size, which is why its format is unchanged and tested
byte for byte. An older build opened in the same browser sees *no books* (it knows
nothing of the new database) and never touches it. So the new storage is for
test profiles and fresh libraries until S2 is separately approved.

---

## D-016 · Imported chapter HTML is data, never live markup — 2026-12-01

**Decision.** Two independent layers, so that no single mistake lets a crafted
backup run script or read the library:

1. **`cleanHTML()` before any live element.** Every place that put stored or
   imported chapter HTML into a live element now passes it through
   `cleanHTML()` first: the editor, find and replace (which previously parsed
   hostile markup across the *whole book*), HTML/Markdown/text export and
   print, HTML-file import, and clipboard paste. It parses in an inert
   `DOMParser` document and removes only what can execute: scripting and
   embedding elements, the raw-text and foreign-content elements that
   mutation-XSS tricks depend on, `on*` handlers, `srcdoc`, and `javascript:` /
   `vbscript:` / non-image `data:` URLs (judged after browsers' own
   whitespace and control-character stripping). It re-parses its own output
   until stable, and degrades to plain text rather than return anything
   unverified.
2. **A Content-Security-Policy** in `index.html`: scripts from the app's own
   files only (no inline script, no inline handlers, no `eval`), no plugins,
   frames, `<base>` or form posts, and the page may only connect to its own
   origin. This holds even if layer 1 were bypassed.

**It does not rewrite legitimate content.** When nothing needs removing,
`cleanHTML()` returns the very same string, so older chapters with `div`, `span`,
links and styles are untouched; the editor's strict paste allowlist was
deliberately *not* reused for stored chapters. Footnotes, annotations and
embedded images are covered by tests that assert byte-identical storage.

**Evidence.** `security.browser.js` pushes 29 hostile vectors through every
render path. With layer 1 removed, markup reaches the editor in all 29 chapters
and script runs in none (layer 2 held alone). With both removed, the page is
hijacked. Both were demonstrated, not assumed.

**Known limits, stated plainly.**
- Remote images are blocked by the policy as a separate privacy measure (D-018).
- `style` attributes are kept, so a hostile chapter could restyle its own text.
- Hostile chapters are *stored* as imported; they are cleaned when rendered. A
  chapter is only rewritten if it is edited, or replaced across the book.
- Chromium logs a console error for each inline handler its parser meets under
  this policy, even in an inert document. That is the policy reporting, and a
  hostile chapter announces itself that way.
- Service worker under the policy: checked 2026-12-02 over `http://127.0.0.1` in
  Chromium (`tests/browser/service-worker.browser.js`): registers, caches all shell
  files, loads and saves offline. **Not** checked in Safari, on a real HTTPS origin or
  in the installed Home Screen app. That check found D-018's premise wrong; see its
  addendum.

**Convention.** Never add inline `<script>`, inline `onclick=` or similar to
`index.html` or generated markup: the policy will refuse it. Test tooling must
not inject scripts with `addScriptTag`; use `page.evaluate`.

---

## D-015 · What a merge merges by default, and how it stays repeatable — 2026-12-01

**Decision.** Implemented in `js/merge.js` (pure, runs in Node).

- **Destination.** A merge always writes into the library you are in; the file
  is never modified. To make the other library the destination, run the merge on
  that device. No library is the master.
- **Automatic only on strong evidence:** the same book id, shared chapter ids,
  or identical chapter text under the same title. A title alone, text alone, or
  an id shared by otherwise unrelated books each need an explicit choice before
  Apply enables (extends D-007; found when a book that merely reused one chapter
  would have been merged into an unrelated one).
- **Chapters.** Same-text chapters are skipped wherever they sit. A file-only
  chapter is added (untick to leave it out). A differing chapter defaults to
  **keep both**: the file's version is inserted after its counterpart as a new
  chapter titled "… (version from <file name>)". "Use the file's version"
  overwrites the destination chapter, keeps its id, and is warned about as
  recoverable only from the recovery file.
- **Order.** The destination's order is never rearranged. An inserted chapter
  goes after the destination chapter that precedes it in the file; ones before
  the first shared chapter go ahead of it; books with nothing shared append in
  file order. The result is previewed per book.
- **Repeatable.** Books added from a file keep the file's ids, and a file chapter
  whose text already exists in the target book is never added again. So merging
  the same file with the same choices changes nothing and leaves unchanged books
  as the same objects. Checked on 3,000 random library pairs.
- **Nothing silently lost.** Every chapter text from both sides survives a
  default merge, ids stay unique, and colliding ids are renumbered and listed.

**Limits.** Book-level fields (title, author, cover, goals) stay as on the
destination; only the chapter list and `updatedAt` change. An empty chapter is
never treated as a duplicate of another empty one.

---

## D-014 · PRIORITY ARCHITECTURAL ISSUE: a library cannot be saved above ~127 MiB in some Chromium builds — 2026-12-01

**Re-weighed 2026-12-02 (owner, after device check v2).** The new storage remains a
priority, but on a different ground: **everyday writing performance**, not the
ceiling. On the owner's laptop one edit costs 11 ms in the new storage against 904 ms
in the original at 91 MB (23 ms against 1358 ms at 156 MB), because the original
rewrites the whole library on every save; the original storage also saved 156.4 MB
there. The cost is a slower start: reconstructing the library takes about 6× longer
(carried to S3). Laptop only; no iPad v2 numbers yet. See
[DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md).

**Amended 2026-12-02: this is not a limit of every browser.** It was measured in
one build only (Playwright's Chromium 158.0.8127.36 on Linux, in every launch mode
tried). On the owner's Windows laptop (Chromium 158) and iPad (Safari 27.2) the
device probe saved single records of 170 MB. The payloads are equivalent (the limit
is on serialised size whatever the shape; five shapes were tried) and the cause of
the difference is **unknown**. Details, and what is being asked of the owner:
[DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md). The text below describes the
build where it was measured.

**Evidence (simulated: headless Chromium on Linux).** IndexedDB refuses a value
larger than 133,169,152 bytes. A synthetic 121 MB library saved; 144 MB aborted
with "The serialized keys and/or value are too large". The library is one
record, so the whole library has that ceiling. In that build the owner's 91 MB library is
about 30% below the limit and **91 MB + 65 MB (156 MB) cannot be stored at all.** Ordinary
autosave hits the same wall as a library grows past it. Safari's behaviour is
untested.

**What the app does now.** It warns before the recovery step when a result
would exceed the limit, fails safely if the write is refused (nothing changes,
and the message says why), and a test (`scale.browser.js`, scenario B) records
the outcome.

**Status: priority architectural issue, proposal written, not approved.** A
phased migration is proposed in
[STORAGE_MIGRATION_PROPOSAL.md](STORAGE_MIGRATION_PROPOSAL.md); nothing is
implemented. **Decision needed, deliberately not taken.** This is the evidence D-003 asked
for, in a different form than an iPad test. Options: (a) per-book storage
records (a migration of irreplaceable data: needs approval and a recovery
backup); (b) exact image deduplication, which may bring real libraries well
under the ceiling without changing the layout; (c) accept the ceiling and
merge in smaller pieces. Until chosen, a library near the ceiling should be
treated as at risk.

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
