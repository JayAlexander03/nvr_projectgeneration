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
const drafts = new Map(); // code -> what was typed and not saved, kept when the page is drawn again

// Runs one edit with every button off, then reads the page again. What it says stands beside the form it came from.
async function change(code, waiting, work) {
  const said = () => document.querySelector('#c-' + code + ' .said');
  const tell = (message, bad = false) => { said().textContent = message; said().classList.toggle('bad', bad); };
  const buttons = [...document.querySelectorAll('main button')].filter((b) => !b.disabled);
  const fields = [...document.querySelectorAll('main input')];
  [...buttons, ...fields].forEach((b) => { b.disabled = true; });
  tell(waiting);
  try {
    const message = await work();
    data = await ask('/api/commodities');
    draw();
    tell(message);
  } catch (err) {
    tell(err.message, true);
    [...buttons, ...fields].forEach((b) => { b.disabled = false; });
  }
}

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
    unsaved,
    said);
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
      el('h2', {}, (place + 1) + '. ' + c.name, c.isCritical ? el('span', { className: 'tag', title: 'On the USGS list of critical minerals' }, 'critical mineral') : null),
      el('button', { type: 'button', className: 'quiet', disabled: place === 0, ariaLabel: 'Move ' + c.name + ' up', onclick: () => move(-1) }, 'Up'),
      el('button', { type: 'button', className: 'quiet', disabled: place === data.commodities.length - 1, ariaLabel: 'Move ' + c.name + ' down', onclick: () => move(1) }, 'Down')),
    el('p', { className: 'note' }, count(c.records) + ' mineral records. ' + (c.metalsDoubt ? 'Land closed except to metals counts as open to it, with a warning. ' + c.metalsDoubt : c.isMetal
      ? 'A metal: land closed except to metals is open to it.' : 'Not a metal: land closed except to metals is closed to it.')),
    form);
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
    'It is a separate score: prospective ground can be fully claimed. The mineral records are USGS MRDS, which stopped being updated in 2011, and for rare earths and fluorite also the newer USGS and state records. ' +
    'Records that are shown but do not count, such as the placers of Idaho\'s own list and fluorine in phosphate rock, are left out of the numbers below.';
  $('mrds-names').replaceChildren(...d.names.map((n) => el('option', { value: n.name })));
  $('list').replaceChildren(...d.commodities.map(card));
}

(async () => {
  try {
    data = await ask('/api/commodities');
    draw();
  } catch (err) {
    $('summary').textContent = '';
    $('notice').textContent = err.message;
    $('notice').classList.add('bad');
  }
})();
