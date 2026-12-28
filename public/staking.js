// Recent staking on the Explorer map: the claims BLM entered lately, coloured by age, with who staked them.
// Groups come from src/sync/staking-groups.js: claims of one holder that touch, worked out for each period.

import { COLOR } from '/colours.js';

export const PERIODS = [30, 90, 180, 365];
// From orange, the newest, to blue: red is kept for closed ground. A colour means the same age whatever period is picked.
const AGES = [[30, '#e65100', 'Up to 30 days'], [90, '#fdb863', '31 to 90 days'], [180, '#7fb4dc', '91 to 180 days'], [365, '#27479b', '181 days to 12 months']];
const LOCATED = '#7b3294'; // claims located in one year: one colour, apart from the ages
const INK = COLOR.ink;
const OPACITY = 0.6;
const BUSIEST = 8;
export const periodText = (days) => (days === 365 ? '12 months' : days + ' days');
const dayOf = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / 86400000);

const GROUPS = { source: 'staking-groups', 'source-layer': 'staking-groups' };
const off = { visibility: 'none' };
// Fills lie under the outlines of the claims, the rest above them.
export const stakingFills = [
  // Zoomed in it is not seen, only clicked: there each claim has its own colour.
  { id: 'staking-fill', type: 'fill', ...GROUPS, minzoom: 6, layout: off, paint: { 'fill-antialias': false, 'fill-opacity': ['step', ['zoom'], OPACITY, 10, 0] } },
  ...['claims', 'placed-claims'].map((name) => ({ id: 'staking-' + name, type: 'fill', source: name, 'source-layer': name, minzoom: 10,
    layout: { ...off, 'fill-sort-key': ['coalesce', ['get', 'entered'], 0] }, paint: { 'fill-opacity': OPACITY } })),
];
export const stakingMarks = [
  { id: 'staking-edge', type: 'line', ...GROUPS, minzoom: 6, layout: off, paint: { 'line-color': INK, 'line-opacity': 0.45, 'line-width': 1 } },
  { id: 'staking-busy', type: 'line', ...GROUPS, minzoom: 6, layout: { ...off, 'line-join': 'round' }, paint: { 'line-color': INK, 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 12, 6] } },
  { id: 'staking-dots', type: 'circle', source: 'staking-points', maxzoom: 8, layout: { ...off, 'circle-sort-key': ['get', 'claims'] }, paint: {
    'circle-radius': ['interpolate', ['linear'], ['sqrt', ['get', 'claims']], 1, 2.5, 10, 7, 35, 18], 'circle-opacity': 0.8, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1 } },
  { id: 'staking-operations', type: 'circle', source: 'operations', 'source-layer': 'operations', layout: off, paint: {
    'circle-color': ['match', ['get', 'kind'], 'plan', INK, '#ffffff'], 'circle-stroke-color': ['match', ['get', 'kind'], 'plan', '#ffffff', INK] } },
];
const ALL = [...stakingFills, ...stakingMarks].map((l) => l.id);
export const emptyPoints = { type: 'FeatureCollection', features: [] };

export const nameOf = (g, masked) => (g.kind === 'unknown' ? (g.name ? g.name + ' claims' : 'Claims without a name') + ', holder not listed yet'
  : g.kind === 'private' ? masked + (g.name ? ', ' + g.name + ' claims' : '') : g.name + (g.inferred === g.claims ? ' (probable)' : ''));
// Groups of one holder count together; one without a known holder stands alone.
const partyOf = (g) => (g.kind === 'company' ? 'c' + g.companyId : g.kind === 'claimant' ? 'n' + g.name : 'g' + g.id);

export function createStaking({ map, ask, asOf, onBusiest, onParty, onProblem }) {
  const kept = new Map(); // address -> promise of the groups
  let shown = null; // the groups on the map: those the choices leave, with `claims` counting only what they leave
  let wanted = null;

  const read = (url) => {
    if (!kept.has(url)) {
      const reading = ask(url);
      kept.set(url, reading);
      reading.catch(() => kept.delete(url));
    }
    return kept.get(url);
  };
  // The groups the choices leave. A group is of one holder, but may hold lode and placer claims.
  const narrow = (groups, { who, type, tier }) => groups.filter((g) => (!who || (who.companyId ? g.companyId === who.companyId : g.kind === 'claimant' && g.name === who.name)) && (!tier || g.tier === tier))
    .map((g) => (type ? { ...g, claims: g.kinds[type] ?? 0 } : g)).filter((g) => g.claims > 0).sort((x, y) => y.claims - x.claims);
  const ageColour = (field) => {
    const age = ['-', dayOf(asOf), ['coalesce', ['get', field], 0]];
    return ['case', ...AGES.slice(0, -1).flatMap(([most, colour]) => [['<=', age, most], colour]), AGES.at(-1)[1]];
  };

  try {
    map.addLayer({
      id: 'staking-labels', type: 'symbol', source: 'staking-names', minzoom: 4,
      layout: { ...off, 'text-field': ['get', 'label'], 'text-size': 13, 'text-font': ['sans-serif'], 'text-max-width': 11, 'text-variable-anchor': ['center', 'top', 'bottom', 'left', 'right'], 'text-radial-offset': 0.8, 'symbol-sort-key': ['-', 0, ['get', 'claims']] },
      paint: { 'text-color': INK, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 2 },
    }, 'selected-casing');
    ALL.push('staking-labels');
  } catch { /* the list in the panel names them */ }

  // The busiest holders in view, by the claims of their groups there. They get the wide outline and the label.
  function drawBusiest() {
    if (!shown || wanted === null) return;
    const b = map.getBounds();
    const parties = new Map();
    for (const g of shown.groups) {
      if (g.box[0] > b.getEast() || g.box[2] < b.getWest() || g.box[1] > b.getNorth() || g.box[3] < b.getSouth()) continue;
      const key = partyOf(g);
      const party = parties.get(key) ?? { claims: 0, groups: [] };
      party.claims += g.claims;
      party.groups.push(g); // the largest first, as they come
      parties.set(key, party);
    }
    const busiest = [...parties.values()].sort((x, y) => y.claims - x.claims).slice(0, BUSIEST);
    const ids = busiest.flatMap((p) => p.groups.map((g) => g.id));
    if (shown.days) map.setFilter('staking-busy', ['all', ['==', ['get', 'days'], shown.days], ['in', ['get', 'id'], ['literal', ids]]]);
    // A label on its largest groups only: the rest of the map stays readable. Where the middle of a group is out of view, on the part in view.
    const inside = ([lon, lat]) => lon > b.getWest() && lon < b.getEast() && lat > b.getSouth() && lat < b.getNorth();
    const labelAt = (g) => (inside(g.at) ? g.at : [(Math.max(g.box[0], b.getWest()) + Math.min(g.box[2], b.getEast())) / 2, (Math.max(g.box[1], b.getSouth()) + Math.min(g.box[3], b.getNorth())) / 2]);
    map.getSource('staking-names').setData({ type: 'FeatureCollection', features: busiest.flatMap((p) => p.groups.slice(0, 3).map((g) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: labelAt(g) }, properties: { claims: g.claims, label: nameOf(g, shown.masked) } }))) });
    onBusiest({ parties: busiest.map((p) => ({ name: nameOf(p.groups[0], shown.masked), claims: p.claims, group: p.groups[0] })), inView: parties.size, missing: shown.missing, operations: shown.operations, located: shown.located });
  }

  // Either the claims entered in the last `days`, or with `year` those located in it. `who`, `type` and `tier` narrow both.
  async function apply({ on, days, year, who, type, tier, operations, earlier }) {
    const groupsOnly = ['staking-fill', 'staking-edge', 'staking-busy']; // a year has no outlines
    for (const id of ALL) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on && (id !== 'staking-operations' || operations) && !(year && groupsOnly.includes(id)) ? 'visible' : 'none');
    const party = who ? (who.companyId ? { company: who.companyId } : { name: who.name }) : {};
    const question = JSON.stringify([days, year, party, type, tier]);
    wanted = on ? question : null;
    if (!on) return;
    const since = dayOf(asOf) - days;
    const narrowed = Boolean(who || type || tier);
    map.setLayerZoomRange('staking-dots', 0, year ? 10 : 8);
    if (!narrowed) for (const id of ['staking-fill', 'staking-edge']) map.setFilter(id, ['==', ['get', 'days'], days]);
    map.setPaintProperty('staking-fill', 'fill-color', ageColour('newest'));
    map.setPaintProperty('staking-dots', 'circle-color', year ? LOCATED : ageColour('newestDay'));
    for (const id of ['staking-claims', 'staking-placed-claims']) {
      map.setFilter(id, ['all', year ? ['==', ['coalesce', ['get', 'located'], 0], year] : ['>=', ['coalesce', ['get', 'entered'], 0], since],
        ...(type ? [['in', ['get', 'claim_type'], ['literal', type === 'site' ? ['mill site', 'tunnel site'] : [type]]]] : []), ...(tier ? [['==', ['get', 'tier'], tier]] : []),
        ...(!who ? [] : who.companyId ? [['==', ['get', 'company'], who.companyId]] : [['==', ['get', 'holder'], who.name]])]);
      map.setPaintProperty(id, 'fill-color', year ? LOCATED : ageColour('entered'));
    }
    const isNew = year ? ['==', ['coalesce', ['get', 'year'], 0], year] : ['>=', ['coalesce', ['get', 'entered'], 0], since];
    // Of a company or claimant, only the cases that name it: none until they are read. A later call with the same choices reads them from memory.
    const cases = (list) => map.setFilter('staking-operations', ['all', ...(earlier ? [] : [isNew]), ...(list ? [['in', ['get', 'serial_number'], ['literal', list]]] : [])]);
    cases(who ? [] : null);
    onParty(null); // until the claims of this one are read
    if (who) read('/api/explorer/party?' + new URLSearchParams(party)).then((found) => { if (wanted === question) { cases(found.cases); onParty(found); } }, (err) => { if (wanted === question) onParty({ problem: err.message }); });
    const size = (small, large) => ['case', isNew, large, small];
    map.setPaintProperty('staking-operations', 'circle-radius', ['interpolate', ['linear'], ['zoom'], 4, size(1.5, 3), 9, size(3, 5), 13, size(4.5, 7)]);
    map.setPaintProperty('staking-operations', 'circle-stroke-width', ['interpolate', ['linear'], ['zoom'], 4, 1, 12, 2]);
    map.setPaintProperty('staking-operations', 'circle-opacity', size(0.5, 1));
    map.setPaintProperty('staking-operations', 'circle-stroke-opacity', size(0.5, 1));
    if (shown?.question === question) { drawBusiest(); return; }
    shown = null;
    for (const id of ['staking-points', 'staking-names']) map.getSource(id).setData(emptyPoints);
    map.setFilter('staking-busy', ['==', ['get', 'id'], -1]);
    onBusiest(null);
    try {
      const found = await read(year ? '/api/explorer/located?' + new URLSearchParams(Object.entries({ year, ...party, type, tier }).filter(([, value]) => value)) : '/api/explorer/staking?days=' + days);
      if (wanted !== question) return;
      // What has no known place is counted for all new claims together, so it is left out where they are narrowed.
      shown = year ? { ...found, question, located: { total: found.total, undated: found.undated, years: found.years } } : { ...found, question, groups: narrow(found.groups, { who, type, tier }), missing: narrowed ? 0 : found.missing };
      if (!year && narrowed) for (const id of ['staking-fill', 'staking-edge']) map.setFilter(id, ['all', ['==', ['get', 'days'], days], ['in', ['get', 'id'], ['literal', shown.groups.map((g) => g.id)]]]);
      map.getSource('staking-points').setData({ type: 'FeatureCollection', features: shown.groups.map((g) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: g.at }, properties: { id: g.id, claims: g.claims, newestDay: g.newest ? dayOf(g.newest) : 0 } })) });
      drawBusiest();
    } catch (err) {
      if (wanted === question) onProblem(err.message);
    }
  }

  // What lies at a point of the screen: a Notice or Plan first, then the groups, each once, the largest first. `first`: how many to show at once.
  function pick(point) {
    const box = [[point.x - 3, point.y - 3], [point.x + 3, point.y + 3]];
    const at = (layer, area) => (map.getLayer(layer) ? map.queryRenderedFeatures(area, { layers: [layer] }) : []);
    const once = (list) => [...new Set(list)];
    const serials = once(at('staking-operations', box).map((f) => f.properties.serial_number));
    const dots = once(at('staking-dots', point).map((f) => f.properties.id));
    // A dot of one year stands for the claims of a township: the way to them is closer in.
    if (shown?.located) return { serials, ids: [], first: 0, any: serials.length > 0, isFar: serials.length === 0 && dots.length > 0 };
    const size = new Map((shown?.groups ?? []).map((g) => [g.id, g.claims]));
    const ids = once([...dots, ...at('staking-fill', point).map((f) => f.properties.id)]).sort((x, y) => (size.get(y) ?? 0) - (size.get(x) ?? 0));
    // Far out, circles of places far apart lie on each other: the one clicked, and the rest on asking.
    return { serials, ids, first: dots.length > 0 ? 1 : 4, any: serials.length + ids.length > 0 };
  }

  // The groups were worked out again while the page was open.
  function refresh(day) {
    asOf = day;
    kept.clear();
    wanted = null;
    shown = null;
  }

  return { apply, pick, refresh, moved: drawBusiest, opacity: OPACITY, ages: (days, year) => (year ? [[0, LOCATED, 'Located in ' + year + ', still active']] : AGES.filter((a, i) => i === 0 || AGES[i - 1][0] < days)) };
}

// ------------------------------------------------------------------- cards

const site = (el, url) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, new URL(url).hostname.replace(/^www\./, ''));
const between = (g, date) => (g.oldest === g.newest ? 'on ' + date(g.newest) : 'from ' + date(g.oldest) + ' to ' + date(g.newest));

function operationRows({ el, table, row, date }, list) {
  return table(['Case', 'Named party', 'Entered'], list.map((p) => row(
    el('td', {}, (p.kind === 'plan' ? 'Plan' : 'Notice') + ': ' + (p.name || 'no name'), el('br'), el('span', { className: 'note' }, p.serial)), p.operator || 'Not given', p.entered ? date(p.entered) : 'Not known')));
}

export function groupCard(tools, g, zoomTo) {
  const { el, tag, table, row, plural, count, date } = tools;
  const about = g.kind === 'unknown' ? 'No listing names the holder yet: that takes weeks to months. These claims touch and share ' + (g.name ? 'the name ' + g.name : 'no name') + ', so one staker is likely.'
    : g.kind === 'private' ? 'BLM hides the names of private people. These claims touch and share ' + (g.name ? 'the name ' + g.name : 'no name') + '.'
      : g.inferred === g.claims ? 'No listing names the holder yet. Claims of the same name in this township are its own.'
        : g.inferred > 0 ? 'For ' + plural(g.inferred, 'claim') + ' the holder is worked out from the claim names.' : null;
  const profile = g.kind === 'company' ? '/companies.html?company=' + g.companyId : g.kind === 'claimant' ? '/companies.html?name=' + encodeURIComponent(g.name) : null;
  return el('section', { className: 'staker' },
    el('h3', {}, nameOf(g, g.masked).replace(' (probable)', ''), g.kind !== 'unknown' && g.kind !== 'private' && g.inferred === g.claims ? tag('probable', 'Worked out from the names of the claims') : null, g.kind === 'company' && !g.isTracked ? tag('not tracked', 'You set it so on its page') : null),
    el('p', {}, plural(g.claims, 'claim') + ' entered by BLM ' + between(g, date) + ': ' + (g.types.length === 1 ? (g.claims === 1 ? '' : 'all ') + g.types[0].type : g.types.map((t) => count(t.n) + ' ' + t.type).join(', ')) + '.'),
    about ? el('p', { className: 'note' }, about) : null,
    profile ? el('p', { className: 'links' }, g.website ? site(el, g.website) : g.kind === 'company' ? el('a', { href: profile + '#website' }, 'Add its website') : null,
      el('a', { href: profile }, g.kind === 'company' ? 'Company page' : 'Tag it to a company'),
      zoomTo ? el('button', { type: 'button', className: 'plain zoom-to' }, 'Zoom to it') : null) : zoomTo ? el('p', { className: 'links' }, el('button', { type: 'button', className: 'plain zoom-to' }, 'Zoom to it')) : null,
    g.others.groups > 0 ? el('p', { className: 'note' }, 'Elsewhere in the last ' + periodText(g.days) + ': ' + plural(g.others.claims, 'more claim') + ' in ' + plural(g.others.groups, 'group') + '.') : null,
    g.operations.length > 0 ? el('div', {}, el('h4', {}, 'Notices and Plans here' + (g.operations[0].total > g.operations.length ? ', the ' + g.operations.length + ' newest of ' + g.operations[0].total : '')), operationRows(tools, g.operations)) : null,
    el('details', {}, el('summary', {}, g.claims > g.list.length ? 'The ' + g.list.length + ' newest claims' : 'The claims'),
      table(['Claim', 'Entered', 'Located'], g.list.map((c) => row(el('td', {}, c.name || '(no name)', el('br'), el('span', { className: 'note' }, c.serial + (c.placed ? ', no shape: on the section named for it' : ''))), date(c.entered), c.located ? date(c.located) : 'Not listed yet')))));
}

export function operationCard({ el, date, count }, p) {
  const known = [['Named party', p.operator], ['Interest', p.interest], ['Commodity', p.commodity], ['Status', p.disposition], ['Acres', p.acres ? count(Math.round(p.acres)) : null],
    ['Entered by BLM', p.entered ? date(p.entered) : null], ['In effect from', p.effective ? date(p.effective) : null], ['Expires', p.expires ? date(p.expires) : null], ['Case', p.serial]].filter(([, value]) => value);
  return el('section', { className: 'staker' },
    el('h3', {}, (p.kind === 'plan' ? 'Plan of Operations: ' : 'Notice: ') + (p.name || 'no name')),
    el('dl', { className: 'in-short' }, ...known.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)])),
    p.company ? el('p', { className: 'links' }, p.company.website ? site(el, p.company.website) : el('a', { href: '/companies.html?company=' + p.company.id + '#website' }, 'Add its website'), el('a', { href: '/companies.html?company=' + p.company.id }, p.company.name)) : null);
}
