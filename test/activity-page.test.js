// The step that works out the rows of the Activity page, and the page's routes, against a scratch database.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncActivity, cutStakings, matchRows } = require('../src/sync/activity');
const { syncClaimOwners } = require('../src/sync/claim-owners');
const { statedName } = require('../src/stated');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;
const who = {};

const A = 'NV210260N0480E0';
const B = 'NV210270N0480E0';
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
// Squares of about 200 m side by side: numbers that follow each other touch, others do not.
const square = (nr, lat = 39.05) => `ST_Multi(ST_MakeEnvelope(${-117 + nr * 0.002}, ${lat}, ${-117 + (nr + 1) * 0.002}, ${lat + 0.002}, 4326))`;

async function send(path, { method = 'GET', body, app = true } = {}) {
  const reply = await fetch(base + path, { method, headers: { ...(app ? { 'x-nvr-app': '1' } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, data: await reply.json() };
}
const post = (path, body) => send(path, { method: 'POST', body });
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const page = async (query = '') => (await send('/api/activity?days=90&least=1&rows=all' + query)).data;
const brief = (r) => [r.kind, r.holder, r.n, r.firstDay, r.lastDay];
const staked = async (query = '') => (await page('&kind=staking' + query)).rows;
const rowOf = async (serial) => (await rows('SELECT activity_id::int AS id FROM app.activity_claim WHERE serial_number = $1 AND NOT is_over', [serial]))[0]?.id;

async function hold(serial, holder) {
  await db.query(`INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, location_date, first_seen, last_seen) VALUES ($1, $2, 'source', 'claims_nv', $3, $4, $4)`, [serial, holder, daysAgo(100), today]);
}
async function claim(serial, entered, nr, holder, { plss = A, state = 'NV', open = true, name = serial } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen, geom)
     VALUES ($1, $5, 'lode', 'Active', $4, $2, $3::date + interval '9 hours', '2026-12-25', '2026-12-25', ${nr === null ? 'NULL' : square(nr)})`, [serial, state, daysAgo(entered), open, name]);
  if (plss) await db.query('INSERT INTO claims.claim_township (serial_number, plss_id, is_placed) VALUES ($1, $2, false)', [serial, plss]);
  if (holder) await hold(serial, holder);
}
async function closedClaim(serial, closed, plss, share) {
  await db.query(
    `INSERT INTO claims.closed_claim (serial_number, claim_name, acres, geo_state, closed_about, closed_basis, first_seen, last_seen, is_listed, plss_id, open_share, geom)
     VALUES ($1, $1, 20.4, 'NV', $2, 'blm_modified', '2026-12-25', '2026-12-25', true, $3, $4, ${square(40)})`, [serial, daysAgo(closed), plss, share]);
}
async function operation(serial, kind, entered, { listed = true, operator = 'BIG SUB', commodity = 'GOLD, LODE' } = {}) {
  await db.query(
    `INSERT INTO claims.operation (serial_number, kind, case_name, operator_name, commodity, disposition, geo_state, first_seen, last_seen, blm_created, is_listed, unlisted_seen, plss_id, geom)
     VALUES ($1, $2, $1 || ' project', $5, $6, 'Pending', 'NV', '2026-12-25', '2026-12-25', $3::date, $4, CASE WHEN $4 THEN NULL ELSE $8::date END, $7, ${square(20)})`,
    [serial, kind, daysAgo(entered), listed, operator, commodity, A, today]);
}
const sync = async () => { await syncClaimOwners(db); return syncActivity(db); };

test.before(async () => {
  scratch = await createScratchDatabase('activity_page');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query(`INSERT INTO land.state (code, name, geom) VALUES ('NV', 'Nevada', ST_Multi(ST_MakeEnvelope(-120, 35, -114, 42, 4326)))`);
  for (const [id, y, label] of [[A, 39, '26N 48E'], [B, 39.1, '27N 48E']]) {
    await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ($1, 'NV', $3, ST_Multi(ST_MakeEnvelope(-117, $2::float8, -116.9, $2::float8 + 0.1, 4326)))`, [id, y, label]);
  }
  const company = async (name, tracked = true) => (await db.query('INSERT INTO claims.company (name, is_tracked) VALUES ($1, $2) RETURNING id', [name, tracked])).rows[0].id;
  const person = async (name, of = null, masked = false) => (await db.query(
    `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked, company_id, company_basis) VALUES ($1, $1, CASE WHEN $3 THEN NULL ELSE md5($1) END, $3, $2::int, CASE WHEN $2::int IS NOT NULL THEN 'owner' END) RETURNING id`, [name, of, masked])).rows[0].id;
  who.bigGold = await company('Big Gold');
  who.big = await person('BIG SUB', who.bigGold);
  who.other = await person('BIG SUB TWO', who.bigGold);
  who.lone = await person('LONE STAKER');
  who.hidden = await person('Private Individuals', null, true);
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});

test('a staking is what touches and was entered within a week of the first claim', () => {
  const beside = new Map([[1, [2]], [2, [1, 3]], [3, [2]]]);
  const cut = (...claims) => cutStakings(claims.map(([serial, day, ...nodes]) => ({ serial, day, nodes })), beside, 7).map((s) => s.map((c) => c.serial).sort().join(''));
  assert.deepEqual(cut(['a', 0, 1], ['b', 3, 2], ['c', 7, 3]), ['abc'], 'also through a claim between them');
  assert.deepEqual(cut(['a', 0, 1], ['b', 5, 2], ['c', 8, 3]), ['ab', 'c'], 'counted from the first, not from the last one before');
  assert.deepEqual(cut(['a', 0, 1], ['c', 0, 3]), ['a', 'c'], 'two areas of one day');
  assert.deepEqual(cut(['a', 0, 1], ['c', 2, 3], ['b', 10, 2]), ['a', 'c', 'b'], 'a claim entered later does not join them');
  assert.deepEqual(cut(['a', 0, 1], ['b', 0, 1], ['c', 0, 9]), ['ab', 'c'], 'claims that share one shape');
  assert.deepEqual(cut(['a', 0, 1, 9], ['b', 0, 9]), ['ab'], 'a claim on two sections');
});

test('a staking goes on as the row that shares most of its claims', () => {
  const c = (...was) => was.map((x) => ({ was: x }));
  assert.deepEqual(matchRows([c(5, 5, 6), c(5, null), c(null)]), [5, null, null]);
  assert.deepEqual(matchRows([c(5), c(6, 6, 5, 5, 5)]), [null, 5], 'the larger share first');
  assert.deepEqual(matchRows([c(5, 5, 6, 6)]), [5], 'two rows become one');
});

test('the commodity of a case in plain words', () => {
  assert.deepEqual(['GOLD, PLACER', 'Gold', 'URANIUM, (U308 CONTENT)', 'URANIUM AND OTHER MIN', 'METALS, PRECIOUS', 'To Be Defined', 'NONE', '', null, 'GYPSUM-S', 'GEMSTONE, SEMIPREC SIL', 'FLUORSPAR'].map(statedName),
    ['Gold', 'Gold', 'Uranium', 'Uranium', 'Precious metals', null, null, null, null, 'Gypsum', 'Gemstones', 'Fluorite']);
});

test('the first run fills the last 90 days, one row per staking, closing day and case, and marks nothing as new', async () => {
  // Big Gold: one block over three days (two of its names), another area the same day, and the same block again two weeks later.
  await claim('A1', 40, 0, who.big); await claim('A2', 38, 1, who.other); await claim('A3', 36, 2, who.big);
  await claim('A4', 40, 9, who.big);
  await claim('A5', 20, 3, who.big);
  await claim('L1', 40, 4, who.lone); // beside, but of another holder
  await claim('U1', 3, 12, null, { name: 'SPR 1' }); await claim('U2', 2, 13, null, { name: 'SPR 2' }); await claim('U3', 2, 14, null, { name: 'ZED 1' });
  await claim('P1', 5, 16, who.hidden, { name: 'JOE 1' });
  await claim('N1', 4, null, who.lone, { plss: B }); await claim('N2', 4, null, who.lone, { plss: B }); await claim('N3', 4, null, who.lone, { plss: null }); // no shape
  await claim('O1', 95, 18, who.big); // older than the page shows: in the archive
  await claim('O2', 120, 19, who.big); // before the first day
  await claim('X1', 1, 5, who.big, { state: 'AK' }); await claim('X2', 1, 6, who.big, { open: false });
  await closedClaim('K1', 10, A, 0); await closedClaim('K2', 10, A, 0.05); await closedClaim('K3', 9, A, 0); await closedClaim('K4', 10, A, 0.9); await closedClaim('K5', 10, null, null);
  await db.query("INSERT INTO claims.past_party (name_norm, name) VALUES ('OLD MINER', 'Old Miner Inc')");
  await db.query("INSERT INTO claims.past_claim (id, serial, party_id, was_open) SELECT 1, 'K1', id, true FROM claims.past_party");
  await operation('C1', 'notice', 6); await operation('C2', 'plan', 300, { operator: 'NOBODY KNOWN LLC' }); await operation('C3', 'plan', 400, { listed: false, operator: null });

  const run = await sync();
  assert.equal(run.status, 'ok');
  assert.match(run.message, /First run: from /);
  const d = await page();
  assert.deepEqual(d.rows.filter((r) => r.kind === 'staking').map(brief), [
    ['staking', 'SPR', 2, daysAgo(3), daysAgo(2)], ['staking', 'ZED', 1, daysAgo(2), daysAgo(2)], ['staking', 'LONE STAKER', 2, daysAgo(4), daysAgo(4)], ['staking', 'LONE STAKER', 1, daysAgo(4), daysAgo(4)],
    ['staking', 'JOE', 1, daysAgo(5), daysAgo(5)], ['staking', 'Big Gold', 1, daysAgo(20), daysAgo(20)], ['staking', 'Big Gold', 3, daysAgo(40), daysAgo(36)],
    ['staking', 'LONE STAKER', 1, daysAgo(40), daysAgo(40)], ['staking', 'Big Gold', 1, daysAgo(40), daysAgo(40)],
  ]);
  assert.deepEqual(d.rows.filter((r) => r.kind !== 'staking').map((r) => [...brief(r), r.holderKind, r.companyId, r.stated]), [
    ['operation_gone', null, 1, today, today, 'unknown', null, 'Gold'], ['operation_new', 'Big Gold', 1, daysAgo(6), daysAgo(6), 'company', who.bigGold, 'Gold'],
    ['closed', null, 1, daysAgo(9), daysAgo(9), 'unknown', null, null], ['closed', 'OLD MINER', 2, daysAgo(10), daysAgo(10), 'other', null, null],
  ], 'an old case is taken as known; the former holder is the one of March 2025');
  assert.deepEqual([d.fresh, d.late, d.filed, d.rows.some((r) => r.isNew)], [0, 0, 1, false]);
  assert.deepEqual([(await send('/api/activity/count')).data.fresh, d.states, d.commodities], [0, ['NV'], ['Gold']]);
  const block = d.rows.find((r) => r.n === 3);
  assert.deepEqual([block.detail.places, block.detail.townships, block.detail.locatedFrom, block.lon, block.isTracked], [[{ n: 3, label: 'T26N R48E', state: 'NV', lon: -116.95, lat: 39.05 }], 1, daysAgo(100), -116.997, true]);
  assert.deepEqual((await page('&show=filed')).rows.map(brief), [['staking', 'Big Gold', 1, daysAgo(95), daysAgo(95)]]);
});

test('the page sorts, filters, limits and exports', async () => {
  const get = async (query) => (await send('/api/activity?' + query)).data;
  // As it opens: 30 days, tracked companies of any size, others from 5 claims.
  const usual = await get('');
  assert.deepEqual(usual.rows.filter((r) => r.kind === 'staking').map((r) => r.holder), ['Big Gold']);
  assert.equal(usual.small, 5);
  assert.deepEqual((await staked('&sort=claims')).slice(0, 2).map((r) => r.n), [3, 2]);
  assert.equal((await staked('&sort=claims&dir=asc')).at(-1).n, 3);
  assert.deepEqual((await staked('&sort=company')).map((r) => r.holder).slice(0, 4), ['Big Gold', 'Big Gold', 'Big Gold', 'LONE STAKER']);
  for (const dir of ['asc', 'desc']) assert.deepEqual((await staked('&sort=company&dir=' + dir)).slice(-3).map((r) => r.holderKind).sort(), ['private', 'unknown', 'unknown'], 'without a name last either way');
  assert.deepEqual((await page('&sort=activity')).rows.at(-1).kind, 'operation_gone');
  assert.deepEqual((await page('&kind=cases')).rows.map((r) => r.caseNumber), ['C3', 'C1']);
  assert.deepEqual((await page('&kind=closed&state=NV')).rows.length, 2);
  assert.equal((await page('&state=UT')).rows.length, 0);
  assert.deepEqual((await page('&commodity=Gold')).rows.map((r) => r.caseNumber), ['C3', 'C1']);
  assert.deepEqual([(await page('&q=big%20g')).rows.length, (await page('&q=T27N')).rows.length, (await page('&q=A3')).rows.length, (await page('&q=%25')).rows.length], [4, 1, 1, 0]);
  assert.equal((await get('days=7&least=1&kind=staking')).rows.length, 5);
  for (const bad of ['days=8', 'kind=news', 'sort=place', 'dir=up', 'rows=1000', 'least=x', 'state=nv1', 'show=all']) assert.equal((await send('/api/activity?' + bad)).status, 400, bad);

  await db.query("UPDATE claims.operation SET case_name = '=1+1, \"x\"' WHERE serial_number = 'C1'");
  await sync();
  const reply = await fetch(base + '/api/activity.csv?days=90&least=1&kind=cases');
  assert.match(reply.headers.get('content-disposition'), /activity-\d{4}-\d\d-\d\d\.csv/);
  const lines = (await reply.text()).trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[2], /,New Notice,Big Gold,Tracked company,.*,"'=1\+1, ""x""",C1,Gold,/);
});

test('a later run adds what is new, names holders, and keeps the number and the place of a row', async () => {
  assert.match((await syncActivity(db)).message, /^0 new stakings \(0 claims new in all\), 0 township days with closed claims, 0 new Notices and Plans, 0 cases no longer listed\./);
  const [block, spr, zed] = [await rowOf('A1'), await rowOf('U1'), await rowOf('U3')];
  assert.deepEqual((await post('/api/activity/' + block + '/file')).data, { filed: true });
  assert.deepEqual((await post('/api/activity/' + spr + '/file')).data, { filed: true });
  assert.deepEqual((await post('/api/activity/' + zed + '/file')).data, { filed: true });
  assert.deepEqual((await page('&show=filed')).filed, 4);
  // The listing names the block of SPR and of ZED: they touch and are of one holder, so they are one staking. A claim is entered late in Big Gold's block.
  await hold('U1', who.big); await hold('U2', who.big); await hold('U3', who.big);
  await claim('A6', 37, 3, who.big);
  // One claim of the block closed: it stays in its row.
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'A2'");
  await db.query("DELETE FROM claims.claim_holder WHERE serial_number = 'A2'");
  // Closings: one more on a day there is a row for; a case that is listed late, and one that comes back.
  await closedClaim('K6', 9, A, 0);
  await operation('C4', 'plan', 200);
  await db.query("UPDATE claims.operation SET is_listed = true, unlisted_seen = NULL WHERE serial_number = 'C3'");
  await sync();
  assert.deepEqual([await rowOf('A1'), await rowOf('A6'), await rowOf('A2')], [block, block, block]);
  assert.deepEqual([await rowOf('U1'), await rowOf('U3')], [spr, spr]);
  assert.equal((await rows('SELECT 1 FROM app.activity WHERE id = $1', [zed])).length, 0);
  const d = await page();
  const grown = d.rows.find((r) => r.id === block);
  assert.deepEqual([...brief(grown), grown.isNew], ['staking', 'Big Gold', 4, daysAgo(40), daysAgo(36), true], 'back from the archive, since a claim was added');
  assert.deepEqual((await send('/api/activity/' + block)).data.closed, 1);
  const filed = (await page('&show=filed')).rows;
  assert.deepEqual(filed.map((r) => [r.id, r.holder, r.n, r.isLate]).slice(0, 1), [[spr, 'Big Gold', 3, true]], 'a name alone leaves a filed row filed, and says so');
  assert.deepEqual(filed.find((r) => r.caseNumber === 'C4').isLate, true, 'a case listed after its 90 days is news in the archive');
  assert.deepEqual([d.late, d.fresh], [2, 2]);
  assert.deepEqual(d.rows.filter((r) => r.kind === 'closed').map((r) => [r.n, r.isNew]), [[2, true], [2, false]]);
  assert.equal((await page('&new=1')).rows.length, 2);
  assert.equal((await send('/api/activity/count')).data.fresh, 2);
});

test('what is new is counted from the last visit, and its marks stay for this one', async () => {
  const { readAt } = await page();
  assert.equal((await send('/api/activity/look', { method: 'POST', body: { upTo: readAt }, app: false })).status, 403);
  assert.equal((await post('/api/activity/look', { upTo: 'x' })).status, 400);
  await db.query("UPDATE app.activity_state SET looked_at = looked_at - interval '2 hours', marks_from = marks_from - interval '2 hours'");
  assert.deepEqual((await post('/api/activity/look', { upTo: readAt })).data, { fresh: 0 });
  assert.equal((await page()).fresh, 2, 'opened again within the hour: the same visit');
  await db.query("UPDATE app.activity_state SET looked_at = looked_at + interval '1 millisecond' - interval '0 hours', marks_from = looked_at");
  assert.equal((await page()).fresh, 0);
});

test('the first reading of a visit has the marks of that visit', async () => {
  const at = (sql) => db.query("UPDATE app.activity_state SET " + sql);
  await at("looked_at = now() - interval '3 days', marks_from = now() - interval '9 days'");
  await db.query("UPDATE app.activity SET news_at = CASE WHEN case_number = 'C1' THEN now() - interval '5 days' WHEN case_number = 'C3' THEN now() - interval '1 day' END");
  assert.deepEqual((await page('&visit=1')).rows.filter((r) => r.isNew).map((r) => r.caseNumber), ['C3'], 'not what the last visit has seen');
  const d = await page('&visit=1');
  await post('/api/activity/look', { upTo: d.readAt });
  assert.deepEqual((await page()).rows.filter((r) => r.isNew).map((r) => r.caseNumber), ['C3']);
  await db.query('UPDATE app.activity SET news_at = NULL');
});

test('a row is filed by its age, and one brought back after that stays', async () => {
  const old = await rowOf('O1');
  assert.deepEqual((await post('/api/activity/' + old + '/restore')).data, { filed: false });
  assert.ok((await page()).rows.some((r) => r.id === old));
  assert.ok(!(await send('/api/activity?days=30&least=1')).data.rows.some((r) => r.id === old));
  await sync();
  assert.ok((await page()).rows.some((r) => r.id === old), 'also after a sync');
  await post('/api/activity/' + old + '/file');
  // One filed early and brought back is filed by its age again.
  const young = await rowOf('A5');
  await post('/api/activity/' + young + '/file'); await post('/api/activity/' + young + '/restore');
  assert.deepEqual(await rows('SELECT filed FROM app.activity WHERE id = $1', [young]), [{ filed: null }]);
  await db.query('UPDATE app.activity SET last_day = last_day - 71 WHERE id = $1', [young]);
  assert.ok((await page('&show=filed')).rows.some((r) => r.id === young));
  await sync();
  assert.ok((await page()).rows.some((r) => r.id === young));
  for (const [path, want] of [['999999/file', 404], ['x/file', 404], ['candidates/999999/file', 404]]) assert.equal((await post('/api/activity/' + path)).status, want, path);
  assert.equal((await send('/api/activity/999999')).status, 404);
});

test('a claim that closes, is active again and closes once more, and a case that leaves the list twice, are news again', async () => {
  const before = (await rows("SELECT count(*)::int AS n FROM app.activity WHERE kind = 'closed'"))[0].n;
  await claim('K3', 200, 41, null, { plss: null });
  await sync();
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'K3'");
  await db.query("UPDATE claims.closed_claim SET closed_about = $1 WHERE serial_number = 'K3'", [daysAgo(1)]);
  await sync();
  assert.equal((await rows("SELECT count(*)::int AS n FROM app.activity WHERE kind = 'closed'"))[0].n, before + 1);
  await db.query("UPDATE claims.operation SET is_listed = false, unlisted_seen = $1 WHERE serial_number = 'C3'", [today]);
  await sync();
  assert.equal((await rows("SELECT count(*)::int AS n FROM app.activity WHERE case_number = 'C3'"))[0].n, 2);
});

test('an edit of a company shows at once, and a company that is deleted leaves its rows', async () => {
  const { status } = await send('/api/claimants/company', { method: 'PUT', body: { name: 'LONE STAKER', companyId: who.bigGold } });
  assert.equal(status, 200);
  assert.ok((await staked()).every((r) => r.holder !== 'LONE STAKER'));
  await send('/api/claimants/company', { method: 'PUT', body: { name: 'LONE STAKER', companyId: null } });
  const lone = (await staked()).filter((r) => r.holder === 'LONE STAKER');
  assert.ok(lone.length === 3 && lone.every((r) => r.holderKind === 'claimant' && r.companyId === null));
  const n = (await page()).rows.length;
  assert.equal((await send('/api/companies/' + who.bigGold, { method: 'DELETE' })).status, 200);
  const after = await page();
  assert.equal(after.rows.length, n);
  assert.ok(after.rows.every((r) => r.holder !== 'Big Gold' && r.companyId === null));
  await sync();
  assert.ok((await staked()).some((r) => r.holder === 'BIG SUB'));
});

test('the ground of a row is told as it is now, and its strong commodities go in the table', async () => {
  const C = 'NV210290N0480E0';
  const box = (x, y, w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + w}, 4326))`;
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('${C}', 'NV', '29N 48E', ${box(-117, 40, 0.1)})`);
  for (const s of ['S1', 'S2']) await claim(s, 1, 0, who.lone, { plss: C });
  await db.query(`UPDATE claims.claim SET geom = ${box(-116.99, 40.01, 0.01)} WHERE serial_number IN ('S1', 'S2')`);
  for (const s of ['G1', 'G2', 'G3']) await closedClaim(s, 1, C, 0);
  await db.query(`UPDATE claims.closed_claim k SET geom = v.g FROM (VALUES ('G1', ${box(-116.98, 40.01, 0.01)}), ('G2', ${box(-116.96, 40.05, 0.01)}), ('G3', ${box(-116.92, 40.08, 0.01)})) AS v (id, g) WHERE k.serial_number = v.id`);
  await db.query(`INSERT INTO land.surface (agency_code, land_class, geom) VALUES ('DOD', 'excluded', ${box(-116.93, 40.07, 0.03)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('N1', '${C}', 'NV', '1', ${box(-116.98, 40.01, 0.01)}), ('N2', '${C}', 'NV', '2', ${box(-116.96, 40.05, 0.01)}), ('N3', '${C}', 'NV', '3', ${box(-116.97, 39.6, 0.01)})`);
  await db.query(`INSERT INTO app.section_open (section_id, part, state, acres, acres_nm, land_acres, geom) VALUES ('N1', 'free', 'NV', 230, 230, 230, ${box(-116.98, 40.01, 0.01)}),
    ('N2', 'partly', 'NV', 23, 23, 230, ${box(-116.96, 40.05, 0.01)}), ('N3', 'free', 'NV', 230, 230, 230, ${box(-116.97, 39.6, 0.01)})`);
  await db.query(`INSERT INTO app.section_target VALUES ('N1', 'free', '{"l_au": 1, "r_au": 25, "l_cu": 2, "r_cu": 25, "l_ag": 2, "r_ag": 19}'), ('N2', 'partly', '{"l_au": 2, "r_au": 25}'), ('N3', 'free', '{"l_au": 3, "r_au": 50, "l_ag": 3, "r_ag": 50}')`);
  assert.match((await sync()).message, /Ground is not ranked yet/);
  const [near, fell] = [await rowOf('S1'), await rowOf('G1')];
  assert.deepEqual((await send('/api/activity/' + near)).data.ground, null);
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('cell_targets', 'ok', now())");
  await sync();
  const found = Object.fromEntries((await page()).rows.map((r) => [r.id, r.nearby.map((e) => [e.code, e.rank, e.strong])]));
  assert.deepEqual(found[near], [['au', 1, false], ['cu', 2, true]], 'not ground far away, nor silver without room');
  assert.deepEqual((await page('&commodity=Copper')).rows.map((r) => r.id).sort((a, b) => a - b), [near, fell].sort((a, b) => a - b), 'the closed claims lie on that ground themselves');
  const ground = (await send('/api/activity/' + fell)).data.ground;
  assert.deepEqual([ground.open, ground.more, ground.claims.map((c) => [c.serial, c.free > 200, c.manager])], [2, 0, [['G1', true, null], ['G2', false, null], ['G3', false, 'DOD']]]);
  assert.deepEqual((await send('/api/activity/' + near)).data.ground.sections, 1);
  // One that has an active claim on it again is left out.
  await db.query("UPDATE claims.closed_claim SET open_share = 1 WHERE serial_number = 'G1'");
  assert.deepEqual((await send('/api/activity/' + fell)).data.ground.claims.map((c) => c.serial), ['G2', 'G3']);
});

test('claims that closed stay in their row and keep its place', async () => {
  const D = 'NV210310N0480E0';
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('${D}', 'NV', '31N 48E', ST_Multi(ST_MakeEnvelope(-117, 41, -116.9, 41.1, 4326)))`);
  for (const s of ['T1', 'T2', 'T3']) { await claim(s, 6, null, who.lone, { plss: D }); await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, basis, reading, geom) VALUES ($1, 'NV-1', 'land_description', 'as_written', ${square(0, 41.05)})`, [s]); }
  await claim('T4', 6, 1, who.lone, { plss: D });
  await db.query(`UPDATE claims.claim SET geom = ${square(1, 41.05)} WHERE serial_number = 'T4'`);
  await sync();
  const id = await rowOf('T1');
  const seen = async () => { const r = (await page()).rows.find((x) => x.id === id); return [r.n, r.holder, r.detail.places.map((p) => [p.label, p.n]), r.detail.unplaced, r.lon !== null]; };
  const want = [4, 'LONE STAKER', [['T31N R48E', 4]], 0, true];
  assert.deepEqual(await seen(), want);
  // As the steps before do it: a closed claim has no township, no placement and no owner any more.
  const close = async (serials) => {
    await db.query('UPDATE claims.claim SET is_open = false WHERE serial_number = ANY ($1)', [serials]);
    for (const t of ['claim_township', 'claim_placement']) await db.query('DELETE FROM claims.' + t + ' WHERE serial_number = ANY ($1)', [serials]);
    await sync(); await sync();
  };
  await close(['T1']);
  assert.deepEqual(await seen(), want);
  await close(['T2', 'T3', 'T4']);
  assert.deepEqual(await seen(), want);
  // Its holder is linked to a company afterwards.
  const parent = (await rows("INSERT INTO claims.company (name) VALUES ('Late Parent') RETURNING id"))[0].id;
  assert.equal((await send('/api/claimants/company', { method: 'PUT', body: { name: 'LONE STAKER', companyId: parent } })).status, 200);
  assert.equal((await seen())[1], 'Late Parent');
  await send('/api/claimants/company', { method: 'PUT', body: { name: 'LONE STAKER', companyId: null } });
  assert.equal((await seen())[1], 'LONE STAKER');
});

test('a block that splits when part of it is named, and blocks that join, keep their place and are news', async () => {
  const E = 'NV210320N0480E0';
  await db.query(`INSERT INTO land.township (plss_id, state, label, geom) VALUES ('${E}', 'NV', '32N 48E', ST_Multi(ST_MakeEnvelope(-117, 41.2, -116.9, 41.3, 4326)))`);
  for (let i = 0; i < 5; i += 1) { await claim('V' + i, 8, i, null, { plss: E, name: 'VAL ' + i }); await db.query(`UPDATE claims.claim SET geom = ${square(i, 41.25)} WHERE serial_number = 'V' || $1`, [String(i)]); }
  // Without a holder, a name or a place there is nothing to join by.
  await claim('W1', 8, null, null, { plss: null, name: null }); await claim('W2', 8, null, null, { plss: null, name: null });
  await sync();
  assert.notEqual(await rowOf('W1'), await rowOf('W2'));
  const block = await rowOf('V0');
  await post('/api/activity/' + block + '/file');
  const about = async (serial) => (await rows('SELECT id::int AS id, n, filed, news_at IS NOT NULL AND news_at > now() - interval \'20 seconds\' AS news, late_at IS NOT NULL AS late FROM app.activity WHERE id = $1', [await rowOf(serial)]))[0];
  await db.query('UPDATE app.activity SET news_at = NULL, late_at = NULL');
  // The smaller part is named: a row of its own, filed as the block was, and said to have news.
  await hold('V3', who.lone); await hold('V4', who.lone);
  await sync();
  const part = await about('V3');
  assert.deepEqual([part.id === block, part.n, part.filed, part.news, part.late], [false, 2, true, true, true]);
  assert.deepEqual(await about('V0'), { id: block, n: 3, filed: true, news: false, late: false });
  // The rest is named too, and one of the two rows had been brought back: the joined row is not hidden.
  await post('/api/activity/' + part.id + '/restore');
  for (const s of ['V0', 'V1', 'V2']) await hold(s, who.lone);
  await sync();
  const whole = await about('V0');
  assert.deepEqual([whole.id, whole.n, whole.filed, whole.news], [block, 5, null, true]);
});

test('a hidden name is said to be hidden, a case listed again says so, and a row in use by a sync is not waited for', async () => {
  await closedClaim('H1', 3, B, 0);
  await hold('H1', who.hidden).catch(() => {});
  await db.query("INSERT INTO claims.past_claim (id, serial, party_id, was_open) SELECT 2, 'H1', id, true FROM claims.past_party");
  await db.query("UPDATE claims.operation SET is_listed = true, unlisted_seen = NULL WHERE serial_number = 'C3'");
  await sync();
  const d = await page();
  assert.deepEqual(d.rows.filter((r) => r.kind === 'closed' && r.detail.places[0].label === 'T27N R48E').map((r) => [r.holderKind, r.holder]), [['private', null]]);
  assert.ok(d.rows.filter((r) => r.kind === 'operation_gone').every((r) => r.detail.listedAgain === true));
  assert.ok((await page('&q=' + encodeURIComponent('T27N R48E, NV'))).rows.length > 0);
  const id = d.rows[0].id;
  await db.query('BEGIN');
  await db.query('UPDATE app.activity SET n = n WHERE id = $1', [id]);
  assert.equal((await post('/api/activity/' + id + '/file')).status, 409);
  await db.query('ROLLBACK');
  assert.equal((await post('/api/activity/' + id + '/file')).status, 200);
});
