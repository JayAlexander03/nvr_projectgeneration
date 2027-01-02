// Ranked ground: evidence by kind, open ground around the claims, closeness, blocks, and the evidence settings. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool, inTransaction } = require('../src/db');
const { createApp } = require('../src/app');
const { LAND_INPUTS } = require('../src/sync/scores');
const targets = require('../src/sync/targets');
const { possibleEvidence, rankedGround, nearGround } = require('../src/ranked');
const { rebuildGroups, followGroups } = require('../src/sync/staking-groups');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;
// Sections of about 640 acres, named by column and row.
const [W, H] = [0.0186, 0.0145];
const box = (x, y, w, h) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
const at = (col, row, dx = 0, dy = 0, w = 1, h = 1) => box(-117 + (col + dx) * W, 39 + (row + dy) * H, w * W, h * H);
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const near = (actual, expected, within = 1.5) => assert.ok(Math.abs(actual - expected) <= within, actual + ' is not ' + expected);
// Ranked ground asks which of the recent claims belong to a staking worth the name; here each does, but where a test says otherwise.
const stakings = () => inTransaction(db, () => rebuildGroups(db));
const run = async () => { await stakings(); return targets.syncTargets(db); };
const point = (col, row, east = 0.5, north = 0.5) => `ST_SetSRID(ST_MakePoint(${-117 + (col + east) * W}, ${39 + (row + north) * H}), 4326)`;
const target = async (id, part = 'free') => (await rows('SELECT found FROM app.section_target WHERE section_id = $1 AND part = $2', [id, part]))[0]?.found ?? null;
const ground = async (id) => Object.fromEntries((await rows('SELECT part, acres::float8 AS acres, acres_nm::float8 AS nm FROM app.section_open WHERE section_id = $1', [id])).map((r) => [r.part, [r.acres, r.nm]]));

async function claim(serial, geom, { type = 'lode', acres = 20.66, days = 1000, tier } = {}) {
  await db.query(`INSERT INTO claims.claim (serial_number, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen, acres, geom)
                  VALUES ($1, $2, 'Active', true, 'NV', now() - $3 * interval '1 day', now(), now(), $4, ${geom ?? 'NULL'})`, [serial, type, days, acres]);
  if (tier) await db.query('INSERT INTO claims.claim_owner (serial_number, holders, tier) VALUES ($1, 1, $2)', [serial, tier]);
}
async function mine(id, name, geom, status = 'Producer', { counts = true } = {}) {
  await db.query(`INSERT INTO geo.mrds (dep_id, site_name, dev_status, geom) VALUES ($1, $1, $2, ${geom})`, [id, status]);
  await db.query("INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance, counts, why_not) VALUES ($1, 1, $2, 'X', 'Primary', $3, $4)", [id, name, counts, counts ? null : 'placer']);
}

test.before(async () => {
  scratch = await createScratchDatabase('targets');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  await pool?.end();
  await db?.end();
  await scratch.drop();
});

// Two rows of six sections, S00 to S51 (column, row), all BLM land; the last column is another township.
test.beforeEach(async () => {
  await db.query(`TRUNCATE claims.claim, claims.claim_owner, claims.claim_placement, land.state, land.township, land.section, land.surface, land.designation, land.withdrawal, geo.mrds, geo.sample,
                  geo.assay, geo.deposit, app.section_evidence, app.section_open, app.section_link, app.section_close, app.section_target, app.township_target, app.open_manager, app.township_open, app.named_area, app.staking_group, app.staking_state, meta.sync_run CASCADE`);
  await db.query("UPDATE meta.setting SET value = '1' WHERE key = 'activity_least_claims'");
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query("UPDATE app.commodity SET mrds_aliases = '{Gold}' WHERE code = 'au'");
  await db.query(`INSERT INTO land.state VALUES ('NV', 'Nevada', ${box(-120, 35, 6, 7)})`);
  await db.query(`INSERT INTO land.township VALUES ('T1', 'NV', '1N 1E', ${at(0, 0, 0, 0, 5, 2)}), ('T2', 'NV', '1N 2E', ${at(5, 0, 0, 0, 1, 2)})`);
  for (let c = 0; c < 6; c += 1) for (let r = 0; r < 2; r += 1) await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ($1, $2, 'NV', $1, ${at(c, r)})`, ['S' + c + r, c === 5 ? 'T2' : 'T1']);
  await db.query(`INSERT INTO land.surface (agency_code, admin_state, land_class, geom) VALUES ('BLM', 'NV', 'open', ${at(0, 0, 0, 0, 6, 2)})`);
  for (const source of new Set(['usgs_mrds', 'blm_claims_open', 'claims_on_grid', 'claim_owners', 'staking_groups', 'blm_plss', ...LAND_INPUTS])) await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ($1, 'ok', now())", [source]);
});

test('each kind of evidence counts once, whatever its grade, and support alone never lifts ground', () => {
  const rules = { records: 63, evidence: 64 | 128, support: 256 | 512 };
  const rank = (facts, r = rules) => targets.judge(facts, r)?.rank ?? null;
  assert.deepEqual([rank(0), rank(1), rank(1 | 2 | 8), rank(64), rank(64 | 128), rank(1024)], [null, 1, 1, 1, 1, 1]);
  assert.deepEqual([rank(1 | 64), rank(1 | 1024), rank(1 | 64 | 1024)], [2, 2, 3]);
  assert.deepEqual([rank(256), rank(256 | 512), rank(256 | 1), rank(256 | 1024), rank(256 | 64), rank(256 | 64 | 1)], [0, 0, 2, 2, 1, 2]);
  assert.equal(rank(1, { ...rules, records: 2 }), null, 'a kind of record not counted');
  assert.equal(rank(256 | 1, { ...rules, support: 0 }), 1, 'left out');
});

test('what lies within 2 km is stored by kind; nothing found, low values and records only shown do not count', async () => {
  await mine('1', 'Gold', point(0, 0));
  await mine('2', 'Gold', point(3, 0), 'Producer', { counts: false });
  // One section is about 1.6 km wide: from the middle of S00, S10 and S20's edge at 2.4 km.
  await db.query(`INSERT INTO geo.sample (sample_key, medium, au, au_rank, geom) VALUES ('a', 'soil', 0.4, 80, ${point(5, 0)}), ('b', 'rock', 0.4, 49, ${point(5, 0)}), ('c', 'sediment', -1, 99, ${point(5, 0)})`);
  await run();
  const facts = Object.fromEntries((await rows("SELECT section_id AS id, facts FROM app.section_evidence WHERE commodity_code = 'au'")).map((r) => [r.id, r.facts]));
  assert.deepEqual([facts.S00, facts.S10, facts.S20, facts.S30, facts.S50], [1, 1, undefined, undefined, 128]);
  assert.deepEqual([(await target('S00')).l_au, await target('S20')], [1, null]);
});

test('open ground: a true outline closes exactly itself, a named quarter only what its claims use', async () => {
  const quarter = (c) => at(c, 0, 0, 0, 0.5, 0.5);
  const acres = Number((await rows("SELECT ST_Area(geom::geography) / 4046.8564224 AS a FROM land.section WHERE section_id = 'S00'"))[0].a);
  await claim('P', at(0, 0, 0, 0, 0.25, 0.25), { type: 'placer', acres: 40 });
  await claim('L', quarter(1));
  for (let i = 0; i < 4; i += 1) await claim('F' + i, quarter(2));
  for (let i = 0; i < 8; i += 1) await claim('E' + i, quarter(3));
  await claim('N', null);
  await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom) VALUES ('N', 'S40', '{NE}', 'listed_section', 'as_written', ${at(4, 0, 0.5, 0.5, 0.5, 0.5)})`);
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, mineral_segregation, first_seen, last_seen, geom) VALUES ('BLM', 'W', '231104', 'Authorized', 'CLSD-EXCP METALIFRUS MNG', now(), now(), ${at(0, 1)})`);
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('wilderness', 'Quiet', 'BLM', 'blm_wilderness_wsa', true, ${at(1, 1)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  await run();
  const s = async (id) => ground(id);
  near((await s('S00')).free[0], acres * 15 / 16);
  assert.equal((await s('S00')).partly, undefined);
  let g = await s('S10');
  near(g.free[0], acres * 0.75); near(g.partly[0], acres / 4 - 20.66);
  g = await s('S20'); near(g.partly[0], acres / 4 - 4 * 20.66);
  g = await s('S30'); near(g.free[0], acres * 0.75); assert.equal(g.partly, undefined, 'eight lodes fill it');
  g = await s('S40'); assert.equal(g.free, undefined); near(g.partly[0], acres - 20.66);
  g = await s('S01'); near(g.free[0], acres); near(g.free[1], 0);
  assert.deepEqual(await s('S11'), {}, 'wilderness');
  // The outline mode judges its cells by the same shares.
  assert.equal(targets.CLAIM_ACRES, 20.66);
});

test('open ground has its manager, a township its share, and an area set apart is one piece with one name', async () => {
  // The Forest Service holds the north half of S00 and touches S10; S50 is private.
  await db.query('DELETE FROM land.surface');
  await db.query(`INSERT INTO land.surface (agency_code, admin_state, land_class, geom) VALUES ('USFS', 'NV', 'open', ${at(0, 0, 0, 0.5, 1, 0.5)}), ('BLM', 'NV', 'open', ${at(0, 0, 0, 0, 1, 0.5)}),
                  ('BLM', 'NV', 'open', ${at(1, 0, 0, 0, 4, 1)}), ('BLM', 'NV', 'open', ${at(0, 1, 0, 0, 6, 1)}), ('PVT', 'NV', 'private', ${at(5, 0)})`);
  // One wilderness cut into two pieces and held by two agencies; one far away of the same name; a doubt, a study area without a name, acquired land.
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, plat_note, geom) VALUES
    ('wilderness', 'Quiet', 'BLM', 'blm_wilderness_wsa', true, NULL, ${at(3, 1)}), ('wilderness', 'Quiet Wilderness', 'USFS', 'usfs_wilderness', true, NULL, ${at(4, 1)}), ('wilderness', 'Quiet', 'BLM', 'blm_wilderness_wsa', true, NULL, ${at(40, 1)}),
    ('acec', 'Dry Lake', 'BLM', 'blm_acec', false, 'Look.', ${at(1, 0)}), ('wilderness_study_area', NULL, 'BLM', 'blm_wsa', false, NULL, ${at(2, 0)}), ('acquired_land', 'Forest, acquired land', 'USFS', 'usfs_acquired', false, 'Bought.', ${at(2, 1)})`);
  await run();
  const managers = await rows("SELECT section_id AS id, agency_code AS agency, round(share::numeric, 2)::float8 AS share, geom IS NULL AS whole FROM app.open_manager WHERE section_id IN ('S00', 'S10', 'S50', 'S31') ORDER BY 1, 2");
  assert.deepEqual(managers, [{ id: 'S00', agency: 'BLM', share: 0.5, whole: false }, { id: 'S00', agency: 'USFS', share: 0.5, whole: false }, { id: 'S10', agency: 'BLM', share: 1, whole: true }]);
  const townships = await rows('SELECT plss_id AS id, agency_code AS agency, round(open)::int AS open, round(open_nm)::int AS nm FROM app.township_open ORDER BY 1');
  assert.deepEqual(townships, [{ id: 'T1', agency: 'BLM', open: 80, nm: 80 }, { id: 'T2', agency: 'BLM', open: 50, nm: 50 }]);
  const areas = await rows('SELECT status, label, ST_NumGeometries(geom) AS parts FROM app.named_area ORDER BY status, label, ST_XMin(geom)');
  assert.deepEqual(areas, [{ status: 'check', label: 'Dry Lake\nACEC', parts: 1 }, { status: 'closed', label: 'Quiet\nWilderness', parts: 1 }, { status: 'closed', label: 'Quiet\nWilderness', parts: 1 }, { status: 'study', label: null, parts: 1 }]);
  // Again for one state, as after an edit on the Rules page. Bought land that is closed there is an area too.
  await db.query("UPDATE land.designation SET closes_land = true, plat_note = NULL WHERE kind = 'acquired_land'");
  await targets.followLand(db, ['NV']);
  assert.deepEqual([(await rows('SELECT count(*)::int AS n FROM app.open_manager'))[0].n, (await rows('SELECT count(*)::int AS n FROM app.named_area'))[0].n], [9, 5]);
});

test('blocks join open ground of one rank side by side, never across a corner, a rank or a township line', async () => {
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('acec', 'A', 'BLM', 'blm_acec', true, ${at(1, 0)}), ('acec', 'B', 'BLM', 'blm_acec', true, ${at(0, 1)})`);
  await targets.stageOpen(db);
  await inTransaction(db, async () => {
    await targets.storeOpen(db, ['NV']);
    // S00 touches S11 at a corner only. S11, S21, S20 of rank 1; S31 of rank 2; S40 and S50 of rank 1, a township line between them.
    for (const [id, facts] of [['S00', 1], ['S11', 1], ['S21', 2], ['S20', 64], ['S31', 65], ['S40', 1], ['S50', 1]]) await db.query("INSERT INTO app.section_evidence VALUES ($1, 'au', $2)", [id, facts]);
    await targets.rebuildBlocks(db);
  });
  const acres = (await ground('S00')).free[0];
  const room = (n) => Math.floor((n * acres) / 20.66);
  const of = async (id) => { const f = await target(id); return [f.l_au, f.r_au]; };
  assert.deepEqual(await of('S00'), [1, room(1)]);
  for (const id of ['S11', 'S21', 'S20']) { const [rank, r] = await of(id); assert.equal(rank, 1); near(r, room(3), 1); }
  assert.deepEqual([(await of('S31'))[0], (await of('S40')), (await of('S50'))], [2, [1, room(1)], [1, room(1)]]);
  const t = (await rows("SELECT found FROM app.township_target WHERE plss_id = 'T1'"))[0].found;
  assert.deepEqual([t.n_au_1, t.n_au_2, t.a_au], [5, 1, 2]);
  near(t.t_au_1, room(3), 1);
});

test('closeness: touching first, by period, stronger with size; other kinds of claim and old ones do not count', async () => {
  await claim('NEW', at(0, 0), { type: 'placer', acres: 640, days: 10, tier: 'large' });
  await claim('OLDER', at(5, 1), { type: 'placer', acres: 640, days: 100 });
  await claim('MILL', at(3, 0, 0.5, 0.5, 0.01, 0.01), { type: 'mill site', acres: 5, days: 3 });
  await claim('ANCIENT', at(3, 1, 0.5, 0.5, 0.01, 0.01), { type: 'mill site', acres: 5, days: 2000 });
  await run();
  const c = async (id, days) => (await target(id))?.['c' + days] ?? null;
  assert.deepEqual([await c('S10', 30), await c('S20', 30), await c('S30', 30), await c('S40', 30)], [4, 2, 1, 1]);
  assert.deepEqual([await c('S51', 365), await c('S50', 90), await c('S50', 180)], [null, null, 4], 'the claimed section itself has no open ground left');
  assert.equal((await target('S10')).l_au, undefined, 'evidence plays no part');
  const weight = async () => (await rows("SELECT weight::float8 AS w FROM app.section_close WHERE section_id = 'S10' AND days = 30"))[0].w;
  const was = await weight();
  await db.query("UPDATE claims.claim_owner SET tier = 'untracked'");
  await inTransaction(db, () => targets.rebuildClose(db));
  assert.ok(Math.abs(was / await weight() - 3) < 0.01, 'a large company counts three times');

  // Only the ground in reach of the claims of one holder: the same as working out everything.
  await db.query("INSERT INTO claims.claimant (id, name_raw, name_norm, is_masked) VALUES (7, 'A', 'A', false) ON CONFLICT DO NOTHING");
  await db.query("UPDATE claims.claim_owner SET tier = 'large', claimant_id = 7");
  await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen) VALUES ('NEW', 7, 'source', 'claims_nv', now(), now())");
  const all = () => rows('SELECT section_id, part, days, round(metres::numeric, 1) AS m, round(claims::numeric, 3) AS n, round(weight::numeric, 4) AS w FROM app.section_close ORDER BY 1, 2, 3');
  await inTransaction(db, () => targets.followClaims(db, [7]));
  const some = await all();
  await inTransaction(db, () => targets.rebuildClose(db));
  assert.deepEqual(some, await all());

  // The days count back from the copy of the claims, not from today.
  const near30 = async () => (await rows('SELECT 1 FROM app.section_close WHERE days = 30')).length;
  assert.ok(await near30() > 0);
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('blm_claims_open', 'ok', now() + interval '40 days')");
  await stakings();
  await inTransaction(db, () => targets.rebuildClose(db));
  assert.equal(await near30(), 0);
  assert.deepEqual(await rows("SELECT as_of = ((now() + interval '40 days') AT TIME ZONE 'UTC')::date AS yes FROM app.close_state"), [{ yes: true }]);
  await db.query("DELETE FROM meta.sync_run WHERE finished_at > now() + interval '30 days'");
  await stakings();
  await inTransaction(db, () => targets.rebuildClose(db));
});

test('only a staking of several claims, or of a tracked company, makes ground near; an edit counts at once', async () => {
  await db.query("UPDATE meta.setting SET value = '5' WHERE key = 'activity_least_claims'");
  const { readRanked } = require('../src/ranked');
  // A lone claim on S00 and a staking of five on S40, by two claimants.
  await db.query("INSERT INTO claims.company (id, name, is_tracked) VALUES (71, 'Small Co', false), (72, 'Five Co', false)");
  await db.query("INSERT INTO claims.claimant (id, name_raw, name_norm, is_masked, company_id, company_basis) VALUES (71, 'SMALL', 'SMALL', false, 71, 'owner'), (72, 'FIVE', 'FIVE', false, 72, 'owner')");
  const own = async (serial, id) => {
    await db.query("INSERT INTO claims.claim_owner (serial_number, holders, tier, claimant_id, company_id) VALUES ($1, 1, 'untracked', $2, $2)", [serial, id]);
    await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen) VALUES ($1, $2, 'source', 'claims_nv', now(), now())", [serial, id]);
  };
  await claim('LONE', at(0, 0, 0, 0, 0.5, 0.5), { days: 10 }); await own('LONE', 71);
  for (let i = 0; i < 5; i += 1) { await claim('F' + i, at(4, 0, 0, 0, 0.5, 0.5), { days: i === 0 ? 100 : 10 }); await own('F' + i, 72); }
  await run();
  const close = async (id) => Object.fromEntries((await readRanked(db, id)).close.map((c) => [c.days, [c.rank, Math.round(c.claims)]]));
  assert.deepEqual(await close('S00'), { 180: [1, 5], 365: [1, 5] }, 'one claim is no staking: only the five 4.6 km away count');
  assert.deepEqual(await close('S40'), { 180: [4, 5], 365: [4, 5] }, 'four of its five claims are of the last 90 days');
  const all = () => rows('SELECT section_id, part, days, round(metres::numeric, 1) AS m, round(claims::numeric, 3) AS n, round(weight::numeric, 4) AS w FROM app.section_close ORDER BY 1, 2, 3');
  // Tracked, the lone claim counts: as after an edit, for that company alone, and as worked out anew.
  await db.query('UPDATE claims.company SET is_tracked = true WHERE id = 71');
  await inTransaction(db, async () => targets.followClaims(db, [71], null, await followGroups(db, [71])));
  assert.deepEqual((await close('S00'))[30], [4, 1]);
  const some = await all();
  await inTransaction(db, () => targets.rebuildClose(db));
  assert.deepEqual(some, await all());
  // The same rule where no open ground is left and the distance is measured.
  await db.query("DELETE FROM app.section_target WHERE section_id IN ('S00', 'S40')");
  await db.query("DELETE FROM app.section_open WHERE section_id IN ('S00', 'S40')");
  assert.deepEqual([(await close('S00'))[30], (await close('S40'))[180]], [[4, 1], [4, 5]]);
  await db.query('DELETE FROM claims.claim_holder WHERE claimant_id IN (71, 72)');
  await db.query('DELETE FROM claims.claim_owner WHERE claimant_id IN (71, 72)');
  await db.query('DELETE FROM claims.claimant WHERE id IN (71, 72)');
  await db.query('DELETE FROM claims.company WHERE id IN (71, 72)');
});

test('the counts the Explorer opens with are kept until the blocks are made again', async () => {
  await mine('1', 'Gold', point(0, 0));
  await run();
  const gold = async () => (await rankedGround(pool)).find((g) => g.code === 'au')?.sections ?? 0;
  const before = await gold();
  assert.ok(before > 0);
  await db.query('DELETE FROM app.section_target');
  assert.equal(await gold(), before, 'kept');
  await db.query('DELETE FROM app.section_evidence');
  await inTransaction(db, () => targets.rebuildBlocks(db));
  assert.equal(await gold(), 0);
  await mine('2', 'Gold', point(0, 0));
  await db.query("UPDATE meta.setting SET value = '99999' WHERE key = 'target_min_claims'");
  await run();
  assert.equal(await gold(), 0, 'another least room');
  await db.query("UPDATE meta.setting SET value = '20' WHERE key = 'target_min_claims'");
  assert.equal(await gold(), before);
});

test('a section without open ground left still tells the claims entered near it', async () => {
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('wilderness', 'Quiet', 'BLM', 'blm_wilderness_wsa', true, ${at(0, 0)})`);
  await claim('ALL', at(0, 0), { type: 'placer', acres: 640, days: 10 });
  await claim('FAR', at(5, 1), { type: 'placer', acres: 640, days: 5 });
  await claim('N', null, { days: 100 });
  await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom) VALUES ('N', 'S01', '{NE}', 'listed_section', 'as_written', ${at(0, 1)})`);
  await run();
  const { readRanked } = require('../src/ranked');
  const r = await readRanked(db, 'S00');
  assert.deepEqual([r.parts, r.close.map((c) => [c.days, c.metres, c.claims, c.rank])], [[], [[30, 0, 1, 4], [90, 0, 1, 4], [180, 0, 2, 4], [365, 0, 2, 4]]]);
  const [open] = (await readRanked(db, 'S10')).close;
  assert.ok(open.metres < 50, 'measured the stored way where ground is open');
  assert.deepEqual([Object.keys(open.parts), open.parts.free.metres, open.parts.free.claims], [['free'], open.metres, open.claims], 'and for each part by itself');
});

test('room for other minerals never joins across ground closed to them', async () => {
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, mineral_segregation, first_seen, last_seen, geom) VALUES ('BLM', 'W', '231104', 'Authorized', 'CLSD-EXCP METALIFRUS MNG', now(), now(), ${at(2, 0, 0, 0, 1, 2)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  await claim('C', at(2, 0, 0.5, 0.5, 0.25, 0.25), { type: 'placer', acres: 40, days: 10 });
  // Both sides in one step of distance.
  await run();
  await db.query("UPDATE app.section_close SET metres = 100");
  await inTransaction(db, () => targets.rebuildBlocks(db));
  const [west, east] = [await target('S00'), await target('S40')];
  assert.equal(west.q30, east.q30, 'one block for metals');
  assert.ok(Math.abs(west.qn30 - Math.floor(west.q30 * 4 / 10)) <= 3 && Math.abs(east.qn30 - west.qn30) <= 1, JSON.stringify([west, east]));
});

test('a commodity followed again has its ground at once', async () => {
  await mine('1', 'Gold', point(0, 0));
  await mine('2', 'Silver', point(0, 0));
  await run();
  const send = (method, path, body) => fetch(base + '/api/commodities' + path, { method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.equal((await target('S00')).l_ag, 1);
  assert.equal((await send('DELETE', '/ag')).status, 200);
  await run();
  assert.equal((await target('S00')).l_ag, undefined);
  assert.ok([200, 201].includes((await send('POST', '', { code: 'ag' })).status));
  assert.equal((await target('S00')).l_ag, 1);
});

test('the settings of what counts are saved, checked, and change the ranks at once', async () => {
  await db.query(`INSERT INTO geo.sample (sample_key, medium, au, au_rank, geom) VALUES ('s', 'sediment', 0.4, 80, ${point(0, 0)})`);
  await mine('9', 'Gold', point(5, 0), 'Occurrence');
  await run();
  const send = async (method, body) => { const r = await fetch(base + '/api/rules/evidence', { method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
  const { data } = await send('GET');
  assert.deepEqual([data.samples, data.records.length, data.km], [{ rock: 'evidence', soil: 'evidence', sediment: 'support', concentrate: 'support' }, 6, 2]);
  const l = async (id) => (await target(id))?.l_au ?? null;
  // No deposit of gold is listed, so two kinds are the most it can have; with sediment as support only a record can lift it.
  assert.deepEqual((await possibleEvidence(db)).au, { rank: 2, record: true, deposit: false, geochem: true });
  assert.deepEqual([await l('S00'), await l('S50')], [0, 1]);
  const samples = { ...data.samples, sediment: 'evidence' };
  assert.equal((await send('PUT', { samples, records: ['producer'] })).status, 200);
  assert.deepEqual([await l('S00'), await l('S50')], [1, null]);
  for (const wrong of [{}, { samples }, { samples: { ...samples, rock: 'x' }, records: [] }, { samples, records: ['mine'] }, { samples: { rock: 'off', soil: 'off', sediment: 'support', concentrate: 'off' }, records: [] }]) assert.equal((await send('PUT', wrong)).status, 400);
  assert.equal((await send('PUT', { samples: data.samples, records: data.records })).status, 200);
  assert.deepEqual([await l('S00'), await l('S50')], [0, 1]);
});

test('evidence near new claims: ranks and room as without it, only the ground further away left out', async () => {
  for (const [i, col] of [0, 1, 2, 3].entries()) await mine('m' + i, 'Gold', point(col, 0));
  await mine('far', 'Gold', point(5, 1));
  await claim('N', at(0, 1, 0, 0.8, 0.1, 0.1), { days: 20 }); // on S01, about 1.3 km north of S00
  await claim('O', at(5, 0, 0, 0, 0.1, 0.1), { days: 120 });
  await run();
  const ask = async (what) => { const r = await fetch(base + '/api/explorer/near?' + new URLSearchParams({ commodity: 'au', days: 90, ring: 1, least: 1, ...what })); return { status: r.status, data: await r.json() }; };
  // Reckoned a second way: from the distances themselves.
  const expected = async (days, metres, least) => (await rows(
    "SELECT s.plss_id AS t, count(DISTINCT section_id)::int AS n FROM app.section_target g JOIN land.section s USING (section_id) JOIN app.section_open o USING (section_id, part) WHERE (found->>'l_au')::int > 0 AND (found->>'r_au')::int >= $3 AND EXISTS (SELECT 1 FROM claims.claim c WHERE c.blm_created >= now() - ($1::int + 0.5) * interval '1 day' AND ST_DWithin(c.geom::geography, o.geom::geography, $2)) GROUP BY 1 ORDER BY 1", [days, metres, least]));
  for (const [days, ring, metres] of [[90, 1, 5000], [90, 2, 2500], [90, 3, 1000], [180, 1, 5000], [180, 3, 1000], [30, 4, 50]]) {
    const { data } = await ask({ days, ring });
    const should = await expected(days, metres, 1);
    assert.deepEqual([data.sections, data.townships.map(([id]) => id).sort()], [should.reduce((n, r) => n + r.n, 0), should.map((r) => r.t)], days + ' days, ring ' + ring);
  }
  assert.ok((await ask({ ring: 3 })).data.sections < (await ask({ ring: 1 })).data.sections);
  // The numbers per rank, for only the strongest evidence, add up to the sections.
  const { ranks, sections } = (await ask({ ring: 1 })).data;
  assert.equal(ranks[1] + ranks[2] + ranks[3], sections);
  assert.deepEqual((await ask({ least: 99999 })).data, { sections: 0, carried: 0, ranks: { 1: 0, 2: 0, 3: 0 }, townships: [] }, 'no block has that much room');
  // The Commodities page counts for all at once what the map counts for one, as Ranked ground opens with it.
  await db.query("UPDATE meta.setting SET value = '1' WHERE key = 'target_min_claims'");
  const usual = await nearGround(pool);
  await db.query("UPDATE meta.setting SET value = '20' WHERE key = 'target_min_claims'");
  assert.ok(usual.sections.au > 0);
  assert.equal(usual.sections.au, (await ask({ ring: usual.ring, days: usual.days })).data.sections);
  const { USUAL } = await import('data:text/javascript,' + encodeURIComponent(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'views.js'), 'utf8')));
  assert.deepEqual([usual.ring, usual.days], [USUAL.near, USUAL.days]);
  for (const wrong of [{ commodity: 'xx' }, { commodity: "au' OR 1" }, { days: 91 }, { ring: 0 }, { ring: 5 }, { least: 0 }, { least: '' }]) assert.equal((await ask(wrong)).status, 400, JSON.stringify(wrong));
});

test('the block of a section runs over the sections of its rank side by side, and no others', async () => {
  // Rank 1 on S00, S10 and S20; S30 has two kinds, so it is a block of its own; S50 lies in another township.
  await db.query('DELETE FROM app.section_evidence');
  await run();
  for (const [id, facts] of [['S00', 1], ['S10', 1], ['S20', 64], ['S30', 65], ['S50', 1]]) await db.query("INSERT INTO app.section_evidence VALUES ($1, 'au', $2)", [id, facts]);
  await inTransaction(db, () => targets.rebuildBlocks(db));
  const block = async (section, commodity = 'au') => { const r = await fetch(base + '/api/explorer/block?' + new URLSearchParams({ section, commodity })); return { status: r.status, ...await r.json() }; };
  const one = await block('S10');
  assert.deepEqual([one.part, one.sections], ['free', ['S00', 'S10', 'S20']]);
  near(one.room, (3 * 640) / 20.66, 4);
  // Of the stored cells, those with a quarter or more on the block, whatever a claim touches.
  assert.deepEqual(one.cells, []);
  await db.query(`INSERT INTO land.quarter_quarter (qq_id, plss_id, section_id, label, is_approximate, acres, geom) VALUES ('in', 'T1', 'S10', 'NENE', false, 40, ${at(1, 0, 0, 0, 0.25, 0.25)}), ('off', 'T1', 'S30', 'NENE', false, 40, ${at(3, 0, 0, 0, 0.25, 0.25)}), ('edge', 'T1', 'S20', 'Part 1', true, 40, ${at(2, 0, 0, -0.9, 0.25, 1)})`);
  assert.deepEqual((await block('S10')).cells, ['in']);
  await db.query("DELETE FROM land.quarter_quarter WHERE qq_id IN ('in', 'off', 'edge')");
  assert.deepEqual((await block('S00')).sections, one.sections, 'the same from any of its sections');
  assert.deepEqual((await block('S30')).sections, ['S30']);
  assert.deepEqual((await block('S50')).sections, ['S50']);
  assert.deepEqual([(await block('S40')).part, (await block('S40')).sections], [null, []], 'no evidence, no block');
  assert.deepEqual((await block('nowhere')).sections, []);
  assert.equal((await block('S10', 'xx')).status, 400);
});

const bestOf = async (what) => { const r = await fetch(base + '/api/explorer/best?' + new URLSearchParams({ commodity: 'au', box: '-118,38,-116,40', least: 1, days: 90, ring: 0, low: 1, ...what })); return { status: r.status, ...await r.json() }; };

test('the best blocks in view: evidence first, then ground under no claim, then room; each block once', async () => {
  await claim('N', at(0, 1, 0, 0.8, 0.1, 0.1), { days: 20 }); // on S01, so part of it is only what the claim leaves
  await run();
  await db.query('DELETE FROM app.section_evidence');
  // S30 and S50 have two kinds. S00, S10 and S20 are one block of three; S01 stands beside S00. S41 has carried samples alone.
  for (const [id, facts] of [['S00', 1], ['S10', 1], ['S20', 64], ['S30', 65], ['S50', 65], ['S41', 256]]) await db.query("INSERT INTO app.section_evidence VALUES ($1, 'au', $2)", [id, facts]);
  await inTransaction(db, () => targets.rebuildBlocks(db));
  const { blocks, more } = await bestOf();
  assert.equal(more, false);
  assert.deepEqual(blocks.map((b) => [b.rank, b.sections]), [[2, 1], [2, 1], [1, 3]], 'two alike in different townships stay two');
  assert.deepEqual(blocks.slice(0, 2).map((b) => b.section).sort(), ['S30', 'S50']);
  const three = blocks[2];
  assert.deepEqual([three.section, three.part], ['S00', 'free'], 'opened at its section nearest to the new claim');
  assert.equal(three.room, (await target('S00')).r_au);
  near(three.metres, Number((await rows("SELECT min(metres) AS m FROM app.section_close WHERE days = 90 AND part = 'free' AND section_id IN ('S00', 'S10', 'S20')"))[0].m), 0.1);
  assert.equal(three.claims, 1, 'one claim lies within 5 km');
  assert.deepEqual(blocks.map((b) => b.claims > 0), blocks.map((b) => b.metres !== null));
  assert.match(three.name, /^T1N R1E.*, NV$/);
  assert.equal((await rows("SELECT ST_Intersects(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326)) AS on FROM app.section_open WHERE section_id = 'S00' AND part = 'free'", [three.lon, three.lat]))[0].on, true, 'the point lies on its open ground');
  assert.deepEqual((await bestOf({ low: 0 })).blocks.map((b) => b.rank), [2, 2, 1, 0]);
  assert.deepEqual((await bestOf({ low: 2 })).blocks.map((b) => b.rank), [2, 2]);
  assert.deepEqual((await bestOf({ least: three.room })).blocks.map((b) => b.section), ['S00'], 'too little room');
  assert.deepEqual((await bestOf({ ring: 2 })).blocks.map((b) => b.section), ['S00'], 'only near the new claim');
  // Only S20 in view: the block is told whole, and opened there.
  const [w, s] = [-117 + 2.4 * W, 39 + 0.4 * H];
  assert.deepEqual((await bestOf({ box: [w, s, w + 0.001, s + 0.001].join(',') })).blocks.map((b) => [b.section, b.sections, b.room]), [['S20', 3, three.room]]);
  assert.deepEqual((await bestOf({ box: '-100,30,-99,31' })).blocks, []);
  for (const wrong of [{ commodity: 'xx' }, { commodity: "au' OR 1" }, { days: 91 }, { ring: 5 }, { least: 0 }, { low: 4 }, { low: '' }, { box: '' }, { box: '1,2,3' }, { box: '-116,38,-118,40' }]) assert.equal((await bestOf(wrong)).status, 400, JSON.stringify(wrong));
});

test('a commodity added later has its list of best blocks at once, a leased one has none', async () => {
  const send = (path, method, data) => fetch(base + path, { method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: data && JSON.stringify(data) });
  await mine('g', 'Gold', point(0, 0));
  await mine('t', 'Tungsten', point(3, 0));
  await mine('p', 'Potassium', point(3, 0));
  await run();
  assert.equal((await bestOf({ commodity: 'w' })).status, 400, 'not followed yet');
  try {
    for (const code of ['w', 'k']) assert.equal((await send('/api/commodities', 'POST', { code })).status, 201);
    const { blocks } = await bestOf({ commodity: 'w' });
    const on = (await rows("SELECT section_id AS id FROM app.section_target WHERE found ? 'l_w'")).map((r) => r.id);
    assert.ok(blocks.length > 0 && blocks.every((b) => on.includes(b.section) && b.rank === 1));
    assert.equal(blocks.reduce((n, b) => n + b.sections, 0), on.length, 'every section with evidence is in one block');
    assert.equal((await bestOf({ commodity: 'k' })).status, 400, 'potash is leased, not staked');
  } finally {
    for (const code of ['w', 'k']) await send('/api/commodities/' + code, 'DELETE');
  }
});

test('a piece without section lines is ranked by squares: evidence counts only near it, and claims keep to the piece', async () => {
  // Four miles by two, as BLM draws an unsurveyed township: label 00.
  await db.query(`INSERT INTO land.township VALUES ('T9', 'NV', '9N 9E', ${at(10, 0, 0, 0, 4, 2)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, is_surveyed, geom) VALUES ('BIG', 'T9', 'NV', '00', false, ${at(10, 0, 0, 0, 4, 2)}), ('LONG', 'T9', 'NV', '06', true, ${at(20, 0, 0, 0, 3, 1)})`);
  await db.query(`INSERT INTO land.surface (agency_code, admin_state, land_class, geom) VALUES ('BLM', 'NV', 'open', ${at(10, 0, 0, 0, 4, 2)})`);
  await mine('g', 'Gold', point(10, 1)); // in the north-western square
  await db.query("INSERT INTO land.quarter_quarter (qq_id, plss_id, section_id, label, is_approximate, acres, geom) VALUES ('west', 'T9', 'BIG', 'Part 1', true, 40, " + at(10, 1, 0.3, 0.3, 0.25, 0.25) + "), ('east', 'T9', 'BIG', 'Part 2', true, 40, " + at(13, 0, 0.3, 0.3, 0.25, 0.25) + ')');
  await claim('U', null);
  await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom) VALUES ('U', 'BIG', '{}', 'listed_section', 'as_written', ${at(10, 0, 0, 0, 4, 2)})`);
  await run();
  const squares = await rows("SELECT section_id AS id, label, share FROM app.section_square WHERE cut_from = 'BIG' ORDER BY length(section_id), section_id");
  assert.deepEqual(squares.map((q) => q.label), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => 'square ' + n));
  near(squares.reduce((n, q) => n + q.share, 0), 1, 1e-6);
  assert.deepEqual((await rows("SELECT label FROM app.section_square WHERE cut_from = 'LONG' ORDER BY label")).map((r) => r.label), ['sec. 6 square 1', 'sec. 6 square 2', 'sec. 6 square 3']);
  assert.equal((await rows("SELECT count(*)::int AS n FROM app.section_square WHERE cut_from LIKE 'S%'"))[0].n, 0, 'a common section stays whole');
  // The record lies in square 1, so 2 km reach squares 2, 5 and 6, and not the far end.
  assert.deepEqual((await rows("SELECT section_id AS id FROM app.section_evidence WHERE commodity_code = 'au' ORDER BY 1")).map((r) => r.id), ['BIG#1', 'BIG#2', 'BIG#5', 'BIG#6']);
  // The claim lies somewhere in the piece: all of it is partly claimed, and it is taken off once.
  const open = await rows("SELECT section_id AS id, part, acres::float8 AS acres, land_acres::float8 AS land FROM app.section_open WHERE section_id LIKE 'BIG%'");
  assert.deepEqual([open.length, new Set(open.map((o) => o.part)).size, open.some((o) => o.id === 'BIG')], [8, 1, false]);
  near(open.reduce((n, o) => n + o.land - o.acres, 0), 20.66, 0.5);
  assert.equal((await rows("SELECT section_id AS id FROM land.section WHERE section_id LIKE 'BIG%'")).length, 1, 'the grid of BLM is untouched');

  const place = async (col, row) => { const [{ x, y }] = await rows(`SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (SELECT ${point(col, row)} AS p) z`); return (await fetch(base + '/api/explorer/place?' + new URLSearchParams({ lon: x, lat: y }))).json(); };
  const [here, far] = [await place(10, 1), await place(13, 0)];
  assert.deepEqual([here.section.label, here.section.cut_from, here.ranked.evidence.au?.rank, here.minerals.length > 0, here.placedClaims.length], ['square 1', 'BIG', 1, true, 1]);
  assert.deepEqual([far.section.label, far.ranked.evidence.au, far.placedClaims.length], ['square 8', undefined, 1]);
  near(here.section.acres, 640, 15);
  const { blocks } = await bestOf();
  const found = blocks.filter((b) => b.section.startsWith('BIG'));
  assert.deepEqual([found.length, found[0].sections], [1, 4]);
  assert.match(found[0].name, /^T9N R9E square \d, NV$/);
  const block = await (await fetch(base + '/api/explorer/block?' + new URLSearchParams({ section: 'BIG#2', commodity: 'au' }))).json();
  assert.deepEqual([block.sections, block.cells], [['BIG#1', 'BIG#2', 'BIG#5', 'BIG#6'], ['west']]);
  assert.deepEqual((await rows("SELECT app.ranked_id(section_id, geom) AS id FROM land.quarter_quarter WHERE section_id = 'BIG' ORDER BY qq_id")).map((r) => r.id), ['BIG#8', 'BIG#1']);
  await db.query("DELETE FROM land.quarter_quarter WHERE section_id = 'BIG'");
});

test('a section in two blocks gives the one asked for, or else the roomier', async () => {
  await claim('Q', at(0, 1, 0, 0.5, 0.5, 0.5)); // one quarter of S01 is only what the claim leaves
  await run();
  await db.query('DELETE FROM app.section_evidence');
  for (const id of ['S00', 'S01']) await db.query("INSERT INTO app.section_evidence VALUES ($1, 'au', 1)", [id]);
  await inTransaction(db, () => targets.rebuildBlocks(db));
  const block = async (what) => { const { part, sections } = await (await fetch(base + '/api/explorer/block?' + new URLSearchParams({ section: 'S01', commodity: 'au', ...what }))).json(); return [part, sections]; };
  assert.deepEqual(await block({}), ['free', ['S00', 'S01']]);
  assert.deepEqual(await block({ part: 'free' }), ['free', ['S00', 'S01']]);
  assert.deepEqual(await block({ part: 'partly' }), ['partly', ['S01']]);
  assert.deepEqual(await block({ section: 'S00', part: 'partly' }), [null, []]);
});
