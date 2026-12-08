# Sandbox badge: a visible "this is the test library" marker (D-030)

**Status: approved by the owner (2026-12-08) as a separately scoped task, independent of LAUNCH-1a.** It is not part of the launcher engine, and the engine contains no reference to it. Its implementation is its own commit so it can be reverted on its own. See the end of this file for what was built and tested.

## Why

The Development Sandbox (`http://localhost:8082`, its own browser profile) and the owner's working library look identical: same app, same screens. A person who opens the wrong window could type into the wrong library. The launcher keeps them apart by origin and by profile, but a human also needs to *see* which one they are in.

## Design (small on purpose)

* **Trigger:** the page is opened with `?env=sandbox` (exactly that, lower case). Nothing else turns it on: not the port, not the host name, not a stored setting. The launcher adds the parameter when it opens the sandbox; it never adds it to the working environment.
* **What shows:** (1) a full-width stripe at the very top, high contrast, not themed by the accent colour, with a pill reading **SANDBOX · separate test library**; (2) the browser tab/window title is prefixed `SANDBOX · `. Both are constant text created with `textContent`: **nothing from the URL is ever inserted** (CSP and chapter-HTML rules, D-016).
* **No interference:** the stripe and pill do not take clicks or focus (`pointer-events: none`), do not change layout (fixed position, no reflow), work in light and dark themes and at narrow widths.
* **No storage logic, no data, no network:** it reads `location.search`, nothing else. It writes nothing (no localStorage, no IndexedDB, no flag), so it cannot affect which library a browser holds, and it cannot be "left on". Removing `?env=sandbox` from the URL removes it.
* **General-purpose, not personal:** the app hardcodes no address, port or person. `env=sandbox` is a neutral marker any user running a second copy for testing can use.
* **Limits (stated):** it is a marker, not a security boundary: anyone can add or remove the parameter. The real separation is the origin and the browser profile (D-028). An installed Brave app opened from its own start URL (no query) shows no badge; the launcher opens the sandbox with the parameter. A page reloaded without the parameter loses the badge.

## Test plan (browser, headless Chromium; `tests/browser/sandbox-badge.browser.js`)

1. Absent without the parameter, with `env=working`, `env=SANDBOX`, `env=sandbox2`, `env=`, and with the parameter only in the hash.
2. Present with `?env=sandbox`, also with `?storage=v2&env=sandbox` and `?env=sandbox&staged=1`; text exactly as designed; title prefixed once (not doubled after navigating between library and editor).
3. Does not intercept clicks or focus (`elementFromPoint` under the pill returns the app's own element; every library and editor control still works with it present).
4. Visible at 360 px and at full width; visible in light and dark theme; contrast of text against the pill at least 4.5:1.
5. No storage written by the badge: the set of IndexedDB databases and every localStorage key are identical with and without the parameter, after the same actions.
6. Hostile parameter values never reach the DOM (`?env=sandbox&x=<script>`, `?env=<img onerror=...>`): the DOM contains only the constant text.
7. No console errors, no extra network requests, no layout shift of the existing header (bounding boxes of the header controls are identical with and without the badge).
8. The whole existing regression passes unchanged (the only other change is `CACHE_VERSION`).
