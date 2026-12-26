// Surface management and the designations that override it.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { stageLayer, stopIfShrunk, stopIfShapesLost, coveredStates, sqlList } = require('./stage');

// Polygons are cut into pieces of at most this many corners, so that tests
// against one section do not have to read a whole state.
const MAX_CORNERS = 256;

function syncSurface(db, arcgis, { onProgress = () => {} } = {}) {
  return recordSync(db, 'blm_sma', async (source, runId, { finish, progress }) => {
    // This layer names the BLM office, and Oregon's also covers Washington.
    const offices = (await coveredStates(db)).filter((s) => s !== 'WA');
    const where = 'ADMIN_ST IN ' + sqlList(offices);
    const expected = await arcgis.count(source.url, where);
    await stopIfShrunk(db, source.code, expected);
    await progress(0, expected);
    let done = 0;
    const { read, noShape, simplified } = await stageLayer(db, arcgis, {
      table: 'stage_surface', url: source.url, counted: expected, parts: [where], geometryPrecision: 7,
      pageSize: 2, // single polygons reach 30 MB
      asParts: true,
      fallbackOffset: 0.00001, // about 1 metre
      fields: ['ADMIN_ST', 'ADMIN_AGENCY_CODE'],
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });
    await stopIfShapesLost(db, source.code, noShape);
    const found = new Set((await db.query("SELECT DISTINCT props->>'ADMIN_ST' AS s FROM stage_surface")).rows.map((r) => r.s));
    const absent = offices.filter((s) => !found.has(s));
    if (absent.length > 0) throw new Error('stopped: the source has nothing for ' + absent.join(', ') + '. Nothing was changed.');
    const result = await inTransaction(db, async () => {
      // Deleted, not truncated: the map goes on reading the old rows until the
      // new ones are saved. Truncating would make it wait for the whole load.
      await db.query('DELETE FROM land.surface');
      const pieces = await db.query(
        `INSERT INTO land.surface (agency_code, admin_state, land_class, geom)
         SELECT agency, admin, CASE WHEN agency IN ('BLM', 'USFS') THEN 'open'
                                    WHEN agency = 'PVT' THEN 'private' ELSE 'excluded' END,
                ST_Multi(piece)
           FROM (SELECT coalesce(nullif(trim(props->>'ADMIN_AGENCY_CODE'), ''), 'UND') AS agency,
                        props->>'ADMIN_ST' AS admin, ST_Subdivide(geom, ${MAX_CORNERS}) AS piece
                   FROM stage_surface WHERE geom IS NOT NULL) AS cut
          WHERE ST_Dimension(piece) = 2`
      );
      const merged = {
        read, noShape,
        message: 'Cut into ' + pieces.rowCount.toLocaleString('en-US') + ' pieces.' +
          (simplified > 0 ? ' Too large for BLM to send in full detail, simplified by up to 1 m: ' + simplified + '.' : ''),
        warnings: noShape > 0 ? [noShape + ' areas had no shape and were skipped.'] : [],
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_surface').catch(() => {});
    await db.query('VACUUM (ANALYZE) land.surface').catch(() => {}); // frees the rows just replaced
    return result;
  });
}

const some = (names) => names.slice(0, 5).join(', ') + (names.length > 5 ? ' and ' + (names.length - 5) + ' more' : '');

// Units that are neither a monument nor a conservation area by law.
const KNOWN_OTHER = /outstanding natural area|scenic area|forest reserve|cooperative management/i;
// Areas whose name and code do not say which kind they are.
const MONUMENTS = "'Agua Fria', 'Avi Kwa Ame', 'Baaj Nwaavjo I''tah Kukveni - Ancestral Footprints of the Grand Canyon', 'Bears Ears', " +
  "'Grand Canyon-Parashant', 'Grand Staircase-Escalante', 'Ironwood Forest', 'Jurassic', 'Sonoran Desert', 'Vermilion Cliffs'";
const CONSERVATION = "'Beaver Dam Wash', 'Beaver Dam Wash - Designated Road Area', 'Gila Box Riparian', 'John Wesley Powell', " +
  "'Las Cienegas', 'Numunaa Nobe', 'Red Cliffs', 'San Pedro Riparian'";

const notAlaska = (field) => '(' + field + " <> 'AK' OR " + field + ' IS NULL)';

// `kind` is SQL giving the designation kind from the staged properties.
const DESIGNATIONS = {
  blm_wilderness_wsa: { agency: 'BLM', where: notAlaska('ADMIN_ST'), name: 'NLCS_NAME', kind: "'wilderness'", closes: true },
  blm_wsa: { agency: 'BLM', where: notAlaska('ADMIN_ST'), name: 'NLCS_NAME', kind: "'wilderness_study_area'", closes: false },
  blm_acec: { agency: 'BLM', where: notAlaska('ADMIN_ST'), name: 'ACEC_NAME', kind: "'acec'", closes: true },
  blm_monuments_nca: {
    agency: 'BLM', where: notAlaska('STATE_ADMN'), name: 'NCA_NAME', more: ['sma_code'], closes: true,
    kind: `CASE WHEN props->>'NCA_NAME' ILIKE '%conservation area%' OR props->>'NCA_NAME' IN (${CONSERVATION}) THEN 'conservation_area'
                WHEN props->>'NCA_NAME' IN (${MONUMENTS}) THEN 'national_monument'
                WHEN props->>'sma_code' IN ('BLM_NM', 'BLM_MON') OR props->>'NCA_NAME' ILIKE '%monument%' THEN 'national_monument'
                WHEN props->>'sma_code' = 'BLM_NCA' THEN 'conservation_area'
                ELSE 'other' END`,
  },
  usfs_wilderness: { agency: 'USFS', where: '1=1', name: 'WILDERNESSNAME', kind: "'wilderness'", closes: true },
  // One monument, which the source does not name.
  sattitla: { agency: 'USFS', where: '1=1', name: 'OBJECTID', title: "'Sáttítla Highlands National Monument'", kind: "'national_monument'", closes: true, law: 'Proclamation of January 2025 (90 FR 6727)' },
};

function syncDesignation(code) {
  const d = DESIGNATIONS[code];
  return (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, code, async (source, runId, { finish, progress }) => {
    const expected = await arcgis.count(source.url, d.where);
    await stopIfShrunk(db, code, expected);
    await progress(0, expected);
    let done = 0;
    const { read, noShape } = await stageLayer(db, arcgis, {
      table: 'stage_designation', url: source.url, counted: expected, parts: [d.where], pageSize: 100, geometryPrecision: 7,
      fields: [d.name, ...(d.more || [])],
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });
    await stopIfShapesLost(db, code, noShape);
    const result = await inTransaction(db, async () => {
      const dropped = (
        await db.query(
          `SELECT DISTINCT coalesce(name, '(no name)') AS name FROM land.designation d
            WHERE source_code = $1 AND NOT EXISTS (
                  SELECT 1 FROM stage_designation s WHERE ${d.title ?? `s.props->>'${d.name}'`} IS NOT DISTINCT FROM d.name)
            ORDER BY 1`,
          [code]
        )
      ).rows.map((r) => r.name);
      const before = (
        await db.query(
          `SELECT rows_read FROM meta.sync_run
            WHERE source_code = $1 AND status IN ('ok', 'warning') ORDER BY id DESC LIMIT 1`,
          [code]
        )
      ).rows[0];
      await db.query('DELETE FROM land.designation WHERE source_code = $1', [code]);
      await db.query(
        `INSERT INTO land.designation (kind, name, agency, source_code, closes_land, law, geom)
         SELECT kind, name, $1, $2, $3, $4, ST_Multi(piece)
           FROM (SELECT ${d.kind} AS kind, ${d.title ?? `props->>'${d.name}'`} AS name, ST_Subdivide(geom, ${MAX_CORNERS}) AS piece
                   FROM stage_designation WHERE geom IS NOT NULL) AS cut
          WHERE ST_Dimension(piece) = 2`,
        [d.agency, code, d.closes, d.law ?? null]
      );
      const unsorted = (
        await db.query("SELECT DISTINCT name FROM land.designation WHERE source_code = $1 AND kind = 'other' ORDER BY 1", [code])
      ).rows.map((r) => r.name).filter((name) => !KNOWN_OTHER.test(name || ''));
      const warnings = [];
      if (noShape > 0) warnings.push(noShape + ' areas had no shape and were skipped.');
      if (dropped.length > 0) warnings.push('No longer listed: ' + some(dropped) + '.');
      else if (before && read < before.rows_read) warnings.push(before.rows_read - read + ' fewer records than in the last sync.');
      if (unsorted.length > 0) warnings.push('Kind not recognised, still closed: ' + some(unsorted) + '.');
      const merged = { read, noShape, closed: dropped.length, warnings };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_designation').catch(() => {});
    await db.query('VACUUM (ANALYZE) land.designation').catch(() => {});
    return result;
  });
}

// Areas whose name alone does not say whether they are closed: land.area_law holds what the law of each says.
// A monument or recreation area that is new in the source stays open until its law is read, and is reported.
const NEW_KINDS = "'National Monument', 'National Volcanic Monument', 'National Recreation Area', 'National Scenic Area', 'National Scenic And Research Area', 'National Scenic Recreation Area'";

function syncAreasByLaw(db, arcgis, { onProgress = () => {} } = {}) {
  const code = 'usfs_designated';
  return recordSync(db, code, async (source, runId, { finish, progress }) => {
    const laws = (await db.query('SELECT name FROM land.area_law ORDER BY 1')).rows.map((r) => "'" + r.name.replaceAll("'", "''") + "'");
    const where = "FeatClass = 'Designation' AND Mang_Name = 'USFS' AND State_Nm IN " + sqlList(await coveredStates(db)) +
      ' AND (Loc_Ds IN (' + NEW_KINDS + ') OR Unit_Nm IN (' + laws.join(', ') + '))';
    const expected = await arcgis.count(source.url, where);
    await stopIfShrunk(db, code, expected);
    await progress(0, expected);
    let done = 0;
    const { read, noShape } = await stageLayer(db, arcgis, {
      table: 'stage_area', url: source.url, counted: expected, parts: [where], pageSize: 20, geometryPrecision: 7, fields: ['Unit_Nm'],
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });
    await stopIfShapesLost(db, code, noShape);
    const result = await inTransaction(db, async () => {
      const names = async (sql) => (await db.query(sql)).rows.map((r) => r.name);
      const absent = await names("SELECT title AS name FROM land.area_law l WHERE effect <> 'open' AND NOT EXISTS (SELECT 1 FROM stage_area s WHERE s.geom IS NOT NULL AND s.props->>'Unit_Nm' = l.name) ORDER BY 1");
      const unread = await names("SELECT DISTINCT props->>'Unit_Nm' AS name FROM stage_area s WHERE NOT EXISTS (SELECT 1 FROM land.area_law l WHERE l.name = s.props->>'Unit_Nm') ORDER BY 1");
      // An area in several pieces can lose one of them and keep its name.
      const smaller = await names(`
        SELECT was.name FROM (SELECT name, sum(ST_Area(geom::geography)) AS size FROM land.designation WHERE source_code = 'usfs_designated' GROUP BY 1) was
          JOIN (SELECT l.title, sum(ST_Area(s.geom::geography)) AS size FROM stage_area s JOIN land.area_law l ON l.name = s.props->>'Unit_Nm' AND l.effect <> 'open' GROUP BY 1) now
            ON now.title = was.name AND now.size < 0.99 * was.size ORDER BY 1`);
      // A closure the source no longer holds would open land without anyone deciding so.
      if (absent.length > 0) throw new Error('stopped: the source no longer has ' + some(absent) + '. Nothing was changed.');
      await db.query('DELETE FROM land.designation WHERE source_code = $1', [code]);
      await db.query(
        `INSERT INTO land.designation (kind, name, agency, source_code, closes_land, law, plat_note, geom)
         SELECT kind, title, 'USFS', $1, effect = 'closes', law, CASE WHEN effect = 'check' THEN note END, ST_Multi(piece)
           FROM (SELECT l.*, ST_Subdivide(s.geom, ${MAX_CORNERS}) AS piece
                   FROM stage_area s JOIN land.area_law l ON l.name = s.props->>'Unit_Nm' AND l.effect <> 'open' WHERE s.geom IS NOT NULL) AS cut
          WHERE ST_Dimension(piece) = 2`,
        [code]
      );
      const warnings = [];
      if (noShape > 0) warnings.push(noShape + ' areas had no shape and were skipped.');
      if (smaller.length > 0) warnings.push('Smaller than in the last sync, so some ground opened: ' + some(smaller) + '.');
      if (unread.length > 0) warnings.push('New, and open until its law is read: ' + some(unread) + '.');
      const merged = { read, noShape, warnings };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_area').catch(() => {});
    await db.query('VACUUM (ANALYZE) land.designation').catch(() => {});
    return result;
  });
}

module.exports = { syncSurface, syncDesignation, syncAreasByLaw, DESIGNATIONS };
