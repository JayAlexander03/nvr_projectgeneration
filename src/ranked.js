// Reading ranked ground (src/sync/targets.js works it out): the evidence, closeness and room of a place, and the
// settings of the Rules page that say what counts as evidence.
'use strict';

const { inTransaction } = require('./db');
const { LOCK_KEY, getSetting } = require('./sync/run');
const { markChanged } = require('./sync/scores');
const { rebuildBlocks, isBuilt, reading, judge, ringOf, PERIODS, CLAIM_ACRES, RECORD_BITS, SAMPLE_BITS } = require('./sync/targets');

const refuse = (status, message) => Object.assign(new Error(message), { status });

// How many kinds of evidence agree in the bits `facts`, 0 to 3, under the settings now in force. Null: nothing that counts.
const RANK = (facts) => `(SELECT CASE WHEN ${facts} & (r.records | r.evidence | r.support | 1024) <> 0 THEN
    (${facts} & r.records <> 0)::int + (${facts} & 1024 <> 0)::int
      + (${facts} & r.evidence <> 0 OR (${facts} & r.support <> 0 AND ${facts} & (r.records | 1024) <> 0))::int END FROM app.evidence_reading r)`;

const KINDS = Object.keys(RECORD_BITS);
const MEDIA = Object.keys(SAMPLE_BITS);
const ROLES = ['evidence', 'support', 'off'];

// What `facts` say, for a page: which kinds agree, and which samples and records are there whatever the settings count.
function tell(facts, rules) {
  if (!facts) return { rank: null, record: false, deposit: false, geochem: false, samples: [], records: [] };
  const judged = judge(facts, rules);
  return {
    rank: judged?.rank ?? null, record: Boolean(judged?.record), deposit: Boolean(judged?.deposit), geochem: Boolean(judged?.geochem),
    samples: MEDIA.filter((m) => facts & SAMPLE_BITS[m]), records: KINDS.filter((k) => facts & RECORD_BITS[k]),
  };
}

async function measureClose(db, sectionId) {
  const { rows } = await db.query(
    `SELECT serial, min(age)::int AS age, min(ST_Distance(z.geom::geography, z.here::geography))::float8 AS metres FROM (
       SELECT c.serial_number AS serial, (now() AT TIME ZONE 'UTC')::date - (c.blm_created AT TIME ZONE 'UTC')::date AS age, c.geom, s.geom AS here
         FROM land.section s JOIN claims.claim c ON c.geom && ST_Expand(s.geom, 0.08)
        WHERE s.section_id = $1 AND c.is_open AND c.claim_type IN ('lode', 'placer') AND c.blm_created >= now() - ($2::int + 1) * interval '1 day'
       UNION ALL SELECT c.serial_number, (now() AT TIME ZONE 'UTC')::date - (c.blm_created AT TIME ZONE 'UTC')::date, p.geom, s.geom
         FROM land.section s JOIN claims.claim_placement p ON p.geom && ST_Expand(s.geom, 0.08) JOIN claims.claim c ON c.serial_number = p.serial_number AND c.geom IS NULL
        WHERE s.section_id = $1 AND c.is_open AND c.claim_type IN ('lode', 'placer') AND c.blm_created >= now() - ($2::int + 1) * interval '1 day') z GROUP BY 1`,
    [sectionId, Math.max(...PERIODS)]
  );
  return PERIODS.map((days) => rows.filter((r) => r.age <= days && r.metres <= 5000)).map((near, i) => ({ days: PERIODS[i], metres: Math.min(...near.map((r) => r.metres)), claims: near.length })).filter((c) => c.claims > 0);
}

// Everything ranked about one section.
async function readRanked(db, sectionId) {
  if (!(await isBuilt(db))) return null;
  const rules = await reading(db);
  const evidence = {};
  for (const r of (await db.query('SELECT commodity_code AS code, facts FROM app.section_evidence WHERE section_id = $1', [sectionId])).rows) evidence[r.code] = tell(r.facts, rules);
  const parts = (await db.query(
    `SELECT o.part, o.acres::float8 AS acres, o.acres_nm::float8 AS "acresNonMetal", o.land_acres::float8 AS "landAcres", coalesce(t.found, '{}') AS found
       FROM app.section_open o LEFT JOIN app.section_target t USING (section_id, part) WHERE o.section_id = $1 ORDER BY o.part`, [sectionId])).rows;
  // Closeness is stored for open ground only; where none is left it is measured here, from the whole section.
  const close = parts.length === 0 ? await measureClose(db, sectionId) : (await db.query(
    'SELECT days, min(metres)::float8 AS metres, max(claims)::float8 AS claims FROM app.section_close WHERE section_id = $1 GROUP BY days ORDER BY days', [sectionId])).rows;
  return { evidence, parts, close: close.map((c) => ({ ...c, rank: ringOf(c.metres) })), km: Number(await getSetting(db, 'evidence_km')) };
}

// The evidence of a candidate is that of its best section: kinds found near different sections are never added up. The nearest
// recent claims are those nearest to any of them.
const CANDIDATE = (candidate, code) => `
  (SELECT e.facts FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) JOIN app.section_evidence e ON e.section_id = q.section_id AND e.commodity_code = ${code}
    WHERE x.candidate_id = ${candidate} ORDER BY ${RANK('e.facts')} DESC NULLS LAST, e.section_id LIMIT 1) AS facts,
  (SELECT min(k.metres)::float8 FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) JOIN app.section_close k ON k.section_id = q.section_id AND k.days = ${Math.max(...PERIODS)}
    WHERE x.candidate_id = ${candidate}) AS "closeMetres",
  EXISTS (SELECT 1 FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) JOIN app.section_open o USING (section_id) WHERE x.candidate_id = ${candidate}) AS "closeKnown"`;

// ------------------------------------------------- what counts as evidence

async function readEvidenceRules(db) {
  const samples = {};
  for (const m of MEDIA) samples[m] = await getSetting(db, 'evidence_' + m);
  return { samples, records: (await getSetting(db, 'evidence_records')).split(',').filter(Boolean), kinds: KINDS, km: Number(await getSetting(db, 'evidence_km')), least: Number(await getSetting(db, 'evidence_min_rank')) };
}

// The new settings; the ranks follow at once, since what lies near each section is stored whatever counts.
async function saveEvidenceRules(pool, body) {
  const { samples, records } = body ?? {};
  if (!samples || typeof samples !== 'object' || MEDIA.some((m) => !ROLES.includes(samples[m]))) throw refuse(400, 'Say of each kind of sample whether it is evidence, support or left out.');
  if (!Array.isArray(records) || records.some((k) => !KINDS.includes(k))) throw refuse(400, 'The kinds of mineral record could not be read.');
  if (records.length === 0 && !MEDIA.some((m) => samples[m] === 'evidence')) throw refuse(400, 'At least one kind of record or sample must count as evidence.');
  const db = await pool.connect();
  try {
    return await inTransaction(db, async () => {
      if (!(await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) throw refuse(409, 'A sync or another change is running. Try again when it has finished.');
      const set = (key, value) => db.query('UPDATE meta.setting SET value = $2 WHERE key = $1', [key, value]);
      for (const m of MEDIA) await set('evidence_' + m, samples[m]);
      await set('evidence_records', KINDS.filter((k) => records.includes(k)).join(','));
      if (await isBuilt(db)) await rebuildBlocks(db);
      await markChanged(db);
      return readEvidenceRules(db);
    });
  } finally {
    db.release();
  }
}

module.exports = { RANK, tell, readRanked, CANDIDATE, readEvidenceRules, saveEvidenceRules, reading, ringOf, CLAIM_ACRES, PERIODS };
