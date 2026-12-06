/* LAUNCH-0: a read-only diagnostic for the Windows launcher proposal (docs/LAUNCHER_PROPOSAL.md, D-028).
   One action:   node tools/launch0/diagnose.js        (or double-click run-diagnostic.cmd)

   What it does by default (READ-ONLY, no listener, nothing installed, no configuration changed):
     - looks at this computer: Windows/Node versions, network addresses (and whether each comes from DHCP), network category, firewall state;
     - looks at who is listening on ports 8081, 8082 and 8090, with what command, and asks that server (a plain GET of /sw.js on your own
       machine) which app version it serves;
     - finds Brave, lists its profile FOLDER NAMES and, for the working profile, the NAMES of the folders under IndexedDB, which spell out
       exactly which origins hold stored data (e.g. http_192.168.1.183_8081). It never opens, copies or reads any file inside those folders;
     - finds installed Brave web-app shortcuts (Start Menu / Desktop) and the arguments they use;
     - checks the tools a launcher could rely on (PowerShell, csc.exe, wscript, git).
   It then ASKS before each of two optional tests, described here and again on screen:
     TEST 1  temporary listeners: for about one second each, on a port the operating system chooses (NOT 8081/8082/8090), on 127.0.0.1,
             on 0.0.0.0 and on each private LAN address; each is connected to once from this same program and closed at once. Nothing is served.
     TEST 2  windowless start: writes a 3-line probe into a new folder under your temp directory, runs it through wscript with a hidden window,
             checks that it ran, and deletes the folder. It asks you whether any window flashed.
   It never reads manuscripts, never touches a browser profile's contents, never writes anywhere but your temp directory (the report, and TEST 2's
   probe folder), and contacts nothing but this computer. The report is copied to your clipboard and saved to
   %TEMP%\writing-studio-launch0-report.txt. It contains private LAN addresses, folder names and file sizes; read it before you send it.
   Options: --no-prompt (skip both tests)  --bind-test  --windowless-test  --expect <url>  --brave <path>  --profile <folder> */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), dns = require('dns'), cp = require('child_process'), readline = require('readline');
const L = require('./lib.js');

const argv = process.argv.slice(2);
const flag = n => argv.indexOf('--' + n) >= 0;
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const isWin = process.platform === 'win32';
const EXPECT_URL = opt('expect', 'http://192.168.1.183:8081/index.html?storage=v2');
const BRAVE_EXE = opt('brave', 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe');
const PROFILE_DIR = opt('profile', 'Default');
const expectedOrigin = (() => { try { return new URL(EXPECT_URL).origin; } catch (e) { return null; } })();
const expectedHostIp = expectedOrigin ? new URL(expectedOrigin).hostname : null;
const HOME = os.homedir(), USER = (() => { try { return os.userInfo().username; } catch (e) { return ''; } })();
const redact = s => L.redactPath(s, HOME, USER);

const lines = [];
const out = s => { lines.push(s); process.stdout.write(s + '\n'); };
const head = s => { out(''); out('== ' + s + ' =='); };
const note = s => out('   ' + s);

const sh = (cmd, args, timeout) => { try { return cp.execFileSync(cmd, args, { encoding: 'utf8', timeout: timeout || 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 25 }); } catch (e) { return null; } };
const ps = (script, timeout) => sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], timeout || 25000);
const sizeLabel = b => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b >= 1e6 ? Math.round(b / 1e6) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' KB' : b + ' B';
const readSafe = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };

function dirSize(dir, deadline) {                       // sizes only; file contents are never opened
  let total = 0, partial = false;
  (function walk(d) {
    if (Date.now() > deadline) { partial = true; return; }
    let names; try { names = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const n of names) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) walk(p); else { try { total += fs.statSync(p).size; } catch (e) { /* skip */ } }
    }
  }(dir));
  return { bytes: total, partial };
}

function get(url, timeout) {
  return new Promise(resolve => {
    const req = http.get(url, { timeout: timeout || 2500, agent: false }, res => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', c => { if (body.length < 200000) body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.on('error', e => resolve({ error: e.code || e.message }));
  });
}

function ask(question) {
  if (flag('no-prompt') || !process.stdin.isTTY) return Promise.resolve(false);
  return new Promise(resolve => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(question + ' [y/N] ', a => { rl.close(); resolve(/^y/i.test(a.trim())); }); });
}

(async () => {
  const t0 = Date.now();
  const f = { isWindows: isWin, addresses: [], listeners: [], idbOrigins: [], expectedOrigin, expectedHostIp, appShortcuts: [], networkCategories: [] };

  out('Writing Studio — LAUNCH-0 diagnostic (read-only). ' + new Date().toISOString());
  out('Nothing will be installed, started as a service, written to a browser profile, or changed. The report is at the end.');

  head('This computer');
  note('Operating system: ' + os.type() + ' ' + os.release() + ' (' + process.platform + ' ' + os.arch() + ')');
  note('Node.js: ' + process.version + ' at ' + redact(process.execPath));
  const appRoot = path.resolve(__dirname, '..', '..');
  const sw = readSafe(path.join(appRoot, 'sw.js'));
  note('This folder holds app version: ' + (L.parseCacheVersion(sw) || 'not found (is this the repository folder?)') + '   [' + redact(appRoot) + ']');
  try { const fsInfo = fs.statfsSync(isWin && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : os.tmpdir()); note('Free disk space where the launcher would keep builds: ' + sizeLabel(fsInfo.bavail * fsInfo.bsize)); } catch (e) { note('Free disk space: could not be read'); }
  if (isWin && process.env.LOCALAPPDATA) { try { fs.accessSync(process.env.LOCALAPPDATA, fs.constants.W_OK); note('%LOCALAPPDATA% is writable by this user (no administrator rights needed).'); } catch (e) { note('%LOCALAPPDATA% is NOT writable?'); } }
  const lk = await new Promise(r => dns.lookup('localhost', { all: true }, (e, a) => r(e ? [] : a)));
  note('"localhost" resolves to: ' + (lk.map(a => a.address).join(', ') || 'unknown'));

  head('Network addresses');
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(name => (ifs[name] || []).forEach(a => {
    if (a.family !== 'IPv4' || a.internal) return;
    f.addresses.push({ iface: name, address: a.address, netmask: a.netmask, private: L.isPrivateIPv4(a.address), linkLocal: L.isLinkLocal(a.address), cgnat: L.isCgnat(a.address), virtual: L.looksVirtual(name) });
  }));
  if (isWin) {
    const ips = L.normalizePsJson(ps('Get-NetIPAddress -AddressFamily IPv4 | Select-Object InterfaceAlias,IPAddress,@{n="PrefixOrigin";e={[string]$_.PrefixOrigin}},@{n="LeaseHours";e={[math]::Round($_.ValidLifetime.TotalHours,1)}} | ConvertTo-Json'));
    ips.forEach(r => { const a = f.addresses.filter(x => x.address === r.IPAddress)[0]; if (a) { a.origin = /manual/i.test(r.PrefixOrigin) ? 'static/manual' : /dhcp/i.test(r.PrefixOrigin) ? 'DHCP' : String(r.PrefixOrigin); a.leaseHours = r.LeaseHours; } });
    const dh = L.normalizePsJson(ps('Get-NetIPInterface -AddressFamily IPv4 | Select-Object InterfaceAlias,@{n="Dhcp";e={[string]$_.Dhcp}} | ConvertTo-Json'));
    f.addresses.forEach(a => { const d = dh.filter(x => x.InterfaceAlias === a.iface)[0]; if (d && !a.origin) a.origin = /^enabled$/i.test(String(d.Dhcp)) ? 'DHCP' : 'static/manual'; });
    f.networkCategories = L.normalizePsJson(ps('Get-NetConnectionProfile | Select-Object InterfaceAlias,@{n="NetworkCategory";e={[string]$_.NetworkCategory}} | ConvertTo-Json')).map(r => ({ iface: r.InterfaceAlias, category: String(r.NetworkCategory) }));
  }
  if (!f.addresses.length) note('No non-loopback IPv4 address found.');
  f.addresses.forEach(a => note(a.address + '  on "' + a.iface + '"  ' + [a.origin, a.leaseHours != null ? 'lease ' + a.leaseHours + ' h left' : '', a.private ? 'private' : 'NOT private', a.linkLocal ? 'LINK-LOCAL (no network)' : '', a.cgnat ? 'carrier-grade NAT' : '', a.virtual ? 'looks virtual' : ''].filter(Boolean).join(', ')));
  f.networkCategories.forEach(c => note('Network "' + c.iface + '" is categorised ' + c.category + (/public/i.test(c.category) ? '  (Windows blocks inbound connections by default on Public)' : '')));
  if (expectedHostIp) note('Expected working address ' + expectedHostIp + ': ' + (f.addresses.some(a => a.address === expectedHostIp) ? 'assigned now' : 'NOT assigned now'));
  if (isWin) {
    const fw = ps('Get-NetFirewallProfile | Select-Object Name,@{n="Enabled";e={[string]$_.Enabled}} | ConvertTo-Json');
    if (fw) note('Windows Firewall profiles: ' + L.normalizePsJson(fw).map(p => p.Name + '=' + (/true/i.test(String(p.Enabled)) ? 'on' : 'off')).join(', '));
    const rules = ps('Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like "*node.exe" } | ForEach-Object { $r = $_ | Get-NetFirewallRule; [pscustomobject]@{Program=$_.Program;Enabled=[string]$r.Enabled;Direction=[string]$r.Direction;Action=[string]$r.Action;Profile=[string]$r.Profile} } | ConvertTo-Json', 40000);
    const rr = L.normalizePsJson(rules);
    note(rr.length ? 'Firewall rules naming node.exe: ' + rr.map(r => redact(r.Program) + ' [' + r.Direction + '/' + r.Action + '/profile ' + r.Profile + ']').join('; ') : 'No firewall rule naming node.exe was found (Windows may ask the first time a server listens beyond this computer).');
  }

  head('Ports 8081 (working), 8082 (sandbox), 8090 (control panel)');
  let listeners = [];
  if (isWin) {
    listeners = L.parseNetstat(sh('netstat', ['-ano'], 20000));
    const names = L.parseTasklist(sh('tasklist', ['/FO', 'CSV', '/NH'], 20000));
    const want = listeners.filter(l => [8081, 8082, 8090].indexOf(l.port) >= 0);
    for (const l of want) {
      l.image = names[l.pid] || null;
      const cl = L.normalizePsJson(ps('Get-CimInstance Win32_Process -Filter "ProcessId=' + l.pid + '" | Select-Object CommandLine | ConvertTo-Json', 15000))[0];
      l.commandLine = cl && cl.CommandLine ? redact(cl.CommandLine).slice(0, 220) : null;
      const host = l.address === '0.0.0.0' || l.address === '::' || l.address === '::1' ? '127.0.0.1' : l.address;
      const r = await get('http://' + host + ':' + l.port + '/sw.js');
      l.reply = r.error ? 'no answer (' + r.error + ')' : 'HTTP ' + r.status + (r.headers['server'] ? ', Server: ' + r.headers['server'] : '');
      l.version = r.body ? L.parseCacheVersion(r.body) : null;
      f.listeners.push(l);
    }
    const ex = L.parseExcludedRanges(sh('netsh', ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'], 15000));
    f.excluded = ex;
    note('Windows-reserved TCP port ranges that would refuse a bind: ' + (ex.length ? ex.length + ' ranges; ports 8081/8082/8090 ' + ([8081, 8082, 8090].some(p => L.inExcluded(ex, p)) ? 'INCLUDE a reserved one' : 'are not reserved') : 'none listed'));
  } else note('(not Windows: port ownership is not inspected)');
  [8081, 8082, 8090].forEach(p => {
    const ls = f.listeners.filter(l => l.port === p);
    if (!ls.length) note('port ' + p + ': nothing is listening');
    ls.forEach(l => note('port ' + p + ': ' + (l.image || 'unknown program') + ' PID ' + l.pid + ' listening on ' + l.address + (l.commandLine ? '  command: ' + l.commandLine : '') + '  replies: ' + l.reply + (l.version ? '  serves app version ' + l.version : '')));
  });
  if (expectedHostIp && f.listeners.some(l => l.port === 8081)) {
    const r = await get('http://' + expectedHostIp + ':8081/sw.js');
    note('Asking ' + expectedHostIp + ':8081 directly: ' + (r.error ? 'no answer (' + r.error + ')' : 'HTTP ' + r.status + ', app version ' + (L.parseCacheVersion(r.body) || '?')));
  }

  head('Brave');
  f.braveExe = fs.existsSync(BRAVE_EXE) ? BRAVE_EXE : null;
  note('Executable: ' + (f.braveExe ? redact(f.braveExe) : 'NOT FOUND at ' + redact(BRAVE_EXE)));
  if (isWin && f.braveExe) { f.braveVersion = (ps('(Get-Item "' + f.braveExe + '").VersionInfo.ProductVersion') || '').trim() || null; note('Version: ' + (f.braveVersion || 'unknown')); }
  if (isWin) { const t = sh('tasklist', ['/FI', 'IMAGENAME eq brave.exe', '/FO', 'CSV', '/NH'], 15000); const n = t ? (t.match(/brave\.exe/gi) || []).length : 0; note('Brave is ' + (n ? 'running now (' + n + ' processes)' : 'not running now')); }
  const userData = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data') : null;
  f.userData = userData;
  if (!userData || !fs.existsSync(userData)) note('User Data folder: not found' + (userData ? ' at ' + redact(userData) : ''));
  else {
    note('User Data folder: ' + redact(userData));
    const profiles = L.parseLocalState(readSafe(path.join(userData, 'Local State')) || '');
    note('Profiles listed by Brave (folder = display name): ' + (profiles.map(p => p.dir + ' = "' + p.name + '"').join('; ') || 'could not be read'));
    const wp = path.join(userData, PROFILE_DIR);
    note('Working profile folder "' + PROFILE_DIR + '": ' + (fs.existsSync(wp) ? 'exists' : 'NOT FOUND'));
    const idb = path.join(wp, 'IndexedDB');
    if (fs.existsSync(idb)) {
      const deadline = Date.now() + 25000;
      fs.readdirSync(idb).forEach(n => {
        const o = L.parseIdbFolder(n);
        if (!o || o.kind !== 'leveldb') return;
        const blob = path.join(idb, n.replace(/\.leveldb$/, '.blob'));
        const a = dirSize(path.join(idb, n), deadline), b = fs.existsSync(blob) ? dirSize(blob, deadline) : { bytes: 0, partial: false };
        const bytes = a.bytes + b.bytes;
        f.idbOrigins.push({ origin: o.origin, bytes, sizeLabel: sizeLabel(bytes) + (a.partial || b.partial ? '+ (measurement cut short)' : '') });
      });
      f.idbOrigins.sort((x, y) => y.bytes - x.bytes);
      note('Origins with stored data in the working profile (from folder names under IndexedDB; contents were not opened):');
      if (!f.idbOrigins.length) note('   (none)');
      f.idbOrigins.forEach(o => note('   ' + o.origin + '   ' + o.sizeLabel));
    } else note('No IndexedDB folder in the working profile.');
  }
  if (isWin) {
    const sc = L.normalizePsJson(ps('$s=New-Object -ComObject WScript.Shell; Get-ChildItem -Recurse -Filter *.lnk -Path @("$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs","$env:USERPROFILE\\Desktop","$env:PUBLIC\\Desktop") -ErrorAction SilentlyContinue | ForEach-Object { $l=$s.CreateShortcut($_.FullName); if ($l.Arguments -match "app-id") { [pscustomobject]@{Name=$_.BaseName;Target=$l.TargetPath;Args=$l.Arguments} } } | ConvertTo-Json', 45000));
    sc.forEach(s => { const a = L.parseAppShortcutArgs(s.Args); if (a && /brave/i.test(s.Target || '')) f.appShortcuts.push({ name: s.Name, profile: a.profile, appId: a.appId, target: redact(s.Target) }); });
    note('Installed Brave web-app shortcuts: ' + (f.appShortcuts.length ? '' : 'none found'));
    f.appShortcuts.forEach(s => note('   "' + s.name + '"  profile=' + s.profile + '  app-id=' + s.appId));
  }

  head('Tools a launcher could rely on');
  if (isWin) {
    const sysroot = process.env.SystemRoot || 'C:\\Windows';
    const has = p => fs.existsSync(p);
    note('PowerShell: ' + (sh('powershell.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], 15000) || 'not found').trim());
    note('wscript.exe: ' + (has(path.join(sysroot, 'System32', 'wscript.exe')) ? 'present' : 'absent'));
    note('csc.exe (C# compiler shipped with Windows): ' + (has(path.join(sysroot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')) ? 'present' : 'absent'));
    note('git: ' + (sh('git', ['--version'], 8000) || 'not found').trim());
  } else note('(Windows only)');

  /* ------------------------------ optional tests ------------------------------ */
  head('Optional tests (asked separately; both are described above and below)');
  const lan = f.addresses.filter(a => a.private && !a.linkLocal).map(a => a.address);
  if (flag('bind-test') || await ask('\nTEST 1: open short-lived listeners (about 1 second each) on a port the OS chooses, on 127.0.0.1, 0.0.0.0 and ' + (lan.join(', ') || 'no LAN address') + '; connect to each once from here; close at once. Nothing is served. Run it?')) {
    f.bind = [];
    const targets = [['127.0.0.1', 'loopback 127.0.0.1'], ['0.0.0.0', 'all interfaces 0.0.0.0']].concat(lan.map(a => [a, 'LAN address ' + a]));
    for (const [addr, label] of targets) {
      const r = await new Promise(resolve => {
        const srv = net.createServer(s => s.end());
        srv.once('error', e => resolve({ ok: false, error: e.code || e.message }));
        srv.listen(0, addr, () => {
          const port = srv.address().port, host = addr === '0.0.0.0' ? '127.0.0.1' : addr;
          const c = net.connect({ port, host, timeout: 2000 }, () => { c.destroy(); srv.close(() => resolve({ ok: true })); });
          c.on('error', e => { srv.close(() => resolve({ ok: false, error: 'connect ' + (e.code || e.message) })); });
          c.on('timeout', () => { c.destroy(); srv.close(() => resolve({ ok: false, error: 'connect timeout' })); });
        });
      });
      f.bind.push({ label, ok: r.ok, error: r.error }); note('listener on ' + label + ': ' + (r.ok ? 'allowed, reachable from this computer' : 'FAILED ' + r.error));
    }
    note('(Reaching the server from the iPad also depends on the firewall and the network category; that cannot be tested from this computer.)');
  } else note('TEST 1 (temporary listeners): skipped');

  if (isWin && (flag('windowless-test') || await ask('\nTEST 2: write a 3-line probe into a new folder under ' + redact(os.tmpdir()) + ', run it through wscript with a hidden window, check it ran, delete the folder. Run it?'))) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-launch0-'));
    try {
      const probe = path.join(dir, 'probe.js'), mark = path.join(dir, 'ran.txt'), vbs = path.join(dir, 'start.vbs');
      fs.writeFileSync(probe, 'require("fs").writeFileSync(' + JSON.stringify(mark) + ', "node ran hidden, pid " + process.pid);\n');
      fs.writeFileSync(vbs, 'Set sh = CreateObject("WScript.Shell")\r\nsh.Run """' + process.execPath + '"" ""' + probe + '""", 0, True\r\n');
      const t = Date.now();
      sh('wscript.exe', ['//nologo', vbs], 20000);
      f.vbscript = fs.existsSync(mark);
      note('wscript hidden start: ' + (f.vbscript ? 'worked (' + (Date.now() - t) + ' ms)' : 'did NOT run') + '.');
      if (f.vbscript) { const flash = await ask('While that ran, did any black or blue window flash on screen?'); f.flash = flash; note('You reported a window flash: ' + (flash ? 'YES' : 'no / not noticed')); }
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* temp */ } }
  } else note('TEST 2 (windowless start): skipped');

  head('What this means');
  L.conclude(f).forEach(c => out((c.level === 'ok' ? '  [ok]        ' : c.level === 'attention' ? '  [ATTENTION] ' : '  [unknown]   ') + c.text));
  out('');
  out('Finished in ' + Math.round((Date.now() - t0) / 1000) + ' s. Nothing was installed or changed.');

  const report = L.asciiOnly(lines.join('\r\n'));
  const file = path.join(os.tmpdir(), 'writing-studio-launch0-report.txt');
  try { fs.writeFileSync(file, report); out('Report saved to ' + redact(file)); } catch (e) { out('(could not save the report file)'); }
  if (isWin) { try { cp.execFileSync('clip', { input: report, windowsHide: true }); out('The report is also on your clipboard: paste it into the chat.'); } catch (e) { out('(could not copy to the clipboard; open the file above)'); } }
})().catch(e => { console.error('The diagnostic itself failed: ' + (e && e.stack || e)); process.exit(1); });
