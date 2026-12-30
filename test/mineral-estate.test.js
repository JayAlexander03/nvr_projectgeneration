// Mineral ownership syncs against a scratch database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { SOURCES, MAPPED_STATES, PATENT_STATES, syncMineralEstate, holesInPlace } = require('../src/sync/mineral-estate');
const { createScratchDatabase } = require('./helpers/scratch-database');

const ring = (x, y, w, h = w) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
const box = (x, y, w = 0.01, h = w) => ({ type: 'Polygon', coordinates: [ring(x, y, w, h)] });

// Stands in for the ArcGIS client. `edited` is the layer's last edit date, `domain` the
// codes it lists. `asked` counts how often the records were read.
const source = (records, { edited, domain, field, vanished = 0, counted = records.length } = {}) => {
  const client = {
    reads: 0,
    wheres: [],
    describe: async () => ({
      ...(edited ? { editingInfo: { lastEditDate: Date.parse(edited) } } : {}),
      fields: domain ? [{ name: field, domain: { codedValues: domain.map((code) => ({ code, name: code })) } }] : [],
    }),
    describeIds: async () => ({ idField: 'OBJECTID' }),
    count: async (url, where) => { client.wheres.push(where); return counted; },
    async readLayer(url, { onPage }) {
      client.reads += 1;
      const features = records.map(({ geometry, ...properties }, i) => ({ properties: { OBJECTID: i + 1, ...properties }, geometry }));
      const kept = features.slice(0, features.length - vanished);
      if (kept.length > 0) await onPage(kept);
      return { expected: features.length, read: kept.length, vanished: Array(vanished).fill(0) };
    },
  };
  return client;
};

let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('minerals');
  db = await connect({ database: scratch.name });
  // Simple squares stand in for the states.
  const states = { CO: [-109, 37, 7, 4], NM: [-109, 31, 6, 6], OK: [-103, 34, 8, 3], UT: [-114, 37, 5, 5], WY: [-111, 41, 7, 4], MT: [-116, 45, 12, 4], OR: [-124, 42, 7, 4], WA: [-124, 46, 7, 3] };
  await db.query('DELETE FROM land.state');
  for (const [code, [x, y, w, h]] of Object.entries(states)) {
    await db.query('INSERT INTO land.state (code, name, geom) VALUES ($1::text, $1::text, ST_Multi(ST_MakeEnvelope($2, $3, $4, $5, 4326)))', [code, x, y, x + w, y + h]);
  }
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(() => db.query('TRUNCATE land.mineral_estate, land.mineral_load, meta.sync_run CASCADE'));
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const stored = (code) => rows(
  'SELECT code, class, state, count(*)::int AS n, round(sum(ST_Area(geom))::numeric, 6)::float AS area FROM land.mineral_estate WHERE source_code = $1 GROUP BY 1, 2, 3 ORDER BY 1, 3', [code]);
const classes = async (code) => Object.fromEntries((await stored(code)).map((r) => [r.code, r.class]));
const lots = (field, values) => values.map((v, i) => ({ [field]: v, geometry: box(-108 + i * 0.2, 38) }));

test('seven states have a layer and four go by land patents, and every seeded code belongs to one of the sources', async () => {
  assert.deepEqual(MAPPED_STATES, ['CO', 'MT', 'NM', 'OR', 'UT', 'WA', 'WY']);
  assert.deepEqual(PATENT_STATES, ['AZ', 'CA', 'ID', 'NV']);
  const seeded = await rows('SELECT DISTINCT source_code AS s FROM land.mineral_code ORDER BY 1');
  assert.deepEqual(seeded.map((r) => r.s), Object.keys(SOURCES).sort());
  assert.equal((await rows('SELECT 1 FROM land.mineral_code WHERE reviewed')).length, 0);
  assert.throws(() => syncMineralEstate('minerals_tx'), /no mineral ownership source/);
});

test('neighbours of one code are joined, other codes stay apart, area is kept', async () => {
  const client = source([
    { SubSurRights: 'All Minerals', geometry: box(-108, 38) }, { SubSurRights: 'All Minerals', geometry: box(-107.99, 38) },
    { SubSurRights: 'No Minerals', geometry: box(-107.98, 38) }, { SubSurRights: 'Coal Only', geometry: box(-107.97, 38) },
    { SubSurRights: 'Other', geometry: box(-107.96, 38) }, { SubSurRights: null, geometry: box(-107.95, 38) },
    { SubSurRights: 'All Minerals', geometry: box(-107, 38, 0.000001) }, // 0.01 square metre
  ]);
  const r = await syncMineralEstate('minerals_co')(db, client);
  assert.equal(r.status, 'ok');
  assert.equal(r.read, 7);
  assert.deepEqual(await stored('minerals_co'), [
    { code: '', class: 'undetermined', state: 'CO', n: 1, area: 0.0001 },
    { code: 'All Minerals', class: 'hardrock', state: 'CO', n: 1, area: 0.0002 },
    { code: 'Coal Only', class: 'not_hardrock', state: 'CO', n: 1, area: 0.0001 },
    { code: 'No Minerals', class: 'none', state: 'CO', n: 1, area: 0.0001 },
    { code: 'Other', class: 'undetermined', state: 'CO', n: 1, area: 0.0001 },
  ]);
});

test('large areas are cut into pieces of at most 256 corners', async () => {
  const circle = { type: 'Polygon', coordinates: [[...Array.from({ length: 1000 }, (_, i) => [
    -106 + Math.cos((i / 1000) * 2 * Math.PI), 39 + Math.sin((i / 1000) * 2 * Math.PI)]), [-105, 39]]] };
  await syncMineralEstate('minerals_co')(db, source([{ SubSurRights: 'All Minerals', geometry: circle }]));
  const [cut] = await rows('SELECT count(*)::int AS n, max(ST_NPoints(geom))::int AS corners, sum(ST_Area(geom)) AS area FROM land.mineral_estate');
  assert.ok(cut.n > 1 && cut.corners <= 256);
  assert.ok(Math.abs(cut.area - Math.PI) < 0.001);
});

test('the place decides the state: Oklahoma is left out, Oregon and Washington are told apart', async () => {
  const nm = await syncMineralEstate('minerals_nm')(db, source([
    { minown: 'A', geometry: box(-105, 35) }, { minown: 'T', geometry: box(-105, 36) }, { minown: 'A', geometry: box(-102, 35) },
    { minown: 'A', geometry: box(-103, 35) }, // in Oklahoma, touching the border
  ]));
  assert.match(nm.message, /Outside NM, left out: 2 areas/);
  assert.deepEqual((await stored('minerals_nm')).map((r) => [r.code, r.class, r.state, r.n]), [['A', 'hardrock', 'NM', 1], ['T', 'undetermined', 'NM', 1]]);

  const both = [['ALL', 45], ['ALL', 47], ['ACQ', 47], ['RST', 45], ['ATM ', 45], ['ALX', 45], ['WATER', 45], ['XOG', 45], ['S&G', 45]];
  await syncMineralEstate('minerals_or_wa')(db, source(both.map(([v, y], i) => ({ SUBSURFACE_RIGHTS: v, geometry: box(-122 + i * 0.2, y) }))));
  assert.deepEqual((await stored('minerals_or_wa')).filter((r) => r.code === 'ALL').map((r) => r.state), ['OR', 'WA']);
  assert.deepEqual(await classes('minerals_or_wa'), {
    ACQ: 'acquired', ALL: 'hardrock', ALX: 'undetermined', ATM: 'tribal', RST: 'undetermined', 'S&G': 'not_hardrock', WATER: 'none', XOG: 'hardrock',
  });
});

test('a source with nothing for one of its states stops', async () => {
  await assert.rejects(syncMineralEstate('minerals_or_wa')(db, source([{ SUBSURFACE_RIGHTS: 'ALL', geometry: box(-122, 45) }])), /nothing for WA/);
  assert.equal((await rows('SELECT 1 FROM land.mineral_estate')).length, 0);
});

test('Wyoming: shares of an interest are undetermined, exceptions keep the hardrock', async () => {
  await syncMineralEstate('minerals_wy')(db, source(lots('FEDMIN', ['All', '50% Interest', 'All Except Oil,Gas', 'Indian-All', 'Fissionable Materials', 'Locatable', 'None', 'Coal, 50% all other minerals'])
    .map((r, i) => ({ ...r, geometry: box(-108 + i * 0.2, 43) }))));
  assert.deepEqual(await classes('minerals_wy'), {
    All: 'hardrock', '50% Interest': 'undetermined', 'All Except Oil,Gas': 'hardrock', 'Indian-All': 'tribal',
    'Fissionable Materials': 'not_hardrock', Locatable: 'hardrock', None: 'none', 'Coal, 50% all other minerals': 'undetermined',
  });
});

test('Utah: the patent number tells acquired and tribal minerals apart', async () => {
  const cases = [
    [{ ALL_MIN: 'X', Patent_NR: 'Federal' }, 'ALL_MIN X', 'hardrock'],
    [{ ALL_MIN: 'X', Oil_Gas: 'X' }, 'ALL_MIN X', 'hardrock'],
    [{ ALL_MIN: 'X', Patent_NR: 'ACQ' }, 'ALL_MIN X / ACQ', 'acquired'],
    [{ ALL_MIN: 'X', Patent_NR: 'ACQ-FFMC' }, 'ALL_MIN X / ACQ', 'acquired'],
    [{ ALL_MIN: 'X', Serial_NR: 'ACQ' }, 'ALL_MIN X / ACQ', 'acquired'],
    [{ ALL_MIN: 'X', Patent_NR: 'AQC 1/2 MIN' }, 'ALL_MIN X / ACQ PART', 'acquired'],
    [{ ALL_MIN: 'X', Patent_NR: 'ACQ', Unknown_: 'X' }, 'ALL_MIN X / ACQ', 'acquired'],
    [{ ALL_MIN: 'X', Patent_NR: 'TrIbal' }, 'ALL_MIN X / TRIBAL', 'tribal'],
    [{ ALL_MIN: 'X', Patent_NR: 'RECON', Serial_NR: 'UTU 77266 01' }, 'ALL_MIN X / RECON', 'hardrock'],
    [{ ALL_MIN: 'X', Patent_NR: 'RECON' }, 'ALL_MIN X / RECON OLD', 'undetermined'],
    [{ ALL_MIN: 'X', Patent_NR: 'REON', Serial_NR: 'UTSL 062724 01' }, 'ALL_MIN X / RECON OLD', 'undetermined'],
    [{ ALL_MIN: 'X', Patent_NR: 'RECON 1/2 MIN' }, 'ALL_MIN X / RECON PART', 'undetermined'],
    [{ ALL_MIN: 'X', Patent_NR: 'WD', Admin: 'NPS' }, 'ALL_MIN X / WD', 'acquired'],
    [{ ALL_MIN: 'X', Patent_NR: 'Base Lands' }, 'ALL_MIN X / BASE LANDS', 'undetermined'],
    [{ ALL_MIN: 'X', Patent_NR: 'Federal', Admin: 'Tribal' }, 'ALL_MIN X / TRIBAL SURFACE', 'undetermined'],
    [{ ALL_MIN: 'X', Patent_NR: 'Tribal', Admin: 'Tribal' }, 'ALL_MIN X / TRIBAL', 'tribal'],
    [{ ALL_MIN: 'X', Patent_NR: 'QCD' }, 'ALL_MIN X / QCD', 'undetermined'],
    [{ ALL_MIN: 'X', Unknown_: 'X' }, 'ALL_MIN X / UNKNOWN', 'undetermined'],
    [{ ALL_MIN: 'X', Unknown_: '' }, 'ALL_MIN X', 'hardrock'],
    [{ ALL_MIN: 'I', Patent_NR: 'ACQ' }, 'ALL_MIN I', 'tribal'],
    [{ ALL_MIN: '', Coal: 'X' }, 'LEASABLE X', 'not_hardrock'],
    [{ Oil_Gas: 'I', Oil_Shale: 'I' }, 'LEASABLE I', 'tribal'],
    [{ Oil_Gas: 'I', Coal: 'X' }, 'LEASABLE X', 'not_hardrock'],
    [{ Unknown_: 'X', Oil_Gas: 'X' }, 'UNKNOWN', 'undetermined'],
    [{ Patent_NR: 'Federal' }, '', 'undetermined'],
  ];
  await syncMineralEstate('minerals_ut')(db, source(cases.map(([props], i) => ({ ...props, geometry: box(-113.95 + i * 0.2, 39) }))));
  const got = await rows('SELECT code, class, round((ST_XMin(geom) + 113.95) * 5)::int AS i FROM land.mineral_estate ORDER BY i');
  assert.equal(got.length, cases.length);
  cases.forEach(([props, code, cls], i) => assert.deepEqual([got[i].code, got[i].class], [code, cls], JSON.stringify(props)));
});

test('Montana: only hardrock rows are asked for, and both columns are read', async () => {
  const lot = (pd, acq, i, comment) => ({ PD_SUBSURFACE_RIGHTS: pd, ACQ_SUBSURFACE_RIGHTS: acq, COMMENT: comment, geometry: box(-110 + i * 0.2, 47) });
  const cases = [['ALL', null], ['ALL', 'NON'], ['NON', 'ALL'], ['ALL', 'ALL'], ['HRD', null], ['COL', 'XCO'], ['ALL', 'COL'], [null, 'ACQ'],
    ['XOG', 'RST'], ['XCO', 'NON', 'Recon'], ['XCO', 'NON', 'Rercon'], ['XGE', 'NON', 'Recon, research required'], ['XGG', 'NON', 'Uncertain Acq mineral title'],
    ['XSG', 'NON', 'All Min except Coal - D/C Coal'], ['HRD', 'ALL', 'Recon'], ['ACQ', 'RST', 'Recon'], ['XCO', 'NON', '50% ']];
  const client = source(cases.map(([pd, acq, comment], i) => lot(pd, acq, i, comment)), { edited: '2024-12-17', field: 'PD_SUBSURFACE_RIGHTS', domain: ['ALL', 'NON', 'NEW'] });
  const r = await syncMineralEstate('minerals_mt')(db, client);
  assert.match(client.wheres[0], /^PD_SUBSURFACE_RIGHTS IN \('ALL'.* OR ACQ_SUBSURFACE_RIGHTS IN/);
  assert.doesNotMatch(client.wheres[0], /'NON'|'UND'|'COL'/);
  assert.deepEqual(await classes('minerals_mt'), {
    'PD ALL': 'hardrock', 'ACQ ALL': 'acquired', 'PD ALL + ACQ ALL': 'undetermined', 'PD HRD': 'hardrock', 'ACQ XCO': 'acquired', 'ACQ ACQ': 'acquired',
    'PD XOG / ACQ RST': 'undetermined', 'PD XCO / RECON': 'undetermined', 'PD XCO / PART': 'undetermined', 'PD XGE / TITLE': 'undetermined', 'PD XGG / TITLE': 'undetermined',
    'PD XSG': 'hardrock', 'PD HRD + ACQ ALL': 'undetermined', 'PD ACQ': 'acquired',
  });
  assert.equal(r.status, 'warning');
  assert.match(r.message, /codes that are not read yet: NEW\./);
});

test('a code without a meaning is undetermined and named', async () => {
  const r = await syncMineralEstate('minerals_co')(db, source(lots('SubSurRights', ['All Minerals', 'Gold Only'])));
  assert.equal(r.status, 'warning');
  assert.match(r.message, /read as undetermined: Gold Only\./);
  assert.equal((await classes('minerals_co'))['Gold Only'], 'undetermined');
});

test('an incomplete or shrunken source changes nothing', async () => {
  const all = lots('SubSurRights', Array(20).fill('All Minerals'));
  const sync = (records, options) => syncMineralEstate('minerals_co')(db, source(records, options));
  await sync(all, { edited: '2026-01-01' });
  await assert.rejects(sync(all, { edited: '2026-02-01', vanished: 1 }), /could not be read/);
  await assert.rejects(sync(all, { edited: '2026-02-01', counted: 21 }), /listed only 20 of its 21/);
  await assert.rejects(sync(all.slice(0, 15), { edited: '2026-02-01' }), /more than/);
  await assert.rejects(sync([], { edited: '2026-02-01' }), /no records/);
  await assert.rejects(sync([...all.slice(1), { SubSurRights: 'All Minerals', geometry: null }], { edited: '2026-02-01' }), /have no shape/);
  assert.equal((await rows('SELECT 1 FROM land.mineral_estate')).length, 20);
  const [load] = await rows('SELECT layer_edited_at FROM land.mineral_load');
  assert.equal(load.layer_edited_at.toISOString().slice(0, 10), '2026-01-01');
});

test('a layer that was not edited is not read again, and the shrink check goes on working', async () => {
  const all = lots('SubSurRights', Array(20).fill('All Minerals'));
  const sync = (client) => syncMineralEstate('minerals_co')(db, client);
  await sync(source(all, { edited: '2026-01-01' }));
  await db.query("UPDATE land.mineral_load SET loaded_at = now() - interval '200 days'"); // age does not matter here
  const again = source(all, { edited: '2026-01-01' });
  const r = await sync(again);
  assert.deepEqual([again.reads, r.read, r.status], [0, 20, 'ok']);
  assert.match(r.message, /not changed this layer since 2026-01-01, so it was not read again/);
  await assert.rejects(sync(source(all.slice(0, 15), { edited: '2026-03-01' })), /more than/);

  const next = source([...all.slice(0, 19), { SubSurRights: 'No Minerals', geometry: box(-108, 40) }], { edited: '2026-03-01' });
  await sync(next);
  assert.equal(next.reads, 1);
  assert.deepEqual((await stored('minerals_co')).map((s) => [s.code, s.n]), [['All Minerals', 19], ['No Minerals', 1]]);
});

test('a layer without an edit date is read again after 30 days, or when its rows are gone', async () => {
  const sync = async () => {
    const client = source(lots('SubSurRights', ['All Minerals']));
    await syncMineralEstate('minerals_co')(db, client);
    return client.reads;
  };
  assert.equal(await sync(), 1);
  assert.equal(await sync(), 0);
  await db.query("UPDATE land.mineral_load SET loaded_at = now() - interval '31 days'");
  assert.equal(await sync(), 1);
  await db.query('DELETE FROM land.mineral_estate');
  assert.equal(await sync(), 1);
});

test('a changed meaning takes effect without reading the source again', async () => {
  const sync = () => syncMineralEstate('minerals_co')(db, source(lots('SubSurRights', ['All Minerals', 'Other'])));
  await sync();
  await db.query("UPDATE land.mineral_code SET class = 'hardrock', reviewed = true WHERE source_code = 'minerals_co' AND code = 'Other'");
  try {
    const r = await sync();
    assert.match(r.message, /New meanings of codes were applied to 1 pieces/);
    assert.equal((await classes('minerals_co')).Other, 'hardrock');
  } finally {
    await db.query("UPDATE land.mineral_code SET class = 'undetermined', reviewed = false WHERE source_code = 'minerals_co' AND code = 'Other'");
  }
});

test('each source replaces only its own rows', async () => {
  await syncMineralEstate('minerals_co')(db, source(lots('SubSurRights', ['All Minerals'])));
  await syncMineralEstate('minerals_nm')(db, source([{ minown: 'A', geometry: box(-105, 35) }]));
  assert.equal((await rows('SELECT 1 FROM land.mineral_estate')).length, 2);
});

test('a hole listed under the wrong part is still cut out, an island in a hole stays', async () => {
  const west = ring(-108, 38, 0.1);
  const east = ring(-107, 38, 0.1);
  const hole = ring(-106.98, 38.02, 0.06);
  const island = ring(-106.96, 38.04, 0.02);
  const wrong = { type: 'MultiPolygon', coordinates: [[west, hole], [east], [island]] };
  assert.deepEqual(holesInPlace(wrong).coordinates, [[west], [east, hole], [island]]);
  const right = { type: 'MultiPolygon', coordinates: [[west], [east, hole], [island]] };
  assert.deepEqual(holesInPlace(right), right);
  assert.equal(holesInPlace(null), null);
  const flat = { type: 'MultiPolygon', coordinates: [[west, [[-107, 38], [-107, 38], [-107, 38]]], [east]] };
  assert.deepEqual(holesInPlace(flat), flat); // no area, so it stays where it was

  await syncMineralEstate('minerals_co')(db, source([{ SubSurRights: 'All Minerals', geometry: wrong }]));
  assert.equal((await stored('minerals_co'))[0].area, 0.0168); // 0.01 + 0.01 - 0.0036 + 0.0004
});
