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
    assert.deepEqual(links.filter((l) => l[2].includes('class="apart"')).map((l) => l[1]), ['rules'], page);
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
  const state = { ...USUAL, commodity: 'cu', colour: 'ranked', near: 3, least: 300, top: true, also: ['ag'], onlyOpen: true, claimColour: 'tier',
    layers: { grid: false }, ticks: { ranked: { withdrawals: false }, lands: { surface: false } }, overlays: { rocks: 'magnetic' } };
  backToUsual(state, 'ranked');
  assert.deepEqual(state, { ...USUAL, commodity: 'cu', colour: 'ranked', onlyOpen: true, layers: {}, ticks: { lands: { surface: false } }, overlays: { rocks: 'magnetic' } });
  state.also.push('ag');
  assert.deepEqual(USUAL.also, [], 'a later tick does not change what is usual');
  backToUsual(state, 'rocks');
  assert.deepEqual(state.overlays, {});
});
