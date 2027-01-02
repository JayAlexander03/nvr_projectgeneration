// Pages and data API.
'use strict';

const path = require('node:path');
const express = require('express');
const { explain } = require('./db');
const { readHealth, currentRun, isMadeGood } = require('./health');
const { shrunkIn } = require('./sync/stage');
const { STEPS } = require('./sync/steps');
const { readSetup, readPlace, readClaim } = require('./explorer');
const { createTiles } = require('./tiles');
const geophysics = require('./geophysics');
const { createCommodities } = require('./scores');
const { readPrices } = require('./prices');
const { createCompanies } = require('./companies/companies');
const { readFalling } = require('./falling-open');
const { createArcgisClient } = require('./arcgis');
const { createCells } = require('./cells');
const { readEvidenceRules, saveEvidenceRules, readNear, readBest, readBlock, rankedGround } = require('./ranked');
const { readGroups, readGroup, readOperation, readTownships, readLocated, readClaimPlace, readParty } = require('./staking');
const { readLargest } = require('./past');
const { readWaste } = require('./waste');
const { createCandidates } = require('./candidates');
const { find } = require('./find');
const { exportCandidate } = require('./export');
const { createRules } = require('./rules-page');
const { readActivity, exportActivity, readRow, setAlertFiled, noteLook, newCount } = require('./activity');
const { findNames } = require('./namings');
const { createAppState } = require('./app-state');
const { stepsDue, withFollowers } = require('./weekly-start');
const { keep } = require('./kept');

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const UNREADABLE = 'What was sent holds a character that cannot be read.';

const MAPLIBRE = path.dirname(require.resolve('maplibre-gl/package.json'));

// `tileDb` is the pool the map tiles are built on, kept apart from `db` so a
// map full of tiles cannot hold up the pages. `readDb`: for what only reads, with a time limit. `onError` is told of an error nobody expected.
// `mapArcgis` reads a map address the owner adds on the Rules page, once.
// `arcgis` is asked for one thing only: the 40-acre cells of a township the geologist outlines in for the first time.
function createApp({ db, sync, tileDb = db, readDb = db, onError = () => {}, overlayDir = geophysics.DIR, arcgis = createArcgisClient({ retries: 1, timeoutMs: 25000 }),
  mapArcgis = createArcgisClient({ retries: 6, retryDelayMs: 300, timeoutMs: 25000, retryNotFound: true, followRedirects: false }) }) {
  const app = express();
  const tiles = createTiles(tileDb);
  const companies = createCompanies(db);
  const commodities = createCommodities(db);
  const cells = createCells(db, arcgis);
  const candidates = createCandidates(db);
  const appState = createAppState(db);
  const rules = createRules(db, { sync, arcgis: mapArcgis });
  app.disable('x-powered-by');

  // The app has no login, so it answers only to this PC's own address, and
  // changes nothing unless the request comes from its own pages. Another
  // website open in the browser cannot send the custom header.
  app.use((req, res, next) => {
    // No other website may show the app inside its own page, where a click could be led astray.
    res.set({ 'content-security-policy': "frame-ancestors 'none'", 'x-content-type-options': 'nosniff' });
    if (!LOCAL_HOST.test(req.headers.host || '')) return res.status(403).json({ error: 'local use only' });
    if (!['GET', 'HEAD'].includes(req.method) && req.get('x-nvr-app') !== '1') {
      return res.status(403).json({ error: 'not sent by the app' });
    }
    // The database takes no zero character.
    if (/%00/.test(req.originalUrl)) return res.status(400).json({ error: UNREADABLE });
    next();
  });

  app.get('/', (req, res) => res.redirect('/explorer.html'));

  // ------------------------------------------------------------- Explorer

  app.get('/tiles/:layer/:z/:x/:y.pbf', async (req, res) => {
    const [z, x, y] = [req.params.z, req.params.x, req.params.y].map((n) => (/^\d{1,8}$/.test(n) ? Number(n) : NaN));
    const tile = await tiles.get(req.params.layer, z, x, y, () => !req.destroyed, typeof req.query.v === 'string' ? req.query.v : null);
    if (tile === null) return res.status(404).json({ error: 'no such tile' });
    // Data changes once a week; a short life keeps panning quick.
    res.set('cache-control', 'private, max-age=120');
    if (tile.length === 0) return res.status(204).end();
    res.type('application/vnd.mapbox-vector-tile').send(tile);
  });

  app.get('/api/explorer', async (req, res) => {
    res.set('cache-control', 'no-store').json({ ...await readSetup(readDb), overlays: await geophysics.readOverlays(overlayDir) });
  });

  // Geophysics overlays: pictures made once on this PC. A new set gets a new folder, so a browser may keep them.
  app.use('/overlays', express.static(path.join(overlayDir, 'tiles'), { immutable: true, maxAge: '30d', index: false }));
  app.use('/overlays', (req, res) => res.status(404).json({ error: 'no such picture' }));

  app.get('/api/explorer/place', async (req, res) => {
    const lon = Number(req.query.lon);
    const lat = Number(req.query.lat);
    if (!(Math.abs(lon) <= 180) || !(Math.abs(lat) <= 90) || req.query.lon === '' || req.query.lat === '') {
      return res.status(400).json({ error: 'lon and lat are needed' });
    }
    res.set('cache-control', 'no-store').json(await readPlace(readDb, lon, lat, /^\d{1,9}$/.test(req.query.sample ?? '') ? Number(req.query.sample) : null, req.query.part === 'quarter' ? 'quarter' : 'section'));
  });

  // The search box. ?lon= and &lat=: the middle of the map, as the nearest of equals comes first.
  app.get('/api/explorer/find', async (req, res) => {
    const at = (name, most) => (Math.abs(Number(req.query[name])) <= most ? Number(req.query[name]) : 0);
    res.set('cache-control', 'no-store').json(await find(readDb, typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '', at('lon', 180), at('lat', 90)));
  });

  app.get('/api/explorer/claims/:serial', async (req, res) => {
    const claim = await readClaim(readDb, req.params.serial.toUpperCase());
    if (!claim) return res.status(404).json({ error: 'no claim with that serial number' });
    res.set('cache-control', 'no-store').json(claim);
  });

  // These read hundreds of thousands of claims: kept until a sync or an edit, each by the choices in its address.
  const NARROWING = ['type', 'tier', 'company', 'name'];
  const kept = (name, choices, read, { query }, res = null) => keep(readDb, name + ' ' + JSON.stringify(choices.map((choice) => query[choice] ?? null)),
    () => read(readDb, query), { isHeavy: true, isWanted: () => !res?.destroyed });
  // What takes longest, read once the app is up: the first page then finds it ready. Where it cannot be, the page tries again and says why.
  app.warmUp = () => Promise.allSettled([rankedGround(readDb), kept('entered', ['days', ...NARROWING], readTownships, { query: { days: '90' } }), companies.stakers(), commodities.list()]);

  // Recent staking: the groups of one period (?days=90), one of them in full, and a Notice or Plan of Operations.
  app.get('/api/explorer/staking', async (req, res) => {
    res.set('cache-control', 'no-store').json(await kept('staking', ['days'], readGroups, req, res));
  });

  app.get('/api/explorer/staking/:id', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readGroup(readDb, /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : NaN));
  });

  // The claims entered before the newest step of so many days, by township and step: ?days=90, narrowed by &type=, &tier=, &company= or &name=.
  app.get('/api/explorer/entered', async (req, res) => {
    res.set('cache-control', 'no-store').json(await kept('entered', ['days', ...NARROWING], readTownships, req, res));
  });

  // The claims located in some years and still active: ?year=2012 (the last year) &span=5 (how many), narrowed the same way.
  app.get('/api/explorer/located', async (req, res) => {
    res.set('cache-control', 'no-store').json(await kept('located', ['year', 'span', ...NARROWING], readLocated, req, res));
  });

  // A place on a claim, for the report on its section.
  app.get('/api/explorer/located/:serial', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readClaimPlace(readDb, req.params.serial));
  });

  // Closed or overdue claims per township: ?list=closed|overdue&when=recent|alt|all, narrowed by &type= and &tier=.
  app.get('/api/explorer/falling', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readFalling(readDb, req.query));
  });

  // The evidence near claims entered lately, by township, the best blocks in view, and the block of evidence a section lies in: see src/ranked.js.
  app.get('/api/explorer/near', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readNear(readDb, req.query));
  });

  app.get('/api/explorer/best', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readBest(readDb, req.query));
  });

  app.get('/api/explorer/block', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readBlock(readDb, req.query));
  });

  // The cases that name a company or claimant, and the claims it holds under another leader: ?company=12 or ?name=...
  app.get('/api/explorer/party', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readParty(readDb, req.query));
  });

  app.get('/api/explorer/operations/:serial', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readOperation(readDb, req.params.serial.toUpperCase()));
  });

  // The largest holders of closed claims in view: ?years=10&box=west,south,east,north (years 0 is all).
  app.get('/api/explorer/past', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readLargest(readDb, req.query));
  });

  // The largest piles of mine waste in view: ?box=west,south,east,north&metal=1, narrowed by &kind=, &least= and &near=; &all=1 also those not on open ground.
  app.get('/api/explorer/waste', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readWaste(readDb, req.query));
  });

  // The map library, from node_modules: nothing is fetched from outside. The browser asks each time whether it changed: its address has no version.
  app.use('/vendor/maplibre-gl', express.static(path.join(MAPLIBRE, 'dist')));

  // A page that became a view of the Explorer: old links open the same thing there. A browser keeps the place after the #.
  const moved = (page, colour, rest) => app.get(page, (req, res) => {
    const kept = new URLSearchParams({ colour });
    const one = (name) => (typeof req.query[name] === 'string' ? req.query[name] : '');
    const type = ['mill site', 'tunnel site'].includes(one('type')) ? 'site' : one('type');
    for (const [name, value] of Object.entries({ type, tier: one('tier'), ...rest(one) })) if (value) kept.set(name, value);
    res.redirect('/explorer.html?' + kept);
  });
  moved('/falling-open.html', 'falling', (one) => ({ list: one('list') || 'closed', when: one('when') || 'recent', free: one('ground') === 'open' ? '1' : '', commodity: one('rank') === 'claims' ? '' : one('rank') }));
  app.get('/alerts.html', (req, res) => res.redirect('/activity.html'));

  // ------------------------------------------------------------ Companies

  const body = express.json({ limit: '20kb' });
  const whole = (value) => (/^\d{1,9}$/.test(value) ? Number(value) : NaN);

  app.get('/api/companies', async (req, res) => {
    res.set('cache-control', 'no-store').json(await companies.stakers());
  });

  // The profile of one staker: a company (?company=12) or a claimant name linked to none (?name=...).
  app.get('/api/companies/staker', async (req, res) => {
    const { company, name } = req.query;
    const found = typeof company === 'string'
      ? (Number.isNaN(whole(company)) ? null : await companies.company(whole(company)))
      : typeof name === 'string' && name.length <= 300 && !name.includes('\0') ? await companies.name(name) : null;
    if (!found) return res.status(404).json({ error: 'No company or claimant like that. It may have been tagged or deleted since.' });
    res.set('cache-control', 'no-store').json(found);
  });

  // The claims of one staking, for the row that unfolds on that page.
  app.get('/api/companies/staking/:id', async (req, res) => {
    const claims = Number.isNaN(whole(req.params.id)) ? null : await companies.stakingClaims(whole(req.params.id));
    if (!claims) return res.status(404).json({ error: 'There is no staking like that. A sync may have grouped it anew: load the page again.' });
    res.set('cache-control', 'no-store').json({ claims });
  });

  app.post('/api/companies', body, async (req, res) => {
    res.status(201).json(await companies.addCompany(req.body));
  });

  app.put('/api/companies/:id', body, async (req, res) => {
    res.json(await companies.saveCompany(whole(req.params.id), req.body));
  });

  app.delete('/api/companies/:id', async (req, res) => {
    res.json(await companies.deleteCompany(whole(req.params.id)));
  });

  app.put('/api/claimants/company', body, async (req, res) => {
    res.json(await companies.tagName(req.body));
  });

  // Names the owner gives to claims no listing names: picked from ?q=, given on the Activity page, undone there or under Companies.
  app.get('/api/claimants', async (req, res) => {
    res.set('cache-control', 'no-store').json({ names: await findNames(readDb, req.query.q) });
  });

  app.get('/api/namings', async (req, res) => {
    res.set('cache-control', 'no-store').json({ namings: await companies.namings() });
  });

  app.post('/api/namings', body, async (req, res) => {
    res.status(201).json(await companies.nameClaims(req.body));
  });

  app.delete('/api/namings/:id', async (req, res) => {
    res.json(await companies.undoNaming(whole(req.params.id)));
  });

  // ---------------------------------------------------------- Commodities

  app.get('/api/commodities', async (req, res) => {
    res.set('cache-control', 'no-store').json(await commodities.list());
  });

  app.put('/api/commodities/order', body, async (req, res) => {
    res.json(await commodities.reorder(req.body));
  });

  app.get('/api/prices', async (req, res) => {
    res.json(await readPrices(readDb));
  });

  app.post('/api/commodities', body, async (req, res) => {
    res.status(201).json(await commodities.add(req.body));
  });

  app.delete('/api/commodities/:code', async (req, res) => {
    res.json(await commodities.remove(req.params.code));
  });

  app.put('/api/commodities/:code', body, async (req, res) => {
    res.json(await commodities.save(req.params.code, req.body));
  });

  // ----------------------------------------------------------- Candidates

  const outline = express.json({ limit: '200kb' }); // up to a thousand cell numbers

  // The 40-acre cells of the townships at a place, under a closed claim or of a candidate.
  // Not a GET: it may copy a township from BLM and store it.
  app.post('/api/cells', body, async (req, res) => {
    res.set('cache-control', 'no-store').json(await cells.open(req.body));
  });

  app.get('/api/candidates', async (req, res) => {
    res.set('cache-control', 'no-store').json(await candidates.list());
  });

  app.get('/api/candidates/shapes', async (req, res) => {
    res.set('cache-control', 'no-store').json(await candidates.shapes());
  });

  app.get('/api/candidates/:id', async (req, res) => {
    res.set('cache-control', 'no-store').json(await candidates.read(whole(req.params.id)));
  });

  app.post('/api/candidates', outline, async (req, res) => {
    res.status(201).json(await candidates.create(req.body));
  });

  app.put('/api/candidates/:id', outline, async (req, res) => {
    res.json(await candidates.save(whole(req.params.id), req.body));
  });

  app.delete('/api/candidates/:id', async (req, res) => {
    res.json(await candidates.remove(whole(req.params.id)));
  });

  app.post('/api/candidates/:id/comments', body, async (req, res) => {
    res.status(201).json(await candidates.comment(whole(req.params.id), req.body));
  });

  // The outline as a file: geojson, kml or zip (a Shapefile).
  app.get('/api/candidates/:id/export.:format', async (req, res) => {
    const file = await exportCandidate(readDb, whole(req.params.id), req.params.format);
    res.set('cache-control', 'no-store').attachment(file.name).type(file.type).send(file.data);
  });

  // ---------------------------------------------------------------- Rules

  app.get('/api/rules', async (req, res) => {
    res.set('cache-control', 'no-store').json(await rules.list());
  });

  // What counts as evidence for ranked ground. Saving works the ranks out again, which takes a short while.
  app.get('/api/rules/evidence', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readEvidenceRules(readDb));
  });

  app.put('/api/rules/evidence', body, async (req, res) => {
    res.json(await saveEvidenceRules(db, req.body));
  });

  app.get('/api/rules/find', async (req, res) => {
    res.set('cache-control', 'no-store').json(await rules.find(req.query.q));
  });

  const settings = express.json({ limit: '200kb' });
  app.post('/api/rules/preview', settings, async (req, res) => {
    res.json(await rules.preview(req.body));
  });

  // Saves the settings; the land and the ranked ground follow in a sync of their own.
  app.post('/api/rules', settings, async (req, res) => {
    res.status(202).json(await rules.save(req.body));
  });

  app.post('/api/rules/undo/:id', async (req, res) => {
    res.status(202).json(await rules.undo(whole(req.params.id)));
  });

  // An own area from a file, sent as it is with its name in the address; or from a map address, read this once.
  app.post('/api/rules/areas/file', express.raw({ type: () => true, limit: '40mb' }), async (req, res) => {
    res.status(201).json(await rules.addFile(req.query, req.body));
  });

  app.post('/api/rules/areas/address', body, async (req, res) => {
    res.status(201).json(await rules.addAddress(req.body));
  });

  app.post('/api/rules/areas/:id/read', async (req, res) => {
    res.json(await rules.readAgain(whole(req.params.id)));
  });

  app.delete('/api/rules/areas/:id', async (req, res) => {
    res.status(202).json(await rules.removeArea(whole(req.params.id)));
  });

  // ------------------------------------------------------------- Activity

  app.get('/api/activity', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readActivity(readDb, req.query));
  });

  // The number beside "Activity" in the bar of every page.
  app.get('/api/activity/count', async (req, res) => {
    res.set('cache-control', 'no-store').json({ fresh: await newCount(readDb) });
  });

  app.get('/api/activity.csv', async (req, res) => {
    const file = await exportActivity(readDb, req.query);
    res.set({ 'cache-control': 'no-store', 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="' + file.name + '"' }).send(file.body);
  });

  app.post('/api/activity/look', body, async (req, res) => {
    res.json(await noteLook(db, req.body));
  });

  // What a row unfolds to.
  app.get('/api/activity/:id', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readRow(readDb, whole(req.params.id)));
  });

  for (const [word, filed] of [['file', true], ['restore', false]]) {
    // The alerts about candidates, above the table.
    app.post('/api/activity/candidates/:id/' + word, async (req, res) => {
      res.json(await setAlertFiled(db, whole(req.params.id), filed));
    });
  }

  // ---------------------------------------------------------- Data health

  app.get('/api/health', async (req, res) => {
    res.set('cache-control', 'no-store').json(await readHealth(readDb));
  });

  const syncState = async () => {
    const run = await currentRun(db);
    // Only failures that are in no source's record. One stops mattering once a later sync has made it good.
    const lastError = sync.lastError && !(await isMadeGood(db, sync.lastErrorAt)) ? sync.lastError : null;
    return { running: sync.running || run !== null, run, lastError, ...sync.place };
  };

  app.get('/api/sync', async (req, res) => {
    res.set('cache-control', 'no-store').json(await syncState());
  });

  // For the bar of every page: see src/app-state.js.
  app.get('/api/state', async (req, res) => {
    res.set('cache-control', 'no-store').json(await appState({ syncError: (await syncState()).lastError }));
  });

  // Reads what is due or failed, with what rests on it; { all: true } reads everything again.
  app.post('/api/sync', body, async (req, res) => {
    // A sync may also have been started from the command line.
    const { running } = await syncState();
    const all = req.body?.all === true;
    const steps = running || all ? [] : await stepsDue(db, { asked: true });
    if (!running && !all && steps.length === 0) return res.json({ running: false, nothing: true });
    if (running || !(all ? sync.start() : sync.start(steps, { byItself: true }))) return res.status(409).json({ error: 'A sync is already running.' });
    res.status(202).json({ running: true });
  });

  // A source that stopped for having far fewer records than before, looked up by the owner and taken over, with all that rests on it.
  // `now`: the number the page showed. One that has fewer still when it is read stops again.
  app.post('/api/sync/accept', body, async (req, res) => {
    const { source, now } = req.body ?? {};
    const name = Object.keys(STEPS).find((step) => STEPS[step].source === source);
    const last = name && (await db.query('SELECT status, message FROM meta.sync_run WHERE source_code = $1 ORDER BY id DESC LIMIT 1', [source])).rows[0];
    const shrunk = last?.status === 'failed' ? shrunkIn(last.message) : null;
    if (!shrunk || shrunk.now !== now) return res.status(409).json({ error: 'That source is no longer as the page showed it. Load the page again.' });
    if ((await syncState()).running || !sync.start(withFollowers([name]), { byItself: true, accept: { source, now } })) return res.status(409).json({ error: 'A sync is already running.' });
    res.status(202).json({ running: true });
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/api', (req, res) => res.status(404).json({ error: 'no such address' }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    // Refusals the page shows as they are: a wrong value, a company that is gone, a sync in the way.
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: err.type ? 'What was sent could not be read.' : err.message, ...(err.staker ? { staker: true } : {}), ...(err.cells ? { cells: err.cells } : {}) });
    }
    if (['22021', '22P05'].includes(err.code)) return res.status(400).json({ error: UNREADABLE }); // a zero character in the body
    console.error(err.message);
    const known = explain(err);
    if (!known) onError(err, req);
    res.status(known ? 503 : 500).json({ error: known || 'Something went wrong: ' + err.message });
  });
  return app;
}

module.exports = { createApp };
