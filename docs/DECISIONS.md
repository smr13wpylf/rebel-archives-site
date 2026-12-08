# Decisions

Durable decisions and the reasoning behind them, newest first. Also records the
questions that are genuinely open, so they are not silently decided by whoever
writes the next line of code.

---

## D-029 · "Saved" only after the IndexedDB transaction completes — IMPLEMENTED (S1–S12 written first; fix applied after the baseline was returned) — 2026-12-06

**Status: the owner approved the suite first and the baseline before any fix; after the baseline was returned the owner said to continue the fix. Done: suite, baseline, fix. 33 failures on the unfixed code; 119 passed / 0 failed on the fixed code, both storages.** Full text: [SAVE_STATUS_FIX_PROPOSAL.md](SAVE_STATUS_FIX_PROPOSAL.md).

**Finding (P2, measured).** `flushSave()` sets "Saved" in a `finally` block right after *queueing* the write, and `selectChapter()` also forces "Saved"; the label is therefore shown 4–13 ms (an ordinary edit)
to 200–390 ms (the first save after a recount) before the transaction's `complete`. A later failure flips it to "Not saved", so nothing is lost silently, but it contradicts the rule that a save is reported
only after `oncomplete`.

**Baseline (unfixed code, headless Chromium on Linux, synthetic libraries; both storages; two full runs gave identical outcomes).** The suite records one ordered log of every label change and every read-write transaction and applies one rule: "Saved" is true only if no write transaction is open and every requested save
is covered by a write that was *created after it, completed, and put something*. **33 checks fail, all of them premature-"Saved" findings; 86 pass (10 prove the detector itself; the rest are guards).** (A first count of 34/83 included S7; the detector now ignores a label replaced within the same synchronous task, as unpainted, and S7 became a guard.)
It detects the defect in: a plain save (S1), the first save after a recount (S2; 42 records in the new storage), a delayed completion (S3), edits typed during a write (S4: two premature "Saved"), an aborted write and a thrown quota error (S5: label path `Saving… > Saved > Not saved`),
a conflicting tab (S6), a stale tab after a staged switch (S7), content kept after failure (S8), add/rename/delete chapter (S9: add and delete never say "Saving…" at all), **a write held behind a staged restore (S10: the label says "Saved" while the write is held and nothing has been written)**,
opening a chapter during a write (S12a) and after a failure (S12b). Guards that pass before and after: recovery after a failure returns to "Saved" only after completion, the alert, the failed class, the typed text kept in the editor and in "Backup all", the next write stores the earlier unsaved text, a conflicting tab writes nothing,
opening a chapter while failed keeps "Not saved". S11 pins today's write counts (original storage: 3 writes of 1 record; new storage: 3 writes of 3 records) so the fix cannot add or lose writes.

**Proposed decision (unchanged).** The label is a function of `dirty`, a new `inflight` write counter and `storageFailed`: "Not saved" if failed; "Saving…" if dirty or any write is unresolved; otherwise "Saved". One
function, `refreshSaveStatus()`, is the only place allowed to write "Saved". No change to the storage layer, to save timing, to what is written, or to how failures are reported.

**Decision as built.** `inflight` counter + `refreshSaveStatus()` as the only writer of "Saved" (see the proposal §5.2); `persist()` and `commitBooks()` count; `flushSave()`/`selectChapter()` no longer force "Saved"; `CACHE_VERSION` v35. **Not decided here:** a leaving-with-unsaved-work prompt, automatic retry, hung-write timeout, new wording; each needs its own decision.

---

## D-028 · A Windows launcher and update manager with two separate environments — revision 5: LAUNCH-1a engine built and container-tested (sandbox only); revision 4: LAUNCH-0 attempt 2 SUCCEEDED on the real device with Smart App Control on; gate V blocks the working environment — 2026-12-06 (rev 4: 2026-12-08)

**Status: revision 3. LAUNCH-1 is NOT approved.** Revision 2 followed the owner's origin correction and launcher preferences; revision 3 follows a **real-device failure: Smart App Control blocked `tools/launch0/run-diagnostic.cmd` on the owner's laptop** ([recorded](DEVICE_TEST_RESULTS.md)). Full text: [LAUNCHER_PROPOSAL.md](LAUNCHER_PROPOSAL.md). Diagnostic: [tools/launch0](../tools/launch0/README.md) (51 parser/conclusion tests pass; the Windows-only commands run for the first time on the owner's machine).

**The deciding fact (corrected).** A library lives in the browser's storage for one origin (scheme + host + port) in one browser profile. The owner's working library is at **`http://192.168.1.183:8081`** (the laptop's LAN address), *not* `localhost`; `localhost:8081`, `127.0.0.1:8081` and the LAN address are three different libraries. Build folders and servers can change freely; **the exact origin and profile must not.**

**Proposed decisions (revision 2).**
1. **Node core, not a separate C# server.** Node v24.18.0 is installed; binding an exact local address needs no administrator rights in Node (it is awkward with `HttpListener`); everything but the Windows shell edges is testable in the container; no second language, no unsigned binary. Windowless start through a `wscript` shim (proved on the owner's machine by LAUNCH-0 TEST 2 before it is relied on); a small control window (Brave app mode, its own throw-away profile) as the graphical interface; no tray icon (not possible in Node without a dependency; acceptable to the owner either way).
2. **Exact-origin rules.** The working server binds **only the configured address** (`192.168.1.183:8081`), serves only that `Host`, and **refuses to start if the address is not assigned** (DHCP change), saying what the computer has now; it **never** substitutes `localhost`, another IP, another port, or `0.0.0.0`. `localhost:8081` is therefore served by nothing. The working launch URL is the confirmed one (it already contains `?storage=v2`) and can be combined with no flag. A DHCP reservation is recommended; a changed address is carried only by backup + staged Restore, never automatically. iPad access is preserved by serving the same LAN address. The working environment opens the **existing installed Brave app** (`--profile-directory="Default"`, app id read from the existing shortcut; fallback `--app=<exact URL>` in the same profile).
3. **Two environments, kept apart:** *My Writing Studio* (above, working build, no added flags) and *Development Sandbox* (own Brave user-data directory, `localhost:8082`, loopback, optional flags, a visible SANDBOX badge). The launcher never reads, writes, clears, migrates or replaces browser storage, never modifies a profile, never deletes a profile or build.
4. **Updates: explicit approval, no network.** A ZIP you choose is verified and installed to the **sandbox** only; promotion to the working environment only after it has been the sandbox build and by confirmation. The five most recent builds are retained and **no build is ever deleted by the launcher** (deletion tooling is not approved; builds are plain folders you can remove by hand).
5. Port conflicts are reported (who, what is unchanged), never resolved by killing another process or changing the address.

**Needs the owner's decision.** Run LAUNCH-0 and share the report; the optional flag-driven Sandbox badge in the app (`?env=sandbox`, would be its own small change, **not implemented**); DHCP reservation versus static address; control window in Brave app mode versus default browser. The working origin is plain `http` on a LAN address (probably not a secure context: no service worker, no `navigator.storage`); noted, **unverified**, does not change the design. **Nothing in the launcher beyond the diagnostic is implemented; nothing touches the owner's working origin.**

**Addendum, revision 3 (Smart App Control).** Owner requirement: Smart App Control stays on, no exceptions or disabled protections; *the finished launcher must work with normal Windows protections enabled.*
1. **Ruled out** because they are unsigned scripts or locally built programs: `.cmd`, `.bat`, `.ps1`, `.vbs` through `wscript`, and the C# `csc.exe` launcher. The earlier `wscript` windowless start is withdrawn.
2. **What is allowed without any exception: signed software already installed, running our files as data** (`node.exe`, `brave.exe`, signed Windows tools). This is a new reason for the Node design. It is expected, not verified; the revised diagnostic is the first test.
3. **Windowless start** becomes a locally made shortcut (`.lnk`, not a script) to signed programs only: `conhost.exe --headless node.exe launcher.js` (undocumented flag; to be tested), else a hidden `Start-Process` through inline PowerShell (may flash), else a minimised console (documented, guaranteed). The launcher writes the shortcuts itself once (`--make-shortcuts`; the only terminal use, once). **No `.vbs`, no `wscript`.**
4. **The launcher must not depend on PowerShell** (it may be in Constrained Language Mode): `ipconfig`, `netstat`, `tasklist`, `netsh`, `reg` and `.lnk` files read as bytes instead.
5. **Nothing shipped is an executable or Windows script** (a static test enforces it); acceptance criteria 19–25 added. **Code signing is not proposed**: published prices are about US$9.99/month (Microsoft Artifact Signing; individual eligibility reported as US/Canada only, unconfirmed), about US$129/year (individual certificate), about US$65/month (cloud HSM); a valid signature does not guarantee reputation; a private root is a security exception (rejected).
6. (Superseded by the revision 4 addendum below where it differs.) **LAUNCH-0 version 2** runs as `node tools/launch0/diagnose.js` and reads the Windows build (Smart App Control exists only on Windows 11; the owner had reported Windows 10; **unresolved until the report arrives**), the Smart App Control state, PowerShell's language mode and the signatures of `node.exe` and `brave.exe`. 80 tests pass here; the Windows commands run for the first time on the owner's machine.

**Addendum, revision 4 (real-device results, 2026-12-08).** Owner-reported run of the Node diagnostic on the owner's own laptop (real hardware): Windows 11 Home 26H2 build 26300.10075; Smart App Control **on**; Node v24.18.0 and Brave both validly signed; ports 8081/8082/8090 free; temporary listeners on loopback, 0.0.0.0 and exactly `192.168.1.183` all worked without administrator rights; the address is DHCP (lease expiring the day of the run); `conhost --headless` **failed**; **4.18 GB** free; `node.exe` inbound rules Allow(Public)x2 and Block(Private)x2 with the network Public. Detail: [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md).
1. **Architecture accepted by the owner and now device-supported:** Node core (verified under Smart App Control); graphical control panel instead of a tray icon; **minimised console is the default entry** (documented), `conhost --headless` dropped, **no further experiments with undocumented hidden-start mechanisms**; Sandbox badge accepted subject to its own approval (**not implemented**); five builds suggested, **no automatic deletion**; explicit approval for updates and promotion; **no paid code signing**.
2. **Gate V (new, blocking).** The inventory of folder names under `IndexedDB` **did not list `http://192.168.1.183:8081`**. That is an incomplete inventory (one naming layout, one profile; Chromium has other layouts and is moving IndexedDB to SQLite), **not evidence of data loss**, and is never to be read as such. Installed-app IDs, computed offline with a rule first checked against a real public ID (YouTube PWA, exact match), show **two installed apps with two different origins**: `callidaobbkgdohkfompedamaiflonjm` = `https://smr13wpylf.github.io/rebel-archives-site/` (GitHub Pages) and `peocpgoabjkckbcggefbjclpfjcfhcap` = `http://192.168.1.183:8081/` (LAN). Which library the owner treats as the working one, and in which profile it lives, is **unverified**. **Nothing for the working environment (start, open, promote, configure as verified) may happen until V1 (the browser reports the origin), V2 (app ID <-> start URL) and V3 (the profile that holds it) are confirmed** by the owner in the browser, reading only database names, never contents.
3. **Disk-space preflight** before any extraction: report needed vs free, refuse with nothing written if short, **never delete** builds, backups or browser storage. One build is about 0.7 MB; the real exposure is library-scale operations, so large staged-restore tests on the device are **deferred** until there is more free space.
4. **Network facts documented, nothing changed:** DHCP dependency (unreachable, not lost, if the address changes; a router reservation is the owner's matter); firewall evaluated from the reported rules (Block beats Allow: allowed on Public, blocked if reclassified Private; the earlier "Private is needed" statement is **withdrawn as wrong for this machine**); the iPad is verified separately by the owner.
5. **LAUNCH-1a revised scope** (engine, sandbox only, no working environment, no browser, no shortcuts, no ZIP, no badge) is presented **for review** in LAUNCHER_PROPOSAL.md section 12. **Not approved, not started.** Criteria 26-33 added.
6. **Diagnostic version 3** (98 tests): complete storage-area listing by name and size, unrecognised/SQLite-like entries flagged, other Brave folders and profiles listed, app identity computed, firewall verdict per category, free space and build size, owner-run browser steps printed; the "has NO stored data" wording removed; TEST 2 removed.

**Addendum, revision 5 (LAUNCH-1a approved with amendments and built, 2026-12-08).** The owner approved the sandbox-only engine scope of section 12 with amendments, recorded here.
1. **Built** in `tools/launcher/` (command line, Node, no PowerShell, no executables, no deletion code, no outbound connections, sandbox only; the working environment is unreachable and a configuration claiming it verified is refused). **Tested in the container only** (`tests/launcher.test.js`, 156 checks); **nothing has run on Windows yet.**
2. **Storage amendment:** five storage roles (launcher, builds, backups, temp, active browser storage) are configured and checked independently. The build location may be on removable storage (an SD card is being considered until a desktop becomes the dedicated server); space is checked on **that** volume; each data location carries a marker checked before every operation; an unplugged, relocated, replaced or mid-operation-pulled location is **refused, never substituted**, and leaves builds and pointers intact. Brave's active database and profile are **never moved, read or written**; they are a reference only.
3. **Gate V amendment:** retained for working-library integration but **not a prerequisite for the isolated sandbox engine**. The owner clarified that the application being inspected does not contain the imported research library, so the missing LAN-origin inventory entry may simply reflect an empty development environment; **nothing is to be read as loss or damage of the consolidated research library.**
4. **Sandbox badge (D-030):** approved as a separately scoped task; documented in [SANDBOX_BADGE_PROPOSAL.md](SANDBOX_BADGE_PROPOSAL.md); **not in the engine**; own commit.
5. **Deferred to their own gates:** further diagnostic runs, working-library integration, gate V verification, iPad connectivity testing, large real-device restore tests, ZIP installation and promotion, automatic updates, storage migration, desktop-server integration, P3 and L1. No PR subscription.
6. **Next gate:** optional single device milestone (`node tools/launcher/launcher.js device-test`), then approval of **LAUNCH-1b, the graphical control panel**.

---

## D-027 · D-025 P2 — staged Restore: the decisions made before building it — 2026-12-06

**Status: decided BEFORE implementation, at the owner's instruction ("Record any new architectural decisions before implementation"). An addendum to D-025 records what was built and measured.**
Approval (owner, 2026-12-06, against commit `849569f`): P2 only — staged Restore behind `?staged=1`, synthetic libraries and isolated test profiles only.
**Not approved and not built:** deletion of any library, activation in the working library, migration of existing storage, automatic deduplication, S2/S4, P3 (staged Merge),
L1, metadata UI, AI. Owner-reported device result for `849569f` (Brave/Windows, five practical checks) is recorded in DEVICE_TEST_RESULTS.md; it is not an integrity check.

D-025's design stands (option F, anchor + generations, one small atomic switch). This record fixes the points D-025 left open and the ones P1's testing showed
needed a rule. Each is a decision, with the reason.

**1. The operation record carries the whole operation, and is the lock.** `meta/op` (P1) gains `phase` ∈ `staging → staged → verifying → verified → activating`, plus
`base:{name, gen}` (the active library and its write generation when staging began), `source:{label, books, chapters, setId}` and `db` (the generation being built).
It holds no manuscript text. A record whose holder is gone is "abandoned" (P1 rule) and is only replaced by an explicit take-over naming its id. *Keeping a staged copy
for later keeps the record*, so a second operation cannot start until the first is activated or discarded: one staged copy at a time.

**2. Identity before data.** The very first write into a new generation database is `meta/stage = {opId, kind, created, source…}`. Everything that may later
discard a database first reads this record and requires `stage.opId` to equal the operation's id (or, for a database that holds no records at all, that the operation
record names it). A database whose identity cannot be confirmed is reported, never discarded.

**3. A manifest, written with the last transaction, is the intended content.** While staging, each book is read from the backup, checked against the backup's own
SHA-256 (and against the checksum taken at planning time, so a file that changed between planning and staging is refused), passed through the existing
`sanitizeBook(raw, i, true)` whitelist and `RebelMerge.uniqueIds`, split into records, and *each record is hashed as it is about to be written*. The per-book
fingerprint is `SHA-256( recordHash(book) ‖ recordHash(chapter₁) ‖ … )` over canonical JSON of each record. The manifest (`meta/manifest`: per book id, title, chapter
count, source sha256 + bytes, stored fingerprint, the list of fields sanitization changed) is written, with `meta/library` and `meta/control`, in the **last**
transaction: a generation without its `control` is incomplete by definition (D-025). **Two different guarantees, kept apart in every report:**
*(a) source integrity* — the bytes read from the file equal the checksum the backup was made with (or, for a backup without a trailer, the checksum taken at planning);
*(b) stored integrity* — the records read back from IndexedDB equal what sanitization was *meant* to produce. Anything sanitization changed (always at least `lastTotalWords`,
recomputed exactly as a restore does today; unknown fields dropped by the whitelist; a missing id minted) is named per book as a *permitted transformation*; it is never
presented as a checksum match of the original bytes. Bytes that differ from the file by design are not "corruption", and bytes that differ from the manifest are.

**4. Verification reads storage, not memory.** A fresh connection walks the generation book by book in library order: the book record, its chapter keys (a key range,
so an orphan or a missing chapter is visible), then the chapters a few at a time, each re-hashed. Checked: every chapter id the book lists exists and nothing else does
(per-book key count, and the store's total count against the manifest), the fingerprint, the `library` record lists exactly the planned ids in order, `control` exists.
It never loads the library whole and never treats an unreadable record as an empty one. Memory is one record group.

**5. Transaction budget.** Staging batches whole records into transactions of ≈48 MB (configurable, default 48 MiB); never above 96 MiB. A record is measured as the
length of its strings, doubled when the string holds a character above U+00FF (the structured clone stores such strings as UTF-16). A book may span several
transactions. **A single record larger than the hard limit is refused at planning** ("this chapter alone is X MB"), before anything is created: fail safe and say so, never
exceed. A book larger than the reader's existing 400 MB per-book limit is likewise refused by the reader. These are documented limitations, not silent ones.

**6. The tab that runs the operation cannot write.** For the duration the app takes the write queue (`writeChain`): any save or commit this tab would make waits behind the
operation, and a stale save after activation is refused by the storage module. The dialog is modal. Pending edits are flushed before staging begins and the recovery-file
stamp is rechecked. Other tabs are not stopped; their edits move `control.gen` and **activation then refuses**.

**7. The switch.** Exactly D-025's addendum protocol, with two additions:
(i) the operation record is **deleted in the same transaction that moves the pointer**, so "activated" and "operation finished" cannot disagree after a crash;
(ii) switching to a generation that carries a retire marker (a previous library being returned to) first removes that marker in one small transaction (checking the
generation is complete and its write generation is the one just read); a crash after that leaves an ordinary unreferenced-but-complete database, never a half-state.
The first switch is one transaction on the anchor. A later switch is: fence the active generation (check `gen`, write `retiredTo`), then move the pointer (check the pointer
still names it and the operation is still ours, write `active`/`previous`/`retained`, delete the operation record). A crash between them is the "activation interrupted"
state P1 already recognises; recovery is *Finish* (the second step) or *Keep the previous library* (undo the marker), each one small transaction, no data touched.
The anchor's `schema` only ever goes up (1 → 2) so an older build can never be let back in by a "return".

**8. `retained`.** The anchor's control gains `retained: [names…]`, most recent first: every complete library that is not active (the original anchor library included).
`previous` stays as P1 defined it. P1 builds keep unknown control fields on every save (tested), so this is safe to add; a P1 build would merely call a retained library
"unreferenced". Nothing deletes a retained library; the Storage panel lists them with books, chapters, date and source.

**9. Returning to a retained library is a switch, not an undo, and says so.** Whatever was written in the current library after it was activated stays in it (it becomes
retained) and does **not** appear in the library returned to. The dialog states this, shows the difference in books and last-edited time, offers the recovery file, and
requires a typed word. Nothing is merged and nothing is deleted.

**10. Discarding is narrow.** *Cancel* and *Discard* remove only the generation database the operation created, only after the identity check (2), only when the anchor's
pointer does not name it as active/previous/retained, **database first, operation record second** (so a crash leaves a record that finds the database gone, not a
database nobody remembers). A leftover with no operation record that names it is listed and offered nothing. Nothing is ever deleted after activation (deletion is outside the approval).

**11. Scope of "restore" is exactly today's.** Library-shaped backup files only (a bare array or a single book is told to use *Import as copies*, as now); a backup whose
checksums fail cannot be staged; device settings stay as they are on this device (the new library record is the *stored* active library record with `books` replaced);
backups without checksums are accepted with the same plain wording as today. Book and chapter ids are kept; colliding ids are renumbered and reported, as now.

**12. Behind `?staged=1`, per page load, not remembered.** The flag is never written to storage, so the working library is never exposed by a forgotten setting. Recovery
and "return" buttons also need it; without it the P1 sentence still appears and says how to review. Activation needs the new storage (`?storage=v2`) and **the typed word ACTIVATE**
after a report built from storage. After activation the page reloads so every in-memory structure is rebuilt from what is stored.

**13. The L0 first-edit overhead is measured, not changed.** The 652-record first save after a recount is measured by transaction `complete`, not by the "Saved" label
(`tests/design/first-edit.js`). The rule "a background recount never writes by itself" is unchanged; no storage redesign results from the investigation.

**Backup format, `sanitizeBook()` and the original storage are unchanged.** `backup.js` gains two optional, backwards-compatible hooks used for planning/staging: `read()`
awaits a promise returned by `onBook`, and `hashAll` hashes every book's bytes even without a trailer; `onBook` receives `{sha256, bytes}` as a third argument.

### D-027 addendum — P2 built and measured (2026-12-06)

**Everything below is headless Chromium on Linux with synthetic libraries. Nothing here is a Brave, Windows or iPad result.** Built behind `?staged=1`, new storage only
(`?storage=v2`): `js/staged.js` (engine), the "Staged restore…" dialog in `js/app.js`, `RebelBackup.read` hooks. The original storage, `sanitizeBook()` and the backup format are
unchanged. `CACHE_VERSION` is v34. No library is ever deleted; nothing is activated except in test libraries; nothing is migrated.

**What it does.** Plan (read-only: every book read, checked against its checksum, hashed; refuse a record over 96 MiB, a book over 400 MB, a damaged/tampered/incomplete set, a file
that is not library-shaped) → storage-room check (advisory, says so) → recovery file gate (as for any restore) → operation lock + identity record + **separate generation
database**, written in bounded transactions → manifest + library + control in the last transaction → verification **read back from storage book by book** against the manifest
(fingerprints of every record, chapter lists, orphans, counts, order) → review with the difference from the library in use → typed `ACTIVATE` → the switch (first switch: one
transaction on the anchor that checks the write generation, the pointer and the operation and writes the pointer; later switch: fence, then move the pointer) → reload. Return to a
retained library is a switch of its own (typed `RETURN`). Cancel/Discard remove only this operation's own generation after confirming its identity.

**Measured (staged-scale.browser.js, real dialog, on-disk profile; source = multi-part backup set, 650 books, 9,016 chapters, embedded images; idle heap 2 MB):**

| Library | Backup files | Plan (read + checksum all) | Stage + verify | Re-verify from storage | Write transactions | Largest tx | Peak JS heap above idle | Browser RSS idle → peak | Profile growth |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.5 GB | 3 files, 526 MB | 11 s | 31 s (writing 22 s) | 7 s | 13 | 48.0 MiB (median 47.7) | 119 MB | 808 → 1,201 MB | 412 MB |
| 1 GB | 5 files, 1,015 MB | 12 s | 44 s (30 s) | 13 s | 23 | 48.0 MiB (47.6) | 112 MB | 810 → 1,190 MB | 889 MB |
| 2 GB | 10 files, 2,020 MB | 17 s | 74 s (50 s) | 21 s | 43 | 48.0 MiB (47.6) | 131 MB | 811 → 1,231 MB | 1,875 MB |

Targets, honestly: default transaction ≈ 48 MiB **met** (every large transaction is 47.6–48.0 MiB), none over 96 MiB **met** (counted by an independent per-`put` wrapper, not by the
engine), peak additional JS heap ≤ 500 MB **met** (112–133 MB), every staged book read back from storage **met** (650/650 books, 9,016/9,016 chapters at each size), one changed character in
one chapter **found** at each size (and the same copy passes again once the character is put back), the library in use byte-for-byte unchanged before approval **met**, cancel/discard
leaves nothing **met**. Not measured and not claimed: Brave/Windows/iPad; a source with a few very large (≈90 MiB) single records beyond the refusal test; a library already of this size
in use at the time (the active library here was a few books, so *disk* needs ≈ source size plus what is already stored, and IndexedDB compresses this synthetic noise to about 0.9×:
real photographs will compress less, so plan for ≈ 1× the backup size). Browser RSS is the sum over processes and counts shared pages more than once (an upper bound); it includes the
~0.8 GB the browser itself uses at idle.

*Before/after.* Before P2 the only way to replace a library was Restore entire library: one atomic transaction whose size was the library (D-024: ~600 MB refused in a persistent profile;
memory 2–3× the data). After: the same backup is written in 13–43 transactions of ≤ 48 MiB, verified from storage, and the library in use is not touched until the switch. The old
Restore path is unchanged and still available.

**Tests (all new, all passing):** `staged.test.js` 46; `staged.browser.js` 194 (sections: flag; whole flow; equivalence with ordinary Restore field for field; preservation of ids, content,
images, covers, notes, provenance, dates, history, settings; cancellation at planning/staging/verifying/review/kept/failed write; storage room; lock between tabs and 14 simultaneous
starts; an edit in another tab during staging refuses activation; 24 save-vs-activation races, 15 saved/9 activated/0 both/0 lost; stale tabs; 11 kinds of damaged stored records;
later switches, returning, kept libraries, missing/damaged libraries; compatibility shapes); `staged-crash.browser.js` 199 = 184 boundary + 10 random + 5 older-build (SIGKILL of the whole browser at 20 named boundaries
including a later switch fenced but not moved, and 10 random mid-staging points; every recovery path run; the build before P1 refuses plainly, the P1 build follows the pointer and
preserves the control record); `staged-scale.browser.js` 33 (above). **Full regression (`node tests/run-all.js`, run after the last code change): 31 suites, all passed, 0 failed** — including every earlier suite unchanged (compare 38, merge 63, store 88, generations 39 + 102, backup 53 + 60, import/bulk/docx/batches/auto-import, restore 22, security 64, L0 30 + 20, storage-v2 40, service worker 16, privacy 9). The `--scale` set (which now also runs `staged-scale`) was not re-run in full; `staged-scale` was run on its own at 0.5/1/2 GB.

**Concurrency findings.** (1) The final concurrency check and the write that makes every other tab refuse are one IndexedDB transaction (proved in P1, exercised here 24× with varying
offsets); no write can fall between them. (2) The tab that runs the operation cannot save (`stagedHold` takes the write chain), so it cannot invalidate its own check. (3) A tab
that missed the broadcast is refused by the storage itself on its next save (`BlockedStorage`/`ConflictError`); nothing is written to either library (tested). (4) **Found and fixed by the tests:**
the L0 background recount could change `lastTotalWords` in memory between "recovery file downloaded" and "Create the staged copy", which invalidated the recovery file for no reason
the person could see; the recount now stands aside while the staged dialog is open and does not adopt a result computed while one opened. (5) **Found and fixed:** a duplicate book id
renumbered at staging was not named in the report. (6) **Found and fixed before shipping:** a manifest checked against a generation that had since been edited would call a
retired library damaged on "return"; the manifest carries `gen` and is used only while it still equals the library's write generation (structural check otherwise).

**The L0 first-edit investigation (D-027 §13; `tests/design/first-edit.js`; stored counts deliberately stale; 650 books, ~9,045 chapters).** The recount (6/10/17 s at 0.5/1/2 GB)
opens **no** read-write transaction at any size (the rule holds). The first save a person causes afterwards writes **652 records** (650 books + 1 chapter + the library record), **11.4 MB**,
in one transaction that took **266 / 220 / 353 ms** from open to `complete` at 0.5 / 1 / 2 GB (a second run of the same: 197–393 ms); a second edit writes 3 records in 4–13 ms. So the cost is
a few hundred milliseconds once, independent of library size, and is **not** a problem; nothing was changed. **A different finding, not changed here:** the "Saved" label is set by
`flushSave()` right after the write is *queued* (`js/app.js`, `finally` block), about 220–350 ms (first save) or 5–13 ms (ordinary save) **before** the transaction completes. A failure is
reported afterwards as "Not saved", so nothing is silently lost, but the label is optimistic by that interval, against the rule "report success only after `oncomplete`". It predates P2
and is outside this approval; a fix (label on the save promise) is small and should be its own reviewed change.

**Known limitations.** Needs an existing saved library in the destination (an empty one uses ordinary Restore). New storage only; no migration. A record over 96 MiB or a book over 400 MB is refused
at planning with the reason (tested with a real ~100 MiB chapter). Library-shaped backups only (bare list / single book → Import as copies). Roughly 1–2× the backup's size of free disk while
staging, and **superseded libraries are kept and never deleted** (each activation adds one to the retained list; deletion tooling is not approved). *Return* leaves edits made since activation in the
other library. The stale-tab notice is shown on the shelf; a tab sitting in the editor sees "Not saved" (and nothing is written). BroadcastChannel is best-effort (the storage refuses stale writes regardless).
Web Locks, the quota estimate and IndexedDB crash behaviour were only exercised in Chromium; storage-room refusal was tested with an overridden `estimate()` and an injected `QuotaExceededError`
on a write, **not** against a real full disk. SIGKILL is not a power cut. `sanitizeBook()` is a whitelist: a field added by Phase 3 must be added to it or restoring will drop it (the manifest reports
dropped fields by name). The staged restore does not deduplicate, merge or touch settings.

**Future compatibility (nothing built).** Stable book/chapter ids, per-record content fingerprints (the manifest), source provenance per book, and read access by book/chapter ranges are exactly what
D-026 L1–L3, Phase 3 metadata, bookshelves/Master Catalogue and a Research Inbox need; indexes remain rebuildable from records, and nothing here assumes any particular provider or AI.

**Recommended next gate.** The owner runs [DEVICE_TESTING.md §M](DEVICE_TESTING.md#m-staged-restore-in-an-isolated-brave-profile-d-025-p2) in a separate Brave profile (Part A, then Part B privately) and
reports; then review the report and the limitations above before any of: P3 staged Merge, activation in a real library, the "Saved"-label fix, deletion tooling for retained libraries.

---

## D-026 · PROPOSAL (not built): lazy loading (S3) — load the catalogue, fetch chapter text on demand — built on the same record access as D-025 — 2026-12-05

**Status: L0 IMPLEMENTED (2026-12-05, see the addendum at the end of this decision); L1–L4 remain PROPOSED for the owner's review and nothing in the storage layer has changed.** Measurements are from
`tests/design/s3-footprint.js` (headless Chromium on Linux, synthetic libraries of **650 books and 9,177 chapters** at 0.5, 1 and 2 GB,
new storage, on-disk profile). They describe **the current app in that browser**; Brave/Windows and the iPad are unmeasured.

### The question, and the short answer

*How much manuscript and image data does the app hold, when, and can it hold only the catalogue, book metadata and the chapters
being used?* Today it holds **everything, always**, and temporarily two or three times that. That is fine at 0.5 GB and meets a hard
wall somewhere between 1 and 2 GB in the browser measured, because a Chromium renderer's JavaScript heap is capped near 4 GB (an inference, supported by the 1.5 GB run in §"Where the wall is"). The owner's library is already above 1 GB and will grow to several. Lazy loading is therefore not an optimisation: it is
what lets the library keep growing at all. It is also the same record access D-025 needs, so the two are designed together.

### What the app holds today, measured

Heap **after garbage collection** unless marked *peak*. "Library" = the library's own size in the new storage.

| Situation | 0.5 GB library | 1 GB library | 2 GB library | Factor | Why (from the code) |
| --- | --- | --- | --- | --- | --- |
| **Start-up**, time to the library on screen | 5.3 s | 8.6 s | 15.6 s | | `backend.load()` reads every book and chapter record and `Store.join`s them; the library draws every card |
| …of which spent parsing chapter HTML | 2.4 s (45%) | 4.5 s (53%) | 9.2 s (59%) | | `renderLibrary()` → `bookTotalWords()` → `countWordsInHTML()` runs a `DOMParser` over **every chapter of every book** (9,177 parses) just to print "N words" on the cards; the per-chapter cache starts empty |
| **Start-up heap** | 533 MB | 1,037 MB | 1,999 MB | **1.0×** | whole library resident; the storage's per-record snapshot shares the strings, so it is not a second copy. *Peak* during load: 580 / 1,084 / 2,047 MB |
| **Library navigation**, search | +0 MB | +0 MB | +0 MB | | Library search matches **title and author only**; opening, leaving and re-opening books cost ~0.5 s and no memory |
| **Open / edit a book** | +0 MB, 0.5 s | +0 MB, 0.5 s | +0 MB, 0.5 s | | everything is already in memory. One edit writes the chapter record (~25 KB here), the book record and `control` only: **save cost is already proportional to the change** (D-017) |
| **Export** (Backup all) | *peak* 567 MB; 40 s, 5 files | *peak* 1,075 MB; 101 s, 8 files | *peak* 2,051 MB; 226 s, 16 files | 1.05× | the D-024 writer streams books out of the resident library one at a time; the extra memory is small, the time is the Blob pacing. **Completed at every size, including 2 GB** |
| **Compare** a backup of the same size with the library | 1,063 MB | 2,072 MB | (not run; would be ≈4 GB) | **2×** | the reader parses every book of the backup into memory next to the library; `compare.js` takes two whole libraries |
| …after the comparison is **closed** | 1,064 MB | not measured | not run | still 2× | the finished report (`lastReport`, kept so "Save report" works, and evidently carrying chapter content since saving strips it) is never released; only a reload frees it |
| **Import preview** of that backup, library otherwise idle | 1,078 MB | (not run alone) | (not run; would be ≈4 GB) | **2×** | library + the backup's books. Building the merge plan added ≈0 MB and took 2 s |
| …after **Cancel** | 1,060 MB | not measured | not run | still 2× | `pendingImport` is cleared on close, yet 98% of the memory stays; **the holder was not identified** |
| Compare, close it, then open the same backup in Import | 1,609 MB | 3,122 MB | not run | **3×** | the two retentions add up |
| **Restore** (replace) | as import, plus the new library for the single transaction | | | **3×+** | D-024 |

**The wall, found empirically** (1.5 GB library, same harness, `s3-1500.log`): the library loaded (1,527 MB, 12.9 s), Backup all completed
(12 files, 1,533 MB, 163 s, peak 1,575 MB), Compare worked (peak 3,094 MB, 3,052 MB retained after closing it), and then opening the same
backup in Import **crashed the tab** (`Target crashed`). The import alone would have needed about 3.1 GB, but it started from the
3.05 GB the comparison still held. Import alone at 1.5 GB was not run.

Four findings that change what to build:

1. **The cost is residency, not storage.** The new storage already saves only what changed. The wall is that every feature assumes
   `db.books[i].chapters[j].content` is in memory (29 `.content` sites in `app.js`, plus `compare.js`, `merge.js`, `backup.js`).
2. **Start-up is dominated by work the screen does not need.** Half to more than half of start-up time is parsing HTML to print a word
   count that the book already stores (`lastTotalWords`). That is removable **without touching storage** (L0 below).
3. **Memory is not given back.** Closing a comparison or cancelling an import leaves the heap where it was (2× the library) until the page
   is reloaded, so a person who compares and then imports reaches 3× in one session. The cause for the comparison is by design
   (`lastReport`); for the import it was not found. Fixing it needs no storage work (L0).
4. **Reading just the catalogue is cheap.** From the D-025 prototype, opening the active library for its *catalogue only* (the
   library record, all 650 book records, and the 9,016 chapter keys, no chapter text) took **124–185 ms and 19–33 MB of heap at 0.5, 1
   and 2 GB alike**: it does not grow with the library's text, only with the number of books and chapters (and covers).

### Where the wall is (inference, supported by one crash)

A Chromium renderer's JavaScript heap is limited (about 4 GB with pointer compression; the exact limit depends on the build and the
device, and is **unmeasured on Brave/Windows and the iPad**). The library is resident (1×); opening a backup of it to compare or import
doubles that; doing both in one session triples it. So a same-size backup can be compared or imported only while 2× the library fits (a
library up to roughly 1.5–2 GB here), and only 1× if the person has compared first (up to roughly 1.3 GB). The 1 GB run reached 3.1 GB and
worked; the 1.5 GB run crashed (below); a 2 GB library loads (2.0 GB) but could not be compared or imported against a same-size backup at all.
Which heap size kills a tab on a given device is unmeasured, and the iPad's limit is expected to be much lower.

### Design: a catalogue and an access layer, one for both decisions

**The access layer** (a new module, no storage change by itself) is the only code that touches records; the app, the engines and
D-025's staging all go through it:

```
library.catalogue()              → book headers + chapter summaries (no text)           O(books + chapters)
library.book(id)                 → one book with its chapters' text                      O(that book)
library.chapter(bookId, id)      → one chapter's text (from a byte-bounded LRU cache)    O(that chapter)
library.eachBook(fn)             → stream books one at a time (export, compare, verify)  O(one book)
library.put… / delete… / batch   → bounded transactions; the write path stays "save what changed"
library.open(dbName)             → which database: the active generation (D-025) or a staged one
```

**The catalogue.** A *header* per book: everything in today's book record (title, author, spine, cover, dates, goals, `sources`,
later `meta`) and a **summary per chapter**: `{id, title, words, len, fp}` (word count, character length, the fingerprint
`compare.js` already uses). It is **derived data**: it can always be rebuilt from the records, never the other way. Stored as
`meta` records keyed `cat:<bookId>`, written **in the same transaction** as the chapter write that changes it, so it cannot drift
within a build. **Books and chapters keep their current keys and values** — the layout of D-017/`store.js` does not change.

**Trust rule.** A stale catalogue must never cause a wrong *decision*. It may be used to display (counts, titles) and to **narrow**
a search (different `len`/`fp` ⇒ different); it is **never** used alone to declare two chapters identical, to skip a conflict, or to
verify a restore: those load the text. A build that does not maintain the catalogue (an older one) must not write chapters into a
library that has one, so the first build that writes `control.catalogue` also sets `control.schema:2`; older builds then refuse the
library exactly as in D-025 (`NewerSchemaError`, proven in `tests/design/anchor-switch.js`). **One schema bump, shared by D-025 and D-026;
no second storage redesign.**

**How the app keeps working while chapter text is absent.** `db.books[i].chapters[j]` becomes a stub `{id, title, words, len, fp}`
whose `content` is *not loaded*; opening a book calls `library.book(id)` and replaces its stubs with loaded chapters; leaving a book
unloads it when the cache is over budget. During the migration of the code, a development switch makes reading `content` of an
unloaded stub **throw**, so a missed site fails loudly in tests rather than writing an empty chapter (the dangerous failure here is
saving `''` over real text). The 29 `.content` sites are the whole inventory:
editor open/save and notes (`app.js` 1108–1137, 1491, 1924, 2016, 2045), word counting (305–322, 1436), import/sanitize (2554, 2622, 2680, 2822),
size estimates (4127), comparison previews (4395) — plus `compare.js`, `merge.js` and `backup.js`, which already take books, not libraries, at their API.

**Change detection without a whole-library snapshot.** `store.js` diffs the whole library against a snapshot of every record. Under
lazy loading it diffs only **loaded** books and chapters (string equality is a reference comparison for unchanged text, as now), plus an
explicit "dirty" set for anything an engine writes. The safety property D-017 relies on, *an in-place edit anywhere in the app is
noticed*, is kept for everything that is loaded, and nothing that is not loaded can have been edited.

**How D-025 uses the same layer.** Staging is `library.open(stagedDb)` + `batch(...)` fed by `eachBook` of the backup reader; verification
is `eachBook` of the staged database; the switch changes which database `library.open()` names; a staged generation is written **with its
catalogue**, so after activation the new library starts lazy with no extra step. The existing root library gets its catalogue in one of two
ways: an owner-approved *build catalogue* pass (additive derived records plus the schema bump, reversible by deleting `cat:*` and
restoring schema 1 because chapter records are unchanged), or, preferably, by being the source of a **staged copy** under D-025 (so the
conversion is verified and the original kept). Neither touches a chapter's text.

### Phases, with acceptance criteria

Criteria use this document's baselines (650 books, 9,177 chapters) and are checked at 0.5, 1 and 2 GB in the same harness, then on a
real device by the owner. Every phase must keep **all 23 suites green and a Backup all of the lazy library byte-identical to the eager one**
(the strongest regression check available), and adds its own browser suite.

| Phase | Content | Acceptance |
| --- | --- | --- |
| **L0 — stop parsing for the cards, and give memory back** (app only; no storage change) | Cards show the stored `lastTotalWords` and chapter count; a background pass (idle time, a few chapters at a time) refreshes counts and corrects stale ones. Closing a comparison or cancelling an import drops what it held (the report keeps summaries; "Save report" re-reads the file if it needs content). Nothing else changes | `DOMParser` calls during start-up: 9,177 → 0; start-up time at 0.5 / 1 / 2 GB: 5.3 / 8.6 / 15.6 s → ≤ 3.0 / 4.5 / 7.0 s (the measured parse share removed); card word counts equal the recount for 100% of books after the pass; heap after closing a comparison / cancelling an import returns within 10% of idle (today 2×); the existing compare/import suites pass |
| **L1 — catalogue read path** | Access layer; `cat:*` records; start-up reads the catalogue only; opening a book loads that book; **read-only** use: edits still write through today's save | Heap after start-up at the library view ≤ 100 MB at **all three sizes** (533 / 1,037 / 1,999 MB today); time to first card ≤ 1.5 s at all sizes; open a ~10 MB book ≤ 1.0 s; heap after closing it returns within 10% of idle; catalogue equals a rebuild from records for 100% of books; older-build refusal test; a stale catalogue entry never changes a compare/merge result (fault-injection test) |
| **L2 — lazy write path** | Dirty-set diff over loaded books; byte-bounded LRU (default 64 MB; lower on a small device); unload on leaving a book | One edit writes ≤ the chapter + header + catalogue entry + `control`; heap while editing = catalogue + loaded books + LRU, ≤ 150 MB at 2 GB; two-tab conflict, kill-during-save and quota-failure suites pass unchanged |
| **L3 — streaming engines** | Backup all reads from storage (`eachBook`), not from a resident library; Compare, Import preview and Merge plan work on summaries and load text only for previews and conflicts; restore/merge go through D-025 | Compare and Import preview of a **2 GB backup against a 2 GB library**: peak heap ≤ 600 MB (today ≈ 4 GB and ≈ 6 GB, not run); Backup all peak ≤ 300 MB; results (reports, plans, backups) identical to the eager engines on the existing fixtures |
| **L4 — optional** | Cover thumbnails kept in the header (full cover on demand); a persisted library-wide text index if whole-library search is wanted; moving images out of chapter text is **S4, separately gated** | Header size per book ≤ 25 KB with a 120 KB cover; search is a new feature, not part of this decision |

**Order.** L0 can start at once (it is low risk and removes the biggest start-up cost). D-025 P1 comes before any lazy write path.
L1 follows D-025 P2, so the real library's catalogue is built on a verified staged copy. L2/L3 then change who holds text, not what is
stored.

### What is not claimed

Brave/Windows and iPad memory, heap limits and timing are unmeasured; the 4 GB figure is an inference from V8 behaviour and the runs above, not
a device result. The owner's library has the owner-reported shape (649 books, 9,396 chapters, ~24 M words, 2,199 images); the synthetic
libraries copy only those counts and sizes, not the content, and the owner's chapter text may weigh differently (a real library may spend
more of its start-up on parsing text than on images). The `ERR_INVALID_URL` console line in the 1 GB run comes from the synthetic covers
being random base64 rather than valid images. No lazy code exists; every phase above is a proposal.

### D-026 addendum — L0 built and measured (2026-12-05)

**What was built** (commits `e74e3db`, then the hardening `2b1b94d`; app-only, no storage schema change, `lastTotalWords` was already stored):

* **No start-up parsing.** Library cards print the recorded `lastTotalWords` and the chapter count; a book with no usable count shows a
  placeholder ("…") instead of a guess.
* **A background recount.** After the shelf is on screen, in idle time (`requestIdleCallback`, timed slices where it is missing), one
  chapter at a time, only while the shelf shows, standing aside for any import, restore, merge or backup. A book is adopted only if its
  chapters are exactly the ones counted. Opening a book adopts its exact count at once (the chapter list already counts every chapter), so
  a first edit is measured against the right number.
* **It never writes.** See "Defect found in the first L0 commit" below: the corrected counts live in memory and reach storage with the
  next save a person causes. It changes only `lastTotalWords`; never `updatedAt`, `dailyProgress`, a chapter, or anything else.
* **Memory given back.** The word-count and sanitising caches are `WeakMap`s keyed by the chapter object. Compare keeps a content-free
  report (it is what "Save report" writes; the saved file is byte-identical to the engine's own report with content removed, apart from its
  timestamp) and drops both libraries when the dialog closes.

**Measured, before and after, same harness and session** (`tests/design/s3-footprint.js`, 650 books, 9,177 chapters; before = the tree at
`bf6eaf8`, after = the final L0 code; **headless Chromium on Linux, on-disk profile; not Brave/Windows, not the iPad**; one run each, so
differences of a few percent are noise). Times in seconds, heap after garbage collection in MB:

| | 0.5 GB before → after | 1 GB before → after | 2 GB before → after |
| --- | --- | --- | --- |
| **Start-up to first card** | 7.5 → **3.0** | 11.4 → **4.1** | 19.8 → **6.2** |
| `DOMParser` calls at the first card | 9,177 → **0** | 9,177 → **0** | 9,177 → **0** |
| Longest task at start-up | 4.8 → 0.46 | 7.5 → 0.88 | 13.9 → 1.5 |
| Start-up heap (peak / settled) | 577 / 533 → 551 / 532 | 1,082 / 1,037 → 1,061 / 1,037 | 2,047 / 1,999 → 2,021 / 1,998 |
| Background pass: duration · parses · long tasks · longest gap between frames | — → 6.3 s · 8,945 · **0** · **17 ms** | — → 9.9 s · 8,991 · **0** · **17 ms** | — → 15.4 s · 9,077 · **0** · **17 ms** |
| Heap after **closing Compare** | 1,063 → **539** | 2,072 → **1,037** | (not run) |
| Heap after **cancelling Import** | 1,590 → **534** | 3,103 → **1,037** | (not run) |
| Backup all (time, files) | 45.6 → 45.4 s, 5 | 105.1 → 104.5 s, 8 | 229.1 → 230.0 s, 16 |
| Compare · Import preview opening time | 26.4 → 27.2 s · 32.4 → 37.9 s | 29.7 → 30.1 s · 42.0 → 45.6 s | (not run) |
| Library search · open a book | unchanged (0.33 s · ~0.5 s) | unchanged | unchanged |

(The pass parses 8,945–9,077 rather than 9,177 chapters because empty chapters are not parsed. The earlier table in this document gives
5.3 / 8.6 / 15.6 s for the start-up of the baseline; this session's baseline runs were 7.5 / 11.4 / 19.8 s on a busier machine, which is why
before and after are quoted from the same session.) Acceptance for L0 as written above: start-up ≤ 3.0 / 4.5 / 7.0 s **met** (3.0 is
at the line, not under it); `DOMParser` 9,177 → 0 **met**; counts equal the recount for 100% of books after the pass **met** (checked from
the backups by an independent recount: 0 books wrong at every size); heap within 10% of idle after Compare closes and Import is cancelled
**met** at 0.5 and 1 GB (the 2 GB compare/import were not run; they need ~4–6 GB); existing suites **pass** (below). The `ERR_INVALID_URL`
console line at 1 and 2 GB is in the baseline too (the synthetic covers are random base64).

**Backups are equivalent apart from explained corrections** (`tests/design/backup-diff.js`: every book hashed with `lastTotalWords`
removed; counts checked against an independent recount). At 0.5 / 1 / 2 GB, Backup all before and after contain the same 650 books; **649
differ only in `lastTotalWords`** (all 649 were stale in the synthetic shape, which records 0) and every new count equals the recount.
**One book differs otherwise: the one the harness deliberately edits in both runs**, and only in `updatedAt` (a real edit moves it) and
`dailyProgress`. There the baseline credited **37,588 / 36,001 / 36,022 words as "written today" for one typed character** (the stale
count made the whole book look new) and the new build credits **0**. That is the daily-progress defect L0 fixes as a side effect, not a
loss. No other field of any book differs.

**Daily progress and history, validated** (`tests/browser/l0-progress.browser.js`, 20 checks; it is the executable answer to the owner's
five questions): stale or inflated counts are corrected with **storage byte-for-byte unchanged** (no `updatedAt`, `dailyProgress` or chapter
touched); an imported book is stored with its exact count and **no progress**; typing three words in a book whose stored count was 0
credits **exactly 3** (also when the book is opened before the pass has run) and earlier days are untouched; replacing 12 words with 1
credits nothing; a book nobody wrote in is unchanged; two tabs, on both storages, behave as below.

**Defect found in the first L0 commit, and fixed** (`2b1b94d`). `e74e3db` saved its corrections at the end of the pass. Validating "a
background correction cannot overwrite another tab's edit" showed that in the **original storage** (a blind whole-library put) an idle tab
holding an older copy **erased another tab's edit** (reproduced against `e74e3db`: `l0-progress.browser.js` section 4 fails there and
passes now), and in the new storage the write moved the library's generation so another tab's next real edit could be refused over
housekeeping it did not cause. The pass now **never writes**. Cost: a library that is only *read* keeps its stale counts on disk and
recounts at each start in idle time (≈ 6–15 s of background work at 0.5–2 GB, invisible to the person); the corrections persist with the
next save any edit causes. That save writes the corrected book records once (observed in the 1 GB and 2 GB runs: the first puts of the
first edit were book headers, one of them 120 KB because it embeds a cover). **Measured at 1 GB** (one run each; headless Chromium): the first
edit after start-up wrote **652 records / 11.2 MB in about 0.2 s** (every book header whose count changed, covers included, plus the chapter and
`control`) instead of 3 records / 25 KB; every later edit is back to 3 records. The time until the page said "Saved" was ≈ 0.74 s in both
builds, but that status is not a true measure of transaction completion, so **the cost of that one larger save on a device is unmeasured**. On
a real library whose 650 headers carry larger covers the figure will be larger; this is one more reason for D-026 L1's catalogue.

**Cause of the memory retained after Compare and after cancelling an import** (found with heap-snapshot retainer paths on a 40-book,
35 MB library, `tests/design/retention.js`; not guessed): (1) **Compare**: `lastReport`, kept so "Save report" works, held both libraries'
chapter text (≈ 30 MB of 35); (2) **cancelled import**: `wordCountCache` (and `cleanCache`), keyed by *chapter id* and never evicted, held
every throwaway chapter the import minted, ≈ 26 MB of 35 — the first diagnosis (the pending import) was wrong, the import itself was released.
After the fix the same library retained +0.3 MB after closing Compare and +0.4 MB after cancelling Import. At 0.5 and 1 GB the table above
confirms it. **Not claimed:** that nothing else ever retains memory (only these two paths were examined), or anything about 2 GB
compare/import, or other browsers.

**Known limitations.** (1) The pass is not instant and a stale count on the shelf is shown until it corrects (it corrects the book you
open at once). (2) Stored counts of a read-only library stay stale; backups and the shelf are corrected in memory. (3) Whole-library
operations in the original storage still replace the whole library and a stale tab's *real* edit still overwrites in that storage (unchanged,
pre-existing; only the new background write was removed). (4) 2 GB Compare/Import were not run. (5) Real-device behaviour and timings are
unmeasured; the gate for L1 includes a real-device check.

**Regression:** all 25 suites green on the final code (23 original + `l0.browser.js` 30 checks + `l0-progress.browser.js` 20 checks); the
existing `storage-v2.browser.js` needed no change; `backup.browser.js` gained one wait (for the pass to finish before it takes its
"storage untouched" baseline), which the hardening made unnecessary but harmless. L1 has not been started.

---

## D-025 · PROPOSAL (not built): safe restore, merge and consolidation of very large libraries — staged generations with one small atomic switch — 2026-12-05

**Status: direction (option F) approved by the owner 2026-12-05 as architecture only; P1 IMPLEMENTED (see the addendum at the end of this decision); P2 and later are NOT approved. Nothing activates, migrates, deletes or replaces any library; the backup format is unchanged.** Written before
any implementation, as the owner asked. It extends D-024's "staged restore" sketch and resolves the question it left open
(§"Restore architecture, and its honest limit"). The prototype and measurements below are in `tests/design/` and are **not** part
of the app or of `run-all`.

### Why now

Owner-reported (not verified by the assistant; see [DEVICE_TEST_RESULTS.md Run 4](DEVICE_TEST_RESULTS.md)): Brave/Windows produced
five-part and then nine-part backups over 1 GB; the library is **649 books, 9,396 chapters, about 24.4 million words, 2,199 images**
and will grow to several gigabytes. Backup is therefore solved in the sense D-024 intended; **restoring or merging into a large
existing library is not**:

| Today | Consequence at this size |
| --- | --- |
| **Restore over a nonempty library** (`commitBooks`) is **one** IndexedDB transaction over every record | Refused by one Chromium build at ~640 MB (`InvalidBlob` / `QuotaExceededError`, D-024 addendum). Fails safe ("nothing changed"), but the operation is simply unavailable for the owner's library |
| **Merge** is the same single transaction | Same |
| **Additions** are batched (≤96 MB) but **not atomic**: a failure leaves the first batches saved | Partial result on failure; the message says so, the person must reason about it |
| The app holds the **whole** library (and a per-record snapshot) in memory, plus the incoming backup's books | About 2 GB of heap for a 1 GB library on the new storage, plus the backup being compared: 2–3× the data (D-024) |
| Recovery from an **interrupted** restore | Only the recovery file the person saved; nothing in the storage says an operation was in flight |

### Requirements (the owner's list, made testable)

R1 bounded memory (about one book plus one batch, independent of library size) · R2 no transaction larger than a fixed budget
(default 48 MB, never above 96 MB) · R3 the active library is never visible half-replaced, in this tab or after a crash · R4 the new
data is verified **from what was actually stored**, before it can become active · R5 cancel at any moment before activation changes
nothing · R6 a killed tab/browser/OS at any moment leaves either exactly the old library or exactly the new one, and the next start
says what was left · R7 ids, metadata, formatting, images, covers, footnotes and `sources` survive exactly as they do today (backup books pass the
existing `sanitizeBook(keepIds)` whitelist and nothing else; books copied forward from the active library are moved verbatim, not
re-sanitized, so a field the whitelist does not know survives a merge) · R8 a second tab or a stale tab cannot write
into, or silently lose work to, an operation · R9 **explicit owner approval before the current library is replaced, and again
before any of it is deleted** · R10 every existing backup (v1, bare array, single book, with or without the D-024 trailer) still
restores · R11 nothing is deleted or deduplicated automatically.

### Options considered

| | Idea | Verdict against R1–R11 |
| --- | --- | --- |
| **A. Status quo** | One transaction | Fails R2 for this library. Kept only for small ones |
| **B. Orphan-first additions** | Write new books' records (invisible: `load()` already ignores records nothing refers to) in bounded transactions; then ONE small transaction updates the library record and `control.gen` | Atomic and cheap for **additions**; no schema change; copies nothing existing. **Cannot replace** a record that already exists (the same key would be overwritten before the switch). Good fast path (phase P4) |
| **C. Journaled in-place batches** | Save each overwritten record into an undo log, then overwrite in batches | Bounded and no 2× disk, but the library is **visibly mixed** during the operation (R3 fails), recovery means replaying a log, and a bug in the undo path destroys the only copy. Rejected for restore; the highest-risk shape for irreplaceable data |
| **D. Staging store, then copy into the active stores** | Verify in a side store, then copy | The copy is the same huge write, or a long non-atomic one (R2/R3). Rejected |
| **E. Generations as key prefixes in one database** | Keys `[gen, …]`; `control.active` is the switch | One-transaction switch, no second database. But **every key changes**: a schema bump, a re-key of the existing 1 GB library before first use (the migration D-017 forbids without approval), and old and new data interleaved in one store. Measured delete cost is fine (below), so it is rejected on **compatibility**, not speed |
| **F. Generations as separate IndexedDB databases** (proposed) | Build the new library in its own database `rebelArchives2-g<id>`; the long-lived database `rebelArchives2` stays as the **anchor** whose `control` record names the active generation; activation is one small transaction on the anchor | R1–R11 all satisfiable (below). **The existing library is not migrated or rewritten at all**; the existing records, keys and code paths stay as they are. Costs: temporary ≈2× disk; a two-transaction window on the second and later switches (handled below) |
| **G. Per-book revisions (copy-on-write, sharing unchanged books)** | New generation stores only changed books; the catalogue says which generation each book lives in | Best disk use (merge of ten books into 1 GB costs ten books). Needs the catalogue indirection of D-026 and cross-generation reads. **Deferred (P5)**: designed-for, not built first |

### Decision (proposed): option F, with B as the fast path for pure additions, and G as the long-term evolution

**1. The anchor and the pointer.** `rebelArchives2` is never renamed, deleted or re-keyed. Today its `meta/control` is
`{schema:1, gen, updatedAt}`. After an approved activation it becomes
`{schema:2, gen:+1, active:"rebelArchives2-g<id>", previous:"rebelArchives2", updatedAt, op:null}`. **Schema 2 is the safety
mechanism for older builds**: `storage-v2.js` already refuses any `control.schema > 1` with `NewerSchemaError`, in `load()` and in every
`save()`, so a cached older build, an older tab, or another device on an old build **cannot open or write the superseded library** —
verified against the real, unchanged module (`tests/design/anchor-switch.js`: a tab that loaded before the switch is refused with
`NewerSchemaError` on its next save; an unchanged build loading afterwards is refused; the old records are untouched).
A generation database has the same layout as today's (`meta`, `books`, `chapters`; same keys; same `control` with its own
`gen`), so `store.js` and the whole save path work on it **unchanged**; only *which database name is opened* changes.

**2. The operation, in order** (every write bounded; every step restartable or discardable):

0. *Preflight.* Storage is the new storage; no other operation is recorded in the anchor (`op` is empty or stale); the storage
   estimate (`navigator.storage.estimate()`) shows room for the new generation plus 10% (the dialog says plainly that the browser's
   estimate is advisory); ask for persistent storage (`navigator.storage.persist()`) and say if refused. If there is not room: say so
   and offer the lean choices (additions only; restore selected books; download-and-delete-previous first), never start.
1. *Plan, read-only.* The D-024 reader checks the set (complete, no mixed sets, every checksum) and builds a per-book plan
   (ids, titles, chapter counts, bytes, words, checksum status) without holding books. This **replaces** today's import preview for this path, which holds the backup's books next to the library (2×; D-026 table) and is what
   crashed the tab at 1.5 GB. For a merge, the existing `merge.js` plan is
   computed over **summaries** first (D-026 catalogue) and loads chapter text only for the previews the person opens.
2. **Approval 1 — replace.** One dialog, in words: what will be created (N books, M chapters, X GB, about Y minutes), that the
   **current library stays untouched and active** until Approval 2, that nothing is deleted, and the existing recovery-file gate
   (D-024 writer, "I have checked the file is saved") unless the person has already saved one for this exact state.
3. *Stage.* Record `op:{id, kind, phase:"staging", db, started, tab, source set id}` in the anchor (one tiny transaction), create the
   generation database, and write books in order: each book's record and its chapter records in transactions of ≤48 MB; unchanged
   books for a merge are **copied verbatim** from the active generation one book at a time (read a book, write a book). Memory is one
   book plus one batch. The generation's own `meta/library` and `meta/control` are written **last**: a generation without its
   `control` is by definition incomplete.
4. *Verify from storage.* Walk the staged generation with cursors, one book at a time: re-read every record, recompute each
   book's SHA-256 over the same bytes the D-024 writer would produce, compare with the trailer (restore) or with the checksum
   taken while copying (merge's unchanged books), check every chapter id listed by a book exists and nothing is orphaned, and check
   totals. **Not trusting the write path to judge itself** is the point (D-024 §6 for files; here for IndexedDB).
5. **Approval 2 — activate.** A report from step 4 (counts, bytes, "every checksum matched", what differs from the current library
   by title and count) and the choices: *Activate*, *Keep it staged and decide later*, *Discard*. States that the **previous library
   is kept** and how to return to it.
6. *Activate.* Re-read the anchor and the active generation's `control.gen`: if either moved since the plan (an edit in any tab
   after staging began), **refuse** and say so; no edit is ever overwritten. First switch (anchor is the active generation): **one
   transaction** on the anchor's `control` (pointer + `gen+1` + `schema:2`), which is also the retire marker for stale tabs.
   Later switches (active generation is `g<n>`): transaction **A** writes a retire marker into `g<n>`'s `control` (`gen+1`, schema 2,
   `retiredTo`), transaction **B** moves the pointer on the anchor. Crash between A and B leaves a library nothing can write to while
   the pointer still names it: the next start detects it and offers *Finish activating* or *Keep the previous library* (undo A);
   both are one small transaction and no data is involved.
7. *Reload* the app onto the new generation, so every piece of in-memory state is rebuilt from what is stored; if opening fails,
   *Return to the previous library* is offered immediately.
8. *Previous generation.* Kept, listed in a Storage panel (size, date, source, "created by restore of …"), with *Return to it*
   (one switch, as above) and **Approval 3 — delete**: separate, typed confirmation, states the size and that the only other copy is
   whatever backup files the person holds; implemented as `deleteDatabase` for a generation, or clearing the `books`/`chapters`
   stores of the anchor (the anchor itself is never deleted: it is the pointer). Never automatic; never triggered by quota pressure
   (the panel warns instead).

**3. Crash recovery and interrupted operations.** At every start, before the library is drawn, the app reads the anchor's `control`
and lists the generation databases (`indexedDB.databases()`, already required by the new storage). It then knows exactly one of:

| Found | Meaning | What the person is shown |
| --- | --- | --- |
| no `op`, one active generation | normal | nothing |
| `op.phase:"staging"`, generation incomplete | killed while staging; active library untouched | "An unfinished restore was found (X GB). Your library is as it was. [Discard it] [Keep it]" |
| generation complete (has `control`), not activated | killed or left after staging or verifying | "A copy is ready but was never activated. [Verify and review] [Discard]" |
| pointer and retire marker disagree (steps 6A/6B) | killed while activating | "Activation was interrupted. [Finish] [Keep the previous library]" |
| a generation database nothing refers to | leftover | listed with size; [Discard] |

Nothing here deletes by itself, and none of it blocks reading or editing the active library. **Measured** (SIGKILL of the whole
browser, 1 GB library, on-disk profile): killed mid-staging → active generation re-verified intact (650 books, 9,177 chapters, 0 bad),
the registry still named the staging database, which held 321 of 650 books and no `control`; killed after staging completed → staged
generation present with its `control`, active still the old one; the leftover was discarded in 0.6 s.

**4. Cancellation.** Before Approval 2: close the staging database and `deleteDatabase` it; clear `op`. The active library is never
involved. After activation: *Return to the previous library*, unless the person has approved deletion.

**5. Concurrent edits and stale tabs.** (a) One operation at a time: `op` in the anchor, with the opener's tab id and a heartbeat;
a stale `op` (no heartbeat for 10 minutes) is shown, not silently taken over. (b) The initiating tab is modal for the duration
(no editing). (c) Other tabs may keep editing during staging: those edits bump the active generation's `gen`, and **activation then
refuses** (step 6) rather than lose them; the person chooses to discard and redo. (d) After activation, every other tab's next save is
refused (`NewerSchemaError`/`ConflictError`, existing mechanism, proven by `anchor-switch.js`) and a `BroadcastChannel` message asks
them to reload. (e) A tab on an older build is refused outright (schema 2).

**6. Migration implications.** No migration. The first activation is the only moment the anchor's `control` changes
(schema 1 → 2), and it happens only after Approval 2. Rollout order protects every device: **P1 ships the reader** (understands
`active`, `retired`, schema 2; never writes them) and soaks, **then** P2 enables writing. A build from before P1 refuses a schema-2
anchor instead of showing a stale library. Backup format, `sanitizeBook()` (the whitelist is unchanged by this decision), `store.js`
record layout and the original storage (`rebelArchives`, never touched) are unchanged. The same machinery is how a *future* S2
(migrating a library from the original storage) could be staged and verified before switching, which is why it is designed as a
generic "stage a verified copy, then switch", but S2 remains gated and **is not started or approved by this proposal**.

### Evaluation of the generation design

**Measured here** (`tests/design/d025-prototype.js`, headless Chromium on Linux, on-disk profile, raw IndexedDB with the same record
layout, synthetic libraries of **650 books and about 9,000 chapters** at each size, text chapters of ~16 KB plus embedded images of
~380 KB, bounded transactions of ≤48 MB; the staged library is a different library of the same size, generated and written book by
book so nothing holds the library). **Not a device result; Brave/Windows and iPad are unmeasured.**

| Measured step (JS heap = renderer heap only; browser-process memory was not measured) | 0.5 GB | 1 GB | 2 GB |
| --- | --- | --- | --- |
| Active library written (the "before" state), 48 MB transactions | 537 MB, 9.1 s, 12 tx | 1,042 MB, 16.5 s, 23 tx | 2,004 MB, 33.9 s, 44 tx |
| **Stage a second library of the same size** into its own database | 525 MB, **8.6 s**, 12 tx | 1,014 MB, **17.1 s**, 22 tx | 2,019 MB, **33.9 s**, 44 tx |
| Peak JS heap while staging | 190 MB | 161 MB | 223 MB |
| **Verify** it from storage, book by book (re-read, re-hash with SHA-256, compare with the expected value) | 3.8 s, 650 books, 9,016 chapters, **0 bad**, heap 184 MB | 7.6 s, **0 bad**, heap 156 MB | 11.7 s, **0 bad**, heap 205 MB |
| **Switch** the pointer (one transaction on a small record) | 2.9 ms | 0.9 ms | 0.6 ms |
| Open the new active library, **catalogue only** (library record, 650 book records, 9,016 chapter keys) | 185 ms, 33 MB | 153 ms, 19 MB | 124 ms, 31 MB |
| Disk, one generation → two generations | 439 → 869 MB (**1.98×**) | 956 → 1,882 MB (**1.97×**) | 1,936 → 3,888 MB (**2.01×**) |
| **Delete** the old generation (`deleteDatabase`) | 34 ms; disk 478 MB after 60 s | 722 ms; 973 MB after 60 s | 1.6 s; 1,985 MB after 60 s |

Crash behaviour, 1 GB library, **`SIGKILL` of the whole browser process**, then the same profile reopened:

| Killed… | Found after restart | Active library | Cleanup |
| --- | --- | --- | --- |
| 9 s into staging | the registry still named the staging database, which held 321 of 650 books, 4,614 chapters and **no** `control` record | 650 books, 9,177 chapters, **0 bad** (re-verified, 7.0 s) | discard 0.2 s |
| after staging finished, before any switch | staging database complete **with** its `control` record, still not active | unchanged | discard 0.6 s |

Alternative E for comparison (generations as key prefixes in one database, 1 GB): two generations written in 13.7 s and 13.3 s; removing
generation 1 by key range took **1.6 s in 55 transactions** and the disk was given back within about 3 s.

Reading it:

* **Memory is bounded and independent of size**: the renderer's JS heap peaked at 0.16–0.24 GB in every run, for 0.5, 1 and 2 GB libraries (browser-process memory for IndexedDB was not measured),
  because nothing holds more than one book and one batch (R1).
* **Time is modest**: about 17 s to stage 1 GB, 8 s to verify it from storage. Even a full copy-forward merge of a 1 GB library is
  seconds-to-a-minute of work, so copying unchanged books is affordable in time; **the real price is disk**.
* **Disk is the cost**: while two generations exist the origin holds ≈ **1.97–2.0×** the library (0.96 → 1.88 GB for 1 GB of data on
  disk; text compresses, images do not). It returns when the previous generation is deleted (`deleteDatabase` of a 1 GB generation
  took 0.7 s; the disk had been given back when measured 60 s later, the exact moment was not resolved). Browser quotas are per origin and vary by device (10 GB in this
  container; **unknown on Brave/Windows and the iPad**). At several gigabytes a device may have room for one copy and not two,
  which is why preflight exists, why "return to previous" is not a substitute for the downloaded backup, and why option G is the
  designed escape (P5).
* **The switch is small**: <3 ms, one transaction; there is no huge transaction anywhere.
* **Option E (key prefixes) is not slower**: deleting a 1 GB generation by key range took 1.6 s in 55 transactions and the disk was
  given back within seconds, so E is rejected only for compatibility (it re-keys the existing library).
* **What this does not show:** the real `storage-v2.js` save path writing into a generation database (its code is unchanged and
  parameterised only by database name, but that is P1's first test, not a measured fact); the app's own memory while it holds a
  resident 1 GB library (≈2 GB, measured in D-026's table), which the staging runs *beside*; real-device quota, speed or kill behaviour.

### Phased plan, with acceptance criteria

Each phase is independently shippable, gated by the owner, and leaves the previous behaviour intact.

| Phase | Content | Acceptance (all measured on synthetic data, 0.5 / 1 / 2 GB, 650 books, ≥9,000 chapters unless stated) |
| --- | --- | --- |
| **P0** | This decision, prototype, measurements | Done here; owner review |
| **P1 — reader & instruments, no behaviour change** | `storage-v2.js` takes a database name; reads anchor `active/retired`; refuses/handles schema 2 as described; lists generations, leftovers and `op`; quota preflight; operation lock; **never writes** schema 2 | Existing 23 suites unchanged and green; a test build that writes schema 2 is refused by the current build (done in prototype) and opened by the new one; fault injection: every leftover state in the table above is detected; heap/time unchanged on a 1 GB load |
| **P2 — staged Restore (replace), behind `?staged=1`** | Stage, verify-from-storage, two approvals, activation, previous-generation panel, return, delete | At 0.5 / 1 / 2 GB: peak heap ≤ 0.5 GB above idle; no transaction > 96 MB (instrumented); 100% of books verified from storage; SIGKILL at **every** step boundary and at 10 random points inside staging leaves the old library and a correct recovery prompt; cancel at each phase leaves no database behind; a one-byte change made in a staged record is caught by step 4; an edit in a second tab after staging began refuses activation; older-build tab refused after activation; restore of v1 / bare array / single book / trailer-less / damaged files still behaves as today; **owner real-device test on a second profile before the real library** |
| **P3 — staged Merge** | Copy-forward + changes through the same stage/verify/switch | Same as P2 plus: merged result identical to today's in-memory merge for the existing engine tests (198 quick checks) on small libraries; unchanged books bit-identical |
| **P4 — atomic additions (option B)** | Import/auto-import/restore-into-empty write invisible records first, then one catalogue transaction | A failure or kill at any batch leaves no partial books visible; leftovers detected and discardable; no extra disk beyond the additions |
| **P5 — shared generations (option G)** | Catalogue indirection so unchanged books are not copied | Only if P2/P3 disk cost proves too high on a real device. Merge of 10 books into 2 GB writes ≈10 books |

### Decisions requested from the owner

1. Approve **F** as the direction (Approval-1/2/3 gates, previous generation kept until deleted, schema 2 anchor), or choose another.
2. Approve **P1 only** to start (no behaviour change, no schema writes).
3. Confirm the **disk trade-off**: temporary ≈2× disk during a restore, and until previous-library deletion. If the real device cannot
   afford that, P5 moves up.
4. State whether a **second profile/device** is available for the P2 real-device test (the plan assumes the first real run is not on
   the working library).

### What is not claimed

Nothing in this proposal has run on Brave/Windows or an iPad. The prototype uses raw IndexedDB with the new storage's layout and
does not exercise `storage-v2.js` writes into a generation database. The owner's 5- and 9-part backups are owner-reported;
restoring them has not been attempted by anyone. Quotas, eviction and kill behaviour on real devices are unknown.

### D-025 addendum — P1 built and tested (2026-12-05)

**Approval, as given:** option F as architectural direction; ≈2× temporary storage accepted only if available storage is checked before
staging, estimates are labelled advisory, insufficient storage causes a safe refusal, previous generations are never deleted
automatically and downloaded recovery backups stay independent of browser storage. It does **not** authorise activation, migration,
deletion or replacement of any existing library, and P2 is not approved. **P1 may not activate a generation, write schema 2 into an
existing user library, migrate existing records or change normal library behaviour.**

**What P1 is** (commit `c0dac20`; app files `js/store.js`, `js/storage-v2.js`, new `js/generations.js`, one notice in
`js/app.js`; `CACHE_VERSION` v33):

* `storage-v2.js` takes a database name (`anchor`, `target`, `createIfMissing`); `openDatabase(name, {create:false})` opens a database
  only if it exists, by aborting the version-change that would have created it, so **looking never creates**; `readHeader`; a
  pointer-following reader: an anchor whose `control` is `{schema:2, active:"<generation>"}` makes this build open that generation, a build
  from before P1 refuses it (`NewerSchemaError`, tested against the real `bf6eaf8` build); a generation is opened only if it exists,
  has its `library` and `control` records, and is not marked `retiredTo`. Every save judges the `control` record it reads **inside its own
  transaction** and refuses (`NewerSchemaError`, `RetiredError`, `ConflictError`); it **preserves every control field it did not mean to
  change**, and for today's schema-1 libraries it writes exactly the same `{schema, gen, updatedAt}` as before. Nothing in the app writes
  a pointer or `retiredTo`.
* `generations.js`: `inspect()` (what databases exist beside the anchor, what each is, what an unfinished operation left, in the plain
  words D-025 §3 promised, every finding labelled "nothing was changed"); `acquire()` (the operation lock); `estimate()`/`preflight()`
  (storage room, always labelled advisory; unknown is "ask", never a guess); `requestPersistence()` (never called in P1).
* `store.js`: **unloaded-chapter stand-ins** for D-026's catalogue: an object that throws when its text is read, is never written
  implicitly, is refused if changed (`unloaded-changed`), and cannot be serialised into a backup as an empty chapter.
* The app reads (`inspect()`) at start-up on the new storage and, only if an earlier operation did not finish, shows one dismissible
  sentence. It deletes nothing and offers no button.
* **Test-only** `tests/lib/activation-reference.js` is the switch protocol below, so it can be proven against the real module. It is not
  published and nothing in the app calls it.

**The switch protocol, so that no write can slip between the last check and the switch.** The property that matters: the final
check ("has the library changed since the copy was verified?") and the write that makes every other tab refuse to save are **the same
IndexedDB transaction**. IndexedDB runs read-write transactions that share an object store one after another, so no save can be
interleaved between a check and the write in the same transaction; every earlier check is advisory, this is the guarantee.
*First switch* (the library is the anchor itself): one transaction on the anchor reads `control` and the operation record and, only if
`control.gen` equals the generation the copy was verified against, no pointer is set and the operation record is still this operation's,
writes `{schema:2, gen+1, active, previous}`. *Later switch* (the library is a generation): transaction **A** on that generation does the
same check against its `control.gen` and writes the retire marker `retiredTo` (`gen+1`), after which nothing can write there and
nothing written before A was missed; transaction **B** on the anchor moves the pointer, checking inside it that the pointer still names the
retired library and the operation record is still ours. A crash between A and B is a state the reader and `inspect()` recognise
(read-only, "interrupted", with *Finish* or *Keep the previous library* = remove the marker in one small transaction). Unloaded content
cannot be affected: the switch does not read or write chapters, and a library of stand-ins refuses to save a changed stand-in. **Not a
claim about P2's code, which does not exist; a claim about the protocol and the reference.**

**One deliberate difference from §2/§5:** the operation record is its **own key `meta/op`** in the anchor, not a field of `control`.
Writing it does not move `control.gen`, so taking the lock can never make another tab's ordinary save conflict; the lock stops
*operations*, and activation (not editing) is what refuses when someone edited meanwhile (§5c, unchanged). Stale handling as §5a: a record
with no heartbeat for 10 minutes, or whose Web Lock (`rebel-archives-op:<id>`, held for the life of the holder's page where the browser
has Web Locks) is gone, is **shown as abandoned and refused**; it is replaced only by an explicit take-over naming that record's id.

**Tests** (`tests/generations.test.js`, `tests/store.test.js`, `tests/browser/generations.browser.js`; isolated synthetic databases whose
names cannot collide with a library; **headless Chromium on Linux**; the SIGKILL and older-build cases run a real browser process / a real
`git archive bf6eaf8` build):

| Required test | Result |
| --- | --- |
| Concurrent edit between activation validation and the activation transaction | **Activation refuses** (`library-changed`, found gen 2, verified at 1); the pointer is not set, the edit is intact, the staged copy is kept. **Counterexample kept as a test**: checking in one transaction and switching in another **loses** the edit (it ends up only in the superseded library) — why the check is inside the write |
| …at the same instant (save in tab A, activation in tab B) | **30 races, varied start offsets (split in the run recorded; it varies between runs): 5 ended "edit saved, activation refused", 25 "activated, the save refused"; 0 lost edits, 0 both, 0 neither** |
| Two tabs acquiring the lock simultaneously | **30 simultaneous attempts: exactly one winner every time**, the loser told who holds it (19 / 11 split) |
| Stale tabs saving | A tab that loaded the library before a switch is refused (`RetiredError`) with a plain message and writes nothing into the superseded library; a tab bound to a generation after its retire marker likewise; a read-only (interrupted) library is readable and refuses writes; a no-op save from a stale tab writes nothing (so it cannot harm) |
| Interrupted operations | **SIGKILL of the whole browser**, mid-staging (2 of 91 books written, no `control`) and after staging finished but before any switch: reopening shows the library exactly as it was, the operation as abandoned, the copy as incomplete / complete-not-active, **nothing deleted**, a plain sentence in the app, normal editing and saving; a new operation is refused until the abandoned one is explicitly taken over |
| Insufficient storage | Estimate injected at 50 MB free vs 400 MB needed: refused **before anything is created** (no database, no operation record); 10 MB allowed; a failing estimate is "ask"; 0.5 GB vs 2 GB refused with the advisory wording |
| Missing or incomplete generation databases | A pointer to a missing database → `MissingGenerationError` ("nothing has been changed or deleted"), the database is **not created by looking**, the pointer untouched; a generation with books but no `library`/`control` → `IncompleteGenerationError` |
| Older app versions meeting newer schemas | The real `bf6eaf8` build opened after a switch shows "could not be opened… newer version… Nothing has been changed or deleted" and **no** library; its already-open tab is refused on save ("Not saved") and writes nothing into the superseded library; storage format 3 is refused by this build; schema 2 without a pointer is reported as damaged; a generation with a newer layout is refused |
| Preservation of unloaded chapter content | A header edit on a book whose chapters are stand-ins writes the book record and `control` only; every stored chapter is **byte-for-byte unchanged**; changing a stand-in is refused and writes nothing; deleting such a book deletes its records without reading them; a stand-in cannot be serialised into a backup |
| Real storage module against a generation database | A whole library saved into a generation and read back **byte-for-byte equal** (unknown fields, covers, notes, hostile markup, key order); an edit writes one chapter + `control`; two tabs on one generation conflict as ever; the anchor is not created by working on a generation |

Counts: `store.test.js` 88, `generations.test.js` 39, `generations.browser.js` 102 checks, all passing. **Full regression with P1: 27 suites, all green.** **Start-up with P1 vs L0 alone, 1 GB:** 3.7 s → 4.0 s, settled
heap 1,037 → 1,037 MB, `DOMParser` calls at the first card 0 → 0 (one run each; the difference is inside the run-to-run noise seen
elsewhere in these tables); the baseline in the same session was 10.9 s and 1,037 MB. P1 adds no measurable start-up cost and no memory.

**Newly discovered limitations.** (1) **The original storage has no conflict detection at all** (a blind whole-library put); everything
D-025 guarantees applies to the **new storage only**, and anything automatic that writes in the original storage can overwrite another
tab (this is how the first L0 commit lost an edit; see D-026's addendum). (2) The ownership of "who is alive" depends on Web Locks
(`navigator.locks.query`), tested only in Chromium; without it a heartbeat alone decides, with the 10-minute threshold, and background tabs
throttle timers, so a long-idle but healthy holder can be shown as abandoned (it is shown, never taken over). (3) `navigator.storage.estimate()`
is the only room signal and is advisory; it varies by browser and may be coarse or unavailable (Safari, private modes); `persist()` is
not called in P1, so whether a browser would evict is not addressed. (4) A refused stale tab keeps its unsaved text open but the person must
copy it out (Backup all) — existing behaviour, not improved. (5) `indexedDB.databases()` is required for finding leftovers; where it is
missing, only the databases the anchor names are looked at. (6) Nothing here was run in Brave/Windows or on the iPad.

**Real-device test (not yet):** a dedicated Brave test profile on the Windows laptop, never the existing research library. Precise
instructions are given when P2 reaches a stage worth testing on a device; P1 has no behaviour to test there beyond "the app still opens
and edits as before", which the owner can confirm on the next ordinary use.

**Not claimed:** nothing about activation in a real library (none exists), about P2's staging UI, about quota or eviction on real devices,
or about any browser other than headless Chromium on Linux.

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
