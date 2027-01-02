// Answers kept until a sync or an edit. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { keep, peek } = require('../src/kept');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('kept');
  db = createPool({ database: scratch.name });
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});

test('an answer is worked out once, and again after a sync, an edit, a setting or a new name of a company', async () => {
  let n = 0;
  const read = () => keep(db, 'a', async () => { n += 1; return { n }; });
  assert.equal(await peek(db, 'a'), undefined);
  assert.deepEqual(await Promise.all([read(), read(), read()]), [{ n: 1 }, { n: 1 }, { n: 1 }]); // asked for together
  assert.deepEqual([await read(), await peek(db, 'a')], [{ n: 1 }, { n: 1 }]);
  const changes = ["INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('blm_wsa', 'ok', now())",
    'UPDATE app.score_state SET changed_at = clock_timestamp()', "UPDATE meta.setting SET value = 'NV' WHERE key = 'states'",
    "INSERT INTO claims.company (name) VALUES ('Alpha')", "UPDATE claims.company SET name = 'Beta', updated_at = clock_timestamp()"];
  for (const [i, sql] of changes.entries()) {
    await db.query(sql);
    assert.equal(await peek(db, 'a'), undefined, sql);
    assert.deepEqual(await read(), { n: i + 2 }, sql);
  }
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('blm_wsa', 'failed', now())");
  assert.deepEqual(await read(), { n: changes.length + 1 }, 'a failed run changed nothing');
});

test('what failed is asked again, and only so many are kept', async () => {
  await assert.rejects(keep(db, 'b', async () => { throw new Error('away'); }), /away/);
  assert.equal(await keep(db, 'b', async () => 'here'), 'here');
  for (let i = 0; i < 40; i += 1) await keep(db, 'many ' + i, async () => i);
  assert.equal(await peek(db, 'b'), undefined);
  assert.equal(await peek(db, 'many 39'), 39);
});

test('heavy questions take turns, and one nobody waits for any more is skipped', async () => {
  const ends = [];
  let running = 0;
  let most = 0;
  const heavy = (key, isWanted) => keep(db, key, async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => ends.push(resolve));
    running -= 1;
    return key;
  }, { isHeavy: true, isWanted });
  const until = async (done) => { while (!done()) await new Promise((resolve) => setTimeout(resolve, 5)); };
  const first = [heavy('h1'), heavy('h2')];
  await until(() => ends.length === 2);
  let isThere = true;
  const left = heavy('h3', () => isThere);
  const waits = heavy('h4', () => false);
  const shared = heavy('h4', () => true); // a second reader of the same question
  const skipped = assert.rejects(left, { status: 499 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(ends.length, 2);
  isThere = false;
  ends[0](); ends[1]();
  await skipped;
  await until(() => ends.length === 3);
  ends[2]();
  assert.deepEqual(await Promise.all([...first, waits, shared]), ['h1', 'h2', 'h4', 'h4']);
  assert.equal(most, 2);
});
