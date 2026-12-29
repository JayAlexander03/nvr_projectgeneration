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
let old;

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

async function claim(serial, entered, plss, holder, { state = 'NV', open = true, heldFor = 0 } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen)
     VALUES ($1, $1, 'lode', 'Active', $4, $2, date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - $3 * interval '1 day' + interval '9 hours', '2026-12-25', '2026-12-25')`,
    [serial, state, entered, open]
  );
  if (plss) await db.query('INSERT INTO claims.claim_township (serial_number, plss_id, is_placed) VALUES ($1, $2, false)', [serial, plss]);
  if (holder) {
    await db.query(
      `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen) VALUES ($1, $2, 'source', 'claims_nv', $3, $3)`,
      [serial, holder, daysAgo(heldFor)]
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
             CASE WHEN $4 THEN NULL ELSE (now() AT TIME ZONE 'UTC')::date END, $5, ST_Multi(ST_MakeEnvelope(-116.95, 39.05, -116.94, 39.06, 4326)))`,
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
  old = await person('OLD HAND', null);

  // New in the last 7 days: two of Big Gold in A and one in B; three of a lone staker in B (a burst of 4 there);
  // one of a company that is not tracked. Older, and so taken as known by the first run: a1 (20 days).
  await claim('A1', 20, A, sub);
  await claim('A2', 2, A, sub);
  await claim('A3', 3, A, sub);
  await claim('B1', 1, B, sub);
  for (const s of ['B2', 'B3', 'B4']) await claim(s, 1, B, lone);
  await claim('A4', 2, A, untracked);
  await claim('N1', 3, null, null);
  await claim('T1', 2, null, old, { heldFor: 10 }); // of a claimant the owner links to a company later // nameless and not yet placed, as a new claim is for weeks
  await claim('X1', 1, null, sub, { state: 'AK' }); // not a state the app covers
  await claim('X2', 1, A, sub, { open: false });
  await syncClaimOwners(db);
  // Closed: k1 and k2 on ground likely open in A, k3 under active claims, k4 without a shape, k5 older than the first run looks.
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
  assert.match(run.message, /^5 alerts raised: 1 for tracked companies staking, 1 for bursts in a township, 1 for closed claims with no active claim there now, 1 for new Notices and Plans, 1 for cases no longer listed\. 1 newly closed claims have no shape, so their ground could not be judged\. First run: only the last 7 days/);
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
    company: 'Big Gold', from: daysAgo(3), to: daysAgo(1), townships: 2, unplaced: 0, inferred: 0,
    places: [{ plss: A, n: 2, label: 'T26N R48E', state: 'NV', lon: -116.95, lat: 39.05 }, { plss: B, n: 1, label: 'T27N R48E', state: 'NV', lon: -116.95, lat: 39.15 }],
  });
  assert.deepEqual(ground, { label: 'T26N R48E', state: 'NV', lon: -116.95, lat: 39.05, from: daysAgo(5), to: daysAgo(2), acres: 41, openClaims: 40 });
  assert.deepEqual(burst, {
    label: 'T27N R48E', state: 'NV', lon: -116.95, lat: 39.15, from: daysAgo(1), to: daysAgo(1), fresh: 4, days: 7,
    holders: [{ name: 'LONE STAKER', n: 3, inferred: 0 }, { name: 'Big Gold', n: 1, inferred: 0 }],
  });
  assert.deepEqual([fresh.kind, fresh.name, fresh.operator, fresh.entered, fresh.lon, gone.kind, gone.gone], ['notice', 'NVNV1 project', 'BIG SUB', daysAgo(1), -116.945, 'plan', today]);
  // What is remembered: a claim per tracked company, a claim once it has a township, every closed claim and case looked at.
  assert.deepEqual(await rows('SELECT kind, count(*)::int AS n FROM app.alert_item GROUP BY kind ORDER BY kind'),
    [{ kind: 'claim', n: 8 }, { kind: 'claim_company', n: 4 }, { kind: 'closed', n: 5 }, { kind: 'operation', n: 3 }, { kind: 'operation_gone', n: 1 }]);
});

test('later runs raise nothing twice, and catch a holder named late, a burst over two runs and a case listed late', async () => {
  assert.match((await syncAlerts(db)).message, /^0 alerts raised/);
  assert.equal((await raised()).length, 5);

  // The nameless claim gets an inferred holder; a claim entered 15 days ago reaches the app only now.
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, first_seen, last_seen, inferred_method, inferred_support, inferred_compared)
     VALUES ('N1', $1, 'inferred', $2, $2, 'name_stem', 5, 5)`,
    [sub, today]
  );
  await claim('A5', 15, A, sub);
  await claim('O1', 125, null, sub); // its holder is named too long after BLM entered it
  // Township A had 3 new claims at the first run, under the 4 of a burst; one more makes the burst.
  await claim('A6', 1, A, lone);
  await syncClaimOwners(db);
  // A closed claim loses its cover (not news: it was looked at); a closing 20 days old is; one 40 days old is beyond the look back.
  await db.query("UPDATE claims.closed_claim SET open_share = 0 WHERE serial_number = 'K3'");
  await closedClaim('K7', 20, B, 0);
  await closedClaim('K8', 40, B, 0);
  // A case BLM made long ago appears in its list only now. The case that left is listed again.
  await operation('NVNV4', 'plan', 200);
  await db.query("UPDATE claims.operation SET is_listed = true, unlisted_seen = NULL WHERE serial_number = 'NVNV3'");
  const next = await syncAlerts(db);
  assert.match(next.message, /^4 alerts raised: 1 for tracked companies staking, 1 for bursts in a township, 1 for closed claims with no active claim there now, 1 for new Notices and Plans, 0 for cases no longer listed\.$/);
  const late = (await raised()).filter((a) => a.kind === 'company_stakes' && a.n === 2)[0].detail;
  assert.deepEqual([late.from, late.to, late.townships, late.unplaced, late.inferred, late.places.map((p) => [p.plss, p.n])],
    [daysAgo(15), daysAgo(3), 1, 1, 1, [[A, 1]]]);
  const second = (await raised()).filter((a) => a.kind === 'township_burst' && a.plss_id === A)[0];
  assert.deepEqual([second.n, second.detail.fresh, second.detail.days, second.detail.from, second.detail.to], [4, 1, 14, daysAgo(3), daysAgo(1)]);

  // One more claim in a township whose burst is already alerted on raises nothing. The case leaves again: a second alert.
  // A closed claim that BLM shows open again is forgotten, so that its next closing is news.
  await claim('A7', 1, A, lone);
  // A second block in a township whose burst is alerted on does, when it is a burst by itself.
  for (const s of ['B5', 'B6', 'B7', 'B8']) await claim(s, 1, B, lone);
  // The owner links a claimant the app has long known to a tracked company: its claims are not news.
  await db.query("UPDATE claims.claimant SET company_id = $1, company_basis = 'owner' WHERE id = $2", [big, old]);
  await syncClaimOwners(db);
  await claim('K1', 200, null, null);
  await db.query("UPDATE claims.operation SET is_listed = false, unlisted_seen = (now() AT TIME ZONE 'UTC')::date WHERE serial_number = 'NVNV3'");
  assert.match((await syncAlerts(db)).message, /^2 alerts raised: 0 for tracked companies staking, 1 for bursts in a township, 0 for closed claims with no active claim there now, 0 for new Notices and Plans, 1 for cases no longer listed\.$/);
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'K1'");
  assert.match((await syncAlerts(db)).message, /^1 alerts raised: 0 for tracked companies staking, 0 for bursts in a township, 1 for closed claims with no active claim there now/);

  const all = await raised();
  assert.deepEqual(all.map((a) => [a.kind, a.n, a.case_number ?? a.plss_id ?? a.company_id]), [
    ['company_stakes', 3, big], ['company_stakes', 2, big], ['ground_open', 2, A], ['ground_open', 1, B], ['ground_open', 1, A],
    ['operation_gone', 1, 'NVNV3'], ['operation_gone', 1, 'NVNV3'], ['operation_new', 1, 'NVNV1'], ['operation_new', 1, 'NVNV4'],
    ['township_burst', 8, B], ['township_burst', 4, B], ['township_burst', 4, A],
  ]);
  assert.equal(all[9].detail.fresh, 4);
});

test('a run after a long pause looks back over the pause', async () => {
  // As if the last run had finished 50 days ago: closings 40 and 60 days old are then news, one 90 days old is not.
  await db.query("UPDATE meta.sync_run SET finished_at = finished_at - interval '50 days', started_at = started_at - interval '50 days' WHERE source_code = 'alerts'");
  await db.query('INSERT INTO land.township (plss_id, state, label, geom) VALUES ($1, $2, $3, ST_Multi(ST_MakeEnvelope(-117, 39.2, -116.9, 39.3, 4326)))', ['NV210280N0480E0', 'NV', '28N 48E']);
  await closedClaim('K9', 60, 'NV210280N0480E0', 0);
  await closedClaim('K10', 90, 'NV210280N0480E0', 0);
  // So are a holder named 160 days after BLM entered the claim (not 175), and a burst entered 40 days ago.
  await claim('P1', 160, null, sub);
  await claim('P2', 175, null, sub);
  for (const s of ['C1', 'C2', 'C3', 'C4']) await claim(s, 40, 'NV210280N0480E0', lone);
  assert.match((await syncAlerts(db)).message, /^4 alerts raised: 1 for tracked companies staking, 1 for bursts in a township, 2 for closed claims with no active claim there now/);
  assert.deepEqual(await rows("SELECT n, detail->>'from' AS first FROM app.alert WHERE kind = 'company_stakes' ORDER BY id DESC LIMIT 1"), [{ n: 2, first: daysAgo(160) }]); // with the claim of 125 days that the pause brings back in reach
  assert.deepEqual(await rows("SELECT n, (detail->>'days')::int AS days FROM app.alert WHERE kind = 'township_burst' ORDER BY id DESC LIMIT 1"), [{ n: 4, days: 64 }]);
  const [alert] = await rows("SELECT n, detail FROM app.alert WHERE kind = 'ground_open' AND plss_id = 'NV210280N0480E0'");
  assert.deepEqual([alert.n, alert.detail.from], [1, daysAgo(60)]);
  assert.deepEqual(await rows("SELECT n, detail->>'from' AS first FROM app.alert WHERE plss_id = $1 ORDER BY id DESC LIMIT 1", [B]), [{ n: 1, first: daysAgo(40) }]);
  await db.query('DELETE FROM app.alert WHERE sync_run_id = (SELECT max(sync_run_id) FROM app.alert)');
});

test('the page reads the alerts, and the owner dismisses them and brings them back', async () => {
  const { status, data } = await send('/api/alerts');
  assert.equal(status, 200);
  assert.deepEqual([data.open, data.show, data.kind, data.matching, data.alerts.length, data.burst, data.burstDays, data.companyDays], [12, 'open', null, 12, 12, 4, 14, 120]);
  assert.deepEqual(Object.fromEntries(data.counts.map((c) => [c.kind, [c.open, c.total]])),
    { company_stakes: [2, 2], ground_open: [3, 3], operation_gone: [2, 2], operation_new: [2, 2], township_burst: [3, 3] });
  assert.ok(Math.abs(Date.parse(data.lastRun.at) - Date.now()) < 60000);
  const stakes = data.alerts.find((a) => a.kind === 'company_stakes' && a.n === 3);
  assert.deepEqual([stakes.companyId, stakes.dismissed, stakes.detail.company], [big, false, 'Big Gold']);
  assert.ok(Math.abs(Date.parse(stakes.raised) - Date.now()) < 60000);
  assert.equal((await send('/api/alerts/count')).data.open, 12);

  // Nothing changes without the app's own header.
  assert.equal((await send('/api/alerts/' + stakes.id + '/dismiss', { method: 'POST', app: false })).status, 403);
  assert.deepEqual((await send('/api/alerts/' + stakes.id + '/dismiss', { method: 'POST' })).data, { open: 11 });
  assert.deepEqual((await send('/api/alerts/' + stakes.id + '/dismiss', { method: 'POST' })).data, { open: 11 });
  assert.equal((await send('/api/alerts?kind=company_stakes')).data.alerts.length, 1);
  const all = (await send('/api/alerts?show=all&kind=company_stakes')).data;
  assert.deepEqual(all.alerts.map((a) => a.dismissed).sort(), [false, true]);
  assert.deepEqual((await send('/api/alerts/' + stakes.id + '/restore', { method: 'POST' })).data, { open: 12 });

  // Several at once: those the page names, and no other.
  const ground = (await send('/api/alerts?kind=ground_open')).data.alerts.map((a) => a.id);
  assert.deepEqual((await send('/api/alerts/dismiss', { method: 'POST', body: { ids: ground.slice(0, 2) } })).data, { dismissed: 2, open: 10 });
  assert.deepEqual((await send('/api/alerts/dismiss', { method: 'POST', body: { ids: ground } })).data, { dismissed: 1, open: 9 });
  const rest = (await send('/api/alerts')).data.alerts.map((a) => a.id);
  assert.deepEqual((await send('/api/alerts/dismiss', { method: 'POST', body: { ids: rest } })).data, { dismissed: 9, open: 0 });
  assert.equal((await send('/api/alerts')).data.alerts.length, 0);

  for (const [path, options, want] of [
    ['/api/alerts?show=some', {}, 400], ['/api/alerts?kind=news', {}, 400],
    ['/api/alerts/999999/dismiss', { method: 'POST' }, 404], ['/api/alerts/x/restore', { method: 'POST' }, 404],
    ['/api/alerts/dismiss', { method: 'POST', body: {} }, 400], ['/api/alerts/dismiss', { method: 'POST', body: { ids: [] } }, 400],
    ['/api/alerts/dismiss', { method: 'POST', body: { ids: ['1; DROP'] } }, 400],
  ]) assert.equal((await send(path, options)).status, want, path);

  // A company that is deleted leaves its alert standing, by name.
  await db.query('UPDATE claims.claimant SET company_id = NULL, company_basis = NULL WHERE company_id = $1', [big]);
  await db.query('DELETE FROM claims.company WHERE id = $1', [big]);
  const kept = (await send('/api/alerts?show=all&kind=company_stakes')).data.alerts;
  assert.deepEqual(kept.map((a) => [a.companyId, a.detail.company]), [[null, 'Big Gold'], [null, 'Big Gold']]);
});

test('a burst of one tracked company is part of its alert, and the ground of an alert is told as it is now', async () => {
  const C = 'NV210290N0480E0';
  const square = (x, y, w, h = w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('${C}', 'NV', '29N 48E', ${square(-117, 40, 0.1)})`);
  const solo = (await db.query("INSERT INTO claims.company (name) VALUES ('Solo Gold') RETURNING id")).rows[0].id;
  const holder = (await db.query("INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked, company_id, company_basis) VALUES ('SOLO', 'SOLO', 'solo', false, $1, 'owner') RETURNING id", [solo])).rows[0].id;
  for (const s of ['S1', 'S2', 'S3', 'S4']) await claim(s, 1, C, holder);
  await db.query(`UPDATE claims.claim SET geom = ${square(-116.99, 40.01, 0.01)} WHERE serial_number LIKE 'S_'`);
  // Another of its claims lies far away: the ground between the two is not looked at, nor that beyond 1 km (0.009 of a degree of latitude).
  await claim('S9', 1, B, holder);
  await db.query(`UPDATE claims.claim SET geom = ${square(-116.95, 39.15, 0.002)} WHERE serial_number = 'S9'`);
  await syncClaimOwners(db);
  // Three closed claims: on open ground, on ground left beside claims, on military land.
  for (const s of ['G1', 'G2', 'G3']) await closedClaim(s, 1, C, 0);
  await db.query(`UPDATE claims.closed_claim k SET geom = v.g FROM (VALUES ('G1', ${square(-116.98, 40.01, 0.01)}), ('G2', ${square(-116.96, 40.05, 0.01)}), ('G3', ${square(-116.92, 40.08, 0.01)})) AS v (id, g) WHERE k.serial_number = v.id`);
  await db.query(`INSERT INTO land.surface (agency_code, land_class, geom) VALUES ('DOD', 'excluded', ${square(-116.93, 40.07, 0.03)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('N1', '${C}', 'NV', '1', ${square(-116.98, 40.01, 0.01)}), ('N2', '${C}', 'NV', '2', ${square(-116.96, 40.05, 0.01)}), ('N3', '${C}', 'NV', '3', ${square(-116.97, 39.6, 0.01)})`);
  await db.query(`INSERT INTO app.section_open (section_id, part, state, acres, acres_nm, land_acres, geom) VALUES ('N1', 'free', 'NV', 230, 230, 230, ${square(-116.98, 40.01, 0.01)}),
    ('N2', 'partly', 'NV', 23, 23, 230, ${square(-116.96, 40.05, 0.01)}), ('N3', 'free', 'NV', 230, 230, 230, ${square(-116.97, 39.6, 0.01)})`);
  await db.query(`INSERT INTO app.section_target VALUES ('N1', 'free', '{"l_au": 1, "r_au": 25, "l_cu": 0, "r_cu": 25, "l_ag": 2, "r_ag": 19}'), ('N2', 'partly', '{"l_au": 2, "r_au": 25}'), ('N3', 'free', '{"l_au": 3, "r_au": 50, "l_ag": 3, "r_ag": 50}')`);
  await syncAlerts(db);

  const open = (await send('/api/alerts')).data;
  assert.equal(open.open, 2, 'the company, with its burst, and the closed claims');
  assert.deepEqual([open.matching, open.alerts.length], [2, 2]);
  assert.equal((await send('/api/alerts/count')).data.open, 2);
  const company = open.alerts.find((a) => a.kind === 'company_stakes');
  const closed = open.alerts.find((a) => a.kind === 'ground_open');
  assert.deepEqual([company.n, company.parts.map((p) => [p.kind, p.n, p.label, p.state])], [5, [['township_burst', 4, 'T29N R48E', 'NV']]]);
  assert.deepEqual(closed.parts, []);
  assert.deepEqual((await send('/api/alerts?kind=township_burst')).data.alerts.map((a) => a.id), [company.id], 'found under either kind');

  // Nothing is said of the ground before it is ranked.
  assert.deepEqual((await send('/api/alerts/ground?ids=' + company.id)).data, { ranked: false, possible: {}, ground: {} });
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('cell_targets', 'ok', now())");
  const { data } = await send('/api/alerts/ground?ids=' + company.id + ',' + closed.id);
  const [near, fell] = [data.ground[company.id], data.ground[closed.id]];
  assert.equal(near.sections, 1);
  assert.deepEqual(near.evidence.map((e) => [e.code, e.rank, e.partly, e.township]), [['au', 1, false, null]], 'samples that only support are not evidence, nor is ground far away or without room');
  assert.ok(Math.abs(near.at.lon + 116.985) < 0.006 && Math.abs(near.at.lat - 40.015) < 0.006, 'where most of the claims lie');
  assert.deepEqual([fell.open, fell.more, fell.claims.map((c) => [c.serial, Math.round(c.partly / c.acres * 10) / 10, c.free > 200, c.manager])],
    [2, 0, [['G1', 0, true, null], ['G2', 0.1, false, null], ['G3', 0, false, 'DOD']]]);
  assert.deepEqual(fell.evidence.map((e) => [e.code, e.rank, e.partly]), [['au', 2, true]]);
  // One that has an active claim on it again is left out.
  await db.query("UPDATE claims.closed_claim SET open_share = 1 WHERE serial_number = 'G1'");
  assert.deepEqual((await send('/api/alerts/ground?ids=' + closed.id)).data.ground[closed.id].claims.map((c) => c.serial), ['G2', 'G3']);
  for (const ids of ['', 'x', '1;2', Array.from({ length: 61 }, (_, i) => i + 1).join(',')]) assert.equal((await send('/api/alerts/ground?ids=' + ids)).status, 400);

  // Better ground beside the one claim far away is named by its township.
  await db.query(`UPDATE land.section SET plss_id = '${B}', geom = ${square(-116.95, 39.155, 0.01)} WHERE section_id = 'N3'`);
  await db.query(`UPDATE app.section_open SET geom = ${square(-116.95, 39.155, 0.01)} WHERE section_id = 'N3'`);
  const far = (await send('/api/alerts/ground?ids=' + company.id)).data.ground[company.id];
  assert.deepEqual([far.sections, far.evidence.map((e) => [e.code, e.rank, e.township])], [2, [['au', 3, 'T27N R48E'], ['ag', 3, 'T27N R48E']]]);

  // Dismissed and brought back together.
  assert.deepEqual((await send('/api/alerts/' + company.id + '/dismiss', { method: 'POST' })).data, { open: 1 });
  assert.equal((await rows("SELECT count(*)::int AS n FROM app.alert WHERE plss_id = $1 AND kind = 'township_burst' AND dismissed_at IS NOT NULL", [C]))[0].n, 1);
  assert.deepEqual((await send('/api/alerts/' + company.id + '/restore', { method: 'POST' })).data, { open: 2 });
  assert.deepEqual((await send('/api/alerts/dismiss', { method: 'POST', body: { ids: [company.id] } })).data, { dismissed: 1, open: 1 });
  assert.deepEqual((await send('/api/alerts/' + company.id + '/restore', { method: 'POST' })).data, { open: 2 });
  // Later claims of the same days change nothing of what an alert was about; nor does a company that is gone.
  await claim('S5', 1, C, holder);
  await claim('S6', 1, C, lone);
  // A burst of a name linked to the company afterwards is no part of its alert: the company's alert was never about it.
  const D = 'NV210300N0480E0';
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('${D}', 'NV', '30N 48E', ${square(-117, 40.1, 0.1)})`);
  const other = (await db.query("INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked) VALUES ('OTHER', 'OTHER', 'other', false) RETURNING id")).rows[0].id;
  for (const s of ['O1', 'O2', 'O3', 'O4']) await claim('D' + s, 1, D, other, { heldFor: 200 });
  await syncClaimOwners(db);
  await syncAlerts(db);
  await db.query("UPDATE claims.claimant SET company_id = $1, company_basis = 'owner' WHERE id = $2", [solo, other]);
  await claim('S7', 1, B, holder);
  await syncClaimOwners(db);
  await syncAlerts(db);
  const told = async () => (await send('/api/alerts')).data.alerts.map((a) => [a.kind, a.n, a.parts.map((p) => p.n)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : b[1] - a[1]));
  const want = [['company_stakes', 5, [4]], ['company_stakes', 1, []], ['company_stakes', 1, []], ['ground_open', 3, []], ['township_burst', 4, []]];
  assert.deepEqual(await told(), want);
  await db.query('UPDATE claims.claimant SET company_id = NULL, company_basis = NULL WHERE company_id = $1', [solo]);
  await db.query('DELETE FROM claims.company WHERE id = $1', [solo]);
  assert.deepEqual(await told(), want);
  assert.equal((await send('/api/alerts/ground?ids=' + company.id)).data.ground[company.id].sections, 2);
});
