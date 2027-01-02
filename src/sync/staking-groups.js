// Recent staking: the active claims BLM entered lately, joined into groups for the Explorer.
//
// A group is the claims of one holder that touch. The holder is the parent company, or the claimant linked to none.
// Where BLM masks the name, or no listing names a holder yet, the stem of the claim name stands in for it, since
// one staker numbers claims in a row. Worked out once per period, as an outline of 30 days is not one of a year.
// Everything comes from the database; tables in db/migrations/058_staking_groups.sql.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { stemSql } = require('./inferred-owners');
const { CLAIMS_DAY } = require('../claims-day');

const PERIODS = [30, 90, 180, 365]; // days, as on the map
const TOUCHING = 50; // metres: within the error of a shared boundary
const ENTERED = "(c.blm_created AT TIME ZONE 'UTC')::date";
const say = (n) => Number(n).toLocaleString('en-US');

const isBuilt = async (db) => (await db.query('SELECT EXISTS (SELECT 1 FROM app.staking_state) AS yes')).rows[0].yes;

// Call it inside a transaction. With `claimantIds`, only the stakers their claims belonged to or now belong to are done again.
// Gives the claims of the groups that were undone or made.
async function rebuildGroups(db, { claimantIds = null, serials = null } = {}) {
  const scope = serials ?? claimantIds;
  const regrouped = new Set();
  const note = (groups) => { for (const g of groups) for (const serial of g.serials) regrouped.add(serial); };
  const asOf = scope ? (await db.query("SELECT to_char(as_of, 'YYYY-MM-DD') AS day FROM app.staking_state")).rows[0].day : (
    await db.query(
      `SELECT to_char(${CLAIMS_DAY}, 'YYYY-MM-DD') AS day`
    )
  ).rows[0].day;
  await db.query('DROP TABLE IF EXISTS pg_temp.staked');
  await db.query(
    `CREATE TEMP TABLE staked AS
     SELECT y.*, dense_rank() OVER (ORDER BY kind, company_id, name) AS staker, md5(ST_AsBinary(g)) AS shape FROM (
     SELECT x.*, CASE WHEN kind IN ('private', 'unknown') THEN stem ELSE holder END AS name FROM (
       SELECT c.serial_number, ${ENTERED} AS entered, coalesce(o.is_inferred, false) AS inferred,
              CASE WHEN o.tier IS NULL OR a.id IS NULL THEN 'unknown' WHEN a.is_masked THEN 'private' WHEN o.company_id IS NOT NULL THEN 'company' ELSE 'claimant' END AS kind,
              CASE WHEN NOT a.is_masked THEN o.company_id END AS company_id, CASE WHEN o.company_id IS NULL THEN a.name_norm END AS holder, ${stemSql('c.claim_name')} AS stem,
              ST_Transform(coalesce(c.geom, p.geom), 5070) AS g
         FROM claims.claim c LEFT JOIN claims.claim_owner o USING (serial_number) LEFT JOIN claims.claimant a ON a.id = o.claimant_id
         LEFT JOIN claims.claim_placement p ON c.geom IS NULL AND p.serial_number = c.serial_number
        WHERE c.is_open AND c.geo_state = ANY (string_to_array((SELECT replace(value, ' ', '') FROM meta.setting WHERE key = 'states'), ','))
          AND c.blm_created >= ($1::date - $2::int)::timestamp AT TIME ZONE 'UTC' AND coalesce(c.geom, p.geom) IS NOT NULL) x) y`,
    [asOf, Math.max(...PERIODS)]
  );
  if (scope) {
    await db.query('DROP TABLE IF EXISTS pg_temp.touched');
    await db.query(
      `CREATE TEMP TABLE touched AS
       WITH theirs AS MATERIALIZED (${serials ? 'SELECT unnest($1::text[]) AS serial_number' : 'SELECT DISTINCT serial_number FROM claims.claim_holder WHERE claimant_id = ANY ($1)'})
       SELECT kind, company_id, name FROM staked WHERE serial_number IN (SELECT serial_number FROM theirs)
       UNION SELECT g.kind, g.company_id, g.name FROM app.staking_group g, unnest(g.serials) AS n WHERE n IN (SELECT serial_number FROM theirs)`,
      [scope]
    );
    const same = (x) => `EXISTS (SELECT 1 FROM touched t WHERE t.kind = ${x}.kind AND t.company_id IS NOT DISTINCT FROM ${x}.company_id AND t.name IS NOT DISTINCT FROM ${x}.name)`;
    note((await db.query(`DELETE FROM app.staking_group g WHERE ${same('g')} RETURNING serials`)).rows);
    await db.query(`DELETE FROM staked s WHERE NOT ${same('s')}`);
    await db.query('DROP TABLE touched');
  } else await db.query('DELETE FROM app.staking_group');
  await db.query('ANALYZE staked');
  for (const days of PERIODS) {
    await db.query('DROP TABLE IF EXISTS pg_temp.near');
    await db.query(`CREATE TEMP TABLE near AS SELECT *, ST_ClusterDBSCAN(g, ${TOUCHING}, 1) OVER (PARTITION BY staker) AS part FROM staked WHERE entered >= $1::date - $2::int`, [asOf, days]);
    // A claim without a shape can lie on sections that do not touch. It joins what it lies in, so that it counts once.
    let joined;
    do {
      joined = await db.query(
        `UPDATE near n SET part = m.low FROM (
           SELECT staker, part, min(low) AS low FROM (SELECT staker, part, min(part) OVER (PARTITION BY staker, serial_number) AS low FROM near) x GROUP BY 1, 2) m
          WHERE n.staker = m.staker AND n.part = m.part AND m.low < n.part`
      );
    } while (joined.rowCount > 0);
    // Many claims share the shape of one quarter section: each shape is joined once.
    const made = await db.query(
      `INSERT INTO app.staking_group (days, kind, company_id, name, serials, inferred, newest, oldest, middle, geom)
       WITH whole AS (
         SELECT staker, part, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Transform(ST_UnaryUnion(ST_Collect(g)), 4326)), 3)) AS geom
           FROM (SELECT staker, part, (array_agg(g))[1] AS g FROM near GROUP BY staker, part, shape) x GROUP BY 1, 2
       ), listed AS (
         SELECT staker, part, min(kind) AS kind, min(company_id) AS company_id, min(name) AS name, array_agg(DISTINCT serial_number COLLATE "C") AS serials,
                count(DISTINCT serial_number COLLATE "C") FILTER (WHERE inferred)::int AS inferred, max(entered) AS newest, min(entered) AS oldest FROM near GROUP BY 1, 2)
       SELECT $1::int, l.kind, l.company_id, l.name, l.serials, l.inferred, l.newest, l.oldest, ST_PointOnSurface(w.geom), w.geom
         FROM listed l JOIN whole w USING (staker, part)
        WHERE NOT ST_IsEmpty(w.geom)${scope ? ' RETURNING serials' : ''}`,
      [days]
    );
    if (scope) note(made.rows);
  }
  await db.query('DROP TABLE near');
  await db.query('DROP TABLE staked');
  if (!claimantIds) await db.query('INSERT INTO app.staking_state (as_of) VALUES ($1) ON CONFLICT (one) DO UPDATE SET as_of = EXCLUDED.as_of', [asOf]);
  return { asOf, regrouped: [...regrouped] };
}

// After an edit of a company, once the owners of its claims are worked out. Nothing to do before the first sync, or
// where none of the claims is recent: counted from the day of the groups, not from today.
async function followGroups(db, claimantIds, serials = null) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM app.staking_state s JOIN claims.claim c ON c.is_open AND c.blm_created >= (s.as_of - $2::int)::timestamp AT TIME ZONE 'UTC'
       ${serials ? 'WHERE c.serial_number = ANY ($1)' : 'JOIN claims.claim_holder h USING (serial_number) WHERE h.claimant_id = ANY ($1)'} LIMIT 1`,
    [serials ?? claimantIds, Math.max(...PERIODS)]
  );
  return rowCount > 0 ? (await rebuildGroups(db, { claimantIds, serials })).regrouped : [];
}

function syncStakingGroups(db) {
  return recordSync(db, 'staking_groups', async (source, runId, { finish }) => {
    const result = await inTransaction(db, async () => {
      const { asOf } = await rebuildGroups(db);
      const { rows } = await db.query('SELECT days, count(*)::int AS groups, sum(cardinality(serials))::int AS claims FROM app.staking_group GROUP BY days ORDER BY days');
      const merged = {
        read: rows.at(-1)?.claims ?? 0,
        message: 'Counting back from ' + asOf + ': ' + (rows.map((r) => say(r.claims) + (r.claims === 1 ? ' claim in ' : ' claims in ') + say(r.groups) + (r.groups === 1 ? ' group' : ' groups') + ' in ' + r.days + ' days').join('; ') || 'no claims on the map') + '.',
      };
      await finish(merged);
      return merged;
    });
    await db.query('ANALYZE app.staking_group').catch(() => {});
    return result;
  });
}

module.exports = { syncStakingGroups, rebuildGroups, followGroups, isBuilt, PERIODS };
