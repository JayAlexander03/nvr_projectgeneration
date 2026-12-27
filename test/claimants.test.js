// Runs the claimant sync against a scratch database that is dropped afterwards.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const {
  syncClaimants, SOURCES, normalizeName, cleanCustomerId, parseDateText, quartersOf, quarterQuartersOf,
} = require('../src/sync/claimants');
const { createScratchDatabase } = require('./helpers/scratch-database');

const MASK = 'XXXXXXXXXX';

// One listing row as the Nevada service publishes it.
const row = (serial, over = {}) => ({
  OBJECTID: 1, Serial_Number: serial, Claimant: 'DT MINING LLC', Customer_Id: '2340067.0',
  LocDate: 831686400000, Next_Pmt_Due_Date: '9/1/2027', County: 'HUMBOLDT',
  MTRS: '21 0460N 0390E 033', Subdivision: 'NE', AdminState: 'NV', ...over,
});
const at = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });

// Stands in for the ArcGIS client.
const listing = (rows, { vanished = [] } = {}) => ({
  calls: [],
  async findLayer(url, pattern) {
    this.calls.push({ findLayer: url, pattern });
    return url + '/19';
  },
  async readLayer(url, options) {
    this.calls.push({ readLayer: url, fields: options.fields, returnGeometry: options.returnGeometry });
    await options.onStart(rows.length + vanished.length);
    for (let i = 0; i < rows.length; i += 3) {
      // A row's `point` stands for the feature's geometry; without one it gets a default.
      await options.onPage(rows.slice(i, i + 3).map(({ point = at(-117.5826, 41.8287), ...properties }) => (
        { type: 'Feature', geometry: point, properties }
      )));
    }
    return { expected: rows.length + vanished.length, read: rows.length, vanished };
  },
});

let scratch;
let db;

test.before(async () => {
  scratch = await createScratchDatabase('claimants');
  db = await connect({ database: scratch.name });
});

test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});

test.beforeEach(async () => {
  await db.query('TRUNCATE claims.claim_holder, claims.claim_section, claims.claimant, meta.sync_run CASCADE');
});

const rows = async (sql) => (await db.query(sql)).rows;
const sync = (data, { source = 'claims_nv', date = '2026-12-24', ...options } = {}) =>
  syncClaimants(source)(db, listing(data, options), { date });
const twenty = (n = 20) => Array.from({ length: n }, (_, i) => row('NV' + (100 + i)));
const holders = () => rows(
  `SELECT h.serial_number AS s, c.name_raw AS n, h.is_current AS cur
     FROM claims.claim_holder h JOIN claims.claimant c ON c.id = h.claimant_id ORDER BY 1, 2`
);
const snapshot = async () => ({
  claimants: await rows('SELECT * FROM claims.claimant ORDER BY id'),
  holders: await rows('SELECT * FROM claims.claim_holder ORDER BY serial_number, claimant_id'),
  sections: await rows('SELECT * FROM claims.claim_section ORDER BY serial_number, mtrs, subdivision'),
});

// ---- the traps in the data

test('Nevada is read at its layer address; the others find the layer by name', async () => {
  const nv = listing([row('NV1')]);
  await syncClaimants('claims_nv')(db, nv, { date: '2026-12-24' });
  assert.equal(nv.calls.length, 1);
  assert.match(nv.calls[0].readLayer, /FeatureServer\/1$/);
  assert.equal(nv.calls[0].returnGeometry, true);
  // The object id is OBJECTID in Nevada and OBJECTID_1 elsewhere, so it is
  // left to the client; the state is never taken from the listing.
  for (const field of ['OBJECTID', 'OBJECTID_1', 'AdminState', 'State', 'Geo_State']) {
    assert.ok(!nv.calls[0].fields.includes(field), field);
  }

  const az = listing([row('AZ1')]);
  await syncClaimants('claims_az')(db, az, { date: '2026-12-24' });
  assert.match(az.calls[0].findLayer, /ArizonaMiningClaims\/FeatureServer$/);
  assert.ok(az.calls[0].pattern.test('Arizona Mining Claims Listings Points'));
  assert.ok(az.calls[0].pattern.test('Oregon & Washington Mining Claims Listings Points'));
  assert.ok(!az.calls[0].pattern.test('Arizona Mining Claims Listings Per Section'));
  assert.match(az.calls[1].readLayer, /FeatureServer\/19$/);
});

test('several rows of one claim make one holder', async () => {
  const r = await sync([
    row('NV1', { Subdivision: 'NE' }),
    row('NV1', { Subdivision: 'NW' }),
    row('NV1', { MTRS: '21 0460N 0390E 034', Subdivision: 'SW' }),
    row('NV2'),
  ]);
  assert.equal(r.status, 'ok');
  assert.deepEqual([r.read, r.new, r.changed, r.closed, r.claims], [4, 2, 0, 0, 2]);
  assert.deepEqual(await holders(), [
    { s: 'NV1', n: 'DT MINING LLC', cur: true }, { s: 'NV2', n: 'DT MINING LLC', cur: true },
  ]);
  assert.equal((await rows('SELECT 1 FROM claims.claimant')).length, 1);
  const [h] = await rows(
    `SELECT basis, source_code, location_date::text, next_payment_due::text, county, first_seen::text, last_seen::text
       FROM claims.claim_holder WHERE serial_number = 'NV1'`
  );
  assert.deepEqual(h, {
    basis: 'source', source_code: 'claims_nv', location_date: '1996-05-10', next_payment_due: '2027-09-01',
    county: 'HUMBOLDT', first_seen: '2026-12-24', last_seen: '2026-12-24',
  });
});

test('every co-holder of a claim is kept', async () => {
  await sync([
    row('NV1', { Claimant: 'A GOLD INC', Customer_Id: '1.0' }),
    row('NV1', { Claimant: 'B GOLD INC', Customer_Id: '2.0' }),
    row('NV1', { Claimant: 'A GOLD INC', Customer_Id: '1.0', Subdivision: 'NW' }),
    row('NV1', { Claimant: 'B GOLD INC', Customer_Id: '2.0', Subdivision: 'NW' }),
    row('NV1', { Claimant: 'C GOLD INC', Customer_Id: '3.0' }),
  ]);
  assert.deepEqual((await holders()).map((h) => h.n), ['A GOLD INC', 'B GOLD INC', 'C GOLD INC']);
});

test('masked claimants share one claimant, beside any named co-holder', async () => {
  await sync([
    row('NV1', { Claimant: MASK, Customer_Id: MASK }),
    row('NV1', { Claimant: MASK, Customer_Id: MASK, Subdivision: 'NW' }),
    row('NV2', { Claimant: MASK, Customer_Id: MASK }),
    row('NV2', { Claimant: 'A GOLD INC', Customer_Id: '1.0' }),
  ]);
  await sync([row('UT1', { Claimant: MASK, Customer_Id: MASK })], { source: 'claims_ut' });
  assert.deepEqual(
    await rows('SELECT name_raw, customer_id, is_masked FROM claims.claimant ORDER BY is_masked DESC'),
    [
      { name_raw: MASK, customer_id: null, is_masked: true },
      { name_raw: 'A GOLD INC', customer_id: '1', is_masked: false },
    ]
  );
  assert.deepEqual((await holders()).map((h) => h.s + ' ' + h.n), [
    'NV1 ' + MASK, 'NV2 A GOLD INC', 'NV2 ' + MASK, 'UT1 ' + MASK,
  ]);
});

test('the masked spelling comes from the settings', async () => {
  await db.query("UPDATE meta.setting SET value = '*****' WHERE key = 'masked_claimant_text'");
  try {
    await sync([row('NV1', { Claimant: '*****', Customer_Id: '*****' }), row('NV2', { Claimant: MASK })]);
    assert.deepEqual(
      await rows('SELECT name_raw, is_masked FROM claims.claimant ORDER BY name_raw'),
      [{ name_raw: '*****', is_masked: true }, { name_raw: MASK, is_masked: false }]
    );
  } finally {
    await db.query("UPDATE meta.setting SET value = $1 WHERE key = 'masked_claimant_text'", [MASK]);
  }
});

test('customer ids lose the stray .0, and a claimant is stored once', async () => {
  await sync([
    row('NV1', { Customer_Id: '2340067.0' }),
    row('NV2', { Customer_Id: '2340067' }),
    row('NV3', { Customer_Id: 'B20010025_001' }),
    row('NV4', { Customer_Id: null }),
    row('NV5', { Customer_Id: '' }),
    row('NV6', { Claimant: '  DT MINING LLC ', Customer_Id: ' 2340067.0 ' }),
  ]);
  assert.deepEqual(
    (await rows('SELECT customer_id FROM claims.claimant ORDER BY customer_id NULLS LAST')).map((c) => c.customer_id),
    ['2340067', 'B20010025_001', null]
  );
  // Without a customer id the name alone identifies the claimant, on later runs too.
  await sync([row('NV4', { Customer_Id: null }), row('NV7', { Customer_Id: null }), ...twenty(4)], { date: '2026-12-31' });
  assert.equal((await rows('SELECT 1 FROM claims.claimant WHERE customer_id IS NULL')).length, 1);
  assert.equal(cleanCustomerId('10364531'), '10364531');
  assert.equal(cleanCustomerId('100.0'), '100');
  assert.equal(cleanCustomerId(' '), null);
});

test('location dates are read as UTC days; empty and future ones are not stored', async () => {
  const r = await sync([
    row('NV1', { LocDate: 831686400000 }),
    row('NV2', { LocDate: -80611200000 }), // 13 June 1967
    row('NV3', { LocDate: null }),
    row('ID4', { LocDate: Date.UTC(2027, 5, 15) }),
    row('NV5', { LocDate: Date.UTC(2026, 11, 24) }), // the day of the sync is not the future
    row('NV6', { LocDate: 'soon' }),
  ]);
  assert.deepEqual(
    (await rows('SELECT location_date::text AS d FROM claims.claim_holder ORDER BY serial_number')).map((h) => h.d),
    [null, '1996-05-10', '1967-06-13', null, '2026-12-24', null]
  );
  assert.equal(r.status, 'ok');
  assert.match(r.message, /1 rows had a location date in the future/);
  assert.match(r.message, /3 claims have no location date/);
});

test('the next payment date is read in both spellings', async () => {
  const r = await sync([
    row('NV1', { Next_Pmt_Due_Date: '9/1/2027' }),
    row('NV2', { Next_Pmt_Due_Date: '2027-09-01' }),
    row('NV3', { Next_Pmt_Due_Date: '12/31/2026' }),
    row('NV4', { Next_Pmt_Due_Date: null }),
    row('NV5', { Next_Pmt_Due_Date: '2/30/2027' }),
    row('NV6', { Next_Pmt_Due_Date: 'September' }),
  ]);
  assert.deepEqual(
    (await rows('SELECT next_payment_due::text AS d FROM claims.claim_holder ORDER BY serial_number')).map((h) => h.d),
    ['2027-09-01', '2027-09-01', '2026-12-31', null, null, null]
  );
  assert.match(r.message, /2 rows had an unreadable payment date/);
  assert.equal(parseDateText('9/1/2027'), '2027-09-01');
  assert.equal(parseDateText('2027-9-1'), '2027-09-01');
  assert.equal(parseDateText('1/9/27'), null);
});

test('a claim in two counties gets the same one in any row order', async () => {
  const data = [
    row('NV1', { County: 'ELKO' }), row('NV1', { County: 'EUREKA' }), row('NV1', { County: null }),
    row('NV2', { County: 'NYE' }), row('NV2', { County: 'ESMERALDA' }), row('NV2', { County: 'NYE' }),
    row('NV3', { County: null }), ...twenty(4),
  ];
  await sync(data);
  const r = await sync([...data].reverse(), { date: '2026-12-31' });
  assert.equal(r.changed, 0);
  assert.deepEqual(
    (await rows("SELECT county FROM claims.claim_holder WHERE serial_number IN ('NV1','NV2','NV3') ORDER BY serial_number")).map((h) => h.county),
    ['ELKO', 'NYE', null]
  );
});

test('the sections of every claim are stored once each', async () => {
  const r = await sync([
    row('NV1', { MTRS: '21 0260N 0480E 001', Subdivision: 'NW' }),
    row('NV1', { MTRS: '21 0260N 0480E 001', Subdivision: 'NW', Claimant: 'B GOLD INC' }),
    row('NV1', { MTRS: '21 0260N 0480E 001', Subdivision: 'SWNE' }),
    row('NV1', { MTRS: '21 0260N 0480E 002', Subdivision: 'Government Lot 3' }),
    row('NV2', { MTRS: ' 0280N 0180W 022', Subdivision: 'NW,SW' }),
    row('NV3', { MTRS: '14 0020N 0152E', Subdivision: null }),
    row('NV4', { MTRS: null, Subdivision: null }),
  ]);
  assert.deepEqual(
    await rows('SELECT serial_number AS s, mtrs, subdivision AS sub, quarters AS q, source_code AS src, is_current AS cur FROM claims.claim_section ORDER BY 1, 2, 3'),
    [
      { s: 'NV1', mtrs: '21 0260N 0480E 001', sub: 'NW', q: ['NW'], src: 'claims_nv', cur: true },
      { s: 'NV1', mtrs: '21 0260N 0480E 001', sub: 'SWNE', q: ['NE'], src: 'claims_nv', cur: true },
      { s: 'NV1', mtrs: '21 0260N 0480E 002', sub: 'Government Lot 3', q: [], src: 'claims_nv', cur: true },
      { s: 'NV2', mtrs: '0280N 0180W 022', sub: 'NW,SW', q: ['NW', 'SW'], src: 'claims_nv', cur: true },
      { s: 'NV3', mtrs: '14 0020N 0152E', sub: '', q: [], src: 'claims_nv', cur: true },
    ]
  );
  assert.match(r.message, /1 claims list no section/);
  assert.equal((await holders()).filter((h) => h.s === 'NV4').length, 1);
});

test('the point of each place is stored, and follows the listing when it moves', async () => {
  const data = (first) => [
    row('NV1', { Subdivision: 'NE', point: first }),
    row('NV1', { Subdivision: 'NE', Claimant: 'B GOLD INC', point: first }),
    row('NV1', { Subdivision: 'NW', point: at(-117.5923, 41.8286) }),
    row('NV2', { point: null }),
    row('NV3', { point: at(0, 0) }),
    row('NV4', { point: { type: 'Point', coordinates: ['x', 41] } }),
    row('NV5', { point: at(-117.5, 141) }),
    row('NV6', { Subdivision: 'SE', point: null }),
    row('NV6', { Subdivision: 'SE', Claimant: 'B GOLD INC', point: at(-117.58, 41.82) }),
    ...twenty(4),
  ];
  const original = at(-117.5826123456789, 41.8286912345678);
  const points = () => rows(
    `SELECT serial_number || ' ' || subdivision AS place, ST_X(geom) AS lon, ST_Y(geom) AS lat, ST_SRID(geom) AS srid
       FROM claims.claim_section WHERE length(serial_number) = 3 ORDER BY 1`
  );
  const r = await sync(data(original));
  assert.match(r.message, /4 claims have no point/);
  assert.deepEqual(await points(), [
    { place: 'NV1 NE', lon: -117.5826123456789, lat: 41.8286912345678, srid: 4326 },
    { place: 'NV1 NW', lon: -117.5923, lat: 41.8286, srid: 4326 },
    { place: 'NV2 NE', lon: null, lat: null, srid: null },
    { place: 'NV3 NE', lon: null, lat: null, srid: null },
    { place: 'NV4 NE', lon: null, lat: null, srid: null },
    { place: 'NV5 NE', lon: null, lat: null, srid: null },
    { place: 'NV6 SE', lon: -117.58, lat: 41.82, srid: 4326 },
  ]);
  const same = await sync([...data(original)].reverse(), { date: '2026-12-31' });
  assert.equal(same.sections.moved, 0);
  const moved = await sync(data(at(-117.6, 41.9)), { date: '2027-01-07' });
  assert.equal(moved.sections.moved, 1);
  assert.match(moved.message, /1 section rows changed their point/);
  assert.deepEqual((await points())[0], { place: 'NV1 NE', lon: -117.6, lat: 41.9, srid: 4326 });
});

test('quarter-quarters are worked out where the subdivision is that fine', () => {
  for (const [text, pieces] of [
    ['SWNE', ['SWNE']], ['E2SWSE', ['SWSE']], ['SW1/4 of the NE 1/4', ['SWNE']], ['NWSW, SWSW', ['NWSW', 'SWSW']], ['S½SE¼NE¼', ['SENE']],
    ['W2NE', ['NWNE', 'SWNE']], ['S2N2', ['SENE', 'SENW', 'SWNE', 'SWNW']], ['SE1/4 SW1/4', ['SESW']], ['Remainder Aliquot Part NESWNW', ['SWNW']],
    // No finer than a quarter, or already covered by one.
    ['NE', ['NE']], ['N2', ['NE', 'NW']], ['E2N2', ['NE', 'NW']], ['SW,SE', ['SE', 'SW']], ['NE, SWNE, NWSE', ['NE', 'NWSE']],
    // Two pieces run together.
    ['NE4 SW4 SE4 -NW4 SE4 SE4', ['SE']], ['SE1/4NE1/4NW1/4SE1/4SW1/4NE1/4', ['NE']], ['NE1/4NE1/4SE1/4SE1/4', ['SESE']],
    // Beside a lot, whose place is not known, a piece is not taken for all of it.
    ['L3, SESW', ['SW']], ['Government Lot 3', []], ['', []], [null, []],
  ]) assert.deepEqual(quarterQuartersOf(text), pieces, String(text));
});

test('quarter sections are worked out from the subdivision', () => {
  assert.deepEqual(quartersOf('NE'), ['NE']);
  assert.deepEqual(quartersOf('SWNE'), ['NE']);
  assert.deepEqual(quartersOf('E2SWSE'), ['SE']);
  assert.deepEqual(quartersOf('NE,NW,SW,SE'), ['NE', 'NW', 'SW', 'SE']);
  assert.deepEqual(quartersOf('NWSW, SWSW'), ['SW']);
  assert.deepEqual(quartersOf('SW,SE'), ['SW', 'SE']);
  assert.deepEqual(quartersOf('Remainder Aliquot Part NWSW'), ['SW']);
  assert.deepEqual(quartersOf('N2'), ['NE', 'NW']);
  // Two pieces or more, in words or set apart by gaps.
  assert.deepEqual(quartersOf('Por SE1/4 of NW1/4  and Por NE1/4 of SW1/4'), ['NW', 'SW']);
  assert.deepEqual(quartersOf('SE1/4 of the NE1/4 of the SW1/4 and the SW1/4 of the NW1/4 of the SE1/4'), ['SW', 'SE']);
  assert.deepEqual(quartersOf('The claim comprises the S1/2 of the SE1/4 of the NE1/4 and the N1/2 of the NE1/4 of the SE ¼ of Section 35 Township 13 South'), ['NE', 'SE']);
  assert.deepEqual(quartersOf('W2 SE4 SE4 SW4   NE4 SE4 SE4 SW4     S2 NW4 NW4 SE4'), ['SW', 'SE']);
  assert.deepEqual(quartersOf('NWSW1/4 and the SWNW1/4'), ['NW', 'SW']);
  // One piece, however it is spaced.
  assert.deepEqual(quartersOf('E1/2  NWSW'), ['SW']);
  assert.deepEqual(quartersOf('E 1/2 NE 1/4 SE 1/4 Section 14 T03N R20W'), ['SE']);
  assert.deepEqual(quartersOf('East Half of  the SWNW'), ['NW']);
  assert.deepEqual(quartersOf('East ½ of lot 14 of the SW ¼ of the NE ¼'), ['NE']);
  assert.deepEqual(quartersOf('NE¼'), ['NE']);
  assert.deepEqual(quartersOf('S 1/2, NW 1/4, SE 1/4, Section 32, Township 16S, 9W New Mexico PM. 20.66 Acres'), ['SE']);
  assert.deepEqual(quartersOf('E1/2NE1/4NE1/4 or E1/2 LOT 1'), ['NE']);
  assert.deepEqual(quartersOf('The (SE ¼ NW ¼ SE ¼) and the (NE ¼ SW ¼ SE ¼), of Section 12'), ['SE']);
  assert.deepEqual(quartersOf('in the south half of Section 5 in the southeast quarter'), ['SE']);
  for (const none of ['N 1/2 of L-11', 'E 1/2 of GOVERNMENT LOT 9', 'Government Lot 1', 'Unsurveyed Protracted null', '4', '', null, 'Remainder Aliquot Part ,,,,,']) {
    assert.deepEqual(quartersOf(none), [], String(none));
  }
});

test('names are normalised for matching and kept as published', async () => {
  assert.equal(normalizeName('DT MINING'), 'DT MINING');
  assert.equal(normalizeName('DT MINING LLC'), 'DT MINING');
  assert.equal(normalizeName('D.T. Mining Co., L.L.C.'), 'DT MINING');
  assert.equal(normalizeName('NATIONAL MINES CO LTD'), 'NATIONAL MINES');
  assert.equal(normalizeName('ANGLOGOLD ASHANTI STERLING INC.'), 'ANGLOGOLD ASHANTI STERLING');
  assert.equal(normalizeName('GOLD BASIN RESOURCES (ARIZONA),  INC'), 'GOLD BASIN RESOURCES ARIZONA');
  assert.equal(normalizeName('HYCROFT RESOURCES & DEVELOPMENT LLC'), 'HYCROFT RESOURCES AND DEVELOPMENT');
  assert.equal(normalizeName("O'BRIEN MINING CO OF NEVADA"), 'OBRIEN MINING CO OF NEVADA');
  assert.equal(normalizeName('COMPANY INC'), 'COMPANY');
  await sync([
    row('NV1', { Claimant: 'DT MINING', Customer_Id: '1.0' }),
    row('NV2', { Claimant: 'DT MINING LLC', Customer_Id: '2.0' }),
    row('NV3', { Claimant: 'TROY  MINERALS INC.', Customer_Id: '3.0' }),
  ]);
  assert.deepEqual(await rows('SELECT name_raw, name_norm FROM claims.claimant ORDER BY name_raw'), [
    { name_raw: 'DT MINING', name_norm: 'DT MINING' },
    { name_raw: 'DT MINING LLC', name_norm: 'DT MINING' },
    { name_raw: 'TROY  MINERALS INC.', name_norm: 'TROY MINERALS' },
  ]);
});

test('odd source rows do not break the load', async () => {
  const r = await sync([
    row('NV1', { Claimant: "O'BRIEN \u0000 \"1\" LLC" }),
    row(null),
    row("NV'); DROP TABLE claims.claimant; --"),
    row('NV2', { Claimant: null, Customer_Id: null }),
    row('NV3', { Claimant: '   ' }),
  ]);
  assert.equal(r.status, 'warning');
  assert.match(r.message, /2 rows had no usable serial number/);
  assert.match(r.message, /2 claims list no claimant/);
  assert.deepEqual(await holders(), [{ s: 'NV1', n: 'O\'BRIEN  "1" LLC', cur: true }]);
  assert.equal((await rows('SELECT DISTINCT serial_number FROM claims.claim_section')).length, 3);
});

// ---- the rules

test('a holder is never deleted: it stops being current', async () => {
  const before = [...twenty(), row('NV900', { Claimant: 'OLD CO', Customer_Id: '9.0' })];
  await sync(before);
  const after = [...twenty().slice(1), row('NV900', { Claimant: 'NEW CO', Customer_Id: '8.0' })];
  const r = await sync(after, { date: '2026-12-31' });
  assert.deepEqual([r.new, r.changed, r.closed], [1, 0, 2]);
  assert.deepEqual(
    await rows(
      `SELECT h.serial_number AS s, c.name_raw AS n, h.is_current AS cur, h.first_seen::text AS first, h.last_seen::text AS last
         FROM claims.claim_holder h JOIN claims.claimant c ON c.id = h.claimant_id
        WHERE h.serial_number IN ('NV100', 'NV900') ORDER BY 1, 2`
    ),
    [
      { s: 'NV100', n: 'DT MINING LLC', cur: false, first: '2026-12-24', last: '2026-12-24' },
      { s: 'NV900', n: 'NEW CO', cur: true, first: '2026-12-31', last: '2026-12-31' },
      { s: 'NV900', n: 'OLD CO', cur: false, first: '2026-12-24', last: '2026-12-24' },
    ]
  );
  assert.equal((await rows("SELECT 1 FROM claims.claimant WHERE name_raw = 'OLD CO'")).length, 1);
  assert.deepEqual(
    await rows("SELECT is_current AS cur, last_seen::text AS last FROM claims.claim_section WHERE serial_number = 'NV100'"),
    [{ cur: false, last: '2026-12-24' }]
  );

  // A holder that comes back is current again and keeps the day it was first seen.
  const back = await sync(before, { date: '2027-01-07' });
  assert.deepEqual([back.new, back.changed, back.closed], [0, 2, 1]);
  assert.match(back.message, /2 holders returned/);
  assert.deepEqual(
    await rows(
      `SELECT is_current AS cur, first_seen::text AS first, last_seen::text AS last
         FROM claims.claim_holder WHERE serial_number = 'NV100'`
    ),
    [{ cur: true, first: '2026-12-24', last: '2027-01-07' }]
  );
});

test('changed dates and counties are stored and counted', async () => {
  await sync(twenty());
  const data = twenty();
  data[0] = row('NV100', { Next_Pmt_Due_Date: '9/1/2028' });
  data[1] = row('NV101', { County: 'ELKO' });
  const r = await sync(data, { date: '2026-12-31' });
  assert.deepEqual([r.new, r.changed, r.closed], [0, 2, 0]);
  assert.deepEqual(
    await rows("SELECT next_payment_due::text AS d FROM claims.claim_holder WHERE serial_number = 'NV100'"),
    [{ d: '2028-09-01' }]
  );
});

test('one service never ends the holders of another', async () => {
  await sync(twenty());
  await sync([row('UT1'), row('UT2')], { source: 'claims_ut' });
  await sync([row('UT1'), row('UT2')], { source: 'claims_ut', date: '2026-12-31' });
  assert.equal((await rows("SELECT 1 FROM claims.claim_holder WHERE is_current AND source_code = 'claims_nv'")).length, 20);
  assert.equal((await rows("SELECT 1 FROM claims.claim_section WHERE is_current AND source_code = 'claims_nv'")).length, 20);

  // Even if two services listed the same claim, the first keeps it while it is current there.
  const r = await sync([row('UT1'), row('UT2'), row('NV100')], { source: 'claims_ut', date: '2027-01-07' });
  assert.deepEqual([r.new, r.changed, r.closed], [0, 0, 0]);
  await sync(twenty(), { date: '2027-01-07' });
  assert.deepEqual(
    await rows("SELECT source_code AS src, is_current AS cur FROM claims.claim_holder WHERE serial_number = 'NV100'"),
    [{ src: 'claims_nv', cur: true }]
  );
});

test('stops without touching anything when more than 10% of rows are gone', async () => {
  await sync(twenty());
  const before = await snapshot();
  await assert.rejects(sync(twenty().slice(3), { date: '2026-12-31' }), /stopped.*rows.*10% fewer/);
  await assert.rejects(sync([], { date: '2026-12-31' }), /returned no rows/);
  // The same number of rows, but describing far fewer claims.
  await assert.rejects(
    sync(twenty().map((r, i) => (i < 5 ? row('NV100', { Subdivision: 'Lot ' + i }) : r)), { date: '2026-12-31' }),
    /stopped.*claims/
  );
  // The same number of rows, most of them unusable.
  await assert.rejects(
    sync(twenty().map((r, i) => (i < 5 ? row(null) : r)), { date: '2026-12-31' }),
    /stopped.*usable rows/
  );
  assert.deepEqual(await snapshot(), before);
  const [run] = await rows('SELECT status, message FROM meta.sync_run ORDER BY id DESC LIMIT 1');
  assert.equal(run.status, 'failed');
  assert.match(run.message, /Nothing was changed/);
  // The failed runs are not the yardstick for the next one.
  assert.equal((await sync(twenty().slice(2), { date: '2026-12-31' })).closed, 2);
});

test('an empty listing is refused on the first load too', async () => {
  await assert.rejects(sync([]), /returned no rows/);
  assert.equal((await rows('SELECT 1 FROM claims.claimant')).length, 0);
});

test('a read that loses more than 0.5% of its rows is refused', async () => {
  await assert.rejects(sync(twenty(), { vanished: [1] }), /could not be read/);
  assert.equal((await rows('SELECT 1 FROM claims.claim_holder')).length, 0);
  // One lost row in 301 is under the limit: loaded, with a warning.
  const r = await sync(twenty(300), { vanished: [1] });
  assert.equal(r.status, 'warning');
  assert.match(r.message, /1 of 301 rows changed at the source/);
  const before = await snapshot();
  await assert.rejects(sync(twenty(298), { vanished: [1, 2], date: '2026-12-31' }), /could not be read/);
  assert.deepEqual(await snapshot(), before);
});

test('a run that fails part way leaves the data as it was', async () => {
  await sync(twenty());
  const before = await snapshot();
  const failing = Object.create(db, {
    query: {
      value: (sql, args) => (/INSERT INTO claims\.claim_section/.test(sql)
        ? Promise.reject(new Error('disk full'))
        : db.query(sql, args)),
    },
  });
  const data = [...twenty().slice(1), row('NV900', { Claimant: 'NEW CO', Customer_Id: '8.0' })];
  await assert.rejects(syncClaimants('claims_nv')(failing, listing(data), { date: '2026-12-31' }), /disk full/);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(
    await rows('SELECT status, message FROM meta.sync_run ORDER BY id DESC LIMIT 1'),
    [{ status: 'failed', message: 'disk full' }]
  );
  assert.equal((await sync(data, { date: '2026-12-31' })).new, 1);
});

test('running the same data again changes nothing', async () => {
  const data = [
    ...twenty(),
    row('NV1', { Claimant: MASK, Customer_Id: MASK }),
    row('NV1', { Claimant: 'A GOLD INC', Customer_Id: null, County: null, LocDate: null }),
    row('NV2', { MTRS: null, Subdivision: null, Next_Pmt_Due_Date: null }),
  ];
  const first = await sync(data);
  assert.match(first.message, /3 new claimants/);
  const before = await snapshot();
  const r = await sync(data);
  assert.deepEqual([r.read, r.new, r.changed, r.closed, r.newClaimants], [23, 0, 0, 0, 0]);
  assert.deepEqual(r.sections, { listed: 21, new: 0, moved: 0, ended: 0 });
  assert.doesNotMatch(r.message, /new claimants|added|returned/);
  assert.deepEqual(await snapshot(), before);
  // A later day moves only the day last seen.
  const later = await sync(data, { date: '2026-12-31' });
  assert.deepEqual([later.new, later.changed, later.closed], [0, 0, 0]);
  assert.deepEqual(
    await rows('SELECT DISTINCT first_seen::text AS first, last_seen::text AS last FROM claims.claim_holder'),
    [{ first: '2026-12-24', last: '2026-12-31' }]
  );
});

test('each service has its own run record, and only listing sources are accepted', async () => {
  await sync(twenty());
  await sync([row('WY1')], { source: 'claims_wy' });
  assert.deepEqual(
    await rows('SELECT source_code, status, rows_read, rows_new, rows_expected FROM meta.sync_run ORDER BY id'),
    [
      { source_code: 'claims_nv', status: 'ok', rows_read: 20, rows_new: 20, rows_expected: 20 },
      { source_code: 'claims_wy', status: 'ok', rows_read: 1, rows_new: 1, rows_expected: 1 },
    ]
  );
  assert.equal(SOURCES.length, 10);
  assert.throws(() => syncClaimants('claims_historic'), /not a claim listing source/);
  assert.throws(() => syncClaimants('blm_claims_open'), /not a claim listing source/);
});

// ---- faults found by the main session's review

test('a listing whose claimant column comes back empty ends nobody', async () => {
  await sync(twenty());
  const before = await snapshot();
  const blank = twenty().map((r) => ({ ...r, Claimant: null, Customer_Id: null }));
  await assert.rejects(sync(blank, { date: '2026-12-31' }), /stopped: the source returned no holders\. Nothing was changed/);
  const partly = twenty().map((r, i) => (i < 3 ? { ...r, Claimant: '' } : r));
  await assert.rejects(sync(partly, { date: '2026-12-31' }), /stopped.*17 holders.*10% fewer than the 20/);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await rows('SELECT 1 FROM claims.claim_holder WHERE is_current')).length, 20);
  // Two blank names in twenty is within the limit.
  const few = twenty().map((r, i) => (i < 2 ? { ...r, Claimant: '' } : r));
  assert.equal((await sync(few, { date: '2026-12-31' })).closed, 2);
});

test('a value the listing stops giving keeps what was stored', async () => {
  const known = { LocDate: 831686400000, Next_Pmt_Due_Date: '9/1/2027', County: 'HUMBOLDT', point: at(-117.58, 41.82) };
  const lost = { LocDate: null, Next_Pmt_Due_Date: null, County: null, point: null };
  await sync([row('NV1', known), ...twenty(4)]);
  const before = await snapshot();
  const r = await sync([row('NV1', lost), ...twenty(4)]);
  assert.deepEqual([r.new, r.changed, r.closed, r.sections.moved], [0, 0, 0, 0]);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(
    await rows(
      `SELECT h.location_date::text AS located, h.next_payment_due::text AS due, h.county, ST_X(s.geom) AS lon
         FROM claims.claim_holder h JOIN claims.claim_section s USING (serial_number) WHERE h.serial_number = 'NV1'`
    ),
    [{ located: '1996-05-10', due: '2027-09-01', county: 'HUMBOLDT', lon: -117.58 }]
  );
  // A new value still replaces the old one.
  const changed = await sync([row('NV1', { ...lost, County: 'ELKO', point: at(-117.6, 41.9) }), ...twenty(4)], { date: '2026-12-31' });
  assert.deepEqual([changed.changed, changed.sections.moved], [1, 1]);
  assert.deepEqual(
    await rows("SELECT location_date::text AS located, county FROM claims.claim_holder WHERE serial_number = 'NV1'"),
    [{ located: '1996-05-10', county: 'ELKO' }]
  );
});

test('quarters are read from descriptions with sizes and spaces', () => {
  const cases = {
    'S2 NW4 NE4': ['NE'], 'W2 SE4 SW4': ['SW'], 'W2 NE SE': ['SE'], NE4: ['NE'], 'NE1/4': ['NE'],
    W2SW4NW4: ['NW'], N2N2: ['NE', 'NW'], S2N2: ['NE', 'NW'], 'E1/2': ['NE', 'SE'], 'SE SW': ['SW', 'SE'],
    WNENE: ['NE'], WWSE: ['SE'], 'NWSW SWSW': ['SW'], 'S2 NW4 NE4, SW': ['NE', 'SW'], 'Lot 2 NE': ['NE'],
    NEW: [], N: [], 'LOT 1 S': [], 'Government Lots 3 and 4': [], SEE: [],
  };
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(quartersOf(text), expected, text);
});

test('a run that could not read every row ends no holder and no section', async () => {
  await sync(twenty(300));
  const r = await sync(
    [...twenty(300).slice(1), row('NV900', { Claimant: 'NEW CO', Customer_Id: '8.0' })],
    { vanished: [1], date: '2026-12-31' }
  );
  assert.equal(r.status, 'warning');
  assert.match(r.message, /1 of 301 rows changed at the source during the read, so no holder or section was ended/);
  assert.deepEqual([r.new, r.closed, r.sections.new, r.sections.ended], [1, 0, 1, 0]);
  assert.deepEqual(
    await rows("SELECT is_current AS cur, last_seen::text AS last FROM claims.claim_holder WHERE serial_number = 'NV100'"),
    [{ cur: true, last: '2026-12-24' }]
  );
  assert.deepEqual(await rows("SELECT is_current AS cur FROM claims.claim_section WHERE serial_number = 'NV100'"), [{ cur: true }]);
  // The next complete read ends what is really gone.
  const full = await sync([...twenty(300).slice(1), row('NV900', { Claimant: 'NEW CO', Customer_Id: '8.0' })], { date: '2027-01-07' });
  assert.deepEqual([full.closed, full.sections.ended], [1, 1]);
});

test('name suffixes joined by AND or spelled out are removed, and stored names follow', async () => {
  assert.equal(normalizeName('W W CLYDE & CO'), 'W W CLYDE');
  assert.equal(normalizeName('SMITH AND SONS & CO INC'), 'SMITH AND SONS');
  assert.equal(normalizeName('MAMMOTH PACIFIC L P'), 'MAMMOTH PACIFIC');
  assert.equal(normalizeName('BLACK ROCK L.L.C.'), 'BLACK ROCK');
  assert.equal(normalizeName('BLACK ROCK L L C'), 'BLACK ROCK');
  assert.equal(normalizeName('JONES L L P'), 'JONES');
  assert.equal(normalizeName('SAND AND GRAVEL'), 'SAND AND GRAVEL');
  assert.equal(normalizeName('ROCK AND'), 'ROCK AND');
  assert.equal(normalizeName('L P'), 'L P');
  // A claimant stored under an older rule is brought up to date when it is next listed.
  await sync([row('NV1', { Claimant: 'W W CLYDE & CO' }), row('NV2', { Claimant: 'OTHER INC', Customer_Id: '5.0' })]);
  await db.query("UPDATE claims.claimant SET name_norm = 'W W CLYDE AND' WHERE name_raw = 'W W CLYDE & CO'");
  const r = await sync([row('NV1', { Claimant: 'W W CLYDE & CO' }), row('NV2', { Claimant: 'OTHER INC', Customer_Id: '5.0' })]);
  assert.deepEqual([r.new, r.changed, r.closed], [0, 0, 0]);
  assert.deepEqual(await rows('SELECT name_norm FROM claims.claimant ORDER BY 1'), [{ name_norm: 'OTHER' }, { name_norm: 'W W CLYDE' }]);
});
