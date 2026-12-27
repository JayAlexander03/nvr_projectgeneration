// The Falling open page: ground that has lost its claim, or may soon.
//
// Two lists, kept apart:
//   closed  - claims BLM has closed (claims.closed_claim). BLM gives no closing
//             date, so the day it last changed the record stands in for it.
//             Each is measured against the active claims: ground no active claim
//             covers now is likely open, as far as claims go.
//   overdue - active claims whose maintenance fee date, as the state listing
//             gives it, has passed. BLM has not closed them; they may lapse.
// Only the states the app covers are shown. Townships are ranked by the
// evidence of their ground; whether a closed claim's own ground is open is
// judged by claims alone, and the availability shown is the whole township's.
'use strict';

const { getSetting } = require('./sync/run');
const { townshipName } = require('./tiles');
const { isBuilt } = require('./sync/targets');
const { scoreJoins } = require('./scores');
const { TIERS, TYPES } = require('./activity');

const TODAY = "(now() AT TIME ZONE 'UTC')::date";
const LISTS = ['closed', 'overdue'];
// Share of a closed claim's shape under active claims: below the first it counts
// as uncovered, from the second as covered again.
const OPEN_BELOW = 0.1;
const CLAIMED_FROM = 0.9;
const GROUND = `CASE WHEN k.open_share IS NULL THEN 'unknown' WHEN k.open_share < ${OPEN_BELOW} THEN 'open'
                     WHEN k.open_share < ${CLAIMED_FROM} THEN 'partly' ELSE 'claimed' END`;

// The best evidence of a commodity on open ground of a township: how many of the three kinds agree. Null: none.
const EVIDENCE = (code, plss) => `(SELECT CASE ${[3, 2, 1].map((n) => `WHEN g.found ? ('t_' || ${code} || '_${n}') THEN ${n}`).join(' ')} END FROM app.township_target g WHERE g.plss_id = ${plss})`;

const refuse = (message) => Object.assign(new Error(message), { status: 400 });

async function context(db) {
  const days = Number(await getSetting(db, 'activity_window_days'));
  const altDays = Number(await getSetting(db, 'activity_window_alt_days'));
  const states = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
  const today = (await db.query(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS today`)).rows[0].today;
  // Until ground is scored there is nothing to rank by but the claims.
  const commodities = !(await isBuilt(db)) ? [] : (await db.query(
    // Leased or sold ground is not staked, so nothing falls open there.
    `SELECT c.code, c.name, c.is_metal AS "isMetal" FROM app.commodity c JOIN app.mineral m USING (code)
      WHERE c.removed_at IS NULL AND m.holding IN ('claim', 'depends') ORDER BY c.priority, c.code`)).rows;
  return { days, altDays, states, today, commodities };
}

// The filters of a request, checked. `query` is Express's req.query.
function readFilters(query, { days, altDays, states, commodities = [] }) {
  const one = (name) => (typeof query[name] === 'string' && query[name] !== '' ? query[name] : null);
  const f = { list: one('list') ?? 'closed', days, type: one('type'), state: one('state'), tier: one('tier'), ground: one('ground') };
  if (!LISTS.includes(f.list)) throw refuse('That is not a list the page offers.');
  const when = one('when') ?? 'recent';
  if (when === 'alt') f.days = altDays;
  else if (when === 'all') f.days = null;
  else if (when !== 'recent') throw refuse('That is not a period the page offers.');
  if (f.type !== null && !TYPES.includes(f.type)) throw refuse('That is not a claim type.');
  if (f.state !== null && !states.includes(f.state)) throw refuse('That is not a state the app covers.');
  if (f.tier !== null && !TIERS.includes(f.tier)) throw refuse('That is not a tier.');
  if (f.ground !== null && f.ground !== 'open') throw refuse('That is not a choice the page offers.');
  // What townships are ranked by: how many kinds of evidence of a commodity agree on open ground there, the first in priority if none is named, or the number of claims.
  const rank = one('rank') ?? commodities[0]?.code ?? 'claims';
  if (rank !== 'claims' && !commodities.some((c) => c.code === rank)) throw refuse('That is not a ranking the page offers.');
  f.commodity = rank === 'claims' ? null : rank;
  // Each list has its own choices; the others are ignored, not refused, so a switch of list keeps the address valid.
  if (f.list === 'closed') f.tier = null;
  else Object.assign(f, { days: null, ground: null });
  f.when = f.list === 'overdue' ? null : f.days === null ? 'all' : f.days === days ? 'recent' : 'alt';
  return f;
}

// FROM, WHERE and parameters for one list. Closed claims are `k`; overdue
// claims are `c` with owner row `o`. Both give `plss_id`.
function source(f, ctx) {
  const params = [ctx.states];
  const add = (value) => '$' + params.push(value);
  if (f.list === 'closed') {
    const where = [
      'k.geo_state = ANY ($1)',
      // A claim back in the open layer is not closed, whatever was stored.
      'NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)',
    ];
    if (f.days !== null) where.push(`k.closed_about >= ${TODAY} - ${add(f.days)}::int`);
    if (f.type) where.push(`k.claim_type = ${add(f.type)}`);
    if (f.state) where.push(`k.geo_state = ${add(f.state)}`);
    if (f.ground === 'open') where.push(`k.open_share < ${OPEN_BELOW}`);
    return { from: 'claims.closed_claim k', where: where.join(' AND '), params, plss: 'k.plss_id', state: 'k.geo_state', type: 'k.claim_type' };
  }
  const where = ['c.is_open', 'c.geo_state = ANY ($1)', `o.next_payment_due < ${TODAY}`];
  if (f.type) where.push(`c.claim_type = ${add(f.type)}`);
  if (f.state) where.push(`c.geo_state = ${add(f.state)}`);
  if (f.tier === 'none') where.push('o.tier IS NULL');
  else if (f.tier) where.push(`o.tier = ${add(f.tier)}`);
  return {
    from: `claims.claim c JOIN claims.claim_owner o USING (serial_number)
           LEFT JOIN claims.claim_township t USING (serial_number)`,
    where: where.join(' AND '), params, plss: 't.plss_id', state: 'c.geo_state', type: 'c.claim_type',
  };
}

async function readFallingOpen(db, query) {
  const ctx = await context(db);
  const f = readFilters(query, ctx);
  const s = source(f, ctx);
  const closed = f.list === 'closed';
  const commodity = '$' + s.params.push(f.commodity);
  const found = (
    await db.query(
      `WITH base AS MATERIALIZED (
         SELECT ${s.plss} AS plss_id, ${s.state} AS state, ${s.type} AS claim_type,
                ${closed ? `${GROUND} AS ground, to_char(k.closed_about, 'YYYY-MM') AS bucket, NULL::text AS tier`
                         : `NULL::text AS ground, to_char(o.next_payment_due, 'YYYY-MM-DD') AS bucket, o.tier`}
           FROM ${s.from} WHERE ${s.where}
       ), per AS (
         SELECT plss_id, count(*)::int AS n FROM base WHERE plss_id IS NOT NULL GROUP BY plss_id
       )
       SELECT (SELECT count(*)::int FROM base) AS total,
              (SELECT count(*)::int FROM base WHERE plss_id IS NULL) AS unmapped,
              (SELECT coalesce(json_agg(json_build_array(plss_id, n)), '[]') FROM per) AS townships,
              (SELECT coalesce(json_agg(x ORDER BY x.evidence DESC NULLS LAST, x.n DESC, x.plss_id), '[]')
                 FROM (SELECT per.plss_id, per.n, per.evidence, per.availability, ${townshipName('w.label')} AS label, w.state,
                              round(ST_X(ST_PointOnSurface(w.geom))::numeric, 4)::float8 AS lon,
                              round(ST_Y(ST_PointOnSurface(w.geom))::numeric, 4)::float8 AS lat
                         FROM (SELECT per.*, p.evidence, round(p.available)::int AS availability
                                 FROM per LEFT JOIN LATERAL (
                                   SELECT ${EVIDENCE('c.code', 'per.plss_id')} AS evidence, CASE WHEN c.is_metal THEN l.avail_metal ELSE l.avail_nonmetal END AS available
                                     FROM app.commodity c
                                     LEFT JOIN app.cell_land l ON l.grid_level = 'township' AND l.cell_id = per.plss_id
                                    WHERE c.code = ${commodity}::text) p ON true
                                ORDER BY evidence DESC NULLS LAST, n DESC, plss_id LIMIT 20) per
                         JOIN land.township w USING (plss_id)) x) AS top,
              (SELECT coalesce(json_agg(x ORDER BY x.n DESC, x.state), '[]')
                 FROM (SELECT state, count(*)::int AS n FROM base GROUP BY state) x) AS states,
              (SELECT coalesce(json_object_agg(coalesce(claim_type, 'not known'), n), '{}')
                 FROM (SELECT claim_type, count(*)::int AS n FROM base GROUP BY claim_type) x) AS types,
              (SELECT coalesce(json_object_agg(ground, n), '{}')
                 FROM (SELECT ground, count(*)::int AS n FROM base WHERE ground IS NOT NULL GROUP BY ground) x) AS ground,
              (SELECT coalesce(json_object_agg(coalesce(tier, 'none'), n), '{}')
                 FROM (SELECT tier, count(*)::int AS n FROM base GROUP BY tier) x) AS tiers,
              (SELECT coalesce(json_agg(json_build_array(bucket, n) ORDER BY ${closed ? 'bucket' : 'n DESC, bucket DESC'}), '[]')
                 FROM (SELECT bucket, count(*)::int AS n FROM base GROUP BY bucket) x) AS buckets`,
      s.params
    )
  ).rows[0];
  if (closed) delete found.tiers; else delete found.ground;
  return {
    list: f.list, when: f.when, days: f.days, today: ctx.today, commodity: f.commodity,
    since: f.days === null ? null : new Date(Date.parse(ctx.today) - f.days * 86400000).toISOString().slice(0, 10),
    ...found,
  };
}

// The last holder a listing named for a claim, current or not.
const LAST_HOLDER = (serial) => `LEFT JOIN LATERAL (
    SELECT a.is_masked, coalesce(co.name, a.name_norm) AS name
      FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id
      LEFT JOIN claims.company co ON co.id = a.company_id
     WHERE h.serial_number = ${serial} AND h.basis = 'source'
     ORDER BY h.last_seen DESC, h.is_current DESC, a.is_masked, name LIMIT 1) holder ON true`;

// One township under the same filters: the claims, latest first.
async function readFallingTownship(db, plssId, query) {
  const ctx = await context(db);
  const f = readFilters(query, ctx);
  const township = (
    await db.query(
      `SELECT plss_id, ${townshipName('label')} AS label, state,
              round(ST_X(ST_PointOnSurface(geom))::numeric, 4)::float8 AS lon,
              round(ST_Y(ST_PointOnSurface(geom))::numeric, 4)::float8 AS lat,
              coalesce((SELECT open_claims FROM claims.township_claims n WHERE n.plss_id = w.plss_id), 0) AS "openClaims"
         FROM land.township w WHERE plss_id = $1`,
      [plssId]
    )
  ).rows[0];
  if (!township) return null;
  const s = source(f, ctx);
  const here = `${s.where} AND ${s.plss} = $${s.params.length + 1}`;
  const args = [...s.params, plssId];
  const masked = await getSetting(db, 'masked_claimant_label');
  const label = '$' + (args.length + 1);
  const claims = f.list === 'closed'
    ? await db.query(
      `SELECT k.serial_number AS serial, k.claim_name AS name, k.claim_type AS type, k.acres::float8 AS acres,
              to_char(k.closed_about, 'YYYY-MM-DD') AS closed, k.closed_basis AS basis, ${GROUND} AS ground,
              CASE WHEN holder.is_masked THEN ${label} ELSE holder.name END AS holder
         FROM ${s.from} ${LAST_HOLDER('k.serial_number')}
        WHERE ${here} ORDER BY k.closed_about DESC, k.serial_number DESC LIMIT 50`,
      [...args, masked]
    )
    : await db.query(
      `SELECT c.serial_number AS serial, c.claim_name AS name, c.claim_type AS type,
              to_char(o.next_payment_due, 'YYYY-MM-DD') AS due, to_char(o.location_date, 'YYYY-MM-DD') AS located,
              o.tier, o.is_inferred AS inferred,
              CASE WHEN a.is_masked THEN ${label} ELSE coalesce(co.name, a.name_norm) END AS holder
         FROM ${s.from}
         LEFT JOIN claims.claimant a ON a.id = o.claimant_id
         LEFT JOIN claims.company co ON co.id = o.company_id
        WHERE ${here} ORDER BY o.next_payment_due, c.serial_number LIMIT 50`,
      [...args, masked]
    );
  const totals = (
    await db.query(
      `SELECT count(*)::int AS total${f.list === 'closed' ? `, count(*) FILTER (WHERE k.open_share < ${OPEN_BELOW})::int AS uncovered` : ''}
         FROM ${s.from} WHERE ${here}`,
      args
    )
  ).rows[0];
  // The scores of the ground, for the commodity ranked by.
  const scores = f.commodity === null ? null : (
    await db.query(
      `SELECT c.name, ${EVIDENCE('c.code', '$2')} AS evidence, coalesce(m.points, 0) AS points,
              round(CASE WHEN c.is_metal THEN l.avail_metal ELSE l.avail_nonmetal END)::int AS availability,
              (SELECT n.holding_note FROM app.mineral n WHERE n.code = c.code) AS "holdingNote",
              c.metals_doubt AS "metalsDoubt", CASE WHEN c.metals_doubt IS NOT NULL THEN round(l.avail_metal - l.avail_nonmetal)::int END AS "metalsOnly"
         FROM app.commodity c ${scoreJoins('township', '$2')}
         LEFT JOIN app.cell_land l ON l.grid_level = 'township' AND l.cell_id = $2 WHERE c.code = $1`,
      [f.commodity, plssId]
    )
  ).rows[0];
  return { township, scores, ...totals, claims: claims.rows };
}

// What the page needs before its first question.
async function readFallingSetup(db) {
  const ctx = await context(db);
  const extent = (
    await db.query(
      `SELECT ST_XMin(e) AS west, ST_YMin(e) AS south, ST_XMax(e) AS east, ST_YMax(e) AS north
         FROM (SELECT ST_Extent(geom) AS e FROM land.state WHERE code = ANY ($1)) AS x`,
      [ctx.states]
    )
  ).rows[0];
  const stored = (
    await db.query(
      `SELECT count(*)::int AS closed, to_char(min(closed_about), 'YYYY-MM-DD') AS "closedFrom",
              count(*) FILTER (WHERE NOT (geo_state = ANY ($1)) OR geo_state IS NULL)::int AS elsewhere
         FROM claims.closed_claim`,
      [ctx.states]
    )
  ).rows[0];
  // The day the closed list and the listings were last copied.
  const synced = (
    await db.query(
      `SELECT to_char(max(finished_at) FILTER (WHERE source_code = 'blm_claims_closed') AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS closed,
              to_char(max(finished_at) FILTER (WHERE source_code LIKE 'claims\\_%' AND source_code NOT IN ('claims_inferred', 'claims_on_grid', 'claims_historic'))
                      AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS listings
         FROM meta.sync_run WHERE status IN ('ok', 'warning')`
    )
  ).rows[0];
  return {
    days: ctx.days, altDays: ctx.altDays, commodities: ctx.commodities, types: TYPES, states: ctx.states, stored, synced,
    extent: extent.west === null ? null : [extent.west, extent.south, extent.east, extent.north],
  };
}

module.exports = { readFallingOpen, readFallingTownship, readFallingSetup, readFilters, OPEN_BELOW, CLAIMED_FROM };
