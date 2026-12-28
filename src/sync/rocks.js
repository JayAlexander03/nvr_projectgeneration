// Rock units and faults of the national geologic map of the USGS, which in the West is made of the published map of each state,
// and the young faults of its other database. For the Geology view of the Explorer: looked at only, no ranking reads them.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { coveredStates, sqlList, stopIfShrunk } = require('./stage');
const { shapeFrom } = require('./shape');
const { unchanged } = require('./assays');

const RULES = 1; // raised when this file reads the same source otherwise
const YOUNG_RULES = 2;
const FOLD = /anticline|syncline|monocline|homocline/i; // the same database holds folds: no faults, so not kept
const PRECISION = 5; // decimals of a degree, about a metre: far finer than the maps
const FAR = [{ level: 6, tolerance: 0.008 }, { level: 8, tolerance: 0.002 }]; // simplified copies, each up to a zoom level
const THRUST = /thrust|reverse|detachment|low-angle/;

const say = (n) => Number(n).toLocaleString('en-US');
const text = (value) => (value === null || value === undefined ? '' : String(value)).replaceAll('\0', '').replace(/\s+/g, ' ').trim() || null;
const link = (value) => (/^https?:\/\/\S+$/.test(value ?? '') ? value : null);
const stopped = (why) => new Error('stopped: ' + why + '. Nothing was changed.');
const lineFrom = (json) => `ST_Multi(ST_CollectionExtract(ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON(NULLIF(${json}, 'null'::jsonb)), 4326)), 2))`;

// What the line style of the USGS says of where a fault runs. A concealed one lies under younger ground.
function traceOf({ concealed, notes }) {
  if (concealed === 'y' || /location concealed/.test(notes)) return 'concealed';
  return /location (approximate|inferred)/.test(notes) ? 'approximate' : 'seen';
}

async function boxOf(db, states) {
  const { rows } = await db.query('SELECT ST_XMin(e) AS west, ST_YMin(e) AS south, ST_XMax(e) AS east, ST_YMax(e) AS north, n FROM (SELECT ST_Extent(geom) AS e, count(*)::int AS n FROM land.state WHERE code = ANY ($1)) x', [states]);
  if (rows[0].n !== states.length) throw stopped('the states are not loaded yet');
  return [rows[0].west - 0.05, rows[0].south - 0.05, rows[0].east + 0.05, rows[0].north + 0.05];
}

// The covered states in small pieces with an index: a hundred thousand shapes are looked up in them.
async function cutStates(db, states) {
  await db.query('DROP TABLE IF EXISTS pg_temp.covered');
  await db.query(`CREATE TEMP TABLE covered AS SELECT ST_Subdivide(geom, 64) AS geom FROM land.state WHERE code IN ${sqlList(states)}`);
  await db.query('CREATE INDEX ON pg_temp.covered USING gist (geom)');
  await db.query('ANALYZE pg_temp.covered');
}

// Reads a layer inside the box, page by page, into a temporary table of `columns`. `row` turns properties into these.
async function stage(db, arcgis, { url, box, fields, table, columns, shape, row, onRead }) {
  await db.query(`DROP TABLE IF EXISTS pg_temp.${table}`);
  await db.query(`CREATE TEMP TABLE ${table} (${columns}, geom geometry)`);
  const { expected, read, vanished } = await arcgis.readLayer(url, {
    within: box, fields, pageSize: 1000, geometryPrecision: PRECISION,
    onPage: async (page) => {
      await db.query(`INSERT INTO ${table} SELECT ${columns.split(', ').map((c) => c.split(' ')[0]).join(', ')}, ${shape('geometry')} FROM jsonb_to_recordset($1::jsonb) AS t (${columns}, geometry jsonb)`,
        [JSON.stringify(page.map((f) => ({ ...row(f.properties), geometry: f.geometry })))]);
      await onRead(page.length);
    },
  });
  if (vanished.length > 0 || read !== expected) throw stopped(say(expected - read) + ' of ' + say(expected) + ' records could not be read');
  return read;
}

async function readTable(arcgis, url, fields) {
  const rows = [];
  await arcgis.readLayer(url, { fields, returnGeometry: false, plainTable: true, onPage: async (page) => { rows.push(...page.map((f) => f.properties)); } });
  if (rows.length === 0) throw stopped('a table of the map is empty: ' + url);
  return rows;
}

const insert = (db, table, columns, rows) => db.query(`INSERT INTO ${table} (${columns.map((c) => c.split(' ')[0]).join(', ')}) SELECT * FROM jsonb_to_recordset($1::jsonb) AS t (${columns.join(', ')})`, [JSON.stringify(rows)]);
const keepMark = (db, code, mark) => (mark ? db.query('INSERT INTO meta.release (source_code, mark) VALUES ($1, $2) ON CONFLICT (source_code) DO UPDATE SET mark = EXCLUDED.mark, loaded_at = now()', [code, mark]) : null);
const hex = (rgb) => '#' + rgb.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('');

const syncRocks = (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, 'usgs_rocks', async (source, runId, { finish, progress }) => {
  const states = [...await coveredStates(db)].sort();
  const layer = {};
  for (const [name, pattern] of Object.entries({ units: /^Map Units$/, faults: /^Faults only$/, described: /^DescriptionOfMapUnits$/, stateUnits: /^Source_DescriptionOfMapUnits$/, maps: /^DataSources$/, lines: /^Symbol_Lookup$/ })) layer[name] = await arcgis.findLayer(source.url, pattern);
  const about = [await arcgis.describe(layer.units), await arcgis.describe(layer.faults)];
  const edited = about.map((l) => l.editingInfo?.lastEditDate);
  const mark = edited.every(Boolean) ? [RULES, ...edited, states.join(',')].join(' ') : null;
  const same = mark && await unchanged(db, 'usgs_rocks', mark);
  if (same) return same;

  const colours = new Map((about[0].drawingInfo?.renderer?.uniqueValueInfos ?? []).filter((v) => Array.isArray(v.symbol?.color)).map((v) => [v.value, hex(v.symbol.color)]));
  const units = (await readTable(arcgis, layer.described, ['MapUnit', 'Name', 'Age', 'Description', 'HierarchyKey'])).filter((u) => u.MapUnit);
  const without = units.filter((u) => !colours.has(u.MapUnit) || !text(u.Name)).map((u) => u.MapUnit);
  if (without.length > 0) throw stopped('units without a name or a colour: ' + without.join(', '));
  const stateUnits = (await readTable(arcgis, layer.stateUnits, ['Source_MapUnit', 'Name', 'Age', 'Description', 'Label', 'GeoMaterial'])).filter((u) => u.Source_MapUnit && text(u.Name));
  const maps = (await readTable(arcgis, layer.maps, ['DataSources_ID', 'Source', 'URL'])).filter((m) => m.DataSources_ID && text(m.Source));
  const notes = new Map((await readTable(arcgis, layer.lines, ['Symbol', 'Notes'])).map((s) => [s.Symbol, s.Notes ?? '']));

  const box = await boxOf(db, states);
  const expected = await arcgis.count(layer.units, '1=1', box) + await arcgis.count(layer.faults, '1=1', box);
  await stopIfShrunk(db, 'usgs_rocks', expected);
  let done = 0;
  const onRead = async (n) => { done += n; await progress(done, expected); onProgress(done, expected); };
  await stage(db, arcgis, {
    url: layer.units, box, fields: ['MapUnit', 'Source_MapUnit', 'MapSourceID', 'IdentityConfidence'], table: 'stage_rock', columns: 'unit text, source_unit text, map_id text, is_doubtful boolean', shape: shapeFrom, onRead,
    row: (p) => ({ unit: p.MapUnit, source_unit: p.Source_MapUnit, map_id: p.MapSourceID, is_doubtful: p.IdentityConfidence === 'questionable' }),
  });
  await stage(db, arcgis, {
    url: layer.faults, box, fields: ['Type', 'IsConcealed', 'Symbol', 'MapSourceID', 'ExistenceConfidence', 'IdentityConfidence'], table: 'stage_fault', columns: 'kind text, is_thrust boolean, trace text, is_doubtful boolean, map_id text', shape: lineFrom, onRead,
    row: (p) => ({ kind: text(p.Type) ?? 'fault', is_thrust: THRUST.test(p.Type ?? ''), trace: traceOf({ concealed: p.IsConcealed, notes: notes.get(p.Symbol) ?? '' }), is_doubtful: [p.ExistenceConfidence, p.IdentityConfidence].includes('questionable'), map_id: p.MapSourceID }),
  });
  if (done < expected) throw stopped('the source listed only ' + say(done) + ' of its ' + say(expected) + ' records');

  // The box holds pieces of the maps next door. A map belongs to a covered state when most of its areas lie in one.
  await cutStates(db, states);
  const kept = (await db.query(
    `SELECT map_id FROM (SELECT map_id, ST_PointOnSurface(geom) AS spot FROM stage_rock WHERE geom IS NOT NULL OFFSET 0) r
      GROUP BY map_id HAVING avg(EXISTS (SELECT 1 FROM covered c WHERE ST_Intersects(c.geom, spot))::int) > 0.5`)).rows.map((r) => r.map_id);
  if (kept.length === 0) throw stopped('no map of a covered state was found');
  const missing = (await db.query('SELECT DISTINCT unit FROM stage_rock WHERE map_id = ANY ($1) AND NOT unit = ANY ($2)', [kept, units.map((u) => u.MapUnit)])).rows.map((r) => r.unit);
  if (missing.length > 0) throw stopped('units that the map does not describe: ' + missing.join(', '));
  const named = new Set(maps.map((m) => m.DataSources_ID));
  if (kept.some((id) => !named.has(id))) throw stopped('a map without a citation');
  const bare = (await db.query(
    `SELECT s.code FROM (SELECT code, ST_PointOnSurface(geom) AS spot FROM land.state WHERE code = ANY ($1) OFFSET 0) s
      WHERE NOT EXISTS (SELECT 1 FROM stage_rock r WHERE r.map_id = ANY ($2) AND ST_Intersects(r.geom, s.spot))`, [states, kept])).rows.map((r) => r.code);
  if (bare.length > 0) throw stopped('the map has nothing for ' + bare.join(', '));

  const result = await inTransaction(db, async () => {
    // Deleted, not truncated: the map goes on reading the old rows until the new ones are saved.
    for (const table of ['rock', 'rock_far', 'fault', 'fault_far', 'rock_source_unit', 'rock_unit', 'rock_map']) await db.query('DELETE FROM geo.' + table);
    await insert(db, 'geo.rock_unit', ['code text', 'name text', 'age text', 'about text', 'position text', 'colour text'],
      units.map((u) => ({ code: u.MapUnit, name: text(u.Name), age: text(u.Age), about: text(u.Description), position: u.HierarchyKey ?? '99', colour: colours.get(u.MapUnit) })));
    await insert(db, 'geo.rock_map', ['id text', 'citation text', 'url text'], maps.filter((m) => kept.includes(m.DataSources_ID)).map((m) => ({ id: m.DataSources_ID, citation: text(m.Source), url: link(text(m.URL)) })));
    const used = new Set((await db.query('SELECT DISTINCT source_unit FROM stage_rock WHERE map_id = ANY ($1)', [kept])).rows.map((r) => r.source_unit));
    await insert(db, 'geo.rock_source_unit', ['code text', 'label text', 'name text', 'age text', 'about text', 'material text'],
      stateUnits.filter((u) => used.has(u.Source_MapUnit)).map((u) => ({ code: u.Source_MapUnit, label: text(u.Label), name: text(u.Name), age: text(u.Age), about: text(u.Description), material: text(u.GeoMaterial) })));
    // 'unmapped' is the map's word for no geology.
    const rocks = (await db.query("INSERT INTO geo.rock (unit, source_unit, map_id, is_doubtful, geom) SELECT unit, source_unit, map_id, is_doubtful, geom FROM stage_rock WHERE map_id = ANY ($1) AND unit <> 'unmapped' AND geom IS NOT NULL", [kept])).rowCount;
    const noShape = (await db.query("SELECT count(*)::int AS n FROM stage_rock WHERE geom IS NULL AND map_id = ANY ($1)", [kept])).rows[0].n;
    for (const { level, tolerance } of FAR) await db.query(
      `INSERT INTO geo.rock_far (level, unit, size, geom) SELECT $1, unit, size, ST_Multi(geom) FROM (
         SELECT unit, ST_Area(geom) AS size, ST_CollectionExtract(ST_Simplify(geom, $2, true), 3) AS geom FROM geo.rock WHERE ST_Area(geom) > $2::float8 ^ 2) x WHERE NOT ST_IsEmpty(geom)`, [level, tolerance]);
    const faults = (await db.query('INSERT INTO geo.fault (kind, is_thrust, trace, is_doubtful, map_id, geom) SELECT kind, is_thrust, trace, is_doubtful, map_id, geom FROM stage_fault WHERE map_id = ANY ($1) AND NOT ST_IsEmpty(geom)', [kept])).rowCount;
    if (faults === 0) throw stopped('the map has no faults');
    await db.query(
      `INSERT INTO geo.fault_far (is_thrust, trace, km, geom) SELECT is_thrust, trace, ST_Length(geom::geography) / 1000, ST_Simplify(geom, 0.002, true) FROM (
         SELECT is_thrust, trace, (ST_Dump(ST_LineMerge(ST_Collect(part)))).geom AS geom FROM (SELECT is_thrust, trace, map_id, (ST_Dump(geom)).geom AS part FROM geo.fault) p GROUP BY is_thrust, trace, map_id) x`);
    await keepMark(db, 'usgs_rocks', mark);
    const merged = { read: done, noShape, message: say(rocks) + ' areas of rock and ' + say(faults) + ' pieces of faults, from ' + kept.length + ' maps. Shown only: no ranking reads them.' };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_rock, pg_temp.stage_fault, pg_temp.covered').catch(() => {});
  for (const table of ['rock', 'rock_far', 'fault', 'fault_far']) await db.query('VACUUM (ANALYZE) geo.' + table).catch(() => {}); // frees the rows just replaced
  return result;
});

const TRACES = { 'Well Constrained': 'seen', 'Moderately Constrained': 'approximate', Inferred: 'approximate' };

const syncYoungFaults = (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, 'usgs_young_faults', async (source, runId, { finish, progress }) => {
  const states = [...await coveredStates(db)].sort();
  const url = await arcgis.findLayer(source.url, /^Quaternary Fault and Fold Database$/);
  const edited = (await arcgis.describe(url)).editingInfo?.lastEditDate;
  const mark = edited ? [YOUNG_RULES, edited, states.join(',')].join(' ') : null;
  const same = mark && await unchanged(db, 'usgs_young_faults', mark);
  if (same) return same;
  const box = await boxOf(db, states);
  const expected = await arcgis.count(url, '1=1', box);
  await stopIfShrunk(db, 'usgs_young_faults', expected);
  let done = 0;
  const known = (value) => (/^(unspecified|no data|insufficient data|unknown)$/i.test(text(value) ?? '') ? null : text(value));
  const read = await stage(db, arcgis, {
    url, box, fields: ['fault_name', 'section_name', 'age', 'slip_sense', 'slip_rate', 'dip_direction', 'linetype', 'class', 'fault_url', 'archive_pdf'], table: 'stage_young',
    columns: 'name text, section text, age text, slip text, slip_rate text, dip text, trace text, is_doubtful boolean, url text, is_fold boolean', shape: lineFrom,
    onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    row: (p) => ({ name: known(p.fault_name), section: known(p.section_name), age: known(p.age === 'class B' ? null : p.age), slip: known(p.slip_sense), slip_rate: known(p.slip_rate), dip: known(p.dip_direction),
      trace: TRACES[text(p.linetype)] ?? 'approximate', is_doubtful: ['B', 'C'].includes(text(p.class)) || p.age === 'class B', url: link(text(p.archive_pdf)) ?? link(text(p.fault_url)), is_fold: FOLD.test(p.slip_sense ?? '') }),
  });
  if (read < expected) throw stopped('the source listed only ' + say(read) + ' of its ' + say(expected) + ' records');
  await cutStates(db, states);
  const result = await inTransaction(db, async () => {
    await db.query('DELETE FROM geo.young_fault');
    const kept = (await db.query(
      `INSERT INTO geo.young_fault (name, section, age, slip, slip_rate, dip, trace, is_doubtful, url, geom)
       SELECT name, section, age, slip, slip_rate, dip, trace, is_doubtful, url, geom FROM stage_young y WHERE NOT ST_IsEmpty(geom) AND NOT is_fold AND EXISTS (SELECT 1 FROM covered c WHERE ST_Intersects(c.geom, y.geom))`)).rowCount;
    if (kept === 0) throw stopped('no young fault lies in the covered states');
    await keepMark(db, 'usgs_young_faults', mark);
    const merged = { read, message: say(kept) + ' pieces of young faults in the covered states. Shown only: no ranking reads them.' };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_young, pg_temp.covered').catch(() => {});
  await db.query('VACUUM (ANALYZE) geo.young_fault').catch(() => {});
  return result;
});

module.exports = { syncRocks, syncYoungFaults, traceOf };
