# Writing Studio launcher engine, stage LAUNCH-1a

Command line only. **Sandbox only.** Part of the launcher plan ([docs/LAUNCHER_PROPOSAL.md](../../docs/LAUNCHER_PROPOSAL.md) section 12, [D-028](../../docs/DECISIONS.md)).
It is JavaScript run by the signed `node.exe` as data, so Smart App Control needs no exception. It opens **no browser**, makes **no shortcut**, touches **no browser
profile**, makes **no outbound connection**, uses **no PowerShell**, and has **no code that deletes anything**. The working environment is unreachable: every
`working ...` command is refused, and a configuration that claims the working environment is verified is refused.

```bash
node tools/launcher/launcher.js --help
```

It needs the `tools/launch0/` folder next to it (it reuses that folder's tested Windows-output parsers). Both are in the repository ZIP you already download.

## The five kinds of storage, kept apart

| Role | Default place | Can be elsewhere (e.g. an SD card)? | What the engine does with it |
| --- | --- | --- | --- |
| **Launcher** (configuration, logs, pointers, state) | `%LOCALAPPDATA%\WritingStudio` (`--home`) | no: it is the anchor and must always be readable | writes small files; keeps pointers here so they survive a pulled card |
| **Builds** (application build storage) | `<home>\builds` | **yes**: `init --builds E:\WritingStudioBuilds` | stores and serves builds; **space is checked on this volume** |
| **Backups** (exported library backups) | `<home>\backups` | **yes**: `init --backups ...` | only set up, marked and reported in 1a (nothing is written there yet) |
| **Temp** (temporary processing files) | `<home>\tmp` | yes | the device-test report; later, ZIP extraction. Never inside builds or backups |
| **Browser storage** (Brave's profile and its databases) | not ours | **reference only** (`--brave-user-data`) | **never read, written, moved or listed.** Used only to refuse any configuration that would put a location inside it |

Builds, backups and temp each get a small marker file (`.writing-studio-volume.json`) when `init` sets them up; the configuration records its id. **Every
operation checks it first.** So these all fail safely, saying what happened and that nothing was changed and no other location was used:

* the card is unplugged (the folder is missing);
* the card comes back under a different drive letter (the configured path is the only path; the configuration is never re-pointed by itself);
* a different card, or an empty folder, appears at the same path (no marker, or the wrong marker);
* the card disappears **during** an import (the old build and the pointers are untouched; a half-written `.partial-` folder is never served and never deleted);
* the card is pulled **while serving** (requests get `503` with the reason; serving resumes when it is back, without a restart).

`init` refuses a location whose parent folder does not exist (a missing drive is not conjured up). To use a card: create a folder on it first, e.g. `E:\WritingStudioBuilds`.

## Commands

```text
init [--home D] [--builds D] [--backups D] [--temp D] [--brave-user-data D]
config show | validate
builds import <folder> [--use] [--commit abc1234]    space checked on the destination volume BEFORE anything is written
builds list | verify [id] | use <id>
sandbox start | stop | status
check                                                read-only report (no PowerShell: reg, ipconfig, netsh, netstat, tasklist)
selftest                                             start the sandbox, try to break its rules from Node itself, stop it
device-test [--builds D]                             the whole device milestone in one command
```

* **Exact address.** The sandbox binds the configured loopback addresses only (`127.0.0.1` required, `::1` optional, port 8082): never `0.0.0.0`, never another port. A required
  address that is not assigned means **nothing at all is bound**. A request whose `Host` is not exactly one of its own names gets `421`.
* **Conflicts.** If the port is held by something else, it reports who (on Windows, from `netstat`/`tasklist`) and stops. It never kills a program and never tries another port. If our own
  sandbox is already running, a second `start` says so and exits 0 (no second instance).
* **Safe shutdown.** Ctrl+C, `sandbox stop` (a token-protected request), or closing the window: it stops accepting, finishes responses in flight, closes, releases the port, and records the state. A stalled client is cut off after 10 s.
  A crash leaves the state as "running"; the next `status`/`stop` recognises that and says so.
* **Builds and pointers.** A build is the app's published files plus `build.json` (size and SHA-256 of every file). Import copies only the published allowlist, writes into `.partial-...`, reads it back and re-hashes, then renames.
  The sandbox pointer is replaced by write-temp, flush, rename (always the old one or the new one; the replaced one is kept as `sandbox.prev.json`). Switching builds needs no restart.
* **Nothing is ever deleted.** The five most recent builds are the suggested retention: older ones are only *marked*. Remove old builds or a leftover `.partial-` folder by hand in Explorer if you want the space.
* **Disk-space preflight.** Needed = the files (rounded to whole clusters) + the larger of 50 MB and 10 %. Free space is read from the volume that will receive the files. If it cannot be read, the answer is no.

## The device milestone (one command)

On the laptop, in the repository folder (Smart App Control on, nothing else needed):

```bash
node tools/launcher/launcher.js device-test
```

It sets up `%LOCALAPPDATA%\WritingStudio` if it is not there, imports **this** folder as a build and chooses it for the sandbox, simulates the three space cases, prints the read-only system report, and runs the
self-test against the real sandbox on `127.0.0.1:8082` (about 20 checks, five start/stop cycles, a conflict simulated on a different port). The report is on your clipboard and in the `tmp` folder. It opens no browser and
touches no profile. Everything it creates is inside `%LOCALAPPDATA%\WritingStudio`.

**Optional, same milestone, only if the SD card is in:** create a folder on the card (for example `E:\WritingStudioBuilds`), then
`node tools/launcher/launcher.js device-test --home "%LOCALAPPDATA%\WritingStudio-sd" --builds "E:\WritingStudioBuilds"`. The report then shows the card's own free space and that the build, the space check and the serving all happened on the card.

## Tests

`node tests/launcher.test.js` (156 checks; synthetic folders; stand-in addresses `127.0.0.2` and a non-assigned `192.0.2.77`). See [tests/README.md](../../tests/README.md). They include a failure injected at **every** file-system step of an import and of a pointer write, real `SIGKILL`s at sampled steps, removable storage disappearing / changing letter / being replaced / being pulled while serving, and static checks that nothing deletes, nothing is a script or executable, nothing uses PowerShell, nothing changes firewall or network settings, and nothing connects anywhere but loopback.
**Not tested here (needs your laptop):** the Windows commands' real output, the real `192.168.1.183`, an actual SD card, Smart App Control.
