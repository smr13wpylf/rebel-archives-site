# Proposal: a Windows launcher and update manager for Writing Studio

**Status: PROPOSAL for review, with acceptance criteria (§10). Nothing here is built, installed or tested on Windows.** Written 2026-12-06 after D-025 P2, at the owner's request
(high-priority usability task), and extended the same day with the requirement for two separate environments (§4.0). Decision record: [D-028](DECISIONS.md).
Roadmap entry: [TASKS.md](TASKS.md), item "LAUNCH". The separately scoped fix for the premature "Saved" label is [its own proposal](SAVE_STATUS_FIX_PROPOSAL.md) (D-029).

## 1. The problem, in the owner's words

Updating means downloading a ZIP, extracting it, stopping and starting a PowerShell server by hand, fighting port conflicts and locked
folders. That is time and attention taken from writing, and every manual step is a chance to open the app at the wrong address.

## 2. The one constraint that decides everything: the browser origin

Your library lives in **Brave's IndexedDB, keyed by the origin: scheme + host + port** (today, `http://localhost:8081`, as reported; the exact host
spelling must be confirmed, see question 1). It is **not** in the build folder and not on the server. Consequences:

* The build folder, the server program and the way it is started can all change **without touching the library**, provided the app is served
  from the **identical origin**. `localhost:8081` and `127.0.0.1:8081` are different origins; so is any other port. A different port looks like
  an **empty library** (and on the new storage would start a second, diverging one). That looks like data loss and is not, but it is the most
  dangerous failure a launcher could cause.
* Therefore the launcher **never silently falls back to another port**. If the port is not available it says why and stops (§4.4).
* The live site (GitHub Pages) is a *different origin* with its *own* library. Nothing here changes that, and no launcher can share one library
  between origins; moving between origins is a backup-and-restore (the staged Restore from D-025 P2 is the safe way), never an automatic step.
* The server holds **no library data**. Stopping it can lose nothing; a page already open keeps working from the service worker's cache. "Safe
  shutdown" is therefore about not interrupting an *update* and not leaving the port held, not about protecting manuscripts.

## 3. Options considered

| | Option | One click | No console window | Nothing to install | Same origin | Testable in the dev container | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | Status quo plus a tidier `start.ps1` | no | no | yes | yes | n/a | does not meet the brief |
| B | Shortcut that runs PowerShell hidden (`-WindowStyle Hidden`, or a `.vbs` shim) | yes | mostly (a brief flash is common) | yes | yes | no | fragile; weak error reporting |
| **C** | **Small native launcher, `WritingStudio.exe`, compiled from C# with the compiler that ships with Windows (`csc.exe`, .NET Framework 4.x); built-in loopback web server (`HttpListener`), tray icon, single-instance** | yes | **yes** (windowless subsystem) | **yes** (no runtime to install; unsigned, see risks) | yes | partly (server logic only; the Windows shell parts need your machine) | **recommended, pending the spike (§7)** |
| D | Same design, written in Node (`serve.js` grows up) and hidden by a tiny stub | yes | yes | **needs Node on your machine** | yes | **yes, fully** | good fallback if you already have Node; needs question 2 |
| E | Option C/D plus Brave "Install as app" on the launcher's address | yes | yes | yes | yes | n/a | optional polish: a window without tabs, same storage |
| F | Standalone desktop app (WebView2/Tauri/Electron) | yes | yes | yes | **no, new origin** | no | long-term only (§8) |

## 4. Recommended design (C, with D as the fallback)

### 4.0 Two environments, kept apart (owner requirement)

The launcher offers exactly two ways in, and they share **nothing** that holds a library:

| | **My Writing Studio** | **Development Sandbox** |
| --- | --- | --- |
| Address (origin) | the existing one, **`http://localhost:8081`** (confirmed at first run, §6 Q1) | **`http://localhost:8082`** |
| Brave profile | the **existing profile**, chosen explicitly by its profile folder name (e.g. `--profile-directory="Default"`; you read it once from `brave://version` → "Profile Path") | a **separate Brave user-data directory** owned by the launcher (`--user-data-dir=%LOCALAPPDATA%\WritingStudio\sandbox-profile`): a different browser instance with its own storage, history, extensions and sign-ins |
| Build served | the **working build** (`working.json`), changed only by an explicit *promote* | the **sandbox build** (`sandbox.json`); every newly installed update lands here first |
| Feature flags | **none, ever**: it opens the configured address exactly as today (including `?storage=v2` if that is how you open it now) and the launcher has no UI to add flags | optional, per launch, unticked by default: new storage `?storage=v2`, staged restore `?staged=1`, caret diagnostics `?diag=1` (the same switches the app already understands; nothing new in the app) |
| Server | on 8081 | on 8082 |

How cross-use is prevented (every one of these is checked by the launcher, and each has a test in §10):
1. **Different origin and different Brave profile** — two independent walls, as in DEVICE_TESTING §M. Neither is relied on alone.
2. **The two ports cannot be configured equal**, and neither environment may use the other's port; the sandbox cannot be pointed at 8081 and the working server will not start on 8082.
3. **Each server serves only its own build pointer and answers only its own `Host`** (`localhost:8081` vs `localhost:8082`); a request for the other address is refused.
4. **"My Writing Studio" never carries experimental flags**, and the launcher refuses to open the working address with any query string other than the one you confirmed.
5. **The sandbox browser is always started with its own `--user-data-dir`**; if that directory is missing or equal to your working profile's folder, the launcher refuses and says why.
6. **The launcher never reads, writes, clears, migrates or replaces browser storage.** It starts Brave with a profile argument and a URL, nothing more. It never deletes the sandbox profile either; resetting it is something you do by hand (the instructions say where it is and that deleting that one folder is safe). A reset *button* would be deletion tooling and is **not** proposed.
7. **Promotion is explicit:** *Make this build My Writing Studio* shows the commit, `CACHE_VERSION`, the rollback caveat of §4.5 and what changed, and needs a deliberate confirmation. Nothing promotes automatically, and installing an update never touches the working build.
8. **Optional, needs a separate small app change (not assumed):** a visible "Sandbox" badge in the app when the address carries `?env=sandbox`, so the two windows are never confused. Without it you tell them apart by address and by a different Brave profile colour (set once by you in Brave). See question 6.

**The workflow this is built for:** download the ZIP as today → *Check for an update…* → approve → the build is installed to **sandbox** → *Development Sandbox* (one click; server starts, isolated Brave opens) → run the real-device test (DEVICE_TESTING §M and later ones) without touching a PowerShell window, a port or a folder → if good, *Make this build My Writing Studio*; if not, leave it, and nothing in your working environment ever moved. The Brave profile for the sandbox persists between launches, so a test that spans sessions (a kept staged copy, for instance) survives.

The LAN-exposed `tests/device/serve.js` (for the iPad) stays as it is; the launcher's servers are loopback-only.

### 4.1 Layout (per user, no admin rights)

```
%LOCALAPPDATA%\WritingStudio\
  WritingStudio.exe          the launcher (one file)
  config.json                { working: {origin, profileDirectory}, sandbox: {origin: "http://localhost:8082", userDataDir}, keep: 5 }  — written once, after you confirm it
  working.json, sandbox.json { build: "20261206-1530-b6bee7b" }   — pointers, not symlinks (symlinks need privileges on Windows); one per environment
  sandbox-profile\           the sandbox's own Brave user-data directory (created by Brave on first launch)
  builds\<date>-<time>-<commit7>\   one folder per approved build: exactly the app files + build.json
  logs\launcher.log          ports, versions, errors, file names. Never manuscript text, never library data.
```

Each server reads its own pointer on each request, so **switching builds is a file write, not a restart, and nothing is locked** (you never
open or extract into those folders yourself; Explorer, PowerShell and antivirus are not holding a working folder).

### 4.2 One-click launch
Two shortcuts (or the tray menu) → `WritingStudio.exe --env working` / `--env sandbox`. It (1) takes a single-instance lock; (2) checks that environment's port (§4.4); (3) starts that environment's server if needed;
(4) starts **Brave** (a stored path, found once) with that environment's profile argument and exact address (§4.0). No console; a tray icon with:
*My Writing Studio · Development Sandbox ▸ (flags) · Check for an update… · Builds… · Quit servers*.

### 4.3 Serving
* Each environment binds **its own port, loopback only** (`127.0.0.1`/`localhost`), never the LAN. (Today's `tests/device/serve.js` deliberately listens on all interfaces for
  iPad testing; the launcher must not inherit that.)
* Serves only the app's allowlisted files (the same list as `pages.yml` and `serve.js`: `index.html`, `manifest.webmanifest`, `sw.js`, `css/`,
  `js/`, `icons/`), at the **site root**, with `Cache-Control: no-store` (the service worker's `CACHE_VERSION` does the offline versioning, as today).
* Rejects a request whose `Host` header is not the configured origin's (protects against DNS-rebinding), and any path traversal.
* Never serves docs, tests, fixtures or anything that looks like a backup.

### 4.4 Port and server detection
1. Ask `http://127.0.0.1:<port>/__ws/identity`. If it answers `{app:"writing-studio-launcher", env, build, pid}` **and `env` is the environment being launched** → **it is ours: reuse it**, just open the browser. (If it answers as the *other* environment, that is a configuration error and is reported, not reused.)
2. If the port is open but nothing answers that way → **conflict**. The dialog names the likely cause in words ("another program is using port 8081 (or 8082); if it is your
   old PowerShell server, close its window") and offers: *Try again*, *Show details*, *Quit*. **It never kills another process, never picks another port by itself.**
   An explicit *Use a different address…* exists but is behind a warning that the library will look empty at a new address.
3. If the port is free → start serving.

### 4.5 Updates (approved, never automatic)
* **No background network access.** The launcher makes no requests except to serve you. (Local-first and private; fetching a build from GitHub is a
  possible later *button*, not a default, and would need its own approval.)
* *Check for an update…* → **choose the ZIP** you downloaded (or drop it on the icon). The launcher reads it (no extraction into a visible folder), finds the app root
  inside GitHub's wrapper folder, checks that the required files exist and parse, computes a SHA-256 for every file, reads `CACHE_VERSION` and the commit id
  (GitHub's ZIP records it in the archive comment; to be confirmed), and shows **one approval window**: current build → new build, commit, date, size, what changed in
  `CACHE_VERSION`, and "this update has not been installed".
* *Install* extracts to `builds\….partial`, verifies the hashes it just wrote, renames it into place, and points **`sandbox.json`** at it (never `working.json`). Any failure leaves the current build untouched
  and says exactly what failed. Open tabs keep the old code until you reload; the app's own storage checks already protect a library from a mismatched build.
* **Previous-version retention:** the last `keep` builds (default 5) stay. *Builds…* lists them; *Use in sandbox* and *Make this My Writing Studio* are pointer changes (the second asks for confirmation, §4.0); pruning is a button that lists what it
  will remove and asks first. Nothing is pruned automatically.
* **Rollback caveat (real, tested in P2):** once a library has been switched by a staged restore (storage schema 2), builds from before D-025 P1 **refuse to open it** with a
  plain message and change nothing; the P1 build opens it. The launcher stores each build's commit and shows this note next to older builds so a rollback is never a surprise.

### 4.6 Errors
Every failure is a window with: what happened, what is *unchanged*, what to try, and *Copy details* (the log lines; no manuscript content). Examples: port busy; zip is
not a Writing Studio build; a file failed its hash; disk full; browser not found; configured address differs from what the server is bound to.

### 4.7 What it deliberately does not do
No migration of library storage, no automatic install, no autostart, no auto-quit of your browser, no telemetry, no change to the app code, backup format or browser support
(Safari/iPad and every other browser keep using the website; the launcher is a Windows convenience for the development/personal build).

## 5. Risks and how they are handled

| Risk | Handling |
| --- | --- |
| **Unsigned `.exe`**: Windows SmartScreen and some antivirus products distrust new unsigned programs that open ports | Build it **on your machine** from the repository's source with `csc.exe` (a one-line script); inspect the source first; no download of binaries. Code-signing is a later decision. |
| Wrong origin (`localhost` vs `127.0.0.1`, other port) shows an empty library | `config.origin` is set once, **after you confirm the address you use today**; the launcher always opens exactly that; no silent fallback (§4.4) |
| `localhost` resolving to IPv6 (`::1`) first | Listen on both loopback families, or document the fallback; **to be verified on your machine** |
| Your current PowerShell server still holds 8081 on first run | First-run page says: close the old server window, then press *Try again* |
| An older build opens a newer library | Refuses safely (tested); the Builds list explains |
| The launcher itself has a bug | It holds no data and can be removed by deleting one folder; the library is untouched. A short test checklist (§7) precedes any adoption. |
| I cannot run Windows in the development container | The server, port logic, ZIP handling and build store can be tested in the container (and for Option D completely); the windowless start, tray, single-instance lock, `HttpListener` loopback behaviour and Brave launching **must be tested by you** on a throw-away copy first. Anything not run on Windows will be labelled unverified. |

## 6. Questions for the owner (these decide C versus D)

1. **What address do you open today, exactly?** (`http://localhost:8081/`, or `http://127.0.0.1:8081/`, with or without `?storage=v2`?) The launcher must reproduce it character for character.
2. **What starts the server today?** (PowerShell `HttpListener` script, `python -m http.server`, `npx serve`, `node`…?) Is **Node.js installed**? That decides C (nothing to install) versus D.
3. Brave: where is `brave.exe`, and which **profile folder** is your working profile (`brave://version` → Profile Path, e.g. `...\BraveSoftware\Brave-Browser\User Data\Default`)? The launcher will name it explicitly rather than rely on "default browser".
4. Is a tray icon acceptable, or do you want no resident process at all (then "start server, open browser, exit when the browser's last Writing Studio tab closes" needs a page heartbeat, which means a small app change that I would propose separately)?
5. How many previous builds to keep (default 5)?
6. Do you want the small, flag-driven "Sandbox" badge in the app (§4.0 item 8)? It is the only part of this proposal that would touch the app, and it would be proposed and tested separately.
7. Sandbox port 8082 as you specified; confirm nothing else of yours uses it.

## 7. Proposed stages (each needs your approval; none started)

* **LAUNCH-0 — a spike, ~1 hour of your time:** one file you run once that only *reports* (never serves, never writes): which program holds 8081, whether `localhost` resolves to IPv4/IPv6, whether
  `csc.exe` and Node exist, the default browser path, and that `HttpListener` can bind `http://localhost:<free port>/` without administrator rights. Answers C versus D with facts.
* **LAUNCH-1 — two environments, serve and launch:** the **Development Sandbox first** (8082, its own Brave profile, flags), then **My Writing Studio** (8081, existing profile, no flags) only after you have run the sandbox and chosen to; identity endpoint, conflict dialog, tray, single instance, log. No updates yet (the build is the one you already extracted). Tested: container (logic) plus a Windows checklist; the working environment is never launched by a test.
* **LAUNCH-2 — approved updates and build store:** ZIP verification, hashed install **to the sandbox**, explicit promotion, pointer switch, retention, the Builds list, rollback note. Tests include a corrupt ZIP, a half-finished install killed mid-way, a full disk, and a wrong zip.
* **LAUNCH-3 — polish:** optional "Install as app" guidance (Option E), shortcut creation, uninstall (delete the folder), release of the build script.
* **Gate before any of it:** you decide C or D (§6), and approve LAUNCH-0 only. Nothing touches your working origin until you say so.

## 8. Longer-term: a standalone desktop application

**Feasible technically, not recommended as a replacement, and not before the storage and merge work settles.**

* **It would be a different origin and a different profile.** A WebView2 / Tauri / Electron app keeps its own browser storage, so **your Brave library is not visible to it**. The only
  path is backup → restore into the desktop app, and from then on there are **two libraries that drift apart** (the very situation CLAUDE.md warns about). That contradicts "preserve existing
  browser origin and library access", so it can only ever be a deliberate, opt-in move done with the staged Restore, never an update.
* **What it would buy:** no browser tabs, a proper window and icon, file-system integration (real on-disk backups, perhaps a real on-disk library one day), auto-open of files. None of that
  is needed for the current problem.
* **What it would cost:** a second thing to build, sign (SmartScreen), package and update; a Rust (Tauri) or ~100–150 MB Chromium (Electron) toolchain; a divergence from "vanilla HTML/JS, no build step,
  hosted on GitHub Pages". Cross-platform browser support (including iPad Safari) must stay the primary target, so the web app stays the single codebase and any desktop shell would only *host*
  the same files.
* **Order of preference when the time comes:** (1) this launcher; (2) Brave "Install as app" on the same origin (a windowed, tab-less Writing Studio with the **same** library, no new code); (3) a
  WebView2/Tauri shell, only if file-system storage ever becomes a requirement, introduced with the staged Restore as the migration and a real-device test first.

## 9. What this proposal asks for

Review; answers to §6 (at least 1, 2 and 3); approval of **LAUNCH-0 only**. Not asked for: any build, any change to the app, any network feature, any change to your library or origin.

## 10. Acceptance criteria (for LAUNCH-1 to LAUNCH-3; each is tested before it is claimed)

**Environments and isolation**
1. One click on *My Writing Studio* opens Brave in the configured existing profile at exactly the configured address, with no extra query string, and the library is the one that was there before. *(Windows, by the owner; never by an automated test.)*
2. One click on *Development Sandbox* opens an isolated Brave instance (own user-data directory) at `localhost:8082` with only the ticked flags; it cannot see the working library (the storage panel / library is empty on the first launch).
3. Ports differ and cannot be configured equal; a server answers only its own `Host`; the working server never serves the sandbox build and vice versa (container test).
4. The launcher never reads, writes, clears, migrates or replaces browser storage, never deletes a profile or build folder without a listed, confirmed request, and never touches the profile directory (checked by a file-system watcher test on a fake profile directory).
5. The working address is never opened with experimental flags (unit test on the URL builder with every flag combination).

**Server, ports, shutdown**
6. Launching when our own server is already running reuses it; no second instance, no second port (container test, 20 repeated launches).
7. A foreign program on the port yields the conflict dialog, **never** a silent port change and never a kill of the other program (container test with a dummy listener).
8. Quit stops only the launcher's servers, finishes any in-progress update step first, leaves nothing listening, and loses nothing (the server holds no library data).
9. No console window appears in ordinary use *(Windows, owner)*; errors appear as a window with *what is unchanged* and *Copy details* (tests for each failure in §4.6).

**Updates and builds**
10. No network request is made by the launcher except to answer the browser (packet-level check in the container: zero outbound connections).
11. A ZIP that is not a Writing Studio build, is truncated, has a bad file, or a missing required file is refused with the reason; the current builds are untouched (corrupt-ZIP tests).
12. An install killed half way (SIGKILL at every step) leaves the previous builds and both pointers intact and no half-built folder served; the next launch cleans only its own `.partial` folder, after listing it.
13. A new build is installed to the **sandbox only**; promotion needs the confirmation and shows the commit, `CACHE_VERSION` and the rollback caveat; the last *keep* builds are retained; no build is deleted without a listed, confirmed request.
14. The served bytes of every file equal the ZIP's bytes (hash comparison); `sw.js` and `CACHE_VERSION` are served unmodified, so the app's own offline versioning is unchanged.

**Compatibility**
15. The app, its storage, the backup format and every other browser (including iPad Safari) are unchanged; the full existing regression passes; nothing is added to the app unless §6 Q6 is approved, and then only the flagged badge, with its own tests.
16. Everything not run on a real Windows machine is labelled unverified in the report.
