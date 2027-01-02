// The ranking of the Companies page as the browser works it out: order, places, choices, doubts and the spreadsheet.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let page;
test.before(async () => { page = await import('../public/stakers.js'); });

const staker = (name, more) => ({ key: 'n' + name, companyId: null, name, tier: 'untracked', recent: 0, alt: 0, open: 1, ...more });
const LIST = [
  staker('Beta', { recent: 5, alt: 50, open: 60 }),
  staker('Alpha', { companyId: 1, tier: 'large', recent: 9, alt: 9, open: 9, marketCapUsd: 2e9, ticker: 'ALP', reviewStatus: 'provisional', identityNote: 'probable: a guess' }),
  staker('Gamma', { companyId: 2, tier: 'tracked', recent: 1, alt: 70, open: 80, reviewStatus: 'owner', identityNote: 'unverified' }),
  staker('Delta', { ruled: true, open: 3 }),
];
const view = (more) => ({ sort: 'recent', dir: 'desc', show: 'all', find: '', ...more });
const order = (more) => page.rankStakers(LIST, view(more)).map((s) => [s.name, s.rank]);

test('a place is among all stakers, whichever way it is sorted and whatever is shown', () => {
  assert.deepEqual(order(), [['Alpha', 1], ['Beta', 2], ['Gamma', 3], ['Delta', 4]]);
  assert.deepEqual(order({ dir: 'asc' }), [['Delta', 4], ['Gamma', 3], ['Beta', 2], ['Alpha', 1]]);
  assert.deepEqual(order({ sort: 'alt', find: 'be' }), [['Beta', 2]]);
  assert.deepEqual(order({ sort: 'name', dir: 'asc' }).map(([name, rank]) => name + rank), ['Alphanull', 'Betanull', 'Deltanull', 'Gammanull']);
});

test('without a market capitalization a staker comes last either way and has no place', () => {
  assert.deepEqual(order({ sort: 'cap' })[0], ['Alpha', 1]);
  assert.deepEqual(order({ sort: 'cap', dir: 'asc' })[0], ['Alpha', 1]);
  assert.equal(order({ sort: 'cap' })[1][1], null);
});

test('a doubt of the research file stands until the owner has saved the company', () => {
  const doubt = (identityNote, reviewStatus = 'provisional') => page.doubtOf({ identityNote, reviewStatus });
  assert.deepEqual(['unverified', 'probable: The X Group - inferred', 'not_found', 'confirmed: Y', 'identified', null].map((n) => doubt(n)), ['unverified', 'probable', 'not found', null, null, null]);
  assert.equal(doubt('unverified', 'owner'), null);
  assert.deepEqual(order({ show: 'doubt' }).map(([name]) => name), ['Alpha']);
  assert.deepEqual(order({ show: 'tracked' }).map(([name]) => name), ['Alpha', 'Gamma']);
  assert.deepEqual(order({ show: 'untracked' }).map(([name]) => name), ['Beta']);
});

test('the page offers the companies in doubt and no list of companies to check', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'companies.html'), 'utf8');
  const offered = [...html.match(/<select id="show">([\s\S]*?)<\/select>/)[1].matchAll(/value="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(offered, ['all', 'tracked', 'doubt', 'untracked']);
  assert.ok(offered.every((show) => show in page.SHOWS));
});

test('the spreadsheet has every row, Private Individuals last, and no name runs as a formula', () => {
  const data = { days: 90, altDays: 365, private: { name: 'Private Individuals', recent: 7, alt: 8, open: 9 } };
  const lines = page.stakersCsv(data, page.rankStakers([...LIST, staker('=1+1, "x"')], view())).trimEnd().split('\r\n');
  assert.equal(lines.length, 7);
  assert.match(lines[0], /^\ufeffRank,Staker,Tier,.*"New claims, 90 days","New claims, 12 months",Active claims/);
  assert.ok(lines.some((l) => l.includes('"\'=1+1, ""x"""')));
  assert.match(lines.at(-1), /^outside the ranking,Private Individuals,.*,7,8,9,,$/);
});
