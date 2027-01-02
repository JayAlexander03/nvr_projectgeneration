// Map tiles and what the Explorer page is told, against a scratch database.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { createTiles, LAYERS } = require('../src/tiles');
const { readPlace, readClaim, findClaims, readSetup } = require('../src/explorer');
const { findPlaces } = require('../src/find-place');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let pool;
let server;
let base;
const sync = { running: false, lastError: null, start: () => true };

test.before(async () => {
  scratch = await createScratchDatabase('explorer');
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  if (pool) await pool.end();
  await scratch.drop();
});

const box = (x, y, w, h = w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
// The tile holding a point.
const tileAt = (lon, lat, z) => {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return [z, Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
};
const finishSync = () => pool.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('blm_claims_open', 'ok', now())");

// One section of 0.01 degrees at (-117, 39): its west half BLM, its east half
// private, a wilderness over its south half, three withdrawals and four claims.
test.beforeEach(async () => {
  await pool.query(`TRUNCATE claims.claim, claims.claim_holder, claims.claimant, claims.claim_placement, claims.township_claims,
                    land.state, land.township, land.section, land.surface, land.designation, land.withdrawal, meta.sync_run CASCADE`);
  await pool.query(`INSERT INTO land.state VALUES ('NV', 'Nevada', ${box(-120, 35, 6, 7)})`);
  await pool.query(`INSERT INTO land.township VALUES ('NV210260N0480E0', 'NV', '26N 48E', ${box(-117, 39, 0.1)})`);
  await pool.query(`INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom) VALUES
    ('NV210260N0480E0SN010', 'NV210260N0480E0', 'NV', '01', 'SN', true, ${box(-117, 39, 0.01)}),
    ('NV210260N0480E0SN020', 'NV210260N0480E0', 'NV', '02', 'SN', true, ${box(-116.99, 39, 0.01)})`);
  await pool.query(`INSERT INTO land.surface (agency_code, admin_state, land_class, geom) VALUES
    ('BLM', 'NV', 'open', ${box(-117, 39, 0.005, 0.01)}), ('PVT', 'NV', 'private', ${box(-116.995, 39, 0.005, 0.01)}),
    ('NPS', 'NV', 'excluded', ${box(-116.99, 39, 0.01)})`);
  await pool.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES
    ('wilderness', 'Quiet Wilderness', 'BLM', 'blm_wilderness_wsa', true, ${box(-117, 39, 0.01, 0.005)}),
    ('wilderness_study_area', 'Maybe', 'BLM', 'blm_wsa', false, ${box(-117, 39.005, 0.01, 0.005)})`);
  await pool.query(`INSERT INTO land.withdrawal (agency, case_number, case_name, product_code, disposition, mineral_segregation,
                                                 first_seen, last_seen, geom) VALUES
    ('BLM', 'W1', 'Reservoir', '231201', 'Authorized', NULL, now(), now(), ${box(-117, 39, 0.0025, 0.01)}),
    ('BLM', 'W2', 'Spring', '231104', 'Authorized', 'CLSD-EXCP METALIFRUS MNG', now(), now(), ${box(-117, 39, 0.01)}),
    ('BLM', 'W3', NULL, '231201', 'Status Record', NULL, now(), now(), ${box(-117, 39, 0.01)}),
    ('BLM', 'W4', 'No shape', '231201', 'Authorized', NULL, now(), now(), NULL),
    ('BLM', 'W5', 'In force, open', '231125', 'Authorized', 'NONE', now(), now(), ${box(-117, 39, 0.01)}),
    ('BLM', 'W6', 'Open by its field', '231125', 'Authorized', 'GEOTHERMAL', now(), now(), ${box(-117, 39, 0.01)}),
    ('BLM', 'W7', 'May close, no shape', '234400', 'Authorized', 'NONE', now(), now(), NULL)`);
  await pool.query("UPDATE land.withdrawal SET acres = 50, land_description = 'NV 21 0260N 0480E 001 1 ALL' WHERE case_number = 'W7'");
  await pool.query("UPDATE land.withdrawal SET acres = 900, land_description = 'NV 21 0250N 0480E 001 1 ALL|NV 21 0260N 0480E 036 1 ALL | NV 21 0260N 0480E 002 A NE' WHERE case_number = 'W4'");
  await pool.query("UPDATE land.withdrawal SET outline_from = 'Order 1' WHERE case_number = 'W2'");
  await pool.query('SELECT land.apply_withdrawal_rules()');
  await pool.query(`INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, first_seen, last_seen, geom) VALUES
    ('NV1', 'GOLD BAR 1', 'lode', 'Active', true, 'NV', now(), now(), ${box(-117, 39, 0.005)}),
    ('NV2', 'GOLD BAR 2', 'lode', 'Active', true, 'NV', now(), now(), ${box(-116.995, 39.005, 0.005)}),
    ('NV3', 'GOLD_BAR 3', 'lode', 'Active', true, 'NV', now(), now(), NULL),
    ('NV4', 'SHUT', 'placer', 'Closed', false, 'NV', now(), now(), ${box(-117, 39, 0.005)}),
    ('NV5', 'NEXT DOOR', 'lode', 'Active', true, 'NV', now(), now(), ${box(-116.99, 39, 0.005)}),
    ('NV6', 'NOWHERE', 'lode', 'Active', true, 'NV', now(), now(), NULL)`);
  await pool.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom)
                    VALUES ('NV3', 'NV210260N0480E0SN010', '{NE}', 'listed_section', 'plain_number', ${box(-116.995, 39.005, 0.005)})`);
  await pool.query(`INSERT INTO claims.township_claims VALUES ('NV210260N0480E0', 4, 1)`);
  await pool.query(`INSERT INTO claims.claimant (id, name_raw, name_norm, customer_id, is_masked) VALUES
    (1, 'BAR MINING LLC', 'BAR MINING', '7', false), (2, 'XXXXXXXXXX', 'XXXXXXXXXX', NULL, true)`);
  await pool.query(`INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, location_date, first_seen, last_seen,
                                                     inferred_method, inferred_support, inferred_compared) VALUES
    ('NV1', 1, 'source', 'claims_nv', '2020-03-01', now(), now(), NULL, NULL, NULL),
    ('NV1', 2, 'source', 'claims_nv', '2020-03-01', now(), now(), NULL, NULL, NULL),
    ('NV3', 1, 'inferred', 'claims_inferred', NULL, now(), now(), 'name_stem', 2, 2)`);
  await pool.query('TRUNCATE geo.mrds CASCADE');
  await pool.query("INSERT INTO geo.mrds (dep_id, site_name, geom) VALUES ('10000001', 'Bar Mine', ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326))");
  await pool.query("INSERT INTO geo.mrds_commodity VALUES ('10000001', 1, 'Gold', 'AU', 'Primary')");
  await finishSync();
});

// An area whose own law may close it, over the whole section.
const doubtfulArea = () => pool.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, law, plat_note, geom) VALUES
  ('other', 'Game Refuge', 'USFS', 'usfs_designated', false, 'Law 3', 'A court may.', ${box(-117, 39, 0.01)})`);

// Section 1 has evidence of fluorite and free ground for 12 claims, open only if fluorite counts as a metal; section 2 is partly claimed.
async function goodGround() {
  const id = 'NV210260N0480E0SN0';
  await pool.query("INSERT INTO app.section_evidence VALUES ($1, 'f', 65)", [id + '10']);
  await pool.query(`INSERT INTO app.section_open SELECT section_id, CASE WHEN label = '01' THEN 'free' ELSE 'partly' END, 'NV', 250, 0, 250, geom, NULL FROM land.section`);
  await pool.query('INSERT INTO app.section_target VALUES ($1, $2, $3), ($4, $5, $6)', [id + '10', 'free', { l_f: 2, r_f: 12, c90: 4, q90: 24 }, id + '20', 'partly', { c90: 4, q90: 3 }]);
  await pool.query("INSERT INTO app.open_manager SELECT section_id, part, 'BLM', 'NV', 1, NULL FROM app.section_open");
  await pool.query("INSERT INTO app.township_open VALUES ('NV210260N0480E0', 'BLM', 40, 0)");
  await pool.query(`INSERT INTO app.named_area (kind, status, name, label, acres, at, geom) VALUES ('acec', 'closed', 'Quiet', E'Quiet\\nACEC', 200000, ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326), ${box(-117, 39, 0.01)})`);
  await pool.query('INSERT INTO app.township_target VALUES ($1, $2)', ['NV210260N0480E0', { t_f_2: 12, n_f_2: 1, a_f: 2, t_c90_4: 24, n_c90_4: 2 }]);
}
const noGround = () => pool.query('TRUNCATE app.section_evidence, app.section_open, app.section_target, app.township_target, app.open_manager, app.township_open, app.named_area');

test('serves a tile for every layer, cut from the stored shapes', async () => {
  await doubtfulArea();
  await pool.query(`INSERT INTO land.mineral_estate (source_code, state, code, class, geom) VALUES ('minerals_ut', 'UT', 'X', 'hardrock', ${box(-117, 39, 0.01)})`);
  await pool.query("INSERT INTO geo.deposit (id, name, has_resource, category, geom) VALUES (1, 'D', true, 'CM resources', ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326))");
  await pool.query("INSERT INTO geo.deposit_mineral VALUES (1, 'cu')");
  await pool.query("INSERT INTO geo.sample (sample_key, medium, cu, cu_rank, geom) VALUES ('t', 'soil', 40, 80, ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326))");
  await pool.query("INSERT INTO geo.assay (source_code, number, medium, place, geom) VALUES ('assays_or', 't', 'rock', 'section', ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326))");
  await pool.query("INSERT INTO geo.assay_value (assay_id, mineral_code, kind, ppm) SELECT id, 'au', 'value', 2 FROM geo.assay");
  await pool.query("INSERT INTO geo.report (id, source_code, title, minerals, geom) VALUES (1, 'reports_nv', 'R', '{au}', ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326))");
  await pool.query(`INSERT INTO geo.potential (source_code, mineral_code, what, rank, geom) VALUES ('potential_ut', 'silica', 'Silica', 'high', ${box(-117, 39, 0.01)})`);
  await pool.query("INSERT INTO geo.survey_place (source_code, kind, name, geom) VALUES ('cores_az', 'core', 'C', ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326))");
  await pool.query(`INSERT INTO geo.district (source_code, name, low_confidence, geom) VALUES ('districts_az', 'D', false, ${box(-117, 39, 0.01)})`);
  await pool.query(`INSERT INTO claims.operation (serial_number, kind, is_listed, first_seen, last_seen, geom) VALUES ('O1', 'plan', true, now(), now(), ${box(-117, 39, 0.01)})`);
  await pool.query(`INSERT INTO app.staking_group (days, kind, name, serials, inferred, newest, oldest, middle, geom)
                    VALUES (90, 'unknown', 'SPR', '{NV1}', 0, '2026-12-01', '2026-12-01', ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326), ${box(-117, 39, 0.01)})`);
  await pool.query("INSERT INTO geo.rock_unit VALUES ('Ds', 'Rock', 'Devonian', NULL, '08', '#b399eb')");
  await pool.query("INSERT INTO geo.rock_map VALUES ('map22', 'Nevada', NULL)");
  await pool.query(`INSERT INTO geo.rock (unit, map_id, geom) VALUES ('Ds', 'map22', ${box(-117, 39, 0.01)})`);
  await pool.query(`INSERT INTO geo.rock_far VALUES (6, 'Ds', 1, ${box(-117, 39, 0.5)})`);
  const crack = 'ST_SetSRID(ST_MakeLine(ST_MakePoint(-117, 39), ST_MakePoint(-116.9, 39.1)), 4326)';
  await pool.query(`INSERT INTO geo.fault (kind, is_thrust, trace, map_id, geom) VALUES ('fault', false, 'seen', 'map22', ST_Multi(${crack}))`);
  await pool.query(`INSERT INTO geo.fault_far VALUES (false, 'seen', 90, ${crack})`);
  await pool.query(`INSERT INTO geo.young_fault (name, trace, geom) VALUES ('Y', 'seen', ST_Multi(${crack}))`);
  await pool.query(`INSERT INTO app.past_cell VALUES ('X', 1, '2020-01-01', NULL, ${box(-117, 39, 0.01)})`);
  await pool.query("INSERT INTO app.past_township SELECT plss_id, '{1,1,1,1}', '{0,0,0,0}', '2020-01-01', NULL FROM land.township");
  await pool.query(`INSERT INTO claims.closed_claim (serial_number, geo_state, claim_type, closed_about, closed_basis, is_listed, first_seen, last_seen, open_share, geom)
                    VALUES ('C1', 'NV', 'lode', now()::date - 5, 'blm_modified', true, now(), now(), 0, ST_Multi(${box(-117, 39, 0.01)}))`);
  await pool.query(`INSERT INTO geo.mine_waste (id, source_code, kind, type, state, acres, geom, at, ground) VALUES ('w', 'waste_shapes', 'dump', 'Mine Dump', 'NV', 5, ${box(-117, 39, 0.01)}, ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326), 'free')`);
  await goodGround();
  const middle = Object.values((await pool.query('SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (SELECT ST_PointOnSurface(geom) AS p FROM land.township LIMIT 1) t')).rows[0]);
  for (const [name, layer] of Object.entries(LAYERS)) {
    const z = Math.max(layer.minzoom, Math.min(12, layer.maxzoom ?? 12));
    // The name of a township stands in its middle.
    const [, x, y] = tileAt(...(name === 'township-names' ? middle : [-116.997, 39.003]), z);
    const reply = await fetch(`${base}/tiles/${name}/${z}/${x}/${y}.pbf`);
    assert.equal(reply.status, 200, name);
    assert.equal(reply.headers.get('content-type'), 'application/vnd.mapbox-vector-tile', name);
    const tile = Buffer.from(await reply.arrayBuffer());
    assert.ok(tile.includes(Buffer.from(name)), name + ' names its layer');
  }
  await pool.query('TRUNCATE land.mineral_estate, geo.sample, geo.assay, geo.assay_value, geo.report, geo.potential, geo.survey_place, geo.district, claims.operation, app.staking_group, geo.rock, geo.rock_far, geo.rock_unit, geo.rock_map, geo.fault, geo.fault_far, geo.young_fault, app.past_cell, app.past_township CASCADE');
  await noGround();
  const [z, x, y] = tileAt(-116.997, 39.003, 12);
  const claims = Buffer.from(await (await fetch(`${base}/tiles/claims/${z}/${x}/${y}.pbf`)).arrayBuffer());
  assert.ok(claims.includes(Buffer.from('GOLD BAR 1')));
  assert.ok(!claims.includes(Buffer.from('SHUT')), 'closed claims are left out');
  const withdrawals = Buffer.from(await (await fetch(`${base}/tiles/withdrawals/${z}/${x}/${y}.pbf`)).arrayBuffer());
  assert.ok(withdrawals.includes(Buffer.from('W1')) && withdrawals.includes(Buffer.from('W2')));
  assert.ok(!withdrawals.includes(Buffer.from('W3')), 'a Status Record does not close land');
  const open = Buffer.from(await (await fetch(`${base}/tiles/open-withdrawals/${z}/${x}/${y}.pbf`)).arrayBuffer());
  assert.ok(open.includes(Buffer.from('W6')) && !['W1', 'W3', 'W5'].some((name) => open.includes(Buffer.from(name))));
  const doubted = Buffer.from(await (await fetch(`${base}/tiles/plat-check/${z}/${x}/${y}.pbf`)).arrayBuffer());
  const drawn = Buffer.from(await (await fetch(`${base}/tiles/designations/${z}/${x}/${y}.pbf`)).arrayBuffer());
  assert.ok(doubted.includes(Buffer.from('Game Refuge')) && drawn.includes(Buffer.from('Quiet Wilderness')) && !drawn.includes(Buffer.from('Game Refuge')), 'a doubt is drawn as a warning, not as a designation');
  assert.ok(doubted.includes(Buffer.from('W5')) && !['W1', 'W2', 'W3', 'W6'].some((name) => doubted.includes(Buffer.from(name))));
});

test('answers with nothing where a layer has nothing, and refuses what is not a tile', async () => {
  const status = async (path) => (await fetch(base + '/tiles/' + path)).status;
  const [z, x, y] = tileAt(-100, 45, 12);
  assert.equal(await status(`claims/${z}/${x}/${y}.pbf`), 204);
  assert.equal(await status('claims/9/0/0.pbf'), 204, 'below the zoom the layer starts at');
  assert.equal(await status('claim-density/10/0/0.pbf'), 204, 'above the zoom the layer ends at');
  assert.equal(await status('nothing/5/1/1.pbf'), 404);
  assert.equal(await status('claims/5/32/1.pbf'), 404);
  assert.equal(await status('claims/5/1/-1.pbf'), 404);
  assert.equal(await status('claims/x/1/1.pbf'), 404);
  assert.equal(await status("claims/5/1/1'--.pbf"), 404);
});

test('keeps a tile until a later sync has finished', async () => {
  const tiles = createTiles(pool, { checkMs: 0 });
  const at = tileAt(-116.997, 39.003, 12);
  const first = await tiles.get('claims', ...at);
  await pool.query("UPDATE claims.claim SET claim_name = 'RENAMED' WHERE serial_number = 'NV1'");
  assert.equal(await tiles.get('claims', ...at), first, 'the kept tile is served');
  await finishSync();
  const next = await tiles.get('claims', ...at);
  assert.ok(next.includes(Buffer.from('RENAMED')));
  assert.equal((await tiles.get('claims', ...at, () => false)), next, 'a kept tile needs no turn');

  // A reader who has gone by the time its turn comes costs no query.
  // One who joins the same tile and is still there gets it.
  const shared = createTiles(pool, { checkMs: 60000, concurrent: 1 });
  const other = tileAt(-100, 45, 12);
  await shared.get('states', 0, 0, 0); // reads the data version, so the next calls keep their order
  const [, gone, stayed] = await Promise.all([
    shared.get('townships', ...other), // holds the only turn
    shared.get('sections', ...at, () => false),
    shared.get('sections', ...at, () => true),
  ]);
  assert.ok(stayed.length > 0 && gone === stayed);

  const idle = createTiles(pool, { checkMs: 0 });
  assert.equal((await idle.get('sections', ...at, () => false)).length, 0);
  assert.equal(idle.cachedBytes, 0);
});

test('reports what lies on the section clicked', async () => {
  await doubtfulArea();
  await doubtfulArea(); // Overlapping parts of one area count once.
  await pool.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, plat_note, geom)
    SELECT 'acquired_land', 'Bought', 'USFS', 'usfs_acquired', false, 'Acquired.', geom FROM land.designation WHERE name = 'Quiet Wilderness'`);
  const place = await (await fetch(base + '/api/explorer/place?lon=-116.997&lat=39.003')).json();
  assert.equal(place.section.section_id, 'NV210260N0480E0SN010');
  assert.equal(place.section.township, 'T26N R48E');
  assert.equal(place.state.code, 'NV');
  const shares = (list, key) => list.map((r) => [r[key], Math.round(r.share * 100)]);
  // The neighbouring section's park and claim only touch this one.
  assert.deepEqual(shares(place.surface, 'agency_code').sort(), [['BLM', 50], ['PVT', 50]]);
  assert.deepEqual(place.designations.map((d) => [d.name, d.closes_land, Math.round(d.share * 100)]),
    [['Quiet Wilderness', true, 50], ['Maybe', false, 50]]);
  assert.deepEqual(place.withdrawals.map((w) => [w.case_number, w.effect, w.effect_basis, w.reviewed, Math.round(w.share * 100)]), [
    ['W1', 'closes', 'type', false, 25],
    ['W2', 'closes_nonmetallic', 'segregation', false, 100],
  ]);
  assert.equal(place.withdrawals[0].type_name, 'Reclamation');
  assert.deepEqual(place.withdrawals.map((w) => w.outline_from), [null, 'Order 1']);
  assert.deepEqual(place.platChecks.map((w) => [w.case_number, w.plat_note.slice(0, 22)]), [['W5', 'BLM records no closure'], ['Game Refuge', 'A court may.']]);
  assert.ok(place.platChecks[1].share <= 0.5, 'only what no closure takes, and overlaps once; what is closed altogether is not listed');
  assert.deepEqual([place.openWithdrawals.count, place.openWithdrawals.statusRecords], [2, 1]);
  assert.equal(place.openWithdrawals.first.find((w) => w.case_number === 'W3').reviewed, true);
  // Named for this township by its land description, with no outline to draw.
  assert.deepEqual(place.shapelessWithdrawals.map((w) => [w.case_number, w.effect, w.acres, w.sections, w.type_name]), [['W4', 'closes', 900, ['002', '036'], 'Reclamation'], ['W7', 'open', 50, ['001'], place.shapelessWithdrawals[1].type_name]]);
  assert.deepEqual(place.shapelessWithdrawals.map((w) => w.plat_effect), [null, 'closes'], 'open, but listed with its warning');
  assert.deepEqual(place.claims.map((c) => [c.serial_number, c.at_point, Math.round(c.share * 100)]), [['NV1', true, 25], ['NV2', false, 25]]);
  assert.deepEqual(place.claims[0].holders, [
    { name: 'BAR MINING LLC', masked: false, inferred: false, confirmed: false, byOwner: false, companyId: null, company: null, norm: 'BAR MINING' },
    { name: 'Private Individuals', masked: true, inferred: false, confirmed: false, byOwner: false, companyId: null, company: null, norm: null },
  ]);
  assert.equal(place.claims[0].location_date, '2020-03-01');
  assert.deepEqual(place.placedClaims.map((c) => [c.serial_number, c.quarters, c.basis, c.reading, c.holders[0].inferred]),
    [['NV3', ['NE'], 'listed_section', 'plain_number', true]]);
});

test('reports on the quarter section clicked, where the section has regular quarters', async () => {
  const id = 'NV210990N0990E0SN010';
  // A section 1,609 m square at 39 north, near no other, with one claim BLM draws as its NE quarter, reaching 15 m into the NW.
  const [w, s, x, y] = [-117.6, 39.4, 0.018721, 0.014473];
  const poly = (x0, y0, x1, y1) => `ST_Multi(ST_MakeEnvelope(${w + x0 * x}, ${s + y0 * y}, ${w + x1 * x}, ${s + y1 * y}, 4326))`;
  try {
    await pool.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('${id}', 'NV210990N0990E0', 'NV', '1', ${poly(0, 0, 1, 1)})`);
    await pool.query(`INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, acres, geo_state, first_seen, last_seen, geom)
      VALUES ('NVQ1', 'Q 1', 'lode', 'ACTIVE', true, 20.66, 'NV', now(), now(), ${poly(0.49, 0.5, 1, 1)})`);
    const read = async (dx, dy, part) => (await fetch(base + '/api/explorer/place?lon=' + (w + dx * x) + '&lat=' + (s + dy * y) + (part ? '&part=' + part : ''))).json();
    const [ne, nw, whole] = [await read(0.7, 0.8, 'quarter'), await read(0.2, 0.8, 'quarter'), await read(0.2, 0.8)];
    assert.deepEqual([ne.quarter.name, nw.quarter.name, whole.quarter, whole.section.hasQuarters], ['NE', 'NW', null, true]);
    assert.ok(Math.abs(ne.quarter.acres - 160) < 2, String(ne.quarter.acres));
    assert.deepEqual([ne.claims.map((c) => c.serial_number), nw.claims, whole.claims.length], [['NVQ1'], [], 1], 'a sliver over the line does not count');
    assert.deepEqual([ne.quarter.claimsOfSection, nw.quarter.claimsOfSection, Math.round(ne.quarter.claimed)], [1, 1, 100], 'but the section is said to have a claim');
    // A wilderness on the east half reaches 100 m into the NW quarter: 7 acres, yet no sliver. Metals only: nothing is left for the others.
    await pool.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) SELECT kind, 'Strip', agency, source_code, true, ${poly(0.44, 0.65, 1, 1)} FROM land.designation WHERE closes_land LIMIT 1`);
    await pool.query(`INSERT INTO app.section_open VALUES ('${id}', 'free', 'NV', 300, 0, 300, ${poly(0, 0, 0.44, 1)}, NULL)`);
    const again = await read(0.2, 0.8, 'quarter');
    assert.deepEqual(again.designations.map((d) => d.name), ['Strip']);
    if (again.ranked) assert.deepEqual(again.ranked.parts.map((p) => [p.part, Math.round(p.acres) > 100, p.acresNonMetal]), [['free', true, 0]]);
    // The section of the other tests is no square mile: whole, whatever is asked.
    const odd = await (await fetch(base + '/api/explorer/place?lon=-116.997&lat=39.003&part=quarter')).json();
    assert.deepEqual([odd.quarter, odd.section.hasQuarters], [null, false]);
    assert.equal((await (await fetch(base + '/api/explorer/place?lon=-100&lat=45&part=quarter')).json()).section, null);
  } finally {
    await pool.query("DELETE FROM land.designation WHERE name = 'Strip'");
    await pool.query('DELETE FROM app.section_open WHERE section_id = $1', [id]);
    await pool.query("DELETE FROM claims.claim WHERE serial_number = 'NVQ1'");
    await pool.query('DELETE FROM land.section WHERE section_id = $1', [id]);
  }
});

test('the report lists claims that name the section and are drawn elsewhere', async () => {
  const read = async () => (await fetch(base + '/api/explorer/place?lon=-116.997&lat=39.003')).json();
  const before = await read();
  assert.deepEqual(before.namedClaims, []);
  await pool.query(`INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, first_seen, last_seen, geom) VALUES ('NVAWAY', 'AWAY 1', 'lode', 'Active', true, 'NV', now(), now(), ${box(-116.5, 39, 0.005, 0.005)})`);
  try {
    await pool.query("INSERT INTO claims.claim_named_section VALUES ('NVAWAY', $1, 4200)", [before.section.section_id]);
    const after = await read();
    assert.deepEqual(after.namedClaims.map((n) => [n.serial_number, n.claim_name, n.metres, n.holders.length]), [['NVAWAY', 'AWAY 1', 4200, 0]]);
    assert.deepEqual([after.claims, after.ranked], [before.claims, before.ranked], 'nothing else changes');
  } finally {
    await pool.query("DELETE FROM claims.claim WHERE serial_number = 'NVAWAY'");
    await pool.query("DELETE FROM claims.claim_named_section WHERE serial_number = 'NVAWAY'");
  }
});

test('reports mineral ownership and geochemistry beside the scores', async () => {
  const read = async () => (await fetch(base + '/api/explorer/place?lon=-116.997&lat=39.003')).json();
  let place = await read();
  assert.deepEqual(place.estate, { mapped: false, byPatents: false, classes: [], under: null });
  assert.deepEqual([place.geochem.figures, place.geochem.samples.au], [[], undefined]);

  await pool.query("UPDATE land.section SET state = 'UT'");
  await pool.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('minerals_ut', 'ok', now())");
  await pool.query(`INSERT INTO land.mineral_estate (source_code, state, code, class, geom) VALUES ('minerals_ut', 'UT', 'X', 'hardrock', ${box(-117, 39, 0.005, 0.01)})`);
  await pool.query("INSERT INTO app.cell_minerals VALUES ('section', 'NV210260N0480E0SN010', 50, 25, 10, 0)");
  await pool.query("INSERT INTO app.township_geochem VALUES ('NV210260N0480E0', 'au', 7, 81, 20), ('NV210260N0480E0', 'cu', 2, NULL, 0)");
  await pool.query(`INSERT INTO geo.sample (sample_key, medium, au, au_rank, f, f_rank, more_than, corner_only, geom) VALUES
    ('a', 'sediment', 0.02, 91, 1200, 88, '{f}', false, ST_SetSRID(ST_MakePoint(-116.997, 39.003), 4326)),
    ('b', 'rock', -10, NULL, NULL, NULL, '{}', false, ST_SetSRID(ST_MakePoint(-116.997, 39.004), 4326)),
    ('c', 'soil', 5, 99, NULL, NULL, '{}', true, ST_SetSRID(ST_MakePoint(-116.997, 39.004), 4326)),
    ('d', 'soil', 5, 99, NULL, NULL, '{}', false, ST_SetSRID(ST_MakePoint(-116, 39.004), 4326))`);
  await finishSync();
  const { version } = await readSetup(pool);
  place = await read();
  assert.equal(place.estate.mapped, true);
  assert.deepEqual(place.estate.classes.map((x) => [x.class, Math.round(x.share * 100)]), [['hardrock', 50]]);
  assert.deepEqual(place.estate.under, { split: 50, metal: 25, nonMetal: 10, unshown: 0 });
  assert.deepEqual(place.geochem.figures.map((x) => [x.code, x.sites, x.score]).sort(), [['au', 7, 81], ['cu', 2, null]]);
  // A value that says nothing, a sample placed only on a map corner and one far away are left out.
  assert.deepEqual([place.geochem.samples.au.total, place.geochem.samples.au.strongest.map((x) => [x.medium, x.place])], [1, [['sediment', 91]]]);
  assert.deepEqual(place.geochem.samples.f.strongest[0].values, [{ element: 'f', ppm: 1200, more: true }]);
  const tile = async (name, z) => { const [, x, y] = tileAt(-116.997, 39.003, z); return Buffer.from(await (await fetch(`${base}/tiles/${name}/${z}/${x}/${y}.pbf?v=${version}`)).arrayBuffer()); };
  await goodGround();
  let t = await tile('township-target', 9);
  assert.ok(t.includes('t_f_2') && t.includes('t_c90_4') && !t.includes('t_au'));
  t = await tile('section-target', 12);
  assert.ok(t.includes('l_f') && t.includes('r_f') && t.includes('partly') && t.includes('metal') && !t.includes('l_au'));
  assert.ok((await tile('section-evidence', 12)).includes('a_f'));
  assert.equal((await readSetup(pool)).ranked.built, false);
  await pool.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('cell_targets', 'ok', now())");
  const { ranked, lands } = await readSetup(pool);
  assert.deepEqual(lands, { built: true, statuses: ['closed'], opened: [] });
  // Zoomed in, a name is written on every tile the area fills.
  for (const z of [5, 9, 11, 14]) assert.ok((await tile('area-names', z)).includes('Quiet\nACEC'), 'zoom ' + z);
  assert.deepEqual([ranked.built, ranked.found, ranked.periods, ranked.least], [true, [], [30, 90, 180, 365], 20], 'room for 12 claims is less than the 20 the map asks for');
  await pool.query("UPDATE meta.setting SET value = '12' WHERE key = 'target_min_claims'");
  assert.deepEqual((await readSetup(pool)).ranked.found, [{ code: 'f', sections: 1, ranks: { 1: 0, 2: 1, 3: 0 } }]);
  await pool.query("UPDATE meta.setting SET value = '20' WHERE key = 'target_min_claims'");
  place = await read();
  assert.deepEqual(place.ranked.evidence.f, { rank: 2, record: true, deposit: false, geochem: true, samples: ['rock'], records: ['producer'] });
  assert.deepEqual(place.ranked.parts.map((p) => [p.part, p.acres, p.acresNonMetal, p.found.r_f]), [['free', 250, 0, 12]]);
  await noGround();
  await finishSync();
  const [z, x, y] = tileAt(-116.997, 39.003, 12);
  const empty = await fetch(`${base}/tiles/section-target/${z}/${x}/${y}.pbf?v=${(await readSetup(pool)).version}`);
  assert.equal(empty.status, 204, 'nothing where there is none');
  const townships = await tile('township-scores', 10);
  assert.ok(townships.includes('g_au') && !townships.includes('g_cu'), 'too few samples is not a figure');
  assert.ok((await tile('section-scores', 12)).includes('s_metal'));
  assert.ok((await tile('mineral-estate', 12)).includes('hardrock'));
  assert.ok((await tile('samples', 12)).includes('r_au'));
  await pool.query('TRUNCATE land.mineral_estate, app.cell_minerals, app.township_geochem, geo.sample');
});

test('of closed claims, only the ground that is likely open is striped', async () => {
  const at = (x, w) => box(-117.5 + x, 38.5, w); // apart from the claims of the other tests
  await pool.query(`INSERT INTO claims.closed_claim (serial_number, geo_state, claim_type, closed_about, closed_basis, is_listed, first_seen, last_seen, open_share, geom)
                    VALUES ('S1', 'NV', 'lode', now()::date - 5, 'blm_modified', true, now(), now(), 0, ST_Multi(${at(0, 0.004)})), ('S2', 'NV', 'lode', now()::date - 5, 'blm_modified', true, now(), now(), 0, ST_Multi(${at(0.1, 0.004)}))`);
  await pool.query(`INSERT INTO app.past_cell VALUES ('S', 1, '2020-01-01', NULL, ${at(0, 0.004)}), ('T', 1, '2020-01-01', NULL, ${at(0.1, 0.004)})`);
  // Open to metals from 0.002 on, to the rest from 0.003 on. No open ground at the second claim.
  await pool.query(`INSERT INTO app.section_open VALUES ('S', 'partly', 'NV', 100, 50, 640, ${at(0.002, 0.01)}, ${at(0.003, 0.01)})`);
  for (const name of ['falling-open', 'past-open']) {
    const { rows } = await pool.query(`WITH tile AS (SELECT ST_MakeEnvelope(-117.6, 38.4, -117.3, 38.6, 4326) AS box)
      SELECT holds, part, round(((ST_XMin(geom) + 117.5) * 1000)::numeric, 1)::float8 AS west, round(((ST_XMax(geom) + 117.5) * 1000)::numeric, 1)::float8 AS east FROM (${LAYERS[name].sql((geom) => geom, 12)}) x ORDER BY 1`);
    assert.deepEqual(rows, [{ holds: 'metal', part: 'partly', west: 2, east: 4 }, { holds: 'other', part: 'partly', west: 3, east: 4 }], name);
  }
  await pool.query("DELETE FROM claims.closed_claim WHERE serial_number IN ('S1', 'S2')");
  await pool.query("DELETE FROM app.past_cell WHERE section_id IN ('S', 'T')");
  await noGround();
});

test('where no section is loaded, reports what lies at the point', async () => {
  await pool.query('DELETE FROM land.section');
  const place = await readPlace(pool, -116.997, 39.003);
  assert.equal(place.section, null);
  assert.deepEqual(place.surface.map((s) => [s.agency_code, s.share]), [['BLM', 1]]);
  assert.deepEqual(place.designations.map((d) => d.name), ['Quiet Wilderness']);
  assert.deepEqual(place.withdrawals.map((w) => w.case_number), ['W2']);
  assert.deepEqual(place.claims.map((c) => c.serial_number), ['NV1']);
  const sea = await readPlace(pool, -140, 30);
  assert.deepEqual([sea.state, sea.section, sea.surface, sea.claims], [null, null, [], []]);

  assert.equal((await fetch(base + '/api/explorer/place?lon=abc&lat=39')).status, 400);
  assert.equal((await fetch(base + '/api/explorer/place?lat=39')).status, 400);
  assert.equal((await fetch(base + '/api/explorer/place?lon=-117&lat=91')).status, 400);
});

test('finds claims by serial number or the start of a name, and says where they are', async () => {
  const names = async (q) => (await findClaims(pool, q)).map((c) => c.serial_number);
  assert.deepEqual(await names('gold bar'), ['NV1', 'NV2', 'NV3']);
  assert.deepEqual(await names('gold  bar-'), await names('gold bar'), 'whatever its spaces and signs');
  assert.deepEqual(await names('nv4'), ['NV4']);
  assert.deepEqual(await names('%'), []);
  assert.deepEqual(await names('g'), []);
  const found = await findClaims(pool, 'nowhere');
  assert.deepEqual(found.map((c) => [c.serial_number, c.on_map]), [['NV6', false]]);

  const shaped = await readClaim(pool, 'NV1');
  assert.deepEqual([shaped.has_shape, shaped.placed, shaped.west, shaped.north], [true, false, -117, 39.005]);
  const placed = await (await fetch(base + '/api/explorer/claims/nv3')).json();
  assert.deepEqual([placed.has_shape, placed.placed, placed.west, placed.south], [false, true, -116.995, 39.005]);
  const lost = await readClaim(pool, 'NV6');
  assert.deepEqual([lost.has_shape, lost.placed, lost.west], [false, false, null]);
  assert.equal((await fetch(base + '/api/explorer/claims/NV99')).status, 404);
});

test('finds a township or a section by its name, nearest first', async () => {
  await pool.query(`INSERT INTO land.township VALUES ('CA210260N0480E0', 'CA', '26N 48E', ${box(-116.8, 39, 0.1)}), ('OR330030N0210E0', 'OR', 'T03N R21E', ${box(-120, 45, 0.1)}), ('NV210105N0130E0', 'NV', '10.5N 13E', ${box(-118, 38, 0.1)})`);
  const ask = async (q, at = '&lon=-117&lat=39') => { const { lon = 0, lat = 0 } = Object.fromEntries(new URLSearchParams(at)); return findPlaces(pool, q, Number(lon), Number(lat)); };
  const names = async (...args) => (await ask(...args)).places.map((p) => [p.state, p.township, p.section]);
  assert.deepEqual(await names('t26n r48e'), [['NV', 'T26N R48E', null], ['CA', 'T26N R48E', null]]);
  assert.deepEqual(await names('26N 48E', '&lon=-116&lat=39'), [['CA', 'T26N R48E', null], ['NV', 'T26N R48E', null]], 'the nearest to the map first');
  assert.deepEqual(await names('Section 2, T26N R48E, NV'), [['NV', 'T26N R48E', 'NV210260N0480E0SN020']]);
  const [first, second] = (await ask('T26N R48E sec. 02')).places;
  assert.deepEqual([first.sectionLabel, first.meridian, first.west, Number(first.east.toFixed(6)), first.lon > first.west && first.lon < first.east, second.section], ['02', 'Mount Diablo', -116.99, -116.98, true, null], 'one without that section is listed as the whole township');
  assert.deepEqual(await names('T03N-R021E'), [['OR', 'T3N R21E', null]], 'the letters and zeros of Oregon');
  assert.deepEqual(await names('T10 1/2N R13E'), [['NV', 'T10.5N R13E', null]]);
  assert.deepEqual(await names('T26N R48E sec 2', '&lon=-116&lat=39'), [['CA', 'T26N R48E', null], ['NV', 'T26N R48E', 'NV210260N0480E0SN020']], 'the nearest first, also without that section');
  assert.deepEqual(await names('Section 2 of Twp 26N Rge 48E, MDB&M, Nevada'), [['NV', 'T26N R48E', 'NV210260N0480E0SN020']]);
  assert.deepEqual(await names('T26N R48E Mount Diablo Meridian'), [['NV', 'T26N R48E', null], ['CA', 'T26N R48E', null]]);
  await pool.query(`INSERT INTO land.township VALUES ('OR330360S0070E1', 'OR', 'T36S R07E A', ${box(-121, 43, 0.1)})`);
  assert.deepEqual(await names('T36S R7E'), [['OR', 'T36S R7E A', null]], 'a part of a township');
  assert.deepEqual(await ask('T99N R99E', ''), { section: null, quarter: null, part: false, places: [] });
  // Anything else may be a claim.
  for (const text of ['', 'GOLD BAR 1', 'T33N', 'NMC 123', 'BAR 26N 48E LODE', "26N' 48E"]) assert.equal(await ask(text), null, text);
});

test('tells the page what the map can show', async () => {
  const setup = await readSetup(pool);
  assert.deepEqual(setup.commodities.map((c) => [c.code, c.is_metal, Boolean(c.metals_doubt)]),
    [['au', true, false], ['ag', true, false], ['cu', true, false], ['ree', true, false], ['f', true, true]]);
  assert.deepEqual(setup.extent, [-120, 35, -114, 42]);
  assert.deepEqual({ ...setup.claims, asOf: null, days: 0 }, { open: 5, no_shape: 2, placed: 1, asOf: null, days: 0, isLate: false });
  assert.equal(setup.withdrawalsWithoutShape, 1);
  assert.ok(setup.layers.some((l) => l.name === 'claims' && l.minzoom === 10));

  const page = await fetch(base + '/explorer.html');
  assert.match(await page.text(), /<title>Explorer<\/title>/);
  const library = await fetch(base + '/vendor/maplibre-gl/maplibre-gl.mjs');
  assert.equal(library.status, 200);
  assert.match(library.headers.get('content-type'), /javascript/);
});
