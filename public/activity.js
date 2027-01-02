// The Activity page: what happened on the ground, one row each, the newest BLM date first, under the few largest stakings; and the archive below it.
import { atBlm } from '/blm.js';
import { USUAL, forToday, isFilter, lasting, startOf } from '/activity-choices.js';
import { AGENCIES } from '/answer.js';
import { unfoldingRow } from '/rows.js';
import { namingPanel } from '/naming.js';

const $ = (id) => document.getElementById(id);
const count = (n) => new Intl.NumberFormat('en-US').format(n);
const plural = (n, one, many = one + 's') => count(n) + ' ' + (n === 1 ? one : many);
const format = (options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
const [shortDay, shortYear, longDay] = [format({ day: 'numeric', month: 'short' }), format({ day: 'numeric', month: 'short', year: 'numeric' }), format({ day: 'numeric', month: 'long', year: 'numeric' })];
const localDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); // the app's own runs read in this PC's time
const utc = (iso) => new Date(iso + 'T00:00:00Z');
const long = (iso) => longDay.format(utc(iso));

// Source text is always set as text, never as markup.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

async function ask(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error('The app is not answering. Start it with: npm start');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'The app answered with an error (' + response.status + ').');
  return body;
}
const send = (url, body) => ask(url, { method: 'POST', headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

// ---------------------------------------------------------------- choices

const KEEP = 'nvr.activity';
const today = () => new Date().toDateString();
const kept = () => { try { return JSON.parse(localStorage.getItem(KEEP)) ?? {}; } catch { return {}; } };
// A link can ask for some rows: ?holder=unknown&days=90&least=1&sort=claims, or ?q=NV106...&open=1 for the row of one claim, unfolded.
const wanted = new URLSearchParams(location.search);
const { isLeft, ...start } = startOf({ kept: kept(), left: history.state?.activity, link: wanted, today: today() });
const state = { ...start, onlyNew: false, filedQ: '', filedNew: false };
const limits = { active: null, filed: 25 }; // rows asked for with "Show more", until a choice changes
// "Only what is new" is a passing view: the choices from before it come back when it is left.
let before = null;
const keep = () => {
  if (state.onlyNew) return;
  history.replaceState({ ...history.state, activity: forToday(state, today()) }, '');
  try { localStorage.setItem(KEEP, JSON.stringify(lasting(state))); } catch { /* not kept, then */ }
};

const STEPS = ['25', '50', '100', 'all'];
const nextStep = (rows) => STEPS[Math.min(STEPS.indexOf(String(rows)) + 1, STEPS.length - 1)];
const activeQuery = (rows) => new URLSearchParams({ days: state.days, kind: state.kind, least: state.least, sort: state.sort, dir: state.dir, rows,
  ...(state.holder && { holder: state.holder }), ...(state.state && { state: state.state }), ...(state.commodity && { commodity: state.commodity }), ...(state.q && { q: state.q }), ...(state.onlyNew && { new: '1' }) });
const filedQuery = () => new URLSearchParams({ show: 'filed', least: '1', rows: limits.filed, ...(state.filedQ && { q: state.filedQ }), ...(state.filedNew && { new: '1' }) });

// ------------------------------------------------------------------- links

const PERIODS = [30, 90, 180, 365]; // those of Recent staking on the map
const hash = (p, zoom) => (p && p.lon !== null && p.lon !== undefined ? '#' + zoom + '/' + p.lat + '/' + p.lon : '');
const place = (r) => (r.lon !== null ? r : r.detail.places[0] ?? null);
const isKnown = (r) => ['company', 'claimant', 'other'].includes(r.holderKind);
const isStaking = (r) => r.kind === 'staking';
const daysBack = (iso) => Math.round((utc(latest.day) - utc(iso)) / 86400000);

function claimsLink(r) {
  const at = place(r);
  if (!at) return null;
  if (r.kind === 'closed') return '/explorer.html?colour=falling&when=all' + hash(at, 12);
  const back = daysBack(r.firstDay);
  const days = PERIODS.find((n) => n >= back) ?? PERIODS.at(-1);
  if (r.kind !== 'staking') return r.kind === 'operation_new' && r.lon !== null ? '/explorer.html?colour=staking&operations=1&days=' + days + (back > days ? '&earlier=1' : '') + hash(r, 12) : null;
  const who = r.holderKind === 'company' && r.companyId ? '&company=' + r.companyId : r.holderKind === 'claimant' ? '&name=' + encodeURIComponent(r.holder) : '';
  return '/explorer.html?colour=staking&days=' + days + who + hash(at, 12);
}
const holderLink = (r) => (r.companyId ? '/companies.html?company=' + r.companyId : r.holderKind === 'claimant' ? '/companies.html?name=' + encodeURIComponent(r.nameNorm ?? r.holder) : null);
// The report of the best ground there for it. From a staking that makes ground near on the map, with only such ground shown: the
// distance is that of the links (src/activity.js, NEAR), the period the shortest that holds the whole staking.
function groundLink(r, e) {
  const days = PERIODS.find((n) => n >= daysBack(r.firstDay));
  const near = isStaking(r) && days && (r.isTracked || r.n >= latest.least) ? '&near=3&days=' + days : '';
  return '/explorer.html?colour=ranked&commodity=' + e.code + '&least=' + latest.minClaims + near + '&place=' + e.lon + ',' + e.lat;
}
const link = (href, ...inside) => (href ? el('a', { href }, ...inside) : el('span', {}, ...inside));

// ------------------------------------------------------------------- cells

const CASE = (r) => (r.detail.case === 'plan' ? 'Plan' : 'Notice');
const ACTIVITY = { staking: () => 'Staking', closed: () => 'Claims closed', operation_new: (r) => 'New ' + CASE(r), operation_gone: (r) => CASE(r) + ' off the list' };

function dayCell(r) {
  const year = (iso) => iso.slice(0, 4);
  const last = year(r.lastDay) === year(latest.day) ? shortDay.format(utc(r.lastDay)) : shortYear.format(utc(r.lastDay));
  if (r.firstDay === r.lastDay) return last;
  const sameMonth = r.firstDay.slice(0, 7) === r.lastDay.slice(0, 7);
  return (sameMonth ? String(Number(r.firstDay.slice(8))) : shortDay.format(utc(r.firstDay))) + '–' + last;
}
const differs = (r) => (r.differs ? el('span', { className: 'tag doubt', title: 'You named another holder than the listing does' }, 'not as you named it') : null);
function holderCell(r) {
  if (!isKnown(r)) return [el('span', { className: 'quiet-text' }, r.holderKind === 'private' ? (r.isNamed && r.inferred > 0 ? 'Private, named by you' : 'Name hidden by BLM') : r.kind === 'staking' ? 'Not known yet' : 'Not given'), r.holderKind === 'unknown' && r.holder ? el('span', { className: 'sub' }, 'claims named ' + r.holder) : null, differs(r)];
  const note = r.inferred > 0 ? (r.isNamed ? 'named by you' : 'inferred') : r.kind === 'closed' ? 'former holder' : null;
  return [link(holderLink(r), r.holder), note ? el('span', { className: 'sub' }, note) : null, differs(r)];
}
function placeCell(r) {
  const [first, ...others] = r.detail.places;
  if (!first) return [r.state ? r.state + ', township not known yet' : 'Not known yet'];
  const more = r.detail.townships - 1;
  return [el('a', { href: '/explorer.html' + hash(first, 10.5) }, first.label + ', ' + first.state), more > 0 ? el('span', { className: 'sub', title: others.map((p) => p.label + ', ' + p.state).join('; ') }, 'and ' + plural(more, 'more township')) : null];
}
function commodityCell(r) {
  const strong = r.nearby.filter((e) => e.strong).sort((a, b) => b.rank / b.of - a.rank / a.of);
  const parts = [];
  if (r.stated) parts.push(el('span', { className: 'stated' }, el('strong', {}, r.stated), ' stated'));
  if (strong.length > 0) parts.push(el('span', { className: r.stated ? 'sub' : null }, 'Nearby: ', ...strong.flatMap((e, i) => [i > 0 ? ', ' : null, el('a', { href: groundLink(r, e), title: e.rank + ' of ' + e.of + ' kinds of evidence' }, e.name.toLowerCase())])));
  return parts.length > 0 ? parts : [el('span', { className: 'quiet-text' }, '–')];
}

// -------------------------------------------------------- what a row unfolds to

const acres = (n) => 'about ' + plural(Math.max(1, Math.round(n)), 'acre');
function claimLine(c) {
  const why = [c.manager ? AGENCIES[c.manager] || c.manager : null, c.area || (c.area === '' ? 'a closed area' : null), !c.manager && c.area === null && c.withdrawn ? 'withdrawn land' : null].filter(Boolean).join(', ');
  return el('li', {}, el('a', { href: '/explorer.html?colour=falling&when=' + (daysBack(c.closed) > 80 ? 'all' : 'alt') + '&place=' + c.lon + ',' + c.lat }, c.name || 'Claim without a name'), ' ', atBlm(el, c.serial), ': ' +
    (c.free + c.partly === 0 ? 'its ground is not open' + (why ? ' (' + why + ')' : '') + '.'
      : 'BLM maps it on ' + plural(Math.round(c.acres), 'acre') + ', ' + (c.free > 0 ? acres(c.free) + ' of them likely open' : 'none under no claim') +
        (c.partly > 0 ? (c.free > 0 ? ' and ' : ', but ') + acres(c.partly) + ' left beside active claims: check the county records' : '') + '.'));
}
function evidenceLine(r, g, least) {
  if (g.evidence.length === 0) return 'Evidence there, where a block has room for ' + plural(least, 'claim') + ' or more: none that counts.';
  return el('span', {}, 'Evidence there, at best, where a block has room for ' + plural(least, 'claim') + ' or more: ', ...g.evidence.flatMap((e, i) => [i > 0 ? ', ' : null, el('a', { href: groundLink(r, e) }, e.name.toLowerCase() + ' ' + e.rank + ' of ' + e.of),
    e.township || e.partly ? ' (' + [e.township ? 'in ' + e.township : null, e.partly ? 'partly claimed' : null].filter(Boolean).join(', ') + ')' : null]), ' kinds.');
}
// The facts as stored: here at once. What has to be worked out follows.
function facts(r) {
  const d = r.detail;
  const where = d.places.map((p) => p.label + ', ' + p.state + (isStaking(r) ? ' (' + count(p.n) + ')' : '')).join('; ') + (d.townships > d.places.length ? '; and others' : '');
  const when = r.firstDay === r.lastDay ? 'on ' + long(r.firstDay) : 'from ' + long(r.firstDay) + ' to ' + long(r.lastDay);
  const lines = [];
  if (isStaking(r)) {
    lines.push(plural(r.n, 'claim') + ' entered by BLM ' + when + (where ? ', in ' + where : '') + '.');
    if (d.locatedFrom) lines.push('Staked on the ground ' + (d.locatedFrom === d.locatedTo ? 'on ' + long(d.locatedFrom) : 'from ' + long(d.locatedFrom) + ' to ' + long(d.locatedTo)) + '.');
    if (d.unplaced > 0) lines.push((d.unplaced === r.n ? 'The township is' : plural(d.unplaced, 'claim') + ' whose township is') + ' not known yet.');
    if (r.inferred > 0 && !r.isNamed) lines.push('The holder is inferred from claims of the same name nearby' + (r.inferred < r.n ? ' for ' + count(r.inferred) + ' of them' : '') + '; no listing names it yet.');
    if (r.holderKind === 'unknown') lines.push('No listing names the holder yet. This row fills in the name when one does, or when you name it below.');
    if (r.holderKind === 'private') lines.push('BLM hides the names of private individuals.');
  } else if (r.kind === 'closed') {
    lines.push(plural(r.n, 'claim') + ' closed by BLM about ' + long(r.lastDay) + ', in ' + where + (d.acres ? ' (' + plural(d.acres, 'acre') + ' on record)' : '') + '. No active claim covered that ground then, or only an edge of it (under 10%).');
    if (isKnown(r) && d.held < r.n) lines.push(r.holder + ' held ' + count(d.held) + ' of them.');
  } else {
    const about = [d.name, 'case ' + r.caseNumber, r.holder, d.commodity ? 'commodity: ' + d.commodity : null, d.acres > 0 ? plural(Math.round(d.acres), 'acre') : null].filter(Boolean).join(', ');
    lines.push(r.kind === 'operation_new' ? 'Entered by BLM ' + when + ', ' + (d.disposition || 'status not given').toLowerCase() + ': ' + about + '.'
      : 'First missed in BLM\'s list of open cases ' + when + ': ' + about + '. ' + (d.listedAgain ? 'BLM lists it again now.' : 'BLM gives no reason: it may be closed, expired or withdrawn.'));
    if (r.lon === null) lines.push('BLM gives it no shape, so it is not on the map.');
  }
  return lines.map((line) => el('p', {}, line));
}
function groundLines(r, more) {
  const lines = [];
  if (more.some.length > 0) lines.push(el('p', {}, 'Claims: ', ...more.some.flatMap((c, i) => [(i > 0 ? ', ' : '') + (c.name || 'no name') + ' (', atBlm(el, c.serial), ')']), (r.n > more.some.length ? ' and ' + count(r.n - more.some.length) + ' more' : '') + '.'));
  if (more.closed > 0) lines.push(el('p', {}, count(more.closed) + ' of them ' + (more.closed === 1 ? 'has' : 'have') + ' closed since.'));
  const g = more.ground;
  if (!g) return lines;
  if (g.claims) {
    const missing = r.n - g.claims.length - g.more;
    lines.push(el('ul', {}, ...g.claims.map(claimLine), g.more > 0 ? el('li', {}, 'And ' + plural(g.more, 'more claim') + '.') : null,
      missing > 0 ? el('li', {}, plural(missing, 'claim') + ' no longer listed here: an active claim lies there now, or BLM shows it open again.') : null));
    if (g.open > 0) lines.push(el('p', {}, evidenceLine(r, g, more.least)));
    return lines;
  }
  const them = r.kind === 'operation_new' ? 'it' : r.n === 1 ? 'the claim' : 'them';
  lines.push(el('p', {}, g.sections === 0 ? 'No likely open ground within 1 km of ' + them + '.' : 'Within 1 km of ' + them + ': likely open ground in ' + plural(g.sections, 'section') + '. ', g.sections === 0 ? null : evidenceLine(r, g, more.least)));
  return lines;
}
const unfolded = new Set(); // rows left open when the table is drawn again
const known = new Map(); // what they unfolded to, while the page is open
const panels = new Map(); // the form of each, kept as it is: what was typed in one outlasts a new drawing of the table
async function fill(box, r) {
  box.replaceChildren(...facts(r));
  if (r.kind === 'operation_gone') return;
  const waiting = el('p', { className: 'note' }, 'Looking at the ground there.');
  box.append(waiting);
  try {
    if (!known.has(r.id)) known.set(r.id, await ask('/api/activity/' + r.id));
    const more = known.get(r.id);
    if (more.naming && !panels.has(r.id)) panels.set(r.id, namingPanel({ el, atBlm, count, plural, long, ask, save: saveName, undo: undoName }, r.id, more.naming));
    const panel = panels.get(r.id);
    waiting.replaceWith(...groundLines(r, more), ...(panel ? [panel] : []));
  } catch (err) { waiting.className = 'bad'; waiting.textContent = 'The ground there could not be read: ' + err.message; }
}

// What was named or undone changes other rows too, so all are read again.
async function named(message, isOver) {
  for (const [id, panel] of panels) if (!panel?.dataset.typed || isOver(id)) panels.delete(id);
  known.clear();
  await refresh();
  said(typeof message === 'function' ? message() : message);
  $('said').focus();
}
async function saveName(body) {
  const [id] = body.activityIds;
  let claims;
  try { ({ claims } = await send('/api/namings', body)); } catch (err) {
    // Its row can have left the table meanwhile, and the form with it.
    if (!panels.get(id)?.isConnected) said('Not named. ' + err.message, true);
    throw err;
  }
  await named(() => plural(claims, 'claim') + ' named' + (body.isPrivate ? ' as held by a private individual' : ': ' + body.name) + '. A listing that names the holder takes over. Undo it in the row' + (latest?.rows.some((r) => r.id === id) ? '.' : ', under Holder: Named by you.'), (other) => body.activityIds.includes(other));
}
async function undoName(n, button) {
  if (!confirm('Undo the name you gave to ' + plural(n.claims, 'claim') + '?')) return;
  button.disabled = true;
  try {
    await ask('/api/namings/' + n.id, { method: 'DELETE', headers: { 'x-nvr-app': '1' } });
    await named('Undone.', (id) => known.get(id)?.naming?.named.some((x) => x.id === n.id));
  } catch (err) { button.disabled = false; said(err.message, true); $('said').focus(); }
}

// ------------------------------------------------------------------ tables

const HEADS = [
  { title: 'BLM date', sort: 'date', first: 'desc' }, { title: 'Activity', sort: 'activity', first: 'asc' }, { title: 'Company', sort: 'company', first: 'asc' },
  { title: 'Claims', sort: 'claims', first: 'desc', className: 'n' }, { title: 'Location' }, { title: 'Commodities' },
];
function headCell(h, sortable) {
  if (!h.sort || !sortable) return el('th', { scope: 'col', className: h.className }, h.title);
  const on = state.sort === h.sort;
  return el('th', { scope: 'col', className: h.className, 'aria-sort': on ? (state.dir === 'asc' ? 'ascending' : 'descending') : null },
    el('button', { type: 'button', className: 'sort' + (on ? ' on' : ''), 'data-sort': h.sort, onclick: () => {
      Object.assign(state, { sort: h.sort, dir: on ? (state.dir === 'asc' ? 'desc' : 'asc') : h.first });
      changed().then(() => $('table').querySelector('[data-sort="' + h.sort + '"]')?.focus());
    } }, h.title, el('span', { 'aria-hidden': 'true' }, on ? (state.dir === 'asc' ? ' ▲' : ' ▼') : ' ↕')));
}
// Who, how many, where and for what: the same in both tables.
function rowEnd(r) {
  const claims = isStaking(r) || r.kind === 'closed' ? link(claimsLink(r), count(r.n)) : claimsLink(r) ? el('a', { href: claimsLink(r) }, 'Map') : '–';
  return [el('td', { className: 'who' }, ...holderCell(r)), el('td', { className: 'n' }, claims), el('td', {}, ...placeCell(r)), el('td', {}, ...commodityCell(r))];
}
function rowsOf(r) {
  const day = dayCell(r);
  return unfoldingRow(el, { id: r.id, className: r.isNew ? 'new' : '', columns: HEADS.length, open: unfolded.has(r.id), fill: (box) => { fill(box, r); },
    label: 'Details of ' + ACTIVITY[r.kind](r).toLowerCase() + ', ' + day + (isKnown(r) ? ', ' + r.holder : ''),
    onTurn: (now) => { if (now) unfolded.add(r.id); else unfolded.delete(r.id); }, cellsOf: (arrow) => [
    el('td', { className: 'when' }, arrow, day, r.isNew || r.isLate ? el('span', { className: 'tag' }, 'New') : null),
    el('td', {}, ACTIVITY[r.kind](r), r.detail.listedAgain ? el('span', { className: 'sub' }, 'listed again now') : null), ...rowEnd(r)] });
}
const tableOf = (rows, sortable, name) => el('table', { 'aria-label': name }, el('thead', {}, el('tr', {}, ...HEADS.map((h) => headCell(h, sortable)))), el('tbody', {}, ...rows.flatMap(rowsOf)));

// The largest stakings under the same choices, above a table whose order hides them. Each is in the table too, where it unfolds.
const LARGEST = ['BLM date', 'Company', 'Claims', 'Location', 'Commodities'];
function drawLargest(d) {
  const isNeeded = d.largest.length > 0 && state.sort !== 'claims' && !state.onlyNew && d.matching > 2 * d.largest.length;
  $('largest').hidden = $('rows-title').hidden = !isNeeded;
  if (!isNeeded) return;
  const narrowed = state.q || state.holder || state.state || state.commodity; // the smallest size leaves out none of the largest
  $('largest-title').textContent = 'Largest stakings, last ' + state.days + ' days' + (narrowed ? ', with your filters' : '');
  $('rows-title').textContent = state.kind === 'staking' ? 'All stakings' : 'All activity';
  $('largest-table').replaceChildren(el('table', { 'aria-labelledby': 'largest-title' }, el('thead', {}, el('tr', {}, ...LARGEST.map((title) => el('th', { scope: 'col', className: title === 'Claims' ? 'n' : null }, title)))),
    el('tbody', {}, ...d.largest.map((r) => el('tr', {}, el('td', { className: 'when' }, dayCell(r), r.isNew ? el('span', { className: 'tag' }, 'New') : null), ...rowEnd(r))))));
}

function alertLine(a) {
  const d = a.detail;
  const parts = [d.claimed > 0 ? plural(d.claimed, 'cell') + ' now claimed' : null, d.partClaimed > 0 ? plural(d.partClaimed, 'cell') + ' with a new claim in the quarter section since it was saved' : null, d.closed > 0 ? plural(d.closed, 'cell') + ' now closed to ' + d.commodity.toLowerCase() : null].filter(Boolean);
  const who = d.claims.map((c) => (c.name || c.serial) + (c.holder ? ', ' + c.holder + (c.inferred ? ' (inferred)' : '') : ', no holder known yet')).join('; ');
  return el('li', {}, el('div', {}, el('p', {}, a.candidateId ? el('a', { href: '/candidates.html?id=' + a.candidateId }, d.name) : d.name, ' (' + d.commodity.toLowerCase() + ', ' + a.state + '), ' + localDay.format(new Date(a.raised)) + ': of its ' + plural(d.cells, 'cell') + ', ' + parts.join(' and ') + '.' +
    (who ? ' Newest claims there: ' + who + '.' : '') + ' The outline was not changed. ', el('a', { href: '/explorer.html' + (a.candidateCommodity ? '?commodity=' + a.candidateCommodity : '') + hash(d, 11.5) }, 'On the map'))),
  el('button', { type: 'button', className: 'plain', 'aria-label': (a.filed ? 'Bring back' : 'File') + ' the alert about ' + d.name, onclick: () => file('/api/activity/candidates/' + a.id, !a.filed) }, a.filed ? 'Bring back' : 'File'));
}

// ------------------------------------------------------------------- page

let latest = null;
let asked = 0;
let filedAsked = 0;
const said = (message, bad = false) => { $('said').textContent = message; $('said').className = 'said' + (bad ? ' bad' : ''); };
// The folded filters that are set, in words.
const FOLDED = ['holder', 'state', 'commodity', 'least'];
const filtersSet = () => FOLDED.filter((id) => state[id] !== USUAL[id]).map((id) => (id === 'holder' ? 'holder ' : id === 'least' ? (state.least === '1' ? '' : 'stakings from ') : '') + ($(id).selectedOptions[0]?.textContent.toLowerCase() ?? state[id]).replace(/^([a-z]{2})$/, (code) => code.toUpperCase()));
const isFiltered = () => state.q || state.onlyNew || Object.keys(USUAL).some((key) => isFilter(key) && state[key] !== USUAL[key]);

function drawChoices({ states, commodities } = latest) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-pressed', String(b.dataset.kind === state.kind));
  const fill = (id, all, values) => $(id).replaceChildren(el('option', { value: '' }, all), ...[...new Set([...values, ...(state[id] ? [state[id]] : [])])].sort().map((v) => el('option', { value: v }, v)));
  fill('state', 'All states', states);
  fill('commodity', 'All commodities', commodities);
  for (const id of ['days', 'holder', 'state', 'commodity', 'least', 'rows']) $(id).value = state[id];
  const set = filtersSet();
  $('filters-say').replaceChildren('More filters', set.length > 0 ? el('strong', {}, ': ' + set.join(', ')) : '');
}

function draw() {
  const d = latest;
  $('summary').textContent = !d.built ? 'Nothing has been worked out yet: it follows each sync.'
    : 'What BLM entered up to ' + long(d.day) + '.' + (d.lastRun ? ' Last worked out on ' + localDay.format(new Date(d.lastRun)) + '.' : '');
  $('news').hidden = d.fresh === 0 && d.late === 0;
  $('news').replaceChildren(...[
    d.fresh > 0 ? el('button', { type: 'button', className: 'plain', onclick: () => { before ??= Object.fromEntries(Object.keys(USUAL).map((key) => [key, state[key]])); Object.assign(state, { ...USUAL, days: '90', rows: state.rows, q: '', onlyNew: true }); $('q').value = ''; changed(); } }, plural(d.fresh, 'row is', 'rows are') + ' new since your last visit') : null,
    d.late > 0 ? el('button', { type: 'button', className: 'plain', onclick: () => { Object.assign(state, { filedNew: true, filedQ: '' }); $('filed-q').value = ''; limits.filed = 25; $('archive').open = true; refreshFiled(); $('archive').scrollIntoView(); } }, plural(d.late, 'filed row has', 'filed rows have') + ' news') : null].filter(Boolean));
  const alerts = d.candidates.filter((a) => !a.filed);
  $('candidates').hidden = alerts.length === 0;
  $('candidate-list').replaceChildren(...alerts.map(alertLine));
  $('filed-candidates').replaceChildren(...d.candidates.filter((a) => a.filed).map(alertLine));
  drawChoices();

  $('shown').textContent = (d.matching === 0 ? 'No row' : count(d.rows.length) + ' of ' + plural(d.matching, 'row') + ' shown') + (state.onlyNew ? ', only what is new' : '') + '.';
  $('small').hidden = d.small === 0;
  $('small').textContent = 'Show also ' + plural(d.small, 'smaller staking') + ' of no tracked company, left out here';
  drawLargest(d);
  $('clear').hidden = !isFiltered();
  $('export').href = '/api/activity.csv?' + activeQuery('all');
  $('table').replaceChildren(d.rows.length > 0 ? tableOf(d.rows, true, 'Activity') : el('p', {}, !d.built ? 'Run a sync on the Data health page to fill this table.' : 'Nothing here with these choices. Try a longer period' + (isFiltered() ? ', or clear the filters.' : '.')));
  $('more').hidden = d.rows.length >= d.matching || (limits.active ?? state.rows) === 'all';
  const filedAlerts = d.candidates.filter((a) => a.filed).length;
  $('archive-title').textContent = 'Archive: ' + plural(d.filed, 'filed row') + (filedAlerts > 0 ? ' and ' + plural(filedAlerts, 'alert') + ' about candidates' : '');
  $('archive-note').textContent = 'A row is filed by itself ' + d.fileDays + ' days after its BLM date. Nothing is deleted.';
  $('about').replaceChildren(...[
    'The page holds the last ' + d.fileDays + ' days: ' + plural(d.active, 'row') + ' of every size. Older ones are in the archive below the table.',
    'A staking is the claims of one holder that touch and that BLM entered within ' + d.joinDays + ' days of the first one. Another area, or a later staking, has a row of its own. The date is the last day BLM entered one of them, usually some weeks after the claims were staked.',
    'Stakings of tracked companies show whatever their size; others from ' + plural(d.least, 'claim') + ' on, unless you choose another smallest staking.',
    'Stated: the commodity named in BLM\'s Notice or Plan. Nearby: evidence of at least two kinds on likely open ground within 1 km (for closed claims, on their own ground), as of the last sync. BLM does not say what a claim is staked for.',
    'Claims closed: one row for each township and day, where no active claim covers the ground. The former holder is the one last listed, or in BLM\'s records of March 2025.',
    'A Notice or Plan off the list has the date of the sync that first missed it, as BLM gives none.',
    'The rows start on ' + (d.start ? long(d.start) : 'the first sync') + '. Those from before the page was made leave out claims that had closed by then.'].map((line) => el('p', {}, line)));
}

async function refresh(isVisit = false) {
  const mine = ++asked;
  try {
    const answer = await ask('/api/activity?' + activeQuery(limits.active ?? state.rows) + (isVisit ? '&visit=1' : ''));
    if (mine !== asked) return;
    latest = answer;
    draw();
  } catch (err) {
    if (mine !== asked) return;
    $('summary').textContent = err.message;
    $('table').replaceChildren();
    $('largest').hidden = $('rows-title').hidden = $('small').hidden = true;
    $('shown').textContent = '';
    $('more').hidden = true;
    return;
  }
  if ($('archive').open) await refreshFiled();
}
async function refreshFiled() {
  const mine = ++filedAsked;
  try {
    const answer = await ask('/api/activity?' + filedQuery());
    if (mine !== filedAsked) return;
    const alerts = latest?.candidates.some((a) => a.filed) && !state.filedQ && !state.filedNew;
    $('filed-candidates').hidden = !alerts;
    $('filed-shown').textContent = answer.matching > 0 ? count(answer.rows.length) + ' of ' + plural(answer.matching, 'row') + ' shown' + (state.filedNew ? ', only those with news.' : '.') : state.filedQ || state.filedNew ? 'No filed row matches.' : alerts ? '' : 'Nothing is filed yet.';
    $('filed-all').hidden = !state.filedNew;
    $('filed-table').replaceChildren(...(answer.rows.length > 0 ? [tableOf(answer.rows, false, 'Filed activity')] : []));
    $('filed-more').hidden = answer.rows.length >= answer.matching || limits.filed === 'all';
  } catch (err) { if (mine === filedAsked) $('filed-shown').textContent = err.message; }
}
// A choice was made. The rows start again at the number the owner picked.
function changed() {
  limits.active = null;
  said('');
  keep();
  return refresh();
}

// Only an alert about a candidate is filed by hand: it has no day on which it is over.
async function file(url, isFiling) {
  try {
    await send(url + (isFiling ? '/file' : '/restore'));
    said(isFiling ? 'Filed. It is in the archive below the table.' : 'Brought back.');
  } catch (err) { said(err.message, true); }
  await refresh();
  $('said').focus();
}

$('said').tabIndex = -1;
for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => { state.kind = b.dataset.kind; changed(); });
for (const id of ['days', 'holder', 'state', 'commodity', 'least', 'rows']) $(id).addEventListener('change', () => { state[id] = $(id).value; changed(); });
function searches(id, key, then) {
  let timer;
  $(id).addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state[key] = $(id).value.trim(); then(); }, 250); });
}
searches('q', 'q', changed);
searches('filed-q', 'filedQ', () => { state.filedNew = false; limits.filed = 25; refreshFiled(); });
$('choices').addEventListener('submit', (event) => event.preventDefault());
$('clear').addEventListener('click', () => {
  Object.assign(state, state.onlyNew ? before : { ...USUAL, ...lasting(state) }, { q: '', onlyNew: false });
  before = null;
  $('q').value = '';
  changed();
});
$('filed-all').addEventListener('click', () => { state.filedNew = false; limits.filed = 25; refreshFiled(); });
$('more').addEventListener('click', () => { limits.active = nextStep(limits.active ?? state.rows); refresh(); });
$('filed-more').addEventListener('click', () => { limits.filed = nextStep(limits.filed); refreshFiled(); });
$('archive').addEventListener('toggle', () => { if ($('archive').open) refreshFiled(); });

$('small').addEventListener('click', () => { state.least = '1'; changed(); });
$('q').value = state.q;
drawChoices({ states: [], commodities: [] }); // also when the first reading fails
if (filtersSet().length > 0) $('more-filters').open = true; // as after a link
await refresh(true);
if (!isLeft && wanted.get('open') === '1' && latest?.rows.length > 0) $('table').querySelector('.fold')?.click();
// Seen: what is new is counted from here at the next visit. The marks of this one stay.
if (latest?.built) send('/api/activity/look', { upTo: latest.readAt }).then(({ fresh }) => document.dispatchEvent(new CustomEvent('activity-seen', { detail: { fresh } }))).catch(() => {});
