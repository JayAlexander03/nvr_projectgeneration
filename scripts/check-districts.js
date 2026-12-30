// The Phase 3 acceptance check: known districts show evidence of their
// commodity. Reads docs/known-districts.csv and prints how many of the three
// kinds of evidence agree at each point, and how rare that is among sections.
//   npm run check:districts
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('../src/db');
const { RANK } = require('../src/ranked');

const PASS = 2;
// The best section within a mile: a point can fall on a seam, or beside the ground it names.
const Q = `
  SELECT max(${RANK('e.facts')}) AS kinds, bit_or(e.facts) AS facts FROM app.ranked_section s JOIN app.section_evidence e ON e.section_id = s.section_id AND e.commodity_code = $1
   WHERE s.geom && ST_Expand(ST_SetSRID(ST_MakePoint($2::float8, $3::float8), 4326), 0.02) AND ST_DWithin(s.geom::geography, ST_SetSRID(ST_MakePoint($2::float8, $3::float8), 4326)::geography, 1609)`;

async function main() {
  const lines = fs.readFileSync(path.join(__dirname, '..', 'docs', 'known-districts.csv'), 'utf8').trim().split(/\r?\n/).slice(1);
  const db = await connect();
  let passed = 0;
  try {
    const sections = Number((await db.query('SELECT count(*) AS n FROM land.section')).rows[0].n);
    const spread = new Map(); // commodity -> sections with at least 1, 2, 3 kinds
    for (const line of lines) {
      const [commodity, district, state, lat, lon] = line.split(',');
      if (!spread.has(commodity)) {
        spread.set(commodity, (await db.query(`SELECT ${[1, 2, 3].map((n) => `count(*) FILTER (WHERE k >= ${n})::int AS n${n}`).join(', ')} FROM (SELECT ${RANK('facts')} AS k FROM app.section_evidence WHERE commodity_code = $1) x`, [commodity])).rows[0]);
      }
      const kinds = (await db.query(Q, [commodity, lon, lat])).rows[0].kinds ?? 0;
      if (kinds >= PASS) passed += 1;
      console.log((kinds >= PASS ? 'pass  ' : 'BELOW ') + commodity.padEnd(4) + (district + ', ' + state).padEnd(30) + kinds + ' of 3 kinds' +
        (kinds > 0 ? ', as in ' + ((100 * spread.get(commodity)['n' + kinds]) / sections).toFixed(1) + '% of sections' : ''));
    }
  } finally {
    await db.end();
  }
  console.log(passed + ' of ' + lines.length + ' districts have ' + PASS + ' kinds of evidence or more.');
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
