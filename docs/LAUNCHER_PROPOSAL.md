# Proposal: a Windows launcher and update manager for Writing Studio

**Status: revision 5 (2026-12-08). LAUNCH-1a (the sandbox-only command-line engine, section 12) is APPROVED WITH AMENDMENTS and BUILT, tested in the container only; nothing of it has run on the laptop yet. The control window, shortcuts, ZIP updates, promotion and everything for the working environment remain proposals.** Revision 5 adds configurable, independently checked storage locations including removable media (§4.10, criteria 34-37) and records what was built (§12 "As built"). Earlier status line: revision 4, for review. Revision 4 (2026-12-08) responds to the owner's **real-device LAUNCH-0 results** ([recorded](DEVICE_TEST_RESULTS.md)): the Node diagnostic **ran with Smart App Control on**, which settles the architecture question;
`conhost --headless` **failed**; the machine has **only 4.18 GB free**; the LAN address is **DHCP**; the firewall has Allow (Public) and Block (Private) rules for `node.exe`; and the diagnostic's IndexedDB inventory **could not account for the working origin**, which turned out to be a limit of the inventory, **not** a finding about the library.
Revision 4 therefore: records the accepted choices (§0), adds a **verification gate V** that blocks every working-environment step until the origin, profile and installed-app identity are positively confirmed (§2B), removes the undocumented hidden start (§4.2), adds a **disk-space preflight** (§4.8), documents the **network, DHCP and firewall** facts without touching them (§4.9), corrects an earlier firewall statement (§2, item 5), extends the acceptance criteria (§10, items 26-33) and presents the **revised LAUNCH-1a engine scope for review** (§12). Revision 3 (2026-12-06) answered the Smart App Control failure of `run-diagnostic.cmd`; revision 2 the origin correction.
Decision record: [D-028](DECISIONS.md). Roadmap: [TASKS.md](TASKS.md), item "LAUNCH". The separately scoped fix for the premature "Saved" label is [its own proposal](SAVE_STATUS_FIX_PROPOSAL.md) (D-029).

## 0. Accepted by the owner (2026-12-08) and the standing limits

**Accepted:** the **Node-based** architecture; a **minimised console** as the guaranteed fallback and, now, the default entry; a **graphical control panel** instead of a tray icon; a clearly visible **Sandbox badge** (still needs its own implementation approval); **five previous builds** as the suggested retention, **no automatic deletion**; **explicit approval** for every update and every promotion; **no paid code-signing service** at this stage. **Priority:** reliable one-click operation, no manual server management in ordinary use. **No further experiments with undocumented hidden-start mechanisms** unless there is a compelling practical benefit.
**Still in force:** no LAUNCH-1 implementation before approval; no automatic updates; no storage migration; no browser-profile modification; no production deployment or merge to `main`; no deletion tooling; no activation in the working library; Smart App Control stays on, no exceptions; router, firewall rules and network classification are never changed.

## 1. The problem, in the owner's words, and the brief

Updating means downloading a ZIP, extracting it, stopping and starting a PowerShell server by hand, fighting port conflicts and locked folders. Every manual step is time taken from writing and a chance to
open the app at the wrong address. **"Please minimize manual configuration and terminal interaction. The primary purpose of the launcher is to eliminate these maintenance requirements during ordinary use."**

Confirmed environment: **Windows 11 Home 26H2, build 26300.10075, Smart App Control on** (real-device report, 2026-12-08; the earlier "Windows 10" was the registry product name); Brave at `C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe`; working profile `…\Brave-Browser\User Data\Default`
(`--profile-directory="Default"`); Node.js v24.18.0; today's server `node tests/device/serve.js 8081`; working address **`http://192.168.1.183:8081/index.html?storage=v2`**; working build `849569f`;
Writing Studio already installed as a Brave desktop application; sandbox port 8082.

## 2. The constraint that decides everything: the exact origin (corrected)

Your library lives in **Brave's IndexedDB for one profile, keyed by origin = scheme + host + port**. For your working library the origin is **`http://192.168.1.183:8081`**: the laptop's LAN address.
Not `localhost`. It is not in the build folder and not on the server. Consequences, all of which shape the design:

1. **`http://192.168.1.183:8081`, `http://localhost:8081` and `http://127.0.0.1:8081` are three different origins, i.e. three separate libraries.** The first is yours. If `localhost:8081` has anything at all it is a separate, probably empty, library.
   The launcher therefore never assumes `localhost`; it reproduces the configured origin and URL **character for character**. (**Correction, 2026-12-08:** an earlier revision said LAUNCH-0 "establishes from evidence" which origin holds your library, by the *names* of the folders under `IndexedDB`. The real-device run showed that this inventory is **incomplete**: it read one naming convention in one profile, and it did **not** list `http://192.168.1.183:8081`. That means the inventory missed something, **not** that anything was lost; see §2B. Nothing in this proposal assumes the library is at the LAN address until gate V says so.)
2. **The server must listen on `192.168.1.183:8081`.** A loopback-only server could not serve that origin at all. Binding rule (§4.3): bind **exactly the configured address**, not `0.0.0.0`. Result: the iPad
   (same LAN) reaches it as today, and `http://localhost:8081` is **not served by anything**, so nothing can accidentally open a second library under that name.
3. **If `192.168.1.183` is not assigned to the computer when you launch, the launcher refuses.** It says, in words: *"This computer does not have the address 192.168.1.183 right now (it has …). Your library is not lost: it
   is kept for that address and reappears when the address returns. Writing Studio will not open any other address."* It never substitutes `localhost`, another IP, or another port. Nothing is bound. Nothing is opened.
4. **DHCP can change the address** (a router reboot, a lease expiry, a different Wi-Fi). The launcher cannot and must not fix this by itself (that would be a change of origin); the durable fix is outside the app: a **DHCP reservation for this
   laptop in the router** (preferred), or a static address in Windows. LAUNCH-0 reports whether `192.168.1.183` is DHCP or static and, if DHCP, how much lease time remains. If the address ever changes, the only way to
   carry a library to the new address is a backup and the staged Restore, a deliberate act, never automatic (D-025 P2). The launcher offers instructions for the reservation and a *Show what changed* panel; it has no "switch to the new address" button.
5. **iPad access is preserved by construction.** The iPad's own library lives in Safari under the *same* origin string; it keeps working only if the server answers at the same LAN address, which it does under the rule above. **Firewall (corrected 2026-12-08):** the report lists inbound rules for `node.exe`: **Allow on Public (x2)** and **Block on Private (x2)**, all enabled, and the network "Wi-Fi" is **Public**. Windows applies a Block rule in preference to an Allow rule, so inbound is **allowed now** (Public) and would be **blocked if the network were ever reclassified Private**. The earlier statement here, "Private is needed for iPad access", was wrong for this machine. The iPad connection itself has **not** been tested (§4.9).
6. **The working origin is probably not a secure context** (plain `http` on a LAN address; browsers trust only `localhost`/`127.0.0.1` without HTTPS). To my knowledge that means no service worker and no `navigator.storage` there; the app has run there (Run 5, five
   practical checks, not integrity verification), so it evidently degrades gracefully, but *which* checks are skipped is **unverified**. This does not change the design; it is why the launcher never promises "offline from cache" for the working
   environment. A one-line check for you, optional: in the working window press F12 and run `window.isSecureContext`.
7. The live site (GitHub Pages) is yet another origin with its own library; no launcher can share a library between origins.
8. The server holds **no library data**. Stopping it cannot lose a manuscript; "safe shutdown" is about not interrupting an *update* and not leaving the port held.

## 2B. Gate V: positively verifying the working origin, profile and installed app (before anything touches the working environment)

**Why.** Browser storage is per origin **and** per browser profile. Two installed Writing Studio apps exist (ids `callidaobbkgdohkfompedamaiflonjm` and `peocpgoabjkckbcggefbjclpfjcfhcap`). Computing both IDs offline (the rule was validated against a real public ID first; each match is an exact 128-bit hash) shows: `callidaobbkgdohkfompedamaiflonjm` was installed from **`https://smr13wpylf.github.io/rebel-archives-site/`** (the **GitHub Pages** origin) and `peocpgoabjkckbcggefbjclpfjcfhcap` from **`http://192.168.1.183:8081/`** (the LAN origin). **Two apps, two origins, two separate libraries.** An app's ID says which URL it opens; it does not say what is stored there, in which profile, or which of the two holds the manuscripts the owner works in. The installed LAN app's start URL has no `index.html` and no `?storage=v2` (same origin; by code reading the app keeps using the separate-record storage once a library lives there, unverified on the device). The earlier belief (Run 5, the working address `http://192.168.1.183:8081/index.html?storage=v2` with build `849569f`) is the owner's report and is **not contradicted**, but it is **not yet verified against the browser's own storage**, and a launcher that guessed wrong would show an empty library or, worse, invite a restore into the wrong place.

**The gate: all three must hold, recorded in `config.json` by the owner's confirmation, before the launcher may start, open or promote anything for the working environment.**
* **V1: origin.** The browser itself reports the origin of the working window: `location.origin` printed in the installed app's DevTools console (§ the diagnostic prints the exact two lines), and it equals the configured `working.origin` character for character. The same console lists `indexedDB.databases()`: **names and versions only**; nothing is opened, exported or copied.
* **V2: installed-app identity.** The app ID in the shortcut or `brave://web-app-internals` maps to a `start_url`/`manifest_id` whose origin equals V1. (The diagnostic computes the ID of candidate URLs; a match is supporting evidence, the browser page is the proof.)
* **V3: profile.** The profile folder that actually holds that app and that origin (the shortcut's `--profile-directory`, and the folder name under which Brave lists the app) is the one in `config.working.profileDirectory`, and the user-data directory is the default one unless a different one is named in the shortcut or the Brave command line. A library found in another profile, another Brave channel or an isolated test profile is **reported as such, never merged or copied**.
**What gate V never does:** open, read, copy, export or modify any file inside a profile; write to browser storage; infer from absence. Failure of V is an *unknown*, not a conclusion: the launcher keeps the working environment disabled and says which of V1-V3 is unconfirmed.

**The storage-layout question (why the inventory was incomplete).** Sources read 2026-12-08: Chromium's IndexedDB code has a "legacy" location for **default-bucket, first-party** storage (`IndexedDB/<scheme>_<host>_<port>.indexeddb.leveldb` plus a `.blob` folder), while **non-default storage buckets and partitioned third-party storage** are kept under other paths; and Chromium announced (blink-dev PSA, December 2025) that IndexedDB is being **rewritten on SQLite**. The exact names of the newer folders are **not confirmed** by anything I could read, and which layout the owner's Brave build uses is **unknown**. LAUNCH-0 version 3 therefore lists **every** entry under the profile's `IndexedDB`, `Storage`, `WebStorage`, `Local Storage`, `Service Worker`, `File System` and `Web Applications` folders by name and size, flags anything unrecognised or SQLite-like, lists other Brave user-data folders and the user-data directory of a running Brave, and records the app IDs the profile knows. **None of this opens a database.** Even a complete listing could not name the origin of a layout it does not recognise; that is why V1 is read from the browser, not from the disk.

## 2A. Smart App Control (real-device failure, and what follows from it)

**Observed (owner, real device):** Smart App Control blocked `run-diagnostic.cmd`. Recorded in [DEVICE_TEST_RESULTS.md](DEVICE_TEST_RESULTS.md). **Resolved by the second real-device run (2026-12-08): Windows 11 Home 26H2, build 26300.10075, Smart App Control enabled, and the Node diagnostic ran under it**, with `node.exe` and `brave.exe` both reporting valid signatures. The earlier "Windows 10" was the registry product name. **The Node route is verified on the device**, no exception needed.

**What the public documentation says (sources at the end; none of it is a test on your machine):**
* Smart App Control blocks apps that are unsigned or whose signature is invalid, unless Microsoft's cloud reputation service already knows and trusts them; **there is no per-app bypass**; the only alternatives are asking the developer to sign or turning the feature off, and **turning it off is one-way** (it cannot be turned back on without resetting the PC), which is why the owner is right to refuse that.
* Smart App Control covers **scripts** as well as programs: code loaded by the operating system loader *and by script engines*; many script types from an untrusted origin are blocked when started through the Windows shell (a double-click). A script file extracted from a downloaded ZIP carries a "Mark of the Web" from the download.
* Microsoft's own wording differs by feature: App Control for Business does not directly control `cmd.exe` batch files but controls what they launch, and puts PowerShell in **Constrained Language Mode** when script enforcement is active. What exactly blocked a `.cmd` here (unsigned, Mark of the Web, or both) is **not established**.
* Signed software can still be blocked while it has no reputation (community reports, unverified), and locally built programs are unsigned: **Smart App Control is documented as a poor fit for building and running your own executables.**

**What follows for the design (inferred, and testable by the revised diagnostic):**
1. **Ruled out:** anything that is an unsigned script run by a Windows script host or shell: `.cmd`, `.bat`, `.ps1`, `.vbs`/`.wsf` through `wscript`; and anything built on your machine: the C# `csc.exe` launcher (Option C below). Not because they are impossible to write, but because the only ways to run them are the exceptions you have ruled out.
2. **What can work without any exception:** *signed software that you already have, running our files as data.* `node.exe` (signed by the OpenJS Foundation, expected to verify as valid), `brave.exe` (signed by Brave), and the signed Windows tools (`ipconfig`, `netstat`, `reg`, `conhost`…). A `.js` file is not a script for a Windows script host; it is input to a signed program, and that is how you start `serve.js` today. **This is a reason for the Node design that did not exist in revision 2.**
   **Verified on the owner's laptop (2026-12-08):** the diagnostic ran, signed Node reading a `.js` file as data, with Smart App Control on.
3. **Nothing the launcher ships may be an executable or a Windows script.** Its files are `.js`, `.json`, `.html`, `.css` (data to Node and Brave). The shortcut files that start it are `.lnk` shortcuts created on your machine (a downloaded `.lnk` carries the Mark of the Web); they are not scripts, and their targets are signed programs only.
4. The launcher **must not need PowerShell** at all (it may be in Constrained Language Mode, or blocked): it uses `ipconfig`, `netstat`, `tasklist`, `netsh` and `reg` and reads `.lnk` files as bytes. The diagnostic already does, using PowerShell cmdlets only as a best-effort extra, reported as blocked when blocked.

## 3. Options considered (Node versus a separate C# server, as asked)

| | Option | One click | No console window | Nothing new to install | Exact LAN origin | Tested in the dev container | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | Status quo plus a tidier script | no | no | yes | yes | n/a | does not meet the brief |
| B | Hidden PowerShell script (`.ps1`) or `.vbs`/`.cmd` shim | yes | mostly (flash) | **no: unsigned scripts are blocked by Smart App Control** | yes | no | **ruled out** (Smart App Control) |
| C | Native C# `WritingStudio.exe` built with the `csc.exe` that ships with Windows (`HttpListener`, tray) | yes | yes | **no: unsigned, locally built, so Smart App Control blocks it** | yes, but **`HttpListener` binds a specific IP only with a URL reservation or administrator rights**, a known Windows friction | **no** | **ruled out** (Smart App Control) unless signed (§11) |
| **D** | **Node core**: the `serve.js` idea grown into a launcher (`http` module binds any local IP without administrator rights) | yes | see §4.2 (a local shortcut to signed programs; **no script host**) | **yes: Node is installed** | **yes** | **yes, almost completely** (Linux can bind `127.0.0.2` as a stand-in for the LAN address) | **recommended** |
| E | Brave "installed app" launched by the launcher on the same origin and profile | yes | yes | yes | yes | n/a | **adopted as the way the working environment opens** (§4.2) |
| F | Standalone WebView2/Tauri/Electron | yes | yes | no | **no: new origin, separate library** | no | long-term only (§8) |

**Why D beats C for you.** (1) The one rule that matters most, *bind the exact configured address without special rights*, is plain in Node and awkward in `HttpListener`. (2) Everything except the Windows shell edges (hidden start, launching Brave) is
**testable here in the container**: refusal when the address is missing, Host checking, conflict detection with a dummy listener, ZIP verification, kill-at-every-step install tests, the zero-outbound-connections check. (3) No second language, no compiler step, **no unsigned program: every executable involved is signed software you already have, which is what Smart App Control accepts without an exception** (§2A). (4) Least maintenance: the launcher is a few plain JavaScript files in the same repository, readable in the same style as the app. **Costs, stated honestly:** it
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
  launcher\                 the launcher's own JavaScript (data for node.exe; no executables or scripts; copied once from a repository ZIP; updated only on your approval)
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

* **Entry (revision 4):** a **`.lnk` shortcut on your machine whose target is `node.exe` and whose argument is the launcher's `launcher.js`, set to run *Minimized***. Documented, no script host, no PowerShell, nothing that Smart App Control reads as a script. **The minimised console window stays in the taskbar while the launcher runs** (closing it stops the servers; nothing is lost, they hold no library data). This is the **default entry, not merely a fallback**, because the owner's real-device test showed the alternatives are not reliable:
  * **`conhost.exe --headless` FAILED on the owner's laptop** (node did not run). It is undocumented by Microsoft; **dropped, and the diagnostic's TEST 2 is removed.** No further experiments with undocumented hidden-start mechanisms (owner's instruction).
  * A hidden `powershell.exe Start-Process` is documented but depends on PowerShell (which the launcher must not need, criterion 22) and may flash; **not proposed.** A Task Scheduler entry changes system configuration; **not proposed.**
  * **What replaces the missing "no window":** as soon as the launcher starts, it opens its **control window** (below) in Brave, so the control window is what you look at; the minimised console is only the running process. One click on the shortcut gives the control window; *Start* and *Open* inside it do the rest. A hidden start can be revisited later **only** with a compelling practical benefit and a documented mechanism.
  **Who makes the shortcut:** the launcher writes the `.lnk` itself the first time you run `node launcher.js --make-shortcuts` (a file written locally by Node has no Mark of the Web; the `.lnk` format is plain bytes), or you create it in two clicks in Explorer. **That one command is the only terminal use, once.** Fatal start-up errors (Node missing, control port busy) are written to `logs\launcher.log` and shown in the control window; with a minimised console they are also visible in that console.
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
* **Before extracting anything (§4.8):** the launcher states how much space the install needs and how much is free, and refuses if there is not enough.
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

### 4.8 Disk-space preflight (owner requirement; real device has only 4.18 GB free)

* **Before any extraction** the launcher computes the space an update needs: the **sum of the sizes of the files it will write** (read from the ZIP's central directory or the source folder) **plus** a safety margin (the larger of 50 MB and 10 %), each file rounded up to whole clusters (the staging folder is the only copy while it is being written; a later ZIP stage will add its extraction space), and compares it with the free space of **the volume that will actually receive the files: the configured builds location, which may be an SD card** (`fs.statfs` on that folder; never silently the system drive). The approval screen shows **both numbers** ("this update needs about X MB; Y GB is free").
* **If there is not enough, it refuses before writing a byte** and says how much more is needed. It **never deletes** existing builds, backups, logs or browser storage to make room, and never offers to clear browser data. The only remedy it names is yours to take: free space yourself, for example by removing build folders by hand in Explorer.
* **Measured size of one build:** the published app files are about **0.7 MB** (708,199 bytes in this tree); a repository ZIP is about 0.7 MB compressed, about 2 MB extracted. With five builds, under 4 MB, so **the launcher itself is not at risk at 4.18 GB free**; the real exposure is the *library*: a large-library backup file, a staged restore (backup file + staged copy + live copy) and Brave's own storage, which are outside the launcher. Space is therefore also reported at launch (a plain "low" notice under a stated threshold, default 2 GB, no action taken).
* **Deferred:** large real-device staged-restore tests (hundreds of MB to a gigabyte or more of library) wait until there is enough free space; they are not run on 4.18 GB.

### 4.9 Network, DHCP and firewall (documented, never changed)

* **DHCP dependency (real device, 2026-12-08):** `192.168.1.183` is assigned by **DHCP**; the lease was due to expire **2026-12-08 7:18:40 PM**. DHCP usually renews the same address, but nothing guarantees it. If the address changes, the working origin is **unreachable, not lost**; the library at the old address is intact and reappears when the address returns; a library at a new address would start empty. Durable fix: a **DHCP reservation** in the router (or a static address), done by the owner **outside this project**; this project does not touch router settings and the launcher has no "switch to the new address" button.
* **Windows Firewall as reported (a reading of the rules, not a test):** inbound rules for `node.exe`: Allow (Public) x2, Block (Private) x2, all enabled; network "Wi-Fi" is **Public**. Windows applies a Block rule over an Allow rule: inbound to `node.exe` is **allowed on Public, blocked if the network were reclassified Private**. The launcher **reports** this (it re-reads the rules and the category and says whether inbound is allowed) and **never** adds, changes or removes a rule, never changes the network category, never asks for administrator rights.
* **iPad connectivity is not established.** The diagnostic's listeners were reached only from the laptop itself. **The owner verifies from the iPad**, separately, that the existing server address still opens, before and after any launcher step that could affect it. The launcher's first working-environment launch is never accepted without that check.
* `localhost` resolves to `::1` first on this machine, so the sandbox server binds **both** `127.0.0.1` and `::1`, or the app opens a browser on `127.0.0.1:8082` explicitly. (A different host name is a different origin, so the choice is fixed in configuration, not guessed at launch.)

### 4.10 Storage roles, and storage that can disappear (owner amendment, 2026-12-08)

The owner may use an SD card as temporary extra space until a desktop becomes the dedicated server, so the launcher separates **five kinds of storage**, each of which can fail on its own:

| Role | Where | Configurable independently? |
| --- | --- | --- |
| **Launcher** configuration, logs, pointers, state | `%LOCALAPPDATA%\WritingStudio` | the anchor; always internal and readable |
| **Builds** (application build storage) | default `<home>\builds` | **yes** (e.g. `E:\WritingStudioBuilds`) |
| **Backups** (exported library backups) | default `<home>\backups` | **yes** (set up and checked in 1a; nothing is written there yet) |
| **Temp** (temporary processing files) | default `<home>\tmp` | yes; never inside builds or backups |
| **Active browser database storage** (Brave's profile) | Brave's own | **never moved, read, written or listed**; a reference only, used to refuse any location inside it |

Rules: (1) disk-space checks always ask the volume of the location that will receive the files; (2) each data location carries a marker whose id is recorded in the configuration and checked before every operation, so an unplugged card, a card that returns under another drive letter, a different card at the same path, or a card pulled during an operation all end in a refusal that says what happened, that nothing was changed and that **no other location was used**; the configuration is **never re-pointed by itself**; (3) pointers live on the internal launcher folder, so they remain readable when the card is out, and an import interrupted at any step leaves existing builds and pointers intact and its partial folder unserved; (4) a location whose parent folder does not exist (a drive that is not there) is not created.
A card is **removable and may be slower, may be formatted FAT32 or exFAT, and may be pulled at any moment**; builds are small (about 0.7 MB each), so the exposure is availability, not capacity. **Not verified until it runs on the real card:** write and flush behaviour on FAT32/exFAT, drive-letter changes in practice, and what Windows does to a process holding files on a pulled card.

## 5. Risks

| Risk | Handling |
| --- | --- |
| **Wrong origin shows an empty library** (the most dangerous launcher failure) | exact configured URL; bind-the-exact-address; Host check; refusal if the address is missing; no fallback of any kind; **gate V (§2B): the browser itself must report the origin; folder names alone proved insufficient on the real device** |
| **Mistaking an incomplete inventory for data loss** | stated in every report; absence is *unknown*, never a finding; V1 is read from the browser, never inferred from the disk |
| **Low disk space** (4.18 GB free) | preflight before extraction (§4.8); refuse; never delete; large tests deferred |
| **DHCP changes the address** | refusal with plain words; reservation instructions; library intact at the old address; move only by backup + staged Restore |
| Port 8081 held by the old PowerShell/`serve.js` server | conflict dialog names it; one-time hand-over; the old command still works as the rollback |
| Windows Firewall blocks the iPad | allowed now (Allow-on-Public rule applies), **would be blocked if the network became Private** (Block rule wins); the diagnostic and launcher report this and never edit rules or classification; the iPad is verified separately by the owner |
| **Smart App Control blocks something the launcher needs** (real-device failure, §2A) | Everything shipped is data for signed programs; nothing is an executable or a Windows script; every step is verified on your laptop with Smart App Control **on**; no exception is ever requested. If the hidden start is unavailable the minimised console is the fallback. |
| No hidden start | `conhost --headless` failed on the device; the minimised console is the supported entry (§4.2); the control window is what you look at |
| Installed Brave app opens something else | launched with your existing shortcut's profile and app id, or `--app=<exact URL>` in the same profile; both reach the same storage; the first working launch is one you watch (§10, item 1) |
| Node removed/upgraded | path checked at every start; clear message; launcher holds no data |
| A launcher bug | it holds no library data; the old server command remains available; nothing is promoted without confirmation; the sandbox comes first |
| Cannot run Windows in the dev container | The server, binding rules (stand-in address), Host check, conflicts, ZIP/build store, kill tests are container-tested. **Unverified until you run them:** hidden start, Brave launching (installed app and `--app`), firewall behaviour, `192.168.1.183` specifics, iPad reachability. Labelled as such in every report. |

## 6. Questions that remain

Answered by the owner's 2026-12-06 and 2026-12-08 messages: address, Node, Brave paths, ports, five builds, control panel instead of tray, minimised-console fallback, explicit approvals, no paid signing, Windows version (11 Home 26H2). Still open:

1. **Gate V (blocks everything for the working environment):** run diagnostic version 3 (`node tools/launch0/diagnose.js`), then in **each** installed Writing Studio app press F12 and run the two lines the report prints (origin and `indexedDB.databases()` names only), and read `brave://web-app-internals` for the two app IDs. Share the printed lines (no manuscript text appears in them). **Which origin and profile hold the library you consider the working one, and which of the two installed apps do you use?** I will not assume.
2. **Sandbox badge:** approve the small flag-driven app change (`?env=sandbox`) as its own item (D-030)? Recommended; **not implemented**.
3. **DHCP reservation** in your router (outside this project), or a static address in Windows: yours to decide and perform; I will not touch either.
4. **iPad connectivity:** verify from the iPad that the server address still opens, now and after each launcher step that could affect it.
5. **Free space:** ~4.18 GB. Nothing in the launcher needs more, but large staged-restore tests should wait for more room; tell me when there is.

## 7. Recommended stages, and the next approval gate

* **LAUNCH-0 (approved; attempt 1 FAILED: Smart App Control blocked `run-diagnostic.cmd`; attempt 2 SUCCEEDED on the real device with Smart App Control on, 2026-12-08; version 3 written and tested in the container, awaiting your run):** read-only; run as `node tools/launch0/diagnose.js`; version 3 adds the complete storage-area listing, installed-app identity, firewall evaluation and disk numbers, and drops the conhost test. **You run it once more, plus the browser steps of gate V.**
* **Gate (needs your decision):** read the LAUNCH-0 report with me, then approve or amend the design above (in particular the exact-address binding and the control-window approach), and decide the badge (§6 Q2).
* **LAUNCH-1a — engine, sandbox only (container-tested): scope in §12, for your review. Not started.** **Never launches the working environment**, which stays blocked by gate V.
* **LAUNCH-1b — minimised-console shortcut and control window:** the shortcut of §4.2 (tested with Smart App Control on), control page, Brave launch of the sandbox (own profile). Windows checklist run by you. Then, only after you have used the sandbox, **My Writing Studio** (exact URL, installed app, your profile), with you watching the first launch and confirming your library appears.
* **LAUNCH-2 — approved updates and build store;** **LAUNCH-3 — polish** (shortcuts, uninstall = delete the folder, release of the launcher).
* Nothing touches your working origin until you say so.

## 8. Longer-term: a standalone desktop application

**Feasible technically, not recommended as a replacement, and not before the storage and merge work settles.** A WebView2/Tauri/Electron app keeps its own storage: **your Brave library is not visible to it**; the only path is backup → staged Restore into it, after which there are two libraries that drift
apart, the situation CLAUDE.md warns about. It would also add a second thing to build, sign and update, and diverge from "vanilla HTML/JS, no build step". The web app stays the single codebase and the cross-platform target (including iPad Safari). Order of preference: (1) this launcher; (2) the
installed Brave app on the same origin and profile (a tab-less window, same library, no new code; **you already have this**); (3) a native shell only if file-system storage ever becomes a requirement, introduced through the staged Restore with a real-device test first.

## 9. What this asks for

Review of this revision and of the LAUNCH-1a scope (§12); **you run LAUNCH-0 version 3 and the browser steps of gate V and share the printed lines**; the decisions in §6. Not asked for: any launcher code beyond the diagnostic, any change to the app, any network feature, anything touching your library or origin.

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

**Smart App Control and normal Windows protections (owner requirement, added after the real-device failure; each is verified on the owner's laptop with Smart App Control ON, by the owner)**
19. **Smart App Control stays on.** The launcher, its first-run steps, its updates and its documentation never ask for, and never need: turning Smart App Control or SmartScreen off, an exclusion, trusting a certificate, running as administrator, changing an execution policy, or unblocking a file. A release that needs any of these fails acceptance.
20. **Nothing shipped is an executable or a Windows script.** A static check over the release's file list (container test) fails on any `.exe .dll .com .scr .msi .cmd .bat .ps1 .psm1 .vbs .vbe .wsf .hta .jse` or other launchable type; the launcher is `.js`, `.json`, `.html`, `.css` and the like, run as data by signed `node.exe` and `brave.exe`.
21. **Only signed programs are started**, and only the ones the configuration names: `node.exe`, `brave.exe`, and signed Windows system tools (`netstat`, `ipconfig`, `tasklist`, `netsh`, `reg`, `explorer`). The launcher checks at start that `node.exe` and `brave.exe` verify as signed and says so in plain words if not.
22. **The launcher does not depend on PowerShell.** It works with PowerShell blocked or in Constrained Language Mode (test: every system query has a non-PowerShell path and a "blocked" outcome that continues).
23. **No terminal in ordinary use; one terminal command, once, is allowed for set-up** (making the shortcuts). A failed hidden start falls back to a minimised console, never to an error or a request for an exception.
24. The Smart App Control state, the Windows build and the signature status are recorded in the first report, so a block is diagnosable and the result is attributable to the right configuration (Smart App Control on, evaluation, or off).
25. Everything that works with Smart App Control on is also expected to work with it off; only the on case is the acceptance gate.

**Verification, disk space and network (owner requirements, 2026-12-08)**
26. **Gate V (§2B) blocks the working environment.** Without a recorded V1, V2 and V3 confirmation the launcher cannot start, open or promote anything for the working environment, and says which is missing (container test over every combination; the working environment is unreachable by any command in LAUNCH-1a).
27. **The launcher infers nothing from absence:** an origin not found in a listing is reported *unknown*, never "no data" or "lost"; nothing in the launcher, its reports or its docs turns an inventory gap into a conclusion about a library (grep test over message strings).
28. **Disk-space preflight:** before any extraction the launcher reports the space the update needs and the space free, and **refuses with nothing written** if free space is insufficient (container test with a stubbed `statfs`, including exactly-at-the-margin, below, and unreadable).
29. **The launcher never deletes** existing builds, backups, logs or browser storage, for space or any other reason (file-system watcher test; no delete code path exists, static check).
30. **Network documentation and hands-off:** the launcher reads the DHCP/static state, the network category and the `node.exe` firewall rules and reports whether inbound is allowed; it makes **no** change to router, firewall rules, network classification or adapter settings and never requests administrator rights (static check: no `netsh ... add/set/delete`, no `Set-Net*`, no `reg add`).
31. **iPad connectivity is verified separately by the owner** from the iPad before the first working-environment acceptance and again after any step that could affect the server; it is never marked passed from the laptop alone.
32. **Real-device results are labelled** as real hardware or headless Chromium in every report; anything run only in the container is marked unverified.
33. **The minimised-console entry works with Smart App Control on** and is the only entry that must work for acceptance; no undocumented mechanism is required for any criterion.

**Storage locations and removable media (owner amendment, 2026-12-08)**
34. The five storage roles are configured and checked **independently**; the build location can be on another volume; the active browser storage is a reference only and nothing is ever placed inside it or inside a folder that contains it (container test over every combination, including Windows path rules).
35. Disk-space checks ask **the destination volume**, and refuse when it cannot be read (container test with a stubbed `statfs` per location).
36. A location that is **missing, at another path, replaced by another volume, or removed during an operation** is refused with a plain message, **never substituted**, and leaves every existing build and pointer intact (container test: failure injected at each step, real `SIGKILL` at sampled steps, location pulled while serving).
37. Real removable media (an SD card) passes the same milestone on the laptop (owner, one command, optional until the card is in use).

## 11. Code signing: what it would take, and why it is not proposed

**Not needed** for the recommended design (§2A: only signed software that is already installed runs, and our files are data). It becomes relevant only if a native `.exe`, a tray icon or a script host entry point is wanted later. Findings, from public pages read on 2026-12-06 (prices change, individual eligibility is the uncertain part; **verify before buying anything**):

| Route | Cost (as published) | Fit |
| --- | --- | --- |
| **No signing; signed Node + Brave run our data files** | none | **recommended**; verified by the owner on the laptop |
| **Microsoft Artifact Signing** (formerly Trusted Signing), Basic plan | **about US$9.99 per month** for up to 5,000 signatures, billed from account creation | cheapest route; **individual identity validation is reported (community, not confirmed) as limited to the USA and Canada and new individual onboarding as paused**; organisations need a verifiable history; whether Smart App Control accepts its certificates is **not confirmed** by what I found |
| **Individual-validated (IV) certificate**, e.g. SSL.com | **about US$129 per year** (two-year term about US$116 per year); certificates are now capped at about 15 months' validity | needs the key on hardware or a cloud-signing service (extra; a 30-day trial is offered): **recurring cost and an annual renewal chore** |
| **Cloud HSM signing**, e.g. DigiCert KeyLocker | **about US$65 per month** per certificate (12-month term) | too heavy for a personal tool |
| Self-signed or a private root you add | free | **is a security exception** (it requires trusting a certificate in the system store) and Smart App Control still requires a trusted public chain: **rejected by your requirement** |
| Microsoft Store package | developer account fee, review, packaging | reported (community) to bypass Smart App Control; **not proposed**: it removes the "plain files, GitHub Pages, no build step" simplicity |

Also: a valid signature **does not guarantee** that Smart App Control lets a *new* program run; low-reputation signed software has been reported blocked until it is widely used (community reports). **Cost of owning a signed launcher:** about US$120 to US$200 per year at best, the renewal and signing steps in every release, and identity validation. **Owner decision (2026-12-08): no paid code-signing service at this stage.** **Recommendation: do not sign; do not ship executables.** If a tray icon is ever wanted, revisit with Artifact Signing if the owner is eligible.

### Sources (read 2026-12-06)

* Microsoft, [Smart App Control FAQ](https://support.microsoft.com/windows/smart-app-control-faq-285ea03d-fa88-4d56-882e-6698afdb7003): untrusted/unsigned apps are blocked; no per-app bypass.
* Microsoft Learn, [Test your app with Smart App Control](https://learn.microsoft.com/windows/apps/develop/smart-app-control/test-your-app-with-smart-app-control); [Script enforcement](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/app-control-for-business/design/script-enforcement); [How App Control works with PowerShell](https://learn.microsoft.com/en-us/powershell/scripting/security/app-control/how-app-control-works).
* Eric Lawrence, [Smart App Control](https://textslashplain.com/2026/04/28/smart-app-control/) (scripts and the Mark of the Web; community analysis).
* Microsoft, [Artifact Signing pricing](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/), [FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq), and Microsoft Q&A threads on individual eligibility (community).
* SSL.com, [eSigner pricing](https://ssl.com/guide/esigner-pricing-for-code-signing/); DigiCert, [code signing comparison](https://digicert.com/signing/compare-code-signing-certificates).
* Microsoft Terminal issue tracker, [conhost headless mode](https://www.github.com/microsoft/terminal/issues/15311) (undocumented flag).

## 12. LAUNCH-1a: scope, as approved with amendments, and as built (engine only, sandbox only)

**Purpose.** A command-line engine, testable almost entirely in the container, that proves the parts of the launcher that can go wrong silently: binding exactly the configured address, refusing when it is missing, answering only its own `Host`, detecting conflicts, storing and pointing at builds, and refusing when there is not enough room. **It can start only the Development Sandbox.** The working environment is not reachable by any command.

**In scope**
1. **Configuration** (`config.json`, validated): two environments; ports must differ; sandbox `userDataDir` must differ from and not lie inside the working `User Data` folder; the working entry carries `verified: false` and cannot be set true by the engine (gate V is the owner's confirmation, recorded by hand in a later stage); unknown keys rejected.
2. **Address-assigned check** (`os.networkInterfaces`, injectable) and **exact-address bind** (no `0.0.0.0`, no substitution); sandbox binds `127.0.0.1` **and** `::1` on 8082 (`localhost` resolves to `::1` first on the device).
3. **Server:** allowlisted files only, `Cache-Control: no-store`, path-traversal proof, exact `Host` check (anything else gets an explanation page), `/__ws/identity` answering `{app, env, build, pid}`.
4. **Conflict detection:** identity probe first (reuse if ours; error if it is the other environment); a foreign listener is **reported** (program/PID where available), never killed, never bypassed by another port.
5. **Build store:** import **from an already-extracted folder** (no ZIP reading yet): hash every file, write `builds\<date>-<time>-<commit7>\` via `.partial` and rename, `build.json`, atomic pointer files (`sandbox.json`); **the working pointer is read-only in this stage.**
6. **Disk preflight (§4.8)** before any import; refuses with nothing written; reports needed vs free.
7. **Logging:** `logs\launcher.log`, no library data, no manuscript text; never outside `%LOCALAPPDATA%\WritingStudio` (a test-configurable root).
8. **Read-only reports:** `check` (Windows build, Smart App Control, signatures via the same non-PowerShell paths as the diagnostic, addresses and DHCP/static, firewall verdict per category, free space), `builds list`.
9. **CLI:** `node launcher.js sandbox start | stop | status`, `builds import <folder>`, `builds list`, `check`, `selftest`. `selftest` makes its HTTP requests **from Node itself**, so **no browser is opened and no browser profile is touched**.

**Out of scope (each a later, separately approved stage):** the control window; launching Brave; shortcuts (`--make-shortcuts`); ZIP reading and the approval screen; promotion; the working environment in any form; the Sandbox badge (`?env=sandbox`); any deletion tool; any change to the app code, backup format, storage, `sw.js` or `index.html`; any use of PowerShell.

**Container tests (all synthetic; a stand-in address such as `127.0.0.2` plays the LAN address):** configuration validation (equal ports, nested user-data directories, unknown keys, `verified` forced false); refusal with the configured address missing, with nothing bound; bind exactly the stand-in and nothing else (`0.0.0.0`/`127.0.0.1` do not answer); Host check (matching, mismatched, absent, case, port); identity reuse and the "other environment" error; foreign-listener conflict report without a kill and without a port change; 20 repeated launches, no second instance; import of a good folder, a folder missing a required file, a corrupted file, a path-traversal name; kill at every step of an import leaves previous builds and pointers intact and no `.partial` served; pointer atomicity; **preflight over a stubbed `statfs`** (plenty, exactly at the margin, below, unreadable); **no code path deletes anything** (static check plus file-system watcher); **no outbound connections** (packet-level check); **nothing writes outside the configured root**; static checks (criteria 20, 29, 30: no executable or script types shipped, no `netsh ... add/set/delete`, no `reg add`, no administrator request); the working environment is unreachable by every command; served bytes equal the source bytes; full existing regression unchanged.

**What I cannot test here and will label unverified until you run it on the laptop:** Windows `netsh`/`reg`/`ipconfig` parsing beyond the sample text; the real `192.168.1.183` bind (shown possible by the diagnostic's TEST 1, but not by this engine); Smart App Control behaviour of the new files (the static check plus your run); `localhost`/`::1` dual-stack on Windows; reading the real firewall verdict; **iPad reachability (yours to check, §4.9)**; behaviour at 4.18 GB free.

**Acceptance for LAUNCH-1a:** criteria 2, 3, 5, 6 (engine part), 8, 12-16 (engine part: the import and pointer parts), 18-22, 26-30 and 32 above pass in the container, and your two real-device runs (`node launcher.js check` and `selftest`, read-only, Smart App Control on) report cleanly. **Not accepted until then, and not started before you approve this scope.**

**Decisions requested at this gate:** (a) approve or amend the §12 scope; (b) the answers to §6 (gate V first); (c) whether the diagnostic should be run once more (version 3) before the scope is approved. My recommendation: **run version 3 first**, because the working-origin question changes what the launcher's configuration holds, though it does **not** change the engine scope above, which never touches the working environment.

### As built (2026-12-08) and what is still unverified

**Where:** `tools/launcher/` (not published: the site is assembled from an allowlist), documented in its [README](../tools/launcher/README.md); tests `tests/launcher.test.js` (156 checks, in `run-all`). **Run only in the container.**

**Built, per the owner's priorities:** sandbox-only server engine; configuration validation (unknown keys refused, loopback-only sandbox, ports must differ, `working.verified` must be false, no location inside the browser's storage); **exact-address binding** (all-or-nothing; a required address that is not assigned binds nothing); **conflict detection** (identity probe, foreign listener reported with holder on Windows, other-environment error, never a kill, never another port); **safe shutdown** (in-flight responses finish, new connections refused, stalled clients cut off after a timeout, port released, state recorded, crash recognised as stale); **build storage** (allowlisted import, `.partial` staging, read-back verification, rename, manifest with SHA-256 of every file); **configurable build location** with the **five storage roles**, volume markers and refusal on unplugged / changed / replaced / pulled storage (§4.10); **disk-space preflight** on the destination volume; **atomic pointer management** (temp, flush, rename, previous kept, damaged pointers reported not repaired); **read-only diagnostics** (`check`, no PowerShell); **synthetic regression testing**; a consolidated `device-test` command for the device milestone. Node only; no executables or scripts; a minimised console is the entry (no shortcut is made yet).

**Amendments recorded (owner):** gate V is **retained for working-library integration but is not a prerequisite for the sandbox engine**, and the missing LAN-origin inventory entry may simply reflect an empty development environment (the owner's imported research files are not in the application being inspected); **nothing in these documents treats it as loss or damage**. The Sandbox badge is a **separately scoped task** (see [SANDBOX_BADGE_PROPOSAL.md](SANDBOX_BADGE_PROPOSAL.md)) and is not in the engine. Deferred until their own gates: further diagnostic runs, gate V verification, iPad connectivity testing, large real-device restore tests, ZIP installation and promotion, automatic updates, storage migration, desktop-server integration, P3 and L1. No PR subscription.

**Test coverage (container, synthetic):** configuration (33 checks incl. Windows path rules); removable storage (disconnected, other path, other volume, same path with another marker, wrong role, missing drive, pulled while serving, restored); failure injected at **each** file-system step of an import (every step, alternating `EIO`/`ENOENT`) and at each step of a pointer write; real `SIGKILL` of an import at sampled steps; disk preflight (cluster rounding, margin, exactly-at-limit, below, unreadable, destination volume vs system drive); import (allowlist, symlinks, missing files, no `CACHE_VERSION`, duplicate, tampering found by `verify`); exact binding on stand-in addresses, Host check, hostile paths (17), method restrictions, identity, token-protected shutdown, 20 repeated launches, conflict with a foreign listener, other-environment error, shutdown with a 6 MB response in flight and with a stalled client; the CLI as real processes (start, 19 repeats, SIGKILL then restart, stop from another process, Ctrl+C); the whole flow with every write recorded (only inside the configured roots) and every connection recorded (loopback only); static checks (no delete call, no PowerShell, no `netsh`/`reg` that changes anything, no network module beyond `http`/`net`, no process signalled except liveness, no listener on all interfaces, only `.js`/`.md` files, the working environment unreachable). **Four deliberate breakages (marker check removed, pointer written in place, Host check disabled, space asked of the wrong volume) were each caught by the suite.** One genuine flaw was found by the self-test while building: the server let the URL parser rewrite `\` to `/`, so `/js\app.js` was served as `/js/app.js`; it now judges the raw path and refuses.

**Limitations and unverified (labelled as such):**
* **Nothing has run on Windows.** Real `reg`/`ipconfig`/`netsh`/`netstat`/`tasklist` output is parsed by tested parsers fed sample text; the first real run is the device milestone.
* **The real `192.168.1.183`** is not used by this stage (the working environment is out of scope); exact-address binding is proved on `127.0.0.2` here and, for the LAN address itself, by the LAUNCH-0 listener test on the laptop.
* **Removable media** is simulated with folders that disappear, move or are replaced; FAT32/exFAT behaviour, flush semantics and a real pull are **unverified until the card is used**.
* `::1` binding is exercised only where the machine has it (this container does not: the optional-address path is what ran).
* Windows may briefly refuse a read during the atomic pointer rename; a bounded retry is in place and is **untested on Windows**.
* The state file's shutdown token is readable by anyone who can read the launcher folder; it protects against other web pages and other machines (loopback, `Host` check, token), not against another local user.
* No browser is involved, so nothing here shows the sandbox *app* working in Brave; that is the next milestone.
* The engine does not yet read ZIPs, make shortcuts, open a window or open Brave.

**The device milestone: one command, once** (full text in the [README](../tools/launcher/README.md)): `node tools/launcher/launcher.js device-test`, optionally repeated with `--builds <folder on the SD card>`. It needs no browser, no iPad, no gate V and touches nothing outside `%LOCALAPPDATA%\WritingStudio` (and the card folder you name).

**Next approval gate.** (1) Review this implementation; (2) **optionally** run the device milestone and paste the report (the control window should be built on a validated engine, but you decide whether to validate first or accept the container results); (3) approve the next milestone, **LAUNCH-1b: the graphical control panel** (a page served on loopback and shown by Brave in app mode with its own throw-away profile, the minimised-console shortcut written by `--make-shortcuts`, start/stop/open for the sandbox, builds list, storage page). It would still start only the sandbox, in its own browser profile, and would not touch your profile. Gate V, iPad testing, ZIP installation, promotion and the working environment stay on their own later gates.
