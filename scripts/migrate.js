// Applies the SQL files in db/migrations in name order, each one once.
// Usage: npm run db:migrate
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { inTransaction } = require('../src/db');
require('dotenv').config({ quiet: true });

const MIGRATIONS_DIR = path.join(__dirname, '..', 'db', 'migrations');

async function main() {
  const host = process.env.PGHOST || 'localhost';
  const port = Number(process.env.PGPORT || 5433);
  const client = new Client({
    host,
    port,
    user: process.env.PGUSER || 'nvr',
    password: process.env.PGPASSWORD || undefined,
    database: process.env.PGDATABASE || 'nvr',
  });
  try {
    await client.connect();
  } catch (err) {
    throw new Error(
      'cannot connect to the database at ' + host + ':' + port + ' (' + err.message + ').\n' +
      'Start it with "npm run db:up" and wait a few seconds, then try again.'
    );
  }

  try {
    await client.query('CREATE SCHEMA IF NOT EXISTS meta');
    await client.query(
      `CREATE TABLE IF NOT EXISTS meta.migration (
         name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`
    );

    const applied = new Set(
      (await client.query('SELECT name FROM meta.migration')).rows.map((r) => r.name)
    );
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    // The settings of the Rules page are taken off the land first, so that a migration meets what the sources say, and laid over it again after.
    const pending = files.filter((f) => !applied.has(f));
    const { liftRules, applyRules } = require('../src/land-rules');
    const ruled = pending.length > 0 && applied.has('055_land_rules.sql');
    if (ruled) await inTransaction(client, async () => {
      await liftRules(client);
      await client.query('UPDATE app.land_rule_state SET applied = -1'); // cut off before they are back on: any sync lays them again
    });

    let count = 0;
    try {
      for (const file of files) {
        if (applied.has(file)) continue;
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
        console.log('applying ' + file);
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO meta.migration (name) VALUES ($1)', [file]);
          await client.query('COMMIT');
          count += 1;
        } catch (err) {
          await client.query('ROLLBACK');
          throw new Error(file + ' failed: ' + err.message);
        }
      }
    } finally {
      if (ruled) await inTransaction(client, async () => { await liftRules(client); await applyRules(client); });
    }
    console.log(count === 0 ? 'database is up to date' : 'applied ' + count + ' migration(s)');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
