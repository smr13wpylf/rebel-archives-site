/* LAUNCH-0: a read-only diagnostic for the Windows launcher proposal (docs/LAUNCHER_PROPOSAL.md, D-028).
   Run it with Node, which is signed software you already have installed (nothing else is needed):
       node tools/launch0/diagnose.js
   It is deliberately NOT a .cmd, .vbs or .ps1 file. The first attempt, run-diagnostic.cmd, was blocked by Smart App Control (a real-device
   compatibility failure, recorded in docs/DEVICE_TEST_RESULTS.md): unsigned scripts started through the Windows shell are untrusted.
   A signed node.exe reading this file as data is not a script launch. Everything it asks of Windows goes through signed system programs
   (ipconfig, netstat, tasklist, netsh, reg, clip) or, at most, inline PowerShell cmdlets; where one is blocked it says so and carries on.

   What it does by default (READ-ONLY, no listener, nothing installed, no configuration changed):
     - Windows version and build (Smart App Control exists only on Windows 11), the Smart App Control state, PowerShell's language mode,
       and whether node.exe and brave.exe carry valid signatures;
     - network addresses (and whether each comes from DHCP), firewall state; the network category when PowerShell allows it;
     - who is listening on ports 8081, 8082 and 8090, with what command, and which app version a plain GET of /sw.js on your own machine reports;
     - finds Brave, lists its profile FOLDER NAMES and, for the working profile, the NAMES of the folders under IndexedDB, which spell out
       exactly which origins hold stored data (e.g. http_192.168.1.183_8081). It never opens, copies or reads any file inside those folders;
     - lists EVERY entry (names and sizes only) under the working profile's IndexedDB, Storage, WebStorage, Local Storage, Service Worker and
       Web Applications folders, so a newer storage layout shows up as "not recognised" instead of being silently skipped; lists the other
       Brave user-data folders (other channels) and the folder a running Brave was started with, by name;
     - finds installed Brave web-app shortcuts (.lnk files read as bytes: no script, no COM) and the arguments they use, and works out, by
       arithmetic only, which start URL each installed app's ID corresponds to (see appIdFromManifestId in lib.js);
     - reads inbound firewall rules naming node.exe and says, per network category, whether they allow or block inbound connections;
     - reports free disk space and the size of the published app files (what one build would occupy).
   It then ASKS before one optional test, described here and again on screen:
     TEST 1  temporary listeners: for about one second each, on a port the operating system chooses (NOT 8081/8082/8090), on 127.0.0.1,
             on 0.0.0.0 and on each private LAN address; each is connected to once from this same program and closed at once. Nothing is served.
   (The earlier TEST 2, a windowless-start probe with conhost --headless, was run once on the owner's laptop, did not work, and was removed:
   no further experiments with undocumented hidden-start mechanisms.)
   It never reads manuscripts, never opens, copies or modifies any file inside a browser profile (it lists names and sizes), never writes anywhere but
   your temp directory (the report), and contacts nothing but this computer. The report is copied to your clipboard and saved to
   %TEMP%\writing-studio-launch0-report.txt. It contains private LAN addresses, folder names and file sizes; read it before you send it.
   Options: --no-prompt (skip the test)  --bind-test  --pause  --expect <url>  --brave <path>  --profile <folder>  --user-data <folder> */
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
const PAGES_ORIGIN = 'https://smr13wpylf.github.io';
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
  try { const fsInfo = fs.statfsSync(isWin && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : os.tmpdir()); f.freeBytes = fsInfo.bavail * fsInfo.bsize; note('Free disk space where the launcher would keep builds: ' + sizeLabel(f.freeBytes)); } catch (e) { note('Free disk space: could not be read'); }
  { const pub = ['index.html', 'sw.js', 'manifest.webmanifest', 'js', 'css', 'icons'].reduce((n, x) => { const q = path.join(appRoot, x); try { return n + (fs.statSync(q).isDirectory() ? dirSize(q, Date.now() + 8000).bytes : fs.statSync(q).size); } catch (e) { return n; } }, 0); f.buildBytes = pub; note('Published app files in this folder (what one build would occupy, before any unpacking overhead): ' + sizeLabel(pub)); }
  if (isWin && process.env.LOCALAPPDATA) { try { fs.accessSync(process.env.LOCALAPPDATA, fs.constants.W_OK); note('%LOCALAPPDATA% is writable by this user (no administrator rights needed).'); } catch (e) { note('%LOCALAPPDATA% is NOT writable?'); } }
  const lk = await new Promise(r => dns.lookup('localhost', { all: true }, (e, a) => r(e ? [] : a)));
  note('"localhost" resolves to: ' + (lk.map(a => a.address).join(', ') || 'unknown'));

  head('Windows, Smart App Control and signatures');
  {
    const rel = L.parseWindowsRelease(os.release());
    f.windows = rel; f.ownerReportedWindows = null;
    if (isWin) {
      const cv = L.parseRegQuery(sh('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'], 15000));
      const prod = cv.ProductName && cv.ProductName.value, disp = (cv.DisplayVersion && cv.DisplayVersion.value) || (cv.ReleaseId && cv.ReleaseId.value), ubr = L.regNumber(cv.UBR);
      f.windowsDisplay = [disp ? 'version ' + disp : '', cv.EditionID ? cv.EditionID.value : '', ubr !== null ? 'revision ' + ubr : ''].filter(Boolean).join(', ');
      note('os.release(): ' + os.release() + '  ->  ' + (rel ? rel.name + ' build ' + rel.build : 'not understood'));
      note('Registry product name: ' + (prod || 'unreadable') + (prod && rel && rel.name === 'Windows 11' && /Windows 10/.test(prod) ? '  (Windows 11 keeps saying "Windows 10" here on many builds; the build number above is what counts)' : ''));
      if (f.windowsDisplay) note('Release: ' + f.windowsDisplay);
      const ci = L.parseRegQuery(sh('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState'], 15000));
      const n = L.regNumber(ci.VerifiedAndReputablePolicyState);
      f.sac = n === null ? 'unknown' : L.sacState(n);
      note('Smart App Control (registry VerifiedAndReputablePolicyState = ' + (n === null ? 'not readable' : n) + '): ' + f.sac);
      const mode = (ps('$ExecutionContext.SessionState.LanguageMode', 20000) || '').trim();
      if (mode) { f.psLanguageMode = mode; note('PowerShell language mode: ' + mode); } else note('PowerShell language mode: could not be read (PowerShell may be blocked)');
      const sigOf = exe => { const o = L.normalizePsJson(ps('$s=Get-AuthenticodeSignature -LiteralPath "' + exe + '"; [pscustomobject]@{Status=[string]$s.Status;Signer=[string]$s.SignerCertificate.Subject} | ConvertTo-Json', 30000))[0]; return o || null; };
      const nodeSig = sigOf(process.execPath);
      if (nodeSig) { f.nodeSigned = nodeSig.Status === 'Valid'; note('node.exe signature: ' + nodeSig.Status + (nodeSig.Signer ? ' (' + nodeSig.Signer.replace(/,.*$/, '') + ')' : '')); } else note('node.exe signature: could not be checked');
      if (fs.existsSync(BRAVE_EXE)) { const bs = sigOf(BRAVE_EXE); if (bs) { f.braveSigned = bs.Status === 'Valid'; note('brave.exe signature: ' + bs.Status + (bs.Signer ? ' (' + bs.Signer.replace(/,.*$/, '') + ')' : '')); } }
      note('This program is running as a plain JavaScript file read by the signed node.exe: if you can read this line, Smart App Control did not block that.');
    } else note('(not Windows: version and Smart App Control are not inspected) ' + (rel ? rel.name : os.release()));
  }

  head('Network addresses');
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(name => (ifs[name] || []).forEach(a => {
    if (a.family !== 'IPv4' || a.internal) return;
    f.addresses.push({ iface: name, address: a.address, netmask: a.netmask, private: L.isPrivateIPv4(a.address), linkLocal: L.isLinkLocal(a.address), cgnat: L.isCgnat(a.address), virtual: L.looksVirtual(name) });
  }));
  if (isWin) {
    const ad = L.parseIpconfigAll(sh('ipconfig', ['/all'], 20000));
    ad.forEach(x => x.ipv4.forEach(ip => { const a = f.addresses.filter(y => y.address === ip)[0]; if (a) { a.origin = x.dhcp === true ? 'DHCP' : x.dhcp === false ? 'static/manual' : undefined; a.leaseExpires = x.leaseExpires || null; a.leaseObtained = x.leaseObtained || null; } }));
    const cats = L.normalizePsJson(ps('Get-NetConnectionProfile | Select-Object InterfaceAlias,@{n="NetworkCategory";e={[string]$_.NetworkCategory}} | ConvertTo-Json', 25000));
    f.networkCategories = cats.map(r => ({ iface: r.InterfaceAlias, category: String(r.NetworkCategory) }));
    if (!cats.length) note('Network category (Private/Public) could not be read here (it needs PowerShell cmdlets); check Settings > Network & internet > your connection > Network profile type.');
  }
  if (!f.addresses.length) note('No non-loopback IPv4 address found.');
  f.addresses.forEach(a => note(a.address + '  on "' + a.iface + '"  ' + [a.origin, a.leaseExpires ? 'lease expires ' + a.leaseExpires : '', a.private ? 'private' : 'NOT private', a.linkLocal ? 'LINK-LOCAL (no network)' : '', a.cgnat ? 'carrier-grade NAT' : '', a.virtual ? 'looks virtual' : ''].filter(Boolean).join(', ')));
  f.networkCategories.forEach(c => note('Network "' + c.iface + '" is categorised ' + c.category + (/public/i.test(c.category) ? '  (Windows blocks inbound connections by default on Public)' : '')));
  if (expectedHostIp) note('Expected working address ' + expectedHostIp + ': ' + (f.addresses.some(a => a.address === expectedHostIp) ? 'assigned now' : 'NOT assigned now'));
  if (isWin) {
    const st = sh('netsh', ['advfirewall', 'show', 'allprofiles', 'state'], 20000);
    if (st) { const prof = []; let cur = null; st.split(/\r?\n/).forEach(l => { const h = /^(\w+) Profile Settings/.exec(l.trim()); if (h) cur = h[1]; const m = /^State\s+(\w+)/.exec(l.trim()); if (m && cur) prof.push(cur + '=' + m[1].toLowerCase()); }); note('Windows Firewall profiles: ' + (prof.join(', ') || 'unreadable')); }
    const rules = sh('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'dir=in', 'verbose'], 60000);
    if (rules) {
      f.firewallRules = L.parseFirewallRules(rules);
      note(f.firewallRules.length ? 'Inbound firewall rules naming node.exe: ' + f.firewallRules.map(r => redact(r.program) + ' [' + r.action + ', profiles ' + r.profiles.join('+') + ', enabled ' + (r.enabled ? 'yes' : 'no') + ']').join('; ') : 'No inbound firewall rule naming node.exe was found (Windows may ask the first time a server listens beyond this computer).');
    } else note('Firewall rules could not be listed.');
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
  if (f.braveExe) { try { f.braveVersion = L.highestVersion(fs.readdirSync(path.dirname(f.braveExe))); } catch (e) { /* none */ } note('Version (from its folder name): ' + (f.braveVersion || 'unknown')); }
  if (isWin) { const t = sh('tasklist', ['/FI', 'IMAGENAME eq brave.exe', '/FO', 'CSV', '/NH'], 15000); const n = t ? (t.match(/brave\.exe/gi) || []).length : 0; note('Brave is ' + (n ? 'running now (' + n + ' processes)' : 'not running now')); }
  const userData = opt('user-data', null) || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data') : null);
  f.userData = userData;
  if (!userData || !fs.existsSync(userData)) note('User Data folder: not found' + (userData ? ' at ' + redact(userData) : ''));
  else {
    note('User Data folder: ' + redact(userData));
    const profiles = L.parseLocalState(readSafe(path.join(userData, 'Local State')) || '');
    note('Profiles listed by Brave (folder = display name): ' + (profiles.map(p => p.dir + ' = "' + p.name + '"').join('; ') || 'could not be read'));
    const wp = path.join(userData, PROFILE_DIR);
    note('Working profile folder "' + PROFILE_DIR + '": ' + (fs.existsSync(wp) ? 'exists' : 'NOT FOUND'));
    const idb = path.join(wp, 'IndexedDB');
    f.inventory = { unrecognised: [], sqlite: [], otherProfiles: [] };
    if (fs.existsSync(idb)) {
      const deadline = Date.now() + 25000;
      fs.readdirSync(idb).forEach(n => {
        const c = L.classifyIdbEntry(n);
        if (c.kind === 'sqlite') f.inventory.sqlite.push(L.asciiOnly(n));
        else if (c.kind === 'unrecognised') f.inventory.unrecognised.push(L.asciiOnly(n));
        if (c.kind !== 'origin-leveldb') return;
        const blob = path.join(idb, n.replace(/\.leveldb$/, '.blob'));
        const a = dirSize(path.join(idb, n), deadline), b = fs.existsSync(blob) ? dirSize(blob, deadline) : { bytes: 0, partial: false };
        const bytes = a.bytes + b.bytes;
        f.idbOrigins.push({ origin: c.origin, bytes, sizeLabel: sizeLabel(bytes) + (a.partial || b.partial ? '+ (measurement cut short)' : '') });
      });
      f.idbOrigins.sort((x, y) => y.bytes - x.bytes);
      note('Origins recognised in the traditional layout <scheme>_<host>_<port>.indexeddb.leveldb (names only; contents were not opened):');
      if (!f.idbOrigins.length) note('   (none recognised)');
      f.idbOrigins.forEach(o => note('   ' + o.origin + '   ' + o.sizeLabel));
      note('Not recognised under IndexedDB: ' + (f.inventory.unrecognised.concat(f.inventory.sqlite).join(', ') || 'nothing (every entry fits the traditional layout)'));
    } else note('No IndexedDB folder in the working profile.');
    // every other storage area, names and sizes only: a newer layout would show up here
    const areas = ['IndexedDB', 'Storage', 'WebStorage', 'Local Storage', 'Service Worker', 'File System', 'Web Applications', 'Shared Dictionary', 'databases'];
    note('Storage areas in the working profile (top-level entry names and sizes only; nothing opened):');
    areas.forEach(area => {
      const dir = path.join(wp, area);
      let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { note('   ' + area + ': not present'); return; }
      const total = dirSize(dir, Date.now() + 8000);
      note('   ' + area + ': ' + ents.length + ' entries, ' + sizeLabel(total.bytes) + (total.partial ? '+' : ''));
      ents.slice(0, 40).forEach(e => { const q = path.join(dir, e.name), sz = e.isDirectory() ? dirSize(q, Date.now() + 4000).bytes : (() => { try { return fs.statSync(q).size; } catch (x) { return 0; } })(); note('      ' + L.asciiOnly(e.name) + (e.isDirectory() ? '/' : '') + '  ' + sizeLabel(sz)); });
      if (ents.length > 40) note('      ... and ' + (ents.length - 40) + ' more');
    });
    // which installed apps this profile knows (folder names only; each is an app ID)
    try { const mr = path.join(wp, 'Web Applications', 'Manifest Resources'); f.profileAppIds = fs.readdirSync(mr).filter(n => /^[a-p]{32}$/.test(n)); note('Installed-app IDs recorded in this profile (Web Applications/Manifest Resources, folder names): ' + (f.profileAppIds.join(', ') || 'none')); } catch (e) { f.profileAppIds = []; note('Installed-app IDs recorded in this profile: Manifest Resources folder not present'); }
    // other places the library could be
    try {
      fs.readdirSync(path.dirname(userData)).forEach(n => { if (/^Brave-Browser/i.test(n) && n !== 'Brave-Browser') f.inventory.otherProfiles.push('other Brave channel folder ' + n); });
    } catch (e) { /* none */ }
    const others = (profiles.map(p => p.dir).filter(d => d !== PROFILE_DIR));
    others.forEach(d => { const q = path.join(userData, d, 'IndexedDB'); if (fs.existsSync(q)) { let names = []; try { names = fs.readdirSync(q).map(n => L.classifyIdbEntry(n)).filter(c => c.origin && c.kind === 'origin-leveldb').map(c => c.origin); } catch (e) { /* skip */ } f.inventory.otherProfiles.push('profile "' + d + '" has IndexedDB origins: ' + (names.join(', ') || 'none recognised')); } });
    if (f.inventory.otherProfiles.length) { note('Other profiles and Brave folders (names only):'); f.inventory.otherProfiles.forEach(x => note('   ' + x)); }
  }
  if (isWin) {
    // Brave processes started with another --user-data-dir (an isolated test profile would show here while it is running)
    const cmds = L.normalizePsJson(ps('Get-CimInstance Win32_Process -Filter "Name=\'brave.exe\'" | Select-Object CommandLine | ConvertTo-Json', 25000));
    const dirs = {}; cmds.forEach(c => { const m = /--user-data-dir=(?:"([^"]+)"|(\S+))/.exec(c.CommandLine || ''); if (m) dirs[redact(m[1] || m[2])] = 1; });
    note('Running Brave processes started with an explicit --user-data-dir: ' + (Object.keys(dirs).join('; ') || 'none (the default folder is in use, or Brave is not running)'));
  }
  if (isWin) {
    const roots = [process.env.APPDATA && path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), process.env.ProgramData && path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'Desktop'), process.env.PUBLIC && path.join(process.env.PUBLIC, 'Desktop')].filter(Boolean);
    let seen = 0; const walk = (d, depth) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; } es.forEach(e => { const q = path.join(d, e.name); if (e.isDirectory()) { if (depth < 4) walk(q, depth + 1); } else if (/\.lnk$/i.test(e.name) && seen++ < 3000) { let b; try { b = fs.readFileSync(q); } catch (x) { return; } const l = L.parseLnk(b); const a = l && L.parseAppShortcutArgs(l.args); if (a) f.appShortcuts.push({ name: e.name.replace(/\.lnk$/i, ''), profile: a.profile, appId: a.appId, target: l.target ? redact(l.target) : (l.relativePath || null) }); } }); };
    roots.forEach(r => walk(r, 0));
    note('Installed Brave/Chromium web-app shortcuts (read as bytes; no script): ' + (f.appShortcuts.length ? '' : 'none found'));
    f.appShortcuts.forEach(s => note('   "' + s.name + '"  profile=' + s.profile + '  app-id=' + s.appId + (s.target ? '  target=' + s.target : '')));

    // identity by arithmetic: which start URL does each installed app's ID correspond to? (candidates: the expected origin, every recognised origin, the Pages address, localhost forms)
    const originsToTry = [expectedOrigin, PAGES_ORIGIN].concat(f.idbOrigins.map(o => o.origin), ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:8082', 'http://127.0.0.1:8082', 'http://localhost:8090', 'http://127.0.0.1:8090']).filter(Boolean);
    const cands = L.candidateStartUrls(originsToTry, ['?staged=1', '?storage=v2&staged=1', '?diag=1']);
    f.appIdentities = [];
    const seenIds = {};
    f.appShortcuts.concat((f.profileAppIds || []).filter(id => !f.appShortcuts.some(s => s.appId === id)).map(id => ({ name: '(recorded in profile, no shortcut found)', profile: PROFILE_DIR, appId: id }))).forEach(s => {
      if (seenIds[s.appId + s.name]) return; seenIds[s.appId + s.name] = 1;
      const url = L.identifyAppId(s.appId, cands);
      f.appIdentities.push({ name: s.name, profile: s.profile, appId: s.appId, url, origin: url ? new URL(url).origin : null });
      note('   app-id ' + s.appId + ' ("' + s.name + '")  ->  ' + (url ? 'start URL ' + url : 'no match among ' + cands.length + ' candidate URLs (its launch URL must be read in the browser)'));
    });
    note('(An app ID is a fingerprint of the URL the app was installed from. A match tells you which URL, hence which ORIGIN, the installed app opens; the library an origin holds is separate for every origin.)');
  }

  head('Tools a launcher could rely on');
  note('Node.js ' + process.version + ' (signed, already installed): the proposed launcher is JavaScript run by it.');
  if (isWin) note('git: ' + (sh('git', ['--version'], 8000) || 'not found').trim());
  else note('(Windows only)');

  /* ------------------------------ optional tests ------------------------------ */
  head('Optional test (asked first; described above and below)');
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
    note('(Reaching the server from the iPad also depends on the firewall rules and the network category; that cannot be tested from this computer. It needs its own test from the iPad.)');
  } else note('TEST 1 (temporary listeners): skipped');


  head('How to confirm the working origin and installed apps yourself (read-only; nothing here changes anything)');
  note('1. In Brave open  brave://web-app-internals  and find each installed app by the app-id above: it shows start_url and manifest_id.');
  note('2. Open each installed Writing Studio app, press F12, choose Console and paste exactly these two lines (they print names, never your text):');
  note('      location.origin + "  secure=" + isSecureContext');
  note('      indexedDB.databases().then(d => console.log(d.map(x => x.name + " v" + x.version)))');
  note('   (indexedDB.databases() lists database NAMES and versions only. Do not open, export or copy anything else.)');
  note('3. The origin printed in step 2 is the one that holds the library that app shows. Compare it with the origin you consider the working one.');
  head('What this means');
  L.conclude(f).forEach(c => out((c.level === 'ok' ? '  [ok]        ' : c.level === 'attention' ? '  [ATTENTION] ' : '  [unknown]   ') + c.text));
  out('');
  out('Finished in ' + Math.round((Date.now() - t0) / 1000) + ' s. Nothing was installed or changed.');

  const report = L.asciiOnly(lines.join('\r\n'));
  const file = path.join(os.tmpdir(), 'writing-studio-launch0-report.txt');
  try { fs.writeFileSync(file, report); out('Report saved to ' + redact(file)); } catch (e) { out('(could not save the report file)'); }
  if (flag('pause') && process.stdin.isTTY) await ask('\nPress Enter to close.');
  if (isWin) { try { cp.execFileSync('clip', { input: report, windowsHide: true }); out('The report is also on your clipboard: paste it into the chat.'); } catch (e) { out('(could not copy to the clipboard; open the file above)'); } }
})().catch(e => { console.error('The diagnostic itself failed: ' + (e && e.stack || e)); process.exit(1); });
