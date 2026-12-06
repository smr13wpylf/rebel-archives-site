# Proposal: a Windows launcher and update manager for Writing Studio

**Status: PROPOSAL, revision 2, for review. Nothing here is built, installed or tested on Windows.** Revision 2 (2026-12-06) replaces the first draft after the owner's
**origin correction** (the working library is at the laptop's LAN address, not `localhost`), the owner's launcher preferences, and the approval of **LAUNCH-0** (a read-only diagnostic,
[tools/launch0](../tools/launch0/README.md), written and tested in the container; **not yet run on the owner's computer**). Decision record: [D-028](DECISIONS.md). Roadmap: [TASKS.md](TASKS.md), item "LAUNCH".
The separately scoped fix for the premature "Saved" label is [its own proposal](SAVE_STATUS_FIX_PROPOSAL.md) (D-029).

## 1. The problem, in the owner's words, and the brief

Updating means downloading a ZIP, extracting it, stopping and starting a PowerShell server by hand, fighting port conflicts and locked folders. Every manual step is time taken from writing and a chance to
open the app at the wrong address. **"Please minimize manual configuration and terminal interaction. The primary purpose of the launcher is to eliminate these maintenance requirements during ordinary use."**

Confirmed environment (owner, 2026-12-06): Windows 10; Brave at `C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe`; working profile `…\Brave-Browser\User Data\Default`
(`--profile-directory="Default"`); Node.js v24.18.0; today's server `node tests/device/serve.js 8081`; working address **`http://192.168.1.183:8081/index.html?storage=v2`**; working build `849569f`;
Writing Studio already installed as a Brave desktop application; sandbox port 8082.

## 2. The constraint that decides everything: the exact origin (corrected)

Your library lives in **Brave's IndexedDB for one profile, keyed by origin = scheme + host + port**. For your working library the origin is **`http://192.168.1.183:8081`**: the laptop's LAN address.
Not `localhost`. It is not in the build folder and not on the server. Consequences, all of which shape the design:

1. **`http://192.168.1.183:8081`, `http://localhost:8081` and `http://127.0.0.1:8081` are three different origins, i.e. three separate libraries.** The first is yours. If `localhost:8081` has anything at all it is a separate, probably empty, library.
   The launcher therefore never assumes `localhost`; it reproduces the configured origin and URL **character for character**. (LAUNCH-0 lists which origins hold data in your profile by reading only the *names* of the
   folders under `IndexedDB`, e.g. `http_192.168.1.183_8081…`, and never opens them, so this is established from evidence, not from this document.)
2. **The server must listen on `192.168.1.183:8081`.** A loopback-only server could not serve that origin at all. Binding rule (§4.3): bind **exactly the configured address**, not `0.0.0.0`. Result: the iPad
   (same LAN) reaches it as today, and `http://localhost:8081` is **not served by anything**, so nothing can accidentally open a second library under that name.
3. **If `192.168.1.183` is not assigned to the computer when you launch, the launcher refuses.** It says, in words: *"This computer does not have the address 192.168.1.183 right now (it has …). Your library is not lost: it
   is kept for that address and reappears when the address returns. Writing Studio will not open any other address."* It never substitutes `localhost`, another IP, or another port. Nothing is bound. Nothing is opened.
4. **DHCP can change the address** (a router reboot, a lease expiry, a different Wi-Fi). The launcher cannot and must not fix this by itself (that would be a change of origin); the durable fix is outside the app: a **DHCP reservation for this
   laptop in the router** (preferred), or a static address in Windows. LAUNCH-0 reports whether `192.168.1.183` is DHCP or static and, if DHCP, how much lease time remains. If the address ever changes, the only way to
   carry a library to the new address is a backup and the staged Restore, a deliberate act, never automatic (D-025 P2). The launcher offers instructions for the reservation and a *Show what changed* panel; it has no "switch to the new address" button.
5. **iPad access is preserved by construction.** The iPad's own library lives in Safari under the *same* origin string; it keeps working only if the server answers at the same LAN address, which it does under the rule above. The Windows firewall
   must allow inbound connections for `node.exe` on the *Private* network profile (a *Public* network blocks inbound by default); the diagnostic reports which applies.
6. **The working origin is probably not a secure context** (plain `http` on a LAN address; browsers trust only `localhost`/`127.0.0.1` without HTTPS). To my knowledge that means no service worker and no `navigator.storage` there; the app has run there (Run 5, five
   practical checks, not integrity verification), so it evidently degrades gracefully, but *which* checks are skipped is **unverified**. This does not change the design; it is why the launcher never promises "offline from cache" for the working
   environment. A one-line check for you, optional: in the working window press F12 and run `window.isSecureContext`.
7. The live site (GitHub Pages) is yet another origin with its own library; no launcher can share a library between origins.
8. The server holds **no library data**. Stopping it cannot lose a manuscript; "safe shutdown" is about not interrupting an *update* and not leaving the port held.

## 3. Options considered (Node versus a separate C# server, as asked)

| | Option | One click | No console window | Nothing new to install | Exact LAN origin | Tested in the dev container | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | Status quo plus a tidier script | no | no | yes | yes | n/a | does not meet the brief |
| B | Hidden PowerShell | yes | mostly (flash) | yes | yes | no | fragile; poor error reporting |
| C | Native C# `WritingStudio.exe` built with the `csc.exe` that ships with Windows (`HttpListener`, tray) | yes | yes | yes (unsigned; SmartScreen) | yes, but **`HttpListener` binds a specific IP only with a URL reservation or administrator rights**, a known Windows friction | **no** (only the logic, re-written) | workable, **more fragile for the exact-IP rule**; second language; cannot be tested here |
| **D** | **Node core**: the `serve.js` idea grown into a launcher (`http` module binds any local IP without administrator rights) | yes | yes, with a `wscript` shim (§4.2) | **yes: Node is installed** | **yes** | **yes, almost completely** (Linux can bind `127.0.0.2` as a stand-in for the LAN address) | **recommended** |
| E | Brave "installed app" launched by the launcher on the same origin and profile | yes | yes | yes | yes | n/a | **adopted as the way the working environment opens** (§4.2) |
| F | Standalone WebView2/Tauri/Electron | yes | yes | no | **no: new origin, separate library** | no | long-term only (§8) |

**Why D beats C for you.** (1) The one rule that matters most, *bind the exact configured address without special rights*, is plain in Node and awkward in `HttpListener`. (2) Everything except the Windows shell edges (hidden start, launching Brave) is
**testable here in the container**: refusal when the address is missing, Host checking, conflict detection with a dummy listener, ZIP verification, kill-at-every-step install tests, the zero-outbound-connections check. (3) No second language, no compiler step, no unsigned binary
(a new `.exe` that opens ports is the thing SmartScreen and antivirus distrust). (4) Least maintenance: the launcher is a few plain JavaScript files in the same repository, readable in the same style as the app. **Costs, stated honestly:** it
depends on Node staying installed and at a known path (checked at every start, with a plain error if not); and there is no native tray icon without a dependency (see §4.2: a small control window replaces it).

## 4. Recommended architecture

### 4.0 Two environments, kept completely apart (owner requirement, preferences applied)

| | **My Writing Studio** | **Development Sandbox** |
| --- | --- | --- |
| Origin / address | **`http://192.168.1.183:8081`** exactly as configured; opened at **exactly** `http://192.168.1.183:8081/index.html?storage=v2` | **`http://localhost:8082`** |
| Server binds | the single address `192.168.1.183`, port 8081 | `127.0.0.1` (and `::1`, best effort), port 8082; never the LAN by default |
| Brave | the **existing installed Writing Studio app**: `brave.exe --profile-directory="Default" --app-id=<id>` (the id is read from your existing shortcut, as LAUNCH-0 does; if it cannot be found, `--app=<exact URL>` in the same profile reaches the same storage); **never a different profile** | a **separate user-data directory** owned by the launcher (`--user-data-dir=%LOCALAPPDATA%\WritingStudio\sandbox-profile`), so a different browser instance with its own storage |
| Build | the **working build** (`working.json`), changed only by an explicit *promote* | the **sandbox build** (`sandbox.json`); every newly installed update lands here first |
| Flags | **none are ever added.** Its URL is the one you confirmed (which already contains `?storage=v2` because that is how you open it today); the launcher has no control that edits it | optional, per launch, unticked: `?storage=v2`, `?staged=1`, `?diag=1`, and `?env=sandbox` for the badge (below) |
| Window shows | your normal app | a **Sandbox badge** (below) |

**Cross-use prevention** (each item is checked at run time and has a test in §10):
1. Different origin **and** different Brave user-data directory: two independent walls. Neither is relied on alone.
2. The ports cannot be configured equal; each server answers only its own `Host` (exact `192.168.1.183:8081`, or `localhost:8082`/`127.0.0.1:8082`) and refuses everything else with an explanation page.
3. The working launch URL is built from the confirmed string and **cannot** be combined with flags (unit test over every flag combination); the sandbox's `userDataDir` must differ from, and not be inside, your working `User Data` folder, or the launcher refuses.
4. **The launcher never reads, writes, clears, migrates or replaces browser storage, and never modifies a profile.** It starts Brave with a profile argument and a URL. It never creates anything inside your working profile.
5. **Promotion is explicit** (*Make this build My Writing Studio* shows commit, `CACHE_VERSION`, the rollback caveat of §4.5; needs a deliberate confirmation). Installing an update never touches the working build.
6. **Sandbox badge (your requirement).** A clearly visible badge needs the *app* to know it is the sandbox. Recommended, as its own tiny approved change: when the URL carries `?env=sandbox` the app shows a coloured bar and a `SANDBOX` title prefix (no storage logic, no data;
   the working environment never receives that parameter, and the launcher's control window shows the same badge). Until that change is approved, the sandbox is told apart by its address (`localhost:8082`), by the control window, and by a Brave profile colour you set once. The badge change is **not
   implemented and not assumed**; it is one of the two things I ask you to decide at the gate (§7).

**Workflow:** download the ZIP as today → *Update…* → approve → installed to the **sandbox** → *Open Development Sandbox* → test on the real device without a terminal, a port or a folder → if good, *Make this build My Writing Studio*; if not, leave it. Your working environment never moved.

### 4.1 Layout (per user, no administrator rights, nothing outside `%LOCALAPPDATA%\WritingStudio`)

```
%LOCALAPPDATA%\WritingStudio\
  launcher\                 the launcher's own JavaScript (copied once from a repository ZIP; updated only on your approval)
  config.json               { working: {origin, launchUrl, profileDirectory, appId}, sandbox: {origin, userDataDir}, braveExe, nodeExe, keep: 5 }   written once, from the diagnostic's findings, after you confirm
  working.json, sandbox.json   { build: "20261206-1530-b6bee7b" }   pointers, not symlinks
  builds\<date>-<time>-<commit7>\   one folder per approved build: exactly the app files + build.json (hashes, CACHE_VERSION, commit)
  control-profile\          a throw-away Brave user-data directory used only to show the control window (never your profile, never a library)
  sandbox-profile\          the sandbox's Brave user-data directory (created by Brave)
  launcher.lock             pid + control port, for single instance
  logs\launcher.log         ports, versions, errors, file names. Never manuscript text, never library data.
```
Each server reads its pointer per request, so **switching builds is a file write, not a restart, and nothing is locked.**

### 4.2 No terminal, one graphical interface

* **Entry:** two shortcuts (Desktop/Start menu): *Writing Studio launcher* (opens the control window) and, if you want them, *My Writing Studio* / *Development Sandbox* (open the control window and start that environment). Their target is
  `wscript.exe //nologo "%LOCALAPPDATA%\WritingStudio\launcher\start.vbs"`, whose three lines run `node.exe launcher.js` with window style 0 (hidden). No PowerShell, no console. **LAUNCH-0 TEST 2 checks this on your machine before anything is built on it.**
  Fatal start-up errors (Node missing, control port busy) are shown by the same `.vbs` as a message box, because there is no window yet to show them in.
* **The control window** (the "simple graphical interface"): a page served by the launcher on loopback only (`127.0.0.1:8090`, random per-run token, Host check) and shown by Brave in app mode with its **own throw-away `control-profile`** (so it can never touch your profile). It has:
  **My Writing Studio** [Start · Open · Stop] with its address and status (running / address not available / port busy) and the running build; **Development Sandbox** [Start · Open · Stop] with flag ticks and a SANDBOX badge;
  **Update…** (choose the downloaded ZIP); **Builds** (list, which is working/sandbox, promote); **Network** (the configured address, the addresses the computer has now, DHCP or static, the reservation instructions); **Details** (copyable log).
* **Tray icon:** acceptable to you, but Node cannot draw one without a dependency or a second program. **Not proposed**: the control window is the interface, and the launcher process is invisible when it is closed. A tray stub could be added later in C# if wanted; it would add a compiled file for little gain.
* **Single instance:** a second start finds `launcher.lock`, asks the running launcher (control port) to show its window, and exits.
* **Stop:** per environment, or *Stop everything* (servers close; nothing was holding library data).

### 4.3 Serving (the exact address)

* The working server binds **`192.168.1.183:8081` only** (from `config.working.origin`), after verifying the address is currently assigned to a network interface. Not assigned → refuse with the §2.3 message. **Never** falls back to `0.0.0.0`, `localhost`, another port or another IP.
* The sandbox server binds loopback `8082`. (iPad testing against the sandbox is possible later, with its own LAN bind and a separate origin; **off, not proposed now**.)
* **Existing server first:** if 8081 is already held (for example your PowerShell/`serve.js` server) the launcher reports *who* (program, PID, command line, which build it serves, the same facts LAUNCH-0 prints) and asks you to stop it; it never kills another process. A one-time hand-over is therefore: close the old window, press *Start*.
* Serves only the allowlisted files (`index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `js/`, `icons/`, as `pages.yml` and `serve.js`) at the site root, with `Cache-Control: no-store`; byte-identical to the ZIP; no path traversal; no docs/tests/backups.
* Rejects any request whose `Host` header is not its own configured host:port (DNS-rebinding and accidental second-origin protection).

### 4.4 Port and server detection

1. Ask `…/__ws/identity` on the configured address. It answers `{app:"writing-studio-launcher", env, build, pid}`; **if `env` matches, it is ours: reuse it** (no second instance, no second port). If it answers as the *other* environment, that is a configuration error and is reported.
2. Port held by something else → **conflict dialog** with the facts and *Try again* / *Details*; never a silent port change.
3. Port free and address assigned → start serving.

### 4.5 Updates (explicit approval, never automatic)

* **No background network access.** The launcher makes no outbound request. (Fetching from GitHub could be a later button; it would need its own approval.)
* *Update…* → you choose the downloaded ZIP (in the control window; it is read, not extracted into a visible folder). The launcher finds the app root inside GitHub's wrapper folder, checks the required files exist and parse, hashes every file, reads `CACHE_VERSION` and the commit id, and shows **one approval screen**: current → new build, commit, date, size, what changed in `CACHE_VERSION`, "not yet installed".
* *Install* → extract to `builds\….partial`, verify the hashes just written, rename into place, point **`sandbox.json`** at it. Any failure leaves the current builds untouched. Open pages keep the old code until reloaded.
* **Sandbox before promotion:** *Make this My Writing Studio* is available only for a build that has been the sandbox build, and needs a confirmation that shows what will change. Rollback is the same action in reverse (a pointer change).
* **Previous-version retention:** the **five most recent builds are kept** (your suggested default), and **nothing is ever deleted automatically**. Because deletion tooling is not approved, the launcher in fact keeps *every* build; *Builds* shows how many there are, their total size and which are older than the five, and says they can be removed by hand in
  Explorer (builds are unlocked folders, and the pointers show which two are in use). A *Remove old builds…* action, listing what it would remove and asking first, is a possible later decision, **not proposed now**.
* **Rollback caveat (real, tested in P2):** once a library has been switched by a staged restore (schema 2), builds from before D-025 P1 refuse to open it with a plain message and change nothing. *Builds* marks each build's commit and shows the note so a rollback is never a surprise.
* **Launcher updates** use the same flow (a ZIP you choose, explicit approval) and take effect at the next start.

### 4.6 Errors
Every failure is a window with: what happened, what is **unchanged**, what to try, *Copy details* (log lines; no manuscript text). Examples: address `192.168.1.183` not assigned; port busy and by whom; Node or Brave not found; ZIP is not a build; a file failed its hash; disk full.

### 4.7 What it deliberately does not do
No migration of library storage; no change of origin; no automatic install; no autostart; no kill of other programs; no change to firewall, network or router settings (it *explains* them); no telemetry; no change to the app code, backup format or other browsers' support (iPad Safari and every other browser keep using the website or the LAN address).
It never opens `localhost:8081`.

## 5. Risks

| Risk | Handling |
| --- | --- |
| **Wrong origin shows an empty library** (the most dangerous launcher failure) | exact configured URL; bind-the-exact-address; Host check; refusal if the address is missing; no fallback of any kind; the diagnostic first *proves* from folder names which origins hold data |
| **DHCP changes the address** | refusal with plain words; reservation instructions; library intact at the old address; move only by backup + staged Restore |
| Port 8081 held by the old PowerShell/`serve.js` server | conflict dialog names it; one-time hand-over; the old command still works as the rollback |
| Windows Firewall blocks the iPad | the diagnostic reports network category and `node.exe` rules; the launcher explains, never edits |
| Hidden start fails on this machine | LAUNCH-0 TEST 2 proves `wscript` hidden start before it is relied on; fallback is a 20-line C# stub (not a server) |
| Installed Brave app opens something else | launched with your existing shortcut's profile and app id, or `--app=<exact URL>` in the same profile; both reach the same storage; the first working launch is one you watch (§10, item 1) |
| Node removed/upgraded | path checked at every start; clear message; launcher holds no data |
| A launcher bug | it holds no library data; the old server command remains available; nothing is promoted without confirmation; the sandbox comes first |
| Cannot run Windows in the dev container | The server, binding rules (stand-in address), Host check, conflicts, ZIP/build store, kill tests are container-tested. **Unverified until you run them:** hidden start, Brave launching (installed app and `--app`), firewall behaviour, `192.168.1.183` specifics, iPad reachability. Labelled as such in every report. |

## 6. Questions that remain

The earlier questions are answered by your 2026-12-06 messages (address, Node, Brave paths, profile, 8082, five builds, tray acceptable, sandbox badge wanted). Still open:

1. **Run LAUNCH-0** (one double-click) and paste the report: it settles which origins hold data, whether `192.168.1.183` is DHCP, the network category, the firewall, what holds 8081 now, the installed app shortcut, and whether a hidden start works.
2. **Sandbox badge:** approve the small flag-driven app change (`?env=sandbox`) as its own item (D-030)? Recommended.
3. Is a **DHCP reservation** for the laptop in your router something you can set (I will give steps once the report shows your adapter), or do you prefer a static address in Windows?
4. For the **control window**, is "Brave in app mode with its own throw-away profile" acceptable, or would you rather it open in your default browser? (The former cannot touch your library.)

## 7. Recommended stages, and the next approval gate

* **LAUNCH-0 (approved; diagnostic written and tested in the container; awaiting your run):** read-only; reports facts; two optional temporary tests described separately (§ in its README). **You run it once.**
* **Gate (needs your decision):** read the LAUNCH-0 report with me, then approve or amend the design above (in particular the exact-address binding and the control-window approach), and decide the badge (§6 Q2).
* **LAUNCH-1a — engine, sandbox first (container-tested):** config, address-assigned check, exact-address bind, Host check, identity, conflict detection, build pointers, local serving of an already-extracted build; command-line only. Tests: refusal with the address missing, 20 repeated launches, dummy-listener conflict, zero outbound connections. **Never launches the working environment.**
* **LAUNCH-1b — windowless start and control window:** `start.vbs`, control page, Brave launch of the sandbox (own profile). Windows checklist run by you. Then, only after you have used the sandbox, **My Writing Studio** (exact URL, installed app, your profile), with you watching the first launch and confirming your library appears.
* **LAUNCH-2 — approved updates and build store;** **LAUNCH-3 — polish** (shortcuts, uninstall = delete the folder, release of the launcher).
* Nothing touches your working origin until you say so.

## 8. Longer-term: a standalone desktop application

**Feasible technically, not recommended as a replacement, and not before the storage and merge work settles.** A WebView2/Tauri/Electron app keeps its own storage: **your Brave library is not visible to it**; the only path is backup → staged Restore into it, after which there are two libraries that drift
apart, the situation CLAUDE.md warns about. It would also add a second thing to build, sign and update, and diverge from "vanilla HTML/JS, no build step". The web app stays the single codebase and the cross-platform target (including iPad Safari). Order of preference: (1) this launcher; (2) the
installed Brave app on the same origin and profile (a tab-less window, same library, no new code; **you already have this**); (3) a native shell only if file-system storage ever becomes a requirement, introduced through the staged Restore with a real-device test first.

## 9. What this asks for

Review of this revision; **you run LAUNCH-0 once and share the report**; the decisions in §6. Not asked for: any launcher code beyond the diagnostic, any change to the app, any network feature, anything touching your library or origin.

## 10. Acceptance criteria (for LAUNCH-1 to LAUNCH-3; each is tested before it is claimed)

**Origin and environments**
1. One click on *My Writing Studio* starts the server on `192.168.1.183:8081` and opens the installed app in the **existing profile** at exactly `http://192.168.1.183:8081/index.html?storage=v2`, and the library that was there before is there. *(Windows, owner, watched; never by an automated test.)*
2. **The configured address missing → nothing is bound or opened**; the refusal names the address and the current ones; no other address, host or port is ever used (container test with a stand-in address that does not exist; unit test over every configuration).
3. `localhost:8081` and `127.0.0.1:8081` are **not served** by the working environment, and a request with any other `Host` is refused (container test).
4. One click on *Development Sandbox* opens an isolated Brave instance at `localhost:8082`, with only the ticked flags and a visible SANDBOX badge (badge: if approved); it cannot see the working library (empty on first launch).
5. Ports differ and cannot be configured equal; each server serves only its own pointer and `Host`; the sandbox `userDataDir` is refused if it equals or lies inside the working `User Data` folder.
6. The launcher never reads, writes, clears, migrates or replaces browser storage, never modifies or creates anything inside a profile of yours, and never deletes a profile or build (file-system watcher test on a fake profile).
7. The working launch URL cannot be combined with any flag (unit test over every combination).

**Server, ports, shutdown, no terminal**
8. Launching when our server is already running reuses it (20 repeated launches, no second instance or port); a foreign program on the port yields the conflict screen with its identity, never a silent change, never a kill.
9. Stop closes only the launcher's servers, finishes an in-progress update step first, leaves nothing listening.
10. No console or PowerShell window appears in ordinary use *(Windows, owner)*; every failure is a window with what is unchanged and *Copy details*.
11. The control window's token and Host check refuse requests from other pages and other machines (container test); it is reachable only on loopback.

**Updates and builds**
12. Zero outbound connections by the launcher (packet-level check in the container).
13. A ZIP that is not a build, is truncated or has a bad or missing file is refused with the reason; installed builds are untouched.
14. An install killed at every step leaves previous builds and both pointers intact and no half-built folder served.
15. A new build is installed to the **sandbox only**; promotion requires sandbox first and a confirmation showing commit, `CACHE_VERSION` and the rollback caveat; the five most recent builds are retained and **no build is ever deleted by the launcher**.
16. Served bytes equal the ZIP's bytes (hash comparison); `sw.js`/`CACHE_VERSION` are served unmodified.

**Compatibility**
17. The app, its storage, the backup format and every other browser (including iPad Safari) are unchanged; the full existing regression passes; the only app change is the optional `?env=sandbox` badge, with its own tests, if approved.
18. Everything not run on a real Windows machine is labelled **unverified** in the report.
