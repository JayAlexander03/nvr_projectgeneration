// Copies BLM's Notices and Plans of Operations into claims.operation.
//
// The two layers have the same fields and list open cases only. A case that
// leaves its layer is kept and marked as no longer listed.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, today } = require('./run');
const { stageLayer, stopIfShrunk } = require('./stage');

const KINDS = { blm_notices: 'notice', blm_plans: 'plan' };
const FIELDS = [
  'OBJECTID', 'CSE_NR', 'LEG_CSE_NR', 'CSE_NAME', 'GEO_STATE', 'BLM_PROD', 'CSE_DISP', 'CMMDTY', 'EFF_DT', 'EXP_DT',
  'CSE_DISP_DT', 'CUST_NM_SEC', 'INT_REL_SEC', 'CSE_META', 'RCRD_ACRS', 'Created', 'Modified',
];

// SQL for a text property, empty read as missing.
const text = (name) => `nullif(trim(props->>'${name}'), '')`;
const stamp = (name) => `to_timestamp((props->>'${name}')::numeric / 1000.0)`;
const day = (name) => `(${stamp(name)} AT TIME ZONE 'UTC')::date`;
// The case number as BLM writes it: the state, then the office, then the number (NVNV106038148, WAOR105854715).
const SERIAL = text('CSE_NR');

function syncOperations(code) {
  const kind = KINDS[code];
  return (db, arcgis, { date = today(), onProgress = () => {} } = {}) => recordSync(db, code, async (source, runId, { finish, progress }) => {
    const states = (await db.query('SELECT count(*)::int AS n FROM land.state')).rows[0].n;
    if (states === 0) throw new Error('load the state boundaries first: npm run sync -- states');
    const expected = await arcgis.count(source.url);
    await stopIfShrunk(db, code, expected);
    await progress(0, expected);
    let done = 0;
    const { read } = await stageLayer(db, arcgis, {
      table: 'stage_operation', url: source.url, counted: expected, fields: FIELDS, pageSize: 200, geometryPrecision: 7,
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });
    // One row per case: the latest edit, then the highest object id.
    await db.query('DROP TABLE IF EXISTS pg_temp.operation_new');
    await db.query(
      `CREATE TEMP TABLE operation_new AS
       SELECT DISTINCT ON (serial_number) *
         FROM (SELECT ${SERIAL} AS serial_number, object_id, ${text('LEG_CSE_NR')} AS legacy_serial, ${text('CSE_NAME')} AS case_name,
                      ${text('CUST_NM_SEC')} AS operator_name, ${text('INT_REL_SEC')} AS interest, ${text('CMMDTY')} AS commodity,
                      ${text('CSE_DISP')} AS disposition, ${text('BLM_PROD')} AS blm_product, (props->>'RCRD_ACRS')::numeric AS acres,
                      ${text('CSE_META')} AS land_description, ${day('EFF_DT')} AS effective_date, ${day('EXP_DT')} AS expiry_date,
                      ${day('CSE_DISP_DT')} AS disposition_date, ${stamp('Created')} AS blm_created, ${stamp('Modified')} AS blm_modified,
                      (SELECT st.code FROM land.state st WHERE st.code = upper(${text('GEO_STATE')})) AS geo_state, geom
                 FROM stage_operation) AS read
        WHERE serial_number ~ '^[A-Z0-9]+$'
        ORDER BY serial_number, blm_modified DESC NULLS LAST, object_id DESC`
    );
    const staged = (
      await db.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE geom IS NULL)::int AS no_shape FROM operation_new')
    ).rows[0];
    if (staged.n === 0) throw new Error('stopped: no record had a case number that could be used. Nothing was changed.');

    const result = await inTransaction(db, async () => {
      const before = (await db.query('SELECT count(*)::int AS n FROM claims.operation WHERE kind = $1', [kind])).rows[0].n;
      const dropped = await db.query(
        `UPDATE claims.operation o SET is_listed = false, unlisted_seen = $2
          WHERE o.kind = $1 AND o.is_listed AND NOT EXISTS (SELECT 1 FROM operation_new s WHERE s.serial_number = o.serial_number)`,
        [kind, date]
      );
      // A shape, once known, is not lost when BLM stops sending it. Should one case number be in
      // both layers, the plan stands: a notice does not replace a plan BLM still lists.
      await db.query(
        `INSERT INTO claims.operation AS o (serial_number, kind, case_name, operator_name, commodity, disposition, effective_date,
                expiry_date, geo_state, first_seen, last_seen, geom, legacy_serial, blm_product, acres, land_description, interest,
                disposition_date, blm_created, blm_modified, is_listed, unlisted_seen)
         SELECT serial_number, $1, case_name, operator_name, commodity, disposition, effective_date, expiry_date, geo_state, $2, $2,
                geom, legacy_serial, blm_product, acres, land_description, interest, disposition_date, blm_created, blm_modified, true, NULL
           FROM operation_new
         ON CONFLICT (serial_number) DO UPDATE
            SET kind = EXCLUDED.kind, case_name = EXCLUDED.case_name, operator_name = EXCLUDED.operator_name,
                commodity = EXCLUDED.commodity, disposition = EXCLUDED.disposition, effective_date = EXCLUDED.effective_date,
                expiry_date = EXCLUDED.expiry_date, geo_state = coalesce(EXCLUDED.geo_state, o.geo_state), last_seen = EXCLUDED.last_seen,
                geom = coalesce(EXCLUDED.geom, o.geom), legacy_serial = EXCLUDED.legacy_serial, blm_product = EXCLUDED.blm_product,
                acres = EXCLUDED.acres, land_description = EXCLUDED.land_description, interest = EXCLUDED.interest,
                disposition_date = EXCLUDED.disposition_date, blm_created = EXCLUDED.blm_created, blm_modified = EXCLUDED.blm_modified,
                is_listed = true, unlisted_seen = NULL
          WHERE o.kind = EXCLUDED.kind OR EXCLUDED.kind = 'plan' OR NOT o.is_listed`,
        [kind, date]
      );
      await db.query(
        `UPDATE claims.operation o SET plss_id = found.plss_id
           FROM (SELECT o.serial_number,
                        (SELECT t.plss_id FROM land.township t
                          WHERE ST_Intersects(t.geom, ST_PointOnSurface(o.geom)) ORDER BY t.plss_id LIMIT 1) AS plss_id
                   FROM claims.operation o WHERE o.kind = $1 AND o.geom IS NOT NULL) AS found
          WHERE found.serial_number = o.serial_number AND found.plss_id IS DISTINCT FROM o.plss_id`,
        [kind]
      );
      const after = (await db.query('SELECT count(*)::int AS n FROM claims.operation WHERE kind = $1', [kind])).rows[0].n;
      const notes = [];
      if (dropped.rowCount > 0) notes.push(dropped.rowCount + ' no longer listed by BLM and kept here.');
      const warnings = [];
      if (read > staged.n) warnings.push((read - staged.n) + ' records repeated a case number or had none that could be used.');
      const merged = {
        read, new: after - before, closed: dropped.rowCount, noShape: staged.no_shape, message: notes.join(' '), warnings,
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_operation').catch(() => {});
    await db.query('DROP TABLE operation_new').catch(() => {});
    await db.query('ANALYZE claims.operation').catch(() => {});
    return result;
  });
}

module.exports = { syncOperations };
