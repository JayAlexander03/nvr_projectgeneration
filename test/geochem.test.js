// The USGS samples and the townships' geochemical figure, against a scratch
// database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncGeochem, syncTownshipGeochem } = require('../src/sync/geochem');
const { createScratchDatabase } = require('./helpers/scratch-database');

// Stands in for the ArcGIS client. `layers` holds the rows of each layer.
const source = (layers, { vanished = 0, listed = Infinity, edited = 1000 } = {}) => {
  const all = { Geochem_Sediment: [], Geochem_Rock: [], Geochem_Soil: [], Geochem_Mineral: [], ...layers };
  const reads = [];
  return {
    reads,
    findLayer: async (url, pattern) => {
      const names = Object.keys(all).filter((name) => pattern.test(name));
      assert.equal(names.length, 1);
      return url + '/' + names[0];
    },
    describe: async () => ({ editingInfo: edited === null ? undefined : { lastEditDate: edited } }),
    count: async (url) => all[url.split('/').pop()].length,
    async readLayer(url, { where, fields, returnGeometry, onPage }) {
      reads.push({ where, fields });
      assert.equal(returnGeometry, false);
      const features = all[url.split('/').pop()].slice(0, listed)
        .map((r, i) => ({ geometry: null, properties: { OBJECTID: i + 1, ...r } }));
      const kept = features.slice(0, features.length - vanished);
      for (let i = 0; i < kept.length; i += 7) await onPage(kept.slice(i, i + 7)); // several pages
      return { expected: features.length, read: kept.length, vanished: Array(vanished).fill(0) };
    },
  };
};

let scratch;
let db;
let serial;
test.before(async () => {
  scratch = await createScratchDatabase('geochem');
  db = await connect({ database: scratch.name });
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
const box = (x, y, w, h = w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
const setTo = (key, value) => db.query('UPDATE meta.setting SET value = $2 WHERE key = $1', [key, String(value)]);
test.beforeEach(async () => {
  serial = 0;
  await db.query('TRUNCATE geo.sample, geo.sample_layer, app.township_geochem, land.state, land.township, meta.sync_run CASCADE');
  await db.query(`INSERT INTO land.state VALUES ('NV', 'Nevada', ${box(-120, 35, 6, 7)}), ('UT', 'Utah', ${box(-114, 37, 5, 5)})`);
  await db.query(`INSERT INTO land.township VALUES ('T1', 'NV', '1N 1E', ${box(-117, 39, 0.1)}), ('T2', 'NV', '1N 2E', ${box(-116.9, 39, 0.1)})`);
  await setTo('states', 'NV');
  await setTo('geochem_min_group', 1);
  await setTo('geochem_min_sites', 5);
});
const rows = async (sql, args) => (await db.query(sql, args)).rows;

const row = (over) => {
  serial += 1;
  const lab = 'L' + String(serial).padStart(4, '0');
  return { lab_id: lab, group_id: lab, nure_rec_no: null, reanalysis: null, state: 'NV', longitude: -116.95, latitude: 39.05, coords_comment: null, date_collect: '1977-08-30', ...over };
};
const cu = (value, over) => row({ Cu_ppm: value, Cu_AM: 'M', ...over });
// Every layer must hold something, so the ones not under test get one row.
const others = () => ({ Geochem_Rock: [row({ lab_id: 'R', group_id: 'R' })], Geochem_Soil: [row({ lab_id: 'S', group_id: 'S' })] });
const load = (sediment, more = {}, options) => syncGeochem(db, source({ ...others(), Geochem_Sediment: sediment, ...more }, options));
const sediments = (columns) => rows(`SELECT ${columns} FROM geo.sample WHERE medium = 'sediment' ORDER BY sample_key`);

test('records of one sample are merged, also through a shared NURE number, but not across media', async () => {
  const r = await load([
    row({ lab_id: 'C9', group_id: '500', nure_rec_no: '77', reanalysis: 'YES', longitude: -116.9501, Au_ppm: 0.003, Au_AM: 'MS' }),
    row({ lab_id: '500', group_id: '500', nure_rec_no: null, Cu_ppm: 30, Cu_AM: 'ES' }),
    row({ lab_id: 'D1', group_id: 'D1', nure_rec_no: '77', F_pct: 0.05, F_AM: 'ISE' }),
    row({ lab_id: 'E1', group_id: 'E1', nure_rec_no: '78' }),
  ], { Geochem_Soil: [row({ lab_id: '500', group_id: '500', nure_rec_no: '77' })] });
  assert.equal(r.status, 'ok');
  assert.equal(r.read, 6);
  assert.match(r.message, /^4 samples; 2 records repeat/);
  const [one, two] = await sediments('sample_key AS k, au, cu, f, f_method AS m, state, collected, round(ST_X(geom)::numeric, 4)::text AS x');
  assert.deepEqual(one, { k: 'sediment:500', au: 0.003, cu: 30, f: 500, m: 'ISE', state: 'NV', collected: '1977-08-30', x: '-116.9500' });
  assert.equal(two.k, 'sediment:E1');
});

test('records with one number but more than 1 km apart are separate samples', async () => {
  const r = await load([
    row({ lab_id: 'A', group_id: 'A' }),
    row({ lab_id: 'B', group_id: 'A', reanalysis: 'YES', longitude: -116.5 }),
    row({ lab_id: 'C', group_id: 'A', reanalysis: 'YES', longitude: -116.955 }), // about 430 m
  ]);
  assert.deepEqual(await sediments('sample_key AS k'), [{ k: 'sediment:A' }, { k: 'sediment:B' }]);
  assert.match(r.message, /1 links between records more than 1 km apart were not trusted/);
});

test('a map corner gives way to a true position, and is marked when there is no other', async () => {
  await load([
    row({ lab_id: 'A', group_id: 'A', coords_comment: 'CC', longitude: -117, latitude: 39.5 }),
    row({ lab_id: 'B', group_id: 'A', reanalysis: 'YES' }),
    row({ lab_id: 'C', group_id: 'C', coords_comment: 'CC' }),
  ]);
  assert.deepEqual(await sediments('sample_key AS k, corner_only AS c, ST_Y(geom) AS y'), [
    { k: 'sediment:A', c: false, y: 39.05 }, { k: 'sediment:C', c: true, y: 39.05 },
  ]);
});

test('the position decides the state; samples without one or outside are left out and counted', async () => {
  await setTo('states', 'NV,UT');
  const r = await load([
    row({ lab_id: 'A', group_id: 'A', state: 'UT' }), row({ state: 'NV', longitude: -100 }), row({ latitude: null }), row({ longitude: 0, latitude: 0 }),
  ]);
  assert.deepEqual(await sediments('sample_key AS k, state'), [{ k: 'sediment:A', state: 'NV' }]);
  assert.deepEqual([r.status, r.noShape], ['warning', 2]);
  assert.match(r.message, /1 samples lie outside the covered states/);
  assert.match(r.message, /2 samples have no position/);
});

test('the best result per element is chosen from all of them', async () => {
  // Twenty "less than" values each tell what a method can see: SHARP 0.002, CRUDE 0.05.
  const known = Array.from({ length: 20 }, () => row({ Au_ppm: -0.002, Au_AM: 'SHARP', Au_ppm_ALL: '-0.002, SHARP; -0.05, CRUDE' }));
  const gold = (lab, all) => {
    const [value, method] = all.split('; ')[0].split(', ');
    return row({ lab_id: lab, group_id: lab, Au_ppm: Number(value), Au_AM: method, Au_ppm_ALL: all });
  };
  await load([...known,
    gold('Z1', '0.06, CRUDE; 0.004, SHARP'),   // the sharper of two finds
    gold('Z2', '0.06, CRUDE; -0.002, SHARP'),  // a crude find does not overrule a sharp method
    gold('Z3', '-0.05, CRUDE; -0.002, SHARP'), // the lower limit, though the source names the other
    gold('Z4', '0.06, CRUDE'),                 // a crude find is still a find
    gold('Z5', '-0.05, CRUDE'),                // says nothing: kept for show, no rank
    row({ lab_id: 'Z6', group_id: 'Z6', Au_ppm: 0.005, Au_AM: 'SHARP', Au_ppm_ALL: 'unreadable' }),
    row({ lab_id: 'Z7', group_id: 'Z7', Au_ppm: 0, Au_AM: 'SHARP' }), // zero is no result
  ]);
  const got = await rows("SELECT right(sample_key, 2) AS k, au::text, au_method AS m, au_rank IS NOT NULL AS ranked FROM geo.sample WHERE sample_key LIKE 'sediment:Z%' ORDER BY 1");
  assert.deepEqual(got.map(Object.values), [
    ['Z1', '0.004', 'SHARP', true], ['Z2', '-0.002', 'SHARP', true], ['Z3', '-0.002', 'SHARP', true], ['Z4', '0.06', 'CRUDE', true],
    ['Z5', '-0.05', 'CRUDE', false], ['Z6', '0.005', 'SHARP', true], ['Z7', null, null, false],
  ]);
});

test('"more than" codes are read as such; an ordinary 111 is not one', async () => {
  await load([cu(20000.11111), cu(100.000111), cu(111), cu(0.111)]);
  assert.deepEqual((await sediments('cu, more_than AS m')).map((r) => [r.cu, r.m]), [[20000, ['cu']], [100, ['cu']], [111, []], [0.111, []]]);
});

test('ranks: equal values share a place, and a "less than" never ranks above the middle', async () => {
  await load([cu(-5), cu(-5), cu(-20), cu(10), cu(10), cu(40), cu(80), cu(-50)]);
  // Seven usable values. The -5 pair lies below everything; -20 takes the middle of the five places up to 20;
  // the two 10s share theirs with it, since half of 20 is 10. 80 also lies above the "less than 50".
  assert.deepEqual((await sediments('round(cu_rank::numeric, 1)::float AS r')).map((r) => r.r),
    [14.3, 14.3, 35.7, 50, 50, 78.6, 93.8, null]);
});

test('a find by a crude method ranks above the samples in which that method found nothing', async () => {
  await load([...Array.from({ length: 6 }, () => cu(-50)), cu(60), cu(80), cu(30), cu(-500)]);
  // 60 lies above 30 and the six "less than 50", 80 above all these; 30 is judged beside the finds only, since "less than 50" may be more.
  const got = await sediments('cu, round(cu_rank::numeric, 1)::float AS r, round(cu_blank::numeric, 1)::float AS b');
  assert.deepEqual(got.slice(5).map(Object.values), [[-50, null, 38.9], [60, 83.3, null], [80, 94.4, null], [30, 16.7, null], [-500, null, 50]]);
});

test('ranks are counted within one medium and method, and only in groups large enough', async () => {
  await setTo('geochem_min_group', 3);
  await load(
    [cu(1), cu(2), cu(3), cu(1000, { Cu_AM: 'OTHER' }), cu(2000, { Cu_AM: 'OTHER' })],
    { Geochem_Soil: [cu(500), cu(600), cu(700)] }
  );
  assert.deepEqual((await rows('SELECT medium, cu, round(cu_rank::numeric, 1)::float AS r FROM geo.sample WHERE cu IS NOT NULL ORDER BY medium, cu')).map(Object.values), [
    ['sediment', 1, 16.7], ['sediment', 2, 50], ['sediment', 3, 83.3], ['sediment', 1000, null], ['sediment', 2000, null],
    ['soil', 500, 16.7], ['soil', 600, 50], ['soil', 700, 83.3],
  ]);
});

test('rare earths need lanthanum, cerium and yttrium together', async () => {
  const ree = (la, ce, y) => row({ La_ppm: la, La_AM: 'M', Ce_ppm: ce, Ce_AM: 'M', Y_ppm: y, Y_AM: 'M' });
  await load([ree(10, 20, 5), ree(20, 40, 50), ree(30, 60, null)]);
  // La 16.7, 50, 83.3; Ce the same; Y 25 and 75.
  assert.deepEqual((await sediments('round(ree_rank::numeric, 2)::float AS r')).map((r) => r.r), [19.44, 58.33, null]);
});

test('an unchanged source is not read again; a new date, state or setting reads it again', async () => {
  const list = [cu(1), cu(2)];
  const client = (edited) => source({ Geochem_Rock: [row({ lab_id: 'R' })], Geochem_Soil: [row({ lab_id: 'S' })], Geochem_Sediment: list }, { edited });
  assert.equal((await syncGeochem(db, client(1000))).new, undefined);
  const keys = await sediments('sample_key AS k');
  const idle = client(1000);
  const r = await syncGeochem(db, idle);
  assert.equal(idle.reads.length, 0);
  assert.deepEqual([r.status, r.read, r.new], ['ok', 4, 0]);
  assert.match(r.message, /not read again/);
  assert.equal((await rows('SELECT rows_read FROM meta.sync_run ORDER BY id DESC LIMIT 1'))[0].rows_read, 4);

  list.push(cu(3));
  const later = client(2000);
  assert.equal((await syncGeochem(db, later)).new, 1);
  assert.equal(later.reads.length, 3);
  assert.deepEqual((await sediments('sample_key AS k')).slice(0, 2), keys);
  await setTo('geochem_min_group', 2);
  const again = client(2000);
  await syncGeochem(db, again);
  assert.equal(again.reads.length, 3);
  const undated = client(null);
  await syncGeochem(db, undated);
  await syncGeochem(db, undated);
  assert.equal(undated.reads.length, 6);
});

test('an incomplete source stops the load and changes nothing', async () => {
  const twenty = () => Array.from({ length: 20 }, (_, i) => cu(i + 1));
  await load(twenty());
  const fails = async (promise, reason) => {
    await assert.rejects(promise, reason);
    assert.equal((await sediments('1')).length, 20);
    assert.equal((await rows('SELECT status FROM meta.sync_run ORDER BY id DESC LIMIT 1'))[0].status, 'failed');
  };
  await fails(load(twenty(), {}, { vanished: 1, edited: 2 }), /could not be read/);
  await fails(load(twenty(), {}, { listed: 19, edited: 2 }), /listed only 19 of its 20/);
  await fails(load(twenty().slice(0, 17), {}, { edited: 2 }), /17 sediment records, more than 10% fewer/);
  await fails(load(twenty(), { Geochem_Soil: [] }, { edited: 2 }), /no soil samples/);
  await setTo('states', 'NV,UT');
  await fails(load(twenty(), {}, { edited: 2 }), /nothing for UT/);
  await setTo('states', 'NV,WY');
  await fails(load(twenty(), {}, { edited: 2 }), /state boundaries first/);
});

test('only named columns of the covered states are asked for, and no mine or district name', async () => {
  const client = source({ ...others(), Geochem_Sediment: [cu(1)] });
  await syncGeochem(db, client);
  for (const { where, fields } of client.reads) {
    assert.equal(where, "state IN ('NV')");
    assert.ok(!fields.includes('*') && !fields.some((f) => /mine|district|deposit/i.test(f)));
  }
});

// ------------------------------------------------------------ townships

const sample = (key, x, y, over = {}) => {
  const s = { medium: 'sediment', corner: false, cu: null, au: null, ree: null, blank: null, ...over };
  return db.query(
    `INSERT INTO geo.sample (sample_key, medium, state, corner_only, cu_rank, au_rank, ree_rank, f, geom, cu_blank)
     VALUES ($1, $2, 'NV', $3, $4, $5, $6, 400, ST_SetSRID(ST_MakePoint($7, $8), 4326), $9)`, [key, s.medium, s.corner, s.cu, s.au, s.ree, x, y, s.blank]
  );
};
const figures = () => rows('SELECT plss_id AS t, commodity_code AS c, sites, score, top_share AS top FROM app.township_geochem ORDER BY 1, 2');

test('a township averages its places; rock and map corners never count', async () => {
  for (let i = 0; i < 4; i += 1) await sample('a' + i, -116.99 + i * 0.01, 39.01, { cu: 50, ree: 95 });
  await sample('b1', -116.95, 39.05, { cu: 90, medium: 'soil' });
  await sample('b2', -116.95001, 39.05001, { cu: 100 }); // the same place, to four decimals
  await sample('rock', -116.94, 39.05, { cu: 100, medium: 'rock' });
  await sample('corner', -116.93, 39.05, { cu: 100, corner: true });
  await sample('unranked', -116.92, 39.05);
  await sample('c', -116.85, 39.05, { au: 20 });
  await sample('nowhere', -115, 39.05, { au: 20 });
  const r = await syncTownshipGeochem(db);
  assert.equal(r.status, 'ok');
  assert.match(r.message, /copper 1, gold 0, rare earth elements 0, silver 0/);
  assert.deepEqual(await figures(), [
    { t: 'T1', c: 'cu', sites: 5, score: 59, top: 20 },
    { t: 'T1', c: 'ree', sites: 4, score: null, top: 100 },
    { t: 'T2', c: 'au', sites: 1, score: null, top: 0 },
  ]);
  await syncTownshipGeochem(db);
  assert.equal((await figures()).length, 3);
});

test('places where a crude method found nothing temper the average, but never give a figure', async () => {
  for (let i = 0; i < 5; i += 1) await sample('a' + i, -116.99 + i * 0.01, 39.01, { cu: 99 });
  for (let i = 0; i < 5; i += 1) await sample('b' + i, -116.99 + i * 0.01, 39.02, { blank: 49 });
  for (let i = 0; i < 4; i += 1) await sample('c' + i, -116.89 + i * 0.01, 39.01, { cu: 99 });
  for (let i = 0; i < 9; i += 1) await sample('d' + i, -116.89 + i * 0.01, 39.02, { blank: 49 });
  await syncTownshipGeochem(db);
  const got = await rows('SELECT plss_id AS t, sites, blank_sites AS blanks, score FROM app.township_geochem ORDER BY 1');
  assert.deepEqual(got, [{ t: 'T1', sites: 5, blanks: 5, score: 74 }, { t: 'T2', sites: 4, blanks: 9, score: null }]);
});

test('more minerals give a township figure, from sediment and soil only, and no column of their own', async () => {
  const { TESTED, FAILED, UNTESTED } = require('../src/sync/geochem');
  const known = (await rows('SELECT code FROM app.mineral')).map((r) => r.code);
  assert.deepEqual([...Object.keys(TESTED), ...FAILED, ...UNTESTED].filter((c) => !known.includes(c)), []);
  // Places along a line: uranium rises, manganese is given in percent; 'less than 100' uranium says nothing.
  const at = (i, over) => row({ longitude: -116.99 + i * 0.01, latitude: 39.05, ...over });
  const lines = [1, 2, 3, 4, 5].map((n, i) => at(i, { U_ppm: n, U_AM: 'NA', Mn_pct: 0.05, Mn_AM: 'ES' }));
  const layers = source({ ...others(), Geochem_Sediment: [...lines, at(6, { U_ppm: -100, U_AM: 'ES' })], Geochem_Rock: [at(7, { U_ppm: 500, U_AM: 'NA' })] });
  await syncGeochem(db, layers);
  assert.deepEqual(layers.reads.map((r) => r.fields.includes('U_ppm')), [true, false, true], 'not asked for rock');
  await syncTownshipGeochem(db);
  assert.deepEqual(await rows("SELECT commodity_code AS c, sites, blank_sites AS blanks, score FROM app.township_geochem WHERE plss_id = 'T1' ORDER BY 1"),
    [{ c: 'mn', sites: 5, blanks: 0, score: 50 }, { c: 'u', sites: 5, blanks: 0, score: 50 }]);
  assert.deepEqual(await rows("SELECT count(other_rank)::int AS n FROM geo.sample WHERE medium = 'rock'"), [{ n: 0 }]);
});

test('replacing the samples marks anew which analyses beside the scores are among them', async () => {
  await db.query('DELETE FROM geo.assay');
  await db.query(`INSERT INTO geo.assay (source_code, number, medium, place, figures, geom) VALUES ('assays_or', 'same', 'rock', 'point', '{"cu": 30, "au": 0.5, "ag": 7}', ST_SetSRID(ST_MakePoint(-116.95, 39.05), 4326))`);
  const known = async () => (await rows('SELECT in_samples FROM geo.assay'))[0].in_samples;
  const sample = (copper) => [cu(copper, { Au_ppm: 0.5, Au_AM: 'MS', Ag_ppm: 7, Ag_AM: 'MS' })];
  await load(sample(30));
  assert.equal(await known(), true);
  await db.query('DELETE FROM geo.sample_layer');
  await load(sample(50));
  assert.equal(await known(), false);
});

test('townships wait for the grid and the samples', async () => {
  await assert.rejects(syncTownshipGeochem(db), /load the USGS samples first/);
  await db.query('DELETE FROM land.township');
  await assert.rejects(syncTownshipGeochem(db), /load the grid first/);
});
