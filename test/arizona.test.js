// Files of the Arizona survey: mines at work, drill cores and districts, shown and never scored. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { createTiles } = require('../src/tiles');
const { readPlace } = require('../src/explorer');
const { syncActiveMines, syncCores, syncDistricts, readMines, readCores, readDistricts } = require('../src/sync/arizona');
const { zipOf } = require('./helpers/zip');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let db;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const box = (x, y, w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + w}, 4326))`;
test.before(async () => {
  scratch = await createScratchDatabase('arizona');
  pool = createPool({ database: scratch.name });
  db = await pool.connect();
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('AZ', 'Arizona', ${box(-114, 32, 4)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('A1', 'A', 'AZ', '01', ${box(-112, 34, 0.02)}), ('A2', 'A', 'AZ', '02', ${box(-111.5, 34, 0.02)})`);
});
test.after(async () => {
  db?.release();
  await pool?.end();
  await scratch?.drop();
});

const HEAD = ['State ID#', 'County', 'Company', 'City', 'Latitude', 'Longitude', 'Mine/Plant Name', 'Type', 'Product', 'Commodity Type', 'Commodity Family'];
const line = (cells) => '<row r="1">' + cells.map((v, i) => '<c r="' + String.fromCharCode(65 + i) + '1" t="inlineStr"><is><t>' + v + '</t></is></c>').join('') + '</row>';
const minesFile = (list, head = HEAD) => zipOf({
  'xl/workbook.xml': '<workbook><sheets><sheet name="2024 Final Table" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst></sst>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' + [head, ...list].map(line).join('') + '</sheetData></worksheet>',
});
const mine = (name, family, more = {}) => ['1', 'Gila', more.company ?? 'Someone fka Else', 'X', more.lat ?? '34.01', '-111.99', name, 'Open Pit', 'Copper', more.type ?? 'Copper', family];
const MINES = () => minesFile([mine('Big', 'Metals'), mine('Pit', 'Aggregates and Crushed Stone'), mine('Smelter', 'Smelter', { type: 'Smelter' }), mine('Tankhouse', 'Smelter', { company: 'A Mining Corp. aka B' }), mine('Gems', 'Gemstones')]);

const CORES = (list) => Buffer.from('\uFEFFBoreholeID,Project,Company,Total Depth (feet),Interval Stored (feet),Latitude,Longitude,Assays,Notes\r\n' + list.join('\r\n') + '\r\n,,,,,,,,\r\n');
const HOLES = ['A-1,"Bear, North",Unknown,"1,200",0-10,34.01,-111.99,https://x/1.pdf,', 'A-2,"Bear, North",Unknown,800,,34.012,-111.99,,', 'B-1,Sells,US Bureau,900?,,34.01,-111.98,,'];

const around = (x, y, w) => [[x, y], [x, y + w], [x + w, y + w], [x + w, y], [x, y]];
function districtsFile(list, projection = 'GEOGCS["GCS_WGS_1984"]') {
  const fields = [['CCONF', 16], ['NAME', 30], ['DESCRIPTIO', 60], ['Dep. Model', 40]];
  const width = 1 + fields.reduce((sum, f) => sum + f[1], 0);
  const head = Buffer.alloc(32 + fields.length * 32 + 1);
  head.writeUInt32LE(list.length, 4); head.writeUInt16LE(head.length, 8); head.writeUInt16LE(width, 10);
  fields.forEach(([name, length], i) => { head.write(name, 32 + i * 32, 'latin1'); head[32 + i * 32 + 16] = length; });
  head[head.length - 1] = 13;
  const dbf = Buffer.concat([head, ...list.map((d) => Buffer.from(' ' + fields.map(([name, length]) => (d[name] ?? '').padEnd(length)).join('')))]);
  const shapes = list.map(({ rings }, n) => {
    const points = rings.flat();
    const body = Buffer.alloc(44 + rings.length * 4 + points.length * 16);
    body.writeInt32LE(5, 0); body.writeInt32LE(rings.length, 36); body.writeInt32LE(points.length, 40);
    let from = 0;
    rings.forEach((r, i) => { body.writeInt32LE(from, 44 + i * 4); from += r.length; });
    points.forEach(([x, y], i) => { body.writeDoubleLE(x, 44 + rings.length * 4 + i * 16); body.writeDoubleLE(y, 52 + rings.length * 4 + i * 16); });
    const about = Buffer.alloc(8);
    about.writeInt32BE(n + 1, 0); about.writeInt32BE(body.length / 2, 4);
    return Buffer.concat([about, body]);
  });
  const top = Buffer.alloc(100);
  top.writeInt32BE(9994, 0); top.writeInt32LE(5, 32);
  return zipOf({ 'gis/d.prj': projection, 'gis/d.dbf': dbf, 'gis/d.shp': Buffer.concat([top, ...shapes]) });
}
const DISTRICTS = () => [
  { NAME: 'GLOBE HILLS', DESCRIPTIO: 'Veins', CCONF: 'Low', 'Dep. Model': 'Polymetallic veins', rings: [around(-112.1, 33.9, 0.3), around(-112.05, 33.92, 0.02)] },
  { NAME: 'no name', CCONF: 'Standard', 'Dep. Model': 'Not enough data', rings: [around(-113, 33, 0.1), around(-112.8, 33, 0.1)] },
];
const from = (bytes) => ({ read: async () => bytes });

test('mines at work: metals and industrial minerals, by the present name of the company', () => {
  const { read, places } = readMines(MINES());
  assert.equal(readMines(minesFile([mine('Idle', 'Metals').map((v) => (v === 'Open Pit' ? 'No Activity' : v))])).places.length, 0);
  assert.equal(read, 5);
  assert.deepEqual(places.map((p) => [p.name, p.company, p.about]), [['Big', 'Someone', 'Copper, open pit'], ['Tankhouse', 'A Mining Corp.', 'Copper, open pit']]);
  assert.throws(() => readMines(minesFile([], HEAD.slice(0, 6))), /no column Mine\/Plant Name\. Nothing was changed/);
});

test('cores: empty lines, unknown companies and depths', () => {
  const { places } = readCores(CORES(HOLES));
  assert.deepEqual(places.map((p) => [p.name, p.company, p.about, p.depth, p.assays]), [['Bear, North', null, 'A-1', 1200, true], ['Bear, North', null, 'A-2', 800, false], ['Sells', 'US Bureau', 'B-1', 900, false]]);
  assert.throws(() => readCores(Buffer.from('a,b\n1,2\n')), /Nothing was changed/);
});

test('districts: a ring inside is a hole, rings apart are parts, and a damaged file changes nothing', async () => {
  await syncDistricts(from(districtsFile(DISTRICTS())))(db);
  const stored = await rows('SELECT name, model, low_confidence AS low, ST_NumGeometries(geom) AS parts, round(ST_Area(geom)::numeric, 4)::float8 AS area FROM geo.district ORDER BY name');
  assert.deepEqual(stored, [{ name: 'GLOBE HILLS', model: 'Polymetallic veins', low: true, parts: 1, area: 0.0896 }, { name: null, model: null, low: false, parts: 2, area: 0.02 }]);
  assert.throws(() => readDistricts(districtsFile(DISTRICTS(), 'PROJCS["UTM"]')), /plain degrees/);
  assert.throws(() => readDistricts(Buffer.from('no')), /Nothing was changed/);
  await assert.rejects(syncDistricts(from(districtsFile([{ NAME: 'A', rings: [around(10, 10, 1)] }])))(db), /only 0 of 1/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.district'))[0].n, 2);
});

test('no score asks after them, not even to say that one is out of date', () => {
  assert.ok(!require('../src/sync/mines').SOURCES.some((code) => /_az$/.test(code)));
  const scores = require('node:fs').readFileSync(require.resolve('../src/sync/scores'), 'utf8');
  assert.doesNotMatch(scores, /_az\b|LIKE 'mines/);
});

test('they load whole or not at all, and show in the report and on the map', async () => {
  assert.match((await syncActiveMines(from(MINES()))(db)).message, /^2 mines .* of 5 /);
  assert.match((await syncCores(from(CORES(HOLES)))(db)).message, /^3 drill cores/);
  await syncCores(from(CORES(HOLES)))(db);
  await assert.rejects(syncActiveMines(from(minesFile([mine('Big', 'Metals', { lat: '3.4' })])))(db), /only 0 of 1 places/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.survey_place'))[0].n, 5);
  const place = await readPlace(pool, -111.99, 34.01);
  assert.deepEqual(place.surveyPlaces.map((p) => [p.kind, p.name, p.places, p.deepestFt, p.withAssays]), [['mine', 'Big', 1, null, 0], ['mine', 'Tankhouse', 1, null, 0], ['core', 'Bear, North', 2, 1200, 1], ['core', 'Sells', 1, 900, 0]]);
  assert.deepEqual(place.surveyPlaces.map((p) => p.depthUnsure), [false, false, false, true]);
  const noSection = await readPlace(pool, -111.95, 34.01); // a dot on the map can be clicked there too
  assert.deepEqual([noSection.section, noSection.surveyPlaces.length, noSection.districts.length], [null, 4, 1]);
  assert.deepEqual(place.districts.map((d) => [d.name, d.lowConfidence]), [['GLOBE HILLS', true]]);
  const other = await readPlace(pool, -111.49, 34.01);
  assert.deepEqual([other.surveyPlaces, other.districts], [[], []]);
  const tiles = createTiles(pool);
  const n = 2 ** 12;
  const r = (34.01 * Math.PI) / 180;
  for (const name of ['survey-places', 'districts']) assert.ok((await tiles.get(name, 12, Math.floor(((-111.99 + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n))).length > 0, name);
});
