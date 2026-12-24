// Starts the app on this PC. Usage: npm start
'use strict';

const { createPool } = require('./db');
const { createApp } = require('./app');
const { createSyncProcess } = require('./sync-process');
const { startWhenDue } = require('./weekly-start');

const PORT = Number(process.env.APP_PORT || 3210);

const db = createPool();
const sync = createSyncProcess();

createApp({ db, sync }).listen(PORT, '127.0.0.1', (err) => {
  if (err) {
    console.error(
      err.code === 'EADDRINUSE'
        ? 'port ' + PORT + ' is in use. Is the app already running? Otherwise set APP_PORT in .env.'
        : err.message
    );
    process.exit(1);
  }
  console.log('NV Resources is at http://localhost:' + PORT);
  if (process.env.NVR_AUTO_SYNC !== 'off') startWhenDue({ db, sync });
});
