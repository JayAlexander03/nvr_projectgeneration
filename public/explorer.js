// The Explorer map. Every data layer comes from this PC's database through
// /tiles; only the background is fetched from OpenStreetMap.
import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';
import { cellLayers, createOutline } from '/outline.js';
import { platDoubt, platGroups } from '/plat.js';
import { CELL_ZOOM, createGroundCells, groundCellSource } from '/ground-cells.js';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const count = (n) => number.format(n);
const date = (iso) => dateFormat.format(new Date(iso));
const plural = (n, one, many = one + 's') => count(n) + ' ' + (n === 1 ? one : many);
const share = (part) => {
  const percent = part * 100;
  if (percent >= 99.5) return '100%';
  if (percent < 1) return 'under 1%';
  return Math.round(percent) + '%';
};

// Source text is always set as text, never as markup.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') node.className = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

async function ask(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error('The app is not answering. Start it with: npm start');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error || 'The app answered with an error (' + response.status + ').'), { cells: body.cells, status: response.status });
  return body;
}
const send = (url, method, body) => ask(url, { method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

const AGENCIES = {
  BLM: 'Bureau of Land Management', USFS: 'Forest Service', PVT: 'Private', UND: 'Undetermined', ST: 'State',
  NPS: 'National Park Service', FWS: 'Fish and Wildlife Service', BIA: 'Bureau of Indian Affairs',
  DOD: 'Department of Defense', LG: 'Local government', USBR: 'Bureau of Reclamation',
  USACE: 'Army Corps of Engineers', DOE: 'Department of Energy', OTHFE: 'Other federal',
};
const LAND_CLASSES = { open: 'open land', private: 'possible, not recommended', excluded: 'excluded' };
const KINDS = {
  own_area: 'Area of your own', manager_doubt: 'Land of another manager',
  wilderness: 'Wilderness', wilderness_study_area: 'Wilderness Study Area', national_monument: 'National monument',
  conservation_area: 'National conservation area', acec: 'Area of Critical Environmental Concern',
  wild_scenic_river: 'Wild and scenic river', recreation_area: 'Recreation area', acquired_land: 'Acquired land', other: 'Other designation',
};
const BASES = {
  listed_section: 'the section its claim listing names',
  land_description: "the section BLM's land description names",
  listed_point: "the section its claim listing's point falls in, which is less sure",
};

const ESTATE = {
  hardrock: ['Federal, all minerals or hardrock', 'The kind of minerals claims are made for'],
  not_hardrock: ['Federal, other minerals only', 'Coal, oil, gas and the like: leased, not claimed'],
  acquired: ['Federal, acquired', 'Bought back by the government: leased, not claimed'],
  none: ['Not federal', 'No federal claim can be made'],
  tribal: ['Tribal', 'No federal claim can be made'],
  undetermined: ['Undetermined', 'The map does not settle it'],
};
const WHY_NOT = { placer: 'black sand or placer', phosphate: 'part of phosphate rock', trace: 'probably only a trace', sample: 'a sample without a known resource',
  group: 'a point for deposits that are listed one by one', place: 'the source gives two places for it', beside: 'a mine next to it counts already' };
const DEPOSITS = { lode: ['lode', 'In solid rock: held by a lode claim'], placer: ['placer', 'In loose sand or gravel: held by a placer claim'], both: ['lode and placer', 'The source names both'] };
const ELEMENTS = { au: 'Au', ag: 'Ag', cu: 'Cu', la: 'La', ce: 'Ce', y: 'Y', f: 'F' };

// Map colours. The interface colours are in app.css.
const COLOR = {
  opened: '#d9b38c', blm: '#f2d76b', usfs: '#8fc47f', private: '#c4c4c4', excluded: '#8a7a99',
  closed: '#b0281a', wsa: '#c2600a', withdrawn: '#5b2a86', check: '#b8860b', claim: '#0b4f9e', placer: '#9a6a00', site: '#5f6368', grid: '#b0281a', ink: '#1c2018', mineral: '#00798c', deposit: '#3fb8a5', candidate: '#c2007a',
};
// Lode claims cover minerals in solid rock, placer claims those in loose ground; mill and tunnel sites hold no minerals.
const CLAIM_COLOR = ['match', ['get', 'claim_type'], 'placer', COLOR.placer, ['mill site', 'tunnel site'], COLOR.site, COLOR.claim];
// Or by who holds them, as on the Activity page.
const TIER_COLOR = ['match', ['get', 'tier'], 'large', '#0b4f9e', 'tracked', '#1f9fd0', 'untracked', '#b07a00', 'private', '#8c2f5f', '#5f6368'];
const claimColour = () => (state.claimColour === 'tier' ? TIER_COLOR : CLAIM_COLOR);
const DENSITY = ['step', ['get', 'open_claims'], '#c6dbef', 10, '#6baed6', 50, '#3182bd', 200, '#08519c', 500, '#08306b'];

// The scores: where each step starts, its colour, and what the key says.
const SCORES = {
  // Sections by their evidence; zoomed out, townships by how many such sections they hold.
  ground: {
    section: [[1, '#fdae6b', 'Under 70'], [70, '#f16913', '70 to 79'], [80, '#c2330d', '80 to 89'], [90, '#7f0000', '90 to 100']],
    township: [[1, '#fdae6b', '1 to 4 sections'], [5, '#f16913', '5 to 9'], [10, '#c2330d', '10 to 19'], [20, '#7f0000', '20 and more']],
  },
  prospectivity: [[1, '#fff3c4', '1 to 19'], [20, '#fed976', '20 to 39'], [40, '#fd8d3c', '40 to 59'], [60, '#d7301f', '60 to 79'], [80, '#7f0000', '80 to 100']],
  availability: [[1, '#e5f5e0', '1% to 24% likely open'], [25, '#a1d99b', '25% to 49%'], [50, '#41ab5d', '50% to 74%'], [75, '#006d2c', '75% to 94%'], [95, '#00331a', '95% and more']],
  split: [[1, '#d9eef0', '1% to 24% of the ground'], [25, '#9ad0d6', '25% to 49%'], [50, '#4ba7b3', '50% to 74%'], [75, '#00798c', '75% to 94%'], [95, '#004552', '95% and more']],
  // 40 to 60 is ordinary: often nothing was found there. So it stays pale. Low is blue, to stand apart from no figure.
  geochem: [[0, '#b4c7d1', 'Under 40: lower than usual'], [40, '#e3d8bb', '40 to 59: ordinary'], [60, '#cfa75a', '60 to 69'], [70, '#9c6a1c', '70 to 79'], [80, '#5a3406', '80 to 100: among the highest']],
};
const scoredFor = (colour) => (colour === 'ground' ? setup.scored.prospectivity && setup.scored.availability : colour === 'geochem' ? setup.sampled : colour === 'split' ? setup.mineralStates.length > 0 : setup.scored[colour]);

// Each tick box shows or hides these map layers.
const GROUPS = {
  claims: ['density-fill', 'claims-fill', 'claims-casing', 'claims-line'],
  placed: ['placed-fill', 'placed-casing', 'placed-line'],
  surface: ['surface-fill'],
  // Surface and designations are stored cut into pieces, so they are drawn
  // without outlines: an outline would show every cut.
  designations: ['designations-fill', 'wsa-fill'],
  withdrawals: ['withdrawals-fill', 'withdrawals-line', 'withdrawals-part-line'],
  'open-withdrawals': ['open-withdrawals-line'],
  'plat-check': ['plat-check-fill', 'plat-check-line'],
  minerals: ['minerals-uncounted', 'minerals', 'minerals-placer'],
  deposits: ['deposits'],
  samples: ['samples'],
  assays: ['assays'],
  reports: ['reports'],
  potential: ['potential-fill', 'potential-line'],
  'survey-places': ['survey-places'],
  districts: ['districts-line'],
  staked: ['township-staked', 'section-staked', 'section-near-staked', 'cell-staked'],
  estate: ['estate-fill'],
  candidates: ['candidates-casing', 'candidates-line', 'candidates-rejected', 'candidate-labels'],
  grid: ['townships-line', 'sections-line', 'township-labels', 'section-labels'],
  background: ['osm'],
};

const saved = (() => {
  try { return JSON.parse(localStorage.getItem('nvr.explorer')) || {}; } catch { return {}; }
})();
// The map opens on ground to stake. Another colour is kept only while this browser tab is open.
const firstColour = (() => {
  try {
    const kept = sessionStorage.getItem('nvr.explorer.colour');
    return kept === '' || Object.hasOwn(SCORES, kept ?? '-') ? kept : 'ground';
  } catch { return 'ground'; }
})();
const state = { layers: { ...saved.layers }, panels: { ...saved.panels }, commodity: saved.commodity || null, colour: firstColour, claimColour: saved.claimColour === 'tier' ? 'tier' : 'kind' };
const remember = () => {
  try {
    localStorage.setItem('nvr.explorer', JSON.stringify({ layers: state.layers, panels: state.panels, commodity: state.commodity, claimColour: state.claimColour }));
    sessionStorage.setItem('nvr.explorer.colour', state.colour);
  } catch { /* private window */ }
};

let setup = null;
let map = null;
let mapIsUp;
const mapUp = new Promise((resolve) => { mapIsUp = resolve; }); // a place found before that waits for it
let lastPlace = null;
let lastCell = null; // the 40-acre cell the open report starts with
let groundCells = null; // the 40-acre cells of ground to stake, once the map is up
let outline = null; // the outline mode, once the map is up
const outlining = () => outline !== null && outline.active;

const commodity = () => setup.commodities.find((c) => c.code === state.commodity) || setup.commodities[0];

function buildStyle() {
  const tiles = (name) => [location.origin + '/tiles/' + name + '/{z}/{x}/{y}.pbf?v=' + encodeURIComponent(setup.version)];
  const sources = {
    osm: {
      type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    },
    selected: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    cells: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'id', tolerance: 0.1 },
    candidates: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    'ground-cells': groundCellSource,
  };
  for (const layer of setup.layers) {
    // Past zoom 14 the same tiles are stretched: shapes are exact enough there.
    sources[layer.name] = { type: 'vector', tiles: tiles(layer.name), minzoom: layer.minzoom, maxzoom: Math.min(layer.maxzoom ?? 14, 14) };
  }
  const from = (name) => ({ source: name, 'source-layer': name });
  const closing = ['==', ['get', 'closes_land'], true];
  const layers = [
    { id: 'paper', type: 'background', paint: { 'background-color': '#f3f1e9' } },
    { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.45, 'raster-opacity': 0.9 } },

    { id: 'surface-fill', type: 'fill', ...from('surface'), paint: {
      'fill-color': ['case', ['==', ['get', 'land_class'], 'excluded'], COLOR.excluded, ['match', ['get', 'agency_code'], 'BLM', COLOR.blm, 'USFS', COLOR.usfs, 'PVT', COLOR.private, COLOR.opened]],
      'fill-opacity': ['match', ['get', 'land_class'], 'private', 0.4, 0.5], 'fill-antialias': false } },

    { id: 'estate-fill', type: 'fill', ...from('mineral-estate'), paint: {
      'fill-color': ['match', ['get', 'class'], 'hardrock', COLOR.mineral, ['not_hardrock', 'acquired'], '#7a5230', '#787878'], 'fill-opacity': 0.35, 'fill-antialias': false } },

    { id: 'potential-fill', type: 'fill', ...from('potential'), paint: { 'fill-color': '#8a4b08', 'fill-opacity': ['match', ['get', 'rank'], 'high', 0.45, 0.18], 'fill-antialias': false } },
    { id: 'potential-line', type: 'line', ...from('potential'), paint: { 'line-color': '#8a4b08', 'line-width': ['match', ['get', 'rank'], 'high', 1.6, 0.7], 'line-opacity': 0.9 } },

    // Lines only: a coloured district would look like a judgement of the app.
    { id: 'districts-line', type: 'line', ...from('districts'), minzoom: 6, paint: { 'line-color': '#4a5568', 'line-width': 1.4, 'line-dasharray': [4, 2] } },

    { id: 'designations-fill', type: 'fill', ...from('designations'), filter: closing,
      paint: { 'fill-color': COLOR.closed, 'fill-opacity': 0.3, 'fill-antialias': false } },
    { id: 'wsa-fill', type: 'fill', ...from('designations'), filter: ['!', closing],
      paint: { 'fill-color': COLOR.wsa, 'fill-opacity': 0.28, 'fill-antialias': false } },
    { id: 'open-withdrawals-line', type: 'line', ...from('open-withdrawals'), paint: { 'line-color': '#1e6b33', 'line-width': 1.8, 'line-dasharray': [1, 1.5] } },
    { id: 'withdrawals-fill', type: 'fill', ...from('withdrawals'), paint: { 'fill-color': COLOR.withdrawn, 'fill-opacity': 0.3 } },
    { id: 'withdrawals-line', type: 'line', ...from('withdrawals'), filter: ['==', ['get', 'effect'], 'closes'],
      paint: { 'line-color': COLOR.withdrawn, 'line-width': 1.2 } },
    { id: 'withdrawals-part-line', type: 'line', ...from('withdrawals'), filter: ['!=', ['get', 'effect'], 'closes'],
      paint: { 'line-color': COLOR.withdrawn, 'line-width': 1.2, 'line-dasharray': [3, 2] } },

    { id: 'township-scores-fill', type: 'fill', ...from('township-scores'), maxzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    { id: 'section-scores-fill', type: 'fill', ...from('section-scores'), minzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    { id: 'township-ground-fill', type: 'fill', ...from('township-ground'), maxzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    { id: 'section-ground-fill', type: 'fill', ...from('section-ground'), minzoom: 11, maxzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    // Closer in: the 40-acre cells, and the sections of townships whose cells are not read yet.
    { id: 'section-near-ground-fill', type: 'fill', ...from('section-ground'), minzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    { id: 'cell-ground-fill', type: 'fill', source: 'ground-cells', minzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    // Open ground that only a known deposit nearby speaks for: one colour, since it has no score of its own.
    { id: 'township-deposit-fill', type: 'fill', ...from('township-ground'), maxzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-antialias': false, 'fill-color': COLOR.deposit } },
    { id: 'section-deposit-fill', type: 'fill', ...from('section-ground'), minzoom: 11, maxzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-antialias': false, 'fill-color': COLOR.deposit } },
    { id: 'section-near-deposit-fill', type: 'fill', ...from('section-ground'), minzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-antialias': false, 'fill-color': COLOR.deposit } },
    { id: 'cell-deposit-fill', type: 'fill', source: 'ground-cells', minzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-antialias': false, 'fill-color': COLOR.deposit } },
    { id: 'township-staked', type: 'fill', ...from('township-ground'), minzoom: 7, maxzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-pattern': 'staked', 'fill-antialias': false } },
    { id: 'section-staked', type: 'fill', ...from('section-ground'), minzoom: 11, maxzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-pattern': 'staked', 'fill-antialias': false } },
    { id: 'section-near-staked', type: 'fill', ...from('section-ground'), minzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-pattern': 'staked', 'fill-antialias': false } },
    { id: 'cell-staked', type: 'fill', source: 'ground-cells', minzoom: CELL_ZOOM, layout: { visibility: 'none' }, paint: { 'fill-pattern': 'staked', 'fill-antialias': false } },
    { id: 'cell-line', type: 'line', source: 'ground-cells', minzoom: CELL_ZOOM, filter: ['!', ['get', 'approximate']], layout: { visibility: 'none' }, paint: { 'line-color': COLOR.ink, 'line-opacity': 0.35, 'line-width': 0.6 } },
    { id: 'cell-line-approximate', type: 'line', source: 'ground-cells', minzoom: CELL_ZOOM, filter: ['get', 'approximate'], layout: { visibility: 'none' }, paint: { 'line-color': COLOR.ink, 'line-opacity': 0.35, 'line-width': 0.6, 'line-dasharray': [4, 4] } },

    { id: 'density-fill', type: 'fill', ...from('claim-density'), maxzoom: 10,
      paint: { 'fill-color': DENSITY, 'fill-opacity': 0.7, 'fill-outline-color': 'rgba(255,255,255,0.5)' } },
    { id: 'claims-fill', type: 'fill', ...from('claims'), minzoom: 10, paint: { 'fill-color': CLAIM_COLOR, 'fill-opacity': 0.14 } },
    ...cellLayers,
    // Over the scores and the cells of an outline: thin stripes, so that the colours below stay readable.
    { id: 'plat-check-fill', type: 'fill', ...from('plat-check'), paint: { 'fill-pattern': 'plat-check', 'fill-antialias': false } },
    { id: 'plat-check-line', type: 'line', ...from('plat-check'), paint: { 'line-color': COLOR.check, 'line-width': 2, 'line-dasharray': [4, 2] } },
    // Brown alone is lost on the orange of the scores.
    { id: 'claims-casing', type: 'line', ...from('claims'), minzoom: 10, filter: ['==', ['get', 'claim_type'], 'placer'],
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 14, 4] } },
    { id: 'claims-line', type: 'line', ...from('claims'), minzoom: 10,
      paint: { 'line-color': CLAIM_COLOR, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 14, 1.4] } },
    { id: 'placed-fill', type: 'fill', ...from('placed-claims'), minzoom: 10, paint: { 'fill-color': CLAIM_COLOR, 'fill-opacity': 0.1 } },
    { id: 'placed-casing', type: 'line', ...from('placed-claims'), minzoom: 10, filter: ['==', ['get', 'claim_type'], 'placer'], paint: { 'line-color': '#ffffff', 'line-width': 4 } },
    { id: 'placed-line', type: 'line', ...from('placed-claims'), minzoom: 10,
      paint: { 'line-color': CLAIM_COLOR, 'line-width': 1.4, 'line-dasharray': [2, 2] } },

    { id: 'sections-line', type: 'line', ...from('sections'), minzoom: 11,
      paint: { 'line-color': COLOR.grid, 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.3, 14, 0.9] } },
    { id: 'townships-line', type: 'line', ...from('townships'), minzoom: 8,
      paint: { 'line-color': COLOR.grid, 'line-opacity': 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 12, 1.6] } },
    { id: 'states-line', type: 'line', ...from('states'),
      paint: { 'line-color': COLOR.ink, 'line-opacity': ['case', ['get', 'covered'], 0.9, 0.3], 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.8, 10, 2] } },

    { id: 'candidates-casing', type: 'line', source: 'candidates', filter: ['!=', ['get', 'status'], 'Rejected'], paint: { 'line-color': '#ffffff', 'line-width': 5 } },
    { id: 'candidates-line', type: 'line', source: 'candidates', filter: ['!=', ['get', 'status'], 'Rejected'], paint: { 'line-color': COLOR.candidate, 'line-width': 2.5 } },
    { id: 'candidates-rejected', type: 'line', source: 'candidates', filter: ['==', ['get', 'status'], 'Rejected'],
      paint: { 'line-color': COLOR.candidate, 'line-width': 1.5, 'line-dasharray': [2, 2] } },

    { id: 'assays', type: 'symbol', ...from('assays'), minzoom: 8, layout: {
      'icon-image': 'assay-low', 'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.35, 11, 0.6, 14, 1], 'icon-allow-overlap': true } },
    { id: 'samples', type: 'circle', ...from('samples'), minzoom: 10, paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 5],
      'circle-stroke-color': ['match', ['get', 'medium'], 'rock', COLOR.ink, '#ffffff'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 13, 1.2] } },
    { id: 'minerals-uncounted', type: 'circle', ...from('mrds'), minzoom: 8, paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 11, 3, 14, 5], 'circle-color': '#ffffff',
      'circle-stroke-color': ['match', ['coalesce', ['get', 'deposit_kind'], ''], ['placer', 'both'], COLOR.placer, COLOR.mineral], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 12, 2] } },
    { id: 'minerals', type: 'circle', ...from('mrds'), minzoom: 8, paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2, 11, 4, 14, 6], 'circle-color': COLOR.mineral,
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 12, 1.5] } },
    { id: 'minerals-placer', type: 'circle', ...from('mrds'), minzoom: 8, paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2, 11, 4, 14, 6], 'circle-color': COLOR.placer,
      'circle-stroke-color': ['match', ['get', 'deposit_kind'], 'both', COLOR.mineral, '#ffffff'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 12, 1.5] } },
    { id: 'reports', type: 'symbol', ...from('reports'), minzoom: 5, layout: {
      'icon-image': 'report', 'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 9, 0.75, 13, 1], 'icon-allow-overlap': true } },
    { id: 'survey-places', type: 'circle', ...from('survey-places'), minzoom: 5, paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 2, 9, 3.5, 13, 6], 'circle-color': ['match', ['get', 'kind'], 'mine', '#4a5568', '#ffffff'],
      'circle-stroke-color': ['match', ['get', 'kind'], 'mine', '#ffffff', '#4a5568'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 12, 2] } },
    { id: 'deposits', type: 'symbol', ...from('deposits'), minzoom: 4, layout: {
      'icon-image': ['case', ['!', ['get', 'has_resource']], 'deposit-past', ['get', 'is_placer'], 'deposit-placer', 'deposit'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.35, 8, 0.65, 13, 1], 'icon-allow-overlap': true,
      'symbol-sort-key': ['case', ['get', 'has_resource'], 1, 0] } },

    { id: 'selected-casing', type: 'line', source: 'selected', paint: { 'line-color': '#ffffff', 'line-width': 5 } },
    { id: 'selected-line', type: 'line', source: 'selected', paint: { 'line-color': COLOR.ink, 'line-width': 2.5 } },
    // Where no section is loaded, the point clicked.
    { id: 'selected-point', type: 'circle', source: 'selected', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 6, 'circle-color': COLOR.ink, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } },
  ];
  return { version: 8, sources, layers };
}

// Labels need the browser's own fonts; MapLibre draws them without fetching
// any when the style names no font server. Left out if this version cannot.
function addLabels() {
  const label = (id, source, minzoom, text, size) => ({
    id, type: 'symbol', source, 'source-layer': source, minzoom,
    layout: { 'text-field': text, 'text-size': size, 'text-font': ['sans-serif'], 'symbol-placement': 'point', 'text-allow-overlap': false },
    paint: { 'text-color': COLOR.grid, 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.5 },
  });
  try {
    map.addLayer(label('township-labels', 'townships', 10, ['get', 'label'], 13), 'selected-casing');
    map.addLayer(label('section-labels', 'sections', 12.5, ['get', 'label'], 11), 'selected-casing');
    for (const id of ['township-labels', 'section-labels']) applyVisibility('grid', id);
    map.addLayer({
      id: 'candidate-labels', type: 'symbol', source: 'candidates', minzoom: 8, filter: ['!=', ['get', 'status'], 'Rejected'],
      layout: { 'text-field': ['get', 'name'], 'text-size': 13, 'text-font': ['sans-serif'], 'symbol-placement': 'point' },
      paint: { 'text-color': COLOR.candidate, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 2 },
    }, 'selected-casing');
    applyVisibility('candidates', 'candidate-labels');
  } catch {
    // The map works without labels; the report names the section.
  }
}

const OFF_AT_FIRST = ['samples', 'assays', 'reports', 'potential', 'survey-places', 'districts', 'estate', 'open-withdrawals'];
const isOn = (group) => state.layers[group] ?? !OFF_AT_FIRST.includes(group);
// Fills that would hide or be mistaken for the colours of the scores.
const UNDER_SCORES = ['density-fill', 'claims-fill', 'placed-fill', 'surface-fill', 'estate-fill', 'potential-fill'];
const UNDER_CELLS = [...UNDER_SCORES, 'designations-fill', 'wsa-fill', 'withdrawals-fill'];
const inGround = () => state.colour === 'ground' && Boolean(scoredFor('ground')) && !outlining();
const isUnder = (id) => (outlining() || inGround() ? UNDER_CELLS.includes(id) : Boolean(state.colour && scoredFor(state.colour)) && UNDER_SCORES.includes(id));
function applyVisibility(group, only) {
  for (const id of only ? [only] : GROUPS[group]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', isOn(group) && !isUnder(id) && (group !== 'staked' || inGround()) ? 'visible' : 'none');
  }
}

// The key of a layer shows while the layer is on. A layer that is on but not drawn, or only as outlines, says so.
function drawPanel() {
  for (const key of document.querySelectorAll('#panel ul[data-for]')) {
    const group = key.dataset.for;
    const left = GROUPS[group].filter((id) => !isUnder(id));
    const isDrawn = left.length > 0;
    key.hidden = !isOn(group);
    key.classList.toggle('undrawn', !isDrawn);
    key.querySelector('.drawn')?.remove();
    const why = outlining() ? 'while a candidate is outlined' : 'while the grid is coloured';
    if (!isDrawn) key.append(el('li', { className: 'drawn' }, 'Not drawn ' + why));
    else if (left.length < GROUPS[group].length) key.append(el('li', { className: 'drawn' }, 'Outlines only ' + why + (group === 'claims' ? ', from zoom 10' : '')));
  }
  for (const panel of document.querySelectorAll('#layers .group')) {
    const boxes = [...panel.querySelectorAll('input[data-group]')];
    panel.querySelector('.on-count').textContent = boxes.filter((box) => box.checked).length + ' of ' + boxes.length + ' on';
  }
}

// The commodities whose geochemical samples can be drawn one by one, and those with a figure per township.
const isSampled = (c) => ['au', 'ag', 'cu', 'ree', 'f'].includes(c.code);
// What the samples were measured for, where it is not the mineral itself.
const measured = (c) => ({ ree: 'lanthanum, cerium and yttrium', f: 'fluorine', magnesite: 'magnesium', ba: 'barium' }[c.code] ?? c.name.toLowerCase());
const hasFigure = (c) => c.code in setup.geochem.tested;
const figureTest = (c) => 'Tested against known mines it scores ' + setup.geochem.tested[c.code].toFixed(2) + ', where 0.5 is chance and 1 is perfect.';
const noFigure = (c) => (c.code === 'f' ? 'There is no township figure for fluorite: fluorine was measured in too few samples. Tick Geochemical samples, under For reference, to see them.'
  : setup.geochem.failed.includes(c.code) ? 'No figure for ' + c.name.toLowerCase() + ': in the samples it is no higher at the known mines than elsewhere, so it would mislead.'
    : setup.geochem.untested.includes(c.code) ? 'No figure for ' + c.name.toLowerCase() + ': too few mines of it are known to test whether the samples say anything.'
      : ['p', 'na'].includes(c.code) ? 'No figure for ' + c.name.toLowerCase() + ': it is leased, not staked, so none was worked out.'
        : 'No figure for ' + c.name.toLowerCase() + ': the samples do not measure it in a useful way.');
// Leased or sold by BLM: no ground to stake.
const isStaked = (c) => !['lease', 'sale'].includes(c.holding);

// Why no new candidate can be outlined for it, or ''.
const refusal = (c = commodity()) => (!isStaked(c) ? c.holding_note : c.followed ? '' : c.name + ' is no longer followed. Add it again on the Commodities page.');

// What stays in view below the key: what to click, and what to beware of.
function groundNote(c) {
  if (!isStaked(c)) return c.holding_note;
  const found = setup.ground.found.find((g) => g.code === c.code);
  const name = c.name.toLowerCase();
  if (!found) return 'No section qualifies for ' + name + '.' + (c.holding_note ? ' ' + c.holding_note : '');
  return { township: 'Click a coloured township to see its sections.', section: 'Zoom in for 40-acre cells, or click a section for its report.', cell: 'Click a cell for its report.' }[groundLevel()] +
    (found.doubtful ? ' Paler ground is open only if ' + name + ' counts as a metal. ' + c.metals_doubt : '') + (c.holding_note ? ' ' + c.holding_note : '');
}

// How ground to stake is judged, for About this map.
function groundAbout(c) {
  if (!isStaked(c)) return '';
  const found = setup.ground.found.find((g) => g.code === c.code);
  const byDeposit = setup.byDeposit.find((g) => g.code === c.code);
  const name = c.name.toLowerCase();
  return (found ? plural(found.sections, 'section') + ' in ' + plural(found.townships, 'township') + ' ' + (found.sections === 1 ? 'qualifies' : 'qualify') + ' for ' + name : 'No section qualifies for ' + name) +
    ': evidence of ' + setup.ground.evidence + ' or more from mineral records there or within ' + setup.nearbyKm + ' km, and at least ' + setup.ground.open + '% likely open. ' +
    'Blank ground can also be unexplored: the records only show where it is already known. ' +
    'A township not divided into sections counts as one. From zoom ' + CELL_ZOOM + ' each 40-acre cell is judged on its own, and has no colour where an open claim lies on it or, without a shape, somewhere in its section.' +
    (found?.doubtful ? ' ' + plural(found.doubtful, 'section') + (found.doubtful === 1 ? ' is' : ' are') + ' drawn paler, as is a township where that is half of them or more.' : '') +
    (byDeposit ? ' Near a known deposit means fewer mineral records, but likely open and within ' + setup.nearbyKm + ' km of a deposit that holds ' + name + ', with a documented resource of it or of another mineral. A township that also has good sections shows their colour.' : '') +
    ' Who owns the minerals is not checked here: see the report. In California land can look more open than it is: the Forest Service publishes few of its withdrawals there.';
}

// Which cells of the grid ground to stake is drawn on at this zoom.
const groundLevel = () => (map.getZoom() < 11 ? 'township' : map.getZoom() < CELL_ZOOM ? 'section' : 'cell');
const GROUND_LAYERS = { township: ['township'], section: ['section', 'section-near', 'cell'] };
const DEPOSIT_FILLS = ['township-deposit-fill', 'section-deposit-fill', 'section-near-deposit-fill', 'cell-deposit-fill'];
let withCells = []; // the townships whose 40-acre cells are drawn

function applyStaked() {
  const staked = ['has', 'k_' + commodity().code];
  const waiting = ['!', ['in', ['get', 'plss_id'], ['literal', withCells]]];
  for (const layer of ['township', 'section', 'cell']) map.setFilter(layer + '-staked', staked);
  map.setFilter('section-near-staked', ['all', staked, waiting]);
  map.setFilter('section-near-ground-fill', waiting);
  // A township with good sections keeps their colour.
  const byDeposit = ['all', ['has', 'd_' + commodity().code], ['!', ['has', 'w_' + commodity().code]]];
  for (const layer of ['township', 'section', 'cell']) map.setFilter(layer + '-deposit-fill', byDeposit);
  map.setFilter('section-near-deposit-fill', ['all', byDeposit, waiting]);
  for (const id of DEPOSIT_FILLS) map.setPaintProperty(id, 'fill-opacity', ['case', ['has', 'e_' + commodity().code], 0.45, 0.8]);
}

// Ground to stake, prospectivity or availability for the commodity picked, by township and from zoom 11 by section.
function applyScores() {
  const c = commodity();
  const levels = SCORES[state.colour]?.section ? SCORES[state.colour] : { section: SCORES[state.colour], township: SCORES[state.colour] };
  const steps = levels[map.getZoom() < 11 ? 'township' : 'section'];
  if (steps) {
    const kind = c.is_metal ? 'metal' : 'nonmetal';
    const field = { ground: 'w_' + c.code, prospectivity: 'p_' + c.code, availability: 'a_' + kind, split: 's_' + kind, geochem: 'g_' + c.code }[state.colour];
    const value = ['coalesce', ['get', field], -1];
    const fills = state.colour === 'ground' ? '-ground-fill' : '-scores-fill';
    // Paler where the ground is open only if the commodity counts as a metal.
    const strength = state.colour === 'ground' ? ['case', ['has', 'x_' + c.code], 0.45, 0.8] : 0.8;
    for (const level of ['township', 'section']) {
      for (const id of (state.colour === 'ground' ? GROUND_LAYERS[level] : [level]).map((layer) => layer + fills)) {
        map.setPaintProperty(id, 'fill-color', ['step', value, 'rgba(0,0,0,0)', ...levels[level].flatMap(([from, color]) => [from, color])]);
        map.setPaintProperty(id, 'fill-opacity', ['step', value, 0, levels[level][0][0], strength]);
      }
    }
    applyStaked();
    $('score-key').replaceChildren(...steps.map(([, color, text]) => {
      const swatch = el('span', { className: 'swatch' });
      swatch.style.background = color;
      // The lowest step starts at the least evidence asked for.
      return el('li', {}, swatch, text === 'Under 70' && setup.ground.evidence < 70 ? setup.ground.evidence + ' to 69' : text);
    }));
    const name = c.name.toLowerCase();
    const isScored = scoredFor(state.colour);
    const beware = [c.metals_doubt && ['availability', 'split'].includes(state.colour) ? 'Ground closed except to metals is counted in. ' + c.metals_doubt : null,
      c.holding_note && ['prospectivity', 'availability', 'split'].includes(state.colour) ? c.holding_note : null].filter(Boolean);
    $('score-note').textContent = !isScored ? 'Not scored yet: run a sync from Data health.' : [{
      ground: groundNote(c),
      prospectivity: 'Claimed or not. Zero has no colour.',
      availability: 'Zero has no colour.',
      split: 'Special rules apply; never counted as likely open. No colour outside ' + setup.mineralStates.join(', ') + ' means not mapped.',
      geochem: hasFigure(c) ? 'No colour means not enough samples, not a low figure.' : noFigure(c),
    }[state.colour], ...beware].join(' ');
    $('about-colour').textContent = !isScored ? '' : {
      ground: groundAbout(c),
      prospectivity: 'Prospectivity is how promising the ground is for ' + name + '.',
      availability: (isStaked(c) ? 'Availability is the share likely open to ' + name + ': open land' : 'The colours show open land') + ' under no closure or open claim. The Forest Service publishes few of its withdrawals in California, so its land there can look more open than it is.',
      split: 'Private land over federal minerals, under no closure or open claim for ' + name + '.',
      geochem: !hasFigure(c) ? '' : 'How high the ' + measured(c) + ' of sediment and soil samples stands among all samples in the eleven states. It is not part of prospectivity, and ordinary rock such as ' + (['cr', 'ni', 'co', 'fe', 'cu', 'magnesite'].includes(c.code) ? 'basalt' : 'granite') + ' can give a high figure. ' + figureTest(c),
    }[state.colour];
  }
  if (!steps) $('about-colour').textContent = '';
  // Geochemistry has no figure per section, so its townships stay when zoomed in.
  const byTownship = state.colour === 'geochem';
  map.setLayerZoomRange('township-scores-fill', 0, byTownship ? 24 : 11);
  const ground = state.colour === 'ground';
  map.setLayoutProperty('township-scores-fill', 'visibility', steps && !ground && !outlining() ? 'visible' : 'none');
  map.setLayoutProperty('section-scores-fill', 'visibility', steps && !ground && !byTownship && !outlining() ? 'visible' : 'none');
  for (const id of ['township-ground-fill', 'section-ground-fill', 'section-near-ground-fill', 'cell-ground-fill', ...DEPOSIT_FILLS, 'cell-line', 'cell-line-approximate']) map.setLayoutProperty(id, 'visibility', inGround() ? 'visible' : 'none');
  $('score-note').hidden = !steps;
  const shown = inGround();
  $('staked-box').hidden = !shown || !isStaked(c);
  $('score-title').hidden = !shown || !isStaked(c);
  const byDeposit = setup.byDeposit.find((g) => g.code === c.code);
  $('deposit-ground-key').hidden = !shown || !isStaked(c) || !byDeposit;
  if (byDeposit) $('deposit-ground-text').textContent = 'Fewer records, near a known deposit: ' + plural(byDeposit.sections, 'section');
  $('staked-key').textContent = 'Claims entered in the last ' + setup.days + ' days, any mineral. From zoom 7';
  $('score-title').textContent = { township: 'Good sections in each township', section: 'Evidence of ' + c.name.toLowerCase() + ' in each section, 0 to 100', cell: 'Evidence of ' + c.name.toLowerCase() + ' in each 40-acre cell, 0 to 100' }[groundLevel()];
  $('score-key').hidden = !steps || !scoredFor(state.colour) || (byTownship && !hasFigure(c)) || (ground && !isStaked(c)) || outlining();
  if (steps && outlining()) $('score-note').textContent = 'The grid is not coloured while a candidate is outlined.';
  for (const group of ['claims', 'placed', 'surface', 'estate', 'potential', 'designations', 'withdrawals', 'staked']) applyVisibility(group);
  drawPanel();
  groundCells?.refresh();
}

function applyClaimColour() {
  const colour = claimColour();
  for (const id of ['claims-fill', 'placed-fill']) map.setPaintProperty(id, 'fill-color', colour);
  for (const id of ['claims-line', 'placed-line']) map.setPaintProperty(id, 'line-color', colour);
  $('claim-colour').value = state.claimColour;
  for (const li of document.querySelectorAll('.by-kind')) li.hidden = state.claimColour !== 'kind';
  for (const li of document.querySelectorAll('.by-tier')) li.hidden = state.claimColour !== 'tier';
}

// "Closed except to metals" closes ground for some commodities only.
function applyCommodity() {
  const c = commodity();
  map.setPaintProperty('withdrawals-fill', 'fill-opacity',
    ['match', ['get', 'effect'], 'closes', 0.3, 'closes_nonmetallic', c.metals_doubt ? 0.15 : c.is_metal ? 0.05 : 0.3, 0.15]);
  $('metals-key').textContent = c.metals_doubt ? 'Closed except to metals: counted as open to ' + c.name.toLowerCase() + ', not certain'
    : c.is_metal
    ? 'Closed except to metals: open to ' + c.name.toLowerCase()
    : 'Closed except to metals: closed to ' + c.name.toLowerCase();
  document.querySelector('.swatch.metals').classList.toggle('open', c.is_metal);
  const mayClose = ['in', ['get', 'plat_effect'], ['literal', ['closes', 'closes_nonmetallic'].filter((e) => mayClosePlat({ plat_effect: e }))]];
  for (const id of GROUPS['plat-check']) map.setFilter(id, mayClose);
  const isPlacer = ['in', ['coalesce', ['get', 'deposit_kind'], ''], ['literal', ['placer', 'both']]];
  map.setFilter('minerals', ['all', ['has', 'c_' + c.code], ['!', isPlacer]]);
  map.setFilter('minerals-placer', ['all', ['has', 'c_' + c.code], isPlacer]);
  map.setFilter('minerals-uncounted', ['has', 'n_' + c.code]);
  map.setFilter('deposits', ['has', 'c_' + c.code]);
  const listed = setup.inDeposits.includes(c.code);
  $('deposits-key').textContent = listed ? 'Holds ' + c.name.toLowerCase() + ', with a documented resource of it or of another mineral (USGS)'
    : 'The USGS list names no ' + c.name.toLowerCase() + ' deposit here: it is a list of critical minerals, so no mark does not mean no deposit';
  for (const li of document.querySelectorAll('.deposit-kinds')) li.hidden = !listed;
  $('minerals-key').textContent = c.name + ' mines and occurrences, from zoom 8';
  drawSamples(c);
  drawAssays(c);
  map.setFilter('reports', ['has', 'c_' + c.code]);
  $('outline-start').disabled = Boolean(refusal());
  $('outline-start').title = refusal();
  applyScores();
  if (outline) outline.redraw();
  if (lastPlace) drawReport(lastPlace);
}

// Samples of the commodity picked: by their place among like samples, or for fluorine by the amount.
function drawSamples(c) {
  const [field, high, top] = c.code === 'f' ? ['v_f', 1000, 5000] : ['r_' + c.code, 80, 95];
  map.setFilter('samples', ['has', field]);
  map.setPaintProperty('samples', 'circle-color', ['step', ['coalesce', ['get', field], 0], '#b9b3a5', high, '#d08a1e', top, '#8c1c13']);
  const texts = !isSampled(c) ? ['Single samples are only kept for gold, silver, copper, rare earth elements and fluorite'] : c.code === 'f' ? ['Fluorine under 1,000 ppm', '1,000 to 4,999 ppm', '5,000 ppm and more']
    : [c.name + ': like most samples of its kind and method', 'Higher than 80% of them', 'Higher than 95% of them'];
  ['low', 'high', 'top'].forEach((id, i) => { $('sample-' + id).textContent = texts[i] ?? ''; $('sample-' + id).closest('li').hidden = texts[i] === undefined; });
}

// What the laboratory measured is the element: fluorite is about half fluorine. Rare earths are all of them here, not three.
const analysed = (c) => (c.code === 'ree' ? c.name : measured(c)[0].toUpperCase() + measured(c).slice(1));

// Analyses of the commodity picked: high and top as found among these analyses themselves. The richest lies on top.
function drawAssays(c) {
  const field = 'v_' + c.code;
  const level = setup.assayLevels[c.code];
  const amount = ['coalesce', ['get', field], 0];
  map.setFilter('assays', ['has', field]);
  map.setLayoutProperty('assays', 'icon-image', level ? ['step', amount, 'assay-low', level.high, 'assay-high', Math.max(level.top, level.high * 1.000001), 'assay-top'] : 'assay-low');
  map.setLayoutProperty('assays', 'symbol-sort-key', amount);
  $('assay-low').textContent = level ? analysed(c) + ' analysed: less than ' + grade(level.high, c.code) + ', not found, or concentrated before it was analysed (see the report)' : 'Too few analyses of ' + analysed(c).toLowerCase() + ' to say what is high';
  $('assay-high').textContent = level ? 'From ' + grade(level.high, c.code) + ': the highest quarter' : '';
  $('assay-top').textContent = level ? 'From ' + grade(level.top, c.code) + ': the highest twentieth' : '';
  for (const id of ['assay-high', 'assay-top']) $(id).closest('li').hidden = !level;
}

// A square, to stand apart from the round samples of the USGS.
function square(fill) {
  const size = 22;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
    data.set(edge < 2 ? [255, 255, 255, 255] : edge < 5 ? [28, 32, 24, 255] : [...fill, 255], (y * size + x) * 4);
  }
  return { width: size, height: size, data };
}

// A sheet of paper with lines of writing.
function sheet() {
  const [width, height] = [24, 30];
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const edge = Math.min(x, y, width - 1 - x, height - 1 - y);
    const line = x > 6 && x < width - 7 && y > 6 && y < height - 6 && y % 5 < 2;
    data.set(edge < 2 ? [255, 255, 255, 255] : edge < 5 || line ? [91, 63, 140, 255] : [255, 255, 255, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

// Blue stripes on nothing, to lie over any colour.
function hatch() {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if ((x + y) % size < 4) data.set([11, 79, 158, 230], (y * size + x) * 4);
  return { width: size, height: size, data };
}

// Counted as open, but a withdrawal may close it: thin stripes the other way.
function stripes() {
  const size = 28;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if ((x - y + size) % size < 3) data.set([143, 100, 0, 220], (y * size + x) * 4);
  return { width: size, height: size, data };
}

// A known deposit: a diamond, to stand apart from the round mineral records.
function diamond(fill) {
  const size = 28;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const away = Math.abs(x - 13.5) + Math.abs(y - 13.5);
    if (away <= 13.5) data.set(away > 11.5 ? [255, 255, 255, 255] : away > 8 ? [28, 32, 24, 255] : [...fill, 255], (y * size + x) * 4);
  }
  return { width: size, height: size, data };
}

function drawZoomNote() {
  const zoom = map.getZoom();
  const notes = [];
  if (zoom < 10 && isOn('claims')) notes.push('Zoom in to see single claims.');
  const later = [isOn('surface') && !isUnder('surface-fill') ? 'surface managers' : null, isOn('withdrawals') ? 'withdrawals' : null].filter(Boolean).join(' and ');
  if (zoom < 7 && later) notes.push(later[0].toUpperCase() + later.slice(1) + ' appear from zoom 7.');
  if (zoom < 11 && !outlining() && !(inGround() && isStaked(commodity()))) notes.push('Click the map at zoom 11 or closer for a report on one section.');
  $('zoom-note').textContent = notes.join(' ');
  $('density-key').hidden = zoom >= 10 || isUnder('density-fill');
}

// ------------------------------------------------------------------ report

const row = (...cells) => el('tr', {}, ...cells.map((c) => (c instanceof HTMLTableCellElement ? c : el('td', {}, c))));
const num = (text) => el('td', { className: 'n' }, text);
const table = (head, rows) => el('div', { className: 'scroll' }, el('table', {},
  el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col', className: h.n ? 'n' : null }, h.text ?? h)))),
  el('tbody', {}, ...rows)));
const tag = (text, title) => el('span', { className: 'tag', title }, text);
const block = (title, ...children) => el('section', {}, el('h3', {}, title), ...children);
const part = (title, ...children) => el('section', {}, el('h4', {}, title), ...children);
// A block of the report, folded under its heading and key figure. One that was opened stays open on the next section.
function fold(name, figure, section) {
  if (!section) return null;
  const [heading, ...rest] = section.childNodes;
  const box = el('details', { className: 'group', open: Boolean(state.panels['report-' + name]) }, el('summary', {}, heading, el('span', { className: 'on-count' }, figure)), ...rest);
  box.addEventListener('toggle', () => { state.panels['report-' + name] = box.open; remember(); });
  return box;
}

function effectText(w) {
  const c = commodity();
  if (w.effect === 'closes') return 'Closed to claims';
  if (w.effect === 'closes_nonmetallic') {
    return (c.metals_doubt ? 'Counted as open, not certain, to ' : c.is_metal ? 'Open to ' : 'Closed to ') + c.name.toLowerCase() + ' (closed except to metals)';
  }
  if (w.plat_note) return 'Counted as open. ' + w.plat_note;
  if (w.effect === 'open') return 'Does not close land';
  return 'Not decided: no rule yet';
}
const closesFor = (w) => w.effect === 'closes' || w.effect === 'undecided' || (w.effect === 'closes_nonmetallic' && !commodity().is_metal);
// Open to the commodity picked only if it counts as a metal, which is not certain.
const inDoubt = (w) => w.effect === 'closes_nonmetallic' && Boolean(commodity().metals_doubt);
// Counted as open, though a withdrawal may close it to the commodity picked.
const mayClosePlat = (w) => platDoubt(w.plat_effect, { isMetal: commodity().is_metal, metalsDoubt: commodity().metals_doubt });
const basisText = (w) => (w.effect_basis === 'case' ? 'decided for this case'
  : w.effect_basis === 'segregation' ? 'by its segregation, ' + (w.mineral_segregation || '')
  : w.effect_basis === 'type' ? 'by its type' : w.effect_basis === 'rule' ? 'by your setting on the Rules page' : '');

function holderCell(claim) {
  if (claim.holders.length === 0) return el('td', { className: 'note' }, 'Not known');
  const names = claim.holders.map((h) => h.name).join(', ');
  return el('td', {}, names, claim.holders.some((h) => h.inferred) ? tag('inferred', 'Probable owner, from claims with the same name nearby. No listing names the holder yet.') : null);
}

// How many of each kind: '12 lode, 3 placer'.
function claimKinds(claims) {
  const n = new Map();
  for (const c of claims) n.set(c.claim_type || 'of unknown kind', (n.get(c.claim_type || 'of unknown kind') ?? 0) + 1);
  return ['lode', 'placer', ...n.keys()].filter((k, i, all) => n.has(k) && all.indexOf(k) === i).map((k) => count(n.get(k)) + ' ' + k).join(', ');
}

function claimRows(claims, extra = () => null) {
  return claims.map((c) => row(
    el('td', {}, c.claim_name || '(no name)', c.at_point ? tag('here', 'Covers the point you clicked') : null, extra(c)),
    c.serial_number,
    el('td', {}, c.claim_type ? el('span', { className: 'claim-kind ' + c.claim_type.replace(' ', '-') }, c.claim_type) : ''),
    holderCell(c),
    el('td', { className: 'when' }, c.location_date ? date(c.location_date) : ''),
  ));
}
const CLAIM_HEAD = ['Claim', 'Serial number', 'Type', 'Holder', 'Located'];

// The 40-acre cell clicked, where its township has been read.
// The answer for the 40-acre cell clicked, and why.
function cellAnswer(cell) {
  const c = commodity();
  const kind = c.is_metal ? 'metal' : 'nonMetal';
  const name = c.name.toLowerCase();
  const found = cell.evidence[c.code] ?? { score: 0, points: 0 };
  const good = cell.ground[c.code];
  const byDeposit = cell.byDeposit[c.code];
  const { shares } = cell;
  const closed = [[shares.designation, 'in a closing designation'], [shares.withdrawn, 'withdrawn'], [c.is_metal ? 0 : shares.nonmetal, 'closed except to metals'], [shares.other, 'under another manager or none on record'],
    [shares.split ?? 0, 'private land over federal minerals (possible under special rules, not counted as likely open)'], [shares.private - (shares.split ?? 0), 'private']]
    .filter(([n]) => n >= 1).map(([n, text]) => n + '% ' + text);
  const short = !isStaked(c) ? [c.holding_note.replace(/\.$/, '')] : [found.score < setup.ground.evidence ? 'evidence ' + found.score + ' of 100, ' + setup.ground.evidence + ' needed' : null,
    cell.claims > 0 ? plural(cell.claims, 'open claim lies', 'open claims lie') + ' on it' : null,
    cell.claims === 0 && cell.placed > 0 ? plural(cell.placed, 'open claim') + ' without a shape ' + (cell.placed === 1 ? 'lies' : 'lie') + ' somewhere in its section, so the whole section counts as claimed' : null,
    cell.claims === 0 && cell.open[kind] < setup.ground.open ? cell.open[kind] + '% likely open, ' + setup.ground.open + '% needed'
      : cell.claims === 0 && cell.state[kind] === 'closed' ? 'half of it or more is closed' : null].filter(Boolean);
  const plat = Math.max(shares.plat, mayClosePlat({ plat_effect: 'closes_nonmetallic' }) ? shares.platNonMetal : 0);
  const notes = [closed.length > 0 ? closed.join(', ') : null,
    plat >= 1 ? plat + '% of it may not be open to claims: check the Master Title Plat' : null,
    (good || byDeposit) && c.holding_note ? c.holding_note.replace(/\.$/, '') : null,
    (good ?? byDeposit) === 'doubt' ? 'open only if ' + name + ' counts as a metal' : null,
    shares.study >= 1 ? 'in a Wilderness Study Area: open, with stricter surface rules' : null,
    cell.unshown >= 10 ? 'no federal minerals are shown under ' + cell.unshown + '% of it: check the Master Title Plat' : null].filter(Boolean);
  return {
    about: '40-acre cell ' + cell.label + ', ' + count(Math.round(cell.acres)) + ' acres' + (cell.approximate ? ', approximate: BLM has no such cell here' : ''),
    text: good ? (good === 'doubt' || cell.unshown >= 50 || plat >= 50 ? 'Yes, not certain' : 'Yes') : byDeposit ? 'Near a known deposit' : 'No',
    why: (good ? 'Evidence ' + found.score + ' of 100, from ' + plural(found.points, 'mineral record') + ' there or within ' + setup.nearbyKm + ' km, and ' + cell.open[kind] + '% likely open'
      : byDeposit ? cell.open[kind] + '% likely open, and within ' + setup.nearbyKm + ' km of a known deposit that holds it, with a documented resource of it or of another mineral. The mineral records alone give ' + found.score + ' of 100, ' + setup.ground.evidence + ' needed'
        : (short.join('; ') || 'See the facts below').replace(/^./, (a) => a.toUpperCase())) + '.' +
      (notes.length > 0 ? ' Also: ' + notes.join('; ') + '.' : ''),
  };
}

// Whether the section is ground to stake for the commodity picked, and why. Null where it is not scored.
function sectionAnswer(place) {
  const c = commodity();
  const { land, at, nearbyKm, days } = place.scores;
  const s = place.scores.commodities.find((x) => x.code === c.code);
  if (!at.prospectivity || !at.availability || !land) return null;
  const evidence = Math.round(s.mrds);
  const open = Math.round(c.is_metal ? land.metal : land.nonMetal);
  const short = !isStaked(c) ? [c.holding_note.replace(/\.$/, '')] : [open < setup.ground.open ? open + '% likely open, ' + setup.ground.open + '% needed' : null,
    evidence < setup.ground.evidence ? 'evidence ' + evidence + ' of 100, ' + setup.ground.evidence + ' needed' : null].filter(Boolean);
  // Federal land where the map shows no federal minerals: null where they are not mapped.
  const unshown = Math.round(place.estate?.under?.unshown ?? 0);
  const doubts = place.platChecks.filter(mayClosePlat).map((w) => w.share);
  const plat = Math.round(100 * Math.max(0, ...doubts));
  const warning = (unshown >= 5 ? '. No federal minerals are shown under ' + unshown + '% of it' : '') + (plat >= 5 ? (doubts.length > 1 && plat < 100 ? '. At least ' : '. ') + plat + '% of it may not be open to claims' : '');
  const note = c.holding_note ? '. ' + c.holding_note.replace(/\.$/, '') : '';
  const why = s.ground ? 'Evidence ' + evidence + ' of 100 from mineral records, and ' + open + '% likely open' + (s.ground.doubtful ? ', but only if it counts as a metal' : '') + (s.ground.staked ? '. Claims were entered here or nearby in the last ' + days + ' days' : '') + warning + note
    : s.depositGround ? open + '% likely open' + (s.depositGround.doubtful ? ', but only if it counts as a metal' : '') + ', and within ' + nearbyKm + ' km of a known deposit that holds it, with a documented resource of it or of another mineral. The mineral records alone give ' + evidence + ' of 100, ' + setup.ground.evidence + ' needed' + warning + note
      : short.join('; ') || 'See the facts below';
  return { text: s.ground ? (s.ground.doubtful || unshown >= 50 || plat >= 50 ? 'Yes, not certain' : 'Yes') : s.depositGround ? 'Near a known deposit' : 'No', why: why.replace(/^./, (a) => a.toUpperCase()) + '.' };
}

const TONES = { Yes: 'yes', No: 'no' };
function answerBox(place, cell) {
  const section = sectionAnswer(place);
  const first = cell ? cellAnswer(cell) : section;
  if (!first) return el('p', { className: 'answer' }, 'Not scored yet: run a sync from Data health.');
  return el('div', { className: 'answer ' + (TONES[first.text] ?? 'maybe') },
    cell ? el('p', { className: 'note' }, first.about) : null,
    el('p', {}, el('strong', {}, 'Ground to stake for ' + commodity().name.toLowerCase() + ': ' + first.text)),
    el('p', {}, first.why),
    cell && section ? el('p', { className: 'whole' }, 'The whole section: ' + section.text + '. ' + section.why) : null);
}

// Prospectivity and availability of the section for the commodity picked, with what they are made of.
function scoreBlock(place) {
  const c = commodity();
  const { land, at, nearbyKm, days } = place.scores;
  const s = place.scores.commodities.find((x) => x.code === c.code);
  // Under a twentieth of a percent is only a shared edge.
  const percent = (n) => (n < 0.05 ? '0%' : n < 1 ? 'under 1%' : Math.round(n) + '%');
  const rows = [];
  if (at.prospectivity) {
    rows.push(row('Prospectivity for ' + c.name.toLowerCase(), num(Math.round(s.prospectivity) + ' of 100'),
      Math.round(s.wMrds * 100) + '% mineral records (' + Math.round(s.mrds) + '), ' + Math.round(s.wStaking * 100) + '% recent staking (' + Math.round(s.staking) + '): ' +
      plural(s.points, 'record') + ' and ' + plural(Math.round(s.claims), 'claim') + ' entered in ' + days + ' days, here or within ' + nearbyKm + ' km'));
  }
  if (at.availability && land) {
    const why = [[land.withdrawn, 'withdrawn'], [c.is_metal ? 0 : land.withdrawnNonMetal, 'closed except to metals'], [land.designation, 'in a closing designation'], [land.claimed, 'claimed']]
      .filter(([n]) => n >= 0.05).map(([n, text]) => percent(n) + ' ' + text);
    rows.push(row('Availability', num(percent(c.is_metal ? land.metal : land.nonMetal)),
      percent(land.open) + ' is open land' + (why.length ? '; of the whole section ' + why.join(', ') : '') + (land.private >= 0.05 ? '. ' + percent(land.private) + ' is private: possible, not recommended' : '') +
      (c.metals_doubt && land.metal - land.nonMetal >= 0.05 ? '. The value includes ' + percent(land.metal - land.nonMetal) + ' closed except to metals: not certain' : '')));
  }
  if (rows.length === 0) return block('Scores', el('p', { className: 'note' }, 'Not scored yet: run a sync from Data health.'));
  const when = at.availability && at.prospectivity ? (at.availability < at.prospectivity ? at.availability : at.prospectivity) : at.availability ?? at.prospectivity;
  return block('Scores', table(['Score', { text: 'Value', n: true }, 'Made of'], rows),
    el('p', { className: 'note' }, 'Scored on ' + date(when) + '. A claim placed on this section counts as covering all of it.'));
}

function mineralBlock(place) {
  const c = commodity();
  const here = place.minerals.filter((m) => m.commodity === c.code);
  const total = place.scores.commodities.find((x) => x.code === c.code).points;
  if (here.length === 0) return block('Mineral records', el('p', { className: 'note' }, 'No ' + c.name.toLowerCase() + ' record here or within ' + place.scores.nearbyKm + ' km.'));
  const counted = here.filter((m) => !m.whyNot);
  const more = total > counted.length;
  return block('Mineral records of ' + c.name.toLowerCase(),
    el('p', { className: 'note' }, (more ? 'The ' + counted.length + ' nearest of ' + count(total) + ' that count. ' : '') + 'USGS MRDS ended in 2011: a status is of that time. Positions are approximate. Lode or placer is given where the source says so.'),
    table(['Site', 'Source', 'Status', 'Commodities', { text: 'Distance', n: true }], here.map((m) => row(
      el('td', {}, /^https?:/.test(m.url || '') ? el('a', { href: m.url, target: '_blank', rel: 'noopener noreferrer' }, m.name || m.id) : m.name || m.id,
        m.deposit && DEPOSITS[m.deposit] ? tag(...DEPOSITS[m.deposit]) : null,
        m.whyNot ? tag('not counted', 'Shown, but not part of the score: ' + WHY_NOT[m.whyNot] + '.') : null, m.note ? el('span', { className: 'note' }, ' ' + m.note) : null,
        m.geology ? el('details', {}, el('summary', {}, 'Geology, from ' + m.geologySource), el('span', { className: 'note' }, m.geology)) : null),
      m.source, m.status || '', m.commodities || '', num(m.km < 0.05 ? 'here' : m.km.toFixed(1) + ' km')))));
}

// The known deposits nearby that hold the commodity: the reason for their own colour.
function depositBlock(place) {
  const c = commodity();
  const here = place.deposits.filter((d) => d.codes.includes(c.code));
  if (here.length === 0) return null;
  const links = (text) => (text ?? '').split(/[;\s]+/).filter((u) => /^https?:\/\//.test(u)).slice(0, 3);
  return block('Known deposits with ' + c.name.toLowerCase(),
    el('p', { className: 'note' }, 'From the USGS list of critical mineral deposits, one point for each, here or within ' + place.scores.nearbyKm + ' km. A resource can be of any of the minerals named. They are not part of any score.'),
    table(['Deposit', 'Kind', 'Resources and production', { text: 'Distance', n: true }], here.map((d) => row(
      el('td', {}, d.name, d.hasResource ? null : tag('past producer', 'The USGS lists no resource of critical minerals here. One of another mineral, such as gold, may be given.'), d.system === 'Placer' ? tag(...DEPOSITS.placer) : null, el('br'), el('span', { className: 'note' }, d.minerals)),
      [d.kind, d.system].filter(Boolean).join(', '),
      el('td', {}, d.resources || 'No resource listed.', d.production ? el('span', { className: 'note' }, ' ' + d.production) : null, d.remarks ? el('span', { className: 'note' }, ' ' + d.remarks) : null,
        d.sources ? el('span', { className: 'note' }, ' Sources: ' + d.sources + '.') : null,
        ...links(d.links).flatMap((u, i) => [' ', el('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, 'Link ' + (i + 1))])),
      num(d.km < 0.05 ? 'here' : d.km.toFixed(1) + ' km')))));
}

// Rich ore in percent, the rest in ppm; gold and silver in ounces per ton too, as miners write them.
const short = (n) => (n >= 100 ? count(Math.round(n)) : String(Number(n.toPrecision(3))));
const grade = (n, code) => (n >= 10000 ? short(n / 10000) + '%' : short(n) + ' ppm') + (['au', 'ag'].includes(code) && n >= 0.1 ? ' (' + short(n / 34.2857) + ' oz per ton)' : '');
const gradeOf = (a, code) => (a.kind === 'range' ? 'between ' + grade(a.ppm, code) + ' and ' + grade(a.ppmTo, code) : (a.kind === 'more' ? 'more than ' : '') + grade(a.ppm, code));
const ASSAY_PLACES = { section: 'somewhere in the section', quarter: 'somewhere in the quarter section' };

// What other sources found nearby. Beside the score, never part of it: people took these samples where they hoped for ore.
function assayBlock(place) {
  const c = commodity();
  const here = place.assays[c.code];
  if (!here) return null;
  return block('Analyses for ' + analysed(c).toLowerCase(),
    el('p', {}, plural(here.total, 'analysis', 'analyses') + ' here or within ' + place.scores.nearbyKm + ' km; ' + analysed(c).toLowerCase() + ' was measured in ' + (here.found === here.total ? 'all of them' : count(here.found)) + '.'
      + (here.total > here.found ? ' In the others there was none, a trace, or less than the method can see.' : '')),
    here.richest.length === 0 ? null : table(['Sample', 'Value', 'Source', { text: 'Distance', n: true }], here.richest.map((a) => row(
      el('td', {}, a.site || a.number, a.medium === 'concentrate' ? tag('concentrated', 'A concentrate, black sand, amalgam, slag or bullion: its grade is not that of the ground.') : null,
        a.inSamples ? tag('also USGS sample', 'The same analysis is among the USGS samples under Geochemistry.') : null,
        el('span', { className: 'note' }, ' ' + [a.site ? 'No. ' + a.number : null, a.medium === 'rock' || a.medium === 'concentrate' ? null : a.medium, a.details].filter(Boolean).join('; '))),
      gradeOf(a, c.code) + (a.parts ? ', sum of ' + a.parts : ''), a.source + (a.collected ? ', ' + a.collected : ''),
      num((a.km < 0.05 ? 'here' : a.km.toFixed(1) + ' km') + (ASSAY_PLACES[a.place] ? ', ' + ASSAY_PLACES[a.place] : ''))))),
    el('p', { className: 'note' }, (here.found > here.richest.length ? 'The ' + here.richest.length + ' richest are shown. ' : '') + 'They were mostly taken where somebody hoped for ore, and of the best-looking rock, so they do not tell the grade of the ground. ' + (c.code === 'f' ? 'Pure fluorite holds 48.7% fluorine. ' : '') + 'Not part of any score.'));
}

function reportBlock(place) {
  const c = commodity();
  const here = place.reports.filter((r) => r.codes.includes(c.code));
  if (here.length === 0) return null;
  return block('Technical reports on ' + c.name.toLowerCase(),
    el('p', { className: 'note' }, 'Reports that companies filed, collected by the Nevada survey and nearly all on projects in Nevada, with their point here or within ' + place.scores.nearbyKm + ' km. A project covers more ground than its point. Not part of any score.'),
    table(['Project', 'Company', 'Commodities', { text: 'Year', n: true }, { text: 'Distance', n: true }], here.map((r) => row(
      el('td', {}, /^https:/.test(r.url || '') ? el('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, r.title) : r.title, el('span', { className: 'note' }, r.kind ? ' ' + r.kind : '')),
      r.company || '', r.commodities || '', num(String(r.year ?? '')), num(r.km < 0.05 ? 'here' : r.km.toFixed(1) + ' km')))));
}

const HELD = { claim: 'Held by a mining claim', depends: 'Claimed only if of an uncommon kind; else sold', lease: 'Leased from the government, not claimed', sale: 'Sold by the government, not claimed' };
function potentialBlock(place) {
  if (place.potential.length === 0) return null;
  return block('Industrial mineral potential',
    el('p', { className: 'note' }, 'What the Utah Geological Survey ranks high or moderate on this section, from geological maps. Whatever commodity is picked. Not part of any score.'),
    table(['Mineral', 'Rank', 'Rock', { text: 'Share', n: true }], place.potential.map((p) => row(
      el('td', {}, p.what, el('span', { className: 'note' }, ' ' + HELD[p.holding] + '.')), p.rank, el('td', {}, p.units || '', p.references ? el('span', { className: 'note' }, ' ' + p.references) : null), num(share(p.share))))));
}

function surveyBlock(place) {
  const { surveyPlaces, districts } = place;
  if (surveyPlaces.length + districts.length === 0) return null;
  const far = (p) => num(p.km < 0.05 ? 'here' : p.km.toFixed(1) + ' km');
  const [mines, cores] = ['mine', 'core'].map((kind) => surveyPlaces.filter((p) => p.kind === kind));
  return block('From the Arizona survey',
    el('p', { className: 'note' }, 'Whatever commodity is picked. Not part of any score.'),
    mines.length === 0 ? null : table(['Mine at work, 2024', 'Company', { text: 'Distance', n: true }], mines.map((p) => row(el('td', {}, p.name, el('span', { className: 'note' }, ' ' + p.about)), p.company || '', far(p)))),
    cores.length === 0 ? null : table(['Drill cores', 'Company', { text: 'Holes', n: true }, { text: 'Nearest', n: true }], cores.map((p) => row(
      el('td', {}, p.name, el('span', { className: 'note' }, (p.deepestFt ? ' ' + (p.places > 1 ? 'deepest ' : '') + (p.depthUnsure ? 'about ' : '') + count(Math.round(p.deepestFt)) + ' ft' : '') + (p.withAssays > 0 ? (p.deepestFt ? '; ' : ' ') + 'analyses of ' + count(p.withAssays) : ''))), p.company || '', num(count(p.places)), far(p)))),
    cores.length === 0 ? null : el('p', { className: 'note' }, 'A hole shows that somebody looked, not what was found. The survey did not check every position: a hole with few documents may lie elsewhere.'),
    districts.length === 0 ? null : table(['Mineral district here', 'Kind of deposit'], districts.map((d) => row(
      el('td', {}, d.name || 'No name', d.geology ? el('span', { className: 'note' }, ' ' + d.geology) : null), el('td', {}, d.model || '', d.lowConfidence ? tag('uncertain', 'The survey is not sure how it classified this district.') : null)))),
    districts.length === 0 ? null : el('p', { className: 'note' }, 'Outlines drawn by the survey, partly around mines the app counts already. The app does not use them to find ground.'));
}

const ppm = (v) => {
  const n = Math.abs(v.ppm);
  return (v.ppm < 0 ? 'less than ' : v.more ? 'more than ' : '') + (n >= 100 ? count(Math.round(n)) : String(Number(n.toPrecision(3)))) + ' ppm';
};

// Beside the score, never part of it.
// A sample in which nothing was found is not known to beat any other; of rare earths, one or two of three may be missing.
function higherThan({ rank, values }) {
  const missing = values.filter((v) => v.ppm < 0).length;
  return missing === values.length ? 'not found' : (missing > 0 ? 'about ' : '') + Math.round(rank) + '%';
}

function geochemBlock(place) {
  const c = commodity();
  const { figures, samples, minSites } = place.geochem;
  const f = figures.find((x) => x.code === c.code);
  const near = samples[c.code] ?? { total: 0, nearest: [] };
  const what = measured(c);
  if (!isSampled(c) && !hasFigure(c)) return block('Geochemistry', el('p', { className: 'note' }, noFigure(c)));
  const figure = c.code === 'f' ? 'Fluorine was measured in too few samples for a figure of the township.'
    : f && f.score !== null ? 'The township stands at ' + Math.round(f.score) + ' of 100 for ' + what + ', from ' + plural(f.sites, 'sediment and soil site') + (f.blanks > 0 ? ' and ' + count(f.blanks) + ' more where a crude method found nothing, counted as ordinary' : '') + '. Around 50 is ordinary.'
    : 'Not enough samples in the township for a figure: ' + plural(f?.sites ?? 0, 'site') + ' with a usable value, ' + minSites + ' needed.';
  if (!isSampled(c)) return block('Geochemistry', el('p', {}, figure), el('p', { className: 'note' }, 'From USGS sediment and soil samples, mostly of the 1970s to 1990s, each compared with others of its kind and method in the eleven states. Single samples are not kept for ' + what + '. ' + figureTest(c) + ' Not part of prospectivity.'));
  return block('Geochemistry', el('p', {}, figure),
    near.total === 0 ? el('p', { className: 'note' }, 'No sample with a usable value here or within ' + place.scores.nearbyKm + ' km.')
      : el('div', {},
        el('p', { className: 'note' }, (near.total > near.nearest.length ? 'The ' + near.nearest.length + ' nearest of ' + count(near.total) + ' samples. ' : '') + 'USGS samples, mostly of the 1970s to 1990s. ' +
          (c.code === 'f' ? '' : 'The place compares each with others of its kind and method in the eleven states. ' + figureTest(c) + ' ') + 'Not part of prospectivity.'),
        table(['Sample', 'Value', ...(c.code === 'f' ? [] : [{ text: 'Higher than', n: true }]), { text: 'Distance', n: true }], near.nearest.map((s) => row(
          s.medium[0].toUpperCase() + s.medium.slice(1), s.values.map((v) => (s.values.length > 1 ? ELEMENTS[v.element] + ' ' : '') + ppm(v)).join(', '),
          ...(c.code === 'f' ? [] : [num(higherThan(s))]), num(s.km < 0.05 ? 'here' : s.km.toFixed(1) + ' km'))))));
}

function estateBlock(place) {
  const { mapped, classes, under } = place.estate;
  if (!mapped) return block('Mineral ownership', el('p', { className: 'note' }, 'Not mapped: BLM publishes no usable map of it for ' + (place.state ? place.state.name : 'this place') + '.'));
  const rest = 1 - classes.reduce((sum, x) => sum + x.share, 0);
  const rows = classes.map((x) => row(...ESTATE[x.class], num(place.section ? share(x.share) : '')));
  if (rest >= 0.01) rows.push(row('Nothing shown', 'No federal hardrock minerals are on the map here', num(place.section ? share(rest) : '')));
  return block('Mineral ownership', table(['Minerals', 'What it means', { text: 'Share', n: true }], rows),
    under && under.split >= 1 ? el('p', {}, Math.round(under.split) + '% of the section is private land over federal minerals, ' + Math.round(commodity().is_metal ? under.metal : under.nonMetal) +
      '% under no closure or open claim. Special rules apply: on old stock-raising homesteads a notice to BLM and to the surface owner comes first. Check the patent.') : null,
    el('p', { className: 'note' }, 'From maps of BLM state offices, which have gaps. It does not change the availability score.'));
}

function drawReport(place) {
  lastPlace = place;
  const { section } = place;
  const c = commodity();
  // This page was opened before the commodity was removed on the Commodities page.
  if (place.section && !place.scores.commodities.some((x) => x.code === c.code)) {
    $('report-title').textContent = c.name + ' is no longer followed';
    $('report-sub').textContent = 'Reload the page to see the commodities followed now.';
    $('report-body').replaceChildren();
    return;
  }
  const where = place.state ? place.state.name : 'Outside the United States';
  if (section) {
    $('report-title').textContent = (/^\d+$/.test(section.label || '') ? 'Section ' + Number(section.label) : section.label || 'Section') +
      (section.township ? ', ' + section.township : '');
    $('report-sub').textContent = where + ' · about ' + count(Math.round(section.acres)) + ' acres' +
      (section.is_surveyed === false ? ' · not surveyed: the outline is protracted' : '');
  } else {
    $('report-title').textContent = 'No section here';
    $('report-sub').textContent = where + ' · ' + place.point.lat.toFixed(5) + ', ' + place.point.lon.toFixed(5) +
      ' · the report covers the point clicked only';
  }
  const body = [];

  const closed = place.designations.filter((d) => d.closes_land);
  const study = place.designations.filter((d) => !d.closes_land && d.kind === 'wilderness_study_area');
  const opened = place.designations.filter((d) => !d.closes_land && d.kind !== 'wilderness_study_area');
  const closing = place.withdrawals.filter(closesFor);
  const claims = [...place.claims, ...place.placedClaims];
  const name = c.name.toLowerCase();
  const fact = (label, isBad, ...value) => [el('dt', {}, label), el('dd', { className: isBad ? 'bad' : null }, ...value)];

  // The answer, then the four facts behind it.
  const cell = inGround() && section && groundLevel() === 'cell' ? groundCells?.find(place.point.lon, place.point.lat) : null;
  lastCell = cell;
  if (section) body.push(answerBox(place, cell));
  const kinds = claimKinds(claims);
  const claimed = Math.round(place.scores?.land?.claimed ?? 0);
  const notOpen = place.surface.filter((s) => s.land_class !== 'open').reduce((sum, s) => sum + s.share, 0);
  // A designation may cover only a corner of the section.
  const inside = (d) => (d.share >= 0.995 ? 'Inside ' : share(d.share) + ' inside ');
  const closures = [
    ...closed.map((d) => inside(d) + (d.name || 'an unnamed area') + ' (' + KINDS[d.kind].toLowerCase() + '): ' + (d.share >= 0.995 ? 'excluded.' : 'that part is excluded.')),
    closing.length > 0 ? plural(closing.length, 'withdrawal closes', 'withdrawals close') + (section && closing.length === 1 ? ' ' + share(closing[0].share) + ' of the section' : ' land here') + ' to ' + name + '.' : null].filter(Boolean);
  const evidence = section && place.scores.at.prospectivity ? place.scores.commodities.find((x) => x.code === c.code) : null;
  body.push(el('dl', { className: 'in-short' },
    ...fact('Claims', claims.length > 0, claims.length === 0 ? 'No open claim on record'
      : plural(claims.length, 'open claim') + ': ' + (kinds.includes(',') ? kinds : kinds.replace(/^\S+ /, '')) + (section && claimed >= 1 ? '; ' + claimed + '% of the section is claimed' : '')),
    ...fact('Surface', place.surface.length === 0 || notOpen >= 0.005, place.surface.length === 0 ? 'No manager on record'
      : place.surface.map((s) => (section ? share(s.share) + ' ' : '') + (AGENCIES[s.agency_code] || s.agency_code)).join(', ')),
    ...fact('Closures', closures.length > 0, ...(closures.length === 0 ? ['None mapped for ' + name] : closures.map((text) => el('div', {}, text)))),
    ...(evidence ? fact('Evidence', false, Math.round(evidence.mrds) + ' of 100, from ' + plural(evidence.points, 'mineral record') + ' here or within ' + place.scores.nearbyKm + ' km') : [])));

  // What to beware of. Never folded.
  const lines = [];
  for (const d of study) lines.push(el('li', {}, inside(d) + (d.name || 'an unnamed') + ' Wilderness Study Area: open, with stricter surface rules.'));
  for (const d of opened) lines.push(el('li', {}, inside(d) + (d.name || 'an unnamed area') + ' (' + KINDS[d.kind].toLowerCase() + '): counted as open.'));
  for (const r of place.rules) lines.push(el('li', {}, 'Your rule: ', el('a', { href: '/rules.html' }, r.label), ', set to ' + { closed: 'Closed', metals: 'Metals only', conditional: 'Conditional', open: 'Open' }[r.setting] + '.' + (r.reason ? ' ' + r.reason : '')));
  const named = (w) => section && w.sections.some((n) => Number(n) === Number(section.label));
  const mayClose = [...place.platChecks, ...place.shapelessWithdrawals.filter(named)].filter(mayClosePlat);
  for (const g of platGroups(mayClose)) lines.push(el('li', { className: 'bad' }, 'Check the Master Title Plat' + (g.share > 0 && section ? ', ' + g.most + share(g.share) + ' of the section' : '') + ': ' + g.why + ' What nothing else closes counts as open here, and a claim there could be void (' + g.cases.join(', ') + ').'));
  // A closure BLM records for this very section, though not where in it.
  const shapeless = place.shapelessWithdrawals.filter(closesFor);
  const unmapped = shapeless.filter(named);
  if (unmapped.length > 0) lines.push(el('li', { className: 'bad' }, plural(unmapped.length, 'withdrawal without an outline names', 'withdrawals without an outline name') + ' this section and ' +
    (unmapped.length === 1 ? 'closes' : 'close') + ' land to ' + name + ', not counted in the figures: ' + unmapped.map((w) => w.case_name || w.case_number).join(', ') + '.'));
  const elsewhere = shapeless.length - unmapped.length;
  if (elsewhere > 0) lines.push(el('li', {}, plural(elsewhere, 'withdrawal', 'withdrawals') + ' without an outline ' + (elsewhere === 1 ? 'names' : 'name') + ' this township, not counted here: see Surface and closures.'));
  if (place.withdrawals.some(inDoubt)) lines.push(el('li', { className: 'bad' }, 'Land here is closed except to metals, and counted as open to ' + name + '. ' + c.metals_doubt));
  const ground = place.estate.under;
  if (ground && ground.split >= 1) lines.push(el('li', {}, Math.round(ground.split) + '% is private land over federal minerals: possible under special rules, not counted as likely open.'));
  if (ground && ground.unshown >= 5) lines.push(el('li', { className: 'bad' }, Math.round(ground.unshown) + '% is federal land where the map shows no federal minerals open to claims. This does not change the availability score: check the Master Title Plat.'));
  if (place.state?.code === 'CA' && place.surface.some((s) => s.agency_code === 'USFS')) lines.push(el('li', {}, 'The Forest Service publishes few of its withdrawals in California: ask the ranger district.'));
  for (const x of place.candidates) lines.push(el('li', {}, 'In candidate ', el('a', { href: '/candidates.html?id=' + x.id }, x.name), ' (' + x.commodity.toLowerCase() + ', ' + x.status.toLowerCase() + ').'));
  if (lines.length > 0) body.push(el('ul', { className: 'facts' }, ...lines));
  body.push(el('p', { className: 'note caution' }, (setup.claims.asOf ? 'Claims as of ' + date(setup.claims.asOf) + '. ' : '') + 'Likely, never confirmed: check the Master Title Plat before staking.'));

  if (section) body.push(fold('scores', evidence ? 'prospectivity ' + Math.round(evidence.prospectivity) : '', scoreBlock(place)));

  if (claims.length > 0) body.push(fold('claims', count(claims.length), block('Open claims',
    place.claims.length === 0 ? null : el('p', { className: 'note' }, 'BLM maps most claims to the quarter section, so a footprint is not the true outline of the claim.'),
    place.claims.length === 0 ? null : table(CLAIM_HEAD, claimRows(place.claims)),
    place.placedClaims.length === 0 ? null : part('Claims without a shape, placed here',
      el('p', { className: 'note' }, 'BLM publishes no shape for these. The app places them on the section named for them; the position inside it is approximate.'),
      table(CLAIM_HEAD, claimRows(place.placedClaims, (p) => el('span', { className: 'note' },
        ' · ' + (p.quarters.length > 0 ? p.quarters.join(', ') + ' quarter' + (p.quarters.length > 1 ? 's' : '') : 'whole section') + ', from ' + BASES[p.basis] +
          (p.reading === 'plain_number' ? ', with its township or range read as a plain number' : ''))))))));

  const land = [part('Surface manager', place.surface.length === 0 ? el('p', { className: 'note' }, 'None on record.')
    : table(['Manager', 'Counts as', { text: 'Share', n: true }], place.surface.map((s) => row(
      AGENCIES[s.agency_code] || s.agency_code, LAND_CLASSES[s.land_class], num(section ? share(s.share) : '')))))];

  if (place.designations.length > 0) {
    land.push(part('Designations', table(['Name', 'Kind', 'Effect', { text: 'Share', n: true }], place.designations.map((d) => row(
      d.name || '(no name)', KINDS[d.kind], el('td', {}, d.closes_land ? 'Excluded' : 'Open, with a note', d.law ? el('span', { className: 'note' }, el('br'), d.law) : null), num(section ? share(d.share) : ''))))));
  }

  if (place.withdrawals.length > 0) {
    land.push(part('Withdrawals that close or may close land', table(['Case', 'Type and status', 'Effect', { text: 'Share', n: true }],
      place.withdrawals.map((w) => row(
        el('td', {}, w.case_name || '(no name)', el('br'), el('span', { className: 'note' }, w.case_number)),
        el('td', {}, w.type_name || w.product_name || w.product_code || '', el('br'), el('span', { className: 'note' }, w.disposition || '')),
        el('td', { className: closesFor(w) || inDoubt(w) ? 'bad' : null }, effectText(w), el('br'),
          el('span', { className: 'note' }, basisText(w)),
          w.reviewed ? null : tag('draft rule', 'The rule behind this has not been reviewed by the geologist yet.')),
        num(section ? share(w.share) : ''))))));
  }
  if (place.platChecks.length > 0) {
    land.push(part('Counted as open, but check the Master Title Plat', table(['Case', 'Type and status', 'Why to check', { text: 'Share', n: true }],
      place.platChecks.map((w) => row(
        el('td', {}, w.case_name || '(no name)', el('br'), el('span', { className: 'note' }, w.case_number)),
        el('td', {}, w.type_name || w.product_code || '', el('br'), el('span', { className: 'note' }, w.disposition || '')),
        el('td', {}, w.plat_note, w.outline_from ? el('span', { className: 'note' }, el('br'), 'BLM publishes no outline: drawn from the land listed in ' + w.outline_from + ', which may not be all of it.') : null),
        num(section ? share(w.share) : ''))))));
  }
  if (place.shapelessWithdrawals.length > 0) {
    const some = place.shapelessWithdrawals;
    land.push(part('Withdrawals without an outline',
      el('p', { className: 'note' }, 'BLM names this township for ' + (some.length === 1 ? 'this case' : 'these cases') + ' but publishes no outline, so ' + (some.length === 1 ? 'it is' : 'they are') +
        ' not counted from here.' + (some.some((w) => /wilderness/i.test(w.type_name || '')) ? ' A wilderness is usually counted already, as a designation.' : '') + ' Check the Master Title Plat.'),
      table(['Case', 'Type and status', 'Effect'], some.map((w) => row(
        el('td', {}, w.case_name || '(no name)', el('br'), el('span', { className: 'note' }, w.case_number), el('br'),
          el('span', { className: 'note' }, (w.sections.length > 1 ? 'Sections ' : 'Section ') + w.sections.map((n) => n.replace(/^0+(?=.)/, '')).join(', ') + ' named' +
            (w.acres >= 1 ? '; ' + count(Math.round(w.acres)) + ' acres in all' : ''))),
        el('td', {}, w.type_name || '', el('br'), el('span', { className: 'note' }, w.disposition || '')),
        el('td', { className: closesFor(w) || inDoubt(w) || mayClosePlat(w) ? 'bad' : null }, effectText(w)))))));
  }
  const open = place.openWithdrawals;
  if (open.count > 0) {
    land.push(el('details', {},
      el('summary', {}, plural(open.count, 'withdrawal case') + ' here ' + (open.count === 1 ? 'does' : 'do') + ' not close land' +
        (open.statusRecords > 0 ? ', ' + count(open.statusRecords) + ' of them historic Status Records' : '') + '.'),
      el('p', { className: 'note' }, 'Status Records are old entries with no date or name. Some may still be in force: check the Master Title Plat.'),
      table(['Case', 'Type and status', 'Why open'], open.first.map((w) => row(
        el('td', {}, w.case_name || '(no name)', el('br'), el('span', { className: 'note' }, w.case_number)),
        el('td', {}, w.type_name || w.product_name || w.product_code || '', el('br'), el('span', { className: 'note' }, w.disposition || '')),
        el('td', {}, basisText(w), w.reviewed ? null : tag('draft rule', 'The rule behind this has not been reviewed by the geologist yet.'))))),
      open.count > open.first.length ? el('p', { className: 'note' }, 'The first ' + open.first.length + ' are listed.') : null));
  }

  body.push(fold('land', closed.length + closing.length > 0 ? plural(closed.length + closing.length, 'closure') : 'no closure', block('Surface and closures', ...land)));

  const total = (list) => count(list.filter((x) => x.codes.includes(c.code)).length);
  const township = place.geochem?.figures.find((x) => x.code === c.code)?.score ?? null;
  body.push(fold('estate', place.estate.mapped ? '' : 'not mapped', estateBlock(place)));
  if (section) {
    body.push(fold('deposits', total(place.deposits), depositBlock(place)),
      place.minerals.some((m) => m.commodity === c.code) ? fold('minerals', evidence ? count(evidence.points) + ' counted' : '', mineralBlock(place)) : null,
      fold('reports', total(place.reports), reportBlock(place)),
      fold('assays', count(place.assays[c.code]?.total ?? 0), assayBlock(place)),
      fold('geochem', hasFigure(c) && township !== null ? Math.round(township) + ' of 100' : 'no figure', geochemBlock(place)),
      fold('potential', count(place.potential.length), potentialBlock(place)));
  }
  body.push(fold('survey', '', surveyBlock(place))); // also where there is no section: some big mines lie on such ground
  body.push(fold('about', '', block('About these figures', el('p', { className: 'note' },
    (place.estate.mapped ? 'The map of mineral ownership has gaps' : 'Mineral ownership is not mapped here') + ', and claims or withdrawals without a shape may be missing.' +
      (section ? ' A section is ground to stake with evidence of ' + setup.ground.evidence + ' or more from mineral records and at least ' + setup.ground.open + '% likely open.' : '')))));

  $('report-body').replaceChildren(...body.filter(Boolean));
  $('report').scrollTop = 0;
  map.getSource('selected').setData(section
    ? { type: 'FeatureCollection', features: [section.outline, ...(cell ? [cell.shape] : [])].map((geometry) => ({ type: 'Feature', geometry, properties: {} })) }
    : { type: 'Feature', geometry: { type: 'Point', coordinates: [place.point.lon, place.point.lat] }, properties: {} });
}

// The report takes the right side of the map. What stays in view keeps its
// place, and a point of interest that the report would cover is brought back.
function setReportOpen(open, lon, lat) {
  if ($('report').hidden === !open) return;
  const before = map.getContainer().clientWidth;
  $('report').hidden = !open;
  map.resize();
  const after = map.getContainer().clientWidth;
  map.panBy([-(before - after) / 2, 0], { animate: false });
  if (open && lon !== undefined && !map.getBounds().contains([lon, lat])) map.panTo([lon, lat], { animate: false });
}

let latestAsk = 0;
async function showPlace(lon, lat) {
  latestAsk += 1;
  const mine = latestAsk;
  setReportOpen(true, lon, lat);
  $('report-title').textContent = 'Reading the section';
  $('report-sub').textContent = '';
  $('report-body').replaceChildren();
  try {
    const place = await ask('/api/explorer/place?lon=' + lon.toFixed(6) + '&lat=' + lat.toFixed(6));
    await mapUp;
    if (mine === latestAsk) drawReport(place);
  } catch (err) {
    if (mine !== latestAsk) return;
    $('report-title').textContent = 'The report could not be read';
    $('report-sub').textContent = err.message;
  }
}

function closeReport() {
  latestAsk += 1;
  lastPlace = null;
  setReportOpen(false);
  map.getSource('selected').setData({ type: 'FeatureCollection', features: [] });
}

// -------------------------------------------------------------------- find

const COORDINATES = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/;
let findTimer = null;
let latestFind = 0;

function goTo(lon, lat) {
  map.jumpTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 13) });
  showPlace(lon, lat);
}

async function openClaim(serial) {
  $('find-results').hidden = true;
  try {
    const claim = await ask('/api/explorer/claims/' + encodeURIComponent(serial));
    if (claim.west === null) {
      $('find-note').textContent = claim.serial_number + ' has no shape and names no section the app could find, so it cannot be shown on the map.';
      return;
    }
    $('find-note').textContent = claim.placed
      ? claim.serial_number + ' has no shape of its own. It is shown on the section named for it.'
      : !claim.is_open ? claim.serial_number + ' is closed. This is where it was.' : '';
    map.fitBounds([[claim.west, claim.south], [claim.east, claim.north]], { padding: 80, maxZoom: 14, animate: false });
    showPlace((claim.west + claim.east) / 2, (claim.south + claim.north) / 2);
  } catch (err) {
    $('find-note').textContent = err.message;
  }
}

async function find() {
  const text = $('find-text').value.trim();
  latestFind += 1;
  const mine = latestFind;
  $('find-note').textContent = '';
  const list = $('find-results');
  if (text.length < 2 || COORDINATES.test(text)) { list.hidden = true; return; }
  try {
    const found = await ask('/api/explorer/claims?q=' + encodeURIComponent(text));
    if (mine !== latestFind) return;
    list.replaceChildren(...found.map((c) => el('li', {}, el('button', { type: 'button', className: 'plain', 'data-serial': c.serial_number },
      el('strong', {}, c.claim_name || '(no name)'), ' ' + c.serial_number + ' · ' + (c.geo_state || '') +
      (c.is_open ? '' : ' · closed') + (c.on_map ? '' : ' · not on the map')))));
    list.hidden = found.length === 0;
    if (found.length === 0) $('find-note').textContent = 'No claim has that serial number or a name starting that way.';
  } catch (err) {
    if (mine === latestFind) $('find-note').textContent = err.message;
  }
}

function submitFind(event) {
  event.preventDefault();
  clearTimeout(findTimer);
  const m = COORDINATES.exec($('find-text').value);
  if (m) {
    // Latitude first, as usually written; a first number beyond 90 can only be a longitude.
    let [lat, lon] = [Number(m[1]), Number(m[2])];
    if (Math.abs(lat) > 90) [lat, lon] = [lon, lat];
    // In this part of the world a longitude written without its minus sign is west.
    if (lon > 0) lon = -lon;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) { $('find-note').textContent = 'Those are not coordinates.'; return; }
    $('find-results').hidden = true;
    goTo(lon, lat);
    return;
  }
  const first = $('find-results').querySelector('button');
  if (first && !$('find-results').hidden) openClaim(first.dataset.serial); else find();
}

// ------------------------------------------------------------------- start

function drawDataNote() {
  const { claims, withdrawalsWithoutShape } = setup;
  const missing = claims.no_shape - claims.placed;
  const parts = [];
  if (claims.open === 0) parts.push('No claims are loaded yet.');
  if (missing > 0) {
    parts.push(plural(missing, 'open claim has', 'open claims have') + ' no shape and no section the app could find, so ' +
      (missing === 1 ? 'it is' : 'they are') + ' not on the map. Ground they cover can look open.');
  }
  if (withdrawalsWithoutShape > 0) {
    parts.push(plural(withdrawalsWithoutShape, 'withdrawal that closes land has', 'withdrawals that close land have') + ' no shape either.');
  }
  $('data-note').replaceChildren(parts.join(' ') + (parts.length > 0 ? ' ' : ''),
    el('a', { href: '/data-health.html' }, 'Data health'), ' has the counts by state.');
}

async function drawCandidates() {
  try {
    map.getSource('candidates').setData(await ask('/api/candidates/shapes'));
  } catch { /* the map works without them */ }
}

function pickCommodity(code) {
  if (!setup.commodities.some((c) => c.code === code)) return;
  state.commodity = code;
  $('commodity').value = code;
  remember();
  applyCommodity();
}

// The outline mode, and a link that asks for it: ?outline=new, &closed=serial number, or ?outline=12 for a saved one.
// The Commodities page links with ?commodity=cu&colour=ground.
function startOutline() {
  outline = createOutline({
    map, el, ask, send, commodity, setCommodity: pickCommodity, refusal: () => refusal(), onSaved: drawCandidates,
    onMode: (on) => {
      if (on) closeReport();
      map.getCanvas().style.cursor = on ? 'crosshair' : '';
      applyScores();
      drawZoomNote();
    },
  });
  const q = new URLSearchParams(location.search);
  const wanted = q.get('outline');
  if (q.get('colour') === 'ground') { state.colour = 'ground'; $('colour').value = 'ground'; }
  if (q.get('commodity')) pickCommodity(q.get('commodity'));
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  if (wanted === 'new' && q.get('closed')) outline.startOnClosed(q.get('closed'));
  else if (wanted === 'new') outline.startHere();
  else if (/^\d{1,9}$/.test(wanted ?? '')) outline.change(Number(wanted));
}

function problem(message) {
  $('map-problem').textContent = message;
  $('map-problem').hidden = false;
}

async function start() {
  try {
    setup = await ask('/api/explorer');
  } catch (err) {
    problem(err.message);
    return;
  }
  if (!setup.commodities.some((c) => c.code === state.commodity)) state.commodity = setup.commodities[0]?.code ?? null;
  $('commodity').replaceChildren(...setup.commodities.map((c) => el('option', { value: c.code, selected: c.code === state.commodity }, c.name + (c.followed ? '' : ' (no longer followed)') + ({ lease: ' (leased, not staked)', sale: ' (sold, not staked)' }[c.holding] ?? ''))));
  for (const box of document.querySelectorAll('#panel input[data-group]')) box.checked = isOn(box.dataset.group);
  $('colour').value = state.colour;
  $('estate-states').textContent = setup.mineralStates.length === 0 ? 'Not loaded yet.' : 'Mapped for ' + setup.mineralStates.join(', ') + ', from zoom 8. Elsewhere it is not known.';
  drawPanel();
  for (const panel of document.querySelectorAll('#panel .group')) {
    const { panel: name } = panel.dataset;
    panel.open = state.panels[name] ?? panel.open;
    panel.addEventListener('toggle', () => { state.panels[name] = panel.open; remember(); });
  }
  drawDataNote();

  try {
    map = new maplibregl.Map({
      container: 'map', style: buildStyle(), hash: true, minZoom: 3, maxZoom: 18,
      bounds: setup.extent ?? [-125, 31, -102, 49], fitBoundsOptions: { padding: 20 },
      dragRotate: false, pitchWithRotate: false, attributionControl: { compact: true },
    });
  } catch (err) {
    problem('The map could not start: ' + err.message);
    return;
  }
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');
  let tileProblems = 0;
  map.on('error', (event) => {
    // A background tile that fails leaves the data layers standing.
    if (event.sourceId === 'osm') return;
    tileProblems += 1;
    if (tileProblems === 3) problem('Some map data could not be read. Is the database running? See Data health.');
  });
  // Once the map has drawn a view without a failure, the warning goes.
  map.on('idle', () => {
    if (tileProblems === 0) $('map-problem').hidden = true;
    tileProblems = 0;
  });
  map.on('load', () => {
    map.addImage('staked', hatch(), { pixelRatio: 2 });
    map.addImage('plat-check', stripes(), { pixelRatio: 2 });
    map.addImage('deposit', diamond([63, 184, 165]), { pixelRatio: 2 });
    map.addImage('deposit-placer', diamond([154, 106, 0]), { pixelRatio: 2 });
    map.addImage('deposit-past', diamond([255, 255, 255]), { pixelRatio: 2 });
    map.addImage('assay-low', square([185, 179, 165]), { pixelRatio: 2 });
    map.addImage('assay-high', square([208, 138, 30]), { pixelRatio: 2 });
    map.addImage('assay-top', square([140, 28, 19]), { pixelRatio: 2 });
    map.addImage('report', sheet(), { pixelRatio: 2 });
    addLabels();
    for (const group of Object.keys(GROUPS)) applyVisibility(group);
    applyCommodity();
    applyClaimColour();
    drawZoomNote();
    drawCandidates();
    groundCells = createGroundCells({
      map, ask, send, commodity, wanted: () => inGround() && isStaked(commodity()) && map.getZoom() >= CELL_ZOOM,
      onLoaded: (townships) => {
        withCells = townships;
        applyStaked();
        // A report opened before its cell was read gets it now.
        if (!lastPlace?.section || lastCell || groundLevel() !== 'cell' || !inGround() || !groundCells.find(lastPlace.point.lon, lastPlace.point.lat)) return;
        const { scrollTop } = $('report');
        drawReport(lastPlace);
        $('report').scrollTop = scrollTop;
      },
      say: (text, failed = false) => {
        $('cells-note').textContent = text;
        $('cells-note').className = 'note' + (failed ? ' bad' : '');
        $('cells-retry').hidden = !failed;
      },
    });
    startOutline();
    mapIsUp();
    groundCells.refresh();
  });
  map.on('moveend', () => groundCells?.refresh());
  let wasNear = null;
  map.on('zoomend', () => {
    drawZoomNote();
    // The key of ground to stake is another one for townships, sections and 40-acre cells.
    const near = groundLevel();
    if (near !== wasNear && state.colour === 'ground' && map.getLayer('township-staked')) applyScores();
    wasNear = near;
  });
  map.on('click', (event) => {
    if (outlining()) { outline.click(event); return; }
    const { lng, lat } = event.lngLat;
    // Zoomed out, a click on a coloured township goes to its sections.
    if (inGround() && map.getZoom() < 11 && map.queryRenderedFeatures(event.point, { layers: ['township-ground-fill', 'township-deposit-fill'] }).some((f) => f.properties['w_' + commodity().code] > 0 || f.properties['d_' + commodity().code])) {
      map.easeTo({ center: [lng, lat], zoom: 11.5, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600 });
      return;
    }
    showPlace(lng, lat);
  });

  $('panel').addEventListener('change', (event) => {
    const group = event.target.dataset.group;
    if (!group) return;
    state.layers[group] = event.target.checked;
    remember();
    applyVisibility(group);
    drawPanel();
    drawZoomNote();
  });
  $('commodity').addEventListener('change', (event) => {
    state.commodity = event.target.value;
    remember();
    applyCommodity();
  });
  $('claim-colour').addEventListener('change', (event) => {
    state.claimColour = event.target.value;
    remember();
    applyClaimColour();
  });
  $('colour').addEventListener('change', (event) => {
    state.colour = event.target.value;
    remember();
    applyScores();
    drawZoomNote();
  });
  $('cells-retry').addEventListener('click', () => groundCells.retry());
  $('report-close').addEventListener('click', closeReport);
  $('find').addEventListener('submit', submitFind);
  $('find-text').addEventListener('input', () => {
    clearTimeout(findTimer);
    findTimer = setTimeout(find, 250);
  });
  $('find-results').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-serial]');
    if (button) openClaim(button.dataset.serial);
  });
}

start();
