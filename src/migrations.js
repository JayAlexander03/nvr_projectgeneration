// The SQL files of db/migrations, applied in name order, each one once.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { inTransaction } = require('./db');

const DIR = path.join(__dirname, '..', 'db', 'migrations');
const files = () => fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();

async function applied(db) {
  const { rows } = await db.query("SELECT to_regclass('meta.migration') IS NOT NULL AS there");
  return new Set(rows[0].there ? (await db.query('SELECT name FROM meta.migration')).rows.map((r) => r.name) : []);
}

// The files this database does not have yet.
async function pending(db) {
  const done = await applied(db);
  return files().filter((f) => !done.has(f));
}

// Those among `names` that are still being written: Git does not hold them as they are. Null when Git cannot tell.
function notInGit(names) {
  if (names.length === 0) return [];
  try {
    const said = execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', '.'], { cwd: DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return names.filter((name) => said.split('\n').some((line) => line.trim().endsWith('/' + name) || line.trim().endsWith(' ' + name)));
  } catch {
    return null;
  }
}
const unfinished = (names) => notInGit(names) ?? [];

// The same where nobody watches: without Git's word nothing is taken for finished.
function unfinishedForSure(names) {
  const drafts = notInGit(names);
  if (drafts === null) throw new Error('The database needs an update, and Git did not answer whether it is finished. Start the app: it applies the update by itself.');
  return drafts;
}

// What is pending, in two: `ready` can be applied by itself, `drafts` waits for its author, from the first unfinished file on,
// since files go in by name order.
async function waiting(db, { isDraft = unfinished } = {}) {
  const names = await pending(db);
  const first = names.indexOf(isDraft(names)[0]);
  return first < 0 ? { ready: names, drafts: [] } : { ready: names.slice(0, first), drafts: names.slice(first) };
}

const draftText = (drafts) => 'An update of the database is not finished: ' + drafts.join(', ') + '. Once it is, run: npm run db:migrate';

// Applies what is pending and gives the names, or only those of `only`. `client` is one connection, not a pool.
async function migrate(client, { log = () => {}, only = null } = {}) {
  await client.query('CREATE SCHEMA IF NOT EXISTS meta');
  await client.query(
    `CREATE TABLE IF NOT EXISTS meta.migration (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`
  );
  const before = await applied(client);
  const wanted = files().filter((f) => !before.has(f) && (only === null || only.includes(f)));

  // The settings of the Rules page are taken off the land first, so that a migration meets what the sources say, and laid over it again after.
  const { liftRules, applyRules } = require('./land-rules');
  const ruled = wanted.length > 0 && before.has('055_land_rules.sql');
  if (ruled) await inTransaction(client, async () => {
    await liftRules(client);
    await client.query('UPDATE app.land_rule_state SET applied = -1'); // cut off before they are back on: any sync lays them again
  });
  try {
    for (const file of wanted) {
      log('applying ' + file);
      await inTransaction(client, async () => {
        await client.query(fs.readFileSync(path.join(DIR, file), 'utf8'));
        await client.query('INSERT INTO meta.migration (name) VALUES ($1)', [file]);
      }).catch((err) => { throw new Error(file + ' failed: ' + err.message); });
    }
  } finally {
    if (ruled) await inTransaction(client, async () => { await liftRules(client); await applyRules(client); });
  }
  return wanted;
}

module.exports = { migrate, pending, unfinished, unfinishedForSure, waiting, draftText };
