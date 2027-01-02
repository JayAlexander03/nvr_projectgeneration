// The sync that Windows starts applies a finished update of the database by itself. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { connect } = require('../src/db');
const { STEPS } = require('../src/sync/steps');
const { PROCESS_KEY } = require('../src/sync/run');
const { pending, unfinishedForSure } = require('../src/migrations');
const { isAppOpen, isBehind, updateDatabase } = require('../src/update-database');
const { listBackups } = require('../src/backup');
const { createScratchDatabase } = require('./helpers/scratch-database');

const FILE = '074_claim_namings.sql';
let scratch;
let db;
let dir;
let log;
let closedPort;
test.before(async () => {
  scratch = await createScratchDatabase('update');
  db = await connect({ database: scratch.name });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-update-'));
  log = path.join(dir, 'due.log');
  // Nothing is due, so no run asks a server.
  for (const { source } of Object.values(STEPS)) await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ($1, 'ok', now())", [source]);
  const free = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => free.once('listening', resolve));
  closedPort = free.address().port;
  await new Promise((resolve) => free.close(resolve));
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
  fs.rmSync(dir, { recursive: true });
});

const run = (args = ['--due'], over = {}) => new Promise((resolve) => execFile(process.execPath, ['scripts/sync.js', ...args],
  { env: { ...process.env, PGDATABASE: scratch.name, NVR_AUTO_SYNC: '', NVR_DUE_LOG: log, BACKUP_DIR: dir, APP_PORT: String(closedPort), ...over } },
  (err, out, said) => resolve({ code: err ? err.code : 0, text: out + said })));
const lastNote = () => fs.readFileSync(log, 'utf8').trim().split('\n').at(-1);
const forget = () => db.query('DELETE FROM meta.migration WHERE name = $1', [FILE]);
const backups = () => listBackups(dir).length;

test('an update that fails leaves the database as it was, and is told', async () => {
  await forget(); // its table is there still, so the file cannot run
  const { code, text } = await run();
  assert.equal(code, 1, text);
  assert.match(lastNote(), /FAILED: 074_claim_namings\.sql failed: .*already exists/);
  assert.deepEqual([await pending(db), backups()], [[FILE], 1]); // the copy comes first
});

test('nothing is applied while the app is open, without the word of Git, or by a sync started by hand', async () => {
  const before = backups();
  const app = net.createServer((socket) => socket.end()).listen(0, '127.0.0.1');
  await new Promise((resolve) => app.once('listening', resolve));
  const { port } = app.address();
  try {
    assert.deepEqual([await isAppOpen(port), await isAppOpen(closedPort)], [true, false]);
    assert.equal((await run(['--due'], { APP_PORT: String(port) })).code, 1);
  } finally {
    await new Promise((resolve) => app.close(resolve));
  }
  assert.match(lastNote(), /FAILED: The database is missing an update\. Close the app/);
  const noGit = Object.fromEntries(Object.keys(process.env).filter((name) => /^path$/i.test(name)).map((name) => [name, dir]));
  assert.equal((await run(['--due'], noGit)).code, 1);
  assert.match(lastNote(), /FAILED: .*Git did not answer/);
  assert.match((await run(['states'])).text, /missing an update/);
  // Another sync at work: no error, and nothing touched.
  await db.query('SELECT pg_advisory_lock($1)', [PROCESS_KEY]);
  const busy = await run();
  await db.query('SELECT pg_advisory_unlock($1)', [PROCESS_KEY]);
  assert.deepEqual([busy.code, /Another sync is running/.test(busy.text)], [0, true]);
  assert.deepEqual([await pending(db), backups()], [[FILE], before]);
});

test('a file Git does not hold counts as unfinished', () => {
  const draft = path.join(__dirname, '..', 'db', 'migrations', '000_not_finished_' + process.pid + '.txt');
  fs.writeFileSync(draft, '');
  try {
    assert.deepEqual(unfinishedForSure([path.basename(draft), '001_init.sql']), [path.basename(draft)]);
  } finally {
    fs.rmSync(draft);
  }
});

test('what is to be applied is asked again after the backup, and the app waits while settings are off the land', async () => {
  const before = process.env.BACKUP_DIR;
  Object.assign(process.env, { BACKUP_DIR: dir, PGDATABASE: scratch.name });
  try {
    let copies = null;
    await assert.rejects(updateDatabase(db, { ready: [FILE], again: async () => { copies = backups(); throw new Error('not finished'); } }), /not finished/);
    assert.deepEqual([copies > 0, await pending(db)], [true, [FILE]]);
  } finally {
    delete process.env.PGDATABASE;
    if (before === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = before;
  }
  await db.query('INSERT INTO meta.migration (name) VALUES ($1)', [FILE]);
  assert.equal(await isBehind(db), false);
  const { applied } = (await db.query('SELECT applied FROM app.land_rule_state')).rows[0];
  await db.query('UPDATE app.land_rule_state SET applied = -1');
  assert.equal(await isBehind(db), true);
  await db.query('UPDATE app.land_rule_state SET applied = $1', [applied]);
  await forget();
  assert.equal(await isBehind(db), true);
});

test('a finished update is applied after a backup, and the sync goes on', async () => {
  const before = backups();
  await db.query('DROP TABLE claims.claim_naming_claim, claims.claim_naming; ALTER TABLE claims.claimant DROP COLUMN is_from_owner CASCADE');
  const { code, text } = await run();
  assert.equal(code, 0, text);
  assert.deepEqual([await pending(db), backups()], [[], before + 1]);
  assert.equal((await db.query("SELECT to_regclass('claims.claim_naming') IS NOT NULL AS yes")).rows[0].yes, true);
  const notes = fs.readFileSync(log, 'utf8').trim().split('\n').slice(-3).map((line) => line.split('  ')[1]);
  assert.deepEqual(notes, ['updating the database: ' + FILE, 'updated the database', 'nothing is due']);
  // The day after there is nothing to do, and no further copy.
  assert.equal((await run()).code, 0);
  assert.equal(backups(), before + 1);
});
