// Runs the owner inference against a scratch database that is dropped afterwards.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncInferredOwners, stemSql, townshipSql } = require('../src/sync/inferred-owners');
const { syncClaimants } = require('../src/sync/claimants');
const { createScratchDatabase } = require('./helpers/scratch-database');

const T1 = 'NV 21 0450N 0700E';
const T2 = 'NV 21 0460N 0700E';

let scratch;
let db;

test.before(async () => {
  scratch = await createScratchDatabase('inferred');
  db = await connect({ database: scratch.name });
});

test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});

test.beforeEach(async () => {
  await db.query("UPDATE meta.setting SET value = '0' WHERE key = 'inferred_owner_neighbour_min_support'");
  await db.query('TRUNCATE claims.claim_holder, claims.claim_section, claims.claimant, claims.claim, meta.sync_run CASCADE');
});

const rows = async (sql, args) => (await db.query(sql, args)).rows;

// An active claim. `at` picks its footprint: claims at the same place share one,
// as BLM's do, and places are far apart.
async function claim(serial, name, { township = T1, at = 0, open = true } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, disposition, is_open, land_description, first_seen, last_seen, geom)
     VALUES ($1, $2, 'Active', $3, $4, '2026-12-24', '2026-12-24',
             CASE WHEN $5::float8 IS NULL THEN NULL
                  ELSE ST_Multi(ST_MakeEnvelope(-117 + $5::float8, 39, -116.996 + $5::float8, 39.004, 4326)) END)`,
    [serial, name, open, township === null ? null : township + ' 032 A NWNE', at]
  );
}

// The listed holder of a claim.
async function holder(serial, name, { masked = false, customerId = '1' } = {}) {
  const norm = name.replace(/ (LLC|INC|CORP)$/, '');
  const [{ id }] = await rows(
    `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked) VALUES ($1, $2, $3, $4)
     ON CONFLICT (name_raw, customer_id) DO UPDATE SET name_norm = EXCLUDED.name_norm RETURNING id`,
    [name, norm, masked ? null : customerId, masked]
  );
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen)
     VALUES ($1, $2, 'source', 'claims_nv', '2026-12-24', '2026-12-24')`,
    [serial, id]
  );
}

// `n` claims named `stem 1..n`, all held by `owner`.
async function block(stem, n, owner, options = {}) {
  for (let i = 1; i <= n; i += 1) {
    const serial = 'NV' + stem.replace(/\W/g, '') + i;
    await claim(serial, stem + ' ' + i, options);
    if (owner) await holder(serial, owner, options);
  }
}

const infer = (date = '2026-12-24') => syncInferredOwners(db, null, { date });
// The neighbour method is off until this setting is above 0.
const neighbours = (n) => db.query("UPDATE meta.setting SET value = $1 WHERE key = 'inferred_owner_neighbour_min_support'", [String(n)]);
const inferred = () => rows(
  `SELECT h.serial_number AS s, c.name_raw AS owner, h.inferred_method AS how, h.inferred_support AS support,
          h.inferred_compared AS compared, h.is_current AS cur
     FROM claims.claim_holder h JOIN claims.claimant c ON c.id = h.claimant_id
    WHERE h.basis = 'inferred' ORDER BY 1, 2`
);
const snapshot = () => rows('SELECT * FROM claims.claim_holder ORDER BY serial_number, claimant_id, basis');

test('a claim takes the owner of claims with the same name stem in its township', async () => {
  await block('WR', 3, 'A GOLD INC');
  await claim('NV1', 'WR 191', { at: 1 });
  await claim('NV2', 'WR 7', { township: T2, at: 2 }); // same name, another township
  await claim('NV3', 'ZZ 1', { at: 3 }); // same township, another name
  await claim('NV4', 'WR 8', { township: null, at: 4 });
  const r = await infer();
  assert.equal(r.status, 'ok');
  assert.deepEqual([r.read, r.new, r.changed, r.closed], [4, 1, 0, 0]);
  assert.match(r.message, /4 active claims have no listed holder: 1 inferred from the claim name, 0 from adjoining claims, 3 left unknown/);
  assert.deepEqual(await inferred(), [
    { s: 'NV1', owner: 'A GOLD INC', how: 'name_stem', support: 3, compared: 3, cur: true },
  ]);
  assert.deepEqual(
    await rows("SELECT basis, source_code, first_seen::text, last_seen::text FROM claims.claim_holder WHERE serial_number = 'NV1'"),
    [{ basis: 'inferred', source_code: 'claims_inferred', first_seen: '2026-12-24', last_seen: '2026-12-24' }]
  );
});

test('nine in ten of the claims compared must agree', async () => {
  await block('AA', 9, 'A GOLD INC');
  await block('AB', 1, 'B GOLD INC', { customerId: '2' });
  await db.query("UPDATE claims.claim SET claim_name = 'AA 10' WHERE serial_number = 'NVAB1'");
  await claim('NV1', 'AA 11', { at: 1 });
  await block('BB', 8, 'A GOLD INC', { township: T2, at: 5 });
  await block('BC', 2, 'B GOLD INC', { township: T2, at: 5, customerId: '2' });
  await db.query("UPDATE claims.claim SET claim_name = 'BB 9' WHERE serial_number LIKE 'NVBC%'");
  await claim('NV2', 'BB 11', { township: T2, at: 6 });
  await infer();
  assert.deepEqual(await inferred(), [
    { s: 'NV1', owner: 'A GOLD INC', how: 'name_stem', support: 9, compared: 10, cur: true },
  ]);
});

test('one claim is not enough to go on', async () => {
  await block('WR', 1, 'A GOLD INC');
  await claim('NV1', 'WR 2', { at: 1 });
  const r = await infer();
  assert.equal(r.new, 0);
  await block('WS', 1, 'A GOLD INC');
  await db.query("UPDATE claims.claim SET claim_name = 'WR 3' WHERE serial_number = 'NVWS1'");
  assert.equal((await infer()).new, 1);
});

test('spellings of one name count as one owner, and the commonest is stored', async () => {
  await block('WR', 3, 'DT MINING LLC');
  await block('WS', 2, 'DT MINING', { customerId: '2' });
  await block('WT', 1, 'OTHER CO INC', { customerId: '3' });
  await db.query("UPDATE claims.claim SET claim_name = 'WR 9' WHERE serial_number LIKE 'NVWS%' OR serial_number LIKE 'NVWT%'");
  await db.query("UPDATE meta.setting SET value = '80' WHERE key = 'inferred_owner_min_share'");
  try {
    await claim('NV1', 'WR 20', { at: 1 });
    await infer();
    assert.deepEqual(await inferred(), [
      { s: 'NV1', owner: 'DT MINING LLC', how: 'name_stem', support: 5, compared: 6, cur: true },
    ]);
  } finally {
    await db.query("UPDATE meta.setting SET value = '90' WHERE key = 'inferred_owner_min_share'");
  }
});

test('a named co-holder is preferred to the masked one', async () => {
  await block('WR', 3, 'XXXXXXXXXX', { masked: true });
  for (const serial of ['NVWR1', 'NVWR2', 'NVWR3']) await holder(serial, 'A GOLD INC');
  await claim('NV1', 'WR 4', { at: 1 });
  await block('PP', 2, 'XXXXXXXXXX', { masked: true, township: T2, at: 2 });
  await claim('NV2', 'PP 3', { township: T2, at: 3 });
  await infer();
  assert.deepEqual((await inferred()).map((h) => h.s + ' ' + h.owner), ['NV1 A GOLD INC', 'NV2 XXXXXXXXXX']);
});

test('without a name to go on, five adjoining claims with one owner are enough', async () => {
  await block('OLD', 5, 'A GOLD INC', { at: 1 });
  await claim('NV1', 'NEW 1', { at: 1 });
  await claim('NV2', 'NEW 2', { at: 1.004 }); // the next footprint along
  await block('FEW', 4, 'A GOLD INC', { at: 3 });
  await claim('NV3', 'LONE 1', { at: 3 });
  await claim('NV4', 'LONE 2', { at: null });
  assert.equal((await infer()).new, 0); // the method is off by default
  await neighbours(5);
  const r = await infer();
  assert.deepEqual([r.byName, r.byNeighbours], [0, 2]);
  assert.deepEqual(await inferred(), [
    { s: 'NV1', owner: 'A GOLD INC', how: 'neighbours', support: 5, compared: 5, cur: true },
    { s: 'NV2', owner: 'A GOLD INC', how: 'neighbours', support: 5, compared: 5, cur: true },
  ]);
});

test('neighbours must agree too, and the claim name comes first', async () => {
  await block('OLD', 5, 'A GOLD INC', { at: 1 });
  await block('ODD', 1, 'B GOLD INC', { at: 1, customerId: '2' });
  await claim('NV1', 'NEW 1', { at: 1 }); // five of six neighbours: 83%
  await block('WR', 2, 'B GOLD INC', { at: 5, customerId: '2' });
  await block('BIG', 6, 'A GOLD INC', { at: 6 });
  await claim('NV2', 'WR 3', { at: 6 }); // named like B's claims, sitting among A's
  await neighbours(5);
  await infer();
  assert.deepEqual(await inferred(), [
    { s: 'NV2', owner: 'B GOLD INC', how: 'name_stem', support: 2, compared: 2, cur: true },
  ]);
});

test('closed claims and claims with a listed holder are left alone', async () => {
  await block('WR', 3, 'A GOLD INC');
  await claim('NV1', 'WR 4', { at: 1, open: false });
  await block('QQ', 3, 'B GOLD INC', { township: T2, at: 2, open: false, customerId: '2' }); // closed claims do not vote
  await claim('NV2', 'QQ 4', { township: T2, at: 3 });
  // A holder that is no longer current is not a listed holder.
  await claim('NV3', 'WR 5', { at: 4 });
  await holder('NV3', 'B GOLD INC', { customerId: '2' });
  await db.query("UPDATE claims.claim_holder SET is_current = false WHERE serial_number = 'NV3'");
  await infer();
  assert.deepEqual((await inferred()).map((h) => h.s + ' ' + h.owner), ['NV3 A GOLD INC']);
});

test('an inferred owner ends when a listing names the holder, and is kept as history', async () => {
  await block('WR', 20, 'A GOLD INC');
  await claim('NV1', 'WR 4', { at: 1 });
  await claim('NV2', 'WR 5', { at: 1 });
  await infer();
  await holder('NV1', 'B GOLD INC', { customerId: '2' });
  const r = await infer('2026-12-31');
  assert.deepEqual([r.new, r.changed, r.closed], [0, 0, 1]);
  assert.deepEqual((await inferred()).map((h) => [h.s, h.cur]), [['NV1', false], ['NV2', true]]);
  assert.deepEqual(
    await rows("SELECT last_seen::text FROM claims.claim_holder WHERE basis = 'inferred' ORDER BY serial_number"),
    [{ last_seen: '2026-12-24' }, { last_seen: '2026-12-31' }]
  );

  // The claimant sync does the same the moment it lists the claim.
  const listing = {
    findLayer: async (url) => url + '/4',
    async readLayer(url, options) {
      const features = [{ properties: { Serial_Number: 'NV2', Claimant: 'C GOLD INC', Customer_Id: '3.0' }, geometry: null }];
      await options.onStart(1);
      await options.onPage(features);
      return { expected: 1, read: 1, vanished: [] };
    },
  };
  const listed = await syncClaimants('claims_ut')(db, listing, { date: '2027-01-07' });
  assert.match(listed.message, /1 inferred owners replaced by the listed holder/);
  assert.deepEqual((await inferred()).map((h) => [h.s, h.cur]), [['NV1', false], ['NV2', false]]);
  // Ended, never deleted.
  assert.equal((await rows("SELECT 1 FROM claims.claim_holder WHERE basis = 'inferred'")).length, 2);
});

test('an inference follows the evidence: it ends, changes owner or returns', async () => {
  await block('WR', 3, 'A GOLD INC');
  await claim('NV1', 'WR 4', { at: 1 });
  await infer();
  // The block is sold.
  await db.query("UPDATE claims.claim_holder SET is_current = false WHERE basis = 'source'");
  for (const serial of ['NVWR1', 'NVWR2', 'NVWR3']) await holder(serial, 'B GOLD INC', { customerId: '2' });
  const sold = await infer('2026-12-31');
  assert.deepEqual([sold.new, sold.changed, sold.closed], [1, 0, 1]);
  assert.deepEqual((await inferred()).map((h) => [h.owner, h.cur]), [['A GOLD INC', false], ['B GOLD INC', true]]);
  // The claim closes.
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'NV1'");
  assert.equal((await infer('2027-01-07')).closed, 1);
  // And reopens.
  await db.query("UPDATE claims.claim SET is_open = true WHERE serial_number = 'NV1'");
  const back = await infer('2027-01-14');
  assert.deepEqual([back.new, back.changed, back.closed], [0, 1, 0]);
  assert.match(back.message, /1 earlier inferences apply again/);
  assert.deepEqual(
    await rows("SELECT first_seen::text AS first, last_seen::text AS last FROM claims.claim_holder WHERE basis = 'inferred' AND is_current"),
    [{ first: '2026-12-31', last: '2027-01-14' }]
  );
});

test('running it again changes nothing', async () => {
  await block('WR', 3, 'A GOLD INC');
  await block('OLD', 5, 'B GOLD INC', { township: T2, at: 2, customerId: '2' });
  await claim('NV1', 'WR 4', { at: 1 });
  await claim('NV2', 'NEW 1', { township: T2, at: 2 });
  await claim('NV3', 'LONE 1', { at: 4 });
  await neighbours(5);
  await infer();
  const before = await snapshot();
  const r = await infer();
  assert.deepEqual([r.read, r.new, r.changed, r.closed], [3, 0, 0, 0]);
  assert.deepEqual(await snapshot(), before);
  const later = await infer('2026-12-31');
  assert.deepEqual([later.new, later.changed, later.closed], [0, 0, 0]);
  assert.deepEqual(
    await rows("SELECT DISTINCT first_seen::text AS first, last_seen::text AS last FROM claims.claim_holder WHERE basis = 'inferred'"),
    [{ first: '2026-12-24', last: '2026-12-31' }]
  );
});

test('it needs the claims and the claimant names first, and a failure changes nothing', async () => {
  await assert.rejects(infer(), /load the active claims first/);
  await claim('NV1', 'WR 4', { at: 1 });
  await assert.rejects(infer(), /load the claimant names first/);
  await block('WR', 3, 'A GOLD INC');
  await claim('NV2', 'WR 5', { at: 1 });
  await infer();
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'NV1'");
  const before = await snapshot();
  const failing = Object.create(db, {
    query: {
      value: (sql, args) => (/SET is_current = false/.test(sql) ? Promise.reject(new Error('disk full')) : db.query(sql, args)),
    },
  });
  await assert.rejects(syncInferredOwners(failing, null, { date: '2026-12-31' }), /disk full/);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(
    (await rows('SELECT status, source_code FROM meta.sync_run ORDER BY id DESC LIMIT 1')),
    [{ status: 'failed', source_code: 'claims_inferred' }]
  );
});

test('name stems and townships are read from what BLM publishes', async () => {
  const names = ['WR 191', 'RH #33', 'APACHE NO. 1', 'G E 10', 'KVC-12A', 'big  casino 7', 'HARD TIMES', '12', '', null];
  const stems = await rows(`SELECT ${stemSql('n')} AS stem FROM unnest($1::text[]) WITH ORDINALITY AS t (n, i) ORDER BY i`, [names]);
  assert.deepEqual(stems.map((s) => s.stem), ['WR', 'RH', 'APACHE', 'G E', 'KVC', 'BIG CASINO', 'HARD TIMES', null, null, null]);
  const places = ['NV 21 0450N 0700E 032 A NWNE|NV 21 0450N 0700E 033 A SW', 'ID 08 0160N 0040W 012 SW', 'SD', null];
  const townships = await rows(`SELECT ${townshipSql('d')} AS t FROM unnest($1::text[]) WITH ORDINALITY AS t (d, i) ORDER BY i`, [places]);
  assert.deepEqual(townships.map((t) => t.t), ['NV 21 0450N 0700E', 'ID 08 0160N 0040W', null, null]);
});
