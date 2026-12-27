// The Falling open map: claims BLM has closed, and active claims whose payment
// is overdue, per township. Everything comes from this PC's database; only the
// background is OpenStreetMap.
import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const count = (n) => number.format(n);
const date = (iso) => (iso ? dateFormat.format(new Date(iso + 'T00:00:00Z')) : '');
const plural = (n, one, many = one + 's') => count(n) + ' ' + (n === 1 ? one : many);

// Source text is always set as text, never as markup.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

async function ask(url) {
  let response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error('The app is not answering. Start it with: npm start');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'The app answered with an error (' + response.status + ').');
  return body;
}

const TIERS = { large: 'Large tracked company', tracked: 'Tracked company', untracked: 'Untracked', private: 'Private Individuals', none: 'No holder known' };
const GROUND = {
  open: ['Likely open', 'No active claim is recorded on the quarter sections this claim was mapped on. Land status is not checked here.'],
  partly: ['Active claims on part', 'Active claims are recorded on part of the quarter sections this claim was mapped on.'],
  claimed: ['Active claims on it', 'Active claims are recorded on all the quarter sections this claim was mapped on.'],
  unknown: ['No shape', 'BLM gave this claim no shape, so it cannot be compared with the active claims.'],
};
const HEAT = ['#fdd49e', '#fc8d59', '#e34a33', '#b30000', '#67000d'];
const STEPS = [1, 5, 20, 50, 200];
const SOURCE = 'claim-townships'; // every township that holds an open or a closed claim
const span = (days) => (days === 365 ? 'the last 12 months' : 'the last ' + days + ' days');

let setup = null;
let map = null;
let mapReady = false;
let latest = null; // the answer on show
let asked = 0;
let painted = []; // township ids that carry a count on the map
let chosen = null; // the township in the report
let askedTownship = 0;
let opener = null; // what had the keyboard when the report opened

// What is asked for; kept in the page's address so that a view can be linked.
const filters = { list: 'closed', when: 'recent', ground: false, tier: '', type: '', state: '', rank: '' };

function readAddress() {
  const q = new URLSearchParams(location.search);
  if (['closed', 'overdue'].includes(q.get('list'))) filters.list = q.get('list');
  if (['recent', 'alt', 'all'].includes(q.get('when'))) filters.when = q.get('when');
  filters.ground = q.get('ground') === 'open';
  if (q.get('tier') in TIERS && q.get('tier') !== 'none') filters.tier = q.get('tier');
  if (setup.types.includes(q.get('type'))) filters.type = q.get('type');
  if (setup.states.includes(q.get('state'))) filters.state = q.get('state');
  filters.rank = q.get('rank') === 'claims' || setup.commodities.some((c) => c.code === q.get('rank')) ? q.get('rank') : setup.commodities[0]?.code ?? 'claims';
}

// Only the choices of the list on show are sent.
function query() {
  const q = new URLSearchParams();
  if (filters.list !== 'closed') q.set('list', filters.list);
  if (filters.list === 'closed') {
    if (filters.when !== 'recent') q.set('when', filters.when);
    if (filters.ground) q.set('ground', 'open');
  } else if (filters.tier) q.set('tier', filters.tier);
  if (filters.type) q.set('type', filters.type);
  if (filters.state) q.set('state', filters.state);
  if (filters.rank !== (setup.commodities[0]?.code ?? 'claims')) q.set('rank', filters.rank);
  return q.toString();
}

function problem(message) {
  $('map-problem').textContent = message;
  $('map-problem').hidden = false;
}

// ------------------------------------------------------------------ map

function buildStyle() {
  const tiles = (name) => [location.origin + '/tiles/' + name + '/{z}/{x}/{y}.pbf'];
  const n = ['coalesce', ['feature-state', 'n'], 0];
  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
      // Served to zoom 9; closer in the same tiles are stretched, which is exact enough for townships.
      [SOURCE]: { type: 'vector', tiles: tiles(SOURCE), minzoom: 3, maxzoom: 9, promoteId: 'plss_id' },
      states: { type: 'vector', tiles: tiles('states'), minzoom: 0, maxzoom: 10 },
    },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': '#f3f1e9' } },
      { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.7, 'raster-opacity': 0.75 } },
      { id: 'heat', type: 'fill', source: SOURCE, 'source-layer': SOURCE, paint: {
        'fill-color': ['step', n, 'rgba(0,0,0,0)', ...STEPS.flatMap((from, i) => [from, HEAT[i]])],
        'fill-opacity': ['case', ['>', n, 0], 0.82, 0],
        'fill-outline-color': ['case', ['>', n, 0], 'rgba(60,20,10,0.45)', 'rgba(0,0,0,0)'] } },
      { id: 'chosen', type: 'line', source: SOURCE, 'source-layer': SOURCE,
        paint: { 'line-color': '#1c2018', 'line-width': ['case', ['boolean', ['feature-state', 'chosen'], false], 3, 0] } },
      { id: 'states-line', type: 'line', source: 'states', 'source-layer': 'states',
        paint: { 'line-color': '#1c2018', 'line-width': ['case', ['boolean', ['get', 'covered'], false], 1.2, 0.5], 'line-opacity': 0.7 } },
    ],
  };
}

function unpaint() {
  if (mapReady) for (const id of painted) map.removeFeatureState({ source: SOURCE, sourceLayer: SOURCE, id }, 'n');
  painted = [];
}

function paint() {
  if (!mapReady || !latest) return;
  unpaint();
  painted = latest.townships.map(([id]) => id);
  for (const [id, n] of latest.townships) map.setFeatureState({ source: SOURCE, sourceLayer: SOURCE, id }, { n });
}

function choose(plssId) {
  if (chosen && mapReady) map.removeFeatureState({ source: SOURCE, sourceLayer: SOURCE, id: chosen }, 'chosen');
  chosen = plssId;
  if (chosen && mapReady) map.setFeatureState({ source: SOURCE, sourceLayer: SOURCE, id: chosen }, { chosen: true });
}

function startMap() {
  try {
    map = new maplibregl.Map({
      container: 'map', style: buildStyle(), hash: true, minZoom: 3, maxZoom: 14,
      bounds: setup.extent ?? [-125, 31, -102, 49], fitBoundsOptions: { padding: 20 },
      dragRotate: false, pitchWithRotate: false, attributionControl: { compact: true },
    });
  } catch (err) {
    problem('The map could not start: ' + err.message + ' The list of townships still works.');
    return;
  }
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');
  let tileProblems = 0;
  map.on('error', (event) => {
    if (event.sourceId === 'osm') return; // the background failing leaves the counts standing
    tileProblems += 1;
    if (tileProblems === 3) problem('Some map data could not be read. Is the database running? See Data health.');
  });
  map.on('load', () => {
    mapReady = true;
    paint();
    if (chosen) choose(chosen);
  });
  const counted = (event) => event.features.find((f) => (f.state.n ?? 0) > 0);
  map.on('click', 'heat', (event) => {
    const feature = counted(event);
    if (feature) showTownship(feature.id);
  });
  map.on('mousemove', 'heat', (event) => { map.getCanvas().style.cursor = counted(event) ? 'pointer' : ''; });
  map.on('mouseleave', 'heat', () => { map.getCanvas().style.cursor = ''; });
}

// ---------------------------------------------------------------- panel

// One bar per month of the closings on show.
function drawMonths(d) {
  // Every month from the first to the last, so that the row reads as a time line.
  const counts = new Map(d.buckets);
  const months = [];
  if (d.buckets.length > 0) {
    const last = d.buckets.at(-1)[0];
    for (let at = new Date(d.buckets[0][0] + '-01T00:00:00Z'); months.length < 240; at.setUTCMonth(at.getUTCMonth() + 1)) {
      const month = at.toISOString().slice(0, 7);
      months.push([month, counts.get(month) ?? 0]);
      if (month >= last) break;
    }
  }
  const most = Math.max(1, ...months.map(([, n]) => n));
  $('month-bars').replaceChildren(...months.map(([month, n]) => {
    const bar = el('span', { title: monthFormat.format(new Date(month + '-01T00:00:00Z')) + ': ' + count(n) });
    bar.style.height = Math.max(1, (n / most) * 100) + '%';
    return bar;
  }));
  $('month-bars').hidden = months.length < 2;
}

function drawPanel() {
  const d = latest;
  const what = [filters.type || null, filters.state || null].filter(Boolean).join(', ');
  const onMap = d.total - d.unmapped;
  const placed = d.total === 0 ? 'so the map is empty.' : count(onMap) + ' of them in ' + plural(d.townships.length, 'township') + '.';
  const states = d.states.slice(0, 6).map((s) => (s.state || 'state not known') + ' ' + count(s.n));
  const byState = 'By state: ' + states.join(', ') + (d.states.length > 6 ? ' and ' + (d.states.length - 6) + ' more' : '') + '.';

  if (d.list === 'closed') {
    const period = d.when === 'all' ? '' : ' in ' + span(d.days) + ' (since about ' + date(d.since) + ')';
    $('summary').textContent = plural(d.total, 'claim') + ' closed by BLM' + period +
      (filters.ground ? ', on ground with no active claim recorded on it now' : '') + (what ? ' (' + what + ')' : '') + ', ' + placed +
      (d.unmapped > 0 ? ' ' + count(d.unmapped) + ' cannot be put in a township: BLM gave no shape, or they lie outside the township grid.' : '');
    const g = d.ground;
    $('mix').textContent = d.total === 0 ? '' :
      'Likely open, no active claim recorded on the ground: ' + count(g.open ?? 0) + '. Active claims on part of it: ' + count(g.partly ?? 0) +
      '. Active claims on all of it: ' + count(g.claimed ?? 0) + '. No shape to compare: ' + count(g.unknown ?? 0) + '. ' + byState;
    drawMonths(d);
  } else {
    $('summary').textContent = plural(d.total, 'active claim') + ' with a payment date that has passed' +
      (filters.tier ? ' (tier: ' + TIERS[filters.tier].toLowerCase() + ')' : '') + (what ? ' (' + what + ')' : '') + ', ' + placed +
      (d.unmapped > 0 ? ' ' + count(d.unmapped) + ' cannot be put in a township.' : '');
    const dues = d.buckets.slice(0, 3).map(([due, n]) => 'due ' + date(due) + ': ' + count(n));
    const tiers = Object.keys(TIERS).filter((t) => d.tiers[t]).map((t) => TIERS[t] + ' ' + count(d.tiers[t]));
    $('mix').textContent = d.total === 0 ? '' : 'By payment date: ' + dues.join('; ') +
      (d.buckets.length > 3 ? '; and ' + (d.buckets.length - 3) + ' other dates' : '') + '. By tier of the holder: ' + tiers.join('; ') + '. ' + byState;
  }

  $('hotspots').replaceChildren(...d.top.map((t) => el('li', {},
    el('button', { type: 'button', className: 'plain', onclick: () => showTownship(t.plss_id, t) },
      el('span', {}, t.label + ', ' + t.state), el('span', { className: 'n' }, (d.commodity && t.evidence !== null ? t.evidence + ' of 3 · ' : '') + plural(t.n, 'claim'))))));
  const ranked = setup.commodities.find((c) => c.code === d.commodity);
  $('rank-note').textContent = ranked
    ? 'The first figure is how many of the 3 kinds of evidence of ' + ranked.name.toLowerCase() + ' agree on the best open ground of the township. The map colours still count claims.'
    : setup.commodities.length === 0 ? 'Ground has not been scored yet, so townships cannot be ranked by evidence: run a sync from Data health.' : '';
  if (d.top.length === 0) $('hotspots').replaceChildren(el('li', { className: 'note' }, 'No township has a claim under these choices.'));
}

// The parts of the panel that follow the choices themselves, not the answer.
function drawChoices() {
  $('closed-box').hidden = filters.list !== 'closed';
  $('overdue-box').hidden = filters.list !== 'overdue';
  $('key-title').textContent = filters.list === 'closed' ? 'Closed claims per township' : 'Overdue claims per township';
}

// Nothing is shown as counted when the count could not be read.
function clearView(message) {
  latest = null;
  unpaint();
  $('summary').textContent = message;
  $('hotspots').replaceChildren();
  $('mix').textContent = '';
  $('month-bars').replaceChildren();
  closeReport({ keepFocus: true });
}

async function refresh() {
  const mine = ++asked;
  drawChoices();
  history.replaceState(null, '', location.pathname + (query() ? '?' + query() : '') + location.hash);
  $('panel').setAttribute('aria-busy', 'true');
  try {
    const answer = await ask('/api/falling-open?' + query());
    if (mine !== asked) return; // a later choice has been made since
    latest = answer;
    drawPanel();
    paint();
    if (chosen) showTownship(chosen);
  } catch (err) {
    if (mine !== asked) return;
    clearView(err.message);
  } finally {
    if (mine === asked) $('panel').removeAttribute('aria-busy');
  }
}

// --------------------------------------------------------------- report

// `keepFocus`: the report goes because the choices changed, not because Close was pressed.
function closeReport({ keepFocus = false } = {}) {
  askedTownship += 1; // an answer still on its way is not wanted
  const wasOpen = !$('report').hidden;
  $('report').hidden = true;
  choose(null);
  if (map) map.resize();
  if (wasOpen && !keepFocus) (opener && opener.isConnected ? opener : $('map')).focus();
  opener = null;
}

const tag = (text, title) => el('span', { className: 'tag', title }, text);

// To the Explorer's outline mode, for the commodity ranked by.
const outlineLink = (rest = '', hash = '') => '/explorer.html?outline=new' + (setup.commodities.some((c) => c.code === filters.rank) ? '&commodity=' + filters.rank : '') + rest + hash;

function closedTable(t) {
  return el('table', {},
    el('thead', {}, el('tr', {}, ...['Serial number', 'Claim', 'Closed about', 'The ground now', 'Last holder listed'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...t.claims.map((c) => el('tr', {},
      el('td', {}, c.serial),
      el('td', {}, (c.name || '') + (c.type ? ' (' + c.type + ')' : '')),
      el('td', { className: 'when' }, date(c.closed),
        c.basis === 'seen' ? tag('seen', 'The sync that first found this claim gone from the active claims; BLM\'s closed list does not hold it') : null),
      el('td', { title: GROUND[c.ground][1] }, GROUND[c.ground][0],
        // Only where some of the ground may be free.
        ['open', 'partly'].includes(c.ground) ? el('small', {}, el('a', { href: outlineLink('&closed=' + encodeURIComponent(c.serial)), 'aria-label': 'Outline a candidate on the ground of ' + c.serial }, 'Outline a candidate')) : ''),
      el('td', {}, c.holder || 'Not known')))));
}

function overdueTable(t) {
  return el('table', {},
    el('thead', {}, el('tr', {}, ...['Serial number', 'Claim', 'Payment was due', 'Holder', 'Located'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...t.claims.map((c) => el('tr', {},
      el('td', {}, c.serial),
      el('td', {}, (c.name || '') + (c.type ? ' (' + c.type + ')' : '')),
      el('td', { className: 'when' }, date(c.due)),
      el('td', {}, c.holder || 'Not known', c.inferred ? tag('inferred', 'No listing names a holder; inferred from neighbouring claims') : null),
      el('td', { className: 'when' }, date(c.located))))));
}

async function showTownship(plssId, known) {
  choose(plssId);
  const mine = ++askedTownship;
  const wasHidden = $('report').hidden;
  if (wasHidden) opener = document.activeElement;
  // The report describes what was asked for, which a later choice may have replaced.
  const sent = { ...filters, days: filters.when === 'alt' ? setup.altDays : setup.days };
  const inside = $('report-body').contains(document.activeElement);
  let t;
  try {
    t = await ask('/api/falling-open/township/' + encodeURIComponent(plssId) + '?' + query());
  } catch (err) {
    if (mine !== askedTownship) return;
    $('report-title').textContent = 'Township';
    $('report-body').replaceChildren(el('p', { className: 'bad' }, err.message));
    $('report').hidden = false;
    return;
  }
  if (mine !== askedTownship) return;
  const place = t.township;
  const closed = sent.list === 'closed';
  $('report-title').textContent = place.label + ', ' + place.state;
  const narrowed = sent.type || sent.state || (closed ? sent.ground : sent.tier);
  const first = closed
    ? plural(t.total, 'claim') + ' closed by BLM' + (sent.when === 'all' ? '' : ' in ' + span(sent.days))
    : plural(t.total, 'active claim') + ' with a payment date that has passed';
  $('report-body').replaceChildren(...[
    el('ul', { className: 'facts' },
      el('li', {}, first + (narrowed ? ', under the choices on the left' : '') + '.'),
      closed && t.total > 0 ? el('li', {}, t.uncovered === 0 ? 'Active claims are recorded on the ground of all of them now, at least in part.'
        : count(t.uncovered) + ' of them on ground likely open: no active claim is recorded on it now.') : null,
      el('li', {}, plural(place.openClaims, 'active claim') + ' in this township in all.'),
      t.scores ? el('li', {}, 'Evidence of ' + t.scores.name.toLowerCase() + ' on open ground: ' + (t.scores.evidence ?? 0) + ' of 3 kinds, with ' + plural(t.scores.points, 'mineral record') + ' in or near the township.' +
        (t.scores.availability === null ? '' : ' About ' + t.scores.availability + '% of the township is likely open.' +
          (t.scores.metalsOnly >= 1 ? ' That includes ' + t.scores.metalsOnly + '% closed except to metals. ' + t.scores.metalsDoubt : '')) + (t.scores.holdingNote ? ' ' + t.scores.holdingNote : '')) : null),
    el('p', {}, el('a', { href: '/explorer.html#11.5/' + place.lat + '/' + place.lon }, 'Open this township in the Explorer'),
      ' to see the active claims and the land status, or ', el('a', { href: outlineLink('', '#12/' + place.lat + '/' + place.lon) }, 'outline a candidate here'), '.'),
    ...(t.total === 0 ? [el('p', {}, 'No claim here under these choices.')] : [
      el('h3', {}, t.total > t.claims.length
        ? (closed ? 'The latest ' : 'The first ') + t.claims.length + ' of ' + count(t.total) + ' claims' : 'The claims'),
      el('div', { className: 'scroll' }, closed ? closedTable(t) : overdueTable(t)),
      el('p', { className: 'foot note' }, closed
        ? 'Likely open means only that no active claim is recorded on the quarter sections the claim was mapped on; the land may still be withdrawn or closed to location, and an active claim BLM gives no shape is not seen here. The last holder is known only where a state listing still named the claim when this app first read it.'
        : 'The payment date is the one the state listing gives. The holder shown is the lead holder: the highest tier among those named for the claim.'),
    ]),
  ].filter(Boolean));
  $('report').hidden = false;
  if (map) {
    map.resize();
    const at = known || place;
    if (known || map.getZoom() < 6) map.easeTo({ center: [at.lon, at.lat], zoom: Math.max(map.getZoom(), 8) });
  }
  if (wasHidden || inside) $('report-title').focus();
}

// ---------------------------------------------------------------- start

(async () => {
  try {
    setup = await ask('/api/falling-open/setup');
  } catch (err) {
    $('summary').textContent = err.message;
    return;
  }
  readAddress();
  $('when-recent').textContent = span(setup.days)[0].toUpperCase() + span(setup.days).slice(1);
  $('when-alt').textContent = span(setup.altDays)[0].toUpperCase() + span(setup.altDays).slice(1);
  if (setup.stored.closedFrom) $('when-all').textContent = 'All that is stored, from ' + date(setup.stored.closedFrom);
  $('closed-note').textContent = (setup.synced.closed ? 'BLM\'s closed list was last copied on ' + date(setup.synced.closed) + '.' : '') +
    (setup.stored.elsewhere > 0 ? ' ' + plural(setup.stored.elsewhere, 'closed claim') + ' outside the states the app covers ' +
      (setup.stored.elsewhere === 1 ? 'is' : 'are') + ' stored and not shown.' : '');
  $('overdue-note').textContent = setup.synced.listings ? 'The listings were last copied on ' + date(setup.synced.listings) + '.' : '';
  $('type').append(...setup.types.map((t) => el('option', { value: t }, t[0].toUpperCase() + t.slice(1))));
  $('rank').prepend(...setup.commodities.map((c) => el('option', { value: c.code }, 'Evidence of ' + c.name.toLowerCase())));
  $('state').append(...setup.states.map((s) => el('option', { value: s }, s)));
  const form = $('filters');
  form.elements.list.value = filters.list;
  form.elements.when.value = filters.when;
  $('ground').checked = filters.ground;
  $('tier').value = filters.tier;
  $('type').value = filters.type;
  $('state').value = filters.state;
  $('rank').value = filters.rank;

  if (setup.stored.closed === 0) problem('No closed claims are stored yet. Run a sync from Data health.');
  startMap();

  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('change', () => {
    filters.list = form.elements.list.value;
    filters.when = form.elements.when.value;
    filters.ground = $('ground').checked;
    filters.tier = $('tier').value;
    filters.type = $('type').value;
    filters.state = $('state').value;
    refresh();
  });
  $('rank').addEventListener('change', () => { filters.rank = $('rank').value; refresh(); });
  $('report-close').addEventListener('click', closeReport);
  await refresh();
})();
