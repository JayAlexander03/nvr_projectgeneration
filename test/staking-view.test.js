// How Recent staking fills in (public/staking.js), on a map that only notes what it is given. Needs no database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let dir;
let createStaking;
test.before(async () => {
  // The browser reads the files from the server's root, Node from a folder.
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-view-'));
  for (const name of ['staking', 'blm', 'colours']) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'public', name + '.js'), 'utf8');
    fs.writeFileSync(path.join(dir, name + '.mjs'), text.replace(/from '\/([\w-]+)\.js'/g, "from './$1.mjs'"));
  }
  globalThis.document = { documentElement: { style: { setProperty() {} } } }; // colours.js hands its colours to the style sheet
  ({ createStaking } = await import('file://' + path.join(dir, 'staking.mjs').replaceAll('\\', '/')));
});
test.after(() => fs.rmSync(dir, { recursive: true }));

// A view whose questions are answered by hand.
function open() {
  const asked = [];
  const told = [];
  const data = {};
  const quiet = () => {};
  const map = { addLayer: quiet, getLayer: () => true, setLayoutProperty: quiet, setFilter: quiet, setPaintProperty: quiet,
    getSource: (id) => ({ setData: (d) => { data[id] = d.features.length; } }), getBounds: () => ({ getEast: () => 0, getWest: () => -180, getNorth: () => 90, getSouth: () => 0 }) };
  const ask = (url, { signal } = {}) => new Promise((resolve, reject) => {
    asked.push({ url, resolve, reject, signal });
    signal?.addEventListener('abort', () => reject(new Error('called off')));
  });
  const view = createStaking({ map, ask, asOf: '2027-01-02', onBusiest: (found) => told.push(found), onParty: quiet, onProblem: (text) => told.push({ problem: text }) });
  const group = { id: 1, kind: 'claimant', name: 'A', claims: 3, at: [-117, 39], box: [-117, 39, -116, 40], kinds: {} };
  return { view, asked, told, data,
    choose: (more = {}) => { view.apply({ on: true, days: 90, year: null, span: 1, who: null, type: '', tier: '', older: true, operations: false, earlier: false, ...more }); },
    answer: (part) => { for (const q of asked.filter((x) => x.url.includes(part) && !x.done && !x.signal?.aborted)) { q.done = true; q.resolve(part === 'entered' ? { townships: [{ at: [-117, 39], step: 1, claims: 2 }], missing: { 1: 4 } } : { days: 90, groups: [group], missing: 0 }); } },
    count: (part) => asked.filter((x) => x.url.includes(part)).length };
}
const soon = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

test('the newest stakings are drawn before the older claims are read', async () => {
  const it = open();
  it.choose();
  await soon();
  it.answer('staking?');
  await soon();
  assert.deepEqual([it.data['staking-points'], it.data['staking-townships'], it.told.at(-1).isWhole], [1, 0, false]);
  it.answer('entered');
  await soon();
  assert.deepEqual([it.data['staking-townships'], it.told.at(-1).isWhole, it.told.at(-1).missingOf], [1, true, { 1: 4 }]);
  it.choose(); // the same once more: nothing is asked again
  await soon();
  assert.deepEqual([it.count('staking?'), it.count('entered')], [1, 1]);
});

test('left while the older claims are read, the view reads them on return', async () => {
  const it = open();
  it.choose();
  await soon();
  it.answer('staking?');
  await soon();
  it.view.apply({ on: false });
  assert.equal(it.asked.find((x) => x.url.includes('entered')).signal.aborted, true);
  it.choose();
  await soon(300);
  it.answer('entered');
  await soon();
  assert.deepEqual([it.count('entered'), it.data['staking-townships'], it.told.at(-1).isWhole], [2, 1, true]);
});

test('older claims that could not be read stay told when the map moves, and are asked for again', async () => {
  const it = open();
  it.choose();
  await soon();
  it.answer('staking?');
  await soon();
  it.asked.find((x) => x.url.includes('entered')).reject(new Error('The app is not answering.'));
  await soon();
  it.view.moved();
  assert.match(it.told.at(-1).problem, /older claims could not be read, so they are not on the map.*not answering/);
  it.choose();
  await soon(300);
  it.answer('entered');
  await soon();
  assert.deepEqual([it.told.at(-1).isWhole, it.told.at(-1).problem], [true, undefined]);
});

test('of choices made one after the other only the last is asked for', async () => {
  const it = open();
  it.choose();
  for (const days of [180, 365, 30]) { it.choose({ days }); await soon(20); }
  await soon(300);
  assert.deepEqual(it.asked.filter((x) => x.url.includes('entered')).map((x) => x.url.split('days=')[1]).slice(-1), ['30']);
  assert.ok(it.count('entered') <= 2);
  it.answer('staking?'); it.answer('entered');
  await soon();
  assert.equal(it.told.at(-1).isWhole, true);
});
