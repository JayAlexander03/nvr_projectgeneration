// Ranked ground on the Explorer map: which open ground is drawn, and in which colour. The ranks and the room of each
// block come with the tiles (src/sync/targets.js); the least room is applied here, so it can be changed at once.

import { COLOR, rgbOf } from '/colours.js';
import { partlyPaint } from '/lands.js';

// One hue for each commodity ticked, from samples that only support (pale) to three kinds of evidence (dark).
export const HUES = [
  ['#fbe3c3', '#fdbe73', '#ee7d12', '#8f3a00'],
  ['#d3ecec', '#7fcbcb', '#1f9c9c', '#004b52'],
  ['#e6ddf1', '#bda6dc', '#8256b8', '#43157a'],
  ['#dcecd0', '#a9d18a', '#569a2e', '#1f5409'],
];
const NEAR = ['#f0d3e6', '#d996c4', '#a8488f', '#55104a']; // from 5 km to touching
export const KIND_WORDS = { rock: 'rock samples', soil: 'soil samples', sediment: 'stream sediment', concentrate: 'heavy mineral concentrates', producer: 'producers', past: 'past producers', prospect: 'prospects', occurrence: 'occurrences', plant: 'plants', unknown: 'records without a status' };

export const NOT_OPEN = 0.5; // strength of the colour below the white lines
const TOWNSHIPS = { source: 'township-target', 'source-layer': 'township-target', maxzoom: 10 };
const PIECES = { source: 'section-target', 'source-layer': 'section-target', minzoom: 10 };
const off = { visibility: 'none' };
export const targetLayers = [
  // Evidence wherever it is, with white lines through it, under the open ground.
  { id: 'township-all', type: 'fill', ...TOWNSHIPS, layout: off, paint: { 'fill-antialias': false, 'fill-opacity': NOT_OPEN } },
  { id: 'township-all-hatch', type: 'fill', ...TOWNSHIPS, layout: off, paint: { 'fill-antialias': false, 'fill-pattern': 'shut' } },
  { id: 'section-all', type: 'fill', source: 'section-evidence', 'source-layer': 'section-evidence', minzoom: 10, layout: off, paint: { 'fill-antialias': false, 'fill-opacity': NOT_OPEN } },
  { id: 'section-all-hatch', type: 'fill', source: 'section-evidence', 'source-layer': 'section-evidence', minzoom: 10, layout: off, paint: { 'fill-antialias': false, 'fill-pattern': 'shut' } },
  { id: 'township-target', type: 'fill', ...TOWNSHIPS, layout: off, paint: { 'fill-antialias': false, 'fill-opacity': 0.8 } },
  { id: 'township-second', type: 'fill', ...TOWNSHIPS, layout: off, paint: { 'fill-antialias': false } },
  { id: 'section-target', type: 'fill', ...PIECES, layout: off, paint: { 'fill-antialias': false } },
  { id: 'section-second', type: 'fill', ...PIECES, layout: off, paint: { 'fill-antialias': false } },
  { id: 'section-partly', type: 'line', ...PIECES, layout: off, paint: partlyPaint },
  ...['claims', 'placed-claims'].map((name) => ({ id: 'recent-' + name, type: 'fill', source: name, 'source-layer': name, minzoom: 10, layout: off, paint: { 'fill-color': COLOR.claim, 'fill-opacity': 0.35 } })),
];
const FILLS = [['township-target', 'township'], ['section-target', 'section']];

function stripesOf(color, { gap = 5, back = false } = {}) {
  const size = 20;
  const data = new Uint8Array(size * size * 4);
  const rgb = rgbOf(color);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if ((back ? x - y + size : x + y) % size < gap) data.set([...rgb, 235], (y * size + x) * 4);
  return { width: size, height: size, data };
}

// `asOf`: the day closeness was worked out, from which its periods count back.
export function createRanked(map, asOf) {
  HUES.forEach((hue, i) => map.addImage('second-' + i, stripesOf(hue[3]), { pixelRatio: 2 }));
  map.addImage('shut', stripesOf('#ffffff', { gap: 6, back: true }), { pixelRatio: 2 });
  const get = (key) => ['coalesce', ['get', key], 0];
  const NONE = 'rgba(0,0,0,0)';

  // The rank of a commodity where the block has room enough, or -1. `near`: only on ground so near claims entered lately, { ring, days,
  // townships }, where `townships` holds per commodity [plss_id, best rank] of those with such ground, or nothing while it is read.
  // `top`: only ground with every kind of evidence, as { commodity: the most kinds it can have }, or null.
  const lowestOf = (c, { carried, top }) => top?.[c.code] ?? (carried ? 0 : 1);
  function rankOf(level, c, { least, carried, near, top }) {
    const lowest = lowestOf(c, { carried, top });
    if (near && level === 'township') {
      const ids = (n) => (near.townships[c.code] ?? []).filter(([, rank]) => rank === n).map(([id]) => id);
      const some = [3, 2, 1, 0].filter((n) => n >= lowest).map((n) => [ids(n), n]).filter(([list]) => list.length > 0);
      return some.length === 0 ? ['literal', -1] : ['match', ['get', 'plss_id'], ...some.flat(), -1];
    }
    const isNear = near ? [['>=', get('d' + near.days), near.ring]] : [];
    if (level === 'township') return ['case', ...[3, 2, 1, 0].filter((n) => n >= lowest).flatMap((n) => [['>=', get('t_' + c.code + '_' + n), least], n]), -1];
    return ['case', ['all', ['has', 'l_' + c.code], ['>=', get('l_' + c.code), lowest], ['>=', get('r_' + c.code), least], ['in', ['get', 'holds'], ['literal', ['both', c.is_metal ? 'metal' : 'other']]], ...isNear], ['get', 'l_' + c.code], -1];
  }
  const allOf = (c, wanted) => ['case', ['all', ['has', 'a_' + c.code], ['>=', get('a_' + c.code), lowestOf(c, wanted)]], ['get', 'a_' + c.code], -1];
  // The colour of the strongest of several ranks; of two alike, the first commodity.
  const strongest = (ranks) => ['case', ...[3, 2, 1, 0].flatMap((n) => ranks.flatMap((r, i) => [['==', r, n], HUES[i][n]])), NONE];

  function closeness(level, metal, { days, least }) {
    if (level === 'township') return ['case', ...[4, 3, 2, 1].flatMap((n) => [['>=', get('t_' + (metal ? 'c' : 'm') + days + '_' + n), least], n]), -1];
    const room = metal ? get('q' + days) : ['coalesce', ['get', 'qn' + days], get('q' + days)];
    return ['case', ['all', ['>=', get('c' + days), 1], ['>=', room, least], ['in', ['get', 'holds'], ['literal', ['both', metal ? 'metal' : 'other']]]], ['get', 'c' + days], -1];
  }

  // `faint`: under the cells of an outline.
  function apply({ on, commodities, rank, days, least, carried, shut, near = null, top = null, faint = false }) {
    const strength = faint ? 0.6 : 1;
    const close = rank === 'close';
    const show = (id, yes) => map.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none');
    const any = on && (close || commodities.length > 0);
    for (const { id } of targetLayers) show(id, false);
    if (!any) return;
    let drawn;
    for (const [id, level] of FILLS) {
      const ranks = close ? [closeness(level, commodities[0]?.is_metal ?? true, { days, least })] : commodities.map((c) => rankOf(level, c, { least, carried, near, top }));
      const isShown = ['any', ...ranks.map((r) => ['>=', r, 0])];
      map.setFilter(id, isShown);
      map.setPaintProperty(id, 'fill-color', close ? ['match', ranks[0], 4, NEAR[3], 3, NEAR[2], 2, NEAR[1], 1, NEAR[0], NONE] : strongest(ranks));
      show(id, true);
      if (level === 'section') {
        drawn = isShown;
        // Over the evidence on closed ground, open ground is solid.
        const full = !close && shut ? 1 : close ? ['case', ['==', get('s' + days), 1], 0.9, 0.65] : 0.8;
        map.setPaintProperty(id, 'fill-opacity', ['*', strength, ['case', ['==', ['get', 'part'], 'partly'], !close && shut ? 0.85 : 0.45, full]]);
      } else map.setPaintProperty(id, 'fill-opacity', 0.8 * strength);
      if (close || ranks.length < 2) continue;
      // One number per commodity, by rank and then by order: the second is the one with a single better.
      const order = ranks.map((r, i) => ['+', ['*', r, 10], ranks.length - i]);
      const second = order.map((o, j) => ['all', ['>=', ranks[j], 0], ['==', ['+', ...order.flatMap((p, i) => (i === j ? [] : [['case', ['>', p, o], 1, 0]])), 0], 1]]);
      const over = id.replace('target', 'second');
      map.setFilter(over, ['any', ...second]);
      map.setPaintProperty(over, 'fill-pattern', ['case', ...second.flatMap((is, j) => [is, 'second-' + j]), 'second-0']);
      show(over, true);
    }
    map.setFilter('section-partly', ['all', ['==', ['get', 'part'], 'partly'], drawn]);
    show('section-partly', true);
    if (!close && shut) {
      const ranks = commodities.map((c) => allOf(c, { carried, top }));
      for (const id of ['township-all', 'section-all']) {
        const found = ['any', ...ranks.map((r) => ['>=', r, 0])];
        // A township whose own block is drawn needs no second colour below it.
        const filter = id === 'township-all' ? ['all', found, ['!', ['any', ...commodities.map((c) => ['>=', rankOf('township', c, { least, carried, top }), 0])]]] : found;
        for (const layer of [id, id + '-hatch']) { map.setFilter(layer, filter); show(layer, true); }
        map.setPaintProperty(id, 'fill-color', strongest(ranks));
      }
    }
    // The claims that make it near are drawn with it.
    if (close || near) {
      const since = Math.floor((asOf ? Date.parse(asOf + 'T00:00:00Z') : Date.now()) / 86400000) - days;
      for (const id of ['recent-claims', 'recent-placed-claims']) { map.setFilter(id, ['>=', get('entered'), since]); show(id, true); }
    }
  }

  return { apply, near: NEAR, isAt: (point) => map.queryRenderedFeatures(point, { layers: ['township-target', 'township-all'] }).length > 0 };
}
