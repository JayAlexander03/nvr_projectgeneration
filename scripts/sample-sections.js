// The other Phase 3 acceptance check: the open ground of sections against sections checked by hand.
//   npm run check:sections            compares the stored open ground with a second way of working it out
//   npm run check:sections -- --write also writes docs/sample-sections.csv, 20 sections for the geologist to check
//
// The second way: 400 points spread over each section, each looked up in the
// stored layers one by one. It cuts no shapes, as src/sync/targets.js does; only the rule is the same: a true outline
// closes its ground, and the claims of a quarter section that BLM only names leave the acres they do not use.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('../src/db');
const { readShares } = require('../src/scores');
const { isExact, FULL_FROM } = require('../src/sync/targets');

const FILE = path.join(__dirname, '..', 'docs', 'sample-sections.csv');
const SIDE = 20; // even, so that no point lies on the line between two quarters
const AGREE = 5; // points of 100; 400 points cannot tell shares closer than a few
const EACH = 4;

// Four sections of each case, from different states. The order is fixed by the
// section's own number, so the same data gives the same sample.
const between = (n, low, high) => n >= low && n <= high;
const CASES = {
  'open': (s) => s.free >= 95,
  'mostly private': (s) => s.private >= 50 && s.open > 5,
  'withdrawn or designated in part': (s) => between(Math.max(s.withdrawn, s.designation), 10, 90) && s.open >= 50,
  'claimed in part': (s) => s.claimed > 0 && s.placed === 0 && between(s.free + s.partly, 10, 90) && s.open >= 90,
  'claim placed without a shape': (s) => s.placed > 0 && s.open >= 50,
};

// Some of every state, and some with claims without a shape, which are few.
const SAMPLE = `
  WITH picked AS (
    (SELECT section_id FROM (SELECT section_id, row_number() OVER (PARTITION BY state ORDER BY md5(section_id)) AS n FROM land.section) x WHERE n <= 200)
    UNION (SELECT section_id FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) WHERE c.is_open GROUP BY 1 ORDER BY md5(section_id) LIMIT 300))
  SELECT s.section_id AS id, s.state, s.label AS section, t.label AS township, a.acres,
         round(ST_X(ST_PointOnSurface(s.geom))::numeric, 5) AS lon, round(ST_Y(ST_PointOnSurface(s.geom))::numeric, 5) AS lat,
         least(100, 100 * coalesce(o.free, 0) / a.acres) AS free, least(100, 100 * coalesce(o.partly, 0) / a.acres) AS partly,
         least(100, 100 * coalesce(o.metal, 0) / a.acres) AS metal, least(100, 100 * coalesce(o.nonmetal, 0) / a.acres) AS nonmetal,
         (SELECT count(*)::int FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) WHERE c.is_open AND p.section_id = s.section_id) AS placed
    FROM picked JOIN land.section s USING (section_id) CROSS JOIN LATERAL (SELECT ST_Area(s.geom::geography) / 4046.8564224 AS acres) a
    LEFT JOIN (SELECT section_id, sum(acres) FILTER (WHERE part = 'free') AS free, sum(acres) FILTER (WHERE part = 'partly') AS partly, sum(acres) AS metal, sum(acres_nm) AS nonmetal
                 FROM app.section_open GROUP BY 1) o USING (section_id) LEFT JOIN land.township t USING (plss_id)
   WHERE a.acres > 0 AND s.section_id NOT IN (SELECT cut_from FROM app.section_square) ORDER BY md5(s.section_id)`;

const POINTS = `
  WITH s AS MATERIALIZED (SELECT * FROM land.section WHERE section_id = $1), claim AS MATERIALIZED (
    SELECT c.geom, ${isExact('c')} AS exact, claims.acres_taken(c.claim_type, c.acres) AS takes, ST_Area(c.geom::geography) / 4046.8564224 AS acres FROM s JOIN claims.claim c ON c.is_open AND ST_Intersects(c.geom, s.geom)
  ), point AS MATERIALIZED (
    SELECT i * 2 / ${SIDE} AS east, j * 2 / ${SIDE} AS north, geom, ST_SetSRID(ST_MakePoint(ST_XMin(geom) + (i + 0.5) / ${SIDE} * (ST_XMax(geom) - ST_XMin(geom)),
                                                                            ST_YMin(geom) + (j + 0.5) / ${SIDE} * (ST_YMax(geom) - ST_YMin(geom))), 4326) AS p
      FROM s, generate_series(0, ${SIDE - 1}) i, generate_series(0, ${SIDE - 1}) j
  )
  SELECT east || ' ' || north AS quarter,
         EXISTS (SELECT 1 FROM land.surface f WHERE f.land_class = 'open' AND ST_Intersects(f.geom, p))
           AND NOT EXISTS (SELECT 1 FROM land.designation d WHERE d.closes_land AND ST_Intersects(d.geom, p))
           AND NOT EXISTS (SELECT 1 FROM land.withdrawal w WHERE w.is_current AND w.effect IS DISTINCT FROM 'open'
                              AND w.effect IS DISTINCT FROM 'closes_nonmetallic' AND ST_Intersects(w.geom, p)) AS open,
         EXISTS (SELECT 1 FROM land.withdrawal w WHERE w.is_current AND w.effect = 'closes_nonmetallic' AND ST_Intersects(w.geom, p)) AS nonmetal,
         EXISTS (SELECT 1 FROM claim WHERE exact AND ST_Intersects(claim.geom, p)) AS outlined,
         (SELECT sum(takes / acres) FROM claim WHERE NOT exact AND ST_Intersects(claim.geom, p)) AS load
    FROM point WHERE ST_Intersects(geom, p)`;
// Acres used by claims without a shape: somewhere in the section.
const ANYWHERE = `
  SELECT coalesce(sum(claims.acres_taken(c.claim_type, c.acres) / (SELECT count(*) FROM claims.claim_placement o WHERE o.serial_number = p.serial_number)), 0)::float8 AS acres
    FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) WHERE c.is_open AND c.geom IS NULL AND p.section_id = $1`;

// What is open by the points, in percent of the section: of each quarter, the share its claims leave of the ground they are only named for.
async function byPoints(db, { id, acres }) {
  const points = (await db.query(POINTS, [id])).rows;
  const everywhere = (await db.query(ANYWHERE, [id])).rows[0].acres / acres; // for each acre of the section
  const each = acres / points.length;
  const spare = {};
  for (const quarter of new Set(points.map((p) => p.quarter))) {
    const named = points.filter((p) => p.quarter === quarter && (p.load !== null || everywhere > 0));
    const used = named.reduce((sum, p) => sum + (Number(p.load ?? 0) + everywhere) * each, 0);
    const left = Math.max(0, 1 - used / (named.filter((p) => !p.outlined).length * each || 1));
    spare[quarter] = left < FULL_FROM ? 0 : left;
  }
  const worth = (p) => (!p.open || p.outlined ? 0 : p.load === null && everywhere === 0 ? 1 : spare[p.quarter]);
  const share = (some) => (100 * some.reduce((sum, p) => sum + worth(p), 0)) / points.length;
  return { metal: share(points), nonmetal: share(points.filter((p) => !p.nonmetal)) };
}

async function main() {
  const db = await connect();
  const lines = [];
  let agreed = 0;
  try {
    const sample = (await db.query(SAMPLE)).rows;
    const shares = new Map((await readShares(db, sample.map((s) => s.id))).map((s) => [s.id, s]));
    for (const s of sample) Object.assign(s, shares.get(s.id));
    const taken = new Set();
    const used = {};
    for (const [name, test] of Object.entries(CASES)) {
      for (let n = 0; n < EACH; n += 1) {
        // The state taken least so far; the order of the sample settles the rest.
        const s = sample.filter((x) => !taken.has(x.id) && test(x)).sort((a, b) => (used[a.state] ?? 0) - (used[b.state] ?? 0))[0];
        if (!s) break;
        taken.add(s.id);
        used[s.state] = (used[s.state] ?? 0) + 1;
        const second = await byPoints(db, s);
        const agrees = Math.max(Math.abs(s.metal - second.metal), Math.abs(s.nonmetal - second.nonmetal)) <= AGREE;
        if (agrees) agreed += 1;
        const pair = (r) => r.metal.toFixed(1).padStart(5) + ' / ' + r.nonmetal.toFixed(1).padStart(5);
        console.log((agrees ? 'agrees ' : 'DIFFERS') + ' ' + s.id.padEnd(26) + name.padEnd(33) + 'stored ' + pair(s) + '   by points ' + pair(second));
        lines.push([s.state, s.township, s.section, s.lat, s.lon, name, ...['metal', 'nonmetal', 'open', 'private', 'designation', 'withdrawn', 'claimed'].map((k) => Math.round(s[k])),
          `http://localhost:3210/explorer.html#13/${s.lat}/${s.lon}`, '', ''].join(','));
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
