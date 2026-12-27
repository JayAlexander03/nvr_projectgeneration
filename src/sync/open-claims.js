// Copies BLM's active claims into claims.claim and records what changed since
// the last sync in claims.claim_event.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting, today } = require('./run');

const SOURCE = 'blm_claims_open';
const FIELDS = [
  'OBJECTID', 'CSE_NR', 'LEG_CSE_NR', 'CSE_NAME', 'BLM_PROD', 'CSE_DISP', 'CSE_META',
  'RCRD_ACRS', 'Created', 'Modified',
];
const SERIAL = /^[A-Z0-9]+$/;
const RECHECK_BATCH = 200;
// Share of listed records that may disappear while the layer is being read.
// Ordinary edits touch a handful; more means the source is being rebuilt.
const MAX_VANISHED_SHARE = 0.005;

// 'LODE CLAIM - NATIONAL PARK' -> 'lode'. The full text is kept in blm_product.
function claimType(product) {
  const match = /^\s*(lode|placer|mill site|tunnel site)\b/i.exec(product || '');
  return match ? match[1].toLowerCase() : null;
}

const clean = (value) => {
  const text = String(value ?? '').replaceAll('\u0000', '').trim();
  return text === '' ? null : text;
};

function toRow(feature) {
  const p = feature.properties;
  return {
    object_id: p.OBJECTID ?? 0,
    serial_number: clean(p.CSE_NR),
    legacy_serial: clean(p.LEG_CSE_NR),
    claim_name: clean(p.CSE_NAME),
    claim_type: claimType(p.BLM_PROD),
    blm_product: clean(p.BLM_PROD),
    disposition: clean(p.CSE_DISP) || 'Unknown',
    acres: p.RCRD_ACRS,
    land_description: clean(p.CSE_META),
    created_ms: p.Created,
    modified_ms: p.Modified,
    geometry: feature.geometry,
  };
}

async function createStage(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.stage');
  await db.query(
    `CREATE TEMP TABLE stage (
       serial_number text PRIMARY KEY, object_id bigint NOT NULL, legacy_serial text, claim_name text, claim_type text,
       blm_product text, disposition text, acres numeric, land_description text,
       blm_created timestamptz, blm_modified timestamptz,
       geom geometry(MultiPolygon, 4326), geo_state char(2), geo_state_basis text)`
  );
}

// Newest edit first, then highest object id: the same winner in any page order.
const isNewer = (a, b) =>
  (a.modified_ms ?? -Infinity) === (b.modified_ms ?? -Infinity)
    ? a.object_id > b.object_id
    : (a.modified_ms ?? -Infinity) > (b.modified_ms ?? -Infinity);

// Adds rows to the stage. A serial number seen twice keeps its latest version.
async function stageRows(db, rows) {
  const latest = new Map();
  for (const row of rows) {
    const seen = latest.get(row.serial_number);
    if (!seen || isNewer(row, seen)) latest.set(row.serial_number, row);
  }
  if (latest.size === 0) return;
  await db.query(
    `INSERT INTO stage (serial_number, object_id, legacy_serial, claim_name, claim_type, blm_product,
                        disposition, acres, land_description, blm_created, blm_modified, geom)
     SELECT serial_number, object_id, legacy_serial, claim_name, claim_type, blm_product,
            disposition, acres, land_description,
            to_timestamp(created_ms / 1000.0), to_timestamp(modified_ms / 1000.0),
            CASE WHEN ST_IsEmpty(shape) THEN NULL ELSE shape END
       FROM (SELECT t.*, ST_Multi(ST_CollectionExtract(ST_MakeValid(
                      ST_GeomFromGeoJSON(NULLIF(geometry, 'null'::jsonb))), 3)) AS shape
               FROM jsonb_to_recordset($1::jsonb) AS t (
                      serial_number text, object_id bigint, legacy_serial text, claim_name text,
                      claim_type text, blm_product text, disposition text, acres numeric, land_description text,
                      created_ms numeric, modified_ms numeric, geometry jsonb)) AS shaped
     ON CONFLICT (serial_number) DO UPDATE
        SET object_id = EXCLUDED.object_id, legacy_serial = EXCLUDED.legacy_serial,
            claim_name = EXCLUDED.claim_name, claim_type = EXCLUDED.claim_type,
            blm_product = EXCLUDED.blm_product,
            disposition = EXCLUDED.disposition, acres = EXCLUDED.acres,
            land_description = EXCLUDED.land_description, blm_created = EXCLUDED.blm_created,
            blm_modified = EXCLUDED.blm_modified, geom = EXCLUDED.geom
      WHERE (coalesce(EXCLUDED.blm_modified, '-infinity'), EXCLUDED.object_id)
          > (coalesce(stage.blm_modified, '-infinity'), stage.object_id)`,
    [JSON.stringify([...latest.values()])]
  );
}

// State from the shape; failing that, from the land description, then from the
// serial number, whose prefix is the BLM office and not always the state.
async function assignStates(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.state_part');
  await db.query(
    'CREATE TEMP TABLE state_part AS SELECT code, ST_Subdivide(geom, 128) AS geom FROM land.state'
  );
  await db.query('CREATE INDEX ON state_part USING gist (geom)');
  await db.query('ANALYZE state_part');
  await db.query(
    `UPDATE stage s SET geo_state = p.code, geo_state_basis = 'shape'
       FROM state_part p
      WHERE s.geom IS NOT NULL AND ST_Intersects(p.geom, ST_PointOnSurface(s.geom))`
  );
  await db.query(
    `UPDATE stage s SET geo_state = st.code, geo_state_basis = 'land_description'
       FROM land.state st
      WHERE s.geo_state IS NULL AND st.code = substring(s.land_description FROM '^([A-Z]{2})( |$)')`
  );
  await db.query(
    `UPDATE stage s SET geo_state = st.code, geo_state_basis = 'serial_number'
       FROM land.state st
      WHERE s.geo_state IS NULL AND st.code = left(s.serial_number, 2)`
  );
}

const MISSING_FROM_STAGE = `
  FROM claims.claim c
 WHERE c.is_open AND NOT EXISTS (SELECT 1 FROM stage s WHERE s.serial_number = c.serial_number)`;

// A claim is only marked closed after the source, asked for it by serial
// number, no longer returns it. This protects claims whose record was
// replaced while the layer was being read. Each question also names a claim
// that was just read: if even that one is missing, the source is not answering
// properly and nothing is closed.
async function recheckMissing(db, arcgis, url) {
  const serials = (await db.query('SELECT c.serial_number' + MISSING_FROM_STAGE)).rows
    .map((r) => r.serial_number);
  if (serials.length === 0) return;
  const known = (await db.query('SELECT serial_number FROM stage LIMIT 1')).rows[0].serial_number;
  for (let i = 0; i < serials.length; i += RECHECK_BATCH) {
    const batch = serials.slice(i, i + RECHECK_BATCH);
    const reply = await arcgis.features(url, {
      where: "CSE_NR IN ('" + [known, ...batch].join("','") + "')",
      fields: FIELDS,
    });
    if (reply.partial) throw new Error('the check of missing claims was cut short by the source');
    const found = reply.features.map(toRow);
    if (!found.some((row) => row.serial_number === known)) {
      throw new Error('stopped: the source is not returning claims it just listed. Nothing was changed.');
    }
    await stageRows(db, found.filter((row) => row.serial_number !== known));
  }
}

// A claim that lost its shape at the source keeps the last one known, so its
// ground does not start to look unclaimed.
async function keepKnownShapes(db) {
  const kept = await db.query(
    `UPDATE stage s SET geom = c.geom FROM claims.claim c
      WHERE c.serial_number = s.serial_number AND s.geom IS NULL AND c.geom IS NOT NULL`
  );
  return kept.rowCount;
}

async function mergeStage(db, { runId, date, isBaseline }) {
  // detail is null when nothing the app shows has changed.
  await db.query('DROP TABLE IF EXISTS pg_temp.claim_diff');
  await db.query(
    `CREATE TEMP TABLE claim_diff AS
     SELECT s.serial_number,
            CASE WHEN c.serial_number IS NULL THEN 'new'
                 WHEN NOT c.is_open THEN 'reopened'
                 ELSE 'changed' END AS event_type,
            d.detail
       FROM stage s
       LEFT JOIN claims.claim c USING (serial_number)
       LEFT JOIN LATERAL (
              SELECT jsonb_object_agg(field, jsonb_build_object('from', was, 'to', now_is)) AS detail
                FROM (VALUES
                       ('claim_name', c.claim_name, s.claim_name),
                       ('claim_type', c.claim_type, s.claim_type),
                       ('disposition', c.disposition, s.disposition),
                       ('acres', trim_scale(c.acres)::text, trim_scale(s.acres)::text),
                       ('land_description', c.land_description, s.land_description),
                       ('shape', md5(ST_AsBinary(c.geom)), md5(ST_AsBinary(s.geom)))
                     ) AS v (field, was, now_is)
               WHERE lower(was) IS DISTINCT FROM lower(now_is)
            ) d ON c.serial_number IS NOT NULL
      WHERE c.serial_number IS NULL OR NOT c.is_open OR d.detail IS NOT NULL`
  );

  await db.query(
    `INSERT INTO claims.claim (serial_number, legacy_serial, claim_name, claim_type, blm_product,
            disposition, is_open, acres, land_description, geo_state, geo_state_basis,
            blm_created, blm_modified, first_seen, last_seen, geom)
     SELECT serial_number, legacy_serial, claim_name, claim_type, blm_product,
            disposition, true, acres, land_description, geo_state, geo_state_basis,
            blm_created, blm_modified, $1, $1, geom
       FROM stage
     ON CONFLICT (serial_number) DO UPDATE
        SET legacy_serial = EXCLUDED.legacy_serial, claim_name = EXCLUDED.claim_name,
            claim_type = EXCLUDED.claim_type, blm_product = EXCLUDED.blm_product,
            disposition = EXCLUDED.disposition, is_open = true, acres = EXCLUDED.acres,
            land_description = EXCLUDED.land_description, geo_state = EXCLUDED.geo_state,
            geo_state_basis = EXCLUDED.geo_state_basis, blm_created = EXCLUDED.blm_created,
            blm_modified = EXCLUDED.blm_modified, last_seen = EXCLUDED.last_seen,
            closed_seen = NULL, geom = EXCLUDED.geom`,
    [date]
  );
  // The first load is a baseline: its claims are not "new", so it logs no events.
  if (!isBaseline) {
    await db.query(
      `INSERT INTO claims.claim_event (serial_number, event_type, sync_run_id, detected_on, detail)
       SELECT serial_number, event_type, $1, $2, detail FROM claim_diff`,
      [runId, date]
    );
  }
  const closed = await db.query(
    `WITH gone AS (
       UPDATE claims.claim SET is_open = false, closed_seen = $2
        WHERE serial_number IN (SELECT c.serial_number ${MISSING_FROM_STAGE})
       RETURNING serial_number)
     INSERT INTO claims.claim_event (serial_number, event_type, sync_run_id, detected_on)
     SELECT serial_number, 'closed', $1, $2 FROM gone`,
    [runId, date]
  );
  const counts = (
    await db.query(
      `SELECT count(*) FILTER (WHERE event_type = 'new')::int AS new,
              count(*) FILTER (WHERE event_type = 'changed')::int AS changed,
              count(*) FILTER (WHERE event_type = 'reopened')::int AS reopened
         FROM claim_diff`
    )
  ).rows[0];
  return { ...counts, closed: closed.rowCount };
}

function syncOpenClaims(db, arcgis, { date = today(), onProgress = () => {} } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
    const states = (await db.query('SELECT count(*)::int AS n FROM land.state')).rows[0].n;
    if (states === 0) throw new Error('load the state boundaries first: npm run sync -- states');
    const openBefore = (
      await db.query('SELECT count(*)::int AS n FROM claims.claim WHERE is_open')
    ).rows[0].n;
    const isBaseline = (await db.query('SELECT NOT EXISTS (SELECT 1 FROM claims.claim) AS b')).rows[0].b;
    const maxDropPercent = Number(await getSetting(db, 'sync_drop_stop_percent'));

    const stopIfTooFew = (count) => {
      if (count < openBefore * (1 - maxDropPercent / 100)) {
        throw new Error(
          'stopped: the source has ' + count + ' active claims, more than ' + maxDropPercent +
          '% fewer than the ' + openBefore + ' already stored. Nothing was changed.'
        );
      }
    };

    await createStage(db);
    let staged = 0;
    let listed = 0;
    let unusable = 0;
    const { expected, read, vanished } = await arcgis.readLayer(source.url, {
      fields: FIELDS,
      onStart: async (count) => {
        if (count === 0) throw new Error('stopped: the source returned no claims. Nothing was changed.');
        stopIfTooFew(count);
        listed = count;
        onProgress(0, count);
        await progress(0, count);
      },
      onPage: async (features) => {
        const rows = features.map(toRow);
        const usable = rows.filter((r) => r.serial_number && SERIAL.test(r.serial_number));
        unusable += rows.length - usable.length;
        await stageRows(db, usable);
        staged += rows.length;
        onProgress(staged, listed);
        await progress(staged, listed);
      },
    });
    if (vanished.length > expected * MAX_VANISHED_SHARE) {
      throw new Error(
        'stopped: ' + vanished.length + ' of ' + expected +
        ' listed records could not be read. The source may be updating. Nothing was changed.'
      );
    }
    await db.query('ANALYZE stage');
    const distinct = (await db.query('SELECT count(*)::int AS n FROM stage')).rows[0].n;
    stopIfTooFew(distinct);

    await recheckMissing(db, arcgis, source.url);
    const keptShapes = await keepKnownShapes(db);
    await assignStates(db);
    const summary = (
      await db.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE geom IS NULL)::int AS no_shape,
                count(*) FILTER (WHERE geo_state IS NULL)::int AS no_state FROM stage`
      )
    ).rows[0];

    const warnings = [];
    if (vanished.length > 0) warnings.push(vanished.length + ' of ' + expected + ' records changed at the source during the read.');
    if (unusable > 0) warnings.push(unusable + ' records had no usable serial number and were skipped.');
    if (read - unusable > distinct) warnings.push((read - unusable - distinct) + ' records repeated a serial number.');
    if (summary.no_state > 0) warnings.push(summary.no_state + ' claims could not be given a state.');

    const result = await inTransaction(db, async () => {
      const counts = await mergeStage(db, { runId, date, isBaseline });
      const notes = [];
      if (isBaseline) notes.push('First load: no events recorded.');
      if (counts.reopened > 0) notes.push(counts.reopened + ' claims reopened.');
      if (summary.no_shape > 0) {
        const percent = ((summary.no_shape / summary.total) * 100).toFixed(1);
        notes.push(summary.no_shape.toLocaleString('en-US') + ' active claims (' + percent + '%) have no shape and cannot be mapped.');
      }
      if (keptShapes > 0) notes.push(keptShapes + ' claims lost their shape at the source; the last known one was kept.');
      const merged = {
        read,
        new: counts.new,
        changed: counts.changed,
        closed: counts.closed,
        noShape: summary.no_shape,
        message: notes.join(' '),
        warnings,
      };
      await finish(merged);
      return merged;
    });
    // Housekeeping only: the sync is already saved.
    await db.query('DROP TABLE stage').catch(() => {});
    await db.query('ANALYZE claims.claim').catch(() => {});
    return result;
  });
}

module.exports = { syncOpenClaims, claimType };
