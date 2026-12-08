/* LAUNCH-1a: configuration. Pure (no file access): load/validate/normalise a config object.
   The five kinds of storage are kept apart on purpose, because they live in different places and fail in different ways:
     1. launcher   configuration, logs, pointers, state     (small; must always be readable)
     2. builds     application build storage                (may be on another volume, e.g. an SD card)
     3. backups    exported library backups                 (may be on another volume; the engine only reserves and checks it in 1a)
     4. temp       temporary processing files               (never inside builds or backups)
     5. browser    ACTIVE BROWSER DATABASE STORAGE          (Brave's profile: a REFERENCE ONLY. Never moved, read, written or listed by the launcher.)
   Nothing here is ever "fixed up": an invalid configuration is refused with the reason, never repaired or substituted. */
'use strict';
const nodePath = require('path');

const DEFAULT_DISK = { marginBytes: 50 * 1024 * 1024, marginPercent: 10, lowSpaceNoticeBytes: 2 * 1024 * 1024 * 1024, clusterBytes: 4096 };
const SANDBOX_DEFAULT = { port: 8082, bind: [{ address: '127.0.0.1', required: true }, { address: '::1', required: false }], hostNames: ['localhost'], userDataDir: null };

function isLoopback(a) { return /^127\.\d+\.\d+\.\d+$/.test(a) || a === '::1'; }
function isIPv4(a) { const p = String(a).split('.'); return p.length === 4 && p.every(x => /^\d{1,3}$/.test(x) && Number(x) <= 255); }
function isIPv6(a) { return /^[0-9a-f:]+$/i.test(a) && a.indexOf(':') >= 0; }

/* parent contains child (or equals it)? uses the platform's own rules, so Windows drive letters and case are handled */
function isInside(api, parent, child) {
  const rel = api.relative(api.resolve(parent), api.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !api.isAbsolute(rel));
}

function defaultConfig(home, o) {
  o = o || {};
  const api = o.pathApi || nodePath, j = (...p) => api.join(home, ...p);
  return {
    version: 1,
    roots: {
      launcher: api.resolve(home),
      builds: { path: o.builds || j('builds'), volumeId: null },
      backups: { path: o.backups || j('backups'), volumeId: null },
      temp: { path: o.temp || j('tmp'), volumeId: null }
    },
    browser: { workingUserData: o.workingUserData || null },
    environments: { sandbox: JSON.parse(JSON.stringify(SANDBOX_DEFAULT)), working: { port: 8081, address: null, verified: false } },
    disk: Object.assign({}, DEFAULT_DISK),
    keep: 5
  };
}

function onlyKeys(obj, allowed, where, errors) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { errors.push(where + ' must be an object'); return false; }
  Object.keys(obj).forEach(k => { if (allowed.indexOf(k) < 0) errors.push(where + ': unknown key "' + k + '" (unknown keys are refused, never ignored)'); });
  return true;
}

/* -> { ok, errors[], config } ; `config` is the input (never silently coerced), so a refused one is simply not used. */
function validate(cfg, opts) {
  opts = opts || {};
  const api = opts.pathApi || nodePath, errors = [], err = m => errors.push(m);
  if (!onlyKeys(cfg, ['version', 'roots', 'browser', 'environments', 'disk', 'keep'], 'config', errors)) return { ok: false, errors, config: cfg };
  if (cfg.version !== 1) err('version must be 1');

  // ---- roots
  const roots = cfg.roots, rootPaths = {};
  if (onlyKeys(roots, ['launcher', 'builds', 'backups', 'temp'], 'roots', errors)) {
    if (typeof roots.launcher !== 'string' || !api.isAbsolute(roots.launcher)) err('roots.launcher must be an absolute path'); else rootPaths.launcher = roots.launcher;
    if (opts.home && typeof roots.launcher === 'string' && api.resolve(roots.launcher) !== api.resolve(opts.home)) err('roots.launcher is not the folder this configuration was loaded from');
    ['builds', 'backups', 'temp'].forEach(k => {
      const r = roots[k];
      if (!onlyKeys(r, ['path', 'volumeId'], 'roots.' + k, errors)) return;
      if (typeof r.path !== 'string' || !api.isAbsolute(r.path)) { err('roots.' + k + '.path must be an absolute path (a relative path would depend on where the launcher was started from)'); return; }
      if (r.volumeId !== null && !(typeof r.volumeId === 'string' && /^[0-9a-f]{32}$/.test(r.volumeId))) err('roots.' + k + '.volumeId must be null (not yet set up) or the 32-hex id written when the location was set up');
      rootPaths[k] = r.path;
    });
    // the three data roots are separate places: none equal to or inside another (a backup inside builds, or temp inside backups, would mix their lifetimes)
    const ks = ['builds', 'backups', 'temp'].filter(k => rootPaths[k]);
    for (let i = 0; i < ks.length; i++) for (let j = 0; j < ks.length; j++) if (i !== j && isInside(api, rootPaths[ks[i]], rootPaths[ks[j]])) err('roots.' + ks[j] + ' must not be the same as, or inside, roots.' + ks[i]);
    // none of them inside the launcher root's own config/state folders
    if (rootPaths.launcher) ks.forEach(k => { ['pointers', 'state', 'logs'].forEach(sub => { if (isInside(api, api.join(rootPaths.launcher, sub), rootPaths[k])) err('roots.' + k + ' must not be inside the launcher\'s own ' + sub + ' folder'); }); });
  }

  // ---- active browser storage: reference only
  let browserDir = null;
  if (onlyKeys(cfg.browser, ['workingUserData'], 'browser', errors)) {
    const w = cfg.browser.workingUserData;
    if (w !== null && (typeof w !== 'string' || !api.isAbsolute(w))) err('browser.workingUserData must be null or an absolute path (it is a reference only: the launcher never reads, writes, moves or lists it)');
    else browserDir = w;
  }
  if (browserDir) ['launcher', 'builds', 'backups', 'temp'].forEach(k => {
    if (!rootPaths[k]) return;
    if (isInside(api, browserDir, rootPaths[k])) err('roots.' + k + ' must not be inside the browser\'s active storage folder (the launcher never places anything there)');
    if (isInside(api, rootPaths[k], browserDir)) err('roots.' + k + ' must not contain the browser\'s active storage folder');
  });

  // ---- environments
  const envs = cfg.environments;
  let sbPort = null, wkPort = null;
  if (onlyKeys(envs, ['sandbox', 'working'], 'environments', errors)) {
    const sb = envs.sandbox;
    if (onlyKeys(sb, ['port', 'bind', 'hostNames', 'userDataDir'], 'environments.sandbox', errors)) {
      if (!Number.isInteger(sb.port) || sb.port < 1024 || sb.port > 65535) err('environments.sandbox.port must be an integer from 1024 to 65535'); else sbPort = sb.port;
      if (!Array.isArray(sb.bind) || !sb.bind.length) err('environments.sandbox.bind must list at least one address');
      else {
        const seen = {};
        sb.bind.forEach((b, i) => {
          if (!onlyKeys(b, ['address', 'required'], 'environments.sandbox.bind[' + i + ']', errors)) return;
          if (typeof b.address !== 'string' || !(isIPv4(b.address) || isIPv6(b.address))) err('environments.sandbox.bind[' + i + '].address must be a literal IP address (never a host name, never 0.0.0.0 or ::)');
          else {
            if (b.address === '0.0.0.0' || b.address === '::') err('environments.sandbox.bind[' + i + ']: the sandbox must not listen on every interface');
            else if (!isLoopback(b.address)) err('environments.sandbox.bind[' + i + ']: the sandbox listens on loopback only (127.x.x.x or ::1); a LAN address belongs to a different environment');
            if (seen[b.address]) err('environments.sandbox.bind lists ' + b.address + ' twice'); seen[b.address] = 1;
          }
          if (typeof b.required !== 'boolean') err('environments.sandbox.bind[' + i + '].required must be true or false');
        });
        if (!sb.bind.some(b => b && b.required === true)) err('environments.sandbox.bind needs at least one required address');
      }
      if (!Array.isArray(sb.hostNames) || sb.hostNames.some(h => h !== 'localhost')) err('environments.sandbox.hostNames may contain only "localhost"');
      if (sb.userDataDir !== null && (typeof sb.userDataDir !== 'string' || !api.isAbsolute(sb.userDataDir))) err('environments.sandbox.userDataDir must be null or an absolute path');
      else if (sb.userDataDir && browserDir && (isInside(api, browserDir, sb.userDataDir) || isInside(api, sb.userDataDir, browserDir))) err('environments.sandbox.userDataDir must not equal, lie inside, or contain the working browser storage folder');
      else if (sb.userDataDir) ['builds', 'backups', 'temp'].forEach(k => { if (rootPaths[k] && (isInside(api, rootPaths[k], sb.userDataDir) || isInside(api, sb.userDataDir, rootPaths[k]))) err('environments.sandbox.userDataDir must not overlap roots.' + k); });
    }
    const wk = envs.working;
    if (onlyKeys(wk, ['port', 'address', 'verified'], 'environments.working', errors)) {
      if (!Number.isInteger(wk.port) || wk.port < 1024 || wk.port > 65535) err('environments.working.port must be an integer from 1024 to 65535'); else wkPort = wk.port;
      if (wk.address !== null && !(typeof wk.address === 'string' && isIPv4(wk.address))) err('environments.working.address must be null or an IPv4 address');
      if (wk.verified !== false) err('environments.working.verified must be false: the launcher engine cannot mark the working environment verified (that confirmation belongs to a later, separately approved stage), and the working environment cannot be started by this engine');
      if (wk.address && envs.sandbox && Array.isArray(envs.sandbox.bind) && envs.sandbox.bind.some(b => b && b.address === wk.address) && sbPort === wkPort) err('the sandbox and working environments would share an address and port');
    }
    if (sbPort !== null && wkPort !== null && sbPort === wkPort) err('the sandbox and working ports must differ (both are ' + sbPort + ')');
  }

  // ---- disk and retention
  if (onlyKeys(cfg.disk, ['marginBytes', 'marginPercent', 'lowSpaceNoticeBytes', 'clusterBytes'], 'disk', errors)) {
    ['marginBytes', 'lowSpaceNoticeBytes', 'clusterBytes'].forEach(k => { if (!Number.isInteger(cfg.disk[k]) || cfg.disk[k] < 0) err('disk.' + k + ' must be a non-negative integer'); });
    if (!Number.isInteger(cfg.disk.clusterBytes) || cfg.disk.clusterBytes < 1) err('disk.clusterBytes must be at least 1');
    if (typeof cfg.disk.marginPercent !== 'number' || !(cfg.disk.marginPercent >= 0 && cfg.disk.marginPercent <= 100)) err('disk.marginPercent must be a number from 0 to 100');
  }
  if (!Number.isInteger(cfg.keep) || cfg.keep < 1 || cfg.keep > 50) err('keep must be an integer from 1 to 50 (it only labels builds as older; nothing is ever deleted)');
  return { ok: errors.length === 0, errors, config: cfg };
}

/* The Host header values the sandbox answers to (and only these). */
function sandboxHosts(cfg) {
  const sb = cfg.environments.sandbox, out = [];
  sb.bind.forEach(b => out.push((b.address.indexOf(':') >= 0 ? '[' + b.address + ']' : b.address) + ':' + sb.port));
  if (sb.bind.some(b => b.address === '127.0.0.1' || b.address === '::1')) (sb.hostNames || []).forEach(h => out.push(h + ':' + sb.port));
  return out;
}

module.exports = { DEFAULT_DISK, defaultConfig, validate, isInside, isLoopback, sandboxHosts };
