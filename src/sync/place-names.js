// The official place names of the USGS (GNIS), for the search box. One zip per state, read once: names hardly change.
'use strict';

const { inTransaction } = require('../db');
const { createDownloader } = require('../download');
const { unzip } = require('../unzip');
const { recordSync } = require('./run');
const { coveredStates } = require('./stage');

const COLUMNS = ['feature_id', 'feature_name', 'feature_class', 'state_name', 'county_name', 'prim_lat_dec', 'prim_long_dec'];
const LEAST = 5000; // Nevada, the shortest, has over 13,000
// Counties and town limits are areas, and a canal or a levee is not looked for.
const LEFT_OUT = new Set(['Civil', 'Census', 'Canal', 'Levee']);

const say = (n) => Number(n).toLocaleString('en-US');
const broken = (state) => (why) => new Error('The place names of ' + state + ' could not be read (' + why + '), so nothing was changed.');

// `names`: of the states, { Nevada: 'NV' }. A feature on a border is in the files of both states, under the name of one.
function readNames(bytes, state, names) {
  const fail = broken(state);
  const [head, ...lines] = unzip(bytes, /DomesticNames_[A-Z]{2}\.txt$/, fail).toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const column = Object.fromEntries(head.split('|').map((name, i) => [name, i]));
  const lost = COLUMNS.filter((c) => !(c in column));
  if (lost.length > 0) throw fail('missing columns: ' + lost.join(', '));
  const places = [];
  for (const line of lines) {
    const cells = line.split('|');
    const [id, name, kind, stateName, county, lat, lon] = COLUMNS.map((c) => (cells[column[c]] ?? '').trim());
    const point = [Number(lon), Number(lat)];
    if (!/^\d+$/.test(id) || !name || LEFT_OUT.has(kind) || !names[stateName] || !(point[1] > 15 && point[0] < -60 && point[0] >= -180)) continue;
    places.push({ id: Number(id), name: name.replace(/ \(historical\)$/i, ''), class: kind, state: names[stateName], county: county || null, lon: point[0], lat: point[1] });
  }
  return places;
}

const syncPlaceNames = (client = createDownloader('USGS place names'), least = LEAST) => (db) => recordSync(db, 'usgs_names', async (source, runId, { finish }) => {
  const covered = await coveredStates(db);
  const names = Object.fromEntries((await db.query('SELECT name, code FROM land.state WHERE code = ANY ($1)', [covered])).rows.map((s) => [s.name, s.code]));
  if (Object.keys(names).length < covered.length) throw new Error('load the state boundaries first: npm run sync -- states');
  const places = new Map();
  for (const state of covered) {
    const found = readNames(await client.read(source.url + 'DomesticNames_' + state + '_Text.zip'), state, names);
    if (found.length < least) throw broken(state)('only ' + say(found.length) + ' names');
    for (const p of found) places.set(p.id, p);
  }
  return inTransaction(db, async () => {
    await db.query('DELETE FROM geo.place_name');
    const all = [...places.values()];
    for (let i = 0; i < all.length; i += 20000) {
      await db.query(
        `INSERT INTO geo.place_name (id, name, class, state, county, geom)
         SELECT id, name, class, state, county, ST_SetSRID(ST_MakePoint(lon, lat), 4326)
           FROM jsonb_to_recordset($1::jsonb) AS x (id int, name text, class text, state text, county text, lon float8, lat float8)`,
        [JSON.stringify(all.slice(i, i + 20000))]
      );
    }
    const result = { read: all.length, new: all.length, message: say(all.length) + ' names of places in ' + covered.length + ' states.' };
    await finish(result);
    return result;
  });
});

module.exports = { syncPlaceNames, readNames };
