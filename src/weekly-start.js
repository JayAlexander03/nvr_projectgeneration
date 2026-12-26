// The weekly sync: it starts with the app when the last one is too old. Prices are read more often, also while the app stays open.
'use strict';

const { explain } = require('./db');
const { schedule, isSyncLocked } = require('./health');
const { STEPS } = require('./sync/steps');
const { tokenFileAt } = require('./bcentral');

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

// The steps read more often than weekly that are due now and were not just tried: a source that is down is left alone for some hours,
// but a token put right since is used at once.
const AGAIN_HOURS = 6;
async function startOften({ db, sync, settingsAt = tokenFileAt() }) {
  const due = (await schedule(db)).filter((s) => s.isDue && STEPS[s.name].days);
  if (due.length === 0 || sync.running || (await isSyncLocked(db))) return false;
  const tried = (await db.query("SELECT DISTINCT source_code FROM meta.sync_run WHERE started_at > now() - $1::int * interval '1 hour' AND started_at > $2", [AGAIN_HOURS, settingsAt])).rows.map((r) => r.source_code);
  const steps = due.filter((s) => !tried.includes(s.source)).map((s) => s.name);
  return steps.length > 0 && sync.start(steps);
}

function keepOften({ db, sync, everyMs = 30 * 60 * 1000 }) {
  const timer = setInterval(() => startOften({ db, sync }).catch(() => {}), everyMs); // the next round tries again
  timer.unref();
  return timer;
}

module.exports = { startWhenDue, startOften, keepOften };
