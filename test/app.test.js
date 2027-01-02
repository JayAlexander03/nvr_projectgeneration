// The server and what the Data health page is told, against a scratch database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { connect, createPool, explain } = require('../src/db');
const { createApp } = require('../src/app');
const { isMadeGood, isRoutine, readHealth, schedule } = require('../src/health');
const { createSyncProcess } = require('../src/sync-process');
const { createAppState } = require('../src/app-state');
const { pending, waiting } = require('../src/migrations');
const { startWhenDue, startDue, stepsDue, stillDue } = require('../src/weekly-start');
const { STEPS, stepsToRun } = require('../src/sync/steps');
// Whether this PC has a token for the daily prices must not decide a test.
STEPS['market-prices'].ready = () => true;
const { LOCK_KEY } = require('../src/sync/run');
const { acceptFewer, takenOverNote, shrunkIn, stopIfShrunk } = require('../src/sync/stage');
const { lastFailure } = require('../src/due-log');
const { createErrorLog } = require('../src/error-log');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let server;
let base;
const sync = { running: false, lastError: null, lastErrorAt: null, started: 0, start(steps, how) { this.started += 1; this.steps = steps; this.how = how; this.running = true; return true; } };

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

test('only notes known as routine are set apart from what needs attention', async () => {
  for (const text of [
    '34,966 townships and 1,171,897 sections. 1 records had no shape and were skipped.',
    '104 cases that close land, or may close it, have no shape and cannot be mapped.',
    '6,705 records kept, of 56 minerals; 590 are placers. 98 are shown but not counted for one mineral or more. 1 record of them has no usable position and cannot be mapped.',
    '2,939 analyses in or near the covered states. 278 are among the USGS samples too. 410 have no usable place and were left out. The gold of 462 samples was left out: its unit is not certain.',
    '861 reports of mining projects. Commodities the app does not know were left out: Pozzolan, Aggregate.',
    'The last sync of Wyoming mines and prospects failed; this uses the copy before it.',
    'Open ground with evidence, in sections: gold 120,760, silver 116,963, copper 157,319, rare earth elements 102,628, fluorite 27,727, tungsten 82,118. The last sync of Wyoming mines and prospects failed; this uses the copy before it.',
  ]) assert.equal(isRoutine(text), true, text);
  for (const text of [
    null, '', 'Something new.',
    'Open ground with evidence, in sections: gold 120,760. Something new.',
    'Kind not recognised, still closed: Black Mountain Pistones.',
    'New, and open until its law is read: Some Area.',
    'Smaller than in the last sync, so some ground opened: Some Area.',
    '3 areas had no shape and were skipped.', // closed land that is missing
    '34,966 townships and 1,171,897 sections. 5,000 records had no shape and were skipped.',
    '104 cases that close land, or may close it, have no shape and cannot be mapped. 2 cases have no rule yet, so it is not decided whether they close land.',
  ]) assert.equal(isRoutine(text), false, String(text));

  await addRun('blm_plss', 'warning', '1 minute', { message: '34,966 townships and 1,171,897 sections. 1 records had no shape and were skipped.' });
  await addRun('blm_monuments_nca', 'warning', '1 minute', { message: 'Kind not recognised, still closed: Black Mountain Pistones.' });
  await addRun('blm_withdrawals', 'ok', '1 minute');
  const health = await readHealth(pool);
  assert.deepEqual(['blm_plss', 'blm_monuments_nca', 'blm_withdrawals', 'blm_claims_open'].map((code) => find(health, code).isRoutine), [true, false, false, false]);
  assert.deepEqual(['blm_plss', 'blm_monuments_nca', 'usgs_mrds'].map((code) => [find(health, code).news, find(health, code).isLand]), [[[], true], [['Kind not recognised, still closed: Black Mountain Pistones.'], true], [[], false]]);
  assert.equal(health.hasDraft, false);
  // Only what is known to leave the ground closed asks nothing of the owner.
  const opens = async (code, message) => { await addRun(code, 'warning', '30 seconds', { message }); return find(await readHealth(pool), code).opens; };
  assert.equal(find(health, 'blm_monuments_nca').opens, false);
  for (const [code, message, want] of [
    ['usfs_designated', 'New, and open until its law is read: Some Area.', true], ['usfs_designated', 'Smaller than in the last sync, so some ground opened: Some Area.', true],
    ['usfs_withdrawals', 'This is an older copy, of 2026-10-01: a fresh one could not be had (timeout).', true], ['blm_withdrawals', '12 cases have no rule yet, so it is not decided whether they close land.', false],
    ['blm_withdrawals', '12 cases have no rule yet, so it is not decided whether they close land. Something new.', true], ['usgs_mrds', 'Something new.', false],
  ]) assert.equal(await opens(code, message), want, message);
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
  const inputs = order.filter((name) => name === 'claims' || /^(blm-)?names-/.test(name));
  assert.equal(inputs.length, 13);
  assert.ok(inputs.every((name) => order.indexOf(name) < at));
});

test('weekly sources fall due after 7 days, state boundaries never do', async () => {
  await addRun('blm_states', 'ok', '400 days');
  await addRun('blm_claims_open', 'warning', '6 days 23 hours');
  await finishOthers('states', 'claims');
  const due = async (now) => (await schedule(pool, now)).filter((s) => s.isDue).map((s) => s.name);
  assert.deepEqual(await due(), []);
  // The claims are due, and with them what is worked out from them.
  assert.deepEqual(await due(new Date(Date.now() + 2 * 60 * 60 * 1000)), ['claims', 'blm-names-ak', 'blm-names-nm', 'inferred-owners', 'claim-owners', 'claims-on-grid', 'closed-claims', 'past-ground', 'cell-minerals', 'staking', 'targets', 'candidates', 'alerts', 'checks']);
});

test('a derived step is due whenever a step it is worked out from is due', async () => {
  for (const source of Object.values(STEPS).map((step) => step.source)) await addRun(source, 'ok', '8 days');
  // The owners were worked out again an hour ago, after a company was edited.
  await addRun('claim_owners', 'ok', '1 hour');
  await addRun('claims_on_grid', 'ok', '1 hour');
  const due = (await schedule(pool)).filter((s) => s.isDue).map((s) => s.name);
  assert.ok(due.includes('claim-owners') && due.includes('claims-on-grid') && due.includes('inferred-owners'));
  assert.ok(due.indexOf('inferred-owners') < due.indexOf('claim-owners'));
  // Nothing they are worked out from is due or was read since: neither are they.
  await pool.query('DELETE FROM meta.sync_run');
  for (const source of Object.values(STEPS).map((step) => step.source)) await addRun(source, 'ok', '2 hours');
  assert.deepEqual((await schedule(pool)).filter((s) => s.isDue), []);
  // Mineral records loaded again since: only what rests on them is due, though they never are.
  await addRun('usgs_mrds', 'ok', '30 minutes');
  assert.deepEqual((await schedule(pool)).filter((s) => s.isDue).map((s) => s.name), ['mine-repeats', 'waste-records', 'targets', 'alerts']);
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
  assert.deepEqual(sync.steps, await stepsDue(pool, { asked: true }));
});

test('the button reads what is due or failed, and everything only when told to', async () => {
  const post = (body) => fetch(base + '/api/sync', { method: 'POST', headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await finishOthers();
  const reply = await post({});
  assert.deepEqual([reply.status, await reply.json(), sync.started], [200, { running: false, nothing: true }, 0]);
  await addRun('mines_wy', 'failed', '1 second', { message: 'ECONNRESET' }); // just tried: by itself the app would wait
  assert.deepEqual(await stepsDue(pool), []);
  assert.equal((await post({})).status, 202);
  assert.ok(sync.steps.includes('mines-wy') && sync.steps.includes('targets') && !sync.steps.includes('claims'), sync.steps.join());
  sync.running = false;
  assert.equal((await post({ all: true })).status, 202);
  assert.equal(sync.steps, undefined); // every step
});

test('what rests on a source that failed is not worked out again, and a source that is down pulls nothing forward', async () => {
  await finishOthers('mines-wy', 'claims');
  await addRun('mines_wy', 'ok', '9 days');
  await addRun('mines_wy', 'failed', '2 days');
  await addRun('blm_claims_open', 'ok', '6 days');
  const steps = await stepsDue(pool);
  assert.ok(steps.includes('mines-wy') && steps.includes('targets') && !steps.includes('claims'), steps.join());
  await addRun('mines_wy', 'failed', '1 second');
  assert.equal(await stillDue(pool, 'targets'), false);
  await addRun('mines_wy', 'ok', '0 seconds');
  assert.equal(await stillDue(pool, 'targets'), true);
  assert.equal(await stillDue(pool, 'claims'), true); // rests on nothing
  // A step that failed itself is taken up, and so is one that falls due soon and was read along.
  await pool.query('DELETE FROM meta.sync_run');
  await finishOthers('notices', 'plans', 'grid');
  await addRun('blm_plss', 'ok', '300 days');
  await addRun(STEPS.notices.source, 'ok', '3 days');
  assert.equal(await stillDue(pool, 'notices'), false);
  await addRun(STEPS.notices.source, 'failed', '1 hour');
  assert.equal(await stillDue(pool, 'notices'), true);
  await addRun(STEPS.plans.source, 'ok', '5 days 2 hours');
  assert.equal(await stillDue(pool, 'plans'), true);
});

test('a candidate can be saved while a sync runs', async () => {
  const { PROCESS_KEY } = require('../src/sync/run');
  const { EDIT_LOCK } = require('../src/candidates');
  assert.equal(new Set([PROCESS_KEY, LOCK_KEY, EDIT_LOCK]).size, 3);
  const [syncing, editing] = [await connect({ database: scratch.name }), await connect({ database: scratch.name })];
  try {
    for (const key of [PROCESS_KEY, LOCK_KEY]) await syncing.query('SELECT pg_advisory_lock($1)', [key]);
    assert.equal((await editing.query('SELECT pg_try_advisory_xact_lock_shared($1) AS ok', [EDIT_LOCK])).rows[0].ok, true);
  } finally {
    await syncing.end();
    await editing.end();
  }
});

test('the bar of every page warns of old code and of trouble that needs the owner, and of nothing else', async () => {
  const recent = { backup: () => ({ at: new Date() }), failure: () => null, startedAt: 1000 };
  const read = (over) => createAppState(pool, { ...recent, changedAt: () => 500, ...over })();
  assert.deepEqual(await read({ backup: () => ({ at: null }) }), { app: 'nvr', updated: false, troubles: [] }); // nothing loaded yet
  await addRun('blm_claims_open', 'ok', '2 days');
  await addRun('mines_wy', 'failed', '1 day');
  assert.deepEqual((await read()).troubles, []);
  assert.equal((await read({ changedAt: () => 2000 })).updated, true);
  assert.match((await read({ backup: () => ({ at: new Date(Date.now() - 4 * 86400000) }) })).troubles.join(), /backup is 4 days old/);
  const failedAt = (hours) => ({ failure: () => ({ at: new Date(Date.now() - hours * 3600000).toISOString(), message: 'x' }) });
  assert.match((await read(failedAt(1))).troubles.join(), /sync stopped/);
  assert.deepEqual((await read(failedAt(72))).troubles, []); // a later sync went well
  await pool.query("UPDATE meta.sync_run SET finished_at = now() - interval '10 days' WHERE source_code = 'blm_claims_open'");
  assert.match((await read()).troubles.join(), /claims are 10 days old/);
  // Closed land goes by the oldest source that is read every week, and by the last time it was read well.
  const addOld = (source, days, status = 'ok') => pool.query("INSERT INTO meta.sync_run (source_code, started_at, finished_at, status) VALUES ($1, now() - $2::interval, now() - $2::interval, $3)", [source, days + ' days', status]);
  await addOld('blm_claims_open', 1);
  await addOld('blm_withdrawals', 2);
  await addOld('sattitla', 300); // read once
  await addOld('blm_plss', 300);
  assert.deepEqual((await read()).troubles, []);
  await addOld('blm_acec', 12);
  await addOld('blm_acec', 1, 'failed');
  assert.match((await read()).troubles.join(), /^the closed land is 12 days old \(.+\)$/);
  const { landAge } = require('../src/land-age');
  const age = await landAge(pool);
  assert.deepEqual([age.claims.isLate, age.closures.days, age.closures.isLate, age.ground], [false, 12, true, null]);
  await addOld('blm_acec', 1);
  await addOld('cell_targets', 11);
  assert.deepEqual((await read()).troubles, ['the likely open ground was last worked out 11 days ago']);
  await addOld('cell_targets', 0);
  const gone = (await pool.query("DELETE FROM meta.migration WHERE name = '074_claim_namings.sql' RETURNING name")).rows[0].name;
  try {
    assert.equal((await read()).updated, true); // the database lacks an update
    assert.deepEqual(await pending(pool), [gone]);
    assert.deepEqual(await waiting(pool, { isDraft: () => [] }), { ready: [gone], drafts: [] });
    assert.deepEqual(await waiting(pool, { isDraft: (names) => names }), { ready: [], drafts: [gone] });
  } finally {
    await pool.query('INSERT INTO meta.migration (name) VALUES ($1)', [gone]);
  }
  assert.equal((await (await fetch(base + '/api/state')).json()).app, 'nvr');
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
  assert.match((await reply.json()).error, /start it again: that starts Docker/);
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
    fs.writeFileSync(script, 'console.log("sync claims (3 of 74)"); setTimeout(() => {}, 300)');
    runner.start();
    await until(() => runner.place);
    assert.deepEqual(runner.place, { step: 3, steps: 74 });
    await until(() => !runner.running);
    assert.equal(runner.place, null);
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

test('an unrecorded failure is reported until a later sync has made it good', async () => {
  const lastError = async () => (await (await fetch(base + '/api/sync')).json()).lastError;
  Object.assign(sync, { lastError: 'source down', lastErrorAt: new Date(Date.now() - 60 * 60 * 1000) });
  await addRun('blm_claims_open', 'ok', '2 hours');
  assert.equal(await lastError(), 'source down');
  await addRun('blm_wsa', 'failed', '1 minute');
  assert.equal(await lastError(), 'source down', 'a failed run makes nothing good');
  await addRun('blm_claims_open', 'ok', '1 minute');
  assert.equal(await lastError(), null, 'a source that is down does not hold it');
});

test('a stopped sync is made good by a later run, with nothing cut off and nothing late', async () => {
  const since = new Date(Date.now() - 3600000);
  const good = () => isMadeGood(pool, since);
  assert.equal(await good(), false);
  await addRun('blm_claims_open', 'ok', '2 days');
  await addRun('blm_wsa', 'ok', '9 days');
  assert.equal(await good(), false, 'nothing ran since');
  await addRun('blm_claims_open', 'ok', '5 minutes');
  assert.equal(await good(), false, 'a source is late');
  await addRun('blm_wsa', 'ok', '4 minutes');
  assert.equal(await good(), true);
  await addRun('blm_acec', 'failed', '3 minutes', { message: 'interrupted' });
  assert.equal(await good(), false, 'a run was cut off');
  await addRun('blm_acec', 'failed', '2 minutes', { message: 'ECONNRESET' });
  assert.equal(await good(), true, 'that server is down');
  // Stopped between the claims and what is worked out from them: a read of prices later does not make that good.
  await addRun('staking_groups', 'ok', '10 minutes');
  await addRun('wb_prices', 'ok', '1 minute');
  assert.equal(await good(), false, 'the groups rest on older claims');
  await addRun('staking_groups', 'ok', '1 minute');
  assert.equal(await good(), true);
});

test('a source with far fewer records is taken over once, when the owner says so', async () => {
  await addRun('blm_acec', 'ok', '8 days', { rows: 1080 });
  await assert.rejects(stopIfShrunk(pool, 'blm_acec', 960), (err) => {
    assert.deepEqual(shrunkIn(err.message), { now: 960, before: 1080 });
    return true;
  });
  const post = (body) => fetch(base + '/api/sync/accept', { method: 'POST', headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ source: 'blm_acec', now: 960 })).status, 409, 'it did not stop');
  await addRun('blm_acec', 'failed', '1 minute', { message: 'stopped: the source has 960 records, more than 10% fewer than the 1080 of the last sync. Nothing was changed.' });
  const shown = find(await readHealth(pool), 'blm_acec');
  assert.deepEqual([shown.shrunk, shown.lostShapes], [{ now: 960, before: 1080 }, false]);
  for (const body of [{ source: 'blm_acec', now: 950 }, { source: 'blm_acec', now: '960' }, { source: 'nothing', now: 960 }, {}]) assert.equal((await post(body)).status, 409);
  assert.equal(sync.started, 0);
  assert.equal((await post({ source: 'blm_acec', now: 960 })).status, 202);
  assert.deepEqual(sync.how, { byItself: true, accept: { source: 'blm_acec', now: 960 } });
  assert.equal(sync.steps[0], 'acec');
  for (const name of ['rules', 'cell-minerals', 'targets', 'candidates']) assert.ok(sync.steps.includes(name), name);
  assert.ok(!sync.steps.includes('claims'));
  acceptFewer('blm_acec', 960);
  await assert.rejects(stopIfShrunk(pool, 'blm_acec', 959), /^Error: stopped/); // fewer still than what was looked up
  await assert.rejects(stopIfShrunk(pool, 'blm_acec', 0), /no records/);
  await stopIfShrunk(pool, 'blm_acec', 960);
  assert.equal(takenOverNote('blm_acec'), 'You took over 960 records in place of 1,080.');
  assert.ok(isRoutine(takenOverNote('blm_acec')));
  assert.equal(takenOverNote('blm_wsa'), null);
});

test('every step follows all it is worked out from', () => {
  const names = Object.keys(STEPS);
  for (const [i, name] of names.entries()) {
    for (const input of STEPS[name].after ?? []) assert.ok(names.indexOf(input) >= 0 && names.indexOf(input) < i, name + ' comes after ' + input);
  }
  assert.equal(new Set(Object.values(STEPS).map((s) => s.source)).size, names.length, 'one source, one step');
});

test('the sync Windows starts says what stopped it, and the bar of every page shows it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-due-'));
  const log = path.join(dir, 'due.log');
  const before = process.env.NVR_DUE_LOG;
  process.env.NVR_DUE_LOG = log;
  const run = () => new Promise((resolve) => execFile(process.execPath, ['scripts/sync.js', '--due'],
    { env: { ...process.env, PGDATABASE: scratch.name, NVR_AUTO_SYNC: '', NVR_DUE_LOG: log, APP_PORT: new URL(base).port } }, (err, out, said) => resolve({ code: err ? err.code : 0, text: out + said })));
  try {
    await finishOthers(); // nothing is due, so neither run asks a server
    const quiet = await run();
    assert.equal(quiet.code, 0, quiet.text);
    assert.equal(lastFailure(), null);
    const gone = (await pool.query("DELETE FROM meta.migration WHERE name = '074_claim_namings.sql' RETURNING name")).rows[0].name;
    try {
      assert.equal((await run()).code, 1); // the app is open, so it is not applied
    } finally {
      await pool.query('INSERT INTO meta.migration (name) VALUES ($1)', [gone]);
    }
    assert.match(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1), /^\S+ {2}FAILED: .*update/i);
    const failed = lastFailure();
    assert.ok(Math.abs(Date.now() - Date.parse(failed.at)) < 60000);
    assert.match(failed.message, /update/);
    const state = await createAppState(pool, { changedAt: () => 0, backup: () => ({ at: new Date() }) })();
    assert.deepEqual(state.troubles, ['the last sync stopped']);
  } finally {
    if (before === undefined) delete process.env.NVR_DUE_LOG; else process.env.NVR_DUE_LOG = before;
    fs.rmSync(dir, { recursive: true });
  }
});

test('an error nobody expected is told as such and written down, without what was sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-log-'));
  const file = path.join(dir, 'app.log');
  const broken = { query: () => Promise.reject(Object.assign(new Error('boom'), { code: 'XX000' })) };
  const away = { query: () => Promise.reject(Object.assign(new Error('no'), { code: 'ECONNREFUSED' })) };
  const ask = async (readDb) => {
    const other = createApp({ db: pool, sync, readDb, onError: createErrorLog(file) }).listen(0, '127.0.0.1');
    await new Promise((resolve) => other.once('listening', resolve));
    const reply = await fetch('http://127.0.0.1:' + other.address().port + '/api/health?secret=1');
    other.closeAllConnections(); other.close();
    return reply;
  };
  try {
    assert.equal((await ask(away)).status, 503);
    assert.equal(fs.existsSync(file), false, 'a database that is away is explained, not written');
    const reply = await ask(broken);
    assert.equal(reply.status, 500);
    assert.deepEqual([reply.headers.get('content-security-policy'), reply.headers.get('x-content-type-options')], ["frame-ancestors 'none'", 'nosniff']);
    const written = fs.readFileSync(file, 'utf8');
    assert.match(written, /GET \/api\/health {2}XX000 {2}boom/);
    assert.doesNotMatch(written, /secret/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
  assert.equal((await fetch(base + '/api/companies?x=%00')).status, 400);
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

test('what falls due within two days is read along, with everything worked out from it', async () => {
  const early = ['surface', 'states', 'claims', 'names-nv'];
  await finishOthers(...early);
  await addRun('blm_states', 'ok', '30 days');
  await addRun('blm_claims_open', 'ok', '7 days 1 hour');
  await addRun('claims_nv', 'ok', '5 days 2 hours');
  await addRun('blm_sma', 'ok', '4 days');
  const steps = await stepsDue(pool);
  assert.ok(['claims', 'names-nv', 'claim-owners', 'targets', 'alerts', 'checks'].every((s) => steps.includes(s)), steps.join());
  assert.ok(!['surface', 'states', 'grid', 'geochem', 'market-prices'].some((s) => steps.includes(s)), steps.join());
  assert.deepEqual(steps, Object.keys(STEPS).filter((s) => steps.includes(s))); // in run order
  // Nothing is due yet: nothing is read ahead of its time.
  await pool.query("UPDATE meta.sync_run SET started_at = started_at + interval '6 hours', finished_at = finished_at + interval '6 hours' WHERE source_code = 'blm_claims_open'");
  assert.deepEqual(await stepsDue(pool), []);
});

test('a source that is down is tried once a day, and a sync cut off is taken up within hours', async () => {
  await finishOthers('claims');
  await addRun('blm_claims_open', 'ok', '9 days');
  await addRun('blm_claims_open', 'failed', '3 hours', { message: 'HTTP 503' });
  assert.deepEqual(await stepsDue(pool), []);
  assert.equal(await startDue({ db: pool, sync, log: () => {} }), false);
  assert.ok((await stepsDue(pool, { now: new Date(Date.now() + 22 * 3600000) })).includes('alerts')); // worked out again, though tried a day ago
  await addRun('blm_claims_open', 'running', '2 hours'); // the PC went off
  assert.ok((await stepsDue(pool)).includes('claims'));
  // The claims were read again, then the PC went off: what rests on them is still to be done.
  await addRun('blm_claims_open', 'ok', '1 second');
  const steps = await stepsDue(pool);
  assert.ok(steps.includes('claim-owners') && !steps.includes('claims'), steps.join());
  assert.equal(await startDue({ db: pool, sync: { ...sync, running: true }, log: () => {} }), false);
});

test('a sync holds its turn between two steps, and gives up on a database that never answers', async () => {
  const { PROCESS_KEY } = require('../src/sync/run');
  await finishOthers('claims');
  await addRun('blm_claims_open', 'ok', '9 days');
  const other = await connect({ database: scratch.name });
  await other.query('SELECT pg_advisory_lock($1)', [PROCESS_KEY]);
  assert.equal(await startDue({ db: pool, sync, log: () => {} }), false);
  await other.end();
  const silent = require('node:net').createServer(() => {}).listen(0, '127.0.0.1');
  await new Promise((resolve) => silent.once('listening', resolve));
  await assert.rejects(connect({ host: '127.0.0.1', port: silent.address().port, connectionTimeoutMillis: 200 }), (err) => /starts Docker/.test(explain(err)));
  silent.close();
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
  assert.match(said[0], /starts Docker/);
  assert.equal(said.length, 2); // told once, then "starting it"
});
