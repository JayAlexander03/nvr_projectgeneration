// Copies remote sources into the local database.
// Usage: npm run sync              everything that is built so far
//        npm run sync -- claims    one step; the steps are listed in src/sync/steps.js
'use strict';

const { connect, explain } = require('../src/db');
const { createArcgisClient } = require('../src/arcgis');
const { STEPS, stepsToRun } = require('../src/sync/steps');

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

async function main() {
  const asked = process.argv.slice(2);
  const unknown = asked.filter((name) => !Object.hasOwn(STEPS, name));
  if (unknown.length > 0) {
    throw new Error('unknown step ' + unknown.join(', ') + '. Steps: ' + Object.keys(STEPS).join(', '));
  }
  const db = await connect();
  try {
    const steps = asked.length > 0 ? asked : await stepsToRun(db);
    const arcgis = createArcgisClient();
    // One source failing does not stop the others.
    const failures = [];
    let failed = false;
    for (const name of steps) {
      console.log('sync ' + name);
      const started = Date.now();
      try {
        const r = await whenFree(() => STEPS[name].run(db, arcgis, { onProgress: progress() }));
        const seconds = Math.round((Date.now() - started) / 1000);
        const parts = [['read', r.read], ['new', r.new], ['changed', r.changed], ['closed', r.closed],
          ['without a shape', r.noShape]].filter(([, n]) => n != null);
        console.log('  ' + r.status + ' in ' + seconds + ' s: ' + parts.map(([l, n]) => n + ' ' + l).join(', '));
        if (r.message) console.log('  ' + r.message);
      } catch (err) {
        if (explain(err)) throw err; // the database itself: nothing further can work
        console.log('  failed: ' + err.message);
        failed = true;
        if (!err.recorded) failures.push(name + ': ' + err.message);
      }
    }
    // Exit code 2 says every failure is in its source's own record.
    if (failures.length > 0) throw new Error(failures.join('\n'));
    if (failed) process.exitCode = 2;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(explain(err) || err.message || err.code);
  process.exit(1);
});
