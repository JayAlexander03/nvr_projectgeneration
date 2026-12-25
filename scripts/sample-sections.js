// The other Phase 3 acceptance check: availability against sections checked by hand.
//   npm run check:sections            compares the stored availability with a second way of working it out
//   npm run check:sections -- --write also writes docs/sample-sections.csv, 20 sections for the geologist to check
//
// The second way: 400 points spread over each section, each looked up in the
// stored layers one by one. It shares no geometry work with src/sync/scores.js.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('../src/db');

const FILE = path.join(__dirname, '..', 'docs', 'sample-sections.csv');
const SIDE = 20;
const AGREE = 5; // points of 100; 400 points cannot tell shares closer than a few

// Four sections of each case, from different states. The order is fixed by the
// section's own number, so the same data gives the same sample.
const CASES = {
  'open': 'l.avail_metal >= 95',
  'mostly private': 'l.private_share >= 50 AND l.open_share > 5',
  'withdrawn or designated in part': 'greatest(l.withdrawn_share, l.designation_share) BETWEEN 10 AND 90 AND l.open_share >= 50',
  'claimed in part': 'l.claimed_share BETWEEN 10 AND 90 AND l.open_share >= 90',
  'claim placed without a shape': `EXISTS (SELECT 1 FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) WHERE c.is_open AND p.section_id = l.cell_id)`,
};

const PICK = (test) => `
  SELECT * FROM (
    SELECT DISTINCT ON (s.state) s.section_id, s.state FROM (
      SELECT * FROM land.section TABLESAMPLE SYSTEM (4) REPEATABLE (7) UNION
      SELECT s.* FROM land.section s WHERE s.section_id IN (SELECT section_id FROM claims.claim_placement)) s
      JOIN app.cell_land l ON l.grid_level = 'section' AND l.cell_id = s.section_id
     WHERE ${test} AND NOT (s.section_id = ANY ($1)) ORDER BY s.state, md5(s.section_id)) x
   ORDER BY (SELECT count(*) FROM unnest($2::text[]) AS u (state) WHERE u.state = x.state), md5(x.section_id) LIMIT 4`;

const BY_POINTS = `
  WITH s AS (SELECT * FROM land.section WHERE section_id = $1), point AS MATERIALIZED (
    SELECT ST_SetSRID(ST_MakePoint(ST_XMin(geom) + (i + 0.5) / ${SIDE} * (ST_XMax(geom) - ST_XMin(geom)),
                                   ST_YMin(geom) + (j + 0.5) / ${SIDE} * (ST_YMax(geom) - ST_YMin(geom))), 4326) AS p, geom
      FROM s, generate_series(0, ${SIDE - 1}) i, generate_series(0, ${SIDE - 1}) j
  )
  SELECT 100.0 * count(*) FILTER (WHERE free) / count(*) AS metal, 100.0 * count(*) FILTER (WHERE free AND NOT nonmetal) / count(*) AS nonmetal
    FROM (SELECT EXISTS (SELECT 1 FROM land.surface f WHERE f.land_class = 'open' AND ST_Intersects(f.geom, p))
             AND NOT EXISTS (SELECT 1 FROM land.designation d WHERE d.closes_land AND ST_Intersects(d.geom, p))
             AND NOT EXISTS (SELECT 1 FROM land.withdrawal w WHERE w.is_current AND w.effect IS DISTINCT FROM 'open'
                                AND w.effect IS DISTINCT FROM 'closes_nonmetallic' AND ST_Intersects(w.geom, p))
             AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.is_open AND ST_Intersects(c.geom, p))
             AND NOT EXISTS (SELECT 1 FROM claims.claim_placement q JOIN claims.claim c USING (serial_number) WHERE c.is_open AND q.section_id = $1) AS free,
             EXISTS (SELECT 1 FROM land.withdrawal w WHERE w.is_current AND w.effect = 'closes_nonmetallic' AND ST_Intersects(w.geom, p)) AS nonmetal
            FROM point WHERE ST_Intersects(geom, p)) x`;

async function main() {
  const db = await connect();
  const lines = [];
  let agreed = 0;
  try {
    const taken = [];
    const states = [];
    for (const [name, test] of Object.entries(CASES)) {
      for (const pick of (await db.query(PICK(test), [taken, states])).rows) {
        taken.push(pick.section_id);
        states.push(pick.state);
        const r = (
          await db.query(
            `SELECT s.label AS section, t.label AS township, round(ST_X(ST_PointOnSurface(s.geom))::numeric, 5) AS lon, round(ST_Y(ST_PointOnSurface(s.geom))::numeric, 5) AS lat, l.*
               FROM land.section s JOIN app.cell_land l ON l.grid_level = 'section' AND l.cell_id = s.section_id LEFT JOIN land.township t USING (plss_id)
              WHERE s.section_id = $1`,
            [pick.section_id]
          )
        ).rows[0];
        const second = (await db.query(BY_POINTS, [pick.section_id])).rows[0];
        const off = Math.max(Math.abs(r.avail_metal - second.metal), Math.abs(r.avail_nonmetal - second.nonmetal));
        if (off <= AGREE) agreed += 1;
        console.log((off <= AGREE ? 'agrees ' : 'DIFFERS') + ' ' + pick.section_id.padEnd(26) + name.padEnd(33) + 'stored ' + r.avail_metal.toFixed(1).padStart(5) + ' / ' +
          r.avail_nonmetal.toFixed(1).padStart(5) + '   by points ' + Number(second.metal).toFixed(1).padStart(5) + ' / ' + Number(second.nonmetal).toFixed(1).padStart(5));
        lines.push([pick.state, r.township, r.section, r.lat, r.lon, name, ...['avail_metal', 'avail_nonmetal', 'open_share', 'private_share', 'designation_share', 'withdrawn_share', 'claimed_share']
          .map((k) => Math.round(r[k])), `http://localhost:3210/explorer.html#13/${r.lat}/${r.lon}`, '', ''].join(','));
      }
    }
  } finally {
    await db.end();
  }
  console.log(agreed + ' of ' + lines.length + ' sections agree within ' + AGREE + ' points.');
  if (process.argv.includes('--write')) {
    fs.writeFileSync(FILE, 'state,township,section,lat,lon,case,available_metals_pct,available_nonmetals_pct,open_land_pct,private_pct,designation_pct,withdrawn_pct,claimed_pct,map,HAND_CHECK_available_pct,HAND_CHECK_note\n' + lines.join('\n') + '\n');
    console.log('Written: docs/sample-sections.csv');
  }
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
