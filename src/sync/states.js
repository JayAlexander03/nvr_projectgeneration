// Loads state boundaries into land.state.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');

const SOURCE = 'blm_states';

function syncStates(db, arcgis) {
  return recordSync(db, SOURCE, async (source, runId, { finish }) => {
    const rows = [];
    const { expected, read } = await arcgis.readLayer(source.url, {
      fields: ['STUSPS', 'NAME'],
      pageSize: 10, // few rows, very detailed outlines
      onPage: async (features) => {
        for (const f of features) {
          rows.push({ code: f.properties.STUSPS, name: f.properties.NAME, geometry: f.geometry });
        }
      },
    });
    const codes = new Set(rows.map((r) => r.code));
    const missing = (await getSetting(db, 'states')).split(',').filter((code) => !codes.has(code));
    if (read !== expected || missing.length > 0) {
      throw new Error(
        'state boundaries are incomplete: read ' + read + ' of ' + expected +
        (missing.length > 0 ? ', missing ' + missing.join(', ') : '')
      );
    }
    await inTransaction(db, async () => {
      await db.query('DELETE FROM land.state');
      await db.query(
        `INSERT INTO land.state (code, name, geom)
         SELECT code, name,
                ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_GeomFromGeoJSON(geometry)), 3))
           FROM jsonb_to_recordset($1::jsonb) AS t (code text, name text, geometry jsonb)`,
        [JSON.stringify(rows)]
      );
      await finish({ read });
    });
    return { read };
  });
}

module.exports = { syncStates };
