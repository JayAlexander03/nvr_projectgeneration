// What the report says of a section beside its ranking, and the Commodities page: priority and the names in the mineral records that
// count for each commodity.
'use strict';

const { CLAIMS_DAY } = require('./claims-day');
const { LOCK_KEY, getSetting } = require('./sync/run');
const { keep } = require('./kept');
const { markChanged, near, GRID } = require('./sync/scores');
const { rebuildEvidence, rebuildBlocks, isBuilt } = require('./sync/targets');

const refuse = (status, message) => Object.assign(new Error(message), { status });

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

// When the ground was last ranked; null until it is.
async function scoredAt(db) {
  const { rows } = await db.query("SELECT max(finished_at) AS at FROM meta.sync_run WHERE source_code = 'cell_targets' AND status IN ('ok', 'warning')");
  return { ranked: rows[0].at };
}

// How much of each of the sections `ids` is open land, private, closed or claimed, in percent, whatever else lies on the same ground. How much
// of it is likely open is not told here: that is app.section_open (src/sync/targets.js). A claim without a shape counts where it was placed.
async function readShares(db, ids) {
  const piece = (kind, table, t, where) => `SELECT ${kind} AS kind, ${t}.geom FROM ${table} ${t} WHERE ${where} AND ST_Intersects(${t}.geom, s.geom)`;
  const share = (kind) => `least(100, coalesce(100 * sum(f.area) FILTER (WHERE f.kind = '${kind}') / s.area, 0))::real`;
  return (await db.query(
    `WITH s AS MATERIALIZED (
       SELECT section_id, geom, nullif(ST_Area(geom), 0) AS area, coalesce(cut_from, section_id) AS named FROM app.ranked_section WHERE section_id = ANY ($1)
     ), found AS (
       SELECT section_id, kind, ST_Area(ST_CollectionExtract(ST_Union(g, ${GRID}), 3)) AS area FROM (
         SELECT s.section_id, p.kind, CASE WHEN ST_Covers(p.geom, s.geom) THEN s.geom ELSE ST_CollectionExtract(ST_Intersection(p.geom, s.geom, ${GRID}), 3) END AS g
           FROM s CROSS JOIN LATERAL (
             ${piece('f.land_class::text', 'land.surface', 'f', "f.land_class IN ('open', 'private')")}
             UNION ALL ${piece("'designation'", 'land.designation', 'd', 'd.closes_land')}
             UNION ALL ${piece("CASE WHEN w.effect = 'closes_nonmetallic' THEN 'nonmetal' ELSE 'withdrawn' END", 'land.withdrawal', 'w', "w.is_current AND w.effect IS DISTINCT FROM 'open'")}
             UNION ALL ${piece("'claim'", 'claims.claim', 'c', 'c.is_open')}
             UNION ALL ${piece("'claim'", 'claims.claim_placement', 'q', 'q.section_id = s.named AND EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = q.serial_number AND c.is_open)')}) p OFFSET 0) x
        WHERE NOT ST_IsEmpty(g) GROUP BY 1, 2)
     SELECT s.section_id AS id, ${share('open')} AS open, ${share('private')} AS private, ${share('designation')} AS designation,
            ${share('withdrawn')} AS withdrawn, ${share('nonmetal')} AS "withdrawnNonMetal", ${share('claim')} AS claimed
       FROM s LEFT JOIN found f USING (section_id) GROUP BY s.section_id, s.area`, [ids])).rows;
}

// Lode and placer claims BLM entered in the last `days` with their middle within `km` of a section. One without a shape is shared out over the places it was given.
async function recentNearby(db, sectionId, days, km) {
  return (await db.query(
    `WITH s AS MATERIALIZED (SELECT geom FROM app.ranked_section WHERE section_id = $1),
     here AS (
       SELECT c.serial_number, c.geom, 1 AS parts FROM s JOIN claims.claim c ON c.geom && ST_Expand(s.geom, 0.1)
       UNION ALL
       SELECT p.serial_number, p.geom, (SELECT count(*) FROM claims.claim_placement o WHERE o.serial_number = p.serial_number)
         FROM s JOIN claims.claim_placement p ON p.geom && ST_Expand(s.geom, 0.1) JOIN claims.claim c ON c.serial_number = p.serial_number AND c.geom IS NULL)
     SELECT coalesce(sum(1.0 / h.parts), 0)::float8 AS n FROM s, here h JOIN claims.claim c USING (serial_number)
      WHERE c.is_open AND c.claim_type IN ('lode', 'placer') AND c.blm_created >= (${CLAIMS_DAY} - $2::int)::timestamp AT TIME ZONE 'UTC'
        AND ${near('ST_PointOnSurface(h.geom)', 's.geom', '$3::float8')}`,
    [sectionId, days, km]
  )).rows[0].n;
}

// What the report on a section says beside its ranking. `records`: the mines near it that count, by commodity.
async function readCellScores(db, sectionId, km, records) {
  const days = Number(await getSetting(db, 'activity_window_days'));
  const claims = await recentNearby(db, sectionId, days, km);
  return {
    land: (await isBuilt(db)) ? (await readShares(db, [sectionId])).map(({ id, ...shares }) => shares)[0] : null,
    commodities: (await db.query('SELECT code FROM app.commodity_shown ORDER BY priority, code')).rows.map(({ code }) => ({ code, points: records.get(code) ?? 0, claims })),
    nearbyKm: km, days,
  };
}

// ---------------------------------------------------------- Commodities page

const MAX_FOLLOWED = 25; // each one adds to the work of every sync and to the map

// How many mines name each commodity, each mineral of the list and each name there is. A count of some 380,000 records, which changes only
// with a sync or an edit. The rule of countsFor, written to be read from the names: far quicker than testing every record.
const countRecords = (db) => keep(db, 'mineral records', async () => {
  const by = async (table, names) => new Map((await db.query(
    `SELECT o.code, count(DISTINCT coalesce(m.duplicate_of, m.dep_id))::int AS records FROM (SELECT code, unnest(${names}) AS name FROM ${table}) o
       JOIN geo.mrds_commodity x ON x.name = o.name AND x.counts JOIN geo.mrds m USING (dep_id) WHERE NOT m.is_district GROUP BY o.code`)).rows.map((r) => [r.code, r.records]));
  return {
    followed: await by('app.commodity', 'mrds_aliases'), offered: await by('app.mineral', 'record_names'),
    names: (await db.query('SELECT name, count(*)::int AS n FROM geo.mrds_commodity GROUP BY name ORDER BY name')).rows,
  };
});

async function readCommodities(db) {
  const records = await countRecords(db);
  const commodities = (
    await db.query(
      `SELECT c.code, c.name, c.is_metal AS "isMetal", c.metals_doubt AS "metalsDoubt", c.is_critical AS "isCritical", n.holding, n.holding_note AS "holdingNote",
              (SELECT count(*)::int FROM app.candidate d WHERE d.commodity_code = c.code) AS candidates,
              c.mrds_aliases AS aliases
         FROM app.commodity c JOIN app.mineral n USING (code) WHERE c.removed_at IS NULL ORDER BY c.priority, c.code`
    )
  ).rows.map((c) => ({ ...c, records: records.followed.get(c.code) ?? 0 }));
  // What can be added: every mineral not followed that has records, and whether it was followed before.
  const offered = (
    await db.query(
      `SELECT n.code, n.name, n.is_critical AS "isCritical", n.holding, n.holding_note AS "holdingNote", c.code IS NOT NULL AS returns,
              (SELECT count(*)::int FROM app.candidate d WHERE d.commodity_code = n.code) AS candidates
         FROM app.mineral n LEFT JOIN app.commodity c USING (code)
        WHERE c.code IS NULL OR c.removed_at IS NOT NULL ORDER BY n.name`
    )
  ).rows.filter((m) => records.offered.has(m.code)).map((m) => ({ ...m, records: records.offered.get(m.code) }));
  const setting = async (key) => Number(await getSetting(db, key));
  return {
    commodities, offered, maxFollowed: MAX_FOLLOWED, names: records.names, at: await scoredAt(db),
    evidenceKm: await setting('evidence_km'),
  };
}

// What the owner sent for one commodity, checked.
function commodityFields(body) {
  if (!body || typeof body !== 'object') throw refuse(400, 'Nothing was sent.');
  const { aliases } = body;
  if (!Array.isArray(aliases) || aliases.some((a) => typeof a !== 'string')) throw refuse(400, 'The MRDS names could not be read.');
  const names = [...new Set(aliases.map((a) => a.trim()).filter(Boolean))];
  if (names.length === 0) throw refuse(400, 'At least one MRDS name is needed.');
  if (names.length > 50) throw refuse(400, 'That is more than 50 MRDS names.');
  return { names };
}

// The evidence of a commodity found anew, and with it the ranked ground.
async function rework(db, code) {
  if (!(await isBuilt(db))) return;
  await rebuildEvidence(db, [code]);
  await rebuildBlocks(db);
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
      const old = (await db.query('SELECT mrds_aliases FROM app.commodity WHERE code = $1 AND removed_at IS NULL', [code])).rows[0];
      if (!old) throw refuse(404, 'There is no such commodity.');
      // A name the USGS does not use would count for nothing, without a word.
      const known = new Set((await db.query('SELECT DISTINCT name FROM geo.mrds_commodity WHERE name = ANY ($1)', [f.names])).rows.map((r) => r.name));
      const strange = f.names.filter((n) => !known.has(n) && !old.mrds_aliases.includes(n));
      if (strange.length > 0) throw refuse(400, 'No mineral record uses the name ' + strange.join(', ') + '. Pick one from the list.');
      await db.query(
        'UPDATE app.commodity SET mrds_aliases = $2 WHERE code = $1',
        [code, f.names]
      );
      const same = f.names.length === old.mrds_aliases.length && f.names.every((n) => old.mrds_aliases.includes(n));
      if (!same) await rework(db, code);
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
        await db.query('UPDATE app.commodity SET removed_at = NULL, priority = $2 WHERE code = $1', [code, last + 1]);
        // Its evidence and ranks were dropped while it was not followed.
        await rework(db, code);
        return { code, name: mineral.name, returned: true };
      }
      const { names, records } = (
        await db.query(
          `SELECT array_agg(DISTINCT x.name) AS names, count(DISTINCT coalesce(m.duplicate_of, m.dep_id))::int AS records
             FROM geo.mrds_commodity x JOIN geo.mrds m USING (dep_id) WHERE x.name = ANY ($1) AND x.counts AND NOT m.is_district`,
          [mineral.record_names]
        )
      ).rows[0];
      if (records === 0) throw refuse(409, 'No mineral record names ' + mineral.name.toLowerCase() + ', so there is nothing to rank it by.');
      await db.query(
        `INSERT INTO app.commodity (code, name, mrds_aliases, is_critical, priority, is_metal, metals_doubt) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [code, mineral.name, names, mineral.is_critical, last + 1, mineral.is_metal, mineral.metals_doubt]
      );
      await rework(db, code);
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

module.exports = { createCommodities, commodityFields, readCellScores, readShares, countsFor, whyNotFor, showsUncounted };
