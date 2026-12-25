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
    data = await ask('/api/commodities');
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

// Five years as a line. The figures stand beside it, so it needs no axis; it starts at zero so that a small change looks small.
function trend(s, years) {
  const points = years.map((year, i) => [i, s.years.find((y) => y.year === year)?.value ?? null]).filter(([, v]) => v !== null);
  if (points.length < 3) return '';
  const [width, height] = [96, 30];
  const top = Math.max(...points.map(([, v]) => v));
  const at = points.map(([i, v]) => [4 + i * (width - 8) / (years.length - 1), height - 4 - v / top * (height - 8)]);
  const draw = (name, attrs, ...inside) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...inside);
    return node;
  };
  const text = points.map(([i, v]) => years[i] + ': ' + money.format(v)).join(', ');
  return draw('svg', { width, height, viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': text },
    draw('title', {}, text), draw('polyline', { points: at.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ') }), draw('circle', { cx: at.at(-1)[0], cy: at.at(-1)[1], r: 4 }));
}

// The last year against the one before, where both are single figures.
function changeOf(s, years) {
  const [before, last] = years.slice(-2).map((year) => s.years.find((y) => y.year === year)?.value ?? null);
  if (!before || last === null) return '';
  const percent = Math.round((last / before - 1) * 100);
  return percent === 0 ? 'no change' : (percent > 0 ? '+' : '−') + count(Math.abs(percent)) + '%';
}

function drawPrices() {
  const { release, minerals } = prices ?? {};
  $('prices-all-box').hidden = !release;
  $('prices-table').hidden = !release;
  if (!release) {
    $('prices-note').textContent = prices ? 'No prices are loaded yet: run a sync from Data health.' : 'The prices could not be read.';
    return;
  }
  const years = [...new Set(minerals.flatMap((m) => m.series.flatMap((s) => s.years.map((y) => y.year))))].sort().slice(-5);
  $('prices-note').replaceChildren('Yearly averages in U.S. dollars from the ', el('a', { href: release.url, rel: 'noreferrer', target: '_blank' }, 'USGS Mineral Commodity Summaries ' + release.year),
    ', the last year mostly an estimate (e). A new release comes about each February; these are not prices of today. They do not change any score.');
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
        'Its records are USGS MRDS, up to 2011.', priceLine(m.code)].filter(Boolean).join(' ');
  };
  pick.addEventListener('change', tell);
  tell();
  const only = el('input', { type: 'checkbox', checked: criticalOnly, onchange: () => { criticalOnly = only.checked; drawAdd(); } });
  const form = el('form', { className: 'company-form' }, el('label', {}, 'Mineral', pick), el('label', { className: 'check' }, only, 'Critical minerals only'), about,
    el('div', { className: 'actions wide' }, button), el('p', { className: 'said', role: 'status' }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    change('add', 'Adding. Every township and section is scored for it, which can take half a minute.', async () => {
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

  const percent = el('input', { type: 'number', min: 0, max: 100, step: 1, value: draft?.percent ?? Math.round(c.wMrds * 100), required: true });
  const rest = el('small', {});
  const showRest = () => { rest.textContent = percent.value === '' ? '' : 'Recent staking counts for the other ' + (100 - percent.value) + '%.'; };
  percent.addEventListener('input', showRest);
  showRest();
  const full = el('input', { type: 'number', min: 1, max: 10000, step: 1, value: draft?.full ?? c.mrdsFull, required: true });
  const keep = () => { drafts.set(c.code, { percent: percent.value, full: full.value, names: [...names] }); unsaved.hidden = false; };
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

  for (const input of [percent, full]) input.addEventListener('input', keep);

  const form = el('form', { className: 'company-form' },
    el('label', {}, 'Mineral records count for, in %', percent, rest),
    el('label', {}, 'Records nearby for a full mineral score', full, el('small', {}, 'Fewer records give part of the score; the first ones count most.')),
    el('div', { className: 'wide' }, el('strong', {}, 'Names in the mineral records that count'), chips),
    el('label', {}, 'Add a name', adder),
    el('div', { className: 'actions wide' },
      el('button', { type: 'button', className: 'quiet', onclick: add }, 'Add name'),
      el('button', { type: 'submit' }, 'Save')),
    unsaved);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    change(c.code, 'Saving. New names or a new number of records are scored again, which can take half a minute.', async () => {
      const r = await ask('/api/commodities/' + c.code, 'PUT', { mrdsPercent: Number(percent.value), mrdsFull: Number(full.value), aliases: names });
      drafts.delete(c.code);
      return r.rescored ? 'Saved, and every township and section was scored again.' : 'Saved.';
    });
  });

  return el('section', { id: 'c-' + c.code, ariaLabel: c.name },
    el('div', { className: 'card-head' },
      el('h2', {}, (place + 1) + '. ' + c.name, c.isCritical ? critical() : null),
      el('button', { type: 'button', className: 'quiet', disabled: place === 0, ariaLabel: 'Move ' + c.name + ' up', onclick: () => move(-1) }, 'Up'),
      el('button', { type: 'button', className: 'quiet', disabled: place === data.commodities.length - 1, ariaLabel: 'Move ' + c.name + ' down', onclick: () => move(1) }, 'Down'),
      el('button', { type: 'button', className: 'quiet', disabled: data.commodities.length === 1, ariaLabel: 'Remove ' + c.name, onclick: () => change(c.code, 'Removing ' + c.name + '.', async () => {
        await ask('/api/commodities/' + c.code, 'DELETE');
        drafts.delete(c.code);
        return c.name + ' is no longer followed. ' + (c.candidates > 0 ? 'Its candidates stay, and it stays on the Explorer for them. ' : '') + 'Its settings are kept: add it again here whenever you like.';
      }, 'add') }, 'Remove')),
    el('p', { className: 'note' }, count(c.records) + ' mineral records. ' + (c.holdingNote ? c.holdingNote + ' ' : '') + (['lease', 'sale'].includes(c.holding) ? '' : c.metalsDoubt ? 'Land closed except to metals counts as open to it, with a warning. ' + c.metalsDoubt : c.isMetal
      ? 'A metal: land closed except to metals is open to it.' : 'Not a metal: land closed except to metals is closed to it.')),
    said,
    el('details', { open: opened.has(c.code) || Boolean(draft), ontoggle: (event) => { if (event.target.open) opened.add(c.code); else opened.delete(c.code); } }, el('summary', {}, 'How it is scored'), form));
}

function draw() {
  const d = data;
  $('summary').textContent = d.commodities.length + ' commodities, in order of priority. ' + (d.at.prospectivity
    ? 'Ground was last scored in the sync of ' + dateFormat.format(new Date(d.at.prospectivity)) + '.' : 'Ground has not been scored yet: run a sync from Data health.');
  $('how-prospect').textContent = 'Prospectivity, 0 to 100, blends two parts: mineral records of the commodity, and claims BLM entered in the last ' + d.days +
    ' days, both in the township or section or within ' + d.nearbyKm + ' km of its edge. A claim counts ' + d.tiers.large + ' for a large tracked company, ' +
    d.tiers.tracked + ' for another tracked company, ' + d.tiers.untracked + ' for an untracked claimant and ' + d.tiers.private +
    ' for private individuals; ' + d.stakingFull + ' or more nearby gives the full staking part. Claims name no commodity, so that part is the same for all. ' +
    'Ground to stake on the Explorer goes by the mineral records alone, so the shares set below do not change it.';
  $('how-available').textContent = 'Availability, 0 to 100, is the share of the ground that is BLM or Forest Service land and under no closing designation, withdrawal or open claim. ' +
    'It is a separate score: prospective ground can be fully claimed. The mineral records are USGS MRDS, which stopped being updated in 2011, and for rare earths and fluorite also the newer USGS and state records. The other minerals have MRDS alone. ' +
    'Records that are shown but do not count, such as the placers of Idaho\'s own list and fluorine in phosphate rock, are left out of the numbers below.';
  $('mrds-names').replaceChildren(...d.names.map((n) => el('option', { value: n.name })));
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
    $('summary').textContent = '';
    $('notice').textContent = err.message;
    $('notice').classList.add('bad');
  }
})();
