'use strict';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

const count = (n) => (n === null || n === undefined ? '' : number.format(n));
const date = (iso) => dateFormat.format(new Date(iso));
const dateTime = (iso) => date(iso) + ', ' + timeFormat.format(new Date(iso));
const percent = (part, whole) => {
  const share = whole === 0 ? 0 : (part / whole) * 100;
  if (share === 0) return '0%';
  return share < 0.1 ? 'under 0.1%' : share.toFixed(1) + '%';
};
const claims = (n) => count(n) + (n === 1 ? ' active claim' : ' active claims');

// Source text is always set as text, never as markup.
function el(tag, { className, scope } = {}, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (scope) node.scope = scope;
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}
const fillTable = (id, rows) => $(id).tBodies[0].replaceChildren(...rows);

const RESULTS = {
  ok: 'Complete', warning: 'Complete, with warnings', failed: 'Failed',
  interrupted: 'Interrupted', running: 'Running',
};
const isBad = (status) => status === 'failed' || status === 'interrupted';

function took(run) {
  if (!run.finished_at || run.message === 'interrupted') return '';
  const seconds = Math.round((new Date(run.finished_at) - new Date(run.started_at)) / 1000);
  return seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ' min ' + (seconds % 60) + ' s';
}

let health = null;
let sync = null;

function drawStatus() {
  const running = Boolean(sync && sync.running);
  $('run-sync').disabled = !sync || running;
  $('run-sync').textContent = running ? 'Sync running' : 'Run sync';
  $('progress').hidden = !running;
  if (running) {
    const { run } = sync;
    const bar = $('progress-bar');
    if (run && run.rows_expected && run.rows_read < run.rows_expected) {
      bar.max = run.rows_expected;
      bar.value = run.rows_read;
      $('progress-text').textContent = count(run.rows_read) + ' of ' + count(run.rows_expected) + ' rows read';
    } else {
      bar.removeAttribute('value');
      $('progress-text').textContent = run && run.rows_expected
        ? 'All rows read. Comparing them with the last sync and saving.'
        : 'Asking the source what it holds.';
    }
  }
  if (!health) return;

  const claimsSource = health.sources.find((s) => s.code === 'blm_claims_open');
  const { lastGood } = claimsSource;
  const built = health.sources.filter((s) => s.built);
  // Prices are read every day: they are no reason to call the claims out of date.
  const weekly = built.filter((s) => !s.often);
  const isDue = weekly.some((s) => s.isDue);
  const due = weekly.map((s) => s.due).filter(Boolean).sort()[0]; // dates in ISO form sort by time
  // A sync that stopped is one thing, a source that failed while the others were read another.
  const stopped = Boolean(sync && sync.lastError) || weekly.some((s) => s.latest && s.latest.status === 'interrupted');
  const failed = weekly.filter((s) => s.latest && s.latest.status === 'failed');
  const except = failed.length === 0 ? '' : (isDue ? ', and ' : ', but ') + failed.length + (failed.length === 1 ? ' source' : ' sources') + ' failed';
  $('headline').textContent = running ? 'Sync running'
    : stopped ? 'The last sync did not finish'
    : !lastGood ? 'No claims loaded yet'
    : failed.includes(claimsSource) ? 'The active claims could not be updated'
    : built.some((s) => !s.lastGood) ? 'Some sources are not loaded yet'
    : (isDue ? 'A sync is overdue' : 'Data is up to date') + except;
  $('summary').textContent = !lastGood && running
    ? 'Copying the active claims from BLM for the first time. It takes a few minutes.'
    : !lastGood
    ? 'Run a sync to copy the active claims from BLM. It takes a few minutes.'
    : claims(health.states.reduce((sum, s) => sum + s.open, 0)) + ', copied from BLM on ' +
      dateTime(lastGood.finished_at) + '. ' +
      (isDue ? 'A sync is due. ' : 'The next sync is due ' + date(due) + '. ') + 'It starts by itself, within half an hour, while the app is open.' +
      (failed.length === 0 || failed.length > 3 ? '' : ' Failed last time: ' + failed.map((s) => s.title).join('; ') + '.');
}

// Candidates, comments and companies exist only in the database: no sync brings them back.
function drawBackup(add) {
  const { at, bytes, folder, error } = health.backup;
  $('backup').textContent = at
    ? 'Last backup ' + dateTime(at) + ', ' + count(Math.round(bytes / 1e6)) + ' MB, in ' + folder + '.'
    : 'No backup in ' + folder + (error ? ' (' + error + ').' : '.');
  if (health.scheduledFailure) add('The sync that Windows started on ' + dateTime(health.scheduledFailure.at) + ' failed.', 'The app goes on with the data it had. Windows tries again the next day, or use Run sync.', items, health.scheduledFailure.message);
  if (!at) add('There is no backup of the database.', 'Candidates, comments and companies cannot be synced again. Check that the drive is connected, then run: npm run backup');
  else if (Date.now() - new Date(at) > 3 * 24 * 3600 * 1000) add('The last backup is from ' + date(at) + '.', 'Check that the drive is connected, then run: npm run backup. The file backup.log in ' + folder + ' says what went wrong.');
}

// What the app found when it checked its own copy, after the last sync.
function drawChecks() {
  const run = health.checks;
  $('checks').textContent = !run ? 'Not checked yet. The app checks the copy after each sync.'
    : (run.status === 'ok' ? 'Passed ' : 'Checked, with warnings, ') + dateTime(run.finished_at) + '. ' + (run.message || '');
}

// What went wrong or asks for a decision, and apart from it, folded, the known gaps and routine notes.
function drawAttention() {
  const items = [];
  const notes = [];
  // What it means for the map comes first; what the source or the program said, last.
  const add = (title, text, list = items, said = null) => list.push(el('li', {}, el('strong', {}, title), ' ' + text, said ? el('span', { className: 'said-by' }, 'What went wrong: ' + said) : null));
  drawBackup(add);
  if (sync && sync.lastError && !sync.running) add('The last sync stopped before its end.', 'The app goes on with the data it had. Run it again.', items, sync.lastError);
  for (const s of health.sources.filter((x) => x.built)) {
    if (!s.latest) {
      add(s.title + ': not loaded yet.', 'Nothing in the app takes it into account.');
      continue;
    }
    const { status, message } = s.latest;
    if (isBad(status)) {
      add(s.title + (status === 'failed' ? ': could not be updated.' : ': the update was cut off.'),

        (s.lastGood ? 'The app goes on with the copy of ' + date(s.lastGood.finished_at) + '. The next sync tries again.' : 'There is no earlier copy, so nothing in the app takes it into account. The next sync tries again.'),
        items, message && message !== 'interrupted' ? message : null);
    }
    // The warnings of the data in use, also when a later attempt failed.
    if (s.lastGood && s.lastGood.status === 'warning') {
      if (s.isRoutine) add(s.title + '.', s.lastGood.message, notes);
      else add(s.title + ': warnings.', s.lastGood.message || '');
    }
  }
  const covered = health.states.filter((s) => s.covered);
  const hidden = (s) => s.no_shape - s.placed;
  const missing = covered.reduce((sum, s) => sum + hidden(s), 0);
  if (missing > 0) {
    const worst = [...covered].filter((s) => hidden(s) > 0)
      .sort((a, b) => hidden(b) / b.open - hidden(a) / a.open).slice(0, 2);
    add(claims(missing) + (missing === 1 ? ' is' : ' are') + ' not on the map.',
      'BLM publishes no shape for them and the app found no section to place them on. This counts the ' + covered.length +
      ' states below. Ground they cover can look open. The largest shares are in ' +
      worst.map((s) => s.name + ' (' + percent(hidden(s), s.open) + ')').join(' and ') + '.', notes);
    notes.unshift(notes.pop()); // it bears on what looks open
  }
  $('attention').hidden = items.length === 0;
  $('attention-list').replaceChildren(...items);
  $('notes').hidden = notes.length === 0;
  $('notes').querySelector('summary').textContent = 'Known gaps and routine notes (' + notes.length + ')';
  $('notes-list').replaceChildren(...notes);
}

function drawStates() {
  const covered = health.states.filter((s) => s.covered);
  const most = Math.max(1, ...covered.map((s) => s.open));
  fillTable('states', covered.map((s) => {
    const fill = el('span', { className: 'fill' });
    fill.style.width = (s.open / most) * 100 + '%';
    const hidden = s.no_shape - s.placed;
    const high = hidden / s.open >= 0.05 ? ' bad' : '';
    return el('tr', {},
      el('td', {}, s.name),
      el('td', {}, el('div', { className: 'count' }, el('span', {}, count(s.open)), el('span', {}, fill))),
      el('td', { className: 'n' }, count(s.no_shape)),
      el('td', { className: 'n' }, count(s.placed)),
      el('td', { className: 'n' }, count(hidden)),
      el('td', { className: 'n' + high }, percent(hidden, s.open)));
  }));
  const outside = health.states.filter((s) => !s.covered);
  $('outside').textContent = outside.length === 0 ? ''
    : 'Also stored, outside the states the app covers: ' +
      outside.map((s) => s.name + ' ' + count(s.open)).join(', ') + '.';
}

function drawSources() {
  fillTable('sources', health.sources.filter((s) => s.built).map((s) => {
    const good = s.lastGood;
    const status = s.latest ? RESULTS[s.latest.status] : 'Not loaded yet';
    const overdue = s.isDue && !s.often && good && !isBad(s.latest.status) && s.latest.status !== 'running';
    return el('tr', {},
      el('td', {}, s.title),
      el('td', { className: overdue || (s.latest && isBad(s.latest.status)) ? 'bad' : '' }, overdue ? 'Overdue' : status),
      el('td', { className: 'when' }, good ? dateTime(good.finished_at) : ''),
      ...['rows_read', 'rows_new', 'rows_changed', 'rows_closed'].map((k) => el('td', { className: 'n' }, count(good && good[k]))));
  }));
  const built = health.sources.filter((s) => s.built);
  const wrong = built.filter((s) => s.latest && isBad(s.latest.status)).length;
  const none = built.filter((s) => !s.latest).length;
  const late = built.filter((s) => s.isDue && !s.often && s.lastGood && !isBad(s.latest.status) && s.latest.status !== 'running').length;
  $('sources-sum').textContent = [count(built.filter((s) => s.lastGood).length) + ' copied', wrong > 0 ? wrong + ' could not be updated' : null, late > 0 ? late + ' overdue' : null, none > 0 ? none + ' not loaded yet' : null, wrong + late + none === 0 ? 'none failed or overdue' : null].filter(Boolean).join(', ');
  const planned = health.sources.filter((s) => !s.built);
  $('planned').hidden = planned.length === 0;
  $('planned').querySelector('summary').textContent = planned.length + ' more sources are listed but not copied yet';
  $('planned').querySelector('ul').replaceChildren(...planned.map((s) => el('li', {}, s.title)));
}

function drawRuns() {
  const wrong = health.runs.filter((r) => isBad(r.status)).length;
  $('runs-sum').textContent = 'the last ' + health.runs.length + ', ' + (wrong === 0 ? 'none failed' : wrong + ' failed or cut off');
  fillTable('runs', health.runs.map((r) => el('tr', {},
    el('td', { className: 'when' }, dateTime(r.started_at)),
    el('td', {}, r.title),
    el('td', { className: isBad(r.status) ? 'bad' : '' }, RESULTS[r.status]),
    el('td', { className: 'n' }, took(r)),
    el('td', {}, r.message === 'interrupted' ? 'Cut off before it finished: the app, the PC or the database stopped.' : r.message))));
}

function draw() {
  drawStatus();
  if (!health) return;
  drawAttention();
  drawChecks();
  drawStates();
  drawSources();
  drawRuns();
  $('content').hidden = false;
}

async function ask(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error('The app is not answering. Start it with: npm start');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'The app answered with an error (' + response.status + ').');
  return body;
}

// While a sync runs, only its progress is asked for every 2 seconds. Otherwise
// everything is read again every 15, so a page left open notices a sync that
// has become due or was run from the command line.
let timer = null;
let latestRefresh = 0;
async function refresh({ reload = false } = {}) {
  clearTimeout(timer);
  latestRefresh += 1;
  const mine = latestRefresh;
  let answer;
  let problem = null;
  try {
    const nextSync = await ask('/api/sync');
    const stepChanged = !sync || sync.running !== nextSync.running ||
      (sync.run && sync.run.id) !== (nextSync.run && nextSync.run.id);
    const full = reload || !health || !nextSync.running || stepChanged;
    answer = { sync: nextSync, health: full ? await ask('/api/health') : health };
  } catch (err) {
    problem = err.message;
  }
  if (mine !== latestRefresh) return; // a newer refresh has taken over
  if (problem) {
    // Say nothing about the data that can no longer be checked.
    sync = null;
    $('headline').textContent = 'Data is not available';
    $('summary').textContent = '';
    $('progress').hidden = true;
    $('content').hidden = true;
    $('run-sync').textContent = 'Run sync';
    $('run-sync').disabled = true;
    $('notice').textContent = problem;
  } else {
    ({ sync, health } = answer);
    $('notice').textContent = '';
    draw();
  }
  timer = setTimeout(refresh, sync && sync.running ? 2000 : 15000);
}

$('run-sync').addEventListener('click', async () => {
  $('run-sync').disabled = true;
  let problem = '';
  try {
    await ask('/api/sync', { method: 'POST', headers: { 'x-nvr-app': '1' } });
  } catch (err) {
    problem = err.message;
  }
  await refresh({ reload: true });
  if (problem) $('notice').textContent = problem;
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh({ reload: true });
});
refresh();
