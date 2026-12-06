# LAUNCH-0 diagnostic (read-only)

Part of the launcher investigation ([docs/LAUNCHER_PROPOSAL.md](../../docs/LAUNCHER_PROPOSAL.md), D-028). It exists so you do not have to
gather environment facts by hand.

**One action:** double-click `run-diagnostic.cmd` (or run `node tools/launch0/diagnose.js`). Then paste the report (it is already on the clipboard and in
`%TEMP%\writing-studio-launch0-report.txt`).

## What it does by default (read-only)

* Windows / Node versions, network addresses (DHCP or static), network category (Private/Public), firewall state.
* Who is listening on ports 8081, 8082 and 8090, with which command, and which app version a plain `GET /sw.js` on this computer reports.
* Finds Brave and lists its profile **folder names**. For the working profile it lists the **names** of the folders under `IndexedDB`, which spell out
  which origins hold stored data (`http_192.168.1.183_8081…` is the LAN-IP origin; `http_localhost_8081…` would be a different, separate library) and their sizes.
  It never opens, copies or reads a file inside those folders.
* Finds installed Brave web-app shortcuts and the arguments they use.
* Checks which tools a launcher could rely on (PowerShell, wscript, csc.exe, git).

## Two optional tests, each asked separately (default: no)

1. **Temporary listeners** — for about a second each, on a port the operating system picks (never 8081/8082/8090), on `127.0.0.1`, `0.0.0.0` and each private
   LAN address; connected to once from the same program, then closed. Nothing is served.
2. **Windowless start** — writes a 3-line probe into a new folder under your temp directory, runs it through `wscript` with a hidden window, checks it ran, deletes the folder,
   and asks whether any window flashed.

## What it never does

Start a persistent server, install anything, write to a browser profile or any storage, change firewall/network/registry settings, read manuscripts or file contents
inside a profile, or contact anything but this computer. It writes only the report (and test 2's temporary folder) under your temp directory.

The report contains private LAN addresses, folder names and sizes, with your user folder name replaced. Read it before sharing it.

Options: `--no-prompt` (skip both tests), `--bind-test`, `--windowless-test`, `--expect <url>`, `--brave <path>`, `--profile <folder>`.
Defaults are your confirmed values (working URL `http://192.168.1.183:8081/index.html?storage=v2`, Brave under Program Files, profile `Default`).

## Tests

`node tests/launch0.test.js` checks the parsers and conclusions on Windows-style sample text (any machine). The Windows-only commands themselves
(`netstat`, `Get-Net*`, shortcut reading) can only be exercised on Windows; the first real run is the owner's.
