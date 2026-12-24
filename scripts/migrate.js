// Applies the SQL files in db/migrations in name order, each one once.
// Usage: npm run db:migrate
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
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

    let count = 0;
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
    console.log(count === 0 ? 'database is up to date' : 'applied ' + count + ' migration(s)');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
