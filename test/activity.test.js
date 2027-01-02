// The claims by township and those located in some years, for Recent staking, and the links of the two pages that became views of the Explorer,
// against a scratch database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncClaimOwners } = require('../src/sync/claim-owners');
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

const located = async (q) => (await send('/api/explorer/located?' + q)).data;
const groups = (data) => data.groups.map((g) => [g.kind, g.companyId, g.name, g.claims, g.at[0]]);

test('counts the active claims located in a year by township and holder, with every year for the slider', async () => {
  const data = await located('year=' + (thisYear - 1));
  // The earliest location date among a claim's holders decides: a2 belongs to the year before. a5 is closed.
  assert.deepEqual([data.year, data.span, data.total, data.missing], [thisYear - 1, 1, 3, 0]);
  assert.deepEqual(data.years, [{ year: thisYear - 2, n: 1 }, { year: thisYear - 1, n: 3 }]); // 1975 is before the slider
  assert.equal(data.undated, 3); // b1, b2 and a6: no listing dates them
  assert.deepEqual(groups(data).sort((x, y) => x[0].localeCompare(y[0])), [
    ['claimant', null, 'LONE STAKER', 1, -116.95], ['company', 1, 'Big Gold', 1, -116.95], ['private', null, null, 1, -116.95],
  ]);
  assert.equal(new Set(data.groups.map((g) => g.id)).size, 3);
  assert.deepEqual(data.groups[0].box, [-117, 39, -116.9, 39.1]);
  assert.equal(data.masked, 'Private Individuals');
  // By quarter, the last one first: a1 and a4 in the fourth, a3 in the first.
  assert.deepEqual(data.townships, [{ step: 0, claims: 2, at: [-116.95, 39.05] }, { step: 3, claims: 1, at: [-116.95, 39.05] }]);
});

test('counts several years up to one together, each a step of the colours', async () => {
  await db.query("UPDATE claims.claim_owner SET location_date = make_date($1, 1, 1) WHERE serial_number = 'n1'", [thisYear - 9]);
  try {
    const three = await located('span=3&year=' + (thisYear - 1));
    assert.deepEqual([three.total, three.townships.map((t) => [t.step, t.claims])], [4, [[0, 3], [1, 1]]]);
    const two = three.groups.find((g) => g.companyId === 1);
    assert.equal(two.claims, 2, 'one holder in one township, whatever the year');
    // Of ten years a step is two: this year and the last, the two before, and the first pair, where n1 has no township.
    const ten = await located('span=10&year=' + thisYear);
    assert.deepEqual([ten.total, ten.missing, ten.townships.map((t) => [t.step, t.claims])], [5, 1, [[0, 3], [1, 1]]]);
    assert.deepEqual([(await located('span=5&year=1984')).total, (await located('span=10&year=1989')).total], [0, 0]);
    for (const q of ['span=2&year=2020', 'span=0&year=2020', 'span=x&year=2020', 'span=toString&year=2020', 'span=&year=2020', 'span=5&year=1983']) assert.equal((await send('/api/explorer/located?' + q)).status, 400, q);
  } finally { await db.query("UPDATE claims.claim_owner SET location_date = '1975-05-01' WHERE serial_number = 'n1'"); }
});

test('counts the claims entered before the newest step, by township and step', async () => {
  await db.query('INSERT INTO app.staking_state (as_of) VALUES ((now() AT TIME ZONE \'UTC\')::date)');
  const entered = async (q) => { const { townships, missing } = (await send('/api/explorer/entered?' + q)).data; return [townships.map((t) => [t.at[0], t.step, t.claims]), missing]; };
  await claim('n2', 40, null);
  // A day more than a step belongs to the next one. a5 is closed; a1, a4, a6 and n1 are in the newest step, which the groups show.
  assert.deepEqual(await entered('days=30'), [[[-116.95, 2, 1], [-116.95, 3, 1], [-116.85, 5, 2]], { 1: 1 }]); // n2 has no township; a2 day 90, a3 day 91
  assert.deepEqual(await entered('days=90'), [[[-116.95, 1, 1], [-116.85, 4, 2]], {}]);
  assert.deepEqual(await entered('days=365'), [[[-116.85, 1, 1]], {}]); // b1, day 364, is new; b2 is not
  assert.deepEqual(await entered('days=30&name=LONE%20STAKER'), [[[-116.95, 3, 1], [-116.85, 5, 1]], {}]);
  assert.deepEqual(await entered('days=30&type=placer'), [[], {}]);
  assert.deepEqual(await entered('days=30&tier=none'), [[[-116.85, 5, 1]], { 1: 1 }]);
  // What is counted is kept until a sync or an edit says that the data changed.
  const changed = () => db.query('UPDATE app.score_state SET changed_at = clock_timestamp()');
  await db.query("UPDATE claims.claim SET geo_state = 'AK' WHERE serial_number = 'a2'"); // not a state the app covers
  await changed();
  assert.deepEqual(await entered('days=90&type=lode'), [[[-116.95, 1, 1], [-116.85, 4, 2]], {}]);
  await db.query("UPDATE claims.claim SET geo_state = 'NV', blm_created = NULL WHERE serial_number = 'a2'");
  assert.deepEqual((await entered('days=90&type=lode'))[0], [[-116.95, 1, 1], [-116.85, 4, 2]], 'kept');
  await changed();
  assert.deepEqual((await entered('days=30'))[0], [[-116.95, 3, 1], [-116.95, 5, 1], [-116.85, 5, 2]], 'no day known: older');
  for (const q of ['', 'days=31', 'days=30&tier=huge']) assert.equal((await send('/api/explorer/entered?' + q)).status, 400, q);
});

test('narrows them by claim type, group of holders and holder', async () => {
  const year = 'year=' + (thisYear - 1);
  const total = async (q) => { const data = await located(year + '&' + q); return [data.total, data.groups.reduce((sum, g) => sum + g.claims, 0)]; };
  assert.deepEqual(await total('type=lode'), [2, 2]);
  assert.deepEqual(await total('type=placer&tier=private'), [1, 1]);
  assert.deepEqual(await total('type=site'), [0, 0]);
  assert.deepEqual(await total('tier=large'), [1, 1]);
  assert.deepEqual(await total('company=1'), [1, 1]);
  assert.deepEqual(await total('name=LONE%20STAKER'), [1, 1]);
  assert.deepEqual((await located(year + '&company=1')).years, [{ year: thisYear - 2, n: 1 }, { year: thisYear - 1, n: 1 }]);
  // The masked claimant and a name tagged to a company are not stakers to filter on.
  for (const q of ['company=99', 'name=XXXXXXXXXX', 'name=BIG%20SUB', 'name=NOBODY']) assert.deepEqual(await total(q), [0, 0], q);
  for (const q of ['', 'year=1979', 'year=' + (thisYear + 1), 'year=2020.5', year + '&tier=huge', year + '&type=oil', year + '&company=abc', year + '&company=1&name=X',
    year + '&name=LONE%00STAKER', year + '&name=' + 'x'.repeat(301)]) {
    assert.equal((await send('/api/explorer/located?' + q)).status, 400, q);
  }
  assert.deepEqual(await total('tier=&type=&tier[]=x'), [3, 3]); // a repeated or empty choice is no choice
});

test('says which claims of a holder are drawn under someone else', async () => {
  // a2 is held by Big Gold, which leads it, and by Lone Staker.
  assert.deepEqual((await send('/api/explorer/party?name=LONE%20STAKER')).data.shared, [{ name: 'Big Gold', claims: 1 }]);
  assert.deepEqual((await send('/api/explorer/party?company=1')).data.shared, []);
});

test('a report from a year opens on one of the claims, not the middle of the township', async () => {
  await db.query("UPDATE claims.claim SET geom = ST_Multi(ST_MakeEnvelope(-116.99, 39.01, -116.98, 39.02, 4326)) WHERE serial_number = 'a1'");
  const [big] = (await located('company=1&year=' + (thisYear - 1))).groups;
  assert.deepEqual([big.serial, big.at], ['a1', [-116.95, 39.05]]);
  assert.deepEqual((await send('/api/explorer/located/a1')).data, { place: [-116.985, 39.015] });
  for (const serial of ['a3', 'nothing']) assert.deepEqual((await send('/api/explorer/located/' + serial)).data, { place: null }); // no shape, or no such claim
});

test('links to the old Falling open page open the same thing on the Explorer, and those to Alerts lead to Activity', async () => {
  const to = async (path) => {
    const reply = await fetch(base + path, { redirect: 'manual' });
    assert.equal(reply.status, 302, path);
    const url = new URL(reply.headers.get('location'), base);
    assert.equal(url.pathname, '/explorer.html');
    return Object.fromEntries(url.searchParams);
  };
  assert.deepEqual(await to('/falling-open.html?type=mill%20site&tier=large'), { colour: 'falling', type: 'site', tier: 'large', list: 'closed', when: 'recent' });
  assert.deepEqual(await to('/falling-open.html'), { colour: 'falling', list: 'closed', when: 'recent' });
  assert.deepEqual(await to('/falling-open.html?when=alt&ground=open&rank=ag'), { colour: 'falling', list: 'closed', when: 'alt', free: '1', commodity: 'ag' });
  assert.deepEqual(await to('/falling-open.html?list=overdue&rank=claims'), { colour: 'falling', list: 'overdue', when: 'recent' });
  assert.equal((await fetch(base + '/alerts.html', { redirect: 'manual' })).headers.get('location'), '/activity.html');
});
