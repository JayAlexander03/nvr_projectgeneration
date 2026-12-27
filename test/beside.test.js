// Analyses, technical reports and industrial mineral potential: all shown beside the scores, never in them.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createPool } = require('../src/db');
const { createArcgisClient } = require('../src/arcgis');
const { createScienceBase } = require('../src/sciencebase');
const { createTiles, LAYERS } = require('../src/tiles');
const { readPlace, readSetup } = require('../src/explorer');
const { syncEmri, syncNewMexico, syncOregon, readEmri, readNewMexico, readOregon, markInSamples } = require('../src/sync/assays');
const { syncReports, mineralsOf } = require('../src/sync/reports');
const { syncPotential } = require('../src/sync/potential');
const { STEPS } = require('../src/sync/steps');
const { zipOf } = require('./helpers/zip');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let db;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const box = (x, y, w, h = w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
test.before(async () => {
  scratch = await createScratchDatabase('beside');
  pool = createPool({ database: scratch.name });
  db = await pool.connect();
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('OR', 'Oregon', ${box(-124, 42, 4)}), ('NM', 'New Mexico', ${box(-109, 32, 5)}), ('NV', 'Nevada', ${box(-120, 36, 5)}), ('UT', 'Utah', ${box(-114, 37, 4)})`);
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('OR330370S0040W0', 'OR', 'T37S R04W', ${box(-123, 42, 0.1)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES
    ('S22', 'OR330370S0040W0', 'OR', '22', ${box(-123, 42, 0.02)}), ('S23', 'OR330370S0040W0', 'OR', '23', ${box(-122.98, 42, 0.02)}),
    ('NM1', 'NM1', 'NM', '01', ${box(-106, 34, 0.02)}), ('NV1', 'NV1', 'NV', '01', ${box(-117, 39, 0.02)}), ('UT1', 'UT1', 'UT', '01', ${box(-112, 39, 0.02)})`);
});
test.after(async () => {
  db?.release();
  await pool?.end();
  await scratch?.drop();
});

// A real service leaves out what it was not asked for, so a loader that reads more is wrong.
const strict = (properties, fields) => new Proxy(properties, {
  get(of, field) {
    if (typeof field === 'string' && !fields.includes(field) && field !== 'toJSON') throw new Error('the loader reads the field ' + field + ' without asking for it');
    return of[field];
  },
});
const point = (x, y) => ({ type: 'Point', coordinates: [x, y] });

// ---------------------------------------------------------------- Earth MRI

const EMRI = ['Lab_ID', 'Field_ID', 'Ref_Flag', 'QAQC_Sample', 'Proj_Name', 'Lat_WGS84', 'Long_WGS84', 'Location_Desc', 'Sample_Type', 'Sample_Desc', 'Date_Collected', 'Sample_Source', 'Rock_Name', 'Mineralization',
  'Au_ppb_FA', 'Au_ppm_AR', 'Au_ppb_H2O', 'Cu_ppm_ICP60', 'Cu_ppm_AR', 'Cu_pct_WDXRFBM', 'La_ppm_ICP60', 'Ce_ppm_ICP60', 'Y_ppm_ICP60', 'F_pct_ISE', 'Ba_ppm_ICP60', 'Pt_ppb_PGE', 'Pd_ppb_PGE', 'Tb_ppm_ICP60', 'Ag_ppm_ICP61ORE'];
const emri = (...list) => Buffer.from([EMRI, ...list.map((r) => EMRI.map((f) => r[f] ?? ''))].map((r) => r.map((c) => '"' + String(c).replaceAll('"', '""') + '"').join(',')).join('\n') + '\n');
const SAMPLE = { Lab_ID: 'C-1', Field_ID: 'GAL-1', Ref_Flag: 'No', Proj_Name: 'Gallinas', Lat_WGS84: 34.01, Long_WGS84: -105.99, Location_Desc: 'Old, "deep" cut', Sample_Type: 'rock', Date_Collected: '9/10/2010',
  Rock_Name: 'breccia', Mineralization: 'unknown mineralization', Sample_Source: 'mine dump/waste rock' };

test('Earth MRI: units, limits and the best of several methods', () => {
  const { samples, read } = readEmri(emri(
    { ...SAMPLE, Au_ppb_FA: 1500, Au_ppm_AR: 1.2, Au_ppb_H2O: 9e6, Cu_ppm_ICP60: -5, Cu_ppm_AR: -0.5, Cu_pct_WDXRFBM: 3, La_ppm_ICP60: 100, Ce_ppm_ICP60: 200, Y_ppm_ICP60: -1, Tb_ppm_ICP60: 2, F_pct_ISE: 0.5, Ba_ppm_ICP60: '10000.1111', Pt_ppb_PGE: 40, Pd_ppb_PGE: -5 },
    { ...SAMPLE, Lab_ID: 'C-2', Ref_Flag: 'Yes', Au_ppb_FA: 5 }, { ...SAMPLE, Lab_ID: 'C-3', QAQC_Sample: 'Duplicate', Au_ppb_FA: 5 }, { ...SAMPLE, Lab_ID: 'C-4', Sample_Type: 'water', Au_ppb_H2O: 5 },
    { ...SAMPLE, Lab_ID: 'C-5', Sample_Desc: 'Field Blank', Au_ppb_FA: 5 }, { ...SAMPLE, Lab_ID: 'C-6', QAQC_Sample: 'Original', Au_ppb_FA: 0, Ag_ppm_ICP61ORE: '10.001111' },
    { ...SAMPLE, Lab_ID: 'C-7', Sample_Desc: 'slag, chips' }, { ...SAMPLE, Lab_ID: 'C-8', Sample_Desc: 'near slag pile' },
    { ...SAMPLE, Lab_ID: 'C-9', Sample_Type: 'sediment', Sample_Desc: 'Stream sediment, heavy mineral fraction' }, { ...SAMPLE, Lab_ID: 'C-10', Sample_Desc: 'heavy mineral sandstone' }
  ));
  assert.equal(read, 10);
  assert.deepEqual(samples.map((s) => [s.number, s.medium]), [['C-1', 'rock'], ['C-6', 'rock'], ['C-7', 'concentrate'], ['C-8', 'rock'], ['C-9', 'concentrate'], ['C-10', 'rock']]);
  const [s] = samples;
  assert.deepEqual([s.byElement.Au, s.byElement.Cu, s.byElement.F, s.byElement.Ba], [{ kind: 'value', ppm: 1.5 }, { kind: 'less', ppm: 0.5 }, { kind: 'value', ppm: 5000 }, { kind: 'more', ppm: 10000 }]);
  assert.deepEqual([s.site, s.collected, s.details], ['Old, "deep" cut', '2010', 'breccia; mine dump/waste rock; Gallinas']);
  assert.deepEqual(samples[1].byElement, { Ag: { kind: 'more', ppm: 10 } });
  assert.throws(() => readEmri(Buffer.from('Lab_ID,State\n1,NM\n')), /no column Field_ID.*Nothing was changed/);
});

const HOME = 'https://www.sciencebase.gov/catalog/';
const ITEM = '601963c6d34edf5c66f0d0e5';
function scienceBase(bytes) {
  const calls = [];
  const client = createScienceBase({ sleep: async () => {}, retries: 0, fetch: async (url) => {
    calls.push(url);
    if (url.includes('/item/')) return new Response(JSON.stringify({ title: 'Geochemical data (ver. 12.0, December 2025)', files: [{ name: 'EMRI_Data.csv', url: HOME + 'file/get/' + ITEM + '?f=1', checksum: { type: 'MD5', value: crypto.createHash('md5').update(bytes).digest('hex') } }] }));
    return new Response(bytes);
  } });
  return { client, calls };
}

test('Earth MRI is stored apart from the USGS samples, and read again only when it changed', async () => {
  await db.query(`INSERT INTO geo.sample (sample_key, medium, au, cu, la, ce, geom) VALUES ('rock:X', 'rock', 1.5, 50, 100, 200, ST_SetSRID(ST_MakePoint(-105.991, 34.01), 4326))`);
  const first = scienceBase(emri({ ...SAMPLE, Au_ppb_FA: 1500, La_ppm_ICP60: 100.4, Ce_ppm_ICP60: 200, Y_ppm_ICP60: 50, Pt_ppb_PGE: 40, Pd_ppb_PGE: -5 }, { ...SAMPLE, Lab_ID: 'C-7', Long_WGS84: -80, Au_ppb_FA: 9 }));
  const run = await syncEmri(first.client)(db);
  assert.match(run.message, /Version 12\.0: 1 analyses in or near the covered states\. 1 are among the USGS samples too/);
  assert.deepEqual(await rows('SELECT mineral_code AS m, kind, ppm, parts FROM geo.assay_value ORDER BY 1'), [
    { m: 'au', kind: 'value', ppm: 1.5, parts: null }, { m: 'pge', kind: 'value', ppm: 0.04, parts: 1 }, { m: 'ree', kind: 'value', ppm: 350.4, parts: 3 }]);
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.sample'))[0].n, 1);
  const calls = first.calls.length;
  assert.match((await syncEmri(first.client)(db)).message, /has not changed/);
  assert.equal(first.calls.length, calls + 1);
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.assay'))[0].n, 1);
  // Another distance to cover needs other rows of the same file.
  await db.query("UPDATE meta.setting SET value = '6' WHERE key = 'nearby_km'");
  assert.doesNotMatch((await syncEmri(first.client)(db)).message, /has not changed/);
  await db.query("UPDATE meta.setting SET value = '5' WHERE key = 'nearby_km'");
  const { value: states } = (await rows("SELECT value FROM meta.setting WHERE key = 'states'"))[0];
  await syncEmri(first.client)(db);
  await db.query("UPDATE meta.setting SET value = 'NM' WHERE key = 'states'");
  assert.doesNotMatch((await syncEmri(first.client)(db)).message, /has not changed/);
  await db.query("UPDATE meta.setting SET value = $1 WHERE key = 'states'", [states]);
  await syncEmri(first.client)(db);
  // The mark of a sample that is in both follows the samples of the USGS.
  await db.query('UPDATE geo.sample SET la = 500');
  await markInSamples(db);
  assert.deepEqual(await rows('SELECT in_samples FROM geo.assay'), [{ in_samples: false }]);
  await db.query('UPDATE geo.sample SET la = 100');
  await markInSamples(db);
  assert.deepEqual(await rows('SELECT in_samples FROM geo.assay'), [{ in_samples: true }]);
});

// ---------------------------------------------------------------- New Mexico

const NM = ['SAMPLE', 'Project', 'Area', 'Reference', 'Date collected', 'Latitude', 'Longitude', 'Coordinate system', 'lithology', 'method collected', 'sample source', 'Comments',
  'F', ...'Ag As Au B Ba Be Bi Cd Co Cr Cs Cu Ga Ge Hf Hg In Li Mo Nb Ni Pb Rb Re Sb Sc Se Sn Sr Ta Te Th Tl U V W Zn Zr La Ce Pr Nd Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Y'.split(' ')];
const letters = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
const escaped = (v) => String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function workbook(list, units = {}) {
  const line = (cells) => '<row r="1">' + cells.map((v, i) => (v === '' ? '' : '<c r="' + letters(i) + '1" t="inlineStr"><is><t>' + escaped(v) + '</t></is></c>')).join('') + '</row>';
  const lines = [['Chemical analyses of samples'], NM, NM.map((f, i) => (i === 0 ? 'Units' : i < 12 ? '' : units[f] ?? (f === 'F' ? '%' : 'ppm'))), ...list.map((r) => NM.map((f) => r[f] ?? ''))];
  return zipOf({
    'xl/workbook.xml': '<workbook><sheets><sheet name="ChemicalData" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst></sst>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' + lines.map(line).join('') + '</sheetData></worksheet>',
  });
}
const ROCK = { SAMPLE: 'A1', Project: 'Jicarilla', Area: 'Jicarilla district', Reference: 'Someone (1974)', 'Date collected': '41984', Latitude: 34.01, Longitude: -105.99, 'Coordinate system': 'WGS84', lithology: 'breccia' };

test('New Mexico: gold in ppb where that is proven, none where it is in doubt, fluorine by its size', () => {
  const { samples, doubtful } = readNewMexico(workbook([
    { ...ROCK, Au: '0.02', F: '0.12' }, { ...ROCK, Au: '7.8', F: '<0.01' }, { ...ROCK, Project: 'Gallinas', Au: '653', F: '364000' }, { ...ROCK, Project: 'USBM', Au: '1707', F: '>20000', Cu: '28,700', Pb: 'ND' },
    { ...ROCK, Project: 'USBM', Au: '<5', F: '20', Cu: '3<5', Zn: '>30%', lithology: 'flotation concentrate' }]));
  assert.deepEqual(samples.map((s) => s.byElement.Au?.ppm), [0.02, 7.8, 0.653, undefined, undefined]);
  assert.equal(doubtful, 2);
  assert.deepEqual(samples.map((s) => s.byElement.F), [{ kind: 'value', ppm: 1200 }, { kind: 'less', ppm: 100 }, { kind: 'value', ppm: 364000 }, { kind: 'more', ppm: 20000 }, undefined]);
  assert.deepEqual([samples[3].byElement.Cu, samples[3].byElement.Pb, samples[4].byElement.Cu, samples[4].byElement.Zn], [{ kind: 'value', ppm: 28700 }, undefined, undefined, { kind: 'more', ppm: 300000 }]);
  assert.deepEqual([samples[0].collected, samples[4].medium, samples[0].medium], ['2014', 'concentrate', 'rock']);
  const small = readNewMexico(workbook([{ ...ROCK, Au: '9.8000000000000004E-2', F: '4.2999999999999997E-2' }, { ...ROCK, Au: '1E-3', lithology: 'cellular sponge sphalerite' }])).samples;
  assert.deepEqual(small.map((s) => [s.byElement.Au.ppm, s.medium]), [[0.098, 'rock'], [0.001, 'rock']]);
  assert.equal(Math.round(small[0].byElement.F.ppm), 430);
  assert.throws(() => readNewMexico(workbook([ROCK], { Au: 'ppb' })), /new units for Au/);
});

test('New Mexico: a sample of Earth MRI is not shown twice, and NAD27 is moved', async () => {
  const run = await syncNewMexico({ read: async () => workbook([
    { ...ROCK, SAMPLE: 'gal 1', Project: 'Gallinas', Au: '1500' }, { ...ROCK, SAMPLE: 'gal 1', Latitude: 34.9, Au: '0.2' }, { ...ROCK, 'Coordinate system': 'NAD27', Au: '0.1' }, { ...ROCK, SAMPLE: 'lost', Latitude: '', Au: '1' }, { ...ROCK, SAMPLE: 'empty' },
    { ...ROCK, SAMPLE: 'gal 1', Au: '80', Cu: '95' }, { ...ROCK, SAMPLE: 'Gal1avg', Au: '3' }]) })(db);
  assert.match(run.message, /5 analyses in or near .* 2 repeat one of Earth MRI .* 1 have no usable place/);
  const stored = await rows("SELECT number, repeats, ST_X(geom) AS x FROM geo.assay WHERE source_code = 'assays_nm' ORDER BY number COLLATE \"C\"");
  assert.deepEqual(stored.map((s) => [s.number, s.repeats]), [['A1', false], ['Gal1avg', true], ['gal 1', true], ['gal 1#2', false], ['gal 1#3', false]]);
  const moved = (stored.find((s) => s.number === 'A1').x + 105.99) * 92000;
  assert.ok(moved < -30 && moved > -70, 'moved ' + moved + ' m');
  const place = await readPlace(pool, -105.99, 34.01);
  assert.equal(place.assays.au.total, 3);
  assert.deepEqual(place.assays.au.richest.map((a) => [a.number, a.inSamples, a.place]), [['gal 1#3', false, 'point'], ['C-1', true, 'point'], ['A1', false, 'point']]);
});

// ---------------------------------------------------------------- Oregon

const assay = (more) => ({ DOGAMIPrime_ID: 'AG-1', Date: Date.UTC(1944, 10, 25), Mine: 'Anderson', Claim: null, Type: 'grab', Description: 'quartz', PLSS_ID: 'T37S R04W 22 SE', ...more });
const table = (list) => ({
  asked: null,
  async count() { return list.length; },
  async readLayer(url, { fields, returnGeometry, plainTable, onPage }) {
    assert.deepEqual([returnGeometry, plainTable], [false, true]);
    this.asked = fields;
    await onPage(list.map((r, i) => ({ geometry: null, properties: strict({ OBJECTID: i + 1, ...r }, fields) })));
    return { expected: list.length, read: list.length, vanished: [] };
  },
});

test('Oregon: the codes of the laboratory, and slips', () => {
  const of = (more) => readOregon([assay(more)])[0];
  assert.deepEqual(of({ Au_oz_T: 'N', Ag_oz_T: 'L', Cu_Percent: 'R5', Zn_Percent: 'BL', Ni_Percent: '1170', Pb_Percent: 'R1', W_Percent: 'R6(trace)' }).byElement,
    { Au: { kind: 'nil' }, Ag: { kind: 'trace' }, Cu: { kind: 'range', ppm: 10, ppm_to: 100 }, Pb: { kind: 'more', ppm: 100000 }, W: { kind: 'less', ppm: 10 } });
  assert.deepEqual(of({ Au_oz_T: '0.24', Au_PPM_S: 'N' }).byElement.Au, { kind: 'value', ppm: 0.24 * 34.2857 });
  assert.equal(Math.round(of({ Cr2O3_Percent: '40' }).byElement.Cr.ppm), 273680);
  assert.deepEqual(of({ Au_PPB: '0.005' }).byElement, {});
  const amalgam = of({ Au_PPM_S: '533', Ag_oz_T: '2', Description: 'These samples were of gold amalgam.' });
  assert.deepEqual([amalgam.medium, Object.keys(amalgam.byElement)], ['concentrate', ['Ag']]);
  assert.deepEqual([of({ Ni_Percent: '46' }).byElement, of({ Cu_Percent: '85' }).byElement, of({ Cu_Percent: '66' }).byElement.Cu.ppm], [{}, {}, 660000]);
  assert.equal(of({ Zn_Percent: '0.37', Zn_PPM_S: '370' }).byElement.Zn.ppm, 370, 'of two figures that disagree the lower');
  assert.deepEqual(of({ Pt_oz_T: '0.0006', Pd_oz_T: '0.0006' }).byElement.Pt.kind, 'less');
  assert.deepEqual(Object.keys(of({ Pt_oz_T: '8.24', Pd_oz_T: '8.24' }).byElement), ['Pt']);
  assert.deepEqual(Object.keys(of({ Pt_oz_T: '0.002', Pd_oz_T: '0.002' }).byElement), ['Pt', 'Pd']);
  assert.deepEqual([of({ Au_Percent: '0.16', Ag_Percent: '0.2' }).byElement, of({ Au_Percent: '28.54', Au_oz_T: '8319' }).medium], [{}, 'concentrate']);
  const sheet = (more) => of({ DOGAMIPrime_ID: 'AQG-55', ...more }).byElement;
  assert.deepEqual([sheet({ Au_oz_T: '19.2' }), sheet({ Ag_oz_T: '4.6', Au_oz_T: '0.0004' }).Au.kind, sheet({ Ag_oz_T: '4.6' })], [{}, 'less', {}]);
  assert.deepEqual([of({ Description: 'Fine black sand' }).medium, of({ Type: 'channel', Description: 'black sand' }).medium], ['concentrate', 'rock']);
  assert.deepEqual(of({ PLSS_ID: 'T37S R10W 29 SWSE' }).quarter, 'SE');
  const medium = (Description) => of({ Description }).medium;
  for (const rock of ['native ore, each sample was carefully panned', 'sample was panned without finding any heavy concentrate', 'panning didn\'t reveal any noticeable amount of heavy concentrate', 'silt with sponge spicules', 'soluble in hot concentrated HCl', 'Wet assays, distillation-amalgamation assays', 'rare fleck of gold seen in pannings', 'make magnetic separation']) assert.equal(medium(rock), 'rock', rock);
  for (const made of ['black sand concentrates', 'Panned placer sample', 'Rough panned stream sand', 'Chromite conc.', 'fused rock (slag)', 'sponge gold', 'shoveled in sluice as it came', 'coarse gold removed', 'sand from 10 buckets of gravel']) assert.equal(medium(made), 'concentrate', made);
  assert.deepEqual([of({ Au_oz_T: '10879' }).medium, of({ Au_oz_T: '250' }).medium], ['concentrate', 'rock']);
  assert.deepEqual([of({}).collected, of({}).quarter, of({ PLSS_ID: 'T37S R04W' }).township, of({ PLSS_ID: 'T37S R04W 22' }).place], ['1944', 'SE', null, 'section']);
});

test('Oregon: placed on its section or quarter, without a name, an address or a link to the scans', async () => {
  // Invented people. What is left is what the rock is.
  const people = [
    ['coarse chromite. Send copy of results to Jane Doe, 12 Example St., Sometown', 'coarse chromite.', 'Doe Ranch'],
    ['Two samples from the property of J. Doe', null, 'Jane Doe property'], ['Collected by Jane Doe. coarse chromite', 'coarse chromite', 'Private property, J.D. Doe'],
    ['chromite concentrate with quartz, Doe seam', 'chromite concentrate with quartz', 'deeded land, Big Doe Mine'], ['MnO2 in quartz', 'MnO2 in quartz', 'J. Doe'], ['rock cut by a dike', 'rock cut by a dike', "Jane Roe's Claim"], ['quartz', 'quartz', 'Jane Roe'],
    ['quartz', 'quartz', 'Doe & Ass. have lease Mt. King'], ['quartz assayed per Jane', null, 'Private lease'],
  ];
  const arcgis = table([assay({ Au_oz_T: '0.24', Cu_Percent: '2' }), assay({ DOGAMIPrime_ID: 'AG-2', PLSS_ID: 'T37S R04W 23', Au_oz_T: 'N' }), assay({ DOGAMIPrime_ID: 'AG-3', PLSS_ID: 'Josephine', Au_oz_T: '9' }),
    assay({ DOGAMIPrime_ID: 'AG-4', Type: 'concentrate', PLSS_ID: 'T37S R04W 22', Au_oz_T: '90' }), ...people.map(([Description, , Mine], i) => assay({ DOGAMIPrime_ID: 'P' + i, Description, Mine, Hg_Percent: '1' }))]);
  const run = await syncOregon(db, arcgis);
  assert.match(run.message, /12 analyses .* 1 have no usable place/);
  assert.deepEqual(await rows("SELECT details, site FROM geo.assay WHERE number ~ '^P' ORDER BY number"), people.map(([, left], i) => ({ details: ['grab', left].filter(Boolean).join('; '), site: i === 3 ? 'Big Doe Mine' : null })));
  assert.equal((await rows("SELECT medium FROM geo.assay WHERE number = 'P3'"))[0].medium, 'concentrate');
  const { siteName } = require('../src/sync/oregon-text');
  assert.deepEqual([siteName('no name (Jane Doe)'), siteName('Doe Claim, owned 40 years'), siteName('Millionaire Mine property'), siteName('Lucky Queen')], ['no name', 'Doe Claim', 'Millionaire Mine property', 'Lucky Queen']);
  // A read that is cut short, or half gone, leaves what is stored.
  const short = (list) => ({ ...table(list), count: async () => list.length + 1 });
  await assert.rejects(syncOregon(db, short([assay({ Au_oz_T: '1' })])), /could not be read|Nothing was changed/);
  await assert.rejects(syncOregon(db, table(Array.from({ length: 13 }, (_, i) => assay({ DOGAMIPrime_ID: 'X' + i, Au_oz_T: i === 0 ? '1' : null })))), /only 1 usable analyses were found, against 12/);
  assert.equal((await rows("SELECT count(*)::int AS n FROM geo.assay WHERE source_code = 'assays_or'"))[0].n, 12);
  for (const field of ['Name', 'Address', 'City', 'State', 'Zipcode', 'PropertyOwner', 'Directions', 'Hyperlink', 'Location']) assert.ok(!arcgis.asked.includes(field), field);
  assert.deepEqual(await rows("SELECT number, place, round(ST_X(geom)::numeric, 4)::float8 AS x, round(ST_Y(geom)::numeric, 4)::float8 AS y FROM geo.assay WHERE source_code = 'assays_or' AND number ~ '^AG' ORDER BY 1"),
    [{ number: 'AG-1', place: 'quarter', x: -122.985, y: 42.005 }, { number: 'AG-2', place: 'section', x: -122.97, y: 42.01 }, { number: 'AG-4', place: 'section', x: -122.99, y: 42.01 }]);
  const { assays } = await readPlace(pool, -122.99, 42.01);
  assert.deepEqual([assays.au.total, assays.au.found], [3, 2]);
  assert.deepEqual(assays.au.richest.map((a) => [a.number, a.medium]), [['AG-1', 'rock'], ['AG-4', 'concentrate']], 'what was worked up comes last');
  assert.deepEqual(assays.cu.richest.map((a) => [a.ppm, a.km, a.site]), [[20000, 0, 'Anderson']]);
});

test('a table without shapes is asked for as plain JSON where GeoJSON is refused', async () => {
  const asked = [];
  const arcgis = createArcgisClient({ fetch: async (url, init) => {
    const params = new URLSearchParams(init?.body ?? new URL(url).search);
    asked.push(params);
    return new Response(JSON.stringify({ features: [{ attributes: { OBJECTID: 1, A: 'x' } }] }), { headers: { 'content-type': 'application/json' } });
  } });
  const reply = await arcgis.features('https://example.gov/arcgis/rest/services/X/MapServer/7', { where: '1=1', fields: ['A'], plainTable: true });
  assert.deepEqual(reply, { features: [{ properties: { OBJECTID: 1, A: 'x' }, geometry: null }], partial: false });
  assert.deepEqual([asked[0].get('f'), asked[0].get('outSR'), asked[0].get('returnGeometry')], ['json', null, 'false']);
});

// ---------------------------------------------------------------- Nevada and Utah

const layerOf = (list) => ({ async count() { return list.length; }, async readLayer(url, { fields, onPage }) {
  await onPage(list.map((r) => ({ geometry: r.geometry, properties: strict(r.properties, fields) })));
  return { expected: list.length, read: list.length, vanished: [] };
} });

test('Nevada: a report with its minerals, and only a safe link', async () => {
  assert.deepEqual(mineralsOf('Ag; Au; Ce; Pd; Limestone').minerals, ['ag', 'au', 'ree', 'pge', 'limestone']);
  assert.deepEqual(mineralsOf('Kryptonite'), { minerals: [], unknown: ['Kryptonite'] });
  const report = (more, geometry = point(-116.99, 39.01)) => ({ geometry, properties: { ReportName: 'Cupz20180822', ProjectName: 'Cupz', Company: 'Example Gold', Commodity: 'Ag; Au', Year: '2018', ReportType: 'NI 43-101', ReportURL: 'https://example.gov/a.pdf', ...more } });
  const run = await syncReports(db, layerOf([report(), report({ ProjectName: 'Trick', Year: '2020', ReportURL: 'javascript:alert(1)' }), report({ Commodity: 'Li' }), report({}, null)]));
  assert.match(run.message, /3 reports.*1 reports have no usable position/);
  await assert.rejects(syncReports(db, layerOf([report(), report({}, null), report({}, null), report({}, null)])), /only 1 usable reports were found, against 3/);
  const cut = layerOf([report(), report(), report()]);
  await assert.rejects(syncReports(db, { ...cut, count: async () => 4 }), /could not be read|Nothing was changed/);
  const { reports } = await readPlace(pool, -116.99, 39.01);
  assert.deepEqual(reports.map((r) => [r.title, r.year, r.url, r.codes]), [['Trick', 2020, null, ['ag', 'au']], ['Cupz', 2018, 'https://example.gov/a.pdf', ['ag', 'au']]]);
});

test('Utah: only what is ranked, with the share of the section, and not read twice', async () => {
  const names = ['Alunite', 'Bentonite', 'Dolomite', 'Gypsum', 'Limestone', 'Silica', 'Potash', 'Phosphate'];
  const square = (x, w) => ({ type: 'Polygon', coordinates: [[[x, 39], [x + w, 39], [x + w, 39.02], [x, 39.02], [x, 39]]] });
  let reads = 0;
  let edited = 1;
  const arcgis = {
    async describe(url) {
      const id = /\/(\d+)$/.exec(url)?.[1];
      if (!id) return { layers: names.map((name, i) => ({ id: i, name: name + ' Resource Potential', geometryType: i === 0 ? 'esriGeometryPoint' : 'esriGeometryPolygon' })) };
      return { fields: [{ name: id % 2 ? 'res_pot_rank' : 'Res_Pot_Rank' }, { name: 'UNITNAME' }, { name: 'AGE' }, { name: 'geolref' }], editingInfo: { lastEditDate: edited } };
    },
    async count() { return 1; },
    async readLayer(url, { where, fields, onPage }) {
      reads += 1;
      const id = Number(/\d+$/.exec(url)[0]);
      assert.match(where, /Res_Pot_Rank IN \('high','High','moderate','Moderate'\)/i);
      await onPage([{ geometry: square(id === 4 ? -112 : -111, 0.005), properties: strict({ [id % 2 ? 'res_pot_rank' : 'Res_Pot_Rank']: 'High', UNITNAME: names[id] + ' Formation', AGE: 'Old', geolref: 'Someone (2005)' }, fields) }]);
      return { expected: 1, read: 1, vanished: [] };
    },
  };
  assert.match((await syncPotential(db, arcgis)).message, /7 areas ranked high or moderate/);
  const { potential } = await readPlace(pool, -111.99, 39.01);
  assert.deepEqual(potential.map((p) => [p.what, p.rank, p.holding, p.units, Math.round(p.share * 100)]), [['Limestone', 'high', 'depends', 'Limestone Formation', 25]]);
  await syncPotential(db, arcgis);
  assert.equal(reads, 7);
  edited = 2;
  await syncPotential(db, arcgis);
  assert.equal(reads, 14);
  edited = 3;
  await assert.rejects(syncPotential(db, { ...arcgis, count: async () => 2 }), /could not be read/);
  const line = { type: 'Polygon', coordinates: [[[-112, 39], [-111.9, 39], [-112, 39], [-112, 39]]] };
  const flat = { ...arcgis, readLayer: (url, options) => arcgis.readLayer(url, { ...options, onPage: (page) => options.onPage(page.map((f) => ({ ...f, geometry: /\/7$/.test(url) ? f.geometry : line }))) }) };
  await assert.rejects(syncPotential(db, flat), /only 1 areas were found, against 7/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.potential'))[0].n, 7);
});

test('the geology of a Utah mine is shown on the record of another list that stands for it', async () => {
  await db.query(`INSERT INTO geo.mrds (dep_id, source_code, site_name, duplicate_of, geology, geom) VALUES
    ('1', 'usgs_mrds', 'Horn', NULL, NULL, ST_SetSRID(ST_MakePoint(-111.99, 39.01), 4326)), ('ut:1', 'mines_ut', 'Horn', '1', 'Host rock: Shale.', ST_SetSRID(ST_MakePoint(-111.99, 39.01), 4326)),
    ('2', 'usgs_mrds', 'Other', NULL, NULL, ST_SetSRID(ST_MakePoint(-111.989, 39.01), 4326))`);
  await db.query("INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance) VALUES ('1', 1, 'Gold', 'AU', 'Primary'), ('ut:1', 1, 'Gold', 'AU', 'Primary'), ('2', 1, 'Gold', 'AU', 'Primary')");
  const { minerals } = await readPlace(pool, -111.99, 39.01);
  assert.deepEqual(minerals.map((m) => [m.id, m.geology, /Utah/.test(m.geologySource ?? '')]), [['1', 'Host rock: Shale.', true], ['2', null, false]]);
  await db.query('DELETE FROM geo.mrds');
});

// ---------------------------------------------------------------- all of them

test('the map draws them, and says what is high among enough analyses', async () => {
  const tiles = createTiles(pool);
  const at = (lon, lat, z) => { const n = 2 ** z; const r = (lat * Math.PI) / 180; return [z, Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)]; };
  for (const [name, lon, lat] of [['assays', -122.985, 42.005], ['reports', -116.99, 39.01], ['potential', -111.999, 39.01]]) assert.ok((await tiles.get(name, ...at(lon, lat, 12))).length > 0, name);
  assert.deepEqual((await readSetup(pool)).assayLevels, {});
  // What was worked up is drawn as "analysed" only, and a repeat not at all.
  const drawn = (x, y) => rows(`WITH tile AS (SELECT ST_MakeEnvelope(${x}, ${y}, ${x + 0.1}, ${y + 0.1}, 4326) AS box) SELECT medium, (found->>'v_au')::float8 AS au FROM (${LAYERS.assays.sql((g) => g)}) q WHERE found ? 'v_au' ORDER BY 2, 1`);
  assert.deepEqual((await drawn(-123, 42)).map((r) => [r.medium, Math.round(r.au)]), [['concentrate', 0], ['rock', 0], ['rock', 8]]);
  assert.equal((await drawn(-106.05, 33.95)).length, 3);
  await syncOregon(db, table([...Array.from({ length: 40 }, (_, i) => assay({ DOGAMIPrime_ID: 'B' + i, Cu_Percent: String((i + 1) / 10) })),
    ...Array.from({ length: 20 }, (_, i) => assay({ DOGAMIPrime_ID: 'C' + i, Type: 'concentrate', Cu_Percent: '60' }))]));
  const levels = (await readSetup(pool)).assayLevels;
  const written = async (which) => Number((await rows(`SELECT ppm::text AS v FROM geo.assay_value WHERE mineral_code = 'cu' AND ppm = (SELECT ${which} FROM app.assay_level WHERE mineral_code = 'cu')`))[0].v);
  await db.query("UPDATE geo.assay_value SET ppm = 5.485712 WHERE mineral_code = 'cu' AND ppm = (SELECT high FROM app.assay_level WHERE mineral_code = 'cu')");
  await db.query("UPDATE app.assay_level SET high = 5.485712 WHERE mineral_code = 'cu'");
  assert.equal((await readSetup(pool)).assayLevels.cu.high, await written('high'), 'a sample at the level is not below it');
  assert.deepEqual([Math.round(levels.cu.high), Math.round(levels.cu.top), levels.au], [30000, 38000, undefined]);
});

test('only ranked ground follows them, through the samples that count as evidence, and none of them touched a score', async () => {
  const beside = ['assays-emri', 'assays-nm', 'assays-or', 'reports-nv', 'potential-ut', 'mines-active-az', 'cores-az', 'districts-az'];
  for (const [name, step] of Object.entries(STEPS)) if (name !== 'targets') assert.ok(!(step.after ?? []).some((s) => beside.includes(s)), name);
  for (const t of ['app.cell_mrds', 'app.township_geochem', 'app.section_deposit', 'geo.mrds']) assert.deepEqual(await rows('SELECT * FROM ' + t), [], t);
  const fs = require('node:fs');
  const path = require('node:path');
  const src = path.join(__dirname, '..', 'src');
  const may = ['explorer.js', 'tiles.js', 'sync/targets.js', 'sync/assays.js', 'sync/reports.js', 'sync/potential.js', 'sync/arizona.js'];
  for (const file of fs.readdirSync(src, { recursive: true }).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(src, file), 'utf8');
    if (!may.includes(file)) assert.doesNotMatch(code, /geo\.(assay|report|potential|survey_place|district)\b|geo\.assay_|app\.assay_level/, file);
    if (!['explorer.js', 'sync/mines.js', 'sync/arizona.js'].includes(file)) assert.doesNotMatch(code.replace(/\/\/.*$/gm, ''), /\bgeology\b/, file);
  }
});
