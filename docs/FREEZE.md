# Development freeze — 2026-12-08

**Development is paused at the owner's request.** No features, proposals, architecture work or optional
improvements until the owner resumes. This page is the whole plan for getting the working library
operational; everything else is in the backlog at the bottom.

* **Frozen at:** branch `claude/library-manager`, commit `4ce3552` plus the docs commit that adds this page. No app code changes
  after the regression run, so `CACHE_VERSION` stays v35 and nothing published changes.
* **Regression run at the freeze:** `node tests/run-all.js` (engine and browser suites, not `--scale`): **33 suites, all passed, 0 failed.** Headless Chromium on Linux, synthetic libraries only; this is not a device result.
* **Nothing is deployed.** `main` is unchanged. Nothing here touches the GitHub Pages site.

## 1. The build to run

**Run `849569f`** — <https://github.com/smr13wpylf/rebel-archives-site/archive/849569f186cc067af83d56e2d5c8aa8ed457b06b.zip>

| Build | Evidence on the owner's real library | Verdict |
| --- | --- | --- |
| `main` (`a2926cd`, the GitHub Pages app) | none: it **has no new storage**, so it cannot open a library that lives there | **Do not use for the research library.** It is a different origin and a different library anyway |
| **`849569f`** | **Run 5, owner-reported, Brave/Windows:** the existing v2 library appeared, books and chapters opened, a test edit saved and survived a refresh. D-024 backup (the nine-part set) was made by the two commits just before it | **Use this** |
| `4ce3552` (branch head) | none on the real library; synthetic Chromium on Linux only | Not needed. Adds only the truthful "Saved" label (D-029), the staged restore (hidden unless `?staged=1`) and launcher tooling |

Why not simply the newest: from `849569f` to the head, the only change on the **normal save path** is *when the word "Saved" is shown*
(`js/app.js`: `persist()`, `commitBooks()` and `refreshSaveStatus()`). What is written, and how, is identical, so the two builds read and
write the **same library**; you can switch between them without converting anything. Everything else added since is behind `?staged=1`
or lives outside the app. That change is real but small, and it has never run on your device. A freeze is the wrong moment to
add an unverified change to the code that writes your manuscripts.

**The one thing this build does not do:** the "Saved" label can appear a fraction of a second (measured 0.2–0.4 s for the first edit after
start-up, a few milliseconds after) before the write has completed. *Habit that covers it: after typing, give it a second before closing
the tab or the app.* This is how the app behaved during every session you have already worked in.

## 2. The shortest path

Start the server from a **fresh folder** of the build above (about 0.6 MB; extract it beside, not over, whatever you run now):

```bash
node tests/device/serve.js 8081
```

Same address and port as before, `http://192.168.1.183:8081`, so it is the same origin and the same library. Then:

**Step 1 — look. (Two minutes. This decides everything.)** Open the installed app that opens the LAN address
(the one with app id `peocpgoabjkckbcggefbjclpfjcfhcap`; **not** the GitHub Pages one). What does the shelf show?

* **A. Your books are there (about 649).** The library is operational. There is nothing to restore. Do not import, merge or
  restore anything. Go and write.
  *The one check worth doing, once:* **Backup all → Check a backup…** on your nine files (choose all nine). It only reads; it needs no
  disk space. Nobody has ever restored or independently verified that set, and it is your only second copy. If it says every book
  matches its checksum, you are finished. If it does not, stop and send me the exact text.
* **B. The shelf is empty** (a new empty origin; this is not loss, the books are in your nine files). Restore into it:
  1. Open `http://192.168.1.183:8081/?storage=v2` once. The `?storage=v2` is **required** on an empty origin: without it the app
     picks the original storage, which cannot hold a library this size.
  2. **Import →** select **all nine files at once**. Expect "these 9 files are one backup set … every book matches its checksum".
     If it names a missing or damaged part, stop; nothing has been changed.
  3. **Restore entire library → apply.** An empty library needs no typed word and no big recovery file. Expect "Saving… k of n parts".
     Leave the tab alone until it says it is done.
  4. Check the book count against what you expect, open three books you know, reload, check again.
  *This is a real restore on your device for the first time; it has passed only synthetically at 1 GB.* If any step fails, **stop** and
  send the exact text; the nine files are untouched either way.
* **C. Something else** (a different number of books, an error, an old or partial library). Change nothing. Send what you see.

## 3. Your disk (4.18 GB free at the last diagnostic)

| What | Size | Note |
| --- | --- | --- |
| The app | ~0.6 MB | negligible |
| Your nine backup files | just over 1 GB | already on disk |
| The library in the browser (case B) | about the same as the backup; **not measured** on your device | the one number I cannot give you |
| **A "recovery file" for a library that has books** | **another full set, 1+ GB** | the app demands one before any import, merge or restore into a non-empty library |
| Staged restore (`?staged=1`) | backup + staged copy + live copy, about 3× | **do not use**: it does not fit, and it is not needed |

So, while frozen: restoring into an **empty** library fits; anything that asks for a recovery file on the full library is where space
runs out. Do not run Import, Merge or Restore on the full library unless you first free about 1.5 GB (for example by moving the nine
files, once checked, to external storage). The app never deletes anything to make room, and neither does this plan.

## 4. One fragility to know about (not fixed here)

The library lives at the **address** `192.168.1.183:8081`. Your router assigned that address by DHCP; the lease was due to expire on
2026-12-08. If the router gives the laptop another address, that address is a different origin with an empty library, and yours is
still there but unreachable until the old address returns. The remedy is a DHCP reservation for the laptop in the router (yours to set;
nothing in this project changes network settings). Without it, the fallback is case B at the new address from the nine files.

## 5. Rules while frozen

* Do not update, switch builds or open `?staged=1` / `?storage=` variants on the working origin.
* Do not use the sandbox (`localhost:8082`), the launcher (`tools/launcher`, built, never run on Windows) or the diagnostic again.
* Anything that writes a library (Import, Merge, Restore) on the working origin waits for the owner, and for the disk room above.

## 6. Backlog (nothing here is started; resume only when the owner says)

In the order the owner last stated priority; details live where each item is already written.

1. **"Saved" after completion (D-029)** — built on the branch head, awaiting a real-device look ([SAVE_STATUS_FIX_PROPOSAL.md](SAVE_STATUS_FIX_PROPOSAL.md)). The first thing to take up if the 0.2–0.4 s label window matters.
2. **Windows launcher / update manager** — LAUNCH-1a engine built in `tools/launcher/` (container-tested only); LAUNCH-1b control panel, gate V, Sandbox badge (D-030) not built ([LAUNCHER_PROPOSAL.md](LAUNCHER_PROPOSAL.md), D-028).
3. **Staged restore real-device run** in an isolated profile ([DEVICE_TESTING.md §M](DEVICE_TESTING.md#m-staged-restore-in-an-isolated-brave-profile-d-025-p2)); then P3 (staged merge), L1, activation in a real library, deletion tooling. All need the owner's approval and disk room.
4. **Real-device checks never done:** Word import on the iPad (§I), editor checks on the iPad (§E), batch/automatic import on the iPad (§J, §K), HTTPS + offline + Home Screen (§H), large restore and merge on the original storage (§G).
5. **Library work:** Phase 3 book metadata ([PHASE3_METADATA.md](PHASE3_METADATA.md)), Phase 4 bookshelf, Phase 5 interchange, lazy loading S3, image deduplication S4, migration S2 (explicit approval needed), PDF/EPUB import, covers, "several documents as chapters of one book" (D-021).
6. **Fidelity of the import** (that the 649 books faithfully represent the source documents) has never been checked against originals; only you can do it, by reading.
7. **Optional:** why 170 MB single records are accepted on your devices (D-014); footnote rebuilding on Markdown/HTML import; note insertion is not undoable.

Standing restrictions are unchanged: no deploy, no merge to `main`, no S2/S4, no automatic deletion, no activation in the working library.
