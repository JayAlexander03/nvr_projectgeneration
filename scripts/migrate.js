// Applies the SQL files in db/migrations in name order, each one once. The app does it by itself when it starts.
// Usage: npm run db:migrate
'use strict';

const { connect, explain } = require('../src/db');
const { migrate } = require('../src/migrations');

(async () => {
  const client = await connect();
  try {
    const { length } = await migrate(client, { log: console.log });
    console.log(length === 0 ? 'database is up to date' : 'applied ' + length + ' migration(s)');
  } finally {
    await client.end();
  }
})().catch((err) => {
  console.error(explain(err) ?? err.message);
  process.exit(1);
});
