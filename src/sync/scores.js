// What the steps that work out the ground share: what must have been loaded before, what is stale, what counts as near,
// and the marks that the map and the Rules page go by. How much of a section is open is worked out in one place only,
// src/sync/targets.js.
'use strict';

// Overlays snap to this grid, in degrees (a tenth of a millimetre). Without it
// PostGIS can lose a whole shape, silently, where another only grazes the cell.
// Snapping can leave a line behind, which the next overlay refuses: only areas are kept.
const GRID = '1e-9';
const LAND_INPUTS = ['blm_claims_open', 'claims_on_grid', 'blm_withdrawals', 'usfs_withdrawals', 'blm_wilderness_wsa', 'blm_wsa', 'blm_monuments_nca', 'blm_acec', 'usfs_wilderness', 'usfs_designated', 'sattitla', 'usfs_rivers', 'blm_rivers', 'las_vegas_disposal', 'blm_sma', 'blm_plss'];

// An edit that changes what the map draws calls this, so that the map asks for new tiles. A sync needs no mark.
const markChanged = (db) => db.query('UPDATE app.score_state SET changed_at = clock_timestamp()');

// A sync goes on when a source fails, so say when a result rests on an older copy.
async function staleInputs(db, codes) {
  const { rows } = await db.query(
    `SELECT s.title FROM meta.source s
      WHERE s.code = ANY ($1) AND (SELECT r.status FROM meta.sync_run r WHERE r.source_code = s.code ORDER BY r.id DESC LIMIT 1) = 'failed'
      ORDER BY s.title`,
    [codes]
  );
  return rows.length === 0 ? [] : ['The last sync of ' + rows.map((r) => r.title).join(', ') + ' failed; this uses the copy before it.'];
}

// Ground a source would have closed looks open when that source was never loaded, so every one is needed once.
async function missingInputs(db, codes) {
  const { STEPS } = require('./steps'); // here, since steps.js needs the files that need this one
  const { rows } = await db.query(
    `SELECT code FROM unnest($1::text[]) AS code
      WHERE NOT EXISTS (SELECT 1 FROM meta.sync_run r WHERE r.source_code = code AND r.status IN ('ok', 'warning'))`,
    [codes]
  );
  return Object.entries(STEPS).filter(([, step]) => rows.some((r) => r.code === step.source)).map(([name]) => name);
}

async function requireInputs(db, codes) {
  const names = await missingInputs(db, codes);
  if (names.length > 0) throw new Error('not everything this rests on has been loaded. Run first: npm run sync -- ' + names.join(' '));
}

// The settings of the Rules page name the states to work out again, in `column` of app.land_rule_state; these are done, or all of them.
const scoredAgain = (db, column, states) => db.query(
  `UPDATE app.land_rule_state SET ${column} = ARRAY(SELECT s FROM unnest(${column}) AS s WHERE $1::text[] IS NOT NULL AND s <> ALL ($1))`, [states]);

// Whether point `p` is within $km of the edge of cell `s`, or inside it: degrees
// of longitude are shrunk by the cosine of the latitude, so one degree is
// 111.195 km both ways. The box test before it lets the index find the cells.
const near = (p, s, km) => {
  const cos = `cos(radians(ST_Y(${p})))::float8`;
  return `${s} && ST_Expand(${p}, ${km} / (111.195 * ${cos}) * 1.01, ${km} / 111.195 * 1.01)
          AND ST_DWithin(ST_Scale(${s}, ${cos}, 1.0::float8), ST_Scale(${p}, ${cos}, 1.0::float8), ${km} / 111.195)`;
};

module.exports = { scoredAgain, markChanged, near, staleInputs, missingInputs, requireInputs, GRID, LAND_INPUTS };
