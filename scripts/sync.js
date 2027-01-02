// Copies remote sources into the local database.
// Usage: npm run sync              everything that is built so far
//        npm run sync -- claims    one step; the steps are listed in src/sync/steps.js
//        npm run sync -- acec --accept=blm_acec:960    takes a source over that has far fewer records than before, but not under 960
//        npm run sync -- --due     only what is due, if anything; Windows runs this daily (scripts/schedule-sync.ps1). It applies a
//                                  finished update of the database first, unless the app is open
'use strict';

const { connect, explain, MISSING_UPDATE } = require('../src/db');
const { createArcgisClient } = require('../src/arcgis');
const { STEPS, stepsToRun } = require('../src/sync/steps');
const { stepsDue, stillDue } = require('../src/weekly-start');
const { waiting, draftText, unfinishedForSure } = require('../src/migrations');
const { updateDatabase, isAppOpen } = require('../src/update-database');
const { PROCESS_KEY } = require('../src/sync/run');
const { note } = require('../src/due-log');
const { acceptFewer, takenOverNote } = require('../src/sync/stage');

function progress() {
  let shown = -1;
  return (done, total) => {
    const percent = Math.floor((done / total) * 10) * 10;
    if (percent > shown) {
      shown = percent;
      console.log('  ' + done + ' of ' + total + ' read');
    }
  };
}

// The app can be reading the daily prices at that moment, which takes seconds: wait for it instead of leaving a step out.
async function whenFree(run, tries = 24) {
  for (;;) {
    try {
      return await run();
    } catch (err) {
      tries -= 1;
      if (err.message !== 'another sync is already running' || tries <= 0) throw err;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

// When Windows starts it, Docker may still be starting too.
async function connectWithin(patienceMs) {
  const until = Date.now() + patienceMs;
  for (;;) {
    try {
      return await connect();
    } catch (err) {
      if (Date.now() >= until) throw err;
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
  }
}

const onlyDue = process.argv.includes('--due');
// Nobody is watching: when another sync is at work, that is no error.
const byItself = onlyDue || process.argv.includes('--if-free');

// One sync process at a time, for all its steps. The connection holds the lock and gives it back at its end.
async function takeTurn(db, tries) {
  for (;;) {
    if ((await db.query('SELECT pg_try_advisory_lock($1) AS ok', [PROCESS_KEY])).rows[0].ok) return true;
    tries -= 1;
    if (tries <= 0) return false;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

async function main() {
  if (onlyDue && process.env.NVR_AUTO_SYNC === 'off') return console.log('NVR_AUTO_SYNC is off: no sync starts by itself.');
  const asked = process.argv.slice(2).filter((name) => !['--due', '--if-free'].includes(name) && !name.startsWith('--accept='));
  for (const arg of process.argv.slice(2).filter((name) => name.startsWith('--accept='))) {
    const m = /^--accept=([a-z_]+):(\d+)$/.exec(arg);
    if (!m) throw new Error('--accept needs a source and a number of records: --accept=blm_acec:960');
    acceptFewer(m[1], Number(m[2]));
  }
  const unknown = asked.filter((name) => !Object.hasOwn(STEPS, name));
  if (unknown.length > 0) {
    throw new Error('unknown step ' + unknown.join(', ') + '. Steps: ' + Object.keys(STEPS).join(', '));
  }
  if (onlyDue && asked.length > 0) throw new Error('--due picks the steps itself: name none.');
  const db = await connectWithin(onlyDue ? 15 * 60 * 1000 : 0);
  try {
    // Before anything is read: a step would stop halfway, and leave those after it undone.
    const check = async () => {
      const { ready, drafts } = await waiting(db, onlyDue ? { isDraft: unfinishedForSure } : {});
      if (drafts.length > 0) throw new Error(draftText(drafts));
      // An open app still runs the code of before the update: its owner closes it and starts it again.
      if (ready.length > 0 && (!onlyDue || await isAppOpen())) throw new Error(MISSING_UPDATE);
      return ready;
    };
    if (!onlyDue) await check();
    if (!(await takeTurn(db, byItself ? 1 : 24))) {
      if (byItself) return console.log('Another sync is running.');
      throw new Error('another sync is already running');
    }
    if (onlyDue) {
      const ready = await check(); // with the turn taken: the app may just have applied them
      if (ready.length > 0) {
        note('updating the database: ' + ready.join(', '));
        await updateDatabase(db, { ready, again: check, say: console.log });
        note('updated the database');
      }
    }
    const steps = asked.length > 0 ? asked : await (onlyDue ? stepsDue(db) : stepsToRun(db));
    if (steps.length === 0) console.log('Nothing is due.');
    if (onlyDue) note(steps.length === 0 ? 'nothing is due' : 'started: ' + steps.join(', '));
    const arcgis = createArcgisClient();
    // One source failing does not stop the others.
    const failures = [];
    let failed = false;
    const failedSteps = [];
    for (const [i, name] of steps.entries()) {
      console.log('sync ' + name + ' (' + (i + 1) + ' of ' + steps.length + ')');
      if (byItself && !(await stillDue(db, name))) {
        console.log('  left out: nothing it rests on was read again');
        continue;
      }
      const started = Date.now();
      try {
        const r = await whenFree(() => STEPS[name].run(db, arcgis, { onProgress: progress() }));
        const taken = takenOverNote(STEPS[name].source);
        if (taken) await db.query("UPDATE meta.sync_run SET message = concat_ws(' ', message, $2::text) WHERE id = $1", [r.runId, taken]);
        const seconds = Math.round((Date.now() - started) / 1000);
        const parts = [['read', r.read], ['new', r.new], ['changed', r.changed], ['closed', r.closed],
          ['without a shape', r.noShape]].filter(([, n]) => n != null);
        console.log('  ' + r.status + ' in ' + seconds + ' s: ' + parts.map(([l, n]) => n + ' ' + l).join(', '));
        if (r.message) console.log('  ' + r.message);
      } catch (err) {
        if (explain(err) && err.code !== '57014') throw err; // the database itself: nothing further can work
        console.log('  failed: ' + err.message);
        failed = true;
        failedSteps.push(name);
        if (!err.recorded) failures.push(name + ': ' + err.message);
      }
    }
    // Exit code 2 says every failure is in its source's own record.
    if (failures.length > 0) throw new Error(failures.join('\n'));
    if (failed) process.exitCode = 2;
    if (onlyDue && steps.length > 0) note('finished' + (failed ? '; Data health tells why these failed: ' + failedSteps.join(', ') : ''));
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  const message = explain(err) || err.message || err.code;
  if (onlyDue) note('FAILED: ' + message);
  console.error(message);
  process.exit(1);
});
