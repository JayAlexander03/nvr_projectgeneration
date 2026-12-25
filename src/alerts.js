// The Alerts page: what the alerts step raised, and the owner's dismissals.
'use strict';

const KINDS = ['company_stakes', 'township_burst', 'ground_open', 'operation_new', 'operation_gone'];
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

const COLUMNS = `a.id::int, a.kind, a.sync_run_id::int AS run, to_char(a.raised_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS raised,
  a.company_id AS "companyId", a.plss_id AS plss, a.case_number AS "caseNumber", a.geo_state AS state, a.n, a.detail,
  a.dismissed_at IS NOT NULL AS dismissed`;

async function openCount(db) {
  return (await db.query('SELECT count(*)::int AS n FROM app.alert WHERE dismissed_at IS NULL')).rows[0].n;
}

// ?show=open (default) or all; ?kind=... narrows. The newest 500.
async function readAlerts(db, query) {
  const one = (name) => (typeof query[name] === 'string' && query[name] !== '' ? query[name] : null);
  const show = one('show') ?? 'open';
  if (!['open', 'all'].includes(show)) throw refuse('That is not a choice the page offers.');
  const kind = one('kind');
  if (kind !== null && !KINDS.includes(kind)) throw refuse('That is not a kind of alert.');
  const where = [show === 'open' ? 'a.dismissed_at IS NULL' : 'true'];
  const params = [];
  if (kind) where.push('a.kind = $' + params.push(kind));
  const alerts = (
    await db.query(`SELECT ${COLUMNS} FROM app.alert a WHERE ${where.join(' AND ')} ORDER BY a.raised_at DESC, a.kind, a.n DESC, a.id LIMIT 500`, params)
  ).rows;
  const counts = (
    await db.query(
      `SELECT kind, count(*) FILTER (WHERE dismissed_at IS NULL)::int AS open, count(*)::int AS total FROM app.alert GROUP BY kind`
    )
  ).rows;
  const lastRun = (
    await db.query(
      `SELECT to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, message FROM meta.sync_run
        WHERE source_code = 'alerts' AND status IN ('ok', 'warning') ORDER BY id DESC LIMIT 1`
    )
  ).rows[0] ?? null;
  const settings = Object.fromEntries((
    await db.query("SELECT key, value FROM meta.setting WHERE key IN ('alert_burst_claims', 'alert_open_min_claims', 'alert_lookback_days')")
  ).rows.map((r) => [r.key, Number(r.value)]));
  const matching = (await db.query(`SELECT count(*)::int AS n FROM app.alert a WHERE ${where.join(' AND ')}`, params)).rows[0].n;
  return { open: await openCount(db), show, kind, matching, counts, lastRun, burst: settings.alert_burst_claims, lookbackDays: settings.alert_lookback_days, alerts };
}

// Dismisses one alert, or brings it back.
async function setDismissed(db, id, dismissed) {
  if (!Number.isInteger(id)) throw refuse('No such alert.', 404);
  const done = await db.query(
    `UPDATE app.alert SET dismissed_at = CASE WHEN $2 THEN coalesce(dismissed_at, now()) END WHERE id = $1 RETURNING id`,
    [id, dismissed]
  );
  if (done.rowCount === 0) throw refuse('No such alert.', 404);
  return { open: await openCount(db) };
}

// Dismisses every open alert, or those of one kind. `upTo` is the highest id
// the page was showing, so an alert raised since is not swept away unseen.
async function dismissMany(db, body) {
  const kind = body && body.kind !== undefined && body.kind !== null && body.kind !== '' ? body.kind : null;
  if (kind !== null && !KINDS.includes(kind)) throw refuse('That is not a kind of alert.');
  const upTo = body ? body.upTo : undefined;
  if (!Number.isInteger(upTo) || upTo < 0) throw refuse('The page did not say which alerts it was showing.');
  const done = await db.query(
    `UPDATE app.alert SET dismissed_at = now() WHERE dismissed_at IS NULL AND id <= $1 AND ($2::text IS NULL OR kind = $2)`,
    [upTo, kind]
  );
  return { dismissed: done.rowCount, open: await openCount(db) };
}

module.exports = { readAlerts, setDismissed, dismissMany, openCount, KINDS };
