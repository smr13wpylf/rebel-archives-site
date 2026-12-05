# Writing Studio: Library Manager release notes

**Status: draft, not released.** This is the work on branch `claude/library-manager`
(draft PR #6). Nothing here is on the live site, and `main` is unchanged. Merging the PR
is what would publish it, and that is the owner's call.

Writing Studio stays what it was: a free, local-first writing app. Your library lives only
in your browser, with no account, no server and no sync. Everything below works offline and
nothing is sent anywhere.

## Highlights

- **Backups of any size.** "Backup all" no longer builds the whole library as one piece of text, which a
  large library (about 600 MB, 165 books) outgrew. A library is saved as one file, or, past a chosen size
  (64–384 MB, default 128), as a **set of files** (`…-part-1-of-5.json`, …), each an ordinary backup of some of
  the books. Every file is read back and compared with your library before it is handed to your browser, has a
  checksum for each book inside it, and a progress dialog says what is happening and when it is done. **Check a
  backup…** verifies files without opening them; **Import** and **Compare** take a whole set at once (naming a
  missing, repeated or foreign part), and a file whose checksums do not match cannot be used to replace your
  library. Older backups open as before; the new files open in older versions as smaller libraries. Recovery
  files are made the same way. A very large import or restore into an empty library is saved in several
  transactions instead of one.
- **Bring libraries together safely.** Compare two libraries, import them as copies, **merge**
  chapter by chapter without ever losing a version, or **restore** a whole backup, each behind
  a preview and a recovery file you confirm you have saved.
- **Bulk import.** Pick many Markdown, text, HTML or **Word (.docx)** files at once; each becomes its own book.
  Word files keep their headings (as chapters), formatting, lists, tables, links, pictures and footnotes,
  convert on the device with a progress dialog, and are never modified.
- **A complete file list for big imports.** Every file you choose is listed with its original name, an
  editable book title and one status (ready, saved, duplicate, unsupported, failed, skipped, picture…),
  searchable and downloadable as a CSV or JSON list. A long selection is converted and saved in
  **batches without choosing the files again**, and a closing summary accounts for every file. Books
  remember the file they came from, so choosing the same file twice is flagged as a duplicate instead of
  being imported twice, and nothing already in your library is ever overwritten.
- **Footnotes land where you put them.** On iPad they were always inserted at the top of the
  chapter. Fixed.
- **Imported files can no longer run code or phone home.** Chapter HTML from a backup or HTML
  file is cleaned before it is shown, and remote pictures are no longer fetched.
- **An experimental storage that makes saving a big library far faster** (off by default).

## New

### Library Manager
- **Compare** a backup file with your library, read-only: matching books and chapters, exact
  duplicates, books that differ, and what is unique to each side. Saved comparison reports
  leave your manuscript text out.
- **Import with a preview.** Choose *Import as copies* or *Import selected books* (nothing
  ticked by default). Before anything is written you download a **recovery file**, check it
  is saved, and tick a box. Saving is all-or-nothing: if it fails, nothing changes and the app
  says so.
- **Merge** a file into your library, chapter by chapter. Books matched only by title or by one
  shared chapter need your explicit choice. Where a chapter differs, **both versions are kept
  by default** (or choose either one). You can tick individual chapters, read the two versions
  **side by side**, and see the **merged chapter order** before you apply. Merging the same
  file again changes nothing.
- **Restore** a whole library from a backup. It is validated first, needs a recovery file and
  a typed confirmation, and keeps your ids and your device settings.
- **Bulk import** of Markdown, text and HTML files: one book per file, in natural file-name
  order (chapter2 before chapter10), chapters split on headings, with unusable files listed and
  the reason given.

### Editor
- **Footnotes are inserted at the cursor** (iPad Safari confirmed for a tapped cursor; see
  *Not yet confirmed*). The editor now remembers the caret before the note dialog opens and puts
  it back, and the other toolbar tools use the same mechanism.
- A **paragraph style** on a paragraph that holds a footnote no longer splits the paragraph.
- **Scene breaks** no longer carry a stray `id="null"`.
- **Cmd/Ctrl+Option+D** now opens the note dialog on a Mac (checked with a simulated key press, not on a Mac).

### Privacy and security
- **Imported chapter HTML is treated as data.** It is cleaned before it reaches the editor,
  search, export, print or import, and a page security policy blocks scripts as a second,
  independent layer. 29 hostile test cases: with the cleaner switched off the policy alone still
  stopped every script, and with both off the page was hijacked.
  Your own chapters, images and footnotes come through unchanged.
- **Remote pictures in imported content are not fetched**, so opening a chapter never tells a
  stranger's server that you did. Pictures embedded in your chapters are unaffected, and the
  original address stays in the text.
- **The deploy publishes only the app's files**, not the whole repository.

### Experimental (off by default)
- **Separate-record storage** (`?storage=v2`): one record per book and chapter instead of one
  for the whole library. On the owner's laptop one edit takes **11 ms instead of 904 ms** in a
  91 MB library (23 ms instead of 1358 ms at 156 MB), and 156 MB saves in one go on the laptop
  and iPad. It is for a library that *starts* there, never touches the original database, and
  refuses to start beside an existing library. **Nothing is migrated.**
- **Local caret diagnostics** (`?diag=1`) for troubleshooting: positions only, no manuscript
  text, nothing is sent.
- **Device test kit** in `tests/device/`: an isolated test server, a self-running check page
  that works on an iPad, and a synthetic-file generator.

## Upgrade notes

- **Your library is not touched.** No migration runs, no data is moved or deleted, the backup
  format (`version: 1`) is unchanged and tested byte for byte, and old backups still import.
- The service worker cache is renewed (v25), so the update arrives on the next visit.
- **Take a Backup all before trying merge or restore** on a real library, as the app also asks.

## Known limitations

- **Footnotes are not rebuilt when you import a Markdown, HTML or text file**; only a JSON
  backup carries them. Exports write them correctly. This has always been the case.
- Adding a footnote **cannot be undone with Undo**.
- An **HTML export** is a plain file with no security policy, so opening one fetches any remote
  pictures it names.
- **Original storage and very large libraries.** The original storage keeps the whole library as
  one record. One Chromium build used in development refuses a single record above ~127 MiB; the
  owner's Windows laptop and iPad did not. The cause of the difference is unknown. The
  experimental storage has no such limit but is **one-way** and off by default.
- Remote images in **older chapters** will show as broken (see above); there is no "load them"
  switch yet.

## Not yet confirmed on real devices

Everything is tested in Chromium (Linux). Real-hardware results so far are the owner's iPad and
Windows laptop device checks of the new storage, and the iPad footnote runs. Still to confirm:

- On the **iPad**: footnote after a **selected word**, between existing notes, Cancel, the
  hardware shortcut, the other toolbar tools, a heading on a paragraph holding a note, and the
  reload / backup / import round trip; **bulk import** (multi-select in the Files app);
  merge and restore of a large library.
- **HTTPS and the service worker** under the new security policy, on the deployed preview.
- The new storage's numbers on the iPad against the original storage.

The step-by-step checklist is [DEVICE_TESTING.md](DEVICE_TESTING.md); results so far are in
[DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md).

- **Automatic bulk import.** Choose files once, answer one question (naming, duplicates), save one
  recovery file, and the app reads and saves every batch itself within the same memory limits, each batch
  an all-or-nothing write. Pause, resume or cancel at any time; it stops by itself only for a real problem.
  A progress journal (separate from your library, no manuscript text) survives interruptions, a resume
  cannot import a file twice, and **Roll back** removes only the books an import added that are still
  exactly as imported. Reviewing each batch by hand is still an option.

## Deliberately not included

- **Migrating an existing library** to the new storage (S2): needs the owner's explicit approval
  and a good iPad result. Not started.
- **Image de-duplication** (S4): separate approval.
- **Lazy loading of chapters** (S3): planned; the new storage currently starts about 6x slower
  than the original on the laptop.

## How it was checked

21 automated suites, all passing in Chromium: the comparison, merge and
record-layout engines, and browser suites for import, bulk import, merge, restore, security,
the editor caret, privacy, both storages and the device tools. Larger suites run a synthetic
**156 MB** library (a 91 MB library plus a 65 MB file) through the real app; they last passed
before the final editor and bulk-import changes. Regression tests were checked to **fail on the
code they guard** before being trusted. All test data is synthetic.

For the full story: [STATUS.md](STATUS.md), [HANDOFF.md](HANDOFF.md) and
[DECISIONS.md](DECISIONS.md) (D-010 to D-023).
