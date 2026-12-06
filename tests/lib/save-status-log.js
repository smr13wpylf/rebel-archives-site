/* The detector behind tests/browser/save-status.browser.js (D-029). Pure; runs in Node.
   The page records ONE ordered log of everything that matters, with a single sequence counter so nothing can be misordered:
     { k:'want' }                       a person asked for something to be saved (a keystroke, or an explicit action the test announces)
     { k:'tx0',  id }                   a read-write transaction on the library database was created
     { k:'txdone', id, ok, puts }       it completed (ok) or aborted; puts = records it really put
     { k:'label', text }                the save-status label was set to `text`
   "Saved" is TRUE only if (1) no read-write transaction is open and (2) every earlier "want" is covered by a transaction that was created
   AFTER it and completed successfully having put something. Anything else is a premature "Saved". That is CLAUDE.md's rule
   ("report a save as successful only when the IndexedDB transaction's oncomplete has fired") extended to what D-029 asks:
   queued, overlapping and collapsed writes, aborted writes, held writes. */
'use strict';

function analyse(log, o) {
  o = o || {};
  var unpainted = 0, open = {}, openCount = 0, tx = {}, wants = 0, covered = 0, lastDone = null, violations = [], saved = 0, firstSaved = null;
  log.forEach(function (e, idx) {
    if (e.k === 'want') wants++;
    else if (e.k === 'tx0') { tx[e.id] = { id: e.id, wants: wants, t0: e.t, n: e.n, puts: 0 }; open[e.id] = true; openCount++; }
    else if (e.k === 'txdone') {
      var x = tx[e.id]; if (!x) return;
      if (open[e.id]) { delete open[e.id]; openCount--; }
      x.done = e.t; x.ok = !!e.ok; x.puts = e.puts || 0; lastDone = e.t;
      if (x.ok && x.puts > 0) covered = Math.max(covered, x.wants);
    } else if (e.k === 'label' && e.text === 'Saved') {
      // A label replaced by a different one within the same synchronous task (here: under 2 ms, with nothing else logged between) is never painted,
      // so nobody can have read it. It happens when a handler starts by flushing (idle: "Saved") and then makes the change (persist: "Saving…").
      var nx = log[idx + 1];
      if (nx && nx.k === 'label' && nx.text !== 'Saved' && nx.t - e.t < (o.sameTaskMs === undefined ? 2 : o.sameTaskMs)) { unpainted++; return; }
      saved++; if (firstSaved === null) firstSaved = e.t;
      if (openCount > 0) violations.push({ at: e.t, n: e.n, why: 'said "Saved" while ' + openCount + ' write transaction(s) were still open' });
      else if (covered < wants) violations.push({ at: e.t, n: e.n, why: 'said "Saved" although ' + (wants - covered) + ' requested save(s) had no completed write after them (not started, aborted, failed or held)' });
      else if (o.minLagAfterDone && lastDone !== null && covered === wants && wants > 0 && e.t - lastDone < o.minLagAfterDone) violations.push({ at: e.t, n: e.n, why: 'said "Saved" only ' + Math.round(e.t - lastDone) + ' ms after the transaction completed, but the app was handed the completion ' + o.minLagAfterDone + '+ ms later (the label must follow the app\'s own write promise)' });
    }
  });
  var labels = [], t0 = null;
  log.forEach(function (e) { if (e.k === 'want' && t0 === null) t0 = e.t; });
  log.forEach(function (e) { if (e.k !== 'label') return; if (labels.length && labels[labels.length - 1].text === e.text) return; labels.push({ text: e.text, ms: t0 === null ? null : Math.round(e.t - t0) }); });
  var txs = Object.keys(tx).map(function (k) { return tx[k]; });
  return { violations: violations, unpainted: unpainted, savedCount: saved, labels: labels, path: labels.map(function (l) { return l.text; }).join(' > '), txs: txs, open: openCount, wants: wants, covered: covered, finalLabel: labels.length ? labels[labels.length - 1].text : null };
}

module.exports = { analyse: analyse };
