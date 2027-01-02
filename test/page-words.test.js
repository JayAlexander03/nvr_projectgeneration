// What the Rules and Data health pages say from their figures (public/page-words.js). Needs no database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let words;
test.before(async () => { words = await import('../public/page-words.js'); });

const KINDS = ['producer', 'past', 'prospect'];
const evidence = (samples, records = KINDS) => words.evidenceText({ samples: { rock: 'evidence', soil: 'evidence', sediment: 'support', concentrate: 'support', ...samples }, records, kinds: KINDS });

test('the heading of the evidence form follows the settings', () => {
  assert.equal(evidence(), 'Rock and soil count; stream sediment and concentrates only beside other evidence');
  assert.equal(evidence({ soil: 'off', concentrate: 'off' }, ['producer']), 'Rock counts; stream sediment only beside other evidence; soil and concentrates left out; 1 of 3 kinds of mineral record count');
  assert.equal(evidence({ rock: 'off', soil: 'off', sediment: 'off', concentrate: 'off' }), 'No samples count by themselves; rock, soil, stream sediment and concentrates left out');
  assert.equal(evidence({ sediment: 'evidence', concentrate: 'evidence' }, []), 'Rock, soil, stream sediment and concentrates count; no mineral records count');
});

test('the Rules page counts what was decided before it, not only the settings made on it', () => {
  assert.equal(words.decisionsText(0, 0), 'You have no setting of your own: every layer counts as the app reads it.');
  assert.equal(words.decisionsText(0, 11), '11 layers and cases count as you decided earlier, marked "Your choice". Everything else counts as the app reads it.');
  assert.equal(words.decisionsText(2, 1), '2 settings of your own in force, and 1 layer or case counts as you decided earlier, marked "Your choice". Everything else counts as the app reads it.');
  assert.equal(words.decisionsText(1, 0), '1 setting of your own in force.');
});

const NOW = new Date('2027-01-05T12:00:00Z');
const source = (code, more = {}) => ({ code, title: code, built: true, often: false, isDue: false, due: '2027-01-08T00:00:00Z', latest: { status: 'ok' }, lastGood: { status: 'ok' }, ...more });
const claims = (more) => source('blm_claims_open', more);
const failed = (code) => source(code, { isDue: true, due: '2027-01-02T00:00:00Z', latest: { status: 'failed' } });
const headline = (sources, sync = {}) => words.headlineOf({ sources }, sync, NOW);

test('one source that goes on failing is no alarm, nor what waits for it', () => {
  // What is worked out from a failing source counts as due for as long as it fails.
  const derived = source('cell_targets', { isDue: true });
  assert.equal(headline([claims(), failed('mines_wy'), derived]), 'Claims are up to date');
  assert.deepEqual(words.lateSources([claims(), failed('mines_wy'), derived], NOW), []);
  assert.equal(headline([claims()]), 'Data is up to date');
  assert.equal(headline([claims(), ...['a', 'b', 'c', 'd'].map(failed)]), 'Claims are up to date, but 4 sources failed');
});

test('what does ask for something is still said first', () => {
  const late = { isDue: true, due: '2027-01-04T00:00:00Z' };
  assert.equal(headline([claims(late)]), 'A sync is overdue');
  assert.equal(headline([claims(), source('derived', { isDue: true })]), 'A sync is overdue', 'due for what was read again, while nothing fails');
  assert.equal(headline([claims(late), failed('mines_wy')]), 'A sync is overdue, and 1 source failed');
  assert.equal(headline([claims({ ...late, latest: { status: 'failed' } })]), 'The active claims could not be updated');
  assert.equal(headline([claims(), source('x', { latest: { status: 'interrupted' } })]), 'The last sync did not finish');
  assert.equal(headline([claims()], { lastError: 'no room' }), 'The last sync did not finish');
  assert.equal(headline([claims({ latest: null, lastGood: null })]), 'No claims loaded yet');
  assert.equal(headline([claims(), source('x', { latest: null, lastGood: null })]), 'Some sources are not loaded yet');
  assert.equal(headline([claims(), source('prices', { ...late, often: true })]), 'Data is up to date');
  assert.equal(headline([claims()], { running: true }), 'Sync running');
});

test('the progress is that of the whole sync where its steps are known', () => {
  const run = { rows_read: 1500, rows_expected: 3000 };
  assert.deepEqual(words.progressOf({ run, step: 12, steps: 74 }), { value: 11.5, max: 74, text: 'Step 12 of 74. 1,500 of 3,000 rows read' });
  assert.deepEqual(words.progressOf({ run }), { value: 1500, max: 3000, text: '1,500 of 3,000 rows read' });
  assert.deepEqual(words.progressOf({ run: null }), { value: null, max: null, text: 'Asking the source what it holds.' });
  assert.equal(words.progressOf({ run: null, step: 1, steps: 3 }).value, 0);
});

test('the folded tables say in a line what matters', () => {
  const states = [{ name: 'Nevada', covered: true, open: 1000, no_shape: 10, placed: 6 }, { name: 'Wyoming', covered: true, open: 200, no_shape: 30, placed: 10 }, { name: 'Alaska', covered: false, open: 50, no_shape: 50, placed: 0 }];
  assert.equal(words.statesLine(states), '1,200 claims in 2 states; 24 are not on the map, the largest share in Wyoming (10.0%)');
  assert.equal(words.statesLine([{ name: 'Nevada', covered: true, open: 5, no_shape: 1, placed: 1 }]), '5 claims in 1 state; all on the map');
  const run = (status, ...isOff) => ({ status, figures: { periods: isOff.map((off) => ({ isOff: off })) } });
  assert.deepEqual(words.checksLine(run('ok', false, false)), { text: 'matches BLM', isWrong: false });
  assert.deepEqual(words.checksLine(run('warning', false, true)), { text: 'differs from BLM in 1 of 2 counts', isWrong: true });
  assert.equal(words.checksLine({ status: 'warning', figures: null }).isWrong, true);
  assert.equal(words.checksLine(null).isWrong, false);
});

test('Data health sorts what it knows by what it asks', () => {
  const all = (more = {}) => ({ backup: { at: '2027-01-05T06:00:00Z', folder: 'D:/Backups' }, scheduledFailure: null, runs: [], sources: [claims()], ...more });
  const read = (more, sync = {}) => { const { todo, know, notes } = words.attentionOf(all(more), sync, NOW); return [todo, know, notes].map((list) => list.map((x) => x.title)); };
  const copy = { status: 'ok', finished_at: '2026-12-25T12:00:00Z' };
  assert.deepEqual(read(), [[], [], []]);
  // A list of mines that is down asks nothing; closed land or claims that could not be read do.
  const down = (code, more) => source(code, { latest: { status: 'failed', message: 'ECONNRESET' }, lastGood: copy, ...more });
  const title = (code) => code + ': could not be updated, so the copy of 25 December 2026 is in use.';
  assert.deepEqual(read({ sources: [claims(), down('mines_wy')] }), [[], [title('mines_wy')], []]);
  assert.deepEqual(read({ sources: [claims(), down('blm_withdrawals', { isLand: true })] }), [[title('blm_withdrawals')], [], []]);
  assert.match(words.attentionOf(all({ sources: [down('blm_withdrawals', { isLand: true })] }), {}, NOW).todo[0].text, /can look open/);
  assert.deepEqual(read({ sources: [source('x', { latest: null, lastGood: null })] })[0], ['x: not loaded yet.']);
  // Worked out long ago, though the claims and the closures came in: the bar marks it, so the page names it.
  const late = (claimsLate) => read({ age: { claims: { isLate: claimsLate, days: 10 }, closures: { isLate: false }, ground: { isLate: true, days: 12 } } })[0];
  assert.deepEqual([late(false), late(true)], [['The likely open ground was last worked out 12 days ago.'], ['The active claims are 10 days old.']]);
  // What a warning says stands in its line; what is routine, apart.
  const warns = (code, message, more) => source(code, { latest: { status: 'warning' }, lastGood: { ...copy, status: 'warning', message }, ...more });
  const whole = '12 areas. Kind not recognised, still closed: A Place.';
  const { know: [line] } = words.attentionOf(all({ sources: [warns('areas', whole, { news: ['Kind not recognised, still closed: A Place.'] })] }), {}, NOW);
  assert.deepEqual([line.title, line.text], ['areas: Kind not recognised, still closed: A Place.', 'The whole report: ' + whole]);
  assert.deepEqual(read({ sources: [warns('areas', 'New, and open until its law is read: A Place.', { news: ['New, and open until its law is read: A Place.'], opens: true })] }), [['areas: New, and open until its law is read: A Place.'], [], []]);
  assert.deepEqual(read({ sources: [warns('grid', '12 areas.', { isRoutine: true, news: [] })] }), [[], [], ['grid.']]);
  assert.deepEqual(read({ sources: [warns('copy_checks', 'Short.')], checks: { figures: { periods: [{ label: '2026-12-21 to 2026-12-27', here: 90, blm: 190, isOff: true }], rest: 'Rest.' } } })[0], ['The copy of the claims differs from BLM.']);
  // Far fewer records than before: what is shown, and what the owner can take over. It never passes by itself.
  const { todo: [fewer] } = words.attentionOf(all({ sources: [down('blm_acec', { isLand: true, shrunk: { now: 960, before: 1080 } })] }), {}, NOW);
  assert.equal(fewer.title, 'blm_acec: the source has 960 records, and had 1,080.');
  assert.match(fewer.text, /not read.*25 December 2026 is in use.*does not pass by itself.*look open/);
  assert.deepEqual(fewer.accept, { source: 'blm_acec', title: 'blm_acec', isLand: true, now: 960, before: 1080 });
  assert.match(words.attentionOf(all({ sources: [down('blm_acec', { isLand: true, lostShapes: true })] }), {}, NOW).todo[0].text, /does not pass by itself/);
  // The app itself.
  assert.deepEqual(read({ backup: { at: null, folder: 'x' }, hasDraft: true, age: { claims: { isLate: true, days: 10 }, closures: { isLate: true, days: 11, title: 'Wilderness' } } }, { lastError: 'no room' })[0],
    ['An update of the database is not finished.', 'The last sync stopped before its end.', 'The active claims are 10 days old.', 'The closed land is 11 days old (Wilderness).', 'There is no backup of the database.']);
  assert.equal(read({ backup: { at: '2027-01-01T06:00:00Z', folder: 'x' } })[0].length, 1);
  const failure = { at: '2027-01-04T05:30:00Z', message: 'docker' };
  assert.equal(read({ scheduledFailure: failure })[0].length, 1);
  const settled = read({ scheduledFailure: { ...failure, isSettled: true }, runs: [{ status: 'ok', started_at: '2027-01-04T08:00:00Z', finished_at: '2027-01-04T08:10:00Z' }] });
  assert.deepEqual([settled[0].length, settled[1].length], [0, 1]);
  assert.equal(words.asksText({ todo: [], know: [] }), 'Nothing for you to do.');
  assert.equal(words.asksText({ todo: [1], know: [1, 2] }), '1 thing for you to do. 2 things to know.');
});

test('the Rules page says first that nothing has to be set', () => {
  assert.equal(words.asksOf(0), 'Nothing has to be set.');
  assert.equal(words.asksOf(1), 'Nothing has to be set. 1 question for you.');
});
