// The Phase 3 acceptance check: known districts rank in the top tier for their
// commodity. Reads docs/known-districts.csv and prints the prospectivity of the
// township at each point, with its place among all townships.
//   npm run check:districts
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('../src/db');

const TOP_TIER = 60;
const Q = `
  WITH spot AS (SELECT ST_SetSRID(ST_MakePoint($2::float8, $3::float8), 4326) AS g)
  SELECT t.plss_id, t.label, coalesce(m.points, 0) AS points, coalesce(m.score, 0) AS mrds, coalesce(k.score, 0) AS staking,
         c.w_mrds * coalesce(m.score, 0) + c.w_staking * coalesce(k.score, 0) AS p
    FROM spot JOIN land.township t ON ST_Intersects(t.geom, spot.g) JOIN app.commodity c ON c.code = $1
    LEFT JOIN app.cell_mrds m ON m.grid_level = 'township' AND m.cell_id = t.plss_id AND m.commodity_code = c.code
    LEFT JOIN app.cell_staking k ON k.grid_level = 'township' AND k.cell_id = t.plss_id
   ORDER BY p DESC LIMIT 1`;
const RANK = `
  SELECT 100.0 * count(*) / (SELECT count(*) FROM land.township) AS top
    FROM land.township t JOIN app.commodity c ON c.code = $1
    LEFT JOIN app.cell_mrds m ON m.grid_level = 'township' AND m.cell_id = t.plss_id AND m.commodity_code = c.code
    LEFT JOIN app.cell_staking k ON k.grid_level = 'township' AND k.cell_id = t.plss_id
   WHERE c.w_mrds * coalesce(m.score, 0) + c.w_staking * coalesce(k.score, 0) >= $2`;

async function main() {
  const lines = fs.readFileSync(path.join(__dirname, '..', 'docs', 'known-districts.csv'), 'utf8').trim().split(/\r?\n/).slice(1);
  const db = await connect();
  let passed = 0;
  try {
    for (const line of lines) {
      const [commodity, district, state, lat, lon] = line.split(',');
      const r = (await db.query(Q, [commodity, lon, lat])).rows[0];
      if (!r) { console.log('NO CELL  ' + commodity + '  ' + district + ', ' + state); continue; }
      const top = Number((await db.query(RANK, [commodity, r.p])).rows[0].top);
      if (r.p >= TOP_TIER) passed += 1;
      console.log((r.p >= TOP_TIER ? 'pass  ' : 'BELOW ') + commodity.padEnd(4) + (district + ', ' + state).padEnd(30) + r.p.toFixed(0).padStart(4) +
        '  MRDS ' + r.mrds.toFixed(0) + ' (' + r.points + ' records), staking ' + r.staking.toFixed(0) + ', top ' + top.toFixed(1) + '% of townships');
    }
  } finally {
    await db.end();
  }
  console.log(passed + ' of ' + lines.length + ' districts score ' + TOP_TIER + ' or more.');
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
