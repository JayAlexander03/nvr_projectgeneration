// The alerts step and the Alerts page's routes, against a scratch database.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncAlerts } = require('../src/sync/alerts');
const { syncClaimOwners } = require('../src/sync/claim-owners');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;
let big;
let sub;
let lone;

const A = 'NV210260N0480E0';
const B = 'NV210270N0480E0';
const DAY = 86400000;
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.parse(today) - n * DAY).toISOString().slice(0, 10);

async function send(path, { method = 'GET', body, app = true } = {}) {
  const reply = await fetch(base + path, {
    method, headers: { ...(app ? { 'x-nvr-app': '1' } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: reply.status, data: await reply.json() };
}
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const raised = () => rows('SELECT kind, n, company_id, plss_id, case_number, geo_state, detail FROM app.alert ORDER BY kind, n DESC, id');

async function claim(serial, entered, plss, holder, { state = 'NV', open = true } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen)
     VALUES ($1, $1, 'lode', 'Active', $4, $2, date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - $3 * interval '1 day' + interval '9 hours', '2026-12-25', '2026-12-25')`,
    [serial, state, entered, open]
  );
  if (plss) await db.query('INSERT INTO claims.claim_township (serial_number, plss_id, is_placed) VALUES ($1, $2, false)', [serial, plss]);
  if (holder) {
    await db.query(
      `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen) VALUES ($1, $2, 'source', 'claims_nv', '2026-12-25', '2026-12-25')`,
      [serial, holder]
    );
  }
}
async function closedClaim(serial, closed, plss, share, { state = 'NV' } = {}) {
  await db.query(
    `INSERT INTO claims.closed_claim (serial_number, claim_name, acres, geo_state, closed_about, closed_basis, first_seen, last_seen, is_listed, plss_id, open_share)
     VALUES ($1, $1, 20.4, $5, $2, 'blm_modified', '2026-12-25', '2026-12-25', true, $3, $4)`,
    [serial, daysAgo(closed), plss, share, state]
  );
}
async function operation(serial, kind, entered, { listed = true, state = 'NV' } = {}) {
  await db.query(
    `INSERT INTO claims.operation (serial_number, kind, case_name, operator_name, commodity, disposition, geo_state, first_seen, last_seen, blm_created,
                                   is_listed, unlisted_seen, plss_id, geom)
     VALUES ($1, $2, $1 || ' project', 'BIG SUB', 'GOLD', 'Pending', $6, '2026-12-25', '2026-12-25', now() - $3 * interval '1 day', $4,
             CASE WHEN $4 THEN NULL ELSE DATE '2026-12-25' END, $5, ST_Multi(ST_MakeEnvelope(-116.95, 39.05, -116.94, 39.06, 4326)))`,
    [serial, kind, entered, listed, A, state]
  );
}

test.before(async () => {
  scratch = await createScratchDatabase('alerts');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query("UPDATE meta.setting SET value = '4' WHERE key = 'alert_burst_claims'");
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326)))`);
  for (const [id, y, label] of [[A, 39, '26N 48E'], [B, 39.1, '27N 48E']]) {
    await db.query(
      `INSERT INTO land.township (plss_id, state, label, geom) VALUES ($1, 'NV', $3, ST_Multi(ST_MakeEnvelope(-117, $2::float8, -116.9, $2::float8 + 0.1, 4326)))`,
      [id, y, label]
    );
  }
  await db.query('INSERT INTO claims.township_claims (plss_id, open_claims) VALUES ($1, 40)', [A]);
  big = (await db.query("INSERT INTO claims.company (name) VALUES ('Big Gold') RETURNING id")).rows[0].id;
  const quiet = (await db.query("INSERT INTO claims.company (name, is_tracked) VALUES ('Not Tracked Co', false) RETURNING id")).rows[0].id;
  const person = async (name, company, masked = false) => (
    await db.query(
      `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked, company_id, company_basis)
       VALUES ($1, $1, CASE WHEN $3 THEN NULL ELSE md5($1) END, $3, $2::int, CASE WHEN $2::int IS NOT NULL THEN 'owner' END) RETURNING id`,
      [name, company, masked]
    )
  ).rows[0].id;
  sub = await person('BIG SUB', big);
  lone = await person('LONE STAKER', null);
  const untracked = await person('QUIET SUB', quiet);

  // New in the last 7 days: two of Big Gold in A and one in B; three of a lone staker in B (a burst of 4 there);
  // one of a company that is not tracked. Older, and so taken as known by the first run: a1 (20 days).
  await claim('A1', 20, A, sub);
  await claim('A2', 2, A, sub);
  await claim('A3', 3, A, sub);
  await claim('B1', 1, B, sub);
  for (const s of ['B2', 'B3', 'B4']) await claim(s, 1, B, lone);
  await claim('A4', 2, A, untracked);
  await claim('X1', 1, null, sub, { state: 'AK' }); // not a state the app covers
  await claim('X2', 1, A, sub, { open: false });
  await syncClaimOwners(db);
  // Closed: k1 and k2 on ground likely open in A, k3 under open claims, k4 without a shape, k5 older than the first run looks.
  await closedClaim('K1', 2, A, 0);
  await closedClaim('K2', 5, A, 0.05);
  await closedClaim('K3', 2, A, 0.95);
  await closedClaim('K4', 2, null, null);
  await closedClaim('K5', 15, B, 0);
  await closedClaim('K6', 2, A, 0, { state: 'AK' });
  await operation('NVNV1', 'notice', 1);
  await operation('NVNV2', 'plan', 12);
  await operation('NVNV3', 'plan', 400, { listed: false });
  await operation('AKAK1', 'notice', 1, { state: 'AK' });
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});

test('the first run alerts on the last days only, one alert per company, township or case', async () => {
  const run = await syncAlerts(db);
  assert.equal(run.status, 'ok');
  assert.match(run.message, /^5 alerts raised: 1 for tracked companies staking, 1 for bursts in a township, 1 for ground likely open, 1 for new Notices and Plans, 1 for cases no longer listed\. First run: only the last 7 days/);
  const all = await raised();
  assert.deepEqual(all.map((a) => [a.kind, a.n, a.company_id, a.plss_id, a.case_number, a.geo_state]), [
    ['company_stakes', 3, big, null, null, null],
    ['ground_open', 2, null, A, null, 'NV'],
    ['operation_gone', 1, null, A, 'NVNV3', 'NV'],
    ['operation_new', 1, null, A, 'NVNV1', 'NV'],
    ['township_burst', 4, null, B, null, 'NV'],
  ]);
  const [stakes, ground, gone, fresh, burst] = all.map((a) => a.detail);
  assert.deepEqual(stakes, {
    company: 'Big Gold', from: daysAgo(3), to: daysAgo(1), townships: 2,
    places: [{ plss: A, n: 2, label: 'T26N R48E', state: 'NV', lon: -116.95, lat: 39.05 }, { plss: B, n: 1, label: 'T27N R48E', state: 'NV', lon: -116.95, lat: 39.15 }],
  });
  assert.deepEqual(ground, { label: 'T26N R48E', state: 'NV', lon: -116.95, lat: 39.05, from: daysAgo(5), to: daysAgo(2), acres: 41, openClaims: 40 });
  assert.deepEqual(burst, {
    label: 'T27N R48E', state: 'NV', lon: -116.95, lat: 39.15, from: daysAgo(1), to: daysAgo(1),
    holders: [{ name: 'LONE STAKER', n: 3 }, { name: 'Big Gold', n: 1 }],
  });
  assert.deepEqual([fresh.kind, fresh.name, fresh.operator, fresh.entered, fresh.lon, gone.kind, gone.gone], ['notice', 'NVNV1 project', 'BIG SUB', daysAgo(1), -116.945, 'plan', '2026-12-25']);
  // Everything recent in the covered states is remembered, alerted on or not.
  assert.deepEqual(await rows('SELECT kind, count(*)::int AS n FROM app.alert_item GROUP BY kind ORDER BY kind'),
    [{ kind: 'claim', n: 8 }, { kind: 'closed', n: 5 }, { kind: 'operation', n: 2 }, { kind: 'operation_gone', n: 1 }]);
});

test('a later run raises nothing twice, catches what arrives late, and looks further back', async () => {
  assert.match((await syncAlerts(db)).message, /^0 alerts raised/);
  assert.equal((await raised()).length, 5);

  // A claim entered 15 days ago reaches the app only now; a closed claim loses its cover (not news: it was looked at);
  // a new closing 20 days old; the case that left is listed again, then leaves again.
  await claim('A5', 15, A, sub);
  await db.query("UPDATE claims.closed_claim SET open_share = 0 WHERE serial_number = 'K3'");
  await closedClaim('K7', 20, B, 0);
  await closedClaim('K8', 40, B, 0); // beyond the 30 days a run looks back
  await db.query("UPDATE claims.operation SET is_listed = true, unlisted_seen = NULL WHERE serial_number = 'NVNV3'");
  const next = await syncAlerts(db);
  assert.match(next.message, /^2 alerts raised: 1 for tracked companies staking, 0 for bursts in a township, 1 for ground likely open, 0 for new Notices and Plans, 0 for cases no longer listed\.$/);
  await db.query("UPDATE claims.operation SET is_listed = false, unlisted_seen = '2027-01-08' WHERE serial_number = 'NVNV3'");
  assert.match((await syncAlerts(db)).message, /^1 alerts raised: .* 1 for cases no longer listed/);
  const all = await raised();
  assert.deepEqual(all.map((a) => [a.kind, a.n, a.plss_id ?? a.company_id]),
    [['company_stakes', 3, big], ['company_stakes', 1, big], ['ground_open', 2, A], ['ground_open', 1, B], ['operation_gone', 1, A], ['operation_gone', 1, A], ['operation_new', 1, A], ['township_burst', 4, B]]);
});

test('the page reads the alerts, and the owner dismisses them and brings them back', async () => {
  const { status, data } = await send('/api/alerts');
  assert.equal(status, 200);
  assert.deepEqual([data.open, data.show, data.kind, data.matching, data.alerts.length, data.burst], [8, 'open', null, 8, 8, 4]);
  assert.deepEqual(Object.fromEntries(data.counts.map((c) => [c.kind, [c.open, c.total]])),
    { company_stakes: [2, 2], ground_open: [2, 2], operation_gone: [2, 2], operation_new: [1, 1], township_burst: [1, 1] });
  assert.equal(data.lastRun.day, today);
  const stakes = data.alerts.find((a) => a.kind === 'company_stakes' && a.n === 3);
  assert.deepEqual([stakes.companyId, stakes.raised, stakes.dismissed, stakes.detail.company], [big, today, false, 'Big Gold']);
  assert.equal((await send('/api/alerts/count')).data.open, 8);

  // Nothing changes without the app's own header.
  assert.equal((await send('/api/alerts/' + stakes.id + '/dismiss', { method: 'POST', app: false })).status, 403);
  assert.deepEqual((await send('/api/alerts/' + stakes.id + '/dismiss', { method: 'POST' })).data, { open: 7 });
  assert.deepEqual((await send('/api/alerts/' + stakes.id + '/dismiss', { method: 'POST' })).data, { open: 7 });
  assert.equal((await send('/api/alerts?kind=company_stakes')).data.alerts.length, 1);
  const all = (await send('/api/alerts?show=all&kind=company_stakes')).data;
  assert.deepEqual(all.alerts.map((a) => a.dismissed).sort(), [false, true]);
  assert.deepEqual((await send('/api/alerts/' + stakes.id + '/restore', { method: 'POST' })).data, { open: 8 });

  // All of a kind at once, but only those the page was showing.
  const ground = (await send('/api/alerts?kind=ground_open')).data.alerts;
  const lower = Math.min(...ground.map((a) => a.id));
  assert.deepEqual((await send('/api/alerts/dismiss', { method: 'POST', body: { kind: 'ground_open', upTo: lower } })).data, { dismissed: 1, open: 7 });
  assert.deepEqual((await send('/api/alerts/dismiss', { method: 'POST', body: { upTo: 1e9 } })).data, { dismissed: 7, open: 0 });
  assert.equal((await send('/api/alerts')).data.alerts.length, 0);

  for (const [path, options, want] of [
    ['/api/alerts?show=some', {}, 400], ['/api/alerts?kind=news', {}, 400],
    ['/api/alerts/999999/dismiss', { method: 'POST' }, 404], ['/api/alerts/x/restore', { method: 'POST' }, 404],
    ['/api/alerts/dismiss', { method: 'POST', body: {} }, 400], ['/api/alerts/dismiss', { method: 'POST', body: { kind: 'news', upTo: 5 } }, 400],
  ]) assert.equal((await send(path, options)).status, want, path);

  // A company that is deleted leaves its alert standing, by name.
  await db.query('UPDATE claims.claimant SET company_id = NULL, company_basis = NULL WHERE company_id = $1', [big]);
  await db.query('DELETE FROM claims.company WHERE id = $1', [big]);
  const kept = (await send('/api/alerts?show=all&kind=company_stakes')).data.alerts;
  assert.deepEqual(kept.map((a) => [a.companyId, a.detail.company]), [[null, 'Big Gold'], [null, 'Big Gold']]);
});
