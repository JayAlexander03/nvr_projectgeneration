// Recent staking for the Explorer: the groups of one period, one group in full, and one Notice or Plan of Operations.
'use strict';

const { getSetting } = require('./sync/run');
const { normalizeName } = require('./sync/claimants');
const { isBuilt, PERIODS } = require('./sync/staking-groups');

const refuse = (status, message) => Object.assign(new Error(message), { status });
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`;
const LISTED_CLAIMS = 25;
const LISTED_OPERATIONS = 10;

// Private Individuals are many people under one name, so each of their groups is a staker of its own, as is each without a holder.
const GROUP = `g.id::float8 AS id, g.days, g.kind, g.company_id AS "companyId", CASE WHEN g.kind = 'company' THEN co.name ELSE g.name END AS name,
  cardinality(g.serials) AS claims, g.inferred, ${day('g.newest')} AS newest, ${day('g.oldest')} AS oldest,
  ARRAY[round(ST_X(g.middle)::numeric, 5), round(ST_Y(g.middle)::numeric, 5)]::float8[] AS at,
  ARRAY[round(ST_XMin(g.geom)::numeric, 5), round(ST_YMin(g.geom)::numeric, 5), round(ST_XMax(g.geom)::numeric, 5), round(ST_YMax(g.geom)::numeric, 5)]::float8[] AS box`;

async function readStakingSetup(db) {
  const state = (await db.query(`SELECT ${day('as_of')} AS day FROM app.staking_state`)).rows[0];
  return { built: Boolean(state), asOf: state?.day ?? null, periods: PERIODS };
}

const periodOf = (value) => {
  const days = Number(value);
  if (!PERIODS.includes(days)) throw refuse(400, 'That is not a period the map offers.');
  return days;
};

async function readGroups(db, query) {
  const days = periodOf(query.days);
  const { built, asOf } = await readStakingSetup(db);
  const { rows } = await db.query(
    `SELECT ${GROUP}
       FROM app.staking_group g LEFT JOIN claims.company co ON co.id = g.company_id WHERE g.days = $1 ORDER BY claims DESC, g.id`,
    [days]
  );
  const states = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
  // Those of the covered states that no group holds: nothing says where they are.
  const missing = asOf === null ? 0 : (
    await db.query(
      `SELECT count(*)::int AS n FROM claims.claim c WHERE c.is_open AND c.geo_state = ANY ($3) AND c.blm_created >= ($1::date - $2::int)::timestamp AT TIME ZONE 'UTC'
          AND c.geom IS NULL AND NOT EXISTS (SELECT 1 FROM claims.claim_placement p WHERE p.serial_number = c.serial_number)`,
      [asOf, days, states]
    )
  ).rows[0].n;
  // Notices and Plans, and how many of them BLM gives no shape: those are not on the map.
  const operations = (
    await db.query(
      `SELECT count(*)::int AS "all", count(*) FILTER (WHERE geom IS NULL)::int AS "allMissing", count(*) FILTER (WHERE is_new)::int AS recent, count(*) FILTER (WHERE is_new AND geom IS NULL)::int AS "recentMissing"
         FROM (SELECT geom, coalesce(blm_created >= ($1::date - $2::int)::timestamp AT TIME ZONE 'UTC', false) AS is_new FROM claims.operation WHERE is_listed AND geo_state = ANY ($3)) x`,
      [asOf, days, states]
    )
  ).rows[0];
  return { built, asOf, days, missing, operations, masked: await getSetting(db, 'masked_claimant_label'), groups: rows };
}

const OPERATION = `p.serial_number AS serial, p.kind, p.case_name AS name, p.operator_name AS operator, p.interest, p.commodity, p.disposition, p.acres::float8 AS acres,
  ${day('p.effective_date')} AS effective, ${day('p.expiry_date')} AS expires, ${day("(p.blm_created AT TIME ZONE 'UTC')::date")} AS entered`;

async function readGroup(db, id) {
  if (!Number.isInteger(id)) throw refuse(400, 'That is not a group.');
  const group = (
    await db.query(
      `SELECT ${GROUP}, co.website, co.ticker, co.exchange, co.is_tracked AS "isTracked" FROM app.staking_group g LEFT JOIN claims.company co ON co.id = g.company_id WHERE g.id = $1`,
      [id]
    )
  ).rows[0];
  // The groups are made anew by every sync and by an edit of a company.
  if (!group) throw refuse(404, 'The groups were worked out again. Reload the page.');
  const claims = (
    await db.query(
      `SELECT c.serial_number AS serial, c.claim_name AS name, c.claim_type AS type, ${day("(c.blm_created AT TIME ZONE 'UTC')::date")} AS entered, ${day('o.location_date')} AS located,
              c.geom IS NULL AS placed, coalesce(o.is_inferred, false) AS inferred
         FROM app.staking_group g JOIN claims.claim c ON c.serial_number = ANY (g.serials) LEFT JOIN claims.claim_owner o USING (serial_number)
        WHERE g.id = $1 ORDER BY c.blm_created DESC, c.serial_number DESC LIMIT ${LISTED_CLAIMS}`,
      [id]
    )
  ).rows;
  const types = (
    await db.query("SELECT coalesce(c.claim_type, 'not known') AS type, count(*)::int AS n FROM app.staking_group g JOIN claims.claim c ON c.serial_number = ANY (g.serials) WHERE g.id = $1 GROUP BY 1 ORDER BY n DESC, 1", [id])
  ).rows;
  // The same holder elsewhere in this period.
  const others = ['company', 'claimant'].includes(group.kind) ? (
    await db.query(
      `SELECT count(*)::int AS groups, coalesce(sum(cardinality(x.serials)), 0)::int AS claims FROM app.staking_group g JOIN app.staking_group x
           ON x.days = g.days AND x.kind = g.kind AND x.id <> g.id AND x.company_id IS NOT DISTINCT FROM g.company_id AND x.name IS NOT DISTINCT FROM g.name WHERE g.id = $1`,
      [id]
    )
  ).rows[0] : { groups: 0, claims: 0 };
  const operations = (
    await db.query(
      `SELECT ${OPERATION}, count(*) OVER ()::int AS total FROM app.staking_group g JOIN claims.operation p ON p.is_listed AND ST_Intersects(p.geom, g.geom) WHERE g.id = $1 ORDER BY p.blm_created DESC NULLS LAST, p.serial_number LIMIT ${LISTED_OPERATIONS}`,
      [id]
    )
  ).rows;
  return { ...group, masked: await getSetting(db, 'masked_claimant_label'), list: claims, types, others, operations };
}

async function readOperation(db, serial) {
  const found = (await db.query(`SELECT ${OPERATION} FROM claims.operation p WHERE p.serial_number = $1 AND p.is_listed`, [serial])).rows[0];
  if (!found) throw refuse(404, 'BLM does not list that case any more.');
  // The named party as a company, where the name is one of its claimants.
  const norm = found.operator ? normalizeName(found.operator) || found.operator.toUpperCase() : null;
  const company = norm === null ? null : (
    await db.query('SELECT co.id, co.name, co.website FROM claims.claimant a JOIN claims.company co ON co.id = a.company_id WHERE a.name_norm = $1 AND NOT a.is_masked LIMIT 1', [norm])
  ).rows[0] ?? null;
  return { ...found, company };
}

module.exports = { readStakingSetup, readGroups, readGroup, readOperation };
