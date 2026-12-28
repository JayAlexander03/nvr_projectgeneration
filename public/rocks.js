// The Geology view of the Explorer: rock units in the colours of the USGS, with their contacts and symbols, and the faults,
// which can be drawn over any view. The tiles come from src/sync/rocks.js.

import { COLOR } from '/colours.js';

const OPACITY = 0.7;
const INK = COLOR.ink;
const YOUNG = COLOR['young-fault'];
const LINES_FROM = 7;
const LABELS_FROM = 10;
const off = { visibility: 'none' };
const from = (name) => ({ source: name, 'source-layer': name });

export const rockFills = [
  { id: 'rocks-fill', type: 'fill', ...from('rocks'), layout: off, paint: { 'fill-opacity': OPACITY } },
  { id: 'rocks-line', type: 'line', ...from('rocks'), minzoom: LINES_FROM, layout: off, paint: { 'line-color': '#5b5347', 'line-opacity': 0.6, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.2, 10, 0.5, 14, 1] } },
];
// Solid, dashed and dotted, as on a printed map: where a fault is seen, where it is less sure, and where younger ground covers it.
const TRACES = [['seen', null], ['approximate', [4, 2]], ['concealed', [0.8, 2]]];
const traced = (name, paint, more = {}) => TRACES.map(([trace, dashes]) => ({
  id: name + '-' + trace, type: 'line', ...from(name), ...more, filter: ['==', ['get', 'trace'], trace], layout: { ...off, 'line-join': 'round' }, paint: { ...paint, ...(dashes ? { 'line-dasharray': dashes } : {}) },
}));
const heavier = (light, heavy) => ['case', ['get', 'thrust'], heavy, light];
export const faultLines = [
  ...traced('faults', { 'line-color': INK, 'line-width': ['interpolate', ['linear'], ['zoom'], 4, heavier(0.4, 1), 8, heavier(0.6, 1.6), 12, heavier(1.4, 3), 15, heavier(2, 4)] }),
  ...traced('young-faults', { 'line-color': YOUNG, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.5, 9, 1.2, 14, 2.6] }),
];
export const FAULT_GROUPS = { faults: TRACES.map(([t]) => 'faults-' + t), 'young-faults': [...TRACES.map(([t]) => 'young-faults-' + t), 'young-faults-names'] };

export function createRocks(map, units, before) {
  map.setPaintProperty('rocks-fill', 'fill-color', units.length > 0 ? ['match', ['get', 'u'], ...units.flatMap((u) => [u.code, u.colour]), '#cccccc'] : '#cccccc');
  try {
    const label = (id, source, minzoom, text, color, more) => map.addLayer({ id, type: 'symbol', ...from(source), minzoom,
      layout: { ...off, 'text-field': ['get', text], 'text-size': 11.5, 'text-font': ['sans-serif'], ...more }, paint: { 'text-color': color, 'text-halo-color': 'rgba(255,255,255,0.85)', 'text-halo-width': 1.3 } }, before);
    label('rocks-symbols', 'rocks', LABELS_FROM, 'u', INK, {});
    label('young-faults-names', 'young-faults', 9, 'name', '#a32a08', { 'symbol-placement': 'line', 'symbol-spacing': 400 });
  } catch { /* a click still names the rock */ }

  // Over a geophysics picture the units keep their contacts and symbols and lose their colour, so that both can be read.
  function apply({ on, overPicture }) {
    const show = (id, yes) => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none'); };
    // Drawn as nothing rather than hidden: the key asks this layer for the units in view.
    show('rocks-fill', on);
    map.setPaintProperty('rocks-fill', 'fill-opacity', overPicture ? 0 : OPACITY);
    show('rocks-line', on);
    show('rocks-symbols', on);
  }
  // The units in view, the youngest first.
  function inView() {
    const codes = new Set(map.queryRenderedFeatures({ layers: ['rocks-fill'] }).map((f) => f.properties.u));
    return units.filter((u) => codes.has(u.code));
  }
  return { apply, inView, opacity: OPACITY, linesFrom: LINES_FROM, labelsFrom: LABELS_FROM };
}

const TRACE_WORDS = { seen: '', approximate: 'place less sure', concealed: 'covered by younger ground' };
const away = (km) => (km < 0.05 ? 'here' : km < 1 ? Math.round(km * 100) * 10 + ' m' : km.toFixed(1) + ' km');

// The rock and faults of a report. `tools` are the makers of explorer.js.
export function rockBlock({ el, tag, table, row, num, share, part, block }, { rocks, faults, youngFaults, maps, km }, inSection, isLoaded) {
  if (!isLoaded.rocks && !isLoaded.young) return block('Rock and faults', el('p', { className: 'note' }, 'Not copied yet: run a sync from Data health.'));
  if (isLoaded.rocks && isLoaded.young && rocks.length === 0 && faults.length === 0 && youngFaults.length === 0) return block('Rock and faults', el('p', { className: 'note' }, 'Not mapped here.'));
  const note = (text) => (text ? el('span', { className: 'note' }, ' ' + text) : null);
  const doubt = (text) => tag('unsure', text);
  return block('Rock and faults',
    rocks.length === 0 ? el('p', { className: 'note' }, isLoaded.rocks ? 'No rock is mapped here.' : 'The rock units are not copied yet: run a sync from Data health.') : table(['Rock', 'Age', ...(inSection ? [{ text: 'Share', n: true }] : [])], rocks.map((r) => row(
      el('td', {}, el('span', { className: 'swatch', style: 'background:' + r.colour }), ' ', el('strong', {}, r.name), r.label ? ' (' + r.label + ')' : '', r.atPoint && inSection ? tag('here', 'At the point you clicked') : null,
        r.isDoubtful ? doubt('The map itself doubts which unit this is.') : null, note(r.about),
        el('span', { className: 'note on-map' }, 'On the map: ' + r.unit + (r.unitName === r.name ? '' : ', ' + r.unitName))),
      r.age || '', ...(inSection ? [num(share(r.share))] : [])))),
    !isLoaded.rocks ? null : part('Faults within ' + km + ' km', faults.length === 0 ? el('p', { className: 'note' }, 'None on the map.')
      : table(['Kind', { text: 'Nearest', n: true }], faults.map((f) => row(el('td', {}, f.kind[0].toUpperCase() + f.kind.slice(1), f.isDoubtful ? doubt('The map itself doubts this fault.') : null, note(TRACE_WORDS[f.trace])), num(away(f.km)))))),
    !isLoaded.young ? el('p', { className: 'note' }, 'The young faults are not copied yet: run a sync from Data health.') : youngFaults.length === 0 ? null : part('Young faults within ' + km + ' km', table(['Fault', 'Last moved', { text: 'Nearest', n: true }], youngFaults.map((f) => row(
      el('td', {}, f.url ? el('a', { href: f.url, target: '_blank', rel: 'noopener noreferrer' }, f.name || 'Unnamed') : f.name || 'Unnamed', f.isDoubtful ? doubt('The USGS is not certain that it is a young fault, or that it reaches deep.') : null, note([f.slip, f.dip ? 'dips ' + f.dip : null, TRACE_WORDS[f.trace]].filter(Boolean).join(', '))),
      f.age || 'Not known', num(away(f.km)))))),
    youngFaults.length === 0 ? null : el('p', { className: 'note' }, 'Young faults: USGS Quaternary Fault and Fold Database.'),
    maps.length === 0 ? null : el('p', { className: 'note' }, 'Rock and faults: from the map of the whole state, so a line can be off by 500 m and more, and small bodies are left out. Never used for ranking. ', ...maps.flatMap((m) => [m.url ? el('a', { href: m.url, target: '_blank', rel: 'noopener noreferrer' }, m.citation) : m.citation, ' '])));
}
