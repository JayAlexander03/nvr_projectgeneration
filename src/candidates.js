// Candidates: sets of 40-acre cells the geologist saves for one commodity. A
// cell that active claims cover, or that is closed, is never accepted; one they leave room in is, with a warning.
'use strict';

const { getSetting } = require('./sync/run');
const { GRID } = require('./sync/scores');
const { isBuilt } = require('./sync/targets');
const { CANDIDATE, tell, reading, possibleEvidence, ringOf, CLAIM_ACRES } = require('./ranked');
const { townshipName } = require('./tiles');
const { WITHDRAWAL_COLUMNS, WITHDRAWAL_RULE, TYPE_NAME } = require('./explorer');
const { unmappedOn, mayCloseTo } = require('./unmapped');
const { namedOnCandidates } = require('./named-claims');
const { readFacts, requireLand, PICKABLE, UNSHOWN_FROM, refuse } = require('./cells');

const STATUSES = ['Candidate', 'Reviewing', 'Project', 'Rejected'];
const MAX_CELLS = 1000;
// Held shared by a change and alone by the check after a sync, so that the check misses no change under way.
const EDIT_LOCK = 7205002;
const text = (value, most, what) => {
  if (typeof value !== 'string' || value.trim() === '') throw refuse(400, what + ' is needed.');
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
  if (clean === '') throw refuse(400, what + ' is needed.');
  if (clean.length > most) throw refuse(400, what + ' can be at most ' + most.toLocaleString('en-US') + ' characters.');
  return clean;
};
const mean = (cells, value) => {
  const acres = cells.reduce((sum, c) => sum + c.acres, 0);
  return acres === 0 ? 0 : cells.reduce((sum, c) => sum + c.acres * value(c), 0) / acres;
};

// What a list, a page or a file says of the ground of a candidate read with CANDIDATE: the evidence near its sections, how near
// recent claims are to them, and how many full lode claims would fit in what is likely open.
const ranked = ({ facts, closeMetres, ...c }, rules, availability) => ({
  ...c, evidence: tell(facts, rules), close: closeMetres === null ? null : { metres: closeMetres, rank: ringOf(closeMetres) }, room: Math.floor((c.acres * availability) / 100 / CLAIM_ACRES),
});

// ------------------------------------------------------------------- save

function outlineOf(body) {
  const { cells } = body;
  if (!Array.isArray(cells) || cells.some((c) => typeof c !== 'string')) throw refuse(400, 'The outline could not be read.');
  const ids = [...new Set(cells)];
  if (ids.length === 0) throw refuse(400, 'Pick at least one cell on the map.');
  if (ids.length > MAX_CELLS) throw refuse(400, 'A candidate can hold at most ' + MAX_CELLS.toLocaleString('en-US') + ' cells.');
  return ids;
}

async function commodityOf(db, code) {
  const c = typeof code === 'string' ? (await db.query('SELECT code, name, is_metal, metals_doubt FROM app.commodity WHERE code = $1', [code])).rows[0] : null;
  if (!c) throw refuse(400, 'Choose a commodity.');
  return c;
}

// A new candidate, or one moved to another commodity, is for ground that can be staked, and for a commodity still followed.
async function requireStakeable(db, code) {
  const c = (await db.query('SELECT c.name, c.removed_at, m.holding, m.holding_note FROM app.commodity c JOIN app.mineral m USING (code) WHERE c.code = $1', [code])).rows[0];
  if (c.removed_at) throw refuse(400, c.name + ' is no longer followed. Add it again on the Commodities page first.');
  if (['lease', 'sale'].includes(c.holding)) throw refuse(400, c.holding_note);
}

const stateOf = (facts, commodity) => (commodity.is_metal ? facts.metal : facts.nonMetal);
// Ground that is open to the commodity only if it counts as a metal, which is not certain.
const inDoubt = (facts, commodity) => commodity.metals_doubt !== null && facts.metals_only >= 0.01;
// Ground a withdrawal may close to this commodity, counted as open.
const platDoubt = (effect, commodity) => effect === 'closes' || (effect === 'closes_nonmetallic' && (!commodity.is_metal || Boolean(commodity.metals_doubt)));
const platCheck = (facts, commodity) => facts.plat >= 0.01 || (platDoubt('closes_nonmetallic', commodity) && facts.plat_nonmetal >= 0.01);
// The withdrawals without an outline that name sections of a candidate and close them to its commodity, or may.
const unmappedFor = (cases, commodity) => ({ closing: cases.filter((w) => mayCloseTo(w, commodity)), doubtful: cases.filter((w) => platDoubt(w.plat_effect, commodity)) });
const availOf = (facts, commodity) => (commodity.is_metal ? facts.avail_metal : facts.avail_nonmetal);

// The cells asked for, judged for the commodity; refused when any cannot be picked.
async function judged(db, ids, commodity) {
  await requireLand(db);
  const cells = (
    await db.query('SELECT qq_id AS id, section_id, label, acres::float8 AS acres FROM land.quarter_quarter WHERE qq_id = ANY ($1)', [ids])
  ).rows;
  if (cells.length !== ids.length) throw refuse(409, 'Some of the cells are not stored any more. Load the outline again.');
  const facts = await readFacts(db, ids);
  const bad = cells.filter((c) => !PICKABLE.has(stateOf(facts.get(c.id), commodity)));
  if (bad.length > 0) {
    const n = (state) => bad.filter((c) => stateOf(facts.get(c.id), commodity) === state).length;
    const parts = [[n('claimed'), 'covered by active claims'], [n('closed'), 'closed to ' + commodity.name.toLowerCase()]].filter(([k]) => k > 0).map(([k, why]) => k + ' ' + why);
    throw Object.assign(refuse(409, 'Not saved: ' + parts.join(' and ') + '. Take ' + (bad.length === 1 ? 'that cell' : 'those cells') + ' out of the outline.'), { cells: bad.map((c) => ({ id: c.id, state: stateOf(facts.get(c.id), commodity) })) });
  }
  return cells.map((c) => ({ ...c, facts: facts.get(c.id) }));
}

async function writeOutline(db, id, cells, commodity) {
  await db.query('DELETE FROM app.candidate_cell WHERE candidate_id = $1', [id]);
  await db.query('INSERT INTO app.candidate_cell (candidate_id, qq_id, claims_saved) SELECT $1, * FROM unnest($2::text[], $3::int[])', [id, cells.map((c) => c.id), cells.map((c) => c.facts.claims)]);
  await db.query(
    `UPDATE app.candidate_cell k SET claims_known = n.known FROM (SELECT qq_id, array_agg(DISTINCT serial_number) AS known FROM (${CELL_CLAIMS('x.candidate_id = $1', '$2')}) z GROUP BY qq_id) n
      WHERE k.candidate_id = $1 AND k.qq_id = n.qq_id`,
    [id, Number(await getSetting(db, 'cell_min_overlap_acres'))]
  );
  await refreshLand(db, id, cells, commodity);
  await db.query(
    `UPDATE app.candidate SET commodity_code = $2, prospectivity = NULL, availability = availability_now, outlined_at = now(), updated_at = now(),
            acres = (SELECT sum(q.acres) FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) WHERE x.candidate_id = $1),
            geom = (SELECT ST_Multi(ST_CollectionExtract(ST_Union(q.geom, ${GRID}), 3)) FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) WHERE x.candidate_id = $1)
      WHERE id = $1`,
    [id, commodity.code]
  );
}

// What the last check found about the land: `cells` carry their facts.
async function refreshLand(db, id, cells, commodity) {
  await db.query(
    'UPDATE app.candidate SET availability_now = $2, in_study_area = $3, has_private = $4, has_split = $5, has_unshown = $6, has_metals_only = $7, checked_at = now() WHERE id = $1',
    [id, 100 * mean(cells, (c) => availOf(c.facts, commodity)), cells.some((c) => c.facts.study >= 0.01), cells.some((c) => c.facts.private >= 0.01),
      cells.some((c) => c.facts.split >= 0.01), cells.some((c) => c.facts.unshown >= UNSHOWN_FROM), cells.some((c) => inDoubt(c.facts, commodity))]
  );
}

// ------------------------------------------------------------------- read

const CONFLICTS = (id) => `
  (SELECT count(*) FROM app.candidate_cell x WHERE x.candidate_id = ${id})::int AS cells,
  (SELECT count(*) FROM app.candidate_cell x WHERE x.candidate_id = ${id} AND x.conflict = 'claimed')::int AS claimed,
  (SELECT count(*) FROM app.candidate_cell x WHERE x.candidate_id = ${id} AND x.conflict = 'part_claimed')::int AS "newClaims",
  EXISTS (SELECT 1 FROM app.candidate_cell x WHERE x.candidate_id = ${id} AND x.claims_saved > 0) AS "partClaimed",
  (SELECT count(*) FROM app.candidate_cell x WHERE x.candidate_id = ${id} AND x.conflict = 'closed')::int AS closed`;

const COLUMNS = `
  d.id, d.name, d.status, d.status_since AS "statusSince", d.commodity_code AS commodity, k.name AS "commodityName", k.is_metal AS "isMetal", k.metals_doubt AS "metalsDoubt",
  (SELECT n.holding_note FROM app.mineral n WHERE n.code = k.code) AS "holdingNote",
  d.acres::float8 AS acres, d.created_at AS created, d.updated_at AS updated, d.outlined_at AS outlined, d.checked_at AS checked,
  d.availability::float8 AS "availabilitySaved", d.availability_now::float8 AS availability,
  d.in_study_area AS "inStudyArea", d.has_private AS "hasPrivate", d.has_split AS "hasSplit", d.has_unshown AS "hasUnshown", d.has_metals_only AS "hasMetalsOnly", ${CONFLICTS('d.id')},
  (SELECT count(*) FROM app.candidate_comment m WHERE m.candidate_id = d.id)::int AS comments,
  round(ST_X(ST_PointOnSurface(d.geom))::numeric, 5)::float8 AS lon, round(ST_Y(ST_PointOnSurface(d.geom))::numeric, 5)::float8 AS lat,
  (SELECT jsonb_agg(p ORDER BY p->>'township', p->>'plss') FROM (
     SELECT jsonb_build_object('plss', q.plss_id, 'township', coalesce(${townshipName('t.label')}, q.plss_id), 'state', left(q.plss_id, 2),
              'sections', coalesce(jsonb_agg(DISTINCT coalesce(s.label, right(s.section_id, 3))) FILTER (WHERE s.section_id IS NOT NULL), '[]')) AS p
       FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id)
       LEFT JOIN land.township t ON t.plss_id = q.plss_id LEFT JOIN app.ranked_section s ON s.section_id = app.ranked_id(q.section_id, q.geom)
      WHERE x.candidate_id = d.id GROUP BY q.plss_id, t.label) AS places) AS places`;

async function list(db) {
  const rules = await reading(db);
  const candidates = (
    await db.query(
      `SELECT ${COLUMNS}, ${CANDIDATE('d.id', 'd.commodity_code')}
         FROM app.candidate d JOIN app.commodity k ON k.code = d.commodity_code ORDER BY d.id`
    )
  ).rows.map((c) => ranked(c, rules, c.availability));
  const grounds = (await db.query('SELECT x.candidate_id AS id, array_agg(DISTINCT q.section_id) AS sections FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) GROUP BY 1')).rows;
  const [cases, named] = [await unmappedOn(db, [...new Set(grounds.flatMap((g) => g.sections))]), await namedOnCandidates(db)];
  for (const c of candidates) {
    const sections = new Set(grounds.find((g) => g.id === c.id)?.sections);
    c.unmapped = unmappedFor(cases.filter((w) => w.places.some((s) => sections.has(s))), { is_metal: c.isMetal, metals_doubt: c.metalsDoubt }).closing.length;
    c.namedClaims = named.filter((n) => n.candidate === c.id).length;
  }
  const commodities = (await db.query('SELECT code, name, followed FROM app.commodity_shown ORDER BY followed DESC, priority, code')).rows;
  return { statuses: STATUSES, candidates, commodities, scored: await isBuilt(db), possible: await possibleEvidence(db), asOf: await claimsAsOf(db) };
}

const claimsAsOf = async (db) => (
  await db.query("SELECT max(finished_at) AS at FROM meta.sync_run WHERE source_code = 'blm_claims_open' AND status IN ('ok', 'warning')")
).rows[0].at;

// The outlines, for the maps.
async function shapes(db) {
  const { rows } = await db.query(
    `SELECT d.id, d.name, d.status, ST_AsGeoJSON(d.geom, 6)::jsonb AS shape,
            EXISTS (SELECT 1 FROM app.candidate_cell x WHERE x.candidate_id = d.id AND x.conflict IS NOT NULL) AS conflict
       FROM app.candidate d ORDER BY d.id`
  );
  return { type: 'FeatureCollection', features: rows.map((r) => ({ type: 'Feature', id: r.id, geometry: r.shape, properties: { id: r.id, name: r.name, status: r.status, conflict: r.conflict } })) };
}

// Who holds an active claim `c`: the lead holder, by company where one is linked.
const HOLDER = `
  LEFT JOIN claims.claim_owner o ON o.serial_number = c.serial_number
  LEFT JOIN claims.claimant a ON a.id = o.claimant_id
  LEFT JOIN claims.company co ON co.id = o.company_id`;
const HOLDER_NAME = (label) => `CASE WHEN a.is_masked THEN ${label} ELSE coalesce(co.name, a.name_norm) END`;

async function read(db, id) {
  const found = (
    await db.query(
      `SELECT ${COLUMNS}, ${CANDIDATE('d.id', 'd.commodity_code')},
              ST_AsGeoJSON(d.geom, 6)::jsonb AS shape, ST_XMin(d.geom) AS west, ST_YMin(d.geom) AS south, ST_XMax(d.geom) AS east, ST_YMax(d.geom) AS north
         FROM app.candidate d JOIN app.commodity k ON k.code = d.commodity_code WHERE d.id = $1`,
      [id]
    )
  ).rows[0];
  if (!found) throw refuse(404, 'There is no such candidate. It may have been deleted.');
  const commodity = { is_metal: found.isMetal, metals_doubt: found.metalsDoubt, name: found.commodityName };
  const min = Number(await getSetting(db, 'cell_min_overlap_acres'));
  const km = Number(await getSetting(db, 'nearby_km'));
  const masked = await getSetting(db, 'masked_claimant_label');

  const cells = (
    await db.query(
      `SELECT x.qq_id AS id, q.section_id AS section, s.label AS "sectionLabel", ${townshipName('t.label')} AS township, q.label, q.acres::float8 AS acres,
              q.is_approximate AS approximate, x.claims_saved AS "claimsSaved", x.conflict, x.conflict_since AS "conflictSince", ST_AsGeoJSON(q.geom, 6)::jsonb AS shape
         FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id)
         LEFT JOIN app.ranked_section s ON s.section_id = app.ranked_id(q.section_id, q.geom) LEFT JOIN land.township t ON t.plss_id = q.plss_id
        WHERE x.candidate_id = $1 ORDER BY t.label, s.label, q.label, x.qq_id`,
      [id]
    )
  ).rows;
  // Worked out now, so that it is right even when the check after a sync did not run.
  const facts = await readFacts(db, cells.map((c) => c.id));
  const judgedCells = cells.map((c) => ({ ...c, facts: facts.get(c.id) }));
  const land = Object.fromEntries(['open', 'private', 'designation', 'withdrawn', 'nonmetal', 'study', 'split', 'unshown', 'metals_only'].map((key) => [key, mean(judgedCells, (c) => c.facts[key])]));
  // The share nothing speaks for: no map of the minerals, nor a land patent. There `split` and `unshown` are not known, which is not zero.
  land.mineralsUnmapped = mean(judgedCells, (c) => c.facts.unknown);
  land.mineralsUnclear = mean(judgedCells, (c) => c.facts.unclear);
  land.mineralsByPatents = judgedCells.some((c) => c.facts.by_patents);

  const GROUND = '(SELECT geom, ST_Area(geom) AS area FROM app.candidate WHERE id = $1) g';
  const share = (geom) => `ST_Area(ST_Intersection(${geom}, g.geom, ${GRID})) / nullif(g.area, 0)`;
  const [surface, designations, withdrawals, claims, neighbours, sections, comments] = [
    await db.query(
      `SELECT * FROM (SELECT f.agency_code AS agency, f.land_class AS class, sum(${share('f.geom')})::float8 AS share
                        FROM land.surface f, ${GROUND} WHERE ST_Intersects(f.geom, g.geom) GROUP BY 1, 2) x WHERE share >= 0.001 ORDER BY share DESC`, [id]),
    await db.query(
      `SELECT * FROM (SELECT d.kind, d.name, d.closes_land AS closes, d.plat_note, (ST_Area(ST_Union(ST_CollectionExtract(ST_Intersection(d.geom, g.geom, ${GRID}), 3), ${GRID})) / nullif(max(g.area), 0))::float8 AS share
                        FROM land.designation d, ${GROUND} WHERE ST_Intersects(d.geom, g.geom) GROUP BY 1, 2, 3, 4) x WHERE share >= 0.001 ORDER BY closes DESC, share DESC`, [id]),
    await db.query(
      `SELECT * FROM (SELECT ${WITHDRAWAL_COLUMNS}, ${TYPE_NAME}, (${share('w.geom')})::float8 AS share
                        FROM ${GROUND}, land.withdrawal w ${WITHDRAWAL_RULE}
                       WHERE w.is_current AND (w.effect IS DISTINCT FROM 'open' OR w.plat_note IS NOT NULL) AND ST_Intersects(w.geom, g.geom)) x WHERE share >= 0.0001 ORDER BY share DESC`, [id]),
    // Claims on its cells by the rule of the outline: those that cover more of a cell than a shared boundary.
    await db.query(
      `SELECT c.serial_number AS serial, c.claim_name AS name, c.claim_type AS type, to_char(c.blm_created AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS entered,
              ${HOLDER_NAME('$3')} AS holder, coalesce(o.is_inferred, false) AS inferred, count(*) OVER ()::int AS total
         FROM claims.claim c ${HOLDER}
        WHERE c.serial_number IN (${CLAIMS_ON('x.candidate_id = $1', '$2')}) ORDER BY c.blm_created DESC NULLS LAST, c.serial_number LIMIT 100`, [id, min, masked]),
    await db.query(
      `WITH near AS (
         SELECT DISTINCT serial_number FROM (
           SELECT c.serial_number, c.geom FROM claims.claim c, ${GROUND} WHERE c.is_open AND c.geom && ST_Expand(g.geom, $2 / 60.0, $2 / 100.0) AND ST_DWithin(c.geom::geography, g.geom::geography, $2 * 1000)
           UNION ALL
           SELECT p.serial_number, p.geom FROM claims.claim_placement p JOIN claims.claim c USING (serial_number), ${GROUND}
            WHERE c.is_open AND p.geom && ST_Expand(g.geom, $2 / 60.0, $2 / 100.0) AND ST_DWithin(p.geom::geography, g.geom::geography, $2 * 1000)) z
       )
       SELECT ${HOLDER_NAME('$3')} AS holder, coalesce(a.is_masked, false) AS masked, max(o.company_id) AS company, max(o.tier) AS tier, count(*)::int AS claims,
              count(*) FILTER (WHERE o.is_inferred)::int AS inferred, to_char(max(c.blm_created) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS newest
         FROM near JOIN claims.claim c USING (serial_number) ${HOLDER}
        GROUP BY 1, 2 ORDER BY claims DESC, holder NULLS LAST`, [id, km, masked]),
    await db.query(
      `SELECT y.section_id AS id, s.label, ${townshipName('t.label')} AS township, y.acres, e.facts, (SELECT min(k.metres)::float8 FROM app.section_close k WHERE k.section_id = y.section_id AND k.days = 365) AS metres,
              EXISTS (SELECT 1 FROM app.section_open o WHERE o.section_id = y.section_id) AS "closeKnown"
         FROM (SELECT app.ranked_id(q.section_id, q.geom) AS section_id, sum(q.acres)::float8 AS acres FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) WHERE x.candidate_id = $1 GROUP BY 1) y
         LEFT JOIN app.section_evidence e ON e.section_id = y.section_id AND e.commodity_code = $2
         JOIN app.ranked_section s ON s.section_id = y.section_id LEFT JOIN land.township t ON t.plss_id = s.plss_id ORDER BY t.label, s.label, y.section_id`, [id, found.commodity]),
    await db.query('SELECT id, body, created_at AS at FROM app.candidate_comment WHERE candidate_id = $1 ORDER BY created_at DESC, id DESC', [id]),
  ];
  const rules = await reading(db);
  const unmapped = unmappedFor(await unmappedOn(db, [...new Set(cells.map((c) => c.section))]), commodity);
  const named = await namedOnCandidates(db, id);
  const labels = new Map(cells.map((c) => [c.section, c.sectionLabel]));
  const availability = 100 * mean(judgedCells, (c) => availOf(c.facts, commodity));
  return {
    ...ranked(found, rules, availability), land, availability,
    cellList: judgedCells.map(({ facts: f, ...c }) => ({ ...c, claims: f.claims, now: stateOf(f, commodity) })),
    surface: surface.rows, designations: designations.rows.filter((d) => !d.plat_note), withdrawals: withdrawals.rows.filter((w) => !w.plat_note),
    unmapped: unmapped.closing.map((w) => ({ case_number: w.case_number, case_name: w.case_name, effect: w.effect, sections: w.places.map((s) => labels.get(s)).filter(Boolean) })),
    platChecks: [...(judgedCells.some((c) => platCheck(c.facts, commodity))
      ? [...withdrawals.rows.filter((w) => platDoubt(w.plat_effect, commodity)), ...designations.rows.filter((d) => d.plat_note).map((d) => ({ case_number: d.name, plat_note: d.plat_note, share: d.share }))] : []),
      ...unmapped.doubtful.map((w) => ({ case_number: w.case_number, plat_note: w.plat_note, share: null }))],
    namedClaims: named.map((n) => ({ serial: n.serial_number, name: n.claim_name, type: n.claim_type, metres: n.metres, sections: n.sections.map((s) => labels.get(s)).filter(Boolean) })),
    claimsOn: claims.rows, claimsOnTotal: claims.rows[0]?.total ?? 0,
    // Private individuals share one row, and so do claims with no known holder: neither is one holder.
    neighbours: { km, holders: neighbours.rows.filter((r) => r.holder !== null && !r.masked).length, listed: neighbours.rows.length,
      masked: neighbours.rows.find((r) => r.masked)?.claims ?? 0, unknown: neighbours.rows.find((r) => r.holder === null)?.claims ?? 0, claims: neighbours.rows.reduce((sum, r) => sum + r.claims, 0), rows: neighbours.rows.slice(0, 20) },
    sections: sections.rows.map(({ facts: f, ...s }) => ({ ...s, evidence: tell(f, rules) })), commentList: comments.rows, scored: await isBuilt(db), leastStaking: Number(await getSetting(db, 'activity_least_claims')), possible: await possibleEvidence(db), evidenceKm: Number(await getSetting(db, 'evidence_km')), asOf: await claimsAsOf(db),
  };
}

// The active claims that cover more than `min` acres of a cell of a candidate; `which` narrows app.candidate_cell x.
const CLAIMS_ON = (which, min) => `SELECT serial_number FROM (${CELL_CLAIMS(which, min)}) on_cells`;
const CELL_CLAIMS = (which, min) => `
  SELECT z.qq_id, z.serial_number FROM (
    SELECT x.qq_id, c.serial_number, c.geom, q.geom AS cell FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id)
      JOIN claims.claim c ON c.is_open AND ST_Intersects(c.geom, q.geom) WHERE ${which}
    UNION ALL
    SELECT x.qq_id, p.serial_number, q.geom, q.geom FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id)
      JOIN claims.claim_placement p ON p.section_id = q.section_id JOIN claims.claim c ON c.serial_number = p.serial_number AND c.is_open AND c.geom IS NULL WHERE ${which}) z
   WHERE ST_Area(ST_Intersection(z.geom, z.cell, ${GRID})::geography) >= ${min}::float8 * 4046.8564224`;

// ----------------------------------------------------------------- change

function createCandidates(pool) {
  async function edit(work) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL lock_timeout = '5s'");
      await db.query('SELECT pg_advisory_xact_lock_shared($1)', [EDIT_LOCK]);
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (err) {
      await db.query('ROLLBACK').catch(() => {});
      if (err.code === '55P03') throw refuse(409, 'A sync is checking the candidates. Nothing was saved. Try again in a minute.');
      throw err;
    } finally {
      db.release();
    }
  }
  const known = (id) => { if (!Number.isInteger(id)) throw refuse(404, 'There is no such candidate.'); return id; };
  const sent = (body) => { if (!body || typeof body !== 'object' || Array.isArray(body)) throw refuse(400, 'Nothing was sent.'); return body; };
  // Locks the candidate, so that two changes, or a change and the check after a sync, follow each other.
  const lock = async (db, id) => {
    const row = (await db.query('SELECT id, name, status, commodity_code FROM app.candidate WHERE id = $1 FOR UPDATE', [known(id)])).rows[0];
    if (!row) throw refuse(404, 'There is no such candidate. It may have been deleted.');
    return row;
  };

  const create = (body) => edit(async (db) => {
    const name = text(sent(body).name, 120, 'A name');
    const ids = outlineOf(body);
    const commodity = await commodityOf(db, body.commodity);
    await requireStakeable(db, commodity.code);
    const cells = await judged(db, ids, commodity);
    const { id } = (
      await db.query(
        `INSERT INTO app.candidate (name, commodity_code, acres, geom) VALUES ($1, $2, 0, ST_GeomFromText('MULTIPOLYGON EMPTY', 4326)) RETURNING id`,
        [name, commodity.code]
      )
    ).rows[0];
    await writeOutline(db, id, cells, commodity);
    return { id };
  });

  // Any of: name, status, commodity, cells. A new outline or commodity is judged like a new candidate.
  const save = (id, body) => edit(async (db) => {
    const old = await lock(db, id);
    sent(body);
    if (body.name !== undefined) await db.query('UPDATE app.candidate SET name = $2, updated_at = now() WHERE id = $1', [id, text(body.name, 120, 'A name')]);
    if (body.status !== undefined) {
      if (!STATUSES.includes(body.status)) throw refuse(400, 'That is not a status.');
      if (body.status !== old.status) await db.query('UPDATE app.candidate SET status = $2, status_since = now(), updated_at = now() WHERE id = $1', [id, body.status]);
    }
    const moved = body.commodity !== undefined && body.commodity !== old.commodity_code;
    if (body.cells !== undefined || moved) {
      const commodity = await commodityOf(db, body.commodity ?? old.commodity_code);
      if (moved) await requireStakeable(db, commodity.code);
      const ids = body.cells !== undefined ? outlineOf(body)
        : (await db.query('SELECT qq_id FROM app.candidate_cell WHERE candidate_id = $1', [id])).rows.map((r) => r.qq_id);
      await writeOutline(db, id, await judged(db, ids, commodity), commodity);
    }
    return { id };
  });

  const remove = (id) => edit(async (db) => {
    await lock(db, id);
    await db.query('DELETE FROM app.candidate WHERE id = $1', [id]);
    return { id };
  });

  const comment = (id, body) => edit(async (db) => {
    await lock(db, id);
    const said = text(sent(body).text, 5000, 'A comment');
    const row = (await db.query('INSERT INTO app.candidate_comment (candidate_id, body) VALUES ($1, $2) RETURNING id, body, created_at AS at', [id, said])).rows[0];
    await db.query('UPDATE app.candidate SET updated_at = now() WHERE id = $1', [id]);
    return row;
  });

  return { list: () => list(pool), shapes: () => shapes(pool), read: (id) => read(pool, known(id)), create, save, remove, comment };
}

module.exports = { createCandidates, EDIT_LOCK, ranked, mean, availOf, CLAIMS_ON, CELL_CLAIMS, HOLDER, HOLDER_NAME, refreshLand, stateOf, inDoubt, platCheck, unmappedFor };
