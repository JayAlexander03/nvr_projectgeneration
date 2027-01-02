// The Explorer map. Every data layer comes from this PC's database through
// /tiles; only the background is fetched from OpenStreetMap.
import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';
import { atBlm } from '/blm.js';
import { cellLayers, createOutline } from '/outline.js';
import { platDoubt, platGroups, mayCloseTo } from '/plat.js';
import { CLOSURES, COMMON, MARK, USUAL, backToUsual, isOnAtFirst, nearOf, offers, panelKey, periodsOf, ticksOf } from '/views.js';
import { createStaking, emptyPoints, groupCard, operationCard, periodText, spanText, stakingFills, stakingMarks } from '/staking.js';
import { EDGES, MANAGERS, createLands, landAreas, landGround, landManagers, managerPaint, paleOf } from '/lands.js';
import { COLOR, broken, hatched, onPaper, rgbOf } from '/colours.js';
import { PAST_STRIPES_FROM, createPast, pastBlock, pastFills, pastMarks, pastSources, yearsText } from '/past.js';
import { FALLING_STRIPES_FROM, FAR, LISTS, WHENS, createFalling, fallingBlock, fallingFills } from '/falling.js';
import { shortTable, unfoldingRow } from '/rows.js';
import { byHolder, holdersText } from '/holders.js';
import { far, kindsText, kindsUpTo, notColoured, onlySupport, openGround, roomText, settingsText, stakingText, verdict } from '/answer.js';
import { createTileTrouble } from '/tile-trouble.js';
import { readCoordinates } from '/coordinates.js';
import { FAULT_GROUPS, createRocks, faultLines, rockBlock, rockFills } from '/rocks.js';
import { MEDIA, createSamples, drawKey, sampleBlock, sampleLayers } from '/geochem.js';
import { createBest } from '/best.js';
import { KINDS as WASTE_KINDS, SIZES as WASTE_SIZES, acresText, createWaste, nameOf as wasteName, typeOf as wasteType, wasteBlock, wasteLayers } from '/waste.js';
import { HUES, KIND_WORDS, NOT_OPEN, createRanked, targetLayers } from '/ranked.js';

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
// The same, for what the map draws: while one is on its way the map says that it is loading.
let asking = 0;
async function askForMap(url, options) {
  asking += 1;
  tellLoading();
  try {
    return await ask(url, options);
  } finally {
    asking -= 1;
  }
}
const send = (url, method, body) => ask(url, { method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

const AGENCIES = {
  BLM: 'Bureau of Land Management', USFS: 'Forest Service', PVT: 'Private', UND: 'Undetermined', ST: 'State',
  NPS: 'National Park Service', FWS: 'Fish and Wildlife Service', BIA: 'Bureau of Indian Affairs',
  DOD: 'Department of Defense', LG: 'Local government', USBR: 'Bureau of Reclamation',
  USACE: 'Army Corps of Engineers', DOE: 'Department of Energy', OTHFE: 'Other federal',
};
const LAND_CLASSES = { open: 'open, less closures and claims', private: 'possible, not recommended', excluded: 'closed' };
const KINDS = {
  own_area: 'Area of your own', manager_doubt: 'Land of another manager',
  wilderness: 'Wilderness', wilderness_study_area: 'Wilderness Study Area', national_monument: 'National monument',
  conservation_area: 'National conservation area', acec: 'Area of Critical Environmental Concern',
  wild_scenic_river: 'Wild and scenic river', recreation_area: 'Recreation area', acquired_land: 'Acquired land', other: 'Other designation',
};
// 'NE quarter', or 'SW of NE quarter-quarter' where the text is that fine.
const placedOn = ({ quarters, quarter_quarters: fine }) => [
  ...[[quarters.filter((q) => !fine.some((f) => f.endsWith(q))), 'quarter'], [fine.map((f) => f.slice(0, 2) + ' of ' + f.slice(2)), 'quarter-quarter']]
    .filter(([list]) => list.length > 0).map(([list, one]) => list.join(', ') + ' ' + one + (list.length > 1 ? 's' : ''))].join(' and ') || 'whole section';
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

// Lode claims cover minerals in solid rock, placer claims those in loose ground; mill and tunnel sites hold no minerals.
const CLAIM_COLOR = ['match', ['get', 'claim_type'], 'placer', COLOR.placer, ['mill site', 'tunnel site'], COLOR.site, COLOR.claim];
// Or by who holds them.
const TIER_COLOR = ['match', ['get', 'tier'], 'large', COLOR.large, 'tracked', COLOR.tracked, 'untracked', COLOR.untracked, 'private', COLOR.individual, COLOR.site];
const claimColour = () => (state.claimColour === 'tier' ? TIER_COLOR : CLAIM_COLOR);
const DENSITY = ['step', ['get', 'open_claims'], '#c6dbef', 10, '#6baed6', 50, '#3182bd', 200, '#08519c', 500, '#08306b'];

// Private land over federal minerals (split estate), by its share, and the figure of a township from its samples: where each step starts, its colour, and what the key says.
const SPLIT = [[1, '#d9eef0', '1% to 24% of the ground'], [25, '#9ad0d6', '25% to 49%'], [50, '#4ba7b3', '50% to 74%'], [75, COLOR.mineral, '75% to 94%'], [95, '#004552', '95% and more']];
// 40 to 60 is ordinary: often nothing was found there. So it stays pale. Low is blue, to stand apart from no figure.
const FIGURE = [[0, '#b4c7d1', 'Under 40: lower than usual'], [40, '#e3d8bb', '40 to 59: ordinary'], [60, '#cfa75a', '60 to 69'], [70, '#9c6a1c', '70 to 79'], [80, '#5a3406', '80 to 100: among the highest']];
const scoredFor = (colour) => (colour === 'ranked' ? setup.ranked.built : colour === 'staking' ? setup.staking.built : colour === 'falling' ? setup.falling.built : colour === 'lands' ? setup.lands.built : colour === 'rocks' ? setup.rocks.units.length > 0 : colour === 'past' ? setup.past.built : colour === 'waste' ? setup.waste.built : false);

// Land to check on the Master Title Plat is drawn from here: further out its stripes pass for strong evidence.
const CHECK_FROM = 10;

// Each tick box shows or hides these map layers.
const GROUPS = {
  claims: ['density-fill', 'claims-fill', 'claims-casing', 'claims-line', 'placed-fill', 'placed-casing', 'placed-line'],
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
  'township-figure': ['township-figure'],
  assays: ['assays'],
  reports: ['reports'],
  potential: ['potential-fill', 'potential-line'],
  'survey-places': ['survey-places'],
  districts: ['districts-line'],
  ...FAULT_GROUPS,
  estate: ['estate-fill'],
  split: ['township-scores-fill', 'section-scores-fill'],
  candidates: ['candidates-casing', 'candidates-line', 'candidates-rejected', 'candidate-labels'],
  grid: ['townships-line', 'sections-line', 'township-labels', 'section-labels'],
  background: ['osm'],
};
const GROUP_OF = Object.fromEntries(Object.entries(GROUPS).flatMap(([group, ids]) => ids.map((id) => [id, group])));


const saved = (() => {
  try { return JSON.parse(localStorage.getItem('nvr.explorer')) || {}; } catch { return {}; }
})();
// The map opens on ranked ground. Another view is kept only while this browser tab is open.
const REPORT_ZOOM = 11; // from here a click on recent staking reads the ground too, and any click takes the quarter section
const tiles = (name) => [location.origin + '/tiles/' + name + '/{z}/{x}/{y}.pbf?v=' + encodeURIComponent(setup.version)];
const VIEWS = ['ranked', 'staking', 'falling', 'lands', 'rocks', 'past', 'waste', ''];
const firstColour = (() => {
  try {
    const kept = sessionStorage.getItem('nvr.explorer.colour');
    return VIEWS.includes(kept) ? kept : 'ranked';
  } catch { return 'ranked'; }
})();
const state = {
  // The ticks: `layers` of what every view has, `ticks` of each view by itself. Ticks from before that hold for every view.
  layers: { ...saved.layers }, ...ticksOf(saved), panels: Object.fromEntries(Object.entries(saved.panels ?? {}).filter(([name]) => !name.startsWith('report-'))), commodity: saved.commodity || null, colour: firstColour, claimColour: saved.claimColour === 'tier' ? 'tier' : 'kind',
  // `days`, the period of ranked ground, and `step`, the length of a step of recent staking. A report goes by that of its view.
  ...periodsOf(saved),
  // Of ranked ground: the ranking, the least room for claims, how near to new claims evidence must lie (4 touching to 1 up to 5 km, 0 anywhere), the other commodities ticked, two extras, and only ground with every kind of evidence.
  also: Array.isArray(saved.also) ? saved.also : [], rank: saved.rank === 'close' ? 'close' : 'evidence',
  least: Number.isInteger(saved.least) && saved.least > 0 ? saved.least : null, near: nearOf(saved), carried: Boolean(saved.carried), shut: Boolean(saved.shut), top: Boolean(saved.top),
  // Of recent staking: Notices and Plans of Operations, and those entered before it.
  operations: saved.operations !== false, earlier: Boolean(saved.earlier),
  older: saved.older !== false, span: [1, 3, 5, 10].includes(saved.span) ? saved.span : 1, // the claims beyond the last step, and how many years of located ones
  year: null, who: null, type: '', tier: '', // of recent staking and falling open, never kept: the last year located, and the claims to leave (a company or claimant, a type, a group of holders)
  fallingList: LISTS.includes(saved.fallingList) ? saved.fallingList : 'closed', fallingWhen: WHENS.includes(saved.fallingWhen) ? saved.fallingWhen : 'recent', fallingFree: Boolean(saved.fallingFree), // of falling open
  onlyOpen: Boolean(saved.onlyOpen), // of open ground and lands
  years: [5, 10, 20, 0].includes(saved.years) ? saved.years : USUAL.years, pastHidden: Boolean(saved.pastHidden), // of closed claims: the period, and holders BLM hides
  wasteKind: WASTE_KINDS.some(([kind]) => kind === saved.wasteKind) ? saved.wasteKind : '', wasteLeast: WASTE_SIZES.includes(saved.wasteLeast) ? saved.wasteLeast : 0, wasteNear: Boolean(saved.wasteNear), wasteAll: Boolean(saved.wasteAll), // of mine waste
  media: Array.isArray(saved.media) ? MEDIA.map(([m]) => m).filter((m) => saved.media.includes(m)) : MEDIA.map(([m]) => m), // the kinds of sample drawn
  strength: saved.strength >= 10 && saved.strength <= 100 ? saved.strength : USUAL.strength, // how strong the geophysics picture is, in percent
};
// What a link from another page set holds for this visit only: the owner's own setting is kept, until it is changed here.
const LINKED = ['rank', 'days', 'step', 'least', 'near', 'top', 'operations', 'earlier', 'span', 'fallingList', 'fallingWhen', 'fallingFree'];
let linked = {}; // setting -> { was, now }
const underLink = (set) => {
  const before = LINKED.map((key) => [key, state[key]]);
  set();
  linked = Object.fromEntries(before.filter(([key, was]) => state[key] !== was).map(([key, was]) => [key, { was, now: state[key] }]));
};
// Once changed here, a setting is the owner's again, also when it is set back to what the link said.
const own = () => Object.fromEntries(Object.entries(linked).map(([key, { was }]) => [key, was]));
const remember = () => {
  if (setup) drawUsual();
  for (const key of Object.keys(linked)) if (state[key] !== linked[key].now) delete linked[key];
  try {
    localStorage.setItem('nvr.explorer', JSON.stringify({ mark: MARK, layers: state.layers, ticks: state.ticks, overlays: state.overlays, panels: state.panels, commodity: state.commodity, claimColour: state.claimColour, also: state.also, rank: state.rank, days: state.days, step: state.step, least: state.least, near: state.near, carried: state.carried, shut: state.shut, top: state.top, operations: state.operations, earlier: state.earlier, older: state.older, span: state.span, fallingList: state.fallingList, fallingWhen: state.fallingWhen, fallingFree: state.fallingFree, onlyOpen: state.onlyOpen, years: state.years, pastHidden: state.pastHidden, wasteKind: state.wasteKind, wasteLeast: state.wasteLeast, wasteNear: state.wasteNear, wasteAll: state.wasteAll, media: state.media, strength: state.strength, ...own() }));
    sessionStorage.setItem('nvr.explorer.colour', state.colour);
  } catch { /* private window */ }
};

// What was unfolded in the report stays so on the next ground, for as long as this browser tab is open: a new day starts with the short report.
const FOLDS = 'nvr.explorer.folds';
const folds = new Set((() => { try { return JSON.parse(sessionStorage.getItem(FOLDS)) ?? []; } catch { return []; } })());
function keepFold(box, name) {
  box.open = folds.has(name);
  box.addEventListener('toggle', () => {
    if (box.open) folds.add(name); else folds.delete(name);
    try { sessionStorage.setItem(FOLDS, JSON.stringify([...folds])); } catch { /* private window */ }
  });
  return box;
}

// Where the map was, for as long as this browser tab is open: the menu brings it back.
const PLACE = 'nvr.explorer.place';
const keepPlace = () => {
  try {
    const { lng, lat } = map.getCenter();
    sessionStorage.setItem(PLACE, JSON.stringify([lng, lat, map.getZoom()]));
  } catch { /* private window */ }
};
// Not for a link that asks for something else than an outline: its answer lies anywhere in the West.
function keptPlace() {
  if ([...new URLSearchParams(location.search).keys()].some((key) => key !== 'outline')) return null;
  try {
    const [lng, lat, zoom] = JSON.parse(sessionStorage.getItem(PLACE));
    return Math.abs(lng) <= 180 && Math.abs(lat) <= 85 && zoom >= 3 && zoom <= 18 ? { center: [lng, lat], zoom } : null;
  } catch { return null; }
}

let setup = null;
let map = null;
let mapIsUp;
const mapUp = new Promise((resolve) => { mapIsUp = resolve; }); // a place found before that waits for it
let lastPlace = null;
let ranked = null; // the colours of ranked ground, once the map is up
let staking = null; // recent staking, once the map is up
let falling = null; // falling open, once the map is up
let lands = null; // open ground and lands, once the map is up
let rocks = null; // geology, once the map is up
let samples = null; // the dots of the samples, once the map is up
let past = null; // closed claims by company, once the map is up
let waste = null; // mine waste, once the map is up
let wasteFound = null; // what its list was last drawn from
let outline = null; // the outline mode, once the map is up
const outlining = () => outline !== null && outline.active;

const commodity = () => setup.commodities.find((c) => c.code === state.commodity) || setup.commodities[0];

function buildStyle() {
  const sources = {
    osm: {
      type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    },
    selected: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    cells: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'id', tolerance: 0.1 },
    candidates: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    'staking-points': { type: 'geojson', data: emptyPoints },
    'staking-townships': { type: 'geojson', data: emptyPoints },
    'staking-names': { type: 'geojson', data: emptyPoints },
    ...pastSources,
  };
  for (const layer of setup.layers) {
    // Past zoom 14 the same tiles are stretched: shapes are exact enough there.
    sources[layer.name] = { type: 'vector', tiles: tiles(layer.name), minzoom: layer.minzoom, maxzoom: Math.min(layer.maxzoom ?? 14, 14), ...(layer.name === FAR ? { promoteId: 'plss_id' } : {}) };
  }
  for (const o of setup.overlays) {
    sources['overlay-' + o.name] = { type: 'raster', tiles: [location.origin + '/overlays/' + o.folder + '/{z}/{x}/{y}.webp'], tileSize: 256, minzoom: 3, maxzoom: o.maxzoom, bounds: o.bounds, attribution: o.credit };
  }
  const from = (name) => ({ source: name, 'source-layer': name });
  const closing = ['==', ['get', 'closes_land'], true];
  const layers = [
    { id: 'paper', type: 'background', paint: { 'background-color': COLOR.paper } },
    { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.45, 'raster-opacity': 0.9 } },

    { id: 'surface-fill', type: 'fill', ...from('surface'), paint: managerPaint },

    ...landManagers,
    // Over who manages the land, under all else that says something of the ground.
    ...setup.overlays.map((o) => ({ id: 'overlay-' + o.name, type: 'raster', source: 'overlay-' + o.name, layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0 } })),

    { id: 'estate-fill', type: 'fill', ...from('mineral-estate'), paint: {
      'fill-color': ['match', ['get', 'class'], 'hardrock', COLOR.mineral, ['not_hardrock', 'acquired'], COLOR.leased, COLOR.undecided], 'fill-opacity': 0.35, 'fill-antialias': false } },

    // Private land over federal minerals: under closures and the stripes over open ground.
    { id: 'township-scores-fill', type: 'fill', ...from('township-scores'), maxzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    { id: 'section-scores-fill', type: 'fill', ...from('section-scores'), minzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    { id: 'potential-fill', type: 'fill', ...from('potential'), paint: { 'fill-color': COLOR.potential, 'fill-opacity': ['match', ['get', 'rank'], 'high', 0.45, 0.18], 'fill-antialias': false } },
    { id: 'potential-line', type: 'line', ...from('potential'), paint: { 'line-color': COLOR.potential, 'line-width': ['match', ['get', 'rank'], 'high', 1.6, 0.7], 'line-opacity': 0.9 } },

    // Under the contacts of the rock units and the stripes over open ground.
    { id: 'township-figure', type: 'fill', ...from('township-scores'), layout: { visibility: 'none' }, paint: { 'fill-antialias': false } },
    ...rockFills,
    ...pastFills, // under the stripes over open ground, as are the next
    ...fallingFills,
    ...landGround,
    // Lines only: a coloured district would look like a judgement of the app.
    { id: 'districts-line', type: 'line', ...from('districts'), minzoom: 6, paint: { 'line-color': COLOR.survey, 'line-width': 1.4, 'line-dasharray': [4, 2] } },

    { id: 'designations-fill', type: 'fill', ...from('designations'), filter: closing,
      paint: { 'fill-color': COLOR.closed, 'fill-opacity': 0.3, 'fill-antialias': false } },
    { id: 'wsa-fill', type: 'fill', ...from('designations'), filter: ['!', closing],
      paint: { 'fill-color': COLOR.wsa, 'fill-opacity': 0.28, 'fill-antialias': false } },
    { id: 'open-withdrawals-line', type: 'line', ...from('open-withdrawals'), paint: { 'line-color': COLOR.opened, 'line-width': 1.8, 'line-dasharray': [1, 1.5] } },
    { id: 'withdrawals-fill', type: 'fill', ...from('withdrawals'), paint: { 'fill-color': COLOR.withdrawn, 'fill-opacity': 0.3 } },
    { id: 'withdrawals-line', type: 'line', ...from('withdrawals'), filter: ['==', ['get', 'effect'], 'closes'],
      paint: { 'line-color': COLOR.withdrawn, 'line-width': 1.2 } },
    { id: 'withdrawals-part-line', type: 'line', ...from('withdrawals'), filter: ['!=', ['get', 'effect'], 'closes'],
      paint: { 'line-color': COLOR.withdrawn, 'line-width': 1.2, 'line-dasharray': [3, 2] } },

    ...targetLayers,
    ...stakingFills,
    ...landAreas,

    { id: 'density-fill', type: 'fill', ...from('claim-density'), maxzoom: 10,
      paint: { 'fill-color': DENSITY, 'fill-opacity': 0.7, 'fill-outline-color': 'rgba(255,255,255,0.5)' } },
    { id: 'claims-fill', type: 'fill', ...from('claims'), minzoom: 10, paint: { 'fill-color': CLAIM_COLOR, 'fill-opacity': 0.14 } },
    ...cellLayers,
    // Over the scores and the cells of an outline: thin stripes, so that the colours below stay readable.
    { id: 'plat-check-fill', type: 'fill', ...from('plat-check'), minzoom: CHECK_FROM, paint: { 'fill-pattern': 'plat-check', 'fill-antialias': false } },
    { id: 'plat-check-line', type: 'line', ...from('plat-check'), minzoom: CHECK_FROM, paint: { 'line-color': COLOR.check, 'line-width': 2, 'line-dasharray': [4, 2] } },
    ...faultLines,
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
    ...sampleLayers,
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
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 2, 9, 3.5, 13, 6], 'circle-color': ['match', ['get', 'kind'], 'mine', COLOR.survey, '#ffffff'],
      'circle-stroke-color': ['match', ['get', 'kind'], 'mine', '#ffffff', COLOR.survey], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 12, 2] } },
    { id: 'deposits', type: 'symbol', ...from('deposits'), minzoom: 4, layout: {
      'icon-image': ['case', ['!', ['get', 'has_resource']], 'deposit-past', ['get', 'is_placer'], 'deposit-placer', 'deposit'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.35, 8, 0.65, 13, 1], 'icon-allow-overlap': true,
      'symbol-sort-key': ['case', ['get', 'has_resource'], 1, 0] } },

    ...stakingMarks,
    ...pastMarks,
    ...wasteLayers,
    // The section around the quarter selected.
    { id: 'selected-whole', type: 'line', source: 'selected', filter: ['==', ['get', 'around'], true], paint: { 'line-color': COLOR.ink, 'line-width': 1.5, 'line-dasharray': [3, 2] } },
    { id: 'selected-casing', type: 'line', source: 'selected', filter: ['!=', ['get', 'around'], true], paint: { 'line-color': '#ffffff', 'line-width': 5 } },
    { id: 'selected-line', type: 'line', source: 'selected', filter: ['!=', ['get', 'around'], true], paint: { 'line-color': COLOR.ink, 'line-width': 2.5 } },
    // Where no section is loaded, the point clicked.
    { id: 'selected-point', type: 'circle', source: 'selected', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 6, 'circle-color': COLOR.ink, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } },
  ];
  // From the start only what the view draws: the rest would be read for nothing, and seen until the map is up.
  const drawn = layers.map((layer) => (GROUP_OF[layer.id] ? { ...layer, layout: { ...layer.layout, visibility: isVisible(layer.id) ? 'visible' : 'none' } } : layer));
  ownSources = Object.keys(sources).filter((id) => id !== 'osm');
  return { version: 8, sources, layers: drawn };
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
    map.addLayer(label('township-labels', 'township-names', 10, ['get', 'label'], 13), 'selected-casing');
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

// Active claims are always drawn: no ground is judged without them.
const isOffered = (group) => offers(state.colour, group) || (outlining() && CLOSURES.includes(group)); // a candidate is not outlined without them
// The ticks of this view, or of all views for what every view has.
const viewName = () => state.colour || 'all';
const ticks = (group) => (COMMON.includes(group) ? state.layers : (state.ticks[viewName()] ??= {}));
const isOn = (group) => group === 'claims' || (isOffered(group) && (ticks(group)[group] ?? isOnAtFirst(state.colour, group)));
// Fills that would hide or be mistaken for the colours of the scores.
const UNDER_SCORES = ['density-fill', 'claims-fill', 'placed-fill', 'surface-fill', 'estate-fill', 'potential-fill'];
const UNDER_CELLS = [...UNDER_SCORES, 'designations-fill', 'wsa-fill', 'withdrawals-fill'];
const inRanked = () => state.colour === 'ranked' && scoredFor('ranked') && !outlining();
const inStaking = () => state.colour === 'staking' && scoredFor('staking') && !outlining();
const inFalling = () => state.colour === 'falling' && scoredFor('falling') && !outlining();
const inLands = () => state.colour === 'lands' && scoredFor('lands') && !outlining();
const inRocks = () => state.colour === 'rocks' && scoredFor('rocks') && !outlining();
const inPast = () => state.colour === 'past' && scoredFor('past') && !outlining();
const inWaste = () => state.colour === 'waste' && scoredFor('waste') && !outlining();
// That view draws the managers and the areas set apart itself, and can leave out all that is closed.
// Mineral ownership and private land over federal minerals take the ground from the solid colours, which turn to stripes; ownership takes it from those shares too.
const UNDER_FILLS = ['density-fill', 'claims-fill', 'placed-fill'];
const UNDER_LANDS = [...UNDER_FILLS, 'surface-fill', 'designations-fill', 'wsa-fill'];
const drawsLands = (group) => inLands() && ['surface', 'designations'].includes(group);
// Their colours would be mistaken for closed ground or cover it: there the areas set apart have an edge and a name only.
const edgesAreas = () => inRanked() || inFalling() || inWaste();
// What the view never draws, whatever else is ticked: such a layer is not listed.
const isLeftOut = (id) => (!isOffered(GROUP_OF[id]) ? true : GROUP_OF[id] === 'split' ? outlining() || !(inLands() || state.colour === '') : id === 'township-figure' ? outlining() || !(inRocks() || state.colour === '') : outlining() || inRanked() || inStaking() || inRocks() || inPast() || inFalling() || inWaste() ? UNDER_CELLS.includes(id)
  : inLands() ? UNDER_LANDS.includes(id) : Boolean(state.colour && scoredFor(state.colour)) && UNDER_FILLS.includes(id));
let hasCandidates = false; // until one is saved its tick and key have nothing to show
const isListed = (group) => (group !== 'candidates' || hasCandidates) && (drawsLands(group) || (group === 'designations' && edgesAreas()) || GROUPS[group].some((id) => !isLeftOut(id)));
// The figures of the townships take the ground for themselves, and give way to a geophysics picture.
const inFigure = () => isOn('township-figure') && isListed('township-figure') && setup.sampled && hasFigure(commodity()) && !overlay();
// Private land over federal minerals: in Open ground and lands below the stripes of the open ground, in the view of every layer instead of the claims and managers.
const inSplit = () => isOn('split') && isListed('split') && hasMinerals() && !(inLands() && state.onlyOpen) && !inFigure() && !overlay();
const hasMinerals = () => setup.mineralStates.length + setup.patentStates.length > 0;
// Where who owns the minerals is known, and what no colour means there.
const mineralText = () => [setup.mineralStates.length > 0 ? 'Mapped for ' + setup.mineralStates.join(', ') + '.' : null, setup.patentStates.length > 0 ? 'Worked out from land patents in ' + setup.patentStates.join(', ') + ': there, no colour means not known.' : null, 'No colour elsewhere means not mapped.'].filter(Boolean).join(' ');
const takesGround = () => isOn('estate') || isOn('split'); // of Open ground and lands
// Also what gives way for now. A picture of one state hides the claims per township of that state only (applyOverlay).
const isUnder = (id) => isLeftOut(id) || (id === 'density-fill' && Boolean(overlay()) && !overlay().state) || (inLands() && state.onlyOpen && ['withdrawals', 'estate'].includes(GROUP_OF[id]))
  || (GROUP_OF[id] === 'split' ? !inSplit() : state.colour === '' && [...UNDER_FILLS, 'surface-fill'].includes(id) && inSplit())
  || (id === 'township-figure' ? !inFigure() : inFigure() && UNDER_CELLS.includes(id)); // a closure tinting a figure would make it look like the next one up
const isVisible = (id) => isOn(GROUP_OF[id]) && !isUnder(id);
function applyVisibility(group, only) {
  for (const id of only ? [only] : GROUPS[group]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', isVisible(id) ? 'visible' : 'none');
  }
}

// The geophysics picture picked, if it was made on this PC. None while a candidate is outlined: the pale cells would take its colours.
const picked = () => setup.overlays.find((o) => o.name === state.overlays[viewName()]) ?? null;
const overlay = () => (outlining() || !isOffered('geophysics') ? null : picked());
function drawOverlay() {
  const shown = overlay();
  for (const o of setup.overlays) {
    map.setLayoutProperty('overlay-' + o.name, 'visibility', o === shown ? 'visible' : 'none');
    map.setPaintProperty('overlay-' + o.name, 'raster-opacity', state.strength / 100);
  }
  map.setFilter('density-fill', shown?.state ? ['!=', ['slice', ['get', 'plss_id'], 0, 2], shown.state] : null);
  $('overlay').value = picked()?.name ?? '';
  $('overlay').disabled = setup.overlays.length === 0;
  $('overlay-box').hidden = !shown;
  $('overlay-strength').value = String(state.strength);
  $('overlay-note').textContent = setup.overlays.length === 0 ? 'Not copied to this PC yet. Run: npm run geophysics' : shown ? shown.note + ' Approximate, and never used for ranking.' : picked() ? 'Not drawn while a candidate is outlined.' : '';
  if (shown) {
    const { colours, isSmooth, labels, unit } = shown;
    const [low, high] = [colours[0][0], colours.at(-1)[0]];
    const stops = isSmooth ? colours.map(([value, hex]) => hex + ' ' + ((100 * (value - low)) / (high - low)).toFixed(1) + '%')
      : colours.map(([, hex], i) => hex + ' ' + (100 * i) / colours.length + '% ' + (100 * (i + 1)) / colours.length + '%');
    $('overlay-ramp').style.background = 'linear-gradient(90deg, ' + stops.join(', ') + ')';
    $('overlay-ramp').setAttribute('aria-label', 'From blue, low, over green, yellow and red to pink, high');
    $('overlay-labels').replaceChildren(...labels.map((text, i) => el('span', {}, text + (i === labels.length - 1 ? ' ' + unit : ''))));
  }
}
function applyOverlay() {
  drawOverlay();
  Object.keys(GROUPS).forEach((group) => applyVisibility(group));
  applyLands();
  drawPanel();
  drawZoomNote();
}

// What a layer that starts closer in says until then: drawZoomNote takes it away.
function closer(from) {
  const x = el('span', { hidden: Boolean(map) && map.getZoom() >= from }, ' Zoom in to see them.');
  x.dataset.from = from;
  return x;
}

const stepRows = (steps) => steps.map(([, color, text]) => {
  const swatch = el('span', { className: 'swatch' });
  swatch.style.background = onPaper(color, 0.8);
  return el('li', {}, swatch, text);
});

// Only the layers this view can draw are listed. The key of a layer shows while the
// layer is on, and says so where it is not drawn for now, or only as outlines.
function drawPanel() {
  const c = commodity();
  $('about-figure').textContent = !inFigure() ? '' : 'The township figure: how high the ' + measured(c) + ' of sediment and soil samples stands among all samples in the eleven states. Ordinary rock such as ' + (['cr', 'ni', 'co', 'fe', 'cu', 'magnesite'].includes(c.code) ? 'basalt' : 'granite') + ' can give a high figure. ' + figureTest(c);
  document.querySelector('#panel ul[data-for="township-figure"]').replaceChildren(...stepRows(FIGURE), el('li', {}, 'No colour means not enough samples, not a low figure.'));
  document.querySelector('#panel ul[data-for="split"]').replaceChildren(...(!hasMinerals() ? [el('li', {}, 'Not loaded yet: run a sync from Data health.')] : [
    ...(inLands() ? [] : stepRows(SPLIT)), el('li', {}, 'The share of the ground, less what is closed or claimed. Never counted as likely open: special rules apply.'),
    el('li', {}, mineralText()), c.metals_doubt ? el('li', {}, 'Ground closed except to metals is counted in. ' + c.metals_doubt) : null, c.holding_note && !inLands() ? el('li', {}, c.holding_note) : null,
    isOn('estate') ? el('li', {}, 'Zoomed in, mineral ownership takes the place of these shares.') : null].filter(Boolean)));
  const manager = ([name, hex, codes]) => { const x = el('span', { className: 'swatch' }); x.style.background = onPaper(hex, paleOf(codes)); return el('span', {}, x, ' ' + name); };
  document.querySelector('#panel ul[data-for="surface"]').replaceChildren(el('li', {}, 'Who manages the land, not whether it is open.'), el('li', { className: 'managers' }, ...MANAGERS.map(manager)),
    el('li', {}, 'Claims can be made on BLM and Forest Service land' + (setup.lands.opened.length > 0 ? ', and on what you opened on the Rules page: ' + setup.lands.opened.map((code) => AGENCIES[code] ?? code).join(', ') : '') + '. Private: possible, not recommended.'));
  const boxes = [...document.querySelectorAll('#panel input[data-group]')];
  for (const box of boxes) box.closest('label').hidden = !isListed(box.dataset.group);
  $('layers-left').textContent = outlining() ? 'Some layers are not drawn while a candidate is outlined.' : state.colour ? 'The view Active claims and land managers has every layer.' : '';
  for (const key of document.querySelectorAll('#panel ul[data-for]')) {
    const group = key.dataset.for;
    const lines = GROUPS[group].filter((id) => !isUnder(id));
    const isEdged = group === 'designations' && edgesAreas();
    const isDrawn = lines.length > 0 || isEdged;
    key.hidden = !isOn(group) || !isListed(group);
    key.classList.toggle('undrawn', !isDrawn);
    key.querySelector('.drawn')?.remove();
    const why = outlining() ? 'while a candidate is outlined' : state.colour === '' && inFigure() ? 'under the township figures' : state.colour === '' && inSplit() ? 'while private land over federal minerals is ticked' : group === 'split' && overlay() ? 'over the geophysics picture' : 'in this view';
    const own = drawsLands(group);
    if (isEdged) key.append(el('li', { className: 'drawn' }, 'Edges and names only in this view'));
    else if (inLands() && state.onlyOpen && (own || !isDrawn)) key.append(el('li', { className: 'drawn' }, 'Left out: only ground likely open is shown'));
    else if (own && group === 'surface' && takesGround()) key.append(el('li', { className: 'drawn' }, 'Left out while ' + [isOn('estate') ? 'mineral ownership' : null, isOn('split') ? 'private land over federal minerals' : null].filter(Boolean).join(' or ') + ' is ticked, also where that is not mapped'));
    else if (own) key.append(el('li', { className: 'drawn' }, 'In this view: see the colours above'));
    else if (group === 'township-figure' && !isDrawn) key.append(el('li', { className: 'drawn' }, !setup.sampled ? 'Not worked out yet: run a sync from Data health.' : hasFigure(commodity()) ? 'Not drawn over the geophysics picture' : noFigure(commodity())));
    else if (!isDrawn) key.append(el('li', { className: 'drawn' }, 'Not drawn ' + why));
    else if (group === 'claims' && !isUnder('claims-fill')) { if (overlay()) key.append(el('li', { className: 'drawn' }, 'Claims per township are left out where the geophysics picture lies')); }
    else if (lines.length < GROUPS[group].length) key.append(el('li', { className: 'drawn' }, el('span', {}, 'Outlines only ' + why + '.', group === 'claims' ? closer(10) : null)));
  }
  for (const panel of document.querySelectorAll('#layers .group, #panel [data-panel="geochemistry"]')) {
    if (panel.dataset.panel === 'geophysics') { panel.hidden = !isOffered('geophysics'); panel.querySelector('.on-count').textContent = overlay() ? 'on' : ''; continue; }
    const listed = boxes.filter((box) => panel.contains(box) && isListed(box.dataset.group));
    const drawn = listed.filter(({ dataset: { group } }) => isOn(group) && (drawsLands(group) ? !state.onlyOpen && !(group === 'surface' && takesGround()) : (group === 'designations' && edgesAreas()) || GROUPS[group].some((id) => !isUnder(id))));
    // The claims are always drawn, so their key stays even while there is no tick to set.
    panel.hidden = listed.length === 0 && panel.dataset.panel !== 'claims';
    panel.querySelector('.on-count').textContent = listed.length === 0 ? '' : drawn.length + ' of ' + listed.length + ' on';
  }
  drawGaps();
}

// What the map leaves out or may have wrong, where ground then looks open. In every view, and never folded.
function drawGaps() {
  const { claims, closures, withdrawalsWithoutShape } = setup;
  const unplaced = claims.no_shape - claims.placed;
  const missing = [unplaced > 0 ? plural(unplaced, 'active claim') : null, withdrawalsWithoutShape > 0 ? plural(withdrawalsWithoutShape, 'withdrawal') : null].filter(Boolean);
  const old = [claims.isLate ? 'The claims are ' + plural(claims.days, 'day') + ' old' : null, closures?.isLate ? (claims.isLate ? 'the closed land is ' : 'The closed land is ') + plural(closures.days, 'day') + ' old' : null].filter(Boolean);
  const colours = (inRanked() && state.rank !== 'close') || inLands() || inWaste() || (showsStripesBox() && stripesOn());
  const lines = [
    claims.open === 0 ? 'No claims are loaded yet, so claimed ground looks open.' : null,
    missing.length > 0 ? missing.join(' and ') + (unplaced + withdrawalsWithoutShape === 1 ? ' is' : ' are') + ' not on the map, as BLM does not say where. Ground there can look open.' : null,
    old.length > 0 ? old.join(' and ') + ', so newer ones are not on the map.' : null];
  const unsure = (inRanked() ? chosen() : [commodity()]).filter((c) => c.metals_doubt && isStaked(c));
  if (unsure.length > 0 && colours && !outlining()) lines.push('On land closed except to metals, a claim for ' + unsure.map((c) => c.name.toLowerCase()).join(' or ') + ' may be void: ask the BLM state office.');
  $('gaps').replaceChildren(...lines.filter(Boolean).map((text, i) => el('span', {}, text, ...(i === 0 ? [' ', el('a', { href: '/data-health.html' }, 'Data health')] : []))));
  $('gaps').hidden = $('gaps').childElementCount === 0;
}

// The commodities whose samples can be compared, and those with a figure per township.
const isSampled = (c) => c.code === 'f' || hasFigure(c);
// What the samples were measured for, where it is not the mineral itself.
const measured = (c) => ({ ree: 'lanthanum, cerium and yttrium', f: 'fluorine', magnesite: 'magnesium', ba: 'barium' }[c.code] ?? c.name.toLowerCase());
const hasFigure = (c) => c.code in setup.geochem.tested;
const figureTest = (c) => 'Tested against known mines it scores ' + setup.geochem.tested[c.code].toFixed(2) + ', where 0.5 is chance and 1 is perfect.';
// Why the samples of a commodity are not used, and why it has no figure per township.
const whyUnsampled = (c) => c.name.toLowerCase() + ': ' + (setup.geochem.failed.includes(c.code) ? 'in the samples it is no higher at the known mines than elsewhere, so they would mislead.'
  : setup.geochem.untested.includes(c.code) ? 'too few mines of it are known to test whether the samples say anything.'
    : ['p', 'na'].includes(c.code) ? 'it is leased, not staked, so they were not worked out.'
      : 'they do not measure it in a useful way.');
const noSamples = (c) => 'The USGS samples are not shown for ' + whyUnsampled(c) + ' Laboratory analyses of it still count as evidence.';
const noFigure = (c) => (c.code === 'f' ? 'There is no township figure for fluorite: fluorine was measured in too few samples. Tick the samples to see them.' : 'No township figure for ' + whyUnsampled(c));
// Leased or sold by BLM: no ground to stake.
const isStaked = (c) => !['lease', 'sale'].includes(c.holding);

// Why no new candidate can be outlined for it, or ''.
const refusal = (c = commodity()) => (!isStaked(c) ? c.holding_note : c.followed ? '' : c.name + ' is no longer followed. Add it again on the Commodities page.');

// The commodities on show, the first one first.
const chosen = () => [commodity(), ...state.also.map((code) => setup.commodities.find((c) => c.code === code)).filter((c) => c && isStaked(c) && c.code !== commodity().code)].slice(0, HUES.length);

// The view picked: ranked ground, or the grid coloured for the commodity picked, by township and closer in by section.
function applyScores() {
  if (!falling) return; // before the map is up: what is chosen by then is drawn when it is
  drawOverlay();
  const c = commodity();
  const isScored = scoredFor(state.colour);
  const isRanked = state.colour === 'ranked';
  const paint = (id, field, steps) => {
    const value = ['coalesce', ['get', field], -1];
    map.setPaintProperty(id, 'fill-color', ['step', value, 'rgba(0,0,0,0)', ...steps.flatMap(([from, color]) => [from, color])]);
    map.setPaintProperty(id, 'fill-opacity', ['step', value, 0, steps[0][0], 0.8]);
  };
  paint('township-figure', 'g_' + c.code, FIGURE);
  // Of claims the mineral is not known: said beside the commodity where the view is about claims.
  $('any-mineral').hidden = outlining() || !(['staking', 'falling', 'past'].includes(state.colour) || (isRanked && state.rank === 'close'));
  for (const id of GROUPS.split) paint(id, 's_' + (c.is_metal ? 'metal' : 'nonmetal'), SPLIT);
  map.setLayerZoomRange('township-scores-fill', 0, isOn('estate') ? 8 : 11);
  map.setLayerZoomRange('section-scores-fill', isOn('estate') ? 24 : 11, 24);
  const isStaking = state.colour === 'staking';
  $('about-colour').textContent = isRanked ? rankedAbout() : isStaking && state.year ? 'Claims are dated by the day they were located, as the state listings give it. Only claims still active are counted. Zoomed out, a dot stands for the claims of one colour in one township. BLM draws most claims as whole quarter sections.'
    : isStaking ? 'Claims are dated by the day BLM entered them, typically two to three months after they were located; a month counts as 30 days. ' + firstDays() + 'BLM loaded its older records in January 2021, so those can only be called older. Claims of one holder that touch are one group, worked out for the newest colour; the other dots are the claims of one colour in one township. BLM draws most claims as whole quarter sections, so a group can look larger than it is.'
    : state.colour === 'falling' && isScored ? 'BLM gives no closing day and no reason. The day used is that of its last change to the record, which arrives in large batches, so it is approximate. The ground compared is the quarter sections BLM maps a claim on, not its own outline. An overdue payment is by the state listings' + (setup.falling.listedOn ? ', copied ' + date(setup.falling.listedOn) : '') + '; they can be weeks behind a payment, so such a claim may lapse, not will.'
    : state.colour === 'past' && isScored ? 'Ground of claims that have closed since 1976, by the day the last of them did' + (state.pastHidden ? '' : ' among those whose holder BLM names') + '. Holders are as BLM had them in March 2025, or as a later listing names them. Claims are placed by quarter section, so a holding can look larger than it was.'
    : state.colour === 'waste' && isScored ? 'Tailings, dumps, leach piles and slag as the USGS drew them from its topographic maps, and from its inventory of mine waste, which so far covers Arizona, Colorado, Montana, Nevada, New Mexico and Utah. A pile counts as on open ground where half of it lies there, or 5 acres. Shown only: no ranking reads it.'
    : state.colour === 'lands' && isScored ? 'Likely open: BLM or Forest Service land, and what you opened on the Rules page, under no closure, less the ground its active claims use. The Forest Service publishes few of its withdrawals in California, so its land there can look more open than it is. BLM names no parks, refuges or forests on its land map, only its manager.' : '';
  const isLands = state.colour === 'lands';
  const isRocks = state.colour === 'rocks';
  const isPast = state.colour === 'past';
  const isFalling = state.colour === 'falling';
  // Part of the Geology view, so its key stands by the rock units there; in the other views it is a layer like the rest.
  const chemistry = document.querySelector('#panel [data-panel="geochemistry"]');
  // Moved only when it has to be: moving it takes the keyboard off its tick boxes.
  const physics = document.querySelector('#layers [data-panel="geophysics"]');
  if (inRocks()) { if ($('rocks-box').nextElementSibling !== chemistry) $('rocks-box').after(chemistry); } else if (physics.previousElementSibling !== chemistry) physics.before(chemistry);
  for (const group of [chemistry, document.querySelector('#layers [data-panel="claims"]')]) group.open = isUnfolded(group);
  $('score-note').hidden = !((isRanked || isStaking || isLands || isRocks || isPast || isFalling || state.colour === 'waste') && (!isScored || outlining()));
  if (outlining()) $('score-note').textContent = scoredFor('ranked') && isStaked(c) ? 'While a candidate is outlined, the map shows only the evidence of ' + c.name.toLowerCase() + ', faintly, below the cells.' : 'The view is not coloured while a candidate is outlined.';
  else if (isRanked && !isScored) $('score-note').textContent = 'Not ranked yet: run a sync from Data health.';
  else if ((isStaking || isLands) && !isScored) $('score-note').textContent = 'Not worked out yet: run a sync from Data health.';
  else if (isRocks && !isScored) $('score-note').textContent = 'Not copied yet. Run: npm run sync -- rocks young-faults';
  else if (isFalling && !isScored) $('score-note').textContent = 'No closed claims are copied yet: run a sync from Data health.';
  else if (state.colour === 'waste' && !isScored) $('score-note').textContent = 'Not copied yet: run a sync from Data health.';
  else if (isPast && !isScored) $('score-note').textContent = 'Not copied yet. Run: npm run sync -- past-claims past-ground';
  $('ranked-box').hidden = !inRanked();
  applyRanked();
  drawBest();
  drawRankedPanel();
  $('staking-box').hidden = !inStaking();
  placeShared();
  drawSome();
  applyStaking();
  applyFalling();
  applyPast();
  applyWaste();
  applyLands();
  for (const box of document.querySelectorAll('#panel input[data-group]')) box.checked = isOn(box.dataset.group);
  Object.keys(GROUPS).forEach((group) => applyVisibility(group));
  drawSamples();
  drawPanel();
  drawMore();
}

// What several views share stands in the box of the one that is on.
function placeShared() {
  const place = (id, view, slot) => {
    $(id).hidden = view === null;
    const at = view && document.querySelector('#' + view + ' .' + slot);
    if (at && !at.contains($(id))) at.append($(id));
  };
  place('some', inStaking() ? 'staking-box' : inFalling() ? 'falling-box' : null, 'some-here');
  // The ground of an overdue claim is still claimed, so none of it is open.
  // A warning about the ground: under the colours of the view, or where there are none, below its box.
  const box = inRanked() ? 'ranked-box' : inStaking() ? 'staking-box' : inFalling() ? 'falling-box' : inPast() ? 'past-box' : inRocks() ? 'rocks-box' : inLands() ? 'lands-box' : inWaste() ? 'waste-box' : null;
  const home = document.querySelector(box ? '#' + box + ' .check-here' : '#check-home');
  if (!home.contains($('check-key'))) home.append($('check-key'), $('gaps'));
  place('stripes', inFalling() && state.fallingList === 'closed' ? 'falling-box' : inRocks() ? 'rocks-box' : inPast() ? 'past-box' : inStaking() ? 'staking-box' : inWaste() ? 'waste-box' : null, 'stripes-here');
}

// Whether a group of the panel is unfolded: as the geologist left it, or else as it starts.
const isUnfolded = ({ open, dataset: { panel } }) => state.panels[panelKey(panel, state.colour)] ?? (panel === 'geochemistry' ? state.colour === 'rocks' : panel === 'claims' ? state.colour === '' : open);

// What is not as usual among the settings that are folded away, view by view.
function foldedChanges() {
  const evidence = state.rank !== 'close';
  const others = evidence ? chosen().slice(1) : [];
  const holders = !$('some-tier-box').hidden && state.tier;
  const chosenOf = (id) => $(id).selectedOptions[0].textContent.toLowerCase();
  return {
    ranked: [state.least !== null && state.least !== setup.ranked.least ? 'room for ' + count(state.least) + ' or more' : null, evidence && state.top ? 'only ground with every kind of evidence' : null, evidence && showsCarried() ? 'ground with ' + weakText() + ' too' : null, evidence && showsShut() ? 'ground that is not open too' : null, others.length > 0 ? 'also ' + others.map((c) => c.name.toLowerCase()).join(', ') : null],
    staking: [state.who?.name, state.type ? 'only ' + chosenOf('some-type') : null, holders ? 'only ' + chosenOf('some-tier') : null, !state.older && !state.year ? 'no older claims' : null, !state.operations ? 'no Notices or Plans' : state.earlier ? 'older Notices and Plans too' : null],
    falling: [state.fallingFree && state.fallingList === 'closed' ? 'only with no active claim now' : null, state.type ? 'only ' + chosenOf('some-type') : null, holders ? 'only ' + chosenOf('some-tier') : null],
    past: [state.pastHidden ? 'holders BLM hides too' : null],
  };
}
function drawMore() {
  for (const [view, list] of Object.entries(foldedChanges())) $('more-' + view).querySelector('.changed').textContent = list.filter(Boolean).join('; ');
  drawUsual();
}

// What in the view on the map is not as usual: every choice that has an effect now, the ticks of the layers too.
function changes() {
  const shown = (id, value) => [...$(id).options].find((o) => o.value === String(value)).textContent;
  const close = state.rank === 'close';
  const main = {
    ranked: [close ? 'ranked by closeness' : state.near === USUAL.near ? null : isNearOnly() ? 'only ground ' + NEAR_WORDS[state.near] + ' new claims' : 'evidence far from new claims too', state.days !== USUAL.days ? 'claims of the ' + lastText(state.days) : null],
    staking: [state.year ? 'claims located in ' + spanText(state.year, state.span) : state.step !== USUAL.step ? 'a colour for every ' + periodText(state.step) : null],
    falling: [state.fallingList !== USUAL.fallingList ? 'claims with a payment overdue' : state.fallingWhen !== USUAL.fallingWhen ? 'closed: ' + shown('falling-when', state.fallingWhen).replace(/^[A-Z]/, (x) => x.toLowerCase()) : null],
    lands: [state.onlyOpen ? 'only ground likely open' : null],
    past: [state.years !== USUAL.years ? 'closed ' + yearsText(state.years) : null],
    waste: [state.wasteKind ? 'only ' + shown('waste-kind', state.wasteKind).toLowerCase() : null, state.wasteLeast ? shown('waste-least', state.wasteLeast) : null, state.wasteNear ? 'only near a mine with ' + commodity().name.toLowerCase() : null, state.wasteAll ? 'waste on ground that is not open too' : null],
  }[state.colour] ?? [];
  const layers = [...document.querySelectorAll('#panel input[data-group]')].filter(({ dataset: { group } }) => isOffered(group) && isListed(group) && isOn(group) !== isOnAtFirst(state.colour, group))
    .map((box) => box.closest('label').textContent.trim() + (isOn(box.dataset.group) ? ' on' : ' off'));
  if (showsStripesBox() && stripesOn() !== usualStripes()) layers.push('stripes ' + (stripesOn() ? 'on' : 'off'));
  if (isOn('samples') && state.media.length < USUAL.media.length) layers.push('some kinds of sample off');
  if (overlay()) layers.push('geophysics on');
  if (state.claimColour !== USUAL.claimColour) layers.push('claims coloured by claimant');
  return [...main, ...(foldedChanges()[state.colour] ?? []), ...(layers.length > 3 ? [layers.length + ' layer settings'] : layers)].filter(Boolean);
}
// Not before the map is up, nor while a candidate is outlined: the settings of the view are not in force then.
function drawUsual() {
  const list = !falling || outlining() ? [] : changes();
  $('usual-box').hidden = list.length === 0;
  $('usual-note').textContent = 'Not as usual: ' + list.join('; ') + '.';
  if (list.length > 0) $('usual-said').textContent = '';
}
// The commodity, the view and the place on the map stay.
function goBackToUsual() {
  for (const key of backToUsual(state, state.colour)) delete linked[key]; // also over what a link set for this visit
  $('some-who').value = '';
  $('some-note').textContent = '';
  remember();
  applyClaimColour();
  applyOverlay();
  applyScores();
  drawZoomNote();
  if (lastPlace) drawReport(lastPlace);
  $('colour').focus(); // the button is gone
  $('usual-said').textContent = 'This view is back to its usual settings.';
}

// Dark stripes over the ground likely open: all of it in Geology, Recent staking and Mine waste, and of closed claims only the ground they lay on.
const usualStripes = () => state.colour !== 'staking';
const stripesOn = () => ticks('stripes').stripes ?? usualStripes();
const showsStripesBox = () => !$('stripes').hidden && isStaked(commodity());
const showsStripes = () => stripesOn() && isStaked(commodity());
// In Open ground and lands: mineral ownership or private land over federal minerals has the ground, so what is open is striped instead of filled.
const isOverGround = () => takesGround() && !state.onlyOpen;
function applyLands() {
  const c = commodity();
  applyRocks();
  $('lands-box').hidden = !inLands();
  $('only-open').checked = state.onlyOpen;
  if (!lands) return;
  lands.apply({ on: inLands(), metal: c.is_metal, only: state.onlyOpen, managers: isOn('surface') && !takesGround(), shares: inSplit(), areas: isOn('designations'), striped: isOverGround(), edges: edgesAreas() && isOn('designations'), stripesAlone: (inRocks() || inStaking() || inWaste()) && showsStripes() });
  drawStripesKey();
  if (!inLands()) return;
  const isFar = map.getZoom() < lands.nearFrom;
  const swatch = (background, { opacity = 1, border = null, className = '' } = {}) => {
    const x = el('span', { className: 'swatch ' + className });
    x.style.background = background.startsWith('#') ? onPaper(background, opacity) : background;
    if (border) x.style.border = '2px solid ' + border;
    return x;
  };
  const [blm, usfs, ...others] = MANAGERS;
  const isStriped = isOverGround() && !isFar;
  const solid = isStriped ? [el('li', {}, swatch(hatched(COLOR.ink)), 'Dark stripes: likely open')] : [blm, usfs].map(([name, hex]) => el('li', {}, swatch(hex, { opacity: 0.85 }), name + ', likely open'));
  const shares = [el('li', {}, (isFar ? 'Private' : 'Under the stripes: private') + ' land over federal minerals, as a share of the township or, closer in, the section'), ...stepRows(SPLIT)];
  const rows = isFar && inSplit() ? shares : isFar ? [...solid, el('li', {}, ...[0.15, 0.35, 0.6, 0.85].map((opacity) => swatch(blm[1], { opacity })), 'Share of the township: up to 25%, 50%, 75%, and more')]
    : [...solid, el('li', {}, isStriped ? swatch(broken(COLOR.ink), { className: 'partly' }) : swatch(blm[1], { opacity: 0.5, className: 'partly' }), (isStriped ? 'Broken, with' : 'Lighter, with') + ' a dotted edge close in: partly claimed, check county records')];
  if (!isStriped && !(isFar && inSplit())) for (const code of setup.lands.opened) {
    const [name, hex] = MANAGERS.find(([, , codes]) => codes?.includes(code)) ?? MANAGERS.at(-1);
    rows.splice(2, 0, el('li', {}, swatch(hex, { opacity: 0.85 }), (AGENCIES[code] ?? name) + ', opened on the Rules page'));
  }
  if (!state.onlyOpen) {
    if (!isFar && isOn('surface') && !takesGround()) rows.push(el('li', {}, swatch(blm[1], { opacity: paleOf(blm[2]) }), swatch(usfs[1], { opacity: paleOf(usfs[2]) }), 'Pale: the same two, closed, claimed or outside the section grid'),
      el('li', { className: 'managers' }, ...others.map(([name, hex, codes]) => el('span', {}, swatch(hex, { opacity: paleOf(codes) }), ' ' + name))));
    if (!isFar && isOn('estate')) rows.push(el('li', {}, 'Between the stripes: who owns the minerals. ' + mineralText()));
    else if (!isFar && inSplit()) rows.push(...shares);
    if (isOn('designations')) for (const [status, text] of [['closed', 'Closed area, with its name'], ['study', 'Wilderness Study Area: open, stricter rules'], ['open', 'Opened on the Rules page']]) {
      if (setup.lands.statuses.includes(status)) rows.push(el('li', {}, swatch(status === 'closed' ? hatched(EDGES.closed, -45) : '#ffffff', { border: EDGES[status] }), text));
    }
  }
  $('lands-key').replaceChildren(...rows);
  $('lands-note').textContent = [isFar ? 'Zoom in for the ' + (inSplit() ? 'open ' : '') + 'ground itself' + (state.onlyOpen || (inSplit() && !isOn('estate')) ? '.' : isOn('estate') ? ' and who owns the minerals.' : isOn('surface') ? ' and who manages the rest.' : '.') : 'Click the ground for its report.', c.holding_note].filter(Boolean).join(' ');
}

function applyRocks() {
  $('rocks-box').hidden = !inRocks();
  if (!rocks) return;
  rocks.apply({ on: inRocks(), overPicture: Boolean(overlay()) || inFigure() });
  drawRockKey();
}

// The key: only the units in view, as the whole list has about a hundred.
function drawRockKey() {
  if (!rocks || !inRocks()) return;
  const zoom = map.getZoom();
  const isCovered = Boolean(overlay()) || inFigure();
  $('rocks-note').textContent = [isCovered ? 'Over the ' + (overlay() ? 'geophysics' : 'township figures') + ' only contacts and symbols are drawn' + (zoom < rocks.labelsFrom ? '; zoom in to see them.' : '.') : null, zoom < 9 ? 'Zoom in for the smaller bodies.' : null, 'From state maps: a line can be off by 500 m and more. Click for the rock and its formations.'].filter(Boolean).join(' ');
  $('rocks-key').replaceChildren(...rocks.inView().map((u) => {
    const swatch = isCovered ? null : el('span', { className: 'swatch' });
    if (swatch) swatch.style.background = onPaper(u.colour, rocks.opacity);
    return el('li', {}, swatch ?? '', el('span', {}, el('strong', {}, u.code), ' ' + u.name + (u.age ? ', ' + u.age : '')));
  }));
}

// The years of the located claims: the slider sets the last one. It is as long as the bars above it, so a last year that
// would begin the span before the first of them is moved on.
const firstEnd = () => setup.staking.firstYear + state.span - 1;
const endYear = (year) => Math.min(setup.staking.thisYear, Math.max(firstEnd(), year));
// Listings run months behind: in the first half of a year the year before says more.
const usualYear = () => endYear(new Date(Date.parse(setup.staking.asOf) - 180 * 86400000).getUTCFullYear());
const lastText = (days) => 'last ' + periodText(days).replace(/^1 /, '');
function showYears(year) {
  $('year-says').textContent = state.span === 1 ? 'The year' : 'The years';
  $('year-shown').textContent = spanText(year, state.span);
  $('staking-year').setAttribute('aria-valuetext', spanText(year, state.span));
}
// The first day of each colour, in words.
const firstDays = () => 'The colours begin on ' + (staking?.steps({ ...state, days: state.step }) ?? []).map((x) => x.since).filter(Boolean).join(', ') + '. ';
function applyStaking() {
  $('staking-days').value = String(state.step);
  $('staking-span').value = String(state.span);
  $('staking-by').value = state.year ? 'located' : 'entered';
  $('entered-box').hidden = Boolean(state.year);
  $('located-box').hidden = !state.year;
  if (state.year) {
    $('staking-year').value = String(state.year);
    showYears(state.year);
  }
  $('older').checked = state.older;
  $('older-box').hidden = Boolean(state.year);
  $('busiest-title').textContent = 'Busiest in view, ' + (state.year ? spanText(state.year, state.span) : lastText(state.step));
  $('operations').checked = state.operations;
  $('operations-key').hidden = !state.operations;
  $('earlier').checked = state.earlier;
  $('earlier').disabled = !state.operations;
  if (!staking) return;
  $('staking-key').replaceChildren(...staking.steps({ ...state, days: state.step }).map(({ colour, text, since }) => {
    const swatch = el('span', { className: 'swatch' });
    swatch.style.background = onPaper(colour, staking.opacity);
    return el('li', { title: since ? 'From ' + since : null }, swatch, text);
  }), state.year ? '' : el('li', {}, 'Counted back from ' + date(setup.staking.asOf) + '.'));
  for (const x of document.querySelectorAll('.operations-when')) x.textContent = state.earlier ? '; the older fainter' : ', ' + (state.year ? spanText(state.year, state.span) : lastText(state.step));
  staking.apply({ on: inStaking(), days: state.step, year: state.year, span: state.span, who: state.who, type: state.type, tier: state.tier, older: state.older, operations: state.operations, earlier: state.earlier });
}

// The choices that narrow the claims, of recent staking and falling open.
function drawSome() {
  if ($('some').hidden) return;
  const isStaking = inStaking();
  const holders = isStaking || state.fallingList === 'overdue'; // of a closed claim the holder is often not known
  $('some-who-box').hidden = !isStaking;
  $('some-tier-box').hidden = !holders;
  // A claim without a known holder has no location date and no payment date either.
  $('some-tier').querySelector('[value="none"]').disabled = !isStaking || Boolean(state.year);
  if ($('some-tier').querySelector('[value="none"]').disabled && state.tier === 'none') state.tier = '';
  $('some-type').value = state.type;
  $('some-tier').value = state.tier;
  if (document.activeElement !== $('some-who')) $('some-who').value = state.who?.name ?? '';
  $('some-clear').hidden = !((isStaking && state.who) || state.type || (holders && state.tier));
}

// Claims the company or claimant holds under another leader: the map draws them as the leader's.
function drawParty(found) {
  if (found?.problem) { $('shared-note').textContent = 'Its Notices and Plans, and the claims it holds with others, could not be read. ' + found.problem; return; }
  const shared = found?.shared ?? [];
  const n = shared.reduce((sum, s) => sum + s.claims, 0);
  $('shared-note').textContent = n === 0 ? '' : plural(n, 'more of its active claims is', 'more of its active claims are') + ' held with others and shown under ' + shared.slice(0, 3).map((s) => s.name).join(', ') + (shared.length > 3 ? ' and ' + plural(shared.length - 3, 'other') : '') + '.';
}

// The names to pick from, read when they are first needed.
let stakers = null;
async function readStakers() {
  if (stakers) return stakers;
  stakers = (await ask('/api/companies')).stakers;
  $('who-names').replaceChildren(...stakers.filter((s) => s.open > 0).map((s) => el('option', { value: s.name })));
  return stakers;
}
const whoOf = (s) => ({ companyId: s.companyId ?? null, name: s.name });

// A name typed into the box. One that matches no one changes nothing.
async function pickWho() {
  const typed = $('some-who').value.trim().toUpperCase();
  try {
    const found = typed === '' ? null : (await readStakers()).find((s) => s.name.toUpperCase() === typed);
    $('some-note').textContent = typed !== '' && !found ? 'No company or claimant has exactly that name. Pick one from the list.' : '';
    if (typed !== '' && !found) { $('some-who').value = state.who?.name ?? ''; return; }
    state.who = found ? whoOf(found) : null;
    applyScores();
  } catch (err) { $('some-note').textContent = err.message; }
}

function bars(id, list) {
  const most = Math.max(1, ...list.map(([, n]) => n));
  $(id).replaceChildren(...list.map(([name, n, isOn]) => {
    const bar = el('span', { className: isOn ? 'on' : null, title: name + ': ' + count(n) });
    bar.style.height = Math.max(1, (n / most) * 100) + '%';
    return bar;
  }));
  $(id).hidden = list.length < 2;
}

function applyFalling() {
  $('falling-box').hidden = !inFalling();
  const isClosed = state.fallingList === 'closed';
  $('falling-list').value = state.fallingList;
  $('falling-when').value = state.fallingWhen;
  $('falling-free').checked = state.fallingFree;
  $('falling-when-box').hidden = !isClosed;
  $('falling-free-box').hidden = !isClosed;
  if (!falling) return;
  const isFar = map.getZoom() < falling.from(state.fallingList);
  // How many claims a colour stands for is written in once they are counted.
  $('falling-key').replaceChildren(...falling.key({ list: state.fallingList, free: state.fallingFree }).filter((x, i) => isClosed || !isFar || i === 0).map(([colour, text, kind]) => {
    const swatch = el('span', { className: 'swatch' });
    swatch.style.background = onPaper(colour, falling.opacity);
    return el('li', {}, swatch, el('span', {}, isFar && !isClosed ? 'Townships with an overdue claim' : text), kind ? el('span', { className: 'counted', 'data-ground': kind }) : null);
  }), ...(isFar ? [el('li', {}, (isClosed ? 'A township has the colour of its best ground. ' : '') + 'Stronger: 10 claims or more, 50 or more.')] : []));
  falling.apply({ on: inFalling(), list: state.fallingList, when: state.fallingWhen, free: isClosed && state.fallingFree, type: state.type, tier: state.tier, stripes: showsStripes(), metal: commodity().is_metal });
}

const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
function drawFalling(found) {
  for (const x of $('falling-key').querySelectorAll('.counted')) x.textContent = found ? count(found.ground[x.dataset.ground] ?? 0) : '';
  if (!found) { $('falling-note').textContent = 'Counting the claims.'; return; }
  const { total, unmapped, ground, months } = found;
  const unknown = ground.unknown ?? 0;
  if (state.fallingList === 'closed') {
    // Every month from the first to the last, so that the row reads as a time line.
    const n = new Map(months);
    const all = [];
    for (let [year, month] = (months[0]?.[0] ?? '').split('-').map(Number); months.length > 0 && all.length < 240; [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1]) {
      const key = year + '-' + String(month).padStart(2, '0');
      all.push([monthFormat.format(new Date(key + '-01T00:00:00Z')), n.get(key) ?? 0]);
      if (key >= months.at(-1)[0]) break;
    }
    bars('month-bars', all);
    $('falling-note').textContent = total === 0 ? 'No claim closed under these choices.' : plural(total, 'claim') + ' closed' + (state.fallingFree ? '; only those with no active claim now are drawn' : '') + '.' + (unmapped > 0 ? ' ' + count(unmapped) + ' not on the map: BLM gave no shape.' : '') + (unknown > 0 && unknown !== unmapped ? ' Of ' + count(unknown) + ' the ground is not known.' : '');
  } else $('falling-note').textContent = total === 0 ? 'No claim is overdue under these choices.' : plural(total, 'active claim') + ' with a payment date that has passed.' + (unmapped > 0 ? ' ' + count(unmapped) + ' without a known township.' : '');
}

function applyPast() {
  $('past-box').hidden = !inPast();
  $('past-years').value = String(setup.past.years.indexOf(state.years));
  $('past-years').setAttribute('aria-valuetext', yearsText(state.years));
  $('past-period').textContent = yearsText(state.years);
  $('past-hidden').checked = state.pastHidden;
  if (!past) return;
  $('past-key').replaceChildren(...past.ages(state.years).map(([, colour, text]) => {
    const swatch = el('span', { className: 'swatch' });
    swatch.style.background = onPaper(colour, past.opacity);
    return el('li', {}, swatch, text);
  }));
  const isFar = map.getZoom() < 9;
  $('past-note').textContent = [isFar ? 'Paler: fewer claims in the township (under 10, under 50, 50 and more).' : null, state.pastHidden ? null : 'Ground whose holder BLM hides or does not name is blank, unless you add it under More settings; an age is that of the last holder named.'].filter(Boolean).join(' ');
  past.apply({ on: inPast(), period: state.years, hidden: state.pastHidden, stripes: showsStripes(), metal: commodity().is_metal });
}

function drawStripesKey() {
  const c = commodity();
  $('open-stripes').checked = stripesOn();
  $('stripes-key').hidden = !stripesOn();
  const from = inFalling() ? FALLING_STRIPES_FROM : inPast() ? PAST_STRIPES_FROM : lands.nearFrom;
  $('stripes-name').textContent = inRocks() || inStaking() || inWaste() ? 'Stripes over ground likely open' : 'Stripes where this ground is likely open';
  $('stripes-key').textContent = !isStaked(c) ? c.holding_note
    : [map.getZoom() < from ? 'Zoom in to see the stripes.' : 'Dark stripes: likely open to ' + c.name.toLowerCase() + '. Broken, with a dotted edge close in: partly claimed, check county records.', c.holding_note].filter(Boolean).join(' ');
  drawGaps();
}

// The largest holders in view: the key to the names, and a way to them without a mouse.
function drawLargest(found) {
  // The list comes a moment after the map has moved: a holder that had the keyboard keeps it.
  const held = $('largest').contains(document.activeElement) ? document.activeElement.firstChild.textContent : null;
  $('largest').replaceChildren(...(found?.parties ?? []).map((p) => {
    const button = el('button', { type: 'button', className: 'plain' }, el('span', {}, p.name), el('span', {}, count(p.claims)));
    button.addEventListener('click', () => {
      frame(p.groups[0]);
      cameFrom = p.name;
      showPlace(...p.groups[0].at).then(toReport);
    });
    return el('li', {}, button);
  }));
  if (held !== null) ([...$('largest').querySelectorAll('button')].find((b) => b.firstChild.textContent === held) ?? $('past-years')).focus();
  $('largest-note').textContent = !found ? 'Reading the claims.' : found.parties.length === 0 ? 'No holder with five closed claims or more in view.'
    : [found.total > found.parties.length ? plural(found.total - found.parties.length, 'more holder') + ' in view.' : null, 'Click the ground for who held it.'].filter(Boolean).join(' ');
}

function applyWaste() {
  const c = commodity();
  $('waste-box').hidden = !inWaste();
  $('waste-kind').value = state.wasteKind;
  $('waste-least').value = String(state.wasteLeast);
  $('waste-near').checked = state.wasteNear;
  $('waste-commodity').textContent = c.name.toLowerCase();
  $('waste-all').checked = state.wasteAll;
  const sign = (...dots) => el('li', {}, ...dots);
  const dot = (colour, more = '') => { const x = el('span', { className: 'dot' + more }); x.style.setProperty('--waste', colour); return x; };
  $('waste-key').replaceChildren(...WASTE_KINDS.filter(([kind]) => !state.wasteKind || kind === state.wasteKind).map(([, name, colour]) => sign(dot(colour, ' waste'), name)),
    sign(dot(COLOR['other-waste'], ' waste'), 'Full: half of it, or 5 acres, likely open; ' + (showsStripes() ? 'the stripes show which part' : 'a click says how much')), sign(dot(COLOR['other-waste'], ' waste ring'), 'A ring: partly claimed, check the county records'), ...(state.wasteAll ? [sign(dot(COLOR['other-waste'], ' waste pale'), 'Pale: not on ground likely open')] : []));
  $('waste-note').textContent = [state.wasteNear ? 'Near: a mine on record within 1 km that names ' + c.name.toLowerCase() + ', or the inventory does. It only hints at what the pile holds.' : null, state.wasteLeast ? 'The places known as a point only have no size and are left out.' : null, isStaked(c) ? null : c.holding_note].filter(Boolean).join(' ');
  if (inWaste() && wasteFound) drawWaste(wasteFound); // another commodity can have other doubts about the same ground
  waste?.apply({ on: inWaste(), kind: state.wasteKind, least: state.wasteLeast, near: state.wasteNear ? c.code : null, all: state.wasteAll, metal: c.is_metal });
}

// The largest in view: first by the acres likely open, then by those on ground partly claimed.
function drawWaste(found) {
  wasteFound = found;
  const held = $('waste-list').contains(document.activeElement) ? document.activeElement.dataset.block : null;
  $('waste-list').replaceChildren(...(found?.list ?? []).map((w) => {
    const button = el('button', { type: 'button', className: 'plain', 'data-block': w.id },
      el('span', {}, wasteName(w), el('span', { className: 'note' }, ' ' + [w.name ? wasteType(w) : null, w.ground === 'partly' ? 'partly claimed' : w.ground === 'free' && w.partly >= 0.1 ? acresText(w.partly) + ' more partly claimed' : w.ground === 'none' ? 'not open' : null].filter(Boolean).join(', ')),
        platDoubt(w.doubt, { isMetal: commodity().is_metal, metalsDoubt: commodity().metals_doubt }) ? el('span', { className: 'note doubt' }, ' may not be open') : null),
      el('span', {}, acresText(w.acres === null || w.ground === 'none' ? w.acres : w.ground === 'free' ? w.free : w.free + w.partly)));
    button.addEventListener('click', () => { cameFrom = w.id; goTo(w.lon, w.lat).then(toReport); });
    return el('li', {}, button);
  }));
  if (held !== null) ([...$('waste-list').querySelectorAll('button')].find((b) => b.dataset.block === held) ?? $('waste-kind')).focus();
  $('waste-count').textContent = !found ? 'Reading the mine waste.' : [found.total === 0 ? 'None in view under these choices.' : plural(found.total, 'place') + ' in view: ' + count(found.free) + ' on ground likely open, ' + count(found.partly) + ' partly claimed' + (found.total > found.free + found.partly ? ', ' + count(found.total - found.free - found.partly) + ' not open' : '') + '. Acres are those likely open, or partly claimed where the line says so' + (state.wasteAll ? ', and of the whole pile where it is not open' : '') + '.',
    found.noSize > 0 ? plural(found.noSize, 'more place', 'more places') + ' without a size.' : null].filter(Boolean).join(' ');
}

// After a sync or an edit elsewhere: the new groups, and tiles that name them.
async function refreshStaking() {
  const fresh = await ask('/api/explorer');
  for (const key of ['version', 'staking', 'claims', 'closures', 'withdrawalsWithoutShape']) setup[key] = fresh[key];
  readAgain(); // first: setTiles leaves a tile that failed waiting for ever
  for (const name of ['staking-groups', 'claims', 'placed-claims', 'operations']) map.getSource(name).setTiles(tiles(name));
  staking.refresh(fresh.staking.asOf);
  drawGaps();
  applyStaking();
}

// The busiest in view: the key to the labels, and a way to them without a mouse. The first eight have a label; the rest are listed when asked for.
const FIRST_STAKERS = 8;
let stakersListed = FIRST_STAKERS;
let busiestFound = null;
$('busiest-more').addEventListener('click', () => {
  stakersListed = (busiestFound?.parties.length ?? 0) > stakersListed ? stakersListed + 25 : FIRST_STAKERS;
  drawBusiest(busiestFound);
});
function drawBusiest(found) {
  busiestFound = found;
  const inView = found?.parties.length ?? 0;
  $('busiest-more').hidden = inView <= FIRST_STAKERS;
  $('busiest-more').textContent = inView > stakersListed ? 'Show ' + count(Math.min(25, inView - stakersListed)) + ' more stakers' : 'Show the first ' + FIRST_STAKERS + ' only';
  $('busiest').replaceChildren(...(found?.parties ?? []).slice(0, stakersListed).map((p) => {
    const button = el('button', { type: 'button', className: 'plain' }, el('span', {}, p.name), el('span', {}, count(p.claims)));
    button.addEventListener('click', () => {
      frame(p.group);
      cameFrom = p.name;
      if (state.year) ask('/api/explorer/located/' + encodeURIComponent(p.group.serial)).then(({ place }) => showPlace(...(place ?? p.group.at))).then(toReport).catch((err) => { $('busiest-note').textContent = err.message; });
      else showStaking({ ids: [p.group.id], serials: [] }, ...p.group.at);
    });
    return el('li', {}, button);
  }));
  // Of the steps drawn: 5 is all that is older.
  const isWhole = found?.isWhole !== false; // the older claims are in too
  const earlier = Object.entries(found?.missingOf ?? {}).reduce((sum, [step, n]) => sum + (step === '5' && !state.older ? 0 : n), 0);
  $('busiest-note').textContent = !found ? 'Reading the claims.' : [found.inView === 0 ? (state.who || state.type || state.tier || state.year ? 'No such claims' : 'No claims') + (state.year ? '' : ' of the ' + lastText(state.step)) + ' in view.' : found.inView > stakersListed ? count(stakersListed) + ' of ' + plural(found.inView, 'staker') + ' in view.' : null, isWhole ? null : found.problem ?? 'Reading the older claims.'].filter(Boolean).join(' ');
  if (found?.located) {
    const { total, undated, years } = found.located;
    const n = new Map(years.map((y) => [y.year, y.n]));
    bars('year-bars', Array.from({ length: setup.staking.thisYear - setup.staking.firstYear + 1 }, (_, i) => setup.staking.firstYear + i).map((y) => [y, n.get(y) ?? 0, y > state.year - state.span && y <= state.year]));
    $('located-note').textContent = plural(total, 'claim') + ' still active; closed ones are not counted.' + (state.year >= usualYear() ? ' The last months are thin: listings run months behind.' : '') + (undated > 0 ? ' ' + plural(undated, 'more has', 'more have') + ' no location date.' : '');
  }
  const o = found?.operations;
  const [listed, unplaced] = !o ? [0, 0] : state.earlier ? [o.all, o.allMissing] : [o.recent, o.recentMissing];
  $('operations-note').hidden = !state.operations;
  // The claims of all ages are drawn, of the cases only the newest unless asked for more.
  $('operations-note').textContent = [state.who ? 'Only the cases that name ' + state.who.name + '.' : null, state.type || state.tier ? 'Claim type and holder do not apply to them.' : null].filter(Boolean).join(' ');
  if ($('operations-note').textContent === '') $('operations-note').hidden = true;
  // Everything that is counted but not drawn, in one line.
  const lost = [found?.missing > 0 ? plural(found.missing, state.year ? 'claim' : 'new claim') : null, earlier > 0 ? plural(earlier, 'earlier claim') : null,
    state.operations && !state.who && unplaced > 0 ? count(unplaced) + ' of ' + count(listed) + ' Notices and Plans' : null].filter(Boolean);
  $('missing-note').hidden = lost.length === 0 || !isWhole;
  $('missing-note').textContent = 'Not on the map, no known place: ' + lost.join(', ') + '.';
}
// With the report open first, since it takes part of the map. `near`: close enough for the report on the section.
const frame = ({ box, at }, near) => {
  setReportOpen(true);
  map.fitBounds([[box[0], box[1]], [box[2], box[3]]], { padding: 60, maxZoom: 13, animate: false });
  if (near && map.getZoom() < REPORT_ZOOM) map.jumpTo({ center: at, zoom: REPORT_ZOOM });
};

// How many kinds of evidence there can be for a commodity: not every one is on every list.
const mostKinds = (c) => setup.ranked.possible[c.code]?.rank || 3;
// Why there are fewer than three, or ''.
function fewerText(c) {
  const most = setup.ranked.possible[c.code];
  if (!most || most.rank === 0 || most.rank === 3) return '';
  const lacking = [most.record ? null : 'mineral record', most.geochem ? null : 'geochemistry', most.deposit ? null : 'known deposit'].filter(Boolean).join(' or ');
  return ' No ' + lacking + ' of ' + c.name.toLowerCase() + ' counts anywhere here, so ' + most.rank + (most.rank === 1 ? ' kind is' : ' kinds are') + ' the most it can have.';
}

// What counts as evidence now, in words, from the Rules page.
function countedText() {
  const { samples, records, kinds, km } = setup.ranked.rules;
  const those = (role) => Object.keys(samples).filter((m) => samples[m] === role).map((m) => KIND_WORDS[m]).join(' and ');
  return 'Evidence is yes or no, never a grade. Three kinds count once each within ' + km + ' km: a mineral record' + (records.length < kinds.length ? ' (' + (records.map((k) => KIND_WORDS[k]).join(', ') || 'none') + ')' : '') +
    ', geochemistry' + (those('evidence') ? ' (' + those('evidence') + ', with a real value in the upper half)' : ' (none counts)') + ', and a known USGS deposit.' +
    (those('support') ? ' Of ' + those('support') + ', which water carried, a good one only adds to ground that has other evidence.' : '');
}

function rankedAbout() {
  if (!scoredFor('ranked')) return '';
  const c = commodity();
  const found = setup.ranked.found.find((g) => g.code === c.code);
  return (state.rank === 'evidence' ? (found ? plural(found.sections, 'section has', 'sections have') + ' likely open ground with evidence of ' + c.name.toLowerCase() + ', in a block with room for ' + count(setup.ranked.least) + ' claims or more. ' : '') + countedText() + fewerText(c)
    : 'Ranked by how near the ground is to claims BLM entered lately, whatever they are for: touching, then up to 1, 2.5 and 5 km. Many claims, new ones and larger companies make it darker. Evidence plays no part.') +
    (isNearOnly() ? ' How near new claims lie is measured from the likely open ground of each section to the shapes BLM draws, mostly whole quarter sections. It hides ground and changes no rank; the room is still that of the whole block.' : '') +
    ' A block is likely open ground of one rank side by side in one township; the room counts full lode claims of 20.66 acres. A claim whose true outline is known closes exactly that. Elsewhere BLM only names the quarter section, so the acres of its claims are taken off.';
}

// Evidence only near claims entered lately: a choice that hides ground, and leaves rank and room as they are.
const NEAR_WORDS = { 4: 'touching', 3: 'within 1 km of', 2: 'within 2.5 km of', 1: 'within 5 km of' };
const leastRoom = () => state.least ?? setup.ranked.least;
const isNearOnly = () => state.rank !== 'close' && state.near > 0;
// How near closed ground lies is not worked out, so the two choices do not go together.
const showsShut = () => state.shut && !isNearOnly();
// Ground with samples that only support: 'only stream sediment or concentrates', or '' where the Rules page sets none so.
const weakText = () => onlySupport(setup.ranked.rules.samples);
// It never has every kind of evidence.
const showsCarried = () => state.carried && !state.top && weakText() !== '';
// Of only the ground with every kind of evidence: the most kinds each commodity can have.
const topOf = (list) => (state.top ? Object.fromEntries(list.map((c) => [c.code, mostKinds(c)])) : null);
const nearRead = new Map(); // question -> what the app answered and when: { sections, carried, townships, at } or { error, at }; null while first read
const nearAsked = new Set(); // the questions under way
const KEPT = 120000; // ms, as long as a browser keeps a tile
const nearQuestion = (c) => new URLSearchParams({ commodity: c.code, days: state.days, ring: state.near, least: leastRoom() }).toString();
// The answer for each commodity on the map, asked for where it is not there yet. Null: the choice is off.
function nearNow() {
  if (!inRanked() || !isNearOnly()) return null;
  const wanted = chosen().filter(isStaked);
  for (const c of wanted) {
    const question = nearQuestion(c);
    const had = nearRead.get(question);
    // One that failed is asked again with a later change, and an old one too: it stays on the map meanwhile.
    if (nearAsked.has(question) || (had && Date.now() - had.at < (had.error ? 5000 : KEPT))) continue;
    nearAsked.add(question);
    if (!had || had.error) nearRead.set(question, null);
    ask('/api/explorer/near?' + question).then((found) => nearRead.set(question, { ...found, at: Date.now() }), (err) => nearRead.set(question, { error: err.message, at: Date.now() })).then(() => {
      nearAsked.delete(question);
      // Only the map and its note: a number may just be typed in the panel.
      if (inRanked() && isNearOnly() && chosen().filter(isStaked).some((x) => nearQuestion(x) === question)) { applyRanked(); drawRankedNote(); }
    });
  }
  return { ring: state.near, days: state.days, townships: Object.fromEntries(wanted.map((c) => [c.code, nearRead.get(nearQuestion(c))?.townships])) };
}
// What keeps that ground from being shown, for now: never folded.
function nearText() {
  if (!isNearOnly()) return null;
  const wanted = chosen().filter(isStaked);
  if (wanted.length === 0) return null;
  const answers = wanted.map((c) => nearRead.get(nearQuestion(c)));
  const failed = answers.find((a) => a?.error);
  if (failed) return 'The townships near new claims could not be read: ' + failed.error;
  if (answers.some((a) => !a)) return 'Looking for the ground near new claims.';
  return null;
}
// How much ground the map shows near new claims, once it is known.
function nearCount() {
  const wanted = chosen().filter(isStaked);
  const answers = wanted.map((c) => nearRead.get(nearQuestion(c)));
  if (!isNearOnly() || wanted.length === 0 || answers.some((a) => !a || a.error)) return null;
  return 'Only ground ' + NEAR_WORDS[state.near] + ' claims entered in the ' + (state.days === 365 ? '12 months' : state.days + ' days') + (setup.ranked.asOf ? ' to ' + date(setup.ranked.asOf) : '') + ': ' + wanted.map((c, i) => plural(state.top ? answers[i].ranks[mostKinds(c)] : answers[i].sections, 'section') + ' of ' + c.name.toLowerCase() + (showsCarried() && answers[i].carried > 0 ? ' and ' + count(answers[i].carried) + ' with ' + weakText() : '')).join(', ') + '.';
}
// How much ground has every kind of evidence. The numbers are those of the usual room, so with another none is given.
function topText() {
  const wanted = chosen().filter(isStaked);
  if (!state.top || state.rank === 'close' || wanted.length === 0) return null;
  const known = !isNearOnly() && leastRoom() === setup.ranked.least;
  const counts = wanted.map((c) => plural(setup.ranked.found.find((g) => g.code === c.code)?.ranks[mostKinds(c)] ?? 0, 'section') + ' of ' + c.name.toLowerCase());
  return known ? 'Only ground with every kind of evidence there can be: ' + counts.join(', ') + '.' : null;
}

function applyRanked() {
  ranked.apply(outlining()
    // The evidence stays in sight below the cells, whatever the view was, and also where there is little room.
    ? { on: scoredFor('ranked'), commodities: [commodity()].filter(isStaked), rank: 'evidence', days: state.days, least: 1, carried: false, shut: false, faint: true }
    : { on: inRanked(), commodities: chosen().filter(isStaked), ...state, least: leastRoom(), shut: showsShut(), carried: showsCarried(), near: nearNow(), top: topOf(chosen()) });
}

// The best blocks in view, of the commodity picked and as the map is narrowed. By evidence only: closeness is a ranking of its own.
let best = null; // once the map is up
const bestQuestion = () => (!best || !inRanked() || state.rank === 'close' || !isStaked(commodity()) ? null
  : { commodity: commodity().code, least: leastRoom(), days: state.days, ring: isNearOnly() ? state.near : 0, low: state.top ? mostKinds(commodity()) : showsCarried() ? 0 : 1 });
function drawBest() {
  $('best-title').textContent = 'Best blocks in view, ' + commodity().name.toLowerCase();
  best?.refresh();
}

function drawRankedNote() {
  const close = state.rank === 'close';
  const first = commodity();
  $('ranked-says').textContent = settingsText(state);
  $('ranked-note').textContent = [nearText(), first.holding_note && isStaked(first) && !close ? first.holding_note : null].filter(Boolean).join(' ');
  $('ranked-counts').textContent = [nearCount(), topText(), map.getZoom() < 10 ? (isNearOnly() ? 'Each township shows its best ground near new claims.' : 'Each township shows its best block.') + ' Click one to zoom in.' : 'Click the ground for its report.'].filter(Boolean).join(' ');
}

function drawRankedPanel() {
  const close = state.rank === 'close';
  const [first, ...others] = chosen();
  $('rank').value = state.rank;
  $('rank-days').value = String(state.days);
  $('least').value = state.least ?? setup.ranked.least;
  $('near-box').hidden = close;
  $('near').value = String(state.near);
  $('extras').hidden = close;
  $('top').checked = state.top;
  $('carried').checked = showsCarried();
  $('carried').disabled = state.top;
  $('carried').closest('label').hidden = weakText() === '';
  $('carried').closest('label').title = state.top ? 'Not together with Only ground with every kind of evidence' : '';
  $('carried-kinds').textContent = weakText();
  $('shut').checked = showsShut();
  $('shut').closest('label').hidden = isNearOnly();
  $('also-count').textContent = others.length === 0 ? 'none' : others.map((c) => c.name.toLowerCase()).join(', ');
  const full = others.length >= HUES.length - 1;
  $('also-list').replaceChildren(...setup.commodities.filter((c) => c.code !== first.code && isStaked(c)).map((c) => {
    const box = el('input', { type: 'checkbox', value: c.code });
    box.checked = others.includes(c);
    box.disabled = full && !box.checked;
    return el('label', { className: 'layer' }, box, ' ' + c.name);
  }));
  const swatch = (color, className = '') => { const x = el('span', { className: 'swatch ' + className }); if (color) x.style.background = color.startsWith('#') ? onPaper(color, 0.8) : color; return x; };
  const rows = !isStaked(first) && others.length === 0 && !close ? [el('li', {}, first.holding_note)]
    : close ? [['Touching', 3], ['Up to 1 km', 2], ['1 to 2.5 km', 1], ['2.5 to 5 km', 0]].map(([text, i]) => el('li', {}, swatch(ranked.near[i]), text)).concat(el('li', {}, swatch(null, 'recent'), 'New claim'))
      : chosen().filter(isStaked).map((c, i) => el('li', {}, ...[1, 2, 3].slice(state.top ? mostKinds(c) - 1 : 0, mostKinds(c)).map((n) => swatch(HUES[i][n])), c.name + ': ' + (state.top ? kindsText(mostKinds(c), mostKinds(c)) : kindsUpTo(mostKinds(c)))));
  if (!close && chosen().filter(isStaked).length > 1) rows.push(el('li', {}, swatch(hatched(HUES[1][3], -45)), 'Stripes in the colour of a commodity: good for that one too'));
  if (!close && showsCarried()) rows.push(el('li', {}, swatch(HUES[0][0]), 'Palest: ' + weakText()));
  rows.push(el('li', {}, swatch(onPaper(close ? ranked.near[1] : HUES[0][2], !close && showsShut() ? 0.85 : 0.45), 'partly'), 'Partly claimed: check county records'));
  if (isNearOnly() && chosen().some(isStaked)) rows.push(el('li', {}, swatch(null, 'recent'), 'New claim'));
  if (!close && showsShut()) rows.push(el('li', {}, swatch('repeating-linear-gradient(45deg, #fff 0 2px, transparent 2px 6px), ' + onPaper(HUES[0][2], NOT_OPEN)), 'White lines through it: evidence, but closed, claimed or room for fewer than ' + plural(leastRoom(), 'claim')));
  const isColoured = close || chosen().some(isStaked);
  $('ranked-means').hidden = !isColoured;
  $('ranked-not').textContent = notColoured({ close, near: isNearOnly() ? state.near : 0, least: leastRoom(), top: state.top, carried: showsCarried(), shut: showsShut() }) + '.';
  $('ranked-new').textContent = !close && !isNearOnly() ? '' : 'A new claim is one BLM entered in the last ' + (state.days === 365 ? '12 months' : state.days + ' days') + (setup.ranked.asOf ? ', counted back from ' + date(setup.ranked.asOf) : '') + '.' + smallText();
  $('ranked-key').replaceChildren(...rows);
  drawRankedNote();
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
  $('minerals-key').textContent = c.name + ' mines and occurrences';
  drawAssays(c);
  map.setFilter('reports', ['has', 'c_' + c.code]);
  $('outline-start').disabled = Boolean(refusal());
  $('outline-start').title = refusal();
  applyScores();
  drawZoomNote();
  if (outline) outline.redraw();
  if (lastPlace) drawReport(lastPlace);
}

// The dots of the commodity picked, and their key.
function drawSamples() {
  const c = commodity();
  $('samples-name').textContent = 'Samples: ' + measured(c);
  $('samples-box').hidden = !isOn('samples');
  drawKey({ el }, { box: $('samples-box'), media: state.media, roles: setup.ranked.rules.samples, zoom: map.getZoom(), reason: isSampled(c) ? '' : noSamples(c), isReady: setup.geochem.dots, outlining: outlining() });
  if (samples) samples.apply({ code: c.code, media: state.media });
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

const INK = rgbOf(COLOR.ink);
// A square, to stand apart from the round samples of the USGS.
function square(fill) {
  const size = 22;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
    data.set(edge < 2 ? [255, 255, 255, 255] : edge < 5 ? [...INK, 255] : [...fill, 255], (y * size + x) * 4);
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

// Counted as open, but a withdrawal may close it: thin stripes the other way.
function stripes() {
  const size = 28;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if ((x - y + size) % size < 3) data.set([...rgbOf(COLOR['check-stripe']), 220], (y * size + x) * 4);
  return { width: size, height: size, data };
}

// A known deposit: a diamond, to stand apart from the round mineral records.
function diamond(fill) {
  const size = 28;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const away = Math.abs(x - 13.5) + Math.abs(y - 13.5);
    if (away <= 13.5) data.set(away > 11.5 ? [255, 255, 255, 255] : away > 8 ? [...INK, 255] : [...fill, 255], (y * size + x) * 4);
  }
  return { width: size, height: size, data };
}

function drawZoomNote() {
  const zoom = map.getZoom();
  const notes = [];
  const later = [isOn('surface') && !isUnder('surface-fill') ? 'surface managers' : null, isOn('withdrawals') && !isUnder('withdrawals-line') ? 'withdrawals' : null].filter(Boolean).join(' and ');
  const closer = [zoom < 10 && isOn('claims') ? 'single claims' : null, zoom < 7 && later ? later : null].filter(Boolean).join(', ');
  if (closer) notes.push('Zoom in for ' + closer + '.');
  if (inStaking()) notes.push(state.year ? (zoom < 10 ? 'Click a dot to zoom in to its township.' : null) : 'Click a red group for who staked it' + (zoom < 10 ? ', another dot to zoom in to its township.' : '.'));
  if (inWaste()) notes.push('Click a dot for what is known of it.' + (zoom < 11 ? ' Zoom in for the outlines.' : ''));
  if (inPast() && map.getZoom() < 9) notes.push('Zoom in for the quarter sections.');
  if (falling && inFalling() && zoom < falling.from(state.fallingList)) notes.push('Click a coloured township to zoom in.');
  if (zoom < 11 && !outlining() && !inRanked() && !inLands() && !inRocks()) notes.push('Click the map for the report on a section; closer in, on a quarter section.');
  $('zoom-note').textContent = notes.filter(Boolean).join(' ');
  for (const x of document.querySelectorAll('#panel [data-from]')) x.hidden = zoom >= Number(x.dataset.from);
  // Its own key is in a folded group, and it is a warning: said here too, while it is drawn.
  // One entry for its two signs: stripes on the ground of a withdrawal, an edge and a name for an area set apart.
  const hasStripes = zoom >= CHECK_FROM && isOn('plat-check');
  const hasEdge = inLands() && !state.onlyOpen && isOn('designations') && setup.lands.statuses.includes('check');
  $('check-stripes').hidden = !hasStripes;
  $('check-edge').hidden = !hasEdge;
  $('check-key').hidden = !hasStripes && !hasEdge;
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
// A block of the report, folded under its heading and key figure. One that was opened stays open on the next ground.
function fold(name, figure, section) {
  if (!section) return null;
  const [heading, ...rest] = section.childNodes;
  return keepFold(el('details', { className: 'group' }, el('summary', {}, heading, el('span', { className: 'on-count' }, figure)), ...rest), name);
}
// A fact of the report in one line, which opens to what it rests on: the same block, whose heading the line stands for.
function fact(name, label, value, section = null) {
  const line = [el('h3', { className: 'label' }, label), el('span', {}, ...value)];
  return section ? keepFold(el('details', { className: 'fact' }, el('summary', {}, ...line), ...[...section.childNodes].slice(1)), name) : el('div', { className: 'fact' }, ...line);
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

// To the row of its staking on the Activity page, where the owner can name the holder.
const nameIt = (claim) => (claim.can_name ? el('a', { className: 'name-it', href: '/activity.html?days=90&least=1&open=1&q=' + encodeURIComponent(claim.serial_number) }, claim.holders.length === 0 ? 'Name it' : claim.holders.some((h) => h.byOwner) ? 'Change' : 'Check it') : null);
function holderCell(claim) {
  if (claim.holders.length === 0) return el('td', { className: 'note' }, 'Not known', nameIt(claim));
  const names = claim.holders.map((h) => h.name).join(', ');
  return el('td', {}, names, claim.holders.some((h) => h.confirmed) ? tag('confirmed by you', 'You looked it up at BLM. No listing names the holder yet.') : claim.holders.some((h) => h.byOwner) ? tag('named by you', NAMED) : claim.holders.some((h) => h.inferred) ? tag('inferred', INFERRED) : null, nameIt(claim));
}

// How many of each kind: '12 lode, 3 placer'.
function claimKinds(claims) {
  const n = new Map();
  for (const c of claims) n.set(c.claim_type || 'of unknown kind', (n.get(c.claim_type || 'of unknown kind') ?? 0) + 1);
  return ['lode', 'placer', ...n.keys()].filter((k, i, all) => n.has(k) && all.indexOf(k) === i).map((k) => count(n.get(k)) + ' ' + k).join(', ');
}

// The number is left out where all are of one kind and it stands beside.
const kindsOf = (claims) => { const kinds = claimKinds(claims); return kinds.includes(',') ? kinds : kinds.replace(/^\S+ /, ''); };
const FEW_CLAIMS = 5; // up to so many are listed one by one
const PLACED = (p) => BASES[p.basis] + (p.reading === 'plain_number' ? ', with its township or range read as a plain number' : p.reading === 'half_decimal' ? ', with its 5 read as a half township or range' : '');

// Claims one by one. `holders` false: of one holder, named above the list. Those without a shape follow, under where the app got their place.
function claimTable(claims, holders = true) {
  const from = new Map();
  for (const c of claims) { const key = c.basis ? PLACED(c) : ''; from.set(key, [...(from.get(key) ?? []), c]); }
  return el('div', {}, ...[...from].sort(([a], [b]) => (a !== '') - (b !== '')).flatMap(([key, some]) => [
    key === '' ? null : el('p', { className: 'note' }, (from.size > 1 ? count(some.length) + ' placed on ' : 'Placed on ') + key + ':'),
    table(['Claim', 'Serial number', 'Type', ...(holders ? ['Holder'] : []), 'Located'], some.map((c) => row(
      el('td', {}, c.claim_name || '(no name)', c.at_point ? tag('here', 'Covers the point you clicked') : null, c.basis ? el('span', { className: 'note' }, ' · ' + placedOn(c)) : null),
      atBlm(el, c.serial_number),
      el('td', {}, c.claim_type ? el('span', { className: 'claim-kind ' + c.claim_type.replace(' ', '-') }, c.claim_type) : ''),
      ...(holders ? [holderCell(c)] : []),
      el('td', { className: 'when' }, c.location_date ? date(c.location_date) : ''),
    )))]));
}

// The holder of several claims, each name with its page. Private people have none.
const ownerNames = (g) => (g.owners.length === 0 ? [el('span', { className: 'note' }, 'Not known')] : g.owners.flatMap((o, i) => {
  const page = o.companyId ? 'company=' + o.companyId : o.norm ? 'name=' + encodeURIComponent(o.norm) : null;
  return [i > 0 ? ', ' : null, page ? el('a', { href: '/companies.html?' + page }, o.name) : o.name];
}));
const NAMED = 'From a claim of the same staking that you looked up at BLM. No listing names the holder yet.';
const INFERRED = 'Probable owner, from claims with the same name nearby. No listing names the holder yet.';

// One line per holder, the largest first; each unfolds to its claims.
function holderTable(groups, allPlaced) {
  const HEAD = ['Holder', { text: 'Claims', n: true }, 'Located'];
  return table(HEAD, groups.flatMap((g, i) => {
    const n = g.claims.length;
    const some = (k, text) => (k === 0 ? null : (n === 1 ? '' : k === n ? 'all ' : count(k) + ' ') + text);
    const about = [kindsOf(g.claims), allPlaced ? null : some(g.placed, 'without a shape, placed here'), g.shared > 0 ? some(g.shared, 'shared with ' + g.sharedWith) : null, g.undated > 0 && g.undated < n ? count(g.undated) + ' without a location date' : null].filter(Boolean).join('; ');
    // Names listed one by one where they differ within the line.
    const differ = g.shared > 0 || (g.inferred > 0 && g.inferred < n) || g.owners.some((o) => o.spelled.length > 0) || g.byOwner > 0;
    const toName = g.claims.find((c) => c.can_name);
    return unfoldingRow(el, {
      id: 'holder-' + i, columns: HEAD.length, label: 'The claims of ' + (g.owners.map((o) => o.name).join(', ') || 'holders not known'),
      cellsOf: (arrow) => [
        el('td', { className: 'holder' }, arrow, ...ownerNames(g), g.here > 0 ? tag('here', g.here === 1 ? 'One of these claims covers the point you clicked' : count(g.here) + ' of these claims cover the point you clicked') : null,
          g.byOwner > 0 ? tag(g.byOwner === n ? 'named by you' : count(g.byOwner) + ' named by you', NAMED) : null,
          g.inferred > g.byOwner ? tag(g.inferred === n && g.byOwner === 0 ? 'inferred' : count(g.inferred - g.byOwner) + ' inferred', INFERRED) : null, toName ? nameIt(toName) : null,
          ...g.owners.filter((o) => o.spelled.length > 0).map((o) => el('span', { className: 'sub' }, 'as ' + o.spelled.join(', '))), el('span', { className: 'sub' }, about)),
        num(count(n)), el('td', { className: 'when' }, ...(g.from ? [date(g.from), g.to !== g.from ? el('span', { className: 'sub' }, 'to ' + date(g.to)) : null] : [g.owners.length > 0 && g.inferred < n ? 'Not given' : 'Not listed yet']))],
      fill: (box) => { if (!box.firstChild) box.append(claimTable(g.claims, differ)); },
    });
  }));
}

function claimsBlock(place, groups) {
  const [mapped, placed] = [place.claims, place.placedClaims];
  const few = mapped.length + placed.length <= FEW_CLAIMS;
  const named = place.namedClaims.length === 0 ? null : part('Named here, drawn elsewhere', claimTable(place.namedClaims));
  if (mapped.length + placed.length === 0) return block('Active claims', named);
  const about = 'BLM publishes no shape for these. The app places them; the position inside the section is approximate.';
  // How sure the section itself is, before any line is unfolded.
  const from = new Map();
  for (const c of placed) from.set(PLACED(c), (from.get(PLACED(c)) ?? 0) + 1);
  const placedOnText = ' ' + (from.size === 1 ? 'Each is on ' + [...from.keys()][0] : [...from].map(([key, n]) => count(n) + ' on ' + key).join('; ')) + '.';
  return block('Active claims',
    mapped.length === 0 ? null : el('p', { className: 'note' }, 'BLM maps most claims to the quarter section, so a footprint is not the true outline of the claim.'),
    ...(few ? [mapped.length === 0 ? null : claimTable(mapped), placed.length === 0 ? null : part('Claims without a shape, placed here', el('p', { className: 'note' }, about), claimTable(placed))]
      : [placed.length === 0 ? null : el('p', { className: 'note' }, (mapped.length === 0 ? 'All' : count(placed.length)) + (mapped.length > 0 && placed.length === 1 ? ' is a claim' : ' are claims') + ' without a shape, placed here. ' + about + placedOnText), holderTable(groups, mapped.length === 0)]), named);
}

const isMetal = (c) => c.is_metal;
// A quarter section where one is picked, else the section.
const groundOf = (place) => (place.quarter ? 'quarter section' : place.section?.cut_from ? 'square' : 'section');
// Distances are from the section, also when one quarter of it is picked.
// What a quarter is a quarter of: a section, or a square where BLM draws no section lines.
const wholeOf = (place) => (place.section?.cut_from ? 'square' : 'section');
const hereWord = () => (lastPlace?.quarter ? 'in the ' + wholeOf(lastPlace) : 'here');
// The open ground of the section, or of the quarter picked, for a commodity, free first; `room` is that of its block, where it is ranked.
const openParts = (place, c, parts = place.ranked.parts) => ['free', 'partly'].map((part) => parts.find((p) => p.part === part)).filter(Boolean)
  .map((p) => ({ part: p.part, acres: isMetal(c) ? p.acres : p.acresNonMetal, room: p.found['r_' + c.code] ?? null })).filter((p) => p.acres >= 0.5);

// The roomier of the two blocks the ground lies in: that one decides whether the map shows the section.
const roomiest = (parts) => parts.filter((p) => p.room !== null).sort((a, b) => b.room - a.room)[0];

// The kinds of evidence near the section, in words, with what is there and does not count.
function evidenceText(e) {
  if (!e) return 'none found';
  const { samples } = setup.ranked.rules;
  const counted = e.geochem ? e.samples.filter((m) => samples[m] !== 'off') : [];
  const rest = e.samples.filter((m) => !counted.includes(m));
  if (e.rank === 0) return 'only ' + rest.filter((m) => samples[m] === 'support').map((m) => KIND_WORDS[m]).join(' and ') + ', which counts only beside other evidence';
  const parts = [e.record ? 'mineral record' : null, counted.length > 0 ? 'geochemistry (' + counted.map((m) => KIND_WORDS[m]).join(', ') + ')' : null, e.deposit ? 'known deposit' : null].filter(Boolean);
  return (parts.join(', ') || 'none that counts') + (rest.length > 0 ? '; also ' + rest.map((m) => KIND_WORDS[m]).join(' and ') + ', not counted' : '') + (!e.record && e.records.length > 0 ? '; a mineral record of a kind not counted' : '');
}

// Withdrawals without an outline whose land description names this section, and how to say so: a few sections have no number on record.
const naming = (place) => place.shapelessWithdrawals.filter((w) => w.here);
const namedText = (place) => (/^\d+$/.test(place.section?.label || '') ? 'this section' : 'sections not on record in this township, which may be this ground,');

// Claims named for it and drawn elsewhere matter where something is left to take. Of a square they name only the larger piece it was cut from.
const mayBeClaimed = (place) => place.namedClaims.length > 0 && place.ranked?.parts.length > 0 && !place.section.cut_from;

// The answer for one commodity, and why: `first`, what may undo it, then its lines as [label, text, warnings].
function rankedAnswer(place, c) {
  if (!isStaked(c)) return { ...verdict({ holding: c.holding }), why: { first: c.holding_note, lines: [] } };
  const e = place.ranked.evidence[c.code];
  const kinds = e?.rank ?? null;
  const parts = openParts(place, c);
  const [free, partly] = ['free', 'partly'].map((p) => parts.find((x) => x.part === p));
  const doubts = place.platChecks.filter((w) => platDoubt(w.plat_effect, { isMetal: c.is_metal, metalsDoubt: c.metals_doubt })).map((w) => w.share);
  const plat = Math.round(100 * Math.max(0, ...doubts));
  const unshown = Math.round(place.estate?.under?.unshown ?? 0);
  const [metal, other] = [place.ranked.parts.reduce((n, p) => n + p.acres, 0), place.ranked.parts.reduce((n, p) => n + p.acresNonMetal, 0)];
  const rest = place.quarter ? openParts(place, c, place.ranked.sectionParts).reduce((n, p) => n + p.acres, 0) : 0;
  const roomy = roomiest(parts);
  const room = roomy?.room ?? null;
  const of = { isMetal: c.is_metal, metalsDoubt: c.metals_doubt };
  const unmapped = naming(place).filter((w) => [mayCloseTo(w, of), platDoubt(w.plat_effect, of)].includes(true));
  const ground = openGround({ free: free?.acres, partly: partly?.acres });
  const named = mayBeClaimed(place); // the line below the answer tells them
  const holds = parts.length === 0 || kinds === null ? null : roomText({ ground, where: groundOf(place), room, isPartly: (roomy?.part ?? parts[0].part) === 'partly', least: leastRoom() });
  const found = kinds === null ? 'No evidence that counts' : (kinds === 0 ? weakText() : kindsText(kinds, mostKinds(c))).replace(/^./, (a) => a.toUpperCase());
  const evidence = ['Evidence', found + '. Within ' + place.ranked.km + ' km' + (place.quarter ? ' of the ' + wholeOf(place) : '') + ': ' + evidenceText(e) + '.'];
  const open = ['Ground', (parts.length === 0 ? 'Nothing likely open is left ' + (place.quarter ? 'in this quarter section' + (rest >= 1 ? '; the rest of the ' + wholeOf(place) + ' has about ' + plural(Math.round(rest), 'acre') : '') : 'here')
    : [free ? 'about ' + plural(Math.round(free.acres), 'acre') + ' free of claims' : null, partly ? 'about ' + plural(Math.round(partly.acres), 'acre') + ' left beside claims whose place in the quarter section is not known: check the county records' : null].filter(Boolean).join(', and ').replace(/^./, (a) => a.toUpperCase())) + '.',
  // Its own warnings, told for each commodity also where the ground is the same.
  [c.metals_doubt && metal - other >= 1 ? 'Part of it is open only if ' + c.name.toLowerCase() + ' counts as a metal.' : null,
    plat >= 5 ? plat + '% of the ' + groundOf(place) + ' may not be open to claims.' : null,
    unshown >= 5 ? 'No federal minerals are shown under ' + unshown + '% of it.' : null].filter(Boolean)];
  const why = {
    first: unmapped.length > 0 && parts.length > 0 ? plural(unmapped.length, 'withdrawal') + ' without an outline ' + (unmapped.length === 1 ? 'names ' : 'name ') + namedText(place) + ' and may close it (' + unmapped.map((w) => w.case_name || w.case_number).join(', ') + '): check the Master Title Plat.' : null,
    // The reason for a No comes first.
    lines: [...(parts.length === 0 ? [open, evidence] : [evidence, open]), ...(holds ? [['Room', holds]] : [])],
  };
  const mayClose = unmapped.length > 0 || plat >= 50 || (Boolean(c.metals_doubt) && metal - other >= metal / 2);
  return { ...verdict({ state: ground.state, kinds, doubt: mayClose ? 'closed' : unshown >= 50 ? 'minerals' : null, isNamed: named, hasRoom: kinds === null || room !== null, where: place.quarter ? 'in this quarter section' : 'here' }), why };
}

function answerBox(place) {
  if (!place.ranked) return el('p', { className: 'answer' }, 'Not ranked yet: run a sync from Data health.');
  const days = inStaking() ? state.step : state.days;
  const near = place.ranked.close.find((k) => k.days === days);
  // From the same ground as the block of the answer, as in the list of best blocks.
  const parts = isStaked(commodity()) ? openParts(place, commodity()) : [];
  const part = (roomiest(parts) ?? parts[0])?.part ?? null;
  const answers = chosen().map((c) => ({ c, ...rankedAnswer(place, c) }));
  return el('div', {}, ...answers.map((a, i) => el('div', { className: 'answer ' + a.tone }, el('p', {}, el('strong', {}, a.c.name + ': ' + a.text)), a.why.first ? el('p', {}, a.why.first) : null,
    a.why.lines.length === 0 ? null : el('dl', { className: 'in-short' }, ...a.why.lines.flatMap(([label, text, warnings = []]) => {
      // Ground or room as told above for another commodity is told once.
      const same = label === 'Evidence' ? null : answers.slice(0, i).find((b) => b.why.lines.some(([l, t]) => l === label && t === text));
      return [el('dt', {}, label), el('dd', {}, [same ? 'The same as for ' + same.c.name.toLowerCase() + '.' : text, ...warnings].join(' '))];
    })))), el('p', {}, el('strong', { className: 'small' }, 'New staking: '), stakingText({ near, part, days, whole: place.quarter ? wholeOf(place) : null }) + (near ? '' : smallText())));
}

// Which new claims make ground near: the rule of the Activity page.
const smallText = () => (setup.ranked.leastStaking > 1 ? ' Stakings of fewer than ' + setup.ranked.leastStaking + ' claims do not count, unless a tracked company made them.' : '');

// What takes ground of the section from the likely open ground in the answer. Shares of one section can overlap: a claim on closed ground.
function takenText(place) {
  const land = place.scores?.land;
  const c = commodity();
  if (!land || !isStaked(c)) return null;
  const why = [[land.withdrawn, 'is withdrawn'], [c.is_metal ? 0 : land.withdrawnNonMetal, 'is closed except to metals'], [land.designation, 'is in a closing designation'], [land.claimed, 'lies under the shapes BLM draws for active claims'], [land.private, 'is private: possible, not recommended']]
    .filter(([n]) => n >= 0.05).map(([n, text]) => share(n / 100) + ' ' + text);
  return why.length === 0 ? null : 'Of the ' + (place.quarter ? 'whole ' : '') + wholeOf(place) + ', ' + why.join('; ') + '.' + (why.length > 1 ? ' These can overlap.' : '');
}

function mineralBlock(place) {
  const c = commodity();
  const here = place.minerals.filter((m) => m.commodity === c.code);
  const total = place.scores.commodities.find((x) => x.code === c.code).points;
  if (here.length === 0) return block('Mineral records', el('p', { className: 'note' }, 'No ' + c.name.toLowerCase() + ' record here or within ' + place.scores.nearbyKm + ' km.'));
  const counted = here.filter((m) => !m.whyNot);
  const more = total > counted.length;
  const oneSource = here.length > 1 && new Set(here.map((m) => m.source)).size === 1;
  return block('Mineral records of ' + c.name.toLowerCase(),
    el('p', { className: 'note' }, (more ? 'The ' + counted.length + ' nearest of ' + count(total) + ' that count. ' : '') + 'USGS MRDS ended in 2011: a status is of that time. Positions are approximate. Lode or placer is given where the source says so.' + (place.ranked ? ' Only those within ' + place.ranked.km + ' km are evidence.' : '') + (oneSource ? ' All from ' + here[0].source + '.' : '')),
    table(['Site', ...(oneSource ? [] : ['Source']), 'Status', 'Commodities', { text: 'Distance', n: true }], here.map((m) => row(
      el('td', {}, /^https?:/.test(m.url || '') ? el('a', { href: m.url, target: '_blank', rel: 'noopener noreferrer' }, m.name || m.id) : m.name || m.id,
        m.deposit && DEPOSITS[m.deposit] ? tag(...DEPOSITS[m.deposit]) : null,
        m.whyNot ? tag('not counted', 'Shown, but not evidence: ' + WHY_NOT[m.whyNot] + '.') : null, m.note ? el('span', { className: 'note' }, ' ' + m.note) : null,
        m.geology ? el('details', {}, el('summary', {}, 'Geology, from ' + m.geologySource), el('span', { className: 'note' }, m.geology)) : null),
      ...(oneSource ? [] : [m.source]), m.status || '', m.commodities || '', num(m.km < 0.05 ? hereWord() : m.km.toFixed(1) + ' km')))));
}

// The known deposits nearby that hold the commodity: the reason for their own colour.
function depositBlock(place) {
  const c = commodity();
  const here = place.deposits.filter((d) => d.codes.includes(c.code));
  if (here.length === 0) return null;
  const links = (text) => (text ?? '').split(/[;\s]+/).filter((u) => /^https?:\/\//.test(u)).slice(0, 3);
  return block('Known deposits with ' + c.name.toLowerCase(),
    el('p', { className: 'note' }, 'From the USGS list of critical mineral deposits, one point for each, here or within ' + place.scores.nearbyKm + ' km. A resource can be of any of the minerals named. ' + (place.ranked ? 'One within ' + place.ranked.km + ' km is one of the three kinds of evidence.' : '')),
    table(['Deposit', 'Kind', 'Resources and production', { text: 'Distance', n: true }], here.map((d) => row(
      el('td', {}, d.name, d.hasResource ? null : tag('past producer', 'The USGS lists no resource of critical minerals here. One of another mineral, such as gold, may be given.'), d.system === 'Placer' ? tag(...DEPOSITS.placer) : null, el('br'), el('span', { className: 'note' }, d.minerals)),
      [d.kind, d.system].filter(Boolean).join(', '),
      el('td', {}, d.resources || 'No resource listed.', d.production ? el('span', { className: 'note' }, ' ' + d.production) : null, d.remarks ? el('span', { className: 'note' }, ' ' + d.remarks) : null,
        d.sources ? el('span', { className: 'note' }, ' Sources: ' + d.sources + '.') : null,
        ...links(d.links).flatMap((u, i) => [' ', el('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, 'Link ' + (i + 1))])),
      num(d.km < 0.05 ? hereWord() : d.km.toFixed(1) + ' km')))));
}

// Rich ore in percent, the rest in ppm; gold and silver in ounces per ton too, as miners write them.
const short = (n) => (n >= 100 ? count(Math.round(n)) : String(Number(n.toPrecision(3))));
const grade = (n, code) => (n >= 10000 ? short(n / 10000) + '%' : short(n) + ' ppm') + (['au', 'ag'].includes(code) && n >= 0.1 ? ' (' + short(n / 34.2857) + ' oz per ton)' : '');
const gradeOf = (a, code) => (a.kind === 'range' ? 'between ' + grade(a.ppm, code) + ' and ' + grade(a.ppmTo, code) : (a.kind === 'more' ? 'more than ' : '') + grade(a.ppm, code));
const ASSAY_PLACES = { section: 'its place in the section is not known', quarter: 'known only to its quarter section' };

// What other sources found nearby. Rock, soil, sediment and concentrates are all listed; the Rules page says which count.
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
      num((a.km < 0.05 ? hereWord() : a.km.toFixed(1) + ' km') + (ASSAY_PLACES[a.place] ? ', ' + ASSAY_PLACES[a.place] + (a.place === 'quarter' && lastPlace?.quarter ? ', which may be another one' : '') : ''))))),
    el('p', { className: 'note' }, (here.found > here.richest.length ? 'The ' + here.richest.length + ' richest are shown. ' : '') + 'They were mostly taken where somebody hoped for ore, and of the best-looking rock, so they do not tell the grade of the ground. ' + (c.code === 'f' ? 'Pure fluorite holds 48.7% fluorine. ' : '') + 'Whether each kind of sample counts as evidence is set on the Rules page.'));
}

function reportBlock(place) {
  const c = commodity();
  const here = place.reports.filter((r) => r.codes.includes(c.code));
  if (here.length === 0) return null;
  return block('Technical reports on ' + c.name.toLowerCase(),
    el('p', { className: 'note' }, 'Reports that companies filed, collected by the Nevada survey and nearly all on projects in Nevada, with their point here or within ' + place.scores.nearbyKm + ' km. A project covers more ground than its point. Not evidence.'),
    table(['Project', 'Company', 'Commodities', { text: 'Year', n: true }, { text: 'Distance', n: true }], here.map((r) => row(
      el('td', {}, /^https:/.test(r.url || '') ? el('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, r.title) : r.title, el('span', { className: 'note' }, r.kind ? ' ' + r.kind : '')),
      r.company || '', r.commodities || '', num(String(r.year ?? '')), num(r.km < 0.05 ? hereWord() : r.km.toFixed(1) + ' km')))));
}

const HELD = { claim: 'Held by a mining claim', depends: 'Claimed only if of an uncommon kind; else sold', lease: 'Leased from the government, not claimed', sale: 'Sold by the government, not claimed' };
function potentialBlock(place) {
  if (place.potential.length === 0) return null;
  return block('Industrial mineral potential',
    el('p', { className: 'note' }, 'What the Utah Geological Survey ranks high or moderate on the section, from geological maps. Whatever commodity is picked. Not evidence.'),
    table(['Mineral', 'Rank', 'Rock', { text: 'Share', n: true }], place.potential.map((p) => row(
      el('td', {}, p.what, el('span', { className: 'note' }, ' ' + HELD[p.holding] + '.')), p.rank, el('td', {}, p.units || '', p.references ? el('span', { className: 'note' }, ' ' + p.references) : null), num(share(p.share))))));
}

function surveyBlock(place) {
  const { surveyPlaces, districts } = place;
  if (surveyPlaces.length + districts.length === 0) return null;
  const far = (p) => num(p.km < 0.05 ? hereWord() : p.km.toFixed(1) + ' km');
  const [mines, cores] = ['mine', 'core'].map((kind) => surveyPlaces.filter((p) => p.kind === kind));
  return block('From the Arizona survey',
    el('p', { className: 'note' }, 'Whatever commodity is picked. Not evidence.'),
    mines.length === 0 ? null : table(['Mine at work, 2024', 'Company', { text: 'Distance', n: true }], mines.map((p) => row(el('td', {}, p.name, el('span', { className: 'note' }, ' ' + p.about)), p.company || '', far(p)))),
    cores.length === 0 ? null : table(['Drill cores', 'Company', { text: 'Holes', n: true }, { text: 'Nearest', n: true }], cores.map((p) => row(
      el('td', {}, p.name, el('span', { className: 'note' }, (p.deepestFt ? ' ' + (p.places > 1 ? 'deepest ' : '') + (p.depthUnsure ? 'about ' : '') + count(Math.round(p.deepestFt)) + ' ft' : '') + (p.withAssays > 0 ? (p.deepestFt ? '; ' : ' ') + 'analyses of ' + count(p.withAssays) : ''))), p.company || '', num(count(p.places)), far(p)))),
    cores.length === 0 ? null : el('p', { className: 'note' }, 'A hole shows that somebody looked, not what was found. The survey did not check every position: a hole with few documents may lie elsewhere.'),
    districts.length === 0 ? null : table(['Mineral district here', 'Kind of deposit'], districts.map((d) => row(
      el('td', {}, d.name || 'No name', d.geology ? el('span', { className: 'note' }, ' ' + d.geology) : null), el('td', {}, d.model || '', d.lowConfidence ? tag('uncertain', 'The survey is not sure how it classified this district.') : null)))),
    districts.length === 0 ? null : el('p', { className: 'note' }, 'Outlines drawn by the survey, partly around mines the app counts already. The app does not use them to find ground.'));
}

// The figure behind the colour of the township, only in the views that offer that layer: it ranks nothing.
function townshipFigure(place, c) {
  if (!place.section || !hasFigure(c) || !offers(state.colour, 'township-figure')) return null;
  const f = place.geochem.figures.find((x) => x.code === c.code);
  return f && f.score !== null ? 'Township figure, not evidence: ' + Math.round(f.score) + ' of 100 for ' + measured(c) + ', from ' + plural(f.sites, 'sediment and soil site') + (f.blanks > 0 ? ' and ' + count(f.blanks) + ' more where a crude method found nothing, counted as ordinary' : '') + '. Around 50 is ordinary. ' + figureTest(c)
    : 'Not enough samples in the township for a figure: ' + plural(f?.sites ?? 0, 'site') + ' with a usable value, ' + place.geochem.minSites + ' needed.';
}

function geochemBlock(place) {
  const c = commodity();
  if (!isSampled(c)) return block('Geochemistry', el('p', { className: 'note' }, noSamples(c)));
  const samples = sampleBlock({ el, tag, table, row, num, plural, block }, { near: place.geochem.samples[c.code], km: setup.nearbyKm, evidenceKm: setup.ranked.rules.km, hereWord: hereWord(), what: measured(c), roles: setup.ranked.rules.samples });
  const figure = townshipFigure(place, c);
  if (figure) samples.append(el('p', { className: 'note' }, figure));
  return samples;
}
// Who owns the minerals, in one line.
function estateText(place) {
  const { mapped, byPatents, classes } = place.estate;
  if (!mapped) return 'Ownership not mapped';
  if (classes.length === 0) return byPatents ? 'Ownership not known' : 'No federal minerals shown';
  return (byPatents ? 'From land patents: ' : '') + classes.map((x) => (place.section ? share(x.share) + ' ' : '') + ESTATE[x.class][0].replace(/^[FNU]/, (a) => (place.section ? a.toLowerCase() : a))).join('; ');
}
// What is on record nearby, in one line, whether it counts as evidence or not.
function recordsText(place, c) {
  const points = place.scores.commodities.find((x) => x.code === c.code).points;
  const [deposits, assays] = [place.deposits.filter((d) => d.codes.includes(c.code)).length, place.assays[c.code]?.total ?? 0];
  const uncounted = place.minerals.some((m) => m.commodity === c.code && m.whyNot); // only the nearest few are sent, so no number
  const list = [points > 0 ? plural(points, 'mineral record') + (uncounted ? ' and some not counted' : '') : uncounted ? 'mineral records, none that counts' : null, deposits > 0 ? plural(deposits, 'known deposit') : null, assays > 0 ? plural(assays, 'analysis', 'analyses') : null].filter(Boolean);
  return 'Within ' + place.scores.nearbyKm + ' km: ' + (list.join(', ') || 'no mineral record, deposit or analysis') + '; ' + (isSampled(c) ? plural(place.geochem.samples[c.code]?.total ?? 0, 'USGS sample') : 'no USGS samples of it');
}

function estateBlock(place) {
  const { mapped, byPatents, classes, under } = place.estate;
  if (!mapped) return block('Mineral ownership', el('p', { className: 'note' }, 'Not mapped: BLM publishes no usable map of it for ' + (place.state ? place.state.name : 'this place') + '.'));
  if (byPatents && classes.length === 0) return block('Mineral ownership', el('p', { className: 'note' }, 'Not known: no land patent that kept the minerals for the United States is on record here. BLM publishes no map of mineral ownership for ' + (place.state ? place.state.name : 'this state') + '.'));
  const rest = 1 - classes.reduce((sum, x) => sum + x.share, 0);
  const rows = classes.map((x) => row(...ESTATE[x.class], num(place.section ? share(x.share) : '')));
  if (rest >= 0.01) rows.push(row(...(byPatents ? ['Not known', 'No land patent that kept the minerals is on record for this part'] : ['Nothing shown', 'No federal hardrock minerals are on the map here']), num(place.section ? share(rest) : '')));
  return block('Mineral ownership', table(['Minerals', 'What it means', { text: 'Share', n: true }], rows),
    under && under.split >= 1 ? el('p', {}, Math.round(under.split) + '% of the ' + (place.quarter ? 'whole ' : '') + 'section is private land over federal minerals, ' + Math.round(commodity().is_metal ? under.metal : under.nonMetal) +
      '% under no closure or active claim. Special rules apply: on old stock-raising homesteads a notice to BLM and to the surface owner comes first. Check the patent.') : null,
    el('p', { className: 'note' }, byPatents ? 'Worked out from land patents, not from a map of mineral ownership. The minerals may have been sold since: check the Master Title Plat and the patent. It does not change what counts as open.'
      : 'From maps of BLM state offices, which have gaps. It does not change what counts as open.'));
}

function drawReport(place) {
  lastPlace = place;
  drawOutlineButton(place);
  drawPartButton(place);
  const { section } = place;
  const c = commodity();
  // This page was opened before the commodity was removed on the Commodities page.
  if (place.section && !place.scores.commodities.some((x) => x.code === c.code)) {
    drawOutlineButton(null);
    drawPartButton(null);
    $('report-title').textContent = c.name + ' is no longer followed';
    $('report-sub').textContent = 'Reload the page to see the commodities followed now.';
    $('report-body').replaceChildren();
    return;
  }
  const where = place.state ? place.state.name : 'Outside the United States';
  if (section) {
    const isNumbered = /^\d+$/.test(section.label || '');
    $('report-title').textContent = (place.quarter ? place.quarter.name + ' quarter of ' : '') + (isNumbered ? (place.quarter ? 'section ' : 'Section ') + Number(section.label) : section.cut_from && !place.quarter ? section.label[0].toUpperCase() + section.label.slice(1) : section.label || 'Section') +
      (section.township ? ', ' + section.township : '');
    $('report-sub').textContent = where + ' · about ' + count(Math.round((place.quarter ?? section).acres)) + ' acres' + (place.quarter ? ' · its line is approximate' : place.wantedQuarter && !section.hasQuarters ? ' · whole: this section has no regular quarters' : '') +
      (section.cut_from ? ' · BLM draws no section lines here: this square is the app\'s own, not a legal section' : section.is_surveyed === false ? ' · not surveyed: the outline is protracted' : '');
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

  // Every report has the same order: the answer, the facts behind it, each opening to what it rests on, what to beware of, then what the
  // view or the click is about, then the rest under More.
  const ofView = [...(place.cards ?? [])];
  const geology = rockBlock({ el, tag, table, row, num, share, part, block }, place.rocks, Boolean(section), { rocks: setup.rocks.units.length > 0, young: setup.rocks.young });
  const chemistry = section || place.dot ? geochemBlock(place) : null;
  if (place.dot && chemistry) ofView.push(chemistry);
  if (state.colour === 'rocks') ofView.push(geology, place.dot ? null : chemistry);
  const history = place.past ? pastBlock({ el, table, row, plural, count, date, block, shortTable }, place.past, setup.past, Boolean(place.quarter)) : null;
  if (state.colour === 'past' && history) ofView.push(history);
  const piles = place.waste.length > 0 || state.colour === 'waste' ? wasteBlock({ el, tag, block, part, plural, count }, place.waste, { built: setup.waste.built, metal: c.is_metal, isStaked: isStaked(c), commodity: c, ground: place.quarter ? 'quarter section' : 'section' }) : null;
  if (state.colour === 'waste') ofView.push(piles);
  const outlineOn = refusal() || outlining() ? null : (claim) => {
    const button = el('button', { type: 'button', className: 'plain', 'aria-label': 'Outline a candidate on the ground of ' + claim.serial }, 'Outline a candidate');
    button.addEventListener('click', () => outline.startOnClosed(claim.serial));
    return button;
  };
  const fallen = fallingBlock({ el, tag, table, row, block, part, plural, count, date }, place.falling, { outline: outlineOn, listedOn: setup.falling.listedOn });
  if (state.colour === 'falling') ofView.push(fallen);
  if (place.notice) body.push(el('p', { className: 'bad', role: 'status' }, place.notice)); // what was clicked could not be read
  // The staking that was clicked is named at once; its card stands below the ground.
  const card = (place.cards ?? []).find((x) => x.classList.contains('staker'));
  if (card) {
    const heading = card.querySelector('h3');
    const jump = el('button', { type: 'button', className: 'plain jump' }, heading.firstChild.textContent + (card.querySelector('h3 + p:not(.links)') ? ': ' + card.querySelector('h3 + p').textContent : ''));
    jump.addEventListener('click', () => { heading.tabIndex = -1; heading.focus({ preventScroll: true }); card.scrollIntoView({ block: 'start' }); });
    body.push(el('p', { className: 'clicked' }, 'You clicked: ', jump));
  }
  if (section) body.push(answerBox(place));
  const claimed = Math.round(place.quarter?.claimed ?? place.scores?.land?.claimed ?? 0);
  const around = place.quarter ? place.quarter.claimsOfSection - claims.length : 0;
  // A designation may cover only a corner of the section.
  const inside = (d) => (d.share >= 0.995 ? 'Inside ' : share(d.share) + ' inside ');
  const closures = [
    ...closed.map((d) => inside(d) + (d.name || 'an unnamed area') + ' (' + KINDS[d.kind].toLowerCase() + '): ' + (d.share >= 0.995 ? 'closed.' : 'that part is closed.')),
    closing.length > 0 ? plural(closing.length, 'withdrawal closes', 'withdrawals close') + (section && closing.length === 1 ? ' ' + share(closing[0].share) + ' of the ' + groundOf(place) : ' land here') + ' to ' + name + '.' : null].filter(Boolean);
  const taken = takenText(place);
  const land = [taken ? el('p', {}, taken) : null, part('Surface manager', place.surface.length === 0 ? el('p', { className: 'note' }, 'None on record.')
    : table(['Manager', 'Counts as', { text: 'Share', n: true }], place.surface.map((s) => row(
      AGENCIES[s.agency_code] || s.agency_code, LAND_CLASSES[s.land_class], num(section ? share(s.share) : '')))))];

  if (place.designations.length > 0) {
    land.push(part('Designations', table(['Name', 'Kind', 'Effect', { text: 'Share', n: true }], place.designations.map((d) => row(
      d.name || '(no name)', KINDS[d.kind], el('td', {}, d.closes_land ? 'Closed' : 'Open, with a note', d.law ? el('span', { className: 'note' }, el('br'), d.law) : null), num(section ? share(d.share) : ''))))));
  }

  if (place.withdrawals.length > 0) {
    land.push(part('Withdrawals that close or may close land', table(['Case', 'Type and status', 'Effect', { text: 'Share', n: true }],
      place.withdrawals.map((w) => row(
        el('td', {}, w.case_name || '(no name)', el('br'), el('span', { className: 'note' }, w.case_number)),
        el('td', {}, w.type_name || w.product_name || w.product_code || '', el('br'), el('span', { className: 'note' }, w.disposition || '')),
        el('td', { className: closesFor(w) || inDoubt(w) ? 'bad' : null }, effectText(w), el('br'),
          el('span', { className: 'note' }, basisText(w))),
        num(section ? share(w.share) : ''))))));
  }
  if (place.platChecks.length > 0) {
    land.push(part('May not be open', table(['Case', 'Type and status', 'Why to check', { text: 'Share', n: true }],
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
      ...shortTable(el, (rows) => table(['Case', 'Type and status', 'Why open'], rows), open.first.map((w) => row(
        el('td', {}, w.case_name || '(no name)', el('br'), el('span', { className: 'note' }, w.case_number)),
        el('td', {}, w.type_name || w.product_name || w.product_code || '', el('br'), el('span', { className: 'note' }, w.disposition || '')),
        basisText(w))), 30, 'Show all ' + count(open.count))));
  }

  // What each fact rests on is one click away, under the fact itself.
  const groups = byHolder(claims);
  const named = place.namedClaims.length;
  const inRed = (text, isBad) => el('span', { className: isBad ? 'bad' : null }, text);
  body.push(el('div', { className: 'short-facts' },
    fact('claims', 'Claims', [inRed(claims.length === 0 ? 'No active claim on record' + (around > 0 ? ' here; ' + count(around) + ' in the rest of the ' + wholeOf(place) : '')
      : plural(claims.length, 'active claim') + ', ' + holdersText(groups) + ': ' + kindsOf(claims) + (section && claimed >= 1 ? '; the shapes cover ' + claimed + '% of the ' + groundOf(place) : '') + (around > 0 ? '; ' + count(around) + ' more in the rest of the ' + wholeOf(place) : ''), claims.length > 0),
    named > 0 ? '; ' + count(named) + ' named here, drawn elsewhere' : null], claims.length + named > 0 ? claimsBlock(place, groups) : null),
    // In red only the part that is not open, not the whole line.
    fact('land', 'Land', [...(place.surface.length === 0 ? [inRed('No manager on record', true)]
      : place.surface.flatMap((s, i) => [i > 0 ? ', ' : null, inRed((section ? share(s.share) + ' ' : '') + (AGENCIES[s.agency_code] || s.agency_code), s.land_class !== 'open')])),
    ...(closures.length === 0 ? ['; no closure mapped for ' + name] : closures.map((text) => el('div', { className: 'bad' }, text)))], block('Land', ...land)),
    fact('estate', 'Minerals', [estateText(place)], estateBlock(place)),
    section ? fact('records', 'Records', [recordsText(place, c)], block('Records', depositBlock(place), place.minerals.some((m) => m.commodity === c.code) ? mineralBlock(place) : null,
      state.colour === 'rocks' || place.dot ? null : chemistry, assayBlock(place))) : null,
    // The answer names the evidence, but for a mineral that is not staked.
    place.ranked && !isStaked(c) ? fact('evidence', 'Evidence', [evidenceText(place.ranked.evidence[c.code]).replace(/^./, (x) => x.toUpperCase())]) : null));

  // What to beware of. Never folded.
  const lines = [];
  if (mayBeClaimed(place)) {
    const [least, most] = [Math.min, Math.max].map((f) => f(...place.namedClaims.map((n) => n.metres)));
    const km = (metres) => (metres / 1000).toFixed(1);
    lines.push(el('li', { className: 'bad' }, plural(place.namedClaims.length, 'active claim names', 'active claims name') + ' this ' + wholeOf(place) + ' in BLM\'s text, but BLM draws ' + (place.namedClaims.length === 1 ? 'it ' : 'them ') +
      (km(least) === km(most) ? km(least) : km(least) + ' to ' + km(most)) + ' km away. ' + (place.namedClaims.length === 1 ? 'It is' : 'They are') + ' not counted here, and the ground may be taken. Listed under Claims.'));
  } else if (place.namedClaims.length > 0 && place.section.cut_from && place.ranked?.parts.length > 0) {
    lines.push(el('li', {}, plural(place.namedClaims.length, 'active claim names', 'active claims name') + ' the larger piece this square was cut from, but BLM draws ' + (place.namedClaims.length === 1 ? 'it' : 'them') + ' outside it. Where in the piece is not known. Listed under Claims.'));
  }
  for (const d of study) lines.push(el('li', {}, inside(d) + (d.name || 'an unnamed') + ' Wilderness Study Area: open, with stricter surface rules.'));
  for (const d of opened) lines.push(el('li', {}, inside(d) + (d.name || 'an unnamed area') + ' (' + KINDS[d.kind].toLowerCase() + '): counted as open.'));
  for (const r of place.rules) lines.push(el('li', {}, 'Your rule: ', el('a', { href: '/rules.html' }, r.label), ', set to ' + { closed: 'Closed', metals: 'Metals only', conditional: 'Conditional', open: 'Open' }[r.setting] + '.' + (r.reason ? ' ' + r.reason : '')));
  const mayClose = [...place.platChecks, ...naming(place)].filter(mayClosePlat);
  for (const g of platGroups(mayClose)) lines.push(el('li', { className: 'bad' }, 'May not be open' + (g.share > 0 && section ? ', ' + g.most + share(g.share) + ' of the ' + groundOf(place) : '') + ': ' + g.why + ' Check the Master Title Plat. What nothing else closes counts as open here, and a claim there could be void (' + g.cases.join(', ') + ').'));
  // A closure BLM records for this very section, though not where in it.
  const shapeless = place.shapelessWithdrawals.filter((w) => closesFor(w) || inDoubt(w));
  const unmapped = naming(place).filter((w) => closesFor(w) || inDoubt(w));
  if (unmapped.length > 0) lines.push(el('li', { className: 'bad' }, plural(unmapped.length, 'withdrawal without an outline names', 'withdrawals without an outline name') + ' ' + namedText(place) + ' and ' +
    (!unmapped.every(closesFor) ? 'may close' : unmapped.length === 1 ? 'closes' : 'close') + ' land to ' + name + ', not counted in the figures: ' + unmapped.map((w) => w.case_name || w.case_number).join(', ') + '.'));
  const elsewhere = shapeless.length - unmapped.length;
  if (elsewhere > 0) lines.push(el('li', {}, plural(elsewhere, 'withdrawal', 'withdrawals') + ' without an outline ' + (elsewhere === 1 ? 'names' : 'name') + ' this township, not counted here: see Land.'));
  if (place.withdrawals.some(inDoubt)) lines.push(el('li', { className: 'bad' }, 'Land here is closed except to metals, and counted as open to ' + name + '. ' + c.metals_doubt));
  const ground = place.estate.under;
  if (ground && ground.split >= 1) lines.push(el('li', {}, Math.round(ground.split) + '% ' + (place.quarter ? 'of the ' + wholeOf(place) + ' ' : '') + 'is private land over federal minerals: possible under special rules, not counted as likely open.' +
    (place.estate.byPatents && place.state?.code === 'CA' && place.surface.some((s) => s.agency_code === 'UND') ? ' The surface map of California leaves private land undetermined; a land patent shows this to be private.' : '')));
  if (ground && ground.unshown >= 5) lines.push(el('li', { className: 'bad' }, Math.round(ground.unshown) + '% ' + (place.quarter ? 'of the quarter section ' : '') + 'is federal land where the map shows no federal minerals open to claims. It still counts as open: check the Master Title Plat.'));
  if (place.state?.code === 'CA' && place.surface.some((s) => s.agency_code === 'USFS')) lines.push(el('li', {}, 'The Forest Service publishes few of its withdrawals in California: ask the ranger district.'));
  for (const x of place.candidates) lines.push(el('li', {}, 'In candidate ', el('a', { href: '/candidates.html?id=' + x.id }, x.name), ' (' + x.commodity.toLowerCase() + ', ' + x.status.toLowerCase() + ').'));
  if (lines.length > 0) body.push(el('ul', { className: 'facts' }, ...lines));
  const { claims: { asOf, isLate }, closures: shut } = setup;
  body.push(el('p', { className: 'note caution' }, asOf ? el('span', { className: isLate ? 'bad' : null }, 'Claims as of ' + date(asOf) + '. ') : null,
    shut?.isLate ? el('span', { className: 'bad' }, 'Closed land as of ' + date(shut.at) + ' (' + shut.title + '): later closures are not counted. ') : null, 'Likely, never confirmed. Check the plat and the county records: new claims often show 2 to 3 months late.'));
  body.push(...ofView);

  const total = (list) => count(list.filter((x) => x.codes.includes(c.code)).length);
  if (state.colour !== 'falling' && place.falling.closed.total + place.falling.overdue.total > 0) body.push(fold('falling', [place.falling.overdue.total > 0 ? count(place.falling.overdue.total) + ' overdue' : null, place.falling.closed.total > 0 ? count(place.falling.closed.total) + ' closed' : null].filter(Boolean).join(', '), fallen));

  // The rest under one line, which says what there is of it.
  const rock = place.rocks.rocks.find((r) => r.atPoint)?.label ?? '';
  const more = [state.colour === 'rocks' ? null : fold('rocks', rock, geology), state.colour === 'past' ? null : fold('past', place.past?.total ? plural(place.past.total, 'holder') : '', history),
    state.colour === 'waste' || !piles ? null : fold('waste', plural(place.waste.length, 'place'), piles),
    ...(section ? [fold('reports', total(place.reports), reportBlock(place)), fold('potential', count(place.potential.length), potentialBlock(place))] : []),
    fold('survey', '', surveyBlock(place))]; // also where there is no section: some big mines lie on such ground
  const reports = place.reports?.filter((x) => x.codes.includes(c.code)).length ?? 0;
  more.push(fold('about', '', block('About these figures', el('p', { className: 'note' },
    (place.estate.byPatents ? 'Who owns the minerals is known only where a land patent says so' : place.estate.mapped ? 'The map of mineral ownership has gaps' : 'Mineral ownership is not mapped here') + ', and claims or withdrawals without a shape may be missing.' +
      (place.quarter ? ' The evidence, the distances to it and to samples and deposits, and who held the ground before are those of the whole ' + wholeOf(place) + '. A strip less than 40 m wide along the edge is left out: the line between the quarters is only close to the surveyed one.' : '') +
      (section && setup.ranked.built ? ' Room is counted in full lode claims of 20.66 acres. ' + countedText() : '') + smallText()))));
  body.push(fold('more', [state.colour === 'rocks' ? null : rock, state.colour === 'past' || !place.past?.total ? null : plural(place.past.total, 'earlier holder'), state.colour === 'waste' || !piles ? null : 'mine waste', section && reports > 0 ? plural(reports, 'report') : null,
    section && place.potential.length > 0 ? 'potential for ' + plural(place.potential.length, 'industrial mineral') : null,
    (place.surveyPlaces?.length ?? 0) + (place.districts?.length ?? 0) > 0 ? 'Arizona survey' : null].filter(Boolean).join('; '), block('More', ...more)));

  $('report-body').replaceChildren(...body.filter(Boolean));
  $('report').scrollTop = 0;
  map.getSource('selected').setData(section
    ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: (place.quarter ?? section).outline, properties: {} }, ...(place.quarter ? [{ type: 'Feature', geometry: section.outline, properties: { around: true } }] : [])] }
    : { type: 'Feature', geometry: { type: 'Point', coordinates: [place.point.lon, place.point.lat] }, properties: {} });
}

// The report takes the right side of the map. What stays in view keeps its
// place, and a point of interest that the report would cover is brought back.
// From the list of the busiest: to the report, and back to the list when it is closed.
let cameFrom = null;
const isLoose = (...ids) => document.activeElement === document.body || ids.some((id) => $(id).contains(document.activeElement));
const toReport = () => { if (isLoose('busiest', 'largest', 'best', 'waste-list', 'report')) $('report-title').focus(); };

function setReportOpen(open, lon, lat) {
  if ($('report').hidden === !open) return;
  const before = map.getContainer().clientWidth;
  $('report').hidden = !open;
  map.resize();
  const after = map.getContainer().clientWidth;
  map.panBy([-(before - after) / 2, 0], { animate: false });
  if (open && lon !== undefined && !map.getBounds().contains([lon, lat])) map.panTo([lon, lat], { animate: false });
}

// The section of the open report, for an outline: its id, and the name a candidate there gets.
const sectionShown = () => (lastPlace?.section && map.getBounds().contains([lastPlace.point.lon, lastPlace.point.lat]) ? sectionOf(lastPlace) : null);
// `within`: the outline of the quarter picked, whose cells are to be taken.
function sectionOf({ section: s, quarter }) {
  return { id: s.section_id, within: quarter?.outline ?? null, quarter: quarter?.name ?? null, name: (s.township ? s.township + ' ' : '') + (/^\d+$/.test(s.label || '') ? 'sec. ' + Number(s.label) : s.label || s.section_id) + (quarter ? ' ' + quarter.name : '') };
}

// Solid where the section has ground likely open: that is the next step. Quiet elsewhere.
function drawOutlineButton(place) {
  const button = $('report-outline');
  button.hidden = !place?.section || outlining() || Boolean(refusal());
  button.classList.toggle('quiet', !place?.ranked || openParts(place, commodity()).length === 0);
  // The block the answer above speaks of, where it goes on over more ground than this.
  const c = commodity();
  const parts = button.hidden || !place.ranked || !isStaked(c) || !place.ranked.evidence[c.code] ? [] : openParts(place, c);
  const block = roomiest(parts);
  const room = openGround({ free: parts.find((p) => p.part === 'free')?.acres, partly: parts.find((p) => p.part === 'partly')?.acres });
  $('report-block').hidden = !block || block.room <= room.free + room.partly;
  if (block) {
    $('report-block').dataset.part = block.part;
    $('report-block').textContent = 'Outline the ' + (block.part === 'partly' ? 'partly claimed ' : '') + 'block, room for ' + count(block.room);
    $('report-block').title = 'The whole block this ground lies in, with room for about ' + plural(block.room, 'claim');
  }
}

// From the quarter section to its section, and back.
function drawPartButton(place) {
  const button = $('report-part');
  // Of one found by its name no quarter was pointed at.
  button.hidden = !place?.section?.hasQuarters || (place.isFound && !place.quarter);
  if (place) button.textContent = place.quarter ? 'Show the whole ' + (place.section.cut_from ? 'square' : 'section') : 'Show the quarter section';
}

// Zoomed out a quarter section is too small to point at.
const partAt = () => (map.getZoom() >= REPORT_ZOOM ? 'quarter' : 'section');
const placeAt = (lon, lat, part) => '/api/explorer/place?lon=' + lon.toFixed(6) + '&lat=' + lat.toFixed(6) + '&part=' + part;

let latestAsk = 0;
async function showPlace(lon, lat, dot = null, cards = null, part = partAt(), isFound = false) {
  latestAsk += 1;
  const mine = latestAsk;
  lastPlace = null;
  drawOutlineButton(null);
  const wasOnPart = document.activeElement === $('report-part');
  drawPartButton(null);
  setReportOpen(true, lon, lat);
  // The outline of the ground read before does not stand beside the new heading.
  if (!wasOnPart) map?.getSource('selected')?.setData({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: {} });
  if (wasOnPart) $('report-title').focus();
  $('report-title').textContent = 'Reading the ground';
  $('report-sub').textContent = '';
  $('report-body').replaceChildren();
  try {
    const place = await ask(placeAt(lon, lat, part) + (dot === null ? '' : '&sample=' + dot));
    place.dot = dot;
    place.wantedQuarter = part === 'quarter';
    place.isFound = isFound;
    if (cards) place.cards = cards;
    await mapUp;
    if (mine === latestAsk) drawReport(place);
  } catch (err) {
    if (mine !== latestAsk) return;
    $('report-title').textContent = 'The report could not be read';
    $('report-sub').textContent = err.message;
  }
}

// Recent staking at a place: a card for each group, Notice or Plan, and close by the report of the section too.
async function showStaking({ ids, serials, first = 4 }, lon, lat, goTo = cameFrom !== null) {
  latestAsk += 1;
  const mine = latestAsk;
  lastPlace = null;
  drawOutlineButton(null);
  drawPartButton(null);
  setReportOpen(true, lon, lat);
  $('report-title').textContent = 'Reading the claims';
  $('report-sub').textContent = '';
  $('report-body').replaceChildren();
  map.getSource('selected').setData({ type: 'FeatureCollection', features: [] });
  const isNear = map.getZoom() >= REPORT_ZOOM;
  const tools = { el, tag, table, row, plural, count, date, shortTable };
  // One that cannot be read does not take the others with it.
  let failed = null;
  const read = (url) => ask(url).catch((err) => { failed = err; return null; });
  const groupCards = async (some) => (await Promise.all(some.map((id) => read('/api/explorer/staking/' + id)))).filter(Boolean).map((g) => {
    const card = groupCard(tools, g, !isNear);
    card.querySelector('.zoom-to')?.addEventListener('click', () => { frame(g, true); showStaking({ ids: [g.id], serials: [] }, ...g.at, true); });
    return card;
  });
  const operationCards = async (some) => (await Promise.all(some.map((serial) => read('/api/explorer/operations/' + encodeURIComponent(serial))))).filter(Boolean).map((p) => operationCard(tools, p));
  // The rest of what lies here, a few at a time.
  const others = (rest, cardsOf, one) => {
    if (rest.length === 0) return [];
    const button = el('button', { type: 'button', className: 'plain more-here' }, 'Show ' + (rest.length > 5 ? '5 of ' : '') + plural(rest.length, one) + ' here');
    button.addEventListener('click', async () => {
      button.disabled = true;
      const cards = await cardsOf(rest.slice(0, 5));
      const next = [...cards, ...others(rest.slice(5), cardsOf, one)];
      button.replaceWith(...(next.length > 0 ? next : [el('p', { className: 'note' }, failed?.message ?? 'Nothing more could be read.')]));
      const heading = cards[0]?.querySelector('h3');
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
    });
    return [button];
  };
  const [operations, groups, place] = await Promise.all([operationCards(serials.slice(0, 3)), groupCards(ids.slice(0, first)),
    isNear ? read(placeAt(lon, lat, 'quarter')) : null]);
  if (mine !== latestAsk) return;
  const problem = failed;
  let note = null;
  if (problem?.status === 404) {
    note = 'The claims were worked out again since this page was opened. The map is drawn anew: click once more.';
    refreshStaking().catch((err) => { $('busiest-note').textContent = err.message; });
  } else if (problem) note = problem.message;
  const cards = [...operations, ...others(serials.slice(3), operationCards, 'more case'), ...groups, ...others(ids.slice(first), groupCards, 'more staker')].filter(Boolean);
  if (place) {
    Object.assign(place, { cards, notice: note, wantedQuarter: true });
    drawReport(place);
  } else {
    $('report-title').textContent = operations.length + groups.length > 0 ? 'Recent staking' : 'The claims could not be read';
    $('report-sub').textContent = isNear || groups.length === 0 ? '' : 'Zoom to it for the report on the ground.';
    $('report-body').replaceChildren(...(note ? [el('p', { className: 'note' }, note)] : []), ...cards);
    $('report').scrollTop = 0;
  }
  if (goTo) toReport();
}

function closeReport() {
  latestAsk += 1;
  lastPlace = null;
  const back = cameFrom !== null && isLoose('report') ? cameFrom : null;
  cameFrom = null;
  setReportOpen(false);
  map.getSource('selected').setData({ type: 'FeatureCollection', features: [] });
  // The list is drawn anew as the map widens.
  if (back !== null) setTimeout(() => ([...document.querySelectorAll('#busiest button, #largest button, #best button, #waste-list button')].find((b) => b.offsetParent !== null && (b.dataset.block ?? b.firstChild.textContent) === back) ?? $(inPast() ? 'past-years' : inStaking() ? 'staking-by' : 'colour')).focus());
}

// -------------------------------------------------------------------- find

let findTimer = null;
let latestFind = 0;
let listedFor = null; // the text the list answers

function goTo(lon, lat) {
  map.jumpTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 13) });
  const shown = showPlace(lon, lat);
  map.jumpTo({ center: [lon, lat] }); // in the middle of what the report leaves of the map
  return shown;
}

// What the list holds now; and what a kind of place is called, with how near the map goes to it.
let answered = { section: null, quarter: null, part: false, items: [] };
let latestOpen = 0;
const CALLED = { 'Populated Place': ['town or settlement', 12.5], Summit: ['peak', 12.5], Range: ['mountain range', 9.5], Stream: ['creek or river', 11], Gap: ['pass', 12.5], Valley: ['valley or canyon', 11], Basin: ['basin', 11], Area: ['area', 10], Plain: ['plain', 10], Flat: ['flat', 11.5] };
const calledAs = (c) => CALLED[c] ?? [c.toLowerCase(), 12.5];
const upTo = (n) => (n === 1 ? '1 more result.' : count(n) + ' more results.');
const sayFound = (...parts) => $('find-note').replaceChildren(...parts);
const HINT = ' Try a town, a mine, a company, a claim, T33N R53E sec 21, or 40.7, -116.1.';

// What the list says of a result, after its name.
function aboutFound(x) {
  if (x.kind === 'land') {
    return [x.state, x.meridian && x.meridian + ' Meridian', answered.section !== null && !x.section ? 'the whole township' : answered.quarter && x.section && !x.quarter ? 'the whole section' : null];
  }
  if (x.kind === 'claim') return ['claim ' + x.serial_number, x.geo_state, x.is_open ? null : 'closed', x.on_map ? null : 'not on the map'];
  if (x.kind === 'company' || x.kind === 'claimant') return [x.kind, x.ticker, x.also && 'also ' + x.also, plural(x.claims, 'active claim')];
  const what = x.kind === 'mine' ? 'mine or prospect' : x.kind === 'district' ? 'mining district' : calledAs(x.class)[0];
  return [what, x.also && 'also ' + x.also, x.county ? x.county + (x.state === x.county ? '' : ' County') + ', ' + x.state : x.state];
}
const nameFound = (x) => (x.kind === 'land' ? (x.quarter ? x.quarter + ' quarter of ' : '') + (x.section ? 'section ' + x.sectionLabel.replace(/^0+(?=.)/, '') + ', ' : '') + x.township : x.kind === 'claim' ? x.claim_name || '(no name)' : x.name);

// The report on other ground does not stay beside the place found.
const leaveReport = () => { if (!outlining() && !$('report').hidden) closeReport(); };

// What was typed is answered: a search still waiting or a claim still being read must not take the map away again.
function stopFinding() {
  clearTimeout(findTimer);
  latestFind += 1;
  latestOpen += 1;
}

// A result picked. What it was is said, since Enter takes the first one.
function openFound(x) {
  stopFinding();
  best?.release();
  if ($('find').contains(document.activeElement)) $('find-text').focus(); // the button pressed goes away
  $('find-results').hidden = true;
  const others = answered.items.length - 1;
  // The list stays behind the box.
  const more = others > 0 ? [' ', el('button', { type: 'button', className: 'plain link', id: 'find-more' }, upTo(others))] : [];
  if (x.kind === 'claim') return openClaim(x, more);
  if (x.kind === 'company' || x.kind === 'claimant') return openHolder(x, more);
  if (x.kind === 'land') return openLand(x, more);
  const about = nameFound(x) + ': ' + aboutFound(x).filter(Boolean).join(' · ') + '.';
  if (x.kind === 'mine') {
    sayFound(about, ' Its recorded position can be some hundred metres off.', ...more);
    return goTo(x.lon, x.lat);
  }
  leaveReport();
  sayFound(about, ...more);
  map.jumpTo({ center: [x.lon, x.lat], zoom: x.kind === 'district' ? 11 : calledAs(x.class)[1] });
}

async function openClaim(c, more) {
  const mine = latestOpen;
  try {
    // One that BLM lists as closed brings its own outline; the app keeps no other record of it.
    const claim = c.closed ? { ...c, west: c.west ?? null } : await ask('/api/explorer/claims/' + encodeURIComponent(c.serial_number));
    const name = (c.claim_name ? c.claim_name + ', ' : '') + 'claim ' + c.serial_number;
    if (mine !== latestOpen) return;
    more = [' ', atBlm(el, c.serial_number, 'Open at BLM'), ...more];
    if (claim.west === null) { leaveReport(); sayFound(name + (claim.is_open ? '' : ', is closed and') + ' has no shape and names no section the app could find, so it cannot be shown on the map.', ...more); return; }
    sayFound(name + (claim.placed ? ' has no shape of its own. It is shown on the section named for it.' : !claim.is_open ? ' is closed' + (c.closed ? ', since about ' + date(c.closed) : '') + '. This is where it was.' : '.'), ...more);
    map.fitBounds([[claim.west, claim.south], [claim.east, claim.north]], { padding: 80, maxZoom: 14, animate: false });
    showPlace((claim.west + claim.east) / 2, (claim.south + claim.north) / 2, null, null, 'section', true);
  } catch (err) {
    if (mine === latestOpen) sayFound(err.message);
  }
}

// A township, a section or a quarter of one.
function openLand(p, more) {
  map.fitBounds([[p.west, p.south], [p.east, p.north]], { padding: p.section ? 80 : 20, maxZoom: 14, animate: false });
  if (p.section) {
    sayFound(answered.quarter && !p.quarter ? 'This section is not divided into regular quarters, so all of it is shown.'
      : answered.part ? 'The whole ' + (p.quarter ? 'quarter ' : '') + 'section is shown: the app does not draw the part you named by itself.' : '', ...more);
    showPlace(p.lon, p.lat, null, null, p.quarter ? 'quarter' : 'section', true);
    return;
  }
  leaveReport();
  sayFound(p.township + ', ' + p.state + '.' + (answered.section !== null ? ' Section ' + answered.section + ' is not on record there.' : '') + (outlining() ? '' : ' Click the map for a report on the ' + (partAt() === 'quarter' ? 'quarter section' : 'section') + ' there.'), ...more);
}

// The claims of a company or a claimant: Recent staking, with only theirs.
function openHolder(x, more) {
  const profile = el('a', { href: '/companies.html?' + (x.companyId ? 'company=' + x.companyId : 'name=' + encodeURIComponent(x.name)) }, 'Profile');
  if (x.shown === 0 || outlining()) {
    if (!outlining()) leaveReport();
    sayFound(x.name + (x.claims === 0 ? ' has no active claim that names it. ' : ' has ' + plural(x.claims, 'active claim') + '. ' + (x.shown === 0
      ? 'None can be shown as its own: they are listed first under another holder, have no known place, or lie outside the states covered. ' : 'Finish the outline to see them on the map. ')), profile, ...more);
    return;
  }
  leaveReport();
  Object.assign(state, { who: whoOf(x), year: null, type: '', tier: '', colour: 'staking' });
  // All of its claims, the old ones too, for this visit.
  if (!state.older) { linked.older = { was: false, now: true }; state.older = true; }
  $('some-note').textContent = '';
  $('more-staking').open = true;
  $('colour').value = 'staking';
  $('colour').dispatchEvent(new Event('change'));
  sayFound('Recent staking now shows only ' + x.name + ': ' + (x.shown < x.claims
    ? count(x.shown) + ' of its ' + plural(x.claims, 'active claim') + '. The others are listed first under another holder, have no known place, or lie outside the states covered. '
    : plural(x.claims, 'active claim') + '. '), profile, ...more);
  map.fitBounds([[x.west, x.south], [x.east, x.north]], { padding: 40, maxZoom: 12, animate: false });
}

function listFound(answer) {
  answered = answer;
  const { township, section, quarter, items } = answer;
  $('find-results').replaceChildren(...items.map((x, i) => el('li', {}, el('button', { type: 'button', className: 'plain', 'data-nr': i },
    el('strong', {}, nameFound(x)), ' ' + aboutFound(x).filter(Boolean).join(' · ')))));
  $('find-results').hidden = items.length === 0;
  const land = items.filter((x) => x.kind === 'land');
  sayFound(township ? (land.length === 0 ? 'No township of that name is on record.' : section !== null && land.every((p) => !p.section) ? 'No section ' + section + ' is on record there.'
    : quarter && land.every((p) => !p.quarter) ? 'That section is not divided into regular quarters.' : land.length > 1 ? 'The nearest to the map comes first.' : '')
    : items.length === 0 ? 'Nothing of that name or number was found.' + HINT
      : el('span', { className: 'unseen' }, plural(items.length, 'result') + '. Enter opens the first.'));
}

async function find() {
  latestOpen += 1;
  const text = $('find-text').value.trim();
  latestFind += 1;
  const mine = latestFind;
  sayFound();
  if (text === '' || readCoordinates(text)) { $('find-results').hidden = true; return; }
  try {
    const middle = map?.getCenter() ?? { lng: -115, lat: 40 };
    const answer = await ask('/api/explorer/find?q=' + encodeURIComponent(text) + '&lon=' + middle.lng.toFixed(3) + '&lat=' + middle.lat.toFixed(3));
    if (mine !== latestFind) return;
    listedFor = text;
    listFound(answer);
  } catch (err) {
    if (mine === latestFind) { $('find-results').hidden = true; sayFound(err.message); }
  }
}

async function submitFind(event) {
  event.preventDefault();
  clearTimeout(findTimer);
  const text = $('find-text').value.trim();
  const at = readCoordinates(text);
  if (at) {
    stopFinding();
    $('find-results').hidden = true;
    sayFound(at.wrong ? 'Those coordinates are not of a place in the West.' : '');
    if (!at.wrong) goTo(at.lon, at.lat);
    return;
  }
  // What is typed now, not what the list was made for.
  if ($('find-results').hidden || listedFor !== text) await find();
  if (answered.items.length > 0 && !$('find-results').hidden && listedFor === $('find-text').value.trim()) openFound(answered.items[0]);
}

// ------------------------------------------------------------------- start

async function drawCandidates() {
  try {
    const shapes = await ask('/api/candidates/shapes');
    map.getSource('candidates').setData(shapes);
    hasCandidates = shapes.features.length > 0;
    trouble.gone('candidates', 'all');
    drawPanel();
    drawUsual();
  } catch { trouble.failed('candidates', 'all'); }
}

function pickCommodity(code) {
  if (!setup.commodities.some((c) => c.code === code)) return;
  state.commodity = code;
  $('commodity').value = code;
  remember();
  applyCommodity();
}

let reportLeft = null; // the report an outline was started from
// The outline mode, and a link that asks for it: ?outline=new, &closed=serial number, or ?outline=12 for a saved one.
// The Commodities page links with ?commodity=cu&colour=ranked.
function startOutline() {
  outline = createOutline({
    map, el, ask, send, commodity, isRanked: () => setup.ranked.built, isNearOnly: () => state.colour === 'ranked' && isNearOnly(), setCommodity: pickCommodity, refusal: () => refusal(), mostKinds: () => mostKinds(commodity()), weakText, sectionShown, onSaved: drawCandidates,
    onMode: (on, sectionId) => {
      if (on) {
        // The section stays outlined on the map, and its report comes back afterwards.
        reportLeft = lastPlace?.section && (lastPlace.section.section_id === sectionId || sectionShown()) ? lastPlace : null;
        cameFrom = null;
        closeReport();
        if (reportLeft) map.getSource('selected').setData({ type: 'Feature', geometry: reportLeft.section.outline, properties: {} });
      }
      map.getCanvas().style.cursor = on ? 'crosshair' : '';
      applyOverlay();
      applyScores();
      drawZoomNote();
      if (on) return;
      // One found by a search meanwhile stays.
      if (!$('report').hidden) { reportLeft = null; drawOutlineButton(lastPlace); return; }
      if (!reportLeft) return;
      const { point: { lon, lat }, dot, cards, quarter, isFound } = reportLeft;
      reportLeft = null;
      if (map.getBounds().contains([lon, lat])) showPlace(lon, lat, dot, cards, quarter ? 'quarter' : 'section', isFound);
      else map.getSource('selected').setData({ type: 'FeatureCollection', features: [] });
    },
  });
  const q = new URLSearchParams(location.search);
  const wanted = q.get('outline');
  // The number that links here counts evidence.
  // From a row of Activity: only the ground near its claims, with the room it speaks of.
  const near = [1, 2, 3, 4].includes(Number(q.get('near'))) ? Number(q.get('near')) : 0;
  underLink(() => {
    if (q.get('colour') === 'ranked') Object.assign(state, { colour: 'ranked', rank: 'evidence', near, top: false, ...(near && setup.staking.periods.includes(Number(q.get('days'))) ? { days: Number(q.get('days')) } : {}), ...(/^[1-9]\d{0,3}$/.test(q.get('least') ?? '') ? { least: Number(q.get('least')) } : {}) });
    readLink(q);
  });
  if (q.get('colour') === 'ranked') { $('colour').value = 'ranked'; applyScores(); drawZoomNote(); }
  for (const view of ['staking', 'falling', 'lands', 'rocks', 'past', 'waste']) if (q.get('colour') === view) { state.colour = view; $('colour').value = view; applyScores(); drawZoomNote(); }
  if (q.get('commodity')) pickCommodity(q.get('commodity'));
  // ?place=lon,lat opens the report there.
  const point = /^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,2}(?:\.\d+)?)$/.exec(q.get('place') ?? '');
  if (point) goTo(Number(point[1]), Number(point[2]));
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  if (wanted === 'new' && q.get('closed')) outline.startOnClosed(q.get('closed'));
  else if (wanted === 'new') outline.startHere();
  else if (/^\d{1,9}$/.test(wanted ?? '')) outline.change(Number(wanted));
}

// Links from Activity, Companies and the old Falling open page: which claims to show in those two views.
function readLink(q) {
  if (!['staking', 'falling'].includes(q.get('colour'))) return;
  const year = Number(q.get('year'));
  if (q.get('year')) state.span = setup.staking.spans.includes(Number(q.get('span'))) ? Number(q.get('span')) : 1;
  Object.assign(state, {
    year: year >= firstEnd() && year <= setup.staking.thisYear ? year : null, who: null,
    type: ['lode', 'placer', 'site'].includes(q.get('type')) ? q.get('type') : '', tier: ['large', 'tracked', 'untracked', 'private', 'none'].includes(q.get('tier')) ? q.get('tier') : '',
  });
  if (q.get('colour') === 'falling') Object.assign(state, { fallingList: LISTS.includes(q.get('list')) ? q.get('list') : 'closed', fallingWhen: WHENS.includes(q.get('when')) ? q.get('when') : 'recent', fallingFree: q.get('free') === '1' });
  else if (setup.staking.periods.includes(Number(q.get('days')))) state.step = Number(q.get('days'));
  if (q.get('operations') === '1') state.operations = true;
  if (q.get('earlier') === '1') state.earlier = true;
  const [company, name] = [Number(q.get('company')) || null, q.get('name')];
  if (q.get('colour') !== 'staking' || (!company && !name)) return;
  // The name follows; until it is read the number alone picks the claims.
  state.who = { companyId: company, name: company ? 'company number ' + company : name };
  $('more-staking').open = true;
  const asked = state.who;
  readStakers().then((list) => {
    if (state.who !== asked) return; // another choice was made meanwhile
    const found = list.find((s) => (company ? s.companyId === company : !s.companyId && s.name === name));
    if (!found) $('some-note').textContent = 'That company or claimant is no longer there, so all are shown.';
    state.who = found ? whoOf(found) : null;
    applyScores();
  }).catch((err) => { $('some-note').textContent = err.message; });
}

function problem(message) {
  $('map-problem').textContent = message;
  $('map-problem').hidden = false;
}

// What of the map could not be read, over the map, with a way to ask again.
const trouble = createTileTrouble((text) => {
  $('tile-problem').hidden = text === null;
  $('tile-problem-text').textContent = text ?? '';
});
const readAgain = () => {
  for (const [source, places] of trouble.missing()) {
    if (source === 'candidates') drawCandidates();
    else map.refreshTiles(source, places);
  }
};
$('tile-again').addEventListener('click', readAgain);

// A map still being read looks like open ground without claims, so it says so. The background streets do not count.
let loadingTimer = null;
let ownSources = [];
let isUp = false;
let loadingSince = 0;
function isLoading() {
  return !isUp || asking > 0 || ownSources.some((id) => map.getSource(id) && !map.isSourceLoaded(id));
}
function tellLoading() {
  if (loadingTimer !== null) return;
  loadingSince = performance.now();
  loadingTimer = setInterval(() => {
    const isBusy = isLoading();
    $('map-loading').hidden = !isBusy || performance.now() - loadingSince < 300;
    if (!isBusy) { clearInterval(loadingTimer); loadingTimer = null; }
  }, 150);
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
  $('overlay').append(...setup.overlays.map((o) => el('option', { value: o.name }, o.title)));
  $('overlay').value = picked()?.name ?? '';
  $('staking-days').replaceChildren(...setup.staking.periods.map((days) => el('option', { value: days }, periodText(days))));
  Object.assign($('staking-year'), { min: setup.staking.firstYear, max: setup.staking.thisYear });
  $('staking-span').replaceChildren(...setup.staking.spans.map((n) => el('option', { value: n }, n === 1 ? '1 year' : n + ' years')));
  const lastDays = (n) => 'The last ' + (n === 365 ? '12 months' : n + ' days');
  [lastDays(setup.falling.days), lastDays(setup.falling.altDays), 'All stored' + (setup.falling.closedFrom ? ', from ' + date(setup.falling.closedFrom) : '')].forEach((text, i) => { $('falling-when').options[i].textContent = text; });
  const mapped = el('span', {}, hasMinerals() ? mineralText() : 'Not loaded yet.', closer(8));
  $('estate-states').replaceChildren(mapped);
  drawPanel();
  for (const panel of document.querySelectorAll('#panel .group')) {
    const { panel: name } = panel.dataset;
    panel.open = isUnfolded(panel);
    panel.addEventListener('toggle', () => { state.panels[panelKey(name, state.colour)] = panel.open; remember(); });
  }

  const linked = location.hash !== '';
  try {
    map = new maplibregl.Map({
      container: 'map', style: buildStyle(), hash: true, minZoom: 3, maxZoom: 18,
      ...(keptPlace() ?? { bounds: setup.extent ?? [-125, 31, -102, 49], fitBoundsOptions: { padding: 20 } }),
      dragRotate: false, pitchWithRotate: false, attributionControl: { compact: true },
    });
  } catch (err) {
    problem('The map could not start: ' + err.message);
    return;
  }
  if (linked) keepPlace();
  map.on('moveend', keepPlace);
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  // A tile that failed stays told until it is read or out of view: a blank patch looks like open ground. One of the background leaves the data standing.
  map.on('error', ({ sourceId, tile }) => { if (tile && sourceId !== 'osm') trouble.failed(sourceId, tile.tileID.key, tile.tileID.canonical); });
  for (const event of ['sourcedata', 'sourcedataabort']) map.on(event, ({ sourceId, tile }) => { if (tile) trouble.gone(sourceId, tile.tileID.key); });
  map.on('dataloading', ({ dataType, sourceId }) => { if (dataType === 'source' && sourceId !== 'osm') tellLoading(); });
  tellLoading();
  map.on('load', () => {
    isUp = true;
    ranked = createRanked(map, setup.ranked.asOf);
    map.addImage('plat-check', stripes(), { pixelRatio: 2 });
    map.addImage('deposit', diamond(rgbOf(COLOR.deposit)), { pixelRatio: 2 });
    map.addImage('deposit-placer', diamond(rgbOf(COLOR.placer)), { pixelRatio: 2 });
    map.addImage('deposit-past', diamond([255, 255, 255]), { pixelRatio: 2 });
    map.addImage('assay-low', square([185, 179, 165]), { pixelRatio: 2 });
    map.addImage('assay-high', square([208, 138, 30]), { pixelRatio: 2 });
    map.addImage('assay-top', square([140, 28, 19]), { pixelRatio: 2 });
    samples = createSamples(map);
    map.addImage('report', sheet(), { pixelRatio: 2 });
    addLabels();
    lands = createLands(map); // after the labels of the grid: the name of an area goes before that of a township
    rocks = createRocks(map, setup.rocks.units, 'township-labels');
    best = createBest({ map, ask, el, question: bestQuestion, most: () => mostKinds(commodity()),
      swatch: (rank, part) => { const x = el('span', { className: 'swatch' + (part === 'partly' ? ' partly' : '') }); x.style.background = onPaper(HUES[0][rank], part === 'partly' ? 0.45 : 0.8); return x; },
      weak: weakText, onOpen: (b) => { cameFrom = b.id; goTo(b.lon, b.lat).then(toReport); },
      onAll: () => { state.near = 0; remember(); applyScores(); if (lastPlace) drawReport(lastPlace); $('ranked-says').focus(); } });
    if (setup.staking.built) staking = createStaking({ map, ask: askForMap, asOf: setup.staking.asOf, onBusiest: drawBusiest, onParty: drawParty, onProblem: (message) => { $('busiest-note').textContent = message; } });
    falling = createFalling({ map, ask: askForMap, today: setup.falling.today, days: { recent: setup.falling.days, alt: setup.falling.altDays }, onCounts: drawFalling, onProblem: (message) => { $('falling-note').textContent = message; } });
    if (setup.past.built) past = createPast({ map, ask: askForMap, asOf: setup.past.asOf, years: setup.past.years, onLargest: drawLargest, onProblem: (message) => { $('largest-note').textContent = message; } });
    if (setup.waste.built) waste = createWaste({ map, ask: askForMap, onList: drawWaste, onProblem: (message) => { wasteFound = null; $('waste-count').textContent = message; } });
    for (const group of Object.keys(GROUPS)) applyVisibility(group);
    applyCommodity();
    applyClaimColour();
    applyOverlay();
    drawCandidates();
    startOutline();
    mapIsUp();
  });
  let wasFar = null;
  let wasWide = null;
  let wasUnstriped = null; // the note on the stripes says from which zoom they are drawn
  map.on('zoomend', () => {
    drawZoomNote();
    const isFar = map.getZoom() < 10; // also where the stripes of closed claims begin
    if (isFar !== wasFar && ranked && state.colour === 'ranked') drawRankedPanel();
    wasFar = isFar;
    const isWide = lands !== null && map.getZoom() < lands.nearFrom;
    if (isWide !== wasWide && (inLands() || inPast() || inFalling() || inRocks() || inStaking() || inWaste())) applyLands();
    if (inPast()) applyPast();
    if (inFalling()) applyFalling();
    if (samples && isOn('samples')) drawSamples();
    wasWide = isWide;
    if (isFar !== wasUnstriped && (inPast() || inFalling())) drawStripesKey();
    wasUnstriped = isFar;
  });
  map.on('click', (event) => {
    if (outlining()) { outline.click(event); return; }
    if (!falling) return; // the views are not up yet
    const { lng, lat } = event.lngLat;
    // Zoomed out, a click on a coloured township goes to its sections.
    if ((inRanked() && map.getZoom() < 10 && ranked.isAt(event.point)) || (inFalling() && falling.isAt(event.point))) {
      best?.release();
      map.easeTo({ center: [lng, lat], zoom: 11.5, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600 });
      return;
    }
    const staked = inStaking() ? staking.pick(event.point) : null;
    if (staked?.isFar) {
      map.easeTo({ center: [lng, lat], zoom: 10.5, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600 });
      return;
    }
    cameFrom = null;
    const pile = inWaste() && waste ? waste.pick(event.point) : null;
    const dot = staked?.any || !samples || !isOn('samples') ? null : samples.pick(event.point);
    if (staked?.any) showStaking(staked, lng, lat);
    else if (pile) showPlace(...pile);
    else if (dot) showPlace(...dot.at, dot.id);
    else showPlace(lng, lat);
  });
  map.on('moveend', (event) => { if (staking && inStaking()) staking.moved(); if (past && inPast()) past.moved(); if (waste && inWaste()) waste.moved(); best?.moved(Boolean(event.originalEvent)); });
  map.on('idle', () => { if (inRocks()) drawRockKey(); });

  $('samples-box').addEventListener('change', () => {
    state.media = [...document.querySelectorAll('#samples-box input:checked')].map((x) => x.dataset.medium);
    remember();
    drawSamples();
  });
  $('panel').addEventListener('change', (event) => {
    const group = event.target.dataset.group;
    if (!group) return;
    ticks(group)[group] = event.target.checked;
    remember();
    applyVisibility(group);
    applyLands();
    if (['township-figure', 'surface', 'estate', 'split'].includes(group)) applyScores();
    if (group === 'samples') drawSamples();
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
    if (lastPlace) drawReport(lastPlace);
  });
  $('overlay').addEventListener('change', (event) => { state.overlays[viewName()] = event.target.value; remember(); applyOverlay(); });
  $('overlay-strength').addEventListener('input', (event) => { state.strength = Number(event.target.value); remember(); applyOverlay(); });
  const rankedChange = (id, key, read) => $(id).addEventListener('change', (event) => {
    state[key] = read(event.target);
    remember();
    applyScores();
    if (lastPlace) drawReport(lastPlace);
  });
  rankedChange('rank', 'rank', (x) => x.value);
  rankedChange('near', 'near', (x) => Number(x.value));
  rankedChange('rank-days', 'days', (x) => Number(x.value));
  rankedChange('least', 'least', (x) => (x.value === '' ? null : Math.min(100000, Math.max(1, Math.round(Number(x.value)) || 1))));
  rankedChange('top', 'top', (x) => x.checked);
  rankedChange('carried', 'carried', (x) => x.checked);
  rankedChange('shut', 'shut', (x) => x.checked);
  rankedChange('also-list', 'also', (x) => [...state.also.filter((code) => code !== x.value), ...(x.checked ? [x.value] : [])]);
  $('staking-days').addEventListener('change', (event) => {
    state.step = Number(event.target.value);
    remember();
    applyScores();
    if (lastPlace) drawReport(lastPlace);
  });
  $('staking-by').addEventListener('change', (event) => { state.year = event.target.value === 'located' ? usualYear() : null; applyScores(); drawZoomNote(); });
  $('staking-span').addEventListener('change', (event) => { state.span = Number(event.target.value); state.year = endYear(state.year); remember(); applyScores(); });
  // The slider shows its years while it moves, and asks once it is let go.
  $('staking-year').addEventListener('input', (event) => showYears(endYear(Number(event.target.value))));
  $('staking-year').addEventListener('change', (event) => { state.year = endYear(Number(event.target.value)); applyScores(); });
  $('some-who').addEventListener('focus', () => { readStakers().catch((err) => { $('some-note').textContent = err.message; }); });
  $('some-who').addEventListener('change', pickWho);
  $('some-who').addEventListener('search', () => { if ($('some-who').value === '' && state.who) pickWho(); });
  for (const key of ['type', 'tier']) $('some-' + key).addEventListener('change', (event) => { state[key] = event.target.value; applyScores(); });
  $('some-clear').addEventListener('click', () => { Object.assign(state, { who: null, type: '', tier: '' }); $('some-note').textContent = ''; applyScores(); $('some').closest('details').querySelector('summary').focus(); });
  for (const [id, key, read] of [['falling-list', 'fallingList', (x) => x.value], ['falling-when', 'fallingWhen', (x) => x.value], ['falling-free', 'fallingFree', (x) => x.checked]]) {
    $(id).addEventListener('change', (event) => { state[key] = read(event.target); remember(); applyScores(); drawZoomNote(); });
  }
  $('past-years').addEventListener('input', (event) => { state.years = setup.past.years[Number(event.target.value)]; remember(); applyPast(); });
  $('past-hidden').addEventListener('change', (event) => { state.pastHidden = event.target.checked; remember(); applyScores(); });
  for (const [id, key, read] of [['waste-kind', 'wasteKind', (x) => x.value], ['waste-least', 'wasteLeast', (x) => Number(x.value)], ['waste-near', 'wasteNear', (x) => x.checked], ['waste-all', 'wasteAll', (x) => x.checked]]) {
    $(id).addEventListener('change', (event) => { state[key] = read(event.target); remember(); applyScores(); drawZoomNote(); });
  }
  for (const id of ['operations', 'earlier', 'older']) $(id).addEventListener('change', (event) => { state[id] = event.target.checked; remember(); applyScores(); });
  $('only-open').addEventListener('change', (event) => { state.onlyOpen = event.target.checked; remember(); applyScores(); drawZoomNote(); });
  $('open-stripes').addEventListener('change', (event) => { ticks('stripes').stripes = event.target.checked; remember(); applyFalling(); applyPast(); applyWaste(); applyLands(); });
  $('usual').addEventListener('click', goBackToUsual);
  $('report-outline').addEventListener('click', () => { const shown = lastPlace?.section ? sectionOf(lastPlace) : null; if (shown) outline.startOnSection(shown); });
  $('report-block').addEventListener('click', () => { if (lastPlace?.section) outline.startOnSection({ ...sectionOf(lastPlace), block: $('report-block').dataset.part }); });
  $('report-part').addEventListener('click', () => {
    if (!lastPlace?.section) return; // still being read
    const { point: { lon, lat }, dot, cards, quarter } = lastPlace;
    showPlace(lon, lat, dot, cards, quarter ? 'section' : 'quarter');
  });
  $('report-close').addEventListener('click', closeReport);
  $('find').addEventListener('submit', submitFind);
  $('find-text').addEventListener('input', () => {
    clearTimeout(findTimer);
    findTimer = setTimeout(find, 250);
  });
  $('find-results').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button) openFound(answered.items[Number(button.dataset.nr)]);
  });
  $('find-note').addEventListener('click', (event) => {
    if (event.target.id !== 'find-more') return;
    sayFound();
    $('find-results').hidden = false;
    $('find-results').querySelector('button').focus();
  });
}

// An app still running from before an update hands out the new pages but answers in the old way: say so, not a white map.
start().catch((err) => {
  console.error(err);
  problem('The map could not start. If the app was updated, stop it, run npm start again and reload this page.');
});
