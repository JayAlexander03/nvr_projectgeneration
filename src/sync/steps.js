// The syncs built so far, in the order they must run.
'use strict';

const { syncStates } = require('./states');
const { syncOpenClaims } = require('./open-claims');

// `once` marks data that does not change from week to week: it is loaded when
// missing and never counts as overdue.
const STEPS = {
  states: { source: 'blm_states', once: true, run: syncStates },
  claims: { source: 'blm_claims_open', run: syncOpenClaims },
};

// The steps a plain sync runs. Data loaded once is skipped, unless it is
// missing or the last attempt to load it failed.
async function stepsToRun(db) {
  const { rows } = await db.query(
    'SELECT DISTINCT ON (source_code) source_code, status FROM meta.sync_run ORDER BY source_code, id DESC'
  );
  const latest = new Map(rows.map((r) => [r.source_code, r.status]));
  return Object.keys(STEPS).filter(
    (name) => !STEPS[name].once || !['ok', 'warning'].includes(latest.get(STEPS[name].source))
  );
}

module.exports = { STEPS, stepsToRun };
