// One file out of a zip: its end lists where each file starts. `broken(why)` makes the error to throw.
'use strict';

const zlib = require('node:zlib');

const MAX_BYTES = 100 * 1024 * 1024;

// The names of the files in it.
function namesIn(bytes, broken) {
  const names = [];
  try {
    unzip(bytes, { test: (name) => { names.push(name); return false; } }, broken);
  } catch (err) {
    if (err.message !== broken('the table is missing').message) throw err;
  }
  return names;
}

function unzip(bytes, pattern, broken) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > bytes.length) throw broken('it is not a zip');
  let at = bytes.readUInt32LE(end + 16);
  for (let i = bytes.readUInt16LE(end + 10); i > 0; i -= 1) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw broken('the zip is damaged');
    const [name, extra, comment] = [28, 30, 32].map((o) => bytes.readUInt16LE(at + o));
    if (pattern.test(bytes.toString('utf8', at + 46, at + 46 + name))) {
      const from = bytes.readUInt32LE(at + 42);
      if (from + 30 > bytes.length) throw broken('the zip is damaged');
      const start = from + 30 + bytes.readUInt16LE(from + 26) + bytes.readUInt16LE(from + 28);
      const packed = bytes.subarray(start, start + bytes.readUInt32LE(at + 20));
      const method = bytes.readUInt16LE(at + 10);
      if (method !== 0 && method !== 8) throw broken('it is packed in an unknown way');
      try {
        return method === 0 ? packed : zlib.inflateRawSync(packed, { maxOutputLength: MAX_BYTES });
      } catch {
        throw broken('the zip is damaged');
      }
    }
    at += 46 + name + extra + comment;
  }
  throw broken('the table is missing');
}

module.exports = { unzip, namesIn };
