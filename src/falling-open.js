// Falling open for the Explorer: ground that has lost its claim, or may soon.
//
// Two lists, kept apart:
//   closed  - claims BLM has closed (claims.closed_claim). BLM gives no closing date, so the day it last changed the
//             record stands in for it. Each is measured against the active claims: is its ground free of them now?
//   overdue - active claims whose maintenance fee date, as the state listing gives it, has passed. BLM has not closed
//             them; they may lapse.
// Only the states the app covers are shown. Whether the land itself is open is drawn from app.section_open, not here.
'use strict';

const { getSetting } = require('./sync/run');
const { readFilters } = require('./claim-filters');

const TODAY = "(now() AT TIME ZONE 'UTC')::date";
// Of the type of the columns it is compared with, and whole from one place: else the database misjudges how many claims it leaves.
const STATES = "(SELECT string_to_array(replace(value, ' ', ''), ',')::char(2)[] FROM meta.setting WHERE key = 'states')::char(2)[]";
// Share of a closed claim's shape under the shapes of active claims: below the first it counts as free, from the second as
// covered. BLM draws most claims as their whole quarter section, so covered does not mean that the ground was claimed again.
const OPEN_BELOW = 0.1;
const CLAIMED_FROM = 0.9;
const GROUND = `CASE WHEN k.open_share IS NULL THEN 'unknown' WHEN k.open_share < ${OPEN_BELOW} THEN 'free'
                     WHEN k.open_share < ${CLAIMED_FROM} THEN 'partly' ELSE 'claimed' END`;
// Of closed claims `k`: in a state the app covers, and not back in BLM's open layer since.
const CLOSED = `k.geo_state = ANY (${STATES}) AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)`;
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`;
const OPEN_FROM_ACRES = 0.5; // smaller pieces are where two maps do not line up
const LEAST_OPEN = OPEN_FROM_ACRES * 4046.8564224; // square metres

const refuse = (message) => Object.assign(new Error(message), { status: 400 });

// Claims per township: closed ones as [plss_id, free, partly, covered], overdue ones as [plss_id, claims].
async function readFalling(db, query) {
  const list = query.list ?? 'closed';
  if (!['closed', 'overdue'].includes(list)) throw refuse('That is not a list the map offers.');
  const when = query.when ?? 'recent';
  if (!['recent', 'alt', 'all'].includes(when)) throw refuse('That is not a period the map offers.');
  const f = readFilters(query);
  const params = [];
  const add = (value) => '$' + params.push(value);
  let sql;
  if (list === 'closed') {
    const days = when === 'all' ? null : Number(await getSetting(db, when === 'alt' ? 'activity_window_alt_days' : 'activity_window_days'));
    sql = `SELECT k.plss_id, ${GROUND} AS ground, to_char(k.closed_about, 'YYYY-MM') AS bucket FROM claims.closed_claim k
            WHERE ${CLOSED}${days === null ? '' : ` AND k.closed_about >= ${TODAY} - ${add(days)}::int`}${f.types ? ` AND k.claim_type = ANY (${add(f.types)})` : ''}`;
  } else {
    sql = `SELECT t.plss_id, 'overdue' AS ground, to_char(o.next_payment_due, 'YYYY-MM') AS bucket
             FROM claims.claim c JOIN claims.claim_owner o USING (serial_number) LEFT JOIN claims.claim_township t USING (serial_number)
            WHERE c.is_open AND c.geo_state = ANY (${STATES}) AND o.next_payment_due < ${TODAY}${f.types ? ` AND c.claim_type = ANY (${add(f.types)})` : ''}${f.tier ? ` AND o.tier = ${add(f.tier)}` : ''}`;
  }
  const n = (ground) => `count(*) FILTER (WHERE ground = '${ground}')`;
  return (
    await db.query(
      `WITH base AS MATERIALIZED (${sql})
       SELECT (SELECT count(*)::int FROM base) AS total,
              (SELECT count(*)::int FROM base WHERE plss_id IS NULL) AS unmapped,
              (SELECT coalesce(json_object_agg(ground, n), '{}') FROM (SELECT ground, count(*)::int AS n FROM base GROUP BY 1) x) AS ground,
              (SELECT coalesce(json_agg(json_build_array(bucket, n) ORDER BY bucket), '[]') FROM (SELECT bucket, count(*)::int AS n FROM base GROUP BY 1) x) AS months,
              (SELECT coalesce(json_agg(at), '[]') FROM (
                 SELECT ${list === 'closed' ? `json_build_array(plss_id, ${n('free')}, ${n('partly')}, ${n('claimed')})` : 'json_build_array(plss_id, count(*))'} AS at
                   FROM base WHERE plss_id IS NOT NULL GROUP BY plss_id) x) AS townships`,
      params
    )
  ).rows[0];
}

// The last holder a listing named for a claim, current or not.
const LAST_HOLDER = `LEFT JOIN LATERAL (
    SELECT a.is_masked, coalesce(co.name, a.name_norm) AS name
      FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id
      LEFT JOIN claims.company co ON co.id = a.company_id
     WHERE h.serial_number = k.serial_number AND h.basis = 'source'
     ORDER BY h.last_seen DESC, h.is_current DESC, a.is_masked, name LIMIT 1) holder ON true`;

// The closed and the overdue claims on `here` (SQL of a section or a point, with its `args`), the latest closed and the longest overdue first.
// A neighbour that only shares an edge is left out.
// `open`: of a closed claim, whether likely open ground is left where it lay, also beside the claims there.
// `counts`: SQL of another test of what lies on it.
async function fallingAt(db, here, args, counts = (geom) => `ST_Area(ST_Intersection(${geom}, a.geom)::geography) >= 25`) {
  const masked = await getSetting(db, 'masked_claimant_label');
  const on = (geom) => `ST_Intersects(${geom}, a.geom) AND (ST_Dimension(a.geom) = 0 OR (${counts(geom)}))`;
  const label = '$' + (args.length + 1);
  const closed = (
    await db.query(
      `SELECT k.serial_number AS serial, k.claim_name AS name, k.claim_type AS type, ${day('k.closed_about')} AS closed, k.closed_basis AS basis, ${GROUND} AS ground,
              EXISTS (SELECT 1 FROM app.section_open o WHERE ST_Intersects(o.geom, k.geom) AND ST_Area(ST_Intersection(o.geom, k.geom)::geography) >= ${LEAST_OPEN}) AS open,
              CASE WHEN holder.is_masked THEN ${label} ELSE holder.name END AS holder, count(*) OVER ()::int AS total
         FROM ${here} a JOIN claims.closed_claim k ON ${on('k.geom')} ${LAST_HOLDER}
        WHERE ${CLOSED} ORDER BY k.closed_about DESC, k.serial_number DESC`,
      [...args, masked]
    )
  ).rows;
  const overdue = (
    await db.query(
      `SELECT c.serial_number AS serial, c.claim_name AS name, c.claim_type AS type, ${day('o.next_payment_due')} AS due, o.is_inferred AS inferred,
              CASE WHEN w.is_masked THEN ${label} ELSE coalesce(co.name, w.name_norm) END AS holder, count(*) OVER ()::int AS total
         FROM claims.claim c JOIN claims.claim_owner o USING (serial_number) LEFT JOIN claims.claimant w ON w.id = o.claimant_id LEFT JOIN claims.company co ON co.id = o.company_id
        WHERE c.is_open AND c.geo_state = ANY (${STATES}) AND o.next_payment_due < ${TODAY} AND c.serial_number IN (
                SELECT c.serial_number FROM ${here} a JOIN claims.claim c ON c.is_open AND ${on('c.geom')}
                UNION SELECT p.serial_number FROM ${here} a JOIN claims.claim_placement p ON ${on('p.geom')})
        ORDER BY o.next_payment_due, c.serial_number`,
      [...args, masked]
    )
  ).rows;
  const listed = (rows) => ({ total: rows[0]?.total ?? 0, claims: rows.map(({ total, ...c }) => c) });
  return { closed: listed(closed), overdue: listed(overdue) };
}

async function readFallingSetup(db) {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM claims.closed_claim) AS built, ${day(TODAY)} AS today,
            (SELECT ${day('min(closed_about)')} FROM claims.closed_claim k WHERE k.geo_state = ANY (${STATES})) AS "closedFrom",
            (SELECT ${day("max(finished_at) AT TIME ZONE 'UTC'")} FROM meta.sync_run WHERE status IN ('ok', 'warning') AND source_code LIKE 'claims\\_%'
                AND source_code NOT IN ('claims_inferred', 'claims_on_grid', 'claims_historic')) AS "listedOn"`);
  return { ...rows[0], days: Number(await getSetting(db, 'activity_window_days')), altDays: Number(await getSetting(db, 'activity_window_alt_days')) };
}

module.exports = { readFalling, fallingAt, readFallingSetup, GROUND, CLOSED, TODAY, STATES, OPEN_BELOW, CLAIMED_FROM, OPEN_FROM_ACRES };
