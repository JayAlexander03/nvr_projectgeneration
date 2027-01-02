// Mine waste on the Explorer map: tailings, dumps, leach piles and slag as dots, closer in with their outlines, and a list of the
// largest in view. Full: on ground likely open; a ring: partly claimed; pale: on other ground. From src/waste.js and src/tiles.js.

import { COLOR } from '/colours.js';
import { platDoubt } from '/plat.js';

export const KINDS = [['tailings', 'Tailings', COLOR.tailings], ['dump', 'Mine dumps', COLOR.dump], ['leach', 'Leach piles and ponds', COLOR.leach], ['slag', 'Slag', COLOR.slag], ['other', 'Ponds, stockpiles and other', COLOR['other-waste']]];
export const SIZES = [0, 1, 5, 20]; // acres
const off = { visibility: 'none' };
const COLOUR = ['match', ['get', 'kind'], ...KINDS.slice(0, -1).flatMap(([kind, , colour]) => [kind, colour]), COLOR['other-waste']];
const OUTLINES = { source: 'waste-shapes', 'source-layer': 'waste-shapes', minzoom: 11, layout: off };
export const wasteLayers = [
  { id: 'waste-fill', type: 'fill', ...OUTLINES, paint: { 'fill-color': COLOUR } },
  { id: 'waste-line', type: 'line', ...OUTLINES, paint: { 'line-color': COLOUR, 'line-width': 1.6 } },
  { id: 'waste-dots', type: 'circle', source: 'waste', 'source-layer': 'waste', layout: off },
];
const LAYERS = wasteLayers.map((l) => l.id);

export const acresText = (acres) => (acres === null ? 'size not known' : acres < 0.1 ? 'under 0.1 acre' : acres < 10 ? acres.toFixed(1) + ' acres' : Math.round(acres).toLocaleString('en-US') + ' acres');
// The sources write "Tailings - Undifferentiated" and "Tailings - Pond".
export const typeOf = (w) => w.type.replace(/ - undifferentiated$/i, '').replace(/ - (.)/, (x, letter) => ', ' + letter.toLowerCase());
// What a line of the list calls a pile.
export const nameOf = (w) => w.name ?? typeOf(w) + (w.county ? ', ' + w.county + ' County' : '') + ', ' + w.state;

// `onList(found)`: what is in view, null while it is asked for.
export function createWaste({ map, ask, onList, onProblem }) {
  let wanted = null; // what to ask for, or null while another view is on
  let question = null;
  let latest = 0;

  async function readList() {
    if (wanted === null || question === null) return;
    wanted = question;
    latest += 1;
    const mine = latest;
    const b = map.getBounds();
    try {
      const found = await ask('/api/explorer/waste?' + wanted + '&box=' + [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(4)).join(','));
      if (mine === latest && wanted !== null) onList(found);
    } catch (err) {
      if (mine !== latest || wanted === null) return;
      wanted = ''; // asked again at the next change or move
      onProblem(err.message);
    }
  }

  // `near`: the code of a commodity, or null for any; `metal`: whether open ground is meant to metals.
  function apply({ on, kind, least, near, all, metal }) {
    for (const id of LAYERS) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    const before = wanted;
    question = on ? new URLSearchParams({ metal: metal ? '1' : '0', ...(kind ? { kind } : {}), ...(least ? { least } : {}), ...(near ? { near } : {}), ...(all ? { all: '1' } : {}) }).toString() : null;
    wanted = question;
    if (!on) return;
    const ground = ['get', metal ? 'ground' : 'ground_nm'];
    const filter = ['all', ...(all ? [] : [['!=', ground, 'none']]), ...(kind ? [['==', ['get', 'kind'], kind]] : []), ...(least ? [['>=', ['coalesce', ['get', 'acres'], -1], least]] : []), ...(near ? [['has', 'c_' + near]] : [])];
    for (const id of LAYERS) map.setFilter(id, filter);
    const by = (free, partly, none) => ['match', ground, 'free', free, 'partly', partly, none];
    map.setPaintProperty('waste-fill', 'fill-opacity', by(0.55, 0.15, 0.1));
    map.setPaintProperty('waste-line', 'line-opacity', by(1, 1, 0.5));
    const paint = {
      'circle-color': by(COLOUR, '#ffffff', COLOUR), 'circle-opacity': by(1, 1, 0.35),
      'circle-stroke-color': by('#ffffff', COLOUR, COLOUR), 'circle-stroke-opacity': by(1, 1, 0), 'circle-stroke-width': by(1, 2, 0),
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, by(3, 2, 1.5), 9, by(5, 4, 3), 13, by(7, 6, 5)],
    };
    for (const [name, value] of Object.entries(paint)) map.setPaintProperty('waste-dots', name, value);
    // What stands on open ground is drawn over the rest.
    map.setLayoutProperty('waste-dots', 'circle-sort-key', by(2, 1, 0));
    if (wanted !== before) { onList(null); readList(); }
  }

  // The dot under the pointer, by its own place: a click beside it still opens the ground it stands on.
  function pick(point) {
    const dot = map.queryRenderedFeatures([[point.x - 4, point.y - 4], [point.x + 4, point.y + 4]], { layers: ['waste-dots'] })[0];
    return dot ? [dot.properties.lon, dot.properties.lat] : null;
  }
  return { apply, pick, moved: readList, refresh: () => { wanted = null; } };
}

// What is known of the waste on a section, in a report.
export function wasteBlock({ el, tag, block, part, plural, count }, waste, { built, metal, isStaked, commodity, ground: groundName }) {
  if (!built) return block('Mine waste', el('p', { className: 'note' }, 'Not copied yet: run a sync from Data health.'));
  if (waste.length === 0) return block('Mine waste', el('p', { className: 'note' }, 'None is mapped here.'));
  const link = (url, text) => (url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : text);
  const yes = (value) => /^yes/i.test(value ?? '');
  const line = (label, ...rest) => el('li', {}, label + ': ', ...rest);
  const one = (w) => {
    const ground = metal ? w.ground : w.groundNm;
    const of = (x) => {
      const [free, partly] = metal ? [x.free, x.partly] : [x.freeNm, x.partlyNm];
      return free + partly < 0.05 ? 'none of it on ground likely open' : [free >= 0.05 ? acresText(free) + ' on ground likely open' : null, partly >= 0.05 ? acresText(partly) + ' on ground partly claimed' : null].filter(Boolean).join(', ');
    };
    // First what lies on the ground of the report: the rest of the pile can be open where this is not.
    const isPart = w.here && w.here.acres < w.acres - 0.05;
    const open = w.acres === null ? (isStaked ? { free: 'Stands on ground likely open.', partly: 'Stands on ground partly claimed.', none: 'Not on ground likely open.' }[ground] : null)
      : isPart ? 'On this ' + groundName + ' ' + acresText(w.here.acres) + (isStaked ? ', ' + of(w.here) + (/^none/.test(of(w)) ? '' : '. Of the whole pile ' + of(w)) : '') + '.'
        : isStaked ? of(w.here ?? w).replace(/^n/, 'N') + '.' : null;
    const several = w.inventory.length > 1;
    const facts = (i) => [
      i.reclaimed ? line('Reclaimed', i.reclaimed) : null,
      i.commodity ? line('Mined there', i.commodity) : null,
      i.mine ? line('Mine', i.mine, i.district ? ' (' + i.district + ' district)' : '') : null,
      i.manager ? line('Land, by the inventory', i.manager) : null,
      i.remarks ? line('Remarks', i.remarks) : null,
      i.sources ? el('li', { className: 'note' }, 'USGS National Mine Waste Inventory. ' + i.sources) : null];
    const mine = (label, m) => line(label, link(m.url, m.name), ', ' + (m.km < 0.05 ? 'here' : m.km.toFixed(1) + ' km') + (m.commodities ? '. It names ' + m.commodities : '') + '.');
    const naming = w.naming?.[commodity.code];
    return part(w.name ?? typeOf(w),
      el('ul', { className: 'plain-list' },
        el('li', {}, [w.name ? typeOf(w) : null, acresText(w.acres)].filter(Boolean).join(', ').replace(/^s/, 'S') + '. ', open, w.atPoint ? tag('here', 'At the point you clicked') : null),
        isStaked && platDoubt(w.doubt, { isMetal: metal, metalsDoubt: commodity.metals_doubt }) ? el('li', { className: 'bad' }, 'What is open of it may not be: check the Master Title Plat.') : null,
        w.mapName ? el('li', {}, 'Drawn on the map ' + w.mapName + (w.mapYear ? ' of ' + w.mapYear : '') + '.') : null,
        w.inventory.some((i) => yes(i.superfund)) ? el('li', { className: 'bad' }, 'A Superfund site, by the inventory of the USGS: whoever takes it on may have to pay for the clean-up.') : null,
        w.remarks ? line('Remarks of the map', w.remarks) : null,
        w.near ? mine('Nearest mine on record', w.near) : el('li', {}, 'No mine on record within 1 km.'),
        naming && (naming.name !== w.near.name || naming.km !== w.near.km) ? mine('Nearest that names ' + commodity.name.toLowerCase(), naming) : null,
        ...(several ? [el('li', {}, 'The inventory names ' + count(w.inventory.length) + ' places in it:', ...w.inventory.map((i) => el('div', {}, el('strong', {}, i.name ?? i.type), el('ul', { className: 'plain-list' }, ...facts(i)))))] : w.inventory.flatMap(facts)),
        el('li', { className: 'note' }, w.source)));
  };
  return block('Mine waste' + (waste.length > 1 ? ' (' + count(waste.length) + ')' : ''),
    el('p', { className: 'note' }, 'From old maps: a pile may be gone, reclaimed or worked again. The nearest mine only hints at what it holds. ' + CAUTION),
    ...waste.slice(0, 8).map(one),
    waste.length > 8 ? el('details', { className: 'group' }, el('summary', {}, 'Show ' + plural(waste.length - 8, 'more place')), ...waste.slice(8).map(one)) : null);
}
export const CAUTION = 'Open ground does not make the pile free to take: it can belong to an earlier owner, and can bring the duty to clean it up.';
