// Mine records of the USGS and the states, lode or placer, and which of them repeat a mine, against a scratch database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { SOURCES, syncMines, syncMineRepeats, markMineRepeats } = require('../src/sync/mines');
const { syncMrds } = require('../src/sync/mrds');
const { countsFor, showsUncounted } = require('../src/scores');
const { createScratchDatabase } = require('./helpers/scratch-database');
const { zipOf } = require('./helpers/zip');

const LON = -116.95;
const LAT = 39.05;
const EAST_100 = 0.001158; // degrees of longitude in 100 m at LAT

let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('mines');
  db = await connect({ database: scratch.name });
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES
    ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-118, 37, -114, 41, 4326))), ('UT', 'Utah', ST_Multi(ST_MakeEnvelope(-114, 37, -109, 41, 4326)))`);
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(() => db.query('TRUNCATE geo.mrds, meta.sync_run CASCADE'));

const rows = async (sql, args) => (await db.query(sql, args)).rows;
const at = (metres = 0, lat = LAT) => [LON + (metres / 100) * EAST_100, lat];
const row = (place, fields) => ({ geometry: place && { type: 'Point', coordinates: place }, properties: fields });

// A real service leaves out every field it was not asked for, so a reader that looks at one no layer was asked for is wrong.
const onlyAsked = (properties, fields, asked) => new Proxy(properties, {
  get(of, field) {
    if (typeof field === 'string' && !asked.has(field)) throw new Error('the loader reads the field ' + field + ' without asking for it');
    return typeof field === 'string' && !fields.includes(field) ? undefined : of[field];
  },
});

// Stands in for the ArcGIS client: every layer of a source, in the order the loader asks for them.
const serves = (layers, { lost = 0, unlisted = 0 } = {}) => {
  const addresses = [];
  const asked = new Set();
  const of = (url) => {
    if (!addresses.includes(url)) addresses.push(url);
    return layers[addresses.indexOf(url)];
  };
  return {
    findLayer: async (url, pattern) => url + '/' + pattern,
    count: async (url) => of(url).length,
    async readLayer(url, { onPage, fields }) {
      fields.forEach((field) => asked.add(field));
      const listed = of(url).slice(0, of(url).length - unlisted).map((f) => ({ ...f, properties: onlyAsked(f.properties, fields, asked) }));
      const read = listed.slice(0, listed.length - lost);
      await onPage(read);
      return { expected: listed.length, read: read.length, vanished: listed.slice(read.length).map((x, i) => i) };
    },
  };
};
// Each list, and then which of all the records are of one mine, as a sync does it.
const thenRepeats = async (run) => { const r = await run; await syncMineRepeats(db); return r; };
const load = (code, ...layers) => thenRepeats(syncMines(code)(db, serves(layers)));
const stored = async (code) => Object.fromEntries((await rows(
  `SELECT m.dep_id, m.site_name AS name, m.dev_status AS status, m.state, m.note, m.duplicate_of AS twin,
          (SELECT string_agg(c.code || CASE WHEN c.counts THEN '' ELSE ' ' || c.why_not END, ', ' ORDER BY c.code) FROM geo.mrds_commodity c WHERE c.dep_id = m.dep_id) AS holds
     FROM geo.mrds m WHERE source_code = $1`, [code]
)).map((r) => [r.dep_id, r]));
// What each record holds; given minerals, only those, and only the records that hold one of them.
const holds = async (code, ...only) => Object.fromEntries(Object.entries(await stored(code)).map(([id, r]) => [id, only.length === 0 ? r.holds
  : (r.holds ?? '').split(', ').filter((h) => only.includes(h.split(' ')[0])).join(', ')]).filter(([, h]) => h));
const kinds = async (code) => Object.fromEntries((await rows('SELECT dep_id, deposit_kind FROM geo.mrds WHERE source_code = $1 AND deposit_kind IS NOT NULL', [code])).map((r) => [r.dep_id, r.deposit_kind]));

const mrds = async (id, name, place, names, { twin = null, district = false } = {}) => {
  await db.query('INSERT INTO geo.mrds (dep_id, site_name, state, is_district, duplicate_of, geom) VALUES ($1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint($6, $7), 4326))', [id, name, 'NV', district, twin, ...place]);
  for (const [i, n] of names.entries()) await db.query("INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance) VALUES ($1, $2, $3, $3, 'Primary')", [id, i, n]);
};
const idaho = (id, name, commodities, place, more = {}) => row(place, { IGSID: id, NameList: name, CommodityList: commodities, Placer: 0, Producer: 0, ...more });
const washington = (id, commodities, place = at(id * 1000), more = {}) => row(place, { SITE_ID: id, SITE_NAME: 'Site ' + id, COMMODITIES: commodities, ...more });

test('every source is in the database and has a loader', async () => {
  const known = (await rows("SELECT code FROM meta.source WHERE code LIKE 'mines\\_%' AND code <> 'mines_active_az' ORDER BY code")).map((r) => r.code);
  assert.deepEqual([...SOURCES].sort(), known);
  assert.throws(() => syncMines('mines_xx'), /no such source/);
});

test('the words cover every mineral of the database, under a name it knows', async () => {
  const { NAME, fromText, spellOut } = require('../src/sync/mine-minerals');
  const known = new Map((await rows('SELECT code, record_names FROM app.mineral')).map((r) => [r.code, r.record_names]));
  assert.deepEqual(Object.keys(NAME).sort(), [...known.keys()].sort());
  for (const [code, name] of Object.entries(NAME)) assert.ok(known.get(code).includes(name), name);
  const read = (value) => fromText(value).map((c) => c.mineral).sort().join(' ');
  for (const [value, expected] of [
    ['gold, silver?, lead', 'au pb'], ['stone, crushed', 'stone'], ['stone, dimension', 'dimstone'], ['sand and gravel', 'sandgravel'], ['silica sand and pebbles', 'silica'],
    ['quartz crystals and optical calcite', ''], ['Limestone and marble', 'limestone'], ['Special clays - bentonite', 'bentonite'], ['Magnesium sulfate', ''], ['tin, platinum group elements', 'pge sn'],
    ['chromite', 'cr'], ['sulfuric acid', ''], ['ironstone, leadville, tinted', ''], [spellOut('U, Th. REE, Au? V'), 'ree th u v'], [spellOut('Cu Lake, S, F'), 'f s'],
  ]) assert.equal(read(value), expected, value);
});

test('a record says lode or placer where its source or its name does', async () => {
  await load('mines_mt', ['LODE', 'PLACER', 'LODE/MILL/PLCR', 'GRAVEL PIT'].map((PropType, i) => row(at(i * 1000), { AimId: String(i), Name: 'M' + i, commodity: 'GOLD', PropType })));
  assert.deepEqual(await kinds('mines_mt'), { 'mt:0': 'lode', 'mt:1': 'placer', 'mt:2': 'both' });
  await load('mines_or', ['placer', 'vein/shear zone', 'volcanic'].map((DepositType, i) => row(at(i * 1000), { MILO_ID: 'I' + i, SiteName: i === 2 ? 'Vein Mountain' : 'S', Commodity: 'gold', DepositType })));
  assert.deepEqual(await kinds('mines_or'), { 'or:I0': 'placer', 'or:I1': 'lode' });
  await load('mines_wa', [], [washington(1, 'Gold', at(0), { SITE_NAME: 'Swauk placers' }), washington(2, 'Gold', at(2000), { SITE_NAME: 'Blewett Lode' }), washington(3, 'Gold', at(4000))], []);
  assert.deepEqual(await kinds('mines_wa'), { 'wa:1': 'placer', 'wa:2': 'lode' });
});

test('a sample of ordinary ground in Nevada, and rhodium called rhenium in Oregon', async () => {
  const nevada = (name, Commodity, Production, Resource, n) => row(at(n * 1000), { Site_Name: name, Commodity, Production, Resource });
  await load('mines_nv', [nevada('Marsh', 'Lithium', 'No', 'No', 0), nevada('Clayton', 'Lithium', 'No', 'Possible', 1), nevada('Sample Site GR-1', 'Rubidium', 'No', 'Possible', 2), nevada('Prospect', 'Tungsten', 'No', 'No', 3)], []);
  assert.deepEqual(Object.values(await holds('mines_nv')).sort(), ['LI', 'LI sample', 'RB sample', 'W']);
  await load('mines_or', [row(at(0), { MILO_ID: 'P', SiteName: 'P', Commodity: 'chromium, rhenium', CommodityAbbreviation: 'Cr Rh' })]);
  assert.deepEqual(await holds('mines_or'), { 'or:P': 'CR, PGE' });
});

test('codes and uses that hide the mineral are read, and an old beach or a further name makes no placer', async () => {
  const oregon = (id, Commodity, CommodityAbbreviation, n) => row(at(n * 1000), { MILO_ID: id, SiteName: 'S', Commodity, CommodityAbbreviation });
  await load('mines_or', [oregon('C', 'energy minerals', 'coal', 0), oregon('B', 'oil drilling materials and fillers', 'bentonite', 1), oregon('L', 'cement materials', 'limestone', 2),
    oregon('U', 'stone, crushed', 'cinders', 3), oregon('E', 'lightweight aggregates', 'perlite', 4), oregon('G', 'stone, crushed', 'granite', 5)]);
  assert.deepEqual(await holds('mines_or'), { 'or:B': 'BENTONITE', 'or:C': 'COAL', 'or:E': 'PERLITE', 'or:G': 'STONE', 'or:L': 'LIMESTONE', 'or:U': 'PUMICE' });
  await load('mines_wa', [], [washington(1, 'Gold, plutonium')], []);
  assert.deepEqual(await holds('mines_wa'), { 'wa:1': 'AU, PGE' });
  await load('mines_id', [idaho('P1', 'Thompson Creek, Thorpe Placer', 'molybdenum', at(0)), idaho('P2', 'Thorpe Placer, Thompson', 'gold', at(1000))]);
  assert.deepEqual(await kinds('mines_id'), { 'id:P2': 'placer' });
  const { kindOf } = require('../src/sync/mines');
  assert.deepEqual(['beach-placer sandstone', 'PLACER; STREAM', 'vein; beach-placer sandstone'].map((t) => kindOf(t)), [null, 'placer', 'lode']);
});

test('only whole words for rare earths and fluorite are read, and neither doubts nor denials', async () => {
  await load('mines_wa', [row(at(-900), { SITE_ID: 1, SITE_NAME: 'Spar', MINERAL: 'Fluorite', LOCATION_ACCURACY: 'multiple sections' })], [], [
    washington(1, 'Thorium, cerium, uranium?', undefined, { PRIMARY_COMMODITY: 'Cerium (Ce)' }), washington(2, 'Thorium, cerium?'), washington(3, 'Thorium'), washington(4, 'A fluorescent mineral'),
    washington(5, 'Uranium, no rare earths'), washington(6, 'Uranium reported, but one test failed to show any. The rare earth elements, scandium, yttrium are present.'),
    washington(7, 'Rhenium, molybdenum'), washington(8, 'Rare-eaths and fluorspar'), washington(9, 'Scandium, uranium'), washington(10, null), washington(11, 'Fluorite not seen'),
  ]);
  assert.deepEqual(await holds('mines_wa', 'F', 'REE'), { 'wa:N1': 'F', 'wa:1': 'REE', 'wa:6': 'REE', 'wa:8': 'F, REE' });
  assert.match((await stored('mines_wa'))['wa:N1'].note, /multiple sections/);
  assert.deepEqual((await rows("SELECT dep_id, importance, name FROM geo.mrds_commodity WHERE dep_id IN ('wa:1', 'wa:6') AND code = 'REE' ORDER BY 1")).map((r) => [r.importance, r.name]), [['Primary', 'REE'], ['Unknown', 'REE']]);
});

test("Idaho's placers and fluorine in phosphate rock are shown, not counted", async () => {
  await load('mines_id', [
    idaho('A1', 'Bear Creek, Big Bear', 'monazite, rare-earths, gold', at(0), { Placer: 1, Producer: 1 }), idaho('A2', 'Hope Claim', 'rare-earths, black sand', at(2000)),
    idaho('A3', 'Lower Valley Placer Occurrence', 'rare-earths', at(4000)), idaho('A4', 'Monazite Queen', 'monazite, thorium, phosphate', at(6000)),
    idaho('A5', 'Conda Mine', 'phosphate, fluorite, rare-earths', at(8000)), idaho('A6', 'Spar', 'fluorite', at(10000), { Placer: 1 }), idaho('A7', 'Gold only', 'gold', at(12000)),
  ]);
  assert.deepEqual(await holds('mines_id', 'F', 'REE'), {
    'id:A1': 'REE placer', 'id:A2': 'REE placer', 'id:A3': 'REE placer', 'id:A4': 'REE', 'id:A5': 'F phosphate, REE', 'id:A6': 'F',
  });
  assert.deepEqual(await holds('mines_id', 'AU', 'TH'), { 'id:A1': 'AU', 'id:A4': 'TH', 'id:A7': 'AU' }, 'gold of a placer counts');
  assert.deepEqual(await kinds('mines_id'), { 'id:A1': 'placer', 'id:A2': 'placer', 'id:A3': 'placer', 'id:A6': 'placer' });
  const first = (await stored('mines_id'))['id:A1'];
  assert.deepEqual([first.name, first.status], ['Bear Creek', 'Producer']);
  assert.match(first.note, /Also called: Big Bear/);
  const { message } = (await rows('SELECT message FROM meta.sync_run WHERE source_code <> $1 ORDER BY id DESC LIMIT 1', ['mine_repeats']))[0];
  assert.match(message, /7 records kept, of 5 minerals; 4 are placers/);
  assert.match(message, /4 are shown but not counted for one mineral or more/);
});

test('Utah: RE is rhenium, and the source says how important each is', async () => {
  const utah = (n, commodity, more) => row(at(n * 1000), { SITE_NAME: 'U' + n, COMMODITY: commodity, UTM_E_NAD83: 300000 + n, UTM_N_NAD83: 4300000, ...more });
  await load('mines_ut', [
    utah(1, 'CU MO RE', {}), utah(2, 'BE F REE', { MAJOR: 'BE', MINOR: 'REE', OCCURRENCE: 'F' }), utah(3, 'TH U', {}), utah(4, 'P F', {}), utah(5, 'U TH CE LA Y', {}), utah(6, 'FE', {}), utah(5, 'F', {}),
  ]);
  assert.deepEqual(await holds('mines_ut', 'F', 'REE'), { 'ut:300002-4300000': 'F, REE', 'ut:300004-4300000': 'F phosphate', 'ut:300005-4300000': 'REE', 'ut:300005-4300000#2': 'F' });
  assert.deepEqual((await rows("SELECT code, importance FROM geo.mrds_commodity WHERE dep_id = 'ut:300002-4300000' AND code <> 'BE' ORDER BY code")).map((r) => r.importance), ['Tertiary', 'Secondary']);
});

test('Wyoming: T is shown as a trace, and fluorite counts only as an industrial mineral or by name', async () => {
  const wyoming = (n, more) => row(at(n * 1000), { Site_ID: n, Site_Name_Primary: 'W' + n, ...more });
  await load('mines_wy', [
    wyoming(1, { CS_REE: 'T' }), wyoming(2, { CS_REE: 'OA', Site_Desc: 'approx. location after Mott' }), wyoming(3, { Other_Commodities: 'K2O; REE' }), wyoming(4, { Major_Minerals: 'chalcopyrite; fluorite' }),
    wyoming(5, { Major_Minerals: 'fluorite; jasper', CS_OtherIndusMin: 'RO' }), wyoming(6, { Major_Minerals: 'fluorapatite; quartz', CS_OtherIndusMin: 'RO' }), wyoming(7, { Site_Name_Primary: 'fluorite prospects' }), wyoming(8, { CS_REE: ' ' }),
  ]);
  assert.deepEqual(await holds('mines_wy', 'F', 'REE'), { 'wy:1': 'REE trace', 'wy:2': 'REE', 'wy:3': 'REE', 'wy:5': 'F', 'wy:7': 'F' });
  const all = await stored('mines_wy');
  assert.match(all['wy:1'].note, /REE is coded T, probably a trace/);
  assert.match(all['wy:2'].note, /approximate/);
});

test('Wyoming: samples of one prospect at one point are one record', async () => {
  const sampled = (n, name, second, place, code) => row(place, { Site_ID: n, Site_Name_Primary: name, Site_Name_Secondary: second, CS_REE: code });
  await load('mines_wy', [
    sampled(1, 'LC-5A', 'Stove Leg prospect', at(0), 'T'), sampled(2, 'LC-5B', 'stove leg prospect', at(0), 'OA'),
    sampled(3, 'LC-9', 'stove leg prospect', at(3000), 'OA'), sampled(4, 'Other', null, at(0), 'OA'),
  ]);
  assert.deepEqual(await holds('mines_wy'), { 'wy:1': 'REE', 'wy:3': 'REE', 'wy:4': 'REE' });
  assert.match((await stored('mines_wy'))['wy:1'].note, /Samples of one place: LC-5A; LC-5B/);
});

test('USMIN: one record per deposit, its middle point, without the districts', async () => {
  const usmin = (site, feature, commodity, place, group = 'Mineral Occurrence') => row(place, { Site_ID: site, Ftr_ID: feature, Ftr_Name: 'Hall Group, ' + feature, Ftr_Group: group, Ftr_Type: 'Deposit', Commodity: commodity, Pt_Def: 'Center of pit' });
  await load('mines_usmin', [
    usmin('NV1', 'a', 'thorium', at(0)), usmin('NV1', 'b', 'rare-earth elements (1)', at(1000)), usmin('NV1', 'c', 'thorium', at(2500)), usmin('NV1', 'd', 'rare earth elements', at(1100), 'Mine Feature'),
    usmin('NV1', 'e', 'fluorite', at(1200), 'Mineral Region'), usmin('NV2', 'f', 'rare earth elements', at(9000), 'Mineral Region'), usmin('NV3', 'g', 'fluorspar (2)', null),
  ]);
  const all = await stored('mines_usmin');
  assert.deepEqual(Object.keys(all), ['usmin:NV1']);
  assert.deepEqual([all['usmin:NV1'].name, all['usmin:NV1'].holds], ['Hall Group', 'REE, TH']);
  assert.match(all['usmin:NV1'].note, /One of 4 points the USGS gives for this deposit, the farthest 1.5 km away\. Position: Center of pit\./);
  assert.match((await rows('SELECT message FROM meta.sync_run WHERE source_code <> $1', ['mine_repeats']))[0].message, /1 record of them has no usable position/);
});

test('Montana is put together by mine, Nevada leaves out its old map, Colorado is read from coordinates', async () => {
  const montana = (id, commodity) => row(at(0), { AimId: id, Name: 'M ' + id, commodity, MRDS: 'W006948', PropType: 'LODE' });
  await load('mines_mt', [montana('1', 'FLUORINE'), montana('1', 'PHOSPHATE'), montana('2', 'RARE-EARTH'), montana('2', 'FLUORINE'), montana('3', 'THORIUM')]);
  assert.deepEqual(await holds('mines_mt'), { 'mt:1': 'F phosphate, P', 'mt:2': 'F, REE', 'mt:3': 'TH' });

  const critical = [row(null, { Commodity: 'Fluorspar (CaF2)', Site_Name: 'Daisy Mine', Production: 'Yes', Longitude__WGS84_: LON, Latitude__WGS84_: LAT }), row(at(50000), { Commodity: 'Lanthanum', Site_Name: 'Pit' }), row(null, { Commodity: 'Fluorspar (CaF2)', Site_Name: 'Nowhere' })];
  const industrial = [row(at(4000), { Commodity: 'Fluorspar', Number: 31, Name: 'Daisy' }), row(at(30000), { Commodity: 'Fluorspar', Number: 7, Name: 'Lone' }), row(at(31000), { Commodity: 'Ba', Number: 8, Name: 'Barite' })];
  await load('mines_nv', critical, industrial);
  assert.deepEqual(Object.keys(await stored('mines_nv')).sort(), ['nv:ba-8', 'nv:daisy-mine:-116.950,39.050', 'nv:fluorspar-7', 'nv:pit:-116.371,39.050']);

  const colorado = (id, text, system = 'NAD1983 UTM Zone 13N Meters') => row(null, { GenericPoi: id, Name: id, LCST: 'uncertain', MNZ: text, MNZ2: ' ', X: -400000, Y: 4340000, CoordSys: system });
  await load('mines_co', [colorado('X1', 'Quartz, fluorite.'), colorado('X2', 'A non-fluorescent mineral'), colorado('X3', 'Samarskite (euxenite?).'),
    colorado('X4', 'Not visible, but probably occurs in heavy minerals such as zircon and monazite.'), colorado('X5', 'It appeared to be thorium or rare-earth minerals.'), colorado('X6', 'Appears to be associated with limonite, but barite, fluorite are present.')]);
  assert.deepEqual(await holds('mines_co', 'F', 'REE'), { 'co:X1': 'F', 'co:X3': 'REE', 'co:X6': 'F' });
  assert.match((await stored('mines_co'))['co:X1'].note, /read from the description.*uncertain/);
  await assert.rejects(load('mines_co', ['X1', 'X2', 'X3', 'X4', 'X5', 'X6'].map((id) => colorado(id, 'Fluorite', 'State Plane'))), /unknown system/);
});

test('New Mexico and Oregon are read, and records just over the border are kept', async () => {
  const newMexico = (id, present, lon) => row([lon, LAT], { Mine_Id: id, Mine_Name: id, Commodities_produced: 'none', Commodities_Present_not_Produced: present, Deposit_Type: 'carbonatite' });
  const uranium = (id, present) => row([-115, LAT], { Mine_id: id, Mine_name: id, Commodity_: 'uranium', Commoditie: ' ', Commodit_1: present, Type_of_de: 'sandstone uranium' });
  await load('mines_nm', [newMexico('N1', 'U, Th, REE', -115), newMexico('N2', 'REE', -113.98), newMexico('N3', 'REE', -112)], [uranium('N1', 'V')], [], [], [uranium('N4', ' '), uranium('N5', 'U?')]);
  assert.deepEqual(await holds('mines_nm'), { 'nm:N1': 'REE, TH, U, V', 'nm:N2': 'REE', 'nm:N4': 'U' });
  const all = await stored('mines_nm');
  assert.deepEqual(Object.values(all).map((r) => [r.dep_id, r.state]).sort(), [['nm:N1', 'NV'], ['nm:N2', 'UT'], ['nm:N4', 'NV']]);
  await load('mines_or', [row(at(0), { MILO_ID: 'ID_1', SiteName: 'Rome', Commodity: 'fluorspare and cryolite' }), row(at(0), { MILO_ID: 'ID_2', SiteName: 'S', Commodity: 'borrow/fill/topsoil' })]);
  assert.deepEqual(await holds('mines_or'), { 'or:ID_1': 'F' });
});

test("Nevada's gold list: the main metal first, a last Z is zinc, and its remark is no part of the name", async () => {
  const gold = (DEPOSIT, MINE, COM_MAJOR, COM_OTHERS, n, more = {}) => row(at(n * 3000), { DEPOSIT, MINE, COM_MAJOR, COM_OTHERS, HOST_ROCK: 'Volcanic::Rhyolitic tuff', STATUS: '1996: Exploration', ...more });
  await load('mines_nv_gold', [gold('Carlin (See individual deposits)', ' ', 'Au', 'Ag, Cu, Pb, Z', 0, { DEPOSIT_TY: 'Vein' }), gold('Black', 'Black Pit', 'Ag', 'Au?, Hg', 1, { DEPOSIT_TY: 'Placer' }), gold('Same', 'Same', 'Au', ' ', 2), gold('Same', 'Same', 'Au', ' ', 2)]);
  assert.deepEqual(Object.values(await holds('mines_nv_gold')), ['AG, AU, CU, PB, ZN', 'AG, HG', 'AU', 'AU']);
  const [carlin, black, , twin] = Object.values(await stored('mines_nv_gold'));
  assert.deepEqual([carlin.name, carlin.status, carlin.note], ['Carlin', '1996: Exploration', 'Deposit type: Vein. Host rock: Volcanic, Rhyolitic tuff.']);
  assert.match(black.note, /^Deposit: Black\. /);
  assert.match(twin.dep_id, /#2$/);
  assert.deepEqual(Object.values(await kinds('mines_nv_gold')), ['lode', 'placer']);
  assert.deepEqual((await rows("SELECT code, importance FROM geo.mrds_commodity WHERE dep_id = $1 AND code IN ('AU', 'ZN') ORDER BY 1", [carlin.dep_id])).map((r) => r.importance), ['Primary', 'Secondary']);
});

test("Wyoming's uranium: mines and prospects count, low samples and phosphate rock are shown, plants and rumours are left out", async () => {
  let n = 0;
  const place = (globalid, fields) => row(at((n += 1) * 2000), { globalid, name: 'P ' + globalid, ...fields });
  const found = (id, occurrencetype, chemicalanalysis_cuppm, more = {}) => place(id, { occurrencetype, chemicalanalysis_cuppm, radiometricanalysis_euppm: null, ...more });
  await load('mines_wy_u', [place('{a}', { facilitytype: 'ISR production area', status: 'Producer' }), place('b', { facilitytype: 'ISR plant' })],
    [place('c', { status: 'Past Producer', totaloreproduced_tons: 5272.4, avgproducedoregrade_percentu3o8: 0.12000000000000001, hasbyproductv2o5: 'Y', locationconfidence: 'D - Site is located to Section', alternativename: 'X | Y' }), place('d', { oreminerals: 'Carnotite | Autunite', hasbyproductv2o5: 'Y' })],
    [found('e', 'Chemical analysis', 500), found('f', 'Chemical analysis', 499), found('g', 'Prospect', 76), found('h', 'Prospect', null), found('i', 'Unverified occurrence', 900), found('j', 'Radioactive anomaly', null),
      found('k', 'Radiometric analysis', null, { radiometricanalysis_euppm: 2120 }), found('l', 'Chemical analysis', 900, { oredeposittype: 'Marine phosphorite' }), found('m', 'Prospect', 900, { hostformations: 'Phosphoria Formation' }),
      found('n', 'Chemical analysis', 900, { oredeposittype: 'Beach placer' })]);
  assert.deepEqual(await holds('mines_wy_u'), { 'wyu:ia': 'U', 'wyu:mc': 'U, V trace', 'wyu:md': 'U, V', 'wyu:oe': 'U', 'wyu:of': 'U sample', 'wyu:og': 'U', 'wyu:oh': 'U', 'wyu:ok': 'U sample', 'wyu:ol': 'U phosphate', 'wyu:om': 'U phosphate', 'wyu:on': 'U' });
  assert.equal((await stored('mines_wy_u'))['wyu:mc'].note, 'Produced 5,272 tons of ore at 0.12% U3O8. The survey marks vanadium as a by-product, without an amount. The position is known to the section only. Also called: X, Y.');
  assert.deepEqual(await kinds('mines_wy_u'), {});
});

test('what Utah says of the geology is kept for the reader, apart from the note', async () => {
  await load('mines_ut', [row(at(0), { SITE_NAME: 'APEX', COMMODITY: 'CU', MAJOR: 'CU', UTM_E_NAD83: '1', UTM_N_NAD83: '2', SYNONYM: 'DIXIE', DEP_MODEL: '22C POLYMETALLIC VEINS', HR_FORMATION: 'CALLVILLE LIMESTONE', HR_TYPE: 'LIMESTONE',
    ALTERATION: 'ARGILLIC; SILICIC', STRIKE: 'N 10 E', DIP: 'VERTICAL', IGNEOUS_NAME: 'UNKNOWN', PRODUCTION: 'None', WORKINGS: 'NONE', PRODUCT_COM: 'NONE', WORK_DEPTH_FT: '1400', GEOLOGY_COM: 'ORE IN A FAULT.' })]);
  const [mine] = await rows("SELECT note, geology FROM geo.mrds WHERE source_code = 'mines_ut'");
  assert.deepEqual(mine, { note: 'Also called: DIXIE.', geology: 'Deposit model: Polymetallic veins. Host rock: Callville limestone, Limestone. Alteration: Argillic; silicic. Strike and dip: N 10 E, VERTICAL. Production: None. Workings: None. Depth of workings: 1400 feet. Remarks: Ore in a fault.' });
});

const NM_TITLES = ['Mine_id', 'Mine_name', 'Lat_DD', 'Long_DD', 'Coor_system', 'Location_assurrance', 'Commodities_produced', 'Commodities_present_not_produced', 'Operating_status', 'Development', 'Host_formation', 'Type_of_deposit', 'References', 'USGS_Deposit_Id_number'];
const sheetOf = (sheet, lines, titles = NM_TITLES) => {
  const cells = (list, r) => '<row r="' + r + '">' + list.map((v, i) => (v === null ? '' : '<c r="' + String.fromCharCode(65 + i) + r + '" t="inlineStr"><is><t>' + v + '</t></is></c>')).join('') + '</row>';
  return zipOf({
    'xl/workbook.xml': '<workbook><sheets><sheet name="' + sheet + '" sheetId="1" r:id="rId1"/></sheets></workbook>', 'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst></sst>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' + [titles, ...lines].map((l, i) => cells(l, i + 1)).join('') + '</sheetData></worksheet>',
  });
};
const mine = (id, present, { deposit = 'pegmatite', produced = 'none', system = 'NAD27', name = 'Mine ' + id, lon = -115, usgs = null } = {}) => [id, name, '39.05', String(lon), system, 'est topo', produced, present, 'inactive', 'pits', null, deposit, null, usgs];
const loadFiles = (ree, w, li) => thenRepeats(syncMines('mines_nm_lists', { read: async (url) => (/REE_mines/.test(url) ? ree : /Tugnsten/.test(url) ? w : /Lithium/.test(url) ? li : assert.fail(url)) })(db, null));

test("New Mexico's three files are one list, moved from NAD27, and join the mine of the same number", async () => {
  await load('mines_nm', [row([-115.02, LAT], { Mine_Id: 'A', Mine_Name: 'Other name', Commodities_Present_not_Produced: 'U' })], [], [], [], []);
  const li = sheetOf('Mines', [mine('C', 'Li'), mine('B', 'Li, Be')]);
  await loadFiles(sheetOf('MinesData', [mine('A', 'U, ? Cr, REE'), mine('B', 'REE?, Co,? ? Ni?, F', { produced: 'Li' }), mine('D', 'REE, Au', { deposit: 'placer REE', name: 'unknown' })]), sheetOf('Mines', [mine('M', 'W', { deposit: 'mill' }), mine('E', 'W\nMo', { lon: -115.2 })]), li);
  assert.deepEqual(await holds('mines_nm_lists'), { 'nml:A': 'REE, U', 'nml:B': 'BE, F, LI', 'nml:C': 'LI', 'nml:D': 'AU, REE placer', 'nml:E': 'MO, W' });
  const all = await stored('mines_nm_lists');
  assert.equal(all['nml:A'].twin, 'nm:A'); // 1.7 km apart and named otherwise, but one number
  assert.deepEqual([all['nml:D'].name, all['nml:E'].twin], [null, null]);
  assert.match(all['nml:A'].note, /an estimate\. Deposit type: pegmatite\. Workings: pits/);
  const [{ moved }] = await rows("SELECT ST_Distance(geom::geography, ST_SetSRID(ST_MakePoint(-115, 39.05), 4326)::geography) AS moved FROM geo.mrds WHERE dep_id = 'nml:C'");
  assert.ok(moved > 50 && moved < 120, 'moved ' + moved + ' m');

  const five = ['A', 'B', 'C', 'D', 'E'].map((id) => mine(id, 'REE'));
  await assert.rejects(loadFiles(sheetOf('MinesData', five.map((l) => l.with(4, 'NAD83'))), sheetOf('Mines', []), li), /unknown system, NAD83/);
  await assert.rejects(loadFiles(sheetOf('MinesData', five, NM_TITLES.with(2, 'Latitude')), sheetOf('Mines', []), li), /no column Lat_DD/);
  await assert.rejects(loadFiles(sheetOf('Renamed', five), sheetOf('Mines', []), li), /no sheet called MinesData/);
  assert.equal(Object.keys(await stored('mines_nm_lists')).length, 5);
});

test("Colorado's old workings: one record per area, doubts and quarries left out", async () => {
  let id = 0;
  const opening = (UniqueID, COMMOD_T, metres, more = {}) => row(at(metres), { FID: (id += 1), UniqueID, SITENAME_1: 'AREA ' + UniqueID, SITENAME_2: ' ', HTYPE: 'adit', COMMOD: 'metals', COMMOD_T, ...more });
  await load('mines_co_aml', [opening('1', 'GOLD,SILVR,ZNC', 0), opening('1', 'AU/AG', 100), opening('1', ' ', 90000), opening('1', 'COPPER(?)', 1300, { HTYPE: 'prospect hole' }), opening('1', 'CU', 1200, { HTYPE: 'not available' }),
    opening('2', '? GOLD/BASE METALS', 5000), opening('3', 'GRAVEL,YTTRIUM', 10000), opening('4', 'BUILDING STONE', 15000), opening('5', ' ', 20000, { COMMOD: 'uranium' }), opening('11', 'industrial material', 50000, { COMMOD: 'uranium' }), opening('12', ' ', 55000, { COMMOD: 'uranium', COMMENTS: '100- No radioactivity above background.' }),
    opening('13', 'GOLD', 60000, { CONDITION: 'feature is said to exist but was searched for and not found' }), opening('14', 'GOLD', 65000, { SITENAME_1: 'ABOVE BLACK PLACER' }), opening('6', 'COPPER OR IRON, PB', 25000),
    opening('7', 'GOLD PLACER', 30000), opening('8', 'POSSIBLE GOLD,SILVER', 35000), opening('9', 'COPPER,LEAD,RUBY ANT', 40000), opening('10', 'AG,AU,CU, POSSBLY FE', 45000)]);
  assert.deepEqual(await holds('mines_co_aml'), { 'aml:1': 'AG, AU, CU, ZN', 'aml:3': 'REE', 'aml:5': 'U', 'aml:6': 'PB', 'aml:7': 'AU', 'aml:9': 'CU, PB', 'aml:10': 'AG, AU, CU', 'aml:11': 'U', 'aml:14': 'AU' });
  assert.equal((await stored('mines_co_aml'))['aml:1'].note, 'Old workings found by the survey of the 1990s: 3 adits, 1 opening of another kind, 1 prospect hole. They lie apart, the farthest 1.1 km away.');
  assert.deepEqual(await kinds('mines_co_aml'), { 'aml:7': 'placer' });
});

test('an area of old workings joins the mine of its metal nearby whatever its name, and stays apart from another metal', async () => {
  await mrds('M1', 'Smith Mine', at(0), ['Gold']);
  const area = (UniqueID, COMMOD_T, metres) => row(at(metres), { FID: Number(UniqueID), UniqueID, SITENAME_1: 'BEAR GULCH ' + UniqueID, HTYPE: 'adit', COMMOD: 'metals', COMMOD_T });
  await load('mines_co_aml', [area('1', 'GOLD', 400), area('2', 'COPPER', -400), area('3', 'GOLD', 700)]);
  const all = await stored('mines_co_aml');
  assert.deepEqual(['1', '2', '3'].map((n) => all['aml:' + n].twin), ['M1', null, null]);
});

test('a metal of an area counts only where no mine beside it counts for it, and again when that mine is gone', async () => {
  await mrds('M1', 'Elkhorn', at(0), ['Silver']);
  await mrds('M2', 'Smith', at(300), ['Lead', 'Zinc']);
  await load('mines_co_aml', [row(at(100), { FID: 1, UniqueID: '1', SITENAME_1: 'ELKHORN MINE', HTYPE: 'adit', COMMOD: 'metals', COMMOD_T: 'AG,PB,CU' })]);
  assert.deepEqual([(await stored('mines_co_aml'))['aml:1'].twin, await holds('mines_co_aml')], ['M1', { 'aml:1': 'AG, CU, PB beside' }]);
  // Read again, a list keeps its marks until the repeats are marked anew.
  await syncMines('mines_co_aml')(db, serves([[row(at(100), { FID: 1, UniqueID: '1', SITENAME_1: 'ELKHORN MINE', HTYPE: 'adit', COMMOD: 'metals', COMMOD_T: 'AG,PB,CU' })]]));
  assert.deepEqual([(await stored('mines_co_aml'))['aml:1'].twin, await holds('mines_co_aml')], ['M1', { 'aml:1': 'AG, CU, PB beside' }]);
  await db.query("DELETE FROM geo.mrds WHERE dep_id = 'M2'");
  await markMineRepeats(db);
  assert.deepEqual(await holds('mines_co_aml'), { 'aml:1': 'AG, CU, PB' });
});

test('a mine is found again by its second name, by a number written otherwise, and by the number its source states', async () => {
  await mrds('10000001', 'South Mouth Deposit', at(0), ['Gold']);
  await mrds('10000002', 'Jack #2', at(5000), ['Uranium']);
  await mrds('10000003', 'Whitetop Hill Prospect', at(20000), ['REE']);
  await mrds('10000004', 'No. 1 Claim', at(30000), ['Uranium']);
  await load('mines_nv_gold', [row(at(200), { DEPOSIT: 'South Mouth', MINE: 'Fondaway Canyon Mine', COM_MAJOR: 'Au' })]);
  const place = (globalid, name, metres, more = {}) => row(at(metres), { globalid, name, status: 'Past Producer', ...more });
  await load('mines_wy_u', [], [place('a', 'Jack no. 2', 5300), place('b', 'Number 1', 30300)], []);
  await load('mines_nm', [row(at(21200), { Mine_Id: 'W', Mine_Name: 'White Top Hill', Commodities_Present_not_Produced: 'REE' })], [], [], [], []);
  const lonOf = (metres) => at(metres)[0];
  await loadFiles(sheetOf('MinesData', [mine('W', 'REE', { name: 'White Top Hill', lon: lonOf(21200), usgs: '10000003, 10099999' }), mine('F', 'REE', { name: 'Far', lon: lonOf(40000), usgs: '10000003' }),
    mine('T', 'REE', { name: 'Rare Metals North Trench', lon: lonOf(50000) }), mine('S', 'REE', { name: 'Rare Metals Pits', lon: lonOf(50100) })]), sheetOf('Mines', []), sheetOf('Mines', []));
  const twin = Object.fromEntries((await rows("SELECT dep_id, duplicate_of FROM geo.mrds WHERE source_code <> 'usgs_mrds'")).map((r) => [r.dep_id, r.duplicate_of]));
  assert.deepEqual(twin, { 'nvau:south-mouth-fondaway-canyon-mine:-116.948,39.050': '10000001', 'wyu:ma': '10000002', 'wyu:mb': null, 'nm:W': '10000003', 'nml:W': '10000003', 'nml:F': null, 'nml:S': null, 'nml:T': 'nml:S' });
});

test('two producing mines are never one nameless record, a place plotted many times is one, and a group adds nothing to its deposits', async () => {
  await mrds('M1', 'Unknown', at(0), ['Uranium']);
  const ore = (globalid, metres) => row(at(metres), { globalid, name: 'Mine ' + globalid + globalid + globalid, status: 'Past Producer', totaloreproduced_tons: 100 });
  const copy = (globalid, metres, n) => row(at(metres), { globalid, name: 'Trend', plss: 'secs. 1-3', occurrencetype: 'Chemical analysis', chemicalanalysis_cuppm: 848, locationnotes: 'Plotted in multiple sections due to uncertain location.', occurrencenotes: n === 1 ? 'Drilled once.' : '(' + n + ' of 3) Drilled.' });
  const two = (globalid, metres, n) => row(at(metres), { globalid, name: 'Uplift', plss: 'secs. 5-6', occurrencetype: 'Chemical analysis', chemicalanalysis_cuppm: 900, locationnotes: 'Two locations.', occurrencenotes: '(' + n + ' of 2) Seen.' });
  await load('mines_wy_u', [], [ore('x', 400), ore('y', -180)], [copy('c', 10000, 1), copy('d', 11600, 2), copy('e', 13200, 3), two('g', 30000, 1), two('h', 31500, 2), row(at(20000), { globalid: 'f', name: 'B', occurrencetype: 'Chemical analysis', chemicalanalysis_cuppm: 9000, occurrencenotes: 'Analyses-unverified. Rich.' })]);
  const all = await stored('mines_wy_u');
  assert.deepEqual(Object.entries(all).map(([id, r]) => [id, r.twin]).sort(), [['wyu:mx', null], ['wyu:my', 'M1'], ['wyu:od', null], ['wyu:og', null], ['wyu:oh', null]]);
  assert.match(all['wyu:od'].note, /plots it at 3 points, the farthest 1\.6 km away/);

  const gold = (DEPOSIT, metres, more = {}) => row(at(metres), { DEPOSIT, MINE: ' ', COM_MAJOR: 'Au', ...more });
  await load('mines_nv_gold', [gold('Bunce (See individual deposits)', 0), gold('North Zone', 600, { RESERVES_R: 'x'.repeat(200) + '; 12,000 tons, 0.05 opt Au; 9,2' }), gold('Alone (See individual deposits)', 50000)]);
  assert.deepEqual(Object.values(await holds('mines_nv_gold')).sort(), ['AU', 'AU', 'AU group']);
  assert.match(Object.values(await stored('mines_nv_gold')).find((r) => r.name === 'North Zone').note, /0\.05 opt Au \.\.\. \(cut off in the source\)\.$/);
});

test('a mine of the name on the spot goes before a number that leads farther off, and before a nameless record nearer by', async () => {
  await mrds('10000001', 'Columbite Placer', at(0), ['Niobium', 'Tantalum']);
  await mrds('10000002', 'Ranch Deposits', at(2500), ['Niobium']);
  await mrds('10000003', 'Unknown', at(20000), ['Uranium']);
  await mrds('10000004', 'Sundog Mine', at(20500), ['Uranium']);
  await mrds('10000005', 'Hoosier Girl Prospects', at(60000), ['REE']);
  await mrds('10000006', 'Hoosier Girl', at(60200), ['REE']);
  await mrds('10000007', 'Old Hickory', at(60500), ['REE', 'Copper']);
  const file = (...list) => loadFiles(sheetOf('MinesData', list), sheetOf('Mines', []), sheetOf('Mines', []));
  await file(mine('A', 'Nb, Ta', { name: 'Columbite Placer', lon: at(200)[0], usgs: '10000002' }), mine('H', 'REE, Cu', { name: 'Hoosier Girl South', lon: at(60600)[0], usgs: '10000005' }));
  assert.equal((await stored('mines_nm_lists'))['nml:H'].twin, '10000005');
  await load('mines_wy_u', [], [['a', 'Sundog', 20150], ['b', 'Sun Heald', 20250]].map(([globalid, name, metres]) => row(at(metres), { globalid, name, status: 'Past Producer', totaloreproduced_tons: 5 })), []);
  assert.deepEqual([(await stored('mines_nm_lists'))['nml:A'].twin, ...Object.values(await stored('mines_wy_u')).map((r) => r.name + ' ' + r.twin).sort()], ['10000001', 'Sun Heald 10000003', 'Sundog 10000004']);
});

test('mines that a list gives one by one stay apart: one nameless record, a record of another mine of the list, a group point, and numbers that begin alike', async () => {
  await mrds('10000001', 'Unknown', at(0), ['Tungsten']);
  await mrds('10000002', 'Big Ben', at(20000), ['REE']);
  await mrds('10000003', 'Long Park 15', at(40000), ['Uranium']);
  await mrds('10000004', 'Caywood #1, #2', at(50000), ['Uranium']);
  const m = (id, all, name, metres, usgs) => mine(id, all, { name, lon: at(metres)[0], usgs });
  await loadFiles(sheetOf('MinesData', [m('A', 'W', 'Irish Rose', 300), m('B', 'W', 'Victorio', 450), m('C', 'REE', 'Big Ben', 21500, '10000002'), m('D', 'REE', 'Anaconda', 20300)]), sheetOf('Mines', []), sheetOf('Mines', []));
  const twins = Object.fromEntries(Object.entries(await stored('mines_nm_lists')).map(([id, r]) => [id, r.twin]));
  assert.deepEqual(twins, { 'nml:A': '10000001', 'nml:B': null, 'nml:C': '10000002', 'nml:D': null });

  const gold = (DEPOSIT, MINE, metres) => row(at(metres), { DEPOSIT, MINE, COM_MAJOR: 'Au' });
  await load('mines_nv_gold', [gold('Genesis-Bluestar (See individual deposits)', 'Genesis Mine', 60430), gold('Genesis', 'Genesis Mine', 60000), gold('Blue Star', 'Genesis Mine', 60860)]);
  assert.equal((await rows("SELECT 1 FROM geo.mrds WHERE source_code = 'mines_nv_gold' AND duplicate_of IS NULL")).length, 2);

  await load('mines_wy_u', [], [['a', 'Long Park 1', 40300], ['b', 'Midnight (Caywood No. 1, No Name)', 50300]].map(([globalid, name, metres]) => row(at(metres), { globalid, name, status: 'Past Producer', totaloreproduced_tons: 5 })), []);
  assert.deepEqual(Object.fromEntries(Object.values(await stored('mines_wy_u')).map((r) => [r.name, r.twin])), { 'Long Park 1': null, 'Midnight (Caywood No. 1, No Name)': '10000004' });
});

test('an incomplete source changes nothing', async () => {
  const good = Array.from({ length: 12 }, (_, i) => idaho('B' + i, 'Mine ' + i, 'rare-earths', at(i * 1000)));
  await load('mines_id', good);
  const same = async () => assert.equal(Object.keys(await stored('mines_id')).length, 12);
  const refused = async (client, why) => {
    await assert.rejects(syncMines('mines_id')(db, client), why);
    await same();
    assert.equal((await rows('SELECT status FROM meta.sync_run ORDER BY id DESC LIMIT 1'))[0].status, 'failed');
  };
  await refused(serves([good], { lost: 1 }), /1 of 12 listed records could not be read/);
  await refused(serves([good], { unlisted: 1 }), /Nothing was changed/);
  await refused(serves([good.slice(0, 9)]), /more than 10% fewer/);
  await refused(serves([[]]), /no records/);
  await refused(serves([good.map((r) => idaho(r.properties.IGSID, 'x', 'peat', at(0)))]), /no record of a mineral/);
  await refused(serves([good.map((r, i) => (i < 5 ? r : idaho(r.properties.IGSID, 'x', 'peat', at(0))))]), /only 5 usable records/);
  await refused(serves([[...good, good[0]]]), /B0 is used by more than one record/);
  await refused(serves([[...good, idaho(null, 'x', 'rare-earths', at(0))]]), /no number of its own/);
});

test('a second load replaces the rows of its own source only', async () => {
  await mrds('10000001', 'Other', at(90000), ['Gold']);
  await load('mines_nm', [row(at(50000), { Mine_Id: 'N1', Mine_Name: 'N1', Commodities_Present_not_Produced: 'REE' })], [], [], [], []);
  await load('mines_id', [idaho('C1', 'One', 'rare-earths', at(0)), idaho('C2', 'Two', 'fluorite', at(5000))]);
  const seen = [];
  await syncMines('mines_id')(db, serves([[idaho('C1', 'One', 'rare-earths, fluorite', at(0)), idaho('C3', 'Three', 'fluorite', at(9000))]]), { onProgress: (n, of) => seen.push([n, of]) });
  assert.deepEqual(seen, [[2, 2]]);
  assert.deepEqual(await holds('mines_id'), { 'id:C1': 'F, REE', 'id:C3': 'F' });
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.mrds'))[0].n, 4);
});

const twins = async () => Object.fromEntries((await rows('SELECT dep_id, duplicate_of FROM geo.mrds WHERE duplicate_of IS NOT NULL ORDER BY 1')).map((r) => [r.dep_id, r.duplicate_of]));
const other = async (id, code, name, place, held, more = {}) => {
  await db.query('INSERT INTO geo.mrds (dep_id, site_name, state, source_code, mrds_number, geom) VALUES ($1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint($6, $7), 4326))', [id, name, 'NV', code, more.number ?? null, ...place]);
  for (const [i, h] of held.entries()) {
    const [n, whyNot = null] = h.split('/');
    await db.query("INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance, counts, why_not) VALUES ($1, $2, $3, $3, 'Unknown', $4, $5)", [id, i, n, whyNot === null, whyNot]);
  }
};
const F = 'Fluorine-Fluorite';
// The records that count, by the app's own rule, with only what counts in it.
const counting = async (code) => (await rows(
  `SELECT m.dep_id FROM geo.mrds m JOIN app.commodity c ON c.code = $1 WHERE ${countsFor('m', 'c')}
      AND EXISTS (SELECT 1 FROM geo.mrds_commodity x WHERE x.dep_id = m.dep_id AND x.counts AND x.name = ANY (c.mrds_aliases)) ORDER BY 1`, [code]
)).map((r) => r.dep_id);

test('repeats: by MRDS number, by name, by commodity nearby, and never by a district', async () => {
  await mrds('10000001', 'Snowbird Mine', at(0), ['REE']);
  await mrds('10000002', 'Snowbird', at(50), ['REE', F], { twin: '10000001' });
  await mrds('60000003', 'Big District', at(20000), ['REE'], { district: true });
  await mrds('10000004', 'Silver Hill', at(40000), ['Silver']);
  await other('usmin:1', 'mines_usmin', 'Something else', at(450), ['REE']); // same commodity within 500 m
  await other('usmin:2', 'mines_usmin', 'Too far', at(700), ['REE']);
  await other('id:1', 'mines_id', 'Big District', at(20000), ['REE']);
  await other('id:2', 'mines_id', 'Silver Hill', at(40400), ['REE']); // same name
  await other('id:3', 'mines_id', 'Silver Hill Prospect', at(40050), [F]); // nearly the same name, very near
  await other('id:4', 'mines_id', 'Silver Hill Claims', at(40250), ['REE/placer']); // nearly the same name, not so near
  await other('id:5', 'mines_id', 'Far', at(80000), ['REE'], { number: '10000001' }); // the source names the record
  await other('id:6', 'mines_id', 'Gone', at(82000), ['REE'], { number: 'W006948' });
  assert.equal(await markMineRepeats(db), 4);
  assert.deepEqual(await twins(), { 10000002: '10000001', 'id:2': '10000004', 'id:3': '10000004', 'id:5': '10000001', 'usmin:1': '10000001' });
  assert.deepEqual(await counting('ree'), ['10000001', 'id:1', 'id:2', 'id:6', 'usmin:2']); // Silver Hill lacks rare earths, so its repeat counts
  assert.deepEqual(await counting('f'), ['10000002', 'id:3']);
});

test('records of one source stay apart unless named alike, and what does not count joins only by name', async () => {
  await other('id:1', 'mines_id', 'Carbonatite deposit', at(0), ['REE']);
  await other('id:2', 'mines_id', 'Carbonatite deposit', at(50), ['REE']);
  await other('id:3', 'mines_id', 'Silver Queen', at(5000), ['REE']);
  await other('id:4', 'mines_id', 'Silver Queen', at(5300), ['REE']);
  await other('id:5', 'mines_id', 'Bear Creek', at(9000), ['REE/placer']);
  await other('mt:1', 'mines_mt', 'Other name', at(9010), ['REE']);
  await markMineRepeats(db);
  assert.deepEqual(await twins(), { 'id:4': 'id:3' });
});

test('one full name in two sources joins farther off, but only the nearest record of a source', async () => {
  await mrds('10000001', 'Zalla M Mine', at(0), [F]);
  await mrds('10000002', 'Zalla M Mine', at(1200), [F]); // of MRDS itself: not touched
  await other('wa:1', 'mines_wa', 'Zalla M. Mine', at(-900), [F]);
  await other('wa:2', 'mines_wa', 'Zalla M Mine', at(-1450), [F]);
  await other('wa:3', 'mines_wa', 'Zalla M Prospect', at(-700), [F]); // not the full name
  await mrds('10000005', 'Contact Peak', at(20000), ['Gold']);
  await other('wa:5', 'mines_wa', 'Contact Peak', at(20900), [F]); // nothing in common
  await markMineRepeats(db);
  assert.deepEqual(await twins(), { 'wa:1': '10000001' });
});

test('gold: different names are different mines, the name decides, and Oregon workings without one join a mine', async () => {
  await mrds('10000001', 'Redwing', at(0), ['Gold', 'Silver']);
  await mrds('10000002', 'Ozark Creek', at(300), ['Gold']);
  await other('id:1', 'mines_id', 'Ozark Creek', at(320), ['Gold', 'Silver']); // Redwing shares more
  await other('id:2', 'mines_id', 'Stoddard', at(-400), ['Gold']);
  await other('id:3', 'mines_id', 'Blue Lead', at(-80), ['Gold']);
  await other('mt:1', 'mines_mt', 'Redwing / B & B', at(-450), ['Gold']);
  await other('or:1', 'mines_or', 'prospect', at(20000), ['Gold']);
  await other('or:2', 'mines_or', 'prospect', at(20200), ['Gold']);
  await other('or:3', 'mines_or', 'Bonanza', at(20100), ['Gold'], { number: 'M055187' });
  await other('or:4', 'mines_or', 'Upper cut', at(21000), ['Gold'], { number: 'M055187' });
  await other('or:5', 'mines_or', 'Humbug', at(20300), ['Gold']);
  await db.query("UPDATE geo.mrds SET deposit_kind = CASE dep_id WHEN 'id:1' THEN 'placer' WHEN 'id:3' THEN 'lode' END WHERE dep_id LIKE 'id:%'");
  await markMineRepeats(db);
  assert.deepEqual(await twins(), { 'id:1': '10000002', 'id:3': '10000001', 'mt:1': '10000001', 'or:1': 'or:3', 'or:2': 'or:3', 'or:4': 'or:3' });
  // The placer is told by name; 80 m off under another name proves nothing.
  assert.deepEqual(await rows('SELECT dep_id, repeat_kind FROM geo.mrds WHERE repeat_kind IS NOT NULL'), [{ dep_id: '10000002', repeat_kind: 'placer' }]);
});

test('neighbours that a source lists beside the mine itself stay apart, unless at its very point or without a name', async () => {
  await mrds('10000001', 'No. 53 Thorium Deposit', at(0), ['REE']);
  await other('id:1', 'mines_id', 'No. 53 Thorium Deposit', at(20), ['REE']);
  await other('id:2', 'mines_id', 'No. 50 Thorium Deposit', at(430), ['REE']);
  await other('id:3', 'mines_id', 'Keystone', at(-14), ['REE']);
  await other('id:4', 'mines_id', 'Carbonatite deposit', at(-300), ['REE']);
  await other('mt:1', 'mines_mt', 'Other name', at(-400), ['REE']); // its source does not have No. 53
  await markMineRepeats(db);
  assert.deepEqual(await twins(), { 'id:1': '10000001', 'id:3': '10000001', 'id:4': '10000001', 'mt:1': '10000001' });
});

test('a record that does not count is shown, unless its mine counts or is shown already', async () => {
  await mrds('10000001', 'Elk City Placers', at(0), ['Gold']);
  await other('id:1', 'mines_id', 'Elk City Placers', at(50), ['REE/placer']); // MRDS does not know its rare earths
  await other('id:2', 'mines_id', 'Elk City Placers', at(80), ['REE/placer']); // once per mine
  await mrds('10000002', 'Hope', at(9000), ['Gold']);
  await other('id:3', 'mines_id', 'Hope', at(9050), ['REE/placer']);
  await other('mt:3', 'mines_mt', 'Hope', at(9080), ['REE']); // the mine counts
  await other('id:5', 'mines_id', 'Alone', at(20000), ['REE/placer']);
  await markMineRepeats(db);
  const shown = await rows(`SELECT m.dep_id FROM geo.mrds m JOIN app.commodity c ON c.code = 'ree' AND ${showsUncounted('m', 'c')} ORDER BY 1`);
  assert.deepEqual(shown.map((r) => r.dep_id), ['id:1', 'id:5']);
  assert.deepEqual(await counting('ree'), ['mt:3']);
});

test('repeats of repeats point to the first record, and a mine is not counted twice through two of them', async () => {
  await mrds('10000001', 'Alpha', at(0), ['Gold']);
  await mrds('10000002', 'Beta', at(400), ['REE']);
  await other('usmin:1', 'mines_usmin', 'Gamma', at(800), ['REE']); // by Beta
  await other('id:1', 'mines_id', 'Alpha', at(100), ['REE']); // Alpha by name, but Beta already counts for rare earths
  await other('id:2', 'mines_id', 'Delta', at(1200), ['REE']); // near Gamma, a repeat itself
  await mrds('10000005', 'Omega', at(9000), ['Gold']);
  await other('usmin:5', 'mines_usmin', 'Omega', at(9100), ['REE']); // counts for Omega
  await other('id:5', 'mines_id', 'Psi', at(9500), ['REE']); // so this one does not
  const expected = { 'id:1': '10000002', 'id:2': '10000002', 'id:5': '10000005', 'usmin:1': '10000002', 'usmin:5': '10000005' };
  await markMineRepeats(db);
  assert.deepEqual(await twins(), expected);
  assert.equal((await counting('ree')).length, 2);
  // Worked out afresh each time: a record that is gone leaves no trace, and records of MRDS are not touched.
  await markMineRepeats(db);
  assert.deepEqual(await twins(), expected);
  await db.query("DELETE FROM geo.mrds WHERE dep_id = '10000002'");
  await markMineRepeats(db);
  assert.deepEqual(await twins(), { 'id:1': '10000001', 'id:2': 'usmin:1', 'id:5': '10000005', 'usmin:5': '10000005' });
});

test('a new load of MRDS keeps the other records and joins them again', async () => {
  const site = (id, name, place) => row(place, { DEP_ID: id, SITE_NAME: name, Grade: 'A' });
  const holding = (id, name, importance, line) => row(null, { Record_ID: id, Line: line, Commodity_name: name, Commodity_code: name, Importance: importance });
  const usgs = (points) => serves([points, [holding('10000001', 'REE', 'Primary', 1), holding('10000002', F, 'Primary', 1), holding('10000002', 'Phosphorus-Phosphates', 'Primary', 2), holding('10000003', F, 'Primary', 1), holding('10000003', 'Phosphorus-Phosphates', 'Tertiary', 2)]]);
  await load('mines_id', [idaho('D1', 'One', 'rare-earths', at(0)), idaho('D2', 'Two', 'fluorite', at(5000))]);
  const points = [site('10000001', 'A', at(100)), site('10000002', 'B', at(5000)), site('10000003', 'C', at(20000))];
  await syncMrds(db, usgs(points));
  const marked = await syncMineRepeats(db);
  assert.match(marked.message, /^1 records? repeats? a mine/);
  assert.deepEqual(await twins(), { 'id:D1': '10000001' }); // B is phosphate rock
  assert.deepEqual((await rows('SELECT dep_id, counts, why_not FROM geo.mrds_commodity WHERE name = $1 ORDER BY 1', [F])).map((r) => Object.values(r)), [['10000002', false, 'phosphate'], ['10000003', true, null], ['id:D2', true, null]]);
  const run = (await rows("SELECT rows_new, message FROM meta.sync_run WHERE source_code = 'usgs_mrds'"))[0];
  assert.equal(run.rows_new, 3);
  assert.match(run.message, /^3 records in the covered states/);
  await syncMrds(db, usgs(points));
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.mrds'))[0].n, 5);
});
