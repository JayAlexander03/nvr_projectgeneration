const express = require('express');
const { Database } = require('node:sqlite');
const fetch = require('node-fetch');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DB = new Database(path.join(__dirname, 'data.sqlite'));
DB.exec('PRAGMA journal_mode = WAL');

DB.exec(`CREATE TABLE IF NOT EXISTS candidates (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, state TEXT, plss TEXT, commodity TEXT, score REAL, status TEXT DEFAULT 'candidate', geojson TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
DB.exec(`CREATE TABLE IF NOT EXISTS watchlist (id INTEGER PRIMARY KEY AUTOINCREMENT, serial_number TEXT UNIQUE, claim_name TEXT, claimant TEXT, state TEXT, latitude REAL, longitude REAL, discovered_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
DB.exec(`CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)`);
DB.prepare("INSERT OR IGNORE INTO config(key,value) VALUES ('w_commodity','0.4')").run();
DB.prepare("INSERT OR IGNORE INTO config(key,value) VALUES ('w_mrds','0.3')").run();
DB.prepare("INSERT OR IGNORE INTO config(key,value) VALUES ('w_proximity','0.2')").run();
DB.prepare("INSERT OR IGNORE INTO config(key,value) VALUES ('w_openness','0.1')").run();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const BLM_BASE = 'https://nlsdbpubgis.blm.gov/arcgis/rest/services/Mining_Claims/MiningClaims/MapServer/0/query';
const MRDS_BASE = 'https://energy.usgs.gov/arcgis/rest/services/Hosted/Mineral_Resource_Data_System/FeatureServer/0/query';
const PLSS_BASE = 'https://gis.blm.gov/arcgis/rest/services/Cadastral/BLM_Natl_PLSS_CadNSDI_NAD83/MapServer/2/query';

const CRITICAL = new Set(['lithium','cobalt','nickel','copper','rare earth','graphite','manganese','titanium','vanadium','gallium','germanium','antimony','barite','beryllium','cesium','chromium','fluorite','hafnium','helium','indium','niobium','potash','rhenium','rubidium','scandium','tantalum','tellurium','tin','uranium','zirconium']);

function cfg(key) {
  var row = DB.prepare('SELECT value FROM config WHERE key = ?').get(key);
  return row ? Number(row.value) : 0;
}

async function arcgis(base, params) {
  var p = new URLSearchParams();
  for (var k in params) p.set(k, params[k]);
  p.set('f', 'geojson');
  p.set('resultRecordCount', '2000');
  var res = await fetch(base + '?' + p.toString());
  return res.json();
}

app.get('/api/claims', async (req, res) => {
  var bbox = req.query.bbox ? req.query.bbox.split(',').map(Number) : null;
  var state = req.query.state || null;
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  try { var data = await arcgis(BLM_BASE, { where: state ? "STATE = '" + state + "'" : '1=1', geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, outFields: '*' }); res.json(data); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/mrds', async (req, res) => {
  var bbox = req.query.bbox ? req.query.bbox.split(',').map(Number) : null;
  var commodity = req.query.commodity || null;
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  try { var data = await arcgis(MRDS_BASE, { where: commodity ? "commodity LIKE '%" + commodity + "%'" : '1=1', geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, outFields: '*' }); res.json(data); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/plss', async (req, res) => {
  var bbox = req.query.bbox ? req.query.bbox.split(',').map(Number) : null;
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  try { var data = await arcgis(PLSS_BASE, { where: '1=1', geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, outFields: 'PLSSID,STATE' }); res.json(data); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

function critScore(commodity) { return CRITICAL.has((commodity||'').toLowerCase()) ? 1 : 0; }

app.get('/api/score', async (req, res) => {
  var bbox = req.query.bbox ? req.query.bbox.split(',').map(Number) : null;
  var commodity = req.query.commodity || '';
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  try {
    var claims = await arcgis(BLM_BASE, { where: '1=1', geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, outFields: '*' });
    var mrds = await arcgis(MRDS_BASE, { where: commodity ? "commodity LIKE '%" + commodity + "%'" : '1=1', geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, outFields: '*' });
    var cClaims = claims.features ? claims.features.length : 0;
    var cMrds = mrds.features ? mrds.features.length : 0;
    var score = cfg('w_commodity') * critScore(commodity) + cfg('w_mrds') * Math.min(cMrds / 10, 1) + cfg('w_proximity') * Math.min(cClaims / 50, 1) + cfg('w_openness') * 1;
    res.json({ score: Math.round(score * 100) / 100, claims: cClaims, mrds: cMrds, critical: critScore(commodity) });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/candidates', (req, res) => {
  var rows = DB.prepare('SELECT * FROM candidates ORDER BY created_at DESC').all();
  res.json(rows);
});
app.post('/api/candidates', (req, res) => {
  var { name, state, plss, commodity, score, geojson } = req.body;
  var info = DB.prepare('INSERT INTO candidates(name,state,plss,commodity,score,geojson) VALUES(?,?,?,?,?,?)').run(name, state, plss, commodity, score, JSON.stringify(geojson));
  res.json({ id: info.lastInsertRowid });
});
app.patch('/api/candidates/:id', (req, res) => {
  var { status } = req.body;
  DB.prepare('UPDATE candidates SET status=? WHERE id=?').run(status, req.params.id);
  res.json({ ok: true });
});

app.get('/api/watchlist', (req, res) => {
  var rows = DB.prepare('SELECT * FROM watchlist ORDER BY discovered_at DESC LIMIT 200').all();
  res.json(rows);
});

app.listen(PORT, () => console.log('server listening on http://localhost:' + PORT));