// The claimants that BLM's Alaska and New Mexico offices publish, against a scratch database that is dropped afterwards.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncClaimants } = require('../src/sync/claimants');
const { createScratchDatabase } = require('./helpers/scratch-database');

const LOCATED = Date.UTC(2014, 11, 3, 9); // midnight in Alaska
const ak = (serial, name, over = {}) => ({ OBJECTID: 1, CSE_NR: serial, CUST_NM: name, Location_Date: LOCATED, ...over });
const nm = (serial, name) => ({ OBJECTID: 1, CLAIM_SER_NUM: serial, CLAIMANT_NAME: name });
const listed = (serial, name) => ({ OBJECTID: 1, Serial_Number: serial, Claimant: name, Customer_Id: name === 'XXXXXXXXXX' ? name : '77', LocDate: LOCATED, MTRS: '23 0100S 0100E 001', Subdivision: 'NE' });

// Stands in for the ArcGIS client.
const layer = (rows) => ({
  asked: null,
  async findLayer(url) { return url + '/1'; },
  async readLayer(url, options) {
    this.asked = { url, fields: options.fields, returnGeometry: options.returnGeometry };
    await options.onStart(rows.length);
    await options.onPage(rows.map((properties) => ({ properties, geometry: null })));
    return { expected: rows.length, read: rows.length, vanished: [] };
  },
});

let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('blm_claimants');
  db = await connect({ database: scratch.name });
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(async () => {
  await db.query('TRUNCATE claims.claim, claims.claim_holder, claims.claim_section, claims.claimant, meta.sync_run CASCADE');
  for (const s of ['AK1', 'AK2', 'AK3', 'AK4', 'NM1', 'NM2', 'NM3', 'NM4']) {
    await db.query("INSERT INTO claims.claim (serial_number, disposition, is_open, first_seen, last_seen) VALUES ($1, 'Active', true, '2026-12-31', '2026-12-31')", [s]);
  }
});

const sync = (source, rows, date = '2027-01-01') => syncClaimants(source)(db, layer(rows), { date });
const holders = async () => (await db.query(
  `SELECT h.serial_number AS s, a.name_raw AS name, a.name_norm AS norm, a.is_masked AS masked, h.source_code AS src, h.location_date::text AS located
     FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id WHERE h.is_current ORDER BY 1, 2`)).rows;
const names = async () => (await holders()).map((h) => [h.s, h.masked ? '(private)' : h.name]);

test('Alaska gives the claimant and the location date of active claims', async () => {
  const client = layer([ak('AK1', 'COEUR ALASKA INC ATTN LAND DEPARTMENT'), ak('AK2', 'GPG Alaska Resources Inc', { Location_Date: null }),
    ak('AK3', 'ALYU MINING CORPORATION', { Location_Date: Date.UTC(1900, 0, 1, 9) }), ak('AK9', 'GONE MINES INC')]);
  const result = await syncClaimants('blm_names_ak')(db, client, { date: '2027-01-01' });
  assert.match(client.asked.url, /BLM_AK_Federal_Mining_Claims\/FeatureServer\/0$/);
  assert.deepEqual(client.asked.fields, ['CSE_NR', 'CUST_NM', 'Location_Date']);
  assert.equal(client.asked.returnGeometry, false);
  assert.deepEqual((await holders()).map((h) => [h.s, h.name, h.norm, h.located, h.src]), [
    ['AK1', 'COEUR ALASKA INC', 'COEUR ALASKA', '2014-12-03', 'blm_names_ak'],
    ['AK2', 'GPG Alaska Resources Inc', 'GPG ALASKA RESOURCES', null, 'blm_names_ak'],
    ['AK3', 'ALYU MINING CORPORATION', 'ALYU MINING', null, 'blm_names_ak'],
  ]);
  assert.match(result.message, /^4 claims, of which 3 are active and named by no listing\. They have 3 holders\./);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM claims.claim_section')).rows[0].n, 0);
  // What is not used leaves no claimant behind.
  assert.equal((await db.query("SELECT count(*)::int AS n FROM claims.claimant WHERE name_raw LIKE 'GONE%'")).rows[0].n, 0);
});

test('people are kept as Private Individuals, organisations by name', async () => {
  await sync('claims_nm', [listed('NM4', 'CHAGDUD LING')]);
  await sync('blm_names_nm', [nm('NM1', 'HERNANDEZ MANUEL ET AL'), nm('NM2', 'HYDRO RESOURCES CORP ET AL'), nm('NM3', 'CHAGDUD LING  ')]);
  await sync('blm_names_ak', [ak('AK1', 'RICHARD L HUDSON'), ak('AK2', 'SMITH, JOHN & SMITH, MARY'), ak('AK3', 'D.T. Mining L.L.C.'), ak('AK4', 'GOLD, JANE')]);
  assert.deepEqual(await names(), [
    ['AK1', '(private)'], ['AK2', '(private)'], ['AK3', 'D.T. Mining L.L.C.'], ['AK4', '(private)'],
    ['NM1', '(private)'], ['NM2', 'HYDRO RESOURCES CORP'], ['NM3', 'CHAGDUD LING'], ['NM4', 'CHAGDUD LING'],
  ]);
  const kept = (await db.query('SELECT name_raw FROM claims.claimant')).rows.map((r) => r.name_raw).join();
  assert.ok(!/HUDSON|SMITH|HERNANDEZ|JANE/.test(kept), kept);
});

test('a person written after the company is left out', async () => {
  await sync('blm_names_ak', [ak('AK1', 'AMM LLC DUNN RANDY A'), ak('AK2', 'HOPE MINING CO JOHNSON A P'), ak('AK3', 'GOLD INC DOLPHIN'), ak('AK4', 'MINING COMPANY OF THE NORTH INC')]);
  await sync('blm_names_nm', [nm('NM1', 'LIMITED GOLD FIELDS CO WEST LLC')]);
  assert.deepEqual((await names()).map((n) => n[1]), ['AMM LLC', 'HOPE MINING CO', 'GOLD INC DOLPHIN', 'MINING COMPANY OF THE NORTH INC', 'LIMITED GOLD FIELDS CO WEST LLC']);
});

test('a claim that the listing names is left to the listing, and goes to it once it does', async () => {
  await sync('claims_nm', [listed('NM1', 'XXXXXXXXXX'), listed('NM2', 'TECK AMERICAN INC')]);
  const blm = [nm('NM1', 'BACA MINES INC'), nm('NM2', 'TECK AMERICAN INCORPORATED'), nm('NM3', 'NOVACORE EXPLORATION')];
  await sync('blm_names_nm', blm);
  assert.deepEqual(await names(), [['NM1', '(private)'], ['NM2', 'TECK AMERICAN INC'], ['NM3', 'NOVACORE EXPLORATION']]);
  // The listing catches up: one holder is left, the listing's, and nothing stops because BLM's layer adds less.
  await sync('claims_nm', [listed('NM1', 'XXXXXXXXXX'), listed('NM2', 'TECK AMERICAN INC'), listed('NM3', 'NOVACORE EXPLORATION INC')], '2027-01-08');
  const result = await sync('blm_names_nm', blm, '2027-01-08');
  assert.equal(result.closed, 1);
  assert.deepEqual((await holders()).map((h) => [h.s, h.name, h.src]), [
    ['NM1', 'XXXXXXXXXX', 'claims_nm'], ['NM2', 'TECK AMERICAN INC', 'claims_nm'], ['NM3', 'NOVACORE EXPLORATION INC', 'claims_nm']]);
});

test('a private claim of BLM goes to the listing too, with its dates', async () => {
  await sync('blm_names_nm', [nm('NM1', 'BACA GERALD')]);
  await sync('claims_nm', [listed('NM1', 'XXXXXXXXXX')], '2027-01-08');
  const result = await sync('blm_names_nm', [nm('NM1', 'BACA GERALD')], '2027-01-08');
  assert.equal(result.closed, 0);
  assert.deepEqual((await holders()).map((h) => [h.src, h.masked, h.located]), [['claims_nm', true, '2014-12-03']]);
});

test('an organisation is known by the records of March 2025', async () => {
  await db.query("INSERT INTO claims.past_party (name_norm, name) VALUES ('CHAGDUD LHUNDRUB LING', 'CHAGDUD LHUNDRUB LING')");
  await sync('blm_names_nm', [nm('NM1', 'CHAGDUD LHUNDRUB LING'), nm('NM2', 'BACA GERALD')]);
  assert.deepEqual(await names(), [['NM1', 'CHAGDUD LHUNDRUB LING'], ['NM2', '(private)']]);
});

test('a claim that closed keeps its last holder, no longer current', async () => {
  const rows = [ak('AK1', 'ALYU MINING CORPORATION'), ak('AK2', 'ALYU MINING CORPORATION')];
  await sync('blm_names_ak', rows);
  await db.query("UPDATE claims.claim SET is_open = false, closed_seen = '2027-01-08' WHERE serial_number = 'AK1'");
  await sync('blm_names_ak', rows, '2027-01-08');
  assert.deepEqual((await db.query('SELECT serial_number AS s, is_current AS cur FROM claims.claim_holder ORDER BY 1')).rows, [{ s: 'AK1', cur: false }, { s: 'AK2', cur: true }]);
});

test('a layer whose names came back empty, or that lost its rows, changes nothing', async () => {
  const rows = ['AK1', 'AK2', 'AK3', 'AK4'].map((s) => ak(s, 'ALYU MINING CORPORATION'));
  await sync('blm_names_ak', rows);
  const before = await holders();
  await assert.rejects(sync('blm_names_ak', rows.map((r, i) => (i < 1 ? { ...r, CUST_NM: ' ' } : r)), '2027-01-08'), /only 3 of 4 claims have a claimant/);
  await assert.rejects(sync('blm_names_ak', rows.slice(1), '2027-01-08'), /more than 10% fewer/);
  await assert.rejects(sync('blm_names_ak', [], '2027-01-08'), /returned no rows/);
  assert.deepEqual(await holders(), before);
});

test('a guess ends when BLM names the holder', async () => {
  await db.query("INSERT INTO claims.claimant (id, name_raw, name_norm, customer_id) VALUES (900, 'GUESSED INC', 'GUESSED', '1')");
  await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen, inferred_method, inferred_support, inferred_compared) VALUES ('AK1', 900, 'inferred', 'claims_inferred', '2026-12-31', '2026-12-31', 'name_stem', 2, 2)");
  await sync('blm_names_ak', [ak('AK1', 'ALYU MINING CORPORATION')]);
  assert.deepEqual(await names(), [['AK1', 'ALYU MINING CORPORATION']]);
});
