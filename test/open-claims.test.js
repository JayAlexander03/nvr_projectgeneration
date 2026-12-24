// Runs the claims sync against a scratch database that is dropped afterwards.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncOpenClaims, claimType } = require('../src/sync/open-claims');
const { syncStates } = require('../src/sync/states');
const { today } = require('../src/sync/run');
const { createScratchDatabase } = require('./helpers/scratch-database');

const box = (x, y, size = 0.01) => ({
  type: 'Polygon',
  coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]],
});

const claim = (serial, over = {}) => ({
  type: 'Feature',
  geometry: over.geometry === undefined ? box(-117, 39) : over.geometry,
  properties: {
    CSE_NR: serial, LEG_CSE_NR: '', CSE_NAME: 'WR 1', BLM_PROD: 'Lode Claim', CSE_DISP: 'Active',
    CSE_META: 'NV 21 0450N 0700E 032 A NWNE', RCRD_ACRS: 20.66,
    Created: 1611532800000, Modified: 1728291434000, ...over.properties,
  },
});

// Stands in for the ArcGIS client. `late` are claims only a recheck finds;
// `dead` stops it answering rechecks at all.
const source = (claims, { late = [], vanished = [], dead = false } = {}) => ({
  asked: [],
  async readLayer(url, { onStart, onPage }) {
    await onStart(claims.length + vanished.length);
    for (let i = 0; i < claims.length; i += 3) await onPage(claims.slice(i, i + 3));
    return { expected: claims.length + vanished.length, read: claims.length, vanished };
  },
  async features(url, { where }) {
    this.asked.push(where);
    return { features: (dead ? [] : [...claims, ...late]).filter((c) => where.includes("'" + c.properties.CSE_NR + "'")), partial: false };
  },
});

let scratch;
let admin;
let db;

test.before(async () => {
  scratch = await createScratchDatabase('claims');
  admin = scratch.admin;
  db = await connect({ database: scratch.name });
});

test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});

test.beforeEach(async () => {
  await db.query('TRUNCATE claims.claim, claims.claim_event, meta.sync_run, land.state CASCADE');
  await db.query(
    `INSERT INTO land.state VALUES
       ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326))),
       ('UT', 'Utah',   ST_Multi(ST_MakeEnvelope(-114, 37, -109, 42, 4326))),
       ('WA', 'Washington', ST_Multi(ST_MakeEnvelope(-124, 46, -117, 49, 4326))),
       ('OR', 'Oregon', ST_Multi(ST_MakeEnvelope(-124, 42, -117, 46, 4326)))`
  );
});

const rows = async (sql) => (await db.query(sql)).rows;
const ten = (n = 10) => Array.from({ length: n }, (_, i) => claim('NV' + (100 + i)));
const sync = (claims, date = '2026-12-24', options) => syncOpenClaims(db, source(claims, options), { date });

test('first load is a baseline: claims stored, no events', async () => {
  const r = await sync(ten());
  assert.equal(r.status, 'ok');
  assert.equal(r.new, 10);
  assert.match(r.message, /First load/);
  assert.deepEqual(await rows('SELECT * FROM claims.claim_event'), []);
  const [c] = await rows(
    `SELECT claim_type, blm_product, geo_state, geo_state_basis, is_open, legacy_serial,
            first_seen::text, blm_created, GeometryType(geom) AS shape FROM claims.claim LIMIT 1`
  );
  assert.deepEqual({ ...c, blm_created: c.blm_created.toISOString() }, {
    claim_type: 'lode', blm_product: 'Lode Claim', geo_state: 'NV', geo_state_basis: 'shape', is_open: true,
    legacy_serial: null, first_seen: '2026-12-24', blm_created: '2021-01-25T00:00:00.000Z', shape: 'MULTIPOLYGON',
  });
});

test('later syncs record new, changed and closed claims, and nothing else', async () => {
  const before = ten(20);
  await sync(before);
  const after = before.slice(1);
  after[0] = claim('NV101', { properties: { CSE_NAME: 'WR 1 AMENDED', Modified: 1728291435000 } });
  after[1] = claim('NV102', { geometry: box(-116, 39) });
  after[2] = claim('NV103', { properties: { Modified: 1799999999999 } }); // nothing visible changed
  after[3] = claim('NV104', { properties: { BLM_PROD: 'LODE CLAIM', CSE_DISP: 'ACTIVE' } }); // casing only
  after.push(claim('NV200'));
  const r = await sync(after, '2026-12-31');
  assert.deepEqual([r.new, r.changed, r.closed], [1, 2, 1]);
  const events = await rows(
    'SELECT serial_number, event_type, detected_on::text AS d, detail FROM claims.claim_event ORDER BY serial_number'
  );
  assert.deepEqual(events.map((e) => [e.serial_number, e.event_type]), [
    ['NV100', 'closed'], ['NV101', 'changed'], ['NV102', 'changed'], ['NV200', 'new'],
  ]);
  assert.equal(events[0].d, '2026-12-31');
  assert.deepEqual(events[1].detail, { claim_name: { from: 'WR 1', to: 'WR 1 AMENDED' } });
  assert.deepEqual(Object.keys(events[2].detail), ['shape']);
  const [gone] = await rows(
    `SELECT is_open, first_seen::text, last_seen::text, closed_seen::text FROM claims.claim WHERE serial_number = 'NV100'`
  );
  assert.deepEqual(gone, { is_open: false, first_seen: '2026-12-24', last_seen: '2026-12-24', closed_seen: '2026-12-31' });
});

test('progress is recorded while the source is being read', async () => {
  const s = source(ten());
  const { readLayer } = s;
  const seen = [];
  s.readLayer = (url, options) => readLayer(url, {
    ...options,
    onPage: async (page) => {
      await options.onPage(page);
      seen.push((await rows('SELECT status, rows_read, rows_expected FROM meta.sync_run'))[0]);
    },
  });
  await syncOpenClaims(db, s, { date: '2026-12-24' });
  assert.deepEqual(seen.map((r) => r.rows_read), [3, 6, 9, 10]);
  assert.ok(seen.every((r) => r.status === 'running' && r.rows_expected === 10));
});

test('running the same data again changes nothing', async () => {
  await sync(ten());
  const r = await sync(ten());
  assert.deepEqual([r.new, r.changed, r.closed], [0, 0, 0]);
  assert.equal((await rows('SELECT 1 FROM claims.claim_event')).length, 0);
});

test('a closed claim that returns is reopened', async () => {
  await sync(ten(20));
  await sync(ten(20).slice(1), '2026-12-31');
  await sync(ten(20), '2027-01-07');
  const [c] = await rows(`SELECT is_open, closed_seen FROM claims.claim WHERE serial_number = 'NV100'`);
  assert.deepEqual(c, { is_open: true, closed_seen: null });
  assert.deepEqual(
    (await rows('SELECT event_type FROM claims.claim_event ORDER BY id')).map((e) => e.event_type),
    ['closed', 'reopened']
  );
});

test('a claim missed during the read is checked before being closed', async () => {
  await sync(ten(300));
  const s = source(ten(300).slice(2), { late: [claim('NV100')], vanished: [7] });
  const r = await syncOpenClaims(db, s, { date: '2026-12-31' });
  assert.equal(r.closed, 1);
  assert.equal(r.status, 'warning');
  assert.deepEqual(s.asked.length, 1);
  const closed = await rows('SELECT serial_number FROM claims.claim WHERE NOT is_open');
  assert.deepEqual(closed, [{ serial_number: 'NV101' }]);
});

test('stops without touching anything when more than 10% of claims are gone', async () => {
  await sync(ten(20));
  await assert.rejects(sync(ten(20).slice(3), '2026-12-31'), /stopped/);
  await assert.rejects(sync([], '2026-12-31'), /stopped/);
  assert.equal((await rows('SELECT 1 FROM claims.claim WHERE is_open')).length, 20);
  const runs = await rows('SELECT status, message FROM meta.sync_run ORDER BY id DESC LIMIT 1');
  assert.equal(runs[0].status, 'failed');
  assert.match(runs[0].message, /Nothing was changed/);
});

test('a drop of exactly 10% is allowed', async () => {
  await sync(ten(20));
  assert.equal((await sync(ten(20).slice(2), '2026-12-31')).closed, 2);
});

test('state comes from the shape, then the description, then the serial number', async () => {
  const r = await sync([
    claim('OR1', { geometry: box(-120, 47), properties: { CSE_META: 'OR 33 x' } }),
    claim('OR2', { geometry: null, properties: { CSE_META: 'WA 33 0010N' } }),
    claim('UT3', { geometry: null, properties: { CSE_META: null } }),
    claim('XX4', { geometry: null, properties: { CSE_META: '' } }),
  ]);
  assert.equal(r.noShape, 3);
  assert.equal(r.status, 'warning');
  assert.deepEqual(await rows('SELECT serial_number AS s, geo_state AS g, geo_state_basis AS b FROM claims.claim ORDER BY 1'), [
    { s: 'OR1', g: 'WA', b: 'shape' },
    { s: 'OR2', g: 'WA', b: 'land_description' },
    { s: 'UT3', g: 'UT', b: 'serial_number' },
    { s: 'XX4', g: null, b: null },
  ]);
});

test('a description that is only a state is enough', async () => {
  await db.query("INSERT INTO land.state VALUES ('MT', 'Montana', ST_Multi(ST_MakeEnvelope(-116, 45, -104, 49, 4326))), ('SD', 'South Dakota', ST_Multi(ST_MakeEnvelope(-104, 43, -96, 46, 4326)))");
  await sync([claim('MT1', { geometry: null, properties: { CSE_META: 'SD' } })]);
  assert.deepEqual(await rows('SELECT geo_state AS g FROM claims.claim'), [{ g: 'SD' }]);
});

test('a read that loses many records is refused, even on the first load', async () => {
  await assert.rejects(sync(ten(), undefined, { vanished: [1] }), /could not be read/);
  assert.equal((await rows('SELECT 1 FROM claims.claim')).length, 0);
  await sync(ten(300));
  await assert.rejects(sync(ten(290), '2026-12-31', { vanished: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }), /could not be read/);
  assert.equal((await rows('SELECT 1 FROM claims.claim WHERE is_open')).length, 300);
});

test('nothing is closed when the source stops answering the check', async () => {
  await sync(ten(20));
  await assert.rejects(sync(ten(20).slice(1), '2026-12-31', { dead: true }), /not returning claims/);
  assert.equal((await rows('SELECT 1 FROM claims.claim WHERE is_open')).length, 20);
});

test('a claim that loses its shape keeps the last known one', async () => {
  await sync([claim('NV1'), claim('NV2')]);
  const r = await sync([claim('NV1', { geometry: null }), claim('NV2')], '2026-12-31');
  assert.deepEqual([r.changed, r.noShape], [0, 0]);
  assert.match(r.message, /last known one was kept/);
  const [c] = await rows("SELECT geom IS NOT NULL AS mapped, geo_state_basis AS b FROM claims.claim WHERE serial_number = 'NV1'");
  assert.deepEqual(c, { mapped: true, b: 'shape' });
});

test('repeated serial numbers resolve the same way in any order', async () => {
  const pair = [
    claim('NV1', { properties: { OBJECTID: 1, CSE_NAME: 'A' } }),
    claim('NV1', { properties: { OBJECTID: 2, CSE_NAME: 'B' } }),
    claim('NV2', { properties: { OBJECTID: 3, CSE_NAME: 'UNDATED', Modified: null } }),
    claim('NV2', { properties: { OBJECTID: 1, CSE_NAME: 'DATED', Modified: 5 } }),
  ];
  // Fillers put each half of a pair on a different page.
  const filler = [claim('NV7'), claim('NV8')];
  await sync([pair[0], pair[2], ...filler, pair[1], pair[3]]);
  const r = await sync([pair[1], pair[3], ...filler, pair[0], pair[2]], '2026-12-31');
  assert.equal(r.changed, 0);
  assert.deepEqual(
    (await rows("SELECT claim_name AS n FROM claims.claim WHERE serial_number IN ('NV1','NV2') ORDER BY serial_number")).map((c) => c.n),
    ['B', 'DATED']
  );
});

test('the run record is saved with the data', async () => {
  const failing = Object.create(db, {
    query: { value: (sql, args) => (/^ANALYZE claims/.test(sql) ? Promise.reject(new Error('no')) : db.query(sql, args)) },
  });
  await syncOpenClaims(failing, source(ten()), { date: '2026-12-24' });
  assert.deepEqual(await rows('SELECT status, rows_new FROM meta.sync_run'), [{ status: 'ok', rows_new: 10 }]);
});

test('a lost connection is reported, not a crash', async () => {
  const own = await connect({ database: scratch.name });
  const pid = (await own.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const s = source(ten());
  s.readLayer = async (url, { onPage }) => {
    await admin.query('SELECT pg_terminate_backend($1)', [pid]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await onPage(ten());
  };
  await assert.rejects(syncOpenClaims(own, s, {}), /connection|terminat/i);
  await own.end().catch(() => {});
  assert.equal((await sync(ten())).status, 'ok');
});

test('odd source rows do not break the load', async () => {
  const bowtie = { type: 'Polygon', coordinates: [[[-117, 39], [-116, 40], [-116, 39], [-117, 40], [-117, 39]]] };
  const r = await sync([
    claim('NV1', { geometry: bowtie, properties: { CSE_NAME: "O'BRIEN \u0000 \"1\"" } }),
    claim('NV2', { properties: { CSE_NAME: 'OLD', Modified: 1 } }),
    claim('NV2', { properties: { CSE_NAME: 'LATEST', Modified: 2 } }),
    claim(null),
    claim("NV'); DROP TABLE claims.claim; --"),
  ]);
  assert.equal(r.status, 'warning');
  assert.deepEqual(
    await rows('SELECT serial_number AS s, claim_name AS n, ST_IsValid(geom) AS v FROM claims.claim ORDER BY 1'),
    [{ s: 'NV1', n: 'O\'BRIEN  "1"', v: true }, { s: 'NV2', n: 'LATEST', v: true }]
  );
});

test('refuses to run beside another sync, and clears one that was cut off', async () => {
  const other = await connect({ database: scratch.name });
  await other.query('SELECT pg_advisory_lock(7205001)');
  await assert.rejects(sync(ten()), /already running/);
  await other.end();
  await db.query(`INSERT INTO meta.sync_run (source_code) VALUES ('blm_claims_open')`);
  await sync(ten());
  assert.deepEqual(
    (await rows('SELECT status, message FROM meta.sync_run ORDER BY id')).map((r) => r.status + ': ' + r.message),
    ['failed: interrupted', 'ok: First load: no events recorded.'] // no shapeless claims here
  );
});

test('state boundaries are replaced only when complete', async () => {
  const all = 'AZ,CA,CO,ID,MT,NV,NM,OR,UT,WA,WY'.split(',');
  const states = (codes) => ({
    async readLayer(url, { onPage }) {
      await onPage(codes.map((c, i) => ({ geometry: box(-120 + i, 40), properties: { STUSPS: c, NAME: c } })));
      return { expected: codes.length, read: codes.length, vanished: [] };
    },
  });
  await assert.rejects(syncStates(db, states(all.slice(1))), /missing AZ/);
  assert.equal((await rows('SELECT 1 FROM land.state')).length, 4);
  await syncStates(db, states(all));
  assert.equal((await rows('SELECT 1 FROM land.state')).length, 11);
});

test('claim types and local dates', () => {
  assert.equal(claimType('LODE CLAIM - NATIONAL PARK'), 'lode');
  assert.equal(claimType('MILL SITE'), 'mill site');
  assert.equal(claimType('Tunnel Site'), 'tunnel site');
  assert.equal(claimType(null), null);
  assert.equal(today(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});
