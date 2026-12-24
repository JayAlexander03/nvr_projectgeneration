// Connection settings for the local database. See docker-compose.yml.
'use strict';

const { Client } = require('pg');
require('dotenv').config({ quiet: true });

async function connect(overrides = {}) {
  const client = new Client({
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5433),
    user: process.env.PGUSER || 'nvr',
    password: process.env.PGPASSWORD || undefined,
    database: process.env.PGDATABASE || 'nvr',
    ...overrides,
  });
  // Without a listener, a lost connection would end the process. The query in
  // progress still fails with its own error, which is the one to report.
  client.on('error', () => {});
  await client.connect();
  return client;
}

async function inTransaction(db, work) {
  await db.query('BEGIN');
  try {
    const result = await work();
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {}); // the first error is the useful one
    throw err;
  }
}

module.exports = { connect, inTransaction };
