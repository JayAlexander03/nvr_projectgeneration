// The Activity page's counts per township, through the server, against a
// scratch database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncClaimOwners } = require('../src/sync/claim-owners');
const { readFilters } = require('../src/activity');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;
let thisYear;

const A = 'NV210260N0480E0';
const B = 'NV210270N0480E0';

async function send(path) {
  const reply = await fetch(base + path);
  return { status: reply.status, data: await reply.json() };
}

// A claim BLM entered `daysAgo` days ago (at `hour` UTC), in township `plss` (or none).
async function claim(serial, daysAgo, plss, { open = true, type = 'lode', hour = 0, placed = false } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen)
     VALUES ($1, $1 || ' claim', $2, 'Active', $3, 'NV',
             date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - $4 * interval '1 day' + $5 * interval '1 hour', '2026-12-25', '2026-12-25')`,
    [serial, type, open, daysAgo, hour]
  );
  if (plss) await db.query('INSERT INTO claims.claim_township (serial_number, plss_id, is_placed) VALUES ($1, $2, $3)', [serial, plss, placed]);
}
async function claimant(name, { masked = false, company = null } = {}) {
  return (
    await db.query(
      `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked, company_id, company_basis)
       VALUES ($1, $1, CASE WHEN $2 THEN NULL ELSE md5($1) END, $2, $3::int, CASE WHEN $3::int IS NOT NULL THEN 'owner' END) RETURNING id`,
      [name, masked, company]
    )
  ).rows[0].id;
}
async function holds(serial, claimantId, { basis = 'source', located = null } = {}) {
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, location_date, first_seen, last_seen, inferred_method)
     VALUES ($1, $2, $3, $4, $5, '2026-12-25', '2026-12-25', $6)`,
    [serial, claimantId, basis, basis === 'source' ? 'claims_nv' : 'claims_inferred', located, basis === 'inferred' ? 'name_stem' : null]
  );
}

test.before(async () => {
  scratch = await createScratchDatabase('activity');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  thisYear = new Date().getUTCFullYear();

  for (const [id, x] of [[A, -117], [B, -116.9]]) {
    await db.query(
      `INSERT INTO land.township (plss_id, state, label, geom)
       VALUES ($1, 'NV', $2, ST_Multi(ST_MakeEnvelope($3::float8, 39, $3::float8 + 0.1, 39.1, 4326)))`,
      [id, id === A ? '26N 48E' : '27N 48E', x]
    );
  }
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326)))`);
  await db.query('INSERT INTO claims.township_claims (plss_id, open_claims) VALUES ($1, 40)', [A]);
  const big = (await db.query("INSERT INTO claims.company (name, is_large) VALUES ('Big Gold', true) RETURNING id")).rows[0].id;
  const sub = await claimant('BIG SUB', { company: big });
  const lone = await claimant('LONE STAKER');
  const masked = await claimant('XXXXXXXXXX', { masked: true });
  // Township A: a1 (day 5, Big), a2 (day 90, Big and Lone), a3 (day 91, Lone), a4 placer (day 5, masked), a5 closed.
  await claim('a1', 5, A, { hour: 13 });
  await claim('a2', 90, A);
  await claim('a3', 91, A, { hour: 23 });
  await claim('a4', 5, A, { type: 'placer', placed: true });
  await claim('a5', 5, A, { open: false });
  // Township B: b1 (day 364, nobody yet), b2 (day 366, Lone, inferred). No township: n1 (day 1, Lone).
  await claim('b1', 364, B);
  await claim('b2', 366, B);
  await claim('n1', 1, null);
  await holds('a1', sub, { located: (thisYear - 1) + '-11-20' });
  await holds('a2', sub, { located: (thisYear - 1) + '-03-01' });
  await holds('a2', lone, { located: (thisYear - 2) + '-12-31' });
  await holds('a3', lone, { located: (thisYear - 1) + '-01-01' });
  await holds('a4', masked, { located: (thisYear - 1) + '-12-31' });
  await holds('a5', sub, { located: (thisYear - 1) + '-06-01' });
  await holds('b2', lone, { basis: 'inferred' });
  await holds('n1', lone, { located: '1975-05-01' });
  // Not holders now: one a listing dropped, one from an old record. And a second claimant of Big Gold on a1.
  await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen, is_current) VALUES ('b1', $1, 'source', 'claims_nv', '2026-01-01', '2026-01-01', false)", [sub]);
  await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, first_seen, last_seen) VALUES ('b1', $1, 'historic', '2020-01-01', '2020-01-01')", [lone]);
  await holds('a1', await claimant('BIG SUB TWO', { company: big }));
  await syncClaimOwners(db);
  // A claim that arrived after the owners were worked out: counted, with no holder known.
  await claim('a6', 2, A);
});
test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});

const byId = (townships) => Object.fromEntries(townships);

test('tells the page its windows, years and types', async () => {
  const { data } = await send('/api/activity/setup');
  assert.deepEqual(data, { days: 90, altDays: 365, firstYear: 1980, thisYear, types: ['lode', 'placer', 'mill site', 'tunnel site'], townshipsReady: true, extent: [-120, 35, -114, 42] });
});

test('counts claims per township by the day BLM entered them', async () => {
  const { status, data } = await send('/api/activity');
  assert.equal(status, 200);
  // Day 90 is inside the window whatever the hour; day 91 is outside; a closed claim never counts.
  assert.deepEqual([data.when, data.days, data.total, data.unmapped, byId(data.townships)], ['recent', 90, 5, 1, { [A]: 4 }]);
  assert.deepEqual(data.top, [{ plss_id: A, n: 4, label: 'T26N R48E', state: 'NV', lon: -116.95, lat: 39.05 }]);
  assert.deepEqual(data.tiers, { large: 2, private: 1, untracked: 1, none: 1 });
  assert.deepEqual(data.types, { lode: 4, placer: 1 });
  assert.deepEqual(data.states, [{ state: 'NV', n: 5 }]);
  assert.equal(data.since, new Date(Date.parse(data.today) - 90 * 86400000).toISOString().slice(0, 10));
  assert.equal(data.years, undefined);

  const alt = (await send('/api/activity?when=alt')).data;
  assert.deepEqual([alt.when, alt.days, alt.total, byId(alt.townships)], ['alt', 365, 7, { [A]: 5, [B]: 1 }]);
  assert.deepEqual(alt.tiers, { large: 2, private: 1, untracked: 2, none: 2 });
  assert.deepEqual(alt.top.map((t) => [t.plss_id, t.n]), [[A, 5], [B, 1]]);

  // The window is cut on UTC days whatever time zone the connection keeps.
  const { readActivity } = require('../src/activity');
  for (const zone of ['Pacific/Auckland', 'America/Los_Angeles']) {
    const far = createPool({ database: scratch.name, options: '-c TimeZone=' + zone });
    try {
      const there = await readActivity(far, {});
      assert.deepEqual([zone, there.total, there.since], [zone, 5, data.since]);
    } finally {
      await far.end();
    }
  }
});

test('filters by tier, claim type and holder', async () => {
  const count = async (q) => { const { data } = await send('/api/activity?when=alt&' + q); return [data.total, byId(data.townships)]; };
  assert.deepEqual(await count('tier=large'), [2, { [A]: 2 }]);
  assert.deepEqual(await count('tier=none'), [2, { [A]: 1, [B]: 1 }]);
  assert.deepEqual(await count('tier=private&type=placer'), [1, { [A]: 1 }]);
  assert.deepEqual(await count('type=placer&tier=large'), [0, {}]);
  // A claim held by two counts for each of them, also where the other leads.
  assert.deepEqual(await count('company=1'), [2, { [A]: 2 }]);
  assert.deepEqual(await count('name=LONE%20STAKER'), [3, { [A]: 2 }]);
  assert.equal((await send('/api/activity?company=1')).data.staker, 'Big Gold');
  // The masked claimant and a name tagged to a company are not stakers to filter on.
  for (const q of ['company=99', 'name=XXXXXXXXXX', 'name=BIG%20SUB', 'name=NOBODY']) assert.equal((await send('/api/activity?' + q)).status, 404, q);
  assert.equal((await send('/api/activity?name=LONE%00STAKER')).status, 400);
  assert.equal((await send('/api/activity/township/' + A + '?company=99')).status, 404);
  for (const q of ['when=week', 'when=year', 'when=year&year=1979', 'when=year&year=' + (thisYear + 1), 'when=year&year=2020.5', 'tier=huge',
    'type=oil', 'company=abc', 'company=1&name=X', 'name=' + 'x'.repeat(301)]) {
    assert.equal((await send('/api/activity?' + q)).status, 400, q);
  }
  // A repeated or empty choice is no choice.
  assert.equal((await send('/api/activity?tier=&type=&tier[]=x')).data.total, 5);
  assert.throws(() => readFilters({ when: 'year', year: '2020', company: '1', name: 'X' }, { days: 90, altDays: 365, thisYear }), /not a claimant/);
});

test('counts by the year a claim was located, with every year for the slider', async () => {
  const { data } = await send('/api/activity?when=year&year=' + (thisYear - 1));
  // The earliest location date among a claim's holders decides: a2 belongs to the year before.
  assert.deepEqual([data.when, data.year, data.days, data.since, data.total, byId(data.townships)], ['year', thisYear - 1, null, null, 3, { [A]: 3 }]);
  assert.deepEqual(data.years, [{ year: thisYear - 2, n: 1 }, { year: thisYear - 1, n: 3 }]); // 1975 is before the slider
  assert.equal(data.undated, 3); // b1, b2 and a6: no listing dates them
  const before = (await send('/api/activity?when=year&type=lode&year=' + (thisYear - 2))).data;
  assert.deepEqual([before.total, byId(before.townships)], [1, { [A]: 1 }]);
  assert.deepEqual(before.years, [{ year: thisYear - 2, n: 1 }, { year: thisYear - 1, n: 2 }]);
});

test('reports one township under the same choices', async () => {
  const { status, data } = await send('/api/activity/township/' + A + '?when=alt');
  assert.equal(status, 200);
  assert.deepEqual(data.township, { plss_id: A, label: 'T26N R48E', state: 'NV', lon: -116.95, lat: 39.05, openClaims: 40 });
  assert.equal(data.total, 5);
  assert.deepEqual(data.stakers, [
    { companyId: 1, name: 'Big Gold', masked: false, n: 2 },
    { companyId: null, name: 'LONE STAKER', masked: false, n: 2 },
    { companyId: null, name: 'Private Individuals', masked: true, n: 1 },
  ]);
  assert.deepEqual(data.claims.map((c) => [c.serial, c.holder, c.tier, c.placed, c.inferred]), [
    ['a6', null, null, false, null],
    ['a4', 'Private Individuals', 'private', true, false], ['a1', 'Big Gold', 'large', false, false],
    ['a2', 'Big Gold', 'large', false, false], ['a3', 'LONE STAKER', 'untracked', false, false],
  ]);
  const other = (await send('/api/activity/township/' + B + '?when=alt')).data;
  assert.deepEqual([other.township.openClaims, other.total, other.stakers, other.claims.map((c) => [c.serial, c.holder, c.tier])],
    [null, 1, [], [['b1', null, null]]]);
  const year = (await send('/api/activity/township/' + A + '?when=year&company=1&year=' + (thisYear - 1))).data;
  assert.deepEqual(year.claims.map((c) => c.serial), ['a1']);
  assert.equal((await send('/api/activity/township/NV999999N9999E0')).status, 404);
  assert.equal((await send('/api/activity/township/' + encodeURIComponent("x' OR 1=1"))).status, 404);
  assert.equal((await send('/api/activity/township/' + A + '?tier=huge')).status, 400);
});
