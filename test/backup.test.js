// Backup and restore, on a scratch database and a temporary folder. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('../src/db');
const { backUp, restore, listBackups, outdated, backupState, nameFor } = require('../src/backup');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let dir;
const copy = 'nvr_test_restored_' + process.pid;
test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-backup-'));
  scratch = await createScratchDatabase('backup');
});
test.after(async () => {
  await scratch.admin.query('DROP DATABASE IF EXISTS ' + copy + ' WITH (FORCE)');
  await scratch.drop();
  fs.rmSync(dir, { recursive: true });
});

test('a backup restores into a new database, shapes and comments included', async () => {
  const db = await connect({ database: scratch.name });
  await db.query("INSERT INTO app.candidate (name, commodity_code, acres, geom) VALUES ('Ñandú', 'au', 40, ST_Multi(ST_MakeEnvelope(-117, 39, -116.99, 39.01, 4326)))");
  await db.query("INSERT INTO app.candidate_comment (candidate_id, body) SELECT id, 'keep me' FROM app.candidate");
  await db.end();
  const { file } = await backUp({ dir, database: scratch.name });
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
  await restore(file, copy);
  const restored = await connect({ database: copy });
  const { rows } = await restored.query('SELECT d.name, m.body, ST_AsText(d.geom) AS shape, (SELECT count(*)::int FROM meta.migration) AS migrations FROM app.candidate d JOIN app.candidate_comment m ON m.candidate_id = d.id');
  await restored.end();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].name, rows[0].body, rows[0].shape.startsWith('MULTIPOLYGON'), rows[0].migrations], ['Ñandú', 'keep me', true, fs.readdirSync('db/migrations').length]);
  await assert.rejects(restore(file, copy), /exists already/);
  await assert.rejects(restore(file, 'x; DROP'), /small letters/);
});

test('two backups of one second are both kept', async () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-backup-'));
  const at = new Date(2027, 0, 2, 16, 47, 34);
  const made = await Promise.all([1, 2].map(() => backUp({ dir: other, database: scratch.name, at })));
  assert.deepEqual(made.map((b) => path.basename(b.file)).sort(), ['nvr_2027-01-02_164734.dump', 'nvr_2027-01-02_164735.dump']);
  assert.ok(made.every((b) => b.bytes > 1000));
  assert.equal(fs.readdirSync(other).length, 2);
  fs.rmSync(other, { recursive: true });
});

test('a failed backup or restore leaves nothing behind and removes no earlier copy', async () => {
  const before = fs.readdirSync(dir);
  await assert.rejects(backUp({ dir, database: 'nvr_test_no_such' }), /does not exist/);
  assert.deepEqual(fs.readdirSync(dir), before);
  // A copy cut short is refused, and its half-filled database goes.
  const whole = fs.readFileSync(listBackups(dir)[0].file);
  const cut = path.join(dir, 'cut.dump');
  fs.writeFileSync(cut, whole.subarray(0, whole.length >> 1));
  await assert.rejects(restore(cut, copy + '_cut'));
  assert.equal((await scratch.admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [copy + '_cut'])).rowCount, 0);
  // One changed bit in the middle of the data is noticed too.
  const at = whole.indexOf(Buffer.from([0x78, 0x5e]), whole.length >> 2) + 40; // inside a compressed block
  assert.ok(at > 1000, 'past the header');
  whole[at] ^= 1;
  fs.writeFileSync(cut, whole);
  await assert.rejects(restore(cut, copy + '_cut'));
  fs.rmSync(cut);
});

test('the last of each of 14 days and of 12 months are kept, and the newest 3 whatever their day', () => {
  const at = (i) => new Date(2026, 11, 25 - i, 12, 30);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-backup-'));
  for (let i = 0; i < 500; i += 1) fs.writeFileSync(path.join(other, nameFor(at(i))), '');
  fs.writeFileSync(path.join(other, 'nvr_mine.dump'), '');
  const all = listBackups(other);
  assert.equal(all.length, 500, 'a file named otherwise is left alone');
  const gone = new Set(outdated(all));
  const kept = all.filter((b) => !gone.has(b));
  assert.equal(kept.length, 14 + 11);
  assert.deepEqual(kept.slice(14, 16).map((b) => b.name), ['nvr_2026-11-30_123000.dump', 'nvr_2026-10-31_123000.dump']);
  // An update of the database makes one more: those of one day never push out the days before.
  const busy = Array.from({ length: 20 }, (_, i) => nameFor(new Date(2026, 11, 26, 12, 30, 59 - i)));
  for (const name of busy) fs.writeFileSync(path.join(other, name), '');
  const all2 = listBackups(other);
  const gone2 = new Set(outdated(all2));
  const kept2 = all2.filter((b) => !gone2.has(b)).map((b) => b.name);
  assert.deepEqual([kept2.slice(0, 3), kept2.length, kept2[3]], [busy.slice(0, 3), 3 + 13 + 11, 'nvr_2026-12-25_123000.dump']);
  for (const name of busy) fs.rmSync(path.join(other, name));
  const setting = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = other;
  assert.equal(backupState().at.getTime(), at(0).getTime());
  process.env.BACKUP_DIR = path.join(other, 'none');
  assert.equal(backupState().at, null);
  if (setting === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = setting;
  fs.rmSync(other, { recursive: true });
});
