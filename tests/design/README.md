# Design measurements (D-025, D-026)

Throw-away prototypes and measurements that back the proposals in [D-025 and D-026](../../docs/DECISIONS.md) and
[PHASE3_METADATA.md](../../docs/PHASE3_METADATA.md). **They are not part of the app, not part of `run-all.js`, and not
published.** They do not modify `js/storage-v2.js` or any app file. All data is synthetic and generated on the fly
(`shape.js`: 650 books, ~14 chapters each, mostly small text chapters plus embedded images, sized 0.5 / 1 / 2 GB).
Everything runs in headless Chromium on Linux with an on-disk profile; **none of it says anything about Brave/Windows or
an iPad.** Playwright: `NODE_PATH=$(npm root -g)`.

| Script | What it measures | Typical run |
| --- | --- | --- |
| `d025-prototype.js --mb N` | Stage a second library as its own IndexedDB database in ≤48 MB transactions, verify it from storage, switch a pointer, delete the old database; JS heap and disk at each step | 1 GB ≈ 1 min |
| `d025-prototype.js --mb N --crash --killafter S` | `SIGKILL` the whole browser S seconds into staging, reopen the profile, check what is left | |
| `d025-prototype.js --mb N --keyed` | Alternative: generations as key prefixes in one database; cost of deleting a generation | |
| `anchor-switch.js` | With the **real, unchanged** `storage-v2.js`: what a stale tab and an older build do when the root `control` record is switched (schema 2) | seconds |
| `s3-footprint.js --mb N` | How much of the library the **current app** holds in memory at start-up, search, opening a book, one edit, Backup all, Compare, Import/merge preview | 0.5 GB ≈ 5 min |
| `s3-footprint.js --mb N --repo DIR --keep DIR` | the same, against another checkout (a git worktree of an earlier commit) with this harness, keeping the Backup-all files; since L0 it also reports start-up at the first card (with `DOMParser` calls), the background pass (duration, parses, long tasks, longest gap between frames), the first edit's save (records, bytes, time) | |
| `first-edit.js --mb N[,N…]` | The first save after a recount (L0): how many records it writes and how long the IndexedDB transaction really takes, by its own `complete` event, against when the label says Saved; a second edit for comparison; and that the recount itself opens no read-write transaction | 0.5–2 GB ≈ minutes |
| `retention.js [--books N] [--scenario compare\|import\|both]` | Heap-snapshot retainer paths: *what* is holding memory after Compare closes or an import is cancelled (found the two L0 causes) | minutes |
| `backup-diff.js BEFORE AFTER [--edited ID --max-credit N]` | Are two Backup-all sets the same library apart from explained corrections? Hashes every book without `lastTotalWords`, checks changed counts against an independent recount, names any other difference | seconds–minutes |

Results are recorded in DECISIONS.md D-025 and D-026 (with the date and what each can and cannot show). Re-run before relying on a
number: they are measurements of one browser build on one machine.
