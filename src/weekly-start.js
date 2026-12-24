// The weekly sync: it starts with the app when the last one is too old.
'use strict';

const { explain } = require('./db');
const { schedule, isSyncLocked } = require('./health');

// After a PC restart the app can be up before the database, so the check is
// repeated until the database has answered once.
async function startWhenDue({ db, sync, log = console.log, retryMs = 15000, stopped = () => false }) {
  for (let told = false; !stopped(); ) {
    try {
      const due = (await schedule(db)).filter((step) => step.isDue).map((step) => step.name);
      if (due.length === 0 || (await isSyncLocked(db))) return false;
      log('sync is due (' + due.join(', ') + '), starting it');
      return sync.start(due);
    } catch (err) {
      if (!told) log(explain(err) || err.message);
      told = true;
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
  return false;
}

module.exports = { startWhenDue };
