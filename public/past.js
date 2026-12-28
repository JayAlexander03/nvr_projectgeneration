// Closed claims by company on the Explorer map: ground whose claims have closed, coloured by when the last one did,
// with the largest holders in view outlined and named. The ground comes from src/sync/past-claims.js.

import { COLOR } from '/colours.js';
import { OPEN_STRIPES, holdsFor, partlyPaint } from '/lands.js';

// From orange, closed lately, to purple, as new claims go from orange to blue. A colour means the same age whatever period is picked.
const AGES = [[5, '#e65100', 'Up to 5 years ago'], [10, '#fdb863', '5 to 10 years ago'], [20, '#b2abd2', '10 to 20 years ago'], [0, '#5e3c99', 'More than 20 years ago']];
const INK = COLOR.ink;
const OPACITY = 0.7;
const FAR_STEPS = [0.55, 10, 0.7, 50, 0.85]; // zoomed out: fewer than 10 claims in the township, fewer than 50, and more
export const NEAR = 9; // from here the quarter sections themselves
export const PAST_STRIPES_FROM = 10;
const OPEN = { source: 'past-open', 'source-layer': 'past-open', minzoom: PAST_STRIPES_FROM };
const off = { visibility: 'none' };
export const yearsText = (years) => (years === 0 ? 'since 1976' : 'in the last ' + years + ' years');
const dayOf = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / 86400000);

export const pastSources = { 'past-outlines': { type: 'geojson', data: { type: 'FeatureCollection', features: [] } }, 'past-names': { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } };
export const pastFills = [
  { id: 'past-far', type: 'fill', source: 'past-townships', 'source-layer': 'past-townships', maxzoom: NEAR, layout: off, paint: { 'fill-antialias': false } },
  { id: 'past-near', type: 'fill', source: 'past-ground', 'source-layer': 'past-ground', minzoom: NEAR, layout: off, paint: { 'fill-antialias': false, 'fill-opacity': OPACITY } },
  // What of this ground is likely open.
  { id: 'past-open', type: 'fill', ...OPEN, layout: off, paint: { 'fill-antialias': false, 'fill-pattern': OPEN_STRIPES } },
  { id: 'past-open-partly', type: 'line', ...OPEN, layout: off, paint: partlyPaint },
];
export const pastMarks = [
  { id: 'past-busy', type: 'line', source: 'past-outlines', layout: { ...off, 'line-join': 'round' }, paint: { 'line-color': INK, 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.5, 12, 6] } },
];

export function createPast({ map, ask, asOf, years, onLargest, onProblem }) {
  const STRIPES = ['past-open', 'past-open-partly'];
  const ids = [...pastFills, ...pastMarks].map((l) => l.id).filter((id) => !STRIPES.includes(id));
  let wanted = null; // the period on the map, or null
  let latest = 0;
  try {
    map.addLayer({
      id: 'past-labels', type: 'symbol', source: 'past-names', minzoom: 4,
      layout: { ...off, 'text-field': ['get', 'label'], 'text-size': 13, 'text-font': ['sans-serif'], 'text-max-width': 11, 'text-variable-anchor': ['center', 'top', 'bottom', 'left', 'right'], 'text-radial-offset': 0.8, 'symbol-sort-key': ['-', 0, ['get', 'claims']] },
      paint: { 'text-color': INK, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 2 },
    }, 'selected-casing');
    ids.push('past-labels');
  } catch { /* the list in the panel names them */ }

  const before = (count) => { const d = new Date(asOf + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() - count); return Math.round(d.getTime() / 86400000); };
  const colourOf = (closed) => ['case', ...AGES.slice(0, -1).flatMap(([most, colour]) => [['>', closed, before(most)], colour]), AGES.at(-1)[1]];
  // The later of two closings, where the names BLM hides are drawn too.
  const lastOf = (hidden) => (hidden ? ['max', ['coalesce', ['get', 'named'], -99999], ['coalesce', ['get', 'hidden'], -99999]] : ['coalesce', ['get', 'named'], -99999]);

  // The largest holders in view: they get the outline and the name.
  async function drawLargest() {
    if (wanted === null) return;
    latest += 1;
    const mine = latest;
    const b = map.getBounds();
    const shown = wanted;
    try {
      const found = await ask('/api/explorer/past?years=' + shown + '&box=' + [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(4)).join(','));
      if (mine !== latest || wanted !== shown) return;
      map.getSource('past-outlines').setData({ type: 'FeatureCollection', features: found.parties.flatMap((p) => p.groups.map((g) => ({ type: 'Feature', geometry: g.geometry, properties: {} }))) });
      map.getSource('past-names').setData({ type: 'FeatureCollection', features: found.parties.flatMap((p) => p.groups.filter((g) => g.label).map((g) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: g.label }, properties: { label: p.name, claims: g.claims } }))) });
      onLargest(found);
    } catch (err) {
      if (mine === latest && wanted === shown) onProblem(err.message);
    }
  }

  // `stripes`: also show what of it is likely open, to a metal or not.
  function apply({ on, period, hidden, stripes, metal }) {
    for (const id of STRIPES) map.setLayoutProperty(id, 'visibility', on && stripes ? 'visible' : 'none');
    for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    const was = wanted;
    wanted = on ? period : null;
    if (!on) return;
    const at = years.indexOf(period);
    const last = lastOf(hidden);
    const isIn = period === 0 ? ['>', last, -99999] : ['>', last, before(period)];
    const claims = ['+', ['get', 'n' + at], hidden ? ['get', 'h' + at] : 0];
    map.setFilter('past-near', isIn);
    map.setFilter('past-open', ['all', isIn, holdsFor(metal)]);
    map.setFilter('past-open-partly', ['all', isIn, holdsFor(metal), ['==', ['get', 'part'], 'partly']]);
    map.setFilter('past-far', ['all', isIn, ['>', claims, 0]]);
    for (const id of ['past-near', 'past-far']) map.setPaintProperty(id, 'fill-color', colourOf(last));
    map.setPaintProperty('past-far', 'fill-opacity', ['step', claims, ...FAR_STEPS]);
    if (was !== period) { onLargest(null); drawLargest(); }
  }

  return { opacity: OPACITY, apply, moved: drawLargest, refresh: (day) => { asOf = day; wanted = null; }, ages: (period) => (period === 0 ? AGES : AGES.filter(([most]) => most !== 0 && most <= period)) };
}

// Who held the section, in a report.
export function pastBlock({ el, table, row, plural, count, date, block }, past, { built, gap }, inQuarter = false) {
  if (!built) return block('Who held it before', el('p', { className: 'note' }, 'Not copied yet. Run: npm run sync -- past-claims past-ground'));
  if (past.holders.length === 0) return block('Who held it before', el('p', { className: 'note' }, 'No closed claim since 1976 names this section.'));
  const rows = past.holders.map((h) => {
    const page = h.companyId ? '/companies.html?company=' + h.companyId : h.known ? '/companies.html?name=' + encodeURIComponent(h.norm) : null;
    const name = h.name ?? past.masked + ', or no name given';
    return row(
      el('td', {}, page ? el('a', { href: page }, name) : name,
        h.website ? el('span', {}, ' ', el('a', { href: h.website, target: '_blank', rel: 'noopener noreferrer' }, new URL(h.website).hostname.replace(/^www\./, ''))) : null,
        el('br'), el('span', { className: 'note' }, [h.spelled?.length > 0 ? 'as ' + h.spelled.join(', ') : null, h.stems?.length > 0 ? 'claims ' + h.stems.slice(0, 3).join(', ') : null].filter(Boolean).join('; '))),
      count(h.claims), !h.closed ? 'Day not known' : h.isLoose && gap ? gap : date(h.closed));
  });
  return block('Who held it before', table(['Holder', 'Claims', 'Last one closed'], rows),
    past.total > past.holders.length ? el('p', { className: 'note' }, 'The ' + past.holders.length + ' latest of ' + plural(past.total, 'holder') + '.') : null,
    el('p', { className: 'note' }, 'BLM’s records since 1976, with the holder as of March 2025, or of a later listing. Closed does not mean open: the rest of this report says what is likely open. ' + (inQuarter ? 'For the whole section, not only the quarter picked.' : 'Placed by quarter section.')));
}
