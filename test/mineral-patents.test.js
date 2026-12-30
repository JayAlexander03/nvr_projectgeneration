// Federal minerals worked out from land patents, against a scratch database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncMineralEstate } = require('../src/sync/mineral-estate');
const { CASES } = require('../src/sync/mineral-patents');
const { createScratchDatabase } = require('./helpers/scratch-database');

const box = (x, y, w = 0.01, h = 0.01) => ({ type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] });
const patent = (serial, geometry, type = '251104', QLTY = '0: aliquot') => ({ LEG_CSE_NR: serial, CSE_TYPE_NR: type, QLTY, geometry });
const record = (serial, rights, type = '251104') => ({ LEGACY_SERIAL_NUMBER: serial, BLM_Product_Code: type, US_RIGHTS: rights });
const KEPT = 'ALL MINERALS;DITCHES OR CANALS';

// Stands in for the ArcGIS client: BLM's outlines of patents and of sales, and the records of what was kept.
const source = ({ patents, records, sales = [{ CSE_TYPE_NR: '272011', geometry: box(-115, 36) }], lost = 0 }) => {
  const rowsOf = (url, where) => (url !== CASES ? records : /272011/.test(where) ? sales : patents);
  const asked = [];
  return {
    asked,
    describe: async () => ({ fields: [] }),
    describeIds: async () => ({ idField: 'OBJECTID' }),
    count: async (url, where) => rowsOf(url, where).length,
    async readLayer(url, { where, onPage }) {
      asked.push([url, where]);
      const features = rowsOf(url, where).map(({ geometry = null, ...properties }, i) => ({ properties: { OBJECTID: i + 1, ...properties }, geometry }));
      const read = url === CASES ? features : features.slice(0, features.length - lost);
      if (read.length > 0) await onPage(read);
      return { expected: features.length, read: read.length, vanished: Array(features.length - read.length).fill(0) };
    },
  };
};

let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('patents');
  db = await connect({ database: scratch.name });
  await db.query('DELETE FROM land.state');
  await db.query("INSERT INTO land.state (code, name, geom) VALUES ('NV', 'NV', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326)))");
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(() => db.query('TRUNCATE land.mineral_estate, land.mineral_load, meta.sync_run CASCADE'));
const stored = async () => (await db.query('SELECT code, class, round(sum(ST_Area(geom))::numeric, 6)::float AS area FROM land.mineral_estate GROUP BY 1, 2 ORDER BY 1')).rows;
const sync = (client) => syncMineralEstate('minerals_nv')(db, client);

test('only patents that kept all minerals are stored, by the serial number of both sources', async () => {
  const client = source({
    patents: [patent('NVCC  0016062', box(-117, 39)), patent('NVN 1', box(-117, 39.1), '222001'), patent('NVN 2', box(-117, 39.2), '222001'),
      patent('NVN 3', box(-117, 39.3)), patent('NVN 4', box(-117, 39.4)), patent('NVN 9', box(-117, 39.5))],
    records: [record('NVCC 0016062', KEPT), record('NVCC 0016062', KEPT), record('NVN  1', KEPT, '222001'), record('NVN 2', 'NONE', '222001'),
      record('NVN 3', 'OIL & GAS'), record('NVN 4', KEPT), record('NVN 4', 'DITCHES OR CANALS')],
  });
  const r = await sync(client);
  assert.deepEqual(await stored(), [
    { code: 'COMPLEX', class: 'undetermined', area: 0.0001 }, { code: 'EXCHANGE', class: 'hardrock', area: 0.0001 }, { code: 'HOMESTEAD', class: 'hardrock', area: 0.0001 },
  ]);
  assert.match(r.message, /From 3 patents that kept all minerals\. Sales of minerals cut out: 1\./);
  assert.ok(client.asked.some(([url, where]) => url !== CASES && /DOCUMENT_CATEGORY = 'PATENT'/.test(where)), 'other deeds can mean minerals the government bought');
});

test('an outline BLM placed only roughly, and ground whose minerals were sold, are undetermined', async () => {
  await sync(source({
    patents: [patent('A', box(-117, 39)), patent('B', box(-117, 39.1), '251104', '8.3: whole sections')],
    records: [record('A', KEPT), record('B', KEPT)],
    sales: [{ CSE_TYPE_NR: '272011', geometry: box(-117, 39, 0.005, 0.01) }, { CSE_TYPE_NR: '272011', geometry: box(-117, 39, 0.005, 0.005) }],
  }));
  assert.deepEqual(await stored(), [
    { code: 'HOMESTEAD', class: 'hardrock', area: 0.00005 }, { code: 'ROUGH', class: 'undetermined', area: 0.0001 }, { code: 'SOLD', class: 'undetermined', area: 0.00005 },
  ]);
});

test('records cut short, without a reservation or without outlines leave the stored rows', async () => {
  const good = { patents: [patent('A', box(-117, 39)), patent('B', box(-117, 39.1)), patent('C', box(-117, 39.2))], records: [record('A', KEPT), record('B', KEPT), record('C', KEPT)] };
  await sync(source(good));
  await db.query("UPDATE land.mineral_load SET loaded_at = now() - interval '40 days'"); // read again
  await assert.rejects(sync(source({ ...good, lost: 1 })), /1 of 3 listed records could not be read/);
  await assert.rejects(sync(source({ ...good, records: good.records.map((r) => ({ ...r, US_RIGHTS: 'NONE' })) })), /no patent that kept all minerals/);
  await assert.rejects(sync(source({ ...good, records: good.records.map((r, i) => (i ? { ...r, LEGACY_SERIAL_NUMBER: 'X' + i } : r)) })), /only 1 patents that kept all minerals, more than/);
  await assert.rejects(sync(source({ ...good, patents: good.patents.slice(0, 2), records: good.records.slice(0, 2) })), /the source has 2 records/);
  await assert.rejects(sync(source({ ...good, sales: [{ CSE_TYPE_NR: '272011' }] })), /only 0 sales of minerals/);
  assert.equal((await stored())[0].area, 0.0003);
});
