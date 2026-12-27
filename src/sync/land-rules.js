// Lays the settings of the Rules page over the land, measures each category for that page, and scores the states a setting touched again.
'use strict';

const { inTransaction } = require('../db');
const { applyPending, TYPE_KEY, READ_BY_NAME } = require('../land-rules');
const { recordSync } = require('./run');
const { scoreLand, scoredAgain, LAND_INPUTS } = require('./scores');
const { followLand } = require('./targets');
const { scoreMinerals, mappedStates } = require('./cell-minerals');

const ACRES = (geom) => `sum(ST_Area(${geom}::geography)) / 4046.8564224`;
const named = `d.source_code = ANY ('{${READ_BY_NAME.join(',')}}')`;

// What the sources and the laws say, without the settings: the counts are of areas and cases, by how they are read.
async function measure(db) {
  await db.query('DELETE FROM app.land_rule_size');
  await db.query(
    `INSERT INTO app.land_rule_size (layer, category, n, acres, closed, metals, conditional, open, states)
     SELECT 'surface', agency_code, count(*), ${ACRES('coalesce(geom_full, geom)')}, count(*) FILTER (WHERE c = 'excluded'), 0, count(*) FILTER (WHERE c = 'private'), count(*) FILTER (WHERE c = 'open'), '{}'
       FROM (SELECT f.*, coalesce(f.was->>'land_class', f.land_class::text) AS c FROM land.surface f WHERE NOT f.made_by_rule) x GROUP BY agency_code`
  );
  // An area drawn in many pieces counts once.
  const area = (wanted, category, item) => `
    INSERT INTO app.land_rule_size (layer, category, item, n, acres, closed, metals, conditional, open, lon, lat)
    SELECT 'designation', kind, ${item}, count(*), sum(acres), count(*) FILTER (WHERE shut), 0, count(*) FILTER (WHERE doubt AND NOT shut), count(*) FILTER (WHERE NOT doubt AND NOT shut), min(ST_X(at)), min(ST_Y(at))
      FROM (SELECT kind, name, source_code, sum(a) AS acres, bool_or(c) AS shut, bool_or(p) AS doubt, (array_agg(ST_PointOnSurface(g) ORDER BY a DESC))[1] AS at
              FROM (SELECT d.kind, d.name, d.source_code, coalesce(d.geom_full, d.geom) AS g, ST_Area(coalesce(d.geom_full, d.geom)::geography) / 4046.8564224 AS a,
                           coalesce((d.was->>'closes_land')::boolean, d.closes_land) AS c, CASE WHEN d.was IS NULL THEN d.plat_note ELSE d.was->>'plat_note' END IS NOT NULL AS p
                      FROM land.designation d WHERE NOT d.made_by_rule AND ${wanted}) pieces GROUP BY 1, 2, 3) x GROUP BY ${category}`;
  await db.query(area(`NOT coalesce(${named}, false)`, 'kind', "''"));
  await db.query(area(named, 'kind, name', 'name'));
  await db.query(
    `INSERT INTO app.land_rule_size (layer, category, item, n, acres, closed, metals, conditional, open, lon, lat)
     SELECT 'withdrawal', type, CASE WHEN single THEN case_number ELSE '' END, count(*), ${ACRES('g')}, count(*) FILTER (WHERE e IS NULL OR e = 'closes'), count(*) FILTER (WHERE e = 'closes_nonmetallic'),
            count(*) FILTER (WHERE e = 'open' AND p), count(*) FILTER (WHERE e = 'open' AND NOT p), CASE WHEN single THEN min(ST_X(ST_PointOnSurface(g))) END, CASE WHEN single THEN min(ST_Y(ST_PointOnSurface(g))) END
       FROM (SELECT ${TYPE_KEY('w')} AS type, w.case_number, EXISTS (SELECT 1 FROM land.withdrawal_case_rule r WHERE r.agency = w.agency AND r.case_number = w.case_number) AS single,
                    coalesce(w.geom_full, w.geom) AS g, CASE WHEN w.was IS NULL THEN w.effect::text ELSE w.was->>'effect' END AS e,
                    CASE WHEN w.was IS NULL THEN w.plat_note ELSE w.was->>'plat_note' END IS NOT NULL AS p
               FROM land.withdrawal w WHERE w.is_current) x GROUP BY type, single, CASE WHEN single THEN case_number ELSE '' END`
  );
}

// The sizes are of the sources, whatever the settings: worked out again only when a land source was read since.
const isOutOfDate = async (db) => (await db.query(
  `SELECT NOT EXISTS (SELECT 1 FROM app.land_rule_size) OR EXISTS (
     SELECT 1 FROM meta.sync_run WHERE status IN ('ok', 'warning') AND source_code = ANY ($1)
        AND finished_at > (SELECT max(started_at) FROM meta.sync_run WHERE source_code = 'land_rules' AND status IN ('ok', 'warning'))) AS yes`,
  [[...LAND_INPUTS, 'usfs_acquired']])).rows[0].yes;

const waiting = async (db) => (await db.query("SELECT land_states, mineral_states, revision <> applied OR land_states <> '{}' OR mineral_states <> '{}' AS waits FROM app.land_rule_state")).rows[0];

const syncLandRules = (db, arcgis, { onProgress = () => {}, date } = {}) => recordSync(db, 'land_rules', async (source, runId, { finish, progress }) => {
  await applyPending(db);
  if (await isOutOfDate(db)) await inTransaction(db, () => measure(db));
  const { land_states: land, mineral_states: minerals } = await waiting(db);
  const run = { finish: async () => {}, progress };
  const warnings = [];
  // First, as scoring takes the mark off that this is still to do.
  if (land.length > 0) await followLand(db, land);
  if (land.length > 0) warnings.push(...((await scoreLand(db, run, { states: land, onProgress, ...(date ? { date } : {}) }))?.warnings ?? []));
  const mapped = await mappedStates(db);
  if (minerals.some((s) => mapped.includes(s))) warnings.push(...((await scoreMinerals(db, run, { only: minerals, onProgress }))?.warnings ?? []));
  else if (minerals.length > 0) await scoredAgain(db, 'mineral_states', minerals);
  const n = (await db.query("SELECT count(*)::int AS n FROM app.land_rule r WHERE r.layer <> 'area' OR EXISTS (SELECT 1 FROM app.land_area a WHERE a.id::text = r.category AND a.removed_at IS NULL)")).rows[0].n;
  const result = { read: n, message: (n === 0 ? 'No setting of your own' : n + (n === 1 ? ' setting' : ' settings') + ' of your own') + ' in force.' + (land.length > 0 ? ' Scored again: ' + land.join(', ') + '.' : ''), warnings: [...new Set(warnings)] };
  await finish(result);
  return result;
});

module.exports = { syncLandRules, measure, waiting };
