// Reading ranked ground (src/sync/targets.js works it out): the evidence, closeness and room of a place, and the
// settings of the Rules page that say what counts as evidence.
'use strict';

const { inTransaction } = require('./db');
const { townshipName } = require('./township-name');
const { keep } = require('./kept');
const { LOCK_KEY, getSetting } = require('./sync/run');
const { markChanged, GRID } = require('./sync/scores');
const { COUNTED, rebuildBlocks, isBuilt, reading, judge, ringOf, RINGS, PERIODS, CLAIM_ACRES, RECORD_BITS, SAMPLE_BITS } = require('./sync/targets');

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

// Per commodity, which kinds of evidence there can be at all, and how many ("rank"): the USGS deposit list, for one, has no gold.
const possibleEvidence = (db) => keep(db, 'possible evidence', async () => {
  const rules = await reading(db);
  const { rows } = await db.query('SELECT commodity_code AS code, bit_or(facts) AS facts FROM app.section_evidence GROUP BY 1');
  return Object.fromEntries(rows.map((r) => { const { rank, record, deposit, geochem } = tell(r.facts, rules); return [r.code, { rank: rank ?? 0, record, deposit, geochem }]; }));
});

// Of the same claims as the closeness that is stored.
async function measureClose(db, sectionId) {
  const { rows } = await db.query(
    `SELECT z.serial, k.days, min(ST_Distance(z.geom::geography, z.here::geography))::float8 AS metres FROM (
       SELECT c.serial_number AS serial, c.geom, s.geom AS here
         FROM app.ranked_section s JOIN claims.claim c ON c.geom && ST_Expand(s.geom, 0.08)
        WHERE s.section_id = $1 AND c.is_open AND c.claim_type IN ('lode', 'placer')
       UNION ALL SELECT c.serial_number, p.geom, s.geom
         FROM app.ranked_section s JOIN claims.claim_placement p ON p.geom && ST_Expand(s.geom, 0.08) JOIN claims.claim c ON c.serial_number = p.serial_number AND c.geom IS NULL
        WHERE s.section_id = $1 AND c.is_open AND c.claim_type IN ('lode', 'placer')) z JOIN ${COUNTED} k ON k.serial_number = z.serial GROUP BY 1, 2`,
    [sectionId]
  );
  return PERIODS.map((days) => rows.filter((r) => r.days.includes(days) && r.metres <= 5000)).map((near, i) => ({ days: PERIODS[i], metres: Math.min(...near.map((r) => r.metres)), claims: near.length })).filter((c) => c.claims > 0);
}

// Everything ranked about one section, or one square of a piece without section lines.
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
    `SELECT days, min(metres)::float8 AS metres, max(claims)::float8 AS claims, jsonb_object_agg(part, jsonb_build_object('metres', metres, 'claims', claims)) AS parts FROM app.section_close WHERE section_id = $1 GROUP BY days ORDER BY days`, [sectionId])).rows;
  return { evidence, parts, close: close.map((c) => ({ ...c, rank: ringOf(c.metres) })), km: Number(await getSetting(db, 'evidence_km')) };
}

// The day the ages of the claims were counted from when closeness was worked out, or null. Until the next run "the last 30 days" are those before it.
const closeAsOf = async (db) => (
  await db.query('SELECT max(as_of)::text AS day FROM app.close_state')
).rows[0].day;

// How many of the sections in `sections` have each number of kinds, by their best ground.
const BY_RANK = "jsonb_build_object(1, count(*) FILTER (WHERE rank = 1), 2, count(*) FILTER (WHERE rank = 2), 3, count(*) FILTER (WHERE rank = 3)) AS ranks";

// Per commodity, the sections the map draws for evidence when nothing on it is changed: open ground with evidence, in a block with room enough.
const countGround = async (db, least) => (
  await db.query(
    `SELECT code, count(*)::int AS sections, ${BY_RANK} FROM (
       SELECT substr(key, 3) AS code, section_id, max(value::int) AS rank FROM app.section_target, jsonb_each(found)
        WHERE key LIKE 'l\\_%' AND value::int > 0 AND (found->>('r_' || substr(key, 3)))::float8 >= $1 GROUP BY 1, 2) s GROUP BY 1`,
    [least]
  )
).rows;
// It takes over a second and changes only when the blocks are made again, by a sync or an edit. Each time writes the one row of
// app.evidence_reading anew, so the transaction that wrote it says whether the counts kept here still hold.
let keptGround = null; // { stamp, rows }, of the database last asked
async function rankedGround(db) {
  const least = Number(await getSetting(db, 'target_min_claims'));
  const now = (await db.query('SELECT current_database() AS base, (SELECT xmin::text FROM app.evidence_reading) AS written')).rows[0];
  const stamp = [now.base, now.written, least].join(' ');
  if (keptGround?.stamp !== stamp) {
    const mine = { stamp, rows: countGround(db, least) };
    keptGround = mine;
    mine.rows.catch(() => { if (keptGround === mine) keptGround = null; });
  }
  return keptGround.rows;
}

// Per commodity, how many of them lie near new claims, as Ranked ground opens with them: the same sections as readNear counts.
const USUAL_NEAR = { ring: 3, days: 90 }; // as USUAL in public/views.js
const nearGround = (db) => keep(db, 'ground near new claims', async () => {
  const metres = RINGS.find(([, ring]) => ring === USUAL_NEAR.ring)[0];
  const least = Number(await getSetting(db, 'target_min_claims'));
  const { rows } = await db.query(
    `SELECT code, count(*)::int AS sections FROM (
       SELECT DISTINCT substr(e.key, 3) AS code, k.section_id
         FROM app.section_close k JOIN app.section_target g USING (section_id, part) JOIN app.ranked_section s USING (section_id) CROSS JOIN LATERAL jsonb_each(g.found) e
        WHERE k.days = $1 AND k.metres <= $2 AND s.plss_id IS NOT NULL AND e.key LIKE 'l\\_%' AND e.value::int > 0 AND (g.found->>('r_' || substr(e.key, 3)))::float8 >= $3) x GROUP BY 1`,
    [USUAL_NEAR.days, metres, least]
  );
  return { ...USUAL_NEAR, least, sections: Object.fromEntries(rows.map((r) => [r.code, r.sections])) };
});

// The commodity asked for, if it is one that is ranked.
async function rankedCode(db, code) {
  const known = typeof code === 'string' && (await db.query("SELECT 1 FROM app.commodity_shown WHERE code = $1 AND holding IN ('claim', 'depends')", [code])).rowCount > 0;
  if (!known) throw refuse(400, 'That is not a commodity the map ranks.');
  if (!(await isBuilt(db))) throw refuse(409, 'Not ranked yet: run a sync from Data health.');
  return code;
}

// The evidence of one commodity on open ground near claims entered lately: ?commodity=au&days=90&ring=3&least=20, where ring 4 is
// touching, 3 up to 1 km, 2 up to 2.5 km and 1 up to 5 km. It only leaves ground out: rank and room stay those of the evidence, and
// the distance is that of the ground itself, not of its block. Gives each township with its best rank, for the map zoomed out, and
// how many sections: with evidence that counts, and with carried samples alone.
async function readNear(db, query) {
  const code = await rankedCode(db, query.commodity);
  const [days, ring, least] = ['days', 'ring', 'least'].map((k) => (/^\d{1,6}$/.test(query[k] ?? '') ? Number(query[k]) : NaN));
  const metres = RINGS.find(([, r]) => r === ring)?.[0];
  if (!PERIODS.includes(days) || metres === undefined || !(least >= 1)) throw refuse(400, 'That is not a choice the map offers.');
  const { rows } = await db.query(
    `SELECT plss_id, max(rank) AS rank, count(*) FILTER (WHERE rank > 0)::int AS sections, count(*)::int AS every, ${BY_RANK} FROM (
     SELECT s.plss_id, k.section_id, max((g.found->>$1)::int) AS rank
       FROM app.section_close k JOIN app.section_target g USING (section_id, part) JOIN app.ranked_section s USING (section_id)
      WHERE k.days = $3 AND k.metres <= $4 AND g.found ? $1 AND (g.found->>$2)::int >= $5 AND s.plss_id IS NOT NULL GROUP BY 1, 2) x GROUP BY 1`,
    ['l_' + code, 'r_' + code, days, metres, least]
  );
  const sum = (key) => rows.reduce((n, r) => n + r[key], 0);
  return { sections: sum('sections'), carried: sum('every') - sum('sections'), ranks: Object.fromEntries([1, 2, 3].map((n) => [n, rows.reduce((all, r) => all + r.ranks[n], 0)])), townships: rows.map((r) => [r.plss_id, r.rank]) };
}

// The best blocks of one commodity in view: ?commodity=au&box=west,south,east,north&least=20&days=90&ring=0&low=1. Ordered by evidence, then
// ground under no claim before what claims leave, then by room. `low`: the fewest kinds of evidence, 0 for carried samples alone too. `ring`: only
// ground so near claims entered in the last `days`, as in readNear, or 0. The distance to those claims, and how many of them
// lie within 5 km of where the block comes nearest to them, are told and order nothing.
const BEST = 20;
async function readBest(pool, query) {
  const [least, days, ring, low] = ['least', 'days', 'ring', 'low'].map((k) => (/^\d{1,6}$/.test(query[k] ?? '') ? Number(query[k]) : NaN));
  const box = typeof query.box === 'string' && /^-?\d{1,3}(\.\d+)?(,-?\d{1,3}(\.\d+)?){3}$/.test(query.box) ? query.box.split(',').map(Number) : null;
  const metres = ring === 0 ? null : RINGS.find(([, r]) => r === ring)?.[0];
  if (!box || box[0] >= box[2] || box[1] >= box[3] || !PERIODS.includes(days) || metres === undefined || !(least >= 1) || !(low <= 3)) throw refuse(400, 'That is not a choice the map offers.');
  const db = await pool.connect();
  try {
    return await inTransaction(db, async () => {
      const code = await rankedCode(db, query.commodity);
      await db.query('SET LOCAL max_parallel_workers_per_gather = 0'); // several at once fill the memory Docker lets workers share
      const [l, r] = ['l_' + code, 'r_' + code];
      // Blocks of a township that are alike in all this come as one row here and are told apart below.
      const groups = (await db.query(
        `SELECT s.plss_id AS plss, g.part, (g.found->>$1)::int AS rank, (g.found->>$2)::int AS room, array_agg(s.section_id) AS seen
           FROM app.section_target g JOIN app.ranked_section s USING (section_id)
          WHERE g.found ? $1 AND (g.found->>$1)::int >= $3 AND (g.found->>$2)::int >= $4 AND s.plss_id IS NOT NULL AND s.geom && ST_MakeEnvelope($5, $6, $7, $8, 4326)
            ${metres === null ? '' : 'AND EXISTS (SELECT 1 FROM app.section_close k WHERE k.section_id = g.section_id AND k.part = g.part AND k.days = $10 AND k.metres <= $9)' /* put in only where asked for: with "or none" it is looked up row by row */}
          GROUP BY 1, 2, 3, 4 ORDER BY 3 DESC, g.part = 'partly', 4 DESC, 1 LIMIT ${BEST + 1}`, [l, r, low, least, ...box, ...(metres === null ? [] : [metres, days])])).rows;
      const isMetal = (await db.query('SELECT is_metal FROM app.commodity WHERE code = $1', [code])).rows[0].is_metal;
      const pieces = (await db.query(
        `SELECT s.plss_id AS plss, s.section_id AS id, s.label, g.part, (g.found->>$2)::int AS rank, (g.found->>$3)::int AS room, k.metres::float8 AS metres, k.claims::float8 AS claims,
                (CASE WHEN $4 THEN o.acres ELSE o.acres_nm END)::float8 AS acres
           FROM app.ranked_section s JOIN app.section_target g USING (section_id) JOIN app.section_open o USING (section_id, part)
           LEFT JOIN app.section_close k ON k.section_id = s.section_id AND k.part = g.part AND k.days = $5
          WHERE s.plss_id = ANY ($1) AND g.found ? $2`, [[...new Set(groups.map((g) => g.plss))], l, r, isMetal, days])).rows;
      const ids = [...new Set(pieces.map((p) => p.id))];
      const beside = new Map();
      for (const { part, a, b } of (await db.query('SELECT part, a, b FROM app.section_link WHERE a = ANY ($1) AND b = ANY ($1)', [ids])).rows) {
        for (const [x, y] of [[a, b], [b, a]]) (beside.get(part + x) ?? beside.set(part + x, []).get(part + x)).push(y);
      }
      const blocks = [];
      for (const g of groups) {
        const alike = new Map(pieces.filter((p) => p.plss === g.plss && p.part === g.part && p.rank === g.rank && p.room === g.room).map((p) => [p.id, p]));
        const seen = new Set(g.seen);
        for (const first of [...seen].sort()) {
          if (!alike.has(first)) continue; // of a block already told
          const block = new Set([first]);
          for (const id of block) for (const next of beside.get(g.part + id) ?? []) if (alike.has(next)) block.add(next); // a Set goes on over what is added
          const all = [...block].map((id) => alike.get(id));
          for (const id of block) alike.delete(id);
          const far = (p) => p.metres ?? Infinity;
          // Opened at a section in view with room for a claim, the nearest to new claims, then the one with most open ground.
          const at = all.filter((p) => seen.has(p.id)).sort((p, q) => (q.acres >= CLAIM_ACRES) - (p.acres >= CLAIM_ACRES) || (far(p) === far(q) ? 0 : far(p) - far(q)) || q.acres - p.acres || (p.id < q.id ? -1 : 1))[0];
          const nearest = Math.min(...all.map(far));
          const claims = Math.max(1, Math.round(Math.max(...all.filter((p) => far(p) === nearest).map((p) => p.claims)))); // one on several sections is stored in parts
          blocks.push({ id: g.part + ' ' + at.id, plss: g.plss, section: at.id, label: at.label, part: g.part, rank: g.rank, room: g.room, sections: all.length, ...(nearest <= 5000 ? { metres: nearest, claims } : { metres: null, claims: 0 }) });
        }
      }
      const best = blocks.slice(0, BEST);
      const places = new Map((await db.query(
        `SELECT o.part || ' ' || o.section_id AS id, ${townshipName('w.label')} AS township, s.state, round(ST_X(p)::numeric, 5)::float8 AS lon, round(ST_Y(p)::numeric, 5)::float8 AS lat
           FROM unnest($1::text[], $2::text[]) AS x (section_id, part) JOIN app.section_open o USING (section_id, part) JOIN app.ranked_section s USING (section_id) LEFT JOIN land.township w ON w.plss_id = s.plss_id
           CROSS JOIN LATERAL ST_PointOnSurface(CASE WHEN $3 THEN o.geom ELSE coalesce(o.geom_nm, o.geom) END) p`, [best.map((b) => b.section), best.map((b) => b.part), isMetal])).rows.map((p) => [p.id, p]));
      return {
        more: blocks.length > BEST,
        blocks: best.map(({ plss, label, ...b }) => {
          const { township, state, lon, lat } = places.get(b.id);
          return { ...b, name: (township ?? plss) + (!label || /^0+$/.test(label) ? '' /* never surveyed */ : /^\d+$/.test(label) ? ' sec. ' + Number(label) : ' ' + label) + ', ' + state, lon, lat };
        }),
      };
    });
  } finally {
    db.release();
  }
}

// The block of evidence a section lies in, for the outline: ?section=...&commodity=au. Of its two blocks, beside claims and under none,
// the roomier, as in the report. `sections`: those it runs over; `cells`: the 40-acre cells, where they are stored, that hold some of it.
const CELL_SHARE = 0.25; // of a cell, on the block: with less it is ground of something else
async function readBlock(db, query) {
  const code = await rankedCode(db, query.commodity);
  const section = typeof query.section === 'string' ? query.section : '';
  const pieces = (await db.query(
    `SELECT section_id AS id, part, (found->>$2)::int AS rank, (found->>$3)::int AS room FROM app.section_target JOIN app.ranked_section s USING (section_id)
      WHERE s.plss_id = (SELECT plss_id FROM app.ranked_section WHERE section_id = $1) AND found ? $2`, [section, 'l_' + code, 'r_' + code])).rows;
  // `part`: which of its two blocks, where one is asked for; else the roomier.
  const start = pieces.filter((p) => p.id === section && (!['free', 'partly'].includes(query.part) || p.part === query.part)).sort((a, b) => b.room - a.room || (a.part === 'free' ? -1 : 1))[0];
  if (!start) return { part: null, room: 0, sections: [], cells: [] };
  const alike = new Set(pieces.filter((p) => p.part === start.part && p.rank === start.rank).map((p) => p.id));
  const links = (await db.query('SELECT a, b FROM app.section_link WHERE part = $1 AND a = ANY ($2) AND b = ANY ($2)', [start.part, [...alike]])).rows;
  const beside = new Map([...alike].map((id) => [id, []]));
  for (const { a, b } of links) { beside.get(a).push(b); beside.get(b).push(a); }
  const block = new Set([section]);
  for (const id of block) for (const next of beside.get(id)) block.add(next); // a Set goes on over what is added
  const cells = (await db.query(
    `SELECT q.qq_id AS id FROM (SELECT qq_id, geom, app.ranked_id(section_id, geom) AS section_id FROM land.quarter_quarter
                                 WHERE section_id IN (SELECT coalesce(cut_from, section_id) FROM app.ranked_section WHERE section_id = ANY ($1)) OFFSET 0) q
       JOIN app.section_open o ON o.section_id = q.section_id AND o.part = $2
       CROSS JOIN LATERAL (SELECT CASE WHEN $3 OR o.geom_nm IS NULL THEN o.geom ELSE o.geom_nm END AS g) x
      WHERE q.section_id = ANY ($1) AND ST_Intersects(q.geom, x.g) AND ST_Area(ST_Intersection(q.geom, x.g, ${GRID})) >= ${CELL_SHARE} * ST_Area(q.geom) ORDER BY 1`,
    [[...block], start.part, (await db.query('SELECT is_metal FROM app.commodity WHERE code = $1', [code])).rows[0].is_metal])).rows.map((r) => r.id);
  return { part: start.part, room: start.room, sections: [...block].sort(), cells };
}

// The evidence of a candidate is that of its best section: kinds found near different sections are never added up. The nearest
// recent claims are those nearest to any of them.
const CANDIDATE = (candidate, code) => `
  (SELECT e.facts FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) JOIN app.section_evidence e ON e.section_id = app.ranked_id(q.section_id, q.geom) AND e.commodity_code = ${code}
    WHERE x.candidate_id = ${candidate} ORDER BY ${RANK('e.facts')} DESC NULLS LAST, e.section_id LIMIT 1) AS facts,
  (SELECT min(k.metres)::float8 FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) JOIN app.section_close k ON k.section_id = app.ranked_id(q.section_id, q.geom) AND k.days = ${Math.max(...PERIODS)}
    WHERE x.candidate_id = ${candidate}) AS "closeMetres",
  EXISTS (SELECT 1 FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) JOIN app.section_open o ON o.section_id = app.ranked_id(q.section_id, q.geom) WHERE x.candidate_id = ${candidate}) AS "closeKnown"`;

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

module.exports = { RANK, tell, readRanked, possibleEvidence, closeAsOf, rankedGround, nearGround, readNear, readBest, readBlock, CANDIDATE, readEvidenceRules, saveEvidenceRules, reading, ringOf, CLAIM_ACRES, PERIODS };
