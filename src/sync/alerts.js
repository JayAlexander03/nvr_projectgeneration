// Raises the in-app alerts, from what the other steps stored. Run last.
//
// Each run alerts on what it has not alerted on before; app.alert_item is its
// memory. Dates are BLM's own: the day it entered a claim or a case, the day a
// claim closed (about). The first run alerts on the last few days only and
// takes everything older as known. One alert per company, township or case,
// never one per claim.
//
// What the memory has to get right:
// - A new claim is nameless for two to four weeks, until a state listing
//   carries it. So a claim is remembered per company: when its holder becomes
//   known, it still alerts, for as long as BLM entered it within
//   alert_company_days.
// - BLM keys a block of claims over several days, and a sync may fall in the
//   middle. So a burst is counted over alert_burst_days, not within one run.
// - A claim is remembered for bursts only once it has a township, so a run
//   that follows a failed claims-on-grid step loses nothing.
// - A run after a long pause looks back over the pause as well.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { townshipName } = require('../tiles');
const { OPEN_BELOW } = require('../falling-open');

const SOURCE = 'alerts';
// The steps whose stored dates the look backs go by.
const INPUTS = ['blm_claims_open', 'claims_on_grid', 'blm_claims_closed'];
const TODAY = "(now() AT TIME ZONE 'UTC')::date";
const CURRENT = "h.is_current AND h.basis IN ('source', 'inferred')";
// Where a township is, for the links of the page.
const PLACE = (alias) => `'label', ${townshipName(alias + '.label')}, 'state', ${alias}.state,
  'lon', round(ST_X(ST_PointOnSurface(${alias}.geom))::numeric, 4), 'lat', round(ST_Y(ST_PointOnSurface(${alias}.geom))::numeric, 4)`;
const DAYS = (column) => `to_char(min(${column}), 'YYYY-MM-DD') AS first, to_char(max(${column}), 'YYYY-MM-DD') AS last`;

async function raiseAlerts(db, runId) {
  const number = async (key) => Number(await getSetting(db, key));
  const burst = await number('alert_burst_claims');
  const burstDays = await number('alert_burst_days');
  const companyDays = await number('alert_company_days');
  const openMin = await number('alert_open_min_claims');
  const lookback = await number('alert_lookback_days');
  const firstDays = await number('alert_first_run_days');
  const states = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
  const masked = await getSetting(db, 'masked_claimant_label');
  // The first run: nothing is remembered yet.
  const first = (await db.query('SELECT NOT EXISTS (SELECT 1 FROM app.alert_item) AS first')).rows[0].first;
  // Whole UTC days back to the state the last finished run worked from: its own day or, when older, the day
  // each input it read had last succeeded (a source can fail for weeks while this step still runs). Each look
  // back is lengthened by them, so that it reaches exactly as far as that run did: a pause or a failed source
  // loses nothing, and nothing that run took as known turns up as news. On the first run they only widen
  // what is taken as known.
  const pause = (
    await db.query(
      `WITH last AS (
         SELECT coalesce(max(finished_at), now()) AS at FROM meta.sync_run WHERE source_code = $1 AND status IN ('ok', 'warning') AND id <> $2
       )
       SELECT least(greatest(${TODAY} - least((last.at AT TIME ZONE 'UTC')::date, min(input.day)), 0), 730)::int AS days
         FROM last LEFT JOIN LATERAL (
           SELECT (max(r.finished_at) AT TIME ZONE 'UTC')::date AS day FROM meta.sync_run r
            WHERE r.source_code = ANY ($3) AND r.status IN ('ok', 'warning') AND r.finished_at <= last.at GROUP BY r.source_code
         ) input ON true
        GROUP BY last.at`,
      [SOURCE, runId, INPUTS]
    )
  ).rows[0].days;
  const since = (days) => `((${TODAY} - ${Number(days)})::timestamp AT TIME ZONE 'UTC')`;
  // What may alert: on the first run the last few days only.
  const entered = (days) => since(first ? Math.min(firstDays, days) : days + pause);

  // The claims `p` the alerts `a` of this run are about, for the Alerts page.
  const remember = (claims) => db.query(`INSERT INTO app.alert_claim (alert_id, serial_number) SELECT a.id, p.serial_number FROM app.alert a ${claims} AND a.sync_run_id = $1`, [runId]);

  // ---- a tracked company stakes: one alert per company, for the claims not yet alerted on for it
  await db.query('DROP TABLE IF EXISTS pg_temp.alert_pairs');
  await db.query(
    `CREATE TEMP TABLE alert_pairs AS
     SELECT a.company_id, c.serial_number, (c.blm_created AT TIME ZONE 'UTC')::date AS entered,
            bool_and(h.basis = 'inferred') AS inferred,
            -- News is a holder the app has just learnt of, not a name the owner has just linked to a company.
            c.blm_created >= ${entered(companyDays)} AND max(h.first_seen) >= ${TODAY} - ${first ? firstDays : pause} AS alerts
       FROM claims.claim c
       JOIN claims.claim_holder h ON h.serial_number = c.serial_number AND ${CURRENT}
       JOIN claims.claimant a ON a.id = h.claimant_id AND NOT a.is_masked
       JOIN claims.company co ON co.id = a.company_id AND co.is_tracked
      WHERE c.is_open AND c.geo_state = ANY ($1) AND c.blm_created >= ${since(companyDays + pause)}
        AND NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = 'claim_company' AND i.item_id = c.serial_number || ':' || a.company_id)
      GROUP BY a.company_id, c.serial_number, c.blm_created`,
    [states]
  );
  const companies = await db.query(
    `WITH held AS (
       SELECT p.*, t.plss_id FROM alert_pairs p LEFT JOIN claims.claim_township t ON t.serial_number = p.serial_number WHERE p.alerts
     ), per AS (
       SELECT company_id, plss_id, count(*)::int AS n FROM held WHERE plss_id IS NOT NULL GROUP BY 1, 2
     )
     INSERT INTO app.alert (kind, sync_run_id, company_id, n, detail)
     SELECT 'company_stakes', $1, co.id, total.n,
            jsonb_build_object('company', co.name, 'from', total.first, 'to', total.last, 'townships', total.townships,
              'unplaced', total.unplaced, 'inferred', total.inferred,
              'places', coalesce((SELECT jsonb_agg(jsonb_build_object('plss', p.plss_id, 'n', p.n, ${PLACE('w')}) ORDER BY p.n DESC, p.plss_id)
                                    FROM (SELECT * FROM per WHERE per.company_id = co.id ORDER BY n DESC, plss_id LIMIT 5) p
                                    JOIN land.township w ON w.plss_id = p.plss_id), '[]'))
       FROM (SELECT company_id, count(*)::int AS n, ${DAYS('entered')}, count(DISTINCT plss_id)::int AS townships,
                    count(*) FILTER (WHERE plss_id IS NULL)::int AS unplaced, count(*) FILTER (WHERE inferred)::int AS inferred
               FROM held GROUP BY company_id) total
       JOIN claims.company co ON co.id = total.company_id`,
    [runId]
  );
  await remember("JOIN alert_pairs p ON p.company_id = a.company_id AND p.alerts WHERE a.kind = 'company_stakes'");
  await db.query(
    `INSERT INTO app.alert_item (kind, item_id) SELECT 'claim_company', serial_number || ':' || company_id FROM alert_pairs`
  );

  // ---- a burst in a township: the claims BLM entered there within the burst days, when some of them are new to the runs
  const window = first ? Math.min(firstDays, burstDays) : burstDays + pause;
  await db.query('DROP TABLE IF EXISTS pg_temp.alert_claims');
  await db.query(
    `CREATE TEMP TABLE alert_claims AS
     SELECT c.serial_number, t.plss_id, (c.blm_created AT TIME ZONE 'UTC')::date AS entered,
            c.blm_created >= ${since(window)} AS counts,
            NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = 'claim' AND i.item_id = c.serial_number) AS fresh
       FROM claims.claim c
       JOIN claims.claim_township t ON t.serial_number = c.serial_number
      WHERE c.is_open AND c.geo_state = ANY ($1) AND c.blm_created >= ${since(Math.max(lookback, burstDays) + pause)}`,
    [states]
  );
  const bursts = await db.query(
    `WITH here AS (
       SELECT n.*, coalesce(o.is_inferred, false) AS inferred,
              CASE WHEN a.is_masked THEN $3 ELSE coalesce(co.name, a.name_norm) END AS holder
         FROM alert_claims n
         LEFT JOIN claims.claim_owner o ON o.serial_number = n.serial_number
         LEFT JOIN claims.claimant a ON a.id = o.claimant_id
         LEFT JOIN claims.company co ON co.id = o.company_id
        WHERE n.counts
     )
     INSERT INTO app.alert (kind, sync_run_id, plss_id, geo_state, n, detail)
     SELECT 'township_burst', $1, w.plss_id, w.state, total.n,
            jsonb_build_object(${PLACE('w')}, 'from', total.first, 'to', total.last, 'fresh', total.fresh, 'days', $4::int,
              'holders', (SELECT jsonb_agg(jsonb_build_object('name', x.holder, 'n', x.n, 'inferred', x.inferred) ORDER BY x.n DESC, x.holder)
                            FROM (SELECT holder, count(*)::int AS n, count(*) FILTER (WHERE inferred)::int AS inferred
                                    FROM here h2 WHERE h2.plss_id = w.plss_id GROUP BY holder ORDER BY n DESC, holder LIMIT 3) x))
       FROM (SELECT plss_id, count(*)::int AS n, count(*) FILTER (WHERE fresh)::int AS fresh, ${DAYS('entered')}
               FROM here GROUP BY plss_id) total
       JOIN land.township w ON w.plss_id = total.plss_id
      WHERE total.n >= $2 AND total.fresh > 0
        -- Not again for a few more claims of a burst already alerted on.
        AND (total.fresh >= $2 OR NOT EXISTS (
              SELECT 1 FROM app.alert b WHERE b.kind = 'township_burst' AND b.plss_id = total.plss_id
                 AND b.raised_at >= now() - $5::int * interval '1 day'))`,
    [runId, burst, masked, window, burstDays]
  );
  await remember("JOIN alert_claims p ON p.plss_id = a.plss_id AND p.counts WHERE a.kind = 'township_burst'");
  await db.query("INSERT INTO app.alert_item (kind, item_id) SELECT 'claim', serial_number FROM alert_claims WHERE fresh");

  // ---- ground that fell open: closed claims with no active claim recorded on their ground
  // A claim that is open again and closes again is news again.
  await db.query(
    `DELETE FROM app.alert_item i WHERE i.kind = 'closed'
        AND EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = i.item_id AND c.is_open)`
  );
  await db.query('DROP TABLE IF EXISTS pg_temp.alert_closed');
  await db.query(
    `CREATE TEMP TABLE alert_closed AS
     SELECT k.serial_number, k.plss_id, k.acres, k.closed_about, k.open_share,
            k.closed_about >= ${TODAY} - ${first ? Math.min(firstDays, lookback) : lookback + pause} AS alerts
       FROM claims.closed_claim k
      WHERE k.geo_state = ANY ($1) AND k.closed_about >= ${TODAY} - ${lookback + pause}
        AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)
        AND NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = 'closed' AND i.item_id = k.serial_number)`,
    [states]
  );
  const ground = await db.query(
    `INSERT INTO app.alert (kind, sync_run_id, plss_id, geo_state, n, detail)
     SELECT 'ground_open', $1, w.plss_id, w.state, total.n,
            jsonb_build_object(${PLACE('w')}, 'from', total.first, 'to', total.last, 'acres', total.acres,
              'openClaims', coalesce((SELECT open_claims FROM claims.township_claims o WHERE o.plss_id = w.plss_id), 0))
       FROM (SELECT plss_id, count(*)::int AS n, round(sum(acres))::int AS acres, ${DAYS('closed_about')}
               FROM alert_closed WHERE alerts AND open_share < ${OPEN_BELOW} AND plss_id IS NOT NULL
              GROUP BY plss_id HAVING count(*) >= $2) total
       JOIN land.township w ON w.plss_id = total.plss_id`,
    [runId, openMin]
  );
  await remember(`JOIN alert_closed p ON p.plss_id = a.plss_id AND p.alerts AND p.open_share < ${OPEN_BELOW} WHERE a.kind = 'ground_open'`);
  await db.query("INSERT INTO app.alert_item (kind, item_id) SELECT 'closed', serial_number FROM alert_closed");

  // ---- Notices and Plans of Operations: one alert per case that is new to BLM's list, and per case that left it
  const CASE = `jsonb_build_object('kind', o.kind, 'name', o.case_name, 'operator', o.operator_name, 'commodity', o.commodity,
      'disposition', o.disposition, 'product', o.blm_product, 'acres', o.acres,
      'entered', to_char((o.blm_created AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD'), 'gone', to_char(o.unlisted_seen, 'YYYY-MM-DD'),
      'lon', round(ST_X(ST_PointOnSurface(o.geom))::numeric, 5), 'lat', round(ST_Y(ST_PointOnSurface(o.geom))::numeric, 5))`;
  const unseen = (kind) => `o.geo_state = ANY ($1)
        AND NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = '${kind}' AND i.item_id = o.serial_number)`;
  // New goes by the case's first appearance in the list, whenever BLM made it: a case can be listed weeks after.
  const cases = await db.query(
    `INSERT INTO app.alert (kind, sync_run_id, case_number, plss_id, geo_state, detail)
     SELECT 'operation_new', $2, o.serial_number, o.plss_id, o.geo_state, ${CASE}
       FROM claims.operation o WHERE o.is_listed AND ${unseen('operation')}
        ${first ? `AND o.blm_created >= ${since(firstDays)}` : ''}`,
    [states, runId]
  );
  await db.query(
    `INSERT INTO app.alert_item (kind, item_id) SELECT 'operation', o.serial_number FROM claims.operation o WHERE ${unseen('operation')}`,
    [states]
  );
  // A case that is listed again and leaves again raises a second alert: its mark goes when it is back.
  await db.query(
    `DELETE FROM app.alert_item i WHERE i.kind = 'operation_gone'
        AND EXISTS (SELECT 1 FROM claims.operation o WHERE o.serial_number = i.item_id AND o.is_listed)`
  );
  const left = await db.query(
    `INSERT INTO app.alert (kind, sync_run_id, case_number, plss_id, geo_state, detail)
     SELECT 'operation_gone', $2, o.serial_number, o.plss_id, o.geo_state, ${CASE}
       FROM claims.operation o WHERE NOT o.is_listed AND ${unseen('operation_gone')}
        ${first ? `AND o.unlisted_seen >= ${TODAY} - ${Number(firstDays)}` : ''}`,
    [states, runId]
  );
  await db.query(
    `INSERT INTO app.alert_item (kind, item_id) SELECT 'operation_gone', o.serial_number FROM claims.operation o
      WHERE NOT o.is_listed AND ${unseen('operation_gone')}`,
    [states]
  );

  const looked = (
    await db.query(
      `SELECT (SELECT count(*) FROM alert_claims WHERE fresh)::int AS claims, (SELECT count(*) FROM alert_closed)::int AS closed,
              (SELECT count(*) FROM alert_closed WHERE alerts AND open_share IS NULL)::int AS shapeless`
    )
  ).rows[0];
  await db.query('DROP TABLE alert_pairs, alert_claims, alert_closed');
  return {
    first, days: firstDays, pause, looked,
    raised: { company_stakes: companies.rowCount, township_burst: bursts.rowCount, ground_open: ground.rowCount, operation_new: cases.rowCount, operation_gone: left.rowCount },
  };
}

function syncAlerts(db) {
  return recordSync(db, SOURCE, async (source, runId, { finish }) => inTransaction(db, async () => {
    const r = await raiseAlerts(db, runId);
    const total = Object.values(r.raised).reduce((sum, n) => sum + n, 0);
    const merged = {
      read: r.looked.claims + r.looked.closed, new: total,
      message: total + ' alerts raised: ' + r.raised.company_stakes + ' for tracked companies staking, ' + r.raised.township_burst +
        ' for bursts in a township, ' + r.raised.ground_open + ' for closed claims with no active claim there now, ' + r.raised.operation_new +
        ' for new Notices and Plans, ' + r.raised.operation_gone + ' for cases no longer listed.' +
        (r.looked.shapeless > 0 ? ' ' + r.looked.shapeless + ' newly closed claims have no shape, so their ground could not be judged.' : '') +
        (r.first ? ' First run: only the last ' + r.days + ' days raise alerts; older things are taken as known.' : ''),
    };
    await finish(merged);
    return merged;
  }));
}

module.exports = { syncAlerts, raiseAlerts };
