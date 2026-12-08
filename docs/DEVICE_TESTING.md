# Device testing (laptop and iPad)

Synthetic data only, on an **isolated address**: browser storage belongs to an
origin (scheme + host + port), so a test server at `http://<laptop-ip>:8080`
cannot see or touch your real library or the live site. Do not paste, import or
restore anything of yours into it.

Nothing here migrates or changes an existing library. The new storage is off
unless you ask for it with `?storage=v2`, and refuses to start in a browser that
already holds a library.

## Set up (once, on the laptop)

```bash
node tests/device/make-sample.js        # writes ~91 MB and ~65 MB synthetic files (git-ignored)
node tests/device/serve.js              # prints the addresses to open
```

It serves only the app, the check page and those samples. Over plain HTTP the
service worker is off and the page is not a "secure context": expected, and
IndexedDB (the thing under test) works. Keep the iPad and laptop on the same
Wi-Fi. Use **Safari**, and a **Private** tab is *not* suitable (storage is
throwaway there).

## A. The automatic check (5 minutes, laptop first, then iPad)

Open `http://<ip>:8080/tests/device/device-check.html` (tool version 2). Keep the screen awake. Results so far: [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md).

1. Run at **25 MB**, then **50**, **91**, **156**. Stop going up if a run crashes or Safari reloads the page; that *is* the result.
2. For each size, copy the results box and note the size where anything went wrong.
3. Tap **Delete this page’s test data** when done.

What to look for, and why it matters:

| Row | Expect | If not |
| --- | --- | --- |
| `One single record of … MB` | saved, "read back in full" | A refusal is a *result*, not a failure. Use **Find the single-record limit** (last) to bracket it. Run 1 saw 170 MB accepted on both devices, unlike one Linux build. |
| `Original storage shape` | a time per size | The cost of the original storage on this device, to compare with `One edit` above. |
| First save / Reload | seconds, not minutes | note the time |
| One edit | 1–3 records, a few ms | the app would feel slow |
| A save aborted part-way | pass: nothing visible | **stop and report**: atomicity is the whole point |
| Two tabs saving | `ConflictError` | **stop and report** |

## B. The app itself with the new storage (15 minutes)

Open `http://<ip>:8080/index.html?storage=v2`. A "new storage · experimental" badge should appear.

- [ ] Create a book, type a few paragraphs, add a footnote and a photo.
- [ ] Close the tab completely, reopen the same address (no `?storage`): everything is there, badge still shown.
- [ ] Type, then immediately swipe Safari away. Reopen: the last words may be missing, but nothing is corrupted and the book opens.
- [ ] **Backup all.** Open the file in Files and check it is a normal `.json`.
- [ ] Open a second Safari tab on the same address, type in one, then type in the other: the second must say **Not saved** and explain. Reload it: both tabs agree.

## C. The big case (iPad: the one that matters)

On a **fresh** address (a different port, e.g. `node tests/device/serve.js 8081`) so nothing is carried over:

- [ ] Open `…/tests/device/out/synthetic-91mb.json` (use the real file name that was printed) and save it to Files.
- [ ] Open `…/index.html?storage=v2`, **Import**, choose it, pick **Restore entire library**. (An empty library needs no recovery file.)
- [ ] Note how long it takes and whether the app stays responsive.
- [ ] Do the same with the 65 MB file, choosing **Merge into this library**. Answer the "title only" questions, download the recovery file, tick the box, **Apply merge**.
- [ ] Expected: it **saves** (the original storage refuses this size in Chromium). If Safari refuses or reloads, note exactly when.
- [ ] Reload: the library is there. Merge the same file again: "Nothing to merge".
- [ ] Type in a chapter: it saves quickly.
- [ ] Settings → Safari → Advanced → Website Data (or the Home Screen app's storage): note the space this origin uses.

## F. Bulk import on the iPad

1. Make four small files on the iPad (Notes, or any editor) or copy some Markdown/text files
   into the Files app: `chapter1.txt`, `chapter2.md`, `chapter10.md`, and one `.html`.
2. In the app tap **Import**. In the Files picker **select all four** (tap *Select*, then
   each file). **Expected:** the dialog says "4 books found in 4 files".
3. Add a `.json` backup to the selection. **Expected:** it appears under "not imported" with
   its reason; the four books are still offered.
4. Tap **Download recovery file**, tick the box, **Import 4 books**. **Expected:** four new
   books, in the order chapter1, chapter2, chapter10, then the HTML one; each split into
   chapters on its headings; nothing existing changed.
5. Try **Import selected books** and tick only one.

Report anything that differs, and whether the Files picker let you select several at once.

## E0. Find the footnote cause with diagnostics

Repair 1 failed on the iPad; repair 2 is unverified. This records what the iPad does so
the cause is known, not guessed. **Use a synthetic book.** The log holds positions only
and never leaves the device, but check it before sending anyway.

1. Open `…/index.html?diag=1`. A dark panel appears at the bottom.
2. Open a book with three paragraphs. Tap **Clear** on the panel.
3. **Case A, plain tap.** Tap in the middle of a word in paragraph 2. Tap `a¹`, type any
   note, tap **Save**. Note where the marker landed.
4. **Case B, keyboard up then down.** Tap in paragraph 3, dismiss the keyboard with the
   keyboard-hide key, tap `a¹`, type, **Save**.
5. **Case C, a selection.** Long-press a word in paragraph 1 to select it. Tap `a¹`,
   type, **Save**.
6. Tap **Snapshot**, then **Save file** (or **Copy**, then paste into a note to yourself).
7. Send the file plus, **for each case, where you tapped and where the marker landed**
   ("paragraph 2, after the word *middle*" and "landed at the very start").

What the log answers:

| Look for | It tells us |
| --- | --- |
| `LIVE selection` vs `last learned` at **tool begins** | whether the selection had already been reset by the first touch |
| `committed mark` at **note dialog is open** | whether the position survived the dialog opening |
| `active=` on the events | whether iPadOS reports the editor as the active element |
| the order of `touchstart / pointerdown / mousedown / focusout / selectionchange / click` | the real event order and timing |
| `REFUSED a move to the very start` | a reset that repair 2 caught |
| `Range lost its anchor` | the Range collapsed and the offset was used |
| `chosen` / `inserting_at` / `marker_at` | whether the position changed between choosing and inserting |

Turn it off with **Turn off** or `?diag=0`.

## E. Footnotes and the toolbar, on the iPad

**Status after Run 3** ([DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md)): step 1 (a footnote lands where the caret was) is **confirmed on the iPad** for a collapsed caret, three times, with the position identical at commit, insertion and marker. Everything else below is **still to do**; tick them off and send anything that differs.

| # | Check | Status |
| --- | --- | --- |
| 1 | Note lands at the tapped place (collapsed caret) | **Done on iPad** |
| 2 | Note after a **long-press-selected word** | **To do** (Run 3's third case was a collapsed caret) |
| 3 | Note **between two existing notes**: numbering and notes list in reading order | To do |
| 4 | **Cancel** keeps the caret; keep typing there | To do |
| 5 | **Hardware keyboard** shortcut (Cmd+Option+D) and what, if anything, steals it | To do |
| 6 | **Other tools** at the caret: Bold on a selection, paragraph-style dropdown, scene break, photo, closing Find | To do |
| 7 | **Heading on a paragraph that already holds a note** keeps the note, does not split | To do |
| 8 | **Reload, Backup all, Import as copy**: notes in the same places with the same numbers | To do |
| 9 | After Save, **typing continues just after the marker** | To do |


The footnote repair (D-019) is tested in Chromium only. These steps confirm it on the
real thing. Any address works, new storage on or off; use a synthetic book.

1. Type three paragraphs. Tap in the **middle of a sentence** in paragraph 2. Tap the
   `a¹` button, type a note, tap **Save**. **Expected:** the marker is exactly where you
   tapped, not at the top of the chapter, and the keyboard returns with the caret just
   after it. (This was the bug.)
2. Long-press to **select a word**, tap `a¹`, save. **Expected:** the marker is just
   after the selected word.
3. Add a note **between two existing notes**. **Expected:** it takes the right number
   and the later ones renumber; the notes list under the page is in reading order.
4. Tap `a¹` then **Cancel**. **Expected:** the caret is where it was; keep typing there.
5. With a hardware keyboard: **Cmd+Option+D** (or Ctrl+Option+D). Note any system
   shortcut that steals it.
6. Same caret test for the other tools: select words and tap **B**; put the caret in
   paragraph 3 and change the **paragraph style dropdown** (it must change paragraph 3,
   not 1); tap the **scene-break** button mid-paragraph; insert a **photo** mid-paragraph
   (Photo Library sheet opens and closes). **Expected:** each acts at the caret.
7. **A paragraph that already has a note:** change its style to a heading and back.
   **Expected:** the note stays inside it and the paragraph does not split.
8. Reload the page, **Backup all**, then **Import** that file as a copy. **Expected:**
   the notes are in the same places with the same numbers.

Anything different from "Expected" is a result: note the step, the iPad and iOS version.

## G. Library Manager on the original storage (rehearsal for the real consolidation)

B and C above test the experimental storage. **Consolidating your real libraries uses the
original storage**, the default, so rehearse that with the synthetic files first. Same set-up as C
(`make-sample.js`, then `serve.js 8082` on a port nobody has used) but **no `?storage=` flag**.
Do all of it on the iPad, then once on the laptop.

1. **Restore into an empty library.** Open `…/index.html`, **Import** the 91 MB file, pick
   **Restore entire library**. Note the time, whether the page stays responsive, and whether it
   *saves* (the iPad accepted 170 MB single records in the device check; this is the first time
   the app itself has been asked). Reload: all books are there.
2. **Cancel changes nothing.** Import the 65 MB file, get as far as the preview, **Cancel**.
   Reload: the library is exactly as after step 1 (same book count and a spot-checked chapter).
3. **Merge.** Import the 65 MB file, pick **Merge into this library**, answer the title-only
   questions, **Download recovery file**, tick the box, **Apply merge**. Expect a success message
   only after the save finishes. Reload: still there.
4. **Merge the same file again.** Expect "Nothing to merge".
5. **The recovery file is real.** Open the downloaded `rebel-archives-recovery-….json` in
   **Compare** (toolbar). Compare it with the library now: the chapters the merge added should show as present only on the current side.
6. **Undo by restore.** Restore that recovery file (typed confirmation). Expect the pre-merge library.
7. **Keep typing.** Open a chapter and type; reload; the words are there. Note how long a keystroke
   save takes to *feel* (the original storage rewrites everything on each save).
8. **Backup all** at the end and open it in Files: a normal `.json`.

Report: size of each step's pause, anything that failed, and where. **If a save is refused,
that is a result, not a mistake:** say which step and the file size.

**Before doing this with your real libraries** (the app cannot enforce these):
- Run **Backup all** on *every* device first, store each file outside the browser (Files, iCloud
  Drive, a laptop), and open each once in **Compare** on another origin to prove it reads.
- Choose the destination deliberately: merge and restore write to the library you are in. The
  other library is only read.
- Do not clear Safari website data, delete the Home Screen app or reinstall until the combined
  library has been backed up and checked.

## H. HTTPS, the service worker and offline

The container tested this over `http://127.0.0.1` (`tests/browser/service-worker.browser.js`:
registers under the page policy, installs all 11 shell files, loads and saves with the network
gone). That is Chromium, not Safari, and not a real certificate.

**Needs a real HTTPS origin.** `serve.js` over Wi-Fi is plain HTTP, so the service worker is
deliberately off there. Options that do not deploy `main`: (a) an HTTPS tunnel to the isolated
test server on the laptop, e.g. `cloudflared tunnel --url http://localhost:8080` (anyone with the
URL can reach `serve.js` while it runs; it serves only the app and synthetic files; stop it
afterwards); or (b) the real site once you have approved a deploy. Use a fresh origin so nothing
of yours is involved.

1. Open the HTTPS address in Safari. The app loads; reload once so the worker takes control.
2. **Add to Home Screen.** **Look at the icon**: it should be the app's icon, not a grey page
   thumbnail. (Open question: the page policy refuses `icons/icon-192.png`, the
   `apple-touch-icon`, in Chromium; whether iOS applies the policy to the Home Screen icon is
   untested. If the icon is missing, tell me: the fix is a one-line policy or markup change.)
3. Open the Home Screen app, create a book, type something. Close it fully (app switcher).
4. **Airplane mode on**, open the Home Screen app. Expect: it opens, the book is there, typing saves.
5. Airplane mode off, reopen: still there. (Home Screen app and Safari tab have **separate**
   storage on iOS; a book made in one will not appear in the other. That is expected.)
6. Tab icon in Safari: the app's icon (this one is embedded and should always show).

## I. Word (.docx) import on the iPad

The container tested this in Chromium only (D-020). Three things only the iPad can show: whether
Safari can unzip (`DecompressionStream`), how a real selection of your documents converts, and
memory. **Use a fresh test address (§G set-up) and do not touch your real library.** Your own
Word files are fine to use: they are only read, and nothing leaves the device.

1. **One file first.** Tap **Import**, choose a single small `.docx` from Files. **Expected:** a
   preview "1 book found…", with a line "Carried over from the Word files: N pictures, N tables…".
   If instead you see *"This browser cannot unzip files"*, that is the result: tell me, and stop.
2. **Is it right?** Check the preview, then import it (download the recovery file, tick the box) and
   open the book: chapters on its headings, bold/italic, lists, tables, pictures, links, footnotes.
   Compare with the document in Word/Pages. **List anything that differs**, especially a document
   saved by Word itself: that is the case the container could not test.
3. **A batch.** Select 10 to 20 documents, then 100+, then your 241. **Expected:** a progress dialog
   with the current file and "N converted · N could not be imported"; Cancel works; then a preview.
   Note how long it took, whether Safari reloaded the page, and whether a "not converted yet" message
   appeared (the app stops after ~96 MB of text and pictures; import the rest in a second batch).
4. **Read the lists.** "Files not imported" and "files with parts that could not be converted" are
   the honest account of what was lost. Send me the reasons (not the content) for any that surprise you.
5. **Nothing changed.** Cancel at the preview, reload: the library is as it was. Your original files
   are untouched either way.

Report: iPad model and iOS, how many files, total time, any file that failed and the message shown.

## J. The file list and batches, on the iPad

Chromium tested all of this (D-022). The iPad can show four things the container cannot: whether the
`File` handles from the picker stay readable between batches, how long hashing takes there, whether
memory holds, and whether the layout is usable. **Use the test address and not your real library.**

1. **Choose 20-30 documents** (Word and others, plus a picture and a PDF). **Expected:** progress,
   then a list with one row per file. Each row shows the original file name, a book title you can
   edit, and a status. The picture says "Image (not imported)"; the PDF says "planned".
2. **Search and filter** the list; edit one title; tap the ↺ button; try "Use file names as titles".
3. **Download list (CSV)** and open it. **Expected:** one line per file, no document text.
4. **Save batch.** Download the recovery file, tick the box, save. **Expected:** rows now say "Saved to
   library"; if some files were still waiting, the next batch starts **without opening the picker**.
   **If a later batch reports a file as unreadable ("could not be read…"), that is the result I need:
   note which file and when.**
5. **Choose the same files again.** **Expected:** every one is a duplicate; nothing is added unless you
   tick it.
6. **The 241.** Note how long, and whether Safari reloaded the page between batches.
7. **Closing summary:** "N files selected, N accounted for". Send me the CSV (names only) if the
   counts or reasons surprise you.

Report: iPad model and iOS, how many files, batches, total time, any file that failed and the message.

## K. Automatic import on the iPad

Chromium tested all of this (D-023). The iPad can show what the container cannot: whether the chosen
`File` handles stay readable over many unattended batches, what happens when Safari suspends or reloads
the tab mid-run, and whether memory holds. **Use the test address and not your real library.**

1. **Choose 40-60 documents.** **Expected:** a "How to import" question. Leave *Automatic* selected; pick
   naming and duplicate choices. Download and confirm the recovery file, then start.
2. **Let it run.** **Expected:** a progress panel, batches saved by themselves, **no further prompts or
   downloads**. If it stops saying files "could not be read", note after how many files: that is the
   result I need.
3. **Pause, then Resume.** Then Pause and **Close, continue later**; use the library; open the notice on
   the library page and **Resume** (choose the same files again).
4. **Kill it:** start another selection, and while it runs switch to another app for a minute, or close
   the tab. Reopen. **Expected:** a notice that an import did not finish and how many books were saved;
   Resume finishes the rest and nothing is added twice.
5. **Roll back** from the closing report or *Import history*. **Expected:** a preview (books removed /
   kept), a fresh recovery file, and only this import's untouched books removed. Edit one imported book
   first to see it kept.
6. **The 241.** Note the total time, whether the page reloaded, and whether the file-handle warning appeared.

Report: iPad model and iOS, how many files, batches, time, any pause and the message shown.

## L. Large backups and restores, on Brave/Windows and the iPad

Context (D-024): on Brave/Windows, "Backup all" of the imported 165-book library failed with `Invalid string length`.
It now writes a set of files. Chromium in the container made and restored a 640 MB and a 1 GB library; that says
nothing about Brave's Blob limit, its download prompts, or the iPad. **Do this on a copy of the real library
(the device that has it), not on a device whose only copy it is, until step 3 has passed.** Nothing here changes the
library: Backup all and Check only read it.

1. **Backup all.** **Expected:** a dialog with a part size (default 128 MB) and "A library this size is saved as a
   set of N files". Press *Start backup*. If the browser asks to allow several downloads, choose **Allow**.
   **Expected:** progress ("Part 2 of 5: writing… / checking it by reading it back…"; sometimes "waiting for your
   browser to take the earlier files…", which is the app pacing itself), then "Backup made: N files · 165 books · …"
   with each file listed. Note the time, the part sizes, and any message in red. If a download prompt
   or failure appears, send the exact text.
2. **Check a backup…** (button inside the dialog). Choose **all** the files at once. **Expected:** "These files are
   readable, and together they are a complete backup", "Every book matches its checksum". Then choose all but
   one: **expected** "Missing part …".
3. **Move it.** On a *different* browser profile or device (or after Import into an empty profile), choose
   **Import** and select every file of the set together. **Expected:** "These N files are one backup set … every
   one of the 165 books matches its checksum". Choose **Restore entire library** (an empty library needs no
   typed word; one with books does) and apply. **Expected:** the books, chapter counts, pictures and notes match
   the first device. Note whether it said "Saving… k of n parts". If the browser refuses a *replacement* of a library
   that already has books in one write, the message says nothing was changed and suggests *Import as copies*; send it.
4. **The recovery file.** On a library with books, start any import and press *Download recovery file*. **Expected:**
   the same set of files, a progress bar with *Cancel*, and a box to tick when you have checked all of them.
5. **The manifest lists.** After an import, open the closing report or *Import history* and press **Download list (CSV)**
   and **(JSON)**. **Expected:** a status line "Your browser was asked to download … (N KB)". If nothing arrives or a
   message appears, send the message and say which browser setting (Shields, download prompts) was on. The container
   could not reproduce the failure.

Report: browser and version, Windows or iPad model and iOS, library size, part size chosen, number of files, time
for Backup all, any prompt or message, and whether the second device's books matched.

## M. Staged Restore, in an isolated Brave profile (D-025 P2)

**Do not do this in your working profile, on port 8081, or against your working research library.** The first real staged restore happens
in a **separate Brave profile** that holds nothing of yours but a few throw-away test books. Everything below the line "Part B" uses your
private nine-part backup *in that test profile only*; do not upload it, attach it or paste any of it anywhere.

Two separate walls keep your working library out of reach: a **different Brave profile** (its own storage) and a **different address**
(`localhost:8082`, not `8081`; storage is per origin). Neither is a substitute for the other; use both.

What is being tested (headless Chromium on Linux has already run all of it; **none of it has run on Brave, on Windows, or on an iPad**):
the Staged Restore builds the backup as a separate library, reads it back from storage, shows what differs, and only after a typed
confirmation makes it the library in use. The previous library is kept; nothing is deleted.

### Set up (once)

1. **A new Brave profile.** Brave → the profile icon (top right) → *Add profile* → *Continue without an account*. Name it `Staged test`.
   Do **not** sign in, do **not** turn on Sync, and do not import anything into it. (Alternative, from a command prompt:
   `"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe" --user-data-dir=C:\ws-staged-test` — adjust the path if Brave is
   installed elsewhere.) Check the profile name in the window's title or the profile icon *before every step*.
2. **A second server, on its own port.** In a command prompt, in the repository folder, on the branch `claude/library-manager`
   (`git log -1` shows the build you are testing; note the commit id):

   ```bash
   node tests/device/serve.js 8082
   ```

   Leave your usual `8081` server alone. Open **`http://localhost:8082/?storage=v2&staged=1`** in the **`Staged test`** profile only.
   The `?staged=1` switch lasts for that page load only; it is not remembered. Over plain `http` the service worker is off: expected.
3. **Give the profile a library.** A staged restore replaces a library that already exists, so create one: press the new-book card,
   name a book `Test one`, add a chapter, type a few words. (An empty browser uses the ordinary Restore, which this does not touch.)
   Reload once and make sure the book is still there. **Expected:** a **Staged restore…** button in the toolbar.

### Part A — a small round trip (about 10 minutes)

1. Make two or three more test books with a few paragraphs each. Press **Backup all**; keep the file it downloads (this is also your
   recovery file here). Then edit a book (add a sentence) so the library differs from the backup.
2. **Staged restore… → Choose a backup to restore…** and pick that file.
   **Expected:** "N books, M chapters, about … once stored", "Checked: every one of the N books matches its checksum", a line saying
   how much room there is (advisory), and "Your current library … is not touched and stays the one in use".
3. **Download recovery file**, tick the box, press **Create the staged copy**. **Expected:** progress, then a review screen:
   "Checked from storage, not from memory: N books and M chapters were read back from the staged copy and every one matches", and
   "How it differs from the library in use". The library you were using is still the one on screen.
4. Type `ACTIVATE` and press **Activate the staged copy**. **Expected:** "The staged copy is now the library in use", then **Reload now**.
   After the reload, the books are those of the backup (the sentence you added after backing up is gone from *this* library).
5. **Staged restore… → Libraries on this device…**. **Expected:** the new library marked in use and the earlier one listed as kept.
   Choose the earlier one, type `RETURN`, **Return to this library**, reload. **Expected:** the sentence you added is back. Nothing was deleted.
6. Try the refusals, each of which should say plainly what is wrong and change nothing: choose a file that is not a backup; choose all
   but one file of a multi-file backup if you have one; start a staged restore and press **Cancel and discard the copy** part-way.
   After any of them, **Libraries on this device…** should list no unfinished copy.

If any step differs from "Expected", stop and send the exact words on screen. That is a result.

### Part B — your nine-part backup, in the test profile only

Only after Part A passed. You will need roughly **twice the backup's size** in free disk space (the new copy is written beside the
library in use; the plan screen tells you whether the browser thinks there is room).

1. In the `Staged test` profile on `localhost:8082/?storage=v2&staged=1`: **Staged restore… → Choose a backup to restore…**, then select
   **all nine files at once** (Ctrl+A in the file picker).
2. **Expected, plan screen:** about 649 books and 9,000+ chapters, "every one of the N books matches its checksum", the size once stored,
   and the room line. **Note how long reading and checking took.** If it says *Missing part …* or a checksum problem, send the exact text.
3. Download the (small) recovery file, tick the box, **Create the staged copy**. Watch the progress; **note the time** for building and for
   checking. Close other tabs first; if Brave's task manager (Shift+Esc) is handy, note the memory of this tab at its highest.
4. **Expected, review screen:** every book read back from storage and matching; a list of anything restoring changed (usually
   "changed: lastTotalWords" — the recount — and nothing else). **Do not activate yet.** Open the profile's other tabs: the library in use
   should be exactly your three test books.
5. If the review is clean, **activate** (type `ACTIVATE`) — in this test profile only — reload, open several of your books and check the
   chapter text, the pictures and the footnotes against what you know of them. Then **Return** to the earlier library (type `RETURN`) and
   confirm the test books are back.
6. When finished: delete the `Staged test` profile (Brave → profile icon → *Manage profiles* → remove). Your working profile is
   unchanged throughout.

**Send back** (words only, no files, no book titles needed): the commit id; Brave and Windows versions; the profile used; for each step what
you saw versus "Expected", with exact text for anything that differed; the size of the backup; time to read/check, to build, to verify;
the highest memory you saw; the free-disk line; and whether Brave showed any prompt (storage permission, multiple downloads).
What this does **not** test: the iPad, a power cut, or a library already as large as the backup. A report from Part B is what turns
"works on synthetic libraries in Chromium on Linux" into "works on this laptop".

## D. If something goes wrong

- The app and the check page never delete anything outside their own origin.
- To wipe a test origin completely: Safari → Settings → Advanced → Website Data → search the address → delete.
- **Going back to the original storage is not offered once a library lives in the new one**, and may be impossible for a library above its single-record limit. For test libraries this does not matter; for yours it would, which is why nothing of yours is moved without a separate approval.

## What to send back

The copied results box for each size, the device and iOS version, whether the home-screen app was used, and any step above that differed from "Expect". Please say plainly whether a number came from the iPad or the laptop.
