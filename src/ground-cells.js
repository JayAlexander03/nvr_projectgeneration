// Ground to stake by 40-acre cell, for the Explorer zoomed in (owner, 26 December 2026).
//
// The cells of a township are copied from BLM the first time a good section of
// it is in view, and then kept (src/cells.js). Each cell is judged on its own:
// the mineral records there or nearby, counted as for a section, and what lies on it now.
'use strict';

const { getSetting } = require('./sync/run');
const { near, scale } = require('./sync/scores');
const { readFacts, requireLand, refuse } = require('./cells');
const { scoredAt } = require('./scores');
const { dataVersion, townshipName } = require('./tiles');

const MAX_SPAN = 1; // degrees of a view; zoomed in there are never this many
const MAX_TOWNSHIPS = 12; // of one view
const KEPT = 40; // judged townships held in memory
const AT_ONCE = 3; // queries that judge one township

const settings = async (db) => ({
  evidence: Number(await getSetting(db, 'ground_min_evidence')),
  open: Number(await getSetting(db, 'ground_min_open')),
  km: Number(await getSetting(db, 'nearby_km')),
});

// The mineral score of each cell of a township, per commodity: counted as in rebuildMrdsPart of
// src/sync/scores.js, from the edge of the cell. The margin holds every record in reach and its repeats.
async function readEvidence(db, plss, km) {
  const { rows } = await db.query(
    `WITH cell AS MATERIALIZED (SELECT qq_id, geom FROM land.quarter_quarter WHERE plss_id = $1),
     box AS MATERIALIZED (SELECT ST_Expand(ST_SetSRID(ST_Extent(geom)::geometry, 4326), 3 * $2::float8 / 80, 3 * $2::float8 / 111) AS b FROM cell),
     point AS MATERIALIZED (
       SELECT DISTINCT ON (a.code, coalesce(m.duplicate_of, m.dep_id)) a.code, a.mrds_full, m.geom
         FROM box JOIN geo.mrds m ON m.geom && box.b JOIN geo.mrds_commodity c USING (dep_id) JOIN app.commodity a ON c.counts AND c.name = ANY (a.mrds_aliases)
        WHERE NOT m.is_district ORDER BY a.code, coalesce(m.duplicate_of, m.dep_id), m.duplicate_of IS NOT NULL, m.dep_id)
     SELECT c.qq_id AS id, p.code, count(*)::int AS points, round(${scale('count(*)', 'p.mrds_full')}::numeric)::int AS score
       FROM point p JOIN cell c ON ${near('p.geom', 'c.geom', '$2::float8')} GROUP BY c.qq_id, p.code, p.mrds_full`,
    [plss, km]
  );
  const of = new Map();
  for (const r of rows) of.set(r.id, { ...of.get(r.id), [r.code]: { score: r.score, points: r.points } });
  return of;
}

// The commodities of the known deposits with a resource within reach of each cell of a township.
async function readDeposits(db, plss, km) {
  const { rows } = await db.query(
    `SELECT c.qq_id AS id, array_agg(DISTINCT m.mineral_code) AS codes
       FROM geo.deposit d JOIN geo.deposit_mineral m ON m.deposit_id = d.id JOIN land.quarter_quarter c ON ${near('d.geom', 'c.geom', '$2::float8')}
      WHERE d.has_resource AND c.plss_id = $1 GROUP BY c.qq_id`,
    [plss, km]
  );
  return new Map(rows.map((r) => [r.id, r.codes]));
}

function createGroundCells(pool, cells) {
  const kept = new Map(); // township -> the judged cells, for `version` of the data
  let version = null;
  let turn = Promise.resolve(); // one township is judged at a time, so that the other pages keep their share of the database

  async function requireScores() {
    const at = await scoredAt(pool);
    if (!at.prospectivity || !at.availability) throw refuse(409, 'The ground is not scored yet. Run a sync from Data health.');
    await requireLand(pool);
  }

  // The townships of a view that hold ground worth a closer look for a commodity: a section there with enough
  // evidence, or near a known deposit, and any open ground. The nearest to the middle come first. Nothing is copied yet.
  async function inView({ west, south, east, north, commodity }) {
    const box = [west, south, east, north];
    if (!box.every(Number.isFinite) || !(west < east) || !(south < north) || south < -90 || north > 90 || east - west > MAX_SPAN || north - south > MAX_SPAN) throw refuse(400, 'The view could not be read, or is too large.');
    const { evidence } = await settings(pool);
    const { rows } = await pool.query(
      `SELECT x.plss_id AS plss, coalesce((SELECT ${townshipName('t.label')} FROM land.township t WHERE t.plss_id = x.plss_id), x.plss_id) AS label,
              EXISTS (SELECT 1 FROM land.township_cells k WHERE k.plss_id = x.plss_id) AS stored
         FROM (SELECT s.plss_id, min(ST_Distance(s.geom, ST_Centroid(v.box))) AS away
                 FROM (SELECT ST_MakeEnvelope($1, $2, $3, $4, 4326) AS box) v
                 JOIN land.section s ON ST_Intersects(s.geom, v.box)
                 JOIN app.commodity_shown c ON c.code = $5 AND c.holding IN ('claim', 'depends')
                 JOIN app.cell_land l ON l.grid_level = 'section' AND l.cell_id = s.section_id AND CASE WHEN c.is_metal THEN l.avail_metal ELSE l.avail_nonmetal END > 0
                WHERE EXISTS (SELECT 1 FROM app.cell_mrds m WHERE m.grid_level = 'section' AND m.cell_id = s.section_id AND m.commodity_code = c.code AND round(m.score::numeric) >= $6)
                   OR EXISTS (SELECT 1 FROM app.section_deposit d WHERE d.section_id = s.section_id AND d.mineral_code = c.code)
                GROUP BY s.plss_id) x
        ORDER BY x.away, x.plss_id LIMIT ${MAX_TOWNSHIPS}`,
      [...box, String(commodity ?? ''), evidence]
    );
    return { townships: rows };
  }

  // The cells of one township, each judged for every commodity.
  async function read(plss) {
    if (typeof plss !== 'string' || (await pool.query('SELECT 1 FROM land.section WHERE plss_id = $1 LIMIT 1', [plss])).rowCount === 0) throw refuse(404, 'No sections are on record for that township.');
    await requireScores();
    const copied = await cells.ensure(plss);
    const mine = turn.then(() => judged(plss));
    turn = mine.catch(() => {});
    return { ...(await mine), copied };
  }

  async function judged(plss) {
    const now = await dataVersion(pool);
    if (now !== version) { version = now; kept.clear(); }
    if (!kept.has(plss)) {
      kept.set(plss, await judge(plss));
      if (kept.size > KEPT) kept.delete(kept.keys().next().value);
    }
    return kept.get(plss);
  }

  async function judge(plss) {
    const { evidence: least, open, km } = await settings(pool);
    const [stored, commodities, evidence, deposits] = await Promise.all([
      pool.query(
        `SELECT q.qq_id AS id, s.label AS section, q.label, q.is_approximate AS approximate, q.acres::float8 AS acres, ST_AsGeoJSON(q.geom, 6)::jsonb AS shape,
                coalesce((SELECT k.claims > 0 FROM app.cell_staking k WHERE k.grid_level = 'section' AND k.cell_id = q.section_id), false) AS staked,
                -- The quarter named for a claim without a shape is not sure, so it closes its whole section, as in the score of the section.
                (SELECT count(DISTINCT p.serial_number)::int FROM claims.claim_placement p JOIN claims.claim k USING (serial_number)
                  WHERE k.is_open AND p.section_id = q.section_id) AS placed
           FROM land.quarter_quarter q LEFT JOIN land.section s USING (section_id) WHERE q.plss_id = $1 ORDER BY q.section_id, q.qq_id`, [plss]),
      pool.query('SELECT code, is_metal, metals_doubt IS NOT NULL AS doubt FROM app.commodity_shown WHERE holding IN (\'claim\', \'depends\')'),
      readEvidence(pool, plss, km),
      readDeposits(pool, plss, km),
    ]);
    const ids = stored.rows.map((c) => c.id);
    const size = Math.max(1, Math.ceil(ids.length / AT_ONCE));
    const parts = await Promise.all(Array.from({ length: Math.ceil(ids.length / size) }, (_, i) => readFacts(pool, ids.slice(i * size, (i + 1) * size))));
    const facts = new Map(parts.flatMap((p) => [...p]));
    const percent = (share) => Math.round(share * 100);
    return {
      plss,
      approximate: stored.rows.filter((c) => c.approximate).length,
      cells: stored.rows.map((c) => {
        const f = facts.get(c.id);
        const found = evidence.get(c.id) ?? {};
        const ground = {};
        const byDeposit = {}; // the same, where the records are too few and only a known deposit nearby speaks for it
        for (const { code, is_metal: metal, doubt } of commodities.rows) {
          const state = metal ? f.metal : f.nonMetal;
          // A cell with an open claim on it cannot be picked for a candidate either, however little the claim covers.
          const enough = (found[code]?.score ?? 0) >= least;
          if (!(enough || deposits.get(c.id)?.includes(code)) || c.placed > 0 || state === 'claimed' || state === 'closed' || percent(metal ? f.avail_metal : f.avail_nonmetal) < open) continue;
          (enough ? ground : byDeposit)[code] = metal && doubt && percent(f.avail_nonmetal) < open ? 'doubt' : 'yes';
        }
        return {
          ...c, evidence: found, ground, byDeposit,
          state: { metal: f.metal, nonMetal: f.nonMetal }, open: { metal: percent(f.avail_metal), nonMetal: percent(f.avail_nonmetal) },
          claims: f.claims, unshown: f.unshown === null ? null : percent(f.unshown),
          shares: { private: percent(f.private), split: f.split === null ? null : percent(f.split), designation: percent(f.designation), withdrawn: percent(f.withdrawn), nonmetal: percent(f.nonmetal), study: percent(f.study), plat: percent(f.plat), platNonMetal: percent(f.plat_nonmetal), other: percent(Math.max(0, 1 - f.open - f.private)) },
        };
      }),
    };
  }

  return { inView, read };
}

module.exports = { createGroundCells, readEvidence };
