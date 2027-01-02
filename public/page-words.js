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
const MANY = 3; // failed sources: up to here they are named under Needs attention and the headline stays calm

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

// The line of the folded check of the copy, and whether something in it is wrong.
export function checksLine(run) {
  if (!run) return { text: 'not checked yet', isWrong: false };
  const off = run.figures?.periods.filter((p) => p.isOff).length ?? 0;
  if (off > 0) return { text: 'differs from BLM in ' + off + ' of ' + run.figures.periods.length + ' counts', isWrong: true };
  return run.status === 'ok' ? { text: run.figures ? 'matches BLM' : 'passed', isWrong: false } : { text: 'checked, with warnings', isWrong: true };
}
