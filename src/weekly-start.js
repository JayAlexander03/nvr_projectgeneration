// The sync starts by itself: with the app, while the app stays open, and from Windows when the app is not open
// (npm run sync -- --due; see scripts/schedule-sync.ps1). Nothing else is needed for it.
'use strict';

const { explain } = require('./db');
const { schedule, isSyncLocked } = require('./health');
const { STEPS, isReady } = require('./sync/steps');
const { LOCK_KEY, PROCESS_KEY } = require('./sync/run');
const { tokenFileAt } = require('./bcentral');

const HOUR_MS = 60 * 60 * 1000;
// Sources last read on different days fall due on different days. What is due this soon is read along, so the week's work is done once.
const TOGETHER_HOURS = 48;
// A source just tried is left alone for some hours: it may be down. Less than a day, since Windows looks at the same hour each day. A run that was cut off, by the PC going off, is taken up sooner.
const AGAIN_HOURS = { often: 6, weekly: 20, cutOff: 1 };

// The names of the steps to run now, in run order; none when nothing is due. `asked`: the owner pressed the button, so
// what was just tried is tried again, and so is a source whose last attempt failed.
async function stepsDue(db, { now = new Date(), settingsAt = tokenFileAt(), asked = false } = {}) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (source_code) source_code, started_at AS at, status = 'running' OR coalesce(status = 'failed' AND message = 'interrupted', false) AS cut, status IN ('ok', 'warning') AS good
       FROM meta.sync_run ORDER BY source_code, id DESC`
  );
  const last = new Map(rows.map((r) => [r.source_code, r]));
  const isFree = ({ name, source, reloadedAt }) => {
    if (asked) return true;
    const run = last.get(source);
    if (!run || run.at < reloadedAt) return true; // never tried, or not since what it rests on was read again
    const often = Boolean(STEPS[name].days);
    if (often && run.at <= settingsAt) return true; // a token put right since is used at once
    return now - run.at > (run.cut ? AGAIN_HOURS.cutOff : often ? AGAIN_HOURS.often : AGAIN_HOURS.weekly) * HOUR_MS;
  };
  const dueAt = async (time) => (await schedule(db, time)).filter((s) => s.isDueItself && isFree(s)).map((s) => s.name);
  const chosen = new Set(await dueAt(now));
  for (const [name, step] of Object.entries(STEPS)) if (step.isWaiting && (last.get(step.source)?.good || isFree({ name, source: step.source, reloadedAt: null })) && (await step.isWaiting(db))) chosen.add(name);
  if (asked) for (const [name, step] of Object.entries(STEPS)) if (isReady(step) && last.get(step.source)?.good === false) chosen.add(name);
  // A source that is down is tried every day: that alone is no reason to read the others early.
  const isDown = (name) => { const run = last.get(STEPS[name].source); return Boolean(run && !run.good && !run.cut); };
  if ([...chosen].some((name) => !STEPS[name].days && !STEPS[name].isWaiting && !isDown(name))) {
    for (const name of await dueAt(new Date(now.getTime() + TOGETHER_HOURS * HOUR_MS))) if (!STEPS[name].days) chosen.add(name);
  }
  return withFollowers([...chosen]);
}

// The steps `names` and all that is worked out from them, however lately it ran. STEPS is in run order, so one pass finds them.
function withFollowers(names) {
  const chosen = new Set(names);
  return Object.keys(STEPS).filter((name) => {
    if (!chosen.has(name) && (STEPS[name].after ?? []).some((input) => chosen.has(input))) chosen.add(name);
    return chosen.has(name);
  });
}

// Whether step `name`, chosen because something it rests on was to be read, still has a reason to run when its turn comes:
// not when those reads failed. Ranked ground alone takes minutes, and would come out the same.
// A step whose own last run failed, or that falls due soon and was read along, runs in any case.
async function stillDue(db, name, now = new Date()) {
  const step = STEPS[name];
  if (!step.after) return true;
  const last = (await db.query('SELECT status FROM meta.sync_run WHERE source_code = $1 ORDER BY id DESC LIMIT 1', [step.source])).rows[0];
  if (!last || !['ok', 'warning'].includes(last.status)) return true;
  const soon = new Date(now.getTime() + TOGETHER_HOURS * HOUR_MS);
  return (await schedule(db, soon)).find((s) => s.name === name).isDueItself || Boolean(step.isWaiting && (await step.isWaiting(db)));
}

// The lock of a step is free for a moment between two steps; that of the whole process is not.
const isBusy = (db) => isSyncLocked(db, [LOCK_KEY, PROCESS_KEY]);

async function startDue({ db, sync, log = console.log, settingsAt }) {
  if (sync.running || (await isBusy(db))) return false;
  const steps = await stepsDue(db, { settingsAt });
  if (steps.length === 0) return false;
  log('sync is due (' + steps.join(', ') + '), starting it');
  return sync.start(steps, { byItself: true });
}

// After a PC restart the app can be up before the database, so the check is
// repeated until the database has answered once.
async function startWhenDue({ db, sync, log = console.log, retryMs = 15000, stopped = () => false }) {
  for (let told = false; !stopped(); ) {
    try {
      return await startDue({ db, sync, log });
    } catch (err) {
      if (!told) log(explain(err) || err.message);
      told = true;
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
  return false;
}

function keepDue({ db, sync, everyMs = HOUR_MS / 2 }) {
  const timer = setInterval(() => startDue({ db, sync }).catch(() => {}), everyMs); // the next round tries again
  timer.unref();
  return timer;
}

module.exports = { withFollowers, stepsDue, stillDue, isBusy, startDue, startWhenDue, keepDue };
