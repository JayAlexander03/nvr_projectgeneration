// What the answer about a piece of ground rests on (public/answer.js). Needs no database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(__dirname, '..', 'public', 'answer.js'), 'utf8')));

test('ground counts as free only where a full claim fits and most of it is under no claim', async () => {
  const { openGround } = await load();
  assert.deepEqual(openGround({}), { state: 'none', free: 0, partly: 0 });
  assert.equal(openGround({ free: 0.7 }).state, 'little', 'section 27 of T35N R31E, 99.9% private');
  assert.equal(openGround({ free: 20.65 }).state, 'little');
  assert.deepEqual(openGround({ free: 20.66 }), { state: 'free', free: 1, partly: 0 }, 'one full claim');
  assert.deepEqual(openGround({ free: 4, partly: 218 }), { state: 'partly', free: 0, partly: 10 }, 'Cortez: 31 claims on the section');
  assert.equal(openGround({ free: 15, partly: 10 }).state, 'partly', 'a claim fits only on both together');
  assert.equal(openGround({ partly: 100 }).state, 'partly');
  assert.equal(openGround({ free: 100, partly: 101 }).state, 'partly');
  assert.equal(openGround({ free: 640, partly: 20 }).state, 'free');
});

test('evidence is told out of what there can be for the commodity', async () => {
  const { kindsText, kindsUpTo } = await load();
  assert.equal(kindsText(2, 2), '2 of 2 possible kinds of evidence');
  assert.equal(kindsText(2, 3), '2 of 3 kinds of evidence');
  assert.equal(kindsText(1), '1 of 3 kinds of evidence');
  assert.deepEqual([1, 2, 3].map(kindsUpTo), ['1 kind of evidence', '1 or 2 kinds of evidence', '1, 2 or 3 kinds of evidence']);
});

test('the claim size is that of the ranking', async () => {
  assert.equal((await load()).CLAIM_ACRES, require('../src/sync/targets').CLAIM_ACRES);
});
