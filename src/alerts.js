// The Alerts page: what the alerts step raised, what the ground there is worth now, and the owner's dismissals.
'use strict';

const { possibleEvidence } = require('./ranked');
const { townshipName } = require('./tiles');
const { isBuilt } = require('./sync/targets');
const { getSetting } = require('./sync/run');
const { OPEN_BELOW, OPEN_FROM_ACRES } = require('./falling-open');

const KINDS = ['company_stakes', 'township_burst', 'ground_open', 'operation_new', 'operation_gone', 'candidate_conflict'];
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

const COLUMNS = `a.id::int, a.kind, a.sync_run_id::int AS run, a.raised_at AS raised,
  a.company_id AS "companyId", a.candidate_id AS "candidateId", (SELECT d.commodity_code FROM app.candidate d WHERE d.id = a.candidate_id) AS "candidateCommodity", a.plss_id AS plss, a.case_number AS "caseNumber", a.geo_state AS state, a.n, a.detail,
  a.dismissed_at IS NOT NULL AS dismissed`;

// A staking burst whose every claim is in the alerts of one tracked company is the same news: it is shown as part of the one that
// has most of them, and dismissed and brought back with it. Only while both wait, or both are dismissed. Rows (id, part_of).
const PART = `(
  WITH shared AS (
    SELECT b.id, a.id AS part_of, coalesce(a.company_id, -a.id) AS company, count(*) AS n
      FROM app.alert b JOIN app.alert_claim x ON x.alert_id = b.id JOIN app.alert_claim y ON y.serial_number = x.serial_number
      JOIN app.alert a ON a.id = y.alert_id AND a.kind = 'company_stakes' AND (a.dismissed_at IS NULL) = (b.dismissed_at IS NULL)
     WHERE b.kind = 'township_burst' GROUP BY 1, 2, 3
  ), whole AS (
    -- A claim is alerted on once per company, so the alerts of one company never count it twice.
    SELECT *, sum(n) OVER (PARTITION BY id, company) AS every FROM shared
  ), size AS (
    SELECT alert_id AS id, count(*) AS claims FROM app.alert_claim GROUP BY 1
  )
  SELECT DISTINCT ON (id) id, part_of FROM whole JOIN size USING (id) WHERE every >= claims ORDER BY id, n DESC, part_of DESC)`;

async function openCount(db) {
  return (await db.query(`SELECT count(*)::int AS n FROM app.alert a WHERE dismissed_at IS NULL AND id NOT IN (SELECT id FROM ${PART} p)`)).rows[0].n;
}
// The alerts given, with those shown as part of them.
const withParts = async (db, ids) => [...ids, ...(await db.query(`SELECT id::int FROM ${PART} p WHERE part_of = ANY ($1::bigint[])`, [ids])).rows.map((r) => r.id)];

// ?show=open (default) or all; ?kind=... narrows. The newest 500.
async function readAlerts(db, query) {
  const one = (name) => (typeof query[name] === 'string' && query[name] !== '' ? query[name] : null);
  const show = one('show') ?? 'open';
  if (!['open', 'all'].includes(show)) throw refuse('That is not a choice the page offers.');
  const kind = one('kind');
  if (kind !== null && !KINDS.includes(kind)) throw refuse('That is not a kind of alert.');
  const where = [show === 'open' ? 'a.dismissed_at IS NULL' : 'true'];
  const params = [];
  where.push('a.id NOT IN (SELECT id FROM part)');
  // One that holds an alert of the kind asked for counts as of that kind too.
  if (kind) where.push(`(a.kind = $${params.push(kind)} OR EXISTS (SELECT 1 FROM part JOIN app.alert b ON b.id = part.id WHERE part.part_of = a.id AND b.kind = $${params.length}))`);
  const alerts = (
    await db.query(`WITH part AS MATERIALIZED (SELECT * FROM ${PART} p) SELECT ${COLUMNS},
        (SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'kind', b.kind, 'n', b.n, 'label', b.detail->>'label', 'state', b.geo_state) ORDER BY b.n DESC, b.id), '[]')
           FROM part JOIN app.alert b ON b.id = part.id WHERE part.part_of = a.id) AS parts
      FROM app.alert a WHERE ${where.join(' AND ')} ORDER BY a.raised_at DESC, a.kind, a.n DESC, a.id LIMIT 500`, params)
  ).rows;
  const counts = (
    await db.query(
      `SELECT kind, count(*) FILTER (WHERE dismissed_at IS NULL)::int AS open, count(*)::int AS total FROM app.alert GROUP BY kind`
    )
  ).rows;
  const lastRun = (
    await db.query(
      `SELECT finished_at AS at, message FROM meta.sync_run
        WHERE source_code = 'alerts' AND status IN ('ok', 'warning') ORDER BY id DESC LIMIT 1`
    )
  ).rows[0] ?? null;
  const settings = Object.fromEntries((
    await db.query("SELECT key, value FROM meta.setting WHERE key IN ('alert_burst_claims', 'alert_burst_days', 'alert_company_days')")
  ).rows.map((r) => [r.key, Number(r.value)]));
  const matching = (await db.query(`WITH part AS MATERIALIZED (SELECT * FROM ${PART} p) SELECT count(*)::int AS n FROM app.alert a WHERE ${where.join(' AND ')}`, params)).rows[0].n;
  return { open: await openCount(db), show, kind, matching, counts, lastRun, burst: settings.alert_burst_claims, burstDays: settings.alert_burst_days, companyDays: settings.alert_company_days, alerts };
}

// Dismisses one alert, or brings it back.
async function setDismissed(db, id, dismissed) {
  if (!Number.isInteger(id)) throw refuse('No such alert.', 404);
  const done = await db.query(
    `UPDATE app.alert SET dismissed_at = CASE WHEN $2 THEN coalesce(dismissed_at, now()) END WHERE id = ANY ($1::bigint[]) RETURNING id`,
    [await withParts(db, [id]), dismissed]
  );
  if (done.rowCount === 0) throw refuse('No such alert.', 404);
  return { open: await openCount(db) };
}

// Dismisses the alerts the page names: those it was showing, and no other, so
// that nothing raised since, or beyond what the page lists, goes unseen.
async function dismissMany(db, body) {
  const ids = body ? body.ids : undefined;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every((id) => Number.isInteger(id) && id > 0)) {
    throw refuse('The page did not say which alerts it was showing.');
  }
  const done = await db.query('UPDATE app.alert SET dismissed_at = now() WHERE dismissed_at IS NULL AND id = ANY ($1::bigint[]) RETURNING id::int', [await withParts(db, ids)]);
  return { dismissed: done.rows.filter((r) => ids.includes(r.id)).length, open: await openCount(db) };
}

// ------------------------------------------------- what the ground is worth now

const NEAR = 1000; // metres around new claims, as the nearest ring but one of closeness
const AROUND = 'ST_Expand(d.g, 0.0145, 0.0092)'; // that far in degrees, up to the 49th parallel
const MOST = 60; // alerts in one question
const LISTED = 5; // closed claims named in one alert

// The best evidence per commodity on pieces of open ground, given as lists (alert, section, part, claims near it), and a point on it. Only of
// blocks with room for $5 claims, as the map draws them. Of equals the one near most of the claims, then ground under no claim, then the roomier.
const EVIDENCE = `WITH ground AS (SELECT id, section_id, part, max(claims) AS claims FROM unnest($1::bigint[], $2::text[], $3::text[], $4::int[]) AS g (id, section_id, part, claims) GROUP BY 1, 2, 3)
  SELECT DISTINCT ON (x.id, x.code) x.id::int, x.code, x.name, x.rank, x.part = 'partly' AS partly, x.claims, ${townshipName('w.label')} AS township,
         round(ST_X(p)::numeric, 5)::float8 AS lon, round(ST_Y(p)::numeric, 5)::float8 AS lat
    FROM (SELECT g.id, g.claims, k.code, k.name, (t.found->>('l_' || k.code))::int AS rank, (t.found->>('r_' || k.code))::int AS room, t.section_id, t.part
            FROM ground g JOIN app.section_target t USING (section_id, part) JOIN app.commodity_shown k ON t.found ? ('l_' || k.code)) x
    JOIN app.section_open o USING (section_id, part) JOIN app.ranked_section s USING (section_id) LEFT JOIN land.township w ON w.plss_id = s.plss_id
    CROSS JOIN LATERAL ST_PointOnSurface(o.geom) p
   WHERE x.rank > 0 AND x.room >= $5 ORDER BY x.id, x.code, x.rank DESC, x.claims DESC, x.part, x.room DESC, x.section_id`;

// ?ids=1,2,3. Per alert, as the ground is now and not as it was when the alert was raised:
//   of new claims and cases  `at`: where most of them lie; `sections`: how many have likely open ground within 1 km; `evidence` there
//   of closed claims         `claims`: the ground of each, open or what covers most of it, and a point on it; `more`: those not listed;
//                            `evidence` on what is open. One whose ground has active claims again is left out.
async function readGround(db, query) {
  const ids = typeof query.ids === 'string' && /^\d{1,9}(,\d{1,9})*$/.test(query.ids) ? [...new Set(query.ids.split(',').map(Number))] : [];
  if (ids.length === 0 || ids.length > MOST) throw refuse('The page did not say which alerts it was showing.');
  if (!(await isBuilt(db))) return { ranked: false, possible: {}, ground: {} };
  const ground = {};
  const pieces = []; // of open ground: [alert, section, part, claims in the cluster beside it]

  // Taken cluster by cluster, as the claims of one alert can lie far apart. `at` is in the one with most claims.
  for (const row of (await db.query(
    `WITH shape AS MATERIALIZED (
       SELECT x.alert_id AS id, coalesce(c.geom, p.geom) AS g, count(*)::int AS claims FROM app.alert a JOIN app.alert_claim x ON x.alert_id = a.id
         JOIN claims.claim c USING (serial_number) LEFT JOIN claims.claim_placement p ON c.geom IS NULL AND p.serial_number = c.serial_number
        WHERE a.kind IN ('company_stakes', 'township_burst') AND a.id = ANY ($1::bigint[]) GROUP BY 1, 2
       UNION ALL SELECT a.id, o.geom, 1 FROM app.alert a JOIN claims.operation o ON o.serial_number = a.case_number WHERE a.kind = 'operation_new' AND a.id = ANY ($1::bigint[])
     ), cluster AS MATERIALIZED (
       SELECT u.id, d.path[1] AS nr, d.geom AS g, ST_Transform(d.geom, 5070) AS m,
              (SELECT sum(s.claims) FROM shape s WHERE s.id = u.id AND ST_Intersects(ST_PointOnSurface(s.g), d.geom))::int AS claims
         FROM (SELECT id, ST_Union(g, 1e-9) AS g FROM shape WHERE g IS NOT NULL GROUP BY 1) u CROSS JOIN LATERAL ST_Dump(u.g) d
     )
     SELECT b.id::int, b.claims, round(ST_X(p)::numeric, 5)::float8 AS lon, round(ST_Y(p)::numeric, 5)::float8 AS lat,
            (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_array(o.section_id, o.part, coalesce(d.claims, 0))), '[]') FROM cluster d
               JOIN app.section_open o ON o.geom && ${AROUND} AND ST_DWithin(ST_Transform(o.geom, 5070), d.m, ${NEAR}) WHERE d.id = b.id) AS open
       FROM (SELECT DISTINCT ON (id) id, claims, ST_PointOnSurface(g) AS p FROM cluster ORDER BY id, claims DESC NULLS LAST, ST_Area(m) DESC, nr) b`, [ids])).rows) {
    ground[row.id] = { at: { lon: row.lon, lat: row.lat }, claims: null, most: row.claims, sections: new Set(row.open.map(([section]) => section)).size, evidence: [] };
    for (const [section, part, claims] of row.open) pieces.push([row.id, section, part, claims]);
  }

  const claims = (await db.query(
    `WITH closed AS MATERIALIZED (
      SELECT a.id, k.serial_number AS serial, k.claim_name AS name, k.closed_about, k.geom FROM app.alert a
        JOIN app.alert_claim x ON x.alert_id = a.id JOIN claims.closed_claim k USING (serial_number)
       WHERE a.kind = 'ground_open' AND a.id = ANY ($1::bigint[]) AND k.geom IS NOT NULL AND k.open_share < ${OPEN_BELOW}
         AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)
    ), piece AS MATERIALIZED (
      SELECT k.id, k.serial, o.section_id, o.part, z.g, ST_Area(z.g::geography) / 4046.8564224 AS land, o.acres / nullif(o.land_acres, 0) AS share
        FROM closed k JOIN app.section_open o ON ST_Intersects(o.geom, k.geom) CROSS JOIN LATERAL (SELECT ST_CollectionExtract(ST_Intersection(o.geom, k.geom, 1e-9), 3) AS g) z
       WHERE ST_Area(z.g::geography) / 4046.8564224 >= ${OPEN_FROM_ACRES}
    )
     SELECT k.id::int, k.serial, k.name, to_char(k.closed_about, 'YYYY-MM-DD') AS closed, (ST_Area(k.geom::geography) / 4046.8564224)::float8 AS acres,
            (SELECT coalesce(sum(land) FILTER (WHERE part = 'free'), 0) FROM piece p WHERE p.id = k.id AND p.serial = k.serial)::float8 AS free,
            (SELECT coalesce(sum(land * share) FILTER (WHERE part = 'partly'), 0) FROM piece p WHERE p.id = k.id AND p.serial = k.serial)::float8 AS partly,
            round(ST_X(at.p)::numeric, 5)::float8 AS lon, round(ST_Y(at.p)::numeric, 5)::float8 AS lat, why.manager, why.area, why.withdrawn,
            (SELECT coalesce(jsonb_agg(jsonb_build_array(p.section_id, p.part)), '[]') FROM piece p WHERE p.id = k.id AND p.serial = k.serial) AS open
       FROM closed k CROSS JOIN LATERAL (SELECT ST_PointOnSurface(coalesce((SELECT g FROM piece p WHERE p.id = k.id AND p.serial = k.serial ORDER BY part, land DESC LIMIT 1), k.geom)) AS p) at
       CROSS JOIN LATERAL (
         SELECT (SELECT f.agency_code FROM land.surface f WHERE f.land_class <> 'open' AND ST_Intersects(f.geom, k.geom) AND ST_Area(ST_Intersection(f.geom, k.geom, 1e-9)) >= 0.5 * ST_Area(k.geom) LIMIT 1) AS manager,
                (SELECT coalesce(d.name, '') FROM land.designation d WHERE d.closes_land AND ST_Intersects(d.geom, k.geom) AND ST_Area(ST_Intersection(d.geom, k.geom, 1e-9)) >= 0.5 * ST_Area(k.geom) ORDER BY d.name LIMIT 1) AS area,
                EXISTS (SELECT 1 FROM land.withdrawal w WHERE w.is_current AND coalesce(w.effect, '') NOT IN ('open', 'closes_nonmetallic') AND ST_Intersects(w.geom, k.geom)) AS withdrawn) why
      ORDER BY k.id, free DESC, partly DESC, k.serial`, [ids])).rows;
  for (const { id } of (await db.query("SELECT id::int FROM app.alert a WHERE kind = 'ground_open' AND id = ANY ($1::bigint[]) AND EXISTS (SELECT 1 FROM app.alert_claim x WHERE x.alert_id = a.id)", [ids])).rows) ground[id] = { claims: [], more: 0, open: 0, evidence: [] };
  for (const { id, open, ...c } of claims) {
    for (const [section, part] of open) pieces.push([id, section, part, 1]);
    const g = ground[id];
    if (c.free + c.partly > 0) g.open += 1;
    if (g.claims.length < LISTED) g.claims.push(c); else g.more += 1;
  }
  const least = Number(await getSetting(db, 'target_min_claims'));
  for (const { id, claims: beside, township, ...e } of (await db.query(EVIDENCE, [...[0, 1, 2, 3].map((k) => pieces.map((p) => p[k])), least])).rows) {
    // Named where it is not beside most of the claims.
    ground[id].evidence.push({ ...e, township: ground[id].most > beside ? township : null });
  }
  const order = new Map((await db.query('SELECT code FROM app.commodity_shown ORDER BY followed DESC, priority, code')).rows.map((r, i) => [r.code, i]));
  for (const g of Object.values(ground)) g.evidence.sort((a, b) => order.get(a.code) - order.get(b.code));
  return { ranked: true, least, possible: Object.fromEntries(Object.entries(await possibleEvidence(db)).map(([code, p]) => [code, p.rank])), ground };
}

module.exports = { readGround, readAlerts, setDismissed, dismissMany, openCount, KINDS };
