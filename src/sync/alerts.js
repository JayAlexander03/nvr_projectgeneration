// Raises the in-app alerts, from what the other steps stored. Run last.
//
// Each run looks at what is recent and has not been looked at before
// (app.alert_item remembers), so nothing raises an alert twice and a thing
// that arrives late is still caught. "Recent" goes by BLM's own dates: the day
// it entered a claim or a case, the day a claim closed (about). The first run
// alerts on the last few days only and takes everything older as known.
//
// One alert per company, township or case, never one per claim.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { townshipName } = require('../tiles');
const { OPEN_BELOW } = require('../falling-open');

const SOURCE = 'alerts';
const TODAY = "(now() AT TIME ZONE 'UTC')::date";
const CURRENT = "h.is_current AND h.basis IN ('source', 'inferred')";
// Where a township is, for the links of the page.
const PLACE = (alias) => `'label', ${townshipName(alias + '.label')}, 'state', ${alias}.state,
  'lon', round(ST_X(ST_PointOnSurface(${alias}.geom))::numeric, 4), 'lat', round(ST_Y(ST_PointOnSurface(${alias}.geom))::numeric, 4)`;

async function raiseAlerts(db, runId) {
  const number = async (key) => Number(await getSetting(db, key));
  const burst = await number('alert_burst_claims');
  const openMin = await number('alert_open_min_claims');
  const lookback = await number('alert_lookback_days');
  const firstDays = await number('alert_first_run_days');
  const states = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
  const masked = await getSetting(db, 'masked_claimant_label');
  // The first run: nothing has been looked at yet.
  const first = (await db.query('SELECT NOT EXISTS (SELECT 1 FROM app.alert_item) AS first')).rows[0].first;
  const alertDays = first ? Math.min(firstDays, lookback) : lookback;
  const since = (days) => `((${TODAY} - ${Number(days)})::timestamp AT TIME ZONE 'UTC')`;

  // ---- new claims: one temporary list feeds the company and the township alerts
  await db.query('DROP TABLE IF EXISTS pg_temp.alert_claims');
  await db.query(
    `CREATE TEMP TABLE alert_claims AS
     SELECT c.serial_number, c.geo_state, c.blm_created >= ${since(alertDays)} AS alerts,
            (c.blm_created AT TIME ZONE 'UTC')::date AS entered
       FROM claims.claim c
      WHERE c.is_open AND c.geo_state = ANY ($1) AND c.blm_created >= ${since(lookback)}
        AND NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = 'claim' AND i.item_id = c.serial_number)`,
    [states]
  );
  const companies = await db.query(
    `WITH held AS (
       SELECT DISTINCT a.company_id, n.serial_number, n.entered, t.plss_id
         FROM alert_claims n
         JOIN claims.claim_holder h ON h.serial_number = n.serial_number AND ${CURRENT}
         JOIN claims.claimant a ON a.id = h.claimant_id AND NOT a.is_masked
         JOIN claims.company co ON co.id = a.company_id AND co.is_tracked
         LEFT JOIN claims.claim_township t ON t.serial_number = n.serial_number
        WHERE n.alerts
     ), per AS (
       SELECT company_id, plss_id, count(*)::int AS n FROM held GROUP BY 1, 2
     )
     INSERT INTO app.alert (kind, sync_run_id, company_id, n, detail)
     SELECT 'company_stakes', $1, co.id, total.n,
            jsonb_build_object('company', co.name, 'from', total.first, 'to', total.last, 'townships', total.townships,
              'places', coalesce((SELECT jsonb_agg(jsonb_build_object('plss', p.plss_id, 'n', p.n, ${PLACE('w')}) ORDER BY p.n DESC, p.plss_id)
                                    FROM (SELECT * FROM per WHERE per.company_id = co.id AND per.plss_id IS NOT NULL
                                           ORDER BY n DESC, plss_id LIMIT 5) p
                                    JOIN land.township w ON w.plss_id = p.plss_id), '[]'))
       FROM (SELECT company_id, count(*)::int AS n, to_char(min(entered), 'YYYY-MM-DD') AS first, to_char(max(entered), 'YYYY-MM-DD') AS last,
                    count(DISTINCT plss_id)::int AS townships
               FROM held GROUP BY company_id) total
       JOIN claims.company co ON co.id = total.company_id`,
    [runId]
  );
  const bursts = await db.query(
    `WITH here AS (
       SELECT t.plss_id, n.serial_number, n.entered,
              CASE WHEN a.is_masked THEN $3 ELSE coalesce(co.name, a.name_norm) END AS holder
         FROM alert_claims n
         JOIN claims.claim_township t ON t.serial_number = n.serial_number
         LEFT JOIN claims.claim_owner o ON o.serial_number = n.serial_number
         LEFT JOIN claims.claimant a ON a.id = o.claimant_id
         LEFT JOIN claims.company co ON co.id = o.company_id
        WHERE n.alerts
     )
     INSERT INTO app.alert (kind, sync_run_id, plss_id, geo_state, n, detail)
     SELECT 'township_burst', $1, w.plss_id, w.state, total.n,
            jsonb_build_object(${PLACE('w')}, 'from', total.first, 'to', total.last,
              'holders', (SELECT jsonb_agg(jsonb_build_object('name', x.holder, 'n', x.n) ORDER BY x.n DESC, x.holder)
                            FROM (SELECT holder, count(*)::int AS n FROM here h2 WHERE h2.plss_id = w.plss_id
                                   GROUP BY holder ORDER BY n DESC, holder LIMIT 3) x))
       FROM (SELECT plss_id, count(*)::int AS n, to_char(min(entered), 'YYYY-MM-DD') AS first, to_char(max(entered), 'YYYY-MM-DD') AS last
               FROM here GROUP BY plss_id HAVING count(*) >= $2) total
       JOIN land.township w ON w.plss_id = total.plss_id`,
    [runId, burst, masked]
  );
  await db.query("INSERT INTO app.alert_item (kind, item_id) SELECT 'claim', serial_number FROM alert_claims");

  // ---- ground that fell open: closed claims with no open claim recorded on their ground
  await db.query('DROP TABLE IF EXISTS pg_temp.alert_closed');
  await db.query(
    `CREATE TEMP TABLE alert_closed AS
     SELECT k.serial_number, k.plss_id, k.acres, k.closed_about, k.closed_about >= ${TODAY} - ${Number(alertDays)} AS alerts,
            coalesce(k.open_share < ${OPEN_BELOW}, false) AS uncovered
       FROM claims.closed_claim k
      WHERE k.geo_state = ANY ($1) AND k.closed_about >= ${TODAY} - ${Number(lookback)}
        AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)
        AND NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = 'closed' AND i.item_id = k.serial_number)`,
    [states]
  );
  const ground = await db.query(
    `INSERT INTO app.alert (kind, sync_run_id, plss_id, geo_state, n, detail)
     SELECT 'ground_open', $1, w.plss_id, w.state, total.n,
            jsonb_build_object(${PLACE('w')}, 'from', total.first, 'to', total.last, 'acres', total.acres,
              'openClaims', coalesce((SELECT open_claims FROM claims.township_claims o WHERE o.plss_id = w.plss_id), 0))
       FROM (SELECT plss_id, count(*)::int AS n, round(sum(acres))::int AS acres,
                    to_char(min(closed_about), 'YYYY-MM-DD') AS first, to_char(max(closed_about), 'YYYY-MM-DD') AS last
               FROM alert_closed WHERE alerts AND uncovered AND plss_id IS NOT NULL
              GROUP BY plss_id HAVING count(*) >= $2) total
       JOIN land.township w ON w.plss_id = total.plss_id`,
    [runId, openMin]
  );
  await db.query("INSERT INTO app.alert_item (kind, item_id) SELECT 'closed', serial_number FROM alert_closed");

  // ---- Notices and Plans of Operations: one alert per case that is new, and per case that left BLM's list
  const CASE = `jsonb_build_object('kind', o.kind, 'name', o.case_name, 'operator', o.operator_name, 'commodity', o.commodity,
      'disposition', o.disposition, 'product', o.blm_product, 'acres', o.acres,
      'entered', to_char((o.blm_created AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD'), 'gone', to_char(o.unlisted_seen, 'YYYY-MM-DD'),
      'lon', round(ST_X(ST_PointOnSurface(o.geom))::numeric, 5), 'lat', round(ST_Y(ST_PointOnSurface(o.geom))::numeric, 5))`;
  const fresh = `o.is_listed AND o.geo_state = ANY ($1) AND o.blm_created >= ${since(lookback)}
        AND NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = 'operation' AND i.item_id = o.serial_number)`;
  const cases = await db.query(
    `INSERT INTO app.alert (kind, sync_run_id, case_number, plss_id, geo_state, detail)
     SELECT 'operation_new', $2, o.serial_number, o.plss_id, o.geo_state, ${CASE}
       FROM claims.operation o WHERE ${fresh} AND o.blm_created >= ${since(alertDays)}`,
    [states, runId]
  );
  await db.query(`INSERT INTO app.alert_item (kind, item_id) SELECT 'operation', o.serial_number FROM claims.operation o WHERE ${fresh}`, [states]);
  // A case that is listed again and leaves again raises a second alert: its mark goes when it is back.
  await db.query(
    `DELETE FROM app.alert_item i WHERE i.kind = 'operation_gone'
        AND EXISTS (SELECT 1 FROM claims.operation o WHERE o.serial_number = i.item_id AND o.is_listed)`
  );
  const gone = `NOT o.is_listed AND o.geo_state = ANY ($1)
        AND NOT EXISTS (SELECT 1 FROM app.alert_item i WHERE i.kind = 'operation_gone' AND i.item_id = o.serial_number)`;
  const left = await db.query(
    `INSERT INTO app.alert (kind, sync_run_id, case_number, plss_id, geo_state, detail)
     SELECT 'operation_gone', $2, o.serial_number, o.plss_id, o.geo_state, ${CASE} FROM claims.operation o WHERE ${gone}`,
    [states, runId]
  );
  await db.query(`INSERT INTO app.alert_item (kind, item_id) SELECT 'operation_gone', o.serial_number FROM claims.operation o WHERE ${gone}`, [states]);

  const looked = (await db.query('SELECT (SELECT count(*) FROM alert_claims)::int AS claims, (SELECT count(*) FROM alert_closed)::int AS closed')).rows[0];
  await db.query('DROP TABLE alert_claims, alert_closed');
  return {
    first, days: alertDays, looked,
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
        ' for bursts in a township, ' + r.raised.ground_open + ' for ground likely open, ' + r.raised.operation_new +
        ' for new Notices and Plans, ' + r.raised.operation_gone + ' for cases no longer listed.' +
        (r.first ? ' First run: only the last ' + r.days + ' days raise alerts; older things are taken as known.' : ''),
    };
    await finish(merged);
    return merged;
  }));
}

module.exports = { syncAlerts, raiseAlerts };
