/* LAUNCH-1a: read-only system checks for `check`. Signed Windows tools only (reg, ipconfig, netsh, netstat, tasklist): NO PowerShell
   (it may be blocked or constrained under Smart App Control). Everything is a read; every command that cannot run is reported as such and the
   rest continues. Reuses the LAUNCH-0 parsers (tools/launch0/lib.js), which are tested against sample Windows output. */
'use strict';
const os = require('os');
const cp = require('child_process');
const L = require('../../launch0/lib.js');
const D = require('./disk.js');
const V = require('./volume.js');

/* `reg query HKLM\...\NetworkList\Profiles /s` -> [{ name, category }]. Category numbers (0 public, 1 private, 2 domain) are from community
   documentation, not Microsoft's pages: reported as such. This lists every network Windows remembers; which one is current is NOT determined here. */
function parseNetworkList(text) {
  const out = []; let cur = null;
  String(text || '').split(/\r?\n/).forEach(line => {
    if (/^HKEY_/i.test(line.trim())) { cur = { name: null, category: null }; out.push(cur); return; }
    const m = /^\s{2,}(\S.*?)\s{2,}(REG_[A-Z_]+)\s*(.*)$/.exec(line);
    if (!m || !cur) return;
    if (m[1] === 'ProfileName') cur.name = m[3].trim();
    if (m[1] === 'Category') { const n = L.regNumber({ value: m[3] }); cur.category = n === 0 ? 'Public' : n === 1 ? 'Private' : n === 2 ? 'Domain' : null; }
  });
  return out.filter(x => x.name);
}

function realExec(cmd, args, timeout) { try { return cp.execFileSync(cmd, args, { encoding: 'utf8', timeout: timeout || 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 25 }); } catch (e) { return null; } }

/* -> { lines: [string], findings: [{level, text}] } */
function check(o) {
  const exec = o.exec || realExec, platform = o.platform || process.platform, fs = o.fs || require('fs'), cfg = o.cfg, home = o.home;
  const lines = [], findings = [];
  const say = s => lines.push(s), find = (level, text) => { findings.push({ level, text }); lines.push('  [' + (level === 'ok' ? 'ok' : level === 'attention' ? 'ATTENTION' : 'unknown') + '] ' + text); };

  say('This computer'); say('  ' + os.type() + ' ' + os.release() + ' (' + platform + ' ' + os.arch() + '), Node.js ' + process.version);
  const rel = L.parseWindowsRelease(os.release());
  if (platform === 'win32') {
    find('ok', 'Windows build: ' + (rel ? rel.name + ' (build ' + rel.build + ')' : 'not understood'));
    const ci = L.parseRegQuery(exec('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState']));
    const n = L.regNumber(ci.VerifiedAndReputablePolicyState), sac = n === null ? 'unknown' : L.sacState(n);
    find(sac === 'on' || sac === 'evaluation' ? 'attention' : sac === 'off' ? 'ok' : 'unknown', 'Smart App Control: ' + sac + (sac === 'on' ? ' (expected; the launcher is plain JavaScript run by the signed node.exe and needs no exception)' : '') + '.');
    find('unknown', 'Signatures of node.exe and brave.exe are not checked here (that needs PowerShell, which the launcher does not use); LAUNCH-0 recorded both as valid.');
    const ad = L.parseIpconfigAll(exec('ipconfig', ['/all'], 20000));
    ad.forEach(a => a.ipv4.forEach(ip => find('ok', 'Address ' + ip + ' on "' + a.name + '": ' + (a.dhcp === true ? 'DHCP' + (a.leaseExpires ? ', lease expires ' + a.leaseExpires : '') : a.dhcp === false ? 'static' : 'DHCP state not read') + '.')));
    const nl = parseNetworkList(exec('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\NetworkList\\Profiles', '/s'], 20000));
    const rules = L.parseFirewallRules(exec('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'dir=in', 'verbose'], 60000));
    if (rules.length) { ['Public', 'Private', 'Domain'].forEach(c => { const v = L.inboundVerdict(rules, c); find(v.allowed ? 'ok' : 'attention', 'Inbound to node.exe on a ' + c + ' network: ' + (v.allowed ? 'allowed' : 'blocked') + ' (' + v.why + '). Read from the rules; nothing was changed and nothing was tested from another device.'); }); }
    else find('unknown', 'No inbound firewall rule naming node.exe was read.');
    if (nl.length) find('unknown', 'Networks Windows remembers (category from the registry): ' + nl.map(x => x.name + '=' + (x.category || '?')).join(', ') + '. Which one is current is not determined without PowerShell.');
    const ls = L.parseNetstat(exec('netstat', ['-ano'], 20000)), names = L.parseTasklist(exec('tasklist', ['/FO', 'CSV', '/NH'], 20000));
    [cfg.environments.sandbox.port, cfg.environments.working.port].forEach(p => { const h = ls.filter(l => l.port === p); find('ok', h.length ? 'Port ' + p + ' is held by ' + h.map(x => (names[x.pid] || 'a program') + ' (pid ' + x.pid + ') on ' + x.address).join('; ') + '.' : 'Port ' + p + ' is not in use.'); });
  } else find('unknown', 'Not Windows: the Windows-specific checks (Smart App Control, firewall, DHCP, network category, listeners) were not run.');

  // storage: each location on its own actual volume
  say('Storage locations (each checked on its own volume)');
  const low = cfg.disk.lowSpaceNoticeBytes;
  [['launcher (config, logs, pointers)', home, null, null], ['builds', cfg.roots.builds.path, 'builds', cfg.roots.builds.volumeId], ['backups', cfg.roots.backups.path, 'backups', cfg.roots.backups.volumeId], ['temp', cfg.roots.temp.path, 'temp', cfg.roots.temp.volumeId]].forEach(r => {
    let status = '', ok = true;
    if (r[2]) { const v = V.verifyRoot(fs, r[1], r[2], r[3]); ok = v.ok; status = v.ok ? 'marker ok' : v.message; }
    const f = D.freeSpace(fs, r[1]);
    const text = r[0] + ': ' + r[1] + ' - ' + (r[2] ? status + '; ' : '') + (f.ok ? D.human(f.free) + ' free on its volume' : 'free space not readable (' + f.reason + ')') + '.';
    find(!ok || !f.ok ? 'attention' : f.free < low ? 'attention' : 'ok', text + (f.ok && f.free < low ? ' This is low (under ' + D.human(low) + '); updates will refuse rather than delete anything.' : ''));
  });
  find('ok', 'Browser storage (reference only, never touched): ' + (cfg.browser.workingUserData || 'not configured') + '.');
  return { lines, findings };
}

module.exports = { parseNetworkList, check, realExec };
