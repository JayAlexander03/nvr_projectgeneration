// Works out the rows of the Activity page from what the other steps stored. Run last (step `alerts`).
//
// A row is one staking, the claims that closed in one township on one day, or one Notice or Plan of Operations. Days are BLM's own.
//
// A staking is the touching claims of one holder that BLM entered within a week of its first one. BLM keys a block over several days,
// so one row per day would cut it up. The holder is the parent company, or the claimant linked to none; where BLM hides the name, or
// no listing names it yet, the claims' own name without its number stands in, as in Recent staking on the map.
//
// The stakings of the last year are grouped again on every run, since a holder is named weeks after its claims were entered. A row
// keeps its number, and with it whether it is filed: the new group takes the row that held most of its claims.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { normalizeName } = require('./claimants');
const { stemSql } = require('./inferred-owners');
const { CLAIMS_DAY } = require('../claims-day');
const { OPEN_BELOW } = require('../falling-open');
const { statedName } = require('../stated');

const SOURCE = 'alerts';
const TOUCHING = 50; // metres: within the error of a shared boundary, as on the map
const STRONG = 2; // kinds of evidence that make a commodity nearby worth a place in the row
const DAY_MS = 86400000;
const say = (n, one, many = one + 's') => Number(n).toLocaleString('en-US') + ' ' + (Number(n) === 1 ? one : many);
const utcDay = (column) => `(${column} AT TIME ZONE 'UTC')::date`;
const text = (column) => `to_char(${column}, 'YYYY-MM-DD')`;

// Cuts the claims of one holder into stakings: from the earliest claim left, all it touches, directly or through others, among those
// entered within `days` of it. `claims`: [{ serial, day (a number), nodes }]; `beside`: node -> nodes it touches. Returns lists of claims.
function cutStakings(claims, beside, days) {
  const at = new Map(); // node -> its claims not yet in a staking
  const waiting = [...claims].sort((a, b) => a.day - b.day || (a.serial < b.serial ? -1 : 1));
  for (const c of waiting) for (const node of c.nodes) at.set(node, [...(at.get(node) ?? []), c]);
  const taken = new Set();
  const stakings = [];
  for (const first of waiting) {
    if (taken.has(first)) continue;
    taken.add(first);
    const staking = [first];
    const seen = new Set();
    for (const c of staking) { // grows while it is read
      for (const node of c.nodes) {
        for (const near of [node, ...(beside.get(node) ?? [])]) {
          if (seen.has(near)) continue;
          seen.add(near);
          const left = [];
          for (const other of at.get(near) ?? []) {
            if (taken.has(other)) continue;
            if (other.day - first.day <= days) { taken.add(other); staking.push(other); } else left.push(other);
          }
          at.set(near, left);
        }
      }
    }
    stakings.push(staking);
  }
  return stakings;
}

// Which old row each staking goes on as: the pair that shares most claims first, each row once. Returns a list of numbers or null.
function matchRows(stakings) {
  const pairs = [];
  stakings.forEach((claims, i) => {
    const shared = new Map();
    for (const c of claims) if (c.was !== null) shared.set(c.was, (shared.get(c.was) ?? 0) + 1);
    for (const [was, n] of shared) pairs.push({ i, was, n });
  });
  pairs.sort((a, b) => b.n - a.n || a.was - b.was || a.i - b.i);
  const row = stakings.map(() => null);
  const used = new Set();
  for (const { i, was } of pairs) if (row[i] === null && !used.has(was)) { row[i] = was; used.add(was); }
  return row;
}

async function groupStakings(db, { first, start, day, states }) {
  const joinDays = Number(await getSetting(db, 'activity_join_days'));
  const fileDays = Number(await getSetting(db, 'activity_file_days'));
  const follow = Number(await getSetting(db, 'activity_follow_days'));
  await db.query('DROP TABLE IF EXISTS pg_temp.act_claim, pg_temp.act_shape, pg_temp.act_member, pg_temp.act_row');
  // A claim that closed has no owner listed any more: it goes with the claims of its row that are active, or stays under the holder the row had.
  await db.query(
    `CREATE TEMP TABLE act_claim AS
     SELECT x.*, NULL::int AS staker FROM (
       SELECT c.serial_number, r.id AS was, ${utcDay('c.blm_created')} AS entered, coalesce(o.is_inferred, false) AS inferred, o.location_date AS located, coalesce(t.plss_id, m.plss_id) AS plss_id, m.geom AS kept, c.geo_state, c.is_open,
              CASE WHEN r.id IS NOT NULL AND NOT c.is_open THEN r.holder_kind WHEN o.tier IS NULL OR a.id IS NULL THEN 'unknown' WHEN a.is_masked THEN 'private'
                   WHEN oc.id IS NOT NULL THEN 'company' ELSE 'claimant' END AS holder_kind,
              CASE WHEN r.id IS NOT NULL AND NOT c.is_open THEN r.company_id WHEN NOT a.is_masked THEN oc.id END AS company_id,
              CASE WHEN r.id IS NOT NULL AND NOT c.is_open THEN CASE WHEN r.company_id IS NULL THEN r.holder END WHEN o.tier IS NULL OR a.id IS NULL OR a.is_masked THEN ${stemSql('c.claim_name')}
                   WHEN oc.id IS NULL THEN a.name_norm END AS holder
         FROM claims.claim c
         LEFT JOIN app.activity_claim m ON m.serial_number = c.serial_number AND m.kind = 'staking' LEFT JOIN app.activity r ON r.id = m.activity_id
         LEFT JOIN claims.claim_township t ON t.serial_number = c.serial_number
         LEFT JOIN claims.claim_owner o ON o.serial_number = c.serial_number LEFT JOIN claims.claimant a ON a.id = o.claimant_id
         LEFT JOIN claims.company oc ON oc.id = o.company_id -- it can be gone before the owners are worked out again
        WHERE (r.id IS NOT NULL AND r.last_day >= $2::date - $3::int)
           OR (r.id IS NULL AND c.is_open AND c.geo_state = ANY ($4) AND c.blm_created >= greatest($1::date, $2::date - $3::int)::timestamp AT TIME ZONE 'UTC')) x`,
    [start, day, follow, states]
  );
  await db.query(
    `UPDATE act_claim a SET holder_kind = s.holder_kind, company_id = s.company_id, holder = s.holder
       FROM (SELECT DISTINCT ON (was) was, holder_kind, company_id, holder FROM act_claim WHERE is_open AND was IS NOT NULL GROUP BY 1, 2, 3, 4 ORDER BY was, count(*) DESC, holder_kind, company_id, holder) s
      WHERE a.was = s.was AND NOT a.is_open`
  );
  await db.query('UPDATE act_claim a SET staker = s.staker FROM (SELECT serial_number, dense_rank() OVER (ORDER BY holder_kind, company_id, holder)::int AS staker FROM act_claim) s WHERE s.serial_number = a.serial_number');
  await db.query('ANALYZE act_claim');
  // Many claims share the shape of one quarter section: each shape is compared once. A claim without one can lie on several sections.
  await db.query(
    `CREATE TEMP TABLE act_shape AS
     SELECT x.*, dense_rank() OVER (ORDER BY staker, md5(ST_AsBinary(g)))::int AS node FROM (
       SELECT a.serial_number, a.staker, ST_Transform(coalesce(c.geom, p.geom, a.kept), 5070) AS g
         FROM act_claim a JOIN claims.claim c USING (serial_number) LEFT JOIN claims.claim_placement p ON c.geom IS NULL AND p.serial_number = c.serial_number
        WHERE coalesce(c.geom, p.geom, a.kept) IS NOT NULL) x`
  );
  await db.query('CREATE INDEX ON act_shape USING gist (g)');
  await db.query('CREATE INDEX ON act_shape (serial_number)');
  await db.query('ANALYZE act_shape');
  const beside = new Map();
  const { rows: pairs } = await db.query({ rowMode: 'array', text: `WITH one AS MATERIALIZED (SELECT DISTINCT ON (node) node, staker, g FROM act_shape ORDER BY node)
    SELECT a.node, b.node FROM one a JOIN act_shape b ON b.g && ST_Expand(a.g, ${TOUCHING}) AND b.staker = a.staker AND b.node > a.node AND ST_DWithin(a.g, b.g, ${TOUCHING}) GROUP BY 1, 2` });
  for (const [a, b] of pairs) for (const [x, y] of [[a, b], [b, a]]) { if (!beside.has(x)) beside.set(x, []); beside.get(x).push(y); }

  // Without any shape, claims of one holder or name go together by township, or by state while that is not known either. One with
  // neither a shape nor any name stays alone: nothing says what it belongs to.
  const { rows: claims } = await db.query(
    `SELECT a.serial_number AS serial, a.was::float8 AS was, a.staker, ${text('a.entered')} AS day,
            coalesce((SELECT array_agg(s.node::text) FROM act_shape s WHERE s.serial_number = a.serial_number), ARRAY[CASE WHEN a.company_id IS NULL AND a.holder IS NULL THEN 'claim ' || a.serial_number ELSE coalesce(a.plss_id, 'in ' || a.geo_state) END]) AS nodes FROM act_claim a ORDER BY a.serial_number`
  );
  const byStaker = new Map();
  for (const c of claims) {
    c.day = Date.parse(c.day) / DAY_MS;
    c.nodes = c.nodes.map((node) => (/^\d+$/.test(node) ? Number(node) : node));
    if (!byStaker.has(c.staker)) byStaker.set(c.staker, []);
    byStaker.get(c.staker).push(c);
  }
  const stakings = [...byStaker.values()].flatMap((list) => cutStakings(list, beside, joinDays));
  const row = matchRows(stakings);
  const fresh = row.filter((id) => id === null).length;
  if (fresh > 0) {
    const ids = (await db.query("SELECT nextval('app.activity_id_seq')::float8 AS id FROM generate_series(1, $1::int)", [fresh])).rows.map((r) => r.id);
    row.forEach((id, i) => { if (id === null) row[i] = ids.shift(); });
  }
  await db.query('CREATE TEMP TABLE act_member AS SELECT * FROM unnest($1::bigint[], $2::text[]) AS m (id, serial_number)',
    [stakings.flatMap((list, i) => list.map(() => row[i])), stakings.flatMap((list) => list.map((c) => c.serial))]);
  await db.query('CREATE INDEX ON act_member (id)');
  await db.query('ANALYZE act_member');

  await db.query(
    `CREATE TEMP TABLE act_row AS
     WITH member AS MATERIALIZED (
       SELECT m.id, c.* FROM act_member m JOIN act_claim c USING (serial_number)
     ), town AS (
       SELECT id, plss_id, count(*)::int AS n FROM member WHERE plss_id IS NOT NULL GROUP BY 1, 2
     ), ranked AS (
       SELECT *, row_number() OVER (PARTITION BY id ORDER BY n DESC, plss_id) AS nr, count(*) OVER (PARTITION BY id)::int AS townships FROM town
     ), place AS (
       SELECT id, max(townships) AS townships, max(plss_id) FILTER (WHERE nr = 1) AS plss_id, jsonb_agg(jsonb_build_object('plss', plss_id, 'n', n) ORDER BY nr) FILTER (WHERE nr <= 6) AS places FROM ranked GROUP BY id
     ), centre AS (
       SELECT m.id, s.g, ST_Centroid(s.g) AS c, avg(ST_X(ST_Centroid(s.g))) OVER w AS x, avg(ST_Y(ST_Centroid(s.g))) OVER w AS y FROM act_member m JOIN act_shape s USING (serial_number) WINDOW w AS (PARTITION BY m.id)
     ), point AS (
       SELECT DISTINCT ON (id) id, ST_Transform(ST_PointOnSurface(g), 4326) AS p FROM centre ORDER BY id, (ST_X(c) - x) ^ 2 + (ST_Y(c) - y) ^ 2, ST_X(c), ST_Y(c)
     )
     SELECT s.*, p.plss_id, p.places, coalesce(p.townships, 0) AS townships, round(ST_X(q.p)::numeric, 5)::float8 AS lon, round(ST_Y(q.p)::numeric, 5)::float8 AS lat
       FROM (SELECT id, min(holder_kind) AS holder_kind, min(company_id) AS company_id, min(holder) AS holder, count(*)::int AS n, count(*) FILTER (WHERE inferred)::int AS inferred,
                    min(entered) AS first_day, max(entered) AS last_day, min(located) AS located_from, max(located) AS located_to, mode() WITHIN GROUP (ORDER BY geo_state) AS geo_state,
                    count(*) FILTER (WHERE plss_id IS NULL)::int AS unplaced, count(*) FILTER (WHERE was IS NULL)::int AS added FROM member GROUP BY id) s
       LEFT JOIN place p USING (id) LEFT JOIN point q USING (id)`
  );
  const known = "holder_kind IN ('company', 'claimant')";
  // News is a claim entered since the last run, or a name learnt for claims whose row had none. Rows can join and split, so the rows its claims
  // come from decide: a row stays filed by the owner only when all of them were, and comes back when claims were added.
  const done = await db.query(
    `WITH origin AS (
       SELECT m.id, bool_or(NOT w.${known}) AS from_unknown, bool_and(w.filed IS TRUE) AS all_filed FROM act_member m JOIN act_claim c USING (serial_number) JOIN app.activity w ON w.id = c.was GROUP BY 1
     ), now_row AS (
       SELECT r.*, coalesce(co.name, r.holder) AS name, r.${known} AND coalesce(g.from_unknown, false) AS named,
              CASE WHEN g.all_filed AND r.added = 0 THEN true WHEN a.filed IS FALSE THEN false END AS now_filed
         FROM act_row r LEFT JOIN origin g USING (id) LEFT JOIN app.activity a USING (id) LEFT JOIN claims.company co ON co.id = r.company_id
     )
     INSERT INTO app.activity AS t (id, kind, first_day, last_day, holder_kind, company_id, holder, inferred, n, geo_state, plss_id, lon, lat, detail, news_at, late_at, filed)
     SELECT id, 'staking', first_day, last_day, holder_kind, company_id, name, inferred, n, geo_state, plss_id, lon, lat,
            jsonb_build_object('places', coalesce(places, '[]'), 'townships', townships, 'unplaced', unplaced, 'locatedFrom', ${text('located_from')}, 'locatedTo', ${text('located_to')}),
            CASE WHEN NOT $1 AND (added > 0 OR named) THEN now() END, CASE WHEN NOT $1 AND (added > 0 OR named) AND coalesce(now_filed, last_day < $2::date - $3::int) THEN now() END, now_filed
       FROM now_row
     ON CONFLICT (id) DO UPDATE SET first_day = EXCLUDED.first_day, last_day = EXCLUDED.last_day, holder_kind = EXCLUDED.holder_kind, company_id = EXCLUDED.company_id, holder = EXCLUDED.holder,
        inferred = EXCLUDED.inferred, n = EXCLUDED.n, geo_state = EXCLUDED.geo_state, plss_id = EXCLUDED.plss_id, lon = EXCLUDED.lon, lat = EXCLUDED.lat, detail = EXCLUDED.detail,
        news_at = coalesce(EXCLUDED.news_at, t.news_at), late_at = coalesce(EXCLUDED.late_at, t.late_at), filed = EXCLUDED.filed`,
    [first, day, fileDays]
  );
  await db.query("DELETE FROM app.activity_claim m USING act_claim c WHERE m.kind = 'staking' AND m.serial_number = c.serial_number");
  await db.query(
    `INSERT INTO app.activity_claim (activity_id, serial_number, kind, plss_id, geom)
     SELECT m.id, a.serial_number, 'staking', a.plss_id, CASE WHEN c.geom IS NULL THEN coalesce((SELECT ST_Multi(ST_CollectionExtract(ST_Union(p.geom, 1e-9), 3)) FROM claims.claim_placement p WHERE p.serial_number = a.serial_number), a.kept) END
       FROM act_member m JOIN act_claim a USING (serial_number) JOIN claims.claim c USING (serial_number)`
  );
  // A row whose claims all went to others, as when two blocks turn out to be of one holder.
  await db.query("DELETE FROM app.activity a WHERE a.kind = 'staking' AND NOT EXISTS (SELECT 1 FROM app.activity_claim m WHERE m.activity_id = a.id)");
  const added = (await db.query('SELECT coalesce(sum(added), 0)::int AS n FROM act_row')).rows[0].n;
  await db.query('DROP TABLE act_claim, act_shape, act_member, act_row');
  return { rows: done.rowCount, found: fresh, claims: claims.length, added };
}

// Claims that closed with no active claim on their ground, or only on an edge of it: one row per township and day.
async function addClosings(db, { first, start, day, states }) {
  const fileDays = Number(await getSetting(db, 'activity_file_days'));
  // A claim that is active again and closes once more is news again.
  await db.query(
    `UPDATE app.activity_claim m SET is_over = true WHERE m.kind = 'closed' AND NOT m.is_over AND EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = m.serial_number AND c.is_open)`
  );
  await db.query('DROP TABLE IF EXISTS pg_temp.act_closed');
  await db.query(
    `CREATE TEMP TABLE act_closed AS
     SELECT k.serial_number, k.plss_id, k.closed_about AS closed, k.geo_state, k.open_share FROM claims.closed_claim k
      WHERE k.geo_state = ANY ($1) AND k.closed_about >= $2::date AND NOT EXISTS (SELECT 1 FROM claims.claim c2 WHERE c2.serial_number = k.serial_number AND c2.is_open)
        AND NOT EXISTS (SELECT 1 FROM app.activity_claim m WHERE m.kind = 'closed' AND NOT m.is_over AND m.serial_number = k.serial_number)`,
    [states, start]
  );
  const shapeless = (await db.query('SELECT count(*)::int AS n FROM act_closed WHERE open_share IS NULL')).rows[0].n;
  await db.query(`DELETE FROM act_closed WHERE open_share IS NULL OR open_share >= ${OPEN_BELOW} OR plss_id IS NULL`);
  const { rows } = await db.query(
    `INSERT INTO app.activity AS t (kind, first_day, last_day, holder_kind, n, geo_state, plss_id, detail, news_at, late_at)
     SELECT 'closed', closed, closed, 'unknown', count(*), min(geo_state), plss_id, '{}', CASE WHEN NOT $1 THEN now() END, CASE WHEN NOT $1 AND closed < $2::date - $3::int THEN now() END
       FROM act_closed GROUP BY plss_id, closed
     ON CONFLICT (plss_id, last_day) WHERE kind = 'closed' DO UPDATE SET news_at = EXCLUDED.news_at, late_at = coalesce(EXCLUDED.late_at, t.late_at), filed = CASE WHEN t.filed THEN NULL ELSE t.filed END
     RETURNING id::float8 AS id`,
    [first, day, fileDays]
  );
  const ids = rows.map((r) => r.id);
  await db.query(
    `INSERT INTO app.activity_claim (activity_id, serial_number, kind) SELECT a.id, c.serial_number, 'closed' FROM act_closed c JOIN app.activity a ON a.kind = 'closed' AND a.plss_id = c.plss_id AND a.last_day = c.closed
     ON CONFLICT (activity_id, serial_number) DO UPDATE SET is_over = false`
  );
  await noteFormerHolders(db, ids);
  await db.query('DROP TABLE act_closed');
  return { found: ids.length, shapeless };
}

// The totals of some rows of closed claims, and who held most of the claims: as listed when the app last saw them active, or else in BLM's records of March 2025.
async function noteFormerHolders(db, ids) {
  await db.query(
    `WITH held AS MATERIALIZED (
       SELECT m.activity_id, m.serial_number, CASE WHEN l.name_norm IS NULL THEN p.name_norm WHEN NOT l.is_masked THEN l.name_norm END AS name, coalesce(l.is_masked, false) AS hidden FROM app.activity_claim m
         LEFT JOIN LATERAL (SELECT a.name_norm, a.is_masked FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id
                             WHERE h.serial_number = m.serial_number AND h.basis IN ('source', 'inferred') ORDER BY h.basis DESC, h.last_seen DESC, a.name_norm LIMIT 1) l ON true
         LEFT JOIN claims.past_claim c ON c.serial = m.serial_number LEFT JOIN claims.past_party p ON p.id = c.party_id
        WHERE m.activity_id = ANY ($1::bigint[])
     ), most AS (
       SELECT DISTINCT ON (activity_id) activity_id, name, count(*)::int AS n FROM held WHERE name IS NOT NULL GROUP BY 1, 2 ORDER BY activity_id, n DESC, name
     )
     UPDATE app.activity a SET n = s.n, holder_kind = CASE WHEN s.name IS NOT NULL THEN 'other' WHEN s.hidden THEN 'private' ELSE 'unknown' END, company_id = NULL, holder = s.name, name_norm = s.name, lon = s.lon, lat = s.lat,
            detail = jsonb_build_object('acres', s.acres, 'held', s.held, 'townships', 1, 'places', jsonb_build_array(jsonb_build_object('plss', a.plss_id, 'n', s.n)))
       FROM (SELECT m.activity_id, count(*)::int AS n, round(sum(k.acres))::int AS acres, max(h.name) AS name, max(h.n) AS held, (SELECT bool_or(x.hidden) FROM held x WHERE x.activity_id = m.activity_id) AS hidden,
                    round(avg(ST_X(ST_PointOnSurface(k.geom)))::numeric, 5)::float8 AS lon, round(avg(ST_Y(ST_PointOnSurface(k.geom)))::numeric, 5)::float8 AS lat
               FROM app.activity_claim m JOIN claims.closed_claim k USING (serial_number)
               LEFT JOIN most h USING (activity_id)
              WHERE m.activity_id = ANY ($1::bigint[]) GROUP BY 1) s
      WHERE a.id = s.activity_id`,
    [ids]
  );
}

// Notices and Plans of Operations: new to BLM's list, and gone from it. app.alert_item holds the cases already seen.
async function addCases(db, { first, start, day, states }) {
  const fileDays = Number(await getSetting(db, 'activity_file_days'));
  const unseen = (kind) => `NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = '${kind}' AND i.item_id = o.serial_number)`;
  // New goes by the first appearance in the list: BLM can list a case weeks after it made it. The first run takes older ones as known.
  const ENTERED = `coalesce(${utcDay('o.blm_created')}, o.first_seen)`;
  const add = async (kind, when, listed) => (await db.query(
    `INSERT INTO app.activity (kind, first_day, last_day, holder_kind, case_number, news_at, late_at)
     SELECT '${kind}', ${when}, ${when}, 'unknown', o.serial_number, CASE WHEN NOT $1 THEN now() END, CASE WHEN NOT $1 AND ${when} < $3::date - $4::int THEN now() END
       FROM claims.operation o WHERE o.is_listed = ${listed} AND o.geo_state = ANY ($2)
        AND CASE WHEN $1 THEN ${when} >= $5::date ELSE ${unseen(kind === 'operation_new' ? 'operation' : 'operation_gone')} END`,
    [first, states, day, fileDays, start]
  )).rowCount;
  const found = await add('operation_new', ENTERED, true);
  const gone = await add('operation_gone', 'o.unlisted_seen', false);
  // Seen from now on. The mark that a case left goes when it is listed again, so that leaving once more is news.
  await db.query("DELETE FROM app.alert_item i WHERE i.kind = 'operation_gone' AND EXISTS (SELECT 1 FROM claims.operation o WHERE o.serial_number = i.item_id AND o.is_listed)");
  await db.query(`INSERT INTO app.alert_item (kind, item_id) SELECT 'operation', o.serial_number FROM claims.operation o WHERE o.geo_state = ANY ($1) ON CONFLICT DO NOTHING`, [states]);
  await db.query(`INSERT INTO app.alert_item (kind, item_id) SELECT 'operation_gone', o.serial_number FROM claims.operation o WHERE NOT o.is_listed AND o.geo_state = ANY ($1) ON CONFLICT DO NOTHING`, [states]);

  // BLM fills in the operator, the commodity and the shape of a case later, so every row is read again.
  const { rows } = await db.query(
    `SELECT a.id::float8 AS id, o.operator_name AS operator, o.commodity FROM app.activity a JOIN claims.operation o ON o.serial_number = a.case_number`
  );
  await db.query(
    `UPDATE app.activity a SET holder = nullif(v.operator, ''), name_norm = nullif(v.norm, ''), holder_kind = CASE WHEN nullif(v.operator, '') IS NULL THEN 'unknown' ELSE 'other' END, company_id = NULL, stated = v.stated,
            geo_state = o.geo_state, plss_id = o.plss_id, lon = round(ST_X(ST_PointOnSurface(o.geom))::numeric, 5), lat = round(ST_Y(ST_PointOnSurface(o.geom))::numeric, 5),
            detail = jsonb_build_object('case', o.kind, 'listedAgain', a.kind = 'operation_gone' AND o.is_listed, 'name', o.case_name, 'commodity', o.commodity, 'disposition', o.disposition, 'acres', o.acres, 'entered', ${text(ENTERED)},
              'townships', CASE WHEN o.plss_id IS NULL THEN 0 ELSE 1 END, 'places', CASE WHEN o.plss_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('plss', o.plss_id, 'n', 1)) END)
       FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[]) AS v (id, operator, norm, stated), claims.operation o
      WHERE a.id = v.id AND o.serial_number = a.case_number`,
    [rows.map((r) => r.id), rows.map((r) => r.operator?.trim() ?? null), rows.map((r) => (r.operator ? normalizeName(r.operator) : null)), rows.map((r) => statedName(r.commodity))]
  );
  return { found, gone };
}

// Rows of closed claims and cases carry a name, not a company: the company is the one that name is linked to now.
const LINK_NAMES = `UPDATE app.activity a SET company_id = l.company_id, holder_kind = CASE WHEN l.company_id IS NOT NULL THEN 'company' WHEN l.known THEN 'claimant' ELSE 'other' END
    FROM (SELECT n.name_norm, min(c.company_id) AS company_id, count(c.id) > 0 AS known FROM (SELECT DISTINCT name_norm FROM app.activity WHERE name_norm IS NOT NULL) n
            LEFT JOIN claims.claimant c ON c.name_norm = n.name_norm AND NOT c.is_masked GROUP BY 1) l
   WHERE a.name_norm = l.name_norm`;

// The evidence on likely open ground near each row, for its place in the table and the filter. Rows filed long ago keep what they have.
async function noteNearby(db, { day }) {
  const { groundOf, MOST } = require('../activity'); // here, since that file needs this one
  const fileDays = Number(await getSetting(db, 'activity_file_days'));
  const ids = (await db.query("SELECT id::float8 AS id FROM app.activity WHERE kind <> 'operation_gone' AND (nearby IS NULL OR filed IS false OR last_day >= $1::date - $2::int) ORDER BY id", [day, fileDays])).rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += MOST) {
    const part = ids.slice(i, i + MOST);
    const { ranked, possible, ground } = await groundOf(db, part);
    if (!ranked) return false;
    await db.query(
      `UPDATE app.activity a SET nearby = v.nearby FROM jsonb_to_recordset($1::jsonb) AS v (id bigint, nearby jsonb) WHERE a.id = v.id`,
      [JSON.stringify(part.map((id) => ({ id, nearby: (ground[id]?.evidence ?? []).map((e) => ({ ...e, of: possible[e.code] ?? 3, strong: e.rank >= STRONG })) })))]
    );
  }
  return true;
}
const NOTE_COMMODITIES = `UPDATE app.activity a SET commodities = ARRAY(SELECT DISTINCT x FROM (
    SELECT a.stated AS x UNION ALL SELECT e->>'name' FROM jsonb_array_elements(coalesce(a.nearby, '[]')) e WHERE (e->>'strong')::boolean) y WHERE x IS NOT NULL ORDER BY x)`;

async function buildActivity(db) {
  const states = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
  const day = (await db.query(`SELECT ${text(CLAIMS_DAY)} AS day`)).rows[0].day;
  let state = (await db.query(`SELECT ${text('start_day')} AS start FROM app.activity_state`)).rows[0];
  const first = !state;
  if (first) {
    // As far back as the page goes, and one week, so that the oldest stakings are whole; further where an alert of before was about older claims.
    state = (await db.query(
      `INSERT INTO app.activity_state (start_day) SELECT least($1::date - $2::int, (SELECT min((detail->>'from')::date) FROM app.alert WHERE kind IN ('company_stakes', 'township_burst', 'ground_open'))) - $3::int
       RETURNING ${text('start_day')} AS start`,
      [day, Number(await getSetting(db, 'activity_file_days')), Number(await getSetting(db, 'activity_join_days'))]
    )).rows[0];
  }
  const about = { first, start: state.start, day, states };
  const stakings = await groupStakings(db, about);
  const closings = await addClosings(db, about);
  const cases = await addCases(db, about);
  await db.query(LINK_NAMES);
  const ranked = await noteNearby(db, about);
  await db.query(NOTE_COMMODITIES);
  // The rows are seen from now on, not from the start of this run: a visit meanwhile has not seen them.
  await db.query('UPDATE app.activity SET news_at = CASE WHEN news_at = now() THEN clock_timestamp() ELSE news_at END, late_at = CASE WHEN late_at = now() THEN clock_timestamp() ELSE late_at END WHERE news_at = now() OR late_at = now()');
  return { first, start: state.start, stakings, closings, cases, ranked };
}

function syncActivity(db) {
  return recordSync(db, SOURCE, async (source, runId, { finish }) => inTransaction(db, async () => {
    const r = await buildActivity(db);
    const merged = {
      read: r.stakings.claims, new: r.stakings.found + r.closings.found + r.cases.found + r.cases.gone,
      message: say(r.stakings.found, 'new staking') + ' (' + say(r.stakings.added, 'claim') + ' new in all), ' + say(r.closings.found, 'township day') + ' with closed claims, ' +
        say(r.cases.found, 'new Notice or Plan', 'new Notices and Plans') + ', ' + say(r.cases.gone, 'case') + ' no longer listed.' +
        (r.closings.shapeless > 0 ? ' ' + say(r.closings.shapeless, 'closed claim') + ' without a shape: their ground could not be judged.' : '') +
        (r.ranked ? '' : ' Ground is not ranked yet, so no commodities nearby.') + (r.first ? ' First run: from ' + r.start + ' on.' : ''),
    };
    await finish(merged);
    return merged;
  }));
}

// After an edit of a company, once the owners of its claims are worked out: the rows with claims of these claimants, or with their name, say who
// holds them now. Blocks that have become one holder's are joined by the next sync.
async function followActivity(db, claimantIds) {
  await db.query(
    `UPDATE app.activity a SET holder_kind = v.kind, company_id = v.company_id, holder = v.name FROM (
       SELECT DISTINCT ON (activity_id) * FROM (
         SELECT m.activity_id, CASE WHEN o.company_id IS NOT NULL THEN 'company' ELSE 'claimant' END AS kind, o.company_id, coalesce(co.name, c.name_norm) AS name, count(*) AS n
           FROM app.activity_claim m JOIN claims.claim_owner o USING (serial_number) JOIN claims.claimant c ON c.id = o.claimant_id AND NOT c.is_masked LEFT JOIN claims.company co ON co.id = o.company_id
          WHERE m.kind = 'staking' AND m.activity_id IN (SELECT m2.activity_id FROM app.activity_claim m2 JOIN claims.claim_holder h USING (serial_number) WHERE m2.kind = 'staking' AND h.is_current AND h.claimant_id = ANY ($1))
          GROUP BY 1, 2, 3, 4) x ORDER BY activity_id, n DESC, name) v
      WHERE a.id = v.activity_id AND a.kind = 'staking'`,
    [claimantIds]
  );
  // Where every claim has closed, none has an owner any more: the last one listed counts.
  await db.query(
    `UPDATE app.activity a SET holder_kind = CASE WHEN v.company_id IS NOT NULL THEN 'company' ELSE 'claimant' END, company_id = v.company_id, holder = v.name FROM (
       SELECT DISTINCT ON (activity_id) activity_id, company_id, name, count(*) AS n FROM (
         SELECT DISTINCT ON (m.activity_id, m.serial_number) m.activity_id, c.id AS claimant, c.company_id, coalesce(co.name, c.name_norm) AS name
           FROM app.activity_claim m JOIN claims.claim_holder h USING (serial_number) JOIN claims.claimant c ON c.id = h.claimant_id AND NOT c.is_masked LEFT JOIN claims.company co ON co.id = c.company_id
          WHERE m.kind = 'staking' AND h.basis IN ('source', 'inferred') AND m.activity_id IN (SELECT m2.activity_id FROM app.activity_claim m2 JOIN claims.claim_holder h2 USING (serial_number) WHERE m2.kind = 'staking' AND h2.claimant_id = ANY ($1))
            AND NOT EXISTS (SELECT 1 FROM app.activity_claim m3 JOIN claims.claim o USING (serial_number) WHERE m3.activity_id = m.activity_id AND o.is_open)
          ORDER BY m.activity_id, m.serial_number, h.basis DESC, h.last_seen DESC, c.name_norm) x GROUP BY 1, 2, 3 ORDER BY activity_id, n DESC, name) v
      WHERE a.id = v.activity_id AND a.kind = 'staking'`,
    [claimantIds]
  );
  await db.query(LINK_NAMES + ' AND l.name_norm IN (SELECT name_norm FROM claims.claimant WHERE id = ANY ($1))', [claimantIds]);
}

// After the owner named the holder of some claims, or undid it: the stakings they are in say who holds most of their claims now, by the same
// rules as at a sync. Rows that carry one of `names` are linked as they are now. Blocks that have become one holder's are joined by the next sync.
async function settleStakings(db, serials, names) {
  await db.query(
    `WITH member AS MATERIALIZED (
       SELECT m.activity_id, c.is_open, bool_or(c.is_open) OVER (PARTITION BY m.activity_id) AS lives, coalesce(o.is_inferred, false) AS inferred, x.kind, CASE WHEN x.kind = 'company' THEN co.id END AS company_id,
              CASE x.kind WHEN 'company' THEN co.name WHEN 'claimant' THEN a.name_norm ELSE ${stemSql('c.claim_name')} END AS name
         FROM app.activity_claim m JOIN claims.claim c USING (serial_number) LEFT JOIN claims.claim_owner o USING (serial_number)
         -- One that closed has no owner any more: the last one known counts.
         LEFT JOIN LATERAL (SELECT h.claimant_id FROM claims.claim_holder h WHERE NOT c.is_open AND h.serial_number = c.serial_number AND h.basis IN ('source', 'inferred') ORDER BY h.basis DESC, h.last_seen DESC, h.claimant_id LIMIT 1) last ON true
         LEFT JOIN claims.claimant a ON a.id = coalesce(o.claimant_id, last.claimant_id) LEFT JOIN claims.company co ON co.id = a.company_id AND NOT a.is_masked
         CROSS JOIN LATERAL (SELECT CASE WHEN a.id IS NULL THEN 'unknown' WHEN a.is_masked THEN 'private' WHEN co.id IS NOT NULL THEN 'company' ELSE 'claimant' END AS kind) x
        WHERE m.activity_id IN (SELECT activity_id FROM app.activity_claim WHERE kind = 'staking' AND serial_number = ANY ($1))
     ), most AS (
       SELECT DISTINCT ON (activity_id) activity_id, kind, company_id, name FROM member WHERE is_open OR NOT lives GROUP BY 1, 2, 3, 4 ORDER BY activity_id, count(*) DESC, kind, company_id, name
     )
     UPDATE app.activity a SET holder_kind = v.kind, company_id = v.company_id, holder = v.name, inferred = (SELECT count(*) FROM member b WHERE b.activity_id = a.id AND b.inferred)
       FROM most v WHERE v.activity_id = a.id AND a.kind = 'staking'`, [serials]
  );
  const closings = (await db.query("SELECT DISTINCT activity_id::float8 AS id FROM app.activity_claim WHERE kind = 'closed' AND serial_number = ANY ($1)", [serials])).rows.map((r) => r.id);
  if (closings.length > 0) { await noteFormerHolders(db, closings); await db.query(LINK_NAMES + ' AND a.id = ANY ($1)', [closings]); }
  if (names.length > 0) await db.query(LINK_NAMES + ' AND l.name_norm = ANY ($1)', [names]);
}

module.exports = { syncActivity, buildActivity, followActivity, settleStakings, cutStakings, matchRows };
