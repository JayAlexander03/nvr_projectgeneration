// Places open claims that have no shape on the section their description
// names, and counts open claims per township for the zoomed-out map.
//
// Where a claim's section comes from, the stronger first:
//   listed_section    the township, range and section a claim listing gives
//   land_description  the same, from BLM's own land description, for claims
//                     no listing names
//   listed_point      the listing's point, when its text finds no section
//
// BLM and the listings write a township or range as three digits and a
// fraction digit ('0140W' is range 14 West, '0472E' range 47 1/2 East), but
// some as a plain number ('0101W' is range 101 West, '0034N' township 34
// North). The standard reading is tried first, and any reading counts only
// when it lands in the claim's own state. The listing's point cannot check a
// reading: measured 25 December 2026, the points for ranges of 100 and over
// lie in Nebraska, 840 km from the Wyoming claims they belong to.
//
// It reads nothing from outside the database, so it runs after the claims,
// the listings and the grid.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { coveredStates } = require('./stage');
const { quartersOf } = require('./claimants');

const SOURCE = 'claims_on_grid';

// 'WY 06 0290N 0101W 032 A NE' -> state, 'meridian township range section', the rest.
const DESCRIBED = /^([A-Z]{2}) (\d\d \d{4}[NS] \d{4}[EW] \d{3})(?:\s+(.*))?$/;

// The sections one land description names: 'NV 21 0010N 0382E 028 SE | NV 21 ...'.
function sectionsDescribed(landDescription) {
  const found = [];
  for (const part of String(landDescription ?? '').split('|')) {
    const m = DESCRIBED.exec(part.trim());
    if (m) found.push({ text: m[2], quarters: quartersOf(m[3] ?? '') });
  }
  return found;
}

const count = (n) => Number(n).toLocaleString('en-US');

async function stageParts(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.place_grid, pg_temp.place_claim, pg_temp.place_part, pg_temp.place_found');
  // Meridian, township, range and section number of every regular section id.
  await db.query(
    `CREATE TEMP TABLE place_grid AS
     SELECT substr(plss_id, 3, 12) || substr(section_id, 18, 2) AS key, section_id, state::text AS state
       FROM land.section WHERE length(section_id) = 20 AND length(plss_id) = 15`
  );
  await db.query('CREATE INDEX ON place_grid (key)');
  await db.query('ANALYZE place_grid');
  // Oregon's office also files Washington's claims.
  await db.query(
    `CREATE TEMP TABLE place_claim AS
     SELECT serial_number, land_description,
            array_remove(ARRAY[geo_state::text, left(serial_number, 2),
              CASE WHEN 'OR' IN (geo_state, left(serial_number, 2)) THEN 'WA' END], NULL) AS states
       FROM claims.claim WHERE is_open AND geom IS NULL`
  );
  await db.query('CREATE UNIQUE INDEX ON place_claim (serial_number)');
  await db.query(
    `CREATE TEMP TABLE place_part (id serial PRIMARY KEY, serial_number text NOT NULL, basis text NOT NULL,
                                   txt text NOT NULL, quarters text[] NOT NULL, pt geometry(Point, 4326))`
  );
  await db.query(
    `INSERT INTO place_part (serial_number, basis, txt, quarters, pt)
     SELECT c.serial_number, 'listed_section', s.mtrs, s.quarters, s.geom
       FROM place_claim c JOIN claims.claim_section s USING (serial_number)
      WHERE s.is_current`
  );
  const described = (
    await db.query(
      `SELECT serial_number, land_description FROM place_claim c
        WHERE land_description IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM place_part p WHERE p.serial_number = c.serial_number)`
    )
  ).rows.flatMap((r) => sectionsDescribed(r.land_description).map((s) => ({ serial_number: r.serial_number, ...s })));
  await db.query(
    `INSERT INTO place_part (serial_number, basis, txt, quarters)
     SELECT serial_number, 'land_description', text, quarters
       FROM jsonb_to_recordset($1::jsonb) AS t (serial_number text, text text, quarters text[])`,
    [JSON.stringify(described)]
  );
  await db.query('ANALYZE place_part');
}

// Finds the section of each part into place_found (part id, section, basis).
async function findSections(db) {
  await db.query(
    String.raw`CREATE TEMP TABLE place_found AS
     WITH read AS (
       SELECT p.id, p.basis, c.states, regexp_match(p.txt, '^(\d\d) (\d{4})([NS]) (\d{4})([EW]) (\d{3})') AS m
         FROM place_part p JOIN place_claim c USING (serial_number)
     ), candidate AS (
       SELECT r.id, r.basis, way.rank, g.section_id
         FROM read r
         CROSS JOIN LATERAL (VALUES
                (1, m[2], m[4]),
                (2, m[2], substr(m[4], 2) || '0'),
                (3, substr(m[2], 2) || '0', m[4]),
                (4, substr(m[2], 2) || '0', substr(m[4], 2) || '0')) AS way (rank, township, range)
         JOIN place_grid g ON g.key = m[1] || way.township || m[3] || way.range || m[5] || right(m[6], 2)
        WHERE r.m IS NOT NULL
          -- The section must lie in the claim's state, and a plain number has a leading zero.
          AND g.state = ANY (r.states)
          AND (way.rank NOT IN (2, 4) OR left(m[4], 1) = '0')
          AND (way.rank NOT IN (3, 4) OR left(m[2], 1) = '0')
     )
     SELECT c.id, c.section_id, c.basis
       FROM candidate c
       JOIN (SELECT id, min(rank) AS rank FROM candidate GROUP BY id) best USING (id, rank)`
  );
  await db.query('CREATE INDEX ON place_found (id)');
  // The listing's point, for rows whose text found nothing.
  await db.query(
    `INSERT INTO place_found (id, section_id, basis)
     SELECT p.id, s.section_id, 'listed_point'
       FROM place_part p
       JOIN place_claim c USING (serial_number)
       JOIN land.section s ON ST_Contains(s.geom, p.pt) AND s.state::text = ANY (c.states)
      WHERE p.pt IS NOT NULL AND NOT EXISTS (SELECT 1 FROM place_found f WHERE f.id = p.id)`
  );
}

// One quarter of a section's extent. A section is close to a square, so this
// is close to the surveyed quarter, and is labelled approximate where shown.
const QUARTER_BOX = `ST_MakeEnvelope(
  CASE WHEN right(q, 1) = 'W' THEN ST_XMin(s.geom) ELSE (ST_XMin(s.geom) + ST_XMax(s.geom)) / 2 END,
  CASE WHEN left(q, 1) = 'S' THEN ST_YMin(s.geom) ELSE (ST_YMin(s.geom) + ST_YMax(s.geom)) / 2 END,
  CASE WHEN right(q, 1) = 'W' THEN (ST_XMin(s.geom) + ST_XMax(s.geom)) / 2 ELSE ST_XMax(s.geom) END,
  CASE WHEN left(q, 1) = 'S' THEN (ST_YMin(s.geom) + ST_YMax(s.geom)) / 2 ELSE ST_YMax(s.geom) END, 4326)`;

async function savePlacements(db) {
  await db.query('DELETE FROM claims.claim_placement');
  const saved = await db.query(
    `INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, geom)
     SELECT k.serial_number, k.section_id, k.quarters, k.basis,
            coalesce(
              -- A quarter that misses an oddly shaped section leaves the whole section.
              (SELECT CASE WHEN ST_IsEmpty(cut) THEN NULL ELSE cut END
                 FROM (SELECT ST_Multi(ST_CollectionExtract(ST_Intersection(s.geom, ST_Union(${QUARTER_BOX})), 3)) AS cut
                         FROM unnest(k.quarters) AS q) AS quarter),
              s.geom)
       FROM (SELECT p.serial_number, f.section_id,
                    -- A part that names no quarter covers the whole section.
                    CASE WHEN bool_or(p.quarters = '{}') THEN '{}'
                         ELSE ARRAY(SELECT q FROM unnest(ARRAY['NE', 'NW', 'SW', 'SE']) AS q
                                     WHERE q = ANY (array_agg(DISTINCT part_q))) END AS quarters,
                    (array_agg(f.basis ORDER BY array_position(
                       ARRAY['listed_section', 'land_description', 'listed_point'], f.basis)))[1] AS basis
               FROM place_found f
               JOIN place_part p USING (id)
               LEFT JOIN LATERAL unnest(p.quarters) AS part_q ON true
              GROUP BY 1, 2) k
       JOIN land.section s USING (section_id)`
  );
  return saved.rowCount;
}

async function countTownships(db) {
  await db.query('DELETE FROM claims.township_claims');
  await db.query(
    `INSERT INTO claims.township_claims (plss_id, open_claims, placed_claims)
     SELECT plss_id, count(*), count(*) FILTER (WHERE placed)
       FROM (SELECT t.plss_id, false AS placed
               FROM claims.claim c
               CROSS JOIN LATERAL (SELECT plss_id FROM land.township t
                                    WHERE ST_Intersects(t.geom, ST_PointOnSurface(c.geom)) LIMIT 1) t
              WHERE c.is_open AND c.geom IS NOT NULL
             UNION ALL
             SELECT plss_id, true
               FROM (SELECT DISTINCT s.plss_id, p.serial_number
                       FROM claims.claim_placement p JOIN land.section s USING (section_id)) AS placed_in
            ) AS found (plss_id, placed)
      GROUP BY plss_id`
  );
}

function syncClaimsOnGrid(db) {
  return recordSync(db, SOURCE, async (source, runId, { finish }) => {
    const grid = (await db.query('SELECT EXISTS (SELECT 1 FROM land.section) AS loaded')).rows[0];
    if (!grid.loaded) throw new Error('stopped: the grid is not loaded yet. Nothing was changed.');
    await stageParts(db);
    await findSections(db);
    const result = await inTransaction(db, async () => {
      const rows = await savePlacements(db);
      await countTownships(db);
      const tally = (
        await db.query(
          `SELECT count(*)::int AS no_shape,
                  count(*) FILTER (WHERE placed)::int AS placed,
                  count(*) FILTER (WHERE NOT placed AND geo_state = ANY ($1))::int AS left_covered
             FROM (SELECT c.geo_state::text AS geo_state,
                          EXISTS (SELECT 1 FROM claims.claim_placement p WHERE p.serial_number = c.serial_number) AS placed
                     FROM claims.claim c WHERE c.is_open AND c.geom IS NULL) AS t`,
          [await coveredStates(db)]
        )
      ).rows[0];
      const merged = {
        read: tally.no_shape,
        message: count(tally.placed) + ' of ' + count(tally.no_shape) + ' open claims without a shape placed on ' +
          count(rows) + ' sections. Not placed in the covered states: ' + count(tally.left_covered) + '.',
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE place_grid, place_claim, place_part, place_found').catch(() => {});
    await db.query('VACUUM (ANALYZE) claims.claim_placement, claims.township_claims').catch(() => {});
    return result;
  });
}

module.exports = { syncClaimsOnGrid, sectionsDescribed };
