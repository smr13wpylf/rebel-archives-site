# Tests

Synthetic data only. Nothing here is published (the deploy workflow copies
named application directories, not `tests/`).

| Suite | Needs | What it covers |
| --- | --- | --- |
| `compare.test.js` | Node | the read-only comparison engine |
| `merge.test.js` | Node | merge planning, restore validation, idempotence, a randomised no-loss check |
| `merge.scale.test.js` | Node, ~1 GB RAM | the engine on ~91 MB + ~65 MB (156 MB) |
| `browser/smoke.browser.js` | Playwright | Compare, Backup all, editor save |
| `browser/import.browser.js` | Playwright | import dialog, recovery gate, failed writes |
| `browser/merge.browser.js` | Playwright | merge UI, side-by-side, inert markup, atomic write, repeat |
| `browser/restore.browser.js` | Playwright | restore gates, validation, id preservation |
| `browser/security.browser.js` | Playwright | 29 hostile vectors through every render path; legitimate content unchanged; both defence layers |
| `browser/scale.browser.js` | Playwright, minutes | the 156 MB case through the UI |

`node tests/run-all.js [--scale]` runs them. Browser suites resolve `playwright`
through `NODE_PATH` and a Chromium at `/opt/pw-browsers/chromium` (or `CHROMIUM`).

Fixtures: `fixtures/synthetic-libraries.js` (comparison), `fixtures/merge-libraries.js`
(merge and restore, includes hostile markup), `fixtures/hostile-chapters.js` (29 hostile
vectors and the legitimate content that must survive), `fixtures/scale-library.js`
(deterministic libraries of a chosen size; also loads in the page).

All results are headless Chromium on Linux. They say nothing about iPad or Safari.
