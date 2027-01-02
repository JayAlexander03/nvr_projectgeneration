// The checks the app makes of its own copy after a sync. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncChecks, readFigures, windowsBefore, differences } = require('../src/sync/checks');
const { createScratchDatabase } = require('./helpers/scratch-database');

const AT = { now: new Date('2026-12-31T14:00:00Z') };
let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('checks');
  db = await connect({ database: scratch.name });
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('blm_claims_open', 'ok', '2026-12-31T13:00:00Z')");
  // 60 claims entered in the week of 21 December, 30 the week before, 10 since; every third is held by two.
  const ids = [];
  for (const name of ['ALPHA', 'BETA']) ids.push((await db.query("INSERT INTO claims.claimant (name_raw, name_norm) VALUES ($1, $1) RETURNING id", [name])).rows[0].id);
  for (let i = 0; i < 100; i++) {
    const day = i < 60 ? '2026-12-21' : i < 90 ? '2026-12-20' : '2026-12-28';
    await db.query("INSERT INTO claims.claim (serial_number, disposition, is_open, geo_state, blm_created, first_seen, last_seen) VALUES ($1, 'Active', true, 'NV', $2, '2026-12-31', '2026-12-31')", ['NV' + i, day + 'T00:00:00Z']);
    for (const id of i % 3 === 0 ? ids : [ids[0]]) await db.query("INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen, is_current) VALUES ($1, $2, 'source', 'claims_nv', '2026-12-31', '2026-12-31', true)", ['NV' + i, id]);
  }
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});

const blm = (answers) => {
  const asked = [];
  return { asked, count: async (url, where) => { asked.push(where); const n = answers[asked.length - 1]; if (n instanceof Error) throw n; return n; } };
};

test('the weeks compared are whole ones, Monday to Sunday, before the copy', () => {
  const labels = (at) => windowsBefore(new Date(at)).map((w) => w.label);
  // BLM publishes a day's claims into the next one: neither the day of the copy nor the one before it is compared.
  assert.deepEqual(labels('2026-12-31T13:00:00Z'), ['2026-12-21 to 2026-12-27', '2026-12-14 to 2026-12-20', '2026-12-28 to 2026-12-29', 'all active claims']);
  assert.equal(labels('2026-12-30T13:00:00Z')[2], '2026-12-28');
  for (const early of ['2026-12-28T13:00:00Z', '2026-12-29T13:00:00Z']) assert.deepEqual(labels(early).slice(2), ['all active claims']);
  assert.equal(labels('2026-12-28T00:10:00Z')[0], '2026-12-21 to 2026-12-27'); // a Monday
  assert.equal(labels('2026-12-27T23:00:00Z')[0], '2026-12-14 to 2026-12-20'); // a Sunday
});

test('a copy that agrees passes, and says its figures', async () => {
  const service = blm([60, 31, 10, 101]);
  const r = await syncChecks(db, service, AT);
  assert.equal(r.status, 'ok', r.message);
  assert.match(r.message, /2026-12-21 to 2026-12-27 60 and 60; 2026-12-14 to 2026-12-20 30 and 31; 2026-12-28 to 2026-12-29 10 and 10; all active claims 100 and 101/);
  assert.match(r.message, /20 largest stakers agree/);
  const figures = readFigures(r.message);
  assert.deepEqual([figures.copied, figures.periods.map((p) => [p.here, p.blm, p.isOff])], ['2026-12-31', [[60, 60, false], [30, 31, false], [10, 10, false], [100, 101, false]]]);
  assert.equal(figures.rest, 'The 20 largest stakers agree with a separate count, by open and by recent claims.');
  assert.equal(service.asked[0], "Created >= DATE '2026-12-21' AND Created < DATE '2026-12-28'");
  assert.equal(service.asked[3], '1=1');
});

test('a copy that is short is a warning, a service that does not answer is a failure, and of an old copy only whole weeks are compared', async () => {
  const short = await syncChecks(db, blm([90, 30, 10, 130]), AT);
  assert.equal(short.status, 'warning');
  assert.match(short.message, /differ by more than expected for 2026-12-21 to 2026-12-27, all active claims/);
  // The page marks the periods the report names, and says the rest of it in words.
  const read = readFigures(short.message);
  assert.deepEqual(read.periods.filter((p) => p.isOff).map((p) => p.label), ['2026-12-21 to 2026-12-27', 'all active claims']);
  assert.match(read.rest, /^The 20 largest .*look into it\.$/);
  assert.equal(readFigures('Something else.'), null);
  assert.equal(readFigures(null), null);
  await assert.rejects(syncChecks(db, blm([new Error('HTTP 503')]), AT), /could not be compared with BLM: HTTP 503 The 20 largest stakers agree/); // failed, so asked again soon
  const old = blm([60, 30]);
  const late = await syncChecks(db, old, { now: new Date('2027-01-08T13:00:00Z') });
  assert.deepEqual([late.status, old.asked.length], ['ok', 2]);
  assert.match(late.message, /copied 2026-12-31: 2026-12-21 to 2026-12-27 60 and 60; 2026-12-14 to 2026-12-20 30 and 30\. The 20/);
});

test('a ranking that differs from the tally is told, and equal counts may change places', () => {
  const tally = { open: new Map([['a', 5], ['b', 5], ['c', 2]]) };
  const page = (...list) => list.map(([key, open]) => ({ key, name: key.toUpperCase(), open }));
  assert.deepEqual(differences(page(['b', 5], ['a', 5], ['c', 2]), tally, 'open'), []);
  assert.deepEqual(differences(page(['a', 5], ['b', 4], ['c', 2]), tally, 'open'), ['B (4 on the page, 5 counted)']);
  assert.deepEqual(differences(page(['a', 5], ['b', 5]), tally, 'open'), ['a staker is missing from the page']);
});
