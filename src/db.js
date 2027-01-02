// Connection settings for the local database. See docker-compose.yml.
'use strict';

const { Client, Pool } = require('pg');
require('dotenv').config({ quiet: true });

const settings = () => ({
  host: process.env.PGHOST || 'localhost',
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || 'nvr',
  password: process.env.PGPASSWORD || undefined,
  database: process.env.PGDATABASE || 'nvr',
});

// One connection, for a sync: its temporary tables and lock belong to it.
async function connect(overrides = {}) {
  // Docker can take a connection and never answer while it starts or stops: give up, so that a sync does not wait for ever.
  const client = new Client({ ...settings(), connectionTimeoutMillis: 10000, ...overrides });
  // Without a listener, a lost connection would end the process. The query in
  // progress still fails with its own error, which is the one to report.
  client.on('error', () => {});
  await client.connect();
  return client;
}

// Shared connections, for the server's short queries. One of over a second is written to the log of the database container.
function createPool(overrides = {}) {
  // Without jit: it costs seconds on queries of many parts, such as those of a candidate, and saves none on the rest.
  const pool = new Pool({ ...settings(), max: 5, connectionTimeoutMillis: 5000, options: '-c jit=off -c log_min_duration_statement=1000', ...overrides });
  pool.on('error', () => {}); // an idle connection was lost; the next query opens another
  return pool;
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

const MISSING_UPDATE = 'The database is missing an update. Close the app and start it again: it applies the update by itself.';

// What the user can do about a database error, or null when it is another kind.
function explain(err) {
  // All connections are taken: the database is there. pg words one that does not answer differently.
  if (/timeout exceeded when trying to connect/i.test(err.message)) return 'The app is still working on earlier requests. Try again in a moment.';
  if (err.code === '57014') return 'This took too long and was stopped. Try again in a moment.';
  if (['ECONNREFUSED', 'ECONNRESET', '57P01', '57P03'].includes(err.code) ||
      /connection (terminated|timeout)|^timeout expired$/i.test(err.message)) {
    return 'The database is not answering. Close the app and start it again: that starts Docker and the database too.';
  }
  if (['42P01', '42703', '3F000'].includes(err.code)) {
    return MISSING_UPDATE;
  }
  return null;
}

module.exports = { explain, MISSING_UPDATE, connect, createPool, inTransaction };
