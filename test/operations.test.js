// The Notices and Plans of Operations sync, and what the Activity page reads
// of them, against a scratch database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncOperations } = require('../src/sync/operations');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;

const A = 'NV210260N0480E0';
const DAY = 86400000;
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.parse(today) - n * DAY).toISOString().slice(0, 10);
const thisYear = Number(today.slice(0, 4));
const box = (x, y, w = 0.01) => ({ type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]]] });
// BLM stores a day as its last minute.
const endOf = (iso) => Date.parse(iso) + 86340000;
const record = (serial, entered, geometry, over = {}) => ({
  CSE_NR: serial, LEG_CSE_NR: '', CSE_NAME: serial + ' project', GEO_STATE: 'NV', BLM_PROD: 'SURFACE MANAGEMENT-NOTICE',
  CSE_DISP: 'Authorized', CMMDTY: 'GOLD', EFF_DT: null, EXP_DT: null, CSE_DISP_DT: null, CUST_NM_SEC: null, INT_REL_SEC: null,
  CSE_META: 'NV 21 0260N 0480E 001', RCRD_ACRS: 4.5, Created: Date.parse(daysAgo(entered)) + 20 * 3600000, Modified: Date.parse(today), geometry, ...over,
});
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

test.before(async () => {
  scratch = await createScratchDatabase('operations');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  // The stop for a shrunken source, loosened to fit a layer of four records.
  await db.query("UPDATE meta.setting SET value = '60' WHERE key = 'sync_drop_stop_percent'");
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326)))`);
  await db.query(
    `INSERT INTO land.township (plss_id, state, label, geom) VALUES ($1, 'NV', '26N 48E', ST_Multi(ST_MakeEnvelope(-117, 39, -116.9, 39.1, 4326)))`,
    [A]
  );
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});

test('the sync stores each case once, under its plain case number, and keeps a case BLM stops listing', async () => {
  const notices = [
    record('NVNV100000001', 5, box(-116.95, 39.05), {
      CUST_NM_SEC: 'Big Sub  Inc.', INT_REL_SEC: 'Operator', EFF_DT: endOf(daysAgo(4)), EXP_DT: endOf('2028-02-05'), CSE_DISP_DT: endOf(daysAgo(4)),
    }),
    record('NVNV100000002', 200, null, { CSE_DISP: 'Pending', GEO_STATE: 'zz', CUST_NM_SEC: ' ' }),
    record('NVNV100000001', 5, box(-116, 39), { CSE_NAME: 'older copy', Modified: Date.parse(daysAgo(30)) }),
    record('', 5, box(-116.95, 39.05)),
  ];
  const run = await syncOperations('blm_notices')(db, layer(notices), { date: '2026-12-25' });
  assert.deepEqual([run.status, run.read, run.new, run.closed, run.noShape], ['warning', 4, 2, 0, 1]);
  assert.match(run.message, /2 records repeated a case number or had none/);
  const plans = [record('NVNV100000003', 400, box(-116.93, 39.02), {
    BLM_PROD: 'Surface Management Plan - Exploration', CUST_NM_SEC: 'LONE STAKER', EFF_DT: endOf((thisYear - 1) + '-06-30'),
  })];
  assert.equal((await syncOperations('blm_plans')(db, layer(plans), { date: '2026-12-25' })).status, 'ok');

  const stored = await rows(
    `SELECT serial_number AS s, kind, case_name AS name, operator_name AS op, interest, geo_state AS state, plss_id AS plss,
            to_char(effective_date, 'YYYY-MM-DD') AS eff, to_char(expiry_date, 'YYYY-MM-DD') AS exp, acres::float8 AS acres,
            disposition AS disp, is_listed AS listed, geom IS NOT NULL AS shape
       FROM claims.operation ORDER BY 1`
  );
  assert.deepEqual(stored, [
    { s: 'NVNV100000001', kind: 'notice', name: 'NVNV100000001 project', op: 'Big Sub  Inc.', interest: 'Operator', state: 'NV', plss: A,
      eff: daysAgo(4), exp: '2028-02-05', acres: 4.5, disp: 'Authorized', listed: true, shape: true },
    { s: 'NVNV100000002', kind: 'notice', name: 'NVNV100000002 project', op: null, interest: null, state: null, plss: null,
      eff: null, exp: null, acres: 4.5, disp: 'Pending', listed: true, shape: false },
    { s: 'NVNV100000003', kind: 'plan', name: 'NVNV100000003 project', op: 'LONE STAKER', interest: null, state: 'NV', plss: A,
      eff: (thisYear - 1) + '-06-30', exp: null, acres: 4.5, disp: 'Authorized', listed: true, shape: true },
  ]);

  // A week on: the first notice has left BLM's layer and lost nothing; the plans are untouched by the notices' sync.
  const next = await syncOperations('blm_notices')(db, layer([record('NVNV100000002', 200, null), record('NVNV100000004', 1, null), record('NVNV100000003', 1, null)]), { date: '2027-01-01' });
  assert.deepEqual([next.status, next.read, next.new, next.closed], ['ok', 3, 1, 1]);
  // A case number in both layers stays a plan.
  assert.deepEqual(await rows("SELECT kind, to_char(blm_created AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS entered FROM claims.operation WHERE serial_number = 'NVNV100000003'"), [{ kind: 'plan', entered: daysAgo(400) }]);
  assert.deepEqual(
    await rows("SELECT serial_number AS s, is_listed AS listed, to_char(unlisted_seen, 'YYYY-MM-DD') AS gone, geom IS NOT NULL AS shape FROM claims.operation ORDER BY 1"),
    [
      { s: 'NVNV100000001', listed: false, gone: '2027-01-01', shape: true },
      { s: 'NVNV100000002', listed: true, gone: null, shape: false },
      { s: 'NVNV100000003', listed: true, gone: null, shape: true },
      { s: 'NVNV100000004', listed: true, gone: null, shape: false },
    ]
  );
  // Listed again: back as it was. A source that loses records or most of its cases changes nothing.
  await syncOperations('blm_notices')(db, layer(notices.slice(0, 2).concat(record('NVNV100000004', 1, null))), { date: '2027-01-08' });
  assert.deepEqual(await rows("SELECT is_listed AS listed, unlisted_seen AS gone FROM claims.operation WHERE serial_number = 'NVNV100000001'"), [{ listed: true, gone: null }]);
  await assert.rejects(syncOperations('blm_notices')(db, layer(notices, { vanished: 1 })), /could not be read/);
  await assert.rejects(syncOperations('blm_notices')(db, layer([])), /returned no records/);
  await assert.rejects(syncOperations('blm_notices')(db, layer([record('NVNV100000002', 200, null)])), /fewer than/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM claims.operation WHERE is_listed'))[0].n, 4);
});

test('the cases that name a company or a claimant, for Recent staking', async () => {
  const big = (await db.query("INSERT INTO claims.company (name) VALUES ('Big Gold') RETURNING id")).rows[0].id;
  await db.query(
    `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked, company_id, company_basis) VALUES
       ('BIG SUB INC', (SELECT $2), 'c1', false, $1, 'owner'), ('LONE STAKER', 'LONE STAKER', 'c2', false, NULL, NULL)`,
    [big, require('../src/sync/claimants').normalizeName('Big Sub  Inc.')]
  );
  assert.deepEqual((await send('/api/explorer/party?company=' + big)).data.cases, ['NVNV100000001']);
  assert.deepEqual((await send('/api/explorer/party?name=LONE%20STAKER')).data.cases, ['NVNV100000003']);
  assert.deepEqual((await send('/api/explorer/party?company=999')).data, { cases: [], shared: [] });
  for (const q of ['', '?company=x', '?company=1&name=X']) assert.equal((await send('/api/explorer/party' + q)).status, 400, q);

  // In the year view a case counts in the year it took effect or, with no such day, the year it was decided.
  await db.query("UPDATE claims.operation SET effective_date = NULL, disposition_date = $1 WHERE serial_number = 'NVNV100000002'", [(thisYear - 1) + '-02-02']);
  const year = async (y) => (await send('/api/explorer/located?year=' + y)).data.operations;
  const expected = (await rows('SELECT count(*)::int AS n FROM claims.operation WHERE is_listed AND extract(year FROM coalesce(effective_date, disposition_date)) = $1', [thisYear - 1]))[0].n;
  assert.ok(expected >= 1);
  assert.deepEqual([(await year(thisYear - 1)).recent, (await year(thisYear - 1)).all, (await year(1990)).recent], [expected, 4, 0]);
});
