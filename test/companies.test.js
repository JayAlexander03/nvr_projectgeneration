// The Companies page's data and the owner's edits, through the server,
// against a scratch database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { syncClaimOwners } = require('../src/sync/claim-owners');
const { loadReviewFile } = require('../src/companies/review-file');
const { companyFields } = require('../src/companies/companies');
const { LOCK_KEY } = require('../src/sync/run');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;

test.before(async () => {
  scratch = await createScratchDatabase('companies');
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

const rows = async (sql, args) => (await db.query(sql, args)).rows;

async function send(path, method = 'GET', body, headers = { 'x-nvr-app': '1' }) {
  const reply = await fetch(base + path, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: reply.status, data: await reply.json() };
}

async function claim(serial, enteredDaysAgo, { open = true, state = 'NV' } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen)
     VALUES ($1, $1 || ' claim', 'lode', 'Active', $2, $3, date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - $4 * interval '1 day',
             '2026-12-25', '2026-12-25')`,
    [serial, open, state, enteredDaysAgo]
  );
}
async function claimant(raw, norm = raw, { masked = false } = {}) {
  return (
    await db.query(
      `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked)
       VALUES ($1, $2, CASE WHEN $3 THEN NULL ELSE md5($1) END, $3) RETURNING id`,
      [raw, norm, masked]
    )
  ).rows[0].id;
}
async function holds(serial, claimantId, { basis = 'source', located = null, current = true } = {}) {
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, location_date, first_seen, last_seen, is_current, inferred_method)
     VALUES ($1, $2, $3, $4, $5, '2026-12-25', '2026-12-25', $6, $7)`,
    [serial, claimantId, basis, basis === 'source' ? 'claims_nv' : 'claims_inferred', located, current, basis === 'inferred' ? 'name_stem' : null]
  );
}
const tiers = async () => Object.fromEntries(
  (await rows('SELECT serial_number, tier, company_id FROM claims.claim_owner ORDER BY 1')).map((r) => [r.serial_number, r.tier + (r.company_id ? ' ' + r.company_id : '')])
);

const HEAD = 'claimant,checked_status,checked_parent,checked_ticker,checked_exchange,market_cap_usd_m,market_cap_date,over_100m,kind,YOUR_parent,YOUR_ticker,YOUR_track_yes_no';
const FILE = [HEAD,
  'BIG MINE,confirmed,Big Gold Corporation,BIG,NYSE,2500,2026-12-24,yes,miner,,,',
  'SMALL CO,identified,Small Metals Ltd.,SML,TSXV,17.5,2026-09,no,explorer,,,',
].join('\n');

// Claims: B1..B3 Big Mine (two spellings; B3 co-held by both, B2 also by Small Co),
// S1 Small Co, L1 L2 Lone Staker, M1 masked, U1 nobody, G1 closed.
test.beforeEach(async () => {
  await db.query(`TRUNCATE claims.claim, claims.claim_holder, claims.claim_owner, claims.claimant, claims.company,
                  claims.company_review_dropped, app.activity, meta.sync_run RESTART IDENTITY CASCADE`);
  const big = await claimant('BIG MINE LLC', 'BIG MINE');
  const bigTwo = await claimant('BIG MINE INC', 'BIG MINE');
  const small = await claimant('SMALL CO');
  const lone = await claimant('LONE STAKER LLC', 'LONE STAKER');
  const masked = await claimant('XXXXXXXXXX', 'XXXXXXXXXX', { masked: true });
  await claim('B1', 10);
  await claim('B2', 200, { state: 'UT' });
  await claim('B3', 800);
  await claim('S1', 90);
  await claim('L1', 91);
  await claim('L2', 365);
  await claim('M1', 5);
  await claim('U1', 5);
  await claim('G1', 5, { open: false });
  await holds('B1', big, { located: '2026-08-01' });
  await holds('B2', bigTwo, { located: '2020-05-01' });
  await holds('B2', small, { located: '2019-05-01' });
  await holds('B3', big);
  await holds('B3', bigTwo, { basis: 'inferred' });
  await holds('S1', small, { located: '2026-09-01' });
  await holds('L1', lone, { basis: 'inferred' });
  await holds('L2', lone, { located: '2025-12-01' });
  await holds('M1', masked);
  await holds('G1', big);
  await holds('U1', lone, { current: false });
  await loadReviewFile(db, FILE);
  await syncClaimOwners(db);
});

test('ranks stakers by company or name, with Private Individuals apart', async () => {
  const { status, data } = await send('/api/companies');
  assert.equal(status, 200);
  assert.deepEqual([data.days, data.altDays, data.largeUsd], [90, 365, 100000000]);
  const pick = (s) => [s.name, s.tier, s.open, s.recent, s.alt];
  assert.deepEqual(data.stakers.map(pick).sort(), [
    // A claim two spellings of one company hold counts once; day 90 is inside the window, day 91 outside.
    ['Big Gold Corporation', 'large', 3, 1, 2],
    ['LONE STAKER', 'untracked', 2, 0, 2],
    ['Small Metals Ltd.', 'tracked', 2, 1, 2],
  ]);
  const big = data.stakers.find((s) => s.name === 'Big Gold Corporation');
  assert.equal(big.identityNote, 'confirmed');
  assert.deepEqual([big.key, big.ticker, big.marketCapUsd, big.marketCapAsof, big.reviewStatus, big.names],
    ['c' + big.companyId, 'BIG', 2500000000, '2026-12-24', 'provisional', 1]);
  assert.deepEqual(data.private, { name: 'Private Individuals', open: 1, recent: 1, alt: 1, outside: 0 });
  const t = data.totals;
  assert.deepEqual([t.open, t.recent, t.alt, t.unheldOpen, t.unheldRecent], [8, 4, 7, 1, 1]);
  assert.match(t.recentSince, /^\d{4}-\d{2}-\d{2}$/);
});

test('tells which claims lie outside the states of the map', async () => {
  await db.query("UPDATE claims.claim SET geo_state = 'AK' WHERE serial_number IN ('B3', 'L1')");
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('claim_owners', 'ok', now())"); // the ranking is remembered until the next sync
  const { stakers } = (await send('/api/companies')).data;
  assert.deepEqual(stakers.map((s) => [s.name, s.open, s.outside]).sort(), [['Big Gold Corporation', 3, 1], ['LONE STAKER', 2, 1], ['Small Metals Ltd.', 2, 0]]);
  assert.deepEqual((await send('/api/companies/staker?name=LONE%20STAKER')).data.outside, ['AK']);
  assert.deepEqual((await send('/api/companies/staker?company=' + stakers.find((s) => s.name === 'Small Metals Ltd.').companyId)).data.outside, []);
});

test('gives the profile of a company and of an untracked name', async () => {
  const { data: list } = await send('/api/companies');
  const big = list.stakers.find((s) => s.name === 'Big Gold Corporation');
  const { status, data } = await send('/api/companies/staker?company=' + big.companyId);
  assert.equal(status, 200);
  assert.deepEqual([data.kind, data.company.name, data.company.tier, data.company.identityNote], ['company', 'Big Gold Corporation', 'large', 'confirmed']);
  assert.deepEqual(data.claimants, [
    { name: 'BIG MINE', spellings: ['BIG MINE INC', 'BIG MINE LLC'], customerIds: data.claimants[0].customerIds, basis: ['review_file'], open: 3 },
  ]);
  assert.equal(data.claimants[0].customerIds.length, 2);
  assert.deepEqual(data.states, [
    { state: 'NV', open: 2, recent: 1, alt: 1, inferred: 0 },
    { state: 'UT', open: 1, recent: 0, alt: 1, inferred: 0 },
  ]);
  assert.deepEqual(data.years, [{ year: 2020, claims: 1 }, { year: 2026, claims: 1 }, { year: null, claims: 1 }]);
  assert.deepEqual(data.latest.map((c) => [c.serial, c.name, c.state, c.located, c.inferred]), [
    ['B1', 'B1 claim', 'NV', '2026-08-01', false], ['B2', 'B2 claim', 'UT', '2020-05-01', false], ['B3', 'B3 claim', 'NV', null, false],
  ]);
  assert.deepEqual(data.totals, { open: 3, recent: 1, alt: 2, inferred: 0 });

  const lone = (await send('/api/companies/staker?name=LONE%20STAKER')).data;
  assert.deepEqual([lone.kind, lone.name, lone.ruled, lone.totals], ['name', 'LONE STAKER', false, { open: 2, recent: 0, alt: 2, inferred: 1 }]);

  // Before the first sync has grouped them there are no stakings; after it, those of the company and of the name, each with its claims.
  assert.deepEqual(data.stakings, { since: null, rows: [] });
  await db.query("INSERT INTO app.activity_state (start_day) SELECT current_date - 90 WHERE NOT EXISTS (SELECT 1 FROM app.activity_state)");
  const add = (kind, company, holder) => rows("INSERT INTO app.activity (kind, first_day, last_day, holder_kind, company_id, holder, n) VALUES ('staking', '2026-12-01', '2026-12-02', $1, $2, $3, 2) RETURNING id::int", [kind, company, holder]).then((r) => r[0].id);
  const ofBig = await add('company', big.companyId, 'Big Gold Corporation');
  const ofLone = await add('claimant', null, 'LONE STAKER');
  await db.query("INSERT INTO app.activity_claim (activity_id, serial_number, kind) VALUES ($1, 'B1', 'staking'), ($1, 'G1', 'staking')", [ofBig]);
  const again = (await send('/api/companies/staker?company=' + big.companyId)).data.stakings;
  assert.deepEqual(again.rows.map((r) => [r.id, r.firstDay, r.lastDay, r.n]), [[ofBig, '2026-12-01', '2026-12-02', 2]]);
  assert.match(again.since, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual((await send('/api/companies/staker?name=LONE%20STAKER')).data.stakings.rows.map((r) => r.id), [ofLone]);
  const { claims } = (await send('/api/companies/staking/' + ofBig)).data;
  assert.deepEqual(claims.map((c) => [c.serial, c.closed, c.inferred, c.located]).sort(), [['B1', false, false, '2026-08-01'], ['G1', true, false, null]]);
  for (const id of ['999999', 'abc', '-1']) assert.equal((await send('/api/companies/staking/' + id)).status, 404, id);
  await db.query('DELETE FROM app.activity_state');

  // A linked name, the masked claimant and nonsense have no page of their own.
  for (const path of ['?name=BIG%20MINE', '?name=XXXXXXXXXX', '?name=NOBODY', '?company=999', '?company=abc', '?company=1&company=2', '']) {
    assert.equal((await send('/api/companies/staker' + path)).status, 404, path);
  }
  assert.equal((await send('/api/companies/staker?name=LONE%00STAKER')).status, 400);
});

test('an edit is refused unless it comes from the page, is well formed and no sync runs', async () => {
  const fine = { name: 'New Parent Inc' };
  assert.equal((await send('/api/companies', 'POST', fine, {})).status, 403);
  assert.equal((await send('/api/companies', 'POST', '{"name":', { 'x-nvr-app': '1' })).status, 400);
  for (const [bad, said] of [
    [{}, /name is needed/],
    [{ name: '   ' }, /name is needed/],
    [{ name: 'x'.repeat(201) }, /too long/],
    [{ name: 'A', marketCapUsd: 5e8 }, /needs the date/],
    [{ name: 'A', marketCapUsd: '500', marketCapAsof: '2026-12-01' }, /figure above zero/],
    [{ name: 'A', marketCapUsd: -1, marketCapAsof: '2026-12-01' }, /figure above zero/],
    [{ name: 'A', marketCapUsd: 0.4, marketCapAsof: '2026-12-01' }, /figure above zero/],
    [{ name: 'A\u0000B' }, /cannot be kept/],
    [{ name: '\u200b' }, /cannot be kept/],
    [{ name: 'A', marketCapUsd: 5e8, marketCapAsof: '2026-02-30' }, /not a date/],
    [{ name: 'A', marketCapUsd: 5e8, marketCapAsof: '2999-01-01' }, /future/],
    [{ name: 'A', isTracked: 'no' }, /yes or no/],
    [{ name: 'A', isLarge: 'yes' }, /Large must be/],
    [{ name: 'big gold corporation' }, /already has that name/],
  ]) {
    const { status, data } = await send('/api/companies', 'POST', bad);
    assert.ok(status === 400 || status === 409, JSON.stringify(bad));
    assert.match(data.error, said);
  }
  assert.equal((await rows('SELECT count(*)::int AS n FROM claims.company'))[0].n, 2);
  assert.equal((await send('/api/companies/999', 'PUT', fine)).status, 404);
  assert.equal((await send('/api/companies/abc', 'PUT', fine)).status, 400);
  assert.equal((await send('/api/companies/999', 'DELETE')).status, 404);
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'NOBODY', companyId: null })).status, 404);
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'LONE STAKER', companyId: 999 })).status, 404);
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'LONE STAKER' })).status, 400);
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'XXXXXXXXXX', companyId: 1 })).status, 404); // masked: never tagged

  // While a sync holds its lock nothing is changed.
  await db.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    const { status, data } = await send('/api/companies', 'POST', fine);
    assert.equal(status, 409);
    assert.match(data.error, /sync is running/);
  } finally {
    await db.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
  assert.equal((await send('/api/companies', 'POST', fine)).status, 201);
  // Empty text is stored as nothing, and a figure is dropped with its date when it is cleared.
  assert.deepEqual(companyFields({ name: ' A  B ', ticker: '', marketCapAsof: '2026-12-01' }),
    { name: 'A B', ticker: null, exchange: null, marketCapUsd: null, marketCapAsof: null, isPrivate: false, isTracked: true, isLarge: null, notes: null, website: null });
});

test('saving, tagging and deleting change the tiers at once and survive a reload of the file', async () => {
  const before = await tiers();
  assert.deepEqual(before, { B1: 'large 1', B2: 'large 1', B3: 'large 1', G1: 'large 1', L1: 'untracked', L2: 'untracked', M1: 'private', S1: 'tracked 2', U1: 'null' });

  // The owner corrects Big Gold: renamed, and its figure is under the line now.
  let reply = await send('/api/companies/1', 'PUT', { name: 'Big Gold (renamed)', ticker: 'BIG', marketCapUsd: 5e7, marketCapAsof: '2026-12-20', isTracked: true });
  assert.equal(reply.status, 200);
  assert.deepEqual(await tiers(), { ...before, B1: 'tracked 1', B2: 'tracked 1', B3: 'tracked 1', G1: 'tracked 1' });
  // ... but says it is large all the same.
  await send('/api/companies/1', 'PUT', { name: 'Big Gold (renamed)', ticker: 'BIG', isLarge: true });
  assert.deepEqual(await tiers(), before);
  assert.deepEqual(await rows('SELECT name, market_cap_usd, market_cap_asof, is_large, review_status FROM claims.company WHERE id = 1'),
    [{ name: 'Big Gold (renamed)', market_cap_usd: null, market_cap_asof: null, is_large: true, review_status: 'owner' }]);
  // The ranking is read afresh after an edit.
  assert.ok((await send('/api/companies')).data.stakers.some((s) => s.name === 'Big Gold (renamed)' && s.reviewStatus === 'owner'));

  // A new company, and the lone staker tagged to it: every spelling, basis owner.
  reply = await send('/api/companies', 'POST', { name: 'Lone Parent plc', isLarge: true, isPrivate: true });
  const parent = reply.data.id;
  reply = await send('/api/claimants/company', 'PUT', { name: 'LONE STAKER', companyId: parent });
  assert.deepEqual(reply.data, { name: 'LONE STAKER', companyId: parent });
  assert.deepEqual(await tiers(), { ...before, L1: 'large ' + parent, L2: 'large ' + parent });
  assert.equal((await send('/api/companies/staker?name=LONE%20STAKER')).status, 404);
  assert.deepEqual((await send('/api/companies/staker?company=' + parent)).data.claimants.map((a) => [a.name, a.basis]), [['LONE STAKER', ['owner']]]);

  // Small Co is unlinked: no parent company, by the owner's word.
  await send('/api/claimants/company', 'PUT', { name: 'SMALL CO', companyId: null });
  assert.equal((await tiers()).S1, 'untracked');
  assert.equal((await send('/api/companies/staker?name=SMALL%20CO')).data.ruled, true);
  assert.equal((await send('/api/companies')).data.stakers.find((s) => s.name === 'SMALL CO').ruled, true);

  // Small Metals, now empty, is deleted; Lone Parent is deleted with its claimant still on it.
  assert.equal((await send('/api/companies/2', 'DELETE')).status, 200);
  assert.equal((await send('/api/companies/' + parent, 'DELETE')).status, 200);
  assert.deepEqual(await tiers(), { ...before, S1: 'untracked' });
  // The owner had tagged the lone staker: with its company gone it stays the owner's, with no parent.
  assert.deepEqual(await rows("SELECT company_id, company_basis FROM claims.claimant WHERE name_norm = 'LONE STAKER'"), [{ company_id: null, company_basis: 'owner' }]);
  assert.deepEqual(await rows('SELECT review_key FROM claims.company_review_dropped ORDER BY 1 DESC'), [{ review_key: 'ticker SML' }, { review_key: 'name SMALL METALS' }]);

  // Reloading the file brings nothing back and undoes none of it.
  const again = await loadReviewFile(db, FILE);
  assert.deepEqual([again.added, again.updated, again.kept, again.dropped], [0, 0, 1, 1]);
  await syncClaimOwners(db);
  assert.deepEqual(await tiers(), { ...before, S1: 'untracked' });
  assert.deepEqual(await rows('SELECT name FROM claims.company'), [{ name: 'Big Gold (renamed)' }]);

  // A failed edit leaves nothing half done: the name clash is found after the lock, inside the transaction.
  await send('/api/companies', 'POST', { name: 'Second' });
  reply = await send('/api/companies/1', 'PUT', { name: 'second' });
  assert.equal(reply.status, 409);
  assert.equal((await rows('SELECT name FROM claims.company WHERE id = 1'))[0].name, 'Big Gold (renamed)');
});

test('a corrected file renames, moves and removes what it proposed, and nothing of the owner', async () => {
  await send('/api/companies', 'POST', { name: 'Of The Owner' });
  const corrected = [HEAD,
    'BIG MINE,confirmed,Bigger Gold plc,BIG,NYSE,2600,2026-12-26,yes,miner,,,',
    'LONE STAKER,confirmed,Bigger Gold plc,BIG,NYSE,2600,2026-12-26,yes,miner,,,',
  ].join('\n');
  const r = await loadReviewFile(db, corrected);
  assert.deepEqual([r.added, r.updated, r.unlinked, r.removed], [0, 1, 1, ['Small Metals Ltd.']]);
  await syncClaimOwners(db);
  assert.deepEqual(await rows('SELECT name, market_cap_usd::int8::text AS cap FROM claims.company ORDER BY id'), [{ name: 'Bigger Gold plc', cap: '2600000000' }, { name: 'Of The Owner', cap: null }]);
  assert.deepEqual(await rows('SELECT DISTINCT name_norm AS n, company_id AS c, company_basis AS b FROM claims.claimant WHERE NOT is_masked ORDER BY 1'),
    [{ n: 'BIG MINE', c: 1, b: 'review_file' }, { n: 'LONE STAKER', c: 1, b: 'review_file' }, { n: 'SMALL CO', c: null, b: null }]);
});

test('a corrected ticker keeps the company, its activity and the word of the owner', async () => {
  const file = (...lines) => [HEAD, ...lines].join('\n');
  const big = (ticker, parent = 'Big Gold plc') => 'BIG MINE,confirmed,' + parent + ',' + ticker + ',NYSE,2600,2026-12-26,yes,miner,,,';
  const small = (ticker, parent = 'Small Metals Ltd.') => 'SMALL CO,confirmed,' + parent + ',' + ticker + ',TSXV,5,2026-12-26,no,explorer,,,';
  await loadReviewFile(db, file(big('OLD'), small('SM')));
  const id = async (name) => (await rows('SELECT id FROM claims.company WHERE name = $1', [name]))[0]?.id;
  const [bigId, smallId] = [await id('Big Gold plc'), await id('Small Metals Ltd.')];
  await db.query("UPDATE claims.company SET review_status = 'owner', is_tracked = false WHERE id = $1", [bigId]);
  await db.query("INSERT INTO app.activity (kind, first_day, last_day, holder_kind, company_id) VALUES ('staking', '2026-12-01', '2026-12-01', 'company', $1)", [smallId]);

  // New tickers: the same rows, and the names stay plain.
  const r = await loadReviewFile(db, file(big('NEW'), small('SMX')));
  assert.deepEqual([r.added, r.updated, r.kept, r.removed], [0, 1, 1, []]);
  assert.deepEqual(await rows('SELECT id, name, review_key AS key, is_tracked AS t FROM claims.company WHERE id = ANY ($1) ORDER BY id', [[bigId, smallId]]),
    [{ id: bigId, name: 'Big Gold plc', key: 'ticker NEW', t: false }, { id: smallId, name: 'Small Metals Ltd.', key: 'ticker SMX', t: true }]);
  // A new name and ticker for the same claimant keep the row too.
  await loadReviewFile(db, file(big('NEW'), small('TNY', 'Tiny Metals Ltd.')));
  assert.equal(await id('Tiny Metals Ltd.'), smallId);
  // Taken over by a company that is there already: its activity leads there.
  const gone = await loadReviewFile(db, file(big('NEW'), 'SMALL CO,confirmed,Big Gold plc,NEW,NYSE,2600,2026-12-26,yes,miner,,,'));
  assert.deepEqual(gone.removed, ['Tiny Metals Ltd.']);
  assert.deepEqual(await rows('SELECT company_id FROM app.activity'), [{ company_id: bigId }]);
  // The owner's company loses a claimant to another: it stays, and that is said.
  const away = await loadReviewFile(db, file(big('OTH', 'Other plc'), 'SMALL CO,confirmed,Big Gold plc,NEW,NYSE,2600,2026-12-26,yes,miner,,,'));
  assert.deepEqual([away.movedFromOwner, away.added], [['Big Gold plc'], 1]);

  // Deleted by the owner: a corrected ticker does not bring it back, and a claimant moved to it leaves its former company.
  assert.equal((await send('/api/companies/' + (await id('Other plc')), 'DELETE')).status, 200);
  const back = await loadReviewFile(db, file(big('OTX', 'Other plc'), 'SMALL CO,confirmed,Other plc,OTX,NYSE,2600,2026-12-26,yes,miner,,,'));
  assert.deepEqual([back.dropped, back.added, back.unlinked, await id('Other plc')], [1, 0, 1, undefined]);
  await db.query("DELETE FROM app.activity");
});

test('working out the owners of some claims again matches working out all of them', async () => {
  await send('/api/companies', 'POST', { name: 'Lone Parent plc', marketCapUsd: 2e8, marketCapAsof: '2026-12-01' });
  const parent = (await rows("SELECT id FROM claims.company WHERE name = 'Lone Parent plc'"))[0].id;
  await send('/api/claimants/company', 'PUT', { name: 'LONE STAKER', companyId: parent });
  await send('/api/claimants/company', 'PUT', { name: 'BIG MINE', companyId: parent });
  const all = 'SELECT * FROM claims.claim_owner ORDER BY serial_number';
  const partial = await rows(all);
  await syncClaimOwners(db);
  assert.deepEqual(partial, await rows(all));
  assert.equal(partial.length, 9);
});

test('the owner\'s word on a name covers spellings that arrive later, through a sync and a reload', async () => {
  // The file says BIG MINE belongs to Big Gold; the owner says Right Parent. SMALL CO, the owner says, has none.
  const right = (await send('/api/companies', 'POST', { name: 'Right Parent Inc' })).data.id;
  await send('/api/claimants/company', 'PUT', { name: 'BIG MINE', companyId: right });
  await send('/api/claimants/company', 'PUT', { name: 'SMALL CO', companyId: null });
  await claimant('BIG MINE CORP', 'BIG MINE');
  await claimant('SMALL CO LLC', 'SMALL CO');
  const links = () => rows(
    `SELECT a.name_raw AS n, co.name AS c, a.company_basis AS b FROM claims.claimant a
       LEFT JOIN claims.company co ON co.id = a.company_id WHERE a.name_norm IN ('BIG MINE', 'SMALL CO') ORDER BY 1`
  );
  const expected = [
    { n: 'BIG MINE CORP', c: 'Right Parent Inc', b: 'owner' }, { n: 'BIG MINE INC', c: 'Right Parent Inc', b: 'owner' },
    { n: 'BIG MINE LLC', c: 'Right Parent Inc', b: 'owner' }, { n: 'SMALL CO', c: null, b: 'owner' }, { n: 'SMALL CO LLC', c: null, b: 'owner' },
  ];
  // A reload before the weekly step has seen the new spellings leaves them alone ...
  await loadReviewFile(db, FILE);
  assert.deepEqual((await links()).filter((r) => r.b !== 'owner'), [{ n: 'BIG MINE CORP', c: null, b: null }, { n: 'SMALL CO LLC', c: null, b: null }]);
  // ... the weekly step gives them the owner's ruling, and a reload after it changes nothing.
  await syncClaimOwners(db);
  assert.deepEqual(await links(), expected);
  await loadReviewFile(db, FILE);
  await syncClaimOwners(db);
  assert.deepEqual(await links(), expected);

  // Right Parent is deleted: BIG MINE stays the owner's, and the file does not take it back.
  await send('/api/companies/' + right, 'DELETE');
  await loadReviewFile(db, FILE);
  assert.deepEqual((await links()).map((r) => [r.c, r.b]), expected.map(() => [null, 'owner']));
});

test('an edit that fails part way changes nothing and leaves the app able to edit', async () => {
  const parent = (await send('/api/companies', 'POST', { name: 'Large Parent', isLarge: true })).data.id;
  // The owners cannot be worked out again: the tag itself must be undone with it.
  await db.query("ALTER TABLE claims.claim_owner ADD CONSTRAINT broken CHECK (company_id IS DISTINCT FROM " + parent + ") NOT VALID");
  try {
    const failed = await send('/api/claimants/company', 'PUT', { name: 'LONE STAKER', companyId: parent });
    assert.equal(failed.status, 500);
    assert.deepEqual(await rows("SELECT company_id, company_basis FROM claims.claimant WHERE name_norm = 'LONE STAKER'"), [{ company_id: null, company_basis: null }]);
    assert.equal((await tiers()).L1, 'untracked');
  } finally {
    await db.query('ALTER TABLE claims.claim_owner DROP CONSTRAINT broken');
  }
  assert.equal(pool.idleCount, pool.totalCount);
  assert.equal((await send('/api/claimants/company', 'PUT', { name: 'LONE STAKER', companyId: parent })).status, 200);
  assert.equal((await tiers()).L1, 'large ' + parent);

  // Edits sent together are taken one after the other, none refused.
  const together = await Promise.all(['One', 'Two', 'Three', 'Four'].map((name) => send('/api/companies', 'POST', { name })));
  assert.deepEqual(together.map((r) => r.status), [201, 201, 201, 201]);
});
