// Outlining a candidate on the Explorer map: 40-acre cells are picked with a
// click, or a section at a time, then saved for the commodity on show.

import { platDoubt, mayCloseTo } from '/plat.js';
import { HUES } from '/ranked.js';
import { COLOR, onPaper } from '/colours.js';
import { kindsText, kindsUpTo, platLine } from '/answer.js';

// What the map and the key show for each state of a cell. The last two cannot be picked. No orange or brown: the evidence
// shows through from below in those, and a free cell has no tint, so that its colour stays true. The number is the opacity.
const STATES = {
  free: ['#ffffff', 'No tint, free: likely open, under no active claim', 0],
  partly: ['#7d4fb0', 'Free in part: a closure covers some of it', 0.3],
  split: [COLOR.mineral, 'Private land over federal minerals: possible, under special rules', 0.35],
  private: ['#8d8d8d', 'Private: possible, not recommended', 0.35],
  part_claimed: ['#d0489f', 'Partly claimed: claims lie somewhere in its quarter section', 0.4],
  claimed: [COLOR.claim, 'Claimed: cannot be picked', 0.45],
  closed: ['#2b2b2b', 'Closed to this commodity: cannot be picked', 0.5],
};
const PICKABLE = ['free', 'partly', 'split', 'private', 'part_claimed'];
const SPLIT = 'Private land over federal minerals: never counted as likely open. On old stock-raising homesteads a notice to BLM and to the surface owner comes first; check the patent.';
const PICKED = '#ffd400';
const ZOOM = 11; // closer than this a click picks; further out it could hit any of several cells

export const cellLayers = [
  { id: 'cells-fill', type: 'fill', source: 'cells', paint: {
    'fill-color': ['match', ['get', 'state'], ...Object.entries(STATES).flatMap(([key, [color]]) => [key, color]), '#000000'],
    'fill-opacity': ['match', ['get', 'state'], ...Object.entries(STATES).flatMap(([key, [, , opacity]]) => [key, opacity]), 0.45] } },
  { id: 'cells-picked', type: 'fill', source: 'cells', paint: {
    'fill-color': PICKED, 'fill-opacity': ['case', ['boolean', ['feature-state', 'picked'], false], 0.55, 0] } },
  { id: 'cells-line', type: 'line', source: 'cells', paint: { 'line-color': COLOR.ink, 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.3, 14, 1] } },
];

export function createOutline({ map, el, ask, send, commodity, isRanked, isNearOnly, mostKinds, weakText, setCommodity, refusal, sectionShown, onMode, onSaved }) {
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
  let isNamed = false; // by hand, or after a closed claim: else the name follows what is picked
  let begun = null; // the section, or the quarter of it, the outline began on
  let turn = 0; // an answer that comes after the mode was left is dropped

  const stateOf = (c) => (commodity().is_metal ? c.metal : c.nonMetal);
  const sectionName = (c) => { const s = c.sectionRow; if (!s) return 'the township, which has no sections'; return /^\d+$/.test(s.label || '') ? 'section ' + Number(s.label) : /square \d+$/.test(s.label || '') ? s.label : 'section ' + (s.label || c.section.slice(-3)); };
  const say = (text, bad = false) => { $('outline-say').textContent = text; $('outline-say').className = 'said' + (bad ? ' bad' : ''); };
  // Why the commodity on show cannot be outlined, or ''. A saved candidate may keep its own.
  const refused = () => (editing?.commodity === commodity().code ? '' : refusal());
  // Counted as open, though a withdrawal may close it to this commodity.
  const mayClose = (x) => { const c = commodity(); const of = { isMetal: c.is_metal, metalsDoubt: c.metals_doubt }; return x.plat >= 0.01 || (platDoubt('closes_nonmetallic', of) && x.platNonMetal >= 0.01) || x.unmapped.some((w) => platDoubt(w.plat_effect, of)); };
  // Withdrawals BLM draws nowhere that name the section of the cell.
  const unmappedOn = (x) => x.unmapped.filter((w) => mayCloseTo(w, { isMetal: commodity().is_metal, metalsDoubt: commodity().metals_doubt }));
  // What is known near the section of a cell.
  const evidenceNear = (c) => { const kinds = c.sectionRow?.evidence?.[commodity().code]; return !isRanked() ? '' : ' ' + (kinds > 0 ? kindsText(kinds, mostKinds()) + ' there.' : kinds === 0 ? weakText().replace(/^o/, 'O') + ' there.' : 'No evidence that counts there.'); };
  const list = () => [...picked].map((id) => cells.get(id));
  // The name of what is picked: 'T33N R53E sec. 31 and 32'. The section it began on leads where there are many.
  function nameOf(chosen) {
    const grounds = new Map();
    for (const c of chosen) if (!grounds.has(c.section)) grounds.set(c.section, { id: c.section, township: c.township, label: c.sectionRow?.label ?? null });
    const called = (g) => (g.label === null ? '' : /^\d+$/.test(g.label) ? 'sec. ' + Number(g.label) : g.label);
    const many = [...grounds.values()].sort((a, b) => a.township.localeCompare(b.township) || called(a).localeCompare(called(b), 'en', { numeric: true }));
    if (many.length === 0) return '';
    const full = (g) => [g.township, called(g)].filter(Boolean).join(' ');
    if (many.length > 3) return full(grounds.get(begun?.id) ?? many[0]) + ' and ' + (many.length - 1) + ' more';
    if (many.length === 1) return full(many[0]) + (begun?.quarter && begun.id === many[0].id && chosen.every((c) => isInside(c.shape, begun.within)) ? ' ' + begun.quarter : '');
    // What was said of the one before is not said again.
    const said = many.map((g, i) => (i === 0 || many[i - 1].township !== g.township ? full(g) : called(many[i - 1]).startsWith('sec. ') && /^sec\. \d+$/.test(called(g)) ? called(g).slice(5) : called(g)));
    return said.slice(0, -1).join(', ') + ' and ' + said[said.length - 1];
  }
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

  // As they come out on the map: each tint over its paper.
  const tint = (color, opacity) => { const x = el('span', { className: 'swatch' }); x.style.background = onPaper(color, opacity); return x; };
  function drawKey() {
    const kinds = !isRanked() ? [] : [el('li', {}, ...[1, 2, 3].slice(0, mostKinds()).map((n) => tint(HUES[0][n], 0.48)), 'Faint, below the cells: ' + kindsUpTo(mostKinds()) + ', on ground likely open')];
    $('outline-key').replaceChildren(...kinds, ...[[PICKED, 'Picked', 0.55], ...Object.values(STATES)].map(([color, text, opacity]) => el('li', {}, tint(color, opacity), text)));
  }

  function drawPanel() {
    drawKey();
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
      const unmapped = [...new Set(chosen.flatMap((x) => unmappedOn(x).map((w) => w.name)))];
      const doubts = [unmapped.length > 0 ? plural(unmapped.length, 'withdrawal') + ' without an outline ' + (unmapped.length === 1 ? 'names' : 'name') + ' ground picked here, not counted in the figures (' + unmapped.join(', ') + ')' : null,
        chosen.some((x) => x.unshown >= 0.1) ? 'the mineral map shows no federal minerals open to claims under some of it' : null,
        chosen.some(mayClose) ? 'an old order, an unclear law or a purchase by the government may close some of it, and a claim there could be void' : null].filter(Boolean);
      if (doubts.length > 0) notes.push(platLine(doubts));
      const beside = chosen.filter((x) => stateOf(x) === 'part_claimed').length;
      // One drawn on another cell picked here counts there already.
      const drawn = new Set(chosen.flatMap((x) => x.namedDrawn));
      const named = new Set(chosen.flatMap((x) => x.named).filter((serial) => !drawn.has(serial))).size;
      if (named > 0) notes.push(plural(named, 'active claim names', 'active claims name') + ' sections picked here in BLM\'s text, but BLM draws ' + (named === 1 ? 'it' : 'them') + ' elsewhere. ' + (named === 1 ? 'It is' : 'They are') + ' not counted in the figures: check BLM\'s records and the county.');
      if (beside > 0) notes.push(plural(beside, 'cell is', 'cells are') + ' partly claimed: BLM names only the quarter section of the claims, so check the county records before staking.');
      if (chosen.some((x) => x.private >= 0.01)) notes.push('Includes private land: possible, not recommended.');
      if (chosen.some((x) => x.split >= 0.01)) notes.push('Includes private land over federal minerals: special rules apply, and it is not counted as likely open.');
      if (c.metals_doubt && chosen.some((x) => x.metalsOnly >= 0.01)) notes.push('Includes ground closed except to metals. ' + c.metals_doubt);
      if (chosen.some((x) => stateOf(x) === 'partly')) notes.push('Includes cells that are closed in part.');
      if (chosen.some((x) => x.study >= 0.01)) notes.push('Inside a Wilderness Study Area: open, with stricter surface rules.');
      if (chosen.some((x) => x.approximate)) notes.push('Includes approximate cells: BLM has no 40-acre cells there.');
      $('outline-sum').textContent = plural(chosen.length, 'cell') + ', ' + count(Math.round(acres)) + ' acres, ' + open + '% likely open.' +
        ' Room for about ' + plural(room, 'claim') + '. ' + (!isRanked() ? 'Not ranked yet.' : kinds > 0 ? kindsText(kinds, mostKinds()) + ' at best.' : kinds === 0 ? weakText().replace(/^o/, 'O') + '.' : 'No evidence that counts nearby.') + (notes.length ? ' ' + notes.join(' ') : '');
    }
    if (!editing && !isNamed) $('outline-name').value = nameOf(chosen).slice(0, 120);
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
    $('outline-block').disabled = busy || select.options.length === 0 || !isRanked() || Boolean(refused());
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
        for (const c of t.cells) cells.set(c.id, { ...c, township: t.label, sectionRow: sections.get(c.section) });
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

  // `section`: the one it begins on, where it does.
  function enter(section = null) {
    turn += 1;
    active = true;
    dirty = cancelAsked = busy = saving = isNamed = false;
    editing = begun = null;
    townships.clear(); cells.clear(); picked.clear();
    $('outline-start').hidden = true;
    $('outline-saved').hidden = true;
    $('outline-box').hidden = false;
    $('outline-name').value = '';
    $('outline-name-box').hidden = false;
    onMode(true, section);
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

  // A new outline: on the section whose report is open and in view, or else where the map is.
  function startHere() {
    if (refusal()) { sayOutside(refusal()); return; }
    const shown = sectionShown();
    if (shown) { startOnSection(shown); return; }
    enter();
    loadMiddle();
  }

  // Without a mouse this is the way to load a township, also a second one.
  function loadMiddle() {
    const { lng, lat } = map.getCenter();
    if (map.getZoom() >= ZOOM) load({ lon: lng, lat });
    else say('Zoom in to the ground you want, then click it, or load the cells at the middle of the map.');
  }

  // Whether the middle of a cell lies in an outline.
  function isInside(shape, outline) {
    const ring = shape.coordinates[0][0].slice(1);
    const [x, y] = [0, 1].map((i) => (Math.min(...ring.map((p) => p[i])) + Math.max(...ring.map((p) => p[i]))) / 2);
    return outline.coordinates.some(([outer]) => outer.reduce((inside, [ax, ay], i) => {
      const [bx, by] = outer[(i + 1) % outer.length];
      return (ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !inside : inside;
    }, false));
  }

  // A new outline on one section, or `within` its quarter: the cells there that are likely open are picked to begin with. `block`: the
  // cells of its block instead, 'free' or 'partly'.
  async function startOnSection({ id, name, within = null, quarter = null, block = null }) {
    if (refusal()) { sayOutside(refusal()); return; }
    enter(id);
    begun = { id, within, quarter };
    const answer = await load({ section: id }, ({ townships: [township] }) => {
      const here = [...cells.values()].filter((c) => c.section === id && (!within || isInside(c.shape, within)));
      if (block) { fit(here.map((c) => c.id), township); return; }
      const open = here.filter((c) => ['free', 'partly'].includes(stateOf(c)));
      const others = here.filter((c) => PICKABLE.includes(stateOf(c)) && !open.includes(c)).length;
      open.forEach((c) => pick(c.id, true));
      dirty = false;
      fit(here.map((c) => c.id), township);
      if (open.length + others === 0) { say('No cell of ' + name + ' can be picked: all are claimed or closed. Those of the sections around it can, where they are free.', true); return; }
      say((open.length === 0 ? 'No cell of ' + name + ' is free, so none is picked yet.' : plural(open.length, 'free cell') + ' of ' + name + ' picked.') +
        (others > 0 ? ' ' + plural(others, 'other') + ' can be picked, with a warning.' : '') + ' Click a cell to take it out or to pick it' + (isRanked() && here.some((c) => (c.sectionRow?.evidence?.[commodity().code] ?? null) !== null) ? ', or use Take the whole block below.' : '.'));
    });
    if (!answer) return;
    $('outline-section').value = id;
    if (block) await wholeBlock(block);
  }

  // A new outline on the ground of a closed claim.
  async function startOnClosed(serial) {
    if (refusal()) { sayOutside(refusal()); return; }
    enter();
    await load({ closed: serial }, (answer) => {
      const free = answer.picked.filter((id) => cells.has(id) && PICKABLE.includes(stateOf(cells.get(id))));
      free.forEach((id) => pick(id, true));
      dirty = false;
      if (!isNamed && answer.name) { isNamed = true; $('outline-name').value = answer.name.slice(0, 120); }
      fit(answer.picked, answer.townships[0]);
      say((free.length === 0 ? 'No cell under ' : plural(free.length, 'cell') + ' picked on ') + 'the ground BLM mapped for closed claim ' + serial + (free.length === 0 ? ' can be picked.' : '.') +
        (free.length > 0 && answer.picked.length > free.length ? ' ' + plural(answer.picked.length - free.length, 'other') + ' there cannot be picked.' : '') +
        (answer.small ? ' The claim covers less than half of any cell; the one it covers most is shown.' : '') + ' Change the outline as you like, then save it.');
    });
  }

  // The block of evidence the section chosen lies in, the roomier or the `part` asked for: its cells are added to those picked.
  async function wholeBlock(part = null) {
    if (busy || refused()) return;
    const mine = turn;
    const section = $('outline-section').value;
    const code = commodity().code;
    const row = [...cells.values()].find((c) => c.section === section);
    if (!row) return;
    const name = sectionName(row);
    setBusy(true);
    say('Looking for the block of ' + name + '.');
    try {
      const block = await ask('/api/explorer/block?' + new URLSearchParams({ section, commodity: code, ...(part ? { part } : {}) }));
      if (mine !== turn) return;
      if (commodity().code !== code) { say('The commodity was changed, so no block was taken.', true); return; }
      if (block.part === null) { say('There is no block at ' + name + ': no likely open ground with evidence that counts and room for a full claim.', true); return; }
      const isPartly = block.part === 'partly';
      // A cell of open ground can still touch a claim: it counts as partly claimed then, and is told as such.
      const wanted = new Set(block.cells);
      const here = block.sections.map((id) => [...cells.values()].filter((c) => c.section === id && wanted.has(c.id) && ['free', 'partly', 'part_claimed'].includes(stateOf(c))));
      const all = here.flat();
      const added = all.filter((c) => !picked.has(c.id));
      added.forEach((c) => pick(c.id, true));
      const without = here.filter((list) => list.length === 0).length;
      say((all.length === 0 ? 'No cell of the block of ' + name + ' is open enough to pick.' : plural(added.length, 'cell') + (added.length === picked.size ? ' picked: the whole ' : ' added: the whole ') + (isPartly ? 'partly claimed ' : '') + 'block of ' + name + ', ' + plural(all.length, 'cell') + ' in ' + plural(here.length - without, 'section') + '.') +
        (without > 0 && all.length > 0 ? ' ' + plural(without, 'more section has', 'more sections have') + ' no cell with enough of it.' : '') +
        (isNearOnly() && all.length > 0 ? ' It may take in ground further from new claims too.' : ''), all.length === 0);
      if (all.length > 0) {
        const box = map.getBounds();
        if (all.some((c) => !box.contains(c.shape.coordinates[0][0][0]))) fit(all.map((c) => c.id));
      }
    } catch (err) {
      if (mine === turn) say(err.message, true);
    } finally {
      if (mine === turn) setBusy(false);
    }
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
    $('outline-section').value = c.section; // the section buttons are about the ground last clicked
    if (picked.has(c.id)) { pick(c.id, false); say('Taken out: ' + name + '.'); } else {
      const state = stateOf(c);
      if (state === 'claimed') { say(name + ' cannot be picked: ' + (c.claims > 0 ? plural(c.claims, 'active claim leaves', 'active claims leave') + ' no room in it, or its true outline crosses it.' : 'an active claim covers it.'), true); return; }
      if (state === 'closed') { say(name + ' cannot be picked: ' + why(c) + '.', true); return; }
      pick(c.id, true);
      say('Picked: ' + name + ', ' + Math.round(c.acres) + ' acres.' + evidenceNear(c) + (state === 'part_claimed' ? ' Partly claimed: ' + plural(c.claims, 'active claim lies', 'active claims lie') + ' somewhere in its quarter section and take up about ' + Math.round(100 * c.used) + '% of it. Check the county records.' : state === 'split' ? ' ' + SPLIT : state === 'private' ? ' Private land: possible, not recommended.' : state === 'partly' ? ' ' + why(c)[0].toUpperCase() + why(c).slice(1) + '.' : '') + (unmappedOn(c).length > 0 ? ' A withdrawal without an outline names ground here and may close it: check the Master Title Plat.' : mayClose(c) ? ' It may not be open to claims: check the Master Title Plat.' : ''));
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

  $('outline-start').addEventListener('click', startHere);
  $('outline-form').addEventListener('submit', save);
  $('outline-load').addEventListener('click', loadMiddle);
  $('outline-add').addEventListener('click', () => wholeSection(true));
  $('outline-drop').addEventListener('click', () => wholeSection(false));
  $('outline-block').addEventListener('click', () => wholeBlock());
  $('outline-name').addEventListener('input', () => { isNamed = $('outline-name').value.trim() !== ''; });
  $('outline-fix').addEventListener('click', () => { const bad = stuck(); bad.forEach((c) => pick(c.id, false)); say(plural(bad.length, 'cell') + ' taken out.'); drawPanel(); });
  $('outline-clear').addEventListener('click', () => { [...picked].forEach((id) => pick(id, false)); say('All cells taken out.'); drawPanel(); });
  $('outline-cancel').addEventListener('click', () => {
    if (dirty && picked.size > 0 && !cancelAsked) { cancelAsked = true; say('This outline is not saved. Press Cancel again to drop it.', true); return; }
    leave();
    $('outline-start').focus();
  });
  window.addEventListener('beforeunload', (event) => { if (active && dirty && picked.size > 0) event.preventDefault(); });

  return { get active() { return active; }, click, startOnClosed, startOnSection, startHere, change, redraw: () => { if (active) draw(); } };
}
