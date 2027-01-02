// Which choices of the Activity page outlast a visit (public/activity-choices.js). Needs no database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let it;
test.before(async () => { it = await import('../public/activity-choices.js'); });
const start = ({ kept = {}, left, link = '', today = 'Sat Jan 02 2027' }) => it.startOf({ kept, left, link: new URLSearchParams(link), today });
const usual = (more) => ({ ...it.USUAL, q: '', isLeft: false, ...more });

test('a new visit remembers how the table is shown, never what leaves rows out', () => {
  const chosen = { ...it.USUAL, kind: 'closed', days: '90', holder: 'unknown', state: 'Nevada', commodity: 'Gold', least: '50', rows: '100', sort: 'claims', dir: 'asc', q: 'x' };
  assert.deepEqual(it.lasting(chosen), { days: '90', rows: '100', sort: 'claims', dir: 'asc' });
  // Kept whole by the page as it was until 2 January 2027.
  assert.deepEqual(start({ kept: chosen }), usual({ days: '90', rows: '100', sort: 'claims', dir: 'asc' }));
  assert.deepEqual(start({ kept: { days: 90 } }), usual());
  assert.deepEqual(Object.keys(it.USUAL).filter(it.isFilter), ['kind', 'holder', 'state', 'commodity', 'least']);
});

test('the way back from another page brings the filters back, that day only', () => {
  const left = it.forToday({ ...it.USUAL, state: 'Nevada', least: '1', q: 'gold', onlyNew: false }, 'Sat Jan 02 2027');
  assert.deepEqual(start({ left }), usual({ state: 'Nevada', least: '1', q: 'gold', isLeft: true }));
  assert.deepEqual(start({ left, today: 'Sun Jan 03 2027', kept: { days: '7' } }), usual({ days: '7' }));
  // A choice made after a link outlives the link.
  assert.deepEqual(start({ left, link: 'holder=unknown&least=50' }), usual({ state: 'Nevada', least: '1', q: 'gold', isLeft: true }));
});

test('a link starts from the usual choices and takes only what the page offers', () => {
  assert.deepEqual(start({ kept: { days: '7', rows: 'all' }, link: 'holder=unknown&days=90&least=1&sort=claims&rows=all&dir=x' }), usual({ holder: 'unknown', days: '90', least: '1', sort: 'claims' }));
  assert.deepEqual(start({ link: 'q=NV106&open=1&holder=nobody&days=31' }), usual({ q: 'NV106' }));
});

test('what a link can ask for is what the page offers', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'activity.html'), 'utf8');
  const options = (id) => [...html.match(new RegExp('<select id="' + id + '">([\\s\\S]*?)</select>'))[1].matchAll(/value="([^"]+)"/g)].map((m) => m[1]);
  for (const id of ['days', 'holder', 'least']) for (const value of options(id)) assert.equal(start({ link: id + '=' + value })[id], value, id + ' ' + value);
});
