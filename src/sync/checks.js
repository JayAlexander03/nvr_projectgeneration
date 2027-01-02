// The acceptance checks of the claims, made after every sync by the app itself (HANDOFF.md, "Acceptance checks of Phase 2"):
// the copy counts the same claims as BLM's own service, and the Companies page ranks the same stakers as a tally made apart from it.
'use strict';

const { recordSync } = require('./run');
const { readStakers } = require('../companies/companies');

const DAY_MS = 24 * 60 * 60 * 1000;
const TOP = 20;
const say = (n) => Number(n).toLocaleString('en-US');
const iso = (date) => date.toISOString().slice(0, 10);
const plusDays = (date, days) => new Date(date.getTime() + days * DAY_MS);
// Of a copy older than this only the whole weeks before it are compared: BLM has entered claims since.
const FRESH_HOURS = 36;
// BLM goes on working between the copy and the count.
const allowed = (n) => Math.max(5, n * 0.005);

// The last two whole weeks, Monday to Sunday, before the day the claims were copied; the days since that BLM had finished; and every
// active claim. BLM stamps the day it entered a claim at midnight UTC, and publishes a day's claims into the next one: the day of the
// copy and the one before it are left out, or every check would find claims missing that were not there to copy.
function windowsBefore(copiedAt) {
  const day = new Date(iso(copiedAt) + 'T00:00:00Z');
  const monday = plusDays(day, -((day.getUTCDay() + 6) % 7));
  const yesterday = plusDays(day, -1);
  const span = (from, to) => ({ label: to - from === DAY_MS ? iso(from) : iso(from) + ' to ' + iso(plusDays(to, -1)), from, to });
  return [span(plusDays(monday, -7), monday), span(plusDays(monday, -14), plusDays(monday, -7)),
    ...(yesterday > monday ? [{ ...span(monday, yesterday), isRecent: true }] : []), { label: 'all active claims', from: null, to: null, isRecent: true }];
}

async function compareWithBlm(db, arcgis, now) {
  const claims = (await db.query(
    `SELECT s.url, r.finished_at AS at FROM meta.source s JOIN meta.sync_run r ON r.source_code = s.code AND r.status IN ('ok', 'warning')
      WHERE s.code = 'blm_claims_open' ORDER BY r.id DESC LIMIT 1`
  )).rows[0];
  if (!claims) throw new Error('load the active claims first: npm run sync -- claims');
  const counts = [];
  const isFresh = now - claims.at <= FRESH_HOURS * 60 * 60 * 1000;
  for (const w of windowsBefore(claims.at).filter((x) => isFresh || !x.isRecent)) {
    const where = [w.from && "Created >= DATE '" + iso(w.from) + "'", w.to && "Created < DATE '" + iso(w.to) + "'"].filter(Boolean).join(' AND ') || '1=1';
    const here = (await db.query('SELECT count(*)::int AS n FROM claims.claim WHERE is_open AND ($1::timestamptz IS NULL OR blm_created >= $1) AND ($2::timestamptz IS NULL OR blm_created < $2)', [w.from, w.to])).rows[0].n;
    counts.push({ label: w.label, here, blm: await arcgis.count(claims.url, where).catch((err) => { throw Object.assign(new Error(err.message), { isBlm: true }); }) });
  }
  return { counts, copiedAt: claims.at };
}

// Written apart from the page's own reading: holders one by one, counted here and not in the database.
async function tallyStakers(db, days) {
  const { rows } = await db.query(
    `SELECT h.serial_number AS claim, a.company_id AS company, a.name_norm AS name, c.blm_created AS created
       FROM claims.claim c JOIN claims.claim_holder h ON h.serial_number = c.serial_number JOIN claims.claimant a ON a.id = h.claimant_id
      WHERE c.is_open AND h.is_current AND h.basis <> 'historic' AND NOT a.is_masked`
  );
  // As the page: counted back from the day of the last copy.
  const { at } = (await db.query("SELECT coalesce(max(finished_at), now()) AS at FROM meta.sync_run WHERE source_code = 'blm_claims_open' AND status IN ('ok', 'warning')")).rows[0];
  const since = plusDays(new Date(iso(at) + 'T00:00:00Z'), -days);
  const sets = { open: new Map(), recent: new Map() };
  const add = (map, key, claim) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(claim);
  for (const r of rows) {
    const key = r.company === null ? 'n' + r.name : 'c' + r.company;
    add(sets.open, key, r.claim);
    if (r.created >= since) add(sets.recent, key, r.claim);
  }
  return Object.fromEntries(Object.entries(sets).map(([field, map]) => [field, new Map([...map].map(([key, claimsOf]) => [key, claimsOf.size]))]));
}

// Where the first 20 of the page and of the tally differ. Stakers of the same count may stand in any order.
function differences(stakers, tally, field) {
  const page = stakers.filter((s) => s[field] > 0).sort((a, b) => b[field] - a[field]).slice(0, TOP);
  const counts = [...tally[field].values()].sort((a, b) => b - a).slice(0, TOP);
  const wrong = page.filter((s) => tally[field].get(s.key) !== s[field]).map((s) => s.name + ' (' + say(s[field]) + ' on the page, ' + say(tally[field].get(s.key) ?? 0) + ' counted)');
  if (wrong.length === 0 && counts.join() !== page.map((s) => s[field]).join()) wrong.push('a staker is missing from the page');
  return wrong;
}

// The figures of a report above, read back from its first sentence: per period, here and at BLM, and whether they are too far apart.
// `rest`: what else it says. Null for a report without figures.
function readFigures(message) {
  const found = /Claims here and at BLM, copied (\d{4}-\d\d-\d\d): (.+?)\.(?: |$)/.exec(message ?? '');
  if (!found) return null;
  const periods = found[2].split('; ').map((part) => /^(.+) ([\d,]+) and ([\d,]+)$/.exec(part));
  if (periods.some((p) => p === null)) return null;
  const n = (text) => Number(text.replaceAll(',', ''));
  return {
    copied: found[1],
    periods: periods.map(([, label, here, blm]) => ({ label, here: n(here), blm: n(blm), isOff: Math.abs(n(here) - n(blm)) > allowed(n(blm)) })),
    rest: (message.slice(0, found.index) + message.slice(found.index + found[0].length)).trim(),
  };
}

function syncChecks(db, arcgis, { now = new Date() } = {}) {
  return recordSync(db, 'copy_checks', async () => {
    const warnings = [];
    let message = '';
    let unanswered = null;
    try {
      const { counts, copiedAt } = await compareWithBlm(db, arcgis, now);
      message = 'Claims here and at BLM, copied ' + iso(copiedAt) + ': ' + counts.map((c) => c.label + ' ' + say(c.here) + ' and ' + say(c.blm)).join('; ') + '.';
      const off = counts.filter((c) => Math.abs(c.here - c.blm) > allowed(c.blm));
      if (off.length > 0) warnings.push('The copy and BLM differ by more than expected for ' + off.map((c) => c.label).join(', ') + '. BLM may have changed its data since; if the next sync says the same, look into it.');
    } catch (err) {
      if (!err.isBlm) throw err;
      unanswered = 'The claims could not be compared with BLM: ' + err.message;
    }
    const page = await readStakers(db);
    const tally = await tallyStakers(db, page.days);
    const wrong = [['open', 'active claims'], ['recent', 'claims of the last ' + page.days + ' days']]
      .map(([field, label]) => [label, differences(page.stakers, tally, field)]).filter(([, list]) => list.length > 0);
    if (wrong.length === 0) message += ' The ' + TOP + ' largest stakers agree with a separate count, by open and by recent claims.';
    for (const [label, list] of wrong) warnings.push('The ranking of stakers by ' + label + ' does not agree with a separate count: ' + list.join(', ') + '.');
    // Recorded as failed, so that BLM is asked again the next day and not only the next week.
    if (unanswered) throw new Error([unanswered, message.trim(), ...warnings].filter(Boolean).join(' '));
    return { message: message.trim(), warnings };
  });
}

module.exports = { syncChecks, readFigures, windowsBefore, differences };
