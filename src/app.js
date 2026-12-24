// Pages and data API.
'use strict';

const path = require('node:path');
const express = require('express');
const { explain } = require('./db');
const { readHealth, currentRun, lastRunAt } = require('./health');
const { readSetup, readPlace, readClaim, findClaims } = require('./explorer');
const { createTiles } = require('./tiles');

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const MAPLIBRE = path.dirname(require.resolve('maplibre-gl/package.json'));

// `tileDb` is the pool the map tiles are built on, kept apart from `db` so a
// map full of tiles cannot hold up the pages.
function createApp({ db, sync, tileDb = db }) {
  const app = express();
  const tiles = createTiles(tileDb);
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

  app.get('/', (req, res) => res.redirect('/explorer.html'));

  // ------------------------------------------------------------- Explorer

  app.get('/tiles/:layer/:z/:x/:y.pbf', async (req, res) => {
    const [z, x, y] = [req.params.z, req.params.x, req.params.y].map((n) => (/^\d{1,8}$/.test(n) ? Number(n) : NaN));
    const tile = await tiles.get(req.params.layer, z, x, y, () => !req.destroyed);
    if (tile === null) return res.status(404).json({ error: 'no such tile' });
    // Data changes once a week; a short life keeps panning quick.
    res.set('cache-control', 'private, max-age=120');
    if (tile.length === 0) return res.status(204).end();
    res.type('application/vnd.mapbox-vector-tile').send(tile);
  });

  app.get('/api/explorer', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readSetup(db));
  });

  app.get('/api/explorer/place', async (req, res) => {
    const lon = Number(req.query.lon);
    const lat = Number(req.query.lat);
    if (!(Math.abs(lon) <= 180) || !(Math.abs(lat) <= 90) || req.query.lon === '' || req.query.lat === '') {
      return res.status(400).json({ error: 'lon and lat are needed' });
    }
    res.set('cache-control', 'no-store').json(await readPlace(db, lon, lat));
  });

  app.get('/api/explorer/claims', async (req, res) => {
    res.set('cache-control', 'no-store').json(await findClaims(db, typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : ''));
  });

  app.get('/api/explorer/claims/:serial', async (req, res) => {
    const claim = await readClaim(db, req.params.serial.toUpperCase());
    if (!claim) return res.status(404).json({ error: 'no claim with that serial number' });
    res.set('cache-control', 'no-store').json(claim);
  });

  // The map library, from node_modules: nothing is fetched from outside.
  app.use('/vendor/maplibre-gl', express.static(path.join(MAPLIBRE, 'dist'), { immutable: true, maxAge: '7d' }));

  // ---------------------------------------------------------- Data health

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
