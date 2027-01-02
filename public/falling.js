// Falling open on the Explorer map: the ground of claims BLM closed lately, coloured by whether active claims lie on it now,
// or the active claims whose payment is overdue. Zoomed out, a colour per township from /api/explorer/falling.

import { atBlm } from '/blm.js';
import { OPEN_STRIPES, holdsFor, partlyPaint } from '/lands.js';

// Not "claimed again": most claims are drawn as their whole quarter section, and most of these were there before.
const SAME_QUARTER = 'Active claims on the same quarter section';
// Not green: the background map has its forests in green. Not purple or red either: those are closures.
const GROUND = { free: ['#0091b3', 'No active claim now, may still be closed'], partly: ['#f0b429', 'Active claims on part of it'], claimed: ['#a9a9a9', SAME_QUARTER] };
const OVERDUE = [['#e08214', 'Due in the last 12 months'], ['#7f2704', 'Due longer ago']];
export const LISTS = ['closed', 'overdue'];
export const WHENS = ['recent', 'alt', 'all'];
export const FAR = 'claim-townships';
const CLOSED_FROM = 9; // from here the ground itself
const OVERDUE_FROM = 10; // from here the claims themselves
export const FALLING_STRIPES_FROM = 10;
const OPEN = { source: 'falling-open', 'source-layer': 'falling-open', minzoom: FALLING_STRIPES_FROM };
const OPACITY = 0.85;
const off = { visibility: 'none' };
const dayOf = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / 86400000);

const count = (key) => ['coalesce', ['feature-state', key], 0];
export const fallingFills = [
  { id: 'falling-far', type: 'fill', source: FAR, 'source-layer': FAR, layout: off, paint: { 'fill-antialias': false } },
  { id: 'falling-near', type: 'fill', source: 'falling-ground', 'source-layer': 'falling-ground', minzoom: CLOSED_FROM, layout: off, paint: { 'fill-antialias': false, 'fill-opacity': OPACITY,
    'fill-color': ['match', ['get', 'ground'], 'free', GROUND.free[0], 'partly', GROUND.partly[0], GROUND.claimed[0]] } },
  // What of this ground is likely open.
  { id: 'falling-open', type: 'fill', ...OPEN, layout: off, paint: { 'fill-antialias': false, 'fill-pattern': OPEN_STRIPES } },
  { id: 'falling-open-partly', type: 'line', ...OPEN, layout: off, paint: partlyPaint },
  ...['claims', 'placed-claims'].map((name) => ({ id: 'falling-' + name, type: 'fill', source: name, 'source-layer': name, minzoom: OVERDUE_FROM, layout: off, paint: { 'fill-opacity': OPACITY } })),
];

export function createFalling({ map, ask, today, days, onCounts, onProblem }) {
  let wanted = null; // the question on the map, or null
  let shown = null; // the question whose counts the townships carry
  let carried = []; // those townships
  let onlyFree = false; // the others are drawn without colour
  const kept = new Map(); // question -> promise of its counts

  const read = (question) => {
    if (!kept.has(question)) {
      const reading = ask('/api/explorer/falling?' + question);
      kept.set(question, reading);
      reading.catch(() => kept.delete(question));
    }
    return kept.get(question);
  };

  // `stripes`: also show what of the closed ground is likely open, to a metal or not.
  async function apply({ on, list, when, free, type, tier, stripes, metal }) {
    const isClosed = list === 'closed';
    onlyFree = isClosed && free;
    const see = (id, yes) => map.setLayoutProperty(id, 'visibility', on && yes ? 'visible' : 'none');
    see('falling-near', isClosed);
    for (const id of ['falling-open', 'falling-open-partly']) see(id, isClosed && stripes);
    for (const id of ['falling-claims', 'falling-placed-claims']) see(id, !isClosed);
    if (!on) { wanted = null; see('falling-far', false); return; }
    map.setLayerZoomRange('falling-far', 0, isClosed ? CLOSED_FROM : OVERDUE_FROM);
    const now = dayOf(today);
    if (isClosed) {
      const closed = ['coalesce', ['get', type || 'day'], -99999];
      const wantedGround = ['all', ['>=', closed, when === 'all' ? -99998 : now - days[when]], ...(free ? [['==', ['get', 'ground'], 'free']] : [])];
      map.setFilter('falling-near', wantedGround);
      map.setFilter('falling-open', [...wantedGround, holdsFor(metal)]);
      map.setFilter('falling-open-partly', [...wantedGround, holdsFor(metal), ['==', ['get', 'part'], 'partly']]);
    } else {
      for (const id of ['falling-claims', 'falling-placed-claims']) {
        map.setFilter(id, ['all', ['has', 'due'], ...(type ? [['in', ['get', 'claim_type'], ['literal', type === 'site' ? ['mill site', 'tunnel site'] : [type]]]] : []), ...(tier ? [['==', ['get', 'tier'], tier]] : [])]);
        map.setPaintProperty(id, 'fill-color', ['case', ['>=', ['get', 'due'], now - 365], OVERDUE[0][0], OVERDUE[1][0]]);
      }
    }
    // Zoomed out: the best ground of the township gives the colour, and how many claims of that kind its strength.
    const [a, b, c] = ['a', 'b', 'c'].map(count);
    const strength = (n) => ['step', n, 0, 1, 0.65, 10, 0.78, 50, 0.9];
    map.setPaintProperty('falling-far', 'fill-color', isClosed ? ['case', ['>', a, 0], GROUND.free[0], ['>', b, 0], GROUND.partly[0], GROUND.claimed[0]] : OVERDUE[0][0]);
    map.setPaintProperty('falling-far', 'fill-opacity', !isClosed || free ? strength(a) : ['case', ['>', a, 0], strength(a), ['>', b, 0], strength(b), strength(c)]);

    const question = new URLSearchParams(Object.entries({ list, when: isClosed ? when : '', type, tier: isClosed ? '' : tier }).filter(([, value]) => value)).toString();
    wanted = question;
    if (shown === question) { see('falling-far', true); onCounts(await read(question)); return; }
    see('falling-far', false); // the townships still carry the counts of the question before
    onCounts(null);
    try {
      const found = await read(question);
      if (wanted !== question) return;
      // One by one: taking all off at once misses what the map has not yet applied, as while zoomed in.
      for (const id of carried) map.removeFeatureState({ source: FAR, sourceLayer: FAR, id });
      carried = found.townships.map(([id]) => id);
      for (const [id, x, y = 0, z = 0] of found.townships) map.setFeatureState({ source: FAR, sourceLayer: FAR, id }, { a: x, b: y, c: z });
      shown = question;
      map.setLayoutProperty('falling-far', 'visibility', 'visible');
      onCounts(found);
    } catch (err) {
      if (wanted === question) onProblem(err.message);
    }
  }

  // The township at a point of the screen, while the townships are what is drawn.
  const isAt = (point) => wanted !== null && map.queryRenderedFeatures(point, { layers: ['falling-far'] }).some((f) => (f.state.a ?? 0) + (onlyFree ? 0 : (f.state.b ?? 0) + (f.state.c ?? 0)) > 0);

  return { apply, isAt, opacity: OPACITY, from: (list) => (list === 'closed' ? CLOSED_FROM : OVERDUE_FROM),
    key: ({ list, free }) => (list === 'closed' ? Object.entries(GROUND).filter(([k]) => !free || k === 'free').map(([k, v]) => [...v, k]) : OVERDUE) };
}

// ------------------------------------------------------------------- report

const FIRST = 5;
const GROUND_NOW = { free: 'No active claim', partly: 'Active claims on part', claimed: SAME_QUARTER, unknown: 'Not known' };

// The closed and overdue claims of a section. `outline`: makes the button that outlines a candidate on the ground of one, or null.
export function fallingBlock({ el, tag, table, row, block, part, plural, date }, found, { outline, listedOn }) {
  const { closed, overdue } = found;
  if (closed.total + overdue.total === 0) return block('Falling open', el('p', { className: 'note' }, 'No claim here closed lately, and none is overdue.'));
  const name = (c) => el('td', {}, c.name || '(no name)', el('br'), el('span', { className: 'note' }, atBlm(el, c.serial), c.type ? ', ' + c.type : ''));
  // The first few claims, the others under a line to open.
  const listOf = (heads, list, cells) => {
    const rows = list.claims.map((c) => row(name(c), ...cells(c)));
    return [table(heads, rows.slice(0, FIRST)), rows.length <= FIRST ? null : el('details', {}, el('summary', {}, plural(rows.length - FIRST, 'more claim')), table(heads, rows.slice(FIRST))),
      list.total > rows.length ? el('p', { className: 'note' }, 'The first ' + rows.length + ' of ' + plural(list.total, 'claim') + '.') : null];
  };
  return block('Falling open',
    overdue.total === 0 ? null : part('Payment overdue, may lapse',
      ...listOf(['Claim', 'Payment was due', 'Holder'], overdue, (c) => [date(c.due),
        el('td', {}, c.holder || 'Not known', c.inferred ? tag('inferred', 'Probable owner, from claims with the same name nearby or from a name you gave. No listing names the holder yet.') : null)]),
      el('p', { className: 'note' }, 'By the state listings' + (listedOn ? ', copied ' + date(listedOn) : '') + ', which can be weeks behind a payment. The claims are still active.')),
    closed.total === 0 ? null : part('Closed lately',
      ...listOf(['Claim', 'Closed about', 'Its ground now', 'Last holder listed'], closed, (c) => [
        el('td', {}, date(c.closed), c.basis === 'seen' ? tag('seen', 'The first sync that found this claim gone from the active claims. BLM’s closed list does not hold it.') : null),
        el('td', {}, GROUND_NOW[c.ground], outline && (['free', 'partly'].includes(c.ground) || (c.ground === 'claimed' && c.open)) ? el('div', {}, outline(c)) : null), c.holder || 'Not known']),
      el('p', { className: 'note' }, 'BLM gives no closing day and no reason: the day is that of its last change to the record. ' +
        (closed.claims.some((c) => c.ground === 'claimed') ? 'BLM draws most claims as their whole quarter section, so active claims there may lie beside the closed one, not on it, and may be older. ' : '') + 'No active claim does not mean open: the rest of this report says what is likely open.')));
}
