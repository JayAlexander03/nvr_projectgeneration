// What the Data health page shows, read from the local database only.
'use strict';

const { backupState } = require('./backup');
const { lastFailure } = require('./due-log');
const { LOCK_KEY, getSetting } = require('./sync/run');
const { STEPS, isReady } = require('./sync/steps');
const { readFigures } = require('./sync/checks');
const { LAND_INPUTS } = require('./sync/scores');
const { landAge } = require('./land-age');
const { waiting } = require('./migrations');
const { shrunkIn, hasLostShapes } = require('./sync/stage');

const DAY_MS = 24 * 60 * 60 * 1000;

// The lock is held for exactly as long as a sync is working. A run still marked
// as running without it was cut off, for example by the PC shutting down.
async function isSyncLocked(db, keys = [LOCK_KEY]) {
  const { rows } = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND classid = 0 AND objid::bigint = ANY ($1::bigint[])
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())) AS locked`,
    [keys]
  );
  return rows[0].locked;
}

const RUN_COLUMNS = `id::int, source_code, started_at, finished_at, status, rows_read, rows_expected,
  rows_new, rows_changed, rows_closed, rows_no_shape, message`;

const markInterrupted = (run, locked) =>
  run && run.status === 'running' && !locked ? { ...run, status: 'interrupted' } : run;

async function currentRun(db) {
  const locked = await isSyncLocked(db);
  if (!locked) return null;
  const { rows } = await db.query(
    `SELECT ${RUN_COLUMNS} FROM meta.sync_run WHERE status = 'running' ORDER BY id DESC LIMIT 1`
  );
  return rows[0] || null;
}

// When each step last succeeded and whether it is due again: `isDueItself` by its own age, `isDue` also because a step before it is.
async function schedule(db, now = new Date()) {
  const maxAgeDays = Number(await getSetting(db, 'sync_max_age_days'));
  const { rows } = await db.query(
    `SELECT source_code, max(finished_at) AS at FROM meta.sync_run
      WHERE status IN ('ok', 'warning') GROUP BY source_code`
  );
  const lastBySource = new Map(rows.map((r) => [r.source_code, r.at]));
  const steps = Object.entries(STEPS).map(([name, step]) => {
    const last = lastBySource.get(step.source) || null;
    const due = last && !step.once ? new Date(last.getTime() + (step.days ?? maxAgeDays) * DAY_MS) : null;
    return { name, source: step.source, last, due, isDue: isReady(step) && (last === null || (due !== null && now > due)) };
  });
  // A derived step follows the steps it is worked out from. STEPS is in run
  // order, so one pass carries this through a chain of derived steps.
  const byName = new Map(steps.map((s) => [s.name, s]));
  for (const s of steps) {
    const inputs = (STEPS[s.name].after ?? []).map((input) => byName.get(input));
    // Read again since by itself, or a sync was cut off between the two: what rests on it is due.
    s.reloadedAt = inputs.map((input) => input.last).filter((at) => at > s.last).sort((a, b) => b - a)[0] ?? null;
    s.isDueItself = s.isDue || s.reloadedAt !== null;
    s.isDue = s.isDueItself || inputs.some((input) => input.isDue);
  }
  return steps;
}

// Whether a sync that failed at `since` has been made good: a later run went well, none was cut off, and nothing read or worked out weekly is late
// by itself or waits since what it rests on was read again. What is down does not count, nor what is late only because of it: that can last weeks.
async function isMadeGood(db, since, now = new Date()) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (source_code) source_code, started_at, status, message FROM meta.sync_run ORDER BY source_code, id DESC`);
  const latest = new Map(rows.map((r) => [r.source_code, r]));
  const steps = (await schedule(db, now)).filter((s) => !STEPS[s.name].days && latest.has(s.source));
  const isCut = ({ source }) => { const r = latest.get(source); return r.status === 'running' || (r.status === 'failed' && r.message === 'interrupted'); };
  const isDown = (s) => latest.get(s.source).status === 'failed' && !isCut(s);
  const isLate = (s) => s.isDueItself && s.last && !isDown(s);
  const wentWell = (await db.query("SELECT EXISTS (SELECT 1 FROM meta.sync_run WHERE started_at > $1 AND status IN ('ok', 'warning')) AS yes", [since])).rows[0].yes;
  return wentWell && !steps.some((s) => isCut(s) || isLate(s));
}

// Sentences of a sync's report that ask nothing of anybody: what was counted, a few unusable records
// skipped, and gaps that are known. The numbers of skipped records are capped: many of them are news.
const ROUTINE = [
  /^[\d,]+ townships and [\d,]+ sections\.$/,
  /^\d{1,2} records had no shape and were skipped\.$/,
  /^\d{1,3} (records|rows) had no usable serial number and were skipped\.$/,
  /^\d{1,3} cases that close land, or may close it, have no shape and cannot be mapped\.$/,
  /^[\d,]+ records kept, of [\d,]+ minerals; [\d,]+ are placers\.$/,
  /^[\d,]+ repeat a mine already recorded and [\d,]+ are shown but not counted for one mineral or more\.$/, // as loads before 2 January 2027 said it
  /^[\d,]+ are shown but not counted for one mineral or more\.$/,
  /^\d{1,3} records? of them (has|have) no usable position and cannot be mapped\.$/,
  /^[\d,]+ reports of mining projects\.$/,
  /^\d{1,3} (reports|deposits) have no usable position\.$/,
  /^(Commodities|Minerals) the app does not know were left out: [^.]+\.$/,
  /^[\d,]+ analyses in or near the covered states\.$/,
  /^[\d,]+ are among the USGS samples too\.$/,
  /^\d{1,3} have no usable place and were left out\.$/,
  /^The gold of \d{1,3} samples was left out: its unit is not certain\.$/,
  /^[\d,]+ places with mine waste; [\d,]+ repeat one on another map or list\.$/,
  /^[\d,]+ of [\d,]+ piles have a mineral record within 1 km\.$/,
  /^[\d,]+ areas of rock and [\d,]+ pieces of faults, from \d+ maps\.$/,
  /^[\d,]+ pieces of young faults in the covered states\.$/,
  /^The samples have not changed since the last time\.$/,
  /^[\d,]+ samples can be drawn, [\d,]+ of them in the highest tenth for one mineral or more\.$/,
  /^Shown only: no ranking reads them\.$/,
  /^[\d,]+ claims, [\d,]+ of them closed by \d{4}-\d\d-\d\d\.$/,
  /^[\d,]+ name no section of the covered states\.$/,
  /^[\d,]+ closed claims, [\d,]+ with a holder named, in [\d,]+ outlines\.$/,
  /^[\d,]+ closed between [A-Z][a-z]+ \d{4} and [A-Z][a-z]+ \d{4}, day not known\.$/,
  /^[\d,]+ have no closing date and are in the reports only\.$/,
  /^[\d,]+ in neither list of BLM are still in a claim listing and count as active\.$/,
  /^[\d,]+ could not be placed\.$/,
  /^You took over [\d,]+ records in place of [\d,]+\.$/,
  /^Open ground with evidence, in sections: ([a-z][^,.;]* [\d,]+(, |\.$))+$/,
  // The source that failed is told by itself.
  /^The last sync of .+ failed; this uses the copy before it\.$/,
];
// One sentence not known as routine is enough to show the whole report: a new warning is never tucked away.
const newsIn = (message) => (message ?? '').split(/(?<=\.) (?=[A-Z\d])/).filter((sentence) => sentence !== '' && !ROUTINE.some((known) => known.test(sentence)));
const isRoutine = (message) => Boolean(message) && newsIn(message).length === 0;

// Warnings about the claims or closed land that leave the ground closed, or concern a few records. Any other may let ground look open.
const KEEPS_CLOSED = [
  /^Kind not recognised, still closed: /,
  /^[\d,]+ (cases )?have no rule yet, so it is not decided whether they close land\.$/, // counted as closed until then
  /^Types not seen before, counted as closing /,
  /^Segregation wordings without a rule: /,
  /^The Forest Service gave [\d,]+ withdrawals a new id; /,
  /^\d+ of \d+ records changed at the source during the read\.$/,
  /^\d+ records repeated a serial number\.$/,
  /^\d+ claims could not be given a state\.$/,
];
const canLookOpen = (sentences) => sentences.some((sentence) => !KEEPS_CLOSED.some((known) => known.test(sentence)));

async function readHealth(db, now = new Date()) {
  const locked = await isSyncLocked(db);
  const steps = await schedule(db, now);
  const stepBySource = new Map(steps.map((s) => [s.source, s]));

  const sources = await db.query('SELECT code, title, kind FROM meta.source WHERE is_active ORDER BY title');
  const latest = await db.query(
    `SELECT DISTINCT ON (source_code) ${RUN_COLUMNS} FROM meta.sync_run ORDER BY source_code, id DESC`
  );
  // The figures shown for a source come from its last good run, even when a
  // later attempt failed: that is the data the app is using.
  const good = await db.query(
    `SELECT DISTINCT ON (source_code) ${RUN_COLUMNS} FROM meta.sync_run
      WHERE status IN ('ok', 'warning') ORDER BY source_code, id DESC`
  );
  const runs = await db.query(
    `SELECT ${RUN_COLUMNS}, (SELECT title FROM meta.source WHERE code = source_code) AS title
       FROM meta.sync_run ORDER BY id DESC LIMIT 40`
  );
  const covered = (await getSetting(db, 'states')).split(',');
  const states = await db.query(
    `SELECT c.geo_state AS code, coalesce(s.name, 'State unknown') AS name,
            c.geo_state = ANY ($1) IS TRUE AS covered, c.open, c.no_shape, c.placed
       FROM (SELECT geo_state, count(*)::int AS open, count(*) FILTER (WHERE geom IS NULL)::int AS no_shape,
                    -- Without a shape, but placed on the section named for them.
                    count(*) FILTER (WHERE geom IS NULL AND EXISTS (
                      SELECT 1 FROM claims.claim_placement p WHERE p.serial_number = k.serial_number))::int AS placed
               FROM claims.claim k WHERE is_open GROUP BY geo_state) c
       LEFT JOIN land.state s ON s.code = c.geo_state
      ORDER BY c.open DESC`,
    [covered]
  );

  const failed = lastFailure();
  const pick = (rows) => new Map(rows.map((r) => [r.source_code, markInterrupted(r, locked)]));
  const latestBySource = pick(latest.rows);
  const goodBySource = pick(good.rows);
  return {
    backup: backupState(),
    scheduledFailure: failed && { ...failed, isSettled: await isMadeGood(db, failed.at, now) },
    age: await landAge(db, now.getTime()),
    hasDraft: (await waiting(db)).drafts.length > 0,
    checks: goodBySource.has('copy_checks') ? { ...goodBySource.get('copy_checks'), figures: readFigures(goodBySource.get('copy_checks').message) } : null,
    sources: sources.rows.map((s) => {
      const step = stepBySource.get(s.code);
      const isLand = LAND_INPUTS.includes(s.code);
      const news = goodBySource.get(s.code)?.status === 'warning' ? newsIn(goodBySource.get(s.code).message) : [];
      const stop = latestBySource.get(s.code)?.status === 'failed' ? latestBySource.get(s.code).message : null;
      return {
        ...s,
        // Stops that do not pass by themselves: far fewer records than before, which the owner can take over, or a record without its shape.
        shrunk: shrunkIn(stop),
        lostShapes: hasLostShapes(stop),
        built: Boolean(step) && (isReady(STEPS[step.name]) || goodBySource.has(s.code)),
        often: Boolean(step && STEPS[step.name].days),
        due: step ? step.due : null,
        isDue: step ? step.isDue : false,
        latest: latestBySource.get(s.code) || null,
        lastGood: goodBySource.get(s.code) || null,
        // Where it fails, ground that was claimed or closed since can look open.
        isLand,
        news,
        opens: isLand && canLookOpen(news),
        isRoutine: goodBySource.get(s.code)?.status === 'warning' && isRoutine(goodBySource.get(s.code).message),
      };
    }),
    states: states.rows,
    runs: runs.rows.map((r) => markInterrupted(r, locked)),
  };
}

module.exports = { isMadeGood, readHealth, isRoutine, currentRun, isSyncLocked, schedule };
