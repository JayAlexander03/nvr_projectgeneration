// Applies the SQL files in db/migrations in name order, each one once. The app does it by itself when it starts.
// Also those not committed yet. Not beside a sync, which would meet the land without the owner's settings. It makes no backup.
// Usage: npm run db:migrate
'use strict';

const { connect, explain } = require('../src/db');
const { migrate } = require('../src/migrations');
const { PROCESS_KEY } = require('../src/sync/run');

(async () => {
  const client = await connect();
  try {
    if (!(await client.query('SELECT pg_try_advisory_lock($1) AS ok', [PROCESS_KEY])).rows[0].ok) throw new Error('A sync is running. Try again when it has finished.');
    const { length } = await migrate(client, { log: console.log });
    console.log(length === 0 ? 'database is up to date' : 'applied ' + length + ' migration(s)');
  } finally {
    await client.end();
  }
})().catch((err) => {
  console.error(explain(err) ?? err.message);
  process.exit(1);
});
