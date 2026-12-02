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
| `browser/docx.browser.js` | Playwright | Word import: formatting, headings to chapters, lists, tables, links, pictures, notes, text boxes, hostile and damaged files, files from python-docx / pandoc / LibreOffice when installed, a 241-file mixed selection, progress, Cancel, the batch size stop, source files unchanged |
| `browser/service-worker.browser.js` | Playwright | the service worker under the page policy over `127.0.0.1`: installs, caches every shell file, loads and saves offline |
| `browser/bulk-import.browser.js` | Playwright | several Markdown/text/HTML files at once: one book each, natural order, skipped files listed, recovery and atomic write |
| `browser/merge.browser.js` | Playwright | merge UI, side-by-side, inert markup, atomic write, repeat |
| `browser/restore.browser.js` | Playwright | restore gates, validation, id preservation |
| `browser/security.browser.js` | Playwright | 29 hostile vectors through every render path; legitimate content unchanged; both defence layers |
| `store.test.js` | Node | record layout: split/join/diff, byte-identical backup, 2,000-step simulation |
| `device/serve.test.js` | Node | the device server serves only what it should |
| `browser/editor-selection.browser.js` | Playwright | footnotes and toolbar tools act at the caret (natively, under WebKit's focus behaviour, with touch); numbering; save/reload/export/backup round trip |
| `browser/diag.browser.js` | Playwright | the local caret diagnostics: off by default, the three moments in order, positions only, no network |
| `browser/storage-legacy.browser.js` | Playwright | the original storage is unchanged |
| `browser/storage-v2.browser.js` | Playwright | the new storage: off by default, atomic, two tabs, stale builds, quota |
| `browser/privacy.browser.js` | Playwright | remote images are not fetched; embedded ones are |
| `browser/device-check.browser.js` | Playwright | the iPad check page runs and passes in Chromium |
| `browser/storage-v2-scale.browser.js` | Playwright, minutes | the 156 MB case on the new storage, with measurements |
| `browser/scale.browser.js` | Playwright, minutes | the 156 MB case through the UI |

`node tests/run-all.js [--scale]` runs them. Browser suites resolve `playwright`
through `NODE_PATH` and a Chromium at `/opt/pw-browsers/chromium` (or `CHROMIUM`).

Fixtures: `fixtures/synthetic-libraries.js` (comparison), `fixtures/merge-libraries.js`
(merge and restore, includes hostile markup), `fixtures/hostile-chapters.js` (29 hostile
vectors and the legitimate content that must survive), `fixtures/scale-library.js`
(deterministic libraries of a chosen size; also loads in the page).

All results are headless Chromium on Linux. They say nothing about iPad or Safari.

Device testing (laptop and iPad): see [../docs/DEVICE_TESTING.md](../docs/DEVICE_TESTING.md).
