// The Alerts page: what the last syncs raised, until the owner dismisses it.
const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const count = (n) => number.format(n);
const date = (iso) => (iso ? dateFormat.format(new Date(iso + 'T00:00:00Z')) : '');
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
  ground_open: 'Ground likely open',
  operation_new: 'New Notice or Plan',
  operation_gone: 'No longer listed',
};
const CASE = { notice: 'Notice', plan: 'Plan of Operations' };
const at = (p, zoom = 9) => '#' + zoom + '/' + p.lat + '/' + p.lon;
const place = (p) => p.label + ', ' + p.state;
const explorer = (p, text) => el('a', { href: '/explorer.html' + at(p, 11.5) }, text);

// What one alert says, and where it leads. The wording is the page's; the facts are as stored when it was raised.
function describe(a) {
  const d = a.detail;
  if (a.kind === 'company_stakes') {
    const where = d.places.map((p) => place(p) + ' (' + count(p.n) + ')').join('; ');
    return {
      text: d.company + ': ' + plural(a.n, 'new claim') + ' entered by BLM ' + days(d.from, d.to) + ', in ' + plural(d.townships, 'township') +
        (where ? ': ' + where + (d.townships > d.places.length ? ' and others' : '') : '') + '.',
      links: [
        a.companyId ? el('a', { href: '/companies.html?company=' + a.companyId }, 'Company profile') : null,
        a.companyId ? el('a', { href: '/activity.html?company=' + a.companyId + (d.places[0] ? at(d.places[0]) : '') }, 'Its new claims on the Activity map') : null,
      ],
    };
  }
  if (a.kind === 'township_burst') {
    const who = (d.holders || []).map((h) => (h.name || 'no holder known yet') + ' ' + count(h.n)).join('; ');
    return {
      text: place(d) + ': ' + plural(a.n, 'new claim') + ' entered by BLM ' + days(d.from, d.to) + '.' + (who ? ' Lead holders: ' + who + '.' : ''),
      links: [el('a', { href: '/activity.html' + at(d) }, 'Activity map'), explorer(d, 'Explorer')],
    };
  }
  if (a.kind === 'ground_open') {
    return {
      text: place(d) + ': ' + plural(a.n, 'claim') + ' closed by BLM about ' + days(d.from, d.to).replace(/^on /, '') +
        ', on ground likely open: no open claim is recorded on it' + (d.acres ? ' (' + count(d.acres) + ' acres on record)' : '') + '. ' +
        plural(d.openClaims, 'open claim') + ' in the township. Land status is not checked.',
      links: [el('a', { href: '/falling-open.html?ground=open' + at(d) }, 'Falling open map'), explorer(d, 'Explorer, for the land status')],
    };
  }
  const what = CASE[d.kind] || 'Case';
  const facts = [d.name, d.operator, d.commodity, a.state, d.acres ? count(d.acres) + ' acres' : null].filter(Boolean).join(', ');
  return {
    text: a.kind === 'operation_new'
      ? 'New ' + what + ', ' + (d.disposition || 'status not given').toLowerCase() + ', entered by BLM on ' + date(d.entered) + ': ' + facts + '.'
      : what + ' no longer in BLM\'s list of open cases, first missed on ' + date(d.gone) + ': ' + facts + '. BLM gives no reason: it may be closed, expired or withdrawn.',
    links: [d.lon !== null && d.lon !== undefined ? el('a', { href: '/activity.html' + at(d, 10) }, 'Activity map') : null,
      d.lon !== null && d.lon !== undefined ? explorer(d, 'Explorer') : null],
  };
}

let latest = null;
let asked = 0;

function said(message, bad = false) {
  $('said').textContent = message;
  $('said').className = 'said' + (bad ? ' bad' : '');
}
const changed = (open) => document.dispatchEvent(new CustomEvent('alerts-changed', { detail: { open } }));

function draw() {
  const d = latest;
  $('summary').textContent = d.open === 0 ? 'No alert is waiting.' : plural(d.open, 'alert') + ' not dismissed.';
  $('about').textContent = (d.lastRun ? 'Alerts were last worked out on ' + date(d.lastRun.day) + ', after a sync. ' : 'No alerts have been worked out yet: they follow each sync. ') +
    'One alert stands for a company, a township or a case, never for a single claim. A burst is ' + d.burst +
    ' or more new claims in one township in one run. New goes by the day BLM entered the claim or case.';
  const shownOpen = d.alerts.filter((a) => !a.dismissed);
  $('dismiss-all').hidden = shownOpen.length === 0;
  $('dismiss-all').textContent = 'Dismiss all ' + (d.kind ? 'of this kind' : 'alerts') + ' (' + count(shownOpen.length) + ')';

  if (d.alerts.length === 0) {
    $('list').replaceChildren(el('p', {}, d.show === 'all' ? 'No alert has been raised' + (d.kind ? ' of this kind' : '') + ' yet.'
      : 'Nothing waiting' + (d.kind ? ' of this kind' : '') + '. Tick the box above to see the dismissed ones.'));
    return;
  }
  // Grouped by the day they were raised, newest first.
  const byDay = new Map();
  for (const a of d.alerts) byDay.set(a.raised, [...(byDay.get(a.raised) || []), a]);
  $('list').replaceChildren(...[...[...byDay].flatMap(([day, alerts]) => [
    el('h2', {}, 'Raised on ' + date(day)),
    el('ul', { className: 'alert-list' }, ...alerts.map((a) => {
      const { text, links } = describe(a);
      const kept = links.filter(Boolean);
      return el('li', { className: a.dismissed ? 'dismissed' : null },
        el('div', {},
          el('span', { className: 'tag kind ' + a.kind }, KINDS[a.kind]),
          a.dismissed ? el('span', { className: 'tag' }, 'dismissed') : null,
          el('p', {}, text),
          kept.length > 0 ? el('p', { className: 'links' }, ...kept.flatMap((link, i) => (i === 0 ? [link] : [' · ', link]))) : null),
        el('button', { type: 'button', className: 'plain', onclick: () => toggle(a) }, a.dismissed ? 'Bring back' : 'Dismiss'));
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
  try {
    await send('/api/alerts/' + a.id + (a.dismissed ? '/restore' : '/dismiss'));
    said(a.dismissed ? 'Brought back.' : 'Dismissed. Tick "Show dismissed alerts too" to see it again.');
  } catch (err) {
    said(err.message, true);
  }
  await refresh();
}

$('dismiss-all').addEventListener('click', async () => {
  const shown = latest ? latest.alerts.filter((a) => !a.dismissed) : [];
  if (shown.length === 0) return;
  try {
    // Only what this page was showing: an alert raised since stays.
    const done = await send('/api/alerts/dismiss', { kind: $('kind').value || null, upTo: Math.max(...latest.alerts.map((a) => a.id)) });
    said(plural(done.dismissed, 'alert') + ' dismissed.');
  } catch (err) {
    said(err.message, true);
  }
  await refresh();
});

const q = new URLSearchParams(location.search);
if (q.get('kind') in KINDS) $('kind').value = q.get('kind');
$('all').checked = q.get('show') === 'all';
$('choices').addEventListener('submit', (event) => event.preventDefault());
$('choices').addEventListener('change', () => { said(''); refresh(); });
refresh();
