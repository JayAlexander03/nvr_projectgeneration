// Copies remote sources into the local database.
// Usage: npm run sync              everything that is built so far
//        npm run sync -- claims    one step (states, claims)
'use strict';

const { connect } = require('../src/db');
const { createArcgisClient } = require('../src/arcgis');
const { syncStates } = require('../src/sync/states');
const { syncOpenClaims } = require('../src/sync/open-claims');

function progress() {
  let total = 0;
  let shown = -1;
  return (done, ofTotal) => {
    if (ofTotal) total = ofTotal;
    const percent = Math.floor((done / total) * 10) * 10;
    if (percent > shown) {
      shown = percent;
      console.log('  ' + done + ' of ' + total + ' claims read');
    }
  };
}

const STEPS = {
  states: (db, arcgis) => syncStates(db, arcgis),
  claims: (db, arcgis) => syncOpenClaims(db, arcgis, { onProgress: progress() }),
};

async function main() {
  const asked = process.argv.slice(2);
  const unknown = asked.filter((name) => !Object.hasOwn(STEPS, name));
  if (unknown.length > 0) {
    throw new Error('unknown step ' + unknown.join(', ') + '. Steps: ' + Object.keys(STEPS).join(', '));
  }
  const db = await connect();
  try {
    let steps = asked;
    if (steps.length === 0) {
      // Boundaries do not change from week to week; load them once.
      const loaded = (await db.query('SELECT EXISTS (SELECT 1 FROM land.state) AS yes')).rows[0].yes;
      steps = loaded ? ['claims'] : ['states', 'claims'];
    }
    const arcgis = createArcgisClient();
    for (const name of steps) {
      console.log('sync ' + name);
      const started = Date.now();
      const r = await STEPS[name](db, arcgis);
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
  console.error(err.message);
  process.exit(1);
});
