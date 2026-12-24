const map = L.map('map').setView([39.5, -117], 5);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: 'OpenStreetMap' }).addTo(map);
const claimLayer = L.geoJSON(null, { style: { color: '#b00020', weight: 1, fillOpacity: 0.15 } }).addTo(map);
const mrdsLayer = L.geoJSON(null, { pointToLayer: function(f, latlng) { return L.circleMarker(latlng, { radius: 4, color: '#1a73e8', fillOpacity: 0.8 }); } }).addTo(map);
const plssLayer = L.geoJSON(null, { style: { color: '#666', weight: 0.5, fillOpacity: 0 } }).addTo(map);
var selectedPlss = null; var selectedScore = 0;
function $(id) { return document.getElementById(id); }
var stateSel = $('state'); var commodityIn = $('commodity'); var plssIn = $('plss');
var loadBtn = $('load'); var plssBtn = $('plssBtn'); var scoreBtn = $('scoreBtn'); var watchBtn = $('watchlist');
var status = $('status'); var panel = $('panel'); var form = $('candidate-form'); var scoreEl = $('score');
function setStatus(msg) { status.textContent = msg; }
function bbox() { var b = map.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; }
function qs(extra) { var p = new URLSearchParams(); p.set('bbox', bbox().join(',')); if (stateSel.value) p.set('state', stateSel.value); if (extra) for (var k in extra) p.set(k, extra[k]); return p.toString(); }
async function loadClaims() {
  setStatus('Loading claims…');
  try { var data = await fetch('/api/claims?' + qs()).then(function(r){return r.json();}); claimLayer.clearLayers(); if (data.features) claimLayer.addData(data.features); setStatus((data.features ? data.features.length : 0) + ' claims'); }
  catch (e) { setStatus('claims error: ' + e.message); }
}
async function loadMrds() {
  setStatus('Loading MRDS…');
  try { var data = await fetch('/api/mrds?' + qs({ commodity: commodityIn.value })).then(function(r){return r.json();}); mrdsLayer.clearLayers(); if (data.features) mrdsLayer.addData(data.features); }
  catch (e) { setStatus(e.message); }
}
async function loadPlss() {
  setStatus('Loading PLSS grid…');
  try { var data = await fetch('/api/plss?' + qs()).then(function(r){return r.json();}); plssLayer.clearLayers(); if (data.features) plssLayer.addData(data.features); setStatus((data.features ? data.features.length : 0) + ' PLSS sections'); }
  catch (e) { setStatus('plss error: ' + e.message); }
}
function loadLayers() { loadClaims(); loadMrds(); }
loadBtn.onclick = loadLayers; plssBtn.onclick = loadPlss; scoreBtn.onclick = async function() {
  setStatus('Scoring area…'); try { var data = await fetch('/api/score?' + qs({ commodity: commodityIn.value })).then(function(r){return r.json();}); selectedScore = data.score; scoreEl.textContent = selectedScore + ' (claims: ' + data.claims + ', MRDS: ' + data.mrds + ', critical: ' + data.critical + ')'; setStatus('scored'); } catch (e) { setStatus('score error: ' + e.message); } };
map.on('moveend', function() { if (map.getZoom() >= 7) loadLayers(); });
watchBtn.onclick = async function() { var rows = await fetch('/api/watchlist').then(function(r){return r.json();}); var items = rows.map(function(r) { return r.discovered_at.slice(0,10) + ' ' + r.serial_number + ' ' + (r.claim_name||'') + ' ' + (r.claimant||'') + ' ' + (r.state||''); }); var box = document.createElement('div'); box.className = 'listing'; box.innerHTML = '<strong>Watchlist</strong><br>' + items.join('<br>') + "<button class='secondary'>close</button>"; box.querySelector('button').onclick = function() { box.remove(); }; document.body.appendChild(box); };
map.on('click', function(e) { plssIn.value = e.latlng.lat.toFixed(4) + ',' + e.latlng.lng.toFixed(4); selectedPlss = plssIn.value; $('panel').classList.remove('hidden'); });
form.onsubmit = async function(ev) {
  ev.preventDefault(); var fd = new FormData(form);
  var geojson = { type: 'Feature', geometry: { type: 'Point', coordinates: [Number(plssIn.value.split(',')[1]), Number(plssIn.value.split(',')[0])] }, properties: {} };
  await fetch('/api/candidates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: fd.get('name'), state: stateSel.value, plss: plssIn.value, commodity: fd.get('commodity'), score: selectedScore, geojson: geojson }) });
  form.reset(); scoreEl.textContent = '—'; selectedScore = 0; $('panel').classList.add('hidden'); setStatus('Candidate saved.'); };
$('close-panel').onclick = function() { $('panel').classList.add('hidden'); };