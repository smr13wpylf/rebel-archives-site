# LAUNCH-0 diagnostic (read-only)

Part of the launcher investigation ([docs/LAUNCHER_PROPOSAL.md](../../docs/LAUNCHER_PROPOSAL.md), D-028). It exists so you do not have to
gather environment facts by hand.

**Why there is no double-click file.** The first version was `run-diagnostic.cmd`. **Smart App Control blocked it** on the owner's laptop: unsigned scripts started
through the Windows shell are untrusted, and the diagnostic (like the launcher) must work with Smart App Control **on**, with no exception and nothing disabled
([the failure is recorded](../../docs/DEVICE_TEST_RESULTS.md)). A `.cmd`, `.vbs`, `.ps1` or a program built on your machine would all hit the same wall.
What does not: **`node.exe`, which is signed software you already have, reading a `.js` file as data.** That is also how you start `serve.js` today.

**One action** (the same kind of command you already use for `serve.js`; from the repository folder):

```bash
node tools/launch0/diagnose.js
```

Then paste the report (it is also on the clipboard and in `%TEMP%\writing-studio-launch0-report.txt`). It asks "y/N" before its one optional test; pressing Enter skips it.
Add `--pause` if you start it some way that closes the window when it finishes.

## What it does by default (read-only)

* Windows version and **build** (Smart App Control exists only on Windows 11; it is read, not assumed), the **Smart App Control state**, PowerShell's language mode, and whether `node.exe` and `brave.exe` carry valid signatures.
* Network addresses (DHCP or static), network category (when PowerShell allows it), firewall state, the inbound rules naming `node.exe`, and **what they mean per network category** (Block rules win over Allow rules).
* Free disk space and the size of one build (the published app files).
* Who is listening on ports 8081, 8082 and 8090, with which command, and which app version a plain `GET /sw.js` on this computer reports.
* Finds Brave and lists its profile **folder names**. For the working profile it lists **every entry, by name and size, under** `IndexedDB`, `Storage`, `WebStorage`, `Local Storage`, `Service Worker`, `File System` and `Web Applications`, so a storage layout the tool does not recognise (a SQLite-style store, a storage-bucket folder) is **shown, not skipped**. Origins are recognised only from the traditional name `<scheme>_<host>_<port>.indexeddb.leveldb`; **an origin missing from that list is not evidence that nothing is stored.** It also lists other Brave user-data folders (other channels), other profiles' recognised origins, and the `--user-data-dir` of a running Brave. It never opens, copies or reads a file inside those folders.
* Finds installed Brave web-app shortcuts by reading the `.lnk` files as bytes (no script, no COM) and the arguments they use, and **computes which start URL each installed app's ID corresponds to** (Chromium derives the ID from that URL: SHA-256 twice, first 16 bytes, hex mapped to a-p; the code is checked against a real public ID in the tests). A match says which URL, hence which origin, the app opens; it does not say what is stored there.
* Prints the **steps you run yourself in the browser** to confirm the working origin and the apps (`brave://web-app-internals`; in each app's DevTools console `location.origin` and `indexedDB.databases()`, which lists names and versions only).
* It uses only signed system programs (`ipconfig`, `netstat`, `tasklist`, `netsh`, `reg`, `clip`) and a few inline PowerShell cmdlets; **anything that is blocked is reported as blocked and the rest continues.**

## One optional test, asked first (default: no)

**Temporary listeners**: for about a second each, on a port the operating system picks (never 8081/8082/8090), on `127.0.0.1`, `0.0.0.0` and each private LAN address; connected to once from the same program, then closed. Nothing is served.
(An earlier "hidden start" test using `conhost.exe --headless` was run once on the owner's laptop, **failed**, and has been removed; undocumented start mechanisms are not pursued.)

## What it never does

Start a persistent server, install anything, write to a browser profile or any storage, change firewall/network/registry settings (it only *reads* the registry), read manuscripts or file contents
inside a profile, or contact anything but this computer. It writes only the report under your temp directory.

The report contains private LAN addresses, folder names and sizes, with your user folder name replaced. Read it before sharing it.

Options: `--no-prompt` (skip the test), `--bind-test`, `--pause`, `--expect <url>`, `--brave <path>`, `--profile <folder>`, `--user-data <folder>` (inspect another Brave user-data folder, for example an isolated test profile).
Defaults are your confirmed values (working URL `http://192.168.1.183:8081/index.html?storage=v2`, Brave under Program Files, profile `Default`).

## Tests

`node tests/launch0.test.js` checks the parsers and conclusions on Windows-style sample text (any machine). The Windows-only commands themselves
(`netstat`, `reg`, `ipconfig`, `netsh`, shortcut reading) can only be exercised on Windows; the first real run is the owner's.
