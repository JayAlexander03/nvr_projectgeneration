// Recent staking: claims grouped by holder or by name, for each period; what the map reads; company websites. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { companyFields } = require('../src/companies/companies');
const { rebuildClaimOwners } = require('../src/sync/claim-owners');
const { syncStakingGroups } = require('../src/sync/staking-groups');
const { createTiles } = require('../src/tiles');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;
const [W, H] = [0.002, 0.005];
// Claims side by side, by column and row.
const at = (col, row = 0) => `ST_Multi(ST_MakeEnvelope(${-117 + col * W}, ${39 + row * H}, ${-117 + (col + 1) * W}, ${39 + (row + 1) * H}, 4326))`;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const get = async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };
const send = async (path, method, body) => { const r = await fetch(base + path, { method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const groups = async (days) => (await get('/api/explorer/staking?days=' + days)).body.groups;
const brief = (list) => list.map((g) => [g.kind, g.name, g.claims]).sort((a, b) => String(a).localeCompare(String(b)));

async function claim(serial, name, geom, { days = 10, holder = null, basis = 'source', open = true, state = 'NV' } = {}) {
  await db.query(`INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen, geom)
                  VALUES ($1, $2, 'lode', 'Active', $4, $5, now() - $3 * interval '1 day', now(), now(), ${geom ?? 'NULL'})`, [serial, name, days, open, state]);
  if (holder) await db.query(`INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen${basis === 'inferred' ? ', inferred_method, inferred_support, inferred_compared' : ''})
                              VALUES ($1, $2, $3, 'claims_nv', now(), now()${basis === 'inferred' ? ", 'name_stem', 3, 3" : ''})`, [serial, holder, basis]);
}
const work = async () => { await db.query('BEGIN'); await rebuildClaimOwners(db); await db.query('COMMIT'); return syncStakingGroups(db); };

test.before(async () => {
  scratch = await createScratchDatabase('staking');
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
test.beforeEach(async () => {
  await db.query('TRUNCATE claims.claim, claims.claim_owner, claims.claim_holder, claims.claimant, claims.claim_placement, claims.operation, claims.company, app.staking_group, app.staking_state, meta.sync_run RESTART IDENTITY CASCADE');
  await db.query("INSERT INTO claims.company (id, name, website) VALUES (1, 'Big Gold', 'https://www.biggold.com/'), (2, 'Second', NULL)");
  await db.query(`INSERT INTO claims.claimant (id, name_raw, name_norm, is_masked, company_id, company_basis) VALUES
    (1, 'BIG GOLD LLC', 'BIG GOLD', false, 1, 'owner'), (2, 'BIG GOLD US', 'BIG GOLD US', false, 1, 'owner'), (3, 'LONE CO', 'LONE', false, NULL, NULL), (4, 'XXXXXXXXXX', 'XXXXXXXXXX', true, NULL, NULL)`);
});

test('claims of one holder that touch are one group, whichever of its names holds them', async () => {
  await claim('A1', 'BG 1', at(0), { holder: 1 });
  await claim('A2', 'OTHER 7', at(1), { holder: 2, days: 20 });
  await claim('A3', 'BG 3', at(20), { holder: 1 });
  await claim('B1', 'LN 1', at(2), { holder: 3 });
  await claim('B2', 'LN 2', at(2), { holder: 3 }); // the same quarter section
  await claim('OLD', 'BG 9', at(3), { holder: 1, days: 500 });
  await claim('SHUT', 'BG 10', at(2), { holder: 1, open: false });
  await claim('AK', 'AK 1', at(4), { holder: 3, state: 'AK' });
  await work();
  assert.deepEqual(brief(await groups(90)), [['claimant', 'LONE', 2], ['company', 'Big Gold', 1], ['company', 'Big Gold', 2]]);
  const two = (await groups(30)).find((g) => g.kind === 'company' && g.claims === 2);
  const full = (await get('/api/explorer/staking/' + two.id)).body;
  assert.deepEqual([full.website, full.others, full.list.map((c) => c.serial), full.types], ['https://www.biggold.com/', { groups: 1, claims: 1 }, ['A1', 'A2'], [{ type: 'lode', n: 2 }]]);
  assert.ok(full.oldest < full.newest);
  assert.deepEqual([full.at, full.box], [two.at, two.box], 'where it lies, for the zoom button');
  assert.equal(full.box.length, 4);
  const area = (await rows('SELECT ST_Area(geom) / $2 AS a FROM app.staking_group WHERE id = $1', [two.id, W * H]))[0].a;
  assert.ok(Math.abs(area - 2) < 0.01, 'its outline covers both claims: ' + area);
});

test('a period holds its own claims, counted from the day the claims were copied', async () => {
  await claim('A1', 'BG 1', at(0), { holder: 1, days: 25 });
  await claim('A2', 'BG 2', at(1), { holder: 1, days: 45 });
  await claim('A3', 'BG 3', at(2), { holder: 1, days: 120 });
  await claim('A4', 'BG 4', at(3), { holder: 1, days: 300 });
  await work();
  const sizes = async () => Promise.all([30, 90, 180, 365].map(async (d) => (await groups(d)).reduce((n, g) => n + g.claims, 0)));
  assert.deepEqual(await sizes(), [1, 2, 3, 4]);
  await db.query("INSERT INTO meta.sync_run (source_code, status, started_at, finished_at) VALUES ('blm_claims_open', 'ok', now() - interval '20 days', now() - interval '20 days')");
  await work();
  assert.deepEqual(await sizes(), [2, 2, 3, 4], 'the last sync was 20 days ago');
  assert.equal((await get('/api/explorer')).body.staking.asOf, (await rows("SELECT to_char((now() - interval '20 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d"))[0].d);
});

test('without a holder, or with a hidden one, touching claims of one name are a group', async () => {
  await claim('U1', 'SPR 12', at(0));
  await claim('U2', 'SPR #13', at(1));
  await claim('U3', 'DX 1', at(2));
  await claim('U4', 'SPR 90', at(30));
  await claim('U5', '7', at(40));
  await claim('U6', null, at(41));
  await claim('P1', 'MINE 1', at(50), { holder: 4 });
  await claim('P2', 'YOURS 1', at(51), { holder: 4 });
  await claim('I1', 'BG 5', at(60), { holder: 1, basis: 'inferred' });
  await work();
  assert.deepEqual(brief(await groups(90)), [['company', 'Big Gold', 1], ['private', 'MINE', 1], ['private', 'YOURS', 1], ['unknown', null, 2], ['unknown', 'DX', 1], ['unknown', 'SPR', 1], ['unknown', 'SPR', 2]]);
  assert.deepEqual((await groups(90)).filter((g) => g.kind === 'company').map((g) => g.inferred), [1]);
  assert.ok(!JSON.stringify(await groups(90)).includes('XXXX'), 'the hidden name is not told');
});

test('a claim without a shape counts once, on the sections named for it; one with no place is told as missing', async () => {
  await claim('S', 'BG 1', null, { holder: 1 });
  await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom) VALUES
    ('S', 'S1', '{NE}', 'listed_section', 'as_written', ${at(0)}), ('S', 'S2', '{NW}', 'listed_section', 'as_written', ${at(1)})`);
  await claim('N', 'BG 2', null, { holder: 1 });
  await claim('NAK', 'BG 3', null, { state: 'AK' });
  await work();
  const { groups: found, missing } = (await get('/api/explorer/staking?days=90')).body;
  assert.deepEqual([brief(found), missing], [[['company', 'Big Gold', 1]], 1]);
});

test('a claim on sections far apart joins what lies on them into one group', async () => {
  await claim('A', 'BG 1', at(0), { holder: 1 });
  await claim('B', 'BG 2', at(40), { holder: 1 });
  await claim('C', 'BG 3', at(80), { holder: 1 });
  await claim('FAR', 'BG 4', at(120), { holder: 1 });
  for (const [serial, ...columns] of [['S', 1, 41], ['T', 42, 81]]) {
    await claim(serial, 'BG 9', null, { holder: 1 });
    for (const [i, col] of columns.entries()) await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom) VALUES ($1, $2, '{NE}', 'listed_section', 'as_written', ${at(col)})`, [serial, 'S' + i]);
  }
  await work();
  assert.deepEqual((await rows('SELECT serials FROM app.staking_group WHERE days = 90 ORDER BY cardinality(serials) DESC')).map((g) => g.serials), [['A', 'B', 'C', 'S', 'T'], ['FAR']]);
});

test('a claim that has left the year since the last sync still follows an edit', async () => {
  await claim('A1', 'BG 1', at(0), { holder: 1, days: 380 });
  await db.query("INSERT INTO meta.sync_run (source_code, status, started_at, finished_at) VALUES ('blm_claims_open', 'ok', now() - interval '20 days', now() - interval '20 days')");
  await work();
  assert.deepEqual(brief(await groups(365)), [['company', 'Big Gold', 1]]);
  assert.equal((await fetch(base + '/api/companies/1', { method: 'DELETE', headers: { 'x-nvr-app': '1' } })).status, 200);
  assert.deepEqual(brief(await groups(365)), [['claimant', 'BIG GOLD', 1]]);
});

test('an edit of a company regroups its claims and nothing else, and gives what a full run gives', async () => {
  await claim('A1', 'BG 1', at(0), { holder: 1 });
  await claim('B1', 'LN 1', at(1), { holder: 3 });
  await claim('U1', 'SPR 1', at(9));
  await work();
  const untouched = (await groups(90)).find((g) => g.kind === 'unknown').id;
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'LONE', companyId: 1 })).status, 200);
  assert.deepEqual(brief(await groups(90)), [['company', 'Big Gold', 2], ['unknown', 'SPR', 1]]);
  assert.equal((await groups(90)).find((g) => g.kind === 'unknown').id, untouched);
  const all = 'SELECT days, kind, company_id, name, serials FROM app.staking_group ORDER BY 1, 2, 3, 4, 5';
  const part = await rows(all);
  await work();
  assert.deepEqual(await rows(all), part);
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'LONE', companyId: null })).status, 200);
  assert.deepEqual(brief(await groups(90)), [['claimant', 'LONE', 1], ['company', 'Big Gold', 1], ['unknown', 'SPR', 1]]);
  assert.equal((await fetch(base + '/api/companies/1', { method: 'DELETE', headers: { 'x-nvr-app': '1' } })).status, 200);
  assert.deepEqual(brief(await groups(90)), [['claimant', 'BIG GOLD', 1], ['claimant', 'LONE', 1], ['unknown', 'SPR', 1]]);
});

test('a website is checked, saved without touching the claims, and told with the group', async () => {
  const site = (website) => companyFields({ name: 'A', website }).website;
  assert.deepEqual([site('www.example.com'), site(' http://example.com/a?b=1 '), site(''), site(undefined)], ['https://www.example.com/', 'http://example.com/a?b=1', null, null]);
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'example', 'https://me:pass@example.com', 'https://', 'a b.com', 'x'.repeat(301) + '.com']) assert.throws(() => site(bad), /website/i, bad);
  await claim('A1', 'BG 1', at(0), { holder: 1 });
  await work();
  const [{ id }] = await groups(90);
  assert.equal((await send('/api/companies/1', 'PUT', { name: 'Big Gold', website: 'biggold.example.com' })).status, 200);
  assert.equal((await get('/api/explorer/staking/' + id)).body.website, 'https://biggold.example.com/', 'the same group: nothing was worked out again');
  assert.equal((await send('/api/companies/1', 'PUT', { name: 'Big Gold', isTracked: false })).status, 200);
  assert.equal((await rows("SELECT tier FROM claims.claim_owner WHERE serial_number = 'A1'"))[0].tier, 'untracked', 'its tier still reaches its claims');
});

test('Notices and Plans are told with the group they lie on, and one by one; tiles hold both', async () => {
  await claim('A1', 'BG 1', at(0), { holder: 1 });
  const op = (serial, kind, geom, listed = true, days = 0) => db.query(`INSERT INTO claims.operation (serial_number, kind, case_name, operator_name, blm_created, first_seen, last_seen, is_listed, geo_state, geom) VALUES ($1, $2, 'Dig', 'BIG GOLD LLC', now() - $4 * interval '1 day', now(), now(), $3, 'NV', ${geom})`, [serial, kind, listed, days]);
  await op('NVNV1', 'plan', at(0));
  await op('NVNV2', 'notice', at(30));
  await op('NVNV3', 'notice', at(0), false);
  await op('NVNV4', 'notice', 'NULL');
  await op('NVNV5', 'notice', 'NULL', true, 200);
  await work();
  const [{ id, at: [lon, lat] }] = await groups(90);
  assert.deepEqual((await get('/api/explorer/staking/' + id)).body.operations.map((p) => p.serial), ['NVNV1']);
  assert.deepEqual((await get('/api/explorer/staking?days=90')).body.operations, { all: 4, allMissing: 2, recent: 3, recentMissing: 1 });
  const one = (await get('/api/explorer/operations/nvnv2')).body;
  assert.deepEqual([one.kind, one.company?.name, one.company?.website], ['notice', 'Big Gold', 'https://www.biggold.com/']);
  assert.equal((await get('/api/explorer/operations/NVNV3')).status, 404);
  const z = 10;
  const x = Math.floor(((lon + 180) / 360) * 2 ** z);
  const y = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z);
  const tiles = createTiles(pool);
  assert.ok((await tiles.get('staking-groups', z, x, y)).includes('newest'));
  assert.ok((await tiles.get('operations', z, x, y)).includes('NVNV1'));
});

test('wrong questions are refused, and before the first run the map is told so', async () => {
  assert.deepEqual([(await get('/api/explorer')).body.staking.built, (await get('/api/explorer/staking?days=90')).body.groups], [false, []]);
  for (const path of ['staking?days=91', 'staking', 'staking/abc']) assert.equal((await get('/api/explorer/' + path)).status, 400, path);
  assert.equal((await get('/api/explorer/staking/999')).status, 404);
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'LONE', companyId: 1 })).status, 200, 'an edit before the first run');
});
