// The closed-claims sync and the Falling open view of the Explorer, against a scratch
// database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncClosedClaims } = require('../src/sync/closed-claims');
const { fallingAt } = require('../src/falling-open');
const { syncClaimOwners } = require('../src/sync/claim-owners');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;

const A = 'NV210260N0480E0';
const B = 'NV210270N0480E0';
const DAY = 86400000;
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.parse(today) - n * DAY).toISOString().slice(0, 10);
const box = (x, y, w = 0.01, h = w) => ({
  type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]],
});
// A record of BLM's closed layer, last changed `changed` days ago.
const closed = (serial, changed, geometry, over = {}) => ({
  CSE_NR: serial, CSE_NAME: serial + ' claim', BLM_PROD: 'LODE CLAIM', CSE_META: 'NV 21 0260N 0480E 001', RCRD_ACRS: 20.66,
  LEG_CSE_NR: null, Created: Date.parse('2022-03-01'), Modified: Date.parse(daysAgo(changed)) + 12 * 3600000, geometry, ...over,
});
// Stands in for the ArcGIS client over one layer.
const layer = (records, { vanished = 0 } = {}) => ({
  describeIds: async () => ({ idField: 'OBJECTID' }),
  count: async () => records.length,
  async readLayer(url, { onPage }) {
    const features = records.map(({ geometry, ...properties }, i) => ({ properties: { OBJECTID: i + 1, ...properties }, geometry }));
    const kept = features.slice(0, features.length - vanished);
    if (kept.length > 0) await onPage(kept);
    return { expected: features.length, read: kept.length, vanished: Array(vanished).fill(0) };
  },
});

async function send(path) {
  const reply = await fetch(base + path);
  return { status: reply.status, data: await reply.json() };
}
const rows = async (sql, args) => (await db.query(sql, args)).rows;

async function openClaim(serial, geometry, { open = true, closedSeen = null, plss = null, type = 'lode', state = 'NV', lastSeen = '2026-12-01' } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, blm_modified,
                               first_seen, last_seen, closed_seen, geom)
     VALUES ($1, $1 || ' claim', $5, 'Active', $2, $6, now(), now(), '2026-12-01', $7, $3,
             ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($4), 4326)))`,
    [serial, open, closedSeen, geometry ? JSON.stringify(geometry) : null, type, state, lastSeen]
  );
  if (plss) await db.query('INSERT INTO claims.claim_township (serial_number, plss_id, is_placed) VALUES ($1, $2, false)', [serial, plss]);
}
async function claimant(name, { masked = false } = {}) {
  return (
    await db.query(
      `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked)
       VALUES ($1, $1, CASE WHEN $2 THEN NULL ELSE md5($1) END, $2) RETURNING id`,
      [name, masked]
    )
  ).rows[0].id;
}
async function holds(serial, claimantId, { due = null, current = true, seen = '2026-12-01' } = {}) {
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, next_payment_due, location_date, first_seen, last_seen, is_current)
     VALUES ($1, $2, 'source', 'claims_nv', $3, '2020-05-01', $5, $5, $4)`,
    [serial, claimantId, due, current, seen]
  );
}

test.before(async () => {
  scratch = await createScratchDatabase('falling');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  await db.query("UPDATE meta.setting SET value = 'NV,UT' WHERE key = 'states'");
  await db.query(
    `INSERT INTO land.state (code, name, geom) VALUES
       ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326))),
       ('AK', 'Alaska', ST_Multi(ST_MakeEnvelope(-160, 60, -150, 65, 4326)))`
  );
  for (const [id, y, label] of [[A, 39, '26N 48E'], [B, 39.1, 'T07N R03E']]) {
    await db.query(
      `INSERT INTO land.township (plss_id, state, label, geom) VALUES ($1, 'NV', $3, ST_Multi(ST_MakeEnvelope(-117, $2::float8, -116.9, $2::float8 + 0.1, 4326)))`,
      [id, y, label]
    );
  }
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});

test('the closed-claims sync stores, places and measures each closed claim, and keeps what leaves the list', async () => {
  // k1: nothing over it. k2: an open claim over all of it. k3: an open claim over half. k4: only touched by a neighbour.
  // k5: no shape. k6: in township B, where no open claim is. ak: Alaska. k7 was closed and is open again.
  await openClaim('O2', box(-116.98, 39.01), { plss: A });
  await openClaim('O3', box(-116.955, 39.01), { plss: A });
  await openClaim('O5', box(-116.955, 39.01), { plss: A }); // the same shape as O3: the ground is counted once
  await openClaim('O4', box(-116.92, 39.02), { plss: A });
  await openClaim('K7', box(-116.99, 39.05), { plss: A });
  // Seen to close by this app; BLM's closed list does not have it.
  await openClaim('S1', box(-116.99, 39.07), { open: false, closedSeen: daysAgo(3) });
  await db.query("INSERT INTO claims.township_claims (plss_id, open_claims, placed_claims) VALUES ($1, 4, 0)", [A]);
  const first = [
    closed('K1', 10, box(-116.99, 39.01)),
    closed('K2', 90, box(-116.98, 39.01)),
    closed('K3', 91, box(-116.96, 39.01), { BLM_PROD: 'PLACER CLAIM' }),
    closed('K4', 30, box(-116.92, 39.01)),
    closed('K5', 40, null),
    closed('K6', 400, box(-116.95, 39.15)),
    closed('AK', 5, box(-155, 62), { CSE_META: 'AK 01 0010N 0010E 001' }),
    closed('K7', 50, box(-116.99, 39.05)),
    closed('K1', 60, box(-116.5, 39.5), { CSE_NAME: 'older copy' }), // the same claim twice: the later edit stands
    closed('', 5, box(-116.99, 39.01)),
  ];
  const run = await syncClosedClaims(db, layer(first), { date: '2026-12-25' });
  assert.deepEqual([run.status, run.read, run.new, run.closed, run.noShape], ['warning', 10, 8, 0, 1]);
  assert.match(run.message, /8 closed claims not stored before\. 1 of them seen to close by this app.*1 in BLM's closed list are in its open list too.*2 records repeated/);

  const stored = await rows(
    `SELECT serial_number AS s, claim_name AS name, claim_type AS type, geo_state AS state, geo_state_basis AS basis, plss_id AS plss,
            round(open_share::numeric, 2)::float8 AS share, to_char(closed_about, 'YYYY-MM-DD') AS closed, closed_basis AS how, is_listed AS listed
       FROM claims.closed_claim ORDER BY 1`
  );
  assert.deepEqual(stored, [
    { s: 'AK', name: 'AK claim', type: 'lode', state: 'AK', basis: 'shape', plss: null, share: 0, closed: daysAgo(5), how: 'blm_modified', listed: true },
    { s: 'K1', name: 'K1 claim', type: 'lode', state: 'NV', basis: 'shape', plss: A, share: 0, closed: daysAgo(10), how: 'blm_modified', listed: true },
    { s: 'K2', name: 'K2 claim', type: 'lode', state: 'NV', basis: 'shape', plss: A, share: 1, closed: daysAgo(90), how: 'blm_modified', listed: true },
    { s: 'K3', name: 'K3 claim', type: 'placer', state: 'NV', basis: 'shape', plss: A, share: 0.5, closed: daysAgo(91), how: 'blm_modified', listed: true },
    { s: 'K4', name: 'K4 claim', type: 'lode', state: 'NV', basis: 'shape', plss: A, share: 0, closed: daysAgo(30), how: 'blm_modified', listed: true },
    { s: 'K5', name: 'K5 claim', type: 'lode', state: 'NV', basis: 'land_description', plss: null, share: null, closed: daysAgo(40), how: 'blm_modified', listed: true },
    { s: 'K6', name: 'K6 claim', type: 'lode', state: 'NV', basis: 'shape', plss: B, share: 0, closed: daysAgo(400), how: 'blm_modified', listed: true },
    { s: 'S1', name: 'S1 claim', type: 'lode', state: 'NV', basis: null, plss: A, share: 0, closed: daysAgo(3), how: 'seen', listed: false },
  ]);
  // K7 is in BLM's open list too: it is not stored as closed.
  assert.deepEqual(await rows('SELECT plss_id AS id, closed_claims AS n FROM claims.township_closed ORDER BY 1'), [{ id: A, n: 5 }, { id: B, n: 1 }]);

  // A week on: k2 has left BLM's list, k1 was edited (its closing day does not move later),
  // k4 is listed a day earlier, s1 now appears in the list, and o3 has closed, though o5 still lies on k3.
  await db.query("UPDATE claims.claim SET is_open = false, closed_seen = '2027-01-01' WHERE serial_number = 'O3'");
  const second = [
    closed('K1', 1, null, { CSE_NAME: 'k1 renamed' }),
    closed('K3', 91, box(-116.96, 39.01), { BLM_PROD: 'PLACER CLAIM' }),
    closed('K4', 31, box(-116.92, 39.01)),
    closed('S1', 1, box(-116.99, 39.07)),
  ];
  const next = await syncClosedClaims(db, layer(second), { date: '2027-01-01' });
  assert.deepEqual([next.status, next.read, next.new, next.closed], ['ok', 4, 1, 4]); // o3 is new; k2, k5, k6 and ak left the list
  const after = Object.fromEntries((await rows(
    `SELECT serial_number AS s, claim_name AS name, to_char(closed_about, 'YYYY-MM-DD') AS closed, closed_basis AS how, is_listed AS listed,
            geom IS NOT NULL AS shape, round(open_share::numeric, 2)::float8 AS share, to_char(last_seen, 'YYYY-MM-DD') AS last
       FROM claims.closed_claim`
  )).map((r) => [r.s, r]));
  assert.deepEqual(after.K1, { s: 'K1', name: 'k1 renamed', closed: daysAgo(10), how: 'blm_modified', listed: true, shape: true, share: 0, last: '2027-01-01' });
  assert.deepEqual([after.K2.listed, after.K2.last, after.K2.closed], [false, '2026-12-25', daysAgo(90)]);
  assert.deepEqual([after.K3.share, after.K4.closed], [0.5, daysAgo(31)]);
  assert.equal(after.O3.share, 1); // o5 has the shape o3 had; o3 itself is not counted against it
  assert.deepEqual([after.S1.closed, after.S1.how, after.S1.listed], [daysAgo(3), 'seen', true]); // seen closed before BLM's edit
  assert.deepEqual([after.O3.how, after.O3.closed, after.O3.listed], ['seen', '2027-01-01', false]);
  assert.equal(Object.keys(after).length, 9);

  // A source that answers with nothing, or loses records on the way, changes nothing.
  await assert.rejects(syncClosedClaims(db, layer([])), /returned no claims/);
  await assert.rejects(syncClosedClaims(db, layer(second, { vanished: 1 })), /could not be read/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM claims.closed_claim WHERE is_listed'))[0].n, 4);
});

test('counts closed claims per township, by period, type and ground', async () => {
  const { status, data } = await send('/api/explorer/falling');
  assert.equal(status, 200);
  // In 90 days: k1, k2 (on the 90th day), k4, k5 (no shape), s1 and o3. k3 is 91 days old, k6 400; ak is not covered.
  assert.deepEqual([data.total, data.unmapped, data.ground], [6, 1, { free: 3, claimed: 2, unknown: 1 }]);
  assert.deepEqual(data.townships, [[A, 3, 0, 2]]);
  assert.equal(data.months.reduce((sum, [, n]) => sum + n, 0), 6);

  const count = async (q) => { const r = (await send('/api/explorer/falling?' + q)).data; return [r.total, Object.fromEntries(r.townships.map(([id, ...n]) => [id, n]))]; };
  assert.deepEqual(await count('when=alt'), [7, { [A]: [3, 1, 2] }]);
  assert.deepEqual(await count('when=all'), [8, { [A]: [3, 1, 2], [B]: [1, 0, 0] }]);
  assert.deepEqual(await count('when=all&type=placer'), [1, { [A]: [0, 1, 0] }]);
  assert.deepEqual(await count('type=site'), [0, {}]);
  assert.deepEqual(await count('tier=large'), [6, { [A]: [3, 0, 2] }]); // a choice of the other list is ignored
  for (const q of ['list=sold', 'when=week', 'type=gold', 'type=constructor', 'tier=huge']) assert.equal((await send('/api/explorer/falling?' + q)).status, 400, q);

  const { readFallingSetup } = require('../src/falling-open');
  const setup = await readFallingSetup(db);
  assert.deepEqual([setup.built, setup.today, setup.closedFrom, setup.days, setup.altDays], [true, today, daysAgo(400), 90, 365]);
});

test('a place lists its closed claims with the ground now and the last holder listed', async () => {
  // k1's listing named two holders over time: the later one stands, though it is no longer current.
  await holds('K1', await claimant('OLD HOLDER'), { seen: '2026-11-01', current: false });
  await holds('K1', await claimant('LAST HOLDER'), { seen: '2026-12-01', current: false });
  await holds('K4', await claimant('XXXXXXXXXX', { masked: true }), { current: false });
  const at = async (shape) => (await fallingAt(db, '(SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom)', [JSON.stringify(shape)])).closed;
  const all = await at(box(-117, 39, 0.1));
  assert.equal(all.total, 6);
  assert.deepEqual(all.claims.map((c) => [c.serial, c.closed, c.basis, c.ground, c.holder]), [
    ['O3', '2027-01-01', 'seen', 'claimed', null],
    ['S1', daysAgo(3), 'seen', 'free', null],
    ['K1', daysAgo(10), 'blm_modified', 'free', 'LAST HOLDER'],
    ['K4', daysAgo(31), 'blm_modified', 'free', 'Private Individuals'],
    ['K2', daysAgo(90), 'blm_modified', 'claimed', null],
    ['K3', daysAgo(91), 'blm_modified', 'partly', null],
  ]);
  assert.deepEqual([all.claims[2].name, all.claims[2].type], ['k1 renamed', 'lode']);
  // Active claims cover the ground of K2, but likely open ground is left beside them.
  assert.ok(all.claims.every((c) => c.open === false), 'no open ground worked out');
  await db.query(`INSERT INTO app.section_open SELECT 'S', 'partly', 'NV', 20, 20, 40, geom, NULL FROM claims.closed_claim WHERE serial_number = 'K2'`);
  assert.equal((await at(box(-117, 39, 0.1))).claims.find((c) => c.serial === 'K2').open, true);
  await db.query('DELETE FROM app.section_open');
  // A neighbour that shares only its edge (k2 begins where this box ends) is not on it; a point lies on what covers it.
  assert.deepEqual((await at(box(-116.99, 39.01))).claims.map((c) => c.serial), ['K1']);
  assert.deepEqual((await at({ type: 'Point', coordinates: [-116.985, 39.015] })).claims.map((c) => c.serial), ['K1']);
});

test('the overdue list holds open claims whose payment date has passed', async () => {
  const big = (await db.query("INSERT INTO claims.company (name, is_large) VALUES ('Big Gold', true) RETURNING id")).rows[0].id;
  const sub = await claimant('BIG SUB');
  await db.query("UPDATE claims.claimant SET company_id = $1, company_basis = 'owner' WHERE id = $2", [big, sub]);
  const lone = await claimant('LONE STAKER');
  await holds('O2', sub, { due: daysAgo(115) });
  await holds('O4', lone, { due: daysAgo(1) });
  await holds('K7', lone, { due: today }); // due today is not overdue yet
  await holds('O3', lone, { due: daysAgo(500) }); // closed: not on this list
  await openClaim('O9', null, { type: 'placer' }); // no township
  await holds('O9', lone, { due: daysAgo(115) });
  await openClaim('O8', null, { state: 'ID' }); // overdue, in a state the app does not cover
  await holds('O8', lone, { due: daysAgo(115) });
  await syncClaimOwners(db);

  const { data } = await send('/api/explorer/falling?list=overdue&when=alt');
  assert.deepEqual([data.total, data.unmapped, data.ground, data.townships], [3, 1, { overdue: 3 }, [[A, 2]]]);
  // Covered states only, in the report and on the tiles as in the counts.
  await db.query("UPDATE claims.claim SET geom = ST_Multi(ST_MakeEnvelope(-116.95, 39.03, -116.94, 39.04, 4326)) WHERE serial_number = 'O8'");
  assert.equal((await send('/api/explorer/falling?list=overdue&tier=large')).data.total, 1);
  assert.equal((await send('/api/explorer/falling?list=overdue&type=placer')).data.total, 1);

  const { overdue } = await fallingAt(db, '(SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom)', [JSON.stringify(box(-117, 39, 0.1))]);
  assert.deepEqual([overdue.total, overdue.claims.map((c) => [c.serial, c.due, c.holder])], [2, [['O2', daysAgo(115), 'Big Gold'], ['O4', daysAgo(1), 'LONE STAKER']]]);
});

test('a claim that opens again and closes again is stored afresh, never dated before it was last seen open', async () => {
  await syncClosedClaims(db, layer([closed('K9', 300, box(-116.91, 39.09))]), { date: '2027-01-08' });
  assert.equal((await rows("SELECT to_char(closed_about, 'YYYY-MM-DD') AS d FROM claims.closed_claim WHERE serial_number = 'K9'"))[0].d, daysAgo(300));
  // Open again: BLM's closed list still has the old record.
  await openClaim('K9', box(-116.91, 39.09), { lastSeen: daysAgo(7) });
  const open = await syncClosedClaims(db, layer([closed('K9', 300, box(-116.91, 39.09))]), { date: '2027-01-15' });
  assert.match(open.message, /1 in BLM's closed list are in its open list too.*1 stored as closed are open again and were removed/);
  assert.equal((await rows("SELECT count(*)::int AS n FROM claims.closed_claim WHERE serial_number = 'K9'"))[0].n, 0);
  // Closed again, and BLM's record still carries its old day of change; another has none at all.
  await db.query("UPDATE claims.claim SET is_open = false, closed_seen = $1 WHERE serial_number = 'K9'", [today]);
  const again = await syncClosedClaims(db, layer([closed('K9', 300, box(-116.91, 39.09)), closed('KN', 0, null, { Modified: null })]), { date: '2027-01-22' });
  assert.match(again.message, /1 records had no day of change/);
  assert.deepEqual(
    await rows("SELECT serial_number AS s, to_char(closed_about, 'YYYY-MM-DD') AS d, closed_basis AS how FROM claims.closed_claim WHERE serial_number IN ('K9', 'KN') ORDER BY 1"),
    [{ s: 'K9', d: daysAgo(7), how: 'blm_modified' }, { s: 'KN', d: '2027-01-22', how: 'seen' }]
  );
});

test('the township tiles hold every township with an open or a closed claim', async () => {
  const reply = await fetch(base + '/tiles/claim-townships/8/44/97.pbf');
  assert.equal(reply.status, 200);
  const text = Buffer.from(await reply.arrayBuffer()).toString('latin1');
  assert.ok(text.includes(A) && text.includes(B)); // B has no open claim
});

test('the ground tiles hold each closed shape once, and the claim tiles the day an overdue payment was due', async () => {
  const text = async (path) => { const reply = await fetch(base + path); assert.equal(reply.status, 200, path); return Buffer.from(await reply.arrayBuffer()).toString('latin1'); };
  const ground = await text('/tiles/falling-ground/9/89/195.pbf');
  for (const word of ['falling-ground', 'free', 'partly', 'claimed', 'placer']) assert.ok(ground.includes(word), word);
  assert.ok(!ground.includes('K1'));
  const claims = await text('/tiles/claims/10/179/' + Math.floor(((1 - Math.asinh(Math.tan((39.015 * Math.PI) / 180)) / Math.PI) / 2) * 1024) + '.pbf');
  for (const word of ['due', 'company', 'located']) assert.ok(claims.includes(word), word);
});
