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

test('samples that only support have one name, by the settings of the Rules page', async () => {
  const { onlySupport } = await load();
  assert.equal(onlySupport({ rock: 'evidence', soil: 'evidence', sediment: 'support', concentrate: 'support' }), 'only stream sediment or concentrates');
  assert.equal(onlySupport({ rock: 'off', soil: 'support', sediment: 'evidence', concentrate: 'off' }), 'only soil samples');
  assert.equal(onlySupport({ rock: 'evidence', soil: 'off', sediment: 'evidence', concentrate: 'off' }), '', 'no such kind, so no such ground');
});

test('the block is told only where it holds more than the ground clicked', async () => {
  const { roomText } = await load();
  const say = (free, partly, room, more) => roomText({ ground: { free, partly }, where: 'quarter section', room, least: 20, ...more });
  assert.equal(say(7, 0, 1200), 'About 7 claims in this quarter section. Its block, the likely open ground around it with the same evidence, has room for about 1,200.');
  assert.equal(say(31, 0, 31), 'About 31 claims in this quarter section.');
  assert.equal(say(7, 0, 7), 'About 7 claims in this quarter section, too few for the map to show now.');
  assert.equal(say(0, 1, 12, { isPartly: true }), 'About 1 claim beside those there in this quarter section. Its block, the partly claimed ground around it with the same evidence, has room for about 12, fewer than the map shows now.');
  assert.equal(say(3, 5, 40), 'About 3 claims on free ground and 5 beside the claims there in this quarter section. Its block, the likely open ground around it with the same evidence, has room for about 40.');
  assert.match(say(15, 11, 18, { isPartly: true }), /Its block, the partly claimed ground around it with the same evidence, has room for about 18, fewer than the map shows now\.$/);
  assert.match(say(12, 12, 12), /two blocks, each too small for the map to show now\.$/);
  assert.match(say(0, 0, null), /^No full claim fits on the likely open ground of this quarter section\. .* so the map leaves it out\.$/);
});

test('the key of Ranked ground says what has no colour, for each ranking and its ticks', async () => {
  const { notColoured } = await load();
  assert.equal(notColoured({ near: 3, least: 20 }), 'Not coloured: not likely open, no evidence that counts, over 1 km from new claims or room for fewer than 20 claims');
  assert.equal(notColoured({ near: 0, least: 300, top: true }), 'Not coloured: not likely open, without every kind of evidence or room for fewer than 300 claims');
  assert.equal(notColoured({ near: 4, least: 1, carried: true }), 'Not coloured: not likely open, no evidence, not touching new claims or no room for a claim');
  assert.equal(notColoured({ near: 0, least: 20, shut: true }), 'Not coloured: no evidence that counts', 'the rest has white lines');
  assert.equal(notColoured({ close: true, least: 20 }), 'Not coloured: not likely open, over 5 km from new claims or room for fewer than 20 claims');
});

test('up to three reasons to look at the plat make one line', async () => {
  const { platLine } = await load();
  assert.equal(platLine(['a', 'b', 'c']), 'May not be open, check the Master Title Plat: a; b; c.');
});

test('the list of best blocks says how near new claims lie, how many they are and of which period', async () => {
  const source = (name) => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
  const uri = (text) => 'data:text/javascript,' + encodeURIComponent(text);
  const { newClaims, headingOf } = await import(uri(source('best.js').replace("'/answer.js'", "'" + uri(source('answer.js')).replaceAll("'", '%27') + "'")));
  assert.deepEqual(newClaims({ metres: 0, claims: 1 }), ['touching', '1 claim']);
  assert.deepEqual(newClaims({ metres: 620, claims: 1240 }), ['600 m', '1,240 claims']);
  assert.deepEqual(newClaims({ metres: null, claims: 0 }), ['over 5 km']);
  assert.deepEqual([90, 365].map(headingOf), ['New claims, 90 days', 'New claims, 12 months']);
});

test('the claim size is that of the ranking', async () => {
  assert.equal((await load()).CLAIM_ACRES, require('../src/sync/targets').CLAIM_ACRES);
});
