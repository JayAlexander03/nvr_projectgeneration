// Placing claims without a shape on sections, against a scratch database.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncClaimsOnGrid, sectionsDescribed } = require('../src/sync/claims-on-grid');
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
  `SELECT p.serial_number AS serial, p.section_id AS section, p.quarters, p.basis,
          round((ST_Area(p.geom) / ST_Area(s.geom))::numeric, 2)::float8 AS share
     FROM claims.claim_placement p JOIN land.section s USING (section_id) ORDER BY 1, 2`
);

test('reads the sections a land description names', () => {
  assert.deepEqual(sectionsDescribed('WY 06 0290N 0101W 032 A NE|WY 06 0290N 0101W 033 A SW,SE'), [
    { text: '06 0290N 0101W 032', quarters: ['NE'] },
    { text: '06 0290N 0101W 033', quarters: ['SW', 'SE'] },
  ]);
  assert.deepEqual(sectionsDescribed('MT 20 0010N 0120W 041 PB SE | AZ 14 0130N 0010E 030 Lot11'), [
    { text: '20 0010N 0120W 041', quarters: ['SE'] },
    { text: '14 0130N 0010E 030', quarters: [] },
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
  assert.match(r.message, /^2 of 3 open claims without a shape placed on 3 sections\. Not placed in the covered states: 1\./);
  assert.deepEqual(await placements(), [
    { serial: 'NV1', section: 'NV210260N0480E0SN010', quarters: ['NW'], basis: 'listed_section', share: 0.25 },
    { serial: 'NV1', section: 'NV210260N0480E0SN020', quarters: ['NE', 'SE'], basis: 'listed_section', share: 0.5 },
    { serial: 'NV2', section: 'NV210260N0480E0SN030', quarters: [], basis: 'listed_section', share: 1 },
  ]);
  // The north-west quarter is the north-west quarter.
  const [nw] = await rows(
    `SELECT ST_XMax(p.geom) < ST_X(ST_Centroid(s.geom)) + 1e-9 AS west, ST_YMin(p.geom) > ST_Y(ST_Centroid(s.geom)) - 1e-9 AS north
       FROM claims.claim_placement p JOIN land.section s USING (section_id) WHERE p.serial_number = 'NV1' AND p.quarters = '{NW}'`
  );
  assert.deepEqual(nw, { west: true, north: true });
});

test("BLM's land description is used only when no listing names the claim", async () => {
  await township('NV210260N0480E0', -117, 39, [1, 2]);
  await claim('NV1', { description: 'NV 21 0260N 0480E 001 A NE|NV 21 0260N 0480E 002 A ALL' });
  await claim('NV2', { description: 'NV 21 0260N 0480E 001 A NE' });
  await listed('NV2', '21 0260N 0480E 002', { quarters: ['SW'] });
  await syncClaimsOnGrid(db);
  assert.deepEqual(await placements(), [
    { serial: 'NV1', section: 'NV210260N0480E0SN010', quarters: ['NE'], basis: 'land_description', share: 0.25 },
    { serial: 'NV1', section: 'NV210260N0480E0SN020', quarters: [], basis: 'land_description', share: 1 },
    { serial: 'NV2', section: 'NV210260N0480E0SN020', quarters: ['SW'], basis: 'listed_section', share: 0.25 },
  ]);
});

test("a township or range may be written as a plain number, and must lie in the claim's state", async () => {
  await township('WY060290N1010W0', -109, 42.5, [32]); // range 101 West, Wyoming
  await township('CO060290N0101W0', -105, 40, [32]);   // range 10 1/4 West: the standard reading of the same text
  await township('AZ140130N0100E0', -111, 34, [30]);   // range 10 East
  await township('AZ140130N0010E0', -112, 34, [30]);   // range 1 East
  await township('CA210340N0110W0', -123, 40.8, [5]);  // township 34 North, range 11 West
  await claim('WY1', { description: 'WY 06 0290N 0100W 032 A NE' }); // no range 10 or 100 is loaded
  await claim('WY2', { description: 'WY 06 0290N 0101W 032 A NE' }); // the standard reading lies in Colorado
  await claim('AZ1', { description: 'AZ 14 0130N 0010E 030 A NE' }); // standard reading wins
  await claim('CA1'); // both numbers plain
  await listed('CA1', '21 0034N 0011W 005', { quarters: ['SE'] });
  await claim('NV1'); // a plain reading that lands in another state is not taken
  await listed('NV1', '21 0034N 0011W 005', { quarters: ['SE'] });
  await syncClaimsOnGrid(db);
  assert.deepEqual((await placements()).map((p) => [p.serial, p.section]), [
    ['AZ1', 'AZ140130N0010E0SN300'],
    ['CA1', 'CA210340N0110W0SN050'],
    ['WY2', 'WY060290N1010W0SN320'],
  ]);
});

test("the listing's point places a claim whose text finds no section, inside its state", async () => {
  await township('NV210260N0480E0', -117, 39, [1]);
  await township('UT260010N0010W0', -113, 39, [1]);
  await claim('NV1');
  await listed('NV1', '21 0990N 0990E 001', { quarters: ['NE'], point: [-116.995, 39.005] });
  await claim('NV2'); // the point lies in Utah
  await listed('NV2', '21 0990N 0990E 001', { quarters: ['NE'], point: [-112.995, 39.005] });
  await claim('NV3'); // no meridian in the text, and no point
  await listed('NV3', '0260N 0480E 001');
  await syncClaimsOnGrid(db);
  assert.deepEqual(await placements(), [
    { serial: 'NV1', section: 'NV210260N0480E0SN010', quarters: ['NE'], basis: 'listed_point', share: 0.25 },
  ]);
});

test('counts open claims per township, and starts over on each run', async () => {
  await township('NV210260N0480E0', -117, 39, [1]);
  await township('NV210270N0480E0', -117, 39.1, [1]);
  await claim('NV1', { shape: true });
  await claim('NV2', { shape: true });
  await claim('NV3', { shape: true, open: false });
  await claim('NV4');
  await listed('NV4', '21 0270N 0480E 001', { quarters: ['NE'] });
  await listed('NV4', '21 0260N 0480E 001', { quarters: ['SE'] });
  await syncClaimsOnGrid(db);
  const counts = () => rows('SELECT plss_id AS id, open_claims AS open, placed_claims AS placed FROM claims.township_claims ORDER BY 1');
  assert.deepEqual(await counts(), [
    { id: 'NV210260N0480E0', open: 3, placed: 1 },
    { id: 'NV210270N0480E0', open: 1, placed: 1 },
  ]);

  // The claim gains a shape: its placement goes.
  await db.query("UPDATE claims.claim SET geom = ST_Multi(ST_MakeEnvelope(-117, 39.1, -116.995, 39.105, 4326)) WHERE serial_number = 'NV4'");
  const r = await syncClaimsOnGrid(db);
  assert.match(r.message, /^0 of 0 open claims/);
  assert.deepEqual(await placements(), []);
  assert.deepEqual(await counts(), [
    { id: 'NV210260N0480E0', open: 2, placed: 0 },
    { id: 'NV210270N0480E0', open: 1, placed: 0 },
  ]);
});

test('waits for the grid', async () => {
  await claim('NV1', { description: 'NV 21 0260N 0480E 001 A NE' });
  await assert.rejects(syncClaimsOnGrid(db), /the grid is not loaded yet/);
  const [run] = await rows("SELECT status FROM meta.sync_run WHERE source_code = 'claims_on_grid'");
  assert.equal(run.status, 'failed');
});
