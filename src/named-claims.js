// Active claims whose text names a section their shape does not reach (src/sync/claims-on-grid.js). They are in no figure and on no map
// there, so where they name the ground of a report or a candidate, that has to be said in words. It closes no ground.
'use strict';

const { getSetting } = require('./sync/run');

const COLUMNS = 'c.serial_number, c.claim_name, c.claim_type, c.disposition, c.blm_created';
const NAMED = 'claims.claim_named_section n JOIN claims.claim c ON c.serial_number = n.serial_number AND c.is_open AND c.geom IS NOT NULL';
// More of it than a shared boundary, as where cells are judged.
const covers = (claim, ground, acres) => `ST_Intersects(${claim}, ${ground}) AND ST_Area(ST_Intersection(${claim}, ${ground}, 1e-9)::geography) >= ${acres}::float8 * 4046.8564224`;

// On one section, by its id in land.section.
const namedOn = async (db, section) => (await db.query(
  `SELECT ${COLUMNS}, n.metres::float8 AS metres FROM ${NAMED} WHERE n.section_id = $1 ORDER BY c.claim_name, c.serial_number`, [section])).rows;

// On the candidates, or on one: a row per candidate and claim, with the sections it names there and how far from the nearest of them it is
// drawn. Not those drawn on another part of the candidate: they count there already.
async function namedOnCandidates(db, id = null) {
  return (await db.query(
    `SELECT g.id AS candidate, ${COLUMNS}, min(n.metres)::float8 AS metres, array_agg(n.section_id ORDER BY n.section_id) AS sections
       FROM (SELECT DISTINCT d.id, d.geom, q.section_id FROM app.candidate d JOIN app.candidate_cell x ON x.candidate_id = d.id JOIN land.quarter_quarter q USING (qq_id) WHERE $1::int IS NULL OR d.id = $1) g
       JOIN claims.claim_named_section n USING (section_id) JOIN claims.claim c ON c.serial_number = n.serial_number AND c.is_open AND c.geom IS NOT NULL
      WHERE NOT (${covers('c.geom', 'g.geom', '$2')})
      GROUP BY g.id, c.serial_number ORDER BY c.claim_name, c.serial_number`, [id, Number(await getSetting(db, 'cell_min_overlap_acres'))])).rows;
}

// For the cells of a township while outlining: per section the claims that name it, and per cell those of them that are drawn on it.
async function namedInTownship(db, plss) {
  const names = new Map();
  const drawn = new Map();
  const add = (map, key, serial) => map.set(key, [...(map.get(key) ?? []), serial]);
  const sections = (await db.query(`SELECT n.section_id, c.serial_number FROM ${NAMED} WHERE n.section_id IN (SELECT section_id FROM land.quarter_quarter WHERE plss_id = $1) ORDER BY 1, 2`, [plss])).rows;
  for (const r of sections) add(names, r.section_id, r.serial_number);
  const on = sections.length === 0 ? [] : (await db.query(
    `SELECT q.qq_id, c.serial_number FROM land.quarter_quarter q JOIN claims.claim c ON c.serial_number = ANY ($2) AND ${covers('c.geom', 'q.geom', '$3')} WHERE q.plss_id = $1`,
    [plss, [...new Set(sections.map((r) => r.serial_number))], Number(await getSetting(db, 'cell_min_overlap_acres'))])).rows;
  for (const r of on) add(drawn, r.qq_id, r.serial_number);
  return { names, drawn };
}

module.exports = { namedOn, namedOnCandidates, namedInTownship };
