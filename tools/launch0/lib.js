/* LAUNCH-0 diagnostic: the pure parts (no I/O), so they can be tested on any machine with Windows-style sample text.
   Part of the launcher feasibility investigation (docs/LAUNCHER_PROPOSAL.md). Read-only: nothing here starts a server, writes a
   file or touches a browser profile. Not published (the site is assembled from an allowlist). */
'use strict';

/* `netstat -ano` output -> listening TCP sockets */
function parseNetstat(text) {
  var out = [];
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var m = /^\s*TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (!m) return;
    var local = splitHostPort(m[1]);
    if (local) out.push({ address: local.host, port: local.port, pid: Number(m[2]) });
  });
  return out;
}

function splitHostPort(s) {
  var i = s.lastIndexOf(':');
  if (i < 0) return null;
  var port = Number(s.slice(i + 1));
  if (!isFinite(port)) return null;
  return { host: s.slice(0, i).replace(/^\[|\]$/g, ''), port: port };
}

/* `tasklist /FO CSV /NH` -> { pid: imageName } */
function parseTasklist(text) {
  var map = {};
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var m = /^"([^"]*)","(\d+)"/.exec(line);
    if (m) map[Number(m[2])] = m[1];
  });
  return map;
}

/* A Chromium IndexedDB folder name -> the origin it belongs to. `http_192.168.1.183_8081.indexeddb.leveldb` -> http://192.168.1.183:8081 */
function parseIdbFolder(name) {
  var m = /^(https?|file|chrome-extension)_(.+)_(\d+)\.indexeddb\.(leveldb|blob)$/i.exec(String(name || ''));
  if (!m) return null;
  var scheme = m[1].toLowerCase(), host = m[2], port = Number(m[3]);
  var origin = scheme === 'file' ? 'file://' : scheme + '://' + host + (port && !(scheme === 'http' && port === 80) && !(scheme === 'https' && port === 443) ? ':' + port : '');
  return { scheme: scheme, host: host, port: port, origin: origin, kind: m[4].toLowerCase() };
}

/* `netsh interface ipv4 show excludedportrange protocol=tcp` -> [{from, to}] (ports Windows will refuse to bind) */
function parseExcludedRanges(text) {
  var out = [];
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var m = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/.exec(line);
    if (m) out.push({ from: Number(m[1]), to: Number(m[2]) });
  });
  return out;
}
function inExcluded(ranges, port) { return ranges.some(function (r) { return port >= r.from && port <= r.to; }); }

/* PowerShell's ConvertTo-Json gives an object for one item, an array for several, nothing for none */
function normalizePsJson(text) {
  var t = String(text || '').trim();
  if (!t) return [];
  try { var v = JSON.parse(t); return Array.isArray(v) ? v : [v]; } catch (e) { return []; }
}

function isPrivateIPv4(a) {
  var p = String(a).split('.').map(Number);
  if (p.length !== 4 || p.some(function (n) { return !(n >= 0 && n <= 255); })) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}
function isLinkLocal(a) { return /^169\.254\./.test(a); }
function isCgnat(a) { var p = String(a).split('.').map(Number); return p[0] === 100 && p[1] >= 64 && p[1] <= 127; }
function looksVirtual(ifaceName) { return /vethernet|virtualbox|vmware|hyper-v|wsl|docker|tailscale|zerotier|loopback|bluetooth|tap-|npcap|vpn|openvpn|wireguard|nordlynx/i.test(String(ifaceName || '')); }

function parseCacheVersion(swText) {
  var m = /CACHE_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(String(swText || ''));
  return m ? m[1] : null;
}

/* Chromium `Local State` JSON -> the profiles it lists: folder name and display name only (no account details are read or kept) */
function parseLocalState(text) {
  var out = [];
  try {
    var cache = (JSON.parse(text).profile || {}).info_cache || {};
    Object.keys(cache).forEach(function (dir) { out.push({ dir: dir, name: String((cache[dir] && cache[dir].name) || '') }); });
  } catch (e) { /* unreadable */ }
  return out;
}

/* Shortcut arguments of an installed web app -> { profile, appId } */
function parseAppShortcutArgs(args) {
  var a = String(args || '');
  var p = /--profile-directory=(?:"([^"]+)"|(\S+))/.exec(a), i = /--app-id=([a-p]{32})/.exec(a);
  if (!i) return null;
  return { profile: p ? (p[1] || p[2]) : null, appId: i[1] };
}

function redactPath(text, home, user) {
  var s = String(text == null ? '' : text);
  if (home) s = s.split(home).join('%USERPROFILE%');
  if (user) s = s.replace(new RegExp('\\\\Users\\\\' + user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=\\\\|$)', 'gi'), '\\Users\\<user>');
  return s;
}

function asciiOnly(s) { return String(s).replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '?'); }

/* ---------- Windows version and Smart App Control (added after the first real-device run: SAC blocked run-diagnostic.cmd) ---------- */

/* `os.release()` on Windows is "10.0.<build>". Windows 11 reports major 10 as well; the build number (22000 and up) is what tells them apart. */
function parseWindowsRelease(release) {
  var m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(release || ''));
  if (!m) return null;
  var build = Number(m[3]);
  return { major: Number(m[1]), minor: Number(m[2]), build: build, name: build >= 22000 ? 'Windows 11' : (Number(m[1]) === 10 ? 'Windows 10' : 'Windows ' + m[1] + '.' + m[2]), smartAppControlExists: build >= 22621 };
}

/* `reg query <key> /v <name>` (or /s) -> { name: { type, value } }. Only values, never data from a browser profile. */
function parseRegQuery(text) {
  var out = {};
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var m = /^\s{2,}(\S.*?)\s{2,}(REG_[A-Z_]+)\s*(.*)$/.exec(line);
    if (m) out[m[1]] = { type: m[2], value: m[3] };
  });
  return out;
}
function regNumber(entry) {
  if (!entry) return null;
  var v = String(entry.value).trim();
  var n = /^0x[0-9a-f]+$/i.test(v) ? parseInt(v, 16) : /^\d+$/.test(v) ? parseInt(v, 10) : NaN;
  return isFinite(n) ? n : null;
}
/* VerifiedAndReputablePolicyState: 0 off, 1 on (enforcing), 2 evaluation. The numbers come from community sources, not Microsoft's pages; treated as such. */
function sacState(n) {
  return n === 0 ? 'off' : n === 1 ? 'on' : n === 2 ? 'evaluation' : 'unknown';
}

/* `ipconfig /all` (English labels) -> adapters with their IPv4 address and DHCP facts. Other languages simply yield no facts, which is reported as unknown. */
function parseIpconfigAll(text) {
  var adapters = [], cur = null;
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var head = /^(\S.*adapter .*):\s*$/i.exec(line);
    if (head) { cur = { name: head[1].replace(/^.*adapter\s+/i, ''), ipv4: [], dhcp: null, leaseObtained: null, leaseExpires: null }; adapters.push(cur); return; }
    if (!cur) return;
    var kv = /^\s+(.+?)[ .]*:\s*(.*)$/.exec(line);
    if (!kv) return;
    var k = kv[1].toLowerCase(), v = kv[2].trim();
    if (/^ipv4 address/.test(k)) cur.ipv4.push(v.replace(/\(.*\)$/, ''));
    else if (/^dhcp enabled/.test(k)) cur.dhcp = /^yes/i.test(v);
    else if (/^lease obtained/.test(k)) cur.leaseObtained = v;
    else if (/^lease expires/.test(k)) cur.leaseExpires = v;
  });
  return adapters;
}

/* Windows .lnk files (MS-SHLLINK), read without COM or PowerShell: target (when stored), relative path, arguments, working directory, icon. */
function parseLnk(buf) {
  try {
    if (!buf || buf.length < 76 || buf.readUInt32LE(0) !== 0x4c) return null;
    var flags = buf.readUInt32LE(20), pos = 76, unicode = !!(flags & 0x80), out = { target: null, name: null, relativePath: null, workingDir: null, args: null, icon: null };
    if (flags & 0x01) pos += 2 + buf.readUInt16LE(pos);
    if (flags & 0x02) {
      var lsize = buf.readUInt32LE(pos), lflags = buf.readUInt32LE(pos + 8);
      var cstr = function (off) { var e = off; while (e < buf.length && buf[e] !== 0) e++; return buf.toString('latin1', off, e); };
      if (lflags & 1) out.target = cstr(pos + buf.readUInt32LE(pos + 16)) + cstr(pos + buf.readUInt32LE(pos + 24));
      pos += lsize;
    }
    var str = function () { var n = buf.readUInt16LE(pos); pos += 2; var v; if (unicode) { v = buf.toString('utf16le', pos, pos + n * 2); pos += n * 2; } else { v = buf.toString('latin1', pos, pos + n); pos += n; } return v; };
    if (flags & 0x04) out.name = str();
    if (flags & 0x08) out.relativePath = str();
    if (flags & 0x10) out.workingDir = str();
    if (flags & 0x20) out.args = str();
    if (flags & 0x40) out.icon = str();
    return out;
  } catch (e) { return null; }
}

/* Highest version-numbered folder under Brave's Application folder (its version, from names only) */
function highestVersion(names) {
  var best = null;
  (names || []).forEach(function (n) {
    if (!/^\d+(\.\d+){2,3}$/.test(n)) return;
    var p = n.split('.').map(Number);
    if (!best || cmp(p, best.p) > 0) best = { n: n, p: p };
  });
  return best ? best.n : null;
  function cmp(a, b) { for (var i = 0; i < Math.max(a.length, b.length); i++) { var d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; }
}

/* ---------- Installed-app identity and storage layouts (added after the second real-device run) ---------- */

/* Chromium's app ID for an installed web app. The rule (documented in Chromium's components/webapps/docs/identifiers.md: SHA-256, SHA-256 again,
   hex, mapped to a-p) was checked here against a real, publicly known installed-app ID before being relied on: the YouTube PWA
   (manifest id https://www.youtube.com/?feature=ytca) gives agimnkijcaahngcdmfeangaknmldooml, a 128-bit match (tests/launch0.test.js).
   The input is the manifest id: this app's manifest names none, so it is the start URL with the fragment removed. Applying the rule needs no
   access to the browser: a URL goes in, an ID comes out. It cannot say which origin holds data, only which URL an installed app was made from. */
function appIdFromManifestId(url) {
  var crypto = require('crypto'), u;
  try { u = new URL(String(url)); } catch (e) { return null; }
  u.hash = '';
  var sha = function (b) { return crypto.createHash('sha256').update(b).digest(); };
  return sha(sha(u.href)).subarray(0, 16).toString('hex').replace(/[0-9a-f]/g, function (c) { return String.fromCharCode(97 + parseInt(c, 16)); });
}

/* The URLs an installed Writing Studio app could plausibly have been made from, for the origins we have reason to think of.
   Not a search of the internet: a short, explicit list, so a match means something. */
function candidateStartUrls(origins, extraQueries) {
  var paths = ['/', '/index.html'], queries = ['', '?storage=v2'].concat(extraQueries || []), out = [];
  (origins || []).forEach(function (o) {
    var base = String(o).replace(/\/+$/, ''), isPages = /\.github\.io(\/|$)/i.test(base);
    (isPages ? ['/rebel-archives-site/', '/rebel-archives-site/index.html', '/'] : paths).forEach(function (p) {
      queries.forEach(function (q) { out.push(base + p + q); });
    });
  });
  return out.filter(function (u, i) { return out.indexOf(u) === i; });
}

/* appId -> the first candidate URL that hashes to it, or null */
function identifyAppId(appId, candidates) {
  for (var i = 0; i < (candidates || []).length; i++) if (appIdFromManifestId(candidates[i]) === appId) return candidates[i];
  return null;
}

/* One entry name under a profile's IndexedDB folder. The traditional layout is <scheme>_<host>_<port>.indexeddb.leveldb (+ .blob).
   Anything else (a SQLite-based store, a bucket folder, a name this tool has not seen) is reported as such, never ignored: absence from
   the recognised list is not evidence that nothing is stored. */
function classifyIdbEntry(name) {
  var o = parseIdbFolder(name);
  if (o) return { kind: o.kind === 'leveldb' ? 'origin-leveldb' : 'origin-blob', origin: o.origin };
  if (/sqlite/i.test(String(name))) return { kind: 'sqlite', origin: null };
  return { kind: 'unrecognised', origin: null };
}

/* netsh `firewall show rule ... verbose` blocks naming node.exe -> structured rules */
function parseFirewallRules(text, programRe) {
  var re = programRe || /node\.exe/i, out = [];
  String(text || '').split(/\r?\n\s*\r?\n/).forEach(function (block) {
    var g = function (k) { var m = new RegExp('^' + k + ':\\s+(.*)$', 'mi').exec(block); return m ? m[1].trim() : null; };
    var prog = g('Program');
    if (!prog || !re.test(prog)) return;
    out.push({ program: prog, action: (g('Action') || '').toLowerCase(), enabled: /^yes$/i.test(g('Enabled') || ''), profiles: (g('Profiles') || '').split(/\s*,\s*/).filter(Boolean).map(function (p) { return p.toLowerCase(); }), direction: (g('Direction') || 'In').toLowerCase() });
  });
  return out;
}

/* Is an inbound connection to this program allowed on a network of the given category? Windows rule: any applicable Block rule wins over Allow;
   with no applicable rule the default for inbound is block (Windows normally asks and then creates a rule). Read from rules only; nothing is changed. */
function inboundVerdict(rules, category) {
  var cat = String(category || '').toLowerCase();
  var applies = function (r) { return r.enabled && r.direction !== 'out' && (r.profiles.indexOf('all') >= 0 || r.profiles.indexOf('any') >= 0 || r.profiles.indexOf(cat) >= 0); };
  var app = (rules || []).filter(applies);
  if (app.some(function (r) { return r.action === 'block'; })) return { allowed: false, why: 'an enabled Block rule applies on a ' + category + ' network (a Block rule wins over an Allow rule)' };
  if (app.some(function (r) { return r.action === 'allow'; })) return { allowed: true, why: 'an enabled Allow rule applies on a ' + category + ' network and no Block rule does' };
  return { allowed: false, why: 'no enabled rule for node.exe applies on a ' + category + ' network, so the default (block inbound) would apply' };
}

/* The plain-words conclusions, from what was found. Each is { level: 'ok'|'attention'|'unknown', text }. Pure, so it is tested. */
function conclude(f) {
  var out = [];
  var add = function (level, text) { out.push({ level: level, text: text }); };

  // this computer: Windows version and Smart App Control (a real run on the owner's laptop was blocked by it)
  if (f.windows) {
    add('ok', 'Windows build: ' + f.windows.name + ' (build ' + f.windows.build + (f.windowsDisplay ? ', ' + f.windowsDisplay : '') + ').');
    if (f.ownerReportedWindows && f.ownerReportedWindows !== f.windows.name) add('attention', 'You reported ' + f.ownerReportedWindows + ' earlier; this computer reports ' + f.windows.name + '. The reported build is what the diagnostic read; Smart App Control exists only on Windows 11 (22H2 and later).');
  }
  if (f.sac) {
    if (f.sac === 'on') add('attention', 'Smart App Control is ON (enforcing). Unsigned scripts and programs are expected to be blocked: a launcher must not depend on .cmd, .vbs, .ps1 or on a program compiled here. A signed, installed program (Node, Brave) running JavaScript files as data is the design that does not need an exception.');
    else if (f.sac === 'evaluation') add('attention', 'Smart App Control is in EVALUATION mode: it is learning and may turn itself on or off. Treat it as on.');
    else if (f.sac === 'off') add('ok', 'Smart App Control is off (note: Windows does not let it be turned back on without resetting the PC).');
    else add('unknown', 'Smart App Control state could not be read from the registry; check Windows Security > App & browser control > Smart App Control.');
  } else if (f.isWindows) add('unknown', 'Smart App Control state was not read.');
  if (f.psLanguageMode) add(/constrained/i.test(f.psLanguageMode) ? 'attention' : 'ok', 'PowerShell language mode: ' + f.psLanguageMode + (/constrained/i.test(f.psLanguageMode) ? ' (script enforcement is active; inline cmdlets still work, but COM objects and most .NET calls do not).' : '.'));
  if (f.nodeSigned === true) add('ok', 'node.exe carries a valid signature, so Windows trusts it to run; the JavaScript files it runs are data to it, not scripts for a Windows script host.');
  else if (f.nodeSigned === false) add('attention', 'node.exe did not report a valid signature: this changes the Smart App Control picture and must be looked at.');

  // which origin holds the library. The inventory is KNOWN INCOMPLETE: it reads only the traditional folder layout of one profile.
  var origins = (f.idbOrigins || []);
  var expected = f.expectedOrigin || null;
  var inv = f.inventory || null;
  if (!origins.length) add('unknown', 'No origin was identified by this inventory. That is not evidence that nothing is stored: the inventory reads only the traditional IndexedDB folder naming in one profile, and newer layouts, other profiles or other browser folders are not covered unless listed below.');
  else {
    var named = origins.map(function (o) { return o.origin + ' (' + o.sizeLabel + ')'; }).join('; ');
    add('ok', 'Origins recognised in the traditional IndexedDB layout of the working profile: ' + named + '.');
    if (expected) {
      var hit = origins.filter(function (o) { return o.origin === expected; })[0];
      add(hit ? 'ok' : 'unknown', hit ? 'The expected working origin ' + expected + ' appears in that layout (' + hit.sizeLabel + ').' : 'The expected working origin ' + expected + ' was NOT found by this inventory. That is a gap in what was looked at, not a finding about the library: see "Not recognised" below, the other profiles and the installed-app identities. Which origin holds the library must be confirmed in the browser itself.');
    }
    var local = origins.filter(function (o) { return /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(o.origin); });
    var lan = origins.filter(function (o) { return /^http:\/\/(\d+\.\d+\.\d+\.\d+)(:|$)/.test(o.origin) && !/127\.0\.0\.1/.test(o.origin); });
    if (local.length && lan.length) add('attention', 'Both a localhost origin and a LAN-IP origin hold data. They are separate libraries. The launcher must serve whichever you confirm, exactly, and never the other.');
  }
  if (inv) {
    if (inv.unrecognised && inv.unrecognised.length) add('attention', 'Entries under IndexedDB that this tool does not recognise (names only, contents not opened): ' + inv.unrecognised.join(', ') + '. A newer storage layout may be in use; treat the origin list above as incomplete.');
    if (inv.sqlite && inv.sqlite.length) add('attention', 'SQLite-style IndexedDB entries were found (' + inv.sqlite.join(', ') + '): this browser may already use the newer layout, which this inventory cannot attribute to an origin.');
    if (inv.otherProfiles && inv.otherProfiles.length) add('unknown', 'Other places that could hold the library were listed by name only: ' + inv.otherProfiles.join('; ') + '.');
  }
  // installed apps: identity by computed ID, never by assumption
  (f.appIdentities || []).forEach(function (a) {
    if (a.url) add('ok', 'Installed app "' + a.name + '" (id ' + a.appId + ', profile ' + (a.profile || '?') + ') matches the start URL ' + a.url + ' (origin ' + a.origin + ').');
    else add('unknown', 'Installed app "' + a.name + '" (id ' + a.appId + ', profile ' + (a.profile || '?') + ') matches none of the candidate start URLs tried. Its launch URL must be read in the browser (brave://web-app-internals).');
  });
  var pagesApp = (f.appIdentities || []).filter(function (a) { return a.url && /\.github\.io$/i.test(String(a.origin).replace(/^https?:\/\//, '')); })[0];
  if (pagesApp && expected && pagesApp.origin !== expected) add('attention', 'One installed app was made from the GitHub Pages address (' + pagesApp.origin + '), which is a different origin from the expected working address ' + expected + '. Browser storage is per origin, so the library you see in that installed app is not the library at ' + expected + ', and vice versa. Which of them holds the manuscripts you consider the working library must be confirmed by you in the browser; this tool does not assume it.');

  // is the expected address assigned now, and how
  if (f.expectedHostIp) {
    var ip = f.addresses.filter(function (a) { return a.address === f.expectedHostIp; })[0];
    if (!ip) add('attention', 'The address ' + f.expectedHostIp + ' is NOT assigned to this computer right now (current: ' + (f.addresses.map(function (a) { return a.address; }).join(', ') || 'none') + '). A server cannot serve that origin until it is; the launcher would refuse to start rather than substitute another address.');
    else {
      add('ok', 'The address ' + f.expectedHostIp + ' is assigned to "' + ip.iface + '"' + (ip.origin ? ' (' + ip.origin + ')' : '') + '.');
      if (/dhcp/i.test(ip.origin || '')) add('attention', 'It comes from DHCP, so it can change. Keeping it needs a DHCP reservation in the router (or a static address); this launcher cannot and must not change that. If it ever changes, the library at the old address is not lost, but it is unreachable until the address returns.');
      if (ip.virtual) add('attention', 'That interface looks virtual (VPN/VM/WSL): check it is your real network.');
    }
  }
  if (f.networkCategories && f.networkCategories.length) {
    f.networkCategories.forEach(function (c) {
      var cat = String(c.category);
      if (f.firewallRules && f.firewallRules.length) {
        var v = inboundVerdict(f.firewallRules, cat);
        add(v.allowed ? 'ok' : 'attention', 'Network "' + c.iface + '" is ' + cat + '. For node.exe inbound connections (what the iPad needs): ' + (v.allowed ? 'ALLOWED' : 'BLOCKED') + ' - ' + v.why + '.');
        ['Private', 'Public', 'Domain'].filter(function (o) { return o.toLowerCase() !== cat.toLowerCase(); }).forEach(function (o) { var w = inboundVerdict(f.firewallRules, o); if (!w.allowed) add('attention', 'If this network were ever reclassified as ' + o + ', node.exe inbound would be BLOCKED (' + w.why + '). Do not change the classification to "fix" something without checking this; this tool changes nothing.'); });
      } else add('unknown', 'Network "' + c.iface + '" is ' + cat + '; no node.exe firewall rules were read, so whether the iPad can connect is not known. It needs a separate test from the iPad.');
    });
  }
  if (typeof f.freeBytes === 'number') {
    var gb = f.freeBytes / 1e9;
    add(gb < 10 ? 'attention' : 'ok', 'Free disk space where builds would be kept: ' + gb.toFixed(2) + ' GB' + (gb < 10 ? '. This is low. A launcher must check the space needed BEFORE unpacking an update, refuse if there is not enough, and never delete builds, backups or browser storage to make room. Large restore tests should wait until there is more room.' : '.'));
  }

  // current server
  (f.listeners || []).forEach(function (l) {
    var who = (l.image || 'unknown program') + ' (PID ' + l.pid + ')' + (l.commandLine ? ', "' + l.commandLine + '"' : '');
    var bind = l.address === '0.0.0.0' || l.address === '::' ? 'every network interface (reachable from the LAN)' : l.address === '127.0.0.1' || l.address === '::1' ? 'this computer only (loopback)' : 'the single address ' + l.address;
    add('ok', 'Port ' + l.port + ' is held by ' + who + ', listening on ' + bind + (l.version ? '; it serves app version ' + l.version : '') + '.');
    if ((l.address === '127.0.0.1' || l.address === '::1') && expected && /^http:\/\/\d+\.\d+\.\d+\.\d+/.test(expected) && l.port === Number(expected.split(':').pop())) add('attention', 'It listens on loopback only, so the address ' + expected + ' could not be served by it.');
  });
  [8081, 8082, 8090].forEach(function (p) {
    if (!(f.listeners || []).some(function (l) { return l.port === p; })) add('ok', 'Port ' + p + ' is not in use.');
    if (f.excluded && inExcluded(f.excluded, p)) add('attention', 'Port ' + p + ' is inside a range Windows has reserved (binding it will be refused). Pick another port for that role.');
  });

  // tools
  add(f.braveExe ? 'ok' : 'attention', f.braveExe ? 'Brave found at ' + f.braveExe + (f.braveVersion ? ' (version ' + f.braveVersion + ')' : '') + '.' : 'Brave was not found at the expected path.');
  if (f.appShortcuts && f.appShortcuts.length) add('ok', 'Installed Brave web app shortcut(s): ' + f.appShortcuts.map(function (s) { return '"' + s.name + '" (profile ' + (s.profile || '?') + ')'; }).join('; ') + '.');
  else if (f.isWindows) add('unknown', 'No installed-app shortcut (with --app-id) was found in the Start Menu or Desktop folders; the app may be launched another way.');
  if (f.hiddenStart === true || f.hiddenStart === false) add(f.hiddenStart === true ? 'ok' : f.hiddenStart === false ? 'attention' : 'unknown', f.hiddenStart === true ? 'The signed console host started node with no window of its own (conhost --headless)' + (f.flash === true ? ', but you saw a window flash.' : f.flash === false ? ' and you saw no flash.' : '.') : f.hiddenStart === false ? 'conhost --headless did not run node here; a windowless start would need another mechanism (a minimised console is the supported fallback).' : 'The hidden-start test was not run.');
  if (f.bind) {
    f.bind.forEach(function (b) { add(b.ok ? 'ok' : 'attention', 'Temporary listener on ' + b.label + ': ' + (b.ok ? 'allowed and reachable from this computer.' : 'FAILED (' + b.error + ').')); });
  } else add('unknown', 'The temporary-listener test was not run.');
  return out;
}

module.exports = { parseWindowsRelease, parseRegQuery, regNumber, sacState, parseIpconfigAll, parseLnk, highestVersion, parseNetstat, parseTasklist, parseIdbFolder, parseExcludedRanges, inExcluded, normalizePsJson, isPrivateIPv4, isLinkLocal, isCgnat, looksVirtual, parseCacheVersion, parseLocalState, parseAppShortcutArgs, redactPath, asciiOnly, conclude, splitHostPort, appIdFromManifestId, candidateStartUrls, identifyAppId, classifyIdbEntry, parseFirewallRules, inboundVerdict };
