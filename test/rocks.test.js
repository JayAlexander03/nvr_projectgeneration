// Rock units and faults: copied whole or not at all, placed by state, reported, and never ranked.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPool } = require('../src/db');
const { createArcgisClient } = require('../src/arcgis');
const { readPlace, readSetup } = require('../src/explorer');
const { syncRocks, syncYoungFaults, traceOf } = require('../src/sync/rocks');
const { STEPS } = require('../src/sync/steps');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let db;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const box = (x, y, w, h = w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
test.before(async () => {
  scratch = await createScratchDatabase('rocks');
  pool = createPool({ database: scratch.name });
  db = await pool.connect();
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ${box(-120, 36, 5)}), ('UT', 'Utah', ${box(-115, 36, 5)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('NV1', 'NV1', 'NV', '01', ${box(-117.5, 38.49, 0.02)})`);
});
test.after(async () => {
  db?.release();
  await pool?.end();
  await scratch?.drop();
});

const square = (x, y, w, h = w) => ({ type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] });
const line = (...points) => ({ type: 'LineString', coordinates: points });
const fill = (value, ...color) => ({ value, symbol: { color } });
const unit = (MapUnit, Name, Age, HierarchyKey) => ({ properties: { MapUnit, Name, Age, HierarchyKey, Description: 'About ' + Name } });
const rock = (MapUnit, Source_MapUnit, MapSourceID, geometry, IdentityConfidence = 'certain') => ({ properties: { MapUnit, Source_MapUnit, MapSourceID, IdentityConfidence }, geometry });
const fault = (Type, Symbol, geometry, more = {}) => ({ properties: { Type, Symbol, IsConcealed: 'n', MapSourceID: 'map22', ExistenceConfidence: 'certain', IdentityConfidence: 'certain', ...more }, geometry });

// The service of the USGS, small: tables have no shapes, and a layer answers only for the box it is asked for.
const service = () => ({
  6: { name: 'Map Units', edited: 1, colours: [fill('Ds', 179, 153, 235, 255), fill('Qa', 255, 255, 179, 255), fill('unmapped', 255, 255, 255, 255)], rows: [
    rock('Ds', '22|Dsl', 'map22', square(-120, 36, 2.51, 5)), rock('Qa', '22|Qa', 'map22', square(-117.49, 36, 2.45, 5), 'questionable'),
    rock('Qa', '31|Qa', 'map31', square(-115, 36, 1)), rock('unmapped', null, 'map22', square(-115.04, 36, 0.03, 5)),
    rock('Ds', '22|Dsl', 'map22', square(-115.01, 40, 0.02)), // over the state line, but of Nevada's map
  ] },
  1: { name: 'Faults only', edited: 1, rows: [
    fault('normal fault', '02.02.01', line([-117.49, 38], [-117.49, 38.5])), fault('normal fault', '02.02.01', line([-117.49, 38.5], [-117.49, 39])),
    fault('thrust fault', '02.08.03', line([-117.485, 38], [-117.485, 39])), fault('fault', '02.01.07', line([-117.471, 38], [-117.471, 39]), { IsConcealed: 'y', ExistenceConfidence: 'questionable' }),
    fault('fault', '02.01.01', line([-116, 38], [-116, 39])), fault('fault', '02.01.01', line([-114.99, 36], [-114.98, 36.1]), { MapSourceID: 'map31' }),
  ] },
  8: { name: 'DescriptionOfMapUnits', rows: [unit('Qa', 'Alluvial sediment', 'Quaternary', '02-01'), unit('Ds', 'Sedimentary rocks', 'Devonian', '08-01'), unit('unmapped', 'Unmapped areas', null, '01'), unit(null, 'A heading', null, '08')] },
  11: { name: 'Source_DescriptionOfMapUnits', rows: [{ properties: { Source_MapUnit: '22|Dsl', Name: 'Slaven Chert', Age: 'Devonian', Description: 'Chert and\u0000 sparse  limestone', Label: 'Dsl', GeoMaterial: 'Chert' } }, { properties: { Source_MapUnit: '31|Qa', Name: 'Alluvium of Utah' } }] },
  7: { name: 'DataSources', rows: [{ properties: { DataSources_ID: 'map22', Source: 'Geologic map of Nevada', URL: 'https://example.test/nv' } }, { properties: { DataSources_ID: 'map31', Source: 'Geologic map of Utah', URL: 'javascript:alert(1)' } }] },
  12: { name: 'Symbol_Lookup', rows: [['02.02.01', 'normal fault - identity and existence certain, location accurate'], ['02.08.03', 'thrust fault - location approximate'], ['02.01.07', 'fault - location concealed'], ['02.01.01', 'fault - location accurate']].map(([Symbol, Notes]) => ({ properties: { Symbol, Notes } })) },
});
const young = () => ({ 5: { name: 'Quaternary Fault and Fold Database', edited: 1, rows: [
  { properties: { fault_name: 'Cortez Mountains fault zone', section_name: 'northeast section', age: 'late Quaternary', slip_sense: 'Normal', slip_rate: 'Unspecified', dip_direction: 'W', linetype: 'Well Constrained', class: 'A', archive_pdf: 'https://example.test/1157a.pdf', fault_url: 'https://example.test/old' }, geometry: line([-117.475, 38.4], [-117.475, 38.6]) },
  { properties: { fault_name: 'Doubtful fault', age: 'class B', slip_sense: 'Unspecified', linetype: 'Inferred', class: 'B', archive_pdf: '' }, geometry: line([-117.475, 38.4], [-117.475, 38.6]) },
  { properties: { fault_name: 'Cape syncline', age: 'late Quaternary', slip_sense: 'Syncline', linetype: 'Well Constrained', class: 'A' }, geometry: line([-117.475, 38.4], [-117.475, 38.6]) },
  { properties: { fault_name: 'Far fault', age: 'historic', linetype: 'Well Constrained', class: 'A' }, geometry: line([-114, 38.4], [-114, 38.6]) },
] } });

function serve(layers) {
  const asked = [];
  const fetch = async (url, { body }) => {
    const p = Object.fromEntries(body);
    const id = /FeatureServer\/(\d+)/.exec(url)?.[1];
    asked.push({ id, ...p });
    const answer = (o) => ({ ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(o) });
    if (!id) return answer({ layers: Object.entries(layers).map(([n, l]) => ({ id: Number(n), name: l.name })), tables: [] });
    const layer = layers[id];
    if (!url.endsWith('/query')) return answer({ objectIdField: 'OBJECTID', ...(layer.edited ? { editingInfo: { lastEditDate: layer.edited } } : {}), drawingInfo: { renderer: { uniqueValueInfos: layer.colours } } });
    const hits = layer.rows.map((r, i) => ({ ...r, properties: { ...r.properties, OBJECTID: i + 1 } })).filter((r) => {
      if (!p.geometry || !r.geometry) return true;
      const [w, s, e, n] = p.geometry.split(',').map(Number);
      const flat = r.geometry.coordinates.flat(2);
      const [xs, ys] = [flat.filter((v) => v < 0), flat.filter((v) => v > 0)];
      return Math.max(...xs) >= w && Math.min(...xs) <= e && Math.max(...ys) >= s && Math.min(...ys) <= n;
    });
    if (p.returnIdsOnly) return answer({ objectIdFieldName: 'OBJECTID', objectIds: hits.map((r) => r.properties.OBJECTID) });
    if (p.returnCountOnly) return answer({ count: hits.length });
    const [, from, to] = /OBJECTID >= (\d+) AND OBJECTID <= (\d+)/.exec(p.where);
    // What was not asked for is not sent.
    const page = hits.filter((r) => r.properties.OBJECTID >= +from && r.properties.OBJECTID <= +to).map((r) => ({ ...r, properties: Object.fromEntries(Object.entries(r.properties).filter(([k]) => p.outFields.split(',').includes(k))) }));
    return answer(p.f === 'geojson' ? { features: page } : { features: page.map((r) => ({ attributes: r.properties })) });
  };
  return { asked, arcgis: createArcgisClient({ fetch, retries: 0 }) };
}
const load = (layers = service()) => syncRocks(db, serve(layers).arcgis);

test('where a fault runs is told by its line style', () => {
  assert.deepEqual([{ notes: 'fault - location accurate' }, { notes: 'fault - location inferred' }, { notes: 'x - location approximate' }, { concealed: 'y', notes: '' }, { notes: 'a - location concealed' }].map(traceOf), ['seen', 'approximate', 'approximate', 'concealed', 'concealed']);
});

test('the maps of the covered states are kept whole, and those next door left out', async () => {
  const { arcgis, asked } = serve(service());
  const done = await syncRocks(db, arcgis);
  assert.equal(done.status, 'ok');
  assert.ok(asked.filter((a) => a.id === '6' && a.where).every((a) => a.geometry === '-120.05,35.95,-114.95,41.05' && a.inSR === '4326'), 'only the box of the states is asked for');
  assert.deepEqual(await rows('SELECT unit, source_unit, map_id, is_doubtful FROM geo.rock ORDER BY id'), [
    { unit: 'Ds', source_unit: '22|Dsl', map_id: 'map22', is_doubtful: false }, { unit: 'Qa', source_unit: '22|Qa', map_id: 'map22', is_doubtful: true }, { unit: 'Ds', source_unit: '22|Dsl', map_id: 'map22', is_doubtful: false }]);
  assert.deepEqual((await rows('SELECT id, url FROM geo.rock_map')), [{ id: 'map22', url: 'https://example.test/nv' }]);
  assert.deepEqual((await rows('SELECT code, about FROM geo.rock_source_unit')), [{ code: '22|Dsl', about: 'Chert and sparse limestone' }]);
  assert.deepEqual((await rows('SELECT code, colour FROM geo.rock_unit ORDER BY position')).slice(1), [{ code: 'Qa', colour: '#ffffb3' }, { code: 'Ds', colour: '#b399eb' }]);
  assert.deepEqual(await rows('SELECT kind, is_thrust, trace, is_doubtful FROM geo.fault ORDER BY id'), [
    { kind: 'normal fault', is_thrust: false, trace: 'seen', is_doubtful: false }, { kind: 'normal fault', is_thrust: false, trace: 'seen', is_doubtful: false }, { kind: 'thrust fault', is_thrust: true, trace: 'approximate', is_doubtful: false },
    { kind: 'fault', is_thrust: false, trace: 'concealed', is_doubtful: true }, { kind: 'fault', is_thrust: false, trace: 'seen', is_doubtful: false }]);
  assert.deepEqual((await rows("SELECT round(km)::int AS km FROM geo.fault_far WHERE trace = 'seen' ORDER BY ST_X(ST_StartPoint(geom))")).map((r) => r.km), [111, 111], 'two pieces end to end are one line');
  assert.deepEqual((await rows('SELECT level, count(*)::int AS n FROM geo.rock_far GROUP BY 1 ORDER BY 1')), [{ level: 6, n: 3 }, { level: 8, n: 3 }]);
});

test('an unchanged map is not read again, and a changed one replaces all', async () => {
  const again = serve(service());
  assert.match((await syncRocks(db, again.arcgis)).message, /not changed/);
  assert.ok(!again.asked.some((a) => a.f === 'geojson'));
  const next = service();
  next[6].edited = 2;
  await load(next);
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.rock'))[0].n, 3);
});

test('a map that is not whole changes nothing', async () => {
  const before = await rows('SELECT id FROM geo.rock');
  const broken = async (change, why) => {
    const layers = service();
    layers[6].edited = Math.random() * 1e9;
    change(layers);
    await assert.rejects(load(layers), why);
    assert.deepEqual(await rows('SELECT id FROM geo.rock'), before);
  };
  await broken((l) => { l[6].rows[0].properties.MapUnit = 'New'; }, /does not describe: New\. Nothing was changed/);
  await broken((l) => { l[6].colours.pop(); }, /without a name or a colour: unmapped/);
  await broken((l) => { l[7].rows.shift(); }, /without a citation/);
  await broken((l) => { l[1].name = 'Other'; }, /0 layers match/);
  await broken((l) => { l[6].rows.length = 1; l[1].rows.length = 1; }, /fewer than/);
});

test('young faults: names, what is doubtful, and no folds or faults of the next state', async () => {
  assert.equal((await syncYoungFaults(db, serve(young()).arcgis)).status, 'ok');
  assert.deepEqual(await rows('SELECT name, age, slip, slip_rate, dip, trace, is_doubtful, url FROM geo.young_fault ORDER BY id'), [
    { name: 'Cortez Mountains fault zone', age: 'late Quaternary', slip: 'Normal', slip_rate: null, dip: 'W', trace: 'seen', is_doubtful: false, url: 'https://example.test/1157a.pdf' },
    { name: 'Doubtful fault', age: null, slip: null, slip_rate: null, dip: null, trace: 'approximate', is_doubtful: true, url: null }]);
});

test('the report names the rock of the section by the map of its state, and the faults near it', async () => {
  const { rocks } = await readPlace(pool, -117.495, 38.5);
  assert.deepEqual(rocks.rocks.map((r) => [r.name, r.label, r.unit, r.unitName, r.age, Math.round(r.share * 100), r.atPoint, r.isDoubtful]), [['Slaven Chert', 'Dsl', 'Ds', 'Sedimentary rocks', 'Devonian', 50, true, false], ['Alluvial sediment', null, 'Qa', 'Alluvial sediment', 'Quaternary', 50, false, true]]);
  assert.deepEqual(rocks.faults.map((f) => [f.kind, f.trace, f.isDoubtful, Math.round(f.km * 10)]), [['normal fault', 'seen', false, 0], ['thrust fault', 'approximate', false, 0], ['fault', 'concealed', true, 8]]);
  assert.deepEqual(rocks.youngFaults.map((f) => [f.name, f.trace, f.isDoubtful, Math.round(f.km * 10)]), [['Cortez Mountains fault zone', 'seen', false, 4], ['Doubtful fault', 'approximate', true, 4]]);
  assert.deepEqual(rocks.maps, [{ citation: 'Geologic map of Nevada', url: 'https://example.test/nv' }]);
  const point = (await readPlace(pool, -119, 37)).rocks;
  assert.deepEqual([point.rocks.map((r) => r.name), point.faults], [['Slaven Chert'], []], 'also where there is no section');
  assert.deepEqual((await readPlace(pool, -100, 45)).rocks.rocks, []);
  const setup = await readSetup(pool);
  assert.deepEqual([setup.rocks.units.map((u) => u.code), setup.rocks.young], [['Qa', 'Ds'], true], 'the youngest first, and only units that are drawn');
});

test('nothing that ranks reads them', () => {
  for (const [name, step] of Object.entries(STEPS)) assert.ok(!(step.after ?? []).some((s) => ['rocks', 'young-faults'].includes(s)), name);
  const src = path.join(__dirname, '..', 'src');
  for (const file of fs.readdirSync(src, { recursive: true }).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.js') && !['explorer.js', 'tiles.js', 'sync/rocks.js'].includes(f))) {
    assert.doesNotMatch(fs.readFileSync(path.join(src, file), 'utf8'), /geo\.(rock|fault|young_fault)/, file);
  }
});
