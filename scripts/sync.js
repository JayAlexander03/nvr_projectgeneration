// Copies remote sources into the local database.
// Usage: npm run sync              everything that is built so far
//        npm run sync -- claims    one step (states, claims)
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
    for (const name of steps) {
      console.log('sync ' + name);
      const started = Date.now();
      const r = await STEPS[name].run(db, arcgis, { onProgress: progress() });
      const seconds = Math.round((Date.now() - started) / 1000);
      const parts = [['read', r.read], ['new', r.new], ['changed', r.changed], ['closed', r.closed],
        ['without a shape', r.noShape]].filter(([, n]) => n !== undefined);
      console.log('  ' + r.status + ' in ' + seconds + ' s: ' + parts.map(([l, n]) => n + ' ' + l).join(', '));
      if (r.message) console.log('  ' + r.message);
    }
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(explain(err) || err.message || err.code);
  process.exit(1);
});
