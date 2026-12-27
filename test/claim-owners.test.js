// Companies from the review file, and the owner and tier of each claim,
// against a scratch database. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncClaimOwners } = require('../src/sync/claim-owners');
const { loadReviewFile, companiesProposed, parseCsv, capDate, plainName } = require('../src/companies/review-file');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;

test.before(async () => {
  scratch = await createScratchDatabase('owners');
  db = await connect({ database: scratch.name });
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(async () => {
  await db.query(`TRUNCATE claims.claim, claims.claim_holder, claims.claim_owner, claims.claimant, claims.company,
                  claims.company_review_dropped, meta.sync_run RESTART IDENTITY CASCADE`);
});

const rows = async (sql, args) => (await db.query(sql, args)).rows;

async function claim(serial, { open = true } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, disposition, is_open, geo_state, first_seen, last_seen)
     VALUES ($1, 'X 1', 'Active', $2, 'NV', '2026-12-25', '2026-12-25')`,
    [serial, open]
  );
}

async function claimant(name, { masked = false, company = null, basis = company ? 'owner' : null } = {}) {
  return (
    await db.query(
      `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked, company_id, company_basis)
       VALUES ($1, $1, CASE WHEN $2 THEN NULL ELSE md5($1) END, $2, $3, $4) RETURNING id`,
      [name, masked, company, basis]
    )
  ).rows[0].id;
}

async function company(name, { cap = null, tracked = true, large = null, status = 'owner' } = {}) {
  return (
    await db.query(
      `INSERT INTO claims.company (name, market_cap_usd, is_tracked, is_large, review_status)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [name, cap, tracked, large, status]
    )
  ).rows[0].id;
}

async function holds(serial, claimantId, { basis = 'source', located = null, due = null, current = true } = {}) {
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, location_date, next_payment_due,
                                      first_seen, last_seen, is_current, inferred_method)
     VALUES ($1, $2, $3, $4, $5, $6, '2026-12-25', '2026-12-25', $7, $8)`,
    [serial, claimantId, basis, basis === 'source' ? 'claims_nv' : 'claims_inferred', located, due, current,
      basis === 'inferred' ? 'name_stem' : null]
  );
}

const owners = () => rows(
  `SELECT o.serial_number AS serial, a.name_raw AS lead, o.tier, o.holders, o.is_inferred AS inferred,
          o.has_masked AS masked, co.name AS company, o.location_date::text AS located, o.next_payment_due::text AS due
     FROM claims.claim_owner o LEFT JOIN claims.claimant a ON a.id = o.claimant_id
     LEFT JOIN claims.company co ON co.id = o.company_id ORDER BY 1`
);

test('reads a file with quoted commas, line breaks and a byte order mark', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b,c\r\n"1","x, ""y""\nz",\r\n\r\n2,,w\n'), [
    { a: '1', b: 'x, "y"\nz', c: '' },
    { a: '2', b: '', c: 'w' },
  ]);
  assert.deepEqual(parseCsv(''), []);
  assert.equal(capDate('2026-12-24'), '2026-12-24');
  assert.equal(capDate('2026-08 (latest found)'), '2026-08-01');
  assert.equal(capDate('summer 2026'), null);
  assert.equal(capDate('2026-02-30'), null);
  assert.equal(plainName('AngloGold Ashanti plc (inferred from address)'), 'AngloGold Ashanti plc');
  assert.equal(plainName('Century Cobalt Corp.; being sold'), 'Century Cobalt Corp.');
});

const HEAD = 'claimant,checked_status,checked_parent,checked_ticker,checked_exchange,market_cap_usd_m,market_cap_date,over_100m,kind,YOUR_parent,YOUR_ticker,YOUR_track_yes_no';
const FILE = [
  HEAD,
  'BIG MINE,probable,"Big Gold Corporation (inferred from address)",BIG,NYSE,2400,2026-08,yes,miner,,,',
  'BIG MINE EXPLORATION,confirmed,Big Gold Corp,BIG,NYSE,"2,500",2026-12-24,yes,miner,,,',
  'SMALL CO,identified,Small Metals Ltd.,SML,TSXV,17.5,2026-09,no,explorer,,,',
  'FAMILY FIRM,registry_only,Family Holdings LLC (private),,private,,,n/a,unknown,,,',
  'NOBODY KNOWS,not_found,,,,,,unknown,unknown,,,',
  'ANSWERED,confirmed,Wrong Parent Inc,WRG,NYSE,900,2026-12-24,yes,miner,Right Parent Ltd,,',
  'SMALL CO TWO,confirmed,Small Metals Limited,,,,,no,explorer,,,no',
  'BIG MINE,confirmed,Another Parent,ANO,NYSE,5,2026-12-24,no,miner,,,',
  'UNDATED,confirmed,Undated Corp,UND,NYSE,300,,yes,miner,,,n/a',
  'ODD FIGURE,confirmed,Odd Corp,ODD,NYSE,about 300,2026-12-24,yes,miner,,,',
].join('\n');

test('proposes one company per ticker, or per name where there is none', () => {
  const found = companiesProposed(parseCsv(FILE));
  assert.deepEqual(found.companies.map((c) => [c.key, c.name, c.marketCapUsd, c.marketCapAsof, c.isPrivate, c.isTracked, c.claimants]), [
    // Two rows of one ticker: the first names it, the newest dated figure is kept.
    ['ticker BIG', 'Big Gold Corporation', 2500000000, '2026-12-24', false, true, ['BIG MINE', 'BIG MINE EXPLORATION']],
    // A row without a ticker joins the company of that name; one "no" stops the tracking.
    ['ticker SML', 'Small Metals Ltd.', 17500000, '2026-09-01', false, false, ['SMALL CO', 'SMALL CO TWO']],
    ['name FAMILY HOLDINGS', 'Family Holdings LLC', null, null, true, true, ['FAMILY FIRM']],
    // The owner named the parent: nothing of the research's parent is carried over.
    ['name RIGHT PARENT', 'Right Parent Ltd', null, null, false, true, ['ANSWERED']],
    ['ticker UND', 'Undated Corp', 300000000, null, false, true, ['UNDATED']],
    ['ticker ODD', 'Odd Corp', null, null, false, true, ['ODD FIGURE']],
  ]);
  assert.deepEqual([found.repeated, found.undated, found.badFigures], [['BIG MINE'], ['UNDATED'], ['ODD FIGURE']]);
  assert.equal(found.companies[0].identityNote, 'probable: Big Gold Corporation (inferred from address)');
  assert.equal(found.companies[3].identityNote, 'named by the owner in the review file');
  assert.deepEqual(found.companies.map((c) => c.isLarge), [null, null, null, null, null, null]);
  // "Over US$100 million: yes" stands in only where the file gives no figure at all.
  const noFigure = companiesProposed(parseCsv(HEAD + '\nA,confirmed,Group A,,private,,,yes,miner,,,\nB,confirmed,Group B,,,,,no,miner,,,'));
  assert.deepEqual(noFigure.companies.map((c) => [c.name, c.isLarge, c.isPrivate]), [['Group A', true, true], ['Group B', null, true]]);
});

const SHORT = [HEAD,
  'BIG MINE,confirmed,Big Gold Corporation,BIG,NYSE,2500,2026-12-24,yes,miner,,,',
  'BIG MINE EXPLORATION,probable,"Big Gold Corp (inferred from address)",BIG,NYSE,2400,2026-12-01,yes,miner,,,',
  'SMALL CO,identified,Small Metals Ltd.,SML,TSXV,17.5,2026-09,no,explorer,,,',
  'FAMILY FIRM,registry_only,Family Holdings LLC (private),,private,,,n/a,unknown,,,',
].join('\n');
const linked = () => rows(
  `SELECT a.name_raw AS n, co.name AS c, a.company_basis AS b, co.review_status AS s
     FROM claims.claimant a LEFT JOIN claims.company co ON co.id = a.company_id ORDER BY a.id`
);

test('loads the file as provisional companies and never undoes the owner', async () => {
  const big = await claimant('BIG MINE');
  const bigTwo = await claimant('BIG MINE'.toLowerCase()); // another spelling
  await db.query("UPDATE claims.claimant SET name_norm = 'BIG MINE' WHERE id = $1", [bigTwo]);
  await claimant('SMALL CO');
  await claimant('BIG MINE EXPLORATION');
  await claimant('XXXXXXXXXX', { masked: true });
  await db.query("UPDATE claims.claimant SET name_norm = 'SMALL CO' WHERE is_masked"); // a masked row is never linked

  const first = await loadReviewFile(db, SHORT);
  assert.deepEqual(first, { companies: 3, added: 3, updated: 0, kept: 0, dropped: 0, claimantsLinked: 4, unlinked: 0, removed: [], movedFromOwner: [],
    namesNotFound: ['FAMILY FIRM'], repeated: [], undated: [], badFigures: [] });
  assert.deepEqual(await linked(), [
    { n: 'BIG MINE', c: 'Big Gold Corporation', b: 'review_file', s: 'provisional' },
    { n: 'big mine', c: 'Big Gold Corporation', b: 'review_file', s: 'provisional' },
    { n: 'SMALL CO', c: 'Small Metals Ltd.', b: 'review_file', s: 'provisional' },
    { n: 'BIG MINE EXPLORATION', c: 'Big Gold Corporation', b: 'review_file', s: 'provisional' },
    { n: 'XXXXXXXXXX', c: null, b: null, s: null },
  ]);

  // The owner renames and confirms one company with a new figure, unlinks one
  // claimant. A company saved in the app is always the owner's, so the name of a provisional one is the file's.
  await db.query("UPDATE claims.company SET name = 'Big Gold (NYSE: BIG)', market_cap_usd = 1, review_status = 'owner' WHERE name = 'Big Gold Corporation'");
  await db.query("UPDATE claims.company SET name = 'Small Metals', market_cap_usd = 1 WHERE name = 'Small Metals Ltd.'");
  await db.query("UPDATE claims.claimant SET company_id = NULL, company_basis = 'owner' WHERE id = $1", [big]);
  const again = await loadReviewFile(db, SHORT);
  assert.deepEqual([again.added, again.updated, again.kept, again.claimantsLinked], [0, 2, 1, 2]);
  assert.deepEqual(await rows('SELECT name, market_cap_usd::float8 AS cap, review_status AS s FROM claims.company ORDER BY id'), [
    { name: 'Big Gold (NYSE: BIG)', cap: 1, s: 'owner' },        // the owner's name and figure stay
    { name: 'Small Metals Ltd.', cap: 17500000, s: 'provisional' },   // a provisional one follows the file
    { name: 'Family Holdings LLC', cap: null, s: 'provisional' },
  ]);
  assert.deepEqual((await linked()).map((r) => [r.n, r.c, r.b]), [
    ['BIG MINE', null, 'owner'],
    ['big mine', 'Big Gold (NYSE: BIG)', 'review_file'],
    ['SMALL CO', 'Small Metals Ltd.', 'review_file'],
    ['BIG MINE EXPLORATION', 'Big Gold (NYSE: BIG)', 'review_file'],
    ['XXXXXXXXXX', null, null],
  ]);

  // A company the owner deleted does not come back.
  await db.query("UPDATE claims.claimant SET company_id = NULL, company_basis = 'owner' WHERE name_norm = 'SMALL CO' AND NOT is_masked");
  await db.query("INSERT INTO claims.company_review_dropped (review_key) SELECT review_key FROM claims.company WHERE name = 'Small Metals Ltd.'");
  await db.query("DELETE FROM claims.company WHERE name = 'Small Metals Ltd.'");
  const third = await loadReviewFile(db, SHORT);
  assert.deepEqual([third.added, third.updated, third.kept, third.dropped], [0, 1, 1, 1]);
  assert.equal((await rows('SELECT count(*)::int AS n FROM claims.company'))[0].n, 2);

  // A company loaded before the key existed is found by its name, and one the
  // owner made with a proposed name is not taken over.
  await db.query('UPDATE claims.company SET review_key = NULL');
  await db.query("INSERT INTO claims.company (name) VALUES ('family holdings llc')");
  await db.query("DELETE FROM claims.company WHERE name = 'Family Holdings LLC'");
  const fourth = await loadReviewFile(db, SHORT);
  assert.deepEqual([fourth.added, fourth.updated, fourth.kept], [2, 0, 0]);
  assert.deepEqual((await rows('SELECT name, review_status AS s FROM claims.company ORDER BY id')).map((r) => [r.name, r.s]), [
    ['Big Gold (NYSE: BIG)', 'owner'],       // an owner's company with no key is never matched by name
    ['family holdings llc', 'owner'],
    ['Big Gold Corporation', 'provisional'],
    ['Family Holdings LLC (from the review file)', 'provisional'],
  ]);
});

test('a claim counts once, at the highest tier among its holders', async () => {
  const major = await company('Major', { cap: 5e9 });
  const junior = await company('Junior', { cap: 2e7 });
  const privateGroup = await company('Private Group', { large: true });       // no figure, large by hand
  const capped = await company('Called Small', { cap: 5e9, large: false });   // the hand flag wins over the figure
  const ignored = await company('Ignored', { cap: 5e9, tracked: false });
  const onTheLine = await company('On The Line', { cap: 1e8 });              // large means over the line, not on it
  const a = {
    major: await claimant('MAJOR SUB', { company: major }),
    junior: await claimant('JUNIOR SUB', { company: junior }),
    group: await claimant('GROUP SUB', { company: privateGroup }),
    capped: await claimant('CAPPED SUB', { company: capped }),
    ignored: await claimant('IGNORED SUB', { company: ignored }),
    loner: await claimant('LONE STAKER'),
    busy: await claimant('BUSY STAKER'),
    line: await claimant('LINE SUB', { company: onTheLine }),
    masked: await claimant('XXXXXXXXXX', { masked: true, company: major }),  // a masked holder is private whatever it is linked to
  };
  for (const s of ['NV1', 'NV2', 'NV3', 'NV4', 'NV5', 'NV6', 'NV7', 'NV8', 'NV9', 'NV11', 'NV12']) await claim(s);
  await claim('NV10', { open: false });
  await holds('NV1', a.masked, { located: '2026-03-02', due: '2027-09-01' });
  await holds('NV1', a.junior, { located: '2026-03-01', due: '2026-09-01' });
  await holds('NV1', a.major, { located: '2026-03-02' });
  await holds('NV2', a.masked);
  await holds('NV2', a.loner);
  await holds('NV3', a.masked);
  await holds('NV4', a.group);
  await holds('NV5', a.capped);
  await holds('NV6', a.ignored);
  await holds('NV7', a.loner);                       // two untracked holders: the one holding more leads
  await holds('NV7', a.busy);
  await holds('NV9', a.busy);
  await holds('NV8', a.major, { basis: 'inferred' });
  await holds('NV9', a.major, { current: false });   // a past holder does not count
  await holds('NV10', a.junior);
  await holds('NV10', a.busy);                     // holdings of closed claims count toward who leads
  await holds('NV11', a.line, { due: '3035-09-01' });  // a mistyped year is not kept
  await holds('NV12', a.busy, { due: '2026-09-01' });
  await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, first_seen, last_seen) VALUES ('NV12', $1, 'historic', '2020-01-01', '2020-01-01')", [a.major]);
  await db.query("UPDATE claims.claimant SET company_basis = 'review_file' WHERE name_raw = 'MAJOR SUB'");
  const twin = await claimant('major sub');           // a new spelling of a linked name follows its company
  await db.query("UPDATE claims.claimant SET name_norm = 'MAJOR SUB' WHERE id = $1", [twin]);
  const ruled = await claimant('junior sub');          // unless the owner has said it has no company
  await db.query("UPDATE claims.claimant SET name_norm = 'JUNIOR SUB', company_basis = 'owner' WHERE id = $1", [ruled]);
  await holds('GONE1', a.major);                     // listed, but not a claim BLM shows

  const r = await syncClaimOwners(db);
  assert.equal(r.status, 'ok');
  assert.equal(r.message, 'Active claims by tier of their lead holder: large company 3, tracked company 2, untracked 5, ' +
    'Private Individuals 1, no holder known 0.');
  const got = Object.fromEntries((await owners()).map((o) => [o.serial, o]));
  assert.deepEqual(got.NV1, { serial: 'NV1', lead: 'MAJOR SUB', tier: 'large', holders: 3, inferred: false, masked: true,
    company: 'Major', located: '2026-03-01', due: '2027-09-01' });
  assert.deepEqual([got.NV2.lead, got.NV2.tier, got.NV2.masked], ['LONE STAKER', 'untracked', true]);
  assert.deepEqual([got.NV3.lead, got.NV3.tier, got.NV3.company], ['XXXXXXXXXX', 'private', null]);
  assert.deepEqual([got.NV4.tier, got.NV5.tier, got.NV6.tier, got.NV6.company], ['large', 'tracked', 'untracked', 'Ignored']);
  assert.deepEqual([got.NV7.lead, got.NV7.holders], ['BUSY STAKER', 2]);
  assert.deepEqual([got.NV8.lead, got.NV8.tier, got.NV8.inferred], ['MAJOR SUB', 'large', true]);
  assert.deepEqual([got.NV9.lead, got.NV9.holders], ['BUSY STAKER', 1]);
  assert.equal(got.NV10.tier, 'tracked');            // a closed claim keeps its row
  assert.equal(got.GONE1, undefined);
  assert.deepEqual([got.NV11.tier, got.NV11.due], ['tracked', null]);
  assert.deepEqual([got.NV12.lead, got.NV12.tier, got.NV12.holders, got.NV12.due], ['BUSY STAKER', 'untracked', 1, '2026-09-01']);
  assert.deepEqual(await rows("SELECT name_raw AS n, company_id IS NOT NULL AS linked, company_basis AS b FROM claims.claimant WHERE name_raw IN ('major sub', 'junior sub') ORDER BY 1"), [
    { n: 'junior sub', linked: false, b: 'owner' },
    { n: 'major sub', linked: true, b: 'same_name' },
  ]);
  const [run] = await rows("SELECT status, rows_read FROM meta.sync_run WHERE source_code = 'claim_owners'");
  assert.deepEqual(run, { status: 'ok', rows_read: 11 });

  // The size that makes a company large is a setting; a claim with no holder has no tier.
  await db.query("UPDATE meta.setting SET value = '10000000' WHERE key = 'large_company_usd'");
  await db.query("DELETE FROM claims.claim_holder WHERE serial_number = 'NV3'");
  await syncClaimOwners(db);
  const after = Object.fromEntries((await owners()).map((o) => [o.serial, o]));
  assert.equal(after.NV10.tier, 'large');
  assert.deepEqual([after.NV3.lead, after.NV3.tier, after.NV3.holders], [null, null, 0]);
});
