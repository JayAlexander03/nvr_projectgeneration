// Reading the scores, and the Commodities page: priority, weights and the MRDS
// names that count for each commodity. The parts are worked out by
// src/sync/scores.js; the two are blended here, so an edited weight counts at once.
'use strict';

const { LOCK_KEY, getSetting } = require('./sync/run');
const { rebuildMrdsPart, markChanged } = require('./sync/scores');

const refuse = (status, message) => Object.assign(new Error(message), { status });

// Prospectivity, 0 to 100: `c` is an app.commodity row, `m` a cell_mrds row, `k` a cell_staking row, either missing.
const PROSPECTIVITY = '(c.w_mrds * coalesce(m.score, 0) + c.w_staking * coalesce(k.score, 0))::float8';

// Joins what PROSPECTIVITY needs for the cell `id` of `level`, after `app.commodity c`.
const scoreJoins = (level, id) => `
  LEFT JOIN app.cell_mrds m ON m.grid_level = '${level}' AND m.cell_id = ${id} AND m.commodity_code = c.code
  LEFT JOIN app.cell_staking k ON k.grid_level = '${level}' AND k.cell_id = ${id}`;

// Whether mineral record `m` counts for commodity `c`: not a district summary, not one that is only shown
// (geo.mrds_commodity.why_not), and of the records of one mine only the first that has the commodity.
const countsFor = (m, c) => `(NOT ${m}.is_district
  AND EXISTS (SELECT 1 FROM geo.mrds_commodity x WHERE x.dep_id = ${m}.dep_id AND x.counts AND x.name = ANY (${c}.mrds_aliases))
  AND NOT EXISTS (SELECT 1 FROM geo.mrds o JOIN geo.mrds_commodity x USING (dep_id)
                   WHERE x.counts AND x.name = ANY (${c}.mrds_aliases)
                     AND (o.dep_id = ${m}.duplicate_of OR (o.duplicate_of = ${m}.duplicate_of AND o.dep_id < ${m}.dep_id))))`;

// Why record `m` is shown for commodity `c` and does not count: placer, phosphate or trace. Null when it counts or lacks it.
const whyNotFor = (m, c) => `(SELECT min(x.why_not) FROM geo.mrds_commodity x
  WHERE x.dep_id = ${m}.dep_id AND NOT x.counts AND NOT ${m}.is_district AND x.name = ANY (${c}.mrds_aliases)
    AND NOT EXISTS (SELECT 1 FROM geo.mrds_commodity y WHERE y.dep_id = ${m}.dep_id AND y.counts AND y.name = ANY (${c}.mrds_aliases)))`;

// Whether the map and the report show record `m` as not counted for `c`: once per mine, and not where another record of
// the mine counts. A mine can be known by a record that does not name the commodity at all, so repeats are looked at too.
const showsUncounted = (m, c) => `CASE WHEN ${whyNotFor(m, c)} IS NULL THEN false ELSE NOT EXISTS (
  SELECT 1 FROM geo.mrds_commodity x JOIN geo.mrds o USING (dep_id)
   WHERE o.dep_id <> ${m}.dep_id AND coalesce(o.duplicate_of, o.dep_id) = coalesce(${m}.duplicate_of, ${m}.dep_id) AND x.name = ANY (${c}.mrds_aliases)
     AND (x.counts OR o.dep_id = ${m}.duplicate_of OR (o.duplicate_of = ${m}.duplicate_of AND o.dep_id < ${m}.dep_id))) END`;

// When both scores were last worked out; null until they are.
async function scoredAt(db) {
  const { rows } = await db.query(
    `SELECT source_code, max(finished_at) AS at FROM meta.sync_run
      WHERE source_code IN ('cell_land', 'cell_prospectivity') AND status IN ('ok', 'warning') GROUP BY source_code`
  );
  const at = (code) => rows.find((r) => r.source_code === code)?.at ?? null;
  return { availability: at('cell_land'), prospectivity: at('cell_prospectivity') };
}

// Both scores of one cell, for every commodity, with what they rest on.
async function readCellScores(db, level, id) {
  const land = (
    await db.query(
      `SELECT avail_metal AS metal, avail_nonmetal AS "nonMetal", open_share AS open, private_share AS private, designation_share AS designation,
              withdrawn_share AS withdrawn, withdrawn_nonmetal_share AS "withdrawnNonMetal", claimed_share AS claimed
         FROM app.cell_land WHERE grid_level = $1 AND cell_id = $2`,
      [level, id]
    )
  ).rows[0] ?? null;
  const commodities = (
    await db.query(
      `SELECT c.code, ${PROSPECTIVITY} AS prospectivity, coalesce(m.score, 0)::float8 AS mrds, coalesce(m.points, 0) AS points,
              coalesce(k.score, 0)::float8 AS staking, coalesce(k.claims, 0)::float8 AS claims,
              c.w_mrds::float8 AS "wMrds", c.w_staking::float8 AS "wStaking",
              ${level === 'section' ? `(SELECT jsonb_build_object('open', g.open, 'doubtful', g.doubtful, 'staked', g.staked) FROM app.section_ground g
                WHERE g.section_id = $1 AND g.commodity_code = c.code)` : 'NULL::jsonb'} AS ground,
              -- Open ground that only a known deposit nearby speaks for: beside the scores.
              ${level === 'section' ? `(SELECT jsonb_build_object('doubtful', g.doubtful, 'staked', g.staked) FROM app.section_deposit_ground g
                WHERE g.section_id = $1 AND g.commodity_code = c.code)` : 'NULL::jsonb'} AS "depositGround"
         FROM app.commodity_shown c ${scoreJoins(level, '$1')} ORDER BY c.priority, c.code`,
      [id]
    )
  ).rows;
  return {
    land, commodities, at: await scoredAt(db),
    nearbyKm: Number(await getSetting(db, 'nearby_km')), days: Number(await getSetting(db, 'activity_window_days')),
  };
}

// ---------------------------------------------------------- Commodities page

const MAX_FOLLOWED = 25; // each one adds to the work of every sync and to the map

// How many records nearby give a full score, until the owner changes it: fewer for a rarer mineral, by the curve
// through the figures set by hand for gold (30), copper (20), fluorite (10) and rare earths (8).
const fullFor = (records) => Math.max(3, Math.round(0.645 * records ** 0.347));

async function readCommodities(db) {
  const commodities = (
    await db.query(
      `SELECT c.code, c.name, c.is_metal AS "isMetal", c.metals_doubt AS "metalsDoubt", c.is_critical AS "isCritical", n.holding, n.holding_note AS "holdingNote",
              (SELECT count(*)::int FROM app.candidate d WHERE d.commodity_code = c.code) AS candidates, c.w_mrds::float8 AS "wMrds", c.w_staking::float8 AS "wStaking",
              c.mrds_aliases AS aliases, c.mrds_full AS "mrdsFull",
              coalesce(r.records, 0) AS records
         FROM app.commodity c JOIN app.mineral n USING (code) LEFT JOIN (
           -- The rule of countsFor, written to be read from the names: far quicker than testing every record.
           SELECT o.code, count(DISTINCT coalesce(m.duplicate_of, m.dep_id))::int AS records
             FROM (SELECT code, unnest(mrds_aliases) AS name FROM app.commodity) o
             JOIN geo.mrds_commodity x ON x.name = o.name JOIN geo.mrds m USING (dep_id)
            WHERE NOT m.is_district AND x.counts
            GROUP BY o.code) r USING (code) WHERE c.removed_at IS NULL ORDER BY c.priority, c.code`
    )
  ).rows;
  const names = (await db.query('SELECT name, count(*)::int AS n FROM geo.mrds_commodity GROUP BY name ORDER BY name')).rows;
  // What can be added: every mineral not followed that has records, and how it was scored before if it was removed.
  const offered = (
    await db.query(
      `SELECT n.code, n.name, n.is_critical AS "isCritical", n.holding, n.holding_note AS "holdingNote", c.code IS NOT NULL AS returns, r.records,
              (SELECT count(*)::int FROM app.candidate d WHERE d.commodity_code = n.code) AS candidates
         FROM app.mineral n LEFT JOIN app.commodity c USING (code)
         JOIN (SELECT o.code, count(DISTINCT coalesce(m.duplicate_of, m.dep_id))::int AS records
                 FROM (SELECT code, unnest(record_names) AS name FROM app.mineral) o
                 JOIN geo.mrds_commodity x ON x.name = o.name AND x.counts JOIN geo.mrds m USING (dep_id) WHERE NOT m.is_district GROUP BY o.code) r USING (code)
        WHERE c.code IS NULL OR c.removed_at IS NOT NULL ORDER BY n.name`
    )
  ).rows;
  const setting = async (key) => Number(await getSetting(db, key));
  return {
    commodities, offered, maxFollowed: MAX_FOLLOWED, names, at: await scoredAt(db),
    nearbyKm: await setting('nearby_km'), days: await setting('activity_window_days'), stakingFull: await setting('staking_full_weight'),
    tiers: {
      large: await setting('tier_weight_large'), tracked: await setting('tier_weight_tracked'),
      untracked: await setting('tier_weight_untracked'), private: await setting('tier_weight_private'),
    },
  };
}

// What the owner sent for one commodity, checked.
function commodityFields(body) {
  if (!body || typeof body !== 'object') throw refuse(400, 'Nothing was sent.');
  const { mrdsPercent, mrdsFull, aliases } = body;
  if (!Number.isInteger(mrdsPercent) || mrdsPercent < 0 || mrdsPercent > 100) throw refuse(400, 'The share of mineral records is a whole number from 0 to 100.');
  if (!Number.isInteger(mrdsFull) || mrdsFull < 1 || mrdsFull > 10000) throw refuse(400, 'The number of records for a full score is a whole number from 1 to 10,000.');
  if (!Array.isArray(aliases) || aliases.some((a) => typeof a !== 'string')) throw refuse(400, 'The MRDS names could not be read.');
  const names = [...new Set(aliases.map((a) => a.trim()).filter(Boolean))];
  if (names.length === 0) throw refuse(400, 'At least one MRDS name is needed.');
  if (names.length > 50) throw refuse(400, 'That is more than 50 MRDS names.');
  return { mrdsPercent, mrdsFull, names };
}

function createCommodities(pool) {
  // One edit: one transaction, never beside a sync.
  async function edit(work) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      if (!(await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) {
        throw refuse(409, 'A sync or another change is running. Try again when it has finished.');
      }
      const result = await work(db);
      await markChanged(db);
      await db.query('COMMIT');
      return result;
    } catch (err) {
      await db.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      db.release();
    }
  }

  function save(code, body) {
    const f = commodityFields(body);
    return edit(async (db) => {
      const old = (await db.query('SELECT mrds_aliases, mrds_full FROM app.commodity WHERE code = $1 AND removed_at IS NULL', [code])).rows[0];
      if (!old) throw refuse(404, 'There is no such commodity.');
      // A name the USGS does not use would count for nothing, without a word.
      const known = new Set((await db.query('SELECT DISTINCT name FROM geo.mrds_commodity WHERE name = ANY ($1)', [f.names])).rows.map((r) => r.name));
      const strange = f.names.filter((n) => !known.has(n) && !old.mrds_aliases.includes(n));
      if (strange.length > 0) throw refuse(400, 'No mineral record uses the name ' + strange.join(', ') + '. Pick one from the list.');
      await db.query(
        'UPDATE app.commodity SET w_mrds = $2::numeric / 100, w_staking = 1 - $2::numeric / 100, mrds_full = $3, mrds_aliases = $4 WHERE code = $1',
        [code, f.mrdsPercent, f.mrdsFull, f.names]
      );
      const same = f.mrdsFull === old.mrds_full && f.names.length === old.mrds_aliases.length && f.names.every((n) => old.mrds_aliases.includes(n));
      if (!same) await rebuildMrdsPart(db, [code]);
      return { code, rescored: !same };
    });
  }

  // Follows a mineral of the list, or takes one back that was removed, as the last in priority.
  function add(body) {
    const code = body?.code;
    if (typeof code !== 'string') throw refuse(400, 'No mineral was named.');
    return edit(async (db) => {
      const mineral = (await db.query('SELECT * FROM app.mineral WHERE code = $1', [code])).rows[0];
      if (!mineral) throw refuse(404, 'That mineral is not on the list.');
      const old = (await db.query('SELECT removed_at FROM app.commodity WHERE code = $1', [code])).rows[0];
      if (old && old.removed_at === null) throw refuse(409, mineral.name + ' is followed already.');
      const { n, last } = (await db.query('SELECT count(*)::int AS n, coalesce(max(priority), 0) AS last FROM app.commodity WHERE removed_at IS NULL')).rows[0];
      if (n >= MAX_FOLLOWED) throw refuse(409, 'No more than ' + MAX_FOLLOWED + ' commodities can be followed. Remove one first.');
      if (old) {
        // Its scores were kept up to date by every sync.
        await db.query('UPDATE app.commodity SET removed_at = NULL, priority = $2 WHERE code = $1', [code, last + 1]);
        return { code, name: mineral.name, returned: true };
      }
      const { names, records } = (
        await db.query(
          `SELECT array_agg(DISTINCT x.name) AS names, count(DISTINCT coalesce(m.duplicate_of, m.dep_id))::int AS records
             FROM geo.mrds_commodity x JOIN geo.mrds m USING (dep_id) WHERE x.name = ANY ($1) AND x.counts AND NOT m.is_district`,
          [mineral.record_names]
        )
      ).rows[0];
      if (records === 0) throw refuse(409, 'No mineral record names ' + mineral.name.toLowerCase() + ', so there is nothing to score it by.');
      await db.query(
        `INSERT INTO app.commodity (code, name, mrds_aliases, is_critical, priority, is_metal, metals_doubt, mrds_full) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [code, mineral.name, names, mineral.is_critical, last + 1, mineral.is_metal, mineral.metals_doubt, fullFor(records)]
      );
      await rebuildMrdsPart(db, [code]);
      return { code, name: mineral.name, returned: false };
    });
  }

  // Stops following one. Nothing is deleted: its candidates keep it, and it can come back as it was.
  function remove(code) {
    return edit(async (db) => {
      const all = (await db.query('SELECT code, name FROM app.commodity WHERE removed_at IS NULL')).rows;
      const one = all.find((c) => c.code === code);
      if (!one) throw refuse(404, 'That commodity is not followed.');
      if (all.length === 1) throw refuse(409, 'At least one commodity must be followed.');
      await db.query('UPDATE app.commodity SET removed_at = now() WHERE code = $1', [code]);
      return { code, name: one.name };
    });
  }

  // `codes`: every commodity followed, first to last.
  function reorder(body) {
    const codes = body?.codes;
    if (!Array.isArray(codes) || codes.some((c) => typeof c !== 'string')) throw refuse(400, 'The order could not be read.');
    return edit(async (db) => {
      const all = (await db.query('SELECT code FROM app.commodity WHERE removed_at IS NULL')).rows.map((r) => r.code);
      if (codes.length !== all.length || new Set(codes).size !== all.length || !all.every((c) => codes.includes(c))) {
        throw refuse(400, 'The order must name every commodity once.');
      }
      await db.query('UPDATE app.commodity c SET priority = o.place FROM unnest($1::text[]) WITH ORDINALITY AS o (code, place) WHERE o.code = c.code', [codes]);
      return { codes };
    });
  }

  return { list: () => readCommodities(pool), save, reorder, add, remove };
}

module.exports = { createCommodities, commodityFields, readCellScores, countsFor, whyNotFor, showsUncounted, scoreJoins, PROSPECTIVITY, scoredAt };
