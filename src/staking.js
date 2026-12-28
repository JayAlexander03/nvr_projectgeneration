// Recent staking for the Explorer: the groups of one period, one group in full, the claims by township, those located in some years, and Notices and Plans of Operations.
'use strict';

const { inTransaction } = require('./db');
const { getSetting } = require('./sync/run');
const { normalizeName } = require('./sync/claimants');
const { PERIODS } = require('./sync/staking-groups');
const { readFilters } = require('./claim-filters');
const { STATES } = require('./falling-open');

const refuse = (status, message) => Object.assign(new Error(message), { status });
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`;
const LISTED_CLAIMS = 25;
const LISTED_OPERATIONS = 10;
const FIRST_YEAR = 1980;

// Private Individuals are many people under one name, so each of their groups is a staker of its own, as is each without a holder.
const GROUP = `g.id::float8 AS id, g.days, g.kind, g.company_id AS "companyId", CASE WHEN g.kind = 'company' THEN co.name ELSE g.name END AS name,
  cardinality(g.serials) AS claims, g.inferred, ${day('g.newest')} AS newest, ${day('g.oldest')} AS oldest,
  ARRAY[round(ST_X(g.middle)::numeric, 5), round(ST_Y(g.middle)::numeric, 5)]::float8[] AS at,
  ARRAY[round(ST_XMin(g.geom)::numeric, 5), round(ST_YMin(g.geom)::numeric, 5), round(ST_XMax(g.geom)::numeric, 5), round(ST_YMax(g.geom)::numeric, 5)]::float8[] AS box`;

async function readStakingSetup(db) {
  const state = (await db.query(`SELECT ${day('as_of')} AS day FROM app.staking_state`)).rows[0];
  const thisYear = (await db.query("SELECT extract(year FROM now() AT TIME ZONE 'UTC')::int AS year")).rows[0].year;
  return { built: Boolean(state), asOf: state?.day ?? null, periods: PERIODS, spans: Object.keys(SPANS).map(Number), firstYear: FIRST_YEAR, thisYear };
}

const periodOf = (value) => {
  const days = Number(value);
  if (!PERIODS.includes(days)) throw refuse(400, 'That is not a period the map offers.');
  return days;
};

const countOperations = async (db, isNew, args) => (
  await db.query(
    `SELECT count(*)::int AS "all", count(*) FILTER (WHERE geom IS NULL)::int AS "allMissing", count(*) FILTER (WHERE is_new)::int AS recent, count(*) FILTER (WHERE is_new AND geom IS NULL)::int AS "recentMissing"
       FROM (SELECT geom, coalesce(${isNew}, false) AS is_new FROM claims.operation WHERE is_listed AND geo_state = ANY (${STATES})) x`,
    args
  )
).rows[0];

async function readGroups(db, query) {
  const days = periodOf(query.days);
  const { built, asOf } = await readStakingSetup(db);
  const { rows } = await db.query(
    // The group of holders of its first claim: they are of one holder. `kinds`: how many lode and placer claims, and sites.
    `SELECT ${GROUP}, coalesce(o.tier, 'none') AS tier, k.kinds
       FROM app.staking_group g LEFT JOIN claims.company co ON co.id = g.company_id LEFT JOIN claims.claim_owner o ON o.serial_number = g.serials[1]
       CROSS JOIN LATERAL (SELECT jsonb_object_agg(type, n) AS kinds FROM (
         SELECT CASE WHEN c.claim_type IN ('mill site', 'tunnel site') THEN 'site' ELSE coalesce(c.claim_type, 'not known') END AS type, count(*)::int AS n
           FROM unnest(g.serials) AS s (serial_number) JOIN claims.claim c USING (serial_number) GROUP BY 1) x) k
      WHERE g.days = $1 ORDER BY claims DESC, g.id`,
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
  const operations = await countOperations(db, "blm_created >= ($1::date - $2::int)::timestamp AT TIME ZONE 'UTC'", [asOf, days]);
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

// What the choices leave of the active claims (?type=, ?tier=, ?company= or ?name=), as a FROM clause: claim c, its owner o, the claimant a.
// The holder is the lead one, as everywhere on the map.
function narrowed(query) {
  const f = readFilters(query);
  const params = [];
  const add = (value) => '$' + params.push(value);
  const where = ['c.is_open', `c.geo_state = ANY (${STATES})`];
  if (f.types) where.push(`c.claim_type = ANY (${add(f.types)})`);
  if (f.tier) where.push(f.tier === 'none' ? 'o.tier IS NULL' : `o.tier = ${add(f.tier)}`);
  if (f.company !== null) where.push(`o.company_id = ${add(f.company)}`);
  if (f.name !== null) where.push(`o.company_id IS NULL AND NOT a.is_masked AND a.name_norm = ${add(f.name)}`);
  return { params, add, from: `FROM claims.claim c LEFT JOIN claims.claim_owner o USING (serial_number) LEFT JOIN claims.claimant a ON a.id = o.claimant_id WHERE ${where.join(' AND ')}` };
}

// These read hundreds of thousands of claims, and the map can ask for several at once. Each on one worker: the memory Docker lets
// workers share is small, and two such queries can fill it.
async function onOneWorker(pool, work) {
  const client = await pool.connect();
  try {
    return await inTransaction(client, async () => {
      await client.query('SET LOCAL max_parallel_workers_per_gather = 0');
      return work(client);
    });
  } finally { client.release(); }
}

// A point in the middle of each township, and its box.
const readTownshipPlaces = async (db, ids) => new Map((
  await db.query(
    `SELECT w.plss_id, ARRAY[round(ST_X(p)::numeric, 5), round(ST_Y(p)::numeric, 5)]::float8[] AS at,
            ARRAY[round(ST_XMin(w.geom)::numeric, 5), round(ST_YMin(w.geom)::numeric, 5), round(ST_XMax(w.geom)::numeric, 5), round(ST_YMax(w.geom)::numeric, 5)]::float8[] AS box
       FROM land.township w, ST_PointOnSurface(w.geom) p WHERE w.plss_id = ANY ($1)`, [ids])
).rows.map((r) => [r.plss_id, r]));

// Dots for the map zoomed out: how many claims a township has in each step of the colours. Step 0 is the newest.
// `rows`: how many of a township and step, a pair more than once where they differ in more.
function dotsOf(rows, places) {
  const dots = new Map();
  const missing = {}; // step -> claims without a known township
  for (const { plss_id: id, step, claims } of rows) {
    if (!places.has(id)) { missing[step] = (missing[step] ?? 0) + claims; continue; }
    const dot = dots.get(step + ' ' + id) ?? { step, claims: 0, at: places.get(id).at };
    dot.claims += claims;
    dots.set(step + ' ' + id, dot);
  }
  return { townships: [...dots.values()], missing };
}

// The active claims entered before the newest step of ?days=, which the groups show. Steps 1 to 4 are as long as the newest; 5 is all that is older.
// BLM loaded its old records in January 2021, so for those the day says no more than "older".
const OLDEST_STEP = 5;
async function readTownships(db, query) {
  const days = periodOf(query.days);
  const { params, add, from } = narrowed(query);
  const { asOf } = await readStakingSetup(db);
  if (asOf === null) return { townships: [], missing: {} };
  const age = `(${add(asOf)}::date - (c.blm_created AT TIME ZONE 'UTC')::date)`;
  const step = `least((${age} - 1) / ${add(days)}::int, ${OLDEST_STEP})`;
  return onOneWorker(db, async (client) => {
    const { rows } = await client.query(
      `SELECT t.plss_id, x.step, count(*)::int AS claims FROM (SELECT c.serial_number, coalesce(${step}, ${OLDEST_STEP}) AS step ${from} AND (${age} > ${add(days)}::int OR c.blm_created IS NULL)) x
         LEFT JOIN claims.claim_township t USING (serial_number) GROUP BY 1, 2 ORDER BY 2, 1`, params);
    return dotsOf(rows, await readTownshipPlaces(client, [...new Set(rows.map((r) => r.plss_id))]));
  });
}

// The claims located in the ?span= years up to ?year= and still active: by township and step of the colours, by township and holder,
// and how many there are of every year under the same choices. The date is that of the listings, which reach back decades; the latest
// months are thin, as a claim reaches a listing months after it was located.
const SPANS = { 1: 3, 3: 12, 5: 12, 10: 24 }; // years -> months of a step
async function readLocated(db, query) {
  const { thisYear } = await readStakingSetup(db);
  const year = /^\d{4}$/.test(query.year ?? '') ? Number(query.year) : NaN;
  const span = query.span === undefined ? 1 : /^\d{1,2}$/.test(query.span) ? Number(query.span) : NaN;
  if (!Object.hasOwn(SPANS, span)) throw refuse(400, 'That is not a number of years the map offers.');
  if (!(year - span + 1 >= FIRST_YEAR && year <= thisYear)) throw refuse(400, 'Those are not years the map offers.');
  const { params, add, from } = narrowed(query);
  const month = '(extract(year FROM o.location_date)::int * 12 + extract(month FROM o.location_date)::int)';
  const { years, rows, places } = await onOneWorker(db, async (client) => {
    const all = (await client.query(`SELECT extract(year FROM o.location_date)::int AS year, count(*)::int AS n ${from} GROUP BY 1 ORDER BY 1`, params)).rows;
    const found = (await client.query(
      `WITH found AS (
         SELECT t.plss_id, o.step, CASE WHEN a.is_masked THEN 'private' WHEN o.company_id IS NOT NULL THEN 'company' ELSE 'claimant' END AS kind,
                CASE WHEN NOT a.is_masked THEN o.company_id END AS company_id, CASE WHEN NOT a.is_masked AND o.company_id IS NULL THEN a.name_norm END AS holder, count(*)::int AS claims, min(o.serial_number) AS serial
           FROM (SELECT c.serial_number, o.company_id, o.claimant_id, (${add(year * 12 + 12)}::int - ${month}) / ${SPANS[span]} AS step
                   ${from} AND o.location_date >= make_date(${add(year - span + 1)}::int, 1, 1) AND o.location_date < make_date(${add(year + 1)}::int, 1, 1)) o
           JOIN claims.claimant a ON a.id = o.claimant_id LEFT JOIN claims.claim_township t USING (serial_number) GROUP BY 1, 2, 3, 4, 5)
       SELECT f.plss_id, f.step, f.kind, f.company_id AS "companyId", CASE WHEN f.kind = 'company' THEN co.name ELSE f.holder END AS name, f.claims, f.serial
         FROM found f LEFT JOIN claims.company co ON co.id = f.company_id ORDER BY f.step, f.plss_id, name`, params)).rows;
    return { years: all, rows: found, places: await readTownshipPlaces(client, [...new Set(found.map((r) => r.plss_id))]) };
  });
  // Of one holder in one township, whatever the step. The report opens on one of its newest claims.
  const groups = new Map();
  for (const { plss_id: id, kind, companyId, name, claims, serial } of rows) {
    if (!places.has(id)) continue;
    const key = JSON.stringify([id, kind, companyId, name]);
    const group = groups.get(key) ?? { id: groups.size + 1, inferred: 0, kind, companyId, name, claims: 0, serial, at: places.get(id).at, box: places.get(id).box };
    group.claims += claims;
    groups.set(key, group);
  }
  const dots = dotsOf(rows, places);
  return {
    year, span, total: years.filter((y) => y.year !== null && y.year > year - span && y.year <= year).reduce((sum, y) => sum + y.n, 0),
    undated: years.find((y) => y.year === null)?.n ?? 0, years: years.filter((y) => y.year >= FIRST_YEAR && y.year <= thisYear),
    townships: dots.townships, missing: Object.values(dots.missing).reduce((sum, n) => sum + n, 0), masked: await getSetting(db, 'masked_claimant_label'),
    operations: await countOperations(db, 'extract(year FROM coalesce(effective_date, disposition_date)) BETWEEN $1 AND $2', [year - span + 1, year]),
    groups: [...groups.values()].sort((x, y) => y.claims - x.claims),
  };
}

// A place on one claim, for the report: the middle of its township may hold none of the claims.
// Rounding can move a point in a sliver off the claim: the middle of its widest part then, which takes longer to find.
async function readClaimPlace(db, serial) {
  const { rows } = await db.query(
    `SELECT CASE WHEN ST_Intersects(g, r) THEN ARRAY[ST_X(r), ST_Y(r)]
                 ELSE (SELECT ARRAY[round(ST_X(m)::numeric, 5), round(ST_Y(m)::numeric, 5)]::float8[] FROM (SELECT (ST_MaximumInscribedCircle(g)).center AS m) y) END AS place
       FROM (SELECT g, ST_SetSRID(ST_MakePoint(round(ST_X(q)::numeric, 5), round(ST_Y(q)::numeric, 5)), 4326) AS r
               FROM (SELECT coalesce((SELECT geom FROM claims.claim WHERE serial_number = $1),
                                     (SELECT geom FROM claims.claim_placement WHERE serial_number = $1 ORDER BY ST_X(ST_Centroid(geom)) LIMIT 1)) AS g) x,
                    ST_PointOnSurface(g) q WHERE g IS NOT NULL) z`, [serial]);
  return { place: rows[0]?.place ?? null };
}

// Of a company (?company=) or a claimant linked to none (?name=): the serial numbers of the cases BLM lists that name it, and the
// active claims it holds together with someone else who leads them, by that leader. The map draws those as the leader's.
async function readParty(db, query) {
  const f = readFilters(query);
  if (f.company === null && f.name === null) throw refuse(400, 'A company or a claimant is needed.');
  const { rows } = await db.query('SELECT serial_number AS serial, operator_name AS operator FROM claims.operation WHERE is_listed AND operator_name IS NOT NULL ORDER BY 1');
  const names = new Set((await db.query('SELECT DISTINCT name_norm FROM claims.claimant WHERE NOT is_masked AND ' + (f.company === null ? 'company_id IS NULL AND name_norm = $1' : 'company_id = $1'), [f.company ?? f.name])).rows.map((r) => r.name_norm));
  const who = f.company === null ? 'a.company_id IS NULL AND a.name_norm = $1' : 'a.company_id = $1';
  const led = f.company === null ? 'w.company_id IS NULL AND w.name_norm = $1' : 'o.company_id = $1';
  const shared = (await db.query(
    `SELECT CASE WHEN w.is_masked THEN $2 ELSE coalesce(co.name, w.name_norm) END AS name, count(*)::int AS claims
       FROM (SELECT DISTINCT h.serial_number FROM claims.claimant a JOIN claims.claim_holder h ON h.claimant_id = a.id AND h.is_current WHERE NOT a.is_masked AND ${who}) held
       JOIN claims.claim c USING (serial_number) JOIN claims.claim_owner o USING (serial_number)
       JOIN claims.claimant w ON w.id = o.claimant_id LEFT JOIN claims.company co ON co.id = o.company_id
      WHERE c.is_open AND c.geo_state = ANY (${STATES}) AND (${led}) IS NOT TRUE GROUP BY 1 ORDER BY 2 DESC, 1`,
    [f.company ?? f.name, await getSetting(db, 'masked_claimant_label')])).rows;
  return { cases: rows.filter((r) => names.has(normalizeName(r.operator) || r.operator.toUpperCase())).map((r) => r.serial), shared };
}

module.exports = { readStakingSetup, readGroups, readGroup, readOperation, readTownships, readLocated, readClaimPlace, readParty };
