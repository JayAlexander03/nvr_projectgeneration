import { atBlm } from '/blm.js';
import { namedLines, OPTIONAL } from '/naming.js';
import { unfoldingRow, shortTable } from '/rows.js';
import { TIERS, SORTS, doubtOf, rankStakers, stakersCsv, SHOWS } from '/stakers.js';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const count = (n) => number.format(n);
const date = (iso) => (iso ? dateFormat.format(new Date(iso + 'T00:00:00Z')) : '');
const plural = (n, one, many = one + 's') => count(n) + ' ' + (n === 1 ? one : many);
const claims = (n) => count(n) + (n === 1 ? ' active claim' : ' active claims');

// Text from the sources is always set as text, never as markup.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') node.className = value;
    else if (name in node && name !== 'list') node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const fillTable = (id, rows) => $(id).tBodies[0].replaceChildren(...rows);
const cell = (content, className) => el('td', { className }, ...[].concat(content));

const LINKED_BY = { review_file: 'the research file', owner: 'you', same_name: 'a spelling already linked' };

function money(usd) {
  if (usd === null || usd === undefined) return '';
  if (usd >= 9.95e9) return 'US$' + Math.round(usd / 1e9) + ' billion';
  if (usd >= 999.5e6) return 'US$' + (usd / 1e9).toFixed(1) + ' billion';
  if (usd >= 0.5e6) return 'US$' + Math.round(usd / 1e6) + ' million';
  return 'under US$1 million';
}
const span = (days) => (days === 365 ? 'the last 12 months' : 'the last ' + days + ' days');

async function ask(url, method = 'GET', body) {
  let reply;
  try {
    reply = await fetch(url, {
      method,
      headers: { 'x-nvr-app': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('The app is not answering. Start it with: npm start');
  }
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw new Error(data.error || 'The app did not answer (' + reply.status + ').');
  return data;
}

function say(message, bad = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('bad', bad);
}
// A message to show after the page has moved on.
function leaveSaying(message, url) {
  sessionStorage.setItem('companies-notice', message);
  if (url) location.assign(url);
  else location.reload();
}

const stakerUrl = (s) => '/companies.html?' + (s.companyId ? 'company=' + s.companyId : 'name=' + encodeURIComponent(s.name));

// --------------------------------------------------------- company form

function field(label, input, hint) {
  return el('label', {}, label, input, hint ? el('small', {}, hint) : null);
}

// Fills `form` with the fields of a company; returns a function that reads them.
function companyForm(form, company, buttons) {
  const c = company || { isTracked: true };
  const f = {
    name: el('input', { type: 'text', required: true, maxLength: 200, value: c.name || '' }),
    ticker: el('input', { type: 'text', maxLength: 20, value: c.ticker || '' }),
    exchange: el('input', { type: 'text', maxLength: 40, value: c.exchange || '' }),
    cap: el('input', { type: 'number', min: '0.000001', step: 'any', inputMode: 'decimal', value: c.marketCapUsd ? String(c.marketCapUsd / 1e6) : '' }),
    asof: el('input', { type: 'date', value: c.marketCapAsof || '' }),
    isPrivate: el('input', { type: 'checkbox', checked: Boolean(c.isPrivate) }),
    isTracked: el('input', { type: 'checkbox', checked: c.isTracked !== false }),
    isLarge: el('select', {},
      el('option', { value: '' }, 'Decide from the market capitalization'),
      el('option', { value: 'yes' }, 'Yes, whatever the figure'),
      el('option', { value: 'no' }, 'No, whatever the figure')),
    website: el('input', { type: 'text', inputMode: 'url', maxLength: 300, placeholder: 'www.example.com', value: c.website || '' }),
    notes: el('textarea', { rows: 3, maxLength: 2000, value: c.notes || '' }),
  };
  f.isLarge.value = c.isLarge === true ? 'yes' : c.isLarge === false ? 'no' : '';
  // A figure is kept only with the day it was read.
  const needDate = () => { f.asof.required = f.cap.value !== ''; };
  f.cap.addEventListener('input', needDate);
  needDate();
  form.replaceChildren(
    field('Name', f.name),
    field('Website', f.website, c.website ? el('a', { href: c.website, target: '_blank', rel: 'noopener noreferrer' }, 'Open it') : null),
    field('Ticker', f.ticker),
    field('Exchange', f.exchange),
    field('Market capitalization, US$ million', f.cap),
    field('Figure read on', f.asof, 'Needed with a figure.'),
    field('Large (over US$100 million)', f.isLarge, 'For a private group with no figure, say so here.'),
    el('label', { className: 'check' }, f.isTracked, ' Tracked: its claims count at the tracked tiers'),
    el('label', { className: 'check' }, f.isPrivate, ' Private, not listed on an exchange'),
    el('label', { className: 'wide' }, 'Notes', f.notes),
    el('div', { className: 'wide actions' }, ...buttons, el('p', { className: 'said', role: 'status' }))
  );
  f.website.id = form.id + '-website';
  return () => ({
    name: f.name.value,
    ticker: f.ticker.value,
    exchange: f.exchange.value,
    marketCapUsd: f.cap.value === '' ? null : Number(f.cap.value) * 1e6,
    marketCapAsof: f.asof.value || null,
    isPrivate: f.isPrivate.checked,
    isTracked: f.isTracked.checked,
    isLarge: f.isLarge.value === '' ? null : f.isLarge.value === 'yes',
    notes: f.notes.value,
    website: f.website.value,
  });
}

// Runs one edit with every button of the page off, and reports a refusal
// beside the form it came from, where the owner is looking.
async function withButtons(form, work) {
  const buttons = [...document.querySelectorAll('main button')].filter((b) => !b.disabled);
  const said = form.querySelector('.said');
  const tell = (message, bad) => {
    said.textContent = message;
    said.classList.toggle('bad', bad);
  };
  buttons.forEach((b) => { b.disabled = true; });
  say('');
  tell('Saving.', false);
  try {
    await work();
  } catch (err) {
    tell(err.message, true);
    buttons.forEach((b) => { b.disabled = false; });
  }
}

// -------------------------------------------------------------- ranking

const USUAL = { sort: 'recent', dir: 'desc', show: 'all', rows: '25' };
const KEEP = 'nvr.companies'; // remembered between visits; the name looked for only while the page is open
const view = { ...USUAL, find: '' };
const ROWS = ['25', '50', '100', 'all'];
const ALLOWED = { sort: Object.keys(SORTS), dir: ['asc', 'desc'], show: [...$('show').options].map((o) => o.value), rows: ROWS };
let limit = null; // rows asked for with "Show more", until a choice changes
let ranking = null;
let ranked = [];

const doubtTag = (s) => (doubtOf(s) ? el('span', { className: 'tag doubt', title: 'The research file is not sure of this company: ' + s.identityNote.replaceAll('_', ' ') + '. Saving it on its page confirms it.' }, doubtOf(s)) : null);

// Claims in Alaska, say, count here but are not on the map or in Activity.
const outsideTag = (s) => (s.outside * 2 > s.open ? el('span', { className: 'tag', title: count(s.outside) + ' of its ' + claims(s.open) + ' are outside the 11 western states, so they are not on the map or in Activity.' }, 'outside the map') : null);

function headCells() {
  const heads = [['Rank', null, 'n'], ['Staker', 'name'], ['Tier', 'tier'], ['Market capitalization', 'cap', 'n'],
    ['New claims, ' + ranking.days + ' days', 'recent', 'n'], ['New claims, ' + (ranking.altDays === 365 ? '12 months' : ranking.altDays + ' days'), 'alt', 'n'], ['Active claims', 'open', 'n']];
  return heads.map(([title, sort, className]) => {
    if (!sort) return el('th', { scope: 'col', className, title: 'Place among all stakers, by the figure the table is sorted by' }, title);
    const on = view.sort === sort;
    const button = el('button', { type: 'button', className: 'sort' + (on ? ' on' : '') }, title, el('span', { 'aria-hidden': 'true' }, on ? (view.dir === 'asc' ? ' ▲' : ' ▼') : ' ↕'));
    button.addEventListener('click', () => {
      Object.assign(view, { sort, dir: on ? (view.dir === 'asc' ? 'desc' : 'asc') : SORTS[sort].first });
      changed();
      $('stakers').querySelector('.sort.on').focus();
    });
    return el('th', { scope: 'col', className, 'aria-sort': on ? (view.dir === 'asc' ? 'ascending' : 'descending') : null }, button);
  });
}

function drawRanking() {
  const d = ranking;
  const t = d.totals;
  $('summary').replaceChildren(plural(t.recent, 'claim') + ' entered in ' + span(d.days) + (t.unheldRecent > 0 ? ', ' + count(t.unheldRecent) + ' of them with no holder yet, so they count for no one below. ' : '. '),
    ...(t.unheldRecent > 0 ? [el('a', { href: '/activity.html?holder=unknown&days=90&sort=claims', title: OPTIONAL }, 'Look one up on Activity')] : []));
  $('window-note').textContent = 'In all ' + claims(t.open) + '. Counted back from the last copy: ' + span(d.days) + ' since ' + date(t.recentSince) + ', and ' + span(d.altDays) + ' since ' + date(t.altSince) + ', in which ' + count(t.alt) + ' were entered, ' + count(t.unheldAlt) + ' of them with no holder yet.';
  document.querySelector('#show option[value="doubt"]').textContent = 'Companies in doubt (' + count(d.stakers.filter(SHOWS.doubt).length) + ')';

  ranked = rankStakers(d.stakers, view);
  const rows = limit ?? view.rows;
  const shown = rows === 'all' ? ranked : ranked.slice(0, Number(rows));
  $('stakers').tHead.rows[0].replaceChildren(...headCells());
  fillTable('stakers', shown.map((s) => el('tr', {},
    cell(s.rank === null ? '' : count(s.rank), 'n'),
    cell([
      el('a', { href: stakerUrl(s) }, s.name),
      doubtTag(s),
      outsideTag(s),
      s.ruled ? el('span', { className: 'tag', title: 'You looked: it has no parent company' }, 'no parent') : null,
      s.ticker ? el('small', {}, s.ticker + (s.exchange ? ', ' + s.exchange : '')) : null,
      s.companyId && s.isPrivate && !s.ticker ? el('small', {}, 'Private') : null,
    ]),
    cell(TIERS[s.tier]),
    cell([money(s.marketCapUsd), s.marketCapUsd ? el('small', {}, s.marketCapAsof ? 'read ' + date(s.marketCapAsof) : 'no date') : null], 'n'),
    cell(count(s.recent), 'n'), cell(count(s.alt), 'n'), cell(count(s.open), 'n')
  )));
  const p = d.private;
  $('stakers').tFoot.replaceChildren(el('tr', {}, cell(''), cell([p.name, el('small', {}, 'Outside the ranking: BLM masks these names, so they are one line.')]), cell(''), cell(''), cell(count(p.recent), 'n'), cell(count(p.alt), 'n'), cell(count(p.open), 'n')));
  $('shown').textContent = ranked.length === 0 ? 'No staker matches.' : count(shown.length) + ' of ' + plural(ranked.length, 'staker') + ' shown.';
  $('clear').hidden = view.show === 'all' && view.find === '';
  $('more').hidden = shown.length >= ranked.length;
  $('show').value = view.show;
  $('rows').value = view.rows;
}

// A choice was made. The rows start again at the number the owner picked.
function changed() {
  limit = null;
  try {
    localStorage.setItem(KEEP, JSON.stringify(Object.fromEntries(Object.keys(USUAL).map((key) => [key, view[key]]))));
    sessionStorage.setItem(KEEP + '.find', view.find);
  } catch { /* not kept, then */ }
  drawRanking();
}

// Links elsewhere lead to the form by its heading, which is folded.
function followHash() {
  if (location.hash !== '#add-title') return;
  $('add').open = true;
  $('add-title').scrollIntoView();
}

async function showRanking() {
  try {
    const kept = JSON.parse(localStorage.getItem(KEEP)) ?? {};
    for (const key of Object.keys(USUAL)) if (ALLOWED[key].includes(kept[key])) view[key] = kept[key];
    view.find = sessionStorage.getItem(KEEP + '.find') ?? '';
  } catch { /* a broken note is ignored */ }
  ranking = await ask('/api/companies');
  $('find').value = view.find;
  $('controls').addEventListener('submit', (event) => event.preventDefault());
  $('controls').addEventListener('input', () => { Object.assign(view, { show: $('show').value, find: $('find').value }); changed(); });
  $('rows').addEventListener('change', () => { view.rows = $('rows').value; changed(); });
  $('clear').addEventListener('click', () => { Object.assign(view, { show: 'all', find: '' }); $('find').value = ''; changed(); $('find').focus(); });
  $('more').addEventListener('click', () => { limit = ROWS[ROWS.indexOf(limit ?? view.rows) + 1]; drawRanking(); });
  $('export').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([stakersCsv(ranking, ranked)], { type: 'text/csv;charset=utf-8' }));
    el('a', { href: url, download: 'companies-' + new Date().toLocaleDateString('sv') + '.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  const form = $('add-form');
  const read = companyForm(form, null, [el('button', { type: 'submit' }, 'Add company')]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    withButtons(form, async () => {
      const added = await ask('/api/companies', 'POST', read());
      leaveSaying('Company added. Tag its claimant names from their own pages.', '/companies.html?company=' + added.id);
    });
  });

  drawRanking();
  $('ranking').hidden = false;
  drawNamings((await ask('/api/namings')).namings, false);
  followHash();
  addEventListener('hashchange', followHash);
}

// -------------------------------------------------------------- profile

const claimRow = (c) => el('tr', {},
  cell([atBlm(el, c.serial), c.closed ? el('span', { className: 'tag' }, 'closed since') : null]), cell([c.name || '', c.byOwner ? el('span', { className: 'tag', title: 'You gave this name on the Activity page. No listing names a holder yet' }, 'named by you') : c.inferred ? el('span', { className: 'tag', title: 'No listing names a holder yet; inferred from neighbouring claims' }, 'holder inferred') : null]),
  cell(c.type || ''), cell(c.state || ''), cell(date(c.entered), 'when'), cell(date(c.located), 'when'));
const claimTable = (rows) => el('table', { 'aria-label': 'Claims' }, el('thead', {}, el('tr', {}, ...['Serial number', 'Claim', 'Type', 'State', 'Entered by BLM', 'Located'].map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, ...rows));

// The stakings as on the Activity page, each unfolding to its claims.
const PERIODS = [30, 90, 180, 365]; // those of Recent staking on the map
function drawStakings(p) {
  const found = p.stakings; // not there while an older copy of the app is still running
  const rows = found?.rows ?? [];
  $('stakings-section').hidden = !found || found.since === null;
  $('newest').open = rows.length === 0;
  if (!found || found.since === null) return;
  const least = rows.reduce((n, r) => n + r.n, 0);
  const outside = p.outside?.length > 0 ? ' Claims outside the 11 western states (' + p.outside.join(', ') + ') are never among them.' : '';
  $('stakings-note').textContent = rows.length === 0 ? 'None filed under this name since ' + date(found.since) + '. Claims held with others can stand under the other holder' + (p.totals.recent > 0 ? '; the newest claims are below.' : '.') + outside
    : plural(rows.length, 'staking') + ' of ' + plural(least, 'claim') + ' since ' + date(found.since) + ', as on the Activity page: claims that touch, entered by BLM within some days of each other. Claims held with others can stand under the other holder.' + outside;
  if (rows.length === 0) { $('stakings').replaceChildren(); return; }
  const party = p.kind === 'company' ? '&company=' + p.company.id : '&name=' + encodeURIComponent(p.name);
  const line = (r) => {
    const [first, ...others] = r.detail.places;
    const back = Math.round((Date.now() - Date.parse(r.firstDay + 'T00:00:00Z')) / 86400000);
    const at = r.lon !== null ? r : first ?? null;
    const map = at ? '/explorer.html?colour=staking&days=' + (PERIODS.find((n) => n >= back) ?? 365) + party + '#12/' + at.lat + '/' + at.lon : null;
    const days = r.firstDay === r.lastDay ? date(r.lastDay) : date(r.firstDay) + ' to ' + date(r.lastDay);
    const more = r.detail.townships - 1;
    return unfoldingRow(el, { id: 'staking-' + r.id, columns: 4, label: 'Claims of the staking of ' + days,
      cellsOf: (arrow) => [el('td', { className: 'when' }, arrow, days), el('td', { className: 'n' }, map ? el('a', { href: map, title: 'Show on the map' }, count(r.n)) : count(r.n), r.inferred > 0 ? el('span', { className: 'sub' }, r.inferred === r.n ? 'holder inferred' : count(r.inferred) + ' inferred') : null),
        el('td', {}, first ? first.label + ', ' + first.state : (r.state ? r.state + ', township' : 'Township') + ' not known yet', more > 0 ? el('span', { className: 'sub' }, 'and ' + (others.length === more ? others.map((x) => x.label + ', ' + x.state).join('; ') : plural(more, 'more township'))) : null),
        el('td', { className: 'when' }, r.detail.locatedFrom ? (r.detail.locatedFrom === r.detail.locatedTo ? date(r.detail.locatedFrom) : date(r.detail.locatedFrom) + ' to ' + date(r.detail.locatedTo)) : '')],
      fill: async (box) => {
        if (box.childNodes.length > 0 && !box.querySelector('.bad')) return;
        box.replaceChildren(el('p', { className: 'note' }, 'Reading its claims.'));
        try {
          const { claims: list } = await ask('/api/companies/staking/' + r.id);
          box.replaceChildren(...shortTable(el, claimTable, list.map(claimRow), 25, 'Show all ' + count(list.length) + ' claims'));
        } catch (err) { box.replaceChildren(el('p', { className: 'bad' }, err.message)); }
      } });
  };
  const table = el('table', { 'aria-labelledby': 'stakings-title' }, el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Entered by BLM'), el('th', { scope: 'col', className: 'n' }, 'Claims'), el('th', { scope: 'col' }, 'Location'), el('th', { scope: 'col' }, 'Staked on the ground'))), el('tbody', {}));
  const FIRST = 10;
  table.tBodies[0].append(...rows.slice(0, FIRST).flatMap(line));
  const button = rows.length > FIRST ? el('button', { type: 'button', className: 'plain show-all' }, 'Show all ' + count(rows.length) + ' stakings') : null;
  button?.addEventListener('click', () => {
    const added = rows.slice(FIRST).flatMap(line);
    table.tBodies[0].append(...added);
    button.remove();
    added[0].querySelector('.fold').focus({ preventScroll: true });
  });
  $('stakings').replaceChildren(table, ...(button ? [button] : []));
}

function drawCommon(p) {
  const t = p.totals;
  $('state-recent').textContent = 'New, ' + p.days + ' days';
  $('state-alt').textContent = 'New, ' + (p.altDays === 365 ? '12 months' : p.altDays + ' days');
  fillTable('by-state', p.states.map((s) => el('tr', {},
    cell(s.state || 'Not known'), cell(count(s.open), 'n'), cell(count(s.recent), 'n'), cell(count(s.alt), 'n'), cell(count(s.inferred), 'n'))));

  // Years long past are drawn as one line.
  const firstYear = new Date().getUTCFullYear() - 15;
  const lines = [];
  const early = p.years.filter((y) => y.year !== null && y.year < firstYear).reduce((n, y) => n + y.claims, 0);
  if (early > 0) lines.push({ label: 'Before ' + firstYear, claims: early });
  for (const y of p.years) if (y.year !== null && y.year >= firstYear) lines.push({ label: String(y.year), claims: y.claims });
  const undated = p.years.find((y) => y.year === null);
  if (undated) lines.push({ label: 'No location date', claims: undated.claims });
  const most = Math.max(1, ...lines.map((l) => l.claims));
  fillTable('by-year', lines.map((l) => {
    const bar = el('span', { className: 'fill' });
    bar.style.width = (l.claims / most) * 100 + '%';
    return el('tr', {}, cell(l.label), cell(el('span', { className: 'count' }, el('span', {}, count(l.claims)), el('span', {}, bar))));
  }));

  // The busiest single year, not the many years drawn as one line, nor the claims without a date.
  const top = p.years.filter((y) => y.year !== null).reduce((a, y) => (a && a.claims >= y.claims ? a : y), null);
  $('years-figure').textContent = [top ? 'most in ' + top.year + ': ' + count(top.claims) + ', of the claims still open' : null, undated ? count(undated.claims) + ' with no location date' : null].filter(Boolean).join('; ');

  $('latest').replaceChildren(claimTable(p.latest.map(claimRow)));
  drawStakings(p);
  drawNamings(p.namings ?? [], p.kind === 'name' && p.namings?.length === 1 && p.totals.open === p.totals.inferred && !p.claimants.some((a) => a.customerIds.length > 0));
  return claims(t.open) + ', ' + count(t.recent) + ' entered by BLM in ' + span(p.days) + ' and ' + count(t.alt) + ' in ' + span(p.altDays) + '.';
}

// Names the owner gave on the Activity page, each with its way back.
function drawNamings(list, goes) {
  $('namings-section').hidden = list.length === 0;
  $('namings-figure').textContent = plural(list.length, 'time') + (list.some((n) => n.differs > 0) ? '; a listing says otherwise for some' : '');
  const undo = (n, button) => {
    if (!confirm('Undo the name you gave to ' + plural(n.claims, 'claim') + '?')) return;
    button.disabled = true;
    // A name only the owner gave goes with its last claims, and its page with it.
    ask('/api/namings/' + n.id, 'DELETE').then(() => leaveSaying('Undone.', goes ? '/companies.html' : undefined)).catch((err) => { button.disabled = false; $('namings-said').textContent = err.message; });
  };
  $('namings').replaceChildren(...namedLines({ el, atBlm, plural, count, long: date, undo }, list));
}

function drawClaimants(p, unlink) {
  fillTable('claimants', p.claimants.map((a) => el('tr', {},
    cell(a.name), cell(a.spellings.join('; ')), cell(a.customerIds.join(', ')),
    cell(a.basis.map((b) => LINKED_BY[b] || b).join(', ')), cell(count(a.open), 'n'),
    cell(unlink ? el('button', { type: 'button', className: 'quiet', ariaLabel: 'Unlink ' + a.name, onclick: () => unlink(a.name) }, 'Unlink') : ''))));
}

function showCompany(p) {
  const c = p.company;
  $('headline').textContent = c.name;
  document.title = c.name + ' - Companies';
  $('summary').textContent = TIERS[c.tier] + '. ' + drawCommon(p);
  $('company-title').replaceChildren('Company', ...(doubtOf(c) ? [' ', doubtTag(c)] : []));
  const isDoubted = doubtOf(c) !== null;
  $('company-status').textContent = (isDoubted ? 'The research file is not sure of this company. Saving confirms it: a later reload of the file then leaves it as you set it.'
    : c.reviewStatus === 'provisional' ? 'From the research file. What you change here stays when the file is loaded again.'
    : 'Saved by you. A reload of the research file leaves it as it is.') +
    (c.identityNote ? ' The research file says: ' + c.identityNote.replaceAll('_', ' ') + '.' : '') + (c.kind ? ' Kind: ' + c.kind.replaceAll('_', ' ') + '.' : '');

  const facts = [
    ['Listed', c.ticker ? c.ticker + (c.exchange ? ', ' + c.exchange : '') : c.isPrivate ? 'No, private' : null],
    ['Worth', c.marketCapUsd ? money(c.marketCapUsd) + (c.marketCapAsof ? ', read ' + date(c.marketCapAsof) : '') : null],
    ['Website', c.website ? el('a', { href: c.website, target: '_blank', rel: 'noopener noreferrer' }, c.website.replace(/^https?:\/\//, '').replace(/\/$/, '')) : null],
    ['Notes', c.notes || null],
  ].filter(([, value]) => value);
  $('company-facts').replaceChildren(...facts.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]));
  $('company-facts').hidden = facts.length === 0;
  $('company-edit').firstElementChild.textContent = isDoubted ? 'Check and confirm, or change' : 'Change the details, or delete';

  const form = $('company-form');
  const remove = el('button', { type: 'button', className: 'quiet' }, 'Delete company');
  const read = companyForm(form, c, [el('button', { type: 'submit' }, isDoubted ? 'Save and confirm' : 'Save'), remove]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    withButtons(form, async () => {
      await ask('/api/companies/' + c.id, 'PUT', read());
      leaveSaying('Saved.');
    });
  });
  remove.addEventListener('click', () => {
    const names = p.claimants.length;
    const what = names === 0 ? 'No claimant name is tagged to it.'
      : (names === 1 ? 'Its claimant name goes' : 'Its ' + names + ' claimant names go') + ' back to untracked.';
    if (!confirm('Delete ' + c.name + '? ' + what)) return;
    withButtons(form, async () => {
      await ask('/api/companies/' + c.id, 'DELETE');
      leaveSaying(c.name + ' was deleted.', '/companies.html');
    });
  });

  drawClaimants(p, (name) => {
    if (!confirm('Unlink ' + name + ' from ' + c.name + '? It is then recorded as having no parent company; tag it to another from its own page.')) return;
    withButtons($('claimants-section'), async () => {
      await ask('/api/claimants/company', 'PUT', { name, companyId: null });
      leaveSaying(name + ' was unlinked.');
    });
  });
  if (p.claimants.length === 0) $('claimants').tBodies[0].append(el('tr', {}, el('td', { colSpan: 6 }, 'No claimant name is tagged to this company yet. Find the name in the ranking and tag it from its page.')));
  $('company-section').hidden = false;
}

async function showName(p) {
  $('headline').textContent = p.name;
  document.title = p.name + ' - Companies';
  $('summary').textContent = 'Untracked claimant. ' + drawCommon(p);
  $('tag-status').textContent = p.ruled
    ? 'You recorded that this claimant has no parent company. It can still be tagged to one.'
    : 'Not linked to a parent company, so its claims count as untracked.';
  drawClaimants(p, null);
  $('tag-section').hidden = false;

  const companies = (await ask('/api/companies')).stakers.filter((s) => s.companyId);
  companies.sort((a, b) => a.name.localeCompare(b.name));
  $('company-names').replaceChildren(...companies.map((c) => el('option', { value: c.name })));
  const form = $('tag-form');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const typed = $('tag-company').value.trim().toUpperCase();
    const company = companies.find((c) => c.name.toUpperCase() === typed);
    if (!company) {
      const said = form.querySelector('.said');
      said.textContent = 'No company has that name. Pick one from the list, or add it on the Companies page first.';
      said.classList.add('bad');
      return;
    }
    withButtons(form, async () => {
      await ask('/api/claimants/company', 'PUT', { name: p.name, companyId: company.companyId });
      leaveSaying(p.name + ' is now tagged to ' + company.name + '.', '/companies.html?company=' + company.companyId);
    });
  });
  $('tag-none').hidden = p.ruled;
  $('tag-none').addEventListener('click', () => withButtons(form, async () => {
    await ask('/api/claimants/company', 'PUT', { name: p.name, companyId: null });
    leaveSaying('Recorded: ' + p.name + ' has no parent company.');
  }));
}

// ---------------------------------------------------------------- start

(async () => {
  const waiting = sessionStorage.getItem('companies-notice');
  sessionStorage.removeItem('companies-notice');
  const query = new URLSearchParams(location.search);
  try {
    if (query.has('company') || query.has('name')) {
      $('back').hidden = false;
      const which = query.has('company') ? 'company=' + encodeURIComponent(query.get('company')) : 'name=' + encodeURIComponent(query.get('name'));
      const p = await ask('/api/companies/staker?' + which);
      $('back').append(' · ', el('a', { href: '/explorer.html?colour=staking&days=365&' + which }, 'Its new claims on the map'));
      if (p.kind === 'company') showCompany(p);
      else await showName(p);
      $('profile').hidden = false;
      // The Explorer links here to have a website filled in.
      if (location.hash === '#website') { $('company-edit').open = true; $('company-form-website')?.focus(); }
    } else {
      await showRanking();
    }
    if (waiting) say(waiting);
  } catch (err) {
    $('summary').textContent = '';
    say(err.message, true);
  }
})();
