// Closed claims by company: read whole or not at all, placed by section, given to the last holder known, and never counted as active.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { readLargest, pastOf, readPastSetup } = require('../src/past');
const { syncPastClaims, syncPastGround } = require('../src/sync/past-claims');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let db;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const ms = (day) => Date.parse(day + 'T08:00:00Z');
const A = 'NV210100N0200E0SN010'; // section 1
const B = 'NV210100N0200E0SN020';
const HALF = 'NV210102N0200E0SN010';
test.before(async () => {
  scratch = await createScratchDatabase('past');
  pool = createPool({ database: scratch.name });
  db = await pool.connect();
  const box = (x, y, w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + w}, 4326))`;
  // The grid's own ids: state, meridian, township, range, then the section number at the 18th letter.
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('NV210100N0200E0', 'NV', '10N 20E', ${box(-117, 38, 0.12)}), ('NV210102N0200E0', 'NV', '10.5N 20E', ${box(-117, 38.2, 0.12)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES
    ('${A}', 'NV210100N0200E0', 'NV', '01', ${box(-117, 38, 0.02)}), ('${B}', 'NV210100N0200E0', 'NV', '02', ${box(-116.98, 38, 0.02)}), ('${HALF}', 'NV210102N0200E0', 'NV', '01', ${box(-117, 38.2, 0.02)})`);
});
test.after(async () => {
  db?.release();
  await pool?.end();
  await scratch?.drop();
});

let id = 0;
const row = (Serial_Number, Claimant, { mtrs = '21 0100N 0200E 001', part = 'NE', closed = null, state = closed ? 'CLOSED' : 'ACTIVE', name = 'AB ' + id, point = [-110, 38], office = 'NV' } = {}) => ({
  id: (id += 1), properties: { Serial_Number, AdminState: office, Claimant, MTRS: mtrs, Subdivision: part, Case_Disposition: state, Claim_Name: name, Claim_Type: 'LODE CLAIM', Location_Date: ms('2001-02-03'), Closed_Date: closed ? ms(closed) : null },
  geometry: { type: 'Point', coordinates: point } });
const FIELDS = ['OBJECTID', 'Serial_Number', 'AdminState', 'Case_Disposition', 'Claim_Name', 'Claim_Type', 'MTRS', 'Subdivision', 'Claimant', 'Location_Date', 'Closed_Date'];
const serve = (list, { count = list.length, partial = false } = {}) => ({
  describe: async () => ({ fields: FIELDS.map((name) => ({ name })), objectIdField: 'OBJECTID', editingInfo: { dataLastEditDate: ms('2025-03-31') } }),
  count: async () => count,
  features: async (url, { where }) => {
    const [from, to] = where.match(/\d+/g).map(Number);
    return { partial, features: list.filter((r) => r.id >= from && r.id < to) };
  },
});
const five = (start, holder, more) => Array.from({ length: 5 }, (x, i) => row('NV' + (start + i), holder, more));

const records = [
  ...five(100, 'BIG GOLD INC', { closed: '2024-09-01' }), row('NV100', 'BIG GOLD INC', { closed: '2024-09-01', mtrs: '21 0100N 0200E 002', part: 'NW' }), // one claim on two sections
  ...five(200, 'BIG GOLD, INC.', { closed: '1990-09-01', part: 'SW' }),
  row('NV300', 'XXXXXXXXXX', { closed: '2020-01-01', part: 'SE' }), row('NV301', null, { closed: '2019-01-01', part: '' }),
  row('NV400', 'OLD OWNER LLC'), row('NV401', 'OLD OWNER LLC'), row('NV402', 'OLD OWNER LLC'), row('NV403', 'BIG GOLD INC', { closed: '2010-01-01' }),
  row('NV500', 'HALF CO', { closed: '2015-01-01', mtrs: '21 0105N 0200E 001' }), row('NV501', 'POINT CO', { closed: '2015-01-01', mtrs: '21 0990N 0200E 001', point: [-116.97, 38.01] }), row('NV502', 'LOST CO', { closed: '2015-01-01', mtrs: '21 0990N 0200E 002' }),
  row('NV503', 'NO DAY CO', { state: 'CLOSED' }),
];

test('a copy that is short, or cut, changes nothing', async () => {
  await assert.rejects(syncPastClaims(db, serve(records, { count: records.length + 1 })), /stopped: .* records were read/);
  await assert.rejects(syncPastClaims(db, serve(records, { partial: true })), /cut a page short/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM claims.past_claim'))[0].n, 0);
  await assert.rejects(syncPastGround(db), /not loaded yet/);
  assert.equal((await readPastSetup(db)).built, false);
});

test('the records are kept once each, by holder and by section', async () => {
  const done = await syncPastClaims(db, serve(records));
  assert.equal(done.status, 'ok');
  assert.deepEqual(await rows("SELECT name FROM claims.past_party WHERE name_norm = 'BIG GOLD'"), [{ name: 'BIG GOLD INC' }], 'two spellings, one holder');
  assert.deepEqual(await rows("SELECT section_id, quarters FROM claims.past_place JOIN claims.past_claim ON id = claim_id WHERE serial = 'NV100' ORDER BY 1"), [{ section_id: A, quarters: 1 }, { section_id: B, quarters: 2 }]);
  const where = Object.fromEntries((await rows("SELECT serial, section_id, quarters FROM claims.past_claim LEFT JOIN claims.past_place ON id = claim_id WHERE serial IN ('NV301', 'NV500', 'NV501', 'NV502')")).map((r) => [r.serial, r.section_id && [r.section_id, r.quarters]]));
  assert.deepEqual(where, { NV301: [A, 15], NV500: [HALF, 1], NV501: [B, 1], NV502: null }, 'no quarter: the whole section; a decimal half; the point; nowhere');
  assert.deepEqual(await rows("SELECT serial FROM claims.past_claim WHERE party_id IS NULL ORDER BY 1"), [{ serial: 'NV300' }, { serial: 'NV301' }]);
});

test('the ground goes to the last holder known, and active claims are left out', async () => {
  await db.query(`INSERT INTO claims.company (id, name, website) VALUES (7, 'Big Gold Corporation', 'https://big.test')`);
  await db.query(`INSERT INTO claims.claimant (id, name_raw, name_norm, company_id, company_basis) VALUES (1, 'BIG GOLD INC', 'BIG GOLD', 7, 'owner'), (2, 'NEW OWNER LLC', 'NEW OWNER', NULL, NULL)`);
  await db.query(`INSERT INTO claims.claim (serial_number, is_open, disposition, first_seen, last_seen) VALUES ('NV400', true, 'ACTIVE', '2025-12-24', '2026-12-24'), ('NV403', true, 'ACTIVE', '2025-12-24', '2026-12-24')`);
  await db.query(`INSERT INTO claims.closed_claim (serial_number, closed_about, closed_basis, land_description, first_seen, last_seen, is_listed) VALUES ('NV401', '2026-02-01', 'blm_modified', NULL, '2026-02-01', '2026-12-24', true), ('NV900', '2026-03-01', 'blm_modified', 'NV 21 0100N 0200E 002 A SE', '2026-03-01', '2026-12-24', true)`);
  await db.query(`INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, first_seen, last_seen, is_current) VALUES ('NV401', 2, 'source', '2025-12-24', '2026-01-15', false), ('NV900', 1, 'source', '2025-12-24', '2026-01-15', false)`);
  const done = await syncPastGround(db);
  assert.equal(done.status, 'ok');
  const here = await pastOf(db, A);
  const of = (name) => here.holders.find((h) => h.name === name);
  assert.deepEqual([of('NEW OWNER LLC').closed, of('NEW OWNER LLC').isLoose, of('NEW OWNER LLC').known], ['2026-02-01', false, true], 'a later listing counts before March 2025');
  assert.deepEqual([of('OLD OWNER LLC').claims, of('OLD OWNER LLC').isLoose, of('OLD OWNER LLC').known], [1, true, false], 'NV400 is active; NV402 closed between the two sources');
  assert.deepEqual([of('Big Gold Corporation').claims, of('Big Gold Corporation').closed, of('Big Gold Corporation').website], [10, '2024-09-01', 'https://big.test'], 'NV403 was opened again');
  assert.deepEqual([of(null).claims, of(null).closed], [2, '2020-01-01']);
  assert.deepEqual([here.holders.at(-1).name, here.holders.at(-1).closed], ['NO DAY CO', null], 'without a day: told, and last');
  assert.deepEqual(here.holders.map((h) => h.name).filter((n) => /LISTED|SEEN/.test(n)), []);
  assert.match(done.message, /1 closed between September 2024 and January 2026, day not known\. 1 have no closing date/);
  assert.equal((await readPastSetup(db)).gap, 'September 2024 to January 2026');
  assert.deepEqual((await pastOf(db, B)).holders.map((h) => [h.name, h.claims, h.closed]), [['Big Gold Corporation', 2, '2026-03-01'], ['POINT CO', 1, '2015-01-01']]);
});

test('the map: quarters by their last closing, townships by number, and the largest holders in view', async () => {
  const cells = Object.fromEntries((await rows("SELECT quarter, to_char(named, 'YYYY') AS named, to_char(hidden, 'YYYY') AS hidden, round((ST_Area(geom) * 1e4)::numeric, 2)::float8 AS size FROM app.past_cell WHERE section_id = $1", [A])).map((c) => [c.quarter, [c.named, c.hidden, c.size]]));
  assert.deepEqual(cells, { 1: ['2026', '2019', 1], 2: [null, '2019', 1], 4: ['1990', '2019', 1], 8: [null, '2020', 1] });
  assert.deepEqual((await rows("SELECT named, hidden FROM app.past_township WHERE plss_id = 'NV210100N0200E0'"))[0], { named: [8, 8, 9, 14], hidden: [0, 2, 2, 2] });
  const largest = (years, box = '-118,37,-116,39') => readLargest(db, { years, box });
  const all = await largest(0);
  assert.deepEqual(all.parties.map((p) => [p.name, p.companyId, p.claims, p.groups.length]), [['Big Gold Corporation', 7, 11, 1]], 'groups under five claims have no outline');
  assert.equal((await largest(5)).parties[0].claims, 6, 'those of 1990 are left out');
  assert.equal(all.parties[0].groups[0].geometry.type, 'MultiPolygon');
  assert.deepEqual((await largest(0, '-110,37,-109,39')).parties, []);
  for (const bad of [{ years: 7, box: '-118,37,-116,39' }, { box: '-118,37,-116,39' }, { years: 5, box: '1,2,3' }, { years: 5, box: '3,2,1,4' }, { years: 5 }]) await assert.rejects(readLargest(db, bad), { status: 400 });
});

test('worked out again, nothing is doubled', async () => {
  const counts = () => rows('SELECT (SELECT count(*) FROM app.past_cell)::int AS cells, (SELECT count(*) FROM app.past_holding)::int AS holdings, (SELECT count(*) FROM app.past_group)::int AS groups');
  const before = await counts();
  await syncPastGround(db);
  assert.deepEqual(await counts(), before);
});

test('along a state line a claim goes to the section of its own state, and to the one at its point', async () => {
  const box = (x, y) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + 0.02}, ${y + 0.02}, 4326))`;
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('CA210100N0200E0SN010', 'CA210100N0200E0', 'CA', '01', ${box(-117.1, 38)}),
    ('NV210990N0200E0SN050', 'NV210990N0200E0', 'NV', '05', ${box(-117, 38.5)}), ('NV210990N0200E1SN050', 'NV210990N0200E0', 'NV', '05', ${box(-116.8, 38.5)})`);
  await syncPastClaims(db, serve([row('NV1', 'A CO', { closed: '2020-01-01' }), row('CA1', 'A CO', { closed: '2020-01-01', office: 'CA' }), row('OR1', 'A CO', { closed: '2020-01-01', office: 'OR', mtrs: '21 0990N 0200E 005', point: [-116.79, 38.51] })]
    .map((r, i) => ({ ...r, id: i + 1 }))));
  assert.deepEqual(await rows('SELECT serial, section_id FROM claims.past_claim JOIN claims.past_place ON id = claim_id ORDER BY 1'),
    [{ serial: 'CA1', section_id: 'CA210100N0200E0SN010' }, { serial: 'NV1', section_id: A }, { serial: 'OR1', section_id: 'NV210990N0200E1SN050' }]);
});

test('read again with other names, the ground on the map keeps its holders', async () => {
  const before = (await pastOf(db, B)).holders.map((h) => h.name);
  await syncPastClaims(db, serve([row('NV2', 'AAA FIRST CO', { closed: '2020-01-01' })].map((r) => ({ ...r, id: 1 }))));
  assert.deepEqual((await pastOf(db, B)).holders.map((h) => h.name), before);
});

test('a claim still in a listing is active, and one the app saw closing has that day', async () => {
  await syncPastClaims(db, serve(['NV700', 'NV701', 'NV702'].map((serial, i) => ({ ...row(serial, 'LAST CO'), id: i + 1 }))));
  await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, first_seen, last_seen, is_current) VALUES ('NV700', 2, 'source', '2025-12-24', '2026-12-24', true)");
  await db.query("INSERT INTO claims.claim (serial_number, is_open, disposition, first_seen, last_seen, closed_seen) VALUES ('NV701', false, 'ACTIVE', '2025-12-24', '2026-12-17', '2026-12-24')");
  const done = await syncPastGround(db);
  assert.match(done.message, /1 in neither list of BLM are still in a claim listing/);
  assert.deepEqual((await rows("SELECT claims, to_char(closed, 'YYYY-MM-DD') AS closed, is_loose FROM app.past_holding JOIN claims.past_party ON id = party_id WHERE name = 'LAST CO'")), [{ claims: 2, closed: '2026-12-24', is_loose: false }]);
});

test('the list in view names only holders with ground in view, and labels lie on their ground', async () => {
  const bent = "ST_GeomFromText('MULTIPOLYGON(((-100 40, -99 40, -99 40.1, -99.9 40.1, -99.9 41, -100 41, -100 40)))', 4326)";
  await db.query(`INSERT INTO app.past_group (years, party_id, claims, middle, geom) SELECT 5, min(id), 9, ST_SetSRID(ST_MakePoint(-99.95, 40.9), 4326), ${bent} FROM claims.past_party`);
  assert.equal((await readLargest(db, { years: 5, box: '-99.5,40.5,-99.2,40.8' })).total, 0, 'only its bounding box is in view');
  const [lon, lat] = (await readLargest(db, { years: 5, box: '-99.5,40.05,-99.2,40.8' })).parties[0].groups[0].label;
  assert.ok(lon > -99.5 && lon < -99.2 && lat >= 40.05 && lat <= 40.1, 'on its ground, in view');
});

test('every sentence of both reports is routine to Data health', () => {
  const { isRoutine } = require('../src/health');
  assert.ok(isRoutine('4,167,940 claims, 3,647,557 of them closed by 2025-03-31. 83,545 name no section of the covered states.'));
  assert.ok(isRoutine('3,703,122 closed claims, 2,488,870 with a holder named, in 46,208 outlines. 5,384 closed between March 2025 and December 2025, day not known. 3,000 have no closing date and are in the reports only. 860 in neither list of BLM are still in a claim listing and count as active. 100,648 could not be placed.'));
});
