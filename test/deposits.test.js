// The USGS list of known deposits: read from its zip, drawn beside the scores, never in them.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { connect } = require('../src/db');
const { createScienceBase } = require('../src/sciencebase');
const { syncDeposits } = require('../src/sync/deposits');
const { rebuildDepositPart } = require('../src/sync/scores');
const { readCellScores } = require('../src/scores');
const { readSetup, readPlace } = require('../src/explorer');
const { createScratchDatabase } = require('./helpers/scratch-database');

const FIELDS = { Deposit_na: 40, Lat_WGS84: 24, Long_WGS84: 24, State: 5, MinSystem: 30, DepType: 30, CritMin: 60, DepCat: 40, Prduction1: 60, Resources1: 60, Resources2: 60, Comments1: 20, References: 60, Links: 60 };
function table(rows, fields = FIELDS) {
  const names = Object.entries(fields);
  const head = Buffer.alloc(32 + 32 * names.length + 1);
  const length = 1 + names.reduce((sum, [, n]) => sum + n, 0);
  head.writeUInt32LE(rows.length, 4); head.writeUInt16LE(head.length, 8); head.writeUInt16LE(length, 10);
  names.forEach(([name, n], i) => { head.write(name, 32 + 32 * i, 'latin1'); head[32 + 32 * i + 16] = n; });
  head[head.length - 1] = 13;
  return Buffer.concat([head, ...rows.map((r) => {
    const b = Buffer.alloc(length, 0x20);
    let at = 1;
    for (const [name, n] of names) { b.write(String(r[name] ?? ''), at, n, 'utf8'); at += n; }
    return b;
  })]);
}
function zip(files) {
  const parts = [];
  const list = [];
  let at = 0;
  for (const [name, bytes] of files) {
    const packed = zlib.deflateRawSync(bytes);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), packed);
    list.push(entry, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...list, end]);
}

const row = (name, lon, lat, CritMin, DepCat = 'CM resources', more = {}) => ({ Deposit_na: name, Long_WGS84: lon.toExponential(11), Lat_WGS84: lat.toExponential(11), CritMin, DepCat, MinSystem: 'Lacustrine', DepType: 'Clay', Resources1: 'Resources: 5 tons', ...more });
const FILLER = Array.from({ length: 1000 }, (_, i) => row('Alaska ' + i, -150, 60, 'copper'));
const ROWS = [
  row('Thacker', -116.995, 39.005, 'lithium, fluorspar', 'CM resources', { Resources2: '@0.4% Li. ', Prduction1: 'None.', Links: 'https://example.gov/a; https://example.gov/b' }),
  row('Old pit', -116.995, 39.005, 'silver, uranium', 'CM-past producer'),
  row('Far off', -115, 39.005, 'gold'),
];
const HOME = 'https://www.sciencebase.gov/catalog/';
const ID = '6464de5bd34ec179a83d9e6c';
function client(rows = [...ROWS, ...FILLER], { file = {}, sent, fields } = {}) {
  const bytes = zip([['x/x.prj', Buffer.from('p')], ['x/x.dbf', table(rows, fields)]]);
  return createScienceBase({ sleep: async () => {}, retries: 0, fetch: async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url.startsWith(HOME + 'item/' + ID)) return new Response(JSON.stringify({ files: [{ name: 'critical_mineral_deposits_v2.zip' }, { name: 'notes.txt' },
      { name: 'critical_mineral_deposits_v3.zip', url: HOME + 'file/get/' + ID + '?f=3', checksum: { type: 'MD5', value: crypto.createHash('md5').update(bytes).digest('hex') }, ...file }] }));
    assert.equal(url, HOME + 'file/get/' + ID + '?f=3');
    return new Response(sent ?? bytes);
  } });
}

test('a text cut inside a number is mended, and phosphate rock holds no fluorite', () => {
  const { readDeposits } = require('../src/sync/deposits');
  const fields = { ...FIELDS, Prduction2: 60 };
  const bytes = zip([['x.dbf', table([row('A', -116, 39, 'gold', 'CM resources', { Prduction1: 'ore yielded 2,86', Prduction2: '8,000 oz Au' }),
    row('B', -116, 39, 'gold', 'CM resources', { Prduction1: 'totaling', Prduction2: '754,262,000 tons' }), row('C', -116, 39, 'gold', 'CM resources', { Prduction1: '8,500 l', Prduction2: 'bs Cu' }),
    row('D', -116, 39, 'fluorspar, rare earth elements', 'CM resources', { DepType: 'Phosphate' }), ...FILLER], fields)]]);
  const [a, b, c, d] = readDeposits(bytes).deposits;
  assert.deepEqual([a, b, c].map((x) => x.production), ['ore yielded 2,868,000 oz Au', 'totaling 754,262,000 tons', '8,500 lbs Cu']);
  assert.deepEqual(d.minerals, ['ree']);
});

let scratch;
let db;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const box = (lon, lat, s) => `ST_Multi(ST_MakeEnvelope(${lon}, ${lat}, ${lon + s}, ${lat + s}, 4326))`;
test.before(async () => {
  scratch = await createScratchDatabase();
  db = await connect({ database: scratch.name });
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ${box(-120, 35, 6)})`);
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('T', 'NV', '26N 48E', ${box(-117, 39, 0.1)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('NEAR', 'T', 'NV', '01', ${box(-117, 39, 0.01)}), ('AWAY', 'T', 'NV', '02', ${box(-116.91, 39.09, 0.01)})`);
  await db.query(`INSERT INTO app.commodity (code, name, mrds_aliases, is_critical, priority, is_metal, mrds_full) VALUES ('li', 'Lithium', '{Lithium}', true, 9, true, 5), ('u', 'Uranium', '{Uranium}', true, 10, true, 5)`);
  await db.query(`INSERT INTO app.cell_land (grid_level, cell_id, avail_metal, avail_nonmetal, open_share, private_share, designation_share, withdrawn_share, withdrawn_nonmetal_share, claimed_share)
    SELECT 'section', id, 90, 0, 90, 10, 0, 0, 100, 0 FROM unnest('{NEAR,AWAY}'::text[]) AS id`);
});
test.after(async () => {
  await db?.end();
  await scratch?.drop();
});

test('deposits are read, and mark likely open ground only near one with a resource', async () => {
  const run = await syncDeposits(client())(db);
  assert.match(run.message, /Version 3: 3 deposits in or near the covered states, 2 of them with a documented resource/);
  const [first] = await rows("SELECT state, resources, production, has_resource, (SELECT array_agg(mineral_code ORDER BY mineral_code) FROM geo.deposit_mineral WHERE deposit_id = id) AS codes FROM geo.deposit WHERE name = 'Thacker'");
  assert.deepEqual(first, { state: 'NV', resources: 'Resources: 5 tons @0.4% Li.', production: null, has_resource: true, codes: ['f', 'li'] });
  // Fluorite only if it counts as a metal; no uranium: that one has no resource left.
  assert.deepEqual(await rows('SELECT section_id, commodity_code, doubtful FROM app.section_deposit_ground ORDER BY 2'), [
    { section_id: 'NEAR', commodity_code: 'f', doubtful: true }, { section_id: 'NEAR', commodity_code: 'li', doubtful: false }]);
  assert.deepEqual((await readSetup(db)).byDeposit.sort((a, b) => a.code.localeCompare(b.code)), [{ code: 'f', sections: 1, townships: 1 }, { code: 'li', sections: 1, townships: 1 }]);
  // No score moved.
  assert.deepEqual(await rows('SELECT * FROM app.cell_mrds'), []);
  const li = (await readCellScores(db, 'section', 'NEAR')).commodities.find((c) => c.code === 'li');
  assert.deepEqual([li.prospectivity, li.ground, li.depositGround], [0, null, { doubtful: false, staked: false }]);
  const place = await readPlace(db, -116.995, 39.005);
  assert.deepEqual(place.deposits.map((d) => [d.name, d.hasResource, d.codes]), [['Thacker', true, ['f', 'li']], ['Old pit', false, ['ag', 'u']]]);
});

test('a section with enough records keeps the ordinary colour', async () => {
  await db.query("INSERT INTO app.cell_mrds (grid_level, cell_id, commodity_code, points, score) VALUES ('section', 'NEAR', 'li', 9, 75)");
  await rebuildDepositPart(db);
  assert.deepEqual(await rows("SELECT section_id FROM app.section_deposit_ground WHERE commodity_code = 'li'"), []);
  assert.deepEqual(await rows("SELECT sections FROM app.township_ground WHERE commodity_code = 'li'"), [{ sections: 1 }]);
  await db.query('DELETE FROM app.cell_mrds');
});

test('a mineral without a match is said, and a file not understood changes nothing', async () => {
  assert.match((await syncDeposits(client([row('New', -117, 39, 'lithium, unobtainium'), ...ROWS, ...FILLER]))(db)).warnings.join(), /unobtainium/);
  const before = await rows('SELECT * FROM geo.deposit ORDER BY id');
  assert.equal(before.length, 4);
  const { CritMin, ...without } = FIELDS;
  for (const [bad, why] of [
    [client(ROWS), /only 3 deposits/], [client(undefined, { fields: without }), /missing columns: CritMin/], [client(undefined, { sent: Buffer.from('no') }), /did not arrive whole/],
    [client(undefined, { file: { name: 'other.zip' } }), /address that is not allowed/], [client(undefined, { file: { url: 'https://example.com/x' } }), /not allowed/], [client(undefined, { file: { checksum: null } }), /no checksum/],
  ]) await assert.rejects(syncDeposits(bad)(db), why);
  assert.deepEqual(await rows('SELECT * FROM geo.deposit ORDER BY id'), before);
});
