const { Database } = require('node:sqlite');
const fetch = require('node-fetch');
const path = require('path');

const DB = new Database(path.join(__dirname, 'data.sqlite'));
const BLM_BASE = 'https://nlsdbpubgis.blm.gov/arcgis/rest/services/Mining_Claims/MiningClaims/MapServer/0/query';

const STATES = process.env.STATES ? process.env.STATES.split(',') : ['NEVADA','ARIZONA','UTAH','CALIFORNIA','IDAHO','OREGON','MONTANA','WYOMING','COLORADO','NEW MEXICO'];

async function arcgisWhere(where) {
  var p = new URLSearchParams();
  p.set('where', where);
  p.set('outFields', 'CSE_NAME,CSE_NO,STATE,CASE_TYPE,DISPOSITION,LATITUDE,LONGITUDE');
  p.set('f', 'geojson');
  p.set('resultRecordCount', '2000');
  var res = await fetch(BLM_BASE + '?' + p.toString());
  return res.json();
}

async function run() {
  var inserted = 0;
  for (var s of STATES) {
    var data = await arcgisWhere("STATE = '" + s + "' AND DISPOSITION = 'Not Closed'");
    var feats = data.features || [];
    console.log(s + ': ' + feats.length + ' open claims');
    for (var f of feats) {
      var a = f.properties || {};
      var serial = a.CSE_NO || a.CSE_NAME;
      if (!serial) continue;
      var existing = DB.prepare('SELECT id FROM watchlist WHERE serial_number = ?').get(serial);
      if (existing) continue;
      var lat = a.LATITUDE || null;
      var lng = a.LONGITUDE || null;
      if (f.geometry && f.geometry.coordinates) { lng = f.geometry.coordinates[0]; lat = f.geometry.coordinates[1]; }
      DB.prepare('INSERT OR IGNORE INTO watchlist(serial_number, claim_name, claimant, state, latitude, longitude) VALUES(?,?,?,?,?,?)').run(serial, a.CSE_NAME || null, null, s, lat, lng);
      inserted++;
    }
  }
  console.log('inserted ' + inserted + ' new claims into watchlist');
  DB.close();
}
run().catch(e => { console.error(e); process.exit(1); });