// How old the copies are that say which ground is open. Old ones let closed or claimed ground look open, so the map, the
// report and the bar of every page say so; a source that failed once is only on the Data health page.
'use strict';

const { LAND_INPUTS } = require('./sync/scores');

const DAY_MS = 24 * 3600 * 1000;
const LATE_DAYS = 9; // a week, and two days for a PC that was off

const daysOld = (at, now) => Math.floor((now - at) / DAY_MS);

// { claims, closures, ground }: each { at, days, isLate }, or null where nothing was loaded yet. `closures`: the source whose last good
// copy is the oldest, with its title; those read only once do not age. `ground`: when the likely open ground was last worked out.
async function landAge(db, now = Date.now()) {
  const { STEPS } = require('./sync/steps'); // here, since steps.js needs the files that need scores.js
  const once = new Set(Object.values(STEPS).filter((step) => step.once).map((step) => step.source));
  const closing = LAND_INPUTS.filter((code) => !once.has(code) && !['blm_claims_open', 'claims_on_grid'].includes(code));
  const { rows } = await db.query(
    `SELECT s.code, s.title, max(r.finished_at) AS at FROM meta.source s JOIN meta.sync_run r ON r.source_code = s.code
      WHERE s.code = ANY ($1) AND r.status IN ('ok', 'warning') GROUP BY s.code, s.title ORDER BY at`,
    [[...closing, 'blm_claims_open', 'cell_targets']]
  );
  const aged = (row) => (row ? { title: row.title, at: row.at, days: daysOld(row.at, now), isLate: now - row.at > LATE_DAYS * DAY_MS } : null);
  const of = (code) => aged(rows.find((r) => r.code === code));
  return { claims: of('blm_claims_open'), closures: aged(rows.find((r) => closing.includes(r.code))), ground: of('cell_targets') };
}

module.exports = { landAge, LATE_DAYS };
