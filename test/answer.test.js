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
  const { newClaims, headingOf, isThin, moreText } = await import(uri(source('best.js').replace("'/answer.js'", "'" + uri(source('answer.js')).replaceAll("'", '%27') + "'")));
  assert.deepEqual(newClaims({ metres: 0, claims: 1 }), ['touching', '1 claim']);
  assert.deepEqual(newClaims({ metres: 620, claims: 1240 }), ['600 m', '1,240 claims']);
  assert.deepEqual(newClaims({ metres: null, claims: 0 }), ['over 5 km']);
  assert.deepEqual([90, 365].map(headingOf), ['New claims, 90 days', 'New claims, 12 months']);
  const rest = [{ metres: 0, claims: 1 }, { metres: 900, claims: 40 }, { metres: null, claims: 0 }];
  assert.deepEqual(rest.map(isThin), [true, false, false]);
  assert.equal(moreText(rest), 'Show 3 more, 1 near fewer than 5 new claims');
  assert.equal(moreText(rest.slice(1)), 'Show 2 more');
});

test('the claim size is that of the ranking', async () => {
  assert.equal((await load()).CLAIM_ACRES, require('../src/sync/targets').CLAIM_ACRES);
});

test('the answer says in words what its colour means, one reason at a time', async () => {
  const { verdict } = await load();
  const say = (more) => { const { tone, text } = verdict({ state: 'free', kinds: 2, ...more }); return tone + ': ' + text; };
  assert.equal(say(), 'yes: likely open');
  assert.equal(say({ kinds: 0 }), 'maybe: likely open, but the evidence is weak');
  assert.equal(say({ kinds: null }), 'maybe: likely open, but no evidence that counts');
  assert.equal(say({ state: 'partly' }), 'maybe: partly claimed');
  assert.equal(say({ state: 'partly', isNamed: true }), 'maybe: partly claimed, and the rest may be claimed too');
  assert.equal(say({ state: 'little', isNamed: true }), 'maybe: too little open ground for a full claim');
  assert.equal(say({ isNamed: true }), 'maybe: may be claimed');
  assert.equal(say({ hasRoom: false }), 'maybe: no room for a full claim');
  assert.equal(say({ doubt: 'closed' }), 'maybe: may not be open');
  assert.equal(say({ doubt: 'closed', state: 'partly' }), 'maybe: may not be open; partly claimed');
  assert.equal(say({ doubt: 'minerals', kinds: null }), 'maybe: may not be open, as no federal minerals are shown');
  // Nothing open is the one "no" about the ground, whatever the evidence and the doubts.
  for (const more of [{}, { kinds: null }, { doubt: 'closed' }]) assert.equal(say({ state: 'none', where: 'in this quarter section', ...more }), 'no: nothing likely open in this quarter section');
  assert.equal(say({ holding: 'lease' }), 'no: not staked, but leased');
});

test('a part of the map that could not be read is told until it is read or out of view', async () => {
  const { createTileTrouble } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(__dirname, '..', 'public', 'tile-trouble.js'), 'utf8')));
  const said = [];
  const trouble = createTileTrouble((text) => said.push(text));
  trouble.failed('claims', 'a', { z: 1, x: 0, y: 0 });
  trouble.failed('claims', 'b', { z: 1, x: 1, y: 0 });
  trouble.failed('placed-claims', 'a');
  assert.deepEqual(said.slice(0, 1), ['Part of the map could not be read: claims. Ground there can look open.'], 'from the first tile, and once');
  trouble.failed('withdrawals', 'a');
  assert.match(said.at(-1), /: claims and withdrawals\. Ground there can look open\. Is the database running\?/, 'many failed');
  assert.deepEqual(trouble.missing().map(([source]) => source), ['claims', 'placed-claims', 'withdrawals']);
  assert.deepEqual(trouble.missing()[0][1], [{ z: 1, x: 0, y: 0 }, { z: 1, x: 1, y: 0 }]);
  trouble.gone('sections', 'a'); // most tiles never failed
  for (const [source, tile] of [['claims', 'a'], ['placed-claims', 'a'], ['withdrawals', 'a']]) trouble.gone(source, tile);
  assert.match(said.at(-1), /: claims\. /, 'one tile of it is still missing');
  trouble.gone('claims', 'b');
  assert.equal(said.at(-1), null);
  // Layers that mislead nobody are told when many of them fail.
  trouble.failed('mrds', 'a');
  trouble.failed('sections', 'a');
  assert.equal(said.at(-1), null);
  trouble.failed('sections', 'b');
  assert.match(said.at(-1), /^Some map data could not be read/);
  trouble.failed('candidates', 'all');
  assert.match(said.at(-1), /^Part of the map could not be read: your saved candidates\. Is the database/);
  for (const [source, tile] of [['mrds', 'a'], ['sections', 'a'], ['sections', 'b']]) trouble.gone(source, tile);
  assert.equal(said.at(-1), 'Part of the map could not be read: your saved candidates.');
  trouble.failed('named-areas', 'a');
  assert.match(said.at(-1), /: closed areas and your saved candidates\. Ground there can look open\.$/);
});

test('the settings of Ranked ground in one line name every choice', async () => {
  const { settingsText } = await load();
  assert.equal(settingsText({ rank: 'evidence', near: 3, days: 90 }), 'By evidence, within 1 km of new claims, last 90 days');
  assert.equal(settingsText({ rank: 'evidence', near: 4, days: 365 }), 'By evidence, touching new claims, last 12 months');
  assert.equal(settingsText({ rank: 'evidence', near: 0, days: 30 }), 'By evidence, near new claims or not, last 30 days');
  assert.equal(settingsText({ rank: 'close', near: 3, days: 180 }), 'By closeness to claims of the last 180 days');
});

test('the report gives the distance to new claims from the same ground as the list, and names the other part only where it is nearer', async () => {
  const { stakingText } = await load();
  const near = { metres: 760, claims: 69, parts: { free: { metres: 970, claims: 60 }, partly: { metres: 760, claims: 69 } } };
  assert.equal(stakingText({ near, part: 'free', days: 90 }), '970 m away; 760 m away from the partly claimed ground here; 60 claims within 5 km, entered in the last 90 days.');
  assert.equal(stakingText({ near, part: 'partly', days: 90, whole: 'section' }), '760 m away (from the whole section); 69 claims within 5 km, entered in the last 90 days.');
  assert.equal(stakingText({ near: { ...near, parts: { partly: near.parts.partly } }, part: 'free', days: 30 }), 'Over 5 km away; 760 m away from the partly claimed ground here; 69 claims within 5 km, entered in the last 30 days.');
  assert.equal(stakingText({ near: { metres: 0, claims: 1 }, days: 365 }), 'Touching; 1 claim within 5 km, entered in the last 12 months.', 'measured where nothing is open');
  assert.equal(stakingText({ near: { metres: 0, claims: 5, parts: { free: { metres: 400, claims: 5 }, partly: { metres: 0, claims: 5 } } }, part: 'free', days: 90 }), '400 m away; touching the partly claimed ground here; 5 claims within 5 km, entered in the last 90 days.');
  assert.equal(stakingText({ near: undefined, part: 'free', days: 90 }), 'None within 5 km in the last 90 days.');
});
