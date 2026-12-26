// Ground to stake by 40-acre cell. Zoomed in, the townships in view that hold good sections are read one at a
// time; the first time ever the server copies their cells from BLM. Until they are in, the sections stay.

export const CELL_ZOOM = 13;
const WAIT = 600; // ms the map must rest first, so that passing over ground copies nothing
const FRESH = 5 * 60000; // after this a township is asked for again when it is in view
const RETRY = 60000;
const KEPT = 30;
const nothing = { type: 'FeatureCollection', features: [] };

const inRing = (ring, x, y) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [[ax, ay], [bx, by]] = [ring[i], ring[j]];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};
const holds = (shape, x, y) => shape.coordinates.some((rings) => inRing(rings[0], x, y) && !rings.slice(1).some((hole) => inRing(hole, x, y)));

// `wanted()`: whether the view shows cells now. `onLoaded(townships)`: these have their cells drawn. `say(text, failed)`: what the panel tells.
export function createGroundCells({ map, ask, send, commodity, wanted, onLoaded, say }) {
  const kept = new Map(); // township -> { at, approximate, cells }
  const failed = new Map(); // township -> when it may be tried again
  let timer = null;
  let running = false;
  let again = false;

  function draw() {
    map.getSource('ground-cells').setData({ type: 'FeatureCollection', features: [...kept.values()].flatMap((t) => t.cells.map((c) => {
      const properties = { approximate: c.approximate };
      for (const [code, sure] of Object.entries(c.ground)) {
        properties['w_' + code] = c.evidence[code].score;
        if (sure === 'doubt') properties['x_' + code] = true;
        if (c.staked) properties['k_' + code] = true;
      }
      for (const [code, sure] of Object.entries(c.byDeposit)) {
        properties['d_' + code] = true;
        if (sure === 'doubt') properties['e_' + code] = true;
        if (c.staked) properties['k_' + code] = true;
      }
      return { type: 'Feature', geometry: c.shape, properties };
    })) });
    onLoaded([...kept.keys()]);
  }

  async function look() {
    const b = map.getBounds();
    const { code } = commodity();
    const at = Object.entries({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }).map(([k, v]) => k + '=' + v.toFixed(5)).join('&');
    const { townships } = await ask('/api/explorer/ground-cells?' + at + '&commodity=' + encodeURIComponent(code));
    let offline = null; // what BLM's failure said, once it has failed in this look
    let problem = '';
    for (const t of townships) {
      if (again || !wanted()) return;
      const had = kept.get(t.plss);
      if (had) { kept.delete(t.plss); kept.set(t.plss, had); } // the newest end, so that it is dropped last
      if (had && Date.now() - had.at < FRESH) continue;
      const before = failed.get(t.plss);
      if (before?.until > Date.now()) { problem = before.message; continue; }
      // No use in asking BLM for the next one at once. Cells stored earlier need no BLM.
      if (offline && !had && !t.stored) continue;
      if (!had) say(t.stored ? 'Reading the 40-acre cells of ' + t.label + '.' : 'Copying the 40-acre cells of ' + t.label + ' from BLM. This happens once and takes a few seconds; until then its sections are shown.');
      try {
        const answer = await send('/api/explorer/ground-cells', 'POST', { plss: t.plss });
        failed.delete(t.plss);
        kept.set(t.plss, { ...answer, at: Date.now() });
        while (kept.size > KEPT) kept.delete(kept.keys().next().value);
        draw();
      } catch (err) {
        if (err.status === undefined) throw err; // the app itself does not answer
        problem = err.message;
        if (err.status === 424) offline = problem;
        failed.set(t.plss, { until: Date.now() + RETRY, message: problem });
      }
    }
    if (again || !wanted()) return;
    const without = townships.filter((t) => !kept.has(t.plss)).map((t) => t.label);
    if (problem) problem = (without.length > 0 ? 'Whole sections are shown for ' + without.join(', ') + ', without 40-acre cells. ' : 'The 40-acre cells could not be read again; those read earlier are shown. ') + problem;
    const pieces = townships.reduce((sum, t) => sum + (kept.get(t.plss)?.approximate ?? 0), 0);
    say(problem || (townships.length === 0 ? 'No section in view has enough evidence or a known deposit near it, and open ground, so no 40-acre cells are read here.'
      : pieces > 0 ? 'Dashed 40-acre cells are approximate: BLM has none there.' : ''), problem !== '');
  }

  async function run() {
    if (running) { again = true; return; }
    running = true;
    do {
      again = false;
      try {
        if (wanted()) await look();
      } catch (err) {
        if (!again && wanted()) say('The 40-acre cells could not be read' + (kept.size > 0 ? ' again; those read earlier are still shown. ' : ', so whole sections are shown. ') + err.message, true);
      }
    } while (again);
    running = false;
  }

  // Call it whenever the view, the commodity or the colour may have changed.
  function refresh() {
    clearTimeout(timer);
    if (!wanted()) { say(''); return; }
    timer = setTimeout(run, WAIT);
  }

  // The cell at a place, or null while none is read there.
  function find(lon, lat) {
    for (const t of kept.values()) for (const c of t.cells) if (holds(c.shape, lon, lat)) return c;
    return null;
  }

  return { refresh, find, retry: () => { failed.clear(); refresh(); } };
}

export const groundCellSource = { type: 'geojson', data: nothing, tolerance: 0.1 };
