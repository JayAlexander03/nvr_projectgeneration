// Restores a backup into a new database; the one in use is never touched.
// Usage: npm run restore                      the latest backup, into nvr_restored
//        npm run restore -- <file> <database>
'use strict';

const { explain } = require('../src/db');
const { restore, listBackups, folder } = require('../src/backup');

(async () => {
  const [latest] = listBackups();
  const file = process.argv[2] || latest?.file;
  const database = process.argv[3] || 'nvr_restored';
  if (!file) throw new Error('there is no backup in ' + folder());
  console.log('restoring ' + file + ' into the new database ' + database + '. This takes a few minutes.');
  await restore(file, database);
  console.log('done. To use it, put the line PGDATABASE=' + database + ' in the file .env and start the app again.');
})().catch((err) => {
  console.error(explain(err) || err.message);
  process.exitCode = 1;
});
