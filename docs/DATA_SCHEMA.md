# Data schema

This describes what Rebel Archives Writing Studio actually stores today, as of
the `version: 1` format. It is the reference for any import, merge or migration
work. Where behaviour is surprising, that is noted rather than tidied away.

## Where data lives

| Thing | Location |
| --- | --- |
| The library (primary) | IndexedDB database `rebelArchives`, version `1`, object store `state`, under the single key `db` |
| The library (legacy) | `localStorage` key `rebelArchives.studio.v1` |
| Backups | A JSON file the user downloads with **Backup all** |

The entire library is one IndexedDB record. There is no per-book or per-chapter
record. Every save rewrites the whole library — see
[Performance characteristics](#performance-characteristics).

`localStorage` was the original store. On first load the app reads IndexedDB;
if that is empty it reads the `localStorage` key, copies it into IndexedDB, and
**leaves the old copy in place** as a safety net. If IndexedDB is unavailable
(private windows, locked-down browsers) the app falls back to `localStorage` for
the whole session.

Storage is per browser *and* per origin. The GitHub Pages copy, a `file://`
copy and a different browser each hold an entirely separate library. There is no
sync. Moving work between devices is done with backup files, which is precisely
why import behaviour matters so much.

## The library object

```jsonc
{
  "version": 1,
  "settings": { "theme": null },   // null | "light" | "dark"
  "books": [ /* Book */ ]
}
```

`settings.theme` is the only setting. `null` means "follow the system".

Note: **import ignores `settings` entirely.** Importing a backup never changes
the current theme.

## Book

```jsonc
{
  "id": "m8f2k1x9ab",           // uid(): base36 timestamp + 6 random chars
  "title": "Research Volume 3",
  "author": "",
  "spine": "#b3502d",           // legacy: a colour no longer drawn anywhere
  "cover": "data:image/jpeg;base64,...",  // optional, omitted when unset
  "createdAt": 1764547200000,   // epoch ms
  "updatedAt": 1764633600000,   // epoch ms; drives library ordering
  "goalWords": 500,
  "notePlacement": "foot",      // "foot" | "end"
  "dailyProgress": { "2026-11-28": 1147 },  // local date key -> words added
  "sources": [ /* Source */ ],  // optional, omitted when empty: where the book was imported from (D-022)
  "lastTotalWords": 63069,      // recomputed on load; used for goal deltas
  "chapters": [ /* Chapter */ ]
}
```

- `spine` predates cover images. It is still written and preserved but nothing
  renders it. Treat it as vestigial; do not use it to identify a book.
- `cover` is a downsized JPEG data URI (max 600×900, quality 0.82). It can be
  tens of kilobytes and is a significant share of a large library's size.
- `updatedAt` is set on every save and on metadata changes. The library is
  ordered by it, newest first.
- `dailyProgress` keys are local calendar dates (`YYYY-MM-DD`), not UTC.
- `sources` is written only by import from a file. Absent on a book that never was, so such a book
  is unchanged. It is rebuilt field by field by `RebelBatch.cleanSources` inside `sanitizeBook()`
  (a hostile or damaged record loses its bad fields, never the book), carried in backups, and used
  to recognise a file or text that was imported before. It never contains manuscript text.

```jsonc
// Source
{
  "name": "My Research Notes.docx",  // the file's name when it was imported (max 500)
  "size": 48213,                      // bytes
  "modified": 1764547200000,          // the file's last-modified time, epoch ms (0 if unknown)
  "sha256": "9f2c…",                  // 64 hex: fingerprint of the file's bytes ("" if none)
  "contentSha256": "41ab…",           // 64 hex: fingerprint of the converted chapter text
  "converter": "docx-1",              // "docx-1" | "text-1": which converter made the book
  "importedAt": 1764633600000,        // epoch ms
  "session": "m8f2k1x9ab"             // groups the books made in one import session (max 64)
}
```

At most 100 per book. A book may share fingerprints with another: importing a duplicate on purpose
makes a second book, never a replacement.

## Chapter

```jsonc
{
  "id": "m8f2k1xab2",
  "title": "The Drowned Bell",
  "content": "<p>…</p>"   // HTML, see below
}
```

Chapter order is the array order. There is no explicit index field, so **array
order is meaningful data** and must be preserved by any merge.

### Chapter content HTML

Content is the editor's own HTML, limited to this vocabulary:

- Blocks: `<p>`, `<h1>`, `<h2>`, `<blockquote>`, `<ul>`/`<ol>`/`<li>`, `<hr>`
  (rendered as a scene break)
- Inline: `<b>`, `<i>`, `<u>`, `<s>`
- Images: `<img src="data:image/jpeg;base64,…" alt="">` — downsized to max
  1400×1400, quality 0.85, stored inline in the chapter HTML
- Notes: `<sup class="note-ref" contenteditable="false" data-note="…">1</sup>`

Two consequences that matter for any tooling:

1. **A note's text lives in the `data-note` attribute**, not in the document
   text. Anything that processes content as text will not see it.
2. **Images live inside the chapter HTML as base64.** Never treat chapter
   content as a plain string to search and replace — a naive replace can corrupt
   a tag or the middle of an image. Walk text nodes instead. (Find and replace
   already does this.)

The visible number inside a note marker is display only and is recomputed from
document order on load and before every save.

## Backup files

**Backup all** downloads `rebel-archives-backup-YYYY-MM-DD.json` containing
the whole library object above, laid out exactly as `JSON.stringify(db, null, 2)`
would write it, including every embedded image, **followed by one extra
top-level member, `integrity`** (D-024). The library is never built as one string:
a backup is written piece by piece, and a library larger than `part size` (default
128 MiB, choices 64/128/256/384) is written as a **set of files**,
`rebel-archives-backup-YYYY-MM-DD-part-i-of-n.json`, each of them an ordinary
backup of some of the books (a book is never split, books keep their order).

```
{ "version": 1, "settings": {…}, "books": [ … ],
  "integrity": { "format": "writing-studio-backup", "formatVersion": 1, "algorithm": "sha256",
                 "books": 12, "chapters": 80, "totalBooks": 40, "totalChapters": 240,
                 "set": { "id": "…", "part": 2, "parts": 5, "books": 40, "chapters": 240 } | null,
                 "items": [ { "id": "<book id>", "bytes": 1234, "sha256": "<hex of that book's exact bytes>" }, … ] } }
```

`integrity` is a property of the file, not library data: nothing reads it back into the
library, `sanitizeBook()` never sees it, and an older version of the app that does not know
it ignores it, so every part opens in older versions as a smaller library. A backup without
it (made before D-024) is read as "structure checked, no checksums". The checksum of a book
is the SHA-256 of the exact bytes of that book's element in the file, so one changed
character is caught even when the JSON still parses. Parts belong to one set only if they
share `set.id`; the set is complete only when every `part` of `parts` is present once.
Files are read as bytes and scanned, never decoded as one string, so a file of any size opens.

A backup file is a complete library, not a delta. It contains private
manuscripts and must never be committed to this repository or published.

## Import behaviour today

`Import` accepts several shapes and is deliberately forgiving:

| Input | Treated as |
| --- | --- |
| `{ version, settings, books: [...] }` | A full backup |
| `[ {...}, {...} ]` | A bare array of books |
| `{ title, chapters: [...] }` | A single book |
| Markdown / plain text | A new book, split into chapters on `#`/`##` headings |
| HTML | Converted to Markdown, then as above |

Failure modes are distinguished: a damaged `.json` reports the parse error,
valid JSON with no books says so, and an empty file says so.

### The two behaviours Phase 2 must change

`sanitizeBook()` currently does two things that make safe consolidation
impossible:

1. **Every import mints fresh IDs.** Both the book `id` and every chapter `id`
   are replaced with new `uid()` values. Imported books are always *appended* to
   `db.books`. This is safe — an import can never overwrite existing work — but
   it means re-importing the same backup twice produces two unrelated copies,
   and the laptop and iPad libraries can never be recognised as holding the same
   book.

2. **It is a whitelist, so unknown fields are silently dropped.** The book is
   rebuilt field by field from the list above. Any field not named there — every
   field Phase 3 adds — disappears on import unless `sanitizeBook()` is updated
   at the same time. Round-tripping a library through export and import is
   therefore *lossy for anything new*.

As of Phase 2.2a, imports reach `sanitizeBook()` only through the import
dialog and are written by `commitNewBooks()`; the sanitising itself is unchanged.

Both behaviours are intentional for the "import as copies" case and must be
preserved as an explicit option, not removed.

## Performance characteristics

Measured on a synthetic library built to the owner's stated laptop scale.
**These are simulated desktop measurements, not device tests** — see
[STATUS.md](STATUS.md) for what has and has not been tested on real hardware.

Library: 65 books, 1,625 chapters, ~100 KB images throughout, **91.4 MB** total.

| Operation | Cost |
| --- | --- |
| One save (the app rewrites the entire library) | **439 ms** |
| Parse a backup of this size (import) | 135 ms |
| Build a backup file (`Backup all`) | 247 ms |
| Cold start to a drawn library | 1,262 ms |
| Open a book | 127 ms |
| Typing 37 characters | 70 ms |
| Last keystroke to "Saved" | 1,022 ms |
| JS heap in use | **391 MB** |

The two figures in bold are the ones that constrain future work:

- Every autosave serialises and writes all 91 MB. It is survivable on a desktop
  and is the most likely source of trouble on an iPad, where storage is slower
  and Safari is far less forgiving about memory.
- The whole library is resident in memory, and a write transiently needs a
  second copy of it.

A per-book record layout would fix both, but it is a migration of the primary
store and is explicitly deferred until a real device test shows it is needed.


## Merge and restore (Phase 2.2b)

- **Restore** keeps book and chapter ids exactly as in the file (ids that
  collide inside the file are renumbered and reported), and keeps this device's
  `settings`. It goes through `sanitizeBook(raw, index, true)`, so the
  whitelist applies: any field not named there is still dropped. A book with no
  `spine` gets a colour from its position in the file, so restoring the same
  file twice gives identical bytes.
- **Merge** changes a book it merges into in exactly two fields, `chapters` and
  `updatedAt` (plus `lastTotalWords`, recomputed). Books it adds keep the file's
  ids unless they collide with a book here. Every chapter it inserts either
  keeps its file id or gets a fresh one if that id is already used in the book.
- **Size ceiling.** The library is one IndexedDB value. One Chromium 158 build
  refuses more than 133,169,152 bytes of it; other browsers saved 170 MB. See
  [D-014](DECISIONS.md).

## The import journal is not library data (D-023)

Automatic import keeps a progress record in a **separate** IndexedDB database,
`rebelArchivesImports` (store `sessions`, key `id`), written by `js/journal.js`. It adds **no field to
the library, to a book or to a backup**, is never part of "Backup all", and a restore never reads it.
A record holds file names, sizes, statuses, the ids and titles of books the session added, one
SHA-256 fingerprint per book (title, author, cover, note placement and chapter titles and text) and the
batch intent / commit marks. It holds **no chapter text**. Losing it loses the ability to resume or roll
back an import, never any book. The only library-side trace of an import is the existing `sources` field
on each book (D-022).
