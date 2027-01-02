// Works out, for every township and section of the states whose minerals are
// mapped, how much of it is private land over federal minerals, and how much
// is federal land where no claimable federal minerals are shown. Neither
// changes what counts as likely open (owner, 25 December 2026).
'use strict';

const { connect, inTransaction } = require('../db');
const { recordSync } = require('./run');
const { SOURCES, PATENT_STATES } = require('./mineral-estate');
const { applyPending } = require('../land-rules');
const { requireInputs, staleInputs, scoredAgain, GRID, LAND_INPUTS } = require('./scores');

const LEVELS = {
  township: { table: 'land.township', id: 'plss_id' },
  section: { table: 'land.section', id: 'section_id' },
};
const WORKERS = 6;

const say = (n) => Math.round(Number(n)).toLocaleString('en-US');

// The states whose minerals are mapped and loaded. Everywhere else reads "not mapped", never "none".
// Of PATENT_STATES only the ground a patent speaks for is known.
async function mappedStates(db) {
  const { rows } = await db.query("SELECT DISTINCT source_code FROM meta.sync_run WHERE source_code = ANY ($1) AND status IN ('ok', 'warning')", [Object.keys(SOURCES)]);
  return rows.flatMap((r) => SOURCES[r.source_code].states).sort();
}

const area = (g) => `ST_CollectionExtract(${g}, 3)`;
const joined = (kind) => `${area(`ST_Union(g, ${GRID}) FILTER (WHERE kind = '${kind}')`)} AS ${kind}_g`;

// The cells of one state. Closures and claims are only cut to cells that hold private land over federal minerals.
// California's surface map leaves most private land out: there it is what no public land layer names. The state is that of the
// cells: BLM's Nevada and Arizona offices keep the map of parts of California.
const mineralSql = (level) => {
  const { table, id } = LEVELS[level];
  const cut = `CASE WHEN ST_Covers(p.geom, s.geom) THEN s.geom ELSE ${area(`ST_Intersection(p.geom, s.geom, ${GRID})`)} END AS g`;
  return `
  INSERT INTO app.cell_minerals_stage
  WITH box AS MATERIALIZED (
    SELECT ST_Expand(ST_Envelope(ST_Extent(geom)), 0.01) AS b FROM ${table} WHERE state = $1
  ), ground AS MATERIALIZED (
    SELECT CASE WHEN f.land_class = 'open' THEN 'open' ELSE 'private' END AS kind, f.geom FROM land.surface f, box WHERE (f.land_class = 'open' OR f.land_class = 'private' OR (f.agency_code = 'UND' AND $1 = 'CA')) AND f.geom && box.b
    UNION ALL SELECT 'hardrock', e.geom FROM land.mineral_estate e, box WHERE e.class = 'hardrock' AND e.geom && box.b
  ), on_cell AS (
    SELECT s.${id} AS cell_id, p.kind, ${cut} FROM ground p JOIN ${table} s ON ST_Intersects(s.geom, p.geom) WHERE s.state = $1 OFFSET 0
  ), per AS MATERIALIZED (
    SELECT cell_id, ${['open', 'private', 'hardrock'].map(joined).join(', ')} FROM on_cell WHERE NOT ST_IsEmpty(g) GROUP BY cell_id
  ), split AS MATERIALIZED (
    SELECT cell_id, ${area(`ST_Intersection(private_g, hardrock_g, ${GRID})`)} AS g FROM per WHERE private_g IS NOT NULL AND hardrock_g IS NOT NULL
  ), closing AS MATERIALIZED (
    SELECT 'shut'::text AS kind, d.geom FROM land.designation d, box WHERE d.closes_land AND d.geom && box.b
    UNION ALL SELECT CASE WHEN w.effect = 'closes_nonmetallic' THEN 'nonmetal' ELSE 'shut' END, ST_Subdivide(w.geom, 256)
                FROM land.withdrawal w, box WHERE w.is_current AND w.effect IS DISTINCT FROM 'open' AND w.geom && box.b
    UNION ALL SELECT 'shut', geom FROM (SELECT DISTINCT c.geom FROM claims.claim c, box WHERE c.is_open AND c.geom && box.b) AS shapes
    UNION ALL SELECT 'shut', s.geom FROM land.section s, box
               WHERE s.geom && box.b AND s.section_id IN (
                 SELECT p.section_id FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) WHERE c.is_open)
  ), shut_on AS (
    SELECT s.${id} AS cell_id, p.kind, ${cut} FROM closing p JOIN ${table} s ON ST_Intersects(s.geom, p.geom)
     WHERE s.state = $1 AND s.${id} IN (SELECT cell_id FROM split WHERE NOT ST_IsEmpty(g)) OFFSET 0
  ), shut AS (
    SELECT cell_id, ${['shut', 'nonmetal'].map(joined).join(', ')} FROM shut_on WHERE NOT ST_IsEmpty(g) GROUP BY cell_id
  ), freed AS MATERIALIZED (
    SELECT s.${id} AS id, nullif(ST_Area(s.geom), 0) AS area, per.open_g, per.hardrock_g, split.g AS split_g, shut.nonmetal_g,
           CASE WHEN shut.shut_g IS NULL THEN split.g ELSE ${area(`ST_Difference(split.g, shut.shut_g, ${GRID})`)} END AS free_g
      FROM ${table} s LEFT JOIN per ON per.cell_id = s.${id} LEFT JOIN split ON split.cell_id = s.${id} LEFT JOIN shut ON shut.cell_id = s.${id}
     WHERE s.state = $1
  )
  SELECT '${level}', id, ${[
    'ST_Area(split_g)', 'ST_Area(free_g)',
    `ST_Area(CASE WHEN nonmetal_g IS NULL THEN free_g ELSE ST_Difference(free_g, nonmetal_g, ${GRID}) END)`,
    `ST_Area(CASE WHEN hardrock_g IS NULL THEN open_g ELSE ST_Difference(open_g, hardrock_g, ${GRID}) END)`,
  ].map((a) => `least(100, greatest(0, coalesce(100 * ${a} / area, 0)))::real`)
    .map((share, i) => (i < 3 ? share : `CASE WHEN $1 <> ALL ('{${PATENT_STATES}}') THEN ${share} END`)).join(', ')}
    FROM freed WHERE area IS NOT NULL`;
};

// The cells of each state, per level, the longest jobs first. Nevada has half of all claims, so it leads:
// no worker is left with a long one at the end.
const stateJobs = async (db, states) => (
  await db.query(
    `SELECT * FROM (
       SELECT 'section' AS level, state, count(*)::int AS n FROM land.section GROUP BY state
       UNION ALL SELECT 'township', state, count(*)::int FROM land.township GROUP BY state) AS x
     WHERE state = ANY ($1) ORDER BY state = 'NV' DESC, n DESC, state`,
    [states]
  )
).rows;

// Runs `sql(level)` for the state of every job, several at a time, each on a connection of its own.
async function inParallel(db, jobs, cells, { sql, progress, onProgress }) {
  let done = 0;
  await progress(0, cells);
  const failures = [];
  const work = async () => {
    const worker = await connect({ database: db.database });
    try {
      await worker.query("SET work_mem = '64MB'");
      while (jobs.length > 0 && failures.length === 0) {
        const job = jobs.shift();
        await worker.query(sql(job.level), [job.state]);
        done += job.n;
        await progress(done, cells);
        onProgress(done, cells);
      }
    } catch (err) {
      failures.push(err);
    } finally {
      await worker.end().catch(() => {});
    }
  };
  // allSettled: the stage is not touched again while any worker still writes to it.
  await Promise.allSettled(Array.from({ length: WORKERS }, work));
  if (failures.length > 0) throw failures[0];
}

// Takes the place of the stored rows of the cells of `states`, or of every one.
const dropCells = (db, states) => db.query(
  `DELETE FROM app.cell_minerals c WHERE $1::text[] IS NULL
     OR (c.grid_level = 'section' AND c.cell_id IN (SELECT section_id FROM land.section WHERE state = ANY ($1)))
     OR (c.grid_level = 'township' AND c.cell_id IN (SELECT plss_id FROM land.township WHERE state = ANY ($1)))`,
  [states]
);

const syncCellMinerals = (db, arcgis, options) => recordSync(db, 'cell_minerals', (source, runId, run) => scoreMinerals(db, run, options));

// Works out the cells of the mapped states, or of those among `only`.
async function scoreMinerals(db, { finish, progress }, { onProgress = () => {}, only = null } = {}) {
  await applyPending(db);
  const states = await mappedStates(db);
  if (states.length === 0) throw new Error('load the mineral ownership first: npm run sync -- ' + Object.keys(SOURCES).map((c) => c.replaceAll('_', '-')).join(' '));
  const chosen = only === null ? states : states.filter((s) => only.includes(s));
  const jobs = await stateJobs(db, chosen);
  if (only !== null && jobs.length === 0) return void (await scoredAgain(db, 'mineral_states', only));
  const cells = jobs.reduce((sum, r) => sum + r.n, 0);
  if (cells === 0) throw new Error('load the grid first: npm run sync -- grid');
  await requireInputs(db, LAND_INPUTS);
  await db.query('TRUNCATE app.cell_minerals_stage');
  await inParallel(db, jobs, cells, { sql: mineralSql, progress, onProgress });

  const warnings = await staleInputs(db, [...LAND_INPUTS, ...Object.keys(SOURCES)]);
  const missing = Object.values(SOURCES).flatMap((s) => s.states).filter((s) => !states.includes(s));
  if (missing.length > 0) warnings.push('Mineral ownership of ' + missing.join(', ') + ' is not loaded, so it reads as not mapped.');
  const result = await inTransaction(db, async () => {
    // Deleted, not truncated, so that the map can go on reading.
    await dropCells(db, only === null ? null : chosen);
    const worked = (await db.query('SELECT count(*)::int AS n FROM app.cell_minerals_stage')).rows[0].n;
    // Where only patents speak, a cell without one is not known, so it gets no row.
    await db.query('INSERT INTO app.cell_minerals SELECT * FROM app.cell_minerals_stage WHERE unshown_share IS NOT NULL OR split_share > 0');
    if (worked < cells * 0.999) {
      throw new Error('stopped: only ' + say(worked) + ' of ' + say(cells) + ' cells were worked out. Nothing was changed.');
    }
    const t = (
      await db.query(
        `SELECT sum(split_share * a) AS split, sum(split_metal * a) AS free, sum(unshown_share * a) AS unshown
           FROM app.cell_minerals m JOIN (SELECT section_id, ST_Area(geom::geography) / 4046.8564224 / 100 AS a FROM land.section) s ON s.section_id = m.cell_id
          WHERE m.grid_level = 'section'`
      )
    ).rows[0];
    const merged = {
      read: cells,
      message: 'In ' + states.join(', ') + ': ' + say(t.split ?? 0) + ' acres of private land lie over federal minerals, ' + say(t.free ?? 0) +
        ' of them under no closure or active claim for metals. On ' + say(t.unshown ?? 0) + ' acres of BLM and Forest Service land no claimable federal minerals are shown.' +
        (states.some((s) => PATENT_STATES.includes(s)) ? ' In ' + states.filter((s) => PATENT_STATES.includes(s)).join(', ') + ' only what land patents prove is known.' : ''),
      warnings,
    };
    await db.query('ANALYZE app.cell_minerals');
    await scoredAgain(db, 'mineral_states', only);
    await finish(merged);
    return merged;
  });
  await db.query('TRUNCATE app.cell_minerals_stage').catch(() => {});
  await db.query('VACUUM (ANALYZE) app.cell_minerals').catch(() => {});
  return result;
}

module.exports = { syncCellMinerals, scoreMinerals, mappedStates };
