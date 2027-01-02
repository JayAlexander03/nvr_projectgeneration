// Ranked ground: what the Explorer opens on. See db/migrations/056_ranked_ground.sql for the tables.
//
//   evidence   what lies near each section, per commodity, as yes or no and never by grade (a rich deposit can show little at the surface)
//   open       the open ground of each section, cut around the active claims
//   closeness  how near the claims entered lately lie
//   blocks     open ground of one rank side by side, within a township, and the room it has for new claims
//
// A piece of the grid far larger than a section is ranked by squares of about a mile: app.section_square, db/migrations/071_section_squares.sql.
// The two rankings, by evidence and by closeness, are never mixed.
'use strict';

const { connect, inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const scores = require('./scores');
const { SOURCES: MINE_LISTS } = require('./mines');
const { OTHER_CODES } = require('./geochem');
const lands = require('./lands');
const { placeWaste } = require('./waste');
const { CLAIMS_DAY } = require('../claims-day');
const { applyPending } = require('../land-rules');

const { near, GRID } = scores;
const CLAIM_ACRES = 20.66; // a full lode claim, 1,500 by 600 feet
const PERIODS = [30, 90, 180, 365]; // days, as on the map
// Rank by closeness: touching (or within a shared boundary's error), then up to 1, 2.5 and 5 km.
const RINGS = [[50, 4], [1000, 3], [2500, 2], [5000, 1]];
const REACH = 5000; // metres
const RECORD_BITS = { producer: 1, past: 2, prospect: 4, occurrence: 8, plant: 16, unknown: 32 };
const SAMPLE_BITS = { rock: 64, soil: 128, sediment: 256, concentrate: 512 };
const DEPOSIT_BIT = 1024;
const WORKERS = 5;
const LEAST_ACRES = 0.5; // smaller pieces are where two maps do not line up
const FULL_FROM = 0.05; // with less than this share left, a quarter section counts as taken

const INPUTS = ['usgs_mrds', 'blm_claims_open', 'claims_on_grid', 'claim_owners', 'staking_groups', 'blm_plss'];
const say = (n) => Number(n).toLocaleString('en-US');

// Jobs [sql, args], several at a time, each on a connection of its own. Their results must go to unlogged stages:
// nothing they write is part of the caller's transaction.
async function together(db, jobs, onDone = async () => {}) {
  const left = [...jobs];
  const failures = [];
  const work = async () => {
    const worker = await connect({ database: db.database });
    try {
      await worker.query("SET work_mem = '64MB'");
      await worker.query('SET jit = off'); // it costs more than it saves on many short queries
      while (left.length > 0 && failures.length === 0) {
        for (const [sql, args] of left.shift()) await worker.query(sql, args);
        await onDone();
      }
    } catch (err) {
      failures.push(err);
    } finally {
      await worker.end().catch(() => {});
    }
  };
  await Promise.allSettled(Array.from({ length: Math.min(WORKERS, jobs.length) }, work));
  if (failures.length > 0) throw failures[0];
}

// ---------------------------------------------------------------- evidence

// Samples of commodity $1 that count, from place $3 on among those of their kind and method. A sample in which nothing was found never does.
function samplesSql(code) {
  const bit = `CASE medium WHEN 'rock' THEN ${SAMPLE_BITS.rock} WHEN 'soil' THEN ${SAMPLE_BITS.soil} ELSE ${SAMPLE_BITS.sediment} END`;
  const from = `SELECT ${bit} AS bit, geom FROM geo.sample WHERE NOT corner_only AND `;
  const found = { au: 'au > 0', ag: 'ag > 0', cu: 'cu > 0', ree: 'greatest(la, ce, y) > 0' }[code];
  if (found) return from + `${code}_rank >= $3::float8 AND ${found}`;
  // Fluorine has no stored place, so it is found here.
  if (code === 'f') {
    return `SELECT ${bit} AS bit, geom FROM geo.sample p JOIN (
              SELECT medium AS m, f_method AS w, percentile_disc($3::float8 / 100) WITHIN GROUP (ORDER BY greatest(f, 0)) AS least
                FROM geo.sample WHERE f IS NOT NULL GROUP BY 1, 2 HAVING count(*) >= 100) x ON x.m = p.medium AND x.w = p.f_method
             WHERE NOT corner_only AND f > 0 AND f >= x.least`;
  }
  const place = OTHER_CODES.indexOf(code) + 1;
  // Of these only the place is kept. "Less than" never stands above 50.
  return place > 0 ? from + `other_rank[${place}] >= $3::float8 AND other_rank[${place}] > 50` : null;
}

const evidenceSql = (code) => `
  INSERT INTO app.section_evidence_stage
  WITH record AS (
    SELECT DISTINCT ON (coalesce(m.duplicate_of, m.dep_id)) m.geom, geo.record_kind(m.dev_status) AS kind
      FROM app.commodity a JOIN geo.mrds_commodity c ON c.counts AND c.name = ANY (a.mrds_aliases) JOIN geo.mrds m USING (dep_id)
     WHERE a.code = $1 AND NOT m.is_district ORDER BY coalesce(m.duplicate_of, m.dep_id), m.duplicate_of IS NOT NULL, m.dep_id
  ), analysis AS (
    SELECT a.medium, a.geom, v.kind, coalesce(v.ppm, 0) AS ppm FROM geo.assay a JOIN geo.assay_value v ON v.assay_id = a.id WHERE v.mineral_code = $1 AND NOT a.repeats
  ), middle AS (
    SELECT medium, percentile_disc($3::float8 / 100) WITHIN GROUP (ORDER BY CASE WHEN kind IN ('value', 'more', 'range') THEN ppm ELSE 0 END) AS least FROM analysis GROUP BY 1
  ), point AS MATERIALIZED (
    SELECT CASE kind ${Object.entries(RECORD_BITS).map(([kind, bit]) => `WHEN '${kind}' THEN ${bit}`).join(' ')} END AS bit, geom FROM record
    UNION SELECT CASE a.medium ${Object.entries(SAMPLE_BITS).map(([m, bit]) => `WHEN '${m}' THEN ${bit}`).join(' ')} END, a.geom
            FROM analysis a JOIN middle USING (medium) WHERE a.kind IN ('value', 'more', 'range') AND a.ppm > 0 AND a.ppm >= middle.least
    UNION SELECT ${DEPOSIT_BIT}, d.geom FROM geo.deposit d JOIN geo.deposit_mineral x ON x.deposit_id = d.id WHERE x.mineral_code = $1
    ${samplesSql(code) ? 'UNION ' + samplesSql(code) : ''}
  )
  SELECT x.id, $1, bit_or(x.bit) FROM (
    SELECT s.section_id AS id, p.bit FROM point p JOIN land.section s ON ${near('p.geom', 's.geom', '$2::float8')} WHERE p.geom IS NOT NULL
    UNION ALL SELECT s.section_id, p.bit FROM point p JOIN app.section_square s ON ${near('p.geom', 's.geom', '$2::float8')} WHERE p.geom IS NOT NULL) x
   WHERE x.id NOT IN (SELECT cut_from FROM app.section_square) GROUP BY 1`;

// For the commodities given, or every one on show. The stage is not part of a transaction, so one rebuild at a time: the caller holds the sync lock.
async function stageEvidence(db, codes = null) {
  const wanted = codes ?? (await db.query('SELECT code FROM app.commodity_shown')).rows.map((r) => r.code);
  const args = [Number(await getSetting(db, 'evidence_km')), Number(await getSetting(db, 'evidence_min_rank'))];
  await db.query('TRUNCATE app.section_evidence_stage');
  await together(db, wanted.map((code) => [[evidenceSql(code), [code, ...args]]]));
  return wanted;
}

// Call it in a transaction, after stageEvidence.
async function storeEvidence(db, codes) {
  await db.query('DELETE FROM app.section_evidence WHERE commodity_code = ANY ($1) OR commodity_code NOT IN (SELECT code FROM app.commodity_shown)', [codes]);
  await db.query('INSERT INTO app.section_evidence SELECT * FROM app.section_evidence_stage WHERE commodity_code = ANY ($1)', [codes]);
}

// A commodity just added is not committed yet, so another connection would not see it.
async function rebuildEvidence(db, codes) {
  const args = [Number(await getSetting(db, 'evidence_km')), Number(await getSetting(db, 'evidence_min_rank'))];
  await db.query('DELETE FROM app.section_evidence_stage');
  for (const code of codes) await db.query(evidenceSql(code), [code, ...args]);
  await storeEvidence(db, codes);
}

// ------------------------------------------------------------- open ground

const minus = (a, b) => `CASE WHEN ${a} IS NULL OR ${b} IS NULL THEN ${a} ELSE ST_CollectionExtract(ST_Difference(${a}, ${b}, ${GRID}), 3) END`;
const both = (a, b) => `ST_CollectionExtract(ST_Intersection(${a}, ${b}, ${GRID}), 3)`;
const joined = (x, where) => `ST_CollectionExtract(ST_Union(${x}, ${GRID}) FILTER (WHERE ${where}), 3)`;
// Without the slivers.
const clean = (g) => `(SELECT ST_Multi(ST_Collect(d.geom)) FROM ST_Dump(${g}) d WHERE ST_Area(d.geom) >= ${LEAST_ACRES} * acre)`;
const EXACT = `(SELECT value::float8 FROM meta.setting WHERE key = 'claim_exact_ratio')`;
const isExact = (c) => `ST_Area(${c}.geom::geography) <= ${EXACT} * 4046.8564224 * claims.acres_taken(${c}.claim_type, ${c}.acres)`;

// What opens or closes ground; `from` and `at` say which of it is looked at. Withdrawals can be very large outlines.
const pieces = (from, at, withdrawn) => `
    SELECT 'open' AS kind, f.geom FROM land.surface f${from} WHERE f.land_class = 'open' AND ${at('f')}
    UNION ALL SELECT 'shut', d.geom FROM land.designation d${from} WHERE d.closes_land AND ${at('d')}
    UNION ALL SELECT CASE WHEN w.effect = 'closes_nonmetallic' THEN 'nonmetal' ELSE 'shut' END, ${withdrawn}
                FROM land.withdrawal w${from} WHERE w.is_current AND w.effect IS DISTINCT FROM 'open' AND ${at('w')}`;
const claimsAt = (from, at) => `SELECT c.geom, ${isExact('c')} AS exact, claims.acres_taken(c.claim_type, c.acres) AS takes FROM claims.claim c${from} WHERE c.is_open AND ${at}`;
// The two ways to find them. Whole areas: all within the box around the sections at once, then joined to them without an index, so a few thousand sections at a time.
const TOGETHER = {
  before: `, box AS MATERIALIZED (SELECT ST_Expand(ST_Envelope(ST_Extent(geom)), 0.01) AS b FROM sec
  ), pieces AS MATERIALIZED (${pieces(', box', (x) => x + '.geom && box.b', 'ST_Subdivide(w.geom, 256)')}
  ), claim AS MATERIALIZED (
    -- Many claims share the shape of a quarter section.
    SELECT geom, bool_or(exact) AS exact, sum(takes) AS takes, ST_Area(geom) AS area FROM (${claimsAt(', box', 'c.geom && box.b')}) x GROUP BY geom
  )`,
  land: 'pieces p JOIN sec s ON ST_Intersects(s.geom, p.geom)', claims: 'claim c JOIN base b ON ST_Intersects(c.geom, b.geom)',
};
// Sections lying apart, as in the sample of a preview: each finds its own by the index.
const APART = {
  before: '', land: `sec s CROSS JOIN LATERAL (${pieces('', (x) => `ST_Intersects(${x}.geom, s.geom)`, 'w.geom')}) p`,
  claims: `base b CROSS JOIN LATERAL (SELECT geom, bool_or(exact) AS exact, sum(takes) AS takes, ST_Area(geom) AS area FROM (${claimsAt('', 'ST_Intersects(c.geom, b.geom)')}) x GROUP BY geom) c`,
};

// The sections in $2, all of state $1. `takes` is what the claims of one shape use up. A true outline closes its ground;
// of a quarter section that BLM only names, the claims leave what they do not use, wherever in it they lie.
const openSql = (found) => `
  WITH sec AS MATERIALIZED (
    SELECT section_id, geom, ST_Area(geom) AS area, 4046.8564224 / (111195.0 ^ 2 * cos(radians(ST_Y(ST_Centroid(geom))))) AS acre,
           coalesce(cut_from, section_id) AS named, share
      FROM app.ranked_section WHERE section_id = ANY ($2) AND ST_Area(geom) > 0
  )${found.before}, land AS MATERIALIZED (
    SELECT section_id, ${joined('g', "kind = 'open'")} AS open_g, ${joined('g', "kind = 'shut'")} AS shut_g, ${joined('g', "kind = 'nonmetal'")} AS nonmetal_g
      FROM (SELECT s.section_id, p.kind, CASE WHEN ST_Covers(p.geom, s.geom) THEN s.geom ELSE ${both('p.geom', 's.geom')} END AS g
              FROM ${found.land} OFFSET 0) x WHERE NOT ST_IsEmpty(g) GROUP BY 1
  ), base AS MATERIALIZED (
    SELECT * FROM (SELECT s.section_id, s.named, s.share, s.geom, s.acre, ${minus('l.open_g', 'l.shut_g')} AS g, l.nonmetal_g FROM land l JOIN sec s USING (section_id) WHERE l.open_g IS NOT NULL) x WHERE NOT ST_IsEmpty(g)
  ), cut AS MATERIALIZED (
    SELECT b.section_id, c.exact, c.takes / nullif(c.area, 0) AS per_area, ${both('c.geom', 'b.geom')} AS g FROM ${found.claims}
    UNION ALL
    -- A claim without a shape lies somewhere in the sections named for it: the quarter given for it is not sure. Each square of a section takes its share.
    SELECT b.section_id, false, max(b.share) * sum(claims.acres_taken(c.claim_type, c.acres) / n.parts) / nullif(max(ST_Area(b.geom)), 0), b.geom
      FROM base b JOIN claims.claim_placement p ON p.section_id = b.named JOIN claims.claim c ON c.serial_number = p.serial_number AND c.is_open AND c.geom IS NULL
      JOIN LATERAL (SELECT count(*) AS parts FROM claims.claim_placement o WHERE o.serial_number = p.serial_number) n ON true GROUP BY b.section_id, b.geom
  ), taken AS MATERIALIZED (
    SELECT section_id, ${joined('g', 'exact')} AS exact_g, ${joined('g', 'NOT exact')} AS named_g FROM cut WHERE NOT ST_IsEmpty(g) GROUP BY 1
  ), quarter AS MATERIALIZED (
    SELECT t.section_id, b.acre, t.exact_g, ${both('t.named_g', 'q.box')} AS g, q.box
      FROM taken t JOIN base b USING (section_id) CROSS JOIN LATERAL (
        SELECT ST_MakeEnvelope(x0 + i * w, y0 + j * h, x0 + (i + 1) * w, y0 + (j + 1) * h, 4326) AS box
          FROM (SELECT ST_XMin(b.geom) AS x0, ST_YMin(b.geom) AS y0, (ST_XMax(b.geom) - ST_XMin(b.geom)) / 2 AS w, (ST_YMax(b.geom) - ST_YMin(b.geom)) / 2 AS h) e,
               generate_series(0, 1) i, generate_series(0, 1) j) q
     WHERE t.named_g IS NOT NULL AND ST_Intersects(t.named_g, q.box)
  ), filled AS MATERIALIZED (
    SELECT q.section_id, q.rest, greatest(0, 1 - used / nullif(ST_Area(q.rest) / q.acre, 0)) AS spare
      FROM (SELECT x.*, (SELECT sum(c.per_area * ST_Area(${both('c.g', 'x.box')})) FROM cut c WHERE c.section_id = x.section_id AND NOT c.exact AND ST_Intersects(c.g, x.box)) AS used
              FROM (SELECT section_id, acre, box, ${minus('g', 'exact_g')} AS rest FROM quarter WHERE NOT ST_IsEmpty(g)) x) q WHERE NOT ST_IsEmpty(q.rest)
  ), partly AS (
    -- Pieces of quarters side by side, each with its own share left.
    SELECT b.section_id, b.acre, ST_Union(p.g, ${GRID}) AS g, sum(ST_Area(p.g) * p.spare) / b.acre AS acres,
           sum(p.spare * ST_Area(${minus('p.g', 'b.nonmetal_g')})) / b.acre AS acres_nm, b.nonmetal_g
      FROM (SELECT f.section_id, f.spare, ${both('b.g', 'f.rest')} AS g FROM filled f JOIN base b USING (section_id) WHERE f.spare >= ${FULL_FROM}) p
      JOIN base b USING (section_id) WHERE NOT ST_IsEmpty(p.g) GROUP BY b.section_id, b.acre, b.nonmetal_g
  ), free AS (
    SELECT b.section_id, b.acre, ${minus(minus('b.g', 't.exact_g'), 't.named_g')} AS g, b.nonmetal_g FROM base b LEFT JOIN taken t USING (section_id)
  ), found AS (
    SELECT section_id, 'free' AS part, acre, ${clean('g')} AS g, NULL::float8 AS acres, NULL::float8 AS acres_nm, nonmetal_g FROM free
    UNION ALL SELECT section_id, 'partly', acre, ${clean('g')}, acres, acres_nm, nonmetal_g FROM partly
  ), shown AS MATERIALIZED (
    SELECT f.*, CASE WHEN nonmetal_g IS NULL OR NOT ST_Intersects(g, nonmetal_g) THEN g ELSE ${clean(minus('g', 'nonmetal_g'))} END AS nm FROM found f WHERE g IS NOT NULL
  )
  SELECT section_id, part, $1, coalesce(acres, ST_Area(g) / acre), coalesce(acres_nm, ST_Area(nm) / acre, 0), ST_Area(g) / acre, g, CASE WHEN ST_Area(nm) < 0.999 * ST_Area(g) THEN nm END FROM shown`;
const OPEN = 'INSERT INTO app.section_open_stage' + openSql(TOGETHER);
// The same for sections wherever they are, as rows (section_id, part, state, acres, acres_nm, ...): $1 is given back as their state.
const openApartSql = openSql(APART);

// Side by side along at least about 50 metres: a shared corner does not join two pieces of ground. The townships are looked up first: left to
// itself the planner can compare every piece of a state with every other.
const LINK = `
  INSERT INTO app.section_link_stage
  WITH piece AS MATERIALIZED (SELECT o.section_id, o.part, o.geom, s.plss_id FROM app.section_open_stage o JOIN app.ranked_section s USING (section_id) WHERE o.state = $1)
  SELECT x.part, x.a, x.b, $1 FROM (
    SELECT p.part, p.section_id AS a, q.section_id AS b, p.geom AS g, q.geom AS h
      FROM piece p JOIN piece q ON q.plss_id = p.plss_id AND q.part = p.part AND q.section_id > p.section_id
     WHERE ST_Expand(p.geom, 0.0002) && q.geom) x
   WHERE greatest(least(ST_XMax(g), ST_XMax(h)) - greatest(ST_XMin(g), ST_XMin(h)), least(ST_YMax(g), ST_YMax(h)) - greatest(ST_YMin(g), ST_YMin(h))) > 0.0005
     AND ST_DWithin(g, h, 0.0002)`;

async function stageOpen(db, states = null, onDone = async () => {}) {
  const wanted = (await db.query("SELECT state FROM land.section WHERE $1::text[] IS NULL OR state = ANY ($1) GROUP BY state ORDER BY state = 'NV' DESC, count(*) DESC", [states])).rows.map((r) => r.state);
  await db.query('TRUNCATE app.section_open_stage, app.section_link_stage');
  const areas = (await db.query(
    `SELECT state, array_agg(section_id) AS ids FROM app.ranked_section WHERE state = ANY ($1) AND section_id NOT IN (SELECT cut_from FROM app.section_square) GROUP BY state, floor(ST_XMin(geom)), floor(2 * ST_YMin(geom)) ORDER BY state = 'NV' DESC, count(*) DESC`, [wanted])).rows;
  let done = 0;
  await together(db, areas.map((a) => [[OPEN, [a.state, a.ids]]]), async () => { done += 1; await onDone(done, areas.length); });
  await db.query('ANALYZE app.section_open_stage');
  await together(db, [...await lands.landJobs(db, wanted), ...wanted.map((state) => [[LINK, [state]]])]);
  return wanted;
}

// Call it in a transaction.
async function storeOpen(db, states) {
  // Room to hold the ids of all sections in memory. Without it, after a setting changed one state, each stored piece of the
  // others is compared with a million sections one by one, here and in storeLands, for hours.
  await db.query("SET LOCAL work_mem = '256MB'");
  await db.query('DELETE FROM app.section_open WHERE state = ANY ($1) OR section_id NOT IN (SELECT section_id FROM app.ranked_section)', [states]);
  await db.query('DELETE FROM app.section_link WHERE state = ANY ($1)', [states]);
  await db.query('INSERT INTO app.section_open SELECT * FROM app.section_open_stage');
  await db.query('INSERT INTO app.section_link SELECT * FROM app.section_link_stage ON CONFLICT DO NOTHING');
  await lands.storeLands(db, states);
  await placeWaste(db, states);
}

// --------------------------------------------------------------- closeness

// The claims that make ground "near new claims", with the periods they count for: those of a staking of several claims, or of a tracked
// company, by the rule of the Activity page. A claim on its own says little (owner, 2 January 2027). The stakings are those of the
// map for that period: the touching claims of one holder (src/sync/staking-groups.js), which says what "entered in the last ... days" is.
const COUNTED = `(SELECT n.serial_number, array_agg(g.days) AS days
    FROM app.staking_group g LEFT JOIN claims.company sc ON sc.id = g.company_id CROSS JOIN LATERAL unnest(g.serials) AS n (serial_number)
   WHERE sc.is_tracked OR cardinality(g.serials) >= (SELECT value::int FROM meta.setting WHERE key = 'activity_least_claims') GROUP BY 1)`;
// Distances are measured on a map that is true to within a hundredth (EPSG:5070). Call it in a transaction.
// `claimantIds`: only the ground in reach of their recent claims.
// `serials`: only around those claims, after an edit of them. `regrouped`: also around these, whose stakings the edit made, split or joined:
// with them a small one can start or stop to count.
async function rebuildClose(db, claimantIds = null, serials = null, regrouped = []) {
  const scope = serials ?? claimantIds;
  // After an edit of a company the rest keeps its day, so its ground does too.
  const { day } = (await db.query(`SELECT coalesce(${scope === null ? 'NULL' : '(SELECT as_of FROM app.close_state)'}, ${CLAIMS_DAY})::text AS day`)).rows[0];
  const w = {};
  for (const tier of ['large', 'tracked', 'untracked', 'private', 'unknown']) w[tier] = Number(await getSetting(db, 'tier_weight_' + tier));
  await db.query('DROP TABLE IF EXISTS pg_temp.lately, pg_temp.ground');
  // Newer claims weigh up to twice as much as those at the end of the period.
  const counted = (d, value) => `coalesce(sum(${value} * (1 - 0.5 * least(age, ${d}) / ${d}.0)) FILTER (WHERE ${d} = ANY (days)), 0)::float8`;
  await db.query(
    `CREATE TEMP TABLE lately AS WITH counted AS MATERIALIZED ${COUNTED}
     SELECT ST_Transform(geom, 5070) AS g, ${PERIODS.map((d) => `coalesce(sum(1.0 / parts) FILTER (WHERE ${d} = ANY (days)), 0)::float8 AS n${d}, ${counted(d, 'weight / parts')} AS w${d}`).join(', ')}
       FROM (SELECT k.days, coalesce(c.geom, p.geom) AS geom, CASE WHEN c.geom IS NULL THEN count(*) OVER (PARTITION BY c.serial_number) ELSE 1 END AS parts,
                    greatest(0, $6::date - (c.blm_created AT TIME ZONE 'UTC')::date) AS age,
                    CASE o.tier WHEN 'large' THEN $1::float8 WHEN 'tracked' THEN $2 WHEN 'untracked' THEN $3 WHEN 'private' THEN $4 ELSE $5 END AS weight
               FROM counted k JOIN claims.claim c USING (serial_number) LEFT JOIN claims.claim_owner o USING (serial_number) LEFT JOIN claims.claim_placement p ON c.geom IS NULL AND p.serial_number = c.serial_number
              WHERE c.is_open AND c.claim_type IN ('lode', 'placer')) x
      WHERE geom IS NOT NULL GROUP BY geom`,
    [w.large, w.tracked, w.untracked, w.private, w.unknown, day]
  );
  await db.query('CREATE INDEX ON lately USING gist (g)');
  await db.query('ANALYZE lately');
  if (scope === null) await db.query('CREATE TEMP TABLE ground AS SELECT section_id, part, ST_Transform(geom, 5070) AS g FROM app.section_open');
  else {
    await db.query(
      `CREATE TEMP TABLE ground AS
       WITH theirs AS MATERIALIZED (
         SELECT DISTINCT ST_Transform(coalesce(c.geom, p.geom), 5070) AS g FROM claims.claim c
           LEFT JOIN claims.claim_placement p ON c.geom IS NULL AND p.serial_number = c.serial_number
          WHERE (${serials ? 'c.serial_number = ANY ($1)' : 'c.serial_number IN (SELECT serial_number FROM claims.claim_holder WHERE claimant_id = ANY ($1))'} OR c.serial_number = ANY ($4)) AND c.is_open AND c.blm_created >= ($3::date - $2::int)::timestamp AT TIME ZONE 'UTC' AND coalesce(c.geom, p.geom) IS NOT NULL)
       SELECT DISTINCT ON (o.section_id, o.part) o.section_id, o.part, ST_Transform(o.geom, 5070) AS g
         FROM theirs t JOIN app.section_open o ON o.geom && ST_Transform(ST_Expand(t.g, ${REACH + 500}), 4326)`,
      [scope, Math.max(...PERIODS), day, regrouped]
    );
  }
  await db.query('DELETE FROM app.section_close k USING ground g WHERE k.section_id = g.section_id AND k.part = g.part');
  if (scope === null) {
    await db.query('DELETE FROM app.section_close');
    await db.query('INSERT INTO app.close_state (as_of) VALUES ($1) ON CONFLICT (one) DO UPDATE SET as_of = EXCLUDED.as_of', [day]);
  }
  await db.query(
    `INSERT INTO app.section_close (section_id, part, days, metres, claims, weight)
     SELECT x.section_id, x.part, d.days, d.metres, d.claims, d.weight FROM (
       SELECT o.section_id, o.part, ${PERIODS.map((d) => `min(away) FILTER (WHERE n${d} > 0) AS m${d}, sum(n${d}) AS n${d}, sum(w${d} * (1 - away / ${REACH}.0)) AS w${d}`).join(', ')}
         FROM ground o JOIN lately l ON ST_DWithin(o.g, l.g, ${REACH}) CROSS JOIN LATERAL (SELECT ST_Distance(o.g, l.g) AS away) z GROUP BY 1, 2) x
       CROSS JOIN LATERAL (VALUES ${PERIODS.map((d) => `(${d}, m${d}, n${d}, w${d})`).join(', ')}) AS d (days, metres, claims, weight) WHERE d.metres IS NOT NULL`
  );
  await db.query('DROP TABLE lately, ground');
}

// ------------------------------------------------------------------ blocks

// How the settings read the facts: which kinds agree, and whether only carried samples speak.
async function reading(db) {
  const role = {};
  for (const medium of Object.keys(SAMPLE_BITS)) role[medium] = await getSetting(db, 'evidence_' + medium);
  const bits = (value) => Object.keys(role).filter((m) => role[m] === value).reduce((sum, m) => sum | SAMPLE_BITS[m], 0);
  const kinds = (await getSetting(db, 'evidence_records')).split(',').map((s) => s.trim());
  const records = kinds.reduce((sum, k) => sum | (RECORD_BITS[k] ?? 0), 0);
  return { records, evidence: bits('evidence'), support: bits('support') };
}

// Null: nothing the settings count. rank 0: only samples that count as support.
function judge(facts, r) {
  const record = (facts & r.records) !== 0;
  const deposit = (facts & DEPOSIT_BIT) !== 0;
  const direct = (facts & r.evidence) !== 0;
  const support = (facts & r.support) !== 0;
  if (!record && !deposit && !direct && !support) return null;
  const geochem = direct || (support && (record || deposit));
  return { rank: Number(record) + Number(deposit) + Number(geochem), record, deposit, geochem, direct, support };
}

const ringOf = (metres) => RINGS.find(([most]) => metres <= most)?.[1] ?? 0;
// The same in SQL, for the metres `m`.
const RING = (m) => `CASE ${RINGS.map(([most, ring]) => `WHEN ${m} <= ${most} THEN ${ring}`).join(' ')} ELSE 0 END`;
const STRONG = 10; // the summed weight from which recent staking is drawn darker within its ring

// Joins the pieces of one rank: `rank(i)` of piece i, or null; `acres(i)` its room. Returns the room of the block of each piece.
function joinBlocks(size, links, rank, acres) {
  const parent = new Int32Array(size);
  const total = new Float64Array(size);
  for (let i = 0; i < size; i += 1) { parent[i] = i; total[i] = rank[i] < 0 ? 0 : acres[i]; }
  const find = (i) => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    while (parent[i] !== root) { const next = parent[i]; parent[i] = root; i = next; }
    return root;
  };
  for (let k = 0; k < links.length; k += 2) {
    const [a, b] = [links[k], links[k + 1]];
    if (rank[a] < 0 || rank[a] !== rank[b]) continue;
    const [x, y] = [find(a), find(b)];
    if (x !== y) { parent[y] = x; total[x] += total[y]; }
  }
  return (i) => Math.floor(total[find(i)] / CLAIM_ACRES + 1e-6);
}

// The blocks of both rankings, from what is stored. Call it in a transaction.
async function rebuildBlocks(db) {
  const pieces = (await db.query('SELECT o.section_id, o.part, o.acres, o.acres_nm, s.plss_id FROM app.section_open o JOIN app.ranked_section s USING (section_id)')).rows;
  const at = new Map(pieces.map((p, i) => [p.part + p.section_id, i]));
  const links = [];
  for (const { part, a, b } of (await db.query('SELECT part, a, b FROM app.section_link')).rows) {
    const [x, y] = [at.get(part + a), at.get(part + b)];
    if (x !== undefined && y !== undefined) links.push(x, y);
  }
  const metal = Float64Array.from(pieces, (p) => p.acres);
  const other = Float64Array.from(pieces, (p) => p.acres_nm);
  const found = pieces.map(() => ({}));
  const townships = new Map();
  const townshipOf = (id) => townships.get(id) ?? townships.set(id, {}).get(id);
  const tally = (i, key, rank, room) => {
    const t = townshipOf(pieces[i].plss_id);
    t['t_' + key + '_' + rank] = Math.max(t['t_' + key + '_' + rank] ?? 0, room);
    t['n_' + key + '_' + rank] = (t['n_' + key + '_' + rank] ?? 0) + 1;
  };

  const rules = await reading(db);
  await db.query('DELETE FROM app.evidence_reading');
  await db.query('INSERT INTO app.evidence_reading VALUES ($1, $2, $3)', [rules.records, rules.evidence, rules.support]);
  const commodities = (await db.query("SELECT code, is_metal FROM app.commodity_shown WHERE holding IN ('claim', 'depends') ORDER BY code")).rows;
  const counts = {};
  for (const { code, is_metal: isMetal } of commodities) {
    const acres = isMetal ? metal : other;
    const rank = new Int8Array(pieces.length).fill(-1);
    for (const e of (await db.query('SELECT e.section_id, e.facts, s.plss_id FROM app.section_evidence e JOIN app.ranked_section s USING (section_id) WHERE commodity_code = $1', [code])).rows) {
      const judged = judge(e.facts, rules);
      if (!judged) continue;
      // Of the whole township, open or not, for the view that shows closed ground too.
      const t = townshipOf(e.plss_id);
      t['a_' + code] = Math.max(t['a_' + code] ?? 0, judged.rank);
      for (const part of ['free', 'partly']) {
        const i = at.get(part + e.section_id);
        if (i !== undefined && acres[i] > 0) rank[i] = judged.rank;
      }
    }
    const room = joinBlocks(pieces.length, links, rank, acres);
    counts[code] = 0;
    for (let i = 0; i < pieces.length; i += 1) {
      if (rank[i] < 0) continue;
      const n = room(i);
      if (n < 1) continue;
      found[i]['l_' + code] = rank[i];
      found[i]['r_' + code] = n;
      if (rank[i] > 0) counts[code] += 1;
      tally(i, code, rank[i], n);
    }
  }

  const close = (await db.query('SELECT section_id, part, days, metres, weight FROM app.section_close')).rows;
  for (const days of PERIODS) {
    const rank = new Int8Array(pieces.length).fill(-1);
    const strong = new Uint8Array(pieces.length);
    for (const c of close) {
      const i = at.get(c.part + c.section_id);
      if (c.days !== days || i === undefined) continue;
      const ring = ringOf(c.metres);
      if (ring > 0) { rank[i] = ring; strong[i] = c.weight >= STRONG ? 1 : 0; }
    }
    const [room, roomOther] = [joinBlocks(pieces.length, links, rank, metal), joinBlocks(pieces.length, links, rank.map((r, i) => (other[i] > 0 ? r : -1)), other)];
    for (let i = 0; i < pieces.length; i += 1) {
      if (rank[i] < 0) continue;
      const [n, m] = [metal[i] > 0 ? room(i) : 0, other[i] > 0 ? roomOther(i) : 0];
      if (n < 1) continue;
      Object.assign(found[i], { ['c' + days]: rank[i], ['q' + days]: n, ['s' + days]: strong[i] });
      if (m !== n) found[i]['qn' + days] = m;
      tally(i, 'c' + days, rank[i], n);
      if (m >= 1) tally(i, 'm' + days, rank[i], m);
    }
  }

  await db.query('DELETE FROM app.section_target');
  await db.query('DELETE FROM app.township_target');
  const rows = [];
  found.forEach((f, i) => { if (Object.keys(f).length > 0) rows.push([pieces[i].section_id, pieces[i].part, JSON.stringify(f)]); });
  for (let i = 0; i < rows.length; i += 20000) {
    const some = rows.slice(i, i + 20000);
    await db.query('INSERT INTO app.section_target SELECT * FROM unnest($1::text[], $2::text[], $3::jsonb[])', [0, 1, 2].map((k) => some.map((r) => r[k])));
  }
  const places = [...townships].filter(([id]) => id !== null);
  await db.query('INSERT INTO app.township_target SELECT * FROM unnest($1::text[], $2::jsonb[])', [places.map(([id]) => id), places.map(([, f]) => JSON.stringify(f))]);
  return { sections: new Set(rows.map((r) => r[0])).size, counts };
}

const isBuilt = async (db) => (await db.query("SELECT EXISTS (SELECT 1 FROM meta.sync_run WHERE source_code = 'cell_targets' AND status IN ('ok', 'warning')) AS yes")).rows[0].yes;

const syncTargets = (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, 'cell_targets', async (source, runId, { finish, progress }) => {
  await scores.requireInputs(db, [...new Set([...INPUTS, ...scores.LAND_INPUTS])]);
  await applyPending(db);
  await db.query('SELECT app.cut_sections()');
  const codes = await stageEvidence(db);
  const states = await stageOpen(db, null, async (done, total) => { onProgress(done, total); await progress(done, total); });
  const warnings = await scores.staleInputs(db, [...INPUTS, ...MINE_LISTS, 'mine_repeats', 'usgs_geochem', 'usgs_deposits', 'assays_emri', 'assays_nm', 'assays_or', ...scores.LAND_INPUTS]);
  const result = await inTransaction(db, async () => {
    await storeEvidence(db, codes);
    await storeOpen(db, states);
    for (const t of ['section_evidence', 'section_open', 'section_link']) await db.query('ANALYZE app.' + t);
    await rebuildClose(db);
    const { sections, counts } = await rebuildBlocks(db);
    const names = (await db.query('SELECT code, name FROM app.commodity_shown WHERE followed ORDER BY priority')).rows;
    const merged = {
      read: sections,
      message: 'Open ground with evidence, in sections: ' + (names.filter((c) => counts[c.code] !== undefined).map((c) => c.name.toLowerCase() + ' ' + say(counts[c.code])).join(', ') || 'none') + '.',
      warnings,
    };
    await scores.scoredAgain(db, 'land_states', null);
    await finish(merged);
    return merged;
  });
  await db.query('TRUNCATE ' + ['section_evidence_stage', 'section_open_stage', 'section_link_stage', ...lands.STAGES].map((t) => 'app.' + t).join(', ')).catch(() => {});
  for (const t of ['section_square', 'section_evidence', 'section_open', 'section_link', 'section_close', 'section_target', 'township_target', ...lands.TABLES]) await db.query('VACUUM (ANALYZE) app.' + t).catch(() => {});
  return result;
});

// After an edit of a company, once its stakings are grouped again: its size weighs in the closeness, and a tracked one always counts.
async function followClaims(db, claimantIds = null, serials = null, regrouped = []) {
  if (!(await isBuilt(db))) return;
  await rebuildClose(db, claimantIds, serials, regrouped);
  await rebuildBlocks(db);
}

// After a setting of the Rules page changed the land of some states. Nothing before the first full run.
async function followLand(db, states) {
  if (!(await isBuilt(db))) return;
  // Before its first run, all of them: half a map would show the other states as closed.
  const done = await stageOpen(db, (await lands.isBuilt(db)) ? states : null);
  await inTransaction(db, async () => {
    await storeOpen(db, done);
    await rebuildClose(db);
    await rebuildBlocks(db);
  });
}

module.exports = { COUNTED, openApartSql, LEAST_ACRES, syncTargets, followLand, followClaims, rebuildEvidence, stageEvidence, storeEvidence, samplesSql, stageOpen, storeOpen, rebuildClose, rebuildBlocks, isBuilt, reading, judge, isExact, EXACT, joinBlocks, ringOf, RING, RINGS, PERIODS, CLAIM_ACRES, RECORD_BITS, SAMPLE_BITS, DEPOSIT_BIT, FULL_FROM };
