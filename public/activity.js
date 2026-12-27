// The Activity map: new claims per township. The counts and the township
// shapes come from this PC's database; only the background is OpenStreetMap.
import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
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
  if (!response.ok) {
    throw Object.assign(new Error(body.error || 'The app answered with an error (' + response.status + ').'), { staker: body.staker === true });
  }
  return body;
}

const TIERS = { large: 'Large tracked company', tracked: 'Tracked company', untracked: 'Untracked', private: 'Private Individuals', none: 'No holder known yet' };
const HEAT = ['#fdd49e', '#fc8d59', '#e34a33', '#b30000', '#67000d'];
const STEPS = [1, 5, 20, 50, 200];
const SOURCE = 'claim-density'; // the townships that hold active claims
const KINDS = { notice: 'Notice', plan: 'Plan of Operations' };
const OPS_COLOUR = { notice: '#0b62c4', plan: '#1c2018' };
const span = (days) => (days === 365 ? 'the last 12 months' : 'the last ' + days + ' days');

let setup = null;
let map = null;
let mapReady = false;
let stakers = [];
let latest = null; // the answer on show
let asked = 0;
let painted = []; // township ids that carry a count on the map
let chosen = null; // the township in the report
let askedTownship = 0;
let opener = null; // what had the keyboard when the report opened
let ops = null; // Notices and Plans of Operations for the period on show; null when they could not be read
let shownCase = null; // the serial number of the case in the report

// What is asked for; kept in the page's address so that a view can be linked.
const filters = { when: 'recent', year: null, tier: '', type: '', company: null, name: null };

function readAddress() {
  const q = new URLSearchParams(location.search);
  if (['recent', 'alt', 'year'].includes(q.get('when'))) filters.when = q.get('when');
  const year = Number(q.get('year'));
  filters.year = Number.isInteger(year) && year >= setup.firstYear && year <= setup.thisYear ? year : setup.thisYear - 1;
  if (q.get('tier') in TIERS) filters.tier = q.get('tier');
  if (setup.types.includes(q.get('type'))) filters.type = q.get('type');
  if (/^\d{1,9}$/.test(q.get('company') || '')) filters.company = Number(q.get('company'));
  else if (q.get('name')) filters.name = q.get('name');
}

function query() {
  const q = new URLSearchParams();
  if (filters.when !== 'recent') q.set('when', filters.when);
  if (filters.when === 'year') q.set('year', filters.year);
  if (filters.tier) q.set('tier', filters.tier);
  if (filters.type) q.set('type', filters.type);
  if (filters.company !== null) q.set('company', filters.company);
  else if (filters.name !== null) q.set('name', filters.name);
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
      ops: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'serial' },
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
      // Notices and Plans of Operations: a dot each, larger when new in the period.
      { id: 'ops', type: 'circle', source: 'ops', paint: {
        'circle-color': ['match', ['get', 'kind'], 'plan', OPS_COLOUR.plan, OPS_COLOUR.notice],
        'circle-radius': ['case', ['get', 'isNew'], 7, 4],
        'circle-opacity': ['case', ['get', 'isNew'], 0.95, 0.6],
        'circle-stroke-color': '#fff', 'circle-stroke-width': ['case', ['get', 'isNew'], 2, 1] } },
    ],
  };
}

function paint() {
  if (!mapReady || !latest) return;
  for (const id of painted) map.removeFeatureState({ source: SOURCE, sourceLayer: SOURCE, id }, 'n');
  painted = latest.townships.map(([id]) => id);
  for (const [id, n] of latest.townships) map.setFeatureState({ source: SOURCE, sourceLayer: SOURCE, id }, { n });
}

// The cases the boxes in the panel leave on show.
const opsShown = () => (ops ? ops.operations : []).filter((o) =>
  $('ops-' + o.kind).checked && (!$('ops-new').checked || o.isNew));

function drawOps() {
  // A name that ends in a full stop (Inc.) does not get a second one.
  const named = latest && latest.staker ? latest.staker.replace(/\.$/, '') : null;
  const period = filters.when === 'year' ? 'that took effect or were decided in ' + filters.year : 'entered by BLM in ' + span(filters.when === 'alt' ? setup.altDays : setup.days);
  if (!ops) {
    $('ops-note').textContent = 'The Notices and Plans of Operations could not be read.';
  } else {
    const all = ops.operations;
    const fresh = (kind) => all.filter((o) => o.kind === kind && o.isNew).length;
    const unplaced = all.filter((o) => o.lon === null).length;
    $('ops-note').textContent = all.length === 0
      ? (named ? 'No Notice or Plan of Operations names ' + named + '.' : 'No Notices or Plans of Operations are stored yet. Run a sync from Data health.')
      : plural(fresh('notice'), 'Notice') + ' and ' + plural(fresh('plan'), 'Plan', 'Plans') + ' of Operations ' + period + ', of ' +
        plural(all.length, 'open case') + (named ? ' naming ' + named : ' BLM lists') + '.' +
        (unplaced === 1 ? ' 1 has no shape and is not on the map.' : unplaced > 0 ? ' ' + count(unplaced) + ' have no shape and are not on the map.' : '') +
        ' The larger dots are the new ones. Claim type and tier do not apply to them.';
  }
  if (!mapReady) return;
  map.getSource('ops').setData({
    type: 'FeatureCollection',
    features: opsShown().filter((o) => o.lon !== null).map((o) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [o.lon, o.lat] }, properties: { serial: o.serial, kind: o.kind, isNew: o.isNew },
    })),
  });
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
    problem('The map could not start: ' + err.message + ' The list of busiest townships still works.');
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
    drawOps();
    if (chosen) choose(chosen);
  });
  const counted = (event) => event.features.find((f) => (f.state.n ?? 0) > 0);
  // A dot lies over its township: the click is for the dot.
  const caseAt = (event) => map.queryRenderedFeatures(event.point, { layers: ['ops'] })[0];
  map.on('click', 'heat', (event) => {
    const feature = counted(event);
    if (feature && !caseAt(event)) showTownship(feature.id);
  });
  // Cases at one place lie under one dot: more than one opens as a list.
  map.on('click', 'ops', (event) => {
    const serials = [...new Set(event.features.map((f) => f.properties.serial))];
    if (serials.length === 1) showCase(serials[0]); else showCases(serials);
  });
  map.on('mouseenter', 'ops', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'ops', () => { map.getCanvas().style.cursor = ''; });
  map.on('mousemove', 'heat', (event) => { map.getCanvas().style.cursor = counted(event) ? 'pointer' : ''; });
  map.on('mouseleave', 'heat', () => { map.getCanvas().style.cursor = ''; });
}

// ---------------------------------------------------------------- panel

function drawYears() {
  const years = new Map((latest.years || []).map((y) => [y.year, y.n]));
  const most = Math.max(1, ...years.values());
  const bars = [];
  for (let year = setup.firstYear; year <= setup.thisYear; year += 1) {
    const bar = el('span', { className: year === filters.year ? 'on' : null, title: year + ': ' + count(years.get(year) ?? 0) });
    bar.style.height = Math.max(1, ((years.get(year) ?? 0) / most) * 100) + '%';
    bars.push(bar);
  }
  $('year-bars').replaceChildren(...bars);
}

function drawPanel() {
  const d = latest;
  const who = d.staker ? ' held by ' + d.staker : '';
  const what = [filters.type || null, filters.tier ? 'tier: ' + TIERS[filters.tier].toLowerCase() : null].filter(Boolean).join(', ');
  const period = d.when === 'year'
    ? ' located in ' + d.year + ' and still open'
    : ' entered by BLM in ' + span(d.days) + ' (since ' + date(d.since) + ')';
  const onMap = d.total - d.unmapped;
  $('summary').textContent = plural(d.total, 'claim') + who + period + (what ? ' (' + what + ')' : '') + ', ' +
    (d.total === 0 ? 'so the map is empty.' : count(onMap) + ' of them in ' + plural(d.townships.length, 'township') + '.') +
    (d.unmapped > 0 ? ' ' + count(d.unmapped) + ' cannot be put in a township: BLM gave no shape and no section could be read, or they lie outside the township grid.' : '');

  $('hotspots').replaceChildren(...d.top.map((t) => el('li', {},
    el('button', { type: 'button', className: 'plain', onclick: () => showTownship(t.plss_id, t) },
      el('span', {}, t.label + ', ' + t.state), el('span', { className: 'n' }, count(t.n))))));
  if (d.top.length === 0) $('hotspots').replaceChildren(el('li', { className: 'note' }, 'No township has a new claim under these choices.'));

  const tiers = Object.keys(TIERS).filter((t) => d.tiers[t]).map((t) => TIERS[t] + ' ' + count(d.tiers[t]));
  const states = d.states.slice(0, 6).map((s) => (s.state || 'state not known') + ' ' + count(s.n));
  $('mix').textContent = d.total === 0 ? '' : 'By tier of the holder: ' + tiers.join('; ') + '. By state: ' + states.join(', ') +
    (d.states.length > 6 ? ' and ' + (d.states.length - 6) + ' more' : '') + '.';

  $('undated').textContent = d.when === 'year' && d.undated > 0
    ? plural(d.undated, 'active claim') + ' under these choices ' + (d.undated === 1 ? 'has' : 'have') + ' no location date and ' + (d.undated === 1 ? 'is' : 'are') + ' in no year.' : '';
  if (filters.when === 'year') drawYears();
}

// The parts of the panel that follow the choices themselves, not the answer.
function drawChoices() {
  $('year-box').hidden = filters.when !== 'year';
  $('when-note').hidden = filters.when === 'year';
  $('year-shown').textContent = filters.year;
  // A claim with no holder known has no location date, so it is in no year.
  $('tier').querySelector('[value="none"]').disabled = filters.when === 'year';
}

// Nothing is shown as counted when the count could not be read.
function clearView(message) {
  latest = null;
  if (mapReady) for (const id of painted) map.removeFeatureState({ source: SOURCE, sourceLayer: SOURCE, id }, 'n');
  painted = [];
  $('summary').textContent = message;
  $('hotspots').replaceChildren();
  $('mix').textContent = '';
  $('year-bars').replaceChildren();
  ops = null;
  $('ops-note').textContent = '';
  if (mapReady) map.getSource('ops').setData({ type: 'FeatureCollection', features: [] });
  closeReport({ keepFocus: true });
}

async function refresh() {
  const mine = ++asked;
  if (filters.when === 'year' && filters.tier === 'none') { filters.tier = ''; $('tier').value = ''; }
  drawChoices();
  history.replaceState(null, '', location.pathname + (query() ? '?' + query() : '') + location.hash);
  $('panel').setAttribute('aria-busy', 'true');
  try {
    // The cases follow the same period and the same company or claimant; the map of claims stands without them.
    const cases = ask('/api/activity/operations?' + query()).catch(() => null);
    const answer = await ask('/api/activity?' + query());
    const listed = await cases;
    if (mine !== asked) return; // a later choice has been made since
    latest = answer;
    ops = listed;
    drawPanel();
    paint();
    drawOps();
    if (shownCase) {
      if (ops && ops.operations.some((o) => o.serial === shownCase)) showCase(shownCase); else closeReport({ keepFocus: true });
    } else if (chosen) showTownship(chosen);
  } catch (err) {
    if (mine !== asked) return;
    if (err.staker && (filters.company !== null || filters.name !== null)) {
      // The company or claimant in the address is not there any more: count without it.
      filters.company = null;
      filters.name = null;
      $('staker').value = '';
      $('staker-note').textContent = 'That company or claimant is no longer there, so it is not being filtered on.';
      return refresh();
    }
    clearView(err.message);
  } finally {
    if (mine === asked) $('panel').removeAttribute('aria-busy');
  }
}

// --------------------------------------------------------------- report

// `keepFocus`: the report goes because the choices changed, not because Close was pressed.
function closeReport({ keepFocus = false } = {}) {
  askedTownship += 1; // an answer still on its way is not wanted
  shownCase = null;
  const wasOpen = !$('report').hidden;
  $('report').hidden = true;
  choose(null);
  if (map) map.resize();
  if (wasOpen && !keepFocus) (opener && opener.isConnected ? opener : $('map')).focus();
  opener = null;
}

// One Notice or Plan of Operations, from what the page already holds.
function showCase(serial) {
  const o = ops && ops.operations.find((c) => c.serial === serial);
  if (!o) return;
  askedTownship += 1; // a township answer still on its way is not wanted
  const wasHidden = $('report').hidden;
  const inside = $('report-body').contains(document.activeElement);
  if (wasHidden) opener = document.activeElement;
  choose(null);
  shownCase = serial;
  const fact = (label, value) => (value === null || value === undefined || value === '' ? null : el('tr', {}, el('th', { scope: 'row' }, label), el('td', {}, value)));
  const party = !o.operator ? null
    : o.companyId ? el('a', { href: '/companies.html?company=' + o.companyId }, o.company)
      : o.claimant ? el('a', { href: '/companies.html?name=' + encodeURIComponent(o.claimant) }, o.operator) : o.operator;
  $('report-title').textContent = o.name || o.serial;
  $('report-body').replaceChildren(...[
    el('ul', { className: 'facts' },
      el('li', {}, KINDS[o.kind] + ', ' + (o.disposition || 'status not given').toLowerCase() + (o.isNew ? ', new in the period on the left.' : '.')),
      el('li', {}, o.operator ? 'BLM names ' + o.operator + (o.interest ? ' as ' + o.interest.toLowerCase() : '') + '.' : 'BLM names no operator for this case.')),
    el('div', { className: 'scroll' }, el('table', {}, el('tbody', {},
      fact('Case number', o.serial),
      fact('Kind', o.product),
      fact(o.companyId ? 'Company' : 'Named party', party),
      o.companyId && o.operator !== o.company ? fact('Named as', o.operator) : null,
      fact('Commodity', o.commodity),
      fact('Acres on record', o.acres === null ? null : number.format(o.acres)),
      fact('Entered by BLM', date(o.entered)),
      fact('In effect from', date(o.effective)),
      fact('Expires', date(o.expires)),
      fact('Status last decided', date(o.decided)),
      fact('State', o.state)))),
    o.lon === null ? el('p', { className: 'note' }, 'BLM gave this case no shape, so it is not on the map.')
      : el('p', {}, el('a', { href: '/explorer.html#12.5/' + o.lat + '/' + o.lon }, 'Open this place in the Explorer')),
    o.plss ? el('p', {}, el('button', { type: 'button', className: 'plain', onclick: () => showTownship(o.plss) }, 'New claims in its township')) : null,
    el('p', { className: 'foot note' }, 'BLM lists only cases that are authorized or pending, for every locatable mineral, not metals alone. A company is linked where BLM\'s name for the party is the same as a claimant\'s.'),
  ].filter(Boolean));
  $('report').hidden = false;
  if (map) {
    map.resize();
    if (o.lon !== null && wasHidden) map.easeTo({ center: [o.lon, o.lat], zoom: Math.max(map.getZoom(), 9) });
  }
  if (wasHidden || inside) $('report-title').focus();
}

const caseButton = (o) => el('li', {},
  el('button', { type: 'button', className: 'plain', onclick: () => showCase(o.serial) },
    el('span', { className: 'dot ' + o.kind }), ' ' + (o.name || o.serial) + (o.operator ? ', ' + o.operator : ''),
    o.isNew ? el('span', { className: 'tag' }, 'new') : null));

// Several cases under one dot on the map.
function showCases(serials) {
  const here = (ops ? ops.operations : []).filter((o) => serials.includes(o.serial));
  if (here.length === 0) return;
  askedTownship += 1;
  const wasHidden = $('report').hidden;
  if (wasHidden) opener = document.activeElement;
  choose(null);
  shownCase = null;
  $('report-title').textContent = here.length + ' cases at this place';
  $('report-body').replaceChildren(
    el('p', {}, 'BLM maps these Notices and Plans of Operations at the same place. Choose one.'),
    el('ul', { className: 'cases' }, ...here.map(caseButton)));
  $('report').hidden = false;
  if (map) map.resize();
  $('report-title').focus();
}

async function showTownship(plssId, known) {
  shownCase = null;
  choose(plssId);
  const inside = $('report-body').contains(document.activeElement);
  const mine = ++askedTownship;
  const wasHidden = $('report').hidden;
  if (wasHidden) opener = document.activeElement;
  // The report describes what was asked for, which a later choice may have replaced.
  const sent = { ...filters, days: filters.when === 'alt' ? setup.altDays : setup.days };
  let t;
  try {
    t = await ask('/api/activity/township/' + encodeURIComponent(plssId) + '?' + query());
  } catch (err) {
    if (mine !== askedTownship) return;
    $('report-title').textContent = 'Township';
    $('report-body').replaceChildren(el('p', { className: 'bad' }, err.message));
    $('report').hidden = false;
    return;
  }
  if (mine !== askedTownship) return;
  const place = t.township;
  $('report-title').textContent = place.label + ', ' + place.state;
  const period = sent.when === 'year' ? 'located in ' + sent.year + ' and still open' : 'entered by BLM in ' + span(sent.days);
  const narrowed = sent.company !== null || sent.name !== null || sent.tier || sent.type;
  const stakerLink = (s) => (s.masked ? s.name
    : el('a', { href: '/companies.html?' + (s.companyId ? 'company=' + s.companyId : 'name=' + encodeURIComponent(s.name)) }, s.name));
  $('report-body').replaceChildren(...[
    el('ul', { className: 'facts' },
      el('li', {}, plural(t.total, 'claim') + ' ' + period + (narrowed ? ', under the choices on the left' : '') + '.'),
      el('li', {}, plural(place.openClaims ?? 0, 'active claim') + ' in this township in all.')),
    el('p', {}, el('a', { href: '/explorer.html#11.5/' + place.lat + '/' + place.lon }, 'Open this township in the Explorer')),
    ...casesHere(plssId),
    ...(t.total === 0 ? [el('p', {}, 'No new claim here under these choices.')] : [
    el('h3', {}, 'Who holds them'),
    t.stakers.length === 0 ? el('p', { className: 'note' }, 'No holder is known yet for these claims: no listing names one.')
      : el('div', { className: 'scroll' }, el('table', {},
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Company or claimant'), el('th', { scope: 'col', className: 'n' }, 'Claims'))),
        el('tbody', {}, ...t.stakers.map((s) => el('tr', {}, el('td', {}, stakerLink(s)), el('td', { className: 'n' }, count(s.n))))))),
    t.stakers.length === 15 ? el('p', { className: 'note' }, 'The 15 with the most claims. A claim held by two counts for both.') : null,
    el('h3', {}, t.total > t.claims.length ? 'The latest ' + t.claims.length + ' of ' + count(t.total) + ' claims' : 'The claims'),
    el('div', { className: 'scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ...['Serial number', 'Claim', 'Holder', 'Entered by BLM', 'Located'].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, ...t.claims.map((c) => el('tr', {},
        el('td', {}, c.serial),
        el('td', {}, (c.name || '') + (c.type ? ' (' + c.type + ')' : ''),
          c.placed ? el('span', { className: 'tag', title: 'BLM gave this claim no shape; it is counted in the township its listing or land description names' }, 'no shape') : null),
        el('td', {}, c.holder || 'Not known yet', c.inferred ? el('span', { className: 'tag', title: 'No listing names a holder yet; inferred from neighbouring claims' }, 'inferred') : null),
        el('td', { className: 'when' }, date(c.entered)), el('td', { className: 'when' }, date(c.located))))))),
    el('p', { className: 'foot note' }, 'The holder shown is the lead holder: the highest tier among those named for the claim.'),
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

// The Notices and Plans of Operations of one township, whatever the boxes in the panel show.
function casesHere(plssId) {
  const here = (ops ? ops.operations : []).filter((o) => o.plss === plssId);
  if (here.length === 0) return [];
  return [
    el('h3', {}, 'Notices and Plans of Operations here'),
    el('ul', { className: 'cases' }, ...here.map(caseButton)),
  ];
}

// ---------------------------------------------------------------- start

// Reads the claimant box into the filters. A name that matches no one changes nothing.
function matchStaker() {
  const typed = $('staker').value.trim().toUpperCase();
  const found = typed === '' ? null : stakers.find((s) => s.name.toUpperCase() === typed);
  if (typed !== '' && !found) {
    // The box goes back to what is being counted, so it never shows one thing while another is in force.
    const now = stakers.find((s) => (filters.company !== null ? s.companyId === filters.company : !s.companyId && s.name === filters.name));
    $('staker').value = now ? now.name : '';
    $('staker-note').textContent = 'No company or claimant has exactly that name. Pick one from the list.' +
      (now ? ' Still showing ' + now.name + '.' : '');
    return false;
  }
  $('staker-note').textContent = '';
  filters.company = found && found.companyId ? found.companyId : null;
  filters.name = found && !found.companyId ? found.name : null;
  return true;
}

(async () => {
  try {
    setup = await ask('/api/activity/setup');
  } catch (err) {
    $('summary').textContent = err.message;
    return;
  }
  readAddress();
  $('when-recent').textContent = 'Entered by BLM in ' + span(setup.days);
  $('when-alt').textContent = 'Entered by BLM in ' + span(setup.altDays);
  $('type').append(...setup.types.map((t) => el('option', { value: t }, t[0].toUpperCase() + t.slice(1))));
  Object.assign($('year'), { min: setup.firstYear, max: setup.thisYear, value: filters.year });
  const form = $('filters');
  form.elements.when.value = filters.when;
  $('tier').value = filters.tier;
  $('type').value = filters.type;

  if (!setup.townshipsReady) problem('The townships of the claims are not worked out yet, so the map is empty. Run a sync from Data health.');
  startMap();
  // The names for the claimant box; the page works without them.
  const names = ask('/api/companies').then((d) => {
    stakers = d.stakers;
    $('staker-names').replaceChildren(...stakers.filter((s) => s.open > 0).map((s) => el('option', { value: s.name })));
    const now = filters.company !== null ? stakers.find((s) => s.companyId === filters.company)
      : filters.name !== null ? stakers.find((s) => !s.companyId && s.name === filters.name) : null;
    if (now) $('staker').value = now.name;
  }).catch(() => { $('staker-note').textContent = 'The list of companies could not be read, so this box cannot be used now.'; });

  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('change', (event) => {
    // These three boxes only choose which dots are drawn.
    if (['ops-notice', 'ops-plan', 'ops-new'].includes(event.target.id)) return drawOps();
    if (event.target === $('staker') && !matchStaker()) return;
    filters.when = form.elements.when.value;
    filters.year = Number($('year').value);
    filters.tier = $('tier').value;
    filters.type = $('type').value;
    refresh();
  });
  // The slider shows its year while it moves, and asks once it is let go.
  $('year').addEventListener('input', () => { $('year-shown').textContent = $('year').value; });
  $('staker').addEventListener('search', () => { if ($('staker').value === '' && matchStaker()) refresh(); });
  $('report-close').addEventListener('click', closeReport);

  await refresh();
  await names;
})();
