// The server and what the Data health page is told, against a scratch database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { readHealth, schedule } = require('../src/health');
const { createSyncProcess } = require('../src/sync-process');
const { startWhenDue } = require('../src/weekly-start');
const { STEPS, stepsToRun } = require('../src/sync/steps');
// Whether this PC has a token for the daily prices must not decide a test.
STEPS['market-prices'].ready = () => true;
const { LOCK_KEY } = require('../src/sync/run');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let server;
let base;
const sync = { running: false, lastError: null, lastErrorAt: null, started: 0, start(steps) { this.started += 1; this.steps = steps; this.running = true; return true; } };

test.before(async () => {
  scratch = await createScratchDatabase('app');
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});

test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  if (pool) await pool.end();
  await scratch.drop();
});

test.beforeEach(async () => {
  await pool.query('TRUNCATE claims.claim, claims.claim_placement, meta.sync_run, land.state CASCADE');
  Object.assign(sync, { running: false, lastError: null, started: 0 });
});

const addRun = (source, status, startedAgo, over = {}) => pool.query(
  `INSERT INTO meta.sync_run (source_code, status, started_at, finished_at, rows_read, message)
   VALUES ($1, $2, now() - $3::interval, CASE WHEN $2 <> 'running' THEN now() - $3::interval END, $4, $5)`,
  [source, status, startedAgo, over.rows ?? 5, over.message ?? null]
);
// Marks every sync except `names` as done a moment ago.
const finishOthers = async (...names) => {
  for (const [name, step] of Object.entries(STEPS)) if (!names.includes(name)) await addRun(step.source, 'ok', '1 minute');
};
const find = (health, code) => health.sources.find((s) => s.code === code);

test('an empty database reports nothing loaded and everything due', async () => {
  const health = await readHealth(pool);
  const claims = find(health, 'blm_claims_open');
  assert.deepEqual([claims.built, claims.latest, claims.lastGood, claims.isDue], [true, null, null, true]);
  assert.equal(find(health, 'usfs_ownership'), undefined);
  assert.equal(find(health, 'usgs_mrds').built, true);
  assert.ok((await schedule(pool)).every((s) => s.isDue));
});

test('claims are placed on the grid after everything they are placed from', async () => {
  const order = await stepsToRun(pool);
  const at = order.indexOf('claims-on-grid');
  for (const input of ['grid', 'claims', 'names-nv', 'inferred-owners']) assert.ok(order.indexOf(input) < at && order.includes(input), input);
  // Closed claims are measured against the open claims and the grid.
  assert.ok(['claims', 'grid'].every((input) => order.indexOf(input) < order.indexOf('closed-claims')));
});

test('inferred owners run after the claims and every listing', async () => {
  const order = await stepsToRun(pool);
  const at = order.indexOf('inferred-owners');
  const inputs = order.filter((name) => name === 'claims' || name.startsWith('names-'));
  assert.equal(inputs.length, 11);
  assert.ok(inputs.every((name) => order.indexOf(name) < at));
});

test('weekly sources fall due after 7 days, state boundaries never do', async () => {
  await addRun('blm_states', 'ok', '400 days');
  await addRun('blm_claims_open', 'warning', '6 days 23 hours');
  await finishOthers('states', 'claims');
  const due = async (now) => (await schedule(pool, now)).filter((s) => s.isDue).map((s) => s.name);
  assert.deepEqual(await due(), []);
  // The claims are due, and with them what is worked out from them.
  assert.deepEqual(await due(new Date(Date.now() + 2 * 60 * 60 * 1000)), ['claims', 'inferred-owners', 'claim-owners', 'claims-on-grid', 'closed-claims', 'availability', 'cell-minerals', 'prospectivity', 'candidates', 'alerts']);
});

test('a derived step is due whenever a step it is worked out from is due', async () => {
  for (const source of Object.values(STEPS).map((step) => step.source)) await addRun(source, 'ok', '8 days');
  // The owners were worked out again an hour ago, after a company was edited.
  await addRun('claim_owners', 'ok', '1 hour');
  await addRun('claims_on_grid', 'ok', '1 hour');
  const due = (await schedule(pool)).filter((s) => s.isDue).map((s) => s.name);
  assert.ok(due.includes('claim-owners') && due.includes('claims-on-grid') && due.includes('inferred-owners'));
  assert.ok(due.indexOf('inferred-owners') < due.indexOf('claim-owners'));
  // Nothing they are worked out from is due: neither are they.
  for (const source of Object.values(STEPS).map((step) => step.source)) await addRun(source, 'ok', '2 hours');
  assert.deepEqual((await schedule(pool)).filter((s) => s.isDue), []);
  // Mineral records loaded again since: only what rests on them is due, though they never are.
  await addRun('usgs_mrds', 'ok', '30 minutes');
  assert.deepEqual((await schedule(pool)).filter((s) => s.isDue).map((s) => s.name), ['prospectivity']);
});

test('a failed attempt does not hide the data in use or reset the schedule', async () => {
  await addRun('blm_claims_open', 'ok', '8 days', { rows: 100 });
  await addRun('blm_claims_open', 'failed', '1 hour', { rows: 3, message: 'stopped: too few' });
  const claims = find(await readHealth(pool), 'blm_claims_open');
  assert.equal(claims.latest.status, 'failed');
  assert.equal(claims.lastGood.rows_read, 100);
  assert.equal(claims.isDue, true);
});

test('a run counts as running only while a sync holds the lock', async () => {
  await addRun('blm_claims_open', 'running', '1 minute');
  assert.equal(find(await readHealth(pool), 'blm_claims_open').latest.status, 'interrupted');
  assert.equal((await (await fetch(base + '/api/sync')).json()).running, false);

  const worker = await connect({ database: scratch.name });
  await worker.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  assert.equal(find(await readHealth(pool), 'blm_claims_open').latest.status, 'running');
  const state = await (await fetch(base + '/api/sync')).json();
  assert.equal(state.running, true);
  assert.equal(state.run.source_code, 'blm_claims_open');
  const refused = await fetch(base + '/api/sync', { method: 'POST', headers: { 'x-nvr-app': '1' } });
  assert.equal(refused.status, 409);
  assert.equal(sync.started, 0);
  await worker.end();
});

test('counts open claims by state, with and without a shape', async () => {
  await pool.query(`INSERT INTO land.state VALUES ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326))),
                                                  ('AK', 'Alaska', ST_Multi(ST_MakeEnvelope(-160, 60, -150, 65, 4326)))`);
  await pool.query(`INSERT INTO claims.claim (serial_number, disposition, is_open, geo_state, first_seen, last_seen, geom) VALUES
    ('A', 'Active', true, 'NV', now(), now(), ST_Multi(ST_MakeEnvelope(-117, 39, -116, 40, 4326))),
    ('B', 'Active', true, 'NV', now(), now(), NULL),
    ('C', 'Closed', false, 'NV', now(), now(), NULL),
    ('D', 'Active', true, 'AK', now(), now(), NULL),
    ('E', 'Active', true, NULL, now(), now(), NULL)`);
  const { states } = await readHealth(pool);
  assert.deepEqual(states[0], { code: 'NV', name: 'Nevada', covered: true, open: 2, no_shape: 1, placed: 0 });

  await pool.query(`INSERT INTO claims.claim_placement (serial_number, section_id, basis, reading, geom) VALUES
    ('B', 'S1', 'listed_section', 'as_written', ST_Multi(ST_MakeEnvelope(-117, 39, -116.99, 39.01, 4326))),
    ('B', 'S2', 'listed_section', 'as_written', ST_Multi(ST_MakeEnvelope(-117, 39, -116.99, 39.01, 4326)))`);
  assert.equal((await readHealth(pool)).states[0].placed, 1);
  assert.deepEqual(states.slice(1).map((s) => [s.name, s.covered]).sort(), [['Alaska', false], ['State unknown', false]]);
});

test('starts one sync at a time', async () => {
  const post = () => fetch(base + '/api/sync', { method: 'POST', headers: { 'x-nvr-app': '1' } });
  assert.equal((await post()).status, 202);
  assert.equal((await post()).status, 409);
  assert.equal(sync.started, 1);
});

test('other websites cannot start a sync or read the data', async () => {
  assert.equal((await fetch(base + '/api/sync', { method: 'POST' })).status, 403);
  assert.equal(sync.started, 0);
  const status = await new Promise((resolve, reject) => {
    http.get(base + '/api/health', { headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); })
      .on('error', reject);
  });
  assert.equal(status, 403);
});

test('serves the page, and says what to do when the database is down', async () => {
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Explorer<\/title>/);
  assert.match(await (await fetch(base + '/data-health.html')).text(), /<title>Data health<\/title>/);
  assert.equal((await fetch(base + '/api/nothing')).status, 404);

  const down = createPool({ port: 1 });
  const other = createApp({ db: down, sync }).listen(0, '127.0.0.1');
  await new Promise((resolve) => other.once('listening', resolve));
  const reply = await fetch('http://127.0.0.1:' + other.address().port + '/api/health');
  assert.equal(reply.status, 503);
  assert.match((await reply.json()).error, /npm run db:up/);
  other.closeAllConnections();
  other.close();
  await down.end();
});

test('the sync process reports failure and can be started again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-'));
  const script = path.join(dir, 'fake.js');
  const until = async (done) => { while (!done()) await new Promise((resolve) => setTimeout(resolve, 20)); };
  try {
    fs.writeFileSync(script, 'console.error("no database"); process.exit(1)');
    const runner = createSyncProcess({ script, log: () => {} });
    assert.equal(runner.start(), true);
    assert.equal(runner.start(), false);
    await until(() => !runner.running);
    assert.equal(runner.lastError, 'no database');
    assert.ok(runner.lastErrorAt instanceof Date);
    fs.writeFileSync(script, 'process.exit(2)'); // failures are in the sources' records
    assert.equal(runner.start(), true);
    await until(() => !runner.running);
    assert.equal(runner.lastError, null);
    fs.writeFileSync(script, '');
    assert.equal(runner.start(), true);
    await until(() => !runner.running);
    assert.equal(runner.lastError, null);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('an unrecorded failure is reported until a later sync reaches a source', async () => {
  const lastError = async () => (await (await fetch(base + '/api/sync')).json()).lastError;
  Object.assign(sync, { lastError: 'source down', lastErrorAt: new Date(Date.now() - 60 * 60 * 1000) });
  await addRun('blm_claims_open', 'ok', '2 hours');
  assert.equal(await lastError(), 'source down');
  await addRun('blm_wsa', 'failed', '1 minute');
  assert.equal(await lastError(), null);
});

test('state boundaries are loaded once, and again after a failed attempt', async () => {
  assert.deepEqual(await stepsToRun(pool), Object.keys(STEPS));
  await addRun('blm_states', 'ok', '3 days');
  await addRun('blm_plss', 'ok', '3 days');
  assert.deepEqual(await stepsToRun(pool), Object.keys(STEPS).filter((name) => !['states', 'grid'].includes(name)));
  await addRun('blm_states', 'failed', '1 day');
  assert.equal((await stepsToRun(pool)).includes('states'), true);
});

test('the weekly sync starts only when due and not beside another', async () => {
  const quiet = { db: pool, sync, log: () => {} };
  await addRun('blm_states', 'ok', '30 days');
  await addRun('blm_claims_open', 'ok', '1 day');
  await finishOthers('states', 'claims');
  assert.equal(await startWhenDue(quiet), false);
  await pool.query("UPDATE meta.sync_run SET finished_at = now() - interval '8 days'");
  const worker = await connect({ database: scratch.name });
  await worker.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  assert.equal(await startWhenDue(quiet), false);
  assert.equal(sync.started, 0);
  await worker.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  await worker.end();
  assert.equal(await startWhenDue(quiet), true);
  assert.equal(sync.started, 1);
  assert.equal(sync.steps.includes('claims'), true);
  assert.equal(sync.steps.includes('grid'), false); // loaded once, never overdue
});

test('the weekly sync waits for a database that is not up yet', async () => {
  let calls = 0;
  const late = {
    query: (...args) => {
      calls += 1;
      return calls <= 2 ? Promise.reject(Object.assign(new Error(''), { code: 'ECONNREFUSED' })) : pool.query(...args);
    },
  };
  const said = [];
  assert.equal(await startWhenDue({ db: late, sync, log: (line) => said.push(line), retryMs: 1 }), true);
  assert.match(said[0], /db:up/);
  assert.equal(said.length, 2); // told once, then "starting it"
});
