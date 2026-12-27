// The outlines in a shapefile of areas. `broken(why)` makes the error to throw.
'use strict';

// Areas in plain coordinates, and those that also carry a height or a measure, which are not read.
const AREAS = [5, 15, 25];

// The rings of each shape, in the order of the shapefile's table.
function readRings(bytes, broken) {
  if (bytes.length < 100 || bytes.readInt32BE(0) !== 9994 || !AREAS.includes(bytes.readInt32LE(32))) throw broken('it is not a shapefile of areas');
  const shapes = [];
  for (let at = 100; at + 8 <= bytes.length;) {
    const start = at + 8;
    const end = start + bytes.readInt32BE(at + 4) * 2;
    if (end <= start || end > bytes.length) throw broken('the shapefile is damaged');
    if (bytes.readInt32LE(start) === 0) shapes.push([]);
    else {
      if (start + 44 > end) throw broken('the shapefile is damaged');
      const [parts, points] = [bytes.readInt32LE(start + 36), bytes.readInt32LE(start + 40)];
      const first = start + 44 + parts * 4;
      if (parts < 0 || points < 0 || first + points * 16 > end) throw broken('the shapefile is damaged');
      const starts = [...Array.from({ length: parts }, (_, i) => bytes.readInt32LE(start + 44 + i * 4)), points];
      if (starts.some((from, i) => from < 0 || (i > 0 && from < starts[i - 1]))) throw broken('the shapefile is damaged');
      shapes.push(starts.slice(0, -1).map((from, i) => Array.from({ length: starts[i + 1] - from }, (_, j) => [bytes.readDoubleLE(first + (from + j) * 16), bytes.readDoubleLE(first + (from + j) * 16 + 8)])));
    }
    at = end;
  }
  return shapes;
}

module.exports = { readRings };
