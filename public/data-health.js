import { unfoldingRow } from '/rows.js';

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
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') node.className = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const fillTable = (id, rows) => $(id).tBodies[0].replaceChildren(...rows);

const RESULTS = {
  ok: 'Complete', warning: 'Complete, with warnings', failed: 'Failed',
  interrupted: 'Interrupted', running: 'Running',
};
// The page is read again every 15 seconds: a table is drawn again only when something in it changed, so the keyboard keeps its row.
const drawn = new Map();
function onChange(name, value, draw) {
  const text = JSON.stringify(value);
  if (drawn.get(name) === text) return;
  drawn.set(name, text);
  const at = document.activeElement?.closest('button.fold')?.getAttribute('aria-controls');
  draw();
  if (at && !document.activeElement?.closest('button.fold')) document.getElementById(at)?.previousElementSibling.querySelector('.fold')?.focus({ preventScroll: true });
}
const sentences = (message) => message.split(/(?<=\.) (?=[A-Z\d])/);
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
  // One that a later sync has made good is told calmly, and in full: it asks nothing of anybody.
  const missed = health.scheduledFailure;
  const later = missed && health.runs.find((r) => ['ok', 'warning'].includes(r.status) && new Date(r.started_at) > new Date(missed.at));
  const isSettled = Boolean(later) && !(sync && sync.lastError) && !health.sources.some((s) => s.built && !s.often && (s.isDue || s.latest?.status === 'interrupted'));
  const isAllWell = !health.sources.some((s) => s.built && (s.isDue || !s.latest || isBad(s.latest.status)));
  $('settled').hidden = !isSettled;
  $('settled').textContent = isSettled ? 'The sync that Windows started on ' + dateTime(missed.at) + ' failed, but a later one went through, last on ' + dateTime(later.finished_at) + '.' + (isAllWell ? ' Nothing is due, and there is nothing to do.' : '') + ' What went wrong then: ' + missed.message : '';
  if (missed && !isSettled) add('The sync that Windows started on ' + dateTime(health.scheduledFailure.at) + ' failed.', 'The app goes on with the data it had. Windows tries again the next day, or use Run sync.', undefined, health.scheduledFailure.message);
  if (!at) add('There is no backup of the database.', 'Candidates, comments and companies cannot be synced again. Check that the drive is connected, then run: npm run backup');
  else if (Date.now() - new Date(at) > 3 * 24 * 3600 * 1000) add('The last backup is from ' + date(at) + '.', 'Check that the drive is connected, then run: npm run backup. The file backup.log in ' + folder + ' says what went wrong.');
}

const periodText = (label) => { const text = label.replace(/\d{4}-\d\d-\d\d/g, (day) => date(day + 'T12:00:00')); return text[0].toUpperCase() + text.slice(1); };

// What the app found when it checked its own copy, after the last sync.
function drawChecks() {
  const run = health.checks;
  const figures = run?.figures;
  $('figures').hidden = !figures;
  $('checks-rest').textContent = figures ? figures.rest : '';
  if (figures) {
    $('checks').textContent = (run.status === 'ok' ? 'Passed ' : 'Checked, with warnings, ') + dateTime(run.finished_at) + '. The claims were copied on ' + date(figures.copied + 'T12:00:00') + '.';
    fillTable('figures', figures.periods.map((p) => el('tr', {}, el('td', { className: p.isOff ? 'bad' : null }, periodText(p.label)), el('td', { className: 'n' }, count(p.here)), el('td', { className: 'n' }, count(p.blm)),
      el('td', { className: 'n' + (p.isOff ? ' bad' : '') }, p.here === p.blm ? 'none' : (p.here > p.blm ? '+' : '−') + count(Math.abs(p.here - p.blm))))));
    return;
  }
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
      else if (s.code === 'copy_checks' && health.checks?.figures) {
        const { periods, rest } = health.checks.figures;
        const off = periods.filter((p) => p.isOff).map((p) => periodText(p.label) + ': ' + count(p.here) + ' here, ' + count(p.blm) + ' at BLM.');
        add(s.title + ': warnings.', [...off, rest].join(' '));
      } else add(s.title + ': warnings.', s.lastGood.message || '');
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

const openSources = new Set(); // the rows left open when the table is drawn again
function sourceLines(s) {
  const good = s.lastGood;
  const lines = [];
  if (s.latest && isBad(s.latest.status)) lines.push(el('p', { className: 'bad' }, 'Last try, ' + dateTime(s.latest.started_at) + ': ' + (!s.latest.message || s.latest.message === 'interrupted' ? 'cut off before it finished.' : s.latest.message)));
  if (good) lines.push(el('p', {}, 'New: ' + (count(good.rows_new) || 'not counted') + '. Changed: ' + (count(good.rows_changed) || 'not counted') + '. Closed: ' + (count(good.rows_closed) || 'not counted') + '.'), good.message ? el('p', {}, good.message) : null);
  else lines.push(el('p', {}, 'Never copied yet.'));
  return lines.filter(Boolean);
}
function drawSources() {
  // What went wrong first, then what is late, not loaded or has a warning that is no routine; the rest by name.
  const isLate = (s) => s.isDue && !s.often && s.lastGood && !isBad(s.latest.status) && s.latest.status !== 'running';
  const order = (s) => (s.latest && isBad(s.latest.status) ? 0 : isLate(s) ? 1 : !s.latest ? 2 : s.latest.status === 'warning' && !s.isRoutine ? 3 : 4);
  const rows = health.sources.filter((s) => s.built).sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title));
  fillTable('sources', rows.flatMap((s) => {
    const good = s.lastGood;
    const status = s.latest ? RESULTS[s.latest.status] : 'Not loaded yet';
    const overdue = s.isDue && !s.often && good && !isBad(s.latest.status) && s.latest.status !== 'running';
    return unfoldingRow(el, { id: s.code, columns: 4, label: 'Details of ' + s.title, open: openSources.has(s.code),
      onTurn: (now) => { if (now) openSources.add(s.code); else openSources.delete(s.code); }, fill: (box) => box.replaceChildren(...sourceLines(s)),
      cellsOf: (arrow) => [
      el('td', {}, arrow, s.title),
      el('td', { className: overdue || (s.latest && isBad(s.latest.status)) ? 'bad' : '' }, overdue ? 'Overdue' : status),
      el('td', { className: 'when' }, good ? dateTime(good.finished_at) : ''),
      el('td', { className: 'n' }, count(good && good.rows_read))] });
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

const openRuns = new Set();
function drawRuns() {
  const wrong = health.runs.filter((r) => isBad(r.status)).length;
  $('runs-sum').textContent = 'the last ' + health.runs.length + ', ' + (wrong === 0 ? 'none failed' : wrong + ' failed or cut off');
  // The first sentence of a sync that went well; a failure or a warning is there in full.
  fillTable('runs', health.runs.flatMap((r) => {
    const all = r.message === 'interrupted' ? ['Cut off before it finished: the app, the PC or the database stopped.'] : r.message ? (r.status === 'ok' ? sentences(r.message) : [r.message]) : [];
    const cells = (arrow) => [
      el('td', { className: 'when' }, arrow, dateTime(r.started_at)), el('td', {}, r.title), el('td', { className: isBad(r.status) ? 'bad' : '' }, RESULTS[r.status]), el('td', { className: 'n' }, took(r)),
      el('td', {}, all[0], all.length > 1 ? el('span', { className: 'note' }, ' And ' + (all.length - 1) + ' more.') : null)];
    return all.length < 2 ? [el('tr', { className: 'plain-row' }, ...cells(null))]
      : unfoldingRow(el, { id: 'run-' + r.id, columns: 5, label: 'All that the sync of ' + r.title + ' said', open: openRuns.has(r.id), onTurn: (now) => { if (now) openRuns.add(r.id); else openRuns.delete(r.id); },
        fill: (box) => box.replaceChildren(...all.slice(1).map((line) => el('p', {}, line))), cellsOf: cells });
  }));
}

function draw() {
  drawStatus();
  if (!health) return;
  drawAttention();
  drawChecks();
  drawStates();
  onChange('sources', health.sources, drawSources);
  onChange('runs', health.runs, drawRuns);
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
