// Recent staking on the Explorer map: the active claims in steps of age, by the day BLM entered them or the day they were located,
// with who staked them. The newest step of the entered ones comes as groups from src/sync/staking-groups.js: claims of one holder that
// touch. The rest is a dot per township and step, and from zoom 10 the claims themselves.

import { atBlm } from '/blm.js';
import { COLOR } from '/colours.js';

export const PERIODS = [30, 90, 180, 365];
// From red, the newest, to blue. Red is closed ground elsewhere, so this view leaves the closures out.
const RAMP = ['#d7261e', '#f07f23', '#f5c542', '#7cc4c9', '#4f8fd0', '#27479b'];
const PALE = '#9dacd9'; // the claims older than every step: many lie on one quarter section, and a strong blue would add up over the newer ones
const RAMP_OF = { 3: [0, 2, 5], 4: [0, 1, 4, 5], 5: [0, 1, 2, 4, 5] }; // fewer steps: colours far apart
const OLDER = 5; // the last step of the entered claims: all that is older
const INK = COLOR.ink;
const OPACITY = 0.6;
const BUSIEST = 8;
const REST_MS = 250;
export const periodText = (days) => ({ 30: '1 month', 90: '3 months', 180: '6 months', 365: '12 months' })[days];
const dayOf = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / 86400000);
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const spanText = (year, span) => (span === 1 ? String(year) : year - span + 1 + ' to ' + year);

// The steps, the newest first: the first day of each in days since 1970, its colour, what the key says, and that first day in words.
function enteredSteps(days, asOf) {
  const [unit, one, n] = days === 365 ? ['years', 'year', 1] : ['months', 'month', days / 30];
  return [...RAMP.slice(0, OLDER), PALE].map((colour, i) => {
    const from = dayOf(asOf) - days * (i + 1);
    return i === OLDER ? { from: -Infinity, colour, text: 'Older than ' + n * i + ' ' + unit }
      : { from, colour, text: (i === 0 ? 'Up to ' + n + ' ' + (n === 1 ? one : unit) : n * i + ' to ' + n * (i + 1) + ' ' + unit), since: shortDate.format(from * 86400000) };
  });
}
function locatedSteps(year, span) {
  const length = { 1: 3, 3: 12, 5: 12, 10: 24 }[span]; // months, as in src/staking.js
  const n = (span * 12) / length;
  return RAMP_OF[n].map((colour, i) => ({
    from: Date.UTC(year + 1, -length * (i + 1), 1) / 86400000, colour: RAMP[colour],
    text: span === 1 ? ['October to December', 'July to September', 'April to June', 'January to March'][i] : span === 10 ? year - i * 2 - 1 + ' and ' + (year - i * 2) : String(year - i),
  }));
}

const GROUPS = { source: 'staking-groups', 'source-layer': 'staking-groups' };
const off = { visibility: 'none' };
const dotSize = (scale) => ['interpolate', ['linear'], ['sqrt', ['get', 'claims']], 1, 2.5 * scale, 10, 7 * scale, 35, 18 * scale];
// Fills lie under the outlines of the claims, the rest above them.
export const stakingFills = [
  // Small ones above large ones, and of two alike the newer, so that the steps of a township show as rings.
  { id: 'staking-townships', type: 'circle', source: 'staking-townships', maxzoom: 10, layout: { ...off, 'circle-sort-key': ['case', ['get', 'older'], -1e9, ['-', ['*', -10, ['get', 'claims']], ['get', 'step']]] }, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, ['case', ['get', 'older'], 1.2, dotSize(0.5)], 8, ['case', ['get', 'older'], 4, dotSize(1)]],
    'circle-opacity': 0.8, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['case', ['get', 'older'], 0, 0.75] } },
  // Zoomed in it is not seen, only clicked: there each claim has its own colour.
  { id: 'staking-fill', type: 'fill', ...GROUPS, minzoom: 6, layout: off, paint: { 'fill-color': RAMP[0], 'fill-antialias': false, 'fill-opacity': ['step', ['zoom'], OPACITY, 10, 0] } },
  // Claims with and without a shape are two sources, one above the other. The newest step of both lies above the rest of both.
  ...['', '-new'].flatMap((part) => ['claims', 'placed-claims'].map((name) => ({ id: 'staking-' + name + part, type: 'fill', source: name, 'source-layer': name, minzoom: 10, layout: off, paint: { 'fill-opacity': OPACITY } }))),
];
export const stakingMarks = [
  { id: 'staking-edge', type: 'line', ...GROUPS, minzoom: 6, layout: off, paint: { 'line-color': INK, 'line-opacity': 0.45, 'line-width': 1 } },
  { id: 'staking-busy', type: 'line', ...GROUPS, minzoom: 6, layout: { ...off, 'line-join': 'round' }, paint: { 'line-color': INK, 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 12, 6] } },
  { id: 'staking-dots', type: 'circle', source: 'staking-points', maxzoom: 8, layout: { ...off, 'circle-sort-key': ['get', 'claims'] }, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, dotSize(0.5), 8, dotSize(1)], 'circle-color': RAMP[0], 'circle-opacity': 0.8, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1 } },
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

  const read = (url, options) => {
    const old = kept.get(url);
    if (old && !old.signal?.aborted) return old.reading;
    const mine = { reading: ask(url, options), signal: options?.signal };
    kept.set(url, mine);
    mine.reading.catch(() => { if (kept.get(url) === mine) kept.delete(url); });
    return mine.reading;
  };
  // Choices changed one after the other: the first is asked for at once, those that follow once the hand rests, and what nobody waits for any more is
  // called off.
  let run = null; // the question on its way
  let askedAt = -Infinity;
  const stop = () => {
    run?.call.abort();
    run = null;
    if (shown && !shown.isWhole) shown.question = null; // half read: asked for again on return
  };
  // The groups the choices leave. A group is of one holder, but may hold lode and placer claims.
  const narrow = (groups, { who, type, tier }) => groups.filter((g) => (!who || (who.companyId ? g.companyId === who.companyId : g.kind === 'claimant' && g.name === who.name)) && (!tier || g.tier === tier))
    .map((g) => (type ? { ...g, claims: g.kinds[type] ?? 0 } : g)).filter((g) => g.claims > 0).sort((x, y) => y.claims - x.claims);
  const stepsOf = ({ days, year, span }) => (year ? locatedSteps(year, span) : enteredSteps(days, asOf));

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
    const all = [...parties.values()].sort((x, y) => y.claims - x.claims);
    const busiest = all.slice(0, BUSIEST);
    const ids = busiest.flatMap((p) => p.groups.map((g) => g.id));
    if (shown.days) map.setFilter('staking-busy', ['all', ['==', ['get', 'days'], shown.days], ['in', ['get', 'id'], ['literal', ids]]]);
    // A label on its largest groups only: the rest of the map stays readable. Where the middle of a group is out of view, on the part in view.
    const inside = ([lon, lat]) => lon > b.getWest() && lon < b.getEast() && lat > b.getSouth() && lat < b.getNorth();
    const labelAt = (g) => (inside(g.at) ? g.at : [(Math.max(g.box[0], b.getWest()) + Math.min(g.box[2], b.getEast())) / 2, (Math.max(g.box[1], b.getSouth()) + Math.min(g.box[3], b.getNorth())) / 2]);
    map.getSource('staking-names').setData({ type: 'FeatureCollection', features: busiest.flatMap((p) => p.groups.slice(0, 3).map((g) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: labelAt(g) }, properties: { claims: g.claims, label: nameOf(g, shown.masked) } }))) });
    onBusiest({ parties: all.map((p) => ({ name: nameOf(p.groups[0], shown.masked), claims: p.claims, group: p.groups[0] })), inView: parties.size, missing: shown.missing, missingOf: shown.missingOf, isWhole: shown.isWhole, problem: shown.problem, operations: shown.operations, located: shown.located });
  }

  // Either the claims by the day BLM entered them, in steps of `days`, or with `year` those located in the `span` years up to it.
  // `who`, `type` and `tier` narrow both; `older`: also the entered ones beyond the last step.
  async function apply({ on, days, year, span, who, type, tier, older, operations, earlier }) {
    const groupsOnly = ['staking-fill', 'staking-edge', 'staking-busy', 'staking-dots']; // located claims are not grouped
    for (const id of ALL) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on && (id !== 'staking-operations' || operations) && !(year && groupsOnly.includes(id)) ? 'visible' : 'none');
    const party = who ? (who.companyId ? { company: who.companyId } : { name: who.name }) : {};
    const question = JSON.stringify([year ? null : days, year, year ? span : null, party, type, tier]);
    wanted = on ? question : null;
    if (!on) { stop(); return; }
    const steps = stepsOf({ days, year, span });
    const since = dayOf(asOf) - days;
    const narrowed = Boolean(who || type || tier);
    if (!narrowed) for (const id of ['staking-fill', 'staking-edge']) map.setFilter(id, ['==', ['get', 'days'], days]);
    map.setPaintProperty('staking-townships', 'circle-color', ['match', ['get', 'step'], ...steps.slice(0, -1).flatMap((s, i) => [i, s.colour]), steps.at(-1).colour]);
    map.setFilter('staking-townships', older || year ? null : ['!', ['get', 'older']]);
    const field = year ? 'located' : 'entered';
    const daily = ['get', field];
    const first = year || older ? steps.at(-1).from : steps.at(-2).from;
    for (const id of ['staking-claims', 'staking-placed-claims', 'staking-claims-new', 'staking-placed-claims-new']) {
      map.setFilter(id, ['all', ['has', field], [id.endsWith('-new') ? '>=' : '<', daily, steps[0].from], ...(first === -Infinity ? [] : [['>=', daily, first]]), ...(year ? [['<', daily, Date.UTC(year + 1, 0, 1) / 86400000]] : []),
        ...(type ? [['in', ['get', 'claim_type'], ['literal', type === 'site' ? ['mill site', 'tunnel site'] : [type]]]] : []), ...(tier ? [['==', ['get', 'tier'], tier]] : []),
        ...(!who ? [] : who.companyId ? [['==', ['get', 'company'], who.companyId]] : [['==', ['get', 'holder'], who.name]])]);
      map.setPaintProperty(id, 'fill-color', ['case', ...steps.slice(0, -1).flatMap((s) => [['>=', daily, s.from], s.colour]), steps.at(-1).colour]);
      map.setLayoutProperty(id, 'fill-sort-key', ['coalesce', daily, 0]);
    }
    const isNew = year ? ['all', ['>', ['coalesce', ['get', 'year'], 0], year - span], ['<=', ['coalesce', ['get', 'year'], 0], year]] : ['>=', ['coalesce', ['get', 'entered'], 0], since];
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
    if (run?.question === question) return; // on its way
    stop();
    const mine = run = { question, call: new AbortController() };
    shown = null;
    for (const id of ['staking-points', 'staking-townships', 'staking-names']) map.getSource(id).setData(emptyPoints);
    map.setFilter('staking-busy', ['==', ['get', 'id'], -1]);
    onBusiest(null);
    try {
      const narrowing = Object.entries({ ...party, type, tier }).filter(([, value]) => value);
      const drawTownships = (townships) => map.getSource('staking-townships').setData({ type: 'FeatureCollection', features: townships.map((t) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: t.at }, properties: { step: t.step, claims: t.claims, older: !year && t.step === OLDER } })) });
      const rest = askedAt + REST_MS - performance.now();
      askedAt = performance.now();
      if (rest > 0) await new Promise((resolve) => setTimeout(resolve, REST_MS));
      if (run !== mine) return;
      const call = { signal: mine.call.signal };
      if (year) {
        const found = await read('/api/explorer/located?' + new URLSearchParams([['year', year], ['span', span], ...narrowing]), call);
        if (run !== mine) return;
        shown = { ...found, question, isWhole: true, located: { total: found.total, undated: found.undated, years: found.years } };
        drawTownships(found.townships);
        drawBusiest();
        return;
      }
      // The groups of the newest step are there long before the older claims, so they are drawn first. They are few, and read whole for every
      // choice: a question called off would only be asked again.
      const earlierClaims = read('/api/explorer/entered?' + new URLSearchParams([['days', days], ...narrowing]), call);
      earlierClaims.catch(() => {}); // told below
      const found = await read('/api/explorer/staking?days=' + days);
      if (run !== mine) return;
      // What has no known place is counted for all new claims together, so it is left out where they are narrowed.
      shown = { ...found, question, isWhole: false, groups: narrow(found.groups, { who, type, tier }), missing: narrowed ? 0 : found.missing, missingOf: {} };
      if (narrowed) for (const id of ['staking-fill', 'staking-edge']) map.setFilter(id, ['all', ['==', ['get', 'days'], days], ['in', ['get', 'id'], ['literal', shown.groups.map((g) => g.id)]]]);
      map.getSource('staking-points').setData({ type: 'FeatureCollection', features: shown.groups.map((g) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: g.at }, properties: { id: g.id, claims: g.claims } })) });
      drawBusiest();
      const before = await earlierClaims;
      if (run !== mine) return;
      Object.assign(shown, { isWhole: true, missingOf: before.missing });
      drawTownships(before.townships);
      drawBusiest();
    } catch (err) {
      if (run !== mine) return;
      if (!shown) { onProblem(err.message); return; }
      // Asked for again with the next choice, or with this one again. Said as long as it holds, also after the map has moved.
      Object.assign(shown, { question: null, problem: 'The older claims could not be read, so they are not on the map. ' + err.message });
      drawBusiest();
    } finally {
      if (run === mine) run = null;
    }
  }

  // What lies at a point of the screen: a Notice or Plan first, then the groups, each once, the largest first. `first`: how many to show at once.
  function pick(point) {
    const box = [[point.x - 3, point.y - 3], [point.x + 3, point.y + 3]];
    const at = (layer, area) => (map.getLayer(layer) ? map.queryRenderedFeatures(area, { layers: [layer] }) : []);
    const once = (list) => [...new Set(list)];
    const serials = once(at('staking-operations', box).map((f) => f.properties.serial_number));
    const dots = once(at('staking-dots', point).map((f) => f.properties.id));
    const size = new Map((shown?.groups ?? []).map((g) => [g.id, g.claims]));
    const ids = once([...dots, ...at('staking-fill', point).map((f) => f.properties.id)]).sort((x, y) => (size.get(y) ?? 0) - (size.get(x) ?? 0));
    const any = serials.length + ids.length > 0;
    // Far out, circles of places far apart lie on each other: the one clicked, and the rest on asking.
    // A dot of a township stands for claims of several holders: the way to them is closer in.
    return { serials, ids, first: dots.length > 0 ? 1 : 4, any, isFar: !any && at('staking-townships', point).length > 0 };
  }

  // The groups were worked out again while the page was open.
  function refresh(day) {
    asOf = day;
    stop();
    kept.clear();
    wanted = null;
    shown = null;
  }

  return { apply, pick, refresh, moved: drawBusiest, opacity: OPACITY, steps: ({ older, ...choice }) => stepsOf(choice).slice(0, choice.year || older ? undefined : -1) };
}

// ------------------------------------------------------------------- cards

const site = (el, url) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, new URL(url).hostname.replace(/^www\./, ''));
const between = (g, date) => (g.oldest === g.newest ? 'on ' + date(g.newest) : 'from ' + date(g.oldest) + ' to ' + date(g.newest));

function operationRows({ el, table, row, date }, list) {
  return table(['Case', 'Named party', 'Entered'], list.map((p) => row(
    el('td', {}, (p.kind === 'plan' ? 'Plan' : 'Notice') + ': ' + (p.name || 'no name'), el('br'), el('span', { className: 'note' }, p.serial)), p.operator || 'Not given', p.entered ? date(p.entered) : 'Not known')));
}

const FIRST_CLAIMS = 25; // of a group, before the others are asked for

export function groupCard(tools, g, zoomTo) {
  const { el, tag, table, row, plural, count, date, shortTable } = tools;
  const about = g.kind === 'unknown' ? 'No listing names the holder yet: that takes weeks to months. These claims touch and share ' + (g.name ? 'the name ' + g.name : 'no name') + ', so one staker is likely.'
    : g.kind === 'private' ? 'BLM hides the names of private people. These claims touch and share ' + (g.name ? 'the name ' + g.name : 'no name') + '.'
      : g.inferred === g.claims ? 'No listing names the holder yet. Claims of the same name in this township are its own.'
        : g.inferred > 0 ? 'For ' + plural(g.inferred, 'claim') + ' the holder is worked out from the claim names.' : null;
  const profile = g.kind === 'company' ? '/companies.html?company=' + g.companyId : g.kind === 'claimant' ? '/companies.html?name=' + encodeURIComponent(g.name) : null;
  return el('section', { className: 'staker' },
    el('h3', {}, nameOf(g, g.masked).replace(' (probable)', ''), g.kind !== 'unknown' && g.kind !== 'private' && g.inferred === g.claims ? tag('probable', 'Worked out from the names of the claims, or named by you') : null, g.kind === 'company' && !g.isTracked ? tag('not tracked', 'You set it so on its page') : null),
    el('p', {}, plural(g.claims, 'claim') + ' entered by BLM ' + between(g, date) + ': ' + (g.types.length === 1 ? (g.claims === 1 ? '' : 'all ') + g.types[0].type : g.types.map((t) => count(t.n) + ' ' + t.type).join(', ')) + '.'),
    about ? el('p', { className: 'note' }, about) : null,
    profile ? el('p', { className: 'links' }, g.website ? site(el, g.website) : g.kind === 'company' ? el('a', { href: profile + '#website' }, 'Add its website') : null,
      el('a', { href: profile }, g.kind === 'company' ? 'Company page' : 'Tag it to a company'),
      zoomTo ? el('button', { type: 'button', className: 'plain zoom-to' }, 'Zoom to it') : null) : zoomTo ? el('p', { className: 'links' }, el('button', { type: 'button', className: 'plain zoom-to' }, 'Zoom to it')) : null,
    g.others.groups > 0 ? el('p', { className: 'note' }, 'Elsewhere within ' + periodText(g.days) + ': ' + plural(g.others.claims, 'more claim') + ' in ' + plural(g.others.groups, 'group') + '.') : null,
    g.operations.length > 0 ? el('div', {}, el('h4', {}, 'Notices and Plans here' + (g.operations[0].total > g.operations.length ? ', the ' + g.operations.length + ' newest of ' + g.operations[0].total : '')), operationRows(tools, g.operations)) : null,
    el('details', {}, el('summary', {}, g.claims > g.list.length ? 'The ' + g.list.length + ' newest of ' + plural(g.claims, 'claim') : 'The claims, the newest first'),
      ...shortTable(el, (rows) => table(['Claim', 'Entered', 'Located'], rows), g.list.map((c) => row(el('td', {}, c.name || '(no name)', el('br'), el('span', { className: 'note' }, atBlm(el, c.serial), c.placed ? ', no shape: on the section named for it' : '')), date(c.entered), c.located ? date(c.located) : 'Not listed yet')), FIRST_CLAIMS, 'Show all ' + plural(g.list.length, 'claim') + (g.claims > g.list.length ? ' listed' : ''))));
}

export function operationCard({ el, date, count }, p) {
  const known = [['Named party', p.operator], ['Interest', p.interest], ['Commodity', p.commodity], ['Status', p.disposition], ['Acres', p.acres ? count(Math.round(p.acres)) : null],
    ['Entered by BLM', p.entered ? date(p.entered) : null], ['In effect from', p.effective ? date(p.effective) : null], ['Expires', p.expires ? date(p.expires) : null], ['Case', p.serial]].filter(([, value]) => value);
  return el('section', { className: 'staker' },
    el('h3', {}, (p.kind === 'plan' ? 'Plan of Operations: ' : 'Notice: ') + (p.name || 'no name')),
    el('dl', { className: 'in-short' }, ...known.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)])),
    p.company ? el('p', { className: 'links' }, p.company.website ? site(el, p.company.website) : el('a', { href: '/companies.html?company=' + p.company.id + '#website' }, 'Add its website'), el('a', { href: '/companies.html?company=' + p.company.id }, p.company.name)) : null);
}
