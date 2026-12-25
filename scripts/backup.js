// Backs up the database. Usage: npm run backup
// Windows runs it every day; see scripts/schedule-backup.ps1.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { connect, explain } = require('../src/db');
const { backUp, folder } = require('../src/backup');

// Docker may still be starting when the PC was just switched on.
const PATIENCE = process.argv.includes('--wait') ? 15 * 60 * 1000 : 0;

async function databaseReady() {
  const until = Date.now() + PATIENCE;
  for (;;) {
    try {
      await (await connect()).end();
      return;
    } catch (err) {
      if (Date.now() >= until) throw new Error(explain(err) || err.message);
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
  }
}

function log(text) {
  console.log(text);
  try {
    fs.appendFileSync(path.join(folder(), 'backup.log'), new Date().toLocaleString('sv-SE') + '  ' + text + '\n');
  } catch { /* the folder is what failed */ }
}

(async () => {
  const start = Date.now();
  await databaseReady();
  const done = await backUp();
  log('saved and read back ' + done.file + ' (' + Math.round(done.bytes / 1e6) + ' MB, ' + Math.round((Date.now() - start) / 1000) + ' s)' +
    (done.removed.length > 0 ? '; removed ' + done.removed.join(', ') : '') + (done.stuck.length > 0 ? '; could not remove ' + done.stuck.join(', ') : ''));
})().catch((err) => {
  log('FAILED: ' + err.message);
  process.exitCode = 1;
});
