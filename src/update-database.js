// An update of the app can need one of the database: applied by itself when the app starts and when Windows starts a sync.
'use strict';

const net = require('node:net');
const { migrate, waiting } = require('./migrations');
const { backUp } = require('./backup');

// Applies `ready`, after a copy of a database that holds something. The caller holds PROCESS_KEY, so that no sync is at work.
// `again`: gives them anew after the copy, which takes minutes, in which a file can have been opened again or the app started.
async function updateDatabase(db, { ready, again = async () => ready, say = () => {} }) {
  const filled = (await db.query("SELECT to_regclass('meta.sync_run') IS NOT NULL AS yes")).rows[0].yes && (await db.query('SELECT EXISTS (SELECT 1 FROM meta.sync_run) AS yes')).rows[0].yes;
  if (filled) {
    say('The app was updated, and the database has to follow. Making a backup first: a few minutes.');
    await backUp();
  }
  return migrate(db, { log: say, only: await again() });
}

// Whether the app has to wait: an update is missing, or the owner's settings are off the land while one is applied.
async function isBehind(db) {
  if ((await waiting(db)).ready.length > 0) return true;
  if (!(await db.query("SELECT to_regclass('app.land_rule_state') IS NOT NULL AS yes")).rows[0].yes) return false;
  return (await db.query('SELECT EXISTS (SELECT 1 FROM app.land_rule_state WHERE applied = -1) AS yes')).rows[0].yes;
}

// Whether something listens where the app does. Slow to answer counts too: only a refusal says that it is closed.
const isAppOpen = (port = Number(process.env.APP_PORT || 3210)) => new Promise((resolve) => {
  const socket = net.connect({ host: '127.0.0.1', port, timeout: 3000 });
  const end = (yes) => { socket.destroy(); resolve(yes); };
  socket.on('connect', () => end(true)).on('timeout', () => end(true)).on('error', (err) => end(err.code !== 'ECONNREFUSED'));
});

module.exports = { updateDatabase, isBehind, isAppOpen };
