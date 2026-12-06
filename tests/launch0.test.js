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
check('expected origin holds data -> ok', has(f, 'ok', /expected working origin .* DOES hold stored data/));
check('DHCP address -> attention about reservation', has(f, 'attention', /DHCP reservation/));
f = base(); f.idbOrigins = [{ origin: 'http://localhost:8081', sizeLabel: '2 MB' }];
check('expected origin without data -> attention, never assumes', has(f, 'attention', /has NO stored data/));
f = base(); f.idbOrigins.push({ origin: 'http://localhost:8081', sizeLabel: '1 MB' });
check('localhost and LAN-IP both hold data -> separate libraries warning', has(f, 'attention', /separate libraries/));
f = base(); f.addresses = [{ address: '192.168.1.50', iface: 'Wi-Fi', origin: 'DHCP' }];
check('expected IP not assigned -> refuse, no substitution', has(f, 'attention', /NOT assigned.*refuse to start rather than substitute/));
f = base(); f.networkCategories = [{ iface: 'Wi-Fi', category: 'Public' }];
check('Public network -> iPad warning', has(f, 'attention', /Public.*iPad/));
f = base(); f.listeners = [{ address: '127.0.0.1', port: 8081, pid: 9, image: 'node.exe', version: 'rebel-archives-v34' }];
check('loopback-only server on the working port -> cannot serve the LAN origin', has(f, 'attention', /loopback only/));
f = base(); f.listeners = [{ address: '0.0.0.0', port: 8081, pid: 9, image: 'node.exe', version: 'rebel-archives-v34' }];
check('0.0.0.0 server described as reachable from the LAN', has(f, 'ok', /every network interface/) && !has(f, 'attention', /loopback only/));
f = base(); f.excluded = [{ from: 8050, to: 8149 }];
check('reserved port range flagged', has(f, 'attention', /Port 8081 is inside a range Windows has reserved/));
f = base(); f.idbOrigins = [];
check('no IndexedDB data -> unknown', has(f, 'unknown', /No IndexedDB data/));
f = base(); f.braveExe = null;
check('Brave missing -> attention', has(f, 'attention', /Brave was not found/));
f = base(); f.appShortcuts = [];
check('no app shortcut -> unknown (not a failure)', has(f, 'unknown', /No installed-app shortcut/));
check('tests not run -> unknown', has(base(), 'unknown', /windowless-start test was not run/) && has(base(), 'unknown', /temporary-listener test was not run/));
f = base(); f.vbscript = true; f.bind = [{ ok: true, label: 'loopback 127.0.0.1' }, { ok: false, label: 'LAN address 192.168.1.183', error: 'EACCES' }];
check('test results reported', has(f, 'ok', /windowless start through wscript works/) && has(f, 'attention', /LAN address 192\.168\.1\.183: FAILED \(EACCES\)/));
check('conclusions never name another origin as a fallback', !L.conclude(base()).some(c => /use localhost|try 127\.0\.0\.1|another port instead/i.test(c.text)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
