// Copies BLM's closed claims into claims.closed_claim, for the Falling open view of the Explorer.
//
// The layer is a rolling year: a claim leaves it about twelve months after it
// closed. Nothing is deleted here, so the history grows from the first sync on.
// A claim this app saw leave the open layer is added too, in case the closed
// layer never lists it.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, today } = require('./run');
const { stageLayer } = require('./stage');

const SOURCE = 'blm_claims_closed';
const FIELDS = ['OBJECTID', 'CSE_NR', 'LEG_CSE_NR', 'CSE_NAME', 'BLM_PROD', 'CSE_META', 'RCRD_ACRS', 'Created', 'Modified'];

// SQL for a text property, empty read as missing.
const text = (name) => `nullif(trim(props->>'${name}'), '')`;
const stamp = (name) => `to_timestamp((props->>'${name}')::numeric / 1000.0)`;
const TYPE_SQL = `lower(substring(${text('BLM_PROD')} FROM '(?i)^\\s*(lode|placer|mill site|tunnel site)\\M'))`;

// One row per serial number: the latest edit, then the highest object id.
async function readStage(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.closed_new');
  await db.query(
    `CREATE TEMP TABLE closed_new AS
     SELECT DISTINCT ON (serial_number) *, NULL::char(2) AS geo_state, NULL::text AS geo_state_basis
       FROM (SELECT ${text('CSE_NR')} AS serial_number, object_id, ${text('LEG_CSE_NR')} AS legacy_serial,
                    ${text('CSE_NAME')} AS claim_name, ${TYPE_SQL} AS claim_type, ${text('BLM_PROD')} AS blm_product,
                    (props->>'RCRD_ACRS')::numeric AS acres, ${text('CSE_META')} AS land_description,
                    ${stamp('Created')} AS blm_created, ${stamp('Modified')} AS blm_modified, geom
               FROM stage_closed) AS read
      WHERE serial_number ~ '^[A-Z0-9]+$'
      ORDER BY serial_number, blm_modified DESC NULLS LAST, object_id DESC`
  );
  await db.query('CREATE UNIQUE INDEX ON closed_new (serial_number)');
  await db.query('ANALYZE closed_new');
}

// As for active claims: from the shape, then the land description, then the
// serial number, whose prefix is the BLM office and not always the state.
async function assignStates(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.state_part');
  await db.query('CREATE TEMP TABLE state_part AS SELECT code, ST_Subdivide(geom, 128) AS geom FROM land.state');
  await db.query('CREATE INDEX ON state_part USING gist (geom)');
  await db.query('ANALYZE state_part');
  await db.query(
    `UPDATE closed_new s SET geo_state = p.code, geo_state_basis = 'shape' FROM state_part p
      WHERE s.geom IS NOT NULL AND ST_Intersects(p.geom, ST_PointOnSurface(s.geom))`
  );
  await db.query(
    `UPDATE closed_new s SET geo_state = st.code, geo_state_basis = 'land_description' FROM land.state st
      WHERE s.geo_state IS NULL AND st.code = substring(s.land_description FROM '^([A-Z]{2})( |$)')`
  );
  await db.query(
    `UPDATE closed_new s SET geo_state = st.code, geo_state_basis = 'serial_number' FROM land.state st
      WHERE s.geo_state IS NULL AND st.code = left(s.serial_number, 2)`
  );
}

// What depends on the active claims and the grid, worked out again at every sync:
// the township of each closed claim, how much of it active claims cover now, and
// the count per township. Also run on its own by tests.
async function placeClosedClaims(db) {
  await db.query(
    `UPDATE claims.closed_claim k SET plss_id = found.plss_id
       FROM (SELECT k.serial_number,
                    (SELECT t.plss_id FROM land.township t
                      WHERE ST_Intersects(t.geom, ST_PointOnSurface(k.geom)) ORDER BY t.plss_id LIMIT 1) AS plss_id
               FROM claims.closed_claim k WHERE k.geom IS NOT NULL) AS found
      WHERE found.serial_number = k.serial_number AND found.plss_id IS DISTINCT FROM k.plss_id`
  );
  // Neighbouring claims share a boundary, so the measure is area, not touching.
  // BLM maps a claim as the quarter sections it touches, so many active claims
  // have the same shape: they are joined first, or the same ground would be
  // counted once for each of them.
  await db.query(
    `UPDATE claims.closed_claim k SET open_share = found.share
       FROM (SELECT k.serial_number,
                    (SELECT least(1, coalesce(ST_Area(ST_Intersection(k.geom, ST_Union(c.geom))), 0) / ST_Area(k.geom))
                       FROM claims.claim c
                      WHERE c.is_open AND c.serial_number <> k.serial_number AND ST_Intersects(c.geom, k.geom))::real AS share
               FROM claims.closed_claim k WHERE k.geom IS NOT NULL AND ST_Area(k.geom) > 0) AS found
      WHERE found.serial_number = k.serial_number AND found.share IS DISTINCT FROM k.open_share`
  );
  await db.query('DELETE FROM claims.township_closed');
  await db.query(
    `INSERT INTO claims.township_closed (plss_id, closed_claims)
     SELECT k.plss_id, count(*) FROM claims.closed_claim k
      WHERE k.plss_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)
      GROUP BY k.plss_id`
  );
}

function syncClosedClaims(db, arcgis, { date = today(), onProgress = () => {} } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
    const states = (await db.query('SELECT count(*)::int AS n FROM land.state')).rows[0].n;
    if (states === 0) throw new Error('load the state boundaries first: npm run sync -- states');
    const expected = await arcgis.count(source.url);
    if (expected === 0) throw new Error('stopped: the source returned no claims. Nothing was changed.');
    await progress(0, expected);
    let done = 0;
    const { read } = await stageLayer(db, arcgis, {
      table: 'stage_closed', url: source.url, counted: expected, fields: FIELDS, geometryPrecision: 7,
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });
    await readStage(db);
    await assignStates(db);
    const staged = (
      await db.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE geom IS NULL)::int AS no_shape,
                             count(*) FILTER (WHERE blm_modified IS NULL)::int AS undated FROM closed_new`)
    ).rows[0];

    const result = await inTransaction(db, async () => {
      // A claim in the open layer is not closed, whatever the closed layer still lists. Its
      // stored row goes, so that a later closing is stored afresh with its own day.
      const reopened = await db.query(
        `DELETE FROM claims.closed_claim k
          WHERE EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)`
      );
      const openNow = await db.query(
        `DELETE FROM closed_new s
          WHERE EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = s.serial_number AND c.is_open)`
      );
      const before = (await db.query('SELECT count(*)::int AS n FROM claims.closed_claim')).rows[0].n;
      const dropped = await db.query(
        `UPDATE claims.closed_claim k SET is_listed = false
          WHERE k.is_listed AND NOT EXISTS (SELECT 1 FROM closed_new s WHERE s.serial_number = k.serial_number)`
      );
      // The earliest closing day seen stands. A shape, once known, is not lost. A claim this
      // app saw open cannot have closed before that day, whatever day BLM last changed it.
      // A record with no day of change is dated by this sync.
      await db.query(
        `INSERT INTO claims.closed_claim AS k (serial_number, legacy_serial, claim_name, claim_type, blm_product, acres,
                land_description, geo_state, geo_state_basis, blm_created, blm_modified, closed_about, closed_basis,
                first_seen, last_seen, is_listed, geom)
         SELECT serial_number, legacy_serial, claim_name, claim_type, blm_product, acres, land_description,
                geo_state, geo_state_basis, blm_created, blm_modified,
                coalesce(greatest((blm_modified AT TIME ZONE 'UTC')::date,
                                  (SELECT c.last_seen FROM claims.claim c WHERE c.serial_number = s.serial_number)), $1),
                CASE WHEN blm_modified IS NULL THEN 'seen' ELSE 'blm_modified' END,
                $1, $1, true, geom
           FROM closed_new s
         ON CONFLICT (serial_number) DO UPDATE
            SET legacy_serial = EXCLUDED.legacy_serial, claim_name = EXCLUDED.claim_name, claim_type = EXCLUDED.claim_type,
                blm_product = EXCLUDED.blm_product, acres = EXCLUDED.acres, land_description = EXCLUDED.land_description,
                geo_state = coalesce(EXCLUDED.geo_state, k.geo_state),
                geo_state_basis = CASE WHEN EXCLUDED.geo_state IS NULL THEN k.geo_state_basis ELSE EXCLUDED.geo_state_basis END,
                blm_created = EXCLUDED.blm_created, blm_modified = EXCLUDED.blm_modified,
                closed_basis = CASE WHEN EXCLUDED.closed_about <= k.closed_about THEN EXCLUDED.closed_basis ELSE k.closed_basis END,
                closed_about = least(k.closed_about, EXCLUDED.closed_about),
                last_seen = EXCLUDED.last_seen, is_listed = true, geom = coalesce(EXCLUDED.geom, k.geom)`,
        [date]
      );
      // Claims this app saw close which the closed layer does not list.
      const seen = await db.query(
        `INSERT INTO claims.closed_claim (serial_number, legacy_serial, claim_name, claim_type, blm_product, acres,
                land_description, geo_state, geo_state_basis, blm_created, blm_modified, closed_about, closed_basis,
                first_seen, last_seen, is_listed, geom)
         SELECT c.serial_number, c.legacy_serial, c.claim_name, c.claim_type, c.blm_product, c.acres, c.land_description,
                c.geo_state, c.geo_state_basis, c.blm_created, c.blm_modified, c.closed_seen, 'seen', $1, $1, false, c.geom
           FROM claims.claim c
          WHERE NOT c.is_open AND c.closed_seen IS NOT NULL
         ON CONFLICT (serial_number) DO NOTHING`,
        [date]
      );
      await placeClosedClaims(db);
      const after = (await db.query('SELECT count(*)::int AS n FROM claims.closed_claim')).rows[0];
      const grid = (await db.query('SELECT EXISTS (SELECT 1 FROM land.township) AS loaded')).rows[0].loaded;
      const notes = [(after.n - before).toLocaleString('en-US') + ' closed claims not stored before.'];
      if (seen.rowCount > 0) notes.push(seen.rowCount + ' of them seen to close by this app and not in BLM\'s closed list.');
      if (dropped.rowCount > 0) notes.push(dropped.rowCount.toLocaleString('en-US') + ' left BLM\'s closed list and are kept here.');
      if (openNow.rowCount > 0) notes.push(openNow.rowCount + ' in BLM\'s closed list are in its open list too and were left out.');
      if (reopened.rowCount > 0) notes.push(reopened.rowCount + ' stored as closed are open again and were removed.');
      const warnings = [];
      if (read > staged.n) warnings.push((read - staged.n) + ' records repeated a serial number or had none that could be used.');
      if (staged.undated > 0) warnings.push(staged.undated + ' records had no day of change and are dated by this sync.');
      if (!grid) warnings.push('The township grid is not loaded, so no closed claim has a township: npm run sync -- grid');
      const merged = {
        read, new: after.n - before, closed: dropped.rowCount, noShape: staged.no_shape,
        message: notes.join(' '), warnings,
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_closed').catch(() => {});
    await db.query('DROP TABLE closed_new').catch(() => {});
    await db.query('VACUUM (ANALYZE) claims.closed_claim, claims.township_closed').catch(() => {});
    return result;
  });
}

module.exports = { syncClosedClaims, placeClosedClaims };
