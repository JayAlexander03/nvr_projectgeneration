// The Alerts page: what the last syncs raised, until the owner dismisses it, and what the ground there is worth now.
import { AGENCIES } from '/answer.js';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const count = (n) => number.format(n);
const localFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const date = (iso) => (iso ? dateFormat.format(new Date(iso + 'T00:00:00Z')) : '');
// BLM's days are UTC days; the moments of this app's own runs read in this PC's time, as on Data health.
const localDay = (instant) => localFormat.format(new Date(instant));
const plural = (n, one, many = one + 's') => count(n) + ' ' + (n === 1 ? one : many);
const days = (from, to) => (from === to ? 'on ' + date(from) : 'from ' + date(from) + ' to ' + date(to));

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
const send = (url, body) => ask(url, {
  method: 'POST', headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
});

const KINDS = {
  company_stakes: 'Tracked company stakes',
  township_burst: 'Staking burst',
  ground_open: 'Claims closed, none active there now',
  operation_new: 'New Notice or Plan',
  operation_gone: 'No longer listed',
  candidate_conflict: 'Candidate needs a look',
};
const CASE = { notice: 'Notice', plan: 'Plan of Operations' };
const at = (p, zoom = 9) => (p && p.lon !== null && p.lon !== undefined ? '#' + zoom + '/' + p.lat + '/' + p.lon : '');
const place = (p) => p.label + ', ' + p.state;
const explorer = (p, text, commodity) => el('a', { href: '/explorer.html' + (commodity ? '?commodity=' + commodity : '') + at(p, 11.5) }, text);
// An alert stays until it is dismissed, so its links ask for the longer period of the view they lead to. That holds for the visit only.
const staking = (query, p, zoom) => '/explorer.html?colour=staking&days=365' + (query ? '&' + query : '') + at(p, zoom);
const inferredNote = (inferred, n) => (!inferred ? ''
  : ' The holder is inferred from claims of the same name nearby' + (inferred < n ? ' for ' + count(inferred) + ' of them' : '') + '; no listing names it yet.');

// The staking bursts that are the same claims as a company's alert.
const partText = (a) => (a.parts.length === 0 ? '' : ' Part of this alert: the staking ' + (a.parts.length === 1 ? 'burst' : 'bursts') + ' in ' + a.parts.map((p) => place(p) + ' (' + plural(p.n, 'claim') + ')').join('; ') + '.');

// What one alert says, and where it leads. The wording is the page's; the facts are as stored when it was raised.
function describe(a) {
  const d = a.detail;
  if (a.kind === 'company_stakes') {
    const where = d.places.map((p) => place(p) + ' (' + count(p.n) + ')').join('; ');
    const spread = d.townships === 0 ? '' : ', in ' + plural(d.townships, 'township') + ': ' + where + (d.townships > d.places.length ? ' and others' : '');
    const unplaced = !d.unplaced ? '' : ' ' + (d.unplaced === a.n ? (a.n === 1 ? 'Its' : 'Their') + ' township is not known yet.' : count(d.unplaced) + ' of them ' + (d.unplaced === 1 ? 'has' : 'have') + ' no township known yet.');
    return {
      text: d.company + ': ' + plural(a.n, 'new claim') + ' entered by BLM ' + days(d.from, d.to) + spread + '.' + unplaced + inferredNote(d.inferred, a.n) + partText(a),
      links: [
        a.companyId ? el('a', { href: '/companies.html?company=' + a.companyId }, 'Company profile') : null,
        a.companyId ? el('a', { href: staking('company=' + a.companyId, d.places[0], 11.5), 'data-to': 'claims' }, 'Its new claims on the map') : null,
      ],
    };
  }
  if (a.kind === 'township_burst') {
    const who = (d.holders || []).map((h) => (h.name || 'no holder known yet') + ' ' + count(h.n) + (!h.inferred ? '' : h.inferred < h.n ? ' (' + count(h.inferred) + ' of them inferred)' : ' (inferred)')).join('; ');
    return {
      text: place(d) + ': ' + plural(a.n, 'new claim') + ' entered by BLM ' + days(d.from, d.to) +
        (d.fresh < a.n ? ', ' + count(d.fresh) + ' of them since the last run' : '') + '.' + (who ? ' Lead holders: ' + who + '.' : ''),
      links: [el('a', { href: staking('', d, 11.5), 'data-to': 'claims' }, 'Recent staking there')],
    };
  }
  if (a.kind === 'ground_open') {
    return {
      text: place(d) + ': ' + plural(a.n, 'claim') + ' closed by BLM ' + (d.from === d.to ? 'about ' + date(d.from) : 'between about ' + date(d.from) + ' and ' + date(d.to)) +
        (d.acres ? ' (' + count(d.acres) + ' acres on record)' : '') + '. No active claim covered that ground, or only an edge of it (under 10%). ' + plural(d.openClaims, 'active claim') + ' in the township.',
      // For as long as not every claim below has a link of its own.
      links: [el('a', { href: '/explorer.html?colour=falling&when=all' + at(d, 11.5), 'data-to': 'township' }, 'The ground on the map')],
    };
  }
  if (a.kind === 'candidate_conflict') {
    const parts = [d.claimed > 0 ? plural(d.claimed, 'cell') + ' now claimed' : null, d.partClaimed > 0 ? plural(d.partClaimed, 'cell') + ' with a new claim in the quarter section' : null, d.closed > 0 ? plural(d.closed, 'cell') + ' now closed to ' + d.commodity.toLowerCase() : null].filter(Boolean);
    const who = d.claims.map((c) => (c.name || c.serial) + (c.holder ? ', ' + c.holder + (c.inferred ? ' (inferred)' : '') : ', no holder known yet')).join('; ');
    return {
      text: d.name + ' (' + d.commodity.toLowerCase() + ', ' + a.state + '): of its ' + plural(d.cells, 'cell') + ', ' + parts.join(' and ') + '.' +
        (who ? ' Newest claims there: ' + who + '.' : '') + ' The outline was not changed.',
      links: [a.candidateId ? el('a', { href: '/candidates.html?id=' + a.candidateId }, 'The candidate') : null, explorer(d, 'Explorer', a.candidateCommodity)],
    };
  }
  const what = CASE[d.kind] || 'Case';
  const located = d.lon !== null && d.lon !== undefined;
  const facts = [d.name, 'case ' + a.caseNumber, d.operator, d.commodity, a.state, d.acres ? count(d.acres) + ' acres' : null].filter(Boolean).join(', ');
  return {
    text: (a.kind === 'operation_new'
      ? 'New ' + what + ' in BLM\'s list, ' + (d.disposition || 'status not given').toLowerCase() + ', entered by BLM on ' + date(d.entered) + ': ' + facts + '.'
      : what + ' no longer in BLM\'s list of open cases, first missed on ' + date(d.gone) + ': ' + facts + '. BLM gives no reason: it may be closed, expired or withdrawn.') +
      (located ? '' : ' BLM gives it no shape, so it is not on the map.'),
    // The map draws the cases BLM lists, so a case that left the list has only its place to show.
    links: !located ? [] : a.kind === 'operation_new' ? [el('a', { href: staking('operations=1', d, 11.5) }, 'The case on the map')]
      : [explorer(d, 'Where it was, on the Explorer')],
  };
}

// ------------------------------------------------- what the ground is worth now

const PERIODS = [30, 90, 180, 365]; // those the map offers
const daysSince = (iso) => Math.ceil((Date.now() - Date.parse(iso + 'T00:00:00Z')) / 86400000);
const lower = (name) => name.charAt(0).toLowerCase() + name.slice(1);
const acres = (n) => 'about ' + plural(Math.max(1, Math.round(n)), 'acre');

// 'gold 2 of 2, silver 1 of 3 kinds', each a link to its best ground; `from`: the day of the oldest claims it must be near, if any.
function evidenceLine(g, from, isSpread = false) {
  const roomy = 'where a block has room for ' + plural(worth.least, 'claim') + ' or more: ';
  if (g.evidence.length === 0) return ' Evidence there, ' + roomy + 'none that counts.';
  const period = from ? PERIODS.find((n) => n >= daysSince(from)) : null;
  return el('span', {}, ' Evidence there, at best, ' + roomy, ...g.evidence.flatMap((e, i) => [i > 0 ? ', ' : '',
    el('a', { href: '/explorer.html?colour=ranked&commodity=' + e.code + '&least=' + worth.least + (period ? '&near=3&days=' + period : '') + '&place=' + e.lon + ',' + e.lat }, lower(e.name) + ' ' + e.rank + ' of ' + (worth.possible[e.code] ?? 3)),
    (isSpread && e.township) || e.partly ? ' (' + [isSpread && e.township ? 'in ' + e.township : null, e.partly ? 'partly claimed' : null].filter(Boolean).join(', ') + ')' : '']), ' kinds.');
}

function claimLine(c) {
  const why = [c.manager ? AGENCIES[c.manager] || c.manager : null, c.area || (c.area === '' ? 'a closed area' : null), !c.manager && c.area === null && c.withdrawn ? 'withdrawn land' : null].filter(Boolean).join(', ');
  const open = c.free + c.partly;
  return el('li', {}, el('a', { href: '/explorer.html?colour=falling&when=' + (daysSince(c.closed) > 80 ? 'all' : 'alt') + '&place=' + c.lon + ',' + c.lat }, c.name || 'Claim without a name'), ' ' + c.serial + ': ' +
    (open === 0 ? 'its ground is not open' + (why ? ' (' + why + ')' : '') + '.'
      : 'BLM maps it on ' + plural(Math.round(c.acres), 'acre') + ', ' + (c.free > 0 ? acres(c.free) + ' of them likely open' : 'none under no claim') +
        (c.partly > 0 ? (c.free > 0 ? ' and ' : ', but ') + acres(c.partly) + ' left beside active claims: check the county records' : '') + '.'));
}

// The lines under an alert, once the app has worked them out.
function groundOf(a) {
  const g = worth.ground.get(a.id);
  if (!g) return [];
  if (!g.claims) {
    const them = a.kind === 'operation_new' ? 'it' : a.n === 1 ? 'the claim' : 'them';
    return [el('p', { className: 'ground' }, g.sections === 0 ? 'No likely open ground within 1 km of ' + them + '.' : 'Within 1 km of ' + them + ': likely open ground in ' + plural(g.sections, 'section') + '.',
      g.sections === 0 ? null : evidenceLine(g, a.kind === 'operation_new' ? null : a.detail.from, a.detail.townships > 1))];
  }
  const missing = a.n - g.claims.length - g.more;
  return [el('ul', { className: 'ground' }, ...g.claims.map(claimLine), g.more > 0 ? el('li', {}, 'And ' + plural(g.more, 'more claim') + '.') : null,
    missing > 0 ? el('li', {}, plural(missing, 'claim') + ' no longer listed here: an active claim lies there now, or BLM shows it open again.') : null),
  g.open > 0 ? el('p', { className: 'ground' }, evidenceLine(g, null)) : null].filter(Boolean);
}

const worth = { ground: new Map(), possible: {}, least: 1, problem: null }; // by alert, kept while the page is open; null where there is nothing to say
const HAVE_GROUND = ['company_stakes', 'township_burst', 'ground_open', 'operation_new'];
let reading = false;
async function readWorth() {
  if (reading) return;
  reading = true;
  try {
    for (;;) {
      const next = (latest?.alerts ?? []).filter((a) => HAVE_GROUND.includes(a.kind) && !worth.ground.has(a.id)).slice(0, 40).map((a) => a.id);
      if (next.length === 0) break;
      const answer = await ask('/api/alerts/ground?ids=' + next.join(','));
      worth.possible = answer.possible;
      worth.least = answer.least ?? 1;
      for (const id of next) worth.ground.set(id, answer.ground[id] ?? null);
      next.forEach(drawWorth);
    }
    worth.problem = null;
  } catch (err) { worth.problem = 'What the ground is worth could not be read: ' + err.message; }
  reading = false;
  $('worth').textContent = worth.problem ?? '';
}
function drawWorth(id) {
  const box = $('ground-' + id);
  const a = latest?.alerts.find((x) => x.id === id);
  if (!box || !a) return;
  box.replaceChildren(...groundOf(a));
  const listed = worth.ground.get(id)?.claims;
  if (listed?.length > 0 && worth.ground.get(id).more === 0) box.parentNode.querySelector('.links')?.remove();
  // To the claims themselves, not to the middle of their township.
  const where = worth.ground.get(id)?.at;
  if (where) for (const link of box.parentNode.querySelectorAll('a[data-to="claims"]')) link.href = link.getAttribute('href').split('#')[0] + at(where, 12);
}

let latest = null;
let asked = 0;

function said(message, bad = false) {
  $('said-all').textContent = '';
  $('said').textContent = message;
  $('said').className = 'said' + (bad ? ' bad' : '');
}
// Beside the button below the list, while that button stays: the line above the list may be out of sight.
function saidAll(message, bad = false) {
  const stays = !$('dismiss-all').hidden;
  said(stays ? '' : message, bad);
  $('said-all').textContent = stays ? message : '';
  $('said-all').className = 'said' + (bad ? ' bad' : '');
}
const changed = (open) => document.dispatchEvent(new CustomEvent('alerts-changed', { detail: { open } }));

function draw() {
  const d = latest;
  $('summary').textContent = (d.open === 0 ? 'No alert is waiting.' : plural(d.open, 'alert') + ' not dismissed.') +
    (d.lastRun ? ' Last worked out on ' + localDay(d.lastRun.at) + ', after a sync.' : ' None have been worked out yet: they follow each sync.');
  $('about').textContent = 'One alert stands for a company, a township or a case, never for a single claim. A burst is ' + d.burst +
    ' or more new claims in one township within ' + d.burstDays + ' days. New goes by the day BLM entered the claim. ' +
    'A new claim has no named holder for some weeks, so a company\'s alert can follow its staking by up to ' + d.companyDays + ' days.';
  const shownOpen = d.alerts.filter((a) => !a.dismissed);
  $('dismiss-all').hidden = shownOpen.length === 0;
  $('dismiss-all').textContent = 'Dismiss ' + (d.matching > d.alerts.length ? 'the ' + count(shownOpen.length) + ' shown' : 'all ' + (d.kind ? 'of this kind' : 'alerts') + ' (' + count(shownOpen.length) + ')');

  if (d.alerts.length === 0) {
    $('list').replaceChildren(el('p', {}, d.show === 'all' ? 'No alert has been raised' + (d.kind ? ' of this kind' : '') + ' yet.'
      : 'Nothing waiting' + (d.kind ? ' of this kind' : '') + '. Tick the box above to see the dismissed ones.'));
    return;
  }
  // Grouped by the day they were raised, newest first.
  const byDay = new Map();
  for (const a of d.alerts) { const day = localDay(a.raised); byDay.set(day, [...(byDay.get(day) || []), a]); }
  $('list').replaceChildren(...[...[...byDay].flatMap(([day, alerts]) => [
    el('h2', {}, 'Raised on ' + day),
    el('ul', { className: 'alert-list' }, ...alerts.map((a) => {
      const { text, links } = describe(a);
      const kept = links.filter(Boolean);
      return el('li', { className: a.dismissed ? 'dismissed' : null },
        el('div', {},
          el('span', { className: 'tag kind ' + a.kind }, KINDS[a.kind]),
          a.parts.length > 0 ? el('span', { className: 'tag kind' }, KINDS[a.parts[0].kind]) : null,
          a.dismissed ? el('span', { className: 'tag' }, 'dismissed') : null,
          el('p', { id: 'alert-' + a.id }, text),
          el('div', { id: 'ground-' + a.id }),
          kept.length > 0 ? el('p', { className: 'links' }, ...kept.flatMap((link, i) => (i === 0 ? [link] : [' · ', link]))) : null),
        el('button', { type: 'button', className: 'plain', 'data-alert': a.id, 'aria-describedby': 'alert-' + a.id, onclick: () => toggle(a) }, a.dismissed ? 'Bring back' : 'Dismiss'));
    })),
  ]), d.matching > d.alerts.length ? el('p', { className: 'note' }, 'The newest ' + count(d.alerts.length) + ' of ' + count(d.matching) + ' are shown.') : null].filter(Boolean));
}

async function refresh() {
  const mine = ++asked;
  const q = new URLSearchParams();
  if ($('all').checked) q.set('show', 'all');
  if ($('kind').value) q.set('kind', $('kind').value);
  history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : ''));
  try {
    const answer = await ask('/api/alerts?' + q);
    if (mine !== asked) return;
    latest = answer;
    draw();
    latest.alerts.forEach((a) => drawWorth(a.id));
    readWorth();
    changed(answer.open);
  } catch (err) {
    if (mine !== asked) return;
    latest = null;
    $('summary').textContent = err.message;
    $('list').replaceChildren();
    $('dismiss-all').hidden = true;
  }
}

async function toggle(a) {
  const buttons = [...$('list').querySelectorAll('button[data-alert]')];
  const position = buttons.findIndex((b) => b.dataset.alert === String(a.id));
  try {
    await send('/api/alerts/' + a.id + (a.dismissed ? '/restore' : '/dismiss'));
    said(a.dismissed ? 'Brought back.' : 'Dismissed. Tick "Show dismissed alerts too" to see it again.');
  } catch (err) {
    said(err.message, true);
  }
  await refresh();
  // The list was drawn again: keep the keyboard where it was, on this alert or the one that took its place.
  const now = [...$('list').querySelectorAll('button[data-alert]')];
  const next = now.find((b) => b.dataset.alert === String(a.id)) || now[Math.min(position, now.length - 1)];
  if (next) next.focus(); else { $('summary').tabIndex = -1; $('summary').focus(); }
}

$('dismiss-all').addEventListener('click', async () => {
  const shown = latest ? latest.alerts.filter((a) => !a.dismissed) : [];
  if (shown.length === 0) return;
  if (!confirm('Dismiss ' + (shown.length === 1 ? 'the alert' : 'the ' + count(shown.length) + ' alerts') + ' shown here? Each can be brought back: tick "Show dismissed alerts too".')) return;
  let outcome;
  try {
    // Only what this page was showing: an alert raised since, or beyond the list, stays.
    const done = await send('/api/alerts/dismiss', { ids: shown.map((a) => a.id) });
    outcome = [plural(done.dismissed, 'alert') + ' dismissed.'];
  } catch (err) {
    outcome = [err.message, true];
  }
  await refresh();
  saidAll(...outcome);
  // The button goes when nothing is left to dismiss: keep the keyboard on the page's first alert, or its summary.
  if ($('dismiss-all').hidden) {
    const next = $('list').querySelector('button[data-alert]');
    if (next) next.focus(); else { $('summary').tabIndex = -1; $('summary').focus(); }
  }
});

const q = new URLSearchParams(location.search);
if (q.get('kind') in KINDS) $('kind').value = q.get('kind');
$('all').checked = q.get('show') === 'all';
$('choices').addEventListener('submit', (event) => event.preventDefault());
$('choices').addEventListener('change', () => { said(''); refresh(); });
refresh();
