// The Alerts page: what the last syncs raised, until the owner dismisses it.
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
// An alert stays until it is dismissed, so its links ask for the longer period of the view they lead to.
const staking = (query, p, zoom) => '/explorer.html?colour=staking&days=365' + (query ? '&' + query : '') + at(p, zoom);
const inferredNote = (inferred, n) => (!inferred ? ''
  : ' The holder is inferred from claims of the same name nearby' + (inferred < n ? ' for ' + count(inferred) + ' of them' : '') + '; no listing names it yet.');

// What one alert says, and where it leads. The wording is the page's; the facts are as stored when it was raised.
function describe(a) {
  const d = a.detail;
  if (a.kind === 'company_stakes') {
    const where = d.places.map((p) => place(p) + ' (' + count(p.n) + ')').join('; ');
    const spread = d.townships === 0 ? '' : ', in ' + plural(d.townships, 'township') + ': ' + where + (d.townships > d.places.length ? ' and others' : '');
    const unplaced = !d.unplaced ? '' : ' ' + (d.unplaced === a.n ? (a.n === 1 ? 'Its' : 'Their') + ' township is not known yet.' : count(d.unplaced) + ' of them ' + (d.unplaced === 1 ? 'has' : 'have') + ' no township known yet.');
    return {
      text: d.company + ': ' + plural(a.n, 'new claim') + ' entered by BLM ' + days(d.from, d.to) + spread + '.' + unplaced + inferredNote(d.inferred, a.n),
      links: [
        a.companyId ? el('a', { href: '/companies.html?company=' + a.companyId }, 'Company profile') : null,
        a.companyId ? el('a', { href: staking('company=' + a.companyId, d.places[0]) }, 'Its new claims on the map') : null,
      ],
    };
  }
  if (a.kind === 'township_burst') {
    const who = (d.holders || []).map((h) => (h.name || 'no holder known yet') + ' ' + count(h.n) + (!h.inferred ? '' : h.inferred < h.n ? ' (' + count(h.inferred) + ' of them inferred)' : ' (inferred)')).join('; ');
    return {
      text: place(d) + ': ' + plural(a.n, 'new claim') + ' entered by BLM ' + days(d.from, d.to) +
        (d.fresh < a.n ? ', ' + count(d.fresh) + ' of them since the last run' : '') + '.' + (who ? ' Lead holders: ' + who + '.' : ''),
      links: [el('a', { href: staking('', d, 11.5) }, 'Recent staking there')],
    };
  }
  if (a.kind === 'ground_open') {
    return {
      text: place(d) + ': ' + plural(a.n, 'claim') + ' closed by BLM ' + (d.from === d.to ? 'about ' + date(d.from) : 'between about ' + date(d.from) + ' and ' + date(d.to)) +
        (d.acres ? ' (' + count(d.acres) + ' acres on record)' : '') + '. No active claim covers that ground now, or only an edge of it (under 10%). ' +
        plural(d.openClaims, 'active claim') + ' in the township. Whether the land is open to claims was not checked: click it on the map.',
      links: [el('a', { href: '/explorer.html?colour=falling&when=alt&free=1' + at(d, 11.5) }, 'The ground on the map')],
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
          a.dismissed ? el('span', { className: 'tag' }, 'dismissed') : null,
          el('p', { id: 'alert-' + a.id }, text),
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
