import { asksOf, decisionsText, evidenceText } from '/page-words.js';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// Text from the sources is always set as text, never as markup.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') node.className = value;
    else if (name in node && name !== 'list') node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

async function ask(url, method = 'GET', body) {
  const raw = body instanceof Blob;
  let reply;
  try {
    reply = await fetch(url, {
      method,
      headers: { 'x-nvr-app': '1', ...(body === undefined ? {} : { 'content-type': raw ? 'application/octet-stream' : 'application/json' }) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new Error('The app is not answering. Start it with: npm start');
  }
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw new Error(data.error || 'The app did not answer (' + reply.status + ').');
  return data;
}

const NAMES = { closed: 'Closed', metals: 'Metals only', conditional: 'Conditional', open: 'Open' };
const ORDER = ['closed', 'metals', 'conditional', 'open'];
const BASIS = { law: 'By law', yours: 'Your choice', doubt: 'In doubt', source: 'As mapped', draft: 'Not checked yet' };
const GOODS = { law: 'What the law says.', yours: 'Decided by you, not by a law.', doubt: 'Only the Master Title Plat settles it.', source: 'What the map of the source says.', draft: 'The app\'s own reading, which the geologist has not checked yet.' };

let data = null;
let preview = null; // of the changes as they stand; null once one of them changes
let edits = 0; // counts the changes made, so that a preview asked for before one is not taken for it
let busy = false;
let timer = null;
const drafts = new Map(); // key -> { layer, category, state, item, label, setting, whole, reason }
const unfolded = new Set(); // the groups left open when the page is drawn again
const whole = new Set(); // the tables shown to the last row
const look = { text: '', choice: 'all' }; // what the lists are narrowed to
const isLooking = () => look.text !== '' || look.choice !== 'all';

const key = (c) => [c.layer, c.category, c.state ?? '', c.item ?? ''].join('|');
const ruleOf = (c) => data.rules.find((r) => key(r) === key(c)) ?? null;
const inForce = (c) => (drafts.has(key(c)) ? drafts.get(key(c)) : ruleOf(c));
const acres = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + ' million acres' : number.format(Math.round(n)) + ' acres');
// Of one place only: a whole layer lies in many.
const mapLink = (x) => (x.lat != null && (x.item || x.category === undefined) ? el('a', { href: '/explorer.html#11/' + x.lat.toFixed(4) + '/' + x.lon.toFixed(4) }, 'Show on the map') : null);
const plural = (n, one, many = one + 's') => number.format(n) + ' ' + (n === 1 ? one : many);

const readingText = (c) => {
  if (c.reading === null || c.reading === undefined) return 'Nothing mapped';
  if (typeof c.reading === 'string') return c.layer === 'surface' && c.category === 'PVT' ? 'Possible only' : NAMES[c.reading];
  return 'Each its own: ' + ORDER.filter((k) => c.reading[k] > 0).map((k) => number.format(c.reading[k]) + ' ' + NAMES[k].toLowerCase()).join(', ');
};

// ------------------------------------------------------------- drafts

const touched = new Set(); // rows changed since the lists were last narrowed: they keep their place, also when set back
function draft(c, changes) {
  touched.add(key(c));
  const now = inForce(c);
  const next = { layer: c.layer, category: c.category, state: c.state ?? '', item: c.item ?? '', label: c.label, setting: now?.setting ?? null, whole: now?.whole ?? false, reason: now?.reason ?? null, ...changes };
  const rule = ruleOf(c);
  if ('setting' in changes && rule?.setting === next.setting) next.whole = rule.whole;
  if (next.setting !== 'open' && next.setting !== 'conditional') next.whole = false;
  if (next.setting === null) next.reason = null;
  const same = (rule?.setting ?? null) === next.setting && (rule?.whole ?? false) === next.whole && (rule?.reason ?? null) === (next.reason || null);
  if (same) drafts.delete(key(c)); else drafts.set(key(c), next);
  changed();
}

const changed = () => { edits += 1; preview = null; };
// Another reason changes no ground, so a preview stands; it goes by the draft or starts one.
function setReason(c, text) {
  const d = drafts.get(key(c));
  if (d) d.reason = text;
  else draft(c, { reason: text });
}

// The choice of a setting. What a law closes for good shows a lock instead.
function picker(c, { follow }) {
  const now = inForce(c);
  if (c.most === 'closed' && c.reading === 'closed' && !now) return el('div', {}, el('span', { className: 'lock' }, 'Locked'), c.lock && c.lock !== c.why ? el('span', { className: 'note small' }, c.lock) : null);
  const select = el('select', { 'aria-label': 'Setting for ' + c.label, className: drafts.has(key(c)) ? 'changed' : null },
    el('option', { value: '' }, follow),
    ORDER.filter((s) => (s !== 'metals' || c.layer === 'withdrawal') && ORDER.indexOf(s) <= ORDER.indexOf(c.most ?? 'open')).map((s) => el('option', { value: s }, NAMES[s])));
  select.value = now?.setting ?? '';
  select.addEventListener('change', () => { draft(c, { setting: select.value || null }); draw(); focusOn(c); });
  select.dataset.key = key(c);
  return el('div', {}, select, c.most !== 'open' && c.lock ? el('span', { className: 'note small' }, c.lock) : null);
}
const focusOn = (c) => [...document.querySelectorAll('select[data-key]')].find((s) => s.dataset.key === key(c))?.focus();

const tag = (basis) => el('span', { className: 'tag basis ' + basis, title: GOODS[basis] }, BASIS[basis]);
const table = (heads, rows, name) => el('div', { className: 'scroll' }, el('table', { 'aria-label': name },
  el('thead', {}, el('tr', {}, heads.map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, rows)));

// What the app read by itself and the geologist can still change; what a law closes for good is apart.
const isToCheck = (c) => c.basis === 'draft' && c.most !== 'closed';
const CHOICES = { all: () => true, check: isToCheck, doubt: (c) => c.basis === 'doubt', mine: (c) => c.layer === 'area' || c.decided || Boolean(ruleOf(c)?.setting) };
const stateName = (code) => data.states.find((s) => s.code === code)?.name ?? code;
// A layer with a change not applied yet is never out of sight.
function passes(c) {
  if (drafts.has(key(c)) || touched.has(key(c))) return true;
  const words = [c.label, c.item, c.category, c.why, c.lock, c.area?.law, c.area?.origin, ruleOf(c)?.reason, c.area?.state ? stateName(c.area.state) : null, c.state ? stateName(c.state) : null].filter(Boolean).join(' ').toLowerCase();
  return CHOICES[look.choice](c) && look.text.toLowerCase().split(/\s+/).every((word) => words.includes(word));
}

// The layers of one group. A long group starts with its first 25, and a reason that many of its layers share is said once, above.
const FIRST = 25;
function listOf(id, cs, name) {
  const shared = new Map();
  for (const c of cs) shared.set(c.why, (shared.get(c.why) ?? 0) + 1);
  const [why, n] = [...shared].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const once = why && n > 3 && n >= cs.length / 3 ? why : null; // not the law of a few places, which would read as that of all
  const isCut = cs.length > FIRST + 2 && !whole.has(id);
  // A doubt, a decision, a setting and a change are in sight wherever they stand.
  const must = (c) => c.basis === 'doubt' || c.decided || drafts.has(key(c)) || touched.has(key(c)) || Boolean(ruleOf(c)?.setting);
  const shown = isCut ? cs.filter((c, i) => i < FIRST || must(c)) : cs;
  const all = isCut ? el('button', { type: 'button', className: 'plain show-all' }, 'Show all ' + number.format(cs.length)) : null;
  all?.addEventListener('click', () => { whole.add(id); drawLists(); const row = $('content').querySelector('[data-list="' + id + '"] tbody').rows[FIRST]; row.tabIndex = -1; row.focus({ preventScroll: true }); });
  const share = isCut && id === 'unchecked' ? cs.slice(0, FIRST).reduce((sum, c) => sum + (c.acres ?? 0), 0) / cs.reduce((sum, c) => sum + (c.acres ?? 0), 0) : 0;
  const box = el('div', {}, once ? el('p', { className: 'note' }, 'Unless a line says otherwise: ' + once) : null, table(HEADS, shown.map((c) => line(c, { once })), name),
    share > 0 || shown.length > FIRST && isCut ? el('p', { className: 'note' }, [share > 0 ? 'The ' + FIRST + ' largest have ' + Math.floor(share * 100) + '% of the acres.' : null, isCut && shown.length > FIRST ? 'The last ' + (shown.length - FIRST === 1 ? 'one is' : (shown.length - FIRST) + ' are') + ' shown for a doubt, a decision of yours or a change.' : null].filter(Boolean).join(' ')) : null, all);
  box.dataset.list = id;
  return box;
}

// One row of a layer: what the app reads, why, and the setting over it.
function line(c, { follow = 'As read', once = null } = {}) {
  const now = inForce(c);
  return el('tr', { className: drafts.has(key(c)) ? 'changed' : null },
    el('th', { scope: 'row' }, c.label, c.state && c.layer !== 'area' ? el('span', { className: 'note small' }, data.states.find((s) => s.code === c.state)?.name ?? c.state) : null,
      c.layer === 'withdrawal' && c.item ? el('span', { className: 'note small' }, c.item) : null),
    el('td', {}, el('span', { className: now?.setting ? 'replaced' : null }, readingText(c)), now?.setting ? el('strong', {}, ' ' + NAMES[now.setting]) : null),
    el('td', {}, tag(c.basis), c.decided && c.basis !== 'yours' ? [' ', tag('yours')] : null, el('span', { className: 'why' + (c.why === once ? ' note' : '') }, c.why === once ? 'As said above.' : c.why), reasonOf(c)),
    el('td', { className: 'size' }, c.acres != null ? acres(c.acres) : '', c.n != null && c.n > 1 ? el('span', { className: 'note small' }, plural(c.n, c.layer === 'withdrawal' ? 'case' : 'area')) : null, mapLink(c)),
    el('td', {}, picker(c, { follow }), wholeBox(c)));
}
// The owner's own words on a setting, which can be changed without changing the setting.
function reasonOf(c) {
  const now = inForce(c);
  if (!now?.setting || drafts.has(key(c))) return null;
  const edit = el('button', { type: 'button', className: 'plain' }, now.reason ? 'Change reason' : 'Add a reason');
  edit.addEventListener('click', () => {
    drafts.set(key(c), { layer: c.layer, category: c.category, state: c.state ?? '', item: c.item ?? '', label: c.label, ...now });
    changed();
    draw();
    $('drafts').querySelector('[data-reason="' + CSS.escape(key(c)) + '"]')?.focus();
  });
  return el('div', {}, now.reason ? el('span', { className: 'why' }, 'Your reason: ' + now.reason) : null, edit);
}
const HEADS = ['Layer', 'Counts as', 'Why', 'Size', 'Your setting'];

// Whether a Special setting also sets aside the wider closures on the same ground.
function wholeBox(c) {
  const now = inForce(c);
  if (!c.item || !now || !['open', 'conditional'].includes(now.setting)) return null;
  const box = el('input', { type: 'checkbox', checked: now.whole });
  box.addEventListener('change', () => { draft(c, { whole: box.checked }); draw(); [...document.querySelectorAll('input[data-whole]')].find((b) => b.dataset.whole === key(c))?.focus(); });
  box.dataset.whole = key(c);
  return el('label', { className: 'check small' }, box, ' Also set aside other closures on this ground, except locked ones');
}

function fold(id, title, about, ...content) {
  const box = el('details', { open: unfolded.has(id) || isLooking() }, el('summary', {}, el('strong', {}, title), about ? el('span', { className: 'note' }, ' ' + about) : null), ...content);
  box.dataset.fold = id;
  box.addEventListener('toggle', () => { if (isLooking()) return; if (box.open) unfolded.add(id); else unfolded.delete(id); });
  return box;
}

// ------------------------------------------------------------ the lists

// A folded group says its doubts.
const doubts = (cs) => { const n = cs.filter((c) => c.basis === 'doubt').length; return n > 0 ? ', ' + number.format(n) + ' in doubt' : ''; };

function drawNational() {
  const of = (layer) => data.categories.filter((c) => c.layer === layer);
  const measured = new Set(data.categories.map(key));
  const lost = extra((r) => r.item === '' && r.state === '' && !measured.has(key(r)));
  const types = of('withdrawal');
  // A folded group says how many of its layers go by a setting of the owner.
  const sized = (cs, text) => { const own = cs.filter((c) => ruleOf(c)?.setting).length; return text + doubts(cs) + (own > 0 ? ', ' + number.format(own) + ' with a setting of yours' : ''); };
  const group = (id, title, cs, about, name, before) => {
    const found = cs.filter(passes);
    return found.length === 0 ? null : fold(id, title, isLooking() ? number.format(found.length) + ' of ' + about + doubts(found) : sized(cs, about), before, listOf(id, found, name));
  };
  const checked = types.filter((c) => c.basis !== 'draft');
  const unchecked = types.filter(isToCheck);
  const locked = types.filter((c) => c.basis === 'draft' && c.most === 'closed');
  // A law closes the kind, yet BLM's entry leaves some of its cases less than closed: those can still be set to Closed.
  const loose = (c) => (typeof c.reading === 'string' ? (c.reading === 'closed' ? 0 : c.n ?? 1) : (c.reading?.conditional ?? 0) + (c.reading?.metals ?? 0) + (c.reading?.open ?? 0));
  const looseCases = locked.reduce((sum, c) => sum + loose(c), 0);
  const lostShown = lost.filter((r) => passes({ ...r, basis: 'yours' }));
  const groups = [
    group('surface', 'Who manages the surface', of('surface'), plural(of('surface').length, 'manager'), 'Who manages the surface'),
    group('designation', 'Areas set apart', of('designation'), plural(of('designation').length, 'kind'), 'Areas set apart'),
    group('checked', 'Withdrawals, types checked by the geologist', checked, plural(checked.length, 'type'), 'Withdrawal types checked'),
    unchecked.length > 0 && !isLooking() ? el('p', { className: 'note' }, 'You need not check these types: the app works without it. Reviewing the largest can free ground it now counts as closed.') : null,
    group('unchecked', 'Withdrawals, types not checked yet', unchecked, plural(unchecked.length, 'type') + ', largest first', 'Withdrawal types not checked yet'),
    group('locked', 'Withdrawals, closed for good by law', locked, plural(locked.length, 'type') + (looseCases > 0 ? ', ' + plural(looseCases, 'case') + ' in them not read as Closed' : ''), 'Withdrawal types closed for good by law',
      el('p', { className: 'note' }, 'The app\'s own reading of the kind, not checked yet. None can be opened here.' + (looseCases > 0 ? ' In ' + plural(locked.filter((c) => loose(c) > 0).length, 'of these types BLM\'s entry leaves', 'of these types BLM\'s entry leaves') + ' some cases Conditional or Metals only: you can set those types to Closed.' : ''))),
  ].filter(Boolean);
  $('national-list').replaceChildren(
    data.measured ? '' : el('p', { className: 'bad' }, 'The layers are not measured yet. This is done with the next sync.'),
    ...(lostShown.length > 0 ? [el('p', {}, 'Your settings on layers that hold nothing at present:'), table(HEADS, lostShown.map(ruleLine), 'Settings on empty layers')] : []),
    ...(groups.length > 0 ? groups : lostShown.length > 0 ? [] : [NONE()]));
}
const NONE = () => el('p', { className: 'note' }, 'Nothing here matches.');

const areaRow = (a) => ({ layer: 'area', category: String(a.id), label: a.name, state: '', item: '', most: 'open', area: a });
function areaLine(a) {
  const c = areaRow(a);
  const again = /^https:/.test(a.origin) ? el('button', { type: 'button', className: 'plain' }, 'Read again') : null;
  again?.addEventListener('click', () => act('Reading the map address.', async () => {
    const r = await ask('/api/rules/areas/' + a.id + '/read', 'POST');
    return r.changed ? a.name + ' has changed: now ' + acres(r.acres) + '.' : a.name + ' has not changed.';
  }));
  const remove = el('button', { type: 'button', className: 'plain' }, 'Remove');
  remove.addEventListener('click', () => act('Removing ' + a.name + '.', async () => {
    await ask('/api/rules/areas/' + a.id, 'DELETE');
    drafts.delete(key(c));
    return a.name + ' was removed. History can bring it back.';
  }));
  const now = inForce(c);
  return el('tr', { className: drafts.has(key(c)) ? 'changed' : null },
    el('th', { scope: 'row' }, a.name, el('span', { className: 'note small' }, 'Your area' + (a.state ? ', ' + (data.states.find((s) => s.code === a.state)?.name ?? a.state) : ''))),
    el('td', {}, now?.setting ? el('strong', {}, NAMES[now.setting]) : 'Not used yet'),
    el('td', {}, tag('yours'), el('span', { className: 'why' }, [a.law, 'From ' + a.origin + (a.where ? ' (' + a.where + ')' : '') + ', read ' + dateTime.format(new Date(a.addedAt)) + '.'].filter(Boolean).join('. ')), reasonOf(c)),
    el('td', { className: 'size' }, acres(a.acres), mapLink(a)),
    el('td', {}, picker(c, { follow: 'Not used' }), el('div', { className: 'buttons' }, again, remove)));
}

// The owner's settings that no row above shows.
function ruleLine(r) {
  const known = [...data.categories, ...data.special].find((c) => c.layer === r.layer && c.category === r.category && (c.item ?? '') === (r.item ?? ''));
  const wide = data.categories.find((c) => c.layer === r.layer && c.category === r.category);
  const c = { ...r, most: r.most ?? known?.most ?? wide?.most ?? 'open', lock: r.lock ?? known?.lock ?? null };
  const now = inForce(c);
  return el('tr', { className: drafts.has(key(c)) ? 'changed' : null },
    el('th', { scope: 'row' }, r.label), el('td', {}, now?.setting ? el('strong', {}, NAMES[now.setting]) : 'Follows the wider setting'),
    el('td', {}, tag('yours'), el('span', { className: 'why' }, 'Set on this page.'), reasonOf(c)), el('td', {}), el('td', {}, picker(c, { follow: 'No setting' }), wholeBox(c)));
}
const extra = (wanted) => {
  const listed = new Set(data.special.map(caseRow).map(key));
  const all = new Map([...data.rules, ...drafts.values()].map((r) => [key(r), r]));
  return [...all.values()].filter((r) => r.layer !== 'area' && !listed.has(key(r)) && wanted(r));
};
let stateHas = false; // whether the state cases hold something of the owner's, which opens them once
let stateOpen = false; // as the owner left them, apart from what a search opens
$('state-fold').addEventListener('toggle', () => { if (!isLooking()) stateOpen = $('state-fold').open; });
const caseRow = (c) => ({ ...c, state: '' }); // its state only says where it lies

function drawState() {
  const cases = data.special.filter((c) => c.level === 'state').map(caseRow);
  const rows = [
    ...extra((r) => r.item === '' && r.state !== '').filter((r) => passes({ ...r, basis: 'yours' })).map(ruleLine),
    ...data.areas.filter((a) => a.level === 'state' && passes(areaRow(a))).map(areaLine),
  ];
  const found = cases.filter(passes);
  $('undecided').hidden = data.undecided.length === 0;
  $('undecided-list').replaceChildren(...data.undecided.map((u) => {
      const load = el('button', { type: 'button' }, 'Load this area');
      load.addEventListener('click', () => act('Reading the outlines from BLM.', async () => {
        const a = await ask('/api/rules/areas/address', 'POST', { name: u.name, level: 'state', state: u.state, law: u.law, url: u.url, where: u.where });
        return { area: a, said: u.name + ' was loaded: ' + acres(a.acres) + '. It is drafted as Conditional. Preview it, then apply.' };
      }));
      return el('div', { className: 'undecided' }, el('p', {}, el('strong', {}, u.name + ' (' + u.state + '). '), u.why), load);
  }));
  $('state-list').replaceChildren(...(rows.length + found.length > 0 ? [rows.length > 0 ? table(HEADS, rows, 'Your state settings and areas') : '', found.length > 0 ? listOf('state', found, 'State cases') : ''] : [NONE()]));
  const mine = extra((r) => r.item === '' && r.state !== '').length + data.areas.filter((a) => a.level === 'state').length; // whatever is looked for
  const own = mine + cases.filter((c) => ruleOf(c)?.setting).length;
  $('state-sum').textContent = (isLooking() ? number.format(rows.length + found.length) + ' of ' : '') + plural(cases.length + mine, 'case') + doubts(found) + (own > 0 ? ', ' + number.format(own) + ' with a setting or an area of yours' : '');
  // Opens by itself once it holds something of the owner's or a change, and for a search that finds something; else it stays as it was left.
  const has = own > 0 || cases.some((c) => drafts.has(key(c)));
  if (has && !stateHas) stateOpen = true;
  stateHas = has;
  $('state-fold').open = isLooking() ? rows.length + found.length > 0 : stateOpen;
}

function drawSpecial() {
  const listed = data.special.filter((c) => c.level === 'special').map(caseRow);
  const own = [...extra((r) => r.item !== '').filter((r) => passes({ ...r, basis: 'yours' })).map(ruleLine), ...data.areas.filter((a) => a.level === 'special' && passes(areaRow(a))).map(areaLine)];
  const found = listed.filter(passes);
  const inList = data.rules.filter((r) => listed.some((c) => key(c) === key(r))).length;
  $('special-list').replaceChildren(...[
    inList > 0 && !isLooking() ? el('p', {}, plural(inList, 'setting') + ' of yours on the areas and cases listed below.') : null,
    own.length > 0 ? table(HEADS, own, 'Your special settings') : inList > 0 || isLooking() ? null : el('p', {}, 'You have no Special setting of your own yet.'),
    found.length > 0 ? fold('read', 'Areas and cases the app read one by one', (isLooking() ? number.format(found.length) + ' of ' : '') + plural(listed.length, 'entry', 'entries') + doubts(found), listOf('read', found, 'Areas and cases read one by one')) : own.length > 0 ? null : NONE()].filter(Boolean));
}

// ------------------------------------------------------------ the search

function drawLists() { drawNational(); drawState(); drawSpecial(); drawLook(); holdButtons(); }
// While a sync runs, what would start another change is off.
function holdButtons() {
  if (data.waiting.running) for (const b of document.querySelectorAll('.history button, .undecided button, #area-add button, #state-list .buttons button, #special-list .buttons button')) b.disabled = true;
  else document.querySelector('#area-add button')?.removeAttribute('disabled');
}
const choiceButton = (choice) => $('finder-choice').querySelector('[data-choice="' + choice + '"]');
function drawLook() {
  const all = [...data.categories, ...data.special.map(caseRow), ...data.areas.map(areaRow)];
  const known = new Set(all.map(key));
  all.push(...extra((r) => !known.has(key(r))).map((r) => ({ ...r, basis: 'yours' })));
  const n = (choice) => all.filter(CHOICES[choice]).length;
  for (const [choice, text] of [['all', 'All'], ['doubt', 'In doubt'], ['mine', 'Decided by me'], ['check', 'Not checked yet']]) {
    const button = choiceButton(choice);
    button.textContent = text + ' (' + number.format(n(choice)) + ')';
    button.setAttribute('aria-pressed', String(look.choice === choice));
  }
  $('finder-clear').hidden = !isLooking();
  $('finder-said').textContent = isLooking() ? number.format(all.filter(passes).length) + ' of ' + number.format(all.length) + ' layers, cases and areas match. They are listed below.' : number.format(all.length) + ' layers, cases and areas, in the three lists below.';
}
function clearLook() { touched.clear(); Object.assign(look, { text: '', choice: 'all' }); $('finder-text').value = ''; drawLists(); }
let typing;
$('finder-text').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { touched.clear(); look.text = $('finder-text').value.trim(); if (data) drawLists(); }, 200); });
$('finder-choice').addEventListener('click', (event) => { const { choice } = event.target.dataset; if (!choice) return; touched.clear(); look.choice = choice; if (data) drawLists(); });
$('finder-clear').addEventListener('click', () => { clearLook(); $('finder-text').focus(); });
$('finder-form').addEventListener('submit', (event) => event.preventDefault());

function drawHistory() {
  const said = (v, before) => (v === null ? 'as read' : v.gone ? 'removed' : NAMES[v.setting] + (v.whole ? ', whole ground' : ''));
  $('history').replaceChildren(data.history.length === 0 ? el('p', {}, 'No setting has been changed yet.') : el('ol', { className: 'history' }, data.history.map((b) => {
    const undo = b.undone ? el('span', { className: 'note' }, 'Undone') : el('button', { type: 'button', className: 'plain' }, 'Undo');
    if (!b.undone) undo.addEventListener('click', () => act('Undoing.', async () => { await ask('/api/rules/undo/' + b.id, 'POST'); return 'Undone.'; }));
    return el('li', {}, el('p', {}, el('strong', {}, dateTime.format(new Date(b.at))), b.undoes ? ' Undid an earlier change.' : '', b.note ? ' ' + b.note : ''),
      el('ul', {}, b.changes.map((c) => el('li', {}, c.label + ': ' + said(c.before) + ' to ' + said(c.after)))), undo);
  })));
}

// ------------------------------------------------- the changes not applied

function drawDrafts() {
  const box = $('drafts');
  box.hidden = drafts.size === 0;
  if (drafts.size === 0) return box.replaceChildren();
  const words = (v) => (v?.setting ? NAMES[v.setting] + (v.whole ? ', other closures set aside' : '') : 'as read');
  const list = [...drafts.values()].map((d) => {
    const drop = el('button', { type: 'button', className: 'plain' }, 'Discard');
    drop.addEventListener('click', () => { drafts.delete(key(d)); changed(); draw(); $('drafts').querySelector('button')?.focus(); });
    const reason = d.setting ? el('input', { type: 'text', value: d.reason ?? '', maxLength: 500, placeholder: d.setting === 'conditional' ? 'What to check before staking' : 'Why (optional)', 'aria-label': 'Reason for ' + d.label }) : null;
    reason?.addEventListener('input', () => setReason(d, reason.value.trim() || null));
    if (reason) reason.dataset.reason = key(d);
    const from = ruleOf(d);
    return el('li', {}, el('span', {}, el('strong', {}, d.label), words(from) === words(d) ? ': another reason' : ' (' + words(from) + ') becomes ' + words(d)), reason, drop);
  });
  const look = el('button', { type: 'button', disabled: blocked() }, 'Preview');
  look.addEventListener('click', () => act('Working out the effect. This can take half a minute.', async () => {
    const at = edits;
    const answer = await ask('/api/rules/preview', 'POST', { changes: [...drafts.values()] });
    if (at !== edits) return 'The changes are not the same any more. Preview again.';
    preview = answer;
    return 'The effect is shown below.';
  }, { keep: true }));
  const go = el('button', { type: 'button', disabled: blocked() || preview === null }, 'Apply');
  go.addEventListener('click', () => act('Saving.', async () => {
    await ask('/api/rules', 'POST', { changes: [...drafts.values()] });
    drafts.clear();
    touched.clear();
    preview = null;
    return 'Saved. The map and the ranked ground follow in some minutes.';
  }));
  box.replaceChildren(el('h2', {}, plural(drafts.size, 'change') + ' not applied yet'), el('ul', {}, list), preview ? effect(preview) : el('p', { className: 'note' }, 'Preview the effect first. Nothing has changed so far.'),
    el('div', { className: 'buttons' }, look, go));
}

function effect(p) {
  const about = p.exact ? '' : 'about ';
  const moved = (x) => (x.gained > 0 ? '+' + about + acres(x.gained) : '') + (x.gained > 0 && x.lost > 0 ? ', ' : '') + (x.lost > 0 ? '−' + about + acres(x.lost) : '') || 'no change';
  const same = JSON.stringify(p.acres.metal) === JSON.stringify(p.acres.nonMetal);
  const ground = p.ground.filter((g) => g.gained > 0 || g.lost > 0);
  return el('div', { className: 'effect', tabIndex: -1 }, el('p', {}, el('strong', {}, 'Likely open ground: '), same ? moved(p.acres.metal) : moved(p.acres.metal) + ' for metals; ' + moved(p.acres.nonMetal) + ' for other minerals', '.'),
    el('p', {}, el('strong', {}, 'Ranked ground, roughly: '), ground.length === 0 ? 'no section gained or lost.' : ground.map((g) => g.name + ' ' + [g.gained > 0 ? '+' + number.format(g.gained) : null, g.lost > 0 ? '−' + number.format(g.lost) : null].filter(Boolean).join(' and ') + ' sections').join('; ') + '.'),
    [...drafts.values()].some((d) => d.layer !== 'area' && !d.whole && ['open', 'conditional'].includes(d.setting)) ? el('p', { className: 'note' }, 'Ground that another layer also closes stays closed.') : null,
    p.exact ? null : el('p', { className: 'note' }, 'Worked out from a sample, so these figures are rounded.'));
}

// ------------------------------------------------------------- the forms

const option = (value, text) => el('option', { value }, text);
function drawForms() {
  const states = () => data.states.map((s) => option(s.code, s.name));
  const settable = data.categories.filter((c) => c.most !== 'closed');
  const state = el('select', { required: true }, states());
  const group = (layer, title) => el('optgroup', { label: title }, settable.filter((c) => c.layer === layer).map((c) => option(key(c), c.label)));
  const layer = el('select', { required: true }, group('surface', 'Who manages the surface'), group('designation', 'Areas set apart'), group('withdrawal', 'Withdrawals by type'));
  const setting = el('select', { required: true });
  const offer = () => {
    const c = settable.find((x) => key(x) === layer.value);
    setting.replaceChildren(...ORDER.filter((s) => (s !== 'metals' || c?.layer === 'withdrawal') && ORDER.indexOf(s) <= ORDER.indexOf(c?.most ?? 'open')).map((s) => option(s, NAMES[s])));
  };
  layer.addEventListener('change', offer);
  offer();
  const stateForm = $('state-add');
  stateForm.replaceChildren(el('div', { className: 'fields' }, el('label', {}, 'State', state), el('label', {}, 'Layer', layer), el('label', {}, 'Setting', setting), el('button', {}, 'Add')));
  stateForm.onsubmit = (e) => {
    e.preventDefault();
    const c = settable.find((x) => key(x) === layer.value);
    draft({ layer: c.layer, category: c.category, item: '', state: state.value, label: c.label + ', ' + data.states.find((s) => s.code === state.value).name }, { setting: setting.value });
    draw();
  };

  const q = el('input', { type: 'search', placeholder: 'Name or case number', minLength: 3 });
  const found = el('ul', { className: 'found' });
  const said = el('p', { className: 'note', role: 'status' });
  let asked = 0;
  const search = async () => {
    const turn = (asked += 1);
    if (q.value.trim().length < 3) { found.replaceChildren(); said.textContent = ''; return; }
    try {
      const list = await ask('/api/rules/find?q=' + encodeURIComponent(q.value));
      if (turn !== asked) return;
      said.textContent = list.length === 0 ? 'Nothing found.' : '';
      found.replaceChildren(...list.map((c) => {
        const add = el('button', { type: 'button', className: 'plain' }, 'Choose');
        add.addEventListener('click', () => { draft(c, { setting: c.most === 'open' ? 'open' : c.most }); const d = drafts.get(key(c)); if (d) Object.assign(d, { most: c.most, lock: c.lock }); draw(); $('drafts').querySelector('input, button')?.focus(); });
        return el('li', {}, el('span', {}, c.label, el('span', { className: 'note small' }, c.kind)), c.most === 'closed' ? el('span', { className: 'lock', title: c.lock ?? '' }, 'Locked') : add);
      }));
    } catch (err) {
      if (turn === asked) said.textContent = err.message;
    }
  };
  let pause;
  q.addEventListener('input', () => { clearTimeout(pause); pause = setTimeout(search, 300); });
  const special = $('special-add');
  special.replaceChildren(el('label', {}, 'Find an area or a withdrawal', q), said, found);
  special.onsubmit = (e) => { e.preventDefault(); search(); };

  const name = el('input', { type: 'text', required: true, maxLength: 200 });
  const level = el('select', {}, option('special', 'Special case'), option('state', 'State case'));
  const where = el('select', {}, states());
  const inState = el('label', { hidden: true }, 'State', where);
  level.addEventListener('change', () => { inState.hidden = level.value !== 'state'; });
  const law = el('input', { type: 'text', maxLength: 500 });
  const file = el('input', { type: 'file', accept: '.geojson,.json,.kml,.kmz,.zip' });
  const url = el('input', { type: 'url', placeholder: 'https://…/MapServer/3' });
  const condition = el('input', { type: 'text', placeholder: "NAME = 'Example'", maxLength: 1000 });
  const areaForm = $('area-add');
  areaForm.replaceChildren(el('div', { className: 'fields' }, el('label', {}, 'Name', name), el('label', {}, 'Kind of case', level), inState, el('label', {}, 'Law or reason (optional)', law)),
    el('div', { className: 'fields' }, el('label', {}, 'File: GeoJSON, KML, KMZ or a zipped shapefile', file), el('label', {}, 'Or a map layer address', url), el('label', {}, 'Only shapes where (optional)', condition), el('button', {}, 'Add')));
  areaForm.onsubmit = (e) => {
    e.preventDefault();
    act('Reading the area.', async () => {
      const about = { name: name.value, level: level.value, state: level.value === 'state' ? where.value : undefined, law: law.value || undefined };
      if (file.files.length > 0 && url.value) throw new Error('Choose a file or give an address, not both.');
      if (file.files.length === 0 && !url.value) throw new Error('Choose a file or give the address of a map layer.');
      const a = url.value ? await ask('/api/rules/areas/address', 'POST', { ...about, url: url.value, where: condition.value || undefined })
        : await ask('/api/rules/areas/file?' + new URLSearchParams({ ...Object.fromEntries(Object.entries(about).filter(([, v]) => v !== undefined)), file: file.files[0].name }), 'POST', file.files[0]);
      areaForm.reset();
      inState.hidden = true;
      return { area: a, said: a.name + ' was added: ' + acres(a.acres) + '. It is drafted as Conditional. Preview it, then apply.' };
    });
  };
}

// --------------------------------------------------------------- evidence

const MEDIA = {
  rock: ['Rock samples', 'Mostly taken in place. Some are float, mine dumps or drill core.'],
  soil: ['Soil samples', 'Mostly formed from the rock below.'],
  sediment: ['Stream sediment', 'Carried by water: the source lies upstream.'],
  concentrate: ['Heavy mineral concentrates', 'Panned from stream sediment, so carried too. Few are available as open data.'],
};
const RECORDS = { producer: 'Producers', past: 'Past producers', prospect: 'Prospects', occurrence: 'Occurrences', plant: 'Plants', unknown: 'Without a status' };
const ROLES = [['evidence', 'Counts as evidence'], ['support', 'Only beside other evidence'], ['off', 'Left out']];

function drawEvidence(e) {
  $('evidence-how').textContent = 'For Ranked ground on the Explorer. A sample counts within ' + e.km + ' km, with a real value in the upper ' + (100 - e.least) + '% of its kind. "Only beside other evidence" adds to ground that already has some, and never makes ground good on its own. Reports always show every kind.';
  $('evidence-now').textContent = evidenceText(e);
  const picks = Object.entries(MEDIA).map(([m, [name, about]]) => {
    const select = el('select', { name: m }, ROLES.map(([value, text]) => el('option', { value }, text)));
    select.value = e.samples[m];
    return el('label', {}, name, select, el('span', { className: 'note small' }, about));
  });
  const boxes = e.kinds.map((k) => el('label', { className: 'check' }, el('input', { type: 'checkbox', value: k, checked: e.records.includes(k) }), ' ' + RECORDS[k]));
  const form = $('evidence-form');
  form.replaceChildren(el('h3', {}, 'Geochemistry'), el('div', { className: 'fields' }, picks), el('h3', {}, 'Mineral records'), el('div', { className: 'fields' }, boxes), el('button', {}, 'Save'));
  form.onsubmit = async (event) => {
    event.preventDefault();
    const said = $('evidence-said');
    const controls = [...form.querySelectorAll('button, select, input')];
    const body = { samples: Object.fromEntries(Object.keys(MEDIA).map((m) => [m, form.elements[m].value])), records: boxes.map((b) => b.querySelector('input')).filter((b) => b.checked).map((b) => b.value) };
    said.classList.remove('bad');
    said.textContent = 'Saving, and ranking the ground again. This takes about half a minute.';
    controls.forEach((c) => { c.disabled = true; });
    try {
      drawEvidence(await ask('/api/rules/evidence', 'PUT', body));
      said.textContent = 'Saved. The map is up to date.';
    } catch (err) {
      controls.forEach((c) => { c.disabled = false; });
      said.textContent = err.message;
      said.classList.add('bad');
    }
  };
}

// --------------------------------------------------------------- running

const blocked = () => busy || data.waiting.waits || data.waiting.running;

// Runs one action with the buttons off, then reads the page again. A new area is drafted as Conditional.
async function act(waiting, work, { keep = false } = {}) {
  if (busy) return;
  busy = true;
  const notice = $('notice');
  notice.classList.remove('bad');
  notice.textContent = waiting;
  const off = [...document.querySelectorAll('main button, main select, main input')].filter((b) => !b.disabled);
  off.forEach((b) => { b.disabled = true; });
  const small = $('drafts').querySelector('.note');
  if (small && keep) small.textContent = waiting;
  let done = false;
  try {
    const result = await work();
    if (!keep) { data = await ask('/api/rules'); changed(); }
    if (result?.area) draft(areaRow(data.areas.find((a) => a.id === result.area.id)), { setting: 'conditional' });
    notice.textContent = result?.said ?? result ?? '';
    done = true;
  } catch (err) {
    notice.textContent = err.message;
    notice.classList.add('bad');
  } finally {
    busy = false;
    off.forEach((b) => { b.disabled = false; });
  }
  if (done) { draw(); if (keep) $('drafts').querySelector('.effect')?.focus(); follow(); } else drawError(notice.textContent);
}
const drawError = (message) => { if (!$('drafts').hidden) { drawDrafts(); $('drafts').append(el('p', { className: 'bad', role: 'alert' }, message)); } };

function draw() {
  const w = data.waiting;
  // Decided in answer to a question of the app, before or beside this page. Where a setting replaces one, the setting is counted.
  const earlier = [...data.categories, ...data.special.map(caseRow)].filter((c) => c.decided && !ruleOf(c)?.setting).length;
  const show = el('button', { type: 'button', className: 'plain' }, 'Show them');
  show.addEventListener('click', () => { touched.clear(); Object.assign(look, { text: '', choice: 'mine' }); $('finder-text').value = ''; drawLists(); $('finder').scrollIntoView(); choiceButton('mine').focus({ preventScroll: true }); });
  $('asks').textContent = asksOf(data.undecided.length);
  $('summary').replaceChildren(decisionsText(data.rules.length, earlier), ...(data.rules.length + earlier > 0 ? [' ', show] : []));
  const stuck = w.waits && !w.running; // cut off or failed: it is taken up again by itself
  if (stuck) $('notice').textContent = 'Your last change is saved but not worked out yet. The app tries again by itself; Data health shows what went wrong. You can undo it.';
  else if (w.waits || w.running) $('notice').textContent = w.waits ? 'Your last change is being worked out' + (w.land_states.length > 0 ? ' for ' + w.land_states.join(', ') : '') + '. The map and the ranked ground follow in some minutes.' : 'A sync is running. Settings can be changed when it has finished.';
  drawLists();
  drawHistory();
  drawDrafts();
  holdButtons();
}

// While a change is worked out, looks every few seconds whether it is done.
function follow() {
  clearTimeout(timer);
  if (!data.waiting.waits && !data.waiting.running) return;
  timer = setTimeout(async () => {
    try {
      const next = await ask('/api/rules');
      const ended = !next.waiting.waits && !next.waiting.running;
      const moved = JSON.stringify(next.waiting) !== JSON.stringify(data.waiting);
      if (!busy && moved) {
        data = next;
        if (ended) $('notice').textContent = 'Done. The map and the ranked ground are up to date.';
        draw();
      }
    } catch { /* the next look tries again */ }
    follow();
  }, 4000);
}

// The Explorer and Commodities link to the evidence form, which is folded.
function followHash() {
  if (location.hash !== '#evidence') return;
  $('evidence').open = true;
  $('evidence').scrollIntoView();
}

(async () => {
  try {
    data = await ask('/api/rules');
    drawForms();
    draw();
    follow();
    drawEvidence(await ask('/api/rules/evidence'));
    followHash();
    addEventListener('hashchange', followHash);
  } catch (err) {
    $('summary').textContent = err.message;
    $('summary').classList.add('bad');
  }
})();
