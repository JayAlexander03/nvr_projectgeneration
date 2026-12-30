// Open ground and lands on the Explorer: who manages each piece of open ground, how much of a township is open, and
// the areas set apart, whole and by name. Tables in db/migrations/060_open_ground_and_lands.sql. Worked out along with
// the open ground (src/sync/targets.js), from the same land, so that the two never disagree on the map.
'use strict';

const { GRID } = require('./scores');

const APART = 0.1; // degrees, about 10 km
const LEAST_SHARE = 0.001; // a manager next door only shares a boundary

const MANAGERS = `
  INSERT INTO app.open_manager_stage
  WITH beside AS MATERIALIZED (
    SELECT o.section_id, o.part, s.agency_code, count(*) OVER (PARTITION BY o.section_id, o.part) AS n
      FROM app.section_open_stage o JOIN land.surface s ON s.land_class = 'open' AND s.geom && o.geom AND ST_Intersects(s.geom, o.geom)
     WHERE o.state = $1 GROUP BY 1, 2, 3
  ), cut AS MATERIALIZED (
    SELECT b.section_id, b.part, b.agency_code, ST_CollectionExtract(ST_Intersection(ST_Union(s.geom, ${GRID}), o.geom, ${GRID}), 3) AS g
      FROM beside b JOIN app.section_open_stage o USING (section_id, part)
      JOIN land.surface s ON s.land_class = 'open' AND s.agency_code = b.agency_code AND s.geom && o.geom AND ST_Intersects(s.geom, o.geom)
     WHERE b.n > 1 GROUP BY b.section_id, b.part, b.agency_code, o.geom
  ), shared AS (
    SELECT *, count(*) OVER w AS n, area / sum(area) OVER w AS share FROM (
      SELECT *, area / sum(area) OVER (PARTITION BY section_id, part) AS rough FROM (SELECT *, ST_Area(g) AS area FROM cut) x WHERE area > 0) y
     WHERE rough >= ${LEAST_SHARE} WINDOW w AS (PARTITION BY section_id, part)
  )
  SELECT section_id, part, agency_code, $1, 1, NULL FROM beside WHERE n = 1
  UNION ALL SELECT section_id, part, agency_code, $1, share, CASE WHEN n > 1 THEN ST_Multi(g) END FROM shared`;

// The word for a kind, left out where the name has it already.
const KIND_WORD = `CASE kind WHEN 'wilderness' THEN 'Wilderness' WHEN 'wilderness_study_area' THEN 'Wilderness Study Area' WHEN 'national_monument' THEN 'National Monument'
  WHEN 'conservation_area' THEN 'National Conservation Area' WHEN 'acec' THEN 'ACEC' WHEN 'wild_scenic_river' THEN 'Wild River' WHEN 'recreation_area' THEN 'Recreation Area'
  WHEN 'own_area' THEN 'Your area' END`;
// Two agencies can each hold a part of one area, and write its name a little differently.
const BARE = `regexp_replace(trim(name), '\\s+(wilderness study area|wilderness|wsa|acec)$', '', 'i')`;
// Land bought by the Forest Service, and other managers' land that a rule opened, are no areas of their own: left out unless a rule closes them.
const NAMED = "(closes_land OR kind NOT IN ('acquired_land', 'manager_doubt'))";
const AREAS = `
  INSERT INTO app.named_area_stage
  WITH whole AS MATERIALIZED (
    SELECT kind, status, bare, min(name) AS name, ST_UnaryUnion(ST_Collect(geom), ${GRID}) AS g FROM (
      SELECT kind, name, lower(${BARE}) AS bare, geom,
             CASE WHEN closes_land THEN 'closed' WHEN plat_note IS NOT NULL THEN 'check' WHEN kind = 'wilderness_study_area' THEN 'study' ELSE 'open' END AS status
        FROM land.designation WHERE kind = $1 AND ${NAMED}) d GROUP BY 1, 2, 3
  ), piece AS MATERIALIZED (
    SELECT w.kind, w.status, w.name, w.bare, d.geom, ST_Area(d.geom) AS area FROM whole w CROSS JOIN LATERAL ST_Dump(ST_CollectionExtract(w.g, 3)) d
  ), near AS (
    SELECT *, ST_ClusterDBSCAN(ST_Envelope(geom), ${APART}, 1) OVER (PARTITION BY kind, status, bare) AS part FROM piece
  )
  SELECT kind, status, name, CASE WHEN name IS NULL THEN NULL WHEN ${KIND_WORD} IS NULL THEN name WHEN ${BARE} ILIKE '%' || ${KIND_WORD} || '%' THEN ${BARE} ELSE ${BARE} || E'\\n' || ${KIND_WORD} END,
         acres, at, geom
    FROM (SELECT kind, status, name, sum(ST_Area(geom::geography)) / 4046.8564224 AS acres,
                 ST_PointOnSurface((array_agg(geom ORDER BY area DESC))[1]) AS at, ST_Multi(ST_Collect(geom)) AS geom
            FROM near GROUP BY kind, status, name, bare, part) x`;

// Jobs for `together` of src/sync/targets.js, once app.section_open_stage is filled.
async function landJobs(db, states) {
  await db.query('TRUNCATE app.open_manager_stage, app.named_area_stage');
  const kinds = (await db.query(`SELECT kind FROM land.designation WHERE ${NAMED} GROUP BY kind ORDER BY count(*) DESC`)).rows;
  return [...kinds.map((k) => [[AREAS, [k.kind]]]), ...states.map((state) => [[MANAGERS, [state]]])];
}

// Call it in a transaction, once app.section_open is stored.
async function storeLands(db, states) {
  await db.query('DELETE FROM app.open_manager WHERE state = ANY ($1) OR section_id NOT IN (SELECT section_id FROM app.ranked_section)', [states]);
  await db.query('INSERT INTO app.open_manager SELECT * FROM app.open_manager_stage');
  await db.query('DELETE FROM app.named_area');
  await db.query('INSERT INTO app.named_area (kind, status, name, label, acres, at, geom) SELECT * FROM app.named_area_stage');
  await db.query('DELETE FROM app.township_open');
  await db.query(
    `INSERT INTO app.township_open
     WITH held AS (
       SELECT s.plss_id, m.agency_code, sum(o.acres * m.share) AS acres, sum(o.acres_nm * m.share) AS acres_nm
         FROM app.section_open o JOIN app.open_manager m USING (section_id, part) JOIN app.ranked_section s USING (section_id) WHERE s.plss_id IS NOT NULL GROUP BY 1, 2)
     SELECT plss_id, (array_agg(h.agency_code ORDER BY h.acres DESC, h.agency_code))[1], least(100, 100 * sum(h.acres) / t.acres), least(100, 100 * sum(h.acres_nm) / t.acres)
       FROM held h JOIN (SELECT plss_id, ST_Area(geom::geography) / 4046.8564224 AS acres FROM land.township) t USING (plss_id) WHERE t.acres > 0 GROUP BY plss_id, t.acres`
  );
}

const isBuilt = async (db) => (await db.query('SELECT EXISTS (SELECT 1 FROM app.open_manager) AS yes')).rows[0].yes;

const TABLES = ['open_manager', 'township_open', 'named_area'];
const STAGES = ['open_manager_stage', 'named_area_stage'];

module.exports = { landJobs, storeLands, isBuilt, TABLES, STAGES };
