// Reads a compressed Geosoft grid (.grd), the format of the USGS radiometric maps, which GDAL cannot read.
'use strict';

const zlib = require('node:zlib');

const EMPTY = -1e30; // Geosoft writes -1e32 where there is no value

// Returns { columns, rows, cell, west, south, values }: west and south are the middle of the first cell,
// and the values run from the south-west corner, row by row. Only the one kind of file that is needed is read.
function readGeosoft(file) {
  const fail = (why) => new Error('The Geosoft grid cannot be read: ' + why);
  if (file.length < 1024) throw fail('it is too short');
  const [bytes, sign, columns, rows, order] = [0, 4, 8, 12, 16].map((at) => file.readInt32LE(at));
  const [cell, cellNorth, west, south, turned, base, factor] = [20, 28, 36, 44, 52, 60, 68].map((at) => file.readDoubleLE(at));
  if (bytes !== 1024 + 4 || sign !== 2 || order !== 1 || cell !== cellNorth || turned !== 0 || base !== 0 || factor !== 1) throw fail('it is of another kind than expected');
  if (!(columns > 0 && rows > 0 && columns * rows < 1e8)) throw fail('its size makes no sense');
  const [blocks, rowsPerBlock] = [file.readInt32LE(520), file.readInt32LE(524)];
  if (rowsPerBlock < 1 || blocks !== Math.ceil(rows / rowsPerBlock) || file.length < 528 + 12 * blocks) throw fail('its blocks do not add up');
  const values = new Float32Array(columns * rows);
  for (let block = 0; block < blocks; block += 1) {
    const from = Number(file.readBigInt64LE(528 + 8 * block));
    const size = file.readInt32LE(528 + 8 * blocks + 4 * block);
    const first = block * rowsPerBlock * columns;
    const count = Math.min(rowsPerBlock * columns, values.length - first);
    let raw;
    try {
      raw = zlib.inflateSync(file.subarray(from + 16, from + size)); // each block has 16 bytes before it
    } catch (err) {
      throw fail('block ' + block + ' is damaged (' + err.code + ')');
    }
    if (raw.length < count * 4) throw fail('block ' + block + ' is too short');
    for (let i = 0; i < count; i += 1) values[first + i] = raw.readFloatLE(i * 4);
  }
  return { columns, rows, cell, west, south, values };
}

// The same grid for GDAL: plain numbers from the north down, and the few lines (VRT) that say where they lie.
function forGdal({ columns, rows, cell, west, south, values }, rawName, projection) {
  const raw = Buffer.alloc(values.length * 4);
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const value = values[(rows - 1 - row) * columns + column];
    raw.writeFloatLE(value > EMPTY ? value : -99999, (row * columns + column) * 4);
  }
  const vrt = `<VRTDataset rasterXSize="${columns}" rasterYSize="${rows}"><SRS>${projection}</SRS>
<GeoTransform>${[west - cell / 2, cell, 0, south + (rows - 0.5) * cell, 0, -cell].join(', ')}</GeoTransform>
<VRTRasterBand dataType="Float32" band="1" subClass="VRTRawRasterBand"><NoDataValue>-99999</NoDataValue>
<SourceFilename relativetoVRT="1">${rawName}</SourceFilename><ByteOrder>LSB</ByteOrder><ImageOffset>0</ImageOffset>
<PixelOffset>4</PixelOffset><LineOffset>${columns * 4}</LineOffset></VRTRasterBand></VRTDataset>
`;
  return { raw, vrt };
}

module.exports = { readGeosoft, forGdal };
