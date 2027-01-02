// The county outlines of the Census Bureau, read once: they name the county in the files of a candidate.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { coveredStates } = require('./stage');

// The Census Bureau numbers the states.
const FIPS = { AZ: '04', CA: '06', CO: '08', ID: '16', MT: '30', NV: '32', NM: '35', OR: '41', UT: '49', WA: '53', WY: '56' };
const LEAST = 15; // Arizona, with the fewest

const syncCounties = (least = LEAST) => (db, arcgis) => recordSync(db, 'census_counties', async (source, runId, { finish }) => {
  const covered = await coveredStates(db);
  const unknown = covered.filter((state) => !FIPS[state]);
  if (unknown.length > 0) throw new Error('no Census number is known for ' + unknown.join(', ') + ': add it in src/sync/counties.js');
  const stateOf = Object.fromEntries(covered.map((state) => [FIPS[state], state]));
  const rows = [];
  const { expected, read } = await arcgis.readLayer(source.url, {
    where: 'STATE IN (' + Object.keys(stateOf).map((n) => "'" + n + "'").join(',') + ')',
    fields: ['GEOID', 'STATE', 'NAME'],
    geometryPrecision: 7,
    pageSize: 20, // detailed outlines
    onPage: async (features) => {
      for (const f of features) rows.push({ geoid: f.properties.GEOID, state: stateOf[f.properties.STATE], name: f.properties.NAME, geometry: f.geometry });
    },
  });
  const short = covered.filter((state) => rows.filter((r) => r.state === state).length < least);
  if (read !== expected || short.length > 0) {
    throw new Error('the counties are incomplete: read ' + read + ' of ' + expected + (short.length > 0 ? ', too few in ' + short.join(', ') : ''));
  }
  return inTransaction(db, async () => {
    await db.query('DELETE FROM land.county');
    await db.query(
      `INSERT INTO land.county (geoid, state, name, geom)
       SELECT geoid, state, name, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_GeomFromGeoJSON(geometry)), 3))
         FROM jsonb_to_recordset($1::jsonb) AS t (geoid text, state text, name text, geometry jsonb)`,
      [JSON.stringify(rows)]
    );
    const result = { read, new: read, message: read + ' counties in ' + covered.length + ' states.' };
    await finish(result);
    return result;
  });
});

module.exports = { syncCounties };
