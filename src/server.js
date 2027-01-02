// The server of the app. `npm start` runs scripts/start.js, which starts the database first and then this.
'use strict';

const { createPool } = require('./db');
const { createApp } = require('./app');
const { rankedGround } = require('./ranked');
const { createSyncProcess } = require('./sync-process');
const { startWhenDue, keepDue } = require('./weekly-start');

const PORT = Number(process.env.APP_PORT || 3210);

const db = createPool();
// Tiles get their own connections, and time to wait for one.
const tileDb = createPool({ max: 4, connectionTimeoutMillis: 30000, statement_timeout: 30000 });
const sync = createSyncProcess();

let started;
const listening = new Promise((resolve) => { started = resolve; });

createApp({ db, sync, tileDb }).listen(PORT, '127.0.0.1', (err) => {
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
  // Counted now, so that the first page does not wait for it; where it cannot be, the page tries again and says why.
  rankedGround(db).catch(() => {});
  if (process.env.NVR_AUTO_SYNC !== 'off') {
    startWhenDue({ db, sync });
    keepDue({ db, sync });
  }
});

module.exports = { listening };
