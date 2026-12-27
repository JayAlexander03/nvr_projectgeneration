// The outline of an area the owner adds on the Rules page: from a file, or once from a public map address.
'use strict';

const { unzip, namesIn } = require('./unzip');
const { readRings } = require('./shapefile');

const GRID = '1e-9';
const MOST_SHAPES = 20000;
const refuse = (message) => Object.assign(new Error(message), { status: 400 });
const broken = (why) => refuse('This file could not be used: ' + why + '.');

// Each shape is { rings: [...] }, any ring inside another being a hole, or a GeoJSON geometry.
function readGeojson(text) {
  let root;
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw broken('it is not valid GeoJSON');
  }
  const crs = root?.crs?.properties?.name;
  if (crs && !/CRS84|EPSG:+4326$/i.test(String(crs))) throw broken('its positions are not in plain degrees (WGS 84)');
  const shapes = [];
  const waiting = [root];
  while (waiting.length > 0) {
    const x = waiting.pop();
    if (!x || typeof x !== 'object') continue;
    if (x.type === 'FeatureCollection' && Array.isArray(x.features)) for (const f of x.features) waiting.push(f);
    else if (x.type === 'Feature') waiting.push(x.geometry);
    else if (x.type === 'GeometryCollection' && Array.isArray(x.geometries)) for (const g of x.geometries) waiting.push(g);
    else if (['Polygon', 'MultiPolygon'].includes(x.type)) shapes.push({ type: x.type, coordinates: x.coordinates });
  }
  return shapes;
}

// What stands between each pair of marks. A mark that is never closed ends the search, so that a damaged file is read quickly.
function between(text, start, end) {
  const found = [];
  for (let at = text.indexOf(start); at >= 0; at = text.indexOf(start, at)) {
    const to = text.indexOf(end, at + start.length);
    if (to < 0) throw broken('it is cut short');
    found.push(text.slice(at + start.length, to));
    at = to + end.length;
  }
  return found;
}
function without(text, start, end) {
  const parts = [];
  let at = 0;
  for (let from = text.indexOf(start); from >= 0; from = text.indexOf(start, at)) {
    parts.push(text.slice(at, from));
    const to = text.indexOf(end, from + start.length);
    if (to < 0) return parts.join('');
    at = to + end.length;
  }
  return parts.join('') + text.slice(at);
}

function readKml(text) {
  const plain = without(text, '<!--', '-->').replace(/<(\/?)[\w.-]+:/g, '<$1');
  const ring = (part) => part.trim().split(/\s+/).map((c) => c.split(',').slice(0, 2).map(Number));
  return between(plain, '<Polygon', '</Polygon>').map((polygon) => ({
    rings: between(polygon, '<coordinates>', '</coordinates>').map(ring),
  }));
}

function readShapefile(bytes) {
  const names = namesIn(bytes, broken).filter((name) => !/^__MACOSX/.test(name));
  const found = names.filter((name) => /\.shp$/i.test(name));
  if (found.length > 1) throw broken('the zip holds ' + found.length + ' shapefiles. Pack each one in a zip of its own');
  const part = (name, lacking) => {
    if (!name) throw broken(lacking);
    return unzip(bytes, { test: (n) => n === name }, broken);
  };
  const beside = found[0]?.replace(/shp$/i, 'prj').toLowerCase();
  const shapes = readRings(part(found[0], 'the zip holds no .shp file'), broken).filter((rings) => rings.length > 0).map((rings) => ({ rings }));
  return { shapes, prj: part(names.find((name) => name.toLowerCase() === beside), 'the .prj file, which says how its positions are written, is missing').toString('latin1') };
}

function readFile(name, bytes) {
  const type = /\.(geojson|json|kml|kmz|zip)$/i.exec(name)?.[1].toLowerCase();
  if (!type) throw refuse('Choose a GeoJSON, KML or KMZ file, or a shapefile packed in a zip.');
  if (type === 'zip') return readShapefile(bytes);
  if (type === 'kmz') return { shapes: readKml(unzip(bytes, /\.kml$/i, broken).toString('utf8')), prj: null };
  const text = bytes.toString('utf8');
  return { shapes: type === 'kml' ? readKml(text) : readGeojson(text), prj: null };
}

// A layer of a public ArcGIS service, as pasted. Refuses what is plainly this PC or its network; the client follows no redirect.
function layerAddress(text) {
  let url;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw refuse('Paste the full address of the map layer, starting with https://');
  }
  const path = url.pathname.replace(/\/(query)?\/*$/i, '');
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) || /\.(local|localhost|internal|lan|home|test)$/i.test(url.hostname)) {
    throw refuse('Only the https address of a public map service can be read.');
  }
  if (!/\/(MapServer|FeatureServer)\/\d+$/i.test(path)) throw refuse('The address must end in the number of one layer, like .../MapServer/3');
  return 'https://' + url.hostname + path;
}

async function readAddress(arcgis, address, where) {
  const url = layerAddress(address);
  const wanted = where?.trim() || '1=1';
  const shapes = [];
  try {
    const n = await arcgis.count(url, wanted);
    if (n === 0) throw refuse('That layer has no shape meeting this condition.');
    if (n > 5000) throw refuse('That is ' + n.toLocaleString('en-US') + ' shapes. Add a condition that names the ones you want (5,000 at most).');
    const read = await arcgis.readLayer(url, {
      where: wanted, fields: [], pageSize: 100, geometryPrecision: 6, fallbackOffset: 0.0001,
      onPage: async (rows) => { for (const r of rows) if (['Polygon', 'MultiPolygon'].includes(r.geometry?.type)) shapes.push({ type: r.geometry.type, coordinates: r.geometry.coordinates }); },
    });
    if (read.vanished.length > 0) throw refuse('The map service did not send every shape. Try again.');
  } catch (err) {
    throw err.status === 400 ? err : refuse('The map service did not answer as expected: ' + err.message.slice(0, 300));
  }
  return { shapes, prj: null, url, where: wanted === '1=1' ? null : wanted };
}

// Joins the shapes into one outline in the database and says where it lies: { id of nothing yet, geom, acres, states }.
async function outlineOf(db, { shapes, prj }) {
  if (shapes.length === 0) throw refuse('It holds no areas. Points and lines cannot be used.');
  if (shapes.length > MOST_SHAPES) throw refuse('It holds ' + shapes.length.toLocaleString('en-US') + ' shapes, more than the ' + MOST_SHAPES.toLocaleString('en-US') + ' that can be used.');
  const line = `ST_GeomFromGeoJSON(jsonb_build_object('type', 'LineString', 'coordinates', r))`;
  let found;
  try {
    found = (await db.query(
      `WITH drawn AS (
         SELECT CASE WHEN v ? 'rings' THEN (SELECT ST_BuildArea(ST_Node(ST_Collect(ST_SetSRID(${line}, 4326)))) FROM jsonb_array_elements(v->'rings') r)
                     ELSE ST_SetSRID(ST_GeomFromGeoJSON(v), 4326) END AS g FROM jsonb_array_elements($1::jsonb) v
       ), placed AS (
         SELECT ST_CollectionExtract(ST_MakeValid(ST_Force2D(CASE WHEN $2::text IS NULL THEN g ELSE ST_Transform(ST_SetSRID(g, 0), $2::text, 4326) END)), 3) AS g FROM drawn WHERE g IS NOT NULL
       ), one AS (SELECT ST_Multi(ST_CollectionExtract(ST_Union(g, ${GRID}), 3)) AS geom FROM placed WHERE NOT ST_IsEmpty(g))
       SELECT geom, ST_Area(geom::geography) / 4046.8564224 AS acres,
              ARRAY(SELECT s.code FROM land.state s WHERE s.code IN (SELECT DISTINCT state FROM land.township) AND ST_Intersects(s.geom, one.geom) ORDER BY 1) AS states
         FROM one WHERE geom IS NOT NULL AND ST_XMin(geom) >= -180 AND ST_XMax(geom) <= 180 AND ST_YMin(geom) >= -90 AND ST_YMax(geom) <= 90`,
      [JSON.stringify(shapes), prj]
    )).rows[0];
  } catch (err) {
    if (!err.code || /^(08|57P|53)/.test(err.code)) throw err; // the database, not the shapes
    throw refuse(err.code === '57014' ? 'The shapes are too detailed to join in a minute.' : 'The shapes could not be read: ' + err.message.slice(0, 200));
  }
  if (!found || !(found.acres > 0)) throw refuse('No usable area was found in it, or its positions are not in degrees.');
  if (found.states.length === 0) throw refuse('It lies outside the states of this app.');
  return found;
}

module.exports = { readFile, readAddress, outlineOf, layerAddress };
