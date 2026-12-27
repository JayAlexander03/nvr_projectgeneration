// Outlining a candidate on the Explorer map: 40-acre cells are picked with a
// click, or a section at a time, then saved for the commodity on show.

import { platDoubt } from '/plat.js';

// What the map and the key show for each state of a cell. The last two cannot be picked.
const STATES = {
  free: ['#1a7f37', 'Free: open land, no closure, no active claim'],
  partly: ['#c2600a', 'Free in part: a closure covers some of it'],
  split: ['#00798c', 'Private land over federal minerals: possible, under special rules'],
  private: ['#8d8d8d', 'Private: possible, not recommended'],
  part_claimed: ['#b58900', 'Partly claimed: claims lie somewhere in its quarter section'],
  claimed: ['#0b4f9e', 'Claimed: cannot be picked'],
  closed: ['#5c1a12', 'Closed to this commodity: cannot be picked'],
};
const PICKABLE = ['free', 'partly', 'split', 'private', 'part_claimed'];
const SPLIT = 'Private land over federal minerals: never counted as likely open. On old stock-raising homesteads a notice to BLM and to the surface owner comes first; check the patent.';
const PICKED = '#ffd400';
const ZOOM = 11; // closer than this a click picks; further out it could hit any of several cells

export const cellLayers = [
  { id: 'cells-fill', type: 'fill', source: 'cells', paint: {
    'fill-color': ['match', ['get', 'state'], ...Object.entries(STATES).flatMap(([key, [color]]) => [key, color]), '#000000'],
    'fill-opacity': ['match', ['get', 'state'], 'free', 0.16, 'partly', 0.25, 'split', 0.35, 'private', 0.35, 0.45] } },
  { id: 'cells-picked', type: 'fill', source: 'cells', paint: {
    'fill-color': PICKED, 'fill-opacity': ['case', ['boolean', ['feature-state', 'picked'], false], 0.65, 0] } },
  { id: 'cells-line', type: 'line', source: 'cells', paint: { 'line-color': '#1c2018', 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.3, 14, 1] } },
];

export function createOutline({ map, el, ask, send, commodity, isRanked, setCommodity, refusal, onMode, onSaved }) {
  const $ = (id) => document.getElementById(id);
  const count = (n) => new Intl.NumberFormat('en-US').format(n);
  const plural = (n, one, many = one + 's') => count(n) + ' ' + (n === 1 ? one : many);
  const townships = new Map();
  const cells = new Map();
  const picked = new Set();
  let active = false;
  let editing = null; // the candidate whose outline is changed, or null for a new one
  let dirty = false;
  let busy = false;
  let saving = false; // a save cannot be called back, so it cannot be cancelled either
  let cancelAsked = false;
  let turn = 0; // an answer that comes after the mode was left is dropped

  const stateOf = (c) => (commodity().is_metal ? c.metal : c.nonMetal);
  const sectionName = (c) => { const s = c.sectionRow; if (!s) return 'the township, which has no sections'; return /^\d+$/.test(s.label || '') ? 'section ' + Number(s.label) : 'section ' + (s.label || c.section.slice(-3)); };
  const say = (text, bad = false) => { $('outline-say').textContent = text; $('outline-say').className = 'said' + (bad ? ' bad' : ''); };
  // Why the commodity on show cannot be outlined, or ''. A saved candidate may keep its own.
  const refused = () => (editing?.commodity === commodity().code ? '' : refusal());
  // Counted as open, though a withdrawal may close it to this commodity.
  const mayClose = (x) => { const c = commodity(); return x.plat >= 0.01 || (platDoubt('closes_nonmetallic', { isMetal: c.is_metal, metalsDoubt: c.metals_doubt }) && x.platNonMetal >= 0.01); };
  const list = () => [...picked].map((id) => cells.get(id));
  const stuck = () => list().filter((c) => !PICKABLE.includes(stateOf(c)));

  function draw() {
    map.getSource('cells').setData({ type: 'FeatureCollection', features: !active ? [] : [...cells.values()].map((c) => ({
      type: 'Feature', geometry: c.shape, properties: { id: c.id, state: stateOf(c) } })) });
    for (const id of cells.keys()) map.setFeatureState({ source: 'cells', id }, { picked: active && picked.has(id) });
    drawPanel();
  }

  function pick(id, on) {
    if (on) picked.add(id); else picked.delete(id);
    dirty = true;
    cancelAsked = false;
    map.setFeatureState({ source: 'cells', id }, { picked: on });
  }

  function drawPanel() {
    const c = commodity();
    const chosen = list();
    const acres = chosen.reduce((sum, x) => sum + x.acres, 0);
    const mean = (value) => chosen.reduce((sum, x) => sum + x.acres * value(x), 0) / acres;
    $('outline-title').textContent = (editing ? 'Change ' + editing.name : 'New candidate') + ', ' + c.name.toLowerCase();
    if (refused()) $('outline-sum').textContent = refused() + ' Pick another commodity to go on.';
    else if (chosen.length === 0) $('outline-sum').textContent = 'No cell picked yet.';
    else {
      const open = Math.round(100 * mean((x) => (c.is_metal ? x.availMetal : x.availNonMetal)));
      const kinds = Math.max(...chosen.map((x) => x.sectionRow?.evidence?.[c.code] ?? -1));
      const room = Math.floor((acres * mean((x) => (c.is_metal ? x.availMetal : x.availNonMetal))) / 20.66);
      const notes = c.holding_note ? [c.holding_note] : [];
      const beside = chosen.filter((x) => stateOf(x) === 'part_claimed').length;
      if (beside > 0) notes.push(plural(beside, 'cell is', 'cells are') + ' partly claimed: BLM names only the quarter section of the claims, so check the county records before staking.');
      if (chosen.some((x) => x.private >= 0.01)) notes.push('Includes private land: possible, not recommended.');
      if (chosen.some((x) => x.split >= 0.01)) notes.push('Includes private land over federal minerals: special rules apply, and it is not counted as likely open.');
      if (chosen.some((x) => x.unshown >= 0.1)) notes.push('Includes federal land where the mineral map shows no federal minerals open to claims: check the Master Title Plat.');
      if (c.metals_doubt && chosen.some((x) => x.metalsOnly >= 0.01)) notes.push('Includes ground closed except to metals. ' + c.metals_doubt);
      if (chosen.some(mayClose)) notes.push('Includes ground that may not be open to claims: check the Master Title Plat. A claim there could be void.');
      if (chosen.some((x) => stateOf(x) === 'partly')) notes.push('Includes cells that are closed in part.');
      if (chosen.some((x) => x.study >= 0.01)) notes.push('Inside a Wilderness Study Area: open, with stricter surface rules.');
      if (chosen.some((x) => x.approximate)) notes.push('Includes approximate cells: BLM has no 40-acre cells there.');
      $('outline-sum').textContent = plural(chosen.length, 'cell') + ', ' + count(Math.round(acres)) + ' acres, ' + open + '% likely open.' +
        ' Room for about ' + plural(room, 'claim') + '. ' + (!isRanked() ? 'Not ranked yet.' : kinds > 0 ? kinds + ' of 3 kinds of evidence at best.' : kinds === 0 ? 'Only samples that count as support.' : 'No evidence that counts nearby.') + (notes.length ? ' ' + notes.join(' ') : '');
    }
    const bad = stuck().length;
    $('outline-fix').hidden = bad === 0;
    $('outline-fix').textContent = 'Take out the ' + (bad === 1 ? 'cell' : count(bad) + ' cells') + ' that cannot be picked';
    $('outline-save').disabled = busy || chosen.length === 0 || bad > 0 || Boolean(refused());
    $('outline-save').textContent = editing ? 'Save the outline' : 'Save candidate';
    $('outline-clear').disabled = busy || chosen.length === 0;
    $('outline-cancel').disabled = saving;
    $('outline-load').disabled = busy;
    const select = $('outline-section');
    const before = select.value;
    select.replaceChildren(...[...townships.values()].flatMap((t) => t.sections.map((s) => el('option', { value: s.id }, t.label + ', ' + (/^\d+$/.test(s.label || '') ? 'section ' + Number(s.label) : s.label || s.id)))));
    if ([...select.options].some((o) => o.value === before)) select.value = before;
    $('outline-add').disabled = $('outline-drop').disabled = busy || select.options.length === 0;
  }

  function setBusy(on) {
    busy = on;
    $('outline-box').setAttribute('aria-busy', String(on));
    drawPanel();
  }

  // Loads the cells of the townships at a place, under a closed claim or of a candidate.
  async function load(what, opening) {
    const mine = turn;
    setBusy(true);
    say('Reading the 40-acre cells. The first time in a township they are copied from BLM, which takes a few seconds.');
    try {
      const answer = await send('/api/cells', 'POST', what);
      if (mine !== turn) return null;
      for (const t of answer.townships) {
        townships.set(t.plss, t);
        const sections = new Map(t.sections.map((s) => [s.id, s]));
        for (const c of t.cells) cells.set(c.id, { ...c, sectionRow: sections.get(c.section) });
      }
      const names = answer.townships.map((t) => t.label + ', ' + t.state).join(' and ');
      const pieces = answer.townships.reduce((sum, t) => sum + t.approximate, 0);
      say((answer.townships.some((t) => t.copied) ? 'Copied from BLM and kept: ' : 'Ready: ') + names + '. Click a cell to pick it, click again to take it out.' +
        (pieces > 0 ? ' ' + plural(pieces, 'cell is', 'cells are') + ' approximate, where BLM has none.' : ''));
      if (opening) opening(answer);
      return answer;
    } catch (err) {
      if (mine === turn) say(err.message, true);
      return null;
    } finally {
      if (mine === turn) { busy = false; $('outline-box').setAttribute('aria-busy', 'false'); draw(); }
    }
  }

  function fit(ids, fallback) {
    const points = ids.map((id) => cells.get(id)).filter(Boolean).flatMap((c) => c.shape.coordinates.flat(2));
    const box = points.length > 0
      ? [[Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1]))], [Math.max(...points.map((p) => p[0])), Math.max(...points.map((p) => p[1]))]]
      : [[fallback.west, fallback.south], [fallback.east, fallback.north]];
    map.fitBounds(box, { padding: 70, maxZoom: 14, animate: false });
  }

  function enter() {
    turn += 1;
    active = true;
    dirty = cancelAsked = busy = saving = false;
    editing = null;
    townships.clear(); cells.clear(); picked.clear();
    $('outline-start').hidden = true;
    $('outline-saved').hidden = true;
    $('outline-box').hidden = false;
    $('outline-name').value = '';
    $('outline-name-box').hidden = false;
    onMode(true);
    draw();
    $('outline-title').focus({ preventScroll: false });
  }

  function leave() {
    turn += 1;
    active = dirty = busy = saving = false;
    editing = null;
    for (const id of cells.keys()) map.removeFeatureState({ source: 'cells', id });
    townships.clear(); cells.clear(); picked.clear();
    $('outline-box').hidden = true;
    $('outline-start').hidden = false;
    onMode(false);
    map.getSource('cells').setData({ type: 'FeatureCollection', features: [] });
  }

  // A new outline where the map is.
  function startHere() {
    if (refusal()) { sayOutside(refusal()); return; }
    enter();
    loadMiddle();
  }

  // Without a mouse this is the way to load a township, also a second one.
  function loadMiddle() {
    const { lng, lat } = map.getCenter();
    if (map.getZoom() >= ZOOM) load({ lon: lng, lat });
    else say('Zoom in to the ground you want, then click it, or load the cells at the middle of the map.');
  }

  // A new outline on the ground of a closed claim.
  async function startOnClosed(serial) {
    if (refusal()) { sayOutside(refusal()); return; }
    enter();
    await load({ closed: serial }, (answer) => {
      const free = answer.picked.filter((id) => cells.has(id) && PICKABLE.includes(stateOf(cells.get(id))));
      free.forEach((id) => pick(id, true));
      dirty = false;
      $('outline-name').value = (answer.name ?? '').slice(0, 120);
      fit(answer.picked, answer.townships[0]);
      say((free.length === 0 ? 'No cell under ' : plural(free.length, 'cell') + ' picked on ') + 'the ground BLM mapped for closed claim ' + serial + (free.length === 0 ? ' can be picked.' : '.') +
        (free.length > 0 && answer.picked.length > free.length ? ' ' + plural(answer.picked.length - free.length, 'other') + ' there cannot be picked.' : '') +
        (answer.small ? ' The claim covers less than half of any cell; the one it covers most is shown.' : '') + ' Change the outline as you like, then save it.');
    });
  }

  function sayOutside(message) {
    $('outline-saved').textContent = message;
    $('outline-saved').hidden = false;
  }

  function giveUp(message) {
    leave();
    sayOutside(message);
  }

  // The outline of a saved candidate.
  async function change(id) {
    enter();
    let c;
    const mine = turn;
    // No click counts until its own cells are in: a save before that would replace the outline.
    setBusy(true);
    say('Reading the candidate.');
    try {
      c = await ask('/api/candidates/' + id);
    } catch (err) {
      if (mine === turn) giveUp(err.message);
      return;
    }
    if (mine !== turn) return;
    // The pane shows whose outline it is while it loads; without its cells a save would replace the outline.
    editing = { id: c.id, name: c.name, commodity: c.commodity };
    $('outline-name-box').hidden = true;
    setCommodity(c.commodity);
    const answered = await load({ candidate: c.id }, (answer) => {
      answer.picked.forEach((cell) => pick(cell, true));
      dirty = false;
      fit(answer.picked, answer.townships[0]);
      if (stuck().length > 0) say('Some of its cells are now claimed or closed. They must come out before the outline can be saved.', true);
    });
    if (answered || mine !== turn) return;
    giveUp('The outline of ' + c.name + ' could not be opened. ' + $('outline-say').textContent);
  }

  function click(event) {
    if (busy) return;
    if (map.getZoom() < ZOOM) {
      map.easeTo({ center: event.lngLat, zoom: 12 });
      load({ lon: event.lngLat.lng, lat: event.lngLat.lat });
      return;
    }
    const hit = map.queryRenderedFeatures(event.point, { layers: ['cells-fill'] })[0];
    if (!hit) { load({ lon: event.lngLat.lng, lat: event.lngLat.lat }); return; }
    const c = cells.get(hit.properties.id);
    const name = c.label + ' of ' + sectionName(c);
    if (picked.has(c.id)) { pick(c.id, false); say('Taken out: ' + name + '.'); } else {
      const state = stateOf(c);
      if (state === 'claimed') { say(name + ' cannot be picked: ' + (c.claims > 0 ? plural(c.claims, 'active claim leaves', 'active claims leave') + ' no room in it, or its true outline crosses it.' : 'an active claim covers it.'), true); return; }
      if (state === 'closed') { say(name + ' cannot be picked: ' + why(c) + '.', true); return; }
      pick(c.id, true);
      say('Picked: ' + name + ', ' + Math.round(c.acres) + ' acres.' + (state === 'part_claimed' ? ' Partly claimed: ' + plural(c.claims, 'active claim lies', 'active claims lie') + ' somewhere in its quarter section and take up about ' + Math.round(100 * c.used) + '% of it. Check the county records.' : state === 'split' ? ' ' + SPLIT : state === 'private' ? ' Private land: possible, not recommended.' : state === 'partly' ? ' ' + why(c)[0].toUpperCase() + why(c).slice(1) + '.' : '') + (mayClose(c) ? ' It may not be open to claims: check the Master Title Plat.' : ''));
    }
    drawPanel();
  }

  function why(c) {
    const percent = (n) => (n >= 0.995 ? 'all' : Math.max(1, Math.round(n * 100)) + '%') + ' of it is ';
    const other = 1 - c.open - c.private;
    const parts = [[c.designation, 'in a designation that closes land'], [c.withdrawn, 'withdrawn'], [commodity().is_metal ? 0 : c.nonmetal, 'closed except to metals'], [other, 'under another manager or none on record']]
      .filter(([n]) => n >= 0.01).map(([n, text]) => percent(n) + text);
    return parts.join(', ') || 'it is closed';
  }

  function wholeSection(on) {
    const id = $('outline-section').value;
    const here = [...cells.values()].filter((c) => c.section === id);
    const able = here.filter((c) => (on ? PICKABLE.includes(stateOf(c)) && !picked.has(c.id) : picked.has(c.id)));
    able.forEach((c) => pick(c.id, on));
    const left = on ? here.filter((c) => !PICKABLE.includes(stateOf(c))).length : 0;
    say(plural(able.length, 'cell') + (on ? ' picked.' : ' taken out.') + (left > 0 ? ' ' + plural(left, 'cell') + ' of the section cannot be picked.' : ''));
    if (on && here.length > 0) {
      const box = map.getBounds();
      if (!here.some((c) => box.contains(c.shape.coordinates[0][0][0]))) fit(here.map((c) => c.id));
    }
    drawPanel();
  }

  async function save(event) {
    event.preventDefault();
    if (busy || picked.size === 0 || refused()) return;
    const name = $('outline-name').value.trim();
    if (!editing && !name) { say('Give the candidate a name.', true); $('outline-name').focus(); return; }
    const mine = turn;
    saving = true;
    setBusy(true);
    say('Saving.');
    try {
      const body = { cells: [...picked], commodity: commodity().code, ...(editing ? {} : { name }) };
      const done = editing ? await send('/api/candidates/' + editing.id, 'PUT', body) : await send('/api/candidates', 'POST', body);
      const saved = editing ? editing.name : name;
      if (mine !== turn) return;
      leave();
      $('outline-saved').replaceChildren('Saved: ', el('a', { href: '/candidates.html?id=' + done.id }, saved), '.');
      $('outline-saved').hidden = false;
      $('outline-start').focus();
      onSaved();
    } catch (err) {
      if (mine !== turn) return;
      // The land changed since the cells were read.
      for (const { id, state } of err.cells ?? []) {
        const c = cells.get(id);
        if (!c) continue;
        if (state === 'claimed') c.metal = c.nonMetal = state;
        else c[commodity().is_metal ? 'metal' : 'nonMetal'] = state;
      }
      saving = false;
      setBusy(false);
      draw();
      say(err.message, true);
    }
  }

  $('outline-key').replaceChildren(...[[PICKED, 'Picked'], ...Object.values(STATES)].map(([color, text]) => {
    const swatch = el('span', { className: 'swatch' });
    swatch.style.background = color;
    return el('li', {}, swatch, text);
  }));
  $('outline-start').addEventListener('click', startHere);
  $('outline-form').addEventListener('submit', save);
  $('outline-load').addEventListener('click', loadMiddle);
  $('outline-add').addEventListener('click', () => wholeSection(true));
  $('outline-drop').addEventListener('click', () => wholeSection(false));
  $('outline-fix').addEventListener('click', () => { const bad = stuck(); bad.forEach((c) => pick(c.id, false)); say(plural(bad.length, 'cell') + ' taken out.'); drawPanel(); });
  $('outline-clear').addEventListener('click', () => { [...picked].forEach((id) => pick(id, false)); say('All cells taken out.'); drawPanel(); });
  $('outline-cancel').addEventListener('click', () => {
    if (dirty && picked.size > 0 && !cancelAsked) { cancelAsked = true; say('This outline is not saved. Press Cancel again to drop it.', true); return; }
    leave();
    $('outline-start').focus();
  });
  window.addEventListener('beforeunload', (event) => { if (active && dirty && picked.size > 0) event.preventDefault(); });

  return { get active() { return active; }, click, startOnClosed, startHere, change, redraw: () => { if (active) draw(); } };
}
