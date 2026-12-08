# Proposal: "Saved" only after the IndexedDB transaction completes

**Status: IMPLEMENTED (2026-12-06) after the baseline was returned and the owner said to continue. Suite S1–S12: 33 failures on the unfixed code (§5.1), 119 passed / 0 failed on the fixed code (§5.2).** Proposal written 2026-12-06 at the owner's request; suite approved the same day. Decision record:
[D-029](DECISIONS.md). Separately scoped from D-025 P2, the launcher and every storage change: it touches the status label's logic in `js/app.js`
and nothing in the storage layer.

## 1. What was found (observation, measured in P2)

`tests/design/first-edit.js` timed every read-write transaction from its creation to its own `complete` event and recorded every text the status
label showed. With the app's own code, on both storages:

| Moment after the keystroke | Label | Transaction |
| --- | --- | --- |
| ~3 ms | "Saving…" | — |
| ~725–740 ms (the 700 ms debounce) | **"Saved"** | **just opened** |
| +4–13 ms later (ordinary edit) | "Saved" | completes |
| +200–390 ms later (first save after a recount: 652 records, 11 MB) | "Saved" | completes |

So the label is optimistic by exactly the duration of the write. A failure is reported *afterwards* as "Not saved" plus an alert, so nothing is lost silently, but for that
interval the app says something it does not yet know. It breaks the rule in CLAUDE.md ("report a save as successful only when the IndexedDB transaction's `oncomplete`
has fired"), which the storage layer already obeys (`save()` resolves from `oncomplete`; `idbPut` and `storage-v2` both).

## 2. Cause (from reading the code, `js/app.js`)

* `flushSave()` calls `commitEdits()` (which copies the editor into the in-memory library, clears `dirty`, and **queues** a write through `persist()`), then in a `finally` block
  **unconditionally** sets "Saved" — before the queued write has even started.
* `selectChapter()` also sets "Saved" (opening a chapter), again without asking whether a write is queued, running, or failed-and-unretried.
* `persist()` sets the label only on the *recovery* path (`storageFailed` was true) and never says "Saving…" itself, so every non-editor change that goes through it
  (add / rename / delete chapter, move, delete book…) leaves whatever label was there.
* `persist()` collapses rapid edits into one waiting write and chains writes in order (`writeChain`), so "a write finished" does **not** mean "everything is saved": a newer
  edit may have been committed to memory, or typed, while the previous write ran.
* A write held behind a staged restore (`stagedHold`) or behind a slow earlier write should read "Saving…", not "Saved".

## 3. Proposed change (small, UI-logic only)

One explicit idea: **the label is a function of three facts, and "Saved" requires all of them to be good.**

* `dirty` — editor text typed but not yet copied into the library (existing variable);
* `inflight` — a counter of writes handed to the backend (or queued) and not yet resolved (new: incremented in `persist()` when it is called, decremented when that
  write's promise settles);
* `failed` — the existing `storageFailed`.

| State | Label |
| --- | --- |
| `failed` | "Not saved" (unchanged wording, class, alert, and the existing "retry on the next edit" behaviour) |
| `dirty` **or** `inflight > 0` | "Saving…" |
| otherwise | "Saved" |

Implementation shape (for review, not yet written):

1. A single `refreshSaveStatus()` computes the label from the three facts; it is the **only** place that may write "Saved".
2. `persist()` increments `inflight` and sets "Saving…" immediately; on success it decrements and calls `refreshSaveStatus()`; on failure it decrements, `reportStorageFailure()` as today.
   Because the existing `writeChain` runs writes in order and a pending edit marks `dirty`/queues another write, a completion that leaves newer work outstanding does **not** say "Saved".
3. `flushSave()` stops forcing "Saved"; its `finally` calls `refreshSaveStatus()` (so "nothing to save" still reads "Saved", and "write handed over" reads "Saving…").
4. `selectChapter()` replaces its forced "Saved" with `refreshSaveStatus()`.
5. The label's `aria-live="polite"` is kept; "Saving…"→"Saved" announcements are fewer, not more.
6. `CACHE_VERSION` bump in `sw.js`. No change to `storage-v2.js`, `backup.js`, `staged.js`, the data schema, or any save *timing* (debounce, flush on hide/unload, write ordering are unchanged).

**Not in this change (each would need its own decision):** a "leaving with unsaved work" prompt (`beforeunload` while `dirty`/`inflight`), automatic retry or backoff after a failure, new toasts or wording,
write batching changes, any change to how failures are reported beyond removing the brief false "Saved" before them.

## 4. Acceptance criteria

All must hold, in the **original storage and the new storage (`?storage=v2`)**, measured in a real browser against the real app:

1. **Never early.** For every save in every test, the timestamp at which the label first shows "Saved" is **at or after** the `complete` event of the last transaction that was in flight when it was
   set (instrumented as in `first-edit.js`). Zero exceptions across the whole suite, including the 652-record first save.
2. **Honest while working.** From the keystroke until that moment the label reads "Saving…" continuously (no "Saved" flash between the debounce firing and completion).
3. **Failure is never preceded by "Saved".** For a failed or aborted transaction (injected `QuotaExceededError`, aborted transaction, `ConflictError` from another tab, blocked storage) the label goes
   "Saving…" → "Not saved" with the same alert and class as today, and **no "Saved" appears in between**.
4. **Latest wins.** If edits are typed while a write is running, the label returns to "Saving…" and shows "Saved" only after the write that covers the latest edit has completed.
5. **Unsaved content is preserved.** After any failure the editor still holds exactly the typed text (HTML identical), the in-memory library holds it, switching chapters and returning shows it, and the next
   successful save writes it (verified by reload). The change must not discard, reorder or double-save content.
6. **Recovery.** After a failure, the next successful write returns the label to "Saved" (only after its completion), as today.
7. **Non-editor changes.** Add / rename / delete chapter, book changes, and any `persist()` caller show "Saving…" then "Saved" after completion; none leaves a stale "Saved" while a write is open.
8. **No behaviour change otherwise.** Same number and size of writes (a write-count test), same debounce, same flush on hide, same stored bytes for the same edits (digest comparison), no new writes from any
   background pass (the L0 rule holds), staged-restore hold still stops this tab's saves.
9. **Nothing else moves.** The full existing regression (31 suites) passes unchanged; the only edited expectations are tests that asserted the old early "Saved" (to be listed in the commit).
10. **Stated limits.** Results are headless Chromium on Linux unless the owner runs the Windows/Brave check below; iPad/Safari remain unverified until the device confirms.

## 5. Regression tests to write first (before the fix, so they fail on today's code)

New suite `tests/browser/save-status.browser.js`, run against both storages. A shared instrument records, in the page's own clock, every read-write transaction (`t0`, `complete`/`abort`) and
every text the label shows, as `first-edit.js` already does.

| # | Scenario | Asserts (criteria) | Method |
| --- | --- | --- | --- |
| S1 | **Successful save** | 1, 2 | type; compare label transitions with transaction completion |
| S2 | **First save after a recount** (stale counts, 652 records) | 1, 2 | the seeded library from `first-edit.js` at small scale |
| S3 | **Delayed transaction** | 1, 2, 4 | defer delivery of the transaction's `oncomplete` to the app by a fixed delay (a test wrapper on `IDBDatabase.transaction`), proving the label follows the app's own write promise; also a genuinely slow write (large chapter) |
| S4 | **Edits during a write** | 4 | type again while S3's write is held; label must say "Saving…" until the second write completes |
| S5 | **Failed transaction** | 3, 5, 6 | inject `QuotaExceededError` on a put (as the staged C5 test does), and an aborted transaction; check label sequence, alert, editor HTML, memory, reload after a later success |
| S6 | **Concurrent edit conflict** | 3, 5 | two tabs on the new storage: the other tab saves, this tab edits → `ConflictError`: "Not saved", content kept, nothing written by this tab |
| S7 | **Blocked storage** (stale tab after a switch) | 3, 5 | the staged-restore stale-tab case: "Not saved", nothing written to either library |
| S8 | **Unsaved editor content preserved** | 5 | fail the write, switch chapters and back, reload attempt via Backup all of in-memory state; content identical |
| S9 | **Non-editor mutations** | 7 | add / rename / delete chapter, delete book: label sequence and completion ordering |
| S10 | **Hold behind an operation** | 2, 8 | with a staged-restore hold active the label reads "Saving…", not "Saved", and writes still wait |
| S11 | **Write-count and bytes unchanged** | 8 | same edits before/after the fix: same transaction count, same record counts, same stored digest |
| S12 | **Stale `Saved` after chapter open** | 1, 3 | open a chapter while a write is in flight and while failed: label correct (today it forces "Saved") |

Order of work: write S1–S12 (**done**) → show they fail where expected on the unfixed code (**done**, §5.1) → implement (**done**, §5.2) → all green (**done**) → full regression (§5.2) → report.

### 5.1 Baseline findings (suite written, run on the UNFIXED code; headless Chromium on Linux, synthetic libraries)

Suite: [tests/browser/save-status.browser.js](../tests/browser/save-status.browser.js) (`ONLY=s1,s5`, `MODES=legacy|v2`). It was kept out of `run-all.js` until the fix landed; it is in it now.

**Method.** One ordered log per page, with a single sequence counter: every text the label is given (an instance-level `textContent` accessor, so two changes in one task are not merged), every read-write transaction on the library database
(created / completed / aborted, and how many records it really put), and every request to save (each keystroke, or an announced action). The rule (`tests/lib/save-status-log.js`, tested by S0 on eight synthetic logs): **"Saved" is true only if no write transaction is open and every
request is covered by a write that was created after it, completed, and put something.** That covers queued, overlapping and collapsed writes (an edit typed during a write is not covered by that write), aborted writes, a put that threw (a "complete" with zero puts does not count), delayed completion (the app is handed `oncomplete` 700–1200 ms late; the label must follow the app's own write promise), and a write held behind a staged restore.
The restore's own lock records (`meta/op`) are not counted as editor writes.

**Result (unfixed code): 86 passed, 33 failed; all 33 are premature-"Saved" findings.** Both storages; identical on repeat. (10 of the passes are the detector checking itself.) *Correction to the first baseline (83 / 34):* the detector now ignores a label replaced by a different one **within the same synchronous task** (under 2 ms, nothing logged between), because it is never painted and nobody can have read it. That removed exactly one finding, **S7** (a stale tab: "Saved" and "Not saved" are set in the same task because the blocked storage rejects instantly), which is therefore a guard, not a failure; every other finding is unchanged (re-run on the unfixed code to confirm).

| Test | Original storage | New storage | Label path seen today |
| --- | --- | --- | --- |
| S1 plain save | FAIL | FAIL | `Saving… > Saved` (write not yet started when "Saved" is set) |
| S2 first save after a recount | FAIL | FAIL (42 records) | `Saving… > Saved` |
| S3 completion delivered 700 ms late | FAIL | FAIL | `Saving… > Saved` |
| S4 edit typed while a write runs | FAIL (2 premature) | FAIL (2) | `Saving… > Saved > Saving… > Saved` |
| S5 aborted write; thrown `QuotaExceededError` | FAIL, FAIL | FAIL, FAIL | `Saving… > Saved > Not saved` |
| S6 conflicting tab | n/a (new storage only) | FAIL (both tabs) | A: `Saving… > Saved`; B: `Saving… > Saved > Not saved` |
| S7 stale tab after a staged switch | n/a | pass (the "Saved" lasts under 1 ms and is never painted) | `Saving… > Saved > Not saved`, nothing written |
| S8 unsaved content after failure | FAIL | FAIL | `Saving… > Saved > Not saved` |
| S9 add chapter / rename book / delete chapter | FAIL ×3 | FAIL ×3 | add and delete show **only** `Saved`, never `Saving…` |
| S10 write held behind a staged restore | n/a | FAIL ×3 | `Saved > Saving… > Saved` while **no write has been made** |
| S11 write counts | pass (3 writes × 1 record) | pass (3 writes × 3 records) | pinned so the fix cannot add or lose writes |
| S12a open a chapter during a write | FAIL | FAIL | forced `Saved` |
| S12b open a chapter while failed | FAIL (the earlier premature "Saved") | FAIL (same) | the guard itself passes: it stays `Not saved` |

**What passes today and must still pass (guards):** after a failure the label ends "Not saved" with the failed styling and the alert; the typed text stays in the editor, survives switching chapters away and back, and is in "Backup all"; after the fault is removed the next
write returns the label to "Saved" only after it completes; after that write and a reload both the failed and the later text are in storage; a conflicting or stale tab writes nothing to either library and keeps what was typed; opening a chapter while failed keeps "Not saved"; no console errors.

**Two findings beyond the one I reported earlier.** (1) **S9: non-editor changes (add chapter, delete chapter) never say "Saving…" at all**; they sit on whatever label was there and only the later write makes the label wrong. (2) **S10: while a staged restore holds this tab's writes, an edit makes the label read "Saved"
though the tab is deliberately not writing** (and will not until the restore ends). That is the strongest form of the defect: the label claims a state that, for as long as the hold lasts, is false and not merely early. Nothing is lost silently (the edit is in memory and goes out when the hold is released), but the label should read "Saving…".

**Limits.** Headless Chromium on Linux with an in-memory profile; synthetic libraries; nothing here is Brave, Windows or an iPad. The suite's detector measures the label against the transaction events of the running page; it cannot prove the physical disk write finished (nothing in the browser can).

### 5.2 The fix, and its results (fixed code; headless Chromium on Linux, synthetic libraries)

**Change (`js/app.js`; `sw.js` `CACHE_VERSION` v34 → v35; nothing else):** a counter `inflight` (writes handed to storage and not yet settled) and one function `refreshSaveStatus()` that is the only place that says "Saved": "Not saved" stays while `storageFailed`; "Saving…" while `dirty` or `inflight > 0`; otherwise "Saved".
`persist()` counts a write when it queues one (calls collapsed into a waiting write are not counted twice), shows "Saving…" at once, releases the count when that write settles **either way**, and a completed write ends a failure. `commitBooks()` (import/merge/restore) counts too, without changing how it reports to its own dialog.
`flushSave()` and `selectChapter()` no longer force "Saved"; they call `refreshSaveStatus()`. No change to the storage layer, to save timing (debounce, flush on hide), to what is written, or to how failures are reported.

**Result: 119 passed, 0 failed** (original and new storage). No premature "Saved" anywhere; every failure path reads `Saving… > Not saved`; S10's held write reads `Saving…` and never "Saved" while held; add and delete chapter now say `Saving…` and then `Saved` after completion. Guards unchanged and passing: recovery, alert, failed styling, typed text kept in editor and in "Backup all", conflicting/stale tabs write nothing. **S11: write counts identical to the baseline** (3 writes of 1 record original; 3 of 3 new). The full existing regression is run with this change (see STATUS). One observable difference remains by design, not a defect: after "Add chapter" the label can be `Saved` for a fraction of a millisecond before `Saving…` inside the same task (never painted).

**Not done (each its own decision):** a leave-with-unsaved-work prompt, retry, hung-write timeout, new wording.

## 6. Risks

* A label that says "Saving…" for longer will be visible after a slow write (hundreds of milliseconds after the first save following a recount; seconds on a very slow device). That is the truth, and the point.
* If a write never settles (a hung transaction) the label stays "Saving…". Today it would have said "Saved" falsely. A hung-write indication (a timeout message) is *not* proposed here; it is a separate decision.
* `inflight` bookkeeping must be exact across rejection, the collapsed-write path and `commitBooks` (which has its own reporting). The tests above are written to catch a counter that sticks or goes negative.

## 7. Owner check on Windows/Brave (optional, after the fix)

On the Development Sandbox environment of the launcher (or the isolated profile of DEVICE_TESTING §M): type in a chapter, watch the label read "Saving…" then "Saved", with the browser's DevTools
throttling storage if desired. Report anything that differs. Not required for the synthetic acceptance above.

## 8. What this asks for

Review of this scope and the acceptance criteria; approval to write the regression suite **S1–S12 first** and then the fix. Not asked for: P3, L1, any storage change, migration, deletion, activation in the working library.
