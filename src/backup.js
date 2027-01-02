// Copies of the whole database, kept on another disk than Docker's. A restore
// always goes into a new database and never touches the one in use.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { connect } = require('./db');

const CONTAINER = 'nvr-db';
// Only files named like this are ever counted, or deleted.
const NAME = /^nvr_(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})\.dump$/;
const KEEP_LATEST = 3; // whatever their day: an update of the database makes one each
const KEEP_DAYS = 14; // the last copy of each of these days
const KEEP_MONTHS = 12; // the last copy of each of these months

const user = () => process.env.PGUSER || 'nvr';
const folder = () => process.env.BACKUP_DIR || 'D:\\Backups\\nvr_projectgeneration';
const two = (n) => String(n).padStart(2, '0');
const nameFor = (at) => 'nvr_' + at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate()) + '_' + two(at.getHours()) + two(at.getMinutes()) + two(at.getSeconds()) + '.dump';

// Runs a PostgreSQL program inside the container, fed from or writing to a file.
async function inContainer(args, { from, to } = {}) {
  const child = spawn('docker', ['exec', ...(from ? ['-i'] : []), CONTAINER, ...args], { windowsHide: true, stdio: [from ? 'pipe' : 'ignore', to ? 'pipe' : 'ignore', 'pipe'] });
  let said = '';
  child.stderr.on('data', (text) => { said = (said + text).slice(-2000); });
  const ended = new Promise((resolve, reject) => {
    child.on('error', (err) => reject(new Error('Docker could not be started: ' + err.message)));
    child.on('close', resolve);
  });
  const flow = to ? pipeline(child.stdout, fs.createWriteStream(to, { flags: 'w', flush: true }))
    : from ? pipeline(fs.createReadStream(from), child.stdin) : Promise.resolve();
  const [code, moved] = await Promise.allSettled([ended, flow]);
  if (code.status === 'rejected') throw code.reason;
  // When the program stops, the flow breaks too: what the program said is the cause.
  if (code.value !== 0) throw new Error(said.trim() || args[0] + ' stopped with code ' + code.value);
  if (moved.status === 'rejected') throw moved.reason;
}

// The copies in the folder, newest first.
function listBackups(dir = folder()) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.map((name) => ({ name, at: NAME.exec(name) })).filter((f) => f.at).map(({ name, at }) => {
    const [year, month, day, hour, minute, second] = at.slice(1).map(Number);
    return { name, file: path.join(dir, name), at: new Date(year, month - 1, day, hour, minute, second), month: at[1] + '-' + at[2], day: at.slice(1, 4).join('-') };
  }).sort((a, b) => (a.name < b.name ? 1 : -1));
}

// Those no longer kept: neither among the latest nor the last of a recent day or month. `backups` is newest first.
function outdated(backups) {
  const lastOf = (unit, most) => [...new Set(backups.map((b) => b[unit]))].slice(0, most).map((one) => backups.find((b) => b[unit] === one));
  const kept = new Set([...backups.slice(0, KEEP_LATEST), ...lastOf('day', KEEP_DAYS), ...lastOf('month', KEEP_MONTHS)]);
  return backups.filter((b) => !kept.has(b));
}

async function backUp({ dir = folder(), database = process.env.PGDATABASE || 'nvr', at = new Date() } = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new Error('the backup folder ' + dir + ' cannot be used. Is the drive connected? (' + err.message + ')');
  }
  // What an interrupted backup left behind.
  for (const name of fs.readdirSync(dir)) {
    const left = path.join(dir, name);
    if (name.endsWith('.partial') && NAME.test(name.slice(0, -8)) && Date.now() - fs.statSync(left).mtimeMs > 24 * 3600 * 1000) fs.rmSync(left);
  }
  // The daily backup and a sync that updates the database can start in the same second: the name is taken in one step, the other gets the next one.
  const isTaken = (file) => {
    if (fs.existsSync(file)) return true;
    try {
      fs.closeSync(fs.openSync(file + '.partial', 'wx'));
      return false;
    } catch (err) {
      if (err.code === 'EEXIST') return true;
      throw new Error('the backup folder ' + dir + ' cannot be written to (' + err.message + ')');
    }
  };
  let moment = at.getTime();
  while (isTaken(path.join(dir, nameFor(new Date(moment))))) moment += 1000;
  const file = path.join(dir, nameFor(new Date(moment)));
  const partial = file + '.partial';
  try {
    // gzip carries a checksum, which reading back and restoring both verify; zstd is faster but would let damage pass.
    await inContainer(['pg_dump', '-U', user(), '--format=custom', '--compress=gzip:3', database], { to: partial });
    // Reads the whole file back from the disk: a damaged copy is found now, not on the day it is needed.
    await inContainer(['pg_restore', '--file=/dev/null'], { from: partial });
    fs.renameSync(partial, file);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    throw err;
  }
  const removed = [];
  const stuck = []; // in use by another program; the next backup tries again
  for (const b of outdated(listBackups(dir))) {
    try {
      fs.rmSync(b.file);
      removed.push(b.name);
    } catch {
      stuck.push(b.name);
    }
  }
  return { file, bytes: fs.statSync(file).size, removed, stuck };
}

// Into a new database; the name must be free.
async function restore(file, database) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(database)) throw new Error('a database name holds small letters, digits and underscores only');
  if (!fs.existsSync(file)) throw new Error('there is no file ' + file);
  const admin = await connect({ database: 'postgres' });
  try {
    if ((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database])).rowCount > 0) {
      throw new Error('a database named ' + database + ' exists already. Give another name; nothing was changed.');
    }
    await admin.query('CREATE DATABASE ' + database + ' TEMPLATE template0');
    try {
      await inContainer(['pg_restore', '-U', user(), '--exit-on-error', '-d', database], { from: file });
    } catch (err) {
      await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)'); // made just now, and only half filled
      throw err;
    }
  } finally {
    await admin.end();
  }
}

// For the Data health page.
function backupState() {
  const dir = folder();
  try {
    const [latest] = listBackups(dir);
    return { folder: dir, at: latest ? latest.at : null, bytes: latest ? fs.statSync(latest.file).size : null };
  } catch (err) {
    return { folder: dir, at: null, bytes: null, error: err.message };
  }
}

module.exports = { backUp, restore, listBackups, outdated, backupState, folder, nameFor };
