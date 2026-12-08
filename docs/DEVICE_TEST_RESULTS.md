# Device test results

Real-device results for the new storage (S1), with how far they can be trusted.
Procedure: [DEVICE_TESTING.md](DEVICE_TESTING.md). Decisions they bear on:
[D-014](DECISIONS.md), [D-017](DECISIONS.md).

## Run 1 — automatic storage benchmarks, 2026-12-02

**Provenance.** Reported by the owner, not run or independently verified by the
assistant. Page: `tests/device/device-check.html` as of commit `d614fb4`
(**tool version 1**). Both devices over isolated LAN HTTP, synthetic data only, one
run per size. Secure context, service worker, persistent storage and storage
estimates were unavailable, as expected over HTTP.

| Device | Browser |
| --- | --- |
| Windows laptop | Chromium 158 (exact build, vendor and flags not recorded) |
| iPad | Safari 27.2 |

**Time to save the whole library, to reload it, and to save one chapter edit**
(new storage):

| Library | Laptop save | Laptop reload | Laptop edit | iPad save | iPad reload | iPad edit |
| --- | --- | --- | --- | --- | --- | --- |
| 25 MB | 434 ms | 170 ms | 38 ms | 215 ms | 31 ms | 9 ms |
| 50 MB | 638 ms | 304 ms | 23 ms | 484 ms | 88 ms | 11 ms |
| 91 MB | 1876 ms | 624 ms | 21 ms | 713 ms | 122 ms | 7 ms |
| 156 MB | 2080 ms | 977 ms | 57 ms | 975 ms | 624 ms | 113 ms |

All eight runs passed all seven checks (56 of 56). Both devices:

- supported `indexedDB.databases()` and `structuredClone`;
- saved the 156.4 MB library (103 books, 722 records) in one transaction and
  rebuilt it;
- wrote **one record of about 0.3 MB** for a single chapter edit, not the library;
- protected against an interrupted transaction (nothing from it visible);
- refused a conflicting concurrent save with `ConflictError`;
- deleted their diagnostic data afterwards;
- saved **single-record** diagnostic payloads "up to 170 MB".

### What this establishes, and what it does not

Established (on these two devices, synthetic data): the new storage saves,
reloads and edits a 156 MB library; edits are small and fast; abort protection and
conflict detection work on a real laptop browser and on iPad Safari, which the
Linux container could not show.

Not established:

- **Manual application testing** (typing, footnotes, photos, close/reopen,
  killing the app), **large-library restore and merge through the app**,
  **HTTPS and the service worker under the page policy**, and **migration of an
  existing library** are all still outstanding.
- **Memory.** Nothing here measures memory, and S1 does not reduce it.
- **How the new storage compares with the original on the device.** Tool version 1
  timed only the new storage. The "whole library as one record" cost on each device
  was not measured. (Tool version 2 does; see below.)
- **Whether the 170 MB records were stored intact.** Tool version 1 recorded
  only that the transaction completed. It did not read the record back or time it.
- **Exact build.** "Chromium 158" does not say Chrome, Edge or another build, or
  its flags, or its full version.

Reading the numbers, without over-reading them: the iPad saved faster than the
laptop at every size, and its reload and 156 MB edit time grew steeply at the top
size (reload 122 → 624 ms, edit 7 → 113 ms between 91 and 156 MB). One run per size
on two unlike machines cannot say why, or whether it is noise.

## Run 2 — device check v2, Windows laptop, 2026-12-02

**Provenance.** Owner-reported; tool version 2 (reads records back, times the original
storage's whole-library shape). Windows laptop only. **No iPad v2 numbers yet.** One run
per size.

| Library | Original: first save | New: first save | Original: reload | New: reload | Original: one edit | New: one edit |
| --- | --- | --- | --- | --- | --- | --- |
| 91.1 MB | 727 ms | 1248 ms | 106 ms | 643 ms | **904 ms** | **11 ms** |
| 156.4 MB | 1138 ms | 1884 ms | 180 ms | 1176 ms | **1358 ms** | **23 ms** |

All safety checks passed. The 170 MB single-record probe saved in 309 ms and was read
back in full in 306 ms. **The original storage saved the complete 156.4 MB library** on
this laptop.

What it shows, in plain terms:

- **Everyday writing is where the new storage wins, by a lot.** One edit costs
  11 ms instead of 904 ms at 91 MB (about 82×), and 23 ms instead of 1358 ms at
  156 MB (about 59×). The original storage rewrites the entire library on every
  autosave, so on this laptop typing in a 91 MB library triggers a ~0.9 s write each
  time the editor saves.
- **The single-record ceiling is not what separates them on this machine.** The
  original storage works at 156 MB here, and a 170 MB record is accepted and read back
  intact. The ceiling remains a hazard on builds that behave like the Linux Chromium
  (see below), not on this laptop.
- **The new storage is slower to load and to do a first save.** Reconstructing the
  library from records takes about 6× longer (643 vs 106 ms; 1176 vs 180 ms), and the
  first full save about 1.7× longer. These are one-off costs at start-up and import,
  against a per-edit saving.

**Owner's conclusion, recorded:** these results justify keeping the new architecture a
priority on the grounds of **everyday writing performance**, independent of the
single-record ceiling. [D-014](DECISIONS.md) is amended to say so.

**Performance consideration carried to S3 (lazy loading).** The slower
full-library reconstruction is the cost of joining every book and chapter record into
one in-memory library at start. S3 (load book and chapter titles first, chapter text
on demand, using stored lengths and fingerprints) removes most of that work from
start-up as well as reducing memory. It also bears on S1 and any S2 migration: a
migration must reconstruct the whole library to verify it, so its duration at 156 MB
should be measured on the iPad before S2 is considered.

**Not established:** the iPad's original-storage numbers (the cost of one edit there is
the figure that matters most and is unmeasured); the effect of continuous typing, where
autosaves queue behind slow whole-library writes; and one run per size is not a
distribution.

## Manual iPad finding — footnotes landed at the top of the chapter

Found during manual iPad testing: **a new footnote was always inserted at the beginning
of the chapter, wherever the cursor was.**

**Repair 1 (commit `8bff4b9`) FAILED on iPad Safari 27.2:** both test footnotes still
appeared at the start. It had passed in Chromium, including an emulation of "WebKit
resets the caret when the editor is focused". **That emulation shared the assumption
behind the repair, so it could not have caught a different failure.** The earlier
report said the repair was "tested"; it was tested only in Chromium, and the wording
should have said so more loudly.

### The five questions, and what is and is not established

| Question | Established here (Chromium, code reading) | Only the iPad can say |
| --- | --- | --- |
| **1. Did `rememberSelection()` overwrite a correct selection when the toolbar was tapped?** | **A design flaw in repair 1, yes.** Five call sites all took "freshest wins": the toolbar touch, the blur handler, `selectionchange`, `insertNote()` and `restoreSelection()` each *replaced* the remembered caret with the live selection at that instant. If the platform has reset the selection to the chapter start by the time any of them runs, the correct position is overwritten, which produces exactly the reported symptom. Reproduced: with selection reads reporting "start of chapter" from the first touch, or from the moment the tap lands, the shipped code put the note at the start (2 of 4 timings). | Whether that is what happened on the iPad. |
| **2. Does `document.activeElement` reliably identify the editor on iPadOS?** | Repair 1 *gated* its learning on `activeElement === editor`. If an iPad reports otherwise, nothing would have been remembered. Repair 2 no longer depends on it (a selection *inside the editor* is the evidence); tested with `activeElement` forced to `body`. | What iPadOS reports. Every diagnostic line records `active=`. |
| **3. Do `blur`, `touchstart`, `pointerdown` and `selectionchange` occur in a different order on Safari?** | In Chromium a tap on the button gives pointerdown → mousedown → pointerup → mouseup → click, then focusout. Repair 2 commits at the *first* of touchstart/pointerdown/mousedown on the toolbar and refuses unexplained jumps to the start whatever the order. | The real order and timing. The log records every event with milliseconds. |
| **4. Does a cloned Range change when the editor DOM is updated?** | Yes, as the DOM specification says, and tested: text inserted earlier in the node moves the Range with its words (correct); if the node it sat in is **replaced**, it collapses to the parent element and is meaningless. | WebKit is expected to follow the same rules; unverified. |
| **5. Would a stable text offset or bookmark be more reliable?** | As a *second witness*, yes: repair 2 records the character offset at the same moment as the Range and rebuilds from it **only if the Range lost its anchor**. As the *primary*, no: an offset goes stale if text changes, where a Range moves correctly. | Which of Range, offset or live selection was right at each moment: the log lists all of them side by side. |

**Run 3 answered part of question 1 on the device:** Safari does lose the live editor selection when the note's text box takes focus. The rest of the "only the iPad can say" column is still open (see Run 3).

### Repair 2 (`9583a78`) — confirmed on the iPad for a collapsed caret (Run 3, below)

- The caret is **committed once**, at the first touch, pointer or mouse contact with the
  toolbar (before any blur), together with its text offset.
- Nothing read after that may replace it, and a move to the very start of the chapter
  that no touch or key asked for is **refused** and logged.
- Only the person touching or typing in the editor can move the caret again.

This was a plausible fix for a flaw that *is* in the code, not proof of the iPad's cause.
Run 3 (below) shows it holds the position on the iPad; it still does not say which part of
the design mattered.

### Run 3 — iPad Safari 27.2, diagnostics against `9583a78`, 2026-12-02

**Provenance.** Owner-reported from the local diagnostic log, three recorded footnote
insertions (A, B, C) on a real iPad. The assistant did not see the saved log files, only
the figures below. Synthetic book. Whether the page was opened in Safari or from the Home
Screen was not stated.

| Test | Committed offset | Insertion offset | Marker offset | Final caret offset |
| --- | --- | --- | --- | --- |
| A | 83 | 83 | 83 | 84 |
| B | 142 | 142 | 142 | 143 |
| C | 51 | 51 | 51 | 52 |

**What it shows.**

- In all three, the position committed at the first touch of the toolbar is **exactly**
  the position inserted at and exactly where the marker ended up: nothing moved between
  committing and inserting, across the dialog opening and closing. This is the failure
  repair 1 had on the same iPad (markers at the start) not recurring.
- The caret finished one character after the marker, as intended (a single-digit marker is
  one character wide; that reading of the +1 is an inference).
- **Safari loses its live editor selection when the note's text box receives focus** (as
  reported from the log). That confirms, on real hardware, the premise of the original
  diagnosis, and it is why the position has to be captured *before* the dialog opens and
  must not be re-read afterwards. The committed bookmark survived that transition.

**What it does not establish.**

- **Selected-word insertion.** Test C was recorded as a **collapsed caret**, not a
  selected word, so inserting after a long-press selection is **unconfirmed on the iPad**.
- **Which part of repair 2 mattered.** Repair 1 was never logged on the device, so its
  failure has no log. The candidates (the "freshest wins" overwrite, the
  `document.activeElement` gate, a reset before the last read) remain candidates. Repair 2
  removes all three; the figures cannot say which of them was the cause. If the saved logs
  are still to hand, three things in them would answer it: the `LIVE selection` vs
  `last learned` lines at *tool begins* (was the selection already reset at first touch?),
  any `REFUSED a move to the very start of the chapter` line (did the guard ever fire?), and
  the `active=` field on the events (does iPadOS report the editor as active?).
- **Event order on Safari, and `activeElement` on iPadOS.** Not reported from this run.
- **The other tools, numbering between notes, Cancel, the hardware-keyboard shortcut,
  reload, export and backup round trip.** Not part of this run.
- One iPad, one iOS version, one run each.

**Verdict.** The reported bug (footnotes landing at the top) is **fixed for a collapsed
caret on the iPad**. The remaining editor checks are listed in
[DEVICE_TESTING.md §E](DEVICE_TESTING.md#e-footnotes-and-the-toolbar-on-the-ipad).

### Local diagnostic mode

Add `?diag=1` to the address (it is remembered on that device; `?diag=0` or the panel's
**Turn off** removes it). A panel appears at the bottom and records, as positions only:
the caret **when the toolbar is first touched**, **when the note dialog opens**,
**immediately before insertion**, and **after**, with the live selection, the last
learned position and the committed bookmark side by side, plus every touch, pointer,
mouse, focus and selection event with its timing and the active element.

- **Nothing leaves the device.** `diag.js` contains no network or sharing API (a test
  asserts it); the log is in memory; **Copy** and **Save file** are the only exits, and
  they are you.
- **No manuscript text.** It never records chapter text, note text or what is typed
  (printable keys appear as `char`). A test types distinctive strings and checks none
  appear. Use a synthetic book anyway.
- It does not change behaviour (the editor test suite runs with it on and off), and it
  sits *below* dialogs so it cannot cover the Save button (a first version did, found
  by its own test).

The tool is **kept** for future troubleshooting. Steps: [DEVICE_TESTING.md §E0](DEVICE_TESTING.md#e0-find-the-footnote-cause-with-diagnostics).

## Run 4 — D-024 backups on Brave / Windows, 2026-12-05 (owner-reported)

**Provenance.** Reported in words by the owner in the 2026-12-05 session brief. No log, console output, file listing,
checksum output or screenshot was supplied, and the assistant did not run or observe any of it. Build: the commits
that implement D-024 (`d4fae57`, `08011fd`); the owner's report does not say which of the two. Device: the Windows
machine with Brave and the library on the new storage (`?storage=v2`). Exact Brave/Chromium build, Shields
settings and download-prompt behaviour were **not recorded**. The owner's real library is the workload; nothing from
it was sent to the repository or the container.

**What the owner reported.**

| Step | Reported result |
| --- | --- |
| After D-024, **Backup all** on the 165-book library from the 241-file import | Generated and downloaded a **five-part** backup |
| After expanding the real research library considerably, **Backup all** again | Generated and downloaded a **nine-part** backup, **exceeding 1 GB** in total |

**Owner-reported inventory of the latest library** (figures as reported; not recomputed, not independently counted):

| | Reported |
| --- | --- |
| Books and collections | 649 |
| Chapters | 9,396 |
| Recorded words | about 24.4 million |
| Image elements | 2,199 |

Rough scale these imply, **derived arithmetic, not a measurement**: about 14 chapters per book, about 2,600 words per
chapter, and over 1 GB across nine parts, i.e. roughly 115 MB per part (the default part size is 128 MiB).

### What this establishes, and what it does not

| Question | Status | Basis |
| --- | --- | --- |
| The D-024 writer completes on Brave/Windows for a library whose single `JSON.stringify` previously failed | **Owner-reported** (5 parts, then 9 parts) | The owner's description. The original failure (`RangeError: Invalid string length`) was a **console trace** supplied earlier |
| More than one download at a time is accepted for a set of nine files | **Owner-reported**, indirectly (all parts "downloaded") | Whether the browser showed an "allow multiple downloads" prompt, and how long the Blob pacing waited, was not reported |
| The backup stays under Brave's Blob/memory limits at about 1 GB | **Owner-reported** (it completed) | Limit values unknown |
| The files that were downloaded are complete and uncorrupted | **Not established.** The app verifies each part by reading it back before download (D-024 §6), but that verification ran in the owner's browser and its output was not supplied. The files were not opened or inspected here | |
| **Independent checksum verification** (a SHA-256 computed outside the app and compared with the trailer) | **Not established.** No such check has been run by anyone | |
| **Restoration** of any of these backups, into an empty or a nonempty library, on any device | **Not established.** Not reported. The first thing the owner should try is **Check a backup…** on the nine files, then restore into a *separate* browser profile | |
| Memory use, time to write, time to verify, and the largest heap reached | **Not recorded** | |
| Whether the manifest CSV/JSON download failure still happens | **Not reported** | |
| **Original-document conversion fidelity** (that the 649 books faithfully represent the source Word/Markdown files: headings, lists, tables, footnotes, images) | **Not established.** Backing up copies what is in the library; it says nothing about whether the import converted correctly. Only the owner reading real chapters against the originals can establish this | |
| Behaviour on the iPad | **Not tested** | |

### How this relates to the synthetic results

Synthetic, headless Chromium on Linux (D-024 addendum): 636 MB and 1,002 MB libraries backed up as 5 and 8 parts,
read back, restored into an empty profile, backed up again, identical. The owner's nine-part, >1 GB result is the same
order of size and the same part count class; it is **consistent with** the synthetic result and **adds** the fact that
the writer and the download path work in one real browser on one real machine. It does not supply what the synthetic
runs also lack: a restore on the device, a nonempty destination, or the real documents' structure.

### What it changes

- D-024's backup half is no longer only "passing in the container": it has one real-device completion report.
- The design target moves. The library is **649 books, 9,396 chapters, ~24 million words, >1 GB**, and growing; D-025
  therefore plans for **multi-gigabyte** libraries and for restoring or merging into one that is already large.
- Nothing about restore has been learned from the device. Restore into a nonempty >1 GB library remains the largest
  unbuilt risk (one atomic transaction; memory 2–3× the data).

## Run 5 — D-025 P1 / D-026 L0 build `849569f` on Brave / Windows, 2026-12-06 (owner-reported)

**Provenance.** Reported in words by the owner in the 2026-12-06 approval message for D-025 P2. No log, console output, timing, memory
figure, file listing or screenshot was supplied, and the assistant did not run or observe any of it. Build: commit `849569f` (the P1 reader
and instruments plus L0). Device: the owner's Windows laptop, Brave. Workload: the owner's **existing experimental new-storage (`?storage=v2`)
library**, served on port 8081. Exact Brave/Chromium version and Shields settings were **not recorded**. Nothing from the library was sent to
the repository or the container.

**What the owner reported** (five checks, all passed):

| # | Check | Reported |
| --- | --- | --- |
| 1 | The existing experimental v2 library appears | passed |
| 2 | Start-up feels faster | passed (a *feeling*; not a measurement) |
| 3 | Books and chapters open | passed |
| 4 | A test chapter edit saves | passed |
| 5 | The edit survives a refresh | passed |

### What this establishes, and what it does not

These five checks are **not** comprehensive integrity verification, **not** measured device performance, and **not** successful restoration
testing, and nothing here should be read as any of those.

| Question | Status |
| --- | --- |
| The P1 reader and L0 opened the owner's existing v2 library on Brave/Windows without refusing it | **Owner-reported** |
| Ordinary editing and saving still work on that library with this build, and survive a reload | **Owner-reported** (one test chapter) |
| Start-up is faster than before | **Owner-reported as a perception.** No time was recorded, so the synthetic 7.5/11.4/19.8 s → 3.0/4.1/6.2 s figures (Linux) are **not confirmed** on the device |
| Every book, chapter, image and footnote of the real library is intact | **Not established.** Four things were opened and one was edited |
| The L0 recount behaves correctly on the real library (counts corrected in memory, nothing written until a person edits) | **Not established.** Not examined |
| The first save after a recount costs what the synthetic measurements say (see [the first-edit measurement](../tests/design/README.md)) | **Not established** on the device |
| Restoring any backup, staged or otherwise, on this device | **Not established.** Not attempted; the staged restore did not exist at `849569f` |
| Behaviour on the iPad | **Not tested** |

### What it changes

- P1 + L0 now have one real-device report on the owner's real library; the "unverified until the device confirms it" caveat on those two
  items is reduced to the specific things above that were *not* checked.
- It does not change any claim about restore, merge, backup integrity or performance, and it is **not** a basis for activating anything in
  the owner's working library. D-025 P2 is built and tested only against synthetic libraries and isolated test profiles; its first
  real-device run is to be done in a separate Brave profile (see [DEVICE_TESTING.md](DEVICE_TESTING.md), "Staged Restore: isolated profile").

## LAUNCH-0, attempt 1 — `run-diagnostic.cmd` blocked by Smart App Control on the owner's laptop, 2026-12-06 (owner-reported; a real-device compatibility FAILURE)

**What was run.** `tools/launch0/run-diagnostic.cmd` (the double-click entry for the read-only LAUNCH-0 diagnostic), on the owner's Windows laptop with Brave, from a downloaded repository ZIP.

**What happened (owner's words, condensed).** *Smart App Control blocked it.* The diagnostic did not run; nothing was executed, nothing was written, no report exists.

**What this establishes.**
* The owner's laptop has **Smart App Control** active (or in evaluation). It is a Windows 11 feature (22H2 and later), and the owner had earlier reported **Windows 10**. The two statements cannot both be right. **Not yet verified**: the diagnostic's next version reads the Windows build number directly; Settings > System > About and Windows Security > App & browser control > Smart App Control show the same facts.
* An **unsigned script started through the Windows shell is blocked** under Smart App Control. That is consistent with the public descriptions (Microsoft: unsigned or invalidly signed apps are untrusted and blocked, no per-app bypass; community analysis: scripts launched from an untrusted origin through ShellExecute are blocked). *Why exactly this file was blocked* (its being unsigned, or the Mark-of-the-Web the ZIP download leaves on extracted files, or both) is **not established**.
* By implication, the first design's windowless entry, a `.vbs` run by `wscript.exe` (and any `.ps1` or `.cmd`), and the C# `csc.exe` alternative (a program compiled on this machine is unsigned and has no reputation) would meet the same block. **Inferred, not tested**, because the one thing that would test it (running an unsigned script) is exactly what must not be needed.

**What it does not establish.** Whether `node.exe` reading a `.js` file is allowed. It is *expected* to be (node.exe is signed, and a `.js` file is data to it rather than a script for a Windows script host) and the owner already starts `serve.js` that way, but whether Smart App Control was on at the time is not known. The revised diagnostic is itself the test: if it prints, that route works.

**Requirements recorded (owner).** Smart App Control stays **on**; no security exceptions and no disabled protections; use trusted installed software; re-evaluate the `wscript` launcher; minimise terminal interaction; add Smart App Control compatibility to the launcher acceptance criteria; investigate code signing and its costs; verify the Windows version. **The finished launcher must work with normal Windows security protections enabled.**

**Response.** LAUNCH-0 version 2: no `.cmd`; run as `node tools/launch0/diagnose.js` (signed Node, JavaScript as data), reading the Windows build, the Smart App Control state, PowerShell's language mode, signatures of node.exe and brave.exe, and shortcuts as bytes, with every blocked sub-step reported rather than fatal. Launcher proposal revision 3 ([LAUNCHER_PROPOSAL.md](LAUNCHER_PROPOSAL.md) §2A, §3, §4.2, §11) re-evaluates the windowless start and the signing options. LAUNCH-1 stays pending.

## LAUNCH-0, attempt 2 — Node diagnostic on the owner's laptop with Smart App Control ON, 2026-12-08 (owner-reported, real hardware)

**What was run.** `node tools/launch0/diagnose.js` (diagnostic version 2) from the extracted repository folder of build `11813af`, on the owner's own Windows laptop, with Brave installed. This is **real hardware**, not headless Chromium. The report was pasted by the owner; nothing from the machine was run or read by the assistant.

**Confirmed by the report (owner's summary and the pasted text).**
| Fact | Value |
| --- | --- |
| Windows | **Windows 11 Home**, version **26H2**, build **26300.10075** (the earlier "Windows 10" was the registry product name, which Windows 11 keeps on many builds; the build number is what counts) |
| Smart App Control | **enabled** while the diagnostic ran |
| Node.js | v24.18.0, **valid signature** |
| Brave | **valid signature** |
| Ports 8081, 8082, 8090 | all available (nothing listening) |
| Temporary listeners | **loopback, all-interface (0.0.0.0) and the exact LAN address 192.168.1.183: all bound and reachable from this computer, with no administrator rights** |
| LAN address | still **192.168.1.183**, assigned by **DHCP**; the lease expires **2026-12-08 7:18:40 PM** (the day this was run) |
| `localhost` | resolves to `::1` first (so a `localhost` server must bind IPv6 as well as IPv4) |
| `conhost.exe --headless` probe | **failed** (node did not run) |
| Free disk space | only **4.18 GB** where builds would be kept |
| Windows Firewall | inbound rules naming `node.exe`: **Allow (Public) x2** and **Block (Private) x2**, all enabled; the network "Wi-Fi" is categorised **Public** |
| PowerShell language mode | FullLanguage, with Smart App Control on |

**What this establishes.**
* The **Node route works under Smart App Control**: a signed `node.exe` reading a plain `.js` file is not blocked. This was the open question after attempt 1, and it is now answered on the device. No exception and no disabled protection was needed.
* A server can bind **exactly the configured LAN address** as an ordinary user, so the launcher can serve exactly `http://192.168.1.183:8081` and refuse (rather than substitute) when that address is not assigned.
* `conhost --headless` is **not** a usable windowless start here. Not pursued further (owner: avoid further experiments with undocumented hidden-start mechanisms).
* **Firewall, from the rules as reported (a reading of the rule set, not a test from the iPad).** Windows applies a Block rule in preference to an Allow rule. On the current **Public** network the Allow rule applies and no Block rule does, so inbound connections to `node.exe` are **allowed**. If the network were ever reclassified **Private**, the Block rule would apply and inbound connections to `node.exe` would be **blocked**, which would stop the iPad. This **corrects** an earlier statement in this project that "Private is needed for iPad access"; that was wrong for this machine. Network classification and firewall rules are not to be changed by anything in this project.
* The address is **DHCP-assigned and the lease was due to expire on the day of the run**. If the router hands out a different address, `http://192.168.1.183:8081` becomes unreachable and the library at that origin is **not lost** but cannot be opened until the address returns (a different address is a different origin and a different, empty library). Keeping the address is a router (DHCP reservation) matter, outside this project's remit.
* **4.18 GB free is low.** Large real-device tests (a staged restore of a multi-hundred-MB library needs the backup file plus a staged copy plus the live copy) are **deferred** until there is enough room; nothing in the launcher or the update manager may delete anything to make space.

**What it does not establish.**
* **Whether the iPad can connect.** The iPad was not part of this run. Existing iPad connectivity is to be verified separately, by the owner, from the iPad.
* **Which origin holds the owner's working library, or whether the inventory saw it.** The diagnostic's IndexedDB inventory listed no entry for `http://192.168.1.183:8081`. **That is not evidence of data loss and must not be read as such.** Version 2 of the inventory only reads folders named `<scheme>_<host>_<port>.indexeddb.leveldb` under `Default\IndexedDB`. It would not see another profile, another Brave user-data folder (an isolated test profile, another channel), a newer storage layout (Chromium is moving IndexedDB to SQLite; non-default storage buckets use other folders), or an origin it was not told about. Closing this gap is the purpose of diagnostic version 3 (below).
* Which of the two installed Writing Studio apps (ids `callidaobbkgdohkfompedamaiflonjm` = GitHub Pages, `peocpgoabjkckbcggefbjclpfjcfhcap` = LAN address) the owner uses day to day, and which library each one actually shows.

**App identities (computed, not read from the device).** A Chromium app ID is a fingerprint of the URL the app was installed from, so the URL can be recovered by trying candidates. The rule was first checked against a real, public ID (the YouTube PWA, `agimnkijcaahngcdmfeangaknmldooml` from `https://www.youtube.com/?feature=ytca`: an exact 128-bit match, now a test). Then:
* `callidaobbkgdohkfompedamaiflonjm` = **`https://smr13wpylf.github.io/rebel-archives-site/`** (exact match). This installed app opens the **GitHub Pages** deployment: origin `https://smr13wpylf.github.io`, **not** `http://192.168.1.183:8081`. Browser storage is per origin, so the library that app shows is a **different library** from the one at the LAN address.
* `peocpgoabjkckbcggefbjclpfjcfhcap` = **`http://192.168.1.183:8081/`** (exact match, found by trying about 1.1 million candidate URLs: LAN ranges, common ports, with and without `index.html` and the project's query strings; one match, so the match is not a coincidence of the search). This installed app opens the **LAN-address origin**, which is the origin the owner reported as the working one. Its start URL has no `index.html` and no `?storage=v2`; that is the same origin, and the app chooses its storage from what already exists there (js/app.js `chooseBackend`: once a library lives in the separate-record storage the app keeps using it), **by code reading, not verified on the device**.
* **So the two installed apps are two different origins, i.e. two separate libraries.** That an app was *installed from* an address says which address it opens; it does **not** show what is stored there, which profile holds it, or that the library the owner works in is the one at the LAN address. That is gate V's job.
* The Pages origin being plain HTTPS and the LAN origin plain HTTP also differ in whether the browser treats the page as a secure context (service worker, installability). That, too, is **unverified** for the LAN origin until read in the browser.

**Requirements recorded (owner).** Accepted: Node-based launcher, minimised-console fallback, graphical control panel (no tray icon), visible Sandbox badge (separately approved before it is built), five previous builds as the suggested retention with no automatic deletion, explicit approval for updates and promotion, no paid code-signing service now. Disk-space preflight (report the space an update needs before extracting; never delete builds, backups or browser storage). DHCP and firewall documented, router/firewall/classification untouched. **Working-library integration stays blocked until the actual storage origin and installed-app identity are positively verified** (gate V in [LAUNCHER_PROPOSAL.md](LAUNCHER_PROPOSAL.md)).

**Response.** Diagnostic version 3 (`tools/launch0/`): lists every entry under the profile's storage areas by name and size, reports unrecognised and SQLite-style entries, lists other Brave folders and profiles, computes installed-app identities, evaluates firewall rules per network category, reports free space and one build's size, and prints the read-only steps for the owner to confirm origin and app identity in the browser. The wording that said an origin "has NO stored data" is replaced. Proposal revision 4 and the revised LAUNCH-1a scope follow in [LAUNCHER_PROPOSAL.md](LAUNCHER_PROPOSAL.md).

## Investigation: 133 MB refused here, 170 MB accepted there

Earlier measurement ([D-014](DECISIONS.md)): in Playwright's Chromium on Linux a
144 MB library was refused with "serialized keys and/or value are too large
(max=133,169,152)". The devices saved 170 MB. They are not directly equivalent
payloads, so the test code was read before drawing anything from them.

**What the two tests stored.**

| | Earlier measurement | Device probe |
| --- | --- | --- |
| Value | a nested library object: hundreds of 253 KB strings in books and chapters | `{ v: 'x'.repeat(n) }`: one property, one uniform string |
| Where | `idb-limit.js`, scratch | `tests/device/device-check.js`, `probeSingleRecord()` |
| "Saved" means | transaction `oncomplete` | transaction `oncomplete`; **no read-back** (version 1) |

The probe also only reaches 170 MB in the **156 MB** run (the ladder is
`n <= max(size, 60) × 1.2 MB + 40 MB`: the 25 and 50 MB runs stop at 100 MB, the
91 MB run at 140 MB, the 156 MB run at 170 MB). So "up to 170 MB" is evidence from
the largest runs only.

**Does the shape explain the difference? No.** In this container (Chromium
158.0.8127.36, Linux), five shapes were tried at 100, 120, 130, 134 and
140 MB, each in a fresh database:

| Shape | ≤ 130 MB | ≥ 134 MB |
| --- | --- | --- |
| A. the device probe's exact shape, one `'x'` string | saved | **refused** (size=134,000,046 > 133,169,152) |
| B. two strings, each half the size | saved | refused |
| C. 530 strings of 253 KB in an array | saved | refused |
| D. the app's library shape | saved | refused |
| E. one random-looking base64 string | saved | refused |

The limit is on the **serialised size**, whatever it contains. So the device
probe's payload *is* a valid probe of the same limit, and the laptop's acceptance
is not explained by the payload.

**Does the build mode explain it? No.** The same probe was run on the headless
shell, the full browser headless, and the full browser with a window (under
Xvfb), and again with Playwright's `--disable-field-trial-config` removed, at 130,
134 and 170 MB. All saved 130 MB and refused 134 and 170 MB. (The new limit finder, run in the container,
brackets it at 132.8 to 133.8 MB.)

**Conclusion.** The refusal is reproducible here in every configuration
available, and the acceptance on the laptop and iPad is not reproducible here.
The difference is therefore in the browser, not the test code. **The cause is not
known.** Candidates, none of them verified:

1. A retail Chrome/Edge differs from Playwright's open-source Chromium build, for
   instance through server-delivered feature experiments that an offline test
   build does not receive, so large values may be handled differently.
2. The platform (Windows versus Linux) differs in some limit.
3. Large values are being moved out of the database record into separate files,
   so the limit on the message no longer applies. On Windows this can be checked
   from outside: look in the browser profile's `IndexedDB` folder for a
   `…indexeddb.blob` directory growing while the probe runs.
4. The laptop's 158 is a different patch release.

Safari is a different engine (WebKit), so its result says nothing about
Chromium either way.

**What it changes.**

- The statement "Chromium refuses ~127 MiB" was an over-generalisation of one
  build. It has been corrected in the decisions, the schema notes, `CLAUDE.md`,
  the migration proposal, and **the warning shown to users**, which wrongly named
  Chrome, Edge and Android browsers.
- The single-record limit is a real hazard where it applies (Playwright's
  Chromium on Linux, and so any user on a build that behaves like it), but it is
  **not universal and not present on either of the owner's devices at 170 MB**.
- The case for the new storage no longer rests on the limit alone. Its remaining
  arguments are write cost (every save of the original storage rewrites the whole
  library) and memory (S3). Neither is yet measured on a device; tool version 2
  measures the first.
- The classification of the single-record limit as a *priority architectural
  issue* is the owner's call and has not been changed. This evidence is the reason
  to revisit it.

## Tool version 2 (this commit)

`tests/device/device-check.html` now:

- reads every single-record probe **back in full** and reports write and read
  times, so an "accepted" record is shown to be intact;
- records the **exact browser identity** (brands, platform);
- times, at the chosen size, **the original storage's shape**: the whole library as
  one record, its first save, its load, and the cost of one small edit that
  rewrites everything. This is the missing comparison with the rows above;
- has an optional **"Find the single-record limit"** button that brackets the
  limit to within 1 MB (memory-hungry; run last).

## Requested from the owner

00. **D-025 P2 staged Restore (§M):** in a **separate Brave profile on `localhost:8082`** (never the working profile or port 8081), do
   [DEVICE_TESTING.md §M](DEVICE_TESTING.md#m-staged-restore-in-an-isolated-brave-profile-d-025-p2) Part A (a small round trip), then Part B (the
   nine-part backup, privately, in that profile only). Send words only: what you saw versus "Expected", times, highest memory, any prompt. Do not send files.
0. **D-024 follow-up (Run 4):** on Brave/Windows, run **Check a backup…** on all nine files and send the result line; then
   restore them into a **separate profile** (not the working one) and report counts and any message. Note whether a
   multiple-downloads prompt appeared. Do not send the files.
1. On the **laptop**, the text of `chrome://version` (or `edge://version`),
   including the "Command Line" and the variations line, and which browser it is.
2. Re-run the check page (tool version 2) at **91 MB and 156 MB** on both devices,
   then **"Find the single-record limit"** last. Send the copied results.
3. Optionally, on Windows, whether a `.blob` folder grows under the profile's
   `IndexedDB` directory during the 156 MB run.

These results say nothing yet about Android or other desktop browsers.
