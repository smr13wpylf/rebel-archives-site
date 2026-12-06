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

/* The plain-words conclusions, from what was found. Each is { level: 'ok'|'attention'|'unknown', text }. Pure, so it is tested. */
function conclude(f) {
  var out = [];
  var add = function (level, text) { out.push({ level: level, text: text }); };

  // which origin holds the library
  var origins = (f.idbOrigins || []);
  var expected = f.expectedOrigin || null;
  if (!origins.length) add('unknown', 'No IndexedDB data was found in the working profile, so no origin holding a library could be identified.');
  else {
    var named = origins.map(function (o) { return o.origin + ' (' + o.sizeLabel + ')'; }).join('; ');
    add('ok', 'Origins with stored data in the working profile: ' + named + '.');
    if (expected) {
      var hit = origins.filter(function (o) { return o.origin === expected; })[0];
      add(hit ? 'ok' : 'attention', hit ? 'The expected working origin ' + expected + ' DOES hold stored data (' + hit.sizeLabel + ').' : 'The expected working origin ' + expected + ' has NO stored data in this profile. Do not assume which origin holds the library; compare with the list above.');
    }
    var local = origins.filter(function (o) { return /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(o.origin); });
    var lan = origins.filter(function (o) { return /^http:\/\/(\d+\.\d+\.\d+\.\d+)(:|$)/.test(o.origin) && !/127\.0\.0\.1/.test(o.origin); });
    if (local.length && lan.length) add('attention', 'Both a localhost origin and a LAN-IP origin hold data. They are separate libraries. The launcher must serve whichever you confirm, exactly, and never the other.');
  }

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
    var pub = f.networkCategories.filter(function (c) { return /public/i.test(c.category); });
    if (pub.length) add('attention', 'A network is marked Public (' + pub.map(function (c) { return c.iface; }).join(', ') + '). Windows blocks inbound connections on Public networks by default, which would stop the iPad reaching the server; Private is needed for iPad access.');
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
  add(f.vbscript === true ? 'ok' : f.vbscript === false ? 'attention' : 'unknown', f.vbscript === true ? 'A windowless start through wscript works here.' : f.vbscript === false ? 'wscript/VBScript did not run here; the windowless start would need another mechanism.' : 'The windowless-start test was not run.');
  if (f.bind) {
    f.bind.forEach(function (b) { add(b.ok ? 'ok' : 'attention', 'Temporary listener on ' + b.label + ': ' + (b.ok ? 'allowed and reachable from this computer.' : 'FAILED (' + b.error + ').')); });
  } else add('unknown', 'The temporary-listener test was not run.');
  return out;
}

module.exports = { parseNetstat, parseTasklist, parseIdbFolder, parseExcludedRanges, inExcluded, normalizePsJson, isPrivateIPv4, isLinkLocal, isCgnat, looksVirtual, parseCacheVersion, parseLocalState, parseAppShortcutArgs, redactPath, asciiOnly, conclude, splitHostPort };
