// Runs scripts/sync.js as a separate process, so a long sync neither blocks
// the pages nor takes the app down if it fails.
'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'sync.js');

// Exit code of a sync whose failures are all in the sources' own records.
const RECORDED = 2;

function createSyncProcess({ script = SCRIPT, env = process.env, log = console.log } = {}) {
  let child = null;
  let lastError = null;
  let lastErrorAt = null;
  let place = null; // { step, steps } of the sync started here

  // Runs the named steps, or every step a plain sync runs. Returns false when
  // a sync started here is still running.
  // `byItself`: when another process turns out to be at it, this one ends quietly.
  // `accept`: a source with far fewer records than before, and how many, which the owner takes over.
  function start(steps = [], { byItself = false, accept = null } = {}) {
    if (child) return false;
    lastError = null;
    place = null;
    let errorText = '';
    const started = spawn(process.execPath, [script, ...(byItself ? ['--if-free'] : []), ...(accept ? ['--accept=' + accept.source + ':' + accept.now] : []), ...steps], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child = started;
    started.stdout.on('data', (chunk) => {
      const at = [...String(chunk).matchAll(/^sync \S+ \((\d+) of (\d+)\)$/gm)].at(-1);
      if (at) place = { step: Number(at[1]), steps: Number(at[2]) };
      log(String(chunk).trimEnd());
    });
    started.stderr.on('data', (chunk) => { errorText = (errorText + chunk).slice(-4000); });
    // 'error' (could not start) may come without 'close', and either may come first.
    const end = (message) => {
      if (child !== started) return;
      child = null;
      lastError = message;
      lastErrorAt = message ? new Date() : null;
      if (message) log('sync failed: ' + message);
    };
    started.on('error', (err) => end(err.message));
    started.on('close', (code) => end(code === 0 || code === RECORDED ? null : errorText.trim() || 'the sync stopped unexpectedly'));
    return true;
  }

  return {
    start,
    get place() { return child ? place : null; },
    get running() { return child !== null; },
    get lastError() { return lastError; },
    get lastErrorAt() { return lastErrorAt; },
  };
}

module.exports = { createSyncProcess };
