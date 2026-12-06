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

Then paste the report (it is also on the clipboard and in `%TEMP%\writing-studio-launch0-report.txt`). It asks "y/N" before each of two optional tests; pressing Enter skips them.
Add `--pause` if you start it some way that closes the window when it finishes.

## What it does by default (read-only)

* Windows version and **build** (Smart App Control exists only on Windows 11; it is read, not assumed), the **Smart App Control state**, PowerShell's language mode, and whether `node.exe` and `brave.exe` carry valid signatures.
* Network addresses (DHCP or static), network category (when PowerShell allows it), firewall state and any rule naming `node.exe`.
* Who is listening on ports 8081, 8082 and 8090, with which command, and which app version a plain `GET /sw.js` on this computer reports.
* Finds Brave and lists its profile **folder names**. For the working profile it lists the **names** of the folders under `IndexedDB`, which spell out
  which origins hold stored data (`http_192.168.1.183_8081…` is the LAN-IP origin; `http_localhost_8081…` would be a different, separate library) and their sizes.
  It never opens, copies or reads a file inside those folders.
* Finds installed Brave web-app shortcuts by reading the `.lnk` files as bytes (no script, no COM) and the arguments they use.
* It uses only signed system programs (`ipconfig`, `netstat`, `tasklist`, `netsh`, `reg`, `clip`) and a few inline PowerShell cmdlets; **anything that is blocked is reported as blocked and the rest continues.**

## Two optional tests, each asked separately (default: no)

1. **Temporary listeners**: for about a second each, on a port the operating system picks (never 8081/8082/8090), on `127.0.0.1`, `0.0.0.0` and each private
   LAN address; connected to once from the same program, then closed. Nothing is served.
2. **Hidden start**: asks the signed Windows console host (`conhost.exe --headless`) to run `node` on a one-line probe file in a new folder under your temp directory, checks it ran, deletes the
   folder, and asks whether any window flashed. No script is run; no shortcut is created. (`conhost --headless` is not formally documented by Microsoft; this finds out whether it works on your build.)

## What it never does

Start a persistent server, install anything, write to a browser profile or any storage, change firewall/network/registry settings (it only *reads* the registry), read manuscripts or file contents
inside a profile, or contact anything but this computer. It writes only the report (and test 2's temporary folder) under your temp directory.

The report contains private LAN addresses, folder names and sizes, with your user folder name replaced. Read it before sharing it.

Options: `--no-prompt` (skip both tests), `--bind-test`, `--windowless-test`, `--pause`, `--expect <url>`, `--brave <path>`, `--profile <folder>`.
Defaults are your confirmed values (working URL `http://192.168.1.183:8081/index.html?storage=v2`, Brave under Program Files, profile `Default`).

## Tests

`node tests/launch0.test.js` checks the parsers and conclusions on Windows-style sample text (any machine). The Windows-only commands themselves
(`netstat`, `reg`, `ipconfig`, `netsh`, shortcut reading) can only be exercised on Windows; the first real run is the owner's.
