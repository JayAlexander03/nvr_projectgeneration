// Copies BLM's withdrawal cases and works out which of them close land.
'use strict';

const { underRules } = require('../land-rules');
const { recordSync, today } = require('./run');
const { stageLayer, stopIfShrunk, coveredStates, sqlList } = require('./stage');

const SOURCE = 'blm_withdrawals';
const AGENCY = 'BLM'; // BLM keeps the record for every agency's withdrawals

function syncWithdrawals(db, arcgis, { date = today(), onProgress = () => {} } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
    // Cases without a state are kept: they may lie in a covered one.
    const where = '(GEO_STATE IN ' + sqlList(await coveredStates(db)) + ' OR GEO_STATE IS NULL)';
    const expected = await arcgis.count(source.url, where);
    await stopIfShrunk(db, SOURCE, expected);
    await progress(0, expected);
    let done = 0;
    const { read, noShape } = await stageLayer(db, arcgis, {
      table: 'stage_withdrawal', url: source.url, counted: expected, parts: [where], pageSize: 1000,
      fields: ['CSE_NR', 'CSE_NAME', 'CSE_TYPE_NR', 'CSE_DISP', 'CSE_DISP_ACTION', 'SEG_MIN',
        'GEO_STATE', 'RCRD_ACRS', 'CSE_META'],
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });

    const odd = (
      await db.query("SELECT (count(*) - count(DISTINCT props->>'CSE_NR'))::int AS n FROM stage_withdrawal")
    ).rows[0].n;
    if (odd > 0) throw new Error('stopped: ' + odd + ' records repeat a case number or have none. Nothing was changed.');

    const result = await underRules(db, async () => {
      const known = (await db.query('SELECT count(*)::int AS n FROM land.withdrawal WHERE agency = $1', [AGENCY])).rows[0].n;
      const saved = await db.query(
        `INSERT INTO land.withdrawal AS w (agency, case_number, case_name, product_code, disposition,
                last_action, mineral_segregation, geo_state, acres, land_description,
                first_seen, last_seen, geom)
         SELECT $1, props->>'CSE_NR', props->>'CSE_NAME', props->>'CSE_TYPE_NR', props->>'CSE_DISP',
                nullif(trim(props->>'CSE_DISP_ACTION'), ''), nullif(trim(props->>'SEG_MIN'), ''),
                props->>'GEO_STATE', (props->>'RCRD_ACRS')::numeric, props->>'CSE_META', $2, $2, geom
           FROM stage_withdrawal
         ON CONFLICT (agency, case_number) DO UPDATE
            SET case_name = EXCLUDED.case_name, product_code = EXCLUDED.product_code,
                disposition = EXCLUDED.disposition, last_action = EXCLUDED.last_action,
                mineral_segregation = EXCLUDED.mineral_segregation, geo_state = EXCLUDED.geo_state,
                acres = EXCLUDED.acres, land_description = EXCLUDED.land_description,
                last_seen = EXCLUDED.last_seen, is_current = true,
                geom = coalesce(EXCLUDED.geom, w.geom),
                outline_from = CASE WHEN EXCLUDED.geom IS NULL THEN w.outline_from END
         RETURNING xmax = 0 AS inserted`,
        [AGENCY, date]
      );
      // Cases BLM has dropped are kept, marked as no longer current.
      const gone = await db.query(
        `UPDATE land.withdrawal w SET is_current = false
          WHERE w.agency = $1 AND w.is_current AND NOT EXISTS (
                SELECT 1 FROM stage_withdrawal s WHERE s.props->>'CSE_NR' = w.case_number)`,
        [AGENCY]
      );
      await db.query('SELECT land.draw_listed_outlines()'); // before the rules: some look at the size
      await db.query('SELECT land.apply_withdrawal_rules()');
      const check = (
        await db.query(
          `SELECT count(*) FILTER (WHERE effect IS NULL)::int AS undecided,
                  count(*) FILTER (WHERE effect IS DISTINCT FROM 'open' AND geom IS NULL)::int AS closing_no_shape
             FROM land.withdrawal WHERE is_current AND agency = $1`,
          [AGENCY]
        )
      ).rows[0];
      const n = (x) => x.toLocaleString('en-US');
      const warnings = [];
      if (check.undecided > 0) warnings.push(n(check.undecided) + ' cases have no rule yet, so it is not decided whether they close land.');
      if (check.closing_no_shape > 0) {
        warnings.push(n(check.closing_no_shape) + ' cases that close land, or may close it, have no shape and cannot be mapped.');
      }
      const newWordings = (
        await db.query(
          `SELECT DISTINCT upper(trim(part)) AS term
             FROM land.withdrawal, regexp_split_to_table(mineral_segregation, ',(?!\\s)') AS part
            WHERE is_current AND agency = $1 AND trim(part) <> ''
              AND NOT EXISTS (SELECT 1 FROM land.segregation_rule s WHERE s.term = upper(trim(part))) ORDER BY 1`,
          [AGENCY]
        )
      ).rows.map((r) => r.term);
      if (newWordings.length > 0) warnings.push('Segregation wordings without a rule: ' + newWordings.join('; ') + '.');
      const merged = {
        read, noShape,
        new: known === 0 ? undefined : saved.rows.filter((r) => r.inserted).length,
        closed: gone.rowCount,
        warnings,
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_withdrawal').catch(() => {});
    await db.query('ANALYZE land.withdrawal').catch(() => {});
    return result;
  });
}

module.exports = { syncWithdrawals };
