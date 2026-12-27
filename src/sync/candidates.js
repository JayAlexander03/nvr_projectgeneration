// Checks the saved candidates again after a sync: a cell that an active claim now
// covers, that has a new claim in its quarter section, or that has closed, is marked, and an alert is raised for the
// candidate. The outline is never changed here.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { staleInputs, LAND_INPUTS } = require('./scores');

const plural = (n, one, many = one + 's') => n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many);

function syncCandidates(db) {
  return recordSync(db, 'candidate_check', async (source, runId, { finish }) => {
    // Here, since those files need the steps this file is one of.
    const { readFacts, PICKABLE } = require('../cells');
    const { EDIT_LOCK, CLAIMS_ON, CELL_CLAIMS, HOLDER, HOLDER_NAME, refreshLand, stateOf } = require('../candidates');
    const min = Number(await getSetting(db, 'cell_min_overlap_acres'));
    const masked = await getSetting(db, 'masked_claimant_label');
    return inTransaction(db, async () => {
      await db.query('SELECT pg_advisory_xact_lock($1)', [EDIT_LOCK]);
      // Locked, so that an outline changed meanwhile is not marked from its old cells.
      const candidates = (
        await db.query(
          `SELECT d.id, d.name, d.status, d.commodity_code AS code, k.name AS commodity, k.is_metal, k.metals_doubt
             FROM app.candidate d JOIN app.commodity k ON k.code = d.commodity_code ORDER BY d.id FOR UPDATE OF d`
        )
      ).rows;
      let checked = 0;
      let raised = 0;
      let inConflict = 0;
      for (const d of candidates) {
        const cells = (
          await db.query(
            `SELECT x.qq_id AS id, x.conflict, q.acres::float8 AS acres FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) WHERE x.candidate_id = $1`,
            [d.id]
          )
        ).rows;
        const facts = await readFacts(db, cells.map((c) => c.id));
        const joined = new Set((await db.query(
          `SELECT DISTINCT n.qq_id AS id FROM (${CELL_CLAIMS('x.candidate_id = $1', '$2')}) n JOIN app.candidate_cell k ON k.candidate_id = $1 AND k.qq_id = n.qq_id WHERE n.serial_number <> ALL (k.claims_known)`,
          [d.id, min]
        )).rows.map((r) => r.id));
        for (const c of cells) {
          c.facts = facts.get(c.id);
          const state = stateOf(c.facts, d);
          // Where it was saved beside claims, any other one is news.
          c.now = !PICKABLE.has(state) ? state : state === 'part_claimed' && joined.has(c.id) ? 'part_claimed' : null;
        }
        checked += cells.length;
        await refreshLand(db, d.id, cells, d);
        const changed = cells.filter((c) => c.now !== c.conflict);
        if (changed.length > 0) {
          await db.query(
            `UPDATE app.candidate_cell x SET conflict = n.now, conflict_since = CASE WHEN n.now IS NULL THEN NULL ELSE now() END
               FROM unnest($2::text[], $3::text[]) AS n (id, now) WHERE x.candidate_id = $1 AND x.qq_id = n.id`,
            [d.id, changed.map((c) => c.id), changed.map((c) => c.now)]
          );
        }
        if (cells.some((c) => c.now)) inConflict += 1;
        const fresh = changed.filter((c) => c.now !== null && !(c.conflict === 'claimed' && c.now === 'part_claimed'));
        // A rejected candidate is marked, but is no longer news.
        if (fresh.length === 0 || d.status === 'Rejected') continue;
        await db.query(
          `INSERT INTO app.alert (kind, sync_run_id, candidate_id, n, detail, geo_state)
           SELECT 'candidate_conflict', $2, d.id, $3, jsonb_build_object('name', d.name, 'status', d.status, 'commodity', $4::text, 'cells', $5::int,
                    'claimed', $6::int, 'closed', $7::int, 'claims', $8::jsonb, 'partClaimed', $9::int,
                    'lon', round(ST_X(ST_PointOnSurface(d.geom))::numeric, 4), 'lat', round(ST_Y(ST_PointOnSurface(d.geom))::numeric, 4)),
                  (SELECT left(min(q.plss_id), 2) FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) WHERE x.candidate_id = d.id)
             FROM app.candidate d WHERE d.id = $1`,
          [d.id, runId, fresh.length, d.commodity, cells.length, fresh.filter((c) => c.now === 'claimed').length, fresh.filter((c) => c.now === 'closed').length,
            JSON.stringify((
              await db.query(
                `SELECT c.serial_number AS serial, c.claim_name AS name, ${HOLDER_NAME('$4')} AS holder, coalesce(o.is_inferred, false) AS inferred
                   FROM claims.claim c ${HOLDER}
                  WHERE c.serial_number IN (${CLAIMS_ON('x.candidate_id = $1 AND x.qq_id = ANY ($3)', '$2')})
                  ORDER BY c.blm_created DESC NULLS LAST, c.serial_number LIMIT 5`,
                [d.id, min, fresh.map((c) => c.id), masked]
              )
            ).rows), fresh.filter((c) => c.now === 'part_claimed').length]
        );
        raised += 1;
      }
      const result = {
        read: checked, new: raised,
        message: candidates.length === 0 ? 'No candidate is saved yet.'
          : plural(candidates.length, 'candidate') + ' checked, ' + plural(checked, 'cell') + '. ' +
            (inConflict === 0 ? 'None overlaps a claim or closed ground, or has a new claim beside it.' : inConflict + (inConflict === 1 ? ' overlaps' : ' overlap') + ' a claim or closed ground, or got a new claim in a quarter section.') +
            ' ' + plural(raised, 'alert') + ' raised.',
        warnings: candidates.length === 0 ? [] : await staleInputs(db, LAND_INPUTS),
      };
      await finish(result);
      return result;
    });
  });
}

module.exports = { syncCandidates };
