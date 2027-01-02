// The server of the app. `npm start` runs scripts/start.js, which starts the database first and then this.
'use strict';

const { createPool } = require('./db');
const { createApp } = require('./app');
const { createErrorLog } = require('./error-log');
const { createSyncProcess } = require('./sync-process');
const { startWhenDue, keepDue } = require('./weekly-start');

const PORT = Number(process.env.APP_PORT || 3210);

const db = createPool();
// Tiles get their own connections, and time to wait for one.
const tileDb = createPool({ max: 4, connectionTimeoutMillis: 30000, statement_timeout: 30000 });
// What the pages only read: a query that goes wrong gives its connection back. An edit can rightly take minutes, so those go over `db`.
const readDb = createPool({ statement_timeout: 60000 });
const sync = createSyncProcess();

let started;
const listening = new Promise((resolve) => { started = resolve; });

const app = createApp({ db, sync, tileDb, readDb, onError: createErrorLog() });
// Windows takes `localhost` for ::1 first and waits 0.2 s on each new connection when nobody answers there. Without it the app works all the same.
app.listen(PORT, '::1', () => {});
app.listen(PORT, '127.0.0.1', (err) => {
  if (err) {
    console.error(
      err.code === 'EADDRINUSE'
        ? 'port ' + PORT + ' is in use. Is the app already running? Otherwise set APP_PORT in .env.'
        : err.message
    );
    process.exit(1);
  }
  console.log('NV Resources is at http://localhost:' + PORT);
  started();
  app.warmUp();
  if (process.env.NVR_AUTO_SYNC !== 'off') {
    startWhenDue({ db, sync });
    keepDue({ db, sync });
  }
});

module.exports = { listening };
