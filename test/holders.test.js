// The active claims of the report, one line per holder (public/holders.js). Needs no database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(__dirname, '..', 'public', 'holders.js'), 'utf8')));
const of = (name, more = {}) => ({ name, masked: false, inferred: false, companyId: null, company: null, norm: name, ...more });
const HIDDEN = { name: 'Private Individuals', masked: true, inferred: false, companyId: null, company: null, norm: null };
const claim = (serial_number, holders, more = {}) => ({ serial_number, holders, location_date: null, ...more });

test('one line per holder, the largest first, and every claim in exactly one', async () => {
  const { byHolder, holdersText } = await load();
  const claims = [
    claim('1', [of('STREAM LLC')], { location_date: '2020-01-02' }), claim('2', [of('STREAM LLC'), HIDDEN], { location_date: '2019-05-01' }),
    claim('3', [of('CAERUS LLC')], { at_point: true }), claim('4', [of('CAERUS LLC', { inferred: true })], { basis: 'listed_section' }), claim('5', [of('CAERUS LLC')]),
    claim('6', [HIDDEN]), claim('7', []), claim('8', [of('CAERUS LLC'), of('STREAM LLC')]),
  ];
  const groups = byHolder(claims);
  assert.deepEqual(groups.map((g) => [g.owners.map((o) => o.name).join(' + '), g.claims.length]), [['CAERUS LLC', 3], ['STREAM LLC', 2], ['CAERUS LLC + STREAM LLC', 1], ['Private Individuals', 1], ['', 1]]);
  assert.deepEqual(groups.flatMap((g) => g.claims.map((c) => c.serial_number)).sort(), claims.map((c) => c.serial_number));
  assert.deepEqual([groups[0].inferred, groups[0].placed, groups[0].here, groups[0].undated, groups[0].from], [1, 1, 1, 3, null]);
  assert.deepEqual([groups[1].shared, groups[1].sharedWith, groups[1].from, groups[1].to], [1, 'Private Individuals', '2019-05-01', '2020-01-02'], 'shared with a private person: told, not a line of its own');
  assert.equal(holdersText(groups), '2 holders, some inferred, private people and some not known', 'two together are not a third holder, and hidden people are not counted');
});

test('the names of one company are one line that keeps each of them', async () => {
  const { byHolder, holdersText } = await load();
  const big = { companyId: 7, company: 'Big Gold Corporation' };
  const groups = byHolder([claim('1', [of('BIG GOLD CORP', big)]), claim('2', [of('BIG GOLD (US) INC', big)])]);
  assert.deepEqual(groups.map((g) => g.owners.map((o) => [o.name, o.spelled, o.companyId])), [[['Big Gold Corporation', ['BIG GOLD (US) INC', 'BIG GOLD CORP'], 7]]]);
  assert.equal(holdersText(groups), 'Big Gold Corporation');
  assert.equal(byHolder([claim('1', [of('BIG GOLD CORP', big)])])[0].owners[0].name, 'BIG GOLD CORP', 'one name: as BLM lists it');
});

test('the heading tells its doubts', async () => {
  const { byHolder, holdersText } = await load();
  const text = (...claims) => holdersText(byHolder(claims));
  const guess = of('BLACK LLC', { inferred: true });
  assert.equal(text(claim('1', [guess]), claim('2', [guess])), 'BLACK LLC (inferred)');
  assert.equal(text(claim('1', [guess]), claim('2', [of('BLACK LLC')])), 'BLACK LLC (partly inferred)');
  assert.equal(text(claim('1', [of('UCOLO CORP'), HIDDEN])), 'UCOLO CORP and private people');
  assert.equal(text(claim('1', [HIDDEN]), claim('2', [HIDDEN])), 'private people');
  assert.equal(text(claim('1', [])), 'holder not known');
});
