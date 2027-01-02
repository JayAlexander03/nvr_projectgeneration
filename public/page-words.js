// What the Rules and Data health pages say from their figures. No imports, so the tests can read it.

const number = new Intl.NumberFormat('en-US');
const plural = (n, one, many = one + 's') => number.format(n) + ' ' + (n === 1 ? one : many);
const listed = (names) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1));
const capital = (text) => text[0].toUpperCase() + text.slice(1);

// --------------------------------------------------------------- Rules

const SAMPLES = { rock: 'rock', soil: 'soil', sediment: 'stream sediment', concentrate: 'concentrates' };
// What counts as evidence now, for the heading of the folded form.
export function evidenceText({ samples, records, kinds }) {
  const of = (role) => Object.keys(SAMPLES).filter((m) => samples[m] === role);
  const say = (role, one, many = one) => { const some = of(role); return some.length === 0 ? null : listed(some.map((m) => SAMPLES[m])) + ' ' + (some.length === 1 && some[0] !== 'concentrate' ? one : many); };
  return capital([
    say('evidence', 'counts', 'count') ?? 'no samples count by themselves', say('support', 'only beside other evidence'), say('off', 'left out'),
    records.length === kinds.length ? null : records.length === 0 ? 'no mineral records count' : records.length + ' of ' + kinds.length + ' kinds of mineral record count',
  ].filter(Boolean).join('; '));
}

// What the Rules page asks of the owner.
export const asksOf = (questions) => 'Nothing has to be set.' + (questions === 0 ? '' : ' ' + plural(questions, 'question') + ' for you.');

// What the owner has decided: the settings made on the page, and the layers and cases settled before it or by answering the app, which are
// marked "Your choice" in the lists.
export function decisionsText(settings, earlier) {
  const own = settings > 0 ? plural(settings, 'setting') + ' of your own in force' : null;
  if (earlier === 0) return own ? own + '.' : 'You have no setting of your own: every layer counts as the app reads it.';
  const before = plural(earlier, 'layer or case counts', 'layers and cases count') + ' as you decided earlier, marked "Your choice"';
  return (own ? own + ', and ' : '') + before + '. Everything else counts as the app reads it.';
}

// --------------------------------------------------------- Data health

export const isBad = (status) => status === 'failed' || status === 'interrupted';
const MANY = 3; // failed sources: up to here they are named under To know and the headline stays calm

// The sources that are late. A source that fails makes what is worked out from it count as due too, for as long as it fails: then only
// a source past its own day is late.
export function lateSources(sources, now = new Date()) {
  const weekly = sources.filter((s) => s.built && !s.often);
  const isFailing = weekly.some((s) => isBad(s.latest?.status));
  return weekly.filter((s) => s.isDue && s.lastGood && !isBad(s.latest.status) && s.latest.status !== 'running' && (!isFailing || (s.due && new Date(s.due) < now)));
}

export function headlineOf(health, sync, now = new Date()) {
  if (sync?.running) return 'Sync running';
  const built = health.sources.filter((s) => s.built);
  const weekly = built.filter((s) => !s.often); // prices are read every day: they are no reason to call the claims out of date
  const claims = built.find((s) => s.code === 'blm_claims_open');
  const failed = weekly.filter((s) => s.latest?.status === 'failed');
  if (sync?.lastError || weekly.some((s) => s.latest?.status === 'interrupted')) return 'The last sync did not finish';
  if (!claims?.lastGood) return 'No claims loaded yet';
  if (failed.includes(claims)) return 'The active claims could not be updated';
  if (built.some((s) => !s.lastGood)) return 'Some sources are not loaded yet';
  const many = plural(failed.length, 'source') + ' failed';
  if (lateSources(built, now).length > 0) return 'A sync is overdue' + (failed.length > 0 ? ', and ' + many : '');
  return failed.length === 0 ? 'Data is up to date' : 'Claims are up to date' + (failed.length > MANY ? ', but ' + many : '');
}

// How far a sync is: the bar over all its steps where their number is known, else over the rows of the source being read.
export function progressOf({ run, step, steps }) {
  const isReading = Boolean(run && run.rows_expected && run.rows_read < run.rows_expected);
  const doing = isReading ? number.format(run.rows_read) + ' of ' + number.format(run.rows_expected) + ' rows read'
    : run && run.rows_expected ? 'All rows read. Comparing them with the last sync and saving.' : 'Asking the source what it holds.';
  if (!step || !steps) return { value: isReading ? run.rows_read : null, max: isReading ? run.rows_expected : null, text: doing };
  return { value: step - 1 + (isReading ? run.rows_read / run.rows_expected : 0), max: steps, text: 'Step ' + step + ' of ' + steps + '. ' + doing };
}

const share = (part, whole) => { const p = whole === 0 ? 0 : (part / whole) * 100; return p > 0 && p < 0.1 ? 'under 0.1%' : p.toFixed(1) + '%'; };
// The line of the folded table of states. It says what is not on the map, as the ground under those claims can look open.
export function statesLine(states) {
  const hidden = (s) => s.no_shape - s.placed;
  const covered = states.filter((s) => s.covered);
  const [open, missing] = [covered.reduce((n, s) => n + s.open, 0), covered.reduce((n, s) => n + hidden(s), 0)];
  const worst = [...covered].sort((a, b) => hidden(b) / b.open - hidden(a) / a.open)[0];
  return plural(open, 'claim') + ' in ' + plural(covered.length, 'state') + '; ' +
    (missing === 0 ? 'all on the map' : number.format(missing) + (missing === 1 ? ' is' : ' are') + ' not on the map, the largest share in ' + worst.name + ' (' + share(hidden(worst), worst.open) + ')');
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = (iso) => dayFormat.format(new Date(iso));
const dayTime = (iso) => day(iso) + ', ' + timeFormat.format(new Date(iso));
export const periodText = (label) => capital(label.replace(/\d{4}-\d\d-\d\d/g, (at) => day(at + 'T12:00:00')));
const BACKUP_MS = 3 * 24 * 3600 * 1000; // as src/app-state.js

// What Data health says, sorted by what it asks: `todo` needs the owner, `know` bears on the data and asks nothing, `notes` are known gaps and
// what each sync says. Each { title, text, said }: the title is in sight, `said` is what the source or the program reported.
// Where ground can look open because the claims or the closed land could not be read, it is never under `know`.
export function attentionOf(health, sync, now = new Date()) {
  const [todo, know, notes] = [[], [], []];
  const { at, folder } = health.backup;

  if (health.hasDraft) todo.push({ title: 'An update of the database is not finished.', text: 'No sync runs until it is.' });
  const missed = health.scheduledFailure;
  if (missed) {
    // One that a later sync has made good asks nothing.
    const later = health.runs.find((r) => ['ok', 'warning'].includes(r.status) && new Date(r.started_at) > new Date(missed.at));
    const title = 'The sync that Windows started on ' + dayTime(missed.at) + ' failed';
    if (missed.isSettled && later && !sync?.lastError) know.push({ title: title + ', but a later one went through.', text: 'The last was on ' + dayTime(later.finished_at) + '.', said: missed.message });
    else todo.push({ title: title + '.', text: 'The app goes on with the data it had. Windows tries again the next day, or use Run sync.', said: missed.message });
  }
  if (sync?.lastError && !sync.running) todo.push({ title: 'The last sync stopped before its end.', text: 'The app goes on with the data it had. Run it again.', said: sync.lastError });
  const old = [health.age?.claims?.isLate && 'The active claims are ' + health.age.claims.days + ' days old.', health.age?.closures?.isLate && 'The closed land is ' + health.age.closures.days + ' days old (' + health.age.closures.title + ').'].filter(Boolean);
  // As the mark in the bar: older than both, though they came in.
  if (old.length === 0 && health.age?.ground?.isLate) old.push('The likely open ground was last worked out ' + health.age.ground.days + ' days ago.');
  for (const title of old) todo.push({ title, text: 'Ground claimed or closed since then can look open. Use Run sync.' });
  if (!at) todo.push({ title: 'There is no backup of the database.', text: 'Candidates, comments and companies cannot be synced again. Check that the drive is connected, then run: npm run backup' });
  else if (now - new Date(at) > BACKUP_MS) todo.push({ title: 'The last backup is from ' + day(at) + '.', text: 'Check that the drive is connected, then run: npm run backup. The file backup.log in ' + folder + ' says what went wrong.' });

  for (const s of health.sources.filter((x) => x.built)) {
    if (!s.latest) { todo.push({ title: s.title + ': not loaded yet.', text: 'Nothing in the app takes it into account. Run sync loads it.' }); continue; }
    const { status, message } = s.latest;
    if (s.shrunk) {
      const copy = 'The copy of ' + day(s.lastGood.finished_at) + ' is in use.';
      todo.push({ title: s.title + ': the source has ' + number.format(s.shrunk.now) + ' records, and had ' + number.format(s.shrunk.before) + '.', accept: { source: s.code, title: s.title, isLand: s.isLand, ...s.shrunk },
        text: 'So it was not read. ' + copy + ' This does not pass by itself. ' + (s.isLand ? 'Look it up at the source first: if what is missing is still closed or claimed there, taking it over makes that ground look open.' : 'Look it up at the source first: it can be a fault there.') });
    } else if (isBad(status)) {
      const title = s.title + (status === 'failed' ? ': could not be updated' : ': the update was cut off') + (s.lastGood ? ', so the copy of ' + day(s.lastGood.finished_at) + ' is in use.' : ', and there is no earlier copy.');
      const said = message && message !== 'interrupted' ? message : null;
      const asks = s.isLand || status === 'interrupted' || !s.lastGood;
      (asks ? todo : know).push({ title, said, text: (s.isLand && s.lastGood ? 'Ground claimed or closed since then can look open. ' : s.lastGood ? '' : 'Nothing in the app takes it into account. ') + (s.lostShapes ? 'This does not pass by itself: the source has to put the shape back.' : asks ? 'Use Run sync; the next one by itself tries again too.' : 'The next sync tries again.') });
    }
    // The warnings of the data in use, also when a later attempt failed.
    if (s.lastGood?.status !== 'warning') continue;
    const whole = s.lastGood.message || '';
    if (s.isRoutine) notes.push({ title: s.title + '.', text: whole });
    else if (s.code === 'copy_checks') {
      const off = health.checks?.figures?.periods.filter((p) => p.isOff) ?? [];
      todo.push({ title: off.length > 0 ? 'The copy of the claims differs from BLM.' : s.title + ': warnings.',
        text: [...off.map((p) => periodText(p.label) + ': ' + number.format(p.here) + ' here, ' + number.format(p.blm) + ' at BLM.'), off.length > 0 ? health.checks.figures.rest : whole].join(' ') });
    } else {
      const news = (s.news ?? []).join(' ') || whole;
      const rest = news === whole ? '' : 'The whole report: ' + whole;
      if (s.opens) todo.push({ title: s.title + ': ' + news, text: ['Ground can look open because of it: look it up before you rely on the map there.', rest].filter(Boolean).join(' ') });
      else know.push({ title: s.title + ': ' + (news || 'warnings.'), text: rest });
    }
  }
  return { todo, know, notes };
}
export const asksText = ({ todo, know }) => (todo.length === 0 ? 'Nothing for you to do.' : plural(todo.length, 'thing') + ' for you to do.') + (know.length === 0 ? '' : ' ' + plural(know.length, 'thing') + ' to know.');

// The line of the folded check of the copy, and whether something in it is wrong.
export function checksLine(run) {
  if (!run) return { text: 'not checked yet', isWrong: false };
  const off = run.figures?.periods.filter((p) => p.isOff).length ?? 0;
  if (off > 0) return { text: 'differs from BLM in ' + off + ' of ' + run.figures.periods.length + ' counts', isWrong: true };
  return run.status === 'ok' ? { text: run.figures ? 'matches BLM' : 'passed', isWrong: false } : { text: 'checked, with warnings', isWrong: true };
}
