// Errors nobody expected, in data/app.log on this PC, so that the cause can be found later. What the app can explain by itself, such as a
// database that is away, is not written. Never what was sent: the address without its question, and nothing of the body.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'data', 'app.log');
const MOST_BYTES = 1024 * 1024;

function createErrorLog(file = FILE) {
  return function log(err, req) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (fs.existsSync(file) && fs.statSync(file).size > MOST_BYTES) fs.renameSync(file, file + '.old'); // the one before is replaced
      const at = String(err.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 6).map((line) => line.trim()).join(' < ');
      fs.appendFileSync(file, [new Date().toISOString(), req.method + ' ' + req.path, err.code ?? '', String(err.message).replace(/\s*\n\s*/g, ' '), at].join('  ') + '\n');
    } catch { /* the page is told all the same */ }
  };
}

module.exports = { createErrorLog };
