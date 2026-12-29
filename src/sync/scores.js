// Works out the parts of the two scores for every township and section, from
// what the other steps stored. See db/migrations/023_scores.sql for the tables
// and src/scores.js for how the parts are blended.
//
// Areas inside one cell are compared on the plain coordinates: against true
// areas a share differs by at most 0.005 of a percent.
'use strict';

const { connect, inTransaction } = require('../db');
const { recordSync, getSetting, today, LOCK_KEY } = require('./run');
const { coveredStates } = require('./stage');
const { SOURCES: MINE_LISTS } = require('./mines');
const { applyPending } = require('../land-rules');
const { CLAIMS_DAY } = require('../claims-day');

const LEVELS = {
  township: { table: 'land.township', id: 'plss_id' },
  section: { table: 'land.section', id: 'section_id' },
};
const WORKERS = 6;
// Overlays snap to this grid, in degrees (a tenth of a millimetre). Without it
// PostGIS can lose a whole shape, silently, where another only grazes the cell.
// Snapping can leave a line behind, which the next overlay refuses: only areas are kept.
const GRID = '1e-9';
const LAND_INPUTS = ['blm_claims_open', 'claims_on_grid', 'blm_withdrawals', 'usfs_withdrawals', 'blm_wilderness_wsa', 'blm_wsa', 'blm_monuments_nca', 'blm_acec', 'usfs_wilderness', 'usfs_designated', 'sattitla', 'usfs_rivers', 'blm_rivers', 'las_vegas_disposal', 'blm_sma', 'blm_plss'];
const PROSPECT_INPUTS = ['usgs_mrds', 'blm_claims_open', 'claims_on_grid', 'claim_owners', 'blm_plss'];

const say = (n) => Number(n).toLocaleString('en-US');
// The counts of good sections per township rest on both scores, so whatever changes either calls this.
const rebuildGround = (db) => db.query('SELECT app.rebuild_township_ground()');
const markChanged = (db) => db.query('UPDATE app.score_state SET changed_at = clock_timestamp()');

// A sync goes on when a source fails, so say when a score rests on an older copy.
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
  const { STEPS } = require('./steps'); // here, since steps.js needs this file
  const { rows } = await db.query(
    `SELECT code FROM unnest($1::text[]) AS code
      WHERE NOT EXISTS (SELECT 1 FROM meta.sync_run r WHERE r.source_code = code AND r.status IN ('ok', 'warning'))`,
    [codes]
  );
  return Object.entries(STEPS).filter(([, step]) => rows.some((r) => r.code === step.source)).map(([name]) => name);
}

async function requireInputs(db, codes) {
  const names = await missingInputs(db, codes);
  if (names.length > 0) throw new Error('not everything the scores rest on has been loaded. Run first: npm run sync -- ' + names.join(' '));
}

// ------------------------------------------------------------ availability

// The cells of one state. Everything that opens or closes ground is cut to the
// cells it meets and joined per kind; what is left of the open land is available.
// OFFSET 0 and MATERIALIZED keep the planner from working out a shape twice.
const landSql = (level) => {
  const { table, id } = LEVELS[level];
  return `
  INSERT INTO app.cell_land_stage
  ${sharesSql(level, {
    cells: `FROM ${table} s LEFT JOIN per ON per.cell_id = s.${id} WHERE s.state = $1`,
    pairs: `box AS MATERIALIZED (
    SELECT ST_Expand(ST_Envelope(ST_Extent(geom)), 0.01) AS b FROM ${table} WHERE state = $1
  ), pieces AS MATERIALIZED (
    SELECT f.land_class::text AS kind, f.geom FROM land.surface f, box WHERE f.land_class IN ('open', 'private') AND f.geom && box.b
    UNION ALL SELECT 'designation', d.geom FROM land.designation d, box WHERE d.closes_land AND d.geom && box.b
    UNION ALL SELECT CASE WHEN w.effect = 'closes_nonmetallic' THEN 'withdrawn_nonmetal' ELSE 'withdrawn' END, ST_Subdivide(w.geom, 256)
                FROM land.withdrawal w, box WHERE w.is_current AND w.effect IS DISTINCT FROM 'open' AND w.geom && box.b
    UNION ALL SELECT 'claim', geom FROM (SELECT DISTINCT c.geom FROM claims.claim c, box WHERE c.is_open AND c.geom && box.b) AS shapes
    UNION ALL SELECT 'claim', s.geom FROM land.section s, box
               WHERE s.geom && box.b AND s.section_id IN (
                 SELECT p.section_id FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) WHERE c.is_open)
  ), pairs AS (
    SELECT s.${id} AS cell_id, p.kind,
           CASE WHEN ST_Covers(p.geom, s.geom) THEN s.geom ELSE ST_CollectionExtract(ST_Intersection(p.geom, s.geom, ${GRID}), 3) END AS g
      FROM pieces p JOIN ${table} s ON ST_Intersects(s.geom, p.geom)
     WHERE s.state = $1
    OFFSET 0
  )`,
  })}`;
};

// The same for the sections given in $1, wherever they are: for a preview, where whole states would take minutes.
const someSectionsSql = () => {
  const piece = (kind, from, where) => `SELECT ${kind} AS kind, ${from.split(' ').at(-1)}.geom FROM ${from} WHERE ${where} AND ST_Intersects(${from.split(' ').at(-1)}.geom, s.geom)`;
  return sharesSql('section', {
    cells: 'FROM land.section s LEFT JOIN per ON per.cell_id = s.section_id WHERE s.section_id = ANY ($1)',
    pairs: `pairs AS (
    SELECT s.section_id AS cell_id, p.kind,
           CASE WHEN ST_Covers(p.geom, s.geom) THEN s.geom ELSE ST_CollectionExtract(ST_Intersection(p.geom, s.geom, ${GRID}), 3) END AS g
      FROM land.section s CROSS JOIN LATERAL (
        ${piece('f.land_class::text', 'land.surface f', "f.land_class IN ('open', 'private')")}
        UNION ALL ${piece("'designation'", 'land.designation d', 'd.closes_land')}
        UNION ALL ${piece("CASE WHEN w.effect = 'closes_nonmetallic' THEN 'withdrawn_nonmetal' ELSE 'withdrawn' END", 'land.withdrawal w', "w.is_current AND w.effect IS DISTINCT FROM 'open'")}
        UNION ALL ${piece("'claim'", 'claims.claim c', 'c.is_open')}
        UNION ALL SELECT 'claim', s.geom WHERE EXISTS (
          SELECT 1 FROM claims.claim_placement q JOIN claims.claim c USING (serial_number) WHERE c.is_open AND q.section_id = s.section_id)) p
     WHERE s.section_id = ANY ($1)
    OFFSET 0
  )`,
  });
};

function sharesSql(level, { pairs, cells }) {
  const { id } = LEVELS[level];
  return `
  WITH ${pairs}, per AS (
    SELECT cell_id, sum(ST_Area(g)) FILTER (WHERE kind = 'private') AS private_area,
           ST_CollectionExtract(ST_Union(g, ${GRID}) FILTER (WHERE kind = 'open'), 3) AS open_g,
           ST_CollectionExtract(ST_Union(g, ${GRID}) FILTER (WHERE kind = 'designation'), 3) AS designation_g,
           ST_CollectionExtract(ST_Union(g, ${GRID}) FILTER (WHERE kind = 'withdrawn'), 3) AS withdrawn_g,
           ST_CollectionExtract(ST_Union(g, ${GRID}) FILTER (WHERE kind = 'withdrawn_nonmetal'), 3) AS nonmetal_g,
           ST_CollectionExtract(ST_Union(g, ${GRID}) FILTER (WHERE kind = 'claim'), 3) AS claim_g
      FROM pairs WHERE NOT ST_IsEmpty(g) GROUP BY cell_id
  ), left_over AS MATERIALIZED (
    SELECT s.${id} AS id, nullif(ST_Area(s.geom), 0) AS area, per.*,
           CASE WHEN open_g IS NULL OR coalesce(designation_g, withdrawn_g, claim_g) IS NULL THEN open_g
                -- One union first: a claim on closed ground is not taken away twice.
                ELSE ST_CollectionExtract(ST_Difference(open_g, (
                  SELECT ST_CollectionExtract(ST_Union(x, ${GRID}), 3) FROM unnest(ARRAY[designation_g, withdrawn_g, claim_g]) AS x), ${GRID}), 3) END AS free_g
      ${cells}
  ), shares AS (
    SELECT l.*, ST_Area(free_g) AS metal,
           ST_Area(CASE WHEN nonmetal_g IS NULL OR free_g IS NULL THEN free_g ELSE ST_Difference(free_g, nonmetal_g, ${GRID}) END) AS nonmetal
      FROM left_over l
  )
  SELECT '${level}', id, ${['metal', 'nonmetal', 'ST_Area(open_g)', 'private_area', 'ST_Area(designation_g)', 'ST_Area(withdrawn_g)', 'ST_Area(nonmetal_g)', 'ST_Area(claim_g)']
    .map((area) => `least(100, greatest(0, coalesce(100 * ${area} / area, 0)))::real`).join(', ')}
    FROM shares WHERE area IS NOT NULL`;
}

// Cells whose availability cannot be right: more than any one closure leaves, or less than all of them together would.
const IMPOSSIBLE = `
  avail_metal > least(open_share, 100 - designation_share, 100 - withdrawn_share, 100 - claimed_share) + 0.1
  OR avail_metal < open_share - designation_share - withdrawn_share - claimed_share - 0.1
  OR avail_nonmetal > least(avail_metal, 100 - withdrawn_nonmetal_share) + 0.1 OR avail_nonmetal < avail_metal - withdrawn_nonmetal_share - 0.1`;

// The cells of each state, per level, the longest jobs first. Nevada has half of all claims, so it leads:
// no worker is left with a long one at the end. `states`: only these.
const stateJobs = async (db, states = null) => (
  await db.query(
    `SELECT * FROM (
       SELECT 'section' AS level, state, count(*)::int AS n FROM land.section GROUP BY state
       UNION ALL SELECT 'township', state, count(*)::int FROM land.township GROUP BY state) AS x
     WHERE $1::text[] IS NULL OR state = ANY ($1) ORDER BY state = 'NV' DESC, n DESC, state`,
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

const syncAvailability = (db, arcgis, options) => recordSync(db, 'cell_land', (source, runId, run) => scoreLand(db, run, options));

// Takes the place of the stored rows of the cells of `states`, or of every one.
const dropCells = (db, table, states) => db.query(
  `DELETE FROM ${table} c WHERE $1::text[] IS NULL
     OR (c.grid_level = 'section' AND c.cell_id IN (SELECT section_id FROM land.section WHERE state = ANY ($1)))
     OR (c.grid_level = 'township' AND c.cell_id IN (SELECT plss_id FROM land.township WHERE state = ANY ($1)))`,
  [states]
);

// Works out the availability of the cells of `states`, or of every one.
async function scoreLand(db, { finish, progress }, { date = today(), onProgress = () => {}, states = null } = {}) {
  await applyPending(db);
  const jobs = await stateJobs(db, states);
  const cells = jobs.reduce((sum, r) => sum + r.n, 0);
  if (cells === 0) throw new Error('load the grid first: npm run sync -- grid');
  await requireInputs(db, LAND_INPUTS);
  await db.query('TRUNCATE app.cell_land_stage');
  await inParallel(db, jobs, cells, { sql: landSql, progress, onProgress });

  const warnings = await staleInputs(db, LAND_INPUTS);
  const result = await inTransaction(db, async () => {
    // Deleted, not truncated, so that the map can go on reading.
    await dropCells(db, 'app.cell_land', states);
    const stored = await db.query('INSERT INTO app.cell_land SELECT * FROM app.cell_land_stage');
    if (stored.rowCount < cells * 0.999) {
      throw new Error('stopped: only ' + say(stored.rowCount) + ' of ' + say(cells) + ' cells were worked out. Nothing was changed.');
    }
    const wrong = (await db.query(`SELECT cell_id FROM app.cell_land WHERE ${IMPOSSIBLE} ORDER BY cell_id`)).rows.map((r) => r.cell_id);
    if (wrong.length > 0) {
      warnings.push(say(wrong.length) + ' cells have shares that contradict each other, so their availability may be wrong: ' + wrong.slice(0, 5).join(', ') + (wrong.length > 5 ? ' and others.' : '.'));
    }
    await db.query(
      `INSERT INTO app.township_score_history (scored_on, plss_id, avail_metal, avail_nonmetal)
       SELECT $1, cell_id, avail_metal, avail_nonmetal FROM app.cell_land_stage WHERE grid_level = 'township'
       ON CONFLICT (scored_on, plss_id) DO UPDATE SET avail_metal = EXCLUDED.avail_metal, avail_nonmetal = EXCLUDED.avail_nonmetal`,
      [date]
    );
    const t = (
      await db.query(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE avail_metal >= 50)::int AS half, count(*) FILTER (WHERE avail_metal < 0.05)::int AS none
           FROM app.cell_land WHERE grid_level = 'section'`
      )
    ).rows[0];
    const merged = {
      read: cells,
      message: 'Of ' + say(t.n) + ' sections, ' + say(t.half) + ' are likely open to metals over half their area or more, and ' + say(t.none) + ' not at all.',
      warnings,
    };
    await db.query('ANALYZE app.cell_land');
    await rebuildGround(db);
    await scoredAgain(db, 'land_states', states);
    await finish(merged);
    return merged;
  });
  await db.query('TRUNCATE app.cell_land_stage').catch(() => {});
  await db.query('VACUUM (ANALYZE) app.cell_land').catch(() => {});
  return result;
}

// The settings of the Rules page name the states to score again; these are done.
const scoredAgain = (db, column, states) => db.query(
  `UPDATE app.land_rule_state SET ${column} = ARRAY(SELECT s FROM unnest(${column}) AS s WHERE $1::text[] IS NOT NULL AND s <> ALL ($1))`, [states]);

// ----------------------------------------------------------- prospectivity

// Whether point `p` is within $km of the edge of cell `s`, or inside it: degrees
// of longitude are shrunk by the cosine of the latitude, so one degree is
// 111.195 km both ways. The box test before it lets the index find the cells.
const near = (p, s, km) => {
  const cos = `cos(radians(ST_Y(${p})))::float8`;
  return `${s} && ST_Expand(${p}, ${km} / (111.195 * ${cos}) * 1.01, ${km} / 111.195 * 1.01)
          AND ST_DWithin(ST_Scale(${s}, ${cos}, 1.0::float8), ST_Scale(${p}, ${cos}, 1.0::float8), ${km} / 111.195)`;
};
// 0 with nothing, 100 from `full` on; the first ones count most.
const scale = (n, full) => `least(100, 100 * ln(1 + ${n}) / ln(1 + ${full}))::real`;

// The MRDS part, for every commodity or the ones given. Call it in a transaction.
// Records of one mine count once: the kept one, or where it lacks the commodity the first repeat that has it.
async function rebuildMrdsPart(db, codes = null) {
  const km = Number(await getSetting(db, 'nearby_km'));
  await db.query('DELETE FROM app.cell_mrds WHERE $1::text[] IS NULL OR commodity_code = ANY ($1)', [codes]);
  let rows = 0;
  const wanted = (await db.query('SELECT code FROM app.commodity WHERE $1::text[] IS NULL OR code = ANY ($1) ORDER BY priority', [codes])).rows;
  for (const { code } of wanted) {
    for (const [level, { table, id }] of Object.entries(LEVELS)) {
      rows += (
        await db.query(
          `WITH aim AS (SELECT mrds_aliases, mrds_full FROM app.commodity WHERE code = $1), point AS MATERIALIZED (
             SELECT DISTINCT ON (coalesce(m.duplicate_of, m.dep_id)) m.dep_id, m.geom
               FROM aim JOIN geo.mrds_commodity c ON c.counts AND c.name = ANY (aim.mrds_aliases) JOIN geo.mrds m USING (dep_id)
              WHERE NOT m.is_district ORDER BY coalesce(m.duplicate_of, m.dep_id), m.duplicate_of IS NOT NULL, m.dep_id
           )
           INSERT INTO app.cell_mrds (grid_level, cell_id, commodity_code, points, score)
           SELECT '${level}', cell_id, $1, n, ${scale('n', '(SELECT mrds_full FROM aim)')}
             FROM (SELECT s.${id} AS cell_id, count(*)::int AS n FROM point p JOIN ${table} s ON ${near('p.geom', 's.geom', '$2::float8')} GROUP BY s.${id}) AS x`,
          [code, km]
        )
      ).rowCount;
    }
  }
  await rebuildGround(db);
  return rows;
}

// The sections near a known deposit with a resource, for the map only: no score reads them. Call it in a transaction.
async function rebuildDepositPart(db) {
  await db.query('DELETE FROM app.section_deposit');
  await db.query(
    `INSERT INTO app.section_deposit (section_id, mineral_code, deposits)
     SELECT s.section_id, x.mineral_code, count(*)::int
       FROM geo.deposit d JOIN geo.deposit_mineral x ON x.deposit_id = d.id JOIN land.section s ON ${near('d.geom', 's.geom', '$1::float8')}
      WHERE d.has_resource GROUP BY 1, 2`,
    [Number(await getSetting(db, 'nearby_km'))]
  );
  await rebuildGround(db);
}

// The staking part. Call it in a transaction.
async function rebuildStakingPart(db) {
  const setting = async (key) => Number(await getSetting(db, key));
  const args = [
    await setting('activity_window_days'), await setting('nearby_km'), await setting('staking_full_weight'),
    await setting('tier_weight_large'), await setting('tier_weight_tracked'), await setting('tier_weight_untracked'),
    await setting('tier_weight_private'), await setting('tier_weight_unknown'),
  ];
  await db.query('DROP TABLE IF EXISTS pg_temp.recent_point');
  // One point per footprint: many claims share a quarter section. A placed claim is
  // shared out over the sections it is placed on. Mill and tunnel sites are not staking.
  await db.query(
    `CREATE TEMP TABLE recent_point AS
     WITH recent AS MATERIALIZED (
       SELECT c.serial_number, c.geom,
              CASE o.tier WHEN 'large' THEN $2::float8 WHEN 'tracked' THEN $3 WHEN 'untracked' THEN $4 WHEN 'private' THEN $5 ELSE $6 END AS weight
         FROM claims.claim c LEFT JOIN claims.claim_owner o USING (serial_number)
        WHERE c.is_open AND c.claim_type IN ('lode', 'placer')
          AND c.blm_created >= (${CLAIMS_DAY} - $1::int)::timestamp AT TIME ZONE 'UTC'
     ), placed AS (
       SELECT p.geom, r.weight, count(*) OVER (PARTITION BY p.serial_number) AS parts
         FROM recent r JOIN claims.claim_placement p USING (serial_number) WHERE r.geom IS NULL
     )
     SELECT ST_PointOnSurface(geom) AS geom, sum(weight) AS weight, count(*)::float8 AS claims FROM recent WHERE geom IS NOT NULL GROUP BY geom
     UNION ALL
     SELECT ST_PointOnSurface(geom), sum(weight / parts), sum(1.0 / parts) FROM placed GROUP BY geom`,
    [args[0], ...args.slice(3)]
  );
  await db.query('ANALYZE recent_point');
  await db.query('DELETE FROM app.cell_staking');
  for (const [level, { table, id }] of Object.entries(LEVELS)) {
    await db.query(
      `INSERT INTO app.cell_staking (grid_level, cell_id, claims, weighted, score)
       SELECT '${level}', cell_id, n, w, ${scale('w', '$2::float8')}
         FROM (SELECT s.${id} AS cell_id, sum(p.claims) AS n, sum(p.weight) AS w
                 FROM recent_point p JOIN ${table} s ON ${near('p.geom', 's.geom', '$1::float8')} GROUP BY s.${id}) AS x`,
      [args[1], args[2]]
    );
  }
  await db.query('DROP TABLE recent_point');
  await rebuildGround(db);
}

async function syncProspectivity(db, arcgis, { date = today() } = {}) {
  return recordSync(db, 'cell_prospectivity', async (source, runId, { finish }) => {
    const has = (await db.query('SELECT EXISTS (SELECT 1 FROM geo.mrds) AS mrds, EXISTS (SELECT 1 FROM land.township) AS grid')).rows[0];
    if (!has.grid) throw new Error('load the grid first: npm run sync -- grid');
    if (!has.mrds) throw new Error('load the mineral records first: npm run sync -- mrds');
    await requireInputs(db, PROSPECT_INPUTS);
    // The newer mineral records are not required: without one of them the score only rests on fewer records.
    const warnings = await staleInputs(db, [...PROSPECT_INPUTS, ...MINE_LISTS, 'usgs_deposits']);
    const result = await inTransaction(db, async () => {
      await rebuildDepositPart(db); // the grid may be another one
      await rebuildMrdsPart(db);
      await rebuildStakingPart(db);
      await db.query(
        `INSERT INTO app.township_score_history (scored_on, plss_id, staking)
         SELECT $1, t.plss_id, coalesce(k.score, 0)
           FROM land.township t
           LEFT JOIN app.cell_staking k ON k.grid_level = 'township' AND k.cell_id = t.plss_id
         ON CONFLICT (scored_on, plss_id) DO UPDATE SET staking = EXCLUDED.staking`,
        [date]
      );
      const t = (
        await db.query(
          `SELECT (SELECT count(*) FROM land.section)::int AS cells, (SELECT count(*) FROM app.cell_staking WHERE grid_level = 'section')::int AS staked,
                  (SELECT count(DISTINCT cell_id) FROM app.cell_mrds WHERE grid_level = 'section')::int AS mineral`
        )
      ).rows[0];
      const merged = {
        read: t.cells,
        message: 'Of ' + say(t.cells) + ' sections, ' + say(t.mineral) + ' have a matching mineral record nearby and ' + say(t.staked) + ' recent staking nearby.',
        warnings,
      };
      await db.query('ANALYZE app.cell_mrds');
      await db.query('ANALYZE app.cell_staking');
      await finish(merged);
      return merged;
    });
    await db.query('VACUUM (ANALYZE) app.cell_mrds').catch(() => {});
    await db.query('VACUUM (ANALYZE) app.cell_staking').catch(() => {});
    return result;
  });
}

// After tiers changed outside the Companies page: false when nothing has been scored yet, or a sync is running.
async function rescoreStaking(db) {
  return inTransaction(db, async () => {
    const scored = (await db.query("SELECT EXISTS (SELECT 1 FROM meta.sync_run WHERE source_code = 'cell_prospectivity' AND status IN ('ok', 'warning')) AS yes")).rows[0].yes;
    if (!scored || !(await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) return false;
    await rebuildStakingPart(db);
    await markChanged(db);
    return true;
  });
}

module.exports = { scoreLand, someSectionsSql, dropCells, scoredAgain, rescoreStaking, syncAvailability, syncProspectivity, rebuildMrdsPart, rebuildDepositPart, rebuildStakingPart, markChanged, near, scale, staleInputs, missingInputs, requireInputs, stateJobs, inParallel, LEVELS, GRID, LAND_INPUTS };
