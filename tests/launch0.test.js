/* Tests for tools/launch0/lib.js — run with:  node tests/launch0.test.js
   The LAUNCH-0 diagnostic's parsers and conclusions, fed Windows-style sample text, so they are checked on any machine.
   Synthetic data only (addresses are the owner's confirmed working address, which is configuration, not library content). */
const L = require('../tools/launch0/lib.js');
let pass = 0, fail = 0;
function check(label, ok, detail) { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          ${detail || ''}`)); ok ? pass++ : fail++; }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log('netstat / tasklist');
const NETSTAT = [
  'Active Connections', '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1180',
  '  TCP    0.0.0.0:8081           0.0.0.0:0              LISTENING       9120',
  '  TCP    127.0.0.1:8090         0.0.0.0:0              LISTENING       4444',
  '  TCP    [::]:445               [::]:0                 LISTENING       4',
  '  TCP    [::1]:8082             [::]:0                 LISTENING       7',
  '  TCP    192.168.1.183:51234    52.1.2.3:443           ESTABLISHED     9000',
  '  UDP    0.0.0.0:5353           *:*                                    1500', ''
].join('\r\n');
const ls = L.parseNetstat(NETSTAT);
check('listening sockets only (5 of 7 lines)', ls.length === 5, JSON.stringify(ls));
check('8081 on 0.0.0.0 pid 9120', eq(ls.filter(l => l.port === 8081)[0], { address: '0.0.0.0', port: 8081, pid: 9120 }));
check('IPv6 brackets removed', ls.some(l => l.address === '::1' && l.port === 8082));
check('established and UDP lines ignored', !ls.some(l => l.port === 51234 || l.port === 5353));
check('empty / null input', eq(L.parseNetstat(''), []) && eq(L.parseNetstat(null), []));
const TL = '"System Idle Process","0","Services","0","8 K"\r\n"node.exe","9120","Console","1","45,312 K"\r\n';
check('tasklist maps pid to image', L.parseTasklist(TL)[9120] === 'node.exe' && L.parseTasklist(TL)[0] === 'System Idle Process');

console.log('IndexedDB folder names -> origins');
const o1 = L.parseIdbFolder('http_192.168.1.183_8081.indexeddb.leveldb');
check('LAN-IP origin', o1 && o1.origin === 'http://192.168.1.183:8081' && o1.port === 8081 && o1.kind === 'leveldb', JSON.stringify(o1));
check('localhost origin', L.parseIdbFolder('http_localhost_8081.indexeddb.leveldb').origin === 'http://localhost:8081');
check('default port omitted', L.parseIdbFolder('https_example.test_443.indexeddb.leveldb').origin === 'https://example.test');
check('blob folder recognised', L.parseIdbFolder('http_192.168.1.183_8081.indexeddb.blob').kind === 'blob');
check('file origin', L.parseIdbFolder('file__0.indexeddb.leveldb') === null || L.parseIdbFolder('file__0.indexeddb.leveldb').origin === 'file://');
check('unrelated folder -> null', L.parseIdbFolder('LOCK') === null && L.parseIdbFolder('') === null && L.parseIdbFolder(undefined) === null);
check('localhost and LAN IP are different origins', L.parseIdbFolder('http_localhost_8081.indexeddb.leveldb').origin !== o1.origin);

console.log('excluded port ranges');
const EX = ['', 'Protocol tcp Port Exclusion Ranges', '', 'Start Port    End Port', '----------    --------', '      1913        2012', '      8050        8149     *', '     50000       50059     *', '', '* - Administered port exclusions.', ''].join('\r\n');
const ex = L.parseExcludedRanges(EX);
check('three ranges parsed, star ignored', ex.length === 3 && ex[1].from === 8050 && ex[1].to === 8149, JSON.stringify(ex));
check('8081 and 8082 inside 8050-8149, 8090 too, 8200 not', L.inExcluded(ex, 8081) && L.inExcluded(ex, 8082) && L.inExcluded(ex, 8090) && !L.inExcluded(ex, 8200));

console.log('PowerShell JSON');
check('one object -> array', L.normalizePsJson('{"a":1}').length === 1);
check('array stays array', L.normalizePsJson('[{"a":1},{"a":2}]').length === 2);
check('empty / garbage -> []', eq(L.normalizePsJson(''), []) && eq(L.normalizePsJson(null), []) && eq(L.normalizePsJson('not json'), []));

console.log('address classification');
check('private ranges', L.isPrivateIPv4('192.168.1.183') && L.isPrivateIPv4('10.0.0.5') && L.isPrivateIPv4('172.16.0.1') && L.isPrivateIPv4('172.31.255.1'));
check('non-private', !L.isPrivateIPv4('172.32.0.1') && !L.isPrivateIPv4('8.8.8.8') && !L.isPrivateIPv4('192.169.1.1') && !L.isPrivateIPv4('nonsense') && !L.isPrivateIPv4('300.1.1.1'));
check('link-local and CGNAT', L.isLinkLocal('169.254.10.2') && !L.isLinkLocal('192.168.1.1') && L.isCgnat('100.64.0.1') && L.isCgnat('100.127.1.1') && !L.isCgnat('100.128.0.1'));
check('virtual adapter names', L.looksVirtual('vEthernet (WSL)') && L.looksVirtual('VirtualBox Host-Only Network') && !L.looksVirtual('Wi-Fi') && !L.looksVirtual('Ethernet'));

console.log('versions, Local State, shortcuts');
check('CACHE_VERSION read', L.parseCacheVersion("const CACHE_VERSION = 'rebel-archives-v34';\n") === 'rebel-archives-v34' && L.parseCacheVersion('x') === null);
const LS = JSON.stringify({ profile: { info_cache: { Default: { name: 'Person 1', gaia_name: 'Private Name', user_name: 'someone@example.test' }, 'Profile 2': { name: 'Sandbox' } } } });
const lp = L.parseLocalState(LS);
check('profiles: folder and display name', lp.length === 2 && lp[0].dir === 'Default' && lp[1].name === 'Sandbox');
check('no account details kept', !JSON.stringify(lp).includes('someone@example.test') && !JSON.stringify(lp).includes('Private Name'));
check('unreadable Local State -> []', eq(L.parseLocalState('{'), []) && eq(L.parseLocalState(''), []));
const id = 'abcdefghijklmnopabcdefghijklmnop';
check('app shortcut args, quoted profile', eq(L.parseAppShortcutArgs('--profile-directory="Default" --app-id=' + id), { profile: 'Default', appId: id }));
check('app shortcut args, bare profile', L.parseAppShortcutArgs('--app-id=' + id + ' --profile-directory=Profile 2').profile === 'Profile');
check('no app-id -> null', L.parseAppShortcutArgs('--profile-directory=Default') === null && L.parseAppShortcutArgs('') === null);
check('app-id must be 32 letters a-p', L.parseAppShortcutArgs('--app-id=zzzz') === null);

console.log('redaction and ASCII');
check('home path redacted', L.redactPath('C:\\Users\\jdoe\\AppData\\x', 'C:\\Users\\jdoe', 'jdoe') === '%USERPROFILE%\\AppData\\x');
check('other occurrences of the user folder redacted', L.redactPath('D:\\Users\\jdoe\\p', 'C:\\Users\\jdoe', 'jdoe') === 'D:\\Users\\<user>\\p');
check('user names with regex characters are safe', L.redactPath('C:\\Users\\a.b+c\\q', null, 'a.b+c') === 'C:\\Users\\<user>\\q');
check('user name inside a longer name is kept', L.redactPath('C:\\Users\\jdoe2\\q', null, 'jdoe') === 'C:\\Users\\jdoe2\\q');
check('null input', L.redactPath(null, 'x', 'y') === '');
check('non-ASCII becomes ?', L.asciiOnly('a\u2014b\u00e9\r\n\t') === 'a?b?\r\n\t');

console.log('conclusions');
const base = () => ({ isWindows: true, expectedOrigin: 'http://192.168.1.183:8081', expectedHostIp: '192.168.1.183', addresses: [{ address: '192.168.1.183', iface: 'Wi-Fi', origin: 'DHCP' }], listeners: [], idbOrigins: [{ origin: 'http://192.168.1.183:8081', sizeLabel: '150 MB' }], appShortcuts: [{ name: 'Writing Studio', profile: 'Default' }], networkCategories: [{ iface: 'Wi-Fi', category: 'Private' }], excluded: [], braveExe: 'C:\\b\\brave.exe' });
const has = (f, level, re) => L.conclude(f).some(c => c.level === level && re.test(c.text));
let f = base();
check('expected origin holds data -> ok', has(f, 'ok', /expected working origin .* appears in that layout/));
check('DHCP address -> attention about reservation', has(f, 'attention', /DHCP reservation/));
f = base(); f.idbOrigins = [{ origin: 'http://localhost:8081', sizeLabel: '2 MB' }];
check('expected origin not found -> unknown, a gap in the inventory and never data loss', has(f, 'unknown', /was NOT found by this inventory.*not a finding about the library/) && !L.conclude(f).some(c => /NO stored data|data loss|lost/i.test(c.text) && !/not lost/i.test(c.text)));
f = base(); f.idbOrigins.push({ origin: 'http://localhost:8081', sizeLabel: '1 MB' });
check('localhost and LAN-IP both hold data -> separate libraries warning', has(f, 'attention', /separate libraries/));
f = base(); f.addresses = [{ address: '192.168.1.50', iface: 'Wi-Fi', origin: 'DHCP' }];
check('expected IP not assigned -> refuse, no substitution', has(f, 'attention', /NOT assigned.*refuse to start rather than substitute/));
f = base(); f.networkCategories = [{ iface: 'Wi-Fi', category: 'Public' }];
check('Public network without rules read -> unknown, no false claim that Private is needed', has(f, 'unknown', /no node\.exe firewall rules were read/) && !L.conclude(f).some(c => /Private is needed/i.test(c.text)));
f = base(); f.listeners = [{ address: '127.0.0.1', port: 8081, pid: 9, image: 'node.exe', version: 'rebel-archives-v34' }];
check('loopback-only server on the working port -> cannot serve the LAN origin', has(f, 'attention', /loopback only/));
f = base(); f.listeners = [{ address: '0.0.0.0', port: 8081, pid: 9, image: 'node.exe', version: 'rebel-archives-v34' }];
check('0.0.0.0 server described as reachable from the LAN', has(f, 'ok', /every network interface/) && !has(f, 'attention', /loopback only/));
f = base(); f.excluded = [{ from: 8050, to: 8149 }];
check('reserved port range flagged', has(f, 'attention', /Port 8081 is inside a range Windows has reserved/));
f = base(); f.idbOrigins = [];
check('no origins recognised -> unknown, explicitly not evidence of nothing stored', has(f, 'unknown', /No origin was identified by this inventory\. That is not evidence that nothing is stored/));
f = base(); f.braveExe = null;
check('Brave missing -> attention', has(f, 'attention', /Brave was not found/));
f = base(); f.appShortcuts = [];
check('no app shortcut -> unknown (not a failure)', has(f, 'unknown', /No installed-app shortcut/));
check('listener test not run -> unknown; no hidden-start line unless it was run', has(base(), 'unknown', /temporary-listener test was not run/) && !L.conclude(base()).some(c => /hidden-start/.test(c.text)));
f = base(); f.hiddenStart = true; f.bind = [{ ok: true, label: 'loopback 127.0.0.1' }, { ok: false, label: 'LAN address 192.168.1.183', error: 'EACCES' }];
check('test results reported', has(f, 'ok', /console host started node/) && has(f, 'attention', /LAN address 192\.168\.1\.183: FAILED \(EACCES\)/));
check('conclusions never name another origin as a fallback', !L.conclude(base()).some(c => /use localhost|try 127\.0\.0\.1|another port instead/i.test(c.text)));


console.log('installed-app identity (Chromium app ID), storage layouts, firewall rule evaluation, disk space');
check('app-ID rule reproduces a real, publicly known installed-app ID (YouTube PWA, 128-bit match)', L.appIdFromManifestId('https://www.youtube.com/?feature=ytca') === 'agimnkijcaahngcdmfeangaknmldooml');
check('a fragment does not change the ID; a different query does', L.appIdFromManifestId('https://www.youtube.com/?feature=ytca#x') === 'agimnkijcaahngcdmfeangaknmldooml' && L.appIdFromManifestId('https://www.youtube.com/?feature=ytcb') !== 'agimnkijcaahngcdmfeangaknmldooml');
check('IDs are 32 letters a-p; garbage URL -> null', /^[a-p]{32}$/.test(L.appIdFromManifestId('http://192.168.1.183:8081/')) && L.appIdFromManifestId('not a url') === null);
const cu = L.candidateStartUrls(['http://192.168.1.183:8081', 'https://smr13wpylf.github.io']);
check('candidates include the LAN start URL forms and the Pages directory URL', cu.indexOf('http://192.168.1.183:8081/index.html?storage=v2') >= 0 && cu.indexOf('https://smr13wpylf.github.io/rebel-archives-site/') >= 0 && cu.length === new Set(cu).size);
check('the owner\'s installed app callidaobbkgdohkfompedamaiflonjm is the GitHub Pages start URL (real-device report, computed here)', L.identifyAppId('callidaobbkgdohkfompedamaiflonjm', cu) === 'https://smr13wpylf.github.io/rebel-archives-site/');
check('the owner\'s installed app peocpgoabjkckbcggefbjclpfjcfhcap is the LAN start URL http://192.168.1.183:8081/ (real-device report, computed here)', L.identifyAppId('peocpgoabjkckbcggefbjclpfjcfhcap', cu) === 'http://192.168.1.183:8081/');
check('an ID matching no candidate -> null (never guessed)', L.identifyAppId('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', cu) === null);
check('IndexedDB entry classes: leveldb, blob, sqlite, unrecognised', L.classifyIdbEntry('http_192.168.1.183_8081.indexeddb.leveldb').kind === 'origin-leveldb' && L.classifyIdbEntry('http_a_1.indexeddb.blob').kind === 'origin-blob' && L.classifyIdbEntry('x.indexeddb.sqlite').kind === 'sqlite' && L.classifyIdbEntry('1234abcd').kind === 'unrecognised');
const FW = ['Rule Name:                            Node.js JavaScript Runtime', '----------------------------------------------------------------------', 'Enabled:                              Yes', 'Direction:                            In', 'Profiles:                             Public', 'Program:                              C:\\Program Files\\nodejs\\node.exe', 'Action:                               Allow', '', 'Rule Name:                            Node.js JavaScript Runtime', 'Enabled:                              Yes', 'Direction:                            In', 'Profiles:                             Private', 'Program:                              C:\\Program Files\\nodejs\\node.exe', 'Action:                               Block', '', 'Rule Name:                            Something else', 'Enabled:                              Yes', 'Profiles:                             Public', 'Program:                              C:\\x\\other.exe', 'Action:                               Block', ''].join('\r\n');
const fr = L.parseFirewallRules(FW);
check('firewall rules: only node.exe rules, structured', fr.length === 2 && fr[0].action === 'allow' && fr[0].profiles[0] === 'public' && fr[1].action === 'block');
check('reported rule set: inbound ALLOWED on Public, BLOCKED on Private (Block wins), blocked when nothing applies', L.inboundVerdict(fr, 'Public').allowed === true && L.inboundVerdict(fr, 'Private').allowed === false && L.inboundVerdict(fr, 'Domain').allowed === false);
check('a disabled Block rule does not apply', L.inboundVerdict([{ program: 'node.exe', action: 'block', enabled: false, profiles: ['private'], direction: 'in' }, { program: 'node.exe', action: 'allow', enabled: true, profiles: ['private'], direction: 'in' }], 'Private').allowed === true);
f = base(); f.networkCategories = [{ iface: 'Wi-Fi', category: 'Public' }]; f.firewallRules = fr;
check('Public + reported rules -> ok for the iPad path, and a warning that Private would BLOCK it', has(f, 'ok', /Network "Wi-Fi" is Public.*ALLOWED/) && has(f, 'attention', /reclassified as Private, node\.exe inbound would be BLOCKED/) && !L.conclude(f).some(c => /Private is needed/i.test(c.text)));
f = base(); f.freeBytes = 4.18e9;
check('4.18 GB free -> attention: preflight, never delete, defer large tests', has(f, 'attention', /4\.18 GB.*low.*BEFORE unpacking.*never delete builds, backups or browser storage.*Large restore tests should wait/));
f = base(); f.freeBytes = 60e9;
check('plenty of space -> ok', has(f, 'ok', /60\.00 GB/) && !has(f, 'attention', /Free disk space/));
f = base(); f.appIdentities = [{ name: 'Writing Studio', appId: 'callidaobbkgdohkfompedamaiflonjm', profile: 'Default', url: 'https://smr13wpylf.github.io/rebel-archives-site/', origin: 'https://smr13wpylf.github.io' }, { name: 'Writing Studio', appId: 'peocpgoabjkckbcggefbjclpfjcfhcap', profile: 'Default', url: null, origin: null }];
check('Pages app vs LAN working origin -> separate-origin warning that does not assume which holds the manuscripts', has(f, 'attention', /GitHub Pages.*different origin.*not assume/) || has(f, 'attention', /GitHub Pages.*different origin.*does not assume/));
check('unmatched app -> unknown with the way to read its URL', has(f, 'unknown', /peocpgoabjkckbcggefbjclpfjcfhcap.*brave:\/\/web-app-internals/));
f = base(); f.inventory = { unrecognised: ['abc123'], sqlite: ['x.sqlite'], otherProfiles: ['profile "Profile 2" has IndexedDB origins: none recognised'] };
check('unrecognised and SQLite entries -> attention that the list is incomplete', has(f, 'attention', /do not recognise.*abc123.*incomplete/) || has(f, 'attention', /does not recognise.*abc123/));
check('diagnose.js never opens a file inside a profile: only readdir/stat on storage areas', (function () { const src = require('fs').readFileSync(__dirname + '/../tools/launch0/diagnose.js', 'utf8'); return !/readFileSync\(path\.join\((wp|idb)/.test(src) && !/createReadStream/.test(src) && !/copyFile/.test(src); }()));

console.log('Windows version and Smart App Control');
const w11 = L.parseWindowsRelease('10.0.22631'), w10 = L.parseWindowsRelease('10.0.19045');
check('build 22631 is Windows 11 and has Smart App Control', w11.name === 'Windows 11' && w11.smartAppControlExists, JSON.stringify(w11));
check('build 19045 is Windows 10 (no Smart App Control)', w10.name === 'Windows 10' && !w10.smartAppControlExists);
check('build 22000 is Windows 11 but predates Smart App Control (22H2 = 22621)', L.parseWindowsRelease('10.0.22000').name === 'Windows 11' && !L.parseWindowsRelease('10.0.22000').smartAppControlExists);
check('unparseable release -> null', L.parseWindowsRelease('x') === null && L.parseWindowsRelease(null) === null);
const REG = '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy\r\n    VerifiedAndReputablePolicyState    REG_DWORD    0x1\r\n    ProductName    REG_SZ    Windows 10 Pro\r\n';
const rq = L.parseRegQuery(REG);
check('reg query: DWORD and string values', L.regNumber(rq.VerifiedAndReputablePolicyState) === 1 && rq.ProductName.value === 'Windows 10 Pro', JSON.stringify(rq));
check('regNumber: decimal, missing, garbage', L.regNumber({ value: '7' }) === 7 && L.regNumber(undefined) === null && L.regNumber({ value: 'abc' }) === null);
check('SAC state words', L.sacState(0) === 'off' && L.sacState(1) === 'on' && L.sacState(2) === 'evaluation' && L.sacState(null) === 'unknown' && L.sacState(9) === 'unknown');
const IPC = ['Windows IP Configuration', '', 'Wireless LAN adapter Wi-Fi:', '', '   Connection-specific DNS Suffix  . : lan', '   DHCP Enabled. . . . . . . . . . . : Yes', '   IPv4 Address. . . . . . . . . . . : 192.168.1.183(Preferred) ', '   Lease Obtained. . . . . . . . . . : Sunday, December 6, 2026 9:00:00 AM', '   Lease Expires . . . . . . . . . . : Monday, December 7, 2026 9:00:00 AM', '', 'Ethernet adapter Ethernet 2:', '', '   DHCP Enabled. . . . . . . . . . . : No', '   IPv4 Address. . . . . . . . . . . : 10.0.0.5(Preferred) ', ''].join('\r\n');
const ipc = L.parseIpconfigAll(IPC);
check('ipconfig: two adapters, DHCP yes/no, address without "(Preferred)"', ipc.length === 2 && ipc[0].ipv4[0] === '192.168.1.183' && ipc[0].dhcp === true && ipc[1].dhcp === false && /December 7/.test(ipc[0].leaseExpires), JSON.stringify(ipc));
check('ipconfig in another language yields nothing rather than a wrong answer', L.parseIpconfigAll('Konfiguracja IP\r\n').length === 0);

console.log('.lnk files read as bytes');
/* a minimal Shell Link (MS-SHLLINK) with an ID list, LinkInfo (local base path), and unicode string data, built here from the format description */
function buildLnk(o) {
  const hdr = Buffer.alloc(76); hdr.writeUInt32LE(0x4c, 0);
  let flags = 0x01 | 0x02 | 0x80; if (o.relativePath) flags |= 0x08; if (o.workingDir) flags |= 0x10; if (o.args) flags |= 0x20; if (o.icon) flags |= 0x40;
  hdr.writeUInt32LE(flags, 20);
  const idl = Buffer.alloc(2 + 6); idl.writeUInt16LE(6, 0);                          // an opaque ID list of 6 bytes
  const base = Buffer.from(o.target + '\0', 'latin1'), suffix = Buffer.from('\0', 'latin1');
  const li = Buffer.alloc(28 + base.length + suffix.length);
  li.writeUInt32LE(li.length, 0); li.writeUInt32LE(28, 4); li.writeUInt32LE(1, 8); li.writeUInt32LE(0, 12); li.writeUInt32LE(28, 16); li.writeUInt32LE(0, 20); li.writeUInt32LE(28 + base.length, 24);
  base.copy(li, 28); suffix.copy(li, 28 + base.length);
  const str = v => { const b = Buffer.from(v, 'utf16le'), c = Buffer.alloc(2); c.writeUInt16LE(v.length, 0); return Buffer.concat([c, b]); };
  const parts = [hdr, idl, li]; if (o.relativePath) parts.push(str(o.relativePath)); if (o.workingDir) parts.push(str(o.workingDir)); if (o.args) parts.push(str(o.args)); if (o.icon) parts.push(str(o.icon));
  return Buffer.concat(parts);
}
const APPID = 'abcdefghijklmnopabcdefghijklmnop';
const lnk = L.parseLnk(buildLnk({ target: 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', relativePath: '..\\brave.exe', workingDir: 'C:\\x', args: '--profile-directory="Default" --app-id=' + APPID, icon: 'C:\\i.ico' }));
check('target, arguments, working folder and icon are read', lnk && /brave\.exe$/.test(lnk.target) && lnk.workingDir === 'C:\\x' && lnk.icon === 'C:\\i.ico' && lnk.args.includes('--app-id=' + APPID), JSON.stringify(lnk));
check('the arguments feed the app-id parser', eq(L.parseAppShortcutArgs(lnk.args), { profile: 'Default', appId: APPID }));
check('non-ASCII arguments survive', L.parseLnk(buildLnk({ target: 'C:\\a.exe', args: '--x=\u00e9\u2014' })).args === '--x=\u00e9\u2014');
check('a shortcut without arguments reads as null args', L.parseLnk(buildLnk({ target: 'C:\\a.exe' })).args === null);
check('not a shortcut / truncated -> null, never a throw', L.parseLnk(Buffer.from('hello')) === null && L.parseLnk(null) === null && L.parseLnk(buildLnk({ target: 'C:\\a.exe', args: 'x' }).subarray(0, 90)) === null);
check('highest Brave version from folder names', L.highestVersion(['Dictionaries', '126.1.67.116', '131.1.73.89', '9.1.1.1', 'brave.exe']) === '131.1.73.89' && L.highestVersion([]) === null);

console.log('conclusions about Smart App Control');
const base2 = () => Object.assign({}, (function () { return { isWindows: true, expectedOrigin: null, expectedHostIp: null, addresses: [], listeners: [], idbOrigins: [], appShortcuts: [], networkCategories: [] }; }()));
let g = base2(); g.windows = w11; g.sac = 'on'; g.ownerReportedWindows = 'Windows 10';
check('SAC on -> attention that scripts and locally built programs are expected to be blocked', has(g, 'attention', /Smart App Control is ON.*\.cmd, \.vbs, \.ps1/));
check('Windows 11 versus the reported Windows 10 is called out', has(g, 'attention', /reported Windows 10.*reports Windows 11/));
g = base2(); g.windows = w10; g.sac = 'unknown'; g.ownerReportedWindows = 'Windows 10';
check('Windows 10 as reported -> no mismatch, SAC state unknown', !has(g, 'attention', /reported Windows 10/) && has(g, 'unknown', /Smart App Control state could not be read/));
g = base2(); g.sac = 'evaluation'; check('evaluation mode is treated as on', has(g, 'attention', /EVALUATION/));
g = base2(); g.sac = 'off'; check('off is ok and notes it cannot be re-enabled', has(g, 'ok', /off.*cannot|does not let it be turned back on/i) || has(g, 'ok', /Smart App Control is off/));
g = base2(); g.psLanguageMode = 'ConstrainedLanguage'; check('constrained PowerShell is reported', has(g, 'attention', /ConstrainedLanguage/));
g = base2(); g.nodeSigned = true; check('a signed node.exe is reported ok', has(g, 'ok', /node\.exe carries a valid signature/));
g = base2(); g.nodeSigned = false; check('an unsigned node.exe is flagged', has(g, 'attention', /did not report a valid signature/));
g = base2(); g.hiddenStart = true; g.flash = false; check('hidden start worked, no flash', has(g, 'ok', /console host started node.*no flash/));
g = base2(); g.hiddenStart = false; check('hidden start failed -> minimised console named as the fallback', has(g, 'attention', /minimised console/));


console.log('Smart App Control compatibility of what is shipped (launcher acceptance criterion 20)');
{
  const fs = require('fs'), path = require('path');
  const FORBIDDEN = /\.(exe|dll|com|scr|msi|cmd|bat|ps1|psm1|psd1|vbs|vbe|wsf|wsh|hta|jse|jar|lnk)$/i;
  const bad = []; (function walk(d) { fs.readdirSync(d, { withFileTypes: true }).forEach(e => { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else if (FORBIDDEN.test(e.name)) bad.push(path.relative(path.join(__dirname, '..'), q)); }); }(path.join(__dirname, '..', 'tools')));
  check('nothing under tools/ is an executable or a Windows script (Smart App Control would block it)', bad.length === 0, bad.join(', '));
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'launch0', 'diagnose.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  check('the diagnostic starts no script host, shell script or compiler', !/wscript|cscript|mshta|csc\.exe|\.vbs|\.cmd|\.bat|\.ps1|cmd\.exe/i.test(src));
  check('it starts only named signed system programs, node and brave-free probes', Array.from(src.matchAll(/\bsh\(\s*['"]([^'"]+)['"]/g)).every(m => ['reg', 'ipconfig', 'netstat', 'tasklist', 'netsh', 'git', 'powershell.exe'].includes(m[1])));
  check('PowerShell is used only through the best-effort helper, never as a required step', (src.match(/powershell\.exe/g) || []).length === 1);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
