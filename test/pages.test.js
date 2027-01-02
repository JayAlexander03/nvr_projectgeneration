'use strict';

// The pages share one menu, in one order, and each marks itself in it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const MENU = ['explorer', 'activity', 'candidates', 'companies', 'commodities', 'rules', 'data-health'];

test('every page has the same menu and marks itself', () => {
  const pages = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html') && fs.readFileSync(path.join(PUBLIC, f), 'utf8').includes('aria-label="Pages"')).map((f) => f.slice(0, -5));
  assert.deepEqual(pages.sort(), [...MENU].sort());
  for (const page of pages) {
    const nav = fs.readFileSync(path.join(PUBLIC, page + '.html'), 'utf8').match(/<nav aria-label="Pages">([\s\S]*?)<\/nav>/)[1];
    const links = [...nav.matchAll(/<a href="\/([a-z-]+)\.html"([^>]*)>/g)];
    assert.deepEqual(links.map((l) => l[1]), MENU, page);
    assert.deepEqual(links.filter((l) => l[2].includes('aria-current="page"')).map((l) => l[1]), [page], page);
    assert.deepEqual(links.filter((l) => l[2].includes('class="apart"')).map((l) => l[1]), ['companies'], page);
  }
});

test('every view of the Explorer offers only layers that exist, and every layer belongs to a view', async () => {
  const { COMMON, OFFERS, offers, isOnAtFirst, ticksOf } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(PUBLIC, 'views.js'), 'utf8')));
  const html = fs.readFileSync(path.join(PUBLIC, 'explorer.html'), 'utf8');
  const boxes = [...html.matchAll(/data-group="([a-z-]+)"/g)].map((m) => m[1]);
  const views = [...html.match(/<select id="colour">([\s\S]*?)<\/select>/)[1].matchAll(/<option value="([a-z]*)"/g)].map((m) => m[1]);
  assert.deepEqual(Object.keys(OFFERS).sort(), views.filter(Boolean).sort());
  const named = Object.values(OFFERS).flat();
  assert.deepEqual(named.filter((g) => g !== 'geophysics' && !boxes.includes(g)), []);
  assert.deepEqual(boxes.filter((g) => !COMMON.includes(g) && !named.includes(g)), []);
  for (const g of boxes) assert.ok(offers('', g), 'the view of active claims and land managers has every layer');
  // Recent staking is about claims, and has red for the newest.
  for (const g of ['samples', 'faults', 'geophysics', 'surface', 'designations', 'withdrawals', 'plat-check']) assert.ok(!offers('staking', g), g);
  assert.ok(offers('staking', 'minerals') && offers('rocks', 'geophysics') && !offers('ranked', 'geophysics'));
  assert.deepEqual([isOnAtFirst('rocks', 'faults'), isOnAtFirst('', 'faults'), isOnAtFirst('lands', 'split'), isOnAtFirst('lands', 'surface')], [true, false, false, true]);
  // What the browser kept from before the views had ticks of their own.
  const { ticks, overlays } = ticksOf({ layers: { minerals: false, surface: true, estate: true, grid: false }, stripes: false, overlay: 'magnetic' });
  assert.deepEqual([ticks.all, ticks.lands, ticks.falling], [{ minerals: false, surface: true, estate: true }, { minerals: false, surface: true }, { minerals: false, surface: true, estate: true, stripes: false }]);
  assert.equal('stripes' in ticks.staking, false);
  assert.deepEqual(overlays, { rocks: 'magnetic', all: 'magnetic' });
  assert.deepEqual(ticksOf({ ticks: { past: { minerals: false }, split: { surface: true } }, layers: { minerals: true } }), { ticks: { past: { minerals: false } }, overlays: {} });
  assert.deepEqual(ticksOf({}).ticks.rocks, {});
});

test('back to usual settings puts back one view, and leaves the commodity and the other views alone', async () => {
  const { OFFERS, SETTINGS, USUAL, backToUsual } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(PUBLIC, 'views.js'), 'utf8')));
  assert.deepEqual(Object.keys(SETTINGS).sort(), ['', ...Object.keys(OFFERS)].sort());
  assert.deepEqual(Object.keys(USUAL).filter((key) => key !== 'claimColour' && !Object.values(SETTINGS).flat().includes(key)), [], 'every setting belongs to a view');
  assert.deepEqual(Object.values(SETTINGS).flat().filter((key) => !Object.hasOwn(USUAL, key)), []);
  const state = { ...USUAL, commodity: 'cu', colour: 'ranked', near: 0, least: 300, top: true, also: ['ag'], onlyOpen: true, claimColour: 'tier',
    layers: { grid: false }, ticks: { ranked: { withdrawals: false }, lands: { surface: false } }, overlays: { rocks: 'magnetic' } };
  backToUsual(state, 'ranked');
  assert.deepEqual(state, { ...USUAL, commodity: 'cu', colour: 'ranked', onlyOpen: true, layers: {}, ticks: { lands: { surface: false } }, overlays: { rocks: 'magnetic' } });
  assert.equal(state.near, 3, 'only evidence up to 1 km from new claims');
  state.also.push('ag');
  assert.deepEqual(USUAL.also, [], 'a later tick does not change what is usual');
  backToUsual(state, 'rocks');
  assert.deepEqual(state.overlays, {});
});

test('a saved "no, show all evidence" from before it had to be chosen gives way once to the new usual setting', async () => {
  const { MARK, USUAL, nearOf } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(PUBLIC, 'views.js'), 'utf8')));
  const html = fs.readFileSync(path.join(PUBLIC, 'explorer.html'), 'utf8');
  assert.match(html, new RegExp('<option value="' + USUAL.near + '">Up to 1 km away</option>'));
  assert.equal(nearOf({}), 3);
  assert.equal(nearOf({ near: 0 }), 3, 'kept without being chosen');
  assert.equal(nearOf({ near: 1 }), 1, 'chosen before');
  assert.equal(nearOf({ near: 0, mark: MARK }), 0, 'chosen since');
  // What the page keeps carries the mark, or the choice would not last.
  const page = fs.readFileSync(path.join(PUBLIC, 'explorer.js'), 'utf8');
  assert.match(page, /JSON\.stringify\(\{ mark: MARK,/);
  assert.match(page, /near: nearOf\(saved\)/);
});

test('Ranked ground and Recent staking each have a period of their own', async () => {
  const { SETTINGS, USUAL, backToUsual, periodsOf } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(PUBLIC, 'views.js'), 'utf8')));
  assert.deepEqual(periodsOf({}), { days: USUAL.days, step: USUAL.step });
  assert.deepEqual(periodsOf({ days: 180 }), { days: 180, step: 180 }, 'kept while one number held for both');
  assert.deepEqual(periodsOf({ days: 30, step: 365 }), { days: 30, step: 365 });
  assert.deepEqual(periodsOf({ days: 31, step: 'x' }), { days: 90, step: 90 });
  const state = { ...USUAL, days: 30, step: 365, layers: {}, ticks: {}, overlays: {} };
  backToUsual(state, 'staking');
  assert.deepEqual([state.days, state.step], [30, 90], 'the period of the other view stays');
  assert.ok(SETTINGS.ranked.includes('days') && !SETTINGS.staking.includes('days'));
  const page = fs.readFileSync(path.join(PUBLIC, 'explorer.js'), 'utf8');
  assert.match(page, /days: state\.days, step: state\.step,/, 'both are kept');
  assert.match(page, /LINKED = \[[^\]]*'days', 'step'/, 'a link sets either for its visit only');
  assert.ok(!page.includes('lastText()'), 'the period is always named');
  assert.match(page, /const days = inStaking\(\) \? state\.step : state\.days;/, 'a report goes by the period of its view');
});

test('geochemistry keeps one choice of folding for Geology and one for the other views', async () => {
  const { panelKey } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(PUBLIC, 'views.js'), 'utf8')));
  assert.deepEqual([panelKey('geochemistry', 'rocks'), panelKey('geochemistry', 'ranked'), panelKey('geochemistry', ''), panelKey('land', 'ranked')], ['geochemistry', 'geochemistry-elsewhere', 'geochemistry-elsewhere', 'land']);
  assert.deepEqual([panelKey('claims', ''), panelKey('claims', 'ranked')], ['claims', 'claims-elsewhere'], 'the view that shows them unfolds them for itself only');
});

test('the Explorer finds every part of its page it asks for, and uses the agreed words', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'explorer.html'), 'utf8');
  const files = ['explorer.js', 'best.js', 'outline.js', 'geochem.js'].map((f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8'));
  // The link to more results is made when there are some.
  const asked = new Set(files.flatMap((text) => [...text.matchAll(/\$\('([a-z-]+)'\)/g)].map((m) => m[1])));
  assert.deepEqual([...asked].filter((id) => !html.includes('id="' + id + '"')), []);
  for (const old of ['draft rule', 'strongest evidence', 'Carried samples alone', 'carried samples alone', 'count as support', 'Check before staking', 'Excluded', 'open land']) {
    for (const text of [html, ...files]) assert.ok(!text.split('\n').some((line) => !line.trim().startsWith('//') && line.includes(old)), old);
  }
});

test('the key of the claims stays without a saved candidate, and what the map leaves out is never folded', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'explorer.html'), 'utf8');
  const page = fs.readFileSync(path.join(PUBLIC, 'explorer.js'), 'utf8');
  assert.match(page, /panel\.hidden = listed\.length === 0 && panel\.dataset\.panel !== 'claims';/);
  assert.match(html.match(/<details class="group" data-panel="claims">([\s\S]*?)<\/details>/)[1], /id="claim-colour"/);
  const folded = [...html.matchAll(/<details[\s\S]*?<\/details>/g)].map((m) => m[0]).join('');
  for (const id of ['gaps', 'tile-problem', 'ranked-note', 'missing-note', 'best-note', 'check-key']) assert.ok(html.includes('id="' + id + '"') && !folded.includes('id="' + id + '"'), id);
});

test('the settings of Ranked ground are folded under a line that names them, and the best blocks come before the other settings', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'explorer.html'), 'utf8');
  const box = /<details class="group" data-panel="ranked-set" id="ranked-set">([\s\S]*?)<\/details>/.exec(html)[1];
  for (const id of ['ranked-says', 'rank', 'near', 'rank-days']) assert.ok(box.includes('id="' + id + '"'), id);
  assert.ok(!box.includes('id="commodity"'));
  const at = (id) => html.indexOf('id="' + id + '"');
  const order = ['colour', 'commodity', 'ranked-set', 'ranked-key', 'ranked-note', 'best', 'more-ranked', 'layers'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(at('report-body') < at('report-outline') && at('report-outline') < at('report-block'), 'what to do comes after what to beware of');
});

test('each fact of the report opens to what it rests on, and none of its parts is lost', () => {
  const page = fs.readFileSync(path.join(PUBLIC, 'explorer.js'), 'utf8');
  const report = page.slice(page.indexOf('function drawReport('), page.indexOf('let cameFrom'));
  for (const part of ['claimsBlock(', 'estateBlock(', 'depositBlock(', 'mineralBlock(', 'geochemBlock(', 'assayBlock(', 'rockBlock(', 'pastBlock(', 'fallingBlock(', 'reportBlock(', 'potentialBlock(', 'surveyBlock(', 'takenText(', "'Withdrawals without an outline'", "'About these figures'"]) assert.ok(report.includes(part), part);
  // The warnings are drawn as they are, between the facts and what opens.
  assert.match(report, /body\.push\(el\('ul', \{ className: 'facts' \}, \.\.\.lines\)\)/);
  assert.ok(!page.includes("state.panels['report-"), 'what was opened is kept for the browser tab only');
});

test('the other pages find every part they ask for, and fold no warning', () => {
  const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');
  for (const name of ['activity', 'data-health', 'commodities', 'rules', 'companies', 'candidates']) {
    const [html, page] = [read(name + '.html'), read(name + '.js')];
    const asked = new Set([...page.matchAll(/\$\('([a-z-]+)'\)/g)].map((m) => m[1]));
    const made = new Set([...page.matchAll(/id: '([a-z-]+)'/g)].map((m) => m[1]));
    assert.deepEqual([...asked].filter((id) => !html.includes('id="' + id + '"') && !made.has(id) && id !== 'company-form-website' /* from the name of its form */), [], name);
  }
  // Nothing that warns or asks stands in a fold.
  const outside = (html) => { let text = html; for (let next; (next = text.replace(/<details(?:(?!<details)[\s\S])*?<\/details>/g, '')) !== text;) text = next; return text; };
  for (const [name, ids] of [['activity', ['candidates', 'news', 'small', 'clear']], ['data-health', ['asks', 'todo', 'know', 'backup']], ['commodities', ['market-warning', 'market-doubt']], ['rules', ['asks', 'undecided', 'drafts', 'notice']], ['companies', ['summary', 'notice']]]) {
    for (const id of ids) assert.ok(outside(read(name + '.html')).includes('id="' + id + '"'), name + ' ' + id);
  }
  assert.match(outside(read('rules.html')), /Closed is never counted as open\. Conditional counts as open and carries a warning\./);
});
