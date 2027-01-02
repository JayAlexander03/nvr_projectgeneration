// The Candidates page: saved outlines by status, and everything known about one.
import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';
import { atBlm } from '/blm.js';
import { platGroups } from '/plat.js';
import { COLOR } from '/colours.js';
import { AGENCIES, kindsText } from '/answer.js';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const count = (n) => number.format(n);
const date = (at) => dateFormat.format(new Date(at)); // a moment, in this PC's time
const day = (iso) => (iso ? dayFormat.format(new Date(iso + 'T00:00:00Z')) : ''); // a day of BLM's, which are UTC days
const plural = (n, one, many = one + 's') => count(n) + ' ' + (n === 1 ? one : many);
const percent = (share) => (share < 0.0005 ? '0%' : share < 0.01 ? 'under 1%' : Math.round(share * 100) + '%');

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
  if (!response.ok) throw Object.assign(new Error(body.error || 'The app answered with an error (' + response.status + ').'), { status: response.status });
  return body;
}
const send = (url, method, body) => ask(url, { method, headers: { 'x-nvr-app': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

const LAND = { open: 'Open, less closures and claims', private: 'Possible, not recommended', excluded: 'Closed' };
const KINDS = {
  own_area: 'Area of your own', manager_doubt: 'Land of another manager',
  wilderness: 'Wilderness', wilderness_study_area: 'Wilderness Study Area', national_monument: 'National monument',
  conservation_area: 'National conservation area', acec: 'Area of Critical Environmental Concern',
  wild_scenic_river: 'Wild and scenic river', recreation_area: 'Recreation area', acquired_land: 'Acquired land', other: 'Other designation',
};
const TIERS = { large: 'Large tracked company', tracked: 'Tracked company', untracked: 'Untracked', private: 'Private Individuals' };

let data = null; // the list
let chosen = null; // the id on show
let wanted = null; // the id last asked for: the one on show, or the one being read
let map = null;
let asked = 0;
let busy = false;

const sectionText = (label) => (/^\d+$/.test(label) ? String(Number(label)) : label);
// A square of a piece without section lines, 'square 4', is no section.
const bare = (text) => text.replace(/sec\. (?=square|sec\.)/g, '').replace(/, sec\. /g, ', ');
const where = (c) => bare(c.places.map((p) => p.township + (p.sections.length > 0 ? ' sec. ' + p.sections.map(sectionText).join(', ') : ', no sections')).join('; '));
const states = (c) => [...new Set(c.places.map((p) => p.state))];
const kinds = (e, most) => (e.rank === null ? 'no evidence that counts' : e.rank === 0 ? 'only samples that count beside other evidence' : kindsText(e.rank, most));
const KIND_NAMES = [['record', 'mineral record'], ['geochem', 'geochemistry'], ['deposit', 'known deposit']];
const agree = (e) => KIND_NAMES.filter(([k]) => e[k]).map(([, text]) => text).join(', ');
const NEAREST = 'Nearest new staking, last 12 months'; // the period is fixed here (src/candidates.js); on the map it is picked
// Closeness is worked out for open ground only.
const nearOf = (c) => (!c.close && !c.closeKnown ? 'no likely open ground' : near(c.close?.metres));
const near = (metres) => (metres === null || metres === undefined ? 'none within 5 km' : metres < 50 ? 'touching' : (metres / 1000).toFixed(1) + ' km');
const closeText = (c) => (!c.close && !c.closeKnown ? 'no likely open ground' : NEAREST.toLowerCase() + ': ' + near(c.close?.metres));
const conflicts = (c) => c.claimed + c.closed + c.newClaims;
const conflictText = (c) => [c.claimed > 0 ? plural(c.claimed, 'cell') + ' now claimed' : null, c.newClaims > 0 ? plural(c.newClaims, 'cell') + ' with a new claim in the quarter section since it was saved' : null, c.closed > 0 ? plural(c.closed, 'cell') + ' now closed' : null].filter(Boolean).join(', ');
const tags = (c) => [
  c.unmapped > 0 ? el('span', { className: 'tag alarm', title: 'A withdrawal BLM publishes no outline for names its ground' }, 'may not be open') : null,
  // A number in the list, the claims themselves in one candidate.
  (c.namedClaims?.length ?? c.namedClaims) > 0 ? el('span', { className: 'tag alarm', title: 'The land description of active claims names its sections, but BLM draws them elsewhere' }, 'claims may lie on it') : null,
  conflicts(c) > 0 ? el('span', { className: 'tag alarm' }, conflictText(c)) : null,
  c.partClaimed ? el('span', { className: 'tag alarm', title: 'Claims lie somewhere in the quarter section of some cells: check the county records' }, 'partly claimed') : null,
  c.inStudyArea ? el('span', { className: 'tag' }, 'in a study area') : null,
  c.hasPrivate ? el('span', { className: 'tag' }, 'has private land') : null,
  c.hasSplit ? el('span', { className: 'tag' }, 'federal minerals under private land') : null,
  c.hasUnshown ? el('span', { className: 'tag' }, 'federal minerals not shown') : null,
  c.hasMetalsOnly ? el('span', { className: 'tag alarm', title: c.metalsDoubt }, 'closed except to metals') : null,
];

// ------------------------------------------------------------------ list

const ORDERS = {
  evidence: (a, b) => (b.evidence.rank ?? -1) - (a.evidence.rank ?? -1) || b.room - a.room,
  close: (a, b) => (a.close?.metres ?? Infinity) - (b.close?.metres ?? Infinity),
  updated: (a, b) => new Date(b.updated) - new Date(a.updated),
  acres: (a, b) => b.acres - a.acres,
  name: (a, b) => a.name.localeCompare(b.name),
};

function drawList() {
  const kept = data.candidates
    .filter((c) => (!$('commodity').value || c.commodity === $('commodity').value) && (!$('state').value || states(c).includes($('state').value)))
    .sort((a, b) => ORDERS[$('order').value](a, b) || a.id - b.id);
  const all = data.candidates.length;
  $('summary').textContent = all === 0
    ? 'No candidate is saved yet. Outline one on the Explorer map: pick 40-acre cells, then save them.'
    : plural(all, 'candidate') + ': ground outlined and saved, from first look to project.' + (kept.length < all ? ' ' + count(kept.length) + ' shown.' : '') +
      (data.asOf ? ' Claims as copied from BLM on ' + date(data.asOf) + '.' : '');
  $('choices').hidden = all === 0;
  // Nothing moves by itself; these ask for a decision.
  const look = data.candidates.filter((c) => conflicts(c) > 0 && c.status !== 'Rejected');
  $('look').hidden = look.length === 0;
  $('look').replaceChildren(...(look.length === 0 ? [] : [
    plural(look.length, 'candidate needs', 'candidates need') + ' a look: ',
    ...look.flatMap((c, i) => [i > 0 ? '; ' : '', el('a', { href: '?id=' + c.id, onclick: (event) => { event.preventDefault(); show(c.id); } }, c.name), ' (' + conflictText(c) + ')']),
    '. A candidate must not overlap an active claim or closed ground.']));

  if (all === 0) { $('list').replaceChildren(); return; }
  if ($('view').value === 'table') {
    $('list').replaceChildren(el('div', { className: 'scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ...['Name', 'Status', 'Commodity', 'Where', 'Acres', 'Room for claims', 'Likely open', 'Evidence', NEAREST, 'Changed'].map((h, i) => el('th', { scope: 'col', className: i >= 4 && i <= 6 ? 'n' : null }, h)))),
      el('tbody', {}, ...kept.map((c) => el('tr', {},
        el('td', {}, el('a', { href: '?id=' + c.id, 'aria-current': c.id === chosen ? 'true' : null, onclick: (event) => { event.preventDefault(); show(c.id); } }, c.name), ...tags(c)),
        el('td', {}, c.status), el('td', {}, c.commodityName), el('td', {}, states(c).join(', ') + ' · ' + where(c)),
        el('td', { className: 'n' }, count(Math.round(c.acres))), el('td', { className: 'n' }, count(c.room)), el('td', { className: 'n' }, Math.round(c.availability) + '%'), el('td', {}, !data.scored ? 'not ranked yet' : c.evidence.rank === null ? 'none' : c.evidence.rank + ' of ' + (data.possible[c.commodity]?.rank ?? 3)), el('td', {}, data.scored ? nearOf(c) : 'not ranked yet'),
        el('td', { className: 'when' }, date(c.updated))))))));
    return;
  }
  $('list').replaceChildren(el('div', { className: 'board' }, ...data.statuses.map((status) => {
    const here = kept.filter((c) => c.status === status);
    return el('section', { 'aria-label': status }, el('h2', {}, status + ' ', el('span', {}, count(here.length))),
      here.length === 0 ? el('p', { className: 'note' }, 'None.') : el('ul', {}, ...here.map((c) => el('li', {},
        el('button', { type: 'button', className: 'card', 'data-id': c.id, 'aria-current': c.id === chosen ? 'true' : null, onclick: () => show(c.id) },
          el('strong', {}, c.name),
          el('small', {}, c.commodityName + ' · ' + states(c).join(', ') + ' · ' + where(c) + ' · ' + count(Math.round(c.acres)) + ' acres'),
          el('span', { className: 'figures' }, el('span', {}, data.scored ? kinds(c.evidence, data.possible[c.commodity]?.rank) : 'not ranked yet'), el('span', {}, 'room for ' + plural(c.room, 'claim'))),
          data.scored ? el('span', { className: 'figures' }, el('span', {}, closeText(c))) : null,
          ...tags(c),
          el('small', {}, (c.comments > 0 ? plural(c.comments, 'comment') + ' · ' : '') + 'changed ' + date(c.updated)))))));
  })));
}

async function readList() {
  data = await ask('/api/candidates');
  const fill = (id, options) => {
    const before = $(id).value;
    $(id).replaceChildren(el('option', { value: '' }, 'All'), ...options.map(([value, text]) => el('option', { value }, text)));
    if (options.some(([value]) => value === before)) $(id).value = before;
  };
  const used = new Set(data.candidates.map((c) => c.commodity));
  fill('commodity', data.commodities.filter((c) => used.has(c.code)).map((c) => [c.code, c.name]));
  fill('state', [...new Set(data.candidates.flatMap(states))].sort().map((s) => [s, s]));
  drawList();
}

// ---------------------------------------------------------------- detail

const row = (...cells) => el('tr', {}, ...cells.map((c) => (c instanceof HTMLTableCellElement ? c : el('td', {}, c))));
const num = (text) => el('td', { className: 'n' }, text);
const table = (head, rows) => el('div', { className: 'scroll' }, el('table', {},
  el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col', className: h.n ? 'n' : null }, h.text ?? h)))), el('tbody', {}, ...rows)));
const note = (text) => el('p', { className: 'note' }, text);
const inferred = (yes) => (yes ? el('span', { className: 'tag', title: 'Probable owner, from claims with the same name nearby or from a name you gave. No listing names the holder yet.' }, 'inferred') : null);
const said = (text, bad = false) => { $('said').textContent = text; $('said').className = 'said' + (bad ? ' bad' : ''); };

// One change at a time; the list and the detail are read again after it.
async function change(work, done) {
  if (busy) return false;
  busy = true;
  const about = { id: chosen, name: $('detail-title').textContent };
  const controls = [...$('detail').querySelectorAll('button, input, textarea, select')];
  controls.forEach((b) => { b.disabled = true; });
  let ok = false;
  try {
    await work();
    ok = true;
  } catch (err) {
    said((wanted === about.id ? '' : about.name + ': ') + err.message, true);
  }
  busy = false;
  controls.forEach((b) => { b.disabled = false; });
  if (ok) {
    await reread();
    if (done) said((wanted === about.id ? '' : about.name + ': ') + done);
  }
  return ok;
}

async function reread() {
  try {
    await readList();
    if (wanted !== null) await show(wanted, { stay: true });
  } catch (err) {
    said(err.message, true);
  }
}

function drawHead(c) {
  const url = '/api/candidates/' + c.id;
  // After a click the page is drawn again: the keyboard goes back to the button for the status chosen.
  const setStatus = async (status) => { if (await change(() => send(url, 'PUT', { status }), 'Status changed to ' + status + '.')) $('detail-head').querySelector('.steps [aria-pressed="true"]')?.focus(); };
  const name = el('input', { type: 'text', id: 'edit-name', maxlength: 120 });
  name.value = c.name;
  const commodity = el('select', { id: 'edit-commodity' }, ...data.commodities.map((x) => el('option', { value: x.code }, x.name)));
  commodity.value = c.commodity;
  const remove = el('button', { type: 'button', className: 'quiet', onclick: async () => {
    if (remove.dataset.sure !== '1') { remove.dataset.sure = '1'; remove.textContent = 'Delete for good, with its comments?'; return; }
    if (await change(async () => { await send(url, 'DELETE'); if (wanted === c.id) closeDetail(); }, '')) { $('summary').tabIndex = -1; $('summary').focus(); }
  } }, 'Delete');
  $('detail-head').replaceChildren(
    el('div', { className: 'steps', role: 'group', 'aria-label': 'Status' }, ...data.statuses.map((status) =>
      el('button', { type: 'button', className: 'quiet', 'aria-pressed': String(status === c.status), onclick: () => { if (status !== c.status) setStatus(status); } }, status))),
    el('div', { className: 'actions' },
      el('a', { className: 'button', href: '/explorer.html?commodity=' + c.commodity + '#13/' + c.lat + '/' + c.lon }, 'Open in the Explorer'),
      el('a', { className: 'button', href: '/explorer.html?outline=' + c.id }, 'Change the outline'),
      el('span', {}, 'Export:'),
      ...[['kml', 'KML'], ['geojson', 'GeoJSON'], ['zip', 'Shapefile']].map(([format, text]) => el('a', { className: 'button', href: url + '/export.' + format, download: '' }, text))),
    el('details', {}, el('summary', {}, 'Rename, change the commodity or delete'),
      el('form', { className: 'company-form', autocomplete: 'off', onsubmit: (event) => {
        event.preventDefault();
        const body = { ...(name.value.trim() !== c.name ? { name: name.value } : {}), ...(commodity.value !== c.commodity ? { commodity: commodity.value } : {}) };
        if (Object.keys(body).length === 0) { said('Nothing was changed.'); return; }
        change(() => send(url, 'PUT', body), 'Saved.');
      } },
        el('label', {}, 'Name', name), el('label', {}, 'Commodity', commodity),
        el('div', { className: 'actions wide' }, el('button', { type: 'submit' }, 'Save'), remove))));
}

function drawFacts(c) {
  const body = [];
  const wrong = c.cellList.filter((x) => ['claimed', 'closed'].includes(x.now));
  const title = (x) => bare(x.label + ' of ' + (x.township ? x.township + ' ' : '') + (x.sectionLabel ? 'sec. ' + sectionText(x.sectionLabel) : ''));
  if (wrong.length > 0) {
    body.push(el('div', {}, el('p', { className: 'bad' }, wrong.length + ' of its ' + plural(c.cellList.length, 'cell') + (wrong.length === 1 ? ' is' : ' are') + ' now claimed or closed:'),
      el('ul', {}, ...wrong.slice(0, 20).map((x) => el('li', {}, title(x) + ': ' + x.now + (x.conflictSince ? ', first seen ' + date(x.conflictSince) : '')))),
      wrong.length > 20 ? note('And ' + (wrong.length - 20) + ' more.') : null));
  }

  if (c.unmapped.length > 0) {
    const named = [...new Set(c.unmapped.flatMap((w) => w.sections))].map(sectionText);
    body.push(el('p', { className: 'bad' }, plural(c.unmapped.length, 'withdrawal without an outline names', 'withdrawals without an outline name') + ' ground of this candidate' + (named.length > 0 ? ' (sec. ' + named.join(', ') + ')' : '') + ' and may close it to ' + c.commodityName.toLowerCase() + ', not counted in the figures: ' + c.unmapped.map((w) => (w.case_name ? w.case_name + ', ' : '') + w.case_number).join('; ') + '. Check the Master Title Plat.'));
  }

  if (c.namedClaims.length > 0) {
    const one = c.namedClaims.length === 1;
    const sections = [...new Set(c.namedClaims.flatMap((n) => n.sections))].sort().map(sectionText);
    body.push(el('div', {}, el('p', { className: 'bad' }, plural(c.namedClaims.length, 'active claim names', 'active claims name') + ' its ground in BLM\'s text' + (sections.length > 0 ? ' (sec. ' + sections.join(', ') + ')' : '') +
      ', but BLM draws ' + (one ? 'it' : 'them') + ' elsewhere. ' + (one ? 'It is' : 'They are') + ' not counted in the figures, and the ground may be taken: check BLM\'s records and the county.'),
    el('details', {}, el('summary', {}, one ? 'This claim' : 'These claims'), el('ul', {}, ...c.namedClaims.map((n) => el('li', {}, n.name || '(no name)', ' ', atBlm(el, n.serial), ', drawn ' + near(n.metres) + ' away'))))));
  }

  const saved = [];
  if (Math.round(c.availabilitySaved) !== Math.round(c.availability)) saved.push(Math.round(c.availabilitySaved) + '% was likely open');
  const beside = c.cellList.filter((x) => x.now === 'part_claimed');
  if (beside.length > 0) body.push(el('p', { className: 'bad' }, plural(beside.length, 'cell is', 'cells are') + ' partly claimed: ' + beside.slice(0, 10).map(title).join('; ') + (beside.length > 10 ? ' and others' : '') +
    '. BLM names only the quarter section of the claims there. Check the county records for where they lie; the claims and their holders are listed below.'));
  // Every doubt stands here, before the reasons, and is not said again below.
  for (const g of platGroups(c.platChecks)) body.push(el('p', { className: 'bad' }, 'Check the Master Title Plat' + (g.share > 0 ? ', ' + g.most + percent(g.share) + ' of it' : '') + ': ' + g.why + ' It counts as open, and a claim there could be void (' + g.cases.join(', ') + ').'));
  if (c.metalsDoubt && c.land.metals_only >= 0.001) body.push(el('p', { className: 'bad' }, percent(c.land.metals_only) + ' of it is closed except to metals and counted as open to ' + c.commodityName.toLowerCase() + '. ' + c.metalsDoubt));
  if (c.holdingNote) body.push(el('p', { className: 'bad' }, c.holdingNote));
  if (body.length > 0) body.unshift(el('h3', {}, 'Warnings'));
  body.push(el('h3', {}, 'Why this ground'), !c.scored ? note('Not ranked yet: run a sync from Data health.') : table(['', 'Now'], [
    row('Evidence of ' + c.commodityName.toLowerCase() + ' within ' + c.evidenceKm + ' km' + (c.sections.length > 1 ? ', best section' : ''), kinds(c.evidence, c.possible[c.commodity]?.rank) + (agree(c.evidence) ? ': ' + agree(c.evidence) : '')),
    row(NEAREST, nearOf(c)),
    row('Room for full lode claims', 'about ' + count(c.room)),
    row('Likely open', Math.round(c.availability) + '%'),
  ]), c.scored && c.leastStaking > 1 ? note('Stakings of fewer than ' + c.leastStaking + ' claims do not count as new staking, unless a tracked company made them.') : null, saved.length > 0 ? note('When the outline was saved on ' + date(c.outlined) + ', ' + saved.join(' and ') + '.') : null);
  if (c.sections.length > 0) {
    body.push(table(['Section', { text: 'Acres', n: true }, 'Evidence', NEAREST],
      c.sections.map((s) => row(bare((s.township ? s.township + ' ' : '') + 'sec. ' + sectionText(s.label || s.id.slice(-3))), num(count(Math.round(s.acres))), agree(s.evidence) || 'none that counts', s.metres === null && !s.closeKnown ? 'no likely open ground' : near(s.metres)))));
  }

  body.push(el('h3', {}, 'Land status'), c.surface.length === 0 ? note('No surface manager is on record.')
    : table(['Surface manager', 'Counts as', { text: 'Share', n: true }], c.surface.map((s) => row(AGENCIES[s.agency] || s.agency, s.agency === 'UND' && c.land.mineralsByPatents && c.land.private >= 0.001 ? 'Private where a land patent says so: possible, not recommended' : LAND[s.class], num(percent(s.share))))));
  body.push(c.designations.length === 0 ? note('No designation covers it.')
    : table(['Designation', 'Effect', { text: 'Share', n: true }], c.designations.map((d) => row((d.name || '(no name)') + ' (' + KINDS[d.kind] + ')', d.closes ? 'Closed' : d.kind === 'wilderness_study_area' ? 'Open, with stricter surface rules' : 'Open', num(percent(d.share))))));
  const unmapped = c.land.mineralsUnmapped;
  const unclear = c.land.mineralsUnclear;
  body.push(unmapped > 0.999 ? note('Who owns the minerals is not known here: BLM publishes no usable map for this state, and no land patent that kept them is on record.')
    : c.land.split >= 0.001 || c.land.unshown >= 0.001 || unmapped >= 0.001 || unclear >= 0.001 ? table(['Mineral ownership', 'What it means', { text: 'Share', n: true }], [
      c.land.split >= 0.001 ? row('Private land over federal minerals', 'Possible under special rules; not counted as likely open. On old stock-raising homesteads a notice to BLM and to the surface owner comes first.', num(percent(c.land.split))) : null,
      c.land.unshown >= 0.001 ? row('Federal land, no claimable federal minerals shown', 'This does not change the ranking, and the map has gaps.', num(percent(c.land.unshown))) : null,
      unclear >= 0.001 ? row('Not certain', 'A land patent kept the minerals for the United States, but BLM has a sale of minerals on record here, or the reservation or the outline of the patent is not clear. Read the patent.', num(percent(unclear))) : null,
      unmapped >= 0.001 ? row('Not known', 'BLM publishes no usable map for the state this part lies in, and no land patent that kept the minerals is on record.', num(percent(unmapped))) : null,
    ].filter(Boolean))
    : c.land.mineralsByPatents ? note('Mineral ownership: land patents kept the minerals under all of it for the United States.')
    : note('Mineral ownership: the map shows federal hardrock minerals under all of its federal land, and no federal hardrock minerals under private land. It can still show other kinds or undetermined ones there: click the ground in the Explorer.'));
  const effect = (w) => (w.effect === 'closes' ? 'Closed' : w.effect === 'closes_nonmetallic' ? (c.metalsDoubt ? 'Counted as open, not certain, to ' : c.isMetal ? 'Open to ' : 'Closed to ') + c.commodityName.toLowerCase() + ' (closed except to metals)' : 'Not decided: counts as closed');
  body.push(c.withdrawals.length === 0 ? note('No mapped withdrawal closes any of it.' + (c.unmapped.length > 0 ? ' One without an outline may: see the warning at the top.' : ''))
    : table(['Withdrawal', 'Effect', { text: 'Share', n: true }], c.withdrawals.slice(0, 20).map((w) => row((w.case_name || w.type_name || w.product_name || '(no name)') + ', ' + w.case_number, effect(w), num(percent(w.share))))));

  body.push(el('h3', {}, 'Active claims on the outline'), c.claimsOn.length === 0 ? note('None, as BLM maps them.')
    : table(['Claim', 'Serial number', 'Type', 'Holder', 'Entered by BLM'], c.claimsOn.map((k) => row(k.name || '(no name)', atBlm(el, k.serial), k.type || '', el('td', {}, k.holder || 'Not known', inferred(k.inferred)), el('td', { className: 'when' }, day(k.entered))))),
    c.claimsOnTotal > c.claimsOn.length ? note('The newest ' + c.claimsOn.length + ' of ' + count(c.claimsOnTotal) + ' are listed.') : null);

  const n = c.neighbours;
  body.push(el('h3', {}, 'Neighbouring claimants, within ' + n.km + ' km'), n.claims === 0 ? note('No active claim lies within ' + n.km + ' km.')
    : el('div', {}, note(plural(n.claims, 'active claim') + ', ' + plural(n.holders, 'named holder') + (n.masked > 0 ? ', ' + plural(n.masked, 'claim') + ' of private individuals' : '') + (n.unknown > 0 ? ', ' + plural(n.unknown, 'claim') + ' with no holder known' : '') + '.' + (n.listed > n.rows.length ? ' The ' + n.rows.length + ' largest are listed.' : '')),
      table(['Holder', 'Tier', { text: 'Claims', n: true }, 'Newest entered'], n.rows.map((h) => row(
        el('td', {}, h.company ? el('a', { href: '/companies.html?company=' + h.company }, h.holder) : h.holder || 'No holder known', inferred(h.inferred > 0)),
        TIERS[h.tier] || '', num(count(h.claims)), el('td', { className: 'when' }, day(h.newest)))))));
  $('detail-facts').replaceChildren(...body.filter(Boolean));
}

const written = new Map(); // comments typed and not sent, per candidate
function drawComments(c) {
  const box = el('textarea', { id: 'comment', rows: 3, maxlength: 5000, oninput: () => written.set(c.id, box.value) });
  box.value = written.get(c.id) ?? '';
  $('detail-comments').replaceChildren(el('h3', {}, 'Comments'),
    el('form', { onsubmit: async (event) => {
      event.preventDefault();
      if (!box.value.trim()) { said('Write a comment first.', true); return; }
      const value = box.value;
      if (await change(async () => { await send('/api/candidates/' + c.id + '/comments', 'POST', { text: value }); written.delete(c.id); }, 'Comment added.')) $('comment').focus();
    } }, el('label', { for: 'comment', className: 'unseen' }, 'Add a comment'), box, el('p', { className: 'actions' }, el('button', { type: 'submit' }, 'Add comment'))),
    c.commentList.length === 0 ? note('None yet.') : el('ul', { className: 'comments' }, ...c.commentList.map((m) => el('li', {}, el('small', {}, date(m.at)), el('p', {}, m.body)))));
}

function drawMap(c) {
  const shapes = {
    outline: { type: 'Feature', geometry: c.shape, properties: {} },
    cells: { type: 'FeatureCollection', features: c.cellList.map((x) => ({ type: 'Feature', geometry: x.shape, properties: { bad: ['claimed', 'closed'].includes(x.now) } })) },
  };
  const box = [[c.west, c.south], [c.east, c.north]];
  if (map) {
    map.resize();
    const put = () => { for (const [name, shape] of Object.entries(shapes)) map.getSource(name).setData(shape); };
    if (map.getSource('outline')) put(); else map.once('load', put);
    map.fitBounds(box, { padding: 50, maxZoom: 15, animate: false });
    return;
  }
  const CLAIM_COLOR = ['match', ['get', 'claim_type'], 'placer', COLOR.placer, ['mill site', 'tunnel site'], COLOR.site, COLOR.claim]; // as on the Explorer
  const tiles = (name) => [location.origin + '/tiles/' + name + '/{z}/{x}/{y}.pbf'];
  try {
    map = new maplibregl.Map({
      container: 'detail-map', bounds: box, fitBoundsOptions: { padding: 50, maxZoom: 15 }, minZoom: 5, maxZoom: 17,
      dragRotate: false, pitchWithRotate: false, cooperativeGestures: true, attributionControl: { compact: true },
      style: { version: 8, sources: {
        osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' },
        claims: { type: 'vector', tiles: tiles('claims'), minzoom: 10, maxzoom: 14 }, sections: { type: 'vector', tiles: tiles('sections'), minzoom: 11, maxzoom: 14 },
        outline: { type: 'geojson', data: shapes.outline }, cells: { type: 'geojson', data: shapes.cells },
      }, layers: [
        { id: 'paper', type: 'background', paint: { 'background-color': COLOR.paper } },
        { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.45, 'raster-opacity': 0.9 } },
        { id: 'claims-fill', type: 'fill', source: 'claims', 'source-layer': 'claims', paint: { 'fill-color': CLAIM_COLOR, 'fill-opacity': 0.1 } },
        { id: 'claims-line', type: 'line', source: 'claims', 'source-layer': 'claims', paint: { 'line-color': CLAIM_COLOR, 'line-width': 1 } },
        { id: 'sections-line', type: 'line', source: 'sections', 'source-layer': 'sections', paint: { 'line-color': COLOR.grid, 'line-opacity': 0.6, 'line-width': 0.7 } },
        { id: 'cells-fill', type: 'fill', source: 'cells', paint: { 'fill-color': ['case', ['get', 'bad'], COLOR.closed, COLOR.candidate], 'fill-opacity': ['case', ['get', 'bad'], 0.55, 0.15] } },
        { id: 'cells-line', type: 'line', source: 'cells', paint: { 'line-color': COLOR.candidate, 'line-width': 0.6 } },
        { id: 'outline-line', type: 'line', source: 'outline', paint: { 'line-color': COLOR.candidate, 'line-width': 3 } },
      ] },
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  } catch (err) {
    map = null;
    $('detail-map').textContent = 'The map could not start: ' + err.message;
  }
}

function closeDetail() {
  chosen = wanted = null;
  $('detail').hidden = true;
  history.replaceState(null, '', location.pathname);
}

// `stay`: the candidate on show is read again, so the page does not move.
async function show(id, { stay = false } = {}) {
  const mine = ++asked;
  wanted = id;
  if (!stay) said('');
  let c;
  try {
    c = await ask('/api/candidates/' + id);
  } catch (err) {
    if (mine !== asked) return;
    closeDetail();
    $('summary').textContent = err.message;
    return;
  }
  if (mine !== asked) return;
  chosen = id;
  history.replaceState(null, '', '?id=' + id);
  drawList();
  $('detail').hidden = false;
  $('detail-title').textContent = c.name;
  $('detail-sub').textContent = c.commodityName + ' · ' + states(c).join(', ') + ' · ' + where(c) + ' · ' + plural(c.cells, 'cell') + ', ' + count(Math.round(c.acres)) + ' acres · saved ' + date(c.created) +
    ' · ' + c.status + ' since ' + date(c.statusSince);
  drawHead(c);
  drawFacts(c);
  drawComments(c);
  drawMap(c);
  $('detail-foot').textContent = (c.cellList.some((x) => x.approximate) ? 'Some of its cells are approximate: BLM has no 40-acre cells there. ' : '') + (c.asOf ? 'Claims copied from BLM on ' + date(c.asOf) + '. ' : '') +
    'Likely, never confirmed: mineral ownership is mapped for seven of the eleven states, with gaps, and known only from land patents in the other four, the Forest Service publishes few of its withdrawals in California, and claims or withdrawals without a shape may be missing. BLM maps most claims to the quarter section, and often shows a new one only two to three months after it was staked. Check the Master Title Plat and the county records before staking.';
  if (!stay) $('detail-title').focus();
}

// ----------------------------------------------------------------- start

(async () => {
  try {
    await readList();
  } catch (err) {
    $('summary').textContent = err.message;
    $('choices').hidden = true;
    return;
  }
  $('choices').addEventListener('submit', (event) => event.preventDefault());
  $('choices').addEventListener('change', drawList);
  const id = new URLSearchParams(location.search).get('id');
  if (/^\d{1,9}$/.test(id ?? '')) show(Number(id));
})();
