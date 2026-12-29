'use strict';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const count = (n) => number.format(n);
const date = (iso) => (iso ? dateFormat.format(new Date(iso + 'T00:00:00Z')) : '');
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

const TIERS = { large: 'Large tracked company', tracked: 'Tracked company', untracked: 'Untracked', private: 'Private Individuals' };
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
  const reply = await fetch(url, {
    method,
    headers: { 'x-nvr-app': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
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

const view = { window: 'recent', sort: 'new', show: 'all', find: '', limit: 100 };
let ranking = null;

function drawRanking() {
  const d = ranking;
  const win = view.window;
  const days = win === 'recent' ? d.days : d.altDays;
  const since = win === 'recent' ? d.totals.recentSince : d.totals.altSince;
  const unheld = win === 'recent' ? d.totals.unheldRecent : d.totals.unheldAlt;
  $('summary').textContent = claims(d.totals.open) + '. BLM entered ' + count(d.totals[win]) + ' of them in ' + span(days) +
    ' before the last copy (since ' + date(since) + '); ' + count(unheld) + ' of those have no holder known yet.';
  document.querySelector('#show option[value="review"]').textContent = 'Companies to check (' + count(d.stakers.filter((s) => s.reviewStatus === 'provisional').length) + ')';
  $('window-recent').textContent = span(d.days);
  $('window-alt').textContent = span(d.altDays);
  $('new-head').textContent = 'New claims, ' + (days === 365 ? '12 months' : days + ' days');
  $('window-note').textContent = 'New claims are counted by the day BLM entered them, typically two to three months after a claim ' +
    'is located. The newest are often not in any listing yet, so they count for no one. A claim held by two stakers counts for both.';
  $('private-line').textContent = d.private.name + ': ' + claims(d.private.open) + ', ' + count(d.private[win]) + ' new in ' + span(days) +
    '. BLM masks these names, so they are one line, outside the ranking.';

  const by = {
    new: (a, b) => b[win] - a[win] || b.open - a.open,
    open: (a, b) => b.open - a.open || b[win] - a[win],
    cap: (a, b) => (b.marketCapUsd ?? -1) - (a.marketCapUsd ?? -1) || b.open - a.open,
  }[view.sort];
  // The rank is a staker's place among all stakers, whatever is shown or looked for.
  const ranked = [...d.stakers].sort((a, b) => by(a, b) || a.name.localeCompare(b.name));
  const rank = new Map(ranked.map((s, i) => [s.key, i + 1]));
  const needle = view.find.trim().toUpperCase();
  const shown = ranked.filter((s) => {
    if (view.show === 'tracked' && !(s.companyId && s.tier !== 'untracked')) return false;
    if (view.show === 'review' && s.reviewStatus !== 'provisional') return false;
    if (view.show === 'untracked' && (s.companyId || s.ruled)) return false;
    return !needle || s.name.toUpperCase().includes(needle) || (s.ticker || '').toUpperCase().includes(needle);
  });

  fillTable('stakers', shown.slice(0, view.limit).map((s) => el('tr', {},
    cell(view.sort === 'cap' && !s.marketCapUsd ? '' : String(rank.get(s.key)), 'n'),
    cell([
      el('a', { href: stakerUrl(s) }, s.name),
      s.ruled ? el('span', { className: 'tag', title: 'You looked: it has no parent company' }, 'no parent') : null,
      s.ticker ? el('small', {}, s.ticker + (s.exchange ? ', ' + s.exchange : '')) : null,
      s.companyId && s.isPrivate && !s.ticker ? el('small', {}, 'Private') : null,
    ]),
    cell(TIERS[s.tier]),
    cell([money(s.marketCapUsd), s.marketCapUsd ? el('small', {}, s.marketCapAsof ? 'read ' + date(s.marketCapAsof) : 'no date') : null], 'n'),
    cell(count(s[win]), 'n'),
    cell(count(s.open), 'n')
  )));
  $('shown').textContent = shown.length === 0 ? 'No staker matches.'
    : 'Showing ' + count(Math.min(view.limit, shown.length)) + ' of ' + count(shown.length) + '.';
  $('more').hidden = shown.length <= view.limit;
}

function saveView() {
  sessionStorage.setItem('companies-view', JSON.stringify({ window: view.window, sort: view.sort, show: view.show, find: view.find }));
}

async function showRanking() {
  try {
    Object.assign(view, JSON.parse(sessionStorage.getItem('companies-view') || '{}'));
  } catch { /* a broken note is ignored */ }
  ranking = await ask('/api/companies');
  $('controls').elements.window.value = view.window;
  $('sort').value = view.sort;
  $('show').value = view.show;
  $('find').value = view.find;
  $('controls').addEventListener('submit', (event) => event.preventDefault());
  $('controls').addEventListener('input', () => {
    Object.assign(view, { window: $('controls').elements.window.value, sort: $('sort').value, show: $('show').value, find: $('find').value, limit: 100 });
    saveView();
    drawRanking();
  });
  $('more').addEventListener('click', () => { view.limit += 100; drawRanking(); });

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
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

// -------------------------------------------------------------- profile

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

  fillTable('latest', p.latest.map((c) => el('tr', {},
    cell(c.serial), cell([c.name || '', c.inferred ? el('span', { className: 'tag', title: 'No listing names a holder yet; inferred from neighbouring claims' }, 'holder inferred') : null]),
    cell(c.type || ''), cell(c.state || ''), cell(date(c.entered), 'when'), cell(date(c.located), 'when'))));
  return claims(t.open) + ', ' + count(t.recent) + ' entered by BLM in ' + span(p.days) + ' and ' + count(t.alt) + ' in ' + span(p.altDays) + '.';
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
  $('company-status').textContent = (c.reviewStatus === 'provisional'
    ? 'Proposed by the research file and not yet checked by you. Saving confirms it: a later reload of the file then leaves it as you set it.'
    : 'Checked by you. A reload of the research file leaves it as it is.') +
    (c.identityNote ? ' The research file says: ' + c.identityNote.replaceAll('_', ' ') + '.' : '') + (c.kind ? ' Kind: ' + c.kind.replaceAll('_', ' ') + '.' : '');

  const facts = [
    ['Listed', c.ticker ? c.ticker + (c.exchange ? ', ' + c.exchange : '') : c.isPrivate ? 'No, private' : null],
    ['Worth', c.marketCapUsd ? money(c.marketCapUsd) + (c.marketCapAsof ? ', read ' + date(c.marketCapAsof) : '') : null],
    ['Website', c.website ? el('a', { href: c.website, target: '_blank', rel: 'noopener noreferrer' }, c.website.replace(/^https?:\/\//, '').replace(/\/$/, '')) : null],
    ['Notes', c.notes || null],
  ].filter(([, value]) => value);
  $('company-facts').replaceChildren(...facts.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]));
  $('company-facts').hidden = facts.length === 0;
  $('company-edit').firstElementChild.textContent = c.reviewStatus === 'provisional' ? 'Check and confirm, or change' : 'Change the details, or delete';

  const form = $('company-form');
  const remove = el('button', { type: 'button', className: 'quiet' }, 'Delete company');
  const read = companyForm(form, c, [el('button', { type: 'submit' }, c.reviewStatus === 'provisional' ? 'Save and confirm' : 'Save'), remove]);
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
