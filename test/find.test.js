// The search box: coordinates, the ways a place is written, and names of towns, mines, companies and claims.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { parsePlace, stateAtEnd } = require('../src/find-place');
const { serialsOf } = require('../src/explorer');
const { syncPlaceNames } = require('../src/sync/place-names');
const { createScratchDatabase } = require('./helpers/scratch-database');
const { zipOf } = require('./helpers/zip');

let scratch;
let pool;
let db;
let server;
let base;

test.before(async () => {
  scratch = await createScratchDatabase('find');
  pool = createPool({ database: scratch.name });
  db = await pool.connect();
  server = createApp({ db: pool, sync: { running: false, lastError: null, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  await db.query("UPDATE meta.setting SET value = 'NV,CA' WHERE key = 'states'");
  const square = (x, y, w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + w}, 4326))`;
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ${square(-120, 35, 6)}), ('CA', 'California', ${square(-126, 35, 6)})`);
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('NV210330N0530E0', 'NV', '33N 53E', ${square(-116.1, 40.7, 0.1)})`);
  // A mile square, and one too small to have quarters.
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom) VALUES
    ('NV210330N0530E0SN210', 'NV210330N0530E0', 'NV', '21', 'SN', true, ST_Multi(ST_MakeEnvelope(-116.02, 40.72, -116.001, 40.7345, 4326))),
    ('NV210330N0530E0SN060', 'NV210330N0530E0', 'NV', '06', 'SN', true, ${square(-116.09, 40.72, 0.004)})`);
});
test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  if (db) db.release();
  if (pool) await pool.end();
  await scratch.drop();
});

const find = async (q, at = '&lon=-117&lat=39') => (await fetch(base + '/api/explorer/find?q=' + encodeURIComponent(q) + at)).json();

test('coordinates as people write them', async () => {
  const { readCoordinates } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(__dirname, '..', 'public', 'coordinates.js'), 'utf8')));
  const at = (text) => { const c = readCoordinates(text); return c && !c.wrong ? [Number(c.lat.toFixed(4)), Number(c.lon.toFixed(4))] : c; };
  for (const text of ['40.7, -116.1', '40.7 -116.1', '40.7,116.1', '-116.1, 40.7', '40.7N 116.1W', '116.1W 40.7N', 'N40.7 W116.1', '40.7° -116.1°', '40°42\'N 116°06\'W', '40°42′00″N, 116°6′0″W',
    "40°42'0''N 116°06'0''W", 'N40 42.0 W116 6.0', '40 42 0 N 116 6 0 W', '40° 42\' 116° 6\'', 'Lat 40.7 Long -116.1', '40 deg 42 min N, 116 deg 6 min W', '40.7 North, 116.1 West', '40.7/-116.1', '40.7 −116.1', '40° 42\' 0" N 116° 6\' W', '40.7N, 116.1', '40.7, 116.1W', '(40.7, -116.1)', '40-42-00N 116-06-00W']) assert.deepEqual(at(text), [40.7, -116.1], text);
  assert.deepEqual(at('40 116'), [40, -116]);
  assert.deepEqual(at('40.7N 116W'), [40.7, -116]);
  for (const text of ['95°, 200°', '40°72\'N 116°06\'W', '40°N 116°E']) assert.deepEqual(at(text), { wrong: true }, text);
  // A township, a claim, a section and names are something else.
  for (const text of ['', '33N 53E', '40N 116W', 'T33N R53E', '10.5N 13E', 'NV 101302901', 'sec 21', '40.7', '1 2 3 4', '40.7N 116.1N', 'Bear 40 116', '40.7 - 116.1', 'NEW 40.1 116.2', '7-14', '96-13', '33 53', '40-116', '13.5N 44.5E', '40.5N 62.5W', '95, 200']) assert.equal(at(text), null, text);
});

test('the ways a section and its quarter are written', () => {
  const read = (text) => { const p = parsePlace(text); return p && [p.township, p.section, p.quarter, p.state].join(' '); };
  for (const text of ['NE quarter of section 21, T33N R53E', 'NE quarter of the section 21, T33N R53E', 'NE4 sec 21 T33N R53E', 'NE1/4 sec. 21, T33N, R53E', 'NE¼ Sec 21 T33N R53E', 'T33N R53E sec. 21 NE', 'T.33 N., R.53 E., Sec. 21, NE¼',
    'northeast quarter section 21 township 33 north range 53 east', 'R53E T33N 21 NE', 'T33N/R53E S21 NE']) assert.equal(read(text), '33N53E 21 NE ', text);
  assert.equal(read('SE quarter of section 11, T33N R53E, Nevada'), '33N53E 11 SE NV');
  assert.equal(read('T33N R53E sec 21'), '33N53E 21  ');
  // Parts that are not drawn, the forms of the meridians, and a county.
  const part = (text) => { const p = parsePlace(text); return p && [p.township, p.section, p.quarter, p.part].join(' '); };
  for (const text of ['T33N R53E N½', 'S½ T33N R53E', 'T33N R53E N 1/2', 'T33N R53E NE']) assert.equal(part(text), '33N53E   true', text);
  for (const text of ['N1/2 sec 21 T33N R53E', 'T33N R53E sec 21 S2', 'T33N R53E sec 21 lot 4', 'NE¼, SW¼ sec 21 T33N R53E', 'lots 1, 2 and 3, sec 21 T33N R53E']) assert.equal(part(text), '33N53E 21  true', text);
  for (const text of ['E½NE¼ sec 21 T33N R53E', 'sec 21 SE4NE4 T33N R53E', 'T33N R53E sec 21 SW/4 NE/4']) assert.equal(part(text), '33N53E 21 NE true', text);
  assert.deepEqual([part('T33N R53E S2'), part('33N 53E NE 4'), part('sec 21 T33N R53E, Elko County, Nevada')], ['33N53E 2  false', '33N53E 4 NE false', '33N53E 21  false']);
  for (const [text, code] of [['T4N R2E 6th P.M. sec 4', '06'], ['T4N R2W New Mexico Principal Meridian', '23'], ['T4N R2W N.M.P.M. sec 4', '23'], ['T4N R2W Mt. Diablo Meridian', '21'], ['T4N R2W M.D.B.&M.', '21'], ['T4N R2E Gila & Salt River Meridian', '14'], ['T4N R2W of the Montana Principal Meridian', '20']]) assert.equal(parsePlace(text)?.meridian, code, text);
  assert.equal(read('T10 1/2N R13E sec 2 SW1/4'), '10.5N13E 2 SW ');
  for (const text of ['NE quarter', 'SENECA 33N 53E 4']) assert.equal(read(text), null, text);
  assert.deepEqual([stateAtEnd('Goldfield, Nevada'), stateAtEnd('goldfield nv'), stateAtEnd('Nevada'), stateAtEnd('Goldfield')], [{ name: 'Goldfield', state: 'NV' }, { name: 'goldfield', state: 'NV' }, null, null]);
  assert.deepEqual([serialsOf('NV 101302901'), serialsOf('nmc-0123456'), serialsOf('101302901').includes('NV101302901'), serialsOf('gold 1')], [['NV101302901'], ['NMC0123456', 'NMC123456'], true, []], 'as stored');
});

test('a quarter leads to its own middle, and a section without quarters to all of it', async () => {
  const { township, section, quarter, items: [ne] } = await find('NE quarter of section 21, T33N R53E');
  assert.deepEqual([township, section, quarter, ne.kind, ne.quarter], [true, '21', 'NE', 'land', 'NE']);
  assert.ok(ne.lon > -116.0105 && ne.lon < -116.001 && ne.lat > 40.7273 && ne.lat < 40.7345, ne.lon + ' ' + ne.lat);
  const whole = (await find('T33N R53E sec 6 NE')).items[0];
  assert.deepEqual([whole.section, whole.quarter], ['NV210330N0530E0SN060', null]);
});

const HEAD = 'feature_id|feature_name|feature_class|state_name|state_numeric|county_name|prim_lat_dec|prim_long_dec';
const zip = (state, lines, head = HEAD) => zipOf({ ['Text/DomesticNames_' + state + '.txt']: '\uFEFF' + [head, ...lines].join('\r\n') + '\r\n', 'DomesticNames.xml': 'x' });
const NAMES = {
  NV: ['1|Goldfield|Populated Place|Nevada|32|Esmeralda|37.7085|-117.2356', '2|Goldfield Hills|Range|Nevada|32|Nye|37.7272|-117.1314', '3|Mount Rose|Summit|Nevada|32|Washoe|39.3438|-119.9179', '4|Esmeralda County|Civil|Nevada|32|Esmeralda|37.7|-117.6',
    '5|Nowhere|Spring|Nevada|32|Nye|0.0|0.0', '6|Rochester (historical)|Populated Place|Nevada|32|Pershing|40.28|-118.14', '7|Border Creek|Stream|California|06|Mono|38|-119'],
  CA: ['7|Border Creek|Stream|California|06|Mono|38|-119', '8|Goldfield|Populated Place|California|06|Kern|35.5|-118', "9|King's Spring|Spring|California|06|Kern|35.6|-118", '10|Far Creek|Stream|Oregon|41|Lake|42.1|-120'],
};
const from = (names) => ({ read: async (url) => { const state = /DomesticNames_(..)_Text\.zip$/.exec(url)[1]; return zip(state, names[state]); } });

test('the official names load whole or not at all', async () => {
  assert.match((await syncPlaceNames(from(NAMES), 2)(db)).message, /^7 names of places in 2 states/);
  const names = async () => (await db.query('SELECT name, state FROM geo.place_name ORDER BY id')).rows.map((r) => r.name + ' ' + r.state);
  const all = ['Goldfield NV', 'Goldfield Hills NV', 'Mount Rose NV', 'Rochester NV', 'Border Creek CA', 'Goldfield CA', "King's Spring CA"];
  assert.deepEqual(await names(), all);
  await assert.rejects(syncPlaceNames(from({ ...NAMES, CA: NAMES.CA.slice(0, 1) }), 2)(db), /California|CA could not be read \(only 1 names\), so nothing was changed/);
  await assert.rejects(syncPlaceNames({ read: async () => zip('NV', NAMES.NV, HEAD.replace('feature_class', 'kind')) }, 2)(db), /missing columns: feature_class/);
  assert.deepEqual(await names(), all);
});

test('names: the whole name first, a town before a mine, the nearest of equals, and claims last', async () => {
  const point = (lon, lat) => `ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)`;
  await db.query(`INSERT INTO geo.mrds (dep_id, site_name, state, is_district, duplicate_of, other_names, geom) VALUES
    ('d', 'Goldfield District', 'NV', true, NULL, NULL, ${point(-117.23, 37.71)}), ('a', 'Goldfield Mine', 'NV', false, NULL, NULL, ${point(-117.22, 37.72)}),
    ('a2', 'GOLDFIELD MINE', 'NV', false, NULL, NULL, ${point(-117.221, 37.719)}), ('m', 'Mohawk', 'NV', false, NULL, ARRAY['Combination Lode'], ${point(-117.2, 37.7)}),
    ('m2', 'Silver Pick', 'NV', false, 'm', NULL, ${point(-117.2, 37.7)}), ('e', 'Elder Creek Goldfield Prospect', 'NV', false, NULL, NULL, ${point(-117, 40)})`);
  await db.query("INSERT INTO claims.company (id, name, ticker) VALUES (501, 'Kinross Gold Corporation', 'KGC'), (502, 'Goldfield Metals Inc.', NULL)");
  await db.query("INSERT INTO claims.claimant (id, name_raw, name_norm, company_id, company_basis, customer_id) VALUES (601, 'KG', 'KG MINING', 501, 'owner', '1'), (602, 'S', 'SMITH JOHN', NULL, NULL, '2'), (603, 'N', 'SMITH NOBODY', NULL, NULL, '3')");
  const claim = (serial, name, state, x, holder) => db.query(
    `WITH c AS (INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, first_seen, last_seen, geom) VALUES ($1, $2, 'LODE CLAIM', 'Active', true, $3, now(), now(), ST_Multi(ST_MakeEnvelope(${x}, 38, ${x + 0.01}, 38.01, 4326))) RETURNING serial_number)
     INSERT INTO claims.claim_owner (serial_number, holders, claimant_id, company_id, tier) SELECT serial_number, 1, $4::int, (SELECT company_id FROM claims.claimant WHERE id = $4), $5 FROM c`, [serial, name, state, holder, holder === 601 ? 'tracked' : 'untracked']);
  // Every holder of a claim is counted; the map gives it to the first alone.
  await db.query("INSERT INTO claims.company (id, name, ticker) VALUES (503, 'Partner Inc.', 'B / PRT')");
  await db.query("INSERT INTO claims.claimant (id, name_raw, name_norm, company_id, company_basis, customer_id) VALUES (604, 'PARTNER LANDS', 'PARTNER LANDS', 503, 'owner', '4')");
  await claim('NV101302901', 'CORTEZ', 'NV', -117, 601);
  await claim('AK1', 'GOLDFIELD', 'AK', -150, 601);
  await claim('NV105', 'GOLDFIELD #  1', 'NV', -117, 602);
  await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, first_seen, last_seen) VALUES ('NV101302901', 601, 'source', now(), now()), ('AK1', 601, 'source', now(), now()), ('NV105', 602, 'source', now(), now()), ('NV101302901', 604, 'source', now(), now())");
  await db.query(`INSERT INTO claims.closed_claim (serial_number, claim_name, geo_state, closed_about, closed_basis, first_seen, last_seen, is_listed, geom) VALUES
    ('NV101763009', 'EL NORTE MINE', 'NV', '2026-12-18', 'seen', now(), now(), true, ST_Multi(ST_MakeEnvelope(-117.7, 37.4, -117.69, 37.41, 4326))), ('NV101302901', 'CORTEZ', 'NV', '2026-12-18', 'seen', now(), now(), true, NULL)`);
  const list = async (...args) => (await find(...args)).items.map((x) => [x.kind, x.name ?? x.claim_name, x.state ?? x.geo_state].filter(Boolean).join(' '));

  assert.deepEqual(await list('goldfield'), ['town Goldfield NV', 'town Goldfield CA', 'company Goldfield Metals Inc.', 'district Goldfield District NV', 'mine Goldfield Mine NV',
    'feature Goldfield Hills NV', 'claim GOLDFIELD #  1 NV', 'mine Elder Creek Goldfield Prospect NV', 'claim GOLDFIELD AK'], 'one mine recorded twice is told once, and a claim in Alaska comes last');
  assert.equal((await list('Goldfield', '&lon=-118&lat=35.4'))[0], 'town Goldfield CA');
  assert.equal((await list('Goldfield, California', ''))[0], 'town Goldfield CA');
  assert.deepEqual(await list('goldfield mine'), ['mine Goldfield Mine NV', 'mine Elder Creek Goldfield Prospect NV']);
  assert.deepEqual(await list('Goldfield mining district'), ['district Goldfield District NV']);
  assert.deepEqual(await list('Mt. Rose'), ['feature Mount Rose NV']);
  assert.deepEqual(await list('Kings Spring'), ["feature King's Spring CA"]);
  assert.deepEqual((await find('silver pick')).items.map((x) => [x.name, x.also]), [['Mohawk', 'Silver Pick']], 'a record that repeats another leads to that one');
  assert.deepEqual((await find('combination')).items.map((x) => [x.name, x.also]), [['Mohawk', 'Combination Lode']]);
  for (const q of ['kinross', 'KGC', 'Kinross Gold', 'NYSE: KGC', 'KG Mining', 'Kinross, Nevada']) {
    const [x, ...rest] = (await find(q)).items;
    assert.deepEqual([x.companyId, x.claims, x.shown, x.west, Number(x.east.toFixed(2)), rest.length], [501, 2, 1, -117, -116.99, 0], q + ': the claims outside the covered states do not widen the map');
  }
  assert.deepEqual((await find('kg mining')).items.map((x) => x.also), ['KG MINING']);
  assert.deepEqual((await find('B')).items.map((x) => [x.name, x.claims, x.shown, x.west]), [['Partner Inc.', 1, 0, null]], 'a ticker of one letter; its one claim is drawn as another holder\'s');
  assert.deepEqual(await list('goldfield-1'), ['claim GOLDFIELD #  1 NV']);
  assert.deepEqual(await list('El Norte Mine NV'), ['claim EL NORTE MINE NV']);
  assert.deepEqual(await list('smith'), ['claimant SMITH JOHN'], 'a name that holds no active claim is left out');
  assert.deepEqual((await find('NV 101302901')).items.map((c) => [c.serial_number, c.is_open]), [['NV101302901', true]]);
  assert.deepEqual((await find('nv101763009')).items.map((c) => [c.claim_name, c.is_open, c.closed, c.west]), [['EL NORTE MINE', false, '2026-12-18', -117.7]]);
  assert.deepEqual(await list('el norte'), ['claim EL NORTE MINE NV']);
  for (const q of ['', 'a', '%%', '()', '\\', "'", 'zz(top', '|']) assert.deepEqual(await list(q), [], q);
});
