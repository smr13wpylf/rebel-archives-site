/* Tests for the pure parts of js/generations.js (D-025 P1): classifying what was found, the operation-lock decision and the
   room check. No browser, no storage. Run:  node tests/generations.test.js
   The same module's IndexedDB side is tested against the real storage in tests/browser/generations.browser.js. */
const G = require('../js/generations.js');

let pass = 0, fail = 0;
function check(label, ok, detail) { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n          ${detail || ''}`)); ok ? pass++ : fail++; }
const codes = r => r.findings.map(f => f.code).sort().join(',');
const NOW = 1_800_000_000_000, MIN = 60000;
const A = 'rebelArchives2';
const g = (name, o) => Object.assign({ name, hasLibrary: true, control: { schema: 1, gen: 3, updatedAt: NOW }, books: 650, chapters: 9016 }, o || {});
const snap = o => Object.assign({ now: NOW, listing: 'ok', anchor: { name: A, exists: true, control: { schema: 1, gen: 7, updatedAt: NOW }, hasLibrary: true, op: null }, databases: [], locks: { supported: true, held: {} } }, o || {});
const op = o => Object.assign({ id: 'op1', kind: 'restore', phase: 'staging', db: A + '-gx1', tab: 'tabX', started: NOW - 5 * MIN, heartbeat: NOW - 5 * MIN }, o || {});
const ptr = o => ({ schema: 2, gen: 8, updatedAt: NOW, active: A + '-g2', previous: A, ...(o || {}) });

console.log('\n-- the states D-025 §3 lists, each recognised, none of them an instruction to delete --');
{
  let r = G.classify(snap());
  check('a normal library: nothing found', r.state === 'normal' && r.findings.length === 0 && r.generations.length === 0, JSON.stringify(r.findings));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 1, gen: 7 }, op: op(), hasLibrary: true }, databases: [g(A + '-gx1', { control: null, hasLibrary: false, books: 321, chapters: 4614 })] }), { now: NOW });
  check('killed while staging: an incomplete generation the operation names', codes(r) === 'operation-abandoned,staging-incomplete' || codes(r) === 'operation-live,staging-incomplete', codes(r));
  check('…says the library is as it was and that nothing was changed', r.findings.every(f => f.nothingChanged === true) && /as it was/.test(r.findings.find(f => f.code === 'staging-incomplete').message));
  check('…and reports how far it got (321 books)', r.generations[0].books === 321 && r.generations[0].role === 'staging-incomplete');

  r = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 1, gen: 7 }, op: null, hasLibrary: true }, databases: [g(A + '-gx1')] }));
  check('a complete copy that was never activated, with no operation recorded', codes(r) === 'unreferenced-complete' && r.state === 'attention', codes(r));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 1, gen: 7 }, op: op({ phase: 'verified' }), hasLibrary: true }, databases: [g(A + '-gx1')] }), { now: NOW });
  check('a complete copy the operation names: staged, waiting for approval', /staged-complete/.test(codes(r)), codes(r));

  r = G.classify(snap({ databases: [g(A + '-gx9', { control: null, hasLibrary: false })] }));
  check('an incomplete database nothing refers to', codes(r) === 'unreferenced-incomplete', codes(r));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: ptr(), hasLibrary: true, op: null }, databases: [g(A + '-g2')] }));
  check('after a switch, with the pointer and the new generation present: normal (the anchor is the previous library)', r.state === 'normal' && r.generations[0].role === 'active' && r.anchor.active === A + '-g2', JSON.stringify([r.state, codes(r)]));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: ptr(), hasLibrary: true, op: null }, databases: [] }));
  check('the pointer names a database that is not there: blocking, and it says nothing was deleted', r.state === 'blocking' && codes(r) === 'active-missing' && /missing/.test(r.findings[0].message), codes(r));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: ptr(), hasLibrary: true, op: null }, databases: [g(A + '-g2', { control: null, hasLibrary: false })] }));
  check('the pointer names an incomplete database: blocking', r.state === 'blocking' && codes(r) === 'active-incomplete', codes(r));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: ptr({ active: A + '-g2', previous: A + '-g1' }), hasLibrary: true, op: null }, databases: [g(A + '-g2', { control: { schema: 2, gen: 9, retiredTo: A + '-g3' } }), g(A + '-g1')] }));
  check('activation interrupted between its two steps (the active generation carries a retire marker)', /activation-interrupted/.test(codes(r)) && r.state === 'blocking', codes(r));
  check('…the message says it can be read but not changed, and that nothing is lost', /read but not changed/.test(r.findings.find(f => f.code === 'activation-interrupted').message));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 3, gen: 1 }, hasLibrary: true, op: null } }));
  check('a newer storage format: blocking, asks for a reload', r.state === 'blocking' && codes(r) === 'newer-schema' && /Reload/.test(r.findings[0].message), codes(r));

  r = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 2, gen: 1 }, hasLibrary: true, op: null } }));
  check('schema 2 without a pointer: blocking', codes(r) === 'pointer-missing' && r.state === 'blocking', codes(r));

  r = G.classify(snap({ listing: 'unavailable', databases: [] }));
  check('a browser that cannot list databases says so, as information only', r.state === 'normal' && codes(r) === 'listing-unavailable', codes(r));

  r = G.classify(snap({ databases: [{ name: A + '-gz', error: 'UnknownError' }] }));
  check('a database that could not be read is reported, not guessed about', codes(r) === 'generation-unreadable' && r.generations[0].role === 'unreadable', codes(r));
}

console.log('\n-- abandoned or live? --');
{
  const live = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 1, gen: 1 }, op: op(), hasLibrary: true }, locks: { supported: true, held: { op1: true } } }));
  check('Web Locks says the holder page is alive: live, however old the heartbeat', live.operation.state === 'live' && /operation-live/.test(codes(live)), JSON.stringify(live.operation));
  const dead = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 1, gen: 1 }, op: op({ heartbeat: NOW - 5000 }), hasLibrary: true }, locks: { supported: true, held: {} } }));
  check('Web Locks says it is gone: abandoned at once, even with a fresh heartbeat', dead.operation.state === 'abandoned' && /page that started it is gone/.test(dead.operation.why), JSON.stringify(dead.operation));
  const fresh = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 1, gen: 1 }, op: op({ heartbeat: NOW - 2 * MIN }), hasLibrary: true }, locks: { supported: false, held: {} } }));
  check('no Web Locks, heartbeat 2 minutes old: live', fresh.operation.state === 'live', JSON.stringify(fresh.operation));
  const old = G.classify(snap({ anchor: { name: A, exists: true, control: { schema: 1, gen: 1 }, op: op({ heartbeat: NOW - 11 * MIN }), hasLibrary: true }, locks: { supported: false, held: {} } }));
  check('no Web Locks, heartbeat 11 minutes old: abandoned', old.operation.state === 'abandoned' && /minutes/.test(old.operation.why), JSON.stringify(old.operation));
  check('an abandoned operation is attention, never blocking: the library stays usable', old.state === 'attention', old.state);
}

console.log('\n-- the operation lock: who may start --');
{
  const base = { now: NOW, staleMs: G.STALE_MS };
  check('nothing recorded: granted', G.decideAcquire(null, base).ok === true);
  let d = G.decideAcquire(op({ heartbeat: NOW - MIN }), base);
  check('another live operation: refused as locked', !d.ok && d.code === 'OperationLockedError' && d.holder.id === 'op1', JSON.stringify(d));
  d = G.decideAcquire(op({ heartbeat: NOW - 30 * MIN }), base);
  check('a stale record: refused as abandoned, SHOWN, not taken over silently', !d.ok && d.code === 'OperationAbandonedError' && /did not finish/.test(d.message), JSON.stringify(d));
  d = G.decideAcquire(op({ heartbeat: NOW - 30 * MIN }), Object.assign({ takeOver: 'op1' }, base));
  check('taking it over needs its id, and then works', d.ok && d.tookOver.id === 'op1', JSON.stringify(d));
  d = G.decideAcquire(op({ heartbeat: NOW - 30 * MIN }), Object.assign({ takeOver: 'some-other-id' }, base));
  check('naming a different id does not work', !d.ok, JSON.stringify(d));
  d = G.decideAcquire(op({ heartbeat: NOW - MIN }), Object.assign({ takeOver: 'op1' }, base));
  check('a LIVE operation cannot be taken over, even by name', !d.ok && d.code === 'OperationLockedError', JSON.stringify(d));
  d = G.decideAcquire(op({ heartbeat: NOW - MIN }), Object.assign({ probed: { id: 'op1', alive: false } }, base));
  check('a probe that found the holder gone makes a fresh heartbeat abandoned', !d.ok && d.code === 'OperationAbandonedError', JSON.stringify(d));
  d = G.decideAcquire(op({ id: 'opNEW', heartbeat: NOW - 30 * MIN }), Object.assign({ probed: { id: 'op1', alive: false } }, base));
  check('a probe of a DIFFERENT record says nothing about the one now there (stale by age only)', !d.ok && d.state.state === 'abandoned' && d.state.why.indexOf('minutes') >= 0, JSON.stringify(d));
  d = G.decideAcquire(op({ id: 'opNEW', heartbeat: NOW - MIN }), Object.assign({ probed: { id: 'op1', alive: false } }, base));
  check('…and a fresh one that replaced the probed record is treated as live', !d.ok && d.code === 'OperationLockedError', JSON.stringify(d));
}

console.log('\n-- storage room: refuse, ask, or go ahead; always labelled advisory --');
{
  const GB = 1e9;
  const est = (usage, quota) => ({ known: true, usage, quota, available: quota - usage, persisted: false });
  let d = G.decidePreflight(est(1.0 * GB, 10 * GB), 1.0 * GB);
  check('plenty of room: proceed, with the figures', d.ok && d.decision === 'proceed' && d.required === 1.1 * GB, JSON.stringify(d));
  d = G.decidePreflight(est(9.0 * GB, 10 * GB), 1.0 * GB);
  check('room for the copy but not the 10% margin: refused', !d.ok && d.decision === 'refuse', JSON.stringify(d));
  d = G.decidePreflight(est(8.9 * GB, 10 * GB), 1.0 * GB);
  check('exactly enough (copy + 10%): proceed', d.ok, JSON.stringify(d));
  d = G.decidePreflight(est(0.5 * GB, 0.8 * GB), 2.0 * GB);
  check('not enough room: refused, and the message says nothing was started or changed', !d.ok && d.decision === 'refuse' && /Nothing was started and nothing was changed/.test(d.message), d.message);
  check('every answer says the estimate is advisory', [G.decidePreflight(est(0, 10 * GB), 1), d, G.decidePreflight({ known: false }, 1)].every(x => x.advisory === true && /advisory/.test(x.message)));
  d = G.decidePreflight({ known: false }, 1 * GB);
  check('a browser that cannot estimate: ask, never a silent yes or no', !d.ok && d.decision === 'ask' && d.unknown === true, JSON.stringify(d));
  d = G.decidePreflight({ known: false }, 1 * GB, { allowUnknown: true });
  check('…unless the person said to go ahead', d.ok && d.decision === 'proceed' && d.unknown === true);
  d = G.decidePreflight(est(0, 10 * GB), 1 * GB, { margin: 0.5 });
  check('the margin is a parameter', d.required === 1.5 * GB);
  d = G.decidePreflight(null, 5);
  check('no estimate object at all behaves like "cannot say"', d.decision === 'ask');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
