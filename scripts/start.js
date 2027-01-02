// Starts everything the app needs, then the app: Docker, the database, updates of the database, the server.
// Usage: npm start, or the shortcut on the desktop (npm run shortcut), which also opens the browser.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { connect, explain } = require('../src/db');
const { waiting, draftText } = require('../src/migrations');
const { updateDatabase, isBehind } = require('../src/update-database');
const { PROCESS_KEY } = require('../src/sync/run');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.APP_PORT || 3210);
const ADDRESS = 'http://localhost:' + PORT;
const open = process.argv.includes('--open');
const say = (text) => console.log(text);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const docker = (...args) => spawnSync('docker', args, { cwd: ROOT, windowsHide: true, encoding: 'utf8', timeout: 60 * 1000 });

const openBrowser = () => spawn('cmd', ['/c', 'start', '', ADDRESS], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});

// Whether the app answers already: started before, or by another window.
async function isRunning() {
  try {
    const reply = await fetch(ADDRESS + '/api/explorer/find?q=', { signal: AbortSignal.timeout(3000) });
    return reply.headers.get('content-type')?.includes('json') ?? false;
  } catch {
    return false;
  }
}

async function databaseAnswers() {
  try {
    await (await connect()).end();
    return true;
  } catch (err) {
    if (!explain(err)) throw err;
    return false;
  }
}

async function startDatabase() {
  if (await databaseAnswers()) return;
  if (docker('info').status !== 0) {
    const desktop = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe');
    if (!fs.existsSync(desktop)) throw new Error('Docker is not running. Start it, then start the app again.');
    say('Starting Docker. This takes a minute or two.');
    spawn(desktop, [], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    for (const until = Date.now() + 5 * 60 * 1000; docker('info').status !== 0;) {
      if (Date.now() > until) throw new Error('Docker did not start within five minutes. Open Docker Desktop to see why, then start the app again.');
      await wait(3000);
    }
  }
  say('Starting the database. The first time it is downloaded, which can take long on a slow line.');
  // No time limit, and its progress in this window.
  const up = spawnSync('docker', ['compose', 'up', '-d', '--wait', 'db'], { cwd: ROOT, stdio: 'inherit' });
  if (up.status !== 0) throw new Error('The database did not start. The lines above say why.');
  for (let tries = 20; !(await databaseAnswers()); tries -= 1) {
    if (tries === 0) throw new Error('The database does not answer.');
    await wait(1500);
  }
}

async function bringUpToDate() {
  const db = await connect();
  try {
    const { drafts } = await waiting(db);
    if (drafts.length > 0) say(draftText(drafts));
    if (!(await isBehind(db))) return;
    for (let told = false; !(await db.query('SELECT pg_try_advisory_lock($1) AS ok', [PROCESS_KEY])).rows[0].ok; told = true) {
      if (!told) say('The database is being updated, or a sync is at work on it. The app starts when it can.');
      await wait(5000);
      if (!(await isBehind(db))) return; // the sync of Windows has updated it, and the app can open beside the rest of that sync
    }
    const { ready } = await waiting(db); // another window may have applied them meanwhile
    if (ready.length === 0) return;
    await updateDatabase(db, { ready, say });
  } finally {
    await db.end();
  }
}

// True when the app runs already, and is shown.
async function showRunning() {
  if (!(await isRunning())) return false;
  say('The app is running already, at ' + ADDRESS);
  if (open) openBrowser();
  return true;
}

(async () => {
  if (await showRunning()) return;
  await startDatabase();
  await bringUpToDate();
  if (await showRunning()) return; // started by another window meanwhile
  say('Keep this window open while you use the app. Close it to stop the app.');
  const { listening } = require('../src/server');
  await listening;
  if (open) openBrowser();
})().catch((err) => {
  console.error(explain(err) ?? err.message);
  process.exitCode = 1;
});
