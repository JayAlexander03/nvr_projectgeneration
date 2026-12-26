// What the Arizona survey publishes as files: mines at work, drill cores and mineral districts.
// Shown beside the scores, never in them. The mines repeat records the app has; a hole shows that someone looked; and the app
// is to find ground without knowing the districts. Each file is one dated edition, so it is read once.
'use strict';

const { inTransaction } = require('../db');
const { createDownloader } = require('../download');
const { parseCsv } = require('../companies/review-file');
const { readSheet } = require('../xlsx');
const { unzip } = require('../unzip');
const { recordSync } = require('./run');

// Arizona with a margin: a place outside it is a slip of the pen.
const BOX = { west: -115, east: -108.9, south: 31.2, north: 37.1 };
const SHEET = '2024 Final Table';

const say = (n) => Number(n).toLocaleString('en-US');
const text = (value) => (value === null || value === undefined ? '' : String(value)).replaceAll('\0', '').replace(/\s+/g, ' ').trim() || null;
const inBox = (x, y) => x > BOX.west && x < BOX.east && y > BOX.south && y < BOX.north;
const number = (value) => (/^-?\d+(\.\d+)?$/.test(value ?? '') ? Number(value) : NaN);
const broken = (why) => new Error('stopped: ' + why + '. Nothing was changed.');

// 'Gold Road Mining Corp. aka Aura Minerals fka ...' -> 'Gold Road Mining Corp.'
const nowCalled = (company) => text(company?.replace(/[\s/,(]+(fka|aka|dba|formerly)\b.*$/i, ''));

function readMines(bytes) {
  const [head, ...body] = readSheet(bytes, SHEET, (why) => broken('of the table of mines, ' + why));
  const column = Object.fromEntries([...(head ?? [])].map(([letter, name]) => [name, letter]));
  for (const name of ['Company', 'Latitude', 'Longitude', 'Mine/Plant Name', 'Type', 'Product', 'Commodity Type', 'Commodity Family']) if (!column[name]) throw broken('the table of mines has no column ' + name);
  const rows = body.map((r) => (name) => text(r.get(column[name]))).filter((r) => r('Mine/Plant Name'));
  const wanted = rows.filter((r) => !/^no activity$/i.test(r('Type'))).filter((r) => /^(metals|uranium|gypsum|other industrial minerals)$/i.test(r('Commodity Family')) || (r('Commodity Family') === 'Smelter' && r('Commodity Type') !== 'Smelter'));
  return { read: rows.length, places: wanted.map((r) => ({
    name: r('Mine/Plant Name'), company: nowCalled(r('Company')), about: [r('Product'), r('Type')?.replace(/\b(?!SX|EW)[A-Z]/g, (c) => c.toLowerCase())].filter(Boolean).join(', '), x: number(r('Longitude')), y: number(r('Latitude')),
  })) };
}

function readCores(bytes) {
  const rows = parseCsv(bytes.toString('utf8').replace(/^\uFEFF/, '')).filter((r) => r.BoreholeID);
  for (const name of ['Project', 'Company', 'Total Depth (feet)', 'Latitude', 'Longitude', 'Assays']) if (!(name in (rows[0] ?? {}))) throw broken('the table of cores has no column ' + name);
  return { read: rows.length, places: rows.map((r) => {
    const written = r['Total Depth (feet)'].replaceAll(',', '').trim();
    const depth = number(written.replace(/\s*\?$/, ''));
    return { name: text(r.Project) ?? 'Unnamed project', company: /^unknown$/i.test(r.Company) ? null : text(r.Company), about: text(r.BoreholeID), depth: depth > 0 ? depth : null, unsure: depth > 0 && written.endsWith('?'), assays: text(r.Assays) !== null, x: number(r.Longitude), y: number(r.Latitude) };
  }) };
}

function readTable(bytes) {
  const [count, start, width] = [bytes.readUInt32LE(4), bytes.readUInt16LE(8), bytes.readUInt16LE(10)];
  const fields = [];
  let offset = 1;
  for (let at = 32; at < start - 1 && bytes[at] !== 13; at += 32) {
    fields.push({ name: bytes.toString('latin1', at, at + 11).replace(/\0.*$/s, ''), offset, length: bytes[at + 16] });
    offset += bytes[at + 16];
  }
  if (start + count * width > bytes.length) throw broken('the table of districts is cut short');
  return Array.from({ length: count }, (_, i) => Object.fromEntries(fields.map((f) => [f.name, text(bytes.toString('utf8', start + i * width + f.offset, start + i * width + f.offset + f.length))])));
}

// The rings of each polygon of a shapefile, in the order of its table.
function readRings(bytes) {
  if (bytes.length < 100 || bytes.readInt32BE(0) !== 9994 || bytes.readInt32LE(32) !== 5) throw broken('the districts are not a shapefile of areas');
  const shapes = [];
  for (let at = 100; at + 8 <= bytes.length;) {
    const start = at + 8;
    const end = start + bytes.readInt32BE(at + 4) * 2;
    if (end <= start || end > bytes.length) throw broken('the shapefile of districts is damaged');
    if (bytes.readInt32LE(start) === 0) shapes.push([]);
    else {
      const [parts, points] = [bytes.readInt32LE(start + 36), bytes.readInt32LE(start + 40)];
      const first = start + 44 + parts * 4;
      if (first + points * 16 > end) throw broken('the shapefile of districts is damaged');
      const starts = [...Array.from({ length: parts }, (_, i) => bytes.readInt32LE(start + 44 + i * 4)), points];
      shapes.push(starts.slice(0, -1).map((from, i) => Array.from({ length: starts[i + 1] - from }, (_, j) => [bytes.readDoubleLE(first + (from + j) * 16), bytes.readDoubleLE(first + (from + j) * 16 + 8)])));
    }
    at = end;
  }
  return shapes;
}

function readDistricts(bytes) {
  const part = (end) => unzip(bytes, new RegExp('\\.' + end + '$', 'i'), (why) => broken('of the districts, ' + why));
  if (!/GCS_WGS_1984/.test(part('prj').toString('latin1'))) throw broken('the districts are not in plain degrees any more');
  const [table, shapes] = [readTable(part('dbf')), readRings(part('shp'))];
  if (table.length !== shapes.length) throw broken('the districts have ' + shapes.length + ' outlines and ' + table.length + ' lines of text');
  if (!table[0] || !['NAME', 'DESCRIPTIO', 'CCONF', 'Dep. Model'].every((name) => name in table[0])) throw broken('the table of districts has other columns');
  return table.map((t, i) => ({
    name: /^no name$/i.test(t.NAME) ? null : t.NAME, geology: t.DESCRIPTIO, model: /^not enough data$/i.test(t['Dep. Model']) ? null : t['Dep. Model'], low: /^low$/i.test(t.CCONF), rings: shapes[i],
  }));
}

const download = createDownloader('Arizona Geological Survey');

const syncPlaces = (sourceCode, kind, readFile, said) => ({ read = download.read } = {}) => (db) => recordSync(db, sourceCode, async (source, runId, { finish }) => {
  const found = readFile(await read(source.url));
  const placed = found.places.filter((p) => inBox(p.x, p.y));
  if (placed.length === 0 || placed.length < found.places.length * 0.9) throw broken('only ' + say(placed.length) + ' of ' + say(found.places.length) + ' places have a usable position');
  return inTransaction(db, async () => {
    await db.query('DELETE FROM geo.survey_place WHERE source_code = $1', [sourceCode]);
    await db.query(
      `INSERT INTO geo.survey_place (source_code, kind, name, company, about, depth_ft, depth_unsure, has_assays, geom)
       SELECT $1, $2, name, company, about, depth, coalesce(unsure, false), coalesce(assays, false), ST_SetSRID(ST_MakePoint(x, y), 4326)
         FROM jsonb_to_recordset($3::jsonb) AS t (name text, company text, about text, depth real, unsure boolean, assays boolean, x float8, y float8)`,
      [sourceCode, kind, JSON.stringify(placed)]
    );
    const lost = found.places.length - placed.length;
    const merged = { read: found.read, noShape: lost, message: said(placed.length, found.read) + (lost > 0 ? ' ' + say(lost) + ' without a usable position left out.' : '') };
    await finish(merged);
    return merged;
  });
});

const syncActiveMines = syncPlaces('mines_active_az', 'mine', readMines, (kept, all) => say(kept) + ' mines of metals and industrial minerals, of ' + say(all) + ' mines and plants.');
const syncCores = syncPlaces('cores_az', 'core', readCores, (kept) => say(kept) + ' drill cores.');

const syncDistricts = ({ read = download.read } = {}) => (db) => recordSync(db, 'districts_az', async (source, runId, { finish }) => {
  const districts = readDistricts(await read(source.url));
  return inTransaction(db, async () => {
    await db.query('DELETE FROM geo.district WHERE source_code = $1', [source.code]);
    // A ring inside another is a hole, whichever way it was drawn.
    const kept = (await db.query(
      `INSERT INTO geo.district (source_code, name, geology, model, low_confidence, geom)
       SELECT $1, name, geology, model, low, geom FROM (
         SELECT t.*, (SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_BuildArea(ST_Node(ST_Collect(ST_SetSRID(ST_GeomFromGeoJSON(jsonb_build_object('type', 'LineString', 'coordinates', r)), 4326))))), 3)) FROM jsonb_array_elements(rings) r) AS geom
           FROM jsonb_to_recordset($2::jsonb) AS t (name text, geology text, model text, low boolean, rings jsonb)) x
        WHERE NOT ST_IsEmpty(geom) AND geom && ST_MakeEnvelope($3, $4, $5, $6, 4326)`,
      [source.code, JSON.stringify(districts), BOX.west, BOX.south, BOX.east, BOX.north]
    )).rowCount;
    if (kept === 0 || kept < districts.length * 0.9) throw broken('only ' + say(kept) + ' of ' + say(districts.length) + ' districts have a usable outline');
    const merged = { read: districts.length, noShape: districts.length - kept, message: say(kept) + ' outlines of mineral districts. Shown only: no score or search reads them.' };
    await finish(merged);
    return merged;
  });
});

module.exports = { syncActiveMines, syncCores, syncDistricts, readMines, readCores, readDistricts };
