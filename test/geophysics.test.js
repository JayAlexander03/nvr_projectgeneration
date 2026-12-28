// The geophysics overlays: what is offered, and that only pictures made on this PC are served.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createApp } = require('../src/app');
const { createScienceBase } = require('../src/sciencebase');
const { LIST, OVERLAYS, readOverlays } = require('../src/geophysics');
const { readGeosoft, forGdal } = require('../src/geosoft');

let dir;
let server;
let base;
test.before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nvr-overlays-'));
  server = createApp({ db: null, sync: {}, overlayDir: dir }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  server.closeAllConnections();
  server.close();
  await fs.rm(dir, { recursive: true });
});

test('nothing is offered before the overlays are made, then only those that were', async () => {
  assert.deepEqual(await readOverlays(dir), []);
  const made = { folder: 'gravity-ab12', maxzoom: 8, bounds: [-125, 31, -102, 49], madeAt: '2026-12-28T00:00:00Z' };
  await fs.writeFile(path.join(dir, LIST), JSON.stringify({ gravity: made, unknown: made }));
  const [only, ...rest] = await readOverlays(dir);
  assert.deepEqual([rest.length, only.name, only.folder, only.maxzoom, only.title], [0, 'gravity', 'gravity-ab12', 8, 'Gravity (Bouguer)']);
  await fs.writeFile(path.join(dir, LIST), '{ half');
  await assert.rejects(readOverlays(dir), SyntaxError);
});

test('the pictures are served, and nothing beside them', async () => {
  await fs.mkdir(path.join(dir, 'tiles', 'gravity-ab12', '3', '1'), { recursive: true });
  await fs.writeFile(path.join(dir, 'tiles', 'gravity-ab12', '3', '1', '2.webp'), 'picture');
  const found = await fetch(base + '/overlays/gravity-ab12/3/1/2.webp');
  assert.deepEqual([found.status, found.headers.get('content-type'), await found.text()], [200, 'image/webp', 'picture']);
  assert.match(found.headers.get('cache-control'), /immutable/);
  for (const address of ['/overlays/gravity-ab12/3/1/3.webp', '/overlays/', '/overlays/..%2f' + LIST, '/overlays/%2e%2e/' + LIST]) assert.equal((await fetch(base + address)).status >= 400, true, address);
});

test('every key goes up in value, with a colour for each step', () => {
  for (const { name, colours, labels, note, credit } of OVERLAYS) {
    const values = colours.map(([value]) => value ?? -Infinity);
    assert.ok(values.every((v, i) => i === 0 || v > values[i - 1]), name);
    assert.equal(new Set(colours.map(([, hex]) => hex)).size, colours.length, name);
    assert.ok(colours.every(([, hex]) => /^#[0-9a-f]{6}$/.test(hex)) && labels.length === 3 && note && credit, name);
  }
});

test('a file of a ScienceBase item is taken by its name, with its checksum, from the item itself only', async () => {
  const id = 'a'.repeat(24);
  const good = { name: 'Map.zip', url: 'https://www.sciencebase.gov/catalog/file/get/' + id + '?f=x', checksum: { type: 'MD5', value: '0'.repeat(32) } };
  const client = (files) => createScienceBase({ fetch: async () => new Response(JSON.stringify({ files })) });
  assert.deepEqual(await client([good]).file(id, 'Map.zip'), { fileUrl: good.url, md5: '0'.repeat(32) });
  await assert.rejects(client([good]).file(id, 'Other.zip'), /there is no file Other\.zip/);
  await assert.rejects(client([{ ...good, url: 'https://example.com/Map.zip' }]).file(id, 'Map.zip'), /not allowed/);
});

// A grid as Geosoft writes it: the values from the south-west corner, rows in blocks, each block compressed.
function geosoft(columns, rows, rowsPerBlock, values) {
  const blocks = [];
  for (let at = 0; at < values.length; at += columns * rowsPerBlock) blocks.push(Buffer.concat([Buffer.alloc(16), zlib.deflateSync(Buffer.from(Float32Array.from(values.slice(at, at + columns * rowsPerBlock)).buffer))]));
  const head = Buffer.alloc(1024 + 12 * blocks.length);
  [1028, 2, columns, rows, 1].forEach((v, i) => head.writeInt32LE(v, i * 4));
  [2000, 2000, -3000, 5000, 0, 0, 1].forEach((v, i) => head.writeDoubleLE(v, 20 + i * 8));
  head.writeInt32LE(blocks.length, 520);
  head.writeInt32LE(rowsPerBlock, 524);
  let from = head.length;
  blocks.forEach((block, i) => {
    head.writeBigInt64LE(BigInt(from), 528 + 8 * i);
    head.writeInt32LE(block.length, 528 + 8 * blocks.length + 4 * i);
    from += block.length;
  });
  return Buffer.concat([head, ...blocks]);
}

test('a Geosoft grid is read from its south-west corner and handed to GDAL from the north down', () => {
  const file = geosoft(2, 3, 2, [1, 2, 3, -1e32, 5, 6]);
  const grid = readGeosoft(file);
  assert.deepEqual([grid.columns, grid.rows, grid.cell, grid.west, grid.south], [2, 3, 2000, -3000, 5000]);
  const { raw, vrt } = forGdal(grid, 'k.raw', '+proj=tmerc');
  assert.deepEqual([...new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))], [5, 6, 3, -99999, 1, 2]);
  assert.match(vrt, /<GeoTransform>-4000, 2000, 0, 10000, 0, -2000<\/GeoTransform>/); // the north edge: half a cell above the middle of the third row
});

test('a Geosoft grid of another kind, cut short or damaged is refused', () => {
  const file = geosoft(2, 3, 2, [1, 2, 3, 4, 5, 6]);
  const other = Buffer.from(file);
  other.writeInt32LE(-1, 16);
  assert.throws(() => readGeosoft(other), /another kind/);
  assert.throws(() => readGeosoft(file.subarray(0, 600)), /too short/);
  assert.throws(() => readGeosoft(file.subarray(0, file.length - 8)), /block 1 is damaged/);
});
