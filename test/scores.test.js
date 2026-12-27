// The mineral records, the two scores, and the Commodities page, against a
// scratch database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncMrds } = require('../src/sync/mrds');
const { syncAvailability, syncProspectivity } = require('../src/sync/scores');
const { syncCellMinerals } = require('../src/sync/cell-minerals');
const { createTiles } = require('../src/tiles');
const { LOCK_KEY } = require('../src/sync/run');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;
const T = 'NV210260N0480E0';
const S1 = T + 'SN010';
const S2 = T + 'SN020';
const box = (x, y, w, h = w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.1, (message ?? '') + ' ' + actual + ' is not ' + expected);

async function send(path, method = 'GET', body) {
  const reply = await fetch(base + path, {
    method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: reply.status, data: await reply.json() };
}

test.before(async () => {
  scratch = await createScratchDatabase('scores');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});

// Section 1 is half BLM (west) and half private; a wilderness covers its south half, a withdrawal
// its western quarter and one that spares metals all of it; claims lie on its SW and NE quarters.
// Section 2, to its east, is all Forest Service land.
test.beforeEach(async () => {
  await db.query(`TRUNCATE claims.claim, claims.claim_owner, claims.claim_placement, land.state, land.township, land.section, land.surface,
                  land.designation, land.withdrawal, geo.mrds, land.mineral_estate, app.cell_minerals, app.cell_land, app.cell_staking, app.cell_mrds, app.township_score_history, meta.sync_run CASCADE`);
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query("UPDATE app.commodity SET w_mrds = 0.6, w_staking = 0.4, mrds_full = 3");
  await db.query("UPDATE app.commodity SET mrds_aliases = '{Gold}', priority = 1 WHERE code = 'au'");
  await db.query(`INSERT INTO land.state VALUES ('NV', 'Nevada', ${box(-120, 35, 6, 7)}), ('UT', 'Utah', ${box(-114, 37, 5, 5)})`);
  await db.query(`INSERT INTO land.township VALUES ('${T}', 'NV', '26N 48E', ${box(-117, 39, 0.1)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom) VALUES
    ('${S1}', '${T}', 'NV', '01', 'SN', true, ${box(-117, 39, 0.01)}), ('${S2}', '${T}', 'NV', '02', 'SN', true, ${box(-116.99, 39, 0.01)})`);
  await db.query(`INSERT INTO land.surface (agency_code, admin_state, land_class, geom) VALUES
    ('BLM', 'NV', 'open', ${box(-117, 39, 0.005, 0.01)}), ('PVT', 'NV', 'private', ${box(-116.995, 39, 0.005, 0.01)}), ('USFS', 'NV', 'open', ${box(-116.99, 39, 0.01)})`);
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES
    ('wilderness', 'Quiet', 'BLM', 'blm_wilderness_wsa', true, ${box(-117, 39, 0.01, 0.005)}),
    ('wilderness_study_area', 'Maybe', 'BLM', 'blm_wsa', false, ${box(-117, 39, 0.01)})`);
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, mineral_segregation, first_seen, last_seen, geom) VALUES
    ('BLM', 'W1', '231201', 'Authorized', NULL, now(), now(), ${box(-117, 39, 0.0025, 0.01)}),
    ('BLM', 'W2', '231104', 'Authorized', 'CLSD-EXCP METALIFRUS MNG', now(), now(), ${box(-117, 39, 0.01)}),
    ('BLM', 'W3', '231201', 'Status Record', NULL, now(), now(), ${box(-117, 39, 0.02)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  for (const source of ['blm_claims_open', 'claims_on_grid', 'claim_owners', 'blm_withdrawals', 'usfs_withdrawals', 'blm_wilderness_wsa', 'blm_wsa', 'blm_monuments_nca', 'blm_acec', 'usfs_wilderness', 'usfs_designated', 'sattitla', 'usfs_rivers', 'blm_rivers', 'las_vegas_disposal', 'blm_sma', 'blm_plss', 'usgs_mrds']) {
    await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ($1, 'ok', now())", [source]);
  }
  await claim('C1', box(-117, 39, 0.005));
  await claim('C2', box(-116.995, 39.005, 0.005));
  await claim('SHUT', box(-116.99, 39, 0.01), { open: false });
});

async function claim(serial, geom, { open = true, days = 400, type = 'lode', tier } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen, geom)
     VALUES ($1, $2, 'Active', $3, 'NV', now() - $4 * interval '1 day', now(), now(), ${geom ?? 'NULL'})`,
    [serial, type, open, days]
  );
  if (tier) await db.query('INSERT INTO claims.claim_owner (serial_number, holders, tier) VALUES ($1, 1, $2)', [serial, tier]);
}
async function mineral(id, lon, lat, names, { district = false, twin = null } = {}) {
  await db.query('INSERT INTO geo.mrds (dep_id, site_name, state, is_district, duplicate_of, geom) VALUES ($1, $1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326))', [id, 'NV', district, twin, lon, lat]);
  for (const [i, name] of names.entries()) await db.query("INSERT INTO geo.mrds_commodity VALUES ($1, $2, $3, $3, 'Primary')", [id, i, name]);
}
const land = async (level, id) => (await rows('SELECT * FROM app.cell_land WHERE grid_level = $1 AND cell_id = $2', [level, id]))[0];

test('availability is open land under no closure and no open claim', async () => {
  await syncAvailability(db);
  const s1 = await land('section', S1);
  // Of the BLM half, the south is wilderness and claimed, and half of the north is withdrawn.
  near(s1.avail_metal, 12.5);
  near(s1.avail_nonmetal, 0);
  near(s1.open_share, 50);
  near(s1.private_share, 50);
  near(s1.designation_share, 50);
  near(s1.withdrawn_share, 25);
  near(s1.withdrawn_nonmetal_share, 100);
  near(s1.claimed_share, 50);
  // A closed claim, a Status Record and a neighbour's claims take nothing away.
  const s2 = await land('section', S2);
  near(s2.avail_metal, 100);
  near(s2.avail_nonmetal, 100);
  const township = await land('township', T);
  near(township.avail_metal, 1.125);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.cell_land'))[0].n, 3);

  // A claim placed on a section counts as all of it.
  await claim('P1', null);
  await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom)
                  VALUES ('P1', $1, '{NE}', 'listed_section', 'as_written', ${box(-116.985, 39.005, 0.005)})`, [S2]);
  await syncAvailability(db);
  near((await land('section', S2)).avail_metal, 0);
  near((await land('section', S2)).claimed_share, 100);
});

test('a closure that only grazes a cell does not hide the others', async () => {
  // As found in CA210150N0060W0SN230: closed as a whole, and a withdrawal touching it by a hair.
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('acec', 'Whole', 'BLM', 'blm_acec', true, ${box(-116.99, 39, 0.01)})`);
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, first_seen, last_seen, geom) VALUES
    ('BLM', 'W9', '231201', 'Authorized', now(), now(), ${box(-116.99, 38.99, 0.01, 0.010000000003)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  await syncAvailability(db);
  near((await land('section', S2)).avail_metal, 0);
  assert.equal((await rows('SELECT status FROM meta.sync_run ORDER BY id DESC LIMIT 1'))[0].status, 'ok');
});

test('a Forest Service withdrawal closes land like one of BLM', async () => {
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, first_seen, last_seen, geom) VALUES
    ('USFS', '1', 'USFS RECLAMATION', 'Authorized', now(), now(), ${box(-116.99, 39, 0.005, 0.01)}),
    ('USFS', '2', 'USFS COAL CLASSIFICATION', 'Authorized', now(), now(), ${box(-116.985, 39, 0.0025, 0.01)}),
    ('USFS', '3', 'USFS POWER', 'Authorized', now(), now(), ${box(-116.99, 39, 0.01)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  await syncAvailability(db);
  const s2 = await land('section', S2);
  near(s2.avail_metal, 50);
  near(s2.avail_nonmetal, 25);
});

// Federal minerals lie under all of section 1 and the west half of section 2.
const mapMinerals = async () => {
  await db.query("UPDATE land.township SET state = 'UT'");
  await db.query("UPDATE land.section SET state = 'UT'");
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('minerals_ut', 'ok', now())");
  await db.query(`INSERT INTO land.mineral_estate (source_code, state, code, class, geom) VALUES
    ('minerals_ut', 'UT', 'X', 'hardrock', ${box(-117, 39, 0.015, 0.01)}), ('minerals_ut', 'UT', 'A', 'acquired', ${box(-116.985, 39, 0.005, 0.01)})`);
};

test('private land over federal minerals is its own figure and never likely open', async () => {
  await assert.rejects(syncCellMinerals(db), /load the mineral ownership first/);
  await syncAvailability(db);
  const before = await rows('SELECT * FROM app.cell_land ORDER BY 1, 2');
  await mapMinerals();
  const r = await syncCellMinerals(db);
  assert.match(r.message, /^In UT: /);
  assert.ok(r.warnings.some((w) => /Mineral ownership of CO, /.test(w)), 'says which maps are missing');
  const cell = async (id) => (await rows("SELECT * FROM app.cell_minerals WHERE cell_id = $1", [id]))[0];
  const s1 = await cell(S1);
  // The private half: its south is wilderness, its north claimed.
  near(s1.split_share, 50);
  near(s1.split_metal, 0);
  near(s1.unshown_share, 0);
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'C2'");
  await syncCellMinerals(db);
  near((await cell(S1)).split_metal, 25);
  near((await cell(S1)).split_nonmetal, 0, 'closed except to metals');
  const s2 = await cell(S2);
  near(s2.split_share, 0);
  near(s2.unshown_share, 50, 'acquired minerals are not claimable');
  await syncAvailability(db);
  assert.equal((await land('section', S2)).avail_metal, before.find((x) => x.cell_id === S2).avail_metal, 'availability does not change');
});

test('a state whose minerals are not mapped has no figure, not a zero', async () => {
  await mapMinerals();
  await db.query("UPDATE land.section SET state = 'NV'");
  await syncCellMinerals(db);
  assert.deepEqual((await rows('SELECT cell_id FROM app.cell_minerals')).map((r) => r.cell_id), [T]);
});

test('availability waits until every source that closes ground was loaded', async () => {
  await db.query("DELETE FROM meta.sync_run WHERE source_code = 'blm_withdrawals'");
  await assert.rejects(syncAvailability(db), /Run first: npm run sync -- withdrawals$/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.cell_land'))[0].n, 0);
});

test('a failed availability run changes nothing', async () => {
  await syncAvailability(db);
  await db.query('ALTER TABLE land.withdrawal RENAME TO withdrawal_away');
  try {
    await assert.rejects(syncAvailability(db));
  } finally {
    await db.query('ALTER TABLE land.withdrawal_away RENAME TO withdrawal');
  }
  near((await land('section', S1)).avail_metal, 12.5);
  assert.equal((await rows('SELECT status FROM meta.sync_run ORDER BY id DESC LIMIT 1'))[0].status, 'failed');
});

test('prospectivity counts matching records and recent claims within 5 km of the edge', async () => {
  // East of section 1's edge at -116.99, 5 km is 0.0578 degrees here.
  await mineral('10000001', -116.99 + 0.0572, 39.005, ['Silver', 'Gold']);
  await mineral('10000002', -116.99 + 0.0585, 39.005, ['Gold']); // too far for section 1, near section 2
  await mineral('10000003', -116.95, 39.005, ['Gold'], { twin: '10000001' });
  await mineral('10000004', -116.95, 39.005, ['Copper'], { twin: '10000001' }); // its twin has no copper
  await mineral('60000005', -116.95, 39.005, ['Gold'], { district: true });
  await mineral('10000006', -116.95, 39.005, ['Gold, Refinery']);
  await mineral('10000007', -116.95, 39.005, ['Copper'], { twin: '10000001' }); // the same mine again
  await claim('N1', box(-116.96, 39, 0.005), { days: 10, tier: 'large' });
  await claim('N2', box(-116.96, 39, 0.005), { days: 10, tier: 'private' });
  await claim('N3', box(-116.96, 39, 0.005), { days: 10 }); // no holder known
  await claim('N4', box(-116.96, 39, 0.005), { days: 10, type: 'mill site', tier: 'large' });
  await claim('N5', box(-116.96, 39, 0.005), { days: 100, tier: 'large' });
  await claim('N6', box(-116.0, 39, 0.005), { days: 10, tier: 'large' });
  await syncProspectivity(db, null, { date: '2026-12-25' });

  const points = async (code, id) => (await rows('SELECT points, score FROM app.cell_mrds WHERE commodity_code = $1 AND cell_id = $2', [code, id]))[0];
  assert.equal((await points('au', S1)).points, 1);
  near((await points('au', S1)).score, 50); // ln 2 / ln 4
  assert.equal((await points('au', S2)).points, 2);
  assert.equal((await points('cu', S1)).points, 1);
  assert.equal(await points('f', S1), undefined);
  const staking = (await rows('SELECT claims, weighted, score FROM app.cell_staking WHERE cell_id = $1', [S1]))[0];
  assert.deepEqual([staking.claims, staking.weighted], [3, 4.5]);
  near(staking.score, (100 * Math.log(5.5)) / Math.log(101));
  // Each step writes its own part of the history.
  const history = () => rows("SELECT avail_metal, staking FROM app.township_score_history WHERE scored_on = '2026-12-25'");
  assert.deepEqual((await history()).map((r) => [r.avail_metal, r.staking > 0]), [[null, true]]);

  const place = (await send('/api/explorer/place?lon=-116.997&lat=39.003')).data;
  const au = place.scores.commodities.find((c) => c.code === 'au');
  near(au.prospectivity, 0.6 * 50 + 0.4 * staking.score);
  assert.equal(place.scores.land, null, 'availability has not been worked out');
  assert.deepEqual(place.minerals.map((m) => [m.commodity, m.id]), [['ag', '10000001'], ['au', '10000001'], ['cu', '10000004']]);
  assert.ok(Math.abs(place.minerals[0].km - 4.95) < 0.05);
});

test('prospectivity needs the mineral records, and says when an input failed', async () => {
  await assert.rejects(syncProspectivity(db), /sync -- mrds/);
  await mineral('10000001', -116.95, 39.005, ['Gold']);
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('blm_claims_open', 'failed', now())");
  await syncProspectivity(db);
  const run = (await rows("SELECT status, message FROM meta.sync_run WHERE source_code = 'cell_prospectivity' ORDER BY id DESC LIMIT 1"))[0];
  assert.equal(run.status, 'warning');
  assert.match(run.message, /failed; this uses the copy before it/);
});

test('ground to stake is strong evidence on ground likely open, and staking is only marked', async () => {
  for (const i of [1, 2, 3]) await mineral('1000000' + i, -116.985, 39.005, ['Gold', 'Fluorine-Fluorite']);
  await syncAvailability(db);
  await syncProspectivity(db);
  const good = () => rows('SELECT section_id, commodity_code AS code, evidence, open, doubtful, staked FROM app.section_ground ORDER BY 1, 2');
  const townships = () => rows('SELECT commodity_code AS code, sections, doubtful, staked FROM app.township_ground ORDER BY 1');
  assert.deepEqual(await good(), [
    { section_id: S2, code: 'au', evidence: 100, open: 100, doubtful: false, staked: false },
    { section_id: S2, code: 'f', evidence: 100, open: 100, doubtful: false, staked: false },
  ], 'section 1 has the evidence and is open for an eighth only');
  assert.deepEqual(await townships(), [{ code: 'au', sections: 1, doubtful: 0, staked: 0 }, { code: 'f', sections: 1, doubtful: 0, staked: 0 }]);

  // Section 2 closed except to metals: certain for gold, in doubt for fluorite. And a claim entered lately in section 1.
  await db.query(`UPDATE land.withdrawal SET geom = ${box(-117, 39, 0.02)} WHERE case_number = 'W2'`);
  await claim('NEW', box(-117, 39, 0.005), { days: 5 });
  await syncAvailability(db);
  await syncProspectivity(db);
  assert.deepEqual((await good()).map((g) => [g.code, g.doubtful, g.staked]), [['au', false, true], ['f', true, true]]);
  assert.deepEqual(await townships(), [{ code: 'au', sections: 1, doubtful: 0, staked: 1 }, { code: 'f', sections: 1, doubtful: 1, staked: 1 }]);
  const place = (await send('/api/explorer/place?lon=-116.985&lat=39.005')).data;
  assert.deepEqual(place.scores.commodities.map((c) => [c.code, c.ground]).filter(([, g]) => g),
    [['au', { open: 100, staked: true, doubtful: false }], ['f', { open: 100, staked: true, doubtful: true }]]);

  // Ground the grid holds twice counts once; a section of a township the grid does not hold counts where it lies.
  await db.query("INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom) SELECT 'TWICE', 'NOT-HELD', state, label, 'UP', is_surveyed, geom FROM land.section WHERE section_id = $1", [S2]);
  for (const table of ['cell_mrds', 'cell_land', 'cell_staking']) {
    await db.query(`INSERT INTO app.${table} SELECT (jsonb_populate_record(c, '{"cell_id": "TWICE"}')).* FROM app.${table} c WHERE grid_level = 'section' AND cell_id = $1`, [S2]);
  }
  const once = await townships();
  await db.query('SELECT app.rebuild_township_ground()');
  assert.equal((await good()).length, 4);
  assert.deepEqual(await townships(), once);
  // Two rebuilds at once wait for each other.
  const other = await pool.connect();
  try {
    await other.query('BEGIN');
    await other.query('SELECT app.rebuild_township_ground()');
    const second = db.query('SELECT app.rebuild_township_ground()');
    await new Promise((resolve) => setTimeout(resolve, 200));
    await other.query('COMMIT');
    await second;
  } finally { other.release(); }
  assert.deepEqual(await townships(), once);

  // The counts follow the decision on metals, and an edit of the names, without a sync.
  const doubt = (await rows("SELECT metals_doubt FROM app.commodity WHERE code = 'f'"))[0].metals_doubt;
  try {
    const before = (await rows('SELECT changed_at FROM app.score_state'))[0].changed_at;
    await db.query("UPDATE app.commodity SET is_metal = false, metals_doubt = NULL WHERE code = 'f'");
    assert.deepEqual((await townships()).map((t) => t.code), ['au']);
    assert.ok((await rows('SELECT changed_at FROM app.score_state'))[0].changed_at > before, 'the map is told');
  } finally {
    await db.query("UPDATE app.commodity SET is_metal = true, metals_doubt = $1 WHERE code = 'f'", [doubt]);
  }
  assert.deepEqual((await townships()).map((t) => t.code), ['au', 'f']);
  assert.equal((await send('/api/commodities/au', 'PUT', { mrdsPercent: 60, mrdsFull: 1000, aliases: ['Gold'] })).status, 200);
  assert.deepEqual((await townships()).map((t) => t.code), ['f']);
});

// Stands in for the USGS service.
const usgs = (points, commodities, { lost = 0 } = {}) => {
  const of = (url) => (/points/.test(url) ? points : commodities);
  return {
    findLayer: async (url, pattern) => (pattern.test('MRDS') ? 'points' : 'commodities'),
    count: async (url) => of(url).length,
    async readLayer(url, { onPage }) {
      const list = of(url).slice(0, of(url).length - lost);
      await onPage(list.map(({ geometry, ...properties }) => ({ properties, geometry: geometry ?? null })));
      return { expected: of(url).length, read: list.length, vanished: [] };
    },
  };
};
const site = (id, name, lon, lat, grade = 'C') => ({ DEP_ID: id, SITE_NAME: name, DEV_STAT: 'Producer', Grade: grade, URL: 'https://example.org/' + id, geometry: { type: 'Point', coordinates: [lon, lat] } });
const holdsOne = (id, name, line = 1) => ({ Record_ID: id, Line: line, Commodity_name: name, Commodity_code: name.slice(0, 2), Importance: 'Primary' });

test('the MRDS sync keeps the covered states and their border, and marks repeats and districts', async () => {
  const points = [
    site('10000001', 'Preble Mine', -116.95, 39.05, 'D'), site('10000002', 'PREBLE MINE.', -116.951, 39.05, 'A'),
    site('10000003', 'Unnamed Prospect', -116.95, 39.05), site('10000004', 'Unnamed Prospect', -116.95, 39.05),
    site('10000005', 'Gold Prospect', -116.95, 39.05), site('10000006', 'Gold Prospect', -116.95, 39.05),
    site('10000012', 'Preble', -116.9505, 39.05), site('10000013', 'Lost Cave Prospect', -116.95, 39.02), site('10000014', 'Lost Cave Mine', -116.953, 39.02), // 260 m apart
    site('10000015', 'Unidentified Adit', -116.95, 39.05), site('10000016', 'Unidentified Adit', -116.95, 39.05),
    site('10000007', 'Preble Mine', -116.8, 39.05), // too far to be the same
    site('60000008', 'Preble Mine', -116.95, 39.05), site('10000009', 'Over the border', -113.98, 39.05), site('10000010', 'Far away', -112, 39.05),
    { ...site('10000011', 'Nowhere', 0, 0), geometry: null },
  ];
  await syncMrds(db, usgs(points, [holdsOne('10000001', 'Gold'), holdsOne('10000001', 'Gold', 2), holdsOne('10000001', 'Silver', 3), holdsOne('10000010', 'Gold')]));
  const kept = await rows('SELECT dep_id, state, is_district, duplicate_of FROM geo.mrds ORDER BY dep_id');
  assert.deepEqual(kept.map((r) => r.dep_id), ['10000001', '10000002', '10000003', '10000004', '10000005', '10000006', '10000007', '10000009', '10000012', '10000013', '10000014', '10000015', '10000016', '60000008']);
  assert.deepEqual(kept.filter((r) => r.duplicate_of).map((r) => [r.dep_id, r.duplicate_of]), [['10000001', '10000002'], ['10000012', '10000002']]);
  assert.deepEqual(kept.filter((r) => r.is_district).map((r) => r.dep_id), ['60000008']);
  assert.equal(kept.find((r) => r.dep_id === '10000009').state, 'UT');
  assert.deepEqual((await rows('SELECT dep_id, name FROM geo.mrds_commodity ORDER BY name')).map((r) => r.name), ['Gold', 'Silver']);

  await assert.rejects(syncMrds(db, usgs(points, [holdsOne('10000001', 'Gold')], { lost: 1 })), /Nothing was changed/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM geo.mrds'))[0].n, 14);
});

test('the Commodities page edits weights, names and order, and the map follows', async () => {
  await mineral('10000001', -116.95, 39.005, ['Gold']);
  await mineral('10000002', -116.95, 39.005, ['Silver']);
  await syncProspectivity(db);
  const tiles = createTiles(pool, { checkMs: 0 });
  await tiles.get('states', 0, 0, 0);
  const before = tiles.version;
  const score = async () => (await rows("SELECT points, score FROM app.cell_mrds WHERE commodity_code = 'au' AND cell_id = $1", [S1]))[0];
  assert.equal((await score()).points, 1);

  const page = (await send('/api/commodities')).data;
  assert.deepEqual([page.commodities[0].code, page.commodities[0].records, page.names.length], ['au', 1, 2]);
  const good = { mrdsPercent: 70, mrdsFull: 3, aliases: ['Gold'] };
  assert.deepEqual((await send('/api/commodities/au', 'PUT', good)).data, { code: 'au', rescored: false });
  assert.deepEqual((await rows("SELECT w_mrds::float8 AS m, w_staking::float8 AS s FROM app.commodity WHERE code = 'au'"))[0], { m: 0.7, s: 0.3 });
  await tiles.get('states', 0, 0, 0);
  assert.notEqual(tiles.version, before, 'kept tiles are dropped');

  assert.equal((await send('/api/commodities/au', 'PUT', { ...good, aliases: ['Gold', ' Silver '] })).data.rescored, true);
  assert.equal((await score()).points, 2);

  for (const wrong of [{ mrdsPercent: 101 }, { mrdsPercent: 50.5 }, { mrdsFull: 0 }, { aliases: [] }, { aliases: ['Goold'] }, { aliases: 'Gold' }]) {
    assert.equal((await send('/api/commodities/au', 'PUT', { ...good, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await send('/api/commodities/zz', 'PUT', good)).status, 404);

  assert.equal((await send('/api/commodities/order', 'PUT', { codes: ['f', 'au', 'ag', 'cu', 'ree'] })).status, 200);
  assert.deepEqual((await send('/api/commodities')).data.commodities.map((c) => c.code), ['f', 'au', 'ag', 'cu', 'ree']);
  assert.equal((await send('/api/commodities/order', 'PUT', { codes: ['f', 'au'] })).status, 400);
  assert.equal((await send('/api/commodities/order', 'PUT', { codes: ['f', 'f', 'ag', 'cu', 'ree'] })).status, 400);
  assert.equal((await tiles.get('states', 0, 0, 0, () => true, 'another')).length > 0, true);
  await send('/api/commodities/order', 'PUT', { codes: ['au', 'ag', 'cu', 'ree', 'f'] });

  // Adding and removing.
  await mineral('10000003', -116.95, 39.005, ['Tungsten', 'Coal']);
  let now = (await send('/api/commodities')).data;
  assert.deepEqual(now.offered.map((m) => [m.code, m.records, m.isCritical, m.holding, m.returns]), [['coal', 1, false, 'lease', false], ['w', 1, true, 'claim', false]], 'only what the records name');
  assert.deepEqual(now.commodities.map((c) => c.isCritical), [false, true, true, true, true]);
  assert.equal((await send('/api/commodities', 'POST', { code: 'sn' })).status, 409, 'nothing to score it by');
  assert.equal((await send('/api/commodities', 'POST', { code: 'nope' })).status, 404);
  assert.equal((await send('/api/commodities', 'POST', {})).status, 400);
  assert.equal((await send('/api/commodities', 'POST', { code: 'au' })).status, 409);
  assert.equal((await send('/api/commodities', 'POST', { code: 'w' })).status, 201);
  assert.equal((await rows("SELECT points FROM app.cell_mrds WHERE commodity_code = 'w' AND cell_id = $1", [S1]))[0].points, 1, 'scored at once');
  const codes = async (path) => (await send(path)).data.commodities.map((c) => c.code);
  assert.deepEqual(await codes('/api/explorer'), ['au', 'ag', 'cu', 'ree', 'f', 'w']);
  assert.equal((await send('/api/commodities', 'POST', { code: 'coal' })).status, 201);
  await db.query("UPDATE app.cell_mrds SET score = 100 WHERE commodity_code IN ('w', 'coal')");
  assert.equal((await rows("SELECT count(*)::int AS n FROM app.section_ground WHERE commodity_code = 'coal'"))[0].n, 0, 'leased: no ground to stake');
  assert.ok(!(await codes('/api/falling-open/setup')).includes('coal'));
  assert.match((await send('/api/candidates', 'POST', { name: 'Coal', commodity: 'coal', cells: ['x'] })).data.error, /leased from BLM/);

  assert.equal((await send('/api/commodities/w', 'DELETE')).status, 200);
  assert.equal((await send('/api/commodities/w', 'DELETE')).status, 404);
  assert.equal((await send('/api/commodities/w', 'PUT', { ...good, aliases: ['Tungsten'] })).status, 404);
  assert.deepEqual(await codes('/api/explorer'), ['au', 'ag', 'cu', 'ree', 'f', 'coal']);
  await db.query("INSERT INTO app.candidate (name, commodity_code, acres, geom) VALUES ('Kept', 'w', 0, ST_GeomFromText('MULTIPOLYGON EMPTY', 4326))");
  assert.deepEqual((await send('/api/explorer')).data.commodities.map((c) => [c.code, c.followed]).at(-1), ['w', false], 'shown for its candidate');
  assert.ok(!(await codes('/api/commodities')).includes('w'));
  assert.deepEqual((await send('/api/commodities', 'POST', { code: 'w' })).data, { code: 'w', name: 'Tungsten', returned: true });
  await db.query('DELETE FROM app.candidate');
  for (const code of ['w', 'coal']) await send('/api/commodities/' + code, 'DELETE');

  await db.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  assert.equal((await send('/api/commodities/au', 'PUT', good)).status, 409);
  await db.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
});

test('a record that is only shown never counts, nor hides one that does', async () => {
  await mineral('10', -116.995, 39.005, ['Gold']);
  await mineral('11', -116.995, 39.005, ['Gold'], { twin: '10' });
  await db.query("UPDATE geo.mrds_commodity SET counts = false, why_not = 'placer' WHERE dep_id = '10'");
  await syncProspectivity(db);
  const points = async () => (await rows("SELECT points FROM app.cell_mrds WHERE cell_id = $1 AND commodity_code = 'au'", [S1]))[0]?.points ?? 0;
  assert.equal(await points(), 1, 'the repeat counts in its place');
  let place = (await send('/api/explorer/place?lon=-116.997&lat=39.003')).data;
  assert.deepEqual(place.minerals.map((m) => [m.id, m.whyNot]), [['11', null]], 'not shown as uncounted where the mine counts');
  assert.equal((await send('/api/commodities')).data.commodities.find((c) => c.code === 'au').records, 1);
  await db.query("UPDATE geo.mrds_commodity SET counts = false, why_not = 'placer'");
  await syncProspectivity(db);
  assert.equal(await points(), 0);
  place = (await send('/api/explorer/place?lon=-116.997&lat=39.003')).data;
  assert.deepEqual(place.minerals.map((m) => m.id), ['10'], 'shown once');
});

test('Falling open ranks townships by prospectivity, or by number of claims', async () => {
  const other = 'NV210270N0480E0';
  await db.query(`INSERT INTO land.township VALUES ('${other}', 'NV', '27N 48E', ${box(-117, 39.5, 0.1)})`);
  await mineral('10000001', -116.95, 39.55, ['Gold']);
  await mineral('10000002', -116.95, 39.05, ['Silver']);
  await syncAvailability(db);
  await syncProspectivity(db);
  await db.query('TRUNCATE claims.closed_claim');
  for (const [serial, plss] of [['K1', T], ['K2', T], ['K3', other]]) {
    await db.query(
      `INSERT INTO claims.closed_claim (serial_number, geo_state, claim_type, closed_about, closed_basis, plss_id, is_listed, first_seen, last_seen)
       VALUES ($1, 'NV', 'lode', now()::date - 5, 'blm_modified', $2, true, now(), now())`,
      [serial, plss]
    );
  }
  const top = async (q) => (await send('/api/falling-open?' + q)).data.top.map((t) => [t.plss_id, t.n, t.prospectivity]);
  assert.deepEqual(await top(''), [[other, 1, 30], [T, 2, 0]]);
  assert.deepEqual(await top('rank=ag'), [[T, 2, 30], [other, 1, 0]]);
  assert.deepEqual(await top('rank=claims'), [[T, 2, null], [other, 1, null]]);
  assert.equal((await send('/api/falling-open?rank=lead')).status, 400);
  const township = (await send('/api/falling-open/township/' + T + '?rank=ag')).data;
  assert.deepEqual(township.scores, { name: 'Silver', prospectivity: 30, points: 1, availability: 1, holdingNote: null, metalsDoubt: null, metalsOnly: null });
  const fluorite = (await send('/api/falling-open/township/' + T + '?rank=f')).data.scores;
  const land = (await rows("SELECT avail_metal AS metal, avail_nonmetal AS nonmetal FROM app.cell_land WHERE grid_level = 'township' AND cell_id = $1", [T]))[0];
  assert.deepEqual([fluorite.availability, fluorite.metalsOnly, /nonmetallic/.test(fluorite.metalsDoubt)], [Math.round(land.metal), Math.round(land.metal - land.nonmetal), true]);
  assert.equal((await send('/api/falling-open/township/' + T + '?rank=claims')).data.scores, null);
});
