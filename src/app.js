// Pages and data API.
'use strict';

const path = require('node:path');
const express = require('express');
const { explain } = require('./db');
const { readHealth, currentRun, lastRunAt } = require('./health');

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function createApp({ db, sync }) {
  const app = express();
  app.disable('x-powered-by');

  // The app has no login, so it answers only to this PC's own address, and
  // changes nothing unless the request comes from its own pages. Another
  // website open in the browser cannot send the custom header.
  app.use((req, res, next) => {
    if (!LOCAL_HOST.test(req.headers.host || '')) return res.status(403).json({ error: 'local use only' });
    if (!['GET', 'HEAD'].includes(req.method) && req.get('x-nvr-app') !== '1') {
      return res.status(403).json({ error: 'not sent by the app' });
    }
    next();
  });

  app.get('/', (req, res) => res.redirect('/data-health.html'));

  app.get('/api/health', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readHealth(db));
  });

  const syncState = async () => {
    const run = await currentRun(db);
    // Only failures that are in no source's record. One stops mattering once a
    // later sync got as far as a source.
    let { lastError } = sync;
    if (lastError) {
      const recorded = await lastRunAt(db);
      if (recorded && recorded > sync.lastErrorAt) lastError = null;
    }
    return { running: sync.running || run !== null, run, lastError };
  };

  app.get('/api/sync', async (req, res) => {
    res.set('cache-control', 'no-store').json(await syncState());
  });

  app.post('/api/sync', async (req, res) => {
    // A sync may also have been started from the command line.
    const { running } = await syncState();
    if (running || !sync.start()) return res.status(409).json({ error: 'A sync is already running.' });
    res.status(202).json({ running: true });
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/api', (req, res) => res.status(404).json({ error: 'no such address' }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    console.error(err.message);
    res.status(503).json({ error: explain(err) || 'Something went wrong: ' + err.message });
  });
  return app;
}

module.exports = { createApp };
