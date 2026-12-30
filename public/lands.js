// Open ground and lands on the Explorer map: likely open ground in the solid colour of its manager, all other land
// pale, and the areas set apart by name. The tiles come from src/sync/lands.js.

import { COLOR, rgbOf } from '/colours.js';

// Close to the colours of BLM's own land maps. Several codes can be one row of the key.
export const MANAGERS = [
  ['BLM', '#dba800', ['BLM']], ['Forest Service', '#2f8a3c', ['USFS']], ['State', '#5b9bd5', ['ST']], ['Tribal', '#e08a5a', ['BIA']],
  ['National Park Service', '#9a7fc4', ['NPS']], ['Fish and Wildlife Service', '#2fa5a0', ['FWS']], ['Armed forces', '#b5647f', ['DOD', 'ARMY', 'USAF', 'USMC', 'NAVY']],
  ['Private', '#c4c4c4', ['PVT']], ['Undetermined', '#6a6a6a', ['UND']], ['Other government', '#8a6d4f', null],
];
const RED = COLOR.closed;
const STUDY = '#a85000';
const CHECK = COLOR['check-stripe']; // the same sign as the gold stripes
const OPENED = COLOR.opened;
export const EDGES = { closed: RED, study: STUDY, check: CHECK, open: OPENED };
const colour = ['match', ['get', 'agency_code'], ...MANAGERS.filter(([, , codes]) => codes).flatMap(([, hex, codes]) => [codes, hex]), MANAGERS.at(-1)[1]];
const edge = ['match', ['get', 'status'], 'closed', RED, 'study', STUDY, 'check', CHECK, OPENED];
// Pale: who manages the land. The same wherever managers are drawn.
export const paleOf = (codes) => (['BLM', 'USFS'].includes(codes?.[0]) ? 0.22 : ['PVT', 'UND'].includes(codes?.[0]) ? 0.35 : 0.45);
export const managerPaint = { 'fill-antialias': false, 'fill-color': colour,
  'fill-opacity': ['match', ['get', 'agency_code'], ...MANAGERS.filter(([, , codes]) => codes).flatMap(([, , codes]) => [codes, paleOf(codes)]), paleOf(null)] };
// The ground open to a commodity, by what a tile says it holds.
export const holdsFor = (metal) => ['in', ['get', 'holds'], ['literal', ['both', metal ? 'metal' : 'other']]];
// Dark stripes: likely open, in every view. Broken, and with a dotted edge, where partly claimed. Opaque, so that shapes lying on
// each other look like one.
export const OPEN_STRIPES = ['match', ['get', 'part'], 'partly', 'open-stripes-partly', 'open-stripes'];
export const partlyPaint = { 'line-color': COLOR.ink, 'line-width': 1.4, 'line-dasharray': [1, 2] };
const NEAR_FROM = 8; // from here the ground itself, before that a figure per township

const off = { visibility: 'none' };
const from = (name) => ({ source: name, 'source-layer': name });
// The ground lies under the lines of withdrawals and districts, the areas set apart over them; a geophysics picture between the managers and the open ground.
export const landManagers = [
  { id: 'lands-managers', type: 'fill', ...from('surface'), minzoom: NEAR_FROM, layout: off, paint: managerPaint },
];
export const landGround = [
  { id: 'lands-townships', type: 'fill', ...from('township-open'), maxzoom: NEAR_FROM, layout: off, paint: { 'fill-antialias': false, 'fill-color': colour } },
  { id: 'lands-open', type: 'fill', ...from('open-ground'), minzoom: NEAR_FROM, layout: off, paint: { 'fill-antialias': false, 'fill-color': colour, 'fill-opacity': ['match', ['get', 'part'], 'partly', 0.5, 0.85] } },
  // Over mineral ownership the open ground is striped, so that both can be read.
  { id: 'lands-open-stripes', type: 'fill', ...from('open-ground'), minzoom: NEAR_FROM, layout: off, paint: { 'fill-antialias': false, 'fill-pattern': OPEN_STRIPES } },
  { id: 'lands-partly', type: 'line', ...from('open-ground'), minzoom: 10, layout: off, paint: partlyPaint },
];
export const landAreas = [
  { id: 'lands-closed', type: 'fill', ...from('named-areas'), filter: ['==', ['get', 'status'], 'closed'], layout: off, paint: { 'fill-antialias': false, 'fill-pattern': 'lands-closed' } },
  { id: 'lands-edges', type: 'line', ...from('named-areas'), layout: off, paint: { 'line-color': edge, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.3, 5, 0.6, 9, 1.4, 13, 2.4] } },
  // Dashed, as the edge of the gold stripes: the same sign.
  { id: 'lands-check', type: 'line', ...from('named-areas'), filter: ['==', ['get', 'status'], 'check'], layout: off, paint: { 'line-color': COLOR.check, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.6, 9, 1.8, 13, 2.6], 'line-dasharray': [4, 2] } },
];
const NAMES = 'lands-names';

function hatch(isStripe, rgba) {
  const size = 24;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (isStripe(x, y)) data.set(rgba, (y * size + x) * 4);
  return { width: size, height: size, data };
}

export function createLands(map) {
  map.addImage('lands-closed', hatch((x, y) => (x + y) % 12 < 3, [...rgbOf(RED), 190]), { pixelRatio: 2 });
  const isStripe = (x, y) => (x - y + 24) % 12 < 2;
  map.addImage('open-stripes', hatch(isStripe, [...rgbOf(COLOR.ink), 255]), { pixelRatio: 2 });
  map.addImage('open-stripes-partly', hatch((x, y) => isStripe(x, y) && (x + y) % 24 < 15, [...rgbOf(COLOR.ink), 255]), { pixelRatio: 2 });
  try {
    map.addLayer({
      id: NAMES, type: 'symbol', ...from('area-names'),
      layout: { ...off, 'text-field': ['get', 'label'], 'text-size': ['interpolate', ['linear'], ['zoom'], 5, 10.5, 10, 12.5, 14, 14], 'text-font': ['sans-serif'], 'text-max-width': 9, 'symbol-sort-key': ['-', 0, ['get', 'acres']] },
      paint: { 'text-color': edge, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.8 },
    }, 'selected-casing');
  } catch { /* a click still names the area */ }

  // `only`: nothing but the ground likely open. `managers` and `areas`: the ticks of Surface manager and Designations.
  // `shares`: another figure per township has the ground zoomed out.
  // `striped`: something else lies under the open ground. `stripesAlone`: the Geology view, which wants only these stripes
  // and the dotted edge of what is partly claimed. `edges`: of the other views, those with only the edge and name of areas closed or under study.
  function apply({ on, metal, only, managers, areas, striped, shares, stripesAlone, edges }) {
    const show = (id, yes) => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on && yes ? 'visible' : 'none'); };
    const holds = holdsFor(metal);
    if (on || stripesAlone) {
      for (const id of ['lands-open', 'lands-open-stripes']) map.setFilter(id, holds);
      map.setFilter('lands-partly', ['all', ['==', ['get', 'part'], 'partly'], holds]);
    }
    if (on) {
      const share = ['get', metal ? 'open' : 'open_nm'];
      map.setFilter('lands-townships', ['>=', share, 1]);
      map.setPaintProperty('lands-townships', 'fill-opacity', ['step', share, 0.15, 25, 0.35, 50, 0.6, 75, 0.85]);
    }
    show('lands-townships', !shares);
    map.setLayoutProperty('lands-partly', 'visibility', on || stripesAlone ? 'visible' : 'none');
    show('lands-open', !striped);
    map.setLayoutProperty('lands-open-stripes', 'visibility', stripesAlone || (on && striped) ? 'visible' : 'none');
    show('lands-managers', !only && managers);
    for (const id of ['lands-closed', 'lands-check']) show(id, !only && areas);
    for (const id of ['lands-edges', NAMES]) {
      if (!map.getLayer(id)) continue;
      map.setFilter(id, on ? (id === NAMES ? null : ['!=', ['get', 'status'], 'check']) : ['in', ['get', 'status'], ['literal', ['closed', 'study']]]);
      map.setLayoutProperty(id, 'visibility', (on && !only && areas) || edges ? 'visible' : 'none');
    }
  }
  return { apply, nearFrom: NEAR_FROM };
}
