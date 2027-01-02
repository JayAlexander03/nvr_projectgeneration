// What the bar of every page warns of: an app that runs older code than is on the disk, and the few troubles that need the owner.
// Warnings that can stand for weeks, such as a state's server that is down, stay on the Data health page: a mark that never goes out is not seen.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { backupState } = require('./backup');
const { lastFailure } = require('./due-log');
const { landAge } = require('./land-age');
const { waiting } = require('./migrations');

const ROOT = path.join(__dirname, '..');
const DAY_MS = 24 * 3600 * 1000;
const BACKUP_DAYS = 3; // as on the Data health page
const LOOK_MS = 20 * 1000;

// When the code the server runs was last changed. Pages are read fresh, so they do not count.
function codeChangedAt(root = ROOT) {
  let newest = 0;
  const look = (place) => {
    for (const entry of fs.readdirSync(place, { withFileTypes: true })) {
      const file = path.join(place, entry.name);
      if (entry.isDirectory()) look(file);
      else if (/\.(js|sql)$/.test(entry.name)) newest = Math.max(newest, fs.statSync(file).mtimeMs);
    }
  };
  for (const folder of ['src', path.join('db', 'migrations')]) look(path.join(root, folder));
  return newest;
}

// `startedAt`: when this process read the code.
function createAppState(db, { startedAt = Date.now(), changedAt = codeChangedAt, backup = backupState, failure = lastFailure, now = () => Date.now() } = {}) {
  let seen = { at: 0, changed: 0 };
  return async function read({ syncError = null } = {}) {
    if (now() - seen.at > LOOK_MS) seen = { at: now(), changed: changedAt() };
    const troubles = [];
    const { claims, closures, ground } = await landAge(db, now());
    if (claims?.isLate) troubles.push('the claims are ' + claims.days + ' days old');
    if (closures?.isLate) troubles.push('the closed land is ' + closures.days + ' days old (' + closures.title + ')');
    // Older than both: what the map colours was not worked out again, though they came in.
    else if (ground?.isLate && !claims?.isLate) troubles.push('the likely open ground was last worked out ' + ground.days + ' days ago');
    // The log of the Windows sync knows nothing of a later sync that went well.
    const failed = failure();
    const isSettled = failed !== null && (await db.query("SELECT EXISTS (SELECT 1 FROM meta.sync_run WHERE started_at > $1 AND status IN ('ok', 'warning')) AS yes", [failed.at])).rows[0].yes;
    if (syncError || (failed && !isSettled)) troubles.push('the last sync stopped');
    const { ready, drafts } = await waiting(db);
    if (drafts.length > 0) troubles.push('an update of the database is not finished, and no sync runs until it is');
    const copy = backup();
    // An empty database has nothing to lose yet.
    if (claims && (!copy.at || now() - copy.at > BACKUP_DAYS * DAY_MS)) troubles.push(copy.at ? 'the last backup is ' + Math.floor((now() - copy.at) / DAY_MS) + ' days old' : 'there is no backup');
    return { app: 'nvr', updated: seen.changed > startedAt || ready.length > 0, troubles };
  };
}

module.exports = { createAppState, codeChangedAt };
