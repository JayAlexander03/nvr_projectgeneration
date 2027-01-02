// Mine waste: read whole or not at all, each pile once, placed on the open ground, and never part of a ranking.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPool, inTransaction } = require('../src/db');
const { createTiles } = require('../src/tiles');
const { readWaste, readWasteSetup, wasteAt } = require('../src/waste');
const { syncWaste, syncWasteRecords, placeWaste, kindOf } = require('../src/sync/waste');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let db;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const square = (x, y, w, h = w) => ({ type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] });
const at = (x, y) => ({ type: 'Point', coordinates: [x, y] });
const serve = (name, list, { edited = 1, short = 0 } = {}) => {
  const asked = { layers: 0 };
  return {
    asked,
    findLayer: async (url, pattern) => { assert.match(name, pattern); return url + '/0'; },
    describe: async () => ({ editingInfo: { lastEditDate: edited } }),
    describeIds: async () => ({ idField: 'FID' }),
    count: async () => list.length,
    readLayer: async (url, { where, onPage }) => {
      asked.layers += 1;
      assert.match(where, /^State IN \(.*'NV'/);
      await onPage(list.slice(0, list.length - short).map(([properties, geometry], i) => ({ properties: { FID: i + 1, State: 'NV', ...properties }, geometry })));
    },
  };
};
const SHAPES = 'Mine waste features';
const shapes = [
  [{ Ftr_Type: 'Tailings - Pond', Topo_Name: 'Old', Topo_Date: '1957' }, square(-117, 38, 0.002)], // 1: drawn again by 2
  [{ Ftr_Type: 'Tailings - Undifferentiated', Ftr_Name: 'Big Pond', Topo_Name: 'New', Topo_Date: '1985' }, square(-117, 38, 0.00201)], // 2: on free ground
  [{ Ftr_Type: 'Mine Dump', Topo_Name: 'New', Topo_Date: '1985' }, square(-116.9805, 38.001, 0.002)], // 3: across the two parts
  [{ Ftr_Type: 'Slag Pile', Topo_Name: 'New', Topo_Date: '1985' }, square(-116.9, 38.5, 0.002)], // 4: nowhere near
  [{ Ftr_Type: 'Mine Dump', Topo_Name: 'New', Topo_Date: '1985' }, square(-116.9799, 38.01, 0.024)], // 5: less than half of it on open ground, but more than 5 acres
  [{ Ftr_Type: 'Mine Dump', Topo_Name: 'New', Topo_Date: '1985' }, square(-116.9602, 38, 0.001)], // 6: nearly all beyond the open ground
  [{ Ftr_Type: 'Tailings - Dredge', Topo_Name: 'Old', Topo_Date: '1950', Remarks: 'Labeled as inactive.' }, square(-116.8, 38.5, 0.02)], // 7: a large old field
  [{ Ftr_Type: 'Tailings - Pond', Topo_Name: 'New', Topo_Date: '1990' }, square(-116.795, 38.505, 0.002)], // 8: a small new pond inside it
];
const inventory = [
  [{ Ftr_Type: 'Tailings - pond', Site_Name: 'Comstock (1)', Ftr_Name: 'North', Commodity: 'gold (1); silver', Mine_Name: 'Comstock', Superfund: 'Yes', Land_Mng: 'DOI-BLM; PVT' }, at(-116.999, 38.001)], // in 2
  [{ Ftr_Type: 'Leach pile - heap', Site_Name: 'Heap', Ftr_Name: 'Heap', Commodity: 'copper' }, at(-116.99, 38.008)], // on free ground, of no outline
  [{ Ftr_Type: 'Something new', Site_Name: 'Odd' }, at(-116.5, 38.9)],
];

test.before(async () => {
  scratch = await createScratchDatabase('waste');
  pool = createPool({ database: scratch.name });
  db = await pool.connect();
  const box = (x, y, w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + 0.02}, 4326))`;
  await db.query(`INSERT INTO app.section_open (section_id, part, state, acres, acres_nm, land_acres, geom, geom_nm) VALUES
    ('A', 'free', 'NV', 900, 0, 900, ${box(-117.001, 38, 0.021)}, NULL), ('B', 'partly', 'NV', 900, 900, 900, ${box(-116.98, 38, 0.02)}, NULL)`);
  await db.query(`INSERT INTO geo.mrds (dep_id, site_name, state, geom) VALUES ('m1', 'Lode Mine', 'NV', ST_SetSRID(ST_MakePoint(-116.994, 38.001), 4326)), ('m2', 'Far Mine', 'NV', ST_SetSRID(ST_MakePoint(-116.95, 38.03), 4326))`);
  await db.query(`INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance) VALUES ('m1', 1, 'Gold', 'AU', 'Primary'), ('m2', 1, 'Copper', 'CU', 'Primary')`);
});
test.after(async () => {
  db?.release();
  await pool?.end();
  await scratch?.drop();
});

test('the kinds the sources name have a group each', () => {
  for (const [type, kind] of [['Mine Dump', 'dump'], ['Mine dump', 'dump'], ['Waste rock stockpile', 'dump'], ['Tailings - Dredge', 'tailings'], ['Leach Pond', 'leach'], ['Leach pile - heap', 'leach'], ['Slag Pile', 'slag'], ['Ore Stockpile/Storage', 'other'], ['Shaft', null], [null, null]]) assert.equal(kindOf(type), kind, String(type));
});

test('a read that is short changes nothing', async () => {
  await assert.rejects(syncWaste('waste_shapes')(db, serve(SHAPES, shapes, { short: 1 })), /stopped: 1 of 8 records could not be read/);
  assert.equal((await readWasteSetup(db)).built, false);
});

test('each pile is kept once, with what lies on open ground', async () => {
  const done = await syncWaste('waste_shapes')(db, serve(SHAPES, shapes));
  assert.equal(done.status, 'ok');
  assert.equal(done.message, '8 places with mine waste; 1 repeat one on another map or list.');
  const found = await rows('SELECT id, kind, repeat_of, ground, ground_nm, acres, free, partly, free_nm, partly_nm FROM geo.mine_waste ORDER BY id');
  const of = (n) => found.find((r) => r.id === 'shapes:' + n);
  assert.equal(of(1).repeat_of, 'shapes:2', 'the newer map stays');
  assert.deepEqual(found.filter((r) => r.repeat_of === null).map((r) => r.ground), ['free', 'partly', 'none', 'partly', 'none', 'none', 'none'], '2 free, 3 mostly partly, 4 none, 5 by its acres, 6 a sliver only; 8 does not hide 7');
  assert.ok(Math.abs(of(2).free - of(2).acres) < 0.01 && of(2).partly === 0);
  assert.equal(of(2).ground_nm, 'none', 'the free ground is open to metals only');
  assert.equal(of(3).free_nm, 0);
  assert.ok(of(3).partly_nm > 0 && Math.abs(of(3).free + of(3).partly - of(3).acres) < 0.05);
  assert.ok(of(6).partly > 0 && of(6).ground === 'none');
});

test('the points of the inventory join the outline they stand for, and tell what it holds', async () => {
  const done = await syncWaste('waste_inventory')(db, serve('National Mine Waste Inventory - Compiler', inventory));
  assert.equal(done.status, 'warning');
  assert.match(done.message, /Kinds of waste not seen before, shown as other: Something new\./);
  const [first, second, third] = await rows("SELECT * FROM geo.mine_waste WHERE source_code = 'waste_inventory' ORDER BY id");
  assert.deepEqual([first.repeat_of, first.name, first.commodity, first.minerals.sort(), first.superfund], ['shapes:2', 'Comstock, North', 'gold; silver', ['ag', 'au'], 'Yes']);
  assert.deepEqual([second.repeat_of, second.name, second.ground, second.free, second.acres], [null, 'Heap', 'free', 0, null]);
  assert.equal(third.kind, 'other');
  const here = (section) => ({ area: `(SELECT geom FROM app.section_open WHERE section_id = '${section}' AND $1::text IS NOT NULL)`, clicked: 'ST_SetSRID(ST_MakePoint(-116.999, 38.001), 4326)', argsWithPoint: [section], isSection: true });
  const list = await wasteAt(db, here('A'));
  assert.equal(list[0].name, 'Big Pond');
  assert.deepEqual([list[0].atPoint, list[0].inventory[0].mine, list[0].inventory[0].superfund, list[0].inventory[0].manager, list[0].near.name, list[0].near.commodities], [true, 'Comstock', 'Yes', 'DOI-BLM; PVT', 'Lode Mine', 'Gold']);
  assert.deepEqual([Object.keys(list[0].naming), list[0].naming.au.name], [['au'], 'Lode Mine']);
  assert.ok(!list.some((w) => w.id === 'shapes:1'), 'the repeat is not shown');
  // A pile across two sections: what is told of each is its own.
  const [a, b] = [list.find((w) => w.id === 'shapes:3'), (await wasteAt(db, here('B'))).find((w) => w.id === 'shapes:3')];
  assert.ok(a.here.free > 1 && a.here.acres < a.acres / 2 && Math.abs(b.here.acres - b.here.partly) < 0.05 && b.here.free < 0.05);
  assert.ok(Math.abs(a.here.acres + b.here.acres - a.acres) < a.acres * 0.03, 'the two share a hair of ground');
  const used = (await wasteAt(db, { ...here('A'), parts: [] })).find((w) => w.id === 'shapes:3');
  assert.deepEqual([used.here.free, used.here.partly, used.free > 0], [0, 0, true], 'a quarter its own claims use up');
});

test('the list: what is open first, narrowed by kind, size and the mines near', async () => {
  const ask = (more = {}) => readWaste(db, { box: '-118,37,-116,39', metal: '1', ...more });
  const all = await ask();
  assert.deepEqual([all.total, all.free, all.partly], [4, 2, 2]);
  assert.equal(all.list[0].id, 'shapes:2', 'the most acres likely open first, before more that are partly claimed');
  assert.equal((await ask({ all: '1' })).total, 9);
  assert.equal((await ask({ metal: '0' })).free, 0);
  assert.deepEqual((await ask({ kind: 'leach' })).list.map((w) => w.name), ['Heap']);
  assert.deepEqual((await ask({ near: 'au' })).list.map((w) => w.id).sort(), ['inventory:2', 'shapes:2'], 'of a mine within a kilometre');
  assert.deepEqual((await ask({ near: 'ag' })).list.map((w) => w.id), ['shapes:2'], 'as the inventory names it for the same pile');
  const large = await ask({ least: '5' });
  assert.ok(large.list.every((w) => w.acres >= 5) && large.noSize === 1);
  assert.equal(all.list.find((w) => w.id === 'shapes:2').doubt, null);
  await db.query("INSERT INTO land.designation (kind, name, agency, source_code, closes_land, law, plat_note, geom) VALUES ('acquired_land', 'Bought', 'USFS', 'usfs_designated', false, 'Law', 'A court may.', ST_Multi(ST_MakeEnvelope(-117, 38, -116.999, 38.001, 4326)))");
  assert.equal((await ask()).list.find((w) => w.id === 'shapes:2').doubt, 'closes', 'counted as open, but it may be closed');
  for (const bad of [{ box: '1,2,3' }, { kind: 'x' }, { least: '3' }, { near: "a'b" }]) await assert.rejects(ask(bad), { status: 400 });
});

test('the open ground changes, and the piles follow', async () => {
  await db.query("UPDATE app.section_open SET part = 'partly' WHERE section_id = 'A'");
  await inTransaction(db, () => placeWaste(db, ['NV']));
  assert.equal((await rows("SELECT ground FROM geo.mine_waste WHERE id = 'shapes:2'"))[0].ground, 'partly');
  await db.query("DELETE FROM app.section_open WHERE section_id = 'A'");
  await inTransaction(db, () => placeWaste(db, ['CA']));
  assert.equal((await rows("SELECT ground FROM geo.mine_waste WHERE id = 'shapes:2'"))[0].ground, 'partly', 'another state is not touched');
  await inTransaction(db, () => placeWaste(db, ['NV']));
  assert.deepEqual(await rows("SELECT ground, free, partly FROM geo.mine_waste WHERE id = 'shapes:2'"), [{ ground: 'none', free: 0, partly: 0 }]);
});

test('an unchanged source is not read again, and the mines near are worked out anew', async () => {
  const same = serve(SHAPES, shapes);
  assert.match((await syncWaste('waste_shapes')(db, same)).message, /has not changed/);
  assert.equal(same.asked.layers, 0);
  await db.query("DELETE FROM geo.mrds WHERE dep_id = 'm1'");
  const done = await syncWasteRecords(db);
  assert.match(done.message, /^\d+ of 9 piles have a mineral record within 1 km\.$/);
  assert.equal((await rows("SELECT count(*)::int AS n FROM app.waste_record WHERE dep_id = 'm1'"))[0].n, 0);
});

test('a read that lost shapes changes nothing, and is not taken for done', async () => {
  const lost = shapes.map(([p, g], i) => [p, i === 0 ? g : null]);
  await assert.rejects(syncWaste('waste_shapes')(db, serve(SHAPES, lost, { edited: 2 })), /shape/);
  assert.equal((await rows("SELECT count(*)::int AS n FROM geo.mine_waste WHERE source_code = 'waste_shapes'"))[0].n, 8);
  assert.equal((await syncWaste('waste_shapes')(db, serve(SHAPES, shapes, { edited: 2 }))).read, 8, 'the next good read is read');
});

test('next to nothing open to non-metals counts as nothing', async () => {
  await db.query("UPDATE app.section_open SET acres_nm = 0.5 WHERE section_id = 'B'");
  await inTransaction(db, () => placeWaste(db));
  assert.equal((await rows('SELECT max(partly_nm) AS most FROM geo.mine_waste'))[0].most, 0);
});

test('the map gets each pile once', async () => {
  const tiles = createTiles(pool);
  const all = async (name, z) => { const [x, y] = [(-116.999 + 180) / 360, (1 - Math.log(Math.tan(38.001 * Math.PI / 180) + 1 / Math.cos(38.001 * Math.PI / 180)) / Math.PI) / 2].map((v) => Math.floor(v * 2 ** z)); return tiles.get(name, z, x, y); };
  assert.ok((await all('waste', 5)).length > 0);
  assert.ok((await all('waste-shapes', 13)).length > 0);
});

test('no ranking reads the mine waste', () => {
  const src = path.join(__dirname, '..', 'src');
  const files = fs.readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js') && /mine_waste|waste_record\b/.test(fs.readFileSync(path.join(src, f), 'utf8'))).map((f) => f.replaceAll('\\', '/')).sort();
  assert.deepEqual(files, ['sync/waste.js', 'tiles.js', 'waste.js']);
  const targets = fs.readFileSync(path.join(src, 'sync', 'targets.js'), 'utf8');
  assert.deepEqual(targets.match(/^.*waste.*$/gim).map((line) => line.trim()), ["const { placeWaste } = require('./waste');", 'await placeWaste(db, states);'], 'it only tells the waste that the ground changed');
});
