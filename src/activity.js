// The Activity page: its table with sorting and filters, the archive below it, the alerts about candidates, and what the ground of a row is worth now.
'use strict';

const { possibleEvidence } = require('./ranked');
const { townshipName } = require('./tiles');
const { isBuilt } = require('./sync/targets');
const { getSetting } = require('./sync/run');
const { CLAIMS_DAY } = require('./claims-day');
const { OPEN_BELOW, OPEN_FROM_ACRES } = require('./falling-open');
const { readNaming, DIFFERS } = require('./namings');

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const PERIODS = [7, 30, 90];
const KINDS = { staking: ['staking'], closed: ['closed'], cases: ['operation_new', 'operation_gone'] };
// Stakings by what is known of the holder: nobody, one the app inferred, one the owner named, or a listing that says otherwise than the owner.
const NAMED = (and = 'true') => `EXISTS (SELECT 1 FROM app.activity_claim km JOIN claims.claim_naming_claim k USING (serial_number) WHERE km.activity_id = a.id AND km.kind = 'staking' AND ${and})`;
const HOLDERS = { unknown: "a.holder_kind = 'unknown'", inferred: `a.inferred > 0 AND NOT ${NAMED()}`, named: NAMED(), differs: NAMED(DIFFERS) };
const DAY = (column) => `to_char(${column}, 'YYYY-MM-DD')`;
const KNOWN = "a.holder_kind IN ('company', 'claimant', 'other')";
// Each sort, and what decides between equals. What has no number or name comes last either way.
const SORTS = {
  date: (dir) => `a.last_day ${dir}`,
  claims: (dir) => `CASE WHEN a.case_number IS NULL THEN a.n END ${dir} NULLS LAST`,
  company: (dir) => `CASE WHEN ${KNOWN} THEN lower(coalesce(co.name, a.holder)) END ${dir} NULLS LAST`,
  activity: (dir) => `CASE a.kind WHEN 'staking' THEN 1 WHEN 'closed' THEN 2 WHEN 'operation_new' THEN 3 ELSE 4 END ${dir}`,
};
const MOST_ROWS = 5000;

// One SQL condition per filter. `$1` is the day the page counts from, `$2` after how many days a row is filed by itself.
const FILED = 'coalesce(a.filed, a.last_day < $1::date - $2::int)';
const FROM = 'FROM app.activity a LEFT JOIN claims.company co ON co.id = a.company_id';

function readChoices(query) {
  const one = (name) => (typeof query[name] === 'string' && query[name].trim() !== '' ? query[name].trim() : null);
  const pick = (name, allowed, usual) => {
    const value = one(name) ?? usual;
    if (!allowed.includes(value)) throw refuse('That is not a choice the page offers: ' + name + '.');
    return value;
  };
  const least = one('least') ?? '';
  if (!/^\d{0,4}$/.test(least)) throw refuse('That is not a number of claims.');
  const state = one('state');
  if (state !== null && !/^[A-Z]{2}$/.test(state)) throw refuse('That is not a state.');
  const limit = pick('rows', ['25', '50', '100', 'all'], '25');
  const sort = pick('sort', Object.keys(SORTS), 'date');
  return {
    filed: pick('show', ['active', 'filed'], 'active') === 'filed', days: Number(pick('days', PERIODS.map(String), '30')), kind: pick('kind', ['all', ...Object.keys(KINDS)], 'all'), holder: pick('holder', ['', ...Object.keys(HOLDERS)], ''), state,
    commodity: one('commodity'), text: one('q')?.slice(0, 100) ?? null, least: least === '' ? null : Number(least), onlyNew: one('new') === '1', isVisit: one('visit') === '1',
    sort, dir: pick('dir', ['asc', 'desc'], ['date', 'claims'].includes(sort) ? 'desc' : 'asc'), limit: limit === 'all' ? MOST_ROWS : Number(limit),
  };
}

// `skip`: filters left out, to count what they hide.
function conditions(c, about, skip = []) {
  const params = [about.day, about.fileDays];
  const p = (value) => '$' + params.push(value);
  const where = [c.filed ? FILED : 'NOT ' + FILED];
  // The longest period is everything not filed, also what the owner brought back.
  if (!c.filed && c.days < Math.max(...PERIODS)) where.push(`a.last_day > $1::date - ${p(c.days)}::int`);
  if (c.kind !== 'all') where.push(`a.kind = ANY (${p(KINDS[c.kind])})`);
  if (c.holder) where.push(`(a.kind = 'staking' AND ${HOLDERS[c.holder]})`);
  if (c.state) where.push(`(a.geo_state = ${p(c.state)} OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.detail->'places') x WHERE left(x->>'plss', 2) = $${params.length}))`);
  if (c.commodity) where.push(`${p(c.commodity)} = ANY (a.commodities)`);
  if (c.onlyNew) where.push(`a.news_at > ${p(about.marksFrom)}`);
  if (c.text) {
    const like = p('%' + c.text.replace(/[\\%_]/g, '\\$&') + '%');
    where.push(`(co.name ILIKE ${like} OR co.ticker ILIKE ${like} OR a.holder ILIKE ${like} OR a.case_number ILIKE ${like} OR a.detail->>'name' ILIKE ${like}
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.detail->'places') x JOIN land.township w ON w.plss_id = x->>'plss' WHERE ${townshipName('w.label')} || ', ' || w.state ILIKE ${like})
      OR EXISTS (SELECT 1 FROM app.activity_claim m WHERE m.activity_id = a.id AND m.serial_number ILIKE ${like}))`);
  }
  if (!skip.includes('least')) {
    const least = c.least ?? about.least;
    if (least > 1) where.push(`(a.kind <> 'staking' OR coalesce(co.is_tracked, false) OR a.n >= ${p(least)})`);
  }
  return { where: where.join(' AND '), params };
}

// `isVisit`: the first reading of a visit has the marks noteLook is about to set, a later one those it did set.
const VISIT_MARKS = "CASE WHEN looked_at < now() - interval '1 hour' THEN looked_at ELSE marks_from END";
async function readAbout(db, isVisit = false) {
  const [day, state, fileDays, least, joinDays] = await Promise.all([
    db.query(`SELECT ${DAY(CLAIMS_DAY)} AS day, now() AS now`), db.query(`SELECT ${DAY('start_day')} AS start, looked_at::text AS looked, (${isVisit ? VISIT_MARKS : 'marks_from'})::text AS marks FROM app.activity_state`),
    getSetting(db, 'activity_file_days'), getSetting(db, 'activity_least_claims'), getSetting(db, 'activity_join_days'),
  ]);
  return { day: day.rows[0].day, now: day.rows[0].now, start: state.rows[0]?.start ?? null, looked: state.rows[0]?.looked ?? 'infinity', marksFrom: state.rows[0]?.marks ?? 'infinity', fileDays: Number(fileDays), least: Number(least), joinDays: Number(joinDays) };
}

const COLUMNS = `a.id::float8 AS id, a.kind, ${DAY('a.first_day')} AS "firstDay", ${DAY('a.last_day')} AS "lastDay", a.holder_kind AS "holderKind", a.company_id AS "companyId",
  coalesce(co.name, a.holder) AS holder, a.name_norm AS "nameNorm", coalesce(co.is_tracked, false) AS "isTracked", a.inferred, a.n, a.case_number AS "caseNumber", a.geo_state AS state, a.lon, a.lat, a.stated,
  coalesce(a.nearby, '[]') AS nearby, a.detail || jsonb_build_object('places', (SELECT coalesce(jsonb_agg(jsonb_build_object('n', (x.p->>'n')::int, 'label', ${townshipName('w.label')}, 'state', w.state,
     'lon', round(ST_X(ST_PointOnSurface(w.geom))::numeric, 4), 'lat', round(ST_Y(ST_PointOnSurface(w.geom))::numeric, 4)) ORDER BY x.nr), '[]')
     FROM jsonb_array_elements(a.detail->'places') WITH ORDINALITY AS x (p, nr) JOIN land.township w ON w.plss_id = x.p->>'plss')) AS detail,
  coalesce(a.news_at > $3, false) AS "isNew", coalesce(a.late_at > $3, false) AS "isLate", ${FILED} AS filed,
  a.kind = 'staking' AND ${NAMED()} AS "isNamed", a.kind = 'staking' AND ${NAMED(DIFFERS)} AS differs`;

async function readRows(db, c, about) {
  const { where, params } = conditions(c, about);
  // $3 is taken by the columns, so the parameters of the filters move up by one.
  const moved = where.replace(/\$(\d+)/g, (_, n) => '$' + (Number(n) > 2 ? Number(n) + 1 : n));
  const all = [params[0], params[1], about.marksFrom, ...params.slice(2)];
  return (await db.query(
    `SELECT ${COLUMNS} ${FROM} WHERE ${moved} ORDER BY ${SORTS[c.sort](c.dir === 'asc' ? 'ASC' : 'DESC')}, a.last_day DESC, a.n DESC, a.id DESC ${c.limit === null ? '' : 'LIMIT ' + c.limit}`, all
  )).rows;
}
const countRows = async (db, c, about, skip) => {
  const { where, params } = conditions(c, about, skip);
  return (await db.query(`SELECT count(*)::int AS n ${FROM} WHERE ${where}`, params)).rows[0].n;
};

const ALERTS = `SELECT a.id::int, a.raised_at AS raised, a.candidate_id AS "candidateId", d.commodity_code AS "candidateCommodity", a.geo_state AS state, a.n, a.detail, a.dismissed_at IS NOT NULL AS filed
  FROM app.alert a LEFT JOIN app.candidate d ON d.id = a.candidate_id WHERE a.kind = 'candidate_conflict'`;

// What the page shows, for the filters in its address.
async function readActivity(db, query) {
  const c = readChoices(query);
  const about = await readAbout(db, c.isVisit);
  const [rows, matching, withSmall] = await Promise.all([readRows(db, c, about), countRows(db, c, about), countRows(db, c, about, ['least'])]);
  // The choices of the two lists, from all there is on this side of the archive.
  const plain = readChoices({ show: c.filed ? 'filed' : 'active', days: '90', least: '1' });
  const side = conditions(plain, about);
  const lists = (await db.query(
    `SELECT (SELECT coalesce(array_agg(DISTINCT s ORDER BY s), '{}') FROM (SELECT a.geo_state::text AS s ${FROM} WHERE ${side.where} UNION SELECT left(x->>'plss', 2) ${FROM}, jsonb_array_elements(a.detail->'places') x WHERE ${side.where}) y WHERE s IS NOT NULL) AS states,
            (SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') ${FROM}, unnest(a.commodities) x WHERE ${side.where}) AS commodities`, side.params
  )).rows[0];
  const more = (await db.query(
    `SELECT count(*) FILTER (WHERE ${FILED})::int AS filed, count(*) FILTER (WHERE NOT ${FILED})::int AS active, count(*) FILTER (WHERE ${FILED} AND a.late_at > $3)::int AS late,
            count(*) FILTER (WHERE NOT ${FILED} AND a.news_at > $3 AND (a.kind <> 'staking' OR co.is_tracked OR a.n >= $4::int))::int AS fresh ${FROM}`, [about.day, about.fileDays, about.marksFrom, about.least]
  )).rows[0];
  const minClaims = Number(await getSetting(db, 'target_min_claims'));
  const lastRun = (await db.query("SELECT finished_at AS at FROM meta.sync_run WHERE source_code = 'alerts' AND status IN ('ok', 'warning') ORDER BY id DESC LIMIT 1")).rows[0]?.at ?? null;
  const candidates = c.filed ? [] : (await db.query(ALERTS + ' ORDER BY a.raised_at DESC, a.id DESC LIMIT 200')).rows;
  return { built: about.start !== null, start: about.start, day: about.day, readAt: about.now, lastRun, fileDays: about.fileDays, least: about.least, joinDays: about.joinDays, minClaims, rows, matching, small: withSmall - matching, ...lists, ...more, candidates };
}

// The stakings of one holder, the newest first, filed ones too: for its page under Companies. A claimant goes by its normalised name.
async function readStakings(db, { companyId = null, name = null }) {
  const about = await readAbout(db);
  if (about.start === null) return { since: null, rows: [] };
  const rows = (await db.query(
    `SELECT ${COLUMNS} ${FROM} WHERE a.kind = 'staking' AND ${companyId === null ? "a.holder_kind = 'claimant' AND a.company_id IS NULL AND a.holder = $4" : 'a.company_id = $4::int'}
      ORDER BY a.last_day DESC, a.n DESC, a.id DESC`, [about.day, about.fileDays, about.marksFrom, companyId ?? name]
  )).rows;
  return { since: about.start, rows };
}
// Every claim of one staking, those closed since too, or null where there is no such staking.
async function readStakingClaims(db, id) {
  if ((await db.query("SELECT 1 FROM app.activity WHERE id = $1 AND kind = 'staking'", [id])).rows.length === 0) return null;
  return (await db.query(
    `SELECT c.serial_number AS serial, c.claim_name AS name, c.claim_type AS type, c.geo_state AS state, NOT c.is_open AS closed,
            to_char(c.blm_created AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS entered, ${DAY('h.located')} AS located, coalesce(h.inferred, false) AS inferred, coalesce(h.by_owner, false) AS "byOwner"
       FROM app.activity_claim m JOIN claims.claim c USING (serial_number)
       LEFT JOIN LATERAL (SELECT min(x.location_date) AS located, bool_and(x.basis = 'inferred') AS inferred, bool_or(x.inferred_method IN ('confirmed', 'batch')) AS by_owner
                            FROM claims.claim_holder x WHERE x.serial_number = m.serial_number AND x.is_current) h ON true
      WHERE m.activity_id = $1 ORDER BY c.blm_created DESC NULLS LAST, c.serial_number DESC`, [id])).rows;
}

// For a spreadsheet: every row the filters leave, not only those on the screen.
const CSV = [
  ['Date from', (r) => r.firstDay], ['Date to', (r) => r.lastDay], ['Activity', (r) => ACTIVITY(r)], ['Company or holder', (r) => (['private', 'unknown'].includes(r.holderKind) ? '' : r.holder)],
  ['Holder', (r) => ({ company: r.isTracked ? 'Tracked company' : 'Company', claimant: 'Claimant', other: 'Name only', private: 'Name hidden by BLM', unknown: 'Not known yet' })[r.holderKind]],
  ['Claims with an inferred holder', (r) => r.inferred || ''], ['Claims', (r) => (r.caseNumber ? '' : r.n)], ['State', (r) => r.state], ['Townships', (r) => r.detail.places.map((p) => p.label + ' ' + p.state).join('; ')],
  ['Case', (r) => r.detail.name], ['Case number', (r) => r.caseNumber], ['Commodity stated', (r) => r.stated], ['Commodities nearby', (r) => r.nearby.filter((e) => e.strong).map((e) => e.name + ' ' + e.rank + ' of ' + e.of).join('; ')],
  ['Longitude', (r) => r.lon], ['Latitude', (r) => r.lat],
];
const ACTIVITY = (r) => ({ staking: 'Staking', closed: 'Claims closed', operation_new: 'New ' + CASE(r), operation_gone: CASE(r) + ' off the list' + (r.detail.listedAgain ? ', listed again now' : '') })[r.kind];
const CASE = (r) => (r.detail.case === 'plan' ? 'Plan of Operations' : 'Notice');
// A name that starts like a formula would run in a spreadsheet: a quote before it keeps it text.
const cell = (value) => {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};
async function exportActivity(db, query) {
  const about = await readAbout(db);
  const rows = await readRows(db, { ...readChoices(query), limit: null }, about);
  return { name: 'activity-' + about.day + '.csv', body: '\ufeff' + [CSV.map(([title]) => title), ...rows.map((r) => CSV.map(([, of]) => of(r)))].map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n' };
}

// For the number in the bar of every page: rows the page would show and alerts about candidates, newer than the last look at the page.
async function newCount(db) {
  const about = await readAbout(db);
  return (await db.query(
    `SELECT ((SELECT count(*) ${FROM} WHERE NOT ${FILED} AND a.news_at > $3 AND (a.kind <> 'staking' OR co.is_tracked OR a.n >= $4::int))
           + (SELECT count(*) FROM app.alert WHERE kind = 'candidate_conflict' AND dismissed_at IS NULL AND raised_at > coalesce((SELECT looked_at FROM app.activity_state), '-infinity')))::int AS n`,
    [about.day, about.fileDays, about.looked, about.least]
  )).rows[0].n;
}

// The owner has the page open, with what was there at `upTo`. The marks stay those of this visit: a look within the hour is the same one.
async function noteLook(db, body) {
  const at = Date.parse(body?.upTo ?? '');
  if (Number.isNaN(at)) throw refuse('The page did not say what it was showing.');
  await db.query(
    `UPDATE app.activity_state SET marks_from = ${VISIT_MARKS}, looked_at = greatest(looked_at, least($1::timestamptz, now()))`, [new Date(at).toISOString()]
  );
  return { fresh: await newCount(db) };
}

// Files a row before its time, or brings it back. One brought back after its time stays until it is filed again.
async function setFiled(db, id, filed) {
  if (!Number.isInteger(id)) throw refuse('No such row.', 404);
  const { fileDays, day } = await readAbout(db);
  // The step of a sync holds the rows for up to a minute: say so, instead of waiting for it.
  const done = await db.query('UPDATE app.activity SET filed = CASE WHEN $2 THEN true WHEN last_day < $3::date - $4::int THEN false END WHERE id = (SELECT id FROM app.activity WHERE id = $1 FOR UPDATE SKIP LOCKED) RETURNING id', [id, filed, day, fileDays]);
  if (done.rowCount === 0) {
    if ((await db.query('SELECT 1 FROM app.activity WHERE id = $1', [id])).rowCount === 0) throw refuse('No such row.', 404);
    throw refuse('A sync is working on this page. Try again in a minute.', 409);
  }
  return { filed };
}
async function setAlertFiled(db, id, filed) {
  if (!Number.isInteger(id)) throw refuse('No such alert.', 404);
  const done = await db.query("UPDATE app.alert SET dismissed_at = CASE WHEN $2 THEN coalesce(dismissed_at, now()) END WHERE id = $1 AND kind = 'candidate_conflict' RETURNING id", [id, filed]);
  if (done.rowCount === 0) throw refuse('No such alert.', 404);
  return { filed };
}

// What a row unfolds to that is worked out when it is asked for: its claims by name, how many have closed since, and its ground now.
async function readRow(db, id) {
  if (!Number.isInteger(id)) throw refuse('No such row.', 404);
  const row = (await db.query('SELECT kind FROM app.activity WHERE id = $1', [id])).rows[0];
  if (!row) throw refuse('No such row.', 404);
  const claims = (await db.query(
    `SELECT count(*) FILTER (WHERE $2 = 'staking' AND NOT c.is_open)::int AS closed,
            (SELECT coalesce(jsonb_agg(jsonb_build_object('name', y.claim_name, 'serial', y.serial_number)), '[]') FROM (SELECT c2.claim_name, c2.serial_number FROM app.activity_claim m2 JOIN claims.claim c2 USING (serial_number)
               WHERE m2.activity_id = $1 AND $2 = 'staking' ORDER BY c2.serial_number LIMIT 5) y) AS some
       FROM app.activity_claim m LEFT JOIN claims.claim c USING (serial_number) WHERE m.activity_id = $1`, [id, row.kind]
  )).rows[0];
  const { ranked, least, possible, ground } = await groundOf(db, [id]);
  for (const e of ground[id]?.evidence ?? []) e.of = possible[e.code] ?? 3;
  return { ...claims, ranked, least, ground: ground[id] ?? null, naming: row.kind === 'staking' ? await readNaming(db, id) : null };
}

// ------------------------------------------------- what the ground is worth now

const NEAR = 1000; // metres around new claims, as the nearest ring but one of closeness
const AROUND = 'ST_Expand(d.g, 0.0145, 0.0092)'; // that far in degrees, up to the 49th parallel
const MOST = 60; // rows worked out together
const LISTED = 5; // closed claims named in one row

// The best evidence per commodity on pieces of open ground, given as lists (row, section, part, claims near it), and a point on it. Only of
// blocks with room for $5 claims, as the map draws them. Of equals the one near most of the claims, then ground under no claim, then the roomier.
const EVIDENCE = `WITH ground AS (SELECT id, section_id, part, max(claims) AS claims FROM unnest($1::bigint[], $2::text[], $3::text[], $4::int[]) AS g (id, section_id, part, claims) GROUP BY 1, 2, 3)
  SELECT DISTINCT ON (x.id, x.code) x.id::int, x.code, x.name, x.rank, x.part = 'partly' AS partly, x.claims, ${townshipName('w.label')} AS township,
         round(ST_X(p)::numeric, 5)::float8 AS lon, round(ST_Y(p)::numeric, 5)::float8 AS lat
    FROM (SELECT g.id, g.claims, k.code, k.name, (t.found->>('l_' || k.code))::int AS rank, (t.found->>('r_' || k.code))::int AS room, t.section_id, t.part
            FROM ground g JOIN app.section_target t USING (section_id, part) JOIN app.commodity_shown k ON t.found ? ('l_' || k.code)) x
    JOIN app.section_open o USING (section_id, part) JOIN app.ranked_section s USING (section_id) LEFT JOIN land.township w ON w.plss_id = s.plss_id
    CROSS JOIN LATERAL ST_PointOnSurface(o.geom) p
   WHERE x.rank > 0 AND x.room >= $5 ORDER BY x.id, x.code, x.rank DESC, x.claims DESC, x.part, x.room DESC, x.section_id`;

// Per row, as the ground is now:
//   of new claims and cases  `at`: where most of them lie; `sections`: how many have likely open ground within 1 km; `evidence` there
//   of closed claims         `claims`: the ground of each, open or what covers most of it, and a point on it; `more`: those not listed;
//                            `evidence` on what is open. One whose ground has active claims again is left out.
async function groundOf(db, ids) {
  if (!(await isBuilt(db))) return { ranked: false, possible: {}, ground: {} };
  const ground = {};
  const pieces = []; // of open ground: [row, section, part, claims in the cluster beside it]

  // Taken cluster by cluster, as the claims of one row can lie apart. `at` is in the one with most claims.
  for (const row of (await db.query(
    `WITH shape AS MATERIALIZED (
       SELECT x.activity_id AS id, coalesce(c.geom, p.geom) AS g, count(*)::int AS claims FROM app.activity a JOIN app.activity_claim x ON x.activity_id = a.id
         JOIN claims.claim c USING (serial_number) LEFT JOIN claims.claim_placement p ON c.geom IS NULL AND p.serial_number = c.serial_number
        WHERE a.kind = 'staking' AND a.id = ANY ($1::bigint[]) GROUP BY 1, 2
       UNION ALL SELECT a.id, o.geom, 1 FROM app.activity a JOIN claims.operation o ON o.serial_number = a.case_number WHERE a.kind = 'operation_new' AND a.id = ANY ($1::bigint[])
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
      SELECT a.id, k.serial_number AS serial, k.claim_name AS name, k.closed_about, k.geom FROM app.activity a
        JOIN app.activity_claim x ON x.activity_id = a.id JOIN claims.closed_claim k USING (serial_number)
       WHERE a.kind = 'closed' AND a.id = ANY ($1::bigint[]) AND k.geom IS NOT NULL AND k.open_share < ${OPEN_BELOW}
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
  for (const { id } of (await db.query("SELECT id::int FROM app.activity a WHERE kind = 'closed' AND id = ANY ($1::bigint[])", [ids])).rows) ground[id] = { claims: [], more: 0, open: 0, evidence: [] };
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

module.exports = { readActivity, readStakings, readStakingClaims, exportActivity, readRow, groundOf, setFiled, setAlertFiled, noteLook, newCount, MOST };
