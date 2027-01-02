// Loads BLM's townships and sections for the covered states.
'use strict';

const { underRules } = require('../land-rules');
const { recordSync } = require('./run');
const { stageLayer, stopIfShrunk, stopIfShapesLost, coveredStates, sqlList } = require('./stage');

const SOURCE = 'blm_plss';

function syncGrid(db, arcgis, { onProgress = () => {} } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
    const states = await coveredStates(db);
    sqlList(states); // checks the codes before they are used in a where clause
    const parts = states.map((s) => "PLSSID LIKE '" + s + "%'");
    const townships = await arcgis.findLayer(source.url, /^PLSS Township$/i);
    const sections = await arcgis.findLayer(source.url, /^PLSS Section$/i);

    const counted = { townships: 0, sections: 0 };
    for (const [i, where] of parts.entries()) {
      const t = await arcgis.count(townships, where);
      const s = await arcgis.count(sections, where);
      // The grid is loaded once, so a state missed now would stay missing.
      if (t === 0 || s === 0) throw new Error('stopped: the source has no grid for ' + states[i] + '. Nothing was changed.');
      counted.townships += t;
      counted.sections += s;
    }
    const expected = counted.townships + counted.sections;
    await stopIfShrunk(db, SOURCE, expected);
    let done = 0;
    const onRead = async (n) => { done += n; await progress(done, expected); onProgress(done, expected); };
    await progress(0, expected);

    const t = await stageLayer(db, arcgis, {
      table: 'stage_township', url: townships, counted: counted.townships, parts, pageSize: 500, geometryPrecision: 7, onRead,
      fields: ['PLSSID', 'TWNSHPLAB'],
    });
    const s = await stageLayer(db, arcgis, {
      table: 'stage_section', url: sections, counted: counted.sections, parts, geometryPrecision: 7, onRead,
      fields: ['PLSSID', 'FRSTDIVID', 'FRSTDIVTYP', 'FRSTDIVLAB', 'SURVTYPTXT'],
    });

    const read = t.read + s.read;
    const noShape = t.noShape + s.noShape;
    await stopIfShapesLost(db, SOURCE, noShape);
    const result = await underRules(db, async () => {
      // Deleted, not truncated, so the map can go on reading the old grid.
      await db.query('DELETE FROM land.section');
      await db.query('DELETE FROM land.township');
      // BLM stores some townships and sections in several pieces, up to 256 for
      // one id. They become one cell.
      await db.query(
        `INSERT INTO land.township (plss_id, state, label, geom)
         SELECT props->>'PLSSID', left(props->>'PLSSID', 2), min(props->>'TWNSHPLAB'), ${MERGED}
           FROM stage_township WHERE geom IS NOT NULL GROUP BY props->>'PLSSID'`
      );
      const section = await db.query(
        `INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom)
         SELECT id, min(plss_id), min(left(plss_id, 2)), min(label), min(type), bool_and(surveyed), ${MERGED}
           FROM (SELECT coalesce(nullif(trim(props->>'FRSTDIVID'), ''),
                                 (props->>'PLSSID') || ':' || object_id) AS id,
                        props->>'PLSSID' AS plss_id, props->>'FRSTDIVLAB' AS label,
                        nullif(props->>'FRSTDIVTYP', '') AS type,
                        coalesce(props->>'FRSTDIVTYP', '') NOT IN ('PB', 'UP', 'UN')
                          AND coalesce(props->>'SURVTYPTXT', '') NOT ILIKE 'unsurveyed%' AS surveyed,
                        geom
                   FROM stage_section WHERE geom IS NOT NULL) AS pieces
          GROUP BY id`
      );
      // BLM has sections of some townships without an outline of the township.
      await db.query('SELECT land.complete_townships()');
      const townshipCount = (await db.query('SELECT count(*)::int AS n FROM land.township')).rows[0].n;
      // Some withdrawals are drawn from the sections an order lists.
      await db.query('SELECT land.draw_listed_outlines()');
      const merged = {
        read,
        noShape,
        message: townshipCount.toLocaleString('en-US') + ' townships and ' +
          section.rowCount.toLocaleString('en-US') + ' sections.',
        warnings: noShape > 0 ? [noShape + ' records had no shape and were skipped.'] : [],
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_township, stage_section').catch(() => {});
    await db.query('VACUUM (ANALYZE) land.township, land.section').catch(() => {}); // frees the rows just replaced
    return result;
  });
}

// One piece is kept as it is; several are joined.
const MERGED = `CASE WHEN count(*) = 1 THEN (array_agg(geom))[1]
                     ELSE ST_Multi(ST_CollectionExtract(ST_UnaryUnion(ST_Collect(geom)), 3)) END`;

module.exports = { syncGrid };
