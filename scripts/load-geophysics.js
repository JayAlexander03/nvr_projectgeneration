// Copies the magnetic, gravity and radiometric maps once and makes the overlays of the Explorer from them. Usage: npm run geophysics
// About 185 MB from the USGS and 24 pictures from the Nevada Bureau of Mines and Geology. What is already copied
// is not copied again; add `-- --again` to copy all of it anew; the old copies go only once the new ones are here. GDAL runs in Docker, without a network.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, explain } = require('../src/db');
const { createScienceBase } = require('../src/sciencebase');
const { createDownloader } = require('../src/download');
const { getSetting } = require('../src/sync/run');
const { DIR, LIST, OVERLAYS } = require('../src/geophysics');
const { readGeosoft, forGdal } = require('../src/geosoft');

const GDAL = 'ghcr.io/osgeo/gdal:alpine-small-3.13.1';
const USGS = {
  magnetic: { item: '619a9a3ad34eb622f692f961', file: 'GeophysicsMag_USCanada' },
  gravity: { item: '619a9f02d34eb622f692f96c', file: 'GeophysicsGravity_USCanada' },
};
const NEVADA = 'https://gisweb.unr.edu/nbmg/rest/services/Geology/';
const PICTURES = { magnetic: 'MagneticAnomoly', 'gravity-nv': 'IsostaticGravity' };
// Both services in web map metres: west, south, east, north.
const NEVADA_BOX = [-13363000, 4153000, -12694000, 5162000];

// The radiometric maps of USGS Open-File Report 2005-1413. The server gives no checksum; these are of the files as they were on 28 December 2026.
const RADIOMETRIC = 'https://pubs.usgs.gov/of/2005/1413/gisdata/data/';
const GRIDS = {
  potassium: { file: 'NAMrad_K.grd', md5: '6591afde6bf362a14b15972cb82e2021' },
  thorium: { file: 'NAMrad_Th.grd', md5: 'ff47c21b0090cd02506245c893d578b5' },
  uranium: { file: 'NAMrad_U.grd', md5: '46c5a404f0b4f868d29c24b86725cb44' },
};
// The projection of the report (projection.htm): a sphere, not the ellipsoid it also names. On this sphere the lakes, almost without potassium, lie within 1 km
// of their places; on the ellipsoid they are 16 km off.
const DNAG = '+proj=tmerc +lat_0=0 +lon_0=-100 +k=0.926 +x_0=0 +y_0=0 +R=6371204 +units=m +no_defs';

const HALF = 20037508.342789244;
const cell = (zoom) => (2 * HALF) / (256 * 2 ** zoom); // metres per pixel of a map tile
const MAX_ZOOM = { magnetic: 10, gravity: 8, 'gravity-nv': 10, potassium: 8, thorium: 8, uranium: 8 };
const BLOCK = 2048 * cell(10); // 8 map tiles

const exists = (file) => fs.access(file).then(() => true, () => false);
const again = process.argv.includes('--again');
const SOURCE = again ? 'source-new' : 'source'; // under DIR; the new copies take the place of the old at the end of copying
const say = (text) => console.log(new Date().toLocaleTimeString('sv-SE') + '  ' + text);

function gdal(...lines) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['run', '--rm', '-i', '--network', 'none', '--cpus', '6', '-v', DIR + ':/g', '-w', '/g', GDAL, 'sh', '-e'], { stdio: ['pipe', 'inherit', 'pipe'] });
    let said = '';
    child.stderr.on('data', (text) => { said = (said + text).slice(-2000); });
    child.on('error', () => reject(new Error('Docker could not be started. Start Docker Desktop first.')));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error('GDAL: ' + (said.trim() || 'ended with ' + code)))));
    child.stdin.end(lines.join('\n') + '\n');
  });
}

// Whole or not at all: a half file never gets the name of a whole one.
async function save(file, bytes) {
  await fs.writeFile(file + '.partial', bytes);
  await fs.rename(file + '.partial', file);
}

async function copyUsgs() {
  const usgs = createScienceBase({ maxBytes: 200 * 1024 * 1024, timeoutMs: 600000, retries: 5 });
  for (const { item, file } of Object.values(USGS)) {
    const to = path.join(DIR, SOURCE, file + '.zip');
    if (await exists(to)) continue;
    say('copying ' + file + ' from the USGS');
    await save(to, await usgs.download(await usgs.file(item, file + '.zip')));
  }
}

async function copyRadiometric() {
  const usgs = createDownloader('The USGS', { timeoutMs: 300000, retries: 3 });
  for (const { file, md5 } of Object.values(GRIDS)) {
    const to = path.join(DIR, SOURCE, file);
    if (await exists(to)) continue;
    say('copying ' + file + ' from the USGS');
    const bytes = await usgs.read(RADIOMETRIC + file);
    if (crypto.createHash('md5').update(bytes).digest('hex') !== md5) throw usgs.fail(file + ' is not the file it was: look at it before it is used');
    await save(to, bytes);
  }
}

// The pictures of Nevada in blocks that lie exactly on the pixels of the map tiles.
async function copyNevada() {
  const nevada = createDownloader('The Nevada Bureau of Mines and Geology', { timeoutMs: 120000, retries: 3 });
  const [west, south, east, north] = NEVADA_BOX.map((v) => Math.floor(v / BLOCK));
  for (const [name, service] of Object.entries(PICTURES)) {
    const wanted = [];
    for (let x = west; x <= east; x += 1) for (let y = south; y <= north; y += 1) if (!await exists(path.join(DIR, SOURCE, [name, x, y].join('_') + '.png'))) wanted.push([x, y]);
    if (wanted.length === 0) continue;
    // The key of the app must be the key of the pictures. The server sends its errors as an ordinary reply.
    const layer = JSON.parse(await nevada.read(NEVADA + service + '/MapServer/0?f=json'));
    const infos = layer.drawingInfo?.renderer?.uniqueValueInfos;
    if (!infos) throw nevada.fail(layer.error?.message ?? 'the layer ' + service + ' came back without its colours');
    const theirs = infos.map((v) => '#' + v.symbol.color.slice(0, 3).map((n) => n.toString(16).padStart(2, '0')).join('')).reverse();
    if (theirs.join() !== OVERLAYS.find((o) => o.name === name).colours.map(([, hex]) => hex).join()) throw new Error('The colours of the Nevada pictures of ' + service + ' have changed: src/geophysics.js must follow.');
    say('copying ' + wanted.length + ' pictures of ' + service);
    const copyNext = async () => {
      for (let next = wanted.shift(); next; next = wanted.shift()) {
        const [x, y] = next;
        const to = path.join(DIR, SOURCE, [name, x, y].join('_') + '.png');
        const query = new URLSearchParams({ bbox: [x * BLOCK, y * BLOCK, (x + 1) * BLOCK, (y + 1) * BLOCK].join(), bboxSR: 3857, imageSR: 3857, size: '2048,2048', format: 'png32', transparent: true, f: 'image' });
        const bytes = await nevada.read(NEVADA + service + '/MapServer/export?' + query);
        if (bytes.toString('latin1', 1, 4) !== 'PNG' || bytes.readUInt32BE(16) !== 2048 || bytes.readUInt32BE(20) !== 2048) throw nevada.fail('no picture came back for ' + service);
        await save(to, bytes);
      }
    };
    await Promise.all([copyNext(), copyNext()]);
  }
}

// The box of the states the app covers, and their shape to cut along.
async function readStates() {
  const db = await connect();
  try {
    const covered = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
    const { rows } = await db.query(
      `SELECT ST_AsGeoJSON(g, 5) AS shape, (SELECT ST_AsGeoJSON(geom, 5) FROM land.state WHERE code = 'NV') AS nevada, ST_XMin(m) AS west, ST_YMin(m) AS south, ST_XMax(m) AS east, ST_YMax(m) AS north
         FROM (SELECT ST_Union(geom) AS g, ST_Transform(ST_Union(geom), 3857) AS m FROM land.state WHERE code = ANY ($1)) AS s`, [covered]);
    if (!rows[0].shape || !rows[0].nevada) throw new Error('The states are not loaded yet. Run: npm run sync -- states');
    return rows[0];
  } finally {
    await db.end();
  }
}

const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(' ');
// What gdaldem reads: smooth between the stops, or one colour for each class.
function ramp({ colours, isSmooth }) {
  const stops = isSmooth ? colours.map(([value, hex]) => value + ' ' + rgb(hex) + ' 255')
    : colours.flatMap(([value, hex], i) => [(value ?? -1e6) + ' ' + rgb(hex) + ' 255', ((colours[i + 1]?.[0] ?? 1e6) - 0.001) + ' ' + rgb(hex) + ' 255']);
  return 'nv 0 0 0 0\n' + stops.join('\n') + '\n';
}

const TIFF = '-co TILED=YES -co COMPRESS=DEFLATE -co PREDICTOR=2 -co ZLEVEL=1 -co BIGTIFF=IF_SAFER';
const toDegrees = (x, y) => [(x / HALF) * 180, (Math.atan(Math.sinh((y / HALF) * Math.PI)) * 180) / Math.PI];

// From a grid of values to a coloured picture of the states.
async function makeStates(name, states, grid, resampling = 'cubic') {
  const size = cell(MAX_ZOOM[name]);
  await fs.writeFile(path.join(DIR, 'work', name + '.txt'), ramp(OVERLAYS.find((o) => o.name === name)));
  await gdal(
    `gdalwarp -q -overwrite -multi -wo NUM_THREADS=6 -t_srs EPSG:3857 -r ${resampling} -tr ${size} ${size} -tap -te ${states.west} ${states.south} ${states.east} ${states.north} -cutline work/states.json -dstnodata -99999 ${TIFF.replace('PREDICTOR=2', 'PREDICTOR=3')} ${grid} work/${name}-values.tif`,
    `gdaldem color-relief -q -alpha ${TIFF} work/${name}-values.tif work/${name}.txt work/${name}.tif`);
}

const usgsGrid = (name) => '/vsizip/source/' + USGS[name].file + '.zip/' + USGS[name].file + '.tif';

// Bilinear: a few single cells are very high, and cubic would draw a false low around each.
async function makeRadiometric(name, states) {
  const { raw, vrt } = forGdal(readGeosoft(await fs.readFile(path.join(DIR, 'source', GRIDS[name].file))), name + '.raw', DNAG);
  await fs.writeFile(path.join(DIR, 'work', name + '.raw'), raw);
  await fs.writeFile(path.join(DIR, 'work', name + '.vrt'), vrt);
  await makeStates(name, states, 'work/' + name + '.vrt', 'bilinear');
  return makeTiles(name, 'work/' + name + '.tif');
}

async function makeNevada(name) {
  const blocks = (await fs.readdir(path.join(DIR, 'source'))).filter((f) => f.startsWith(name + '_') && f.endsWith('.png'));
  await gdal(
    ...blocks.map((f) => {
      const [x, y] = f.slice(name.length + 1, -4).split('_').map(Number);
      return `gdal_translate -q -of VRT -a_srs EPSG:3857 -a_ullr ${[x, y + 1, x + 1, y].map((v) => v * BLOCK).join(' ')} source/${f} work/${f}.vrt`;
    }),
    `gdalbuildvrt -q -overwrite work/${name}-blocks.vrt ${blocks.map((f) => 'work/' + f + '.vrt').join(' ')}`,
    // The pictures run some 2 km over the state line; there the map of all states goes on.
    `gdalwarp -q -overwrite -r near -tr ${cell(10)} ${cell(10)} -tap -cutline work/nevada.json -crop_to_cutline ${TIFF} work/${name}-blocks.vrt work/${name}-nevada.tif`);
  return 'work/' + name + '-nevada.tif';
}

// Map tiles in a folder of their own so that a browser never mixes old and new.
async function makeTiles(name, picture) {
  const folder = 'tiles/' + name + '-' + crypto.randomBytes(4).toString('hex');
  const info = path.join(DIR, 'work', name + '.json');
  await gdal(`gdal raster tile -q --min-zoom 3 --max-zoom ${MAX_ZOOM[name]} -f WEBP --co LOSSLESS=YES -r near --overview-resampling average --webviewer none ${picture} ${folder}`,
    `gdalinfo -json ${picture} > work/${name}.json`);
  const { cornerCoordinates: c } = JSON.parse(await fs.readFile(info, 'utf8'));
  return { folder: path.posix.basename(folder), maxzoom: MAX_ZOOM[name], bounds: [...toDegrees(...c.lowerLeft).map((v) => Math.ceil(v * 1e5) / 1e5), ...toDegrees(...c.upperRight).map((v) => Math.floor(v * 1e5) / 1e5)], // inwards, so that no tile beyond the edge is asked for
    madeAt: new Date().toISOString() };
}

(async () => {
  const states = await readStates();
  for (const folder of ['work', 'source-new']) await fs.rm(path.join(DIR, folder), { recursive: true, force: true });
  for (const folder of [SOURCE, 'work', 'tiles']) await fs.mkdir(path.join(DIR, folder), { recursive: true });
  await fs.writeFile(path.join(DIR, 'work', 'states.json'), states.shape);
  await fs.writeFile(path.join(DIR, 'work', 'nevada.json'), states.nevada);
  await Promise.all([copyUsgs(), copyNevada(), copyRadiometric()]);
  if (again) {
    await fs.rm(path.join(DIR, 'source'), { recursive: true, force: true });
    await fs.rename(path.join(DIR, SOURCE), path.join(DIR, 'source'));
  }

  const made = {};
  say('drawing the magnetic map');
  await makeStates('magnetic', states, usgsGrid('magnetic'));
  await gdal('gdalwarp -q -r near ' + await makeNevada('magnetic') + ' work/magnetic.tif'); // Nevada over the map of all states
  made.magnetic = await makeTiles('magnetic', 'work/magnetic.tif');
  say('drawing the gravity maps');
  await makeStates('gravity', states, usgsGrid('gravity'));
  made.gravity = await makeTiles('gravity', 'work/gravity.tif');
  made['gravity-nv'] = await makeTiles('gravity-nv', await makeNevada('gravity-nv'));
  say('drawing the radiometric maps');
  for (const name of Object.keys(GRIDS)) made[name] = await makeRadiometric(name, states);

  await save(path.join(DIR, LIST), JSON.stringify(made, null, 2));
  const kept = Object.values(made).map((m) => m.folder);
  for (const folder of await fs.readdir(path.join(DIR, 'tiles'))) if (!kept.includes(folder)) await fs.rm(path.join(DIR, 'tiles', folder), { recursive: true });
  await fs.rm(path.join(DIR, 'work'), { recursive: true });
  say('done. Reload the Explorer: the overlays are under Layers, Geophysics.');
})().catch((err) => {
  console.error('FAILED: ' + (explain(err) || err.message));
  process.exitCode = 1;
});
