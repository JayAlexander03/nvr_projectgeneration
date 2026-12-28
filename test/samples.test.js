// The samples as dots: their place, what is drawn zoomed out, and the samples of a report.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { PLACES, samplesNear } = require('../src/samples');
const { near } = require('../src/sync/scores');
const { samplesSql } = require('../src/sync/targets');
const { syncSampleDots } = require('../src/sync/sample-dots');
const { OTHER_CODES } = require('../src/sync/geochem');
const { createTiles } = require('../src/tiles');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let db;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const point = (x, y) => `ST_SetSRID(ST_MakePoint(${x}, ${y}), 4326)`;
const around = (geom, km) => `ST_Expand(${geom}, ${km} / 60.0)`;
const report = (clicked = null) => samplesNear(db, { here: "(SELECT geom FROM land.section WHERE section_id = $1)", args: ['S1'], km: 5, clicked, around, near });
test.before(async () => {
  scratch = await createScratchDatabase('samples');
  pool = createPool({ database: scratch.name });
  db = await pool.connect();
  const box = 'ST_Multi(ST_MakeEnvelope(-117, 38, -116.98, 38.02, 4326))';
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('T1', 'NV', '1N 1E', ${box})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('S1', 'T1', 'NV', '01', ${box})`);
});
test.after(async () => { db?.release(); await pool?.end(); await scratch?.drop(); });
test.beforeEach(() => db.query("TRUNCATE geo.sample RESTART IDENTITY; TRUNCATE app.sample_far, meta.release"));

test('without samples the step says what to load, and changes nothing', async () => {
  await assert.rejects(syncSampleDots(db), /load the USGS samples first/);
});

test('a dot stands in the upper half exactly when the ranking counts the sample', async () => {
  // Fluorine with many equal values, some not found; copper at, under and over the middle; antimony, of which only the place is kept.
  await db.query(`INSERT INTO geo.sample (sample_key, medium, f, f_method, geom)
    SELECT 'f' || i, 'rock', CASE WHEN i <= 40 THEN -100 WHEN i <= 130 THEN 500 ELSE 500 + i END, 'ISE', ${point(-116.99, 38.01)} FROM generate_series(1, 200) i`);
  await db.query(`INSERT INTO geo.sample (sample_key, medium, f, f_method, geom) SELECT 'few' || i, 'soil', i, 'ISE', ${point(-116.99, 38.01)} FROM generate_series(1, 99) i`);
  await db.query(`INSERT INTO geo.sample (sample_key, medium, cu, cu_rank, au, au_rank, geom) VALUES ('c1', 'rock', 5, 49.9, -1, 50, ${point(-116.99, 38.01)}), ('c2', 'soil', 6, 50, 1, 95, ${point(-116.99, 38.01)}), ('c3', 'sediment', -20, 50, 1, NULL, ${point(-116.99, 38.01)})`);
  // Of rare earths the place is an average, which rarely reaches 90: placed again, a tenth of the samples does.
  await db.query(`INSERT INTO geo.sample (sample_key, medium, la, ree_rank, geom) SELECT 'ree' || i, 'soil', 1, 30 + i * 0.5, ${point(-116.99, 38.01)} FROM generate_series(1, 100) i`);
  const sb = OTHER_CODES.indexOf('sb');
  const ranks = (value) => 'ARRAY[' + OTHER_CODES.map((c, i) => (i === sb ? value : 'NULL')).join(',') + ']::real[]';
  await db.query(`INSERT INTO geo.sample (sample_key, medium, other_rank, geom) VALUES ('s1', 'rock', ${ranks(50)}, ${point(-116.99, 38.01)}), ('s2', 'rock', ${ranks(50.4)}, ${point(-116.99, 38.01)}), ('s3', 'rock', ${ranks(12)}, ${point(-116.99, 38.01)})`);
  await syncSampleDots(db);
  for (const code of ['f', 'cu', 'au', 'sb', 'ree']) {
    const dots = (await rows(`SELECT count(*)::int AS n FROM geo.sample p CROSS JOIN LATERAL ${PLACES} x WHERE x.code = $1 AND x.place >= 50`, [code]))[0].n;
    // $1 and $2 are the commodity and the reach of the full query.
    const counted = (await rows(`SELECT count(*)::int AS n FROM (${samplesSql(code)}) q WHERE $1::text IS NOT NULL AND $2::int IS NOT NULL`, [code, 2, 50]))[0].n;
    assert.equal(dots, counted, code);
    assert.ok(dots > 0, code);
  }
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.sample WHERE ree_place >= 90'))[0].n, 10);
  assert.equal((await rows("SELECT count(f_rank)::int AS n FROM geo.sample WHERE medium = 'soil'"))[0].n, 0, 'too few of one kind and method to be placed');
  // The ninety equal ones share the middle of their places: none of them is called the highest.
  assert.deepEqual(await rows("SELECT DISTINCT f_rank::int AS r FROM geo.sample WHERE f = 500 AND medium = 'rock'"), [{ r: 50 }]);
  assert.equal((await rows("SELECT max(f_rank)::int AS r FROM geo.sample"))[0].r, 100);
});

test('zoomed out, the strongest of several side by side is kept, per kind of sample; map corners never', async () => {
  await db.query(`INSERT INTO geo.sample (sample_key, medium, au, au_rank, corner_only, geom) VALUES
    ('a', 'rock', 1, 92, false, ${point(-116.99, 38.01)}), ('b', 'rock', 1, 99, false, ${point(-116.9901, 38.01)}), ('c', 'soil', 1, 91, false, ${point(-116.99, 38.01)}),
    ('d', 'rock', 1, 89.9, false, ${point(-110, 38)}), ('e', 'rock', 1, 100, true, ${point(-110, 38)}), ('f', 'rock', 1, 95, false, ${point(-116, 38.01)})`);
  const first = await syncSampleDots(db);
  assert.match(first.message, /^5 samples can be drawn, 4 of them/);
  const at = (zoom) => rows('SELECT s.sample_key AS k, f.place AS p FROM app.sample_far f JOIN geo.sample s ON s.id = f.sample_id WHERE zoom = $1 ORDER BY 1', [zoom]);
  assert.deepEqual((await at(9)).map((r) => [r.k, r.p]), [['b', 99], ['c', 91], ['f', 95]]);
  assert.deepEqual((await at(3)).map((r) => r.k).filter((k) => k !== 'f'), ['b', 'c']);
  // Unchanged samples are not worked out again; new ones are.
  assert.match((await syncSampleDots(db)).message, /have not changed/);
  await db.query("DELETE FROM geo.sample WHERE sample_key = 'b'");
  await syncSampleDots(db);
  assert.deepEqual((await at(9)).map((r) => r.k), ['a', 'c', 'f']);
  // Both kinds of tile name the commodity and the kind of sample.
  const tileAt = (z) => { const n = 2 ** z; const lat = (38.01 * Math.PI) / 180; return [z, Math.floor(((-116.99 + 180) / 360) * n), Math.floor(((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n)]; };
  const tiles = createTiles(pool);
  for (const z of [3, 9, 10, 14]) {
    const tile = await tiles.get('samples', ...tileAt(z));
    assert.ok(tile.includes('r_au') && tile.includes('soil'), 'zoom ' + z);
  }
});

test('the report counts each kind and lists the strongest, the clicked one first', async () => {
  await db.query(`INSERT INTO geo.sample (sample_key, medium, collected, au, au_rank, geom)
    SELECT 'r' || i, 'rock', '1981-07-02', 0.1 * i, 10 * i, ${point(-116.99, 38.01)} FROM generate_series(1, 9) i`);
  await db.query(`INSERT INTO geo.sample (sample_key, medium, au, au_rank, la, ce, ree_place, more_than, geom) VALUES ('x', 'sediment', -0.01, 30, 40, -5, 96, '{la}', ${point(-116.99, 38.01)}), ('far', 'soil', 1, 99, NULL, NULL, NULL, '{}', ${point(-115, 38.01)})`);
  let r = await report();
  assert.deepEqual(r.au.kinds, [{ medium: 'rock', samples: 9, crude: 0, half: 5, tenth: 1, twentieth: 0 }, { medium: 'sediment', samples: 1, crude: 0, half: 0, tenth: 0, twentieth: 0 }]);
  assert.deepEqual([r.au.total, r.au.strongest.length, r.au.strongest[0].place, r.au.strongest.some((s) => s.clicked)], [10, 8, 90, false]);
  assert.deepEqual(r.ree.strongest[0].values, [{ element: 'la', ppm: 40, more: true }, { element: 'ce', ppm: -5, more: false }]);
  const { id } = (await rows("SELECT id::int FROM geo.sample WHERE sample_key = 'r1'"))[0];
  r = await report(id);
  assert.deepEqual([r.au.strongest[0].id, r.au.strongest[0].clicked, r.au.strongest[1].place, r.au.strongest.length], [id, true, 90, 8]);
  assert.equal(r.f, undefined);
  // A crude method that found nothing gives no place, but the sample is counted.
  await db.query(`INSERT INTO geo.sample (sample_key, medium, au, au_blank, geom) VALUES ('blank', 'soil', -10, 40, ${point(-116.99, 38.01)})`);
  r = await report();
  assert.deepEqual(r.au.kinds[1], { medium: 'soil', samples: 1, crude: 1, half: 0, tenth: 0, twentieth: 0 });
});
