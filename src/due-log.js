// What the sync started by Windows did (npm run sync -- --due). It has no window, and without a database it cannot
// write to the database either, so it keeps a small file. Data health shows its last line when that is a failure.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const file = () => process.env.NVR_DUE_LOG || path.join(__dirname, '..', 'data', 'scheduled-sync.log');
const KEEP = 500;

const lines = () => {
  try {
    return fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

function note(text) {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), [...lines().slice(-KEEP), new Date().toISOString() + '  ' + text.replace(/\s*\n\s*/g, '; ')].join('\n') + '\n');
  } catch { /* the sync matters more than its log */ }
}

// { at, message } when the last run failed, else null.
function lastFailure() {
  const m = /^(\S+) {2}FAILED: (.*)$/.exec(lines().at(-1) ?? '');
  return m ? { at: m[1], message: m[2] } : null;
}

module.exports = { note, lastFailure };
