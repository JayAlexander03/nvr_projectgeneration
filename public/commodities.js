'use strict';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const count = (n) => number.format(n);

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

let data = null;
let prices = null; // null until read, or when it could not be
let criticalOnly = false;
let chosen = ''; // the mineral picked in the list of those to add
const opened = new Set(); // the commodities whose settings are open
const drafts = new Map(); // code -> what was typed and not saved, kept when the page is drawn again

let changing = false;

// Runs one edit with every button off, then reads the page again. What it says stands beside the form it came from,
// or once done beside `then`, when that form is gone.
async function change(code, waiting, work, then = code) {
  if (changing) return;
  changing = true;
  let where = code;
  const said = () => document.querySelector('#c-' + where + ' .said');
  const tell = (message, bad = false) => { said().textContent = message; said().classList.toggle('bad', bad); };
  const buttons = [...document.querySelectorAll('main button')].filter((b) => !b.disabled);
  const fields = [...document.querySelectorAll('main input, main select')].filter((f) => !f.disabled);
  [...buttons, ...fields].forEach((b) => { b.disabled = true; });
  tell(waiting);
  try {
    const message = await work();
    // The ground counted beside the prices changes with the commodities.
    [data, prices] = await Promise.all([ask('/api/commodities'), ask('/api/prices').catch(() => prices)]);
    draw();
    where = then;
    tell(message);
    if (then !== code) { said().tabIndex = -1; said().focus(); }
  } catch (err) {
    tell(err.message, true);
    [...buttons, ...fields].forEach((b) => { b.disabled = false; });
  } finally {
    changing = false;
  }
}

// ---------------------------------------------------------------- prices

const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const WORDS = { NA: 'not known', W: 'withheld' };
const amount = (y) => (y.value !== null ? money.format(y.value) : y.low !== null ? money.format(y.low) + ' to ' + money.format(y.high) : null);
const unitOf = (s) => s.unit.replace(/^dollars per /, '$ per ');

// A small line without an axis: the figures stand beside it. `points` are [place, value], `text` says the same in words.
function spark(points, last, [low, high], text) {
  const [width, height] = [96, 30];
  const at = points.map(([x, v]) => [4 + x * (width - 8) / last, height - 4 - (v - low) / (high - low) * (height - 8)]);
  const draw = (name, attrs, ...inside) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...inside);
    return node;
  };
  return draw('svg', { width, height, viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': text },
    draw('title', {}, text), draw('polyline', { points: at.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ') }), draw('circle', { cx: at.at(-1)[0], cy: at.at(-1)[1], r: 4 }));
}

// Five years, from zero so that a small change looks small.
function trend(s, years) {
  const points = years.map((year, i) => [i, s.years.find((y) => y.year === year)?.value ?? null]).filter(([, v]) => v !== null);
  if (points.length < 3) return '';
  return spark(points, years.length - 1, [0, Math.max(...points.map(([, v]) => v))], points.map(([i, v]) => years[i] + ': ' + money.format(v)).join(', '));
}

// Six months of days. The height stands for at least a fifth of the price, so that a quiet market looks quiet.
function monthsLine({ line, every }) {
  const at = (day) => Date.parse(day) / 86400000;
  const values = line.map(([, v]) => v);
  const [min, max] = [Math.min(...values), Math.max(...values)];
  if (line.length < 3) return '';
  const spare = Math.max(0, max / 5 - (max - min)) / 2;
  return spark(line.map(([day, v]) => [at(day) - at(line[0][0]), v]), at(line.at(-1)[0]) - at(line[0][0]), [min - spare, max + spare],
    'Since ' + (every === 'month' ? monthText : dayText)(line[0][0]) + ': lowest ' + money.format(min) + ', highest ' + money.format(max));
}

// The last year against the one before, where both are single figures.
function changeOf(s, years) {
  const [before, last] = years.slice(-2).map((year) => s.years.find((y) => y.year === year)?.value ?? null);
  if (!before || last === null) return '';
  const percent = Math.round((last / before - 1) * 100);
  return percent === 0 ? 'no change' : (percent > 0 ? '+' : '−') + count(Math.abs(percent)) + '%';
}

// ----------------------------------------------------- rising and falling

const dayText = (day) => dateFormat.format(new Date(day + 'T12:00:00'));
const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
const monthText = (day) => monthFormat.format(new Date(day + 'T12:00:00'));
const list = (names) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1));
const cents = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const tenth = (percent) => Math.round(percent * 10) / 10;
const signed = (percent) => {
  const p = tenth(percent);
  return p === 0 ? 'no change' : (p > 0 ? '▲ +' : '▼ −') + Math.abs(p).toFixed(1) + '%';
};
let span = 'm1'; // the time the table is sorted by, and the sentence above it speaks of
let order = { by: 'span', dir: 'desc' }; // or by name
let showsOthers = false; // the minerals not followed, under one line

// The way from a price to the ground: only a commodity that is followed has its ground worked out.
function groundOf(code) {
  const followed = data.commodities.find((x) => x.code === code);
  const c = followed ?? data.offered.find((x) => x.code === code);
  if (!c) return null;
  if (['lease', 'sale'].includes(c.holding)) return el('span', { className: 'note' }, c.holding === 'lease' ? 'Leased, not staked' : 'Sold, not staked');
  if (!followed) return null;
  if (!prices.market.ground) return el('span', { className: 'note' }, 'Not ranked yet');
  const all = prices.market.ground[code] ?? 0;
  if (all === 0) return el('span', { className: 'note' }, 'No ranked ground found');
  // The number is that of the map the link opens.
  const near = prices.market.near;
  const n = near.sections[code] ?? 0;
  const of = (ring) => '/explorer.html?colour=ranked&commodity=' + code + '&near=' + ring + '&least=' + near.least + (ring > 0 ? '&days=' + near.days : '');
  const every = count(all) + ' in all';
  if (n === 0) return el('span', {}, 'None near new claims', el('small', {}, el('a', { href: of(0), ariaLabel: every + ', of ranked ground for ' + c.name + ', on the map' }, every)));
  const text = count(n) + (n === 1 ? ' section' : ' sections');
  return el('a', { href: of(near.ring), title: every, ariaLabel: text + ' of ranked ground near new claims for ' + c.name + ', of ' + every + ', on the map' }, text);
}

function drawMarket() {
  const m = prices?.market;
  const near = m?.near;
  $('market').hidden = !m;
  if (!m) return;
  const has = m.prices.length > 0;
  // A week and two weeks are for daily prices: without one, their columns would stay empty.
  const hasDaily = m.prices.some((p) => p.every === 'day');
  const spans = m.spans.filter((s) => hasDaily || !['w1', 'w2'].includes(s.key));
  if (!spans.some((s) => s.key === span)) span = 'm1';
  const label = spans.find((s) => s.key === span).label;
  // What cannot be compared comes last, whichever way it is sorted.
  const by = (p) => (p.old ? null : p.changes[span]?.percent ?? null);
  const turn = order.dir === 'asc' ? 1 : -1;
  const sorted = [...m.prices].sort((a, b) => (order.by === 'name' ? a.name.localeCompare(b.name) * turn : by(a) === null || by(b) === null ? (by(a) === null) - (by(b) === null) : (by(a) - by(b)) * turn));
  const compared = sorted.filter((p) => by(p) !== null);
  const parts = [[(x) => x > 0, 'higher'], [(x) => x < 0, 'lower'], [(x) => x === 0, 'the same']].map(([test, word]) => [compared.filter((p) => test(tenth(p.changes[span].percent))).length, word]).filter(([n]) => n > 0).map(([n, word]) => count(n) + ' ' + word);
  $('market-said').textContent = !has ? 'No prices are loaded yet: run a sync from Data health.'
    : parts.length > 0 ? 'Against ' + label + ' before: ' + list(parts) + ', of ' + count(m.prices.length) + (m.prices.length === 1 ? ' price.' : ' prices.')
    : ['w1', 'w2'].includes(span) && m.prices.some((p) => p.every === 'month') ? 'Monthly prices cannot be compared over ' + label + '.' : 'No recent price can be compared with that of ' + label + ' before.';
  // The month most prices are of stands in the heading; a price of another day says its own.
  const usual = (days) => { const n = new Map(); for (const d of days) n.set(d, (n.get(d) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; };
  const monthly = m.prices.filter((p) => p.every === 'month' && !p.old);
  const headDay = usual(monthly.map((p) => p.day));
  const headOf = Object.fromEntries(spans.map((s) => [s.key, usual(monthly.map((p) => p.changes[s.key]?.day).filter(Boolean))]));
  const isFollowed = (code) => data.commodities.some((c) => c.code === code);
  // The first two comparisons are shorter than a month.
  const rowOf = (p) => el('tr', {},
    el('th', { scope: 'row' }, p.name, p.label ? el('small', {}, p.label) : null),
    el('td', { className: 'n now' }, cents.format(p.value), el('small', {}, p.unit.replace(/^dollars per /, '$ per ')),
      p.every === 'month' && !p.old && p.day === headDay ? null : el('small', { className: p.old ? 'bad' : null }, (p.old ? 'Old price: ' : '') + (p.every === 'month' ? 'average of ' + monthText(p.day) : dayText(p.day)))),
    hasDaily && p.every === 'month' ? el('td', { colSpan: 2, className: 'note' }, 'Monthly price') : null,
    ...spans.slice(hasDaily && p.every === 'month' ? 2 : 0).map((s) => {
      const c = p.changes[s.key];
      // The price it is measured from stands under the change the table is sorted by; for the others, in the title.
      const day = c && (p.every === 'month' ? monthText(c.day) : shortDay.format(new Date(c.day + 'T12:00:00')));
      const isOdd = c && !(p.every === 'month' && c.day === headOf[s.key]);
      return el('td', { className: 'n' + (s.key === span ? ' now' : ''), title: c ? 'from ' + cents.format(c.value) + ', ' + day : null }, c ? signed(c.percent) : 'not known',
        c && s.key === span ? el('small', {}, 'from ' + cents.format(c.value) + (isOdd ? ', ' + day : '')) : null);
    }),
    el('td', {}, monthsLine(p)), el('td', {}, groundOf(p.code)));
  // A commodity without a closer price keeps its place, with what the yearly figures say.
  const yearly = data.commodities.filter((c) => !m.prices.some((p) => p.code === c.code)).map((c) => {
    const s = prices.minerals.find((x) => x.code === c.code)?.series[0];
    const last = s?.years.filter((y) => amount(y)).at(-1);
    const change = last ? changeOf(s, [last.year - 1, last.year]) : '';
    return el('tr', {}, el('th', { scope: 'row' }, c.name),
      el('td', { className: 'n' }, last ? amount(last) : '', last ? el('small', {}, unitOf(s)) : null),
      el('td', { colSpan: spans.length + 1, className: 'note' }, last ? 'Yearly price only (' + s.label + ', ' + last.year + (last.estimated ? ', estimated' : '') + ')' + (change ? ': ' + change + (change === 'no change' ? ' from ' : ' on ') + (last.year - 1) : '') + '.' : 'No price is known here.'),
      el('td', {}, groundOf(c.code)));
  });
  const sortHead = (title, key, month) => {
    const on = key === 'name' ? order.by === 'name' : order.by === 'span' && key === span;
    const button = el('button', { type: 'button', className: 'sort' + (on ? ' on' : '') }, title, el('span', { ariaHidden: 'true' }, on ? (order.dir === 'asc' ? ' ▲' : ' ▼') : ' ↕'));
    button.addEventListener('click', () => {
      order = { by: key === 'name' ? 'name' : 'span', dir: on ? (order.dir === 'asc' ? 'desc' : 'asc') : key === 'name' ? 'asc' : 'desc' };
      if (key !== 'name') span = key;
      drawMarket();
      $('market-table').querySelector('.sort.on').focus();
    });
    return el('th', { className: key === 'name' ? null : 'n', scope: 'col', ariaSort: on ? (order.dir === 'asc' ? 'ascending' : 'descending') : null }, has ? button : title, month ? el('small', {}, month) : null);
  };
  // What is not followed stands under one line, which names the largest moves: a market that moves is seen without unfolding it.
  const notFollowed = sorted.filter((p) => !isFollowed(p.code));
  const others = notFollowed.map(rowOf);
  const moved = [...notFollowed].filter((p) => by(p) !== null).sort((a, b) => by(b) - by(a));
  const says = (p) => p.name.toLowerCase() + ' ' + signed(by(p));
  const moves = [moved[0] && tenth(by(moved[0])) > 0 ? 'largest rise ' + says(moved[0]) : null, moved.length > 0 && tenth(by(moved.at(-1))) < 0 ? 'largest fall ' + says(moved.at(-1)) : null].filter(Boolean).join(', ');
  const turnOthers = el('button', { type: 'button', className: 'plain turn', ariaExpanded: String(showsOthers) }, el('span', { ariaHidden: 'true' }, showsOthers ? '▾ ' : '▸ '), count(others.length) + (others.length === 1 ? ' mineral' : ' minerals') + ' not followed');
  turnOthers.addEventListener('click', () => { showsOthers = !showsOthers; drawMarket(); $('market-table').querySelector('.turn').focus(); });
  $('market-table').replaceChildren(el('table', {},
    el('thead', {}, el('tr', {}, sortHead('Mineral', 'name'), el('th', { className: 'n' }, 'Newest price', headDay ? el('small', {}, 'average of ' + monthText(headDay)) : null),
      ...spans.map((s) => sortHead('Against ' + s.label + ' before', s.key, headOf[s.key] ? monthText(headOf[s.key]) : null)), el('th', {}, '6 months'), el('th', {}, 'Ranked ground', el('small', {}, near ? 'near new claims, ' + near.days + ' days' : null)))),
    el('tbody', {}, ...sorted.filter((p) => isFollowed(p.code)).map(rowOf), ...yearly,
      ...(others.length > 0 ? [el('tr', {}, el('td', { colSpan: spans.length + 4 }, turnOthers, moves ? el('span', { className: 'note' }, ' ' + moves[0].toUpperCase() + moves.slice(1) + ', against ' + label + ' before.') : null,
        showsOthers ? el('small', {}, 'The ground of one that is staked shows once you add it below.') : null)), ...(showsOthers ? others : [])] : []))));

  const days = (at) => (Date.now() - new Date(at)) / 86400000;
  const hasMonthly = m.prices.some((p) => p.every === 'month');
  const warnings = [['daily', m.daily, hasDaily, 3], ['monthly', m.monthly, true, 10]].map(([name, r, shown, most]) => (r.problem ? 'The last attempt to read the ' + name + ' prices failed. ' + r.problem
    : r.partial ? 'Not every ' + name + ' price is new. ' + r.partial
    : name === 'daily' && shown && !r.ready ? 'No new daily prices are read: the token of the Central Bank of Chile is missing from the file .env. See docs/setup.md, "Daily metal prices".'
    : shown && r.readAt && days(r.readAt) > most ? 'The ' + name + ' prices were not read lately: run a sync from Data health.' : null)).filter(Boolean);
  const oldOnes = notFollowed.filter((p) => p.old).map((p) => p.name.toLowerCase());
  if (oldOnes.length > 0 && !showsOthers) warnings.push((oldOnes.length === 1 ? 'The price' : 'The prices') + ' of ' + list(oldOnes) + ', not followed, ' + (oldOnes.length === 1 ? 'is' : 'are') + ' old.');
  const readOn = (r) => (r.readAt ? ', read on ' + dateFormat.format(new Date(r.readAt)) : '');
  $('market-doubt').hidden = !hasDaily;
  $('market-warning').hidden = warnings.length === 0;
  $('market-warning').textContent = warnings.join(' ');
  $('market-note').replaceChildren(...[
    hasMonthly ? el('span', {}, 'Monthly averages: ', el('a', { href: 'https://www.worldbank.org/en/research/commodity-markets', rel: 'noreferrer', target: '_blank' }, 'World Bank Commodity Price Data (The Pink Sheet)'), ', ',
      el('a', { href: 'https://creativecommons.org/licenses/by/4.0/', rel: 'noreferrer', target: '_blank' }, 'CC BY 4.0'), readOn(m.monthly) + '; metals sold by the pound are converted from metric tons. A month is out in the first days of the next. ') : null,
    hasDaily ? 'Daily prices: Central Bank of Chile, Statistical Database, which passes on the prices of the exchanges named' + readOn(m.daily) + '. ' : null,
    'The changes are worked out here. Ranked ground counts the sections with evidence and likely open ground in a block with room for enough claims, up to 1 km from claims entered in the last 90 days, as the map first draws them; the link shows them, and its title says how many there are at any distance. A price ranks nothing.'].filter(Boolean));
}

function drawPrices() {
  const { release, minerals } = prices ?? {};
  $('prices-all-box').hidden = !release;
  $('prices-table').hidden = !release;
  if (!release) {
    $('prices').querySelector('details').open = true; // the message must not stay folded away
    $('prices-note').textContent = prices ? 'No prices are loaded yet: run a sync from Data health.' : 'The prices could not be read.';
    return;
  }
  const years = [...new Set(minerals.flatMap((m) => m.series.flatMap((s) => s.years.map((y) => y.year))))].sort().slice(-5);
  $('prices-note').replaceChildren('Yearly averages in U.S. dollars from the ', el('a', { href: release.url, rel: 'noreferrer', target: '_blank' }, 'USGS Mineral Commodity Summaries ' + release.year),
    ', the last year mostly an estimate (e). A new release comes about each February; these are not prices of today. They rank nothing.');
  const followed = data.commodities.map((c) => minerals.find((m) => m.code === c.code));
  const others = $('prices-all').checked ? minerals.filter((m) => !followed.includes(m) && m.series.length > 0) : [];
  const rowsOf = (m) => (m.series.length === 0
    ? [el('tr', {}, el('th', { scope: 'row' }, m.name), el('td', { colSpan: years.length + 3, className: 'note' }, m.note ?? 'The USGS gives no price for it.'))]
    : m.series.map((s, i) => el('tr', { className: (i > 0 ? 'more ' : '') + (i < m.series.length - 1 ? 'joined' : '') },
      i === 0 ? el('th', { scope: 'row', rowSpan: m.series.length }, m.name) : null,
      el('td', { title: s.title }, s.label, el('small', {}, unitOf(s) + (i === 0 && m.note ? '. ' + m.note : ''))),
      ...years.map((year, k) => {
        const y = s.years.find((x) => x.year === year);
        const text = y && amount(y);
        return el('td', { className: 'n' + (k === years.length - 1 && text ? ' now' : text ? '' : ' note') }, text ? text + (y.estimated ? ' e' : '') : WORDS[y?.shown] ?? '');
      }),
      el('td', { className: 'n' }, changeOf(s, years)),
      el('td', {}, trend(s, years)))));
  $('prices-table').replaceChildren(el('table', {},
    el('thead', {}, el('tr', {}, el('th', {}, 'Mineral'), el('th', {}, 'Price of'), ...years.map((y) => el('th', { className: 'n' }, y)), el('th', { className: 'n' }, 'Change on ' + years.at(-2)), el('th', {}, 'Trend'))),
    el('tbody', {}, ...followed.flatMap(rowsOf),
      ...(others.length > 0 ? [el('tr', {}, el('th', { colSpan: years.length + 4 }, 'Not followed')), ...others.flatMap(rowsOf)] : []))));
}

// The latest price of a mineral in a few words, for the list of those to add.
function priceLine(code) {
  const s = prices?.minerals.find((m) => m.code === code)?.series[0];
  const last = s?.years.filter((y) => amount(y)).at(-1);
  return last ? 'Price in ' + last.year + (last.estimated ? ', estimated' : '') + ': ' + amount(last) + ' ' + s.unit + ' (' + s.label + ').' : null;
}

// ---------------------------------------------------------- the commodities

const HOLDING = [['claim', 'Staked with a claim'], ['depends', 'Depends on the kind: some claimed, some leased or sold'], ['lease', 'Leased from BLM, not staked'], ['sale', 'Sold by BLM, not staked']];
const critical = () => el('span', { className: 'tag', title: 'On the 2025 list of critical minerals of the U.S. Geological Survey' }, 'critical mineral');

// The list of minerals to add, with what is worth knowing before.
function addForm() {
  const list = data.offered.filter((m) => !criticalOnly || m.isCritical);
  if (!list.some((m) => m.code === chosen)) chosen = '';
  const full = data.commodities.length >= data.maxFollowed;
  const about = el('p', { className: 'note wide' });
  const button = el('button', { type: 'submit' }, 'Add');
  const pick = el('select', { required: true }, el('option', { value: '' }, 'Pick one of ' + list.length), ...HOLDING.map(([holding, label]) => {
    const some = list.filter((m) => m.holding === holding);
    return some.length === 0 ? null : el('optgroup', { label }, ...some.map((m) => el('option', { value: m.code, selected: m.code === chosen }, m.name + ' · ' + count(m.records) + (m.records === 1 ? ' record' : ' records') + (m.isCritical ? ' · critical' : ''))));
  }));
  const tell = () => {
    const m = list.find((x) => x.code === pick.value);
    chosen = m?.code ?? '';
    button.disabled = !m || full;
    about.textContent = full ? 'No more than ' + data.maxFollowed + ' commodities can be followed. Remove one first.'
      : !m ? 'These are the minerals named in the mineral records.'
      : [m.holdingNote, m.returns ? 'It was followed before and comes back with the settings it had.' : null,
        m.records < 100 ? 'Few records name it, so its map will be mostly blank.' : null,
        priceLine(m.code)].filter(Boolean).join(' ');
  };
  pick.addEventListener('change', tell);
  tell();
  const only = el('input', { type: 'checkbox', checked: criticalOnly, onchange: () => { criticalOnly = only.checked; drawAdd(); } });
  const form = el('form', { className: 'company-form' }, el('label', {}, 'Mineral', pick), el('label', { className: 'check' }, only, 'Critical minerals only'), about,
    el('div', { className: 'actions wide' }, button), el('p', { className: 'said', role: 'status' }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    change('add', 'Adding. The ground is ranked for it, which can take a minute.', async () => {
      const r = await ask('/api/commodities', 'POST', { code: pick.value });
      return r.name + (r.returned ? ' is followed again, last in the list.' : ' added, last in the list.');
    });
  });
  return [el('h2', { id: 'add-title' }, 'Add a commodity'), form];
}
const drawAdd = () => $('c-add').replaceChildren(...addForm());

function card(c, place) {
  const draft = drafts.get(c.code);
  const names = [...(draft?.names ?? c.aliases)];
  const inRecords = new Map(data.names.map((n) => [n.name, n.n]));
  const chips = el('ul', { className: 'chips' });
  const drawChips = () => chips.replaceChildren(...names.map((name) => el('li', {}, name + ' (' + count(inRecords.get(name) ?? 0) + ')',
    el('button', { type: 'button', className: 'plain', ariaLabel: 'Remove ' + name, disabled: names.length === 1,
      onclick: () => { names.splice(names.indexOf(name), 1); drawChips(); keep(); } }, 'Remove'))));
  drawChips();

  const keep = () => { drafts.set(c.code, { names: [...names] }); unsaved.hidden = false; };
  const unsaved = el('p', { className: 'note wide', hidden: !draft }, 'Changed, not saved yet.');
  const said = el('p', { className: 'said', role: 'status' });
  const adder = el('input', { list: 'mrds-names', autocomplete: 'off', placeholder: 'Start typing a name' });
  const add = () => {
    const typed = adder.value.trim().toLowerCase();
    if (!typed) return;
    const found = data.names.find((n) => n.name.toLowerCase() === typed);
    said.textContent = found ? '' : 'No mineral record uses that name. Pick one from the list.';
    said.classList.toggle('bad', !found);
    if (!found) return;
    if (!names.includes(found.name)) { names.push(found.name); keep(); }
    adder.value = '';
    drawChips();
  };
  adder.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } });

  const move = (by) => {
    const codes = data.commodities.map((x) => x.code);
    codes.splice(place + by, 0, codes.splice(place, 1)[0]);
    change(c.code, 'Saving.', async () => { await ask('/api/commodities/order', 'PUT', { codes }); return 'Moved.'; });
  };

  const form = el('form', { className: 'company-form' },
    el('div', { className: 'wide' }, el('strong', {}, 'Names in the mineral records that count'), chips),
    el('label', {}, 'Add a name', adder),
    el('div', { className: 'actions wide' },
      el('button', { type: 'button', className: 'quiet', onclick: add }, 'Add name'),
      el('button', { type: 'submit' }, 'Save')),
    unsaved);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    change(c.code, 'Saving. The ground is ranked again, which can take a minute.', async () => {
      const r = await ask('/api/commodities/' + c.code, 'PUT', { aliases: names });
      drafts.delete(c.code);
      return r.rescored ? 'Saved, and the ground was ranked again.' : 'Saved.';
    });
  });

  const order = el('div', { className: 'card-order' },
      el('button', { type: 'button', className: 'quiet', disabled: place === 0, ariaLabel: 'Move ' + c.name + ' up', onclick: () => move(-1) }, 'Up'),
      el('button', { type: 'button', className: 'quiet', disabled: place === data.commodities.length - 1, ariaLabel: 'Move ' + c.name + ' down', onclick: () => move(1) }, 'Down'),
      el('button', { type: 'button', className: 'quiet', disabled: data.commodities.length === 1, ariaLabel: 'Remove ' + c.name, onclick: () => change(c.code, 'Removing ' + c.name + '.', async () => {
        await ask('/api/commodities/' + c.code, 'DELETE');
        drafts.delete(c.code);
        return c.name + ' is no longer followed. ' + (c.candidates > 0 ? 'Its candidates stay, and it stays on the Explorer for them. ' : '') + 'Its settings are kept: add it again here whenever you like.';
      }, 'add') }, 'Remove'));
  return el('section', { id: 'c-' + c.code, ariaLabel: c.name },
    el('h3', {}, (place + 1) + '. ' + c.name, c.isCritical ? critical() : null),
    el('p', { className: 'note' }, count(c.records) + ' mineral records. ' + (c.holdingNote ? c.holdingNote + ' ' : '') + (['lease', 'sale'].includes(c.holding) ? '' : c.metalsDoubt ? 'Land closed except to metals counts as open to it, with a warning. ' + c.metalsDoubt : c.isMetal
      ? 'A metal: land closed except to metals is open to it.' : 'Not a metal: land closed except to metals is closed to it.')),
    said,
    el('details', { open: opened.has(c.code) || Boolean(draft), ontoggle: (event) => { if (event.target.open) opened.add(c.code); else opened.delete(c.code); } }, el('summary', {}, 'Names that count, order and removal'), form, order));
}

function draw() {
  const d = data;
  $('summary').textContent = d.commodities.length + (d.commodities.length === 1 ? ' commodity. ' : ' commodities. ') + (d.at.ranked
    ? 'Ranked ground was last worked out on ' + dateFormat.format(new Date(d.at.ranked)) + '.' : 'Ground is not ranked yet: run a sync from Data health.');
  $('how-prospect').replaceChildren('Ranked ground on the Explorer goes by evidence within ' + d.evidenceKm + ' km: a mineral record, geochemistry and a known deposit each count once, yes or no. ', el('a', { href: '/rules.html#evidence' }, 'What counts'), ' is set on the Rules page. ' +
    'The other ranking, closeness to recent claims, is the same for every commodity, since claims name none.');
  $('how-available').textContent = 'The mineral records are USGS MRDS, which stopped being updated in 2011, and the newer USGS and state lists; Arizona and California have no list of their own. ' +
    'Records that are shown but do not count, such as the black sands of Idaho\'s own list, fluorine in phosphate rock and samples of ordinary ground, are left out of the numbers of records above.';
  $('mrds-names').replaceChildren(...d.names.map((n) => el('option', { value: n.name })));
  drawMarket();
  drawPrices();
  drawAdd();
  $('list').replaceChildren(...d.commodities.map(card));
}

(async () => {
  try {
    // The page works without the prices.
    [data, prices] = await Promise.all([ask('/api/commodities'), ask('/api/prices').catch(() => null)]);
    $('prices-all').addEventListener('change', drawPrices);
    draw();
  } catch (err) {
    $('prices').hidden = true;
    $('market').hidden = true;
    $('summary').textContent = '';
    $('notice').textContent = err.message;
    $('notice').classList.add('bad');
  }
})();
