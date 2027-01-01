// Names the owner gives to claims no listing names (src/namings.js), through the routes of the app and across syncs, against a scratch database.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncActivity } = require('../src/sync/activity');
const { syncClaimOwners } = require('../src/sync/claim-owners');
const { syncInferredOwners } = require('../src/sync/inferred-owners');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch, db, pool, server, base;
const who = {};
const A = 'NV210260N0480E0';
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);

async function send(path, { method = 'GET', body, app = true } = {}) {
  const reply = await fetch(base + path, { method, headers: { ...(app ? { 'x-nvr-app': '1' } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, data: await reply.json() };
}
const give = (body) => send('/api/namings', { method: 'POST', body });
const undo = (id) => send('/api/namings/' + id, { method: 'DELETE' });
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const rowOf = async (serial) => (await rows("SELECT activity_id::int AS id FROM app.activity_claim WHERE serial_number = $1 AND kind = 'staking'", [serial]))[0].id;
const stakings = async (query = '') => (await send('/api/activity?days=90&least=1&rows=all&kind=staking&sort=company' + query)).data.rows;
const brief = (r) => [r.holder, r.holderKind, r.n, r.inferred, r.isNamed, r.differs];
const holders = async (like) => (await rows(
  `SELECT h.serial_number AS s, a.name_raw AS name, coalesce(h.inferred_method, 'listed') AS how FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id WHERE h.is_current AND h.serial_number LIKE $1 ORDER BY 1, 2`, [like])).map((r) => [r.s, r.name, r.how]);
const sync = async () => { await syncInferredOwners(db, null, { date: today }); await syncClaimOwners(db); await syncActivity(db); };

// Claims are squares of 200 m side by side: numbers that follow each other touch.
async function claim(serial, name, entered, nr, holder = null) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, land_description, blm_created, first_seen, last_seen, geom)
     VALUES ($1, $2, 'lode', 'Active', true, 'NV', 'NV 21 0260N 0480E 001', $3::date + interval '9 hours', '2026-12-25', '2026-12-25', ST_Multi(ST_MakeEnvelope(-117 + $4::float8 * 0.002, 39.05, -117 + ($4::float8 + 1) * 0.002, 39.052, 4326)))`, [serial, name, daysAgo(entered), nr]);
  await db.query('INSERT INTO claims.claim_township (serial_number, plss_id, is_placed) VALUES ($1, $2, false)', [serial, A]);
  if (holder) await list(serial, holder);
}
const list = async (serial, holder) => {
  await db.query("UPDATE claims.claim_holder SET is_current = false WHERE serial_number = $1 AND basis = 'inferred'", [serial]);
  await db.query(`INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen) VALUES ($1, $2, 'source', 'claims_nv', $3, $3)`, [serial, holder, today]);
};

test.before(async () => {
  scratch = await createScratchDatabase('namings');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326)))`);
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ($1, 'NV', '26N 48E', ST_Multi(ST_MakeEnvelope(-117, 39, -116.9, 39.1, 4326)))`, [A]);
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(async () => {
  await db.query('TRUNCATE claims.claim, claims.claim_holder, claims.claim_owner, claims.claim_township, claims.claimant, claims.company, claims.claim_naming, claims.claim_naming_claim, app.activity, app.activity_claim, app.activity_state, app.staking_group, meta.sync_run RESTART IDENTITY CASCADE');
  who.gold = (await rows("INSERT INTO claims.company (name) VALUES ('Big Gold Corp') RETURNING id"))[0].id;
  const person = async (name, norm, of = null, masked = false) => (await rows("INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked, company_id, company_basis) VALUES ($1, $2, CASE WHEN $4 THEN NULL ELSE md5($1) END, $4, $3::int, CASE WHEN $3::int IS NOT NULL THEN 'owner' END) RETURNING id", [name, norm, of, masked]))[0].id;
  who.sub = await person('BIG SUB LLC', 'BIG SUB', who.gold);
  who.lone = await person('LONE STAKER INC', 'LONE STAKER');
  who.hidden = await person('XXXXXXXXXX', 'XXXXXXXXXX', null, true);
  // SPR: two stakings of one batch, 3 and 2 claims; WR: one claim inferred from two listed ones; L1 somebody else's.
  await claim('S1', 'SPR 1', 9, 0); await claim('S2', 'SPR 2', 9, 1); await claim('S3', 'SPR 3', 8, 2);
  await claim('S4', 'SPR 4', 5, 6); await claim('S5', 'SPR 5', 5, 7);
  await claim('W1', 'WR 1', 30, 20, who.lone); await claim('W2', 'WR 2', 30, 21, who.lone); await claim('W3', 'WR 3', 30, 22);
  await claim('L1', 'ELK 1', 60, 30, who.sub);
  await sync();
});

test('a row says what the owner needs to name its claims', async () => {
  const { naming } = (await send('/api/activity/' + await rowOf('S1'))).data;
  assert.deepEqual([naming.claims, naming.samples, naming.holder, naming.before, naming.named], [3, [{ serial: 'S1', name: 'SPR 1' }], null, [], []]);
  assert.deepEqual(naming.siblings, [{ id: await rowOf('S4'), n: 2, firstDay: daysAgo(5), lastDay: daysAgo(5) }]);
  assert.deepEqual(naming.near.map((x) => [x.name, x.claims, x.sameName]), [['LONE STAKER INC', 2, 0], ['BIG SUB LLC', 1, 0]]);
  const inferred = (await send('/api/activity/' + await rowOf('W3'))).data.naming;
  assert.deepEqual([inferred.claims, inferred.samples[0].serial, inferred.holder], [1, 'W3', 'LONE STAKER INC'], 'an inferred name is there to confirm or correct');
  assert.equal((await send('/api/activity/' + await rowOf('L1'))).data.naming.claims, 0, 'a listed one is not');
  assert.deepEqual((await stakings('&holder=unknown')).map((r) => r.n).sort(), [2, 3]);
  assert.deepEqual((await stakings('&holder=inferred')).map((r) => r.holder), ['LONE STAKER']);
  assert.equal((await send('/api/activity?holder=mine')).status, 400);
});

test('one claim looked up names its staking and the others picked, at once and after the next sync', async () => {
  const body = { activityIds: [await rowOf('S1'), await rowOf('S4')], checked: ['S1'], name: ' big  sub, llc ' };
  const { status, data } = await give(body);
  assert.deepEqual([status, data.claims], [201, 5]);
  const expected = [['S1', 'BIG SUB LLC', 'confirmed'], ...['S2', 'S3', 'S4', 'S5'].map((s) => [s, 'BIG SUB LLC', 'batch'])];
  assert.deepEqual(await holders('S%'), expected);
  const named = (await stakings('&holder=named')).map(brief).sort((a, b) => b[2] - a[2]);
  assert.deepEqual(named, [['Big Gold Corp', 'company', 3, 3, true, false], ['Big Gold Corp', 'company', 2, 2, true, false]]);
  assert.deepEqual(await stakings('&holder=unknown'), []);
  const profile = (await send('/api/companies/staker?company=' + who.gold)).data;
  assert.deepEqual([profile.totals.open, profile.totals.inferred, profile.namings.map((n) => [n.name, n.claims, n.checked, n.stem, n.listed])], [6, 5, [['BIG SUB LLC', 5, ['S1'], 'SPR', 0]]]);
  assert.deepEqual((await rows("SELECT kind, sum(cardinality(serials))::int AS n FROM app.staking_group GROUP BY 1")), [], 'groups are not made before their first sync');

  await sync();
  assert.deepEqual(await holders('S%'), expected, 'the sync gives them again');
  assert.match((await rows("SELECT message FROM meta.sync_run WHERE source_code = 'claims_inferred' ORDER BY id DESC LIMIT 1"))[0].message, /6 active claims have no listed holder: 5 named by you, 1 inferred/);
  // A claim of the same prefix entered later is not named, only suggested.
  await claim('S9', 'SPR 90', 1, 12);
  await sync();
  assert.deepEqual(await holders('S9'), []);
  assert.deepEqual((await send('/api/activity/' + await rowOf('S9'))).data.naming.before.map((b) => [b.name, b.isPrivate]), [['BIG SUB LLC', false]]);
});

test('a listing takes over, and the app says where it disagrees', async () => {
  await give({ activityIds: [await rowOf('S1')], checked: ['S1'], name: 'Lone Staker' });
  await list('S1', who.lone); await list('S2', who.sub);
  await sync();
  assert.deepEqual(await holders('S%'), [['S1', 'LONE STAKER INC', 'listed'], ['S2', 'BIG SUB LLC', 'listed'], ['S3', 'LONE STAKER INC', 'batch']]);
  const [naming] = (await send('/api/namings')).data.namings;
  assert.deepEqual([naming.claims, naming.listed, naming.differs, naming.listedAs], [3, 2, 1, ['BIG SUB LLC']]);
  assert.deepEqual((await stakings('&holder=differs')).map((r) => [r.holder, r.differs]), [['Big Gold Corp', true]]);
  // Another name of the same company is no disagreement.
  await db.query("UPDATE claims.claimant SET company_id = $1, company_basis = 'owner' WHERE id = $2", [who.gold, who.lone]);
  assert.equal((await send('/api/namings')).data.namings[0].differs, 0);
  // Undoing leaves the listings alone.
  assert.equal((await undo(naming.id)).status, 200);
  assert.deepEqual(await holders('S%'), [['S1', 'LONE STAKER INC', 'listed'], ['S2', 'BIG SUB LLC', 'listed']]);
});

test('undoing returns to what the app had inferred, and a name only the owner gave goes with it', async () => {
  const given = (await give({ activityIds: [await rowOf('W3')], checked: ['W3'], name: 'New Name Mining Co' })).data;
  assert.deepEqual(await holders('W3'), [['W3', 'NEW NAME MINING CO', 'confirmed']]);
  assert.equal((await send('/api/companies/staker?name=NEW%20NAME%20MINING')).data.totals.open, 1);
  await sync();
  assert.deepEqual(await holders('W3'), [['W3', 'NEW NAME MINING CO', 'confirmed']], 'stronger than the claims around it');
  const again = (await give({ activityIds: [await rowOf('W3')], checked: ['W3'], name: 'LONE STAKER INC' }));
  assert.equal(again.status, 409, 'a claim named already is undone first');
  assert.equal((await undo(given.id)).data.claims, 1);
  assert.deepEqual(await holders('W3'), [['W3', 'LONE STAKER INC', 'name_stem']]);
  assert.deepEqual(await rows("SELECT 1 FROM claims.claimant WHERE name_norm = 'NEW NAME MINING'"), []);
  assert.equal((await rows('SELECT count(*)::int AS n FROM claims.claim_holder h WHERE NOT EXISTS (SELECT 1 FROM claims.claimant a WHERE a.id = h.claimant_id)'))[0].n, 0);
  assert.equal((await undo(given.id)).status, 404);

  // Confirming the inferred name marks it confirmed; undone, it is inferred again with its count.
  const same = (await give({ activityIds: [await rowOf('W3')], checked: ['W3'], name: 'Lone Staker Inc.' })).data;
  assert.deepEqual(await holders('W3'), [['W3', 'LONE STAKER INC', 'confirmed']]);
  await undo(same.id);
  assert.deepEqual(await rows("SELECT inferred_method, inferred_support FROM claims.claim_holder WHERE serial_number = 'W3' AND is_current"), [{ inferred_method: 'name_stem', inferred_support: 2 }]);
});

test('private individuals, and the name of a followed company', async () => {
  const hidden = (await give({ activityIds: [await rowOf('S1')], checked: ['S2'], isPrivate: true })).data;
  const [row] = await stakings('&holder=named');
  assert.deepEqual(brief(row), ['SPR', 'private', 3, 3, true, false]);
  assert.deepEqual((await send('/api/namings')).data.namings.map((n) => [n.isPrivate, n.norm, n.checked]), [[true, null, ['S2']]]);
  await undo(hidden.id);
  assert.deepEqual((await stakings('&holder=unknown')).map((r) => [r.holder, r.n]).sort(), [['SPR', 2], ['SPR', 3]]);
  await give({ activityIds: [await rowOf('S4')], checked: ['S4'], name: 'Big Gold Corporation' });
  assert.deepEqual((await stakings('&holder=named')).map((r) => [r.holder, r.companyId]), [['Big Gold Corp', who.gold]]);
  assert.deepEqual(await rows("SELECT company_id, company_basis FROM claims.claimant WHERE name_norm = 'BIG GOLD'"), [{ company_id: who.gold, company_basis: 'owner' }], 'a reload of the research file leaves it');
  assert.deepEqual((await send('/api/claimants?q=big%20g')).data.names.map((n) => n.company), ['Big Gold Corp', 'Big Gold Corp']);
  assert.deepEqual((await send('/api/claimants?q=XXX')).data.names, []);
});

test('a wrong name goes from the rows also once its claims have closed', async () => {
  const given = (await give({ activityIds: [await rowOf('S1')], checked: ['S1'], name: 'Wrong Name Mining' })).data;
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number IN ('S1', 'S2', 'S3')");
  await db.query(`INSERT INTO claims.closed_claim (serial_number, claim_name, acres, geo_state, closed_about, closed_basis, first_seen, last_seen, is_listed, plss_id, open_share, geom)
    SELECT serial_number, claim_name, 20, 'NV', $1, 'blm_modified', $1, $1, true, $2, 0, geom FROM claims.claim WHERE serial_number IN ('S1', 'S2', 'S3')`, [daysAgo(1), A]);
  await sync();
  const wrong = () => rows("SELECT kind FROM app.activity WHERE holder = 'WRONG NAME MINING' ORDER BY 1");
  assert.deepEqual(await wrong(), [{ kind: 'closed' }, { kind: 'staking' }]);
  assert.equal((await undo(given.id)).status, 200);
  assert.deepEqual(await wrong(), []);
  assert.deepEqual((await rows("SELECT holder_kind, holder FROM app.activity WHERE id = $1", [await rowOf('S1')])), [{ holder_kind: 'unknown', holder: 'SPR' }]);
  await sync();
  assert.deepEqual(await wrong(), []);
});

test('what cannot be saved says why and changes nothing', async () => {
  const id = await rowOf('S1');
  const ok = { activityIds: [id], checked: ['S1'], name: 'LONE STAKER INC' };
  const before = await holders('%');
  for (const [body, status] of [[{ ...ok, checked: [] }, 400], [{ ...ok, name: ' ' }, 400], [{ ...ok, name: 'XXXXXXXXXX' }, 400], [{ ...ok, name: '...' }, 400], [{ ...ok, activityIds: [] }, 400], [{ ...ok, activityIds: ['1'] }, 400],
    [{ ...ok, activityIds: [id, 999999] }, 409], [{ ...ok, checked: ['L1'] }, 409], [{ ...ok, activityIds: [await rowOf('L1')], checked: ['L1'] }, 409]]) {
    const reply = await give(body);
    assert.equal(reply.status, status, JSON.stringify(body));
    assert.ok(reply.data.error);
  }
  assert.equal((await send('/api/namings', { method: 'POST', body: ok, app: false })).status, 403);
  assert.deepEqual(await holders('%'), before);
  assert.deepEqual(await rows('SELECT 1 FROM claims.claim_naming'), []);
});
