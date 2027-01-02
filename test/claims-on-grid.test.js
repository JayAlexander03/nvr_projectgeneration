// Placing claims without a shape on sections, against a scratch database.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncClaimsOnGrid, sectionsDescribed } = require('../src/sync/claims-on-grid');
const { quartersOf } = require('../src/sync/claimants');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;

test.before(async () => {
  scratch = await createScratchDatabase('placed');
  db = await connect({ database: scratch.name });
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(async () => {
  await db.query(`TRUNCATE claims.claim, claims.claim_section, claims.claim_placement, claims.township_claims,
                  land.township, land.section, meta.sync_run CASCADE`);
});

const rows = async (sql, args) => (await db.query(sql, args)).rows;

// A township as a 0.1 degree square with its south-west corner at (x, y), and
// in it the sections asked for, each a 0.01 degree square numbered from the corner.
async function township(plssId, x, y, sections = [1]) {
  await db.query(
    `INSERT INTO land.township (plss_id, state, label, geom)
     VALUES ($1, left($1, 2), 'T', ST_Multi(ST_MakeEnvelope($2::float8, $3::float8, $2::float8 + 0.1, $3::float8 + 0.1, 4326)))`,
    [plssId, x, y]
  );
  for (const n of sections) {
    await db.query(
      `INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom)
       VALUES ($1 || 'SN' || lpad($4::int::text, 2, '0') || '0', $1, left($1, 2), lpad($4::int::text, 2, '0'), 'SN', true,
               ST_Multi(ST_MakeEnvelope($2::float8 + ($4::int - 1) * 0.01, $3::float8, $2::float8 + $4::int * 0.01, $3::float8 + 0.01, 4326)))`,
      [plssId, x, y, n]
    );
  }
}

async function claim(serial, { description = null, shape = false, open = true, state = serial.slice(0, 2) } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, disposition, is_open, geo_state, land_description, first_seen, last_seen, geom)
     VALUES ($1, 'X 1', 'Active', $2, $3, $4, '2026-12-25', '2026-12-25',
             CASE WHEN $5::boolean THEN ST_Multi(ST_MakeEnvelope(-117, 39, -116.995, 39.005, 4326)) END)`,
    [serial, open, state, description, shape]
  );
}

async function listed(serial, mtrs, { quarters = [], subdivision = quarters.join(','), point = null, current = true } = {}) {
  await db.query(
    `INSERT INTO claims.claim_section (serial_number, mtrs, subdivision, quarters, source_code, first_seen, last_seen, is_current, geom)
     VALUES ($1, $2, $3, $4, 'claims_nv', '2026-12-25', '2026-12-25', $5,
             CASE WHEN $6::float8 IS NOT NULL THEN ST_SetSRID(ST_MakePoint($6::float8, $7::float8), 4326) END)`,
    [serial, mtrs, subdivision, quarters, current, point && point[0], point && point[1]]
  );
}

const placements = () => rows(
  `SELECT p.serial_number AS serial, p.section_id AS section, p.quarters, p.basis, p.reading,
          round((ST_Area(p.geom) / ST_Area(s.geom))::numeric, 2)::float8 AS share
     FROM claims.claim_placement p JOIN land.section s USING (section_id) ORDER BY 1, 2`
);

test('reads the sections a land description names', () => {
  assert.deepEqual(sectionsDescribed('WY 06 0290N 0101W 032 A NE|WY 06 0290N 0101W 033 A SW,SE'), [
    { text: '06 0290N 0101W 032', quarters: ['NE'], pieces: ['NE'] },
    { text: '06 0290N 0101W 033', quarters: ['SW', 'SE'], pieces: ['SE', 'SW'] },
  ]);
  assert.deepEqual(sectionsDescribed('MT 20 0010N 0120W 041 PB SE | AZ 14 0130N 0010E 030 Lot11'), [
    { text: '20 0010N 0120W 041', quarters: ['SE'], pieces: ['SE'] },
    { text: '14 0130N 0010E 030', quarters: [], pieces: [] },
  ]);
  assert.deepEqual(sectionsDescribed('AZ      |AZ'), []);
  assert.deepEqual(sectionsDescribed(null), []);
});

test('places a claim on the quarters its listing names, or on the whole section', async () => {
  await township('NV210260N0480E0', -117, 39, [1, 2, 3]);
  await claim('NV1');
  await listed('NV1', '21 0260N 0480E 001', { quarters: ['NW'] });
  await listed('NV1', '21 0260N 0480E 002', { quarters: ['NE'] });
  await listed('NV1', '21 0260N 0480E 002', { quarters: ['SE'] });
  await claim('NV2');
  await listed('NV2', '21 0260N 0480E 003', { subdivision: 'Government Lot 3' });
  await listed('NV2', '21 0260N 0480E 003', { quarters: ['SW'] });
  await claim('NV3', { shape: true }); // has a shape: not placed
  await listed('NV3', '21 0260N 0480E 001', { quarters: ['NW'] });
  await claim('NV4', { open: false }); // closed: not placed
  await listed('NV4', '21 0260N 0480E 001', { quarters: ['NW'] });
  await claim('NV5'); // the listing dropped the row
  await listed('NV5', '21 0260N 0480E 001', { quarters: ['NW'], current: false });

  const r = await syncClaimsOnGrid(db);
  assert.equal(r.status, 'ok');
  assert.match(r.message, /^2 of 3 active claims without a shape placed on 3 sections\. Not placed in the covered states: 1\./);
  assert.deepEqual(await placements(), [
    { serial: 'NV1', section: 'NV210260N0480E0SN010', quarters: ['NW'], basis: 'listed_section', reading: 'as_written', share: 0.25 },
    { serial: 'NV1', section: 'NV210260N0480E0SN020', quarters: ['NE', 'SE'], basis: 'listed_section', reading: 'as_written', share: 0.5 },
    { serial: 'NV2', section: 'NV210260N0480E0SN030', quarters: [], basis: 'listed_section', reading: 'as_written', share: 1 },
  ]);
  // The north-west quarter is the north-west quarter.
  const [nw] = await rows(
    `SELECT ST_XMax(p.geom) < ST_X(ST_Centroid(s.geom)) + 1e-9 AS west, ST_YMin(p.geom) > ST_Y(ST_Centroid(s.geom)) - 1e-9 AS north
       FROM claims.claim_placement p JOIN land.section s USING (section_id) WHERE p.serial_number = 'NV1' AND p.quarters = '{NW}'`
  );
  assert.deepEqual(nw, { west: true, north: true });
});

test('a claim is drawn on the quarter-quarters named for it', async () => {
  await township('NV210260N0480E0', -117, 39, [1, 2, 3, 4, 5]);
  const on = async (serial, section, ...subdivisions) => {
    await claim(serial);
    for (const text of subdivisions) await listed(serial, '21 0260N 0480E 00' + section, { subdivision: text, quarters: quartersOf(text) });
  };
  await on('NV1', 1, 'SWNE');
  await on('NV2', 2, 'NW', 'SENW', 'NWSW'); // the whole quarter holds its own quarter-quarter
  await on('NV3', 3, 'NENE', 'NWNE', 'SENE', 'SWNE');
  await on('NV4', 4, 'SWNE', 'Government Lot 2');
  await claim('NV5', { description: 'NV 21 0260N 0480E 005 A NESE,SESE' });
  await syncClaimsOnGrid(db);
  assert.deepEqual((await rows(`SELECT p.serial_number AS serial, p.quarters, p.quarter_quarters AS fine, round((ST_Area(p.geom) / ST_Area(s.geom))::numeric, 4)::float8 AS share
                                 FROM claims.claim_placement p JOIN land.section s USING (section_id) ORDER BY 1`)), [
    { serial: 'NV1', quarters: ['NE'], fine: ['SWNE'], share: 0.0625 },
    { serial: 'NV2', quarters: ['NW', 'SW'], fine: ['NWSW'], share: 0.3125 },
    { serial: 'NV3', quarters: ['NE'], fine: [], share: 0.25 },
    { serial: 'NV4', quarters: [], fine: [], share: 1 },
    { serial: 'NV5', quarters: ['SE'], fine: ['NESE', 'SESE'], share: 0.125 },
  ]);
  // SWNE lies just north-east of the middle of the section.
  const [at] = await rows(`SELECT round(((ST_XMin(p.geom) - ST_XMin(s.geom)) / 0.01)::numeric, 3)::float8 AS x, round(((ST_YMin(p.geom) - ST_YMin(s.geom)) / 0.01)::numeric, 3)::float8 AS y
                            FROM claims.claim_placement p JOIN land.section s USING (section_id) WHERE p.serial_number = 'NV1'`);
  assert.deepEqual(at, { x: 0.5, y: 0.5 });
});

test('a half township or range may be written as a decimal', async () => {
  await township('NV210090N0372E0', -117, 39, [7]); // range 37 1/2 East
  await township('NV210202N0680E0', -115, 39, [31]); // township 20 1/2 North
  await township('NV210090N0370E0', -118, 39, [7]);
  await township('AZ140045N0100E0', -112, 34, [7]); // no such township in the real grid: as written comes first
  await township('AZ140042N0100E0', -113, 34, [7]);
  await claim('NV1');
  await listed('NV1', '21 0090N 0375E 007', { quarters: ['NW'] });
  await claim('NV2', { description: 'NV 21 0205N 0680E 031 A NE' });
  await claim('NV3');
  await listed('NV3', '21 0090N 0385E 007', { quarters: ['NW'] }); // no such half range
  await claim('AZ1');
  await listed('AZ1', '14 0045N 0100E 007', { quarters: ['NW'] });
  await claim('CO1');
  await listed('CO1', '21 0090N 0375E 007', { quarters: ['NW'] }); // another state
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => [p.serial, p.section, p.reading, p.basis]), [
    ['AZ1', 'AZ140045N0100E0SN070', 'as_written', 'listed_section'],
    ['NV1', 'NV210090N0372E0SN070', 'half_decimal', 'listed_section'],
    ['NV2', 'NV210202N0680E0SN310', 'half_decimal', 'land_description'],
  ]);
});

test("BLM's land description decides where it and the listing differ", async () => {
  await township('NV210260N0480E0', -117, 39, [1, 2, 3]);
  await claim('NV1', { description: 'NV 21 0260N 0480E 001 A NE|NV 21 0260N 0480E 002 A ALL' });
  await claim('NV2', { description: 'NV 21 0260N 0480E 001 A NE' }); // the listing adds a section: not taken
  await listed('NV2', '21 0260N 0480E 001', { quarters: ['SW'] });
  await listed('NV2', '21 0260N 0480E 002', { quarters: ['SW'] });
  await claim('NV3', { description: 'NV 21 0990N 0480E 001 A NE' }); // names no township the grid holds
  await listed('NV3', '21 0260N 0480E 003', { quarters: ['SW'] });
  await claim('NV4', { description: 'NV' }); // names no section
  await listed('NV4', '21 0260N 0480E 003', { quarters: ['SE'] });
  await syncClaimsOnGrid(db);
  assert.deepEqual(await placements(), [
    { serial: 'NV1', section: 'NV210260N0480E0SN010', quarters: ['NE'], basis: 'land_description', reading: 'as_written', share: 0.25 },
    { serial: 'NV1', section: 'NV210260N0480E0SN020', quarters: [], basis: 'land_description', reading: 'as_written', share: 1 },
    { serial: 'NV2', section: 'NV210260N0480E0SN010', quarters: ['NE'], basis: 'land_description', reading: 'as_written', share: 0.25 },
    { serial: 'NV3', section: 'NV210260N0480E0SN030', quarters: ['SW'], basis: 'listed_section', reading: 'as_written', share: 0.25 },
    { serial: 'NV4', section: 'NV210260N0480E0SN030', quarters: ['SE'], basis: 'listed_section', reading: 'as_written', share: 0.25 },
  ]);
});

test("a township or range may be written as a plain number, and must lie in the claim's state", async () => {
  await township('WY060290N1010W0', -109, 42.5, [32]); // range 101 West, Wyoming
  await township('CO060290N0101W0', -105, 40, [32]);   // range 10 1/4 West: the same text as written, in Colorado
  await township('AZ140130N0100E0', -111, 34, [30]);   // range 10 East
  await township('AZ140130N0010E0', -112, 34, [30]);   // range 1 East
  await township('CA210340N0110W0', -123, 40.8, [5]);  // township 34 North, range 11 West
  await claim('WY1', { description: 'WY 06 0290N 0100W 032 A NE' }); // no range 10 or 100 is loaded
  await claim('WY2', { description: 'WY 06 0290N 0101W 032 A NE' });
  await claim('AZ1', { description: 'AZ 14 0130N 0010E 030 A NE' }); // exists as written
  await claim('CA1'); // both numbers plain
  await listed('CA1', '21 0034N 0011W 005', { quarters: ['SE'] });
  await claim('NV1'); // a plain reading that lands in another state is not taken
  await listed('NV1', '21 0034N 0011W 005', { quarters: ['SE'] });
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => [p.serial, p.section, p.basis, p.reading]), [
    ['AZ1', 'AZ140130N0010E0SN300', 'land_description', 'as_written'],
    ['CA1', 'CA210340N0110W0SN050', 'listed_section', 'plain_number'],
    ['WY2', 'WY060290N1010W0SN320', 'land_description', 'plain_number'],
  ]);
});

test('the township is decided before the section', async () => {
  await township('CA270010S0120E0', -116, 33, [1]);    // township 1 South as written: no section 23
  await township('CA270100S0120E0', -116, 32, [23]);   // township 10 South has one, 100 km away
  await township('CA270100S1200E0', -110, 32, [5]);    // township 10 South, range 120 East: a second plain reading
  await township('CA270020S0120E0', -116, 31, [5]);
  await township('CA270200S0120E0', -116, 30, [5]);
  await township('CA270020S1200E0', -110, 30, [6]);
  await claim('CA1', { description: 'CA 27 0010S 0120E 023 A NE' }); // not moved to township 10
  await claim('CA2', { description: 'CA 27 0030S 0120E 005 A NE' }); // names no township held
  await claim('CA3', { description: 'CA 27 0020S 0120E 005 A NE' }); // as written wins over plain
  await claim('CA4', { description: 'CA 27 0010S 0120E 001 A NE' });
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => [p.serial, p.section, p.reading]), [
    ['CA3', 'CA270020S0120E0SN050', 'as_written'],
    ['CA4', 'CA270010S0120E0SN010', 'as_written'],
  ]);

  // Two plain readings, none as written: neither is taken.
  await db.query("DELETE FROM land.section WHERE plss_id = 'CA270010S0120E0'; DELETE FROM land.township WHERE plss_id = 'CA270010S0120E0'");
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => p.serial), ['CA3']);
  // One plain reading: taken.
  await db.query("DELETE FROM land.section WHERE plss_id = 'CA270100S1200E0'; DELETE FROM land.township WHERE plss_id = 'CA270100S1200E0'");
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => [p.serial, p.section, p.reading]), [
    ['CA1', 'CA270100S0120E0SN230', 'plain_number'],
    ['CA3', 'CA270020S0120E0SN050', 'as_written'],
  ]);
});

test('a claim takes its sections from one source, the surest that finds any', async () => {
  await township('NV210260N0480E0', -117, 39, [1, 2]); // '0026N 0048E' is its plain writing
  await claim('NV1', { description: 'NV 21 0026N 0048E 001 A NE' }); // the listing as written comes before a plain description
  await listed('NV1', '21 0260N 0480E 002', { quarters: ['SW'] });
  await claim('NV2', { description: 'NV 21 0026N 0048E 001 A NE' }); // a plain description before a plain listing
  await listed('NV2', '21 0026N 0048E 002', { quarters: ['SW'] });
  await claim('NV3', { description: 'NV 21 0260N 0480E 001 A NE' }); // the description found a section: no point is used
  await listed('NV3', '21 0990N 0990E 001', { quarters: ['SE'], point: [-116.985, 39.005] });
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => [p.serial, p.section.slice(-5), p.quarters, p.basis, p.reading]), [
    ['NV1', 'SN020', ['SW'], 'listed_section', 'as_written'],
    ['NV2', 'SN010', ['NE'], 'land_description', 'plain_number'],
    ['NV3', 'SN010', ['NE'], 'land_description', 'as_written'],
  ]);
});

test('what a reading may not do', async () => {
  await township('NV210100N0480E0', -117, 39, [1, 23]);
  await township('UT210100N0480E0', -113, 39, [1]);      // the same meridian, township and range in another state
  await township('NV210010N0120E0', -116, 39, []);       // held, but not divided into sections
  await township('NV210100N0120E0', -116, 38, [5]);
  await township('WA330210N0170E0', -120, 47, [15]);
  await township('MT200040S0220W0', -114, 45, [3]);
  await claim('NV1'); // only a number with a leading zero can be a plain number
  await listed('NV1', '21 1010N 0480E 001');
  await claim('NV2', { description: 'NV 21 0010N 0120E 005 A NE' }); // its township is held, so it is not read as township 10
  await claim('NV3', { description: 'NV 21 0100N 0480E 923 A NE' }); // no section 923, and not section 23
  await claim('NV4', { description: 'NV 21 0100N 0480E 001 A NE' }); // on Nevada's section only
  await claim('OR1'); // Oregon's office files Washington's claims
  await listed('OR1', '33 0210N 0170E 015');
  await claim('MT1', { state: 'ID' }); // the state of its serial number counts too
  await listed('MT1', '20 0040S 0220W 003');
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => [p.serial, p.section]), [
    ['MT1', 'MT200040S0220W0SN030'],
    ['NV4', 'NV210100N0480E0SN010'],
    ['OR1', 'WA330210N0170E0SN150'],
  ]);
});

test("the listing's point places a claim only when its text finds nothing, inside its state", async () => {
  await township('NV210260N0480E0', -117, 39, [1, 2]);
  await township('UT260010N0010W0', -113, 39, [1]);
  await claim('NV1');
  await listed('NV1', '21 0990N 0990E 001', { quarters: ['NE'], point: [-116.995, 39.005] });
  await claim('NV2'); // the point lies in Utah
  await listed('NV2', '21 0990N 0990E 001', { quarters: ['NE'], point: [-112.995, 39.005] });
  await claim('NV3'); // no meridian in the text, and no point
  await listed('NV3', '0260N 0480E 001');
  await claim('NV4'); // one row's text finds a section: the other row's point is not used
  await listed('NV4', '21 0260N 0480E 002', { quarters: ['SW'] });
  await listed('NV4', '21 0990N 0990E 001', { quarters: ['NE'], point: [-116.995, 39.005] });
  await syncClaimsOnGrid(db);
  assert.deepEqual(await placements(), [
    { serial: 'NV1', section: 'NV210260N0480E0SN010', quarters: ['NE'], basis: 'listed_point', reading: null, share: 0.25 },
    { serial: 'NV4', section: 'NV210260N0480E0SN020', quarters: ['SW'], basis: 'listed_section', reading: 'as_written', share: 0.25 },
  ]);
});

test('counts active claims per township, and starts over on each run', async () => {
  await township('NV210260N0480E0', -117, 39, [1]);
  await township('NV210270N0480E0', -117, 39.1, [1, 2]);
  await claim('NV1', { shape: true });
  await claim('NV2', { shape: true });
  await claim('NV3', { shape: true, open: false });
  await claim('NV4');
  await listed('NV4', '21 0270N 0480E 001', { quarters: ['NE'] });
  await listed('NV4', '21 0260N 0480E 001', { quarters: ['SE'] });
  await claim('NV5');
  await listed('NV5', '21 0260N 0480E 001', { quarters: ['SE'] });
  await listed('NV5', '21 0270N 0480E 001', { quarters: ['NE'] });
  await listed('NV5', '21 0270N 0480E 002', { quarters: ['NE'] });
  await syncClaimsOnGrid(db);
  const counts = () => rows('SELECT plss_id AS id, open_claims AS open, placed_claims AS placed FROM claims.township_claims ORDER BY 1');
  assert.deepEqual(await counts(), [
    { id: 'NV210260N0480E0', open: 4, placed: 2 },
    { id: 'NV210270N0480E0', open: 2, placed: 2 },
  ]);
  // Each active claim has one township: a claim placed in two is given the one
  // holding more of its sections, and between equals the first.
  const townships = () => rows('SELECT serial_number AS s, plss_id AS id, is_placed AS placed FROM claims.claim_township ORDER BY 1');
  assert.deepEqual(await townships(), [
    { s: 'NV1', id: 'NV210260N0480E0', placed: false },
    { s: 'NV2', id: 'NV210260N0480E0', placed: false },
    { s: 'NV4', id: 'NV210260N0480E0', placed: true },
    { s: 'NV5', id: 'NV210270N0480E0', placed: true },
  ]);
  await db.query("DELETE FROM claims.claim_section WHERE serial_number = 'NV5'");
  await db.query("DELETE FROM claims.claim WHERE serial_number = 'NV5'");

  // The claim gains a shape: its placement goes.
  await db.query("UPDATE claims.claim SET geom = ST_Multi(ST_MakeEnvelope(-117, 39.1, -116.995, 39.105, 4326)) WHERE serial_number = 'NV4'");
  const r = await syncClaimsOnGrid(db);
  assert.match(r.message, /^0 of 0 active claims/);
  assert.deepEqual(await placements(), []);
  assert.deepEqual(await counts(), [
    { id: 'NV210260N0480E0', open: 2, placed: 0 },
    { id: 'NV210270N0480E0', open: 1, placed: 0 },
  ]);
  assert.deepEqual((await townships())[2], { s: 'NV4', id: 'NV210270N0480E0', placed: false });
});

test('a claim whose text names a section its shape does not reach is listed there, and only there', async () => {
  // Sections 1 to 5 side by side, each about 860 m wide; every shape lies in section 1.
  await township('NV210260N0480E0', -117, 39, [1, 2, 3, 5]);
  const text = (...sections) => sections.map((n) => 'NV 21 0260N 0480E 00' + n + ' A NE').join('|');
  await claim('NV1', { shape: true, description: text(1) });
  await claim('NV2', { shape: true, description: text(2) }); // 430 m away
  await claim('NV3', { shape: true, description: text(1, 3) + '|' + text(3) });
  await claim('NV4', { shape: true, description: text(4) }); // not on the grid
  await claim('NV5', { shape: true, open: false, description: text(3) });
  await claim('NV6', { description: text(5) }); // without a shape it is placed there instead
  await claim('NV7', { shape: true, description: 'NV 21 0260N 0480E 903 A NE' }); // no section has that number
  await claim('UT8', { shape: true, description: text(3) }); // another state's grid
  await claim('NV9', { shape: true });
  // Another piece of section 3, where the shapes are: a claim naming section 3 lies on it, so NV3 is warned of only without it.
  const piece = "INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom) SELECT 'NV210260N0480E0UP030', plss_id, state, label, 'UP', false, (SELECT geom FROM land.section WHERE right(section_id, 5) = 'SN010') FROM land.section WHERE right(section_id, 5) = 'SN030'";
  await db.query(piece);
  assert.match((await syncClaimsOnGrid(db)).message, /shape lies elsewhere: 1\.$/);
  await db.query("DELETE FROM land.section WHERE division_type = 'UP'");
  const r = await syncClaimsOnGrid(db);
  assert.match(r.message, /shape lies elsewhere: 2\.$/);
  const named = async () => rows('SELECT serial_number AS serial, right(section_id, 3) AS section, round(metres::numeric, -1)::int AS metres FROM claims.claim_named_section ORDER BY 1');
  assert.deepEqual(await named(), [{ serial: 'NV2', section: '020', metres: 430 }, { serial: 'NV3', section: '030', metres: 1300 }]);
  // BLM puts the text right, and the warning goes.
  await db.query("UPDATE claims.claim SET land_description = $1 WHERE serial_number = 'NV2'", [text(1)]);
  await syncClaimsOnGrid(db);
  assert.deepEqual((await named()).map((n) => n.serial), ['NV3']);
});

test('waits for the grid', async () => {
  await claim('NV1', { description: 'NV 21 0260N 0480E 001 A NE' });
  await assert.rejects(syncClaimsOnGrid(db), /the grid is not loaded yet/);
  const [run] = await rows("SELECT status FROM meta.sync_run WHERE source_code = 'claims_on_grid'");
  assert.equal(run.status, 'failed');
});
