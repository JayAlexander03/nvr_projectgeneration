// The geochemical samples of the USGS as dots on the Explorer, and their part of the report. The tiles come
// from src/samples.js. The shape says what was sampled, the colour where it stands among samples of its kind and method.

import { COLOR, rgbOf } from '/colours.js';

const INK = rgbOf(COLOR.ink);
export const CLASSES = [[95, '#cf0a2c', 'Highest 5%'], [90, '#ff7a00', 'Highest 10%'], [50, '#ffd23f', 'Upper half'], [0, '#e4e0d4', 'Lower half, or not found'], [-1, null, 'Nothing found, but by a crude method: says little']];
export const MEDIA = [['rock', 'Rock'], ['soil', 'Soil'], ['sediment', 'Stream sediment']];
const ROLES = { evidence: 'counts as evidence', support: 'support only', off: 'not counted' };
const NEAR_FROM = 10; // from this zoom every sample is drawn

// Whether a point, from -1 to 1 each way, lies in the shape grown by `more`: a triangle, a circle, a flat ellipse.
const inside = {
  rock: (x, y, more) => y <= 0.7 + more && Math.abs(x) * 1.75 - y <= 0.8 + more * 2,
  soil: (x, y, more) => Math.hypot(x, y) <= 0.6 + more,
  sediment: (x, y, more) => Math.hypot(x / (0.84 + more), y / (0.5 + more)) <= 1,
};
function icon(medium, hex, size = 32) {
  const fill = hex === null ? null : rgbOf(hex);
  const data = new Uint8ClampedArray(size * size * 4);
  const FINE = 4; // looks per pixel each way, for a smooth edge
  for (let py = 0; py < size; py += 1) for (let px = 0; px < size; px += 1) {
    const sum = [0, 0, 0, 0];
    for (let i = 0; i < FINE * FINE; i += 1) {
      const x = ((px + ((i % FINE) + 0.5) / FINE) / size) * 2 - 1;
      const y = ((py + (Math.floor(i / FINE) + 0.5) / FINE) / size) * 2 - 1;
      const colour = inside[medium](x, y, -0.12) ? (fill ?? [255, 255, 255]) : inside[medium](x, y, 0) ? INK : inside[medium](x, y, 0.1) ? [255, 255, 255] : null;
      if (colour) { colour.forEach((v, k) => { sum[k] += v; }); sum[3] += 1; }
    }
    if (sum[3] > 0) data.set([sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3], (255 * sum[3]) / (FINE * FINE)], (py * size + px) * 4);
  }
  return { width: size, height: size, data: new Uint8Array(data.buffer) };
}

export const sampleLayers = [{ id: 'samples', type: 'symbol', source: 'samples', 'source-layer': 'samples', layout: {
  visibility: 'none', 'icon-allow-overlap': true, 'icon-ignore-placement': true } }];

export function createSamples(map) {
  for (const [medium] of MEDIA) CLASSES.forEach(([from, hex]) => map.addImage('sample-' + medium + '-' + from, icon(medium, hex), { pixelRatio: 2 }));

  function apply({ code, media }) {
    const place = ['coalesce', ['get', 'r_' + code], -1];
    map.setFilter('samples', ['all', ['has', 'r_' + code], ['in', ['get', 'medium'], ['literal', media]]]);
  const [low, ...rest] = [...CLASSES].reverse().map(([from]) => from);
    map.setLayoutProperty('samples', 'icon-image', ['concat', 'sample-', ['get', 'medium'], '-', ['step', place, String(low), ...rest.flatMap((from) => [from, String(from)])]]);
    map.setLayoutProperty('samples', 'symbol-sort-key', place); // the strongest on top
    // The lower half stays small, so that a much sampled valley does not hide what lies below.
    const size = (least, most) => ['step', place, least * 0.75, 0, least, 50, most];
    map.setLayoutProperty('samples', 'icon-size', ['interpolate', ['linear'], ['zoom'], 3, 0.4, 7, 0.55, 9.99, 0.7, 10, size(0.35, 0.7), 12, size(0.5, 0.9), 15, size(0.8, 1.3)]);
  }

  // The dot at a point of the screen, the nearest first: a finger or a mouse is allowed a little beside it.
  function pick({ x, y }) {
    const found = map.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], { layers: ['samples'] })
      .map((f) => ({ id: f.properties.id, at: f.geometry.coordinates, place: f.layer.layout?.['symbol-sort-key'] ?? 0 }));
    const away = (f) => { const p = map.project(f.at); return Math.hypot(p.x - x, p.y - y); };
    return found.sort((a, b) => Math.round(away(a)) - Math.round(away(b)))[0] ?? null;
  }
  return { apply, pick };
}

// The key in the panel: the colours, and a tick for each kind of sample with what the Rules page makes of it.
export function drawKey({ el }, { box, media, roles, zoom, reason, isReady, outlining }) {
  const canvas = (medium, hex) => {
    const { width, height, data } = icon(medium, hex);
    const node = el('canvas', { width, height, className: 'sample-icon', 'aria-hidden': 'true' });
    node.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
    return node;
  };
  for (const [medium, text] of MEDIA) {
    const label = box.querySelector('[data-medium="' + medium + '"]').closest('label');
    if (!label.querySelector('canvas')) label.append(canvas(medium, '#ffd23f'), el('span', {}));
    label.querySelector('input').checked = media.includes(medium);
    label.querySelector('span').textContent = text + ': ' + ROLES[roles[medium]];
  }
  const far = zoom < NEAR_FROM;
  box.querySelector('.sample-classes').replaceChildren(...(!isReady || reason ? [] : CLASSES.filter(([from]) => !far || from >= 90).map(([, hex, text]) => el('li', {}, canvas('soil', hex), text))));
  box.querySelector('.sample-note').textContent = !isReady ? 'Not worked out yet: run a sync from Data health.' : reason ? reason
    : (media.length === 0 ? 'Tick at least one kind. ' : far ? 'From zoom ' + NEAR_FROM + ' every sample; here only the highest 10%, one dot for several. ' : outlining ? '' : 'Click a dot for what it is. ')
      + 'Compared with samples of the same kind and method in all the states. No dot can mean no sample.';
}

const kindName = (medium) => MEDIA.find(([m]) => m === medium)[1];
const year = (text) => /^(1[89]|20)\d\d/.exec(text ?? '')?.[0] ?? null;
const ELEMENTS = { au: 'Au', ag: 'Ag', cu: 'Cu', la: 'La', ce: 'Ce', y: 'Y', f: 'F' };
const amount = (v) => {
  const n = Math.abs(v.ppm);
  return (v.ppm < 0 ? 'less than ' : v.more ? 'more than ' : '') + (n >= 100 ? Math.round(n).toLocaleString('en-US') : String(Number(n.toPrecision(3)))) + ' ppm';
};
// A sample in which nothing was found is not known to beat any other; of rare earths, one or two of three may be missing.
function higherThan({ place, values }) {
  if (place < 0) return 'not found';
  if (values.length === 0 && place < 50) return 'lower half';
  const missing = values.filter((v) => v.ppm < 0).length;
  return values.length > 0 && missing === values.length ? 'not found' : (missing > 0 ? 'about ' : '') + place + '%';
}

// The samples of a report: how many of each kind, then the strongest, the one clicked first.
export function sampleBlock({ el, tag, table, row, num, plural, block }, { near, km, evidenceKm, hereWord = 'here', what, roles, figure, about }) {
  const n = (text) => ({ text, n: true });
  if (!near) return block('Geochemistry', el('p', { className: 'note' }, 'No sample with a usable value of ' + what + ' here or within ' + km + ' km.'), figure ? el('p', {}, figure) : null, about ? el('p', { className: 'note' }, about) : null);
  const more = near.total - near.strongest.length;
  const crude = near.kinds.reduce((sum, k) => sum + k.crude, 0);
  const kept = near.strongest.some((s) => s.values.length > 0);
  return block('Geochemistry',
    table(['Within ' + km + ' km', n('Samples'), n('Upper half'), n('Highest 10%'), n('Highest 5%')], near.kinds.map((k) => row(
      el('td', {}, kindName(k.medium), el('span', { className: 'note' }, ' ' + ROLES[roles[k.medium]])), ...[k.samples, k.half, k.tenth, k.twentieth].map((x) => num(x === 0 ? '–' : x.toLocaleString('en-US')))))),
    table([near.strongest.some((s) => s.clicked) ? 'Clicked, then the strongest' : more > 0 ? 'The strongest' : 'Sample', ...(kept ? ['Value'] : []), n('Higher than'), n('Distance')], near.strongest.map((s) => row(
      el('td', {}, kindName(s.medium), year(s.collected) ? el('span', { className: 'note' }, ' ' + year(s.collected)) : null, s.clicked ? tag('clicked', 'The dot you clicked') : null),
      ...(kept ? [s.values.map((v) => (s.values.length > 1 ? ELEMENTS[v.element] + ' ' : '') + amount(v)).join(', ')] : []),
      num(higherThan(s)), num(s.km < 0.05 ? hereWord : s.km.toFixed(1) + ' km')))),
    el('p', { className: 'note' }, 'Evidence is only what lies in the upper half and within ' + evidenceKm + ' km. ' + (more > 0 ? plural(more, 'more sample') + ' in reach. ' : '') + (crude > 0 ? 'In ' + crude.toLocaleString('en-US') + ' of all these a crude method found nothing, which says little. ' : '')
      + 'USGS samples, each compared with those of the same kind and method in all the states. Stream sediment is mostly of the 1970s and 1980s; for most rock and soil no date is given.' + (kept ? '' : ' Of ' + what + ' only the place is kept, not the value.')
      + ' Rock was often picked where ore was already seen.'),
    figure ? el('p', {}, figure) : null, about ? el('p', { className: 'note' }, about) : null);
}
