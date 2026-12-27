// The Activity page: new claims per township.
//
// Two ways of saying "new", kept apart and named on the page:
//   recent  - claims BLM entered in the last N days (blm_created, whole days
//             in UTC). Complete to last week, so it is what the 90-day and
//             12-month windows use.
//   year    - claims located in one year (location date, from the listings).
//             It reaches back decades, but the latest months are thin: a
//             claim reaches a listing months after it is located.
// Only active claims are counted: a claim located in 2012 and since closed is
// in no source the app reads.
//
// A claim's township is claims.claim_township (one per claim). A claim with
// none (no shape and not placed, or outside the grid) is counted, and reported
// as not on the map.
'use strict';

const { getSetting } = require('./sync/run');
const { townshipName } = require('./tiles');
const { normalizeName } = require('./sync/claimants');

const TODAY = "(now() AT TIME ZONE 'UTC')::date";
const ENTERED = "(c.blm_created AT TIME ZONE 'UTC')::date";
const CURRENT = "h.is_current AND h.basis IN ('source', 'inferred')";
const TIERS = ['large', 'tracked', 'untracked', 'private', 'none'];
const TYPES = ['lode', 'placer', 'mill site', 'tunnel site'];
const FIRST_YEAR = 1980;

const refuse = (message) => Object.assign(new Error(message), { status: 400 });
const gone = () => Object.assign(new Error('No company or claimant like that. It may have been tagged or deleted since.'), { status: 404, staker: true });

// The filters of a request, checked. `query` is Express's req.query.
function readFilters(query, { days, altDays, thisYear }) {
  const one = (name) => (typeof query[name] === 'string' && query[name] !== '' ? query[name] : null);
  const f = { mode: 'recent', days, year: null, tier: null, type: null, company: null, name: null };
  const when = one('when') ?? 'recent';
  if (when === 'alt') f.days = altDays;
  else if (when === 'year') {
    const year = Number(one('year'));
    if (!Number.isInteger(year) || year < FIRST_YEAR || year > thisYear) throw refuse('That year is not on the slider.');
    Object.assign(f, { mode: 'year', days: null, year });
  } else if (when !== 'recent') throw refuse('That is not a period the page offers.');
  f.tier = one('tier');
  if (f.tier !== null && !TIERS.includes(f.tier)) throw refuse('That is not a tier.');
  f.type = one('type');
  if (f.type !== null && !TYPES.includes(f.type)) throw refuse('That is not a claim type.');
  const company = one('company');
  if (company !== null) {
    if (!/^\d{1,9}$/.test(company)) throw refuse('That is not a company.');
    f.company = Number(company);
  }
  f.name = one('name');
  if (f.name !== null && (f.name.length > 300 || f.name.includes('\0') || f.company !== null)) throw refuse('That is not a claimant.');
  return f;
}

// SQL conditions on claim `c` and its owner row `o`, and their parameters.
// `skipWhen` leaves the period out, for the count of every year.
function conditions(f, { skipWhen = false } = {}) {
  const where = ['c.is_open'];
  const params = [];
  const add = (value) => '$' + params.push(value);
  if (!skipWhen && f.mode === 'recent') {
    // Midnight UTC of the first day, so the index on blm_created serves.
    where.push(`c.blm_created >= ((${TODAY} - ${add(f.days)}::int)::timestamp AT TIME ZONE 'UTC')`);
  }
  if (!skipWhen && f.mode === 'year') {
    where.push(`o.location_date >= make_date(${add(f.year)}::int, 1, 1) AND o.location_date < make_date(${add(f.year + 1)}::int, 1, 1)`);
  }
  if (f.tier === 'none') where.push('o.tier IS NULL');
  else if (f.tier) where.push(`o.tier = ${add(f.tier)}`);
  if (f.type) where.push(`c.claim_type = ${add(f.type)}`);
  if (f.company !== null || f.name !== null) {
    const who = f.company !== null
      ? `a.company_id = ${add(f.company)} AND NOT a.is_masked`
      : `a.name_norm = ${add(f.name)} AND a.company_id IS NULL AND NOT a.is_masked`;
    where.push(`c.serial_number IN (SELECT h.serial_number FROM claims.claim_holder h
                  JOIN claims.claimant a ON a.id = h.claimant_id WHERE ${CURRENT} AND ${who})`);
  }
  return { where: where.join(' AND '), params };
}

// A claim that arrived since the owners were last worked out has no owner row
// yet: it is counted, with no holder known.
const FROM = `claims.claim c
       LEFT JOIN claims.claim_owner o USING (serial_number)
       LEFT JOIN claims.claim_township t USING (serial_number)`;

async function context(db) {
  const days = Number(await getSetting(db, 'activity_window_days'));
  const altDays = Number(await getSetting(db, 'activity_window_alt_days'));
  const now = (await db.query(`SELECT extract(year FROM ${TODAY})::int AS year, to_char(${TODAY}, 'YYYY-MM-DD') AS today`)).rows[0];
  return { days, altDays, thisYear: now.year, today: now.today };
}

// Who is being filtered on, for the page to name. Null when there is no such staker.
async function stakerName(db, f) {
  if (f.company !== null) {
    const found = (await db.query('SELECT name FROM claims.company WHERE id = $1', [f.company])).rows[0];
    return found ? found.name : null;
  }
  if (f.name !== null) {
    const found = await db.query('SELECT 1 FROM claims.claimant WHERE name_norm = $1 AND company_id IS NULL AND NOT is_masked LIMIT 1', [f.name]);
    return found.rowCount > 0 ? f.name : null;
  }
  return undefined;
}

async function readActivity(db, query) {
  const ctx = await context(db);
  const f = readFilters(query, ctx);
  const staker = await stakerName(db, f);
  if (staker === null) throw gone();

  const { where, params } = conditions(f);
  const found = (
    await db.query(
      `WITH base AS MATERIALIZED (
         SELECT t.plss_id, o.tier, c.claim_type, c.geo_state FROM ${FROM} WHERE ${where}
       ), per AS (
         SELECT plss_id, count(*)::int AS n FROM base WHERE plss_id IS NOT NULL GROUP BY plss_id
       )
       SELECT (SELECT count(*)::int FROM base) AS total,
              (SELECT count(*)::int FROM base WHERE plss_id IS NULL) AS unmapped,
              (SELECT coalesce(json_agg(json_build_array(plss_id, n)), '[]') FROM per) AS townships,
              (SELECT coalesce(json_agg(x ORDER BY x.n DESC, x.plss_id), '[]')
                 FROM (SELECT per.plss_id, per.n, ${townshipName('w.label')} AS label, w.state,
                              round(ST_X(ST_PointOnSurface(w.geom))::numeric, 4)::float8 AS lon,
                              round(ST_Y(ST_PointOnSurface(w.geom))::numeric, 4)::float8 AS lat
                         FROM (SELECT * FROM per ORDER BY n DESC, plss_id LIMIT 20) per
                         JOIN land.township w USING (plss_id)) x) AS top,
              (SELECT coalesce(json_agg(x ORDER BY x.n DESC, x.state), '[]')
                 FROM (SELECT geo_state AS state, count(*)::int AS n FROM base GROUP BY geo_state) x) AS states,
              (SELECT coalesce(json_object_agg(coalesce(tier, 'none'), n), '{}')
                 FROM (SELECT tier, count(*)::int AS n FROM base GROUP BY tier) x) AS tiers,
              (SELECT coalesce(json_object_agg(coalesce(claim_type, 'not known'), n), '{}')
                 FROM (SELECT claim_type, count(*)::int AS n FROM base GROUP BY claim_type) x) AS types`,
      params
    )
  ).rows[0];

  const result = {
    when: f.mode === 'year' ? 'year' : f.days === ctx.days ? 'recent' : 'alt',
    days: f.days, year: f.year, today: ctx.today,
    since: f.mode === 'recent' ? new Date(Date.parse(ctx.today) - f.days * 86400000).toISOString().slice(0, 10) : null,
    staker: staker ?? null,
    ...found,
  };
  if (f.mode === 'year') {
    // Every year under the same filters, for the bars above the slider.
    const all = conditions(f, { skipWhen: true });
    // Claims the listings give no location date are in no year: the page says how many.
    result.undated = (
      await db.query(`SELECT count(*)::int AS n FROM ${FROM} WHERE ${all.where} AND o.location_date IS NULL`, all.params)
    ).rows[0].n;
    result.years = (
      await db.query(
        `SELECT extract(year FROM o.location_date)::int AS year, count(*)::int AS n
           FROM ${FROM} WHERE ${all.where} AND o.location_date >= make_date(${FIRST_YEAR}, 1, 1)
            AND o.location_date < make_date($${all.params.length + 1}::int, 1, 1)
          GROUP BY 1 ORDER BY 1`,
        [...all.params, ctx.thisYear + 1]
      )
    ).rows;
  }
  return result;
}

// One township under the same filters: who staked there, and the claims.
async function readTownship(db, plssId, query) {
  const ctx = await context(db);
  const f = readFilters(query, ctx);
  if ((await stakerName(db, f)) === null) throw gone();
  const township = (
    await db.query(
      `SELECT plss_id, ${townshipName('label')} AS label, state,
              round(ST_X(ST_PointOnSurface(geom))::numeric, 4)::float8 AS lon,
              round(ST_Y(ST_PointOnSurface(geom))::numeric, 4)::float8 AS lat,
              (SELECT open_claims FROM claims.township_claims n WHERE n.plss_id = w.plss_id) AS "openClaims"
         FROM land.township w WHERE plss_id = $1`,
      [plssId]
    )
  ).rows[0];
  if (!township) return null;
  const { where, params } = conditions(f);
  const here = `WHERE ${where} AND t.plss_id = $${params.length + 1}`;
  const args = [...params, plssId];
  const masked = await getSetting(db, 'masked_claimant_label');
  const stakers = (
    await db.query(
      `SELECT x.company_id AS "companyId", CASE WHEN x.masked THEN $${args.length + 1} ELSE coalesce(co.name, x.name) END AS name,
              x.masked, count(*)::int AS n
         FROM (SELECT DISTINCT c.serial_number, a.is_masked AS masked,
                      CASE WHEN NOT a.is_masked THEN a.company_id END AS company_id,
                      CASE WHEN a.is_masked OR a.company_id IS NOT NULL THEN NULL ELSE a.name_norm END AS name
                 FROM ${FROM}
                 JOIN claims.claim_holder h ON h.serial_number = c.serial_number AND ${CURRENT}
                 JOIN claims.claimant a ON a.id = h.claimant_id
                ${here}) x
         LEFT JOIN claims.company co ON co.id = x.company_id
        GROUP BY 1, 2, 3 ORDER BY n DESC, name LIMIT 15`,
      [...args, masked]
    )
  ).rows;
  const claims = (
    await db.query(
      `SELECT c.serial_number AS serial, c.claim_name AS name, c.claim_type AS type,
              to_char(${ENTERED}, 'YYYY-MM-DD') AS entered, to_char(o.location_date, 'YYYY-MM-DD') AS located,
              o.tier, o.is_inferred AS inferred, t.is_placed AS placed,
              CASE WHEN a.is_masked THEN $${args.length + 1} ELSE coalesce(co.name, a.name_norm) END AS holder
         FROM ${FROM}
         LEFT JOIN claims.claimant a ON a.id = o.claimant_id
         LEFT JOIN claims.company co ON co.id = o.company_id
        ${here}
        ORDER BY ${f.mode === 'year' ? 'o.location_date' : ENTERED} DESC, c.serial_number DESC LIMIT 25`,
      [...args, masked]
    )
  ).rows;
  const total = (await db.query(`SELECT count(*)::int AS n FROM ${FROM} ${here}`, args)).rows[0].n;
  return { township, total, stakers, claims };
}

// Notices and Plans of Operations: the open cases BLM lists, each marked new
// or not for the period asked. "New" is by the day BLM entered the case; in
// the year view, by the year the case took effect or, where BLM gives no such
// day, the year its status was last decided. Tier and claim type do not
// apply to them. With a company or claimant chosen, only the cases whose named
// party is that company or claimant, matched by name, are given.
async function readOperations(db, query) {
  const ctx = await context(db);
  const f = readFilters(query, ctx);
  if ((await stakerName(db, f)) === null) throw gone();
  const isNew = f.mode === 'year'
    ? 'extract(year FROM coalesce(o.effective_date, o.disposition_date)) = $1'
    : "o.blm_created >= ((" + TODAY + " - $1::int)::timestamp AT TIME ZONE 'UTC')";
  const { rows } = await db.query(
    `SELECT o.serial_number AS serial, o.kind, o.case_name AS name, o.operator_name AS operator, o.interest, o.commodity,
            o.disposition, o.blm_product AS product, o.acres::float8 AS acres, o.geo_state AS state, o.plss_id AS plss,
            to_char(o.effective_date, 'YYYY-MM-DD') AS effective, to_char(o.expiry_date, 'YYYY-MM-DD') AS expires,
            to_char(o.disposition_date, 'YYYY-MM-DD') AS decided,
            to_char((o.blm_created AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS entered,
            round(ST_X(ST_PointOnSurface(o.geom))::numeric, 5)::float8 AS lon,
            round(ST_Y(ST_PointOnSurface(o.geom))::numeric, 5)::float8 AS lat,
            coalesce(${isNew}, false) AS "isNew"
       FROM claims.operation o WHERE o.is_listed
      ORDER BY o.blm_created DESC NULLS LAST, o.serial_number`,
    [f.mode === 'year' ? f.year : f.days]
  );
  // The named party as a claimant of the listings, where the name is the same.
  const norm = (name) => (name ? normalizeName(name) || name.toUpperCase() : null);
  const names = [...new Set(rows.map((r) => norm(r.operator)).filter(Boolean))];
  const known = new Map((
    await db.query(
      `SELECT DISTINCT ON (a.name_norm) a.name_norm, a.company_id, co.name AS company
         FROM claims.claimant a LEFT JOIN claims.company co ON co.id = a.company_id
        WHERE a.name_norm = ANY ($1) AND NOT a.is_masked ORDER BY a.name_norm, a.company_id NULLS LAST`,
      [names]
    )
  ).rows.map((r) => [r.name_norm, r]));
  let operations = rows.map((r) => {
    const match = known.get(norm(r.operator));
    return { ...r, companyId: match?.company_id ?? null, company: match?.company ?? null, claimant: match && !match.company_id ? match.name_norm : null };
  });
  if (f.company !== null) operations = operations.filter((o) => o.companyId === f.company);
  if (f.name !== null) operations = operations.filter((o) => o.claimant === f.name);
  const unlisted = (await db.query('SELECT count(*)::int AS n FROM claims.operation WHERE NOT is_listed')).rows[0].n;
  return { when: f.mode === 'year' ? 'year' : f.days === ctx.days ? 'recent' : 'alt', days: f.days, year: f.year, unlisted, operations };
}

// What the page needs before its first question.
async function readActivitySetup(db) {
  const ctx = await context(db);
  const covered = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
  const extent = (
    await db.query(
      `SELECT ST_XMin(e) AS west, ST_YMin(e) AS south, ST_XMax(e) AS east, ST_YMax(e) AS north
         FROM (SELECT ST_Extent(geom) AS e FROM land.state WHERE code = ANY ($1)) AS x`,
      [covered]
    )
  ).rows[0];
  // Empty until the claims-on-grid step has run once after the table was added.
  const ready = (await db.query('SELECT EXISTS (SELECT 1 FROM claims.claim_township) AS ready')).rows[0].ready;
  return {
    days: ctx.days, altDays: ctx.altDays, firstYear: FIRST_YEAR, thisYear: ctx.thisYear, types: TYPES, townshipsReady: ready,
    extent: extent.west === null ? null : [extent.west, extent.south, extent.east, extent.north],
  };
}

module.exports = { readActivity, readTownship, readActivitySetup, readOperations, readFilters, TIERS, TYPES, FIRST_YEAR };
