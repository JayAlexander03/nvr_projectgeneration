// Shared by the land syncs: copies a layer into a temporary table, checks it,
// and leaves the caller to replace the stored rows in one transaction.
'use strict';

const { getSetting } = require('./run');
const { shapeFrom, partsFrom } = require('./shape');

const SAFE_NAME = /^[a-z_]+$/;

// Reads `parts` (a list of where clauses, read one after another) into a
// temporary table with columns object_id, props and geom.
//
// Land layers must be complete: a missing closure would make ground look open.
// So one unreadable record is enough to stop, unlike in the claims sync.
// `counted` is what the source said it holds, asked separately.
// With `asParts`, a record becomes one row per part of its shape. `shape` gives the SQL that makes an area of the geometry.
async function stageLayer(db, arcgis, {
  table, url, counted, parts = ['1=1'], fields, pageSize, geometryPrecision, asParts = false, shape = shapeFrom, fallbackOffset, onRead = async () => {},
}) {
  if (!SAFE_NAME.test(table)) throw new Error('bad table name ' + table);
  await db.query('DROP TABLE IF EXISTS pg_temp.' + table);
  await db.query(
    'CREATE TEMP TABLE ' + table + ' (object_id bigint, props jsonb, geom geometry(MultiPolygon, 4326))'
  );
  let total = 0;
  const simplifiedIds = [];
  for (const where of parts) {
    const { idField } = await arcgis.describeIds(url);
    const { expected, read, vanished, simplified = [] } = await arcgis.readLayer(url, {
      where,
      fields: fields.includes(idField) ? fields : [idField, ...fields],
      pageSize,
      geometryPrecision,
      fallbackOffset,
      onPage: async (features) => {
        const rows = features.map((f) => ({ id: f.properties[idField], props: f.properties, geometry: f.geometry }));
        await db.query(
          `INSERT INTO ${table} (object_id, props, geom)
           SELECT id, props, ${asParts ? 'shape.part' : shape('geometry')}
             FROM jsonb_to_recordset($1::jsonb) AS t (id bigint, props jsonb, geometry jsonb)
             ${asParts ? 'LEFT JOIN LATERAL ' + partsFrom('geometry') + ' AS shape ON true' : ''}`,
          [JSON.stringify(rows).replaceAll('\\u0000', '')]
        );
        await onRead(rows.length);
      },
    });
    if (vanished.length > 0 || read !== expected) {
      throw new Error(
        'stopped: ' + (expected - read) + ' of ' + expected +
        ' listed records could not be read. Nothing was changed.'
      );
    }
    total += read;
    simplifiedIds.push(...simplified);
  }
  if (total < counted) {
    throw new Error(
      'stopped: the source listed only ' + total + ' of its ' + counted + ' records. Nothing was changed.'
    );
  }
  await db.query('ANALYZE ' + table);
  const noShape = (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE geom IS NULL`)).rows[0].n;
  return { read: total, noShape, simplified: simplifiedIds.length };
}

const lastGoodRun = async (db, sourceCode) => (
  await db.query(
    `SELECT rows_read, rows_no_shape FROM meta.sync_run
      WHERE source_code = $1 AND status IN ('ok', 'warning') ORDER BY id DESC LIMIT 1`,
    [sourceCode]
  )
).rows[0];

// For layers whose stored rows are replaced: a record that lost its shape would
// take a good stored one with it.
async function stopIfShapesLost(db, sourceCode, noShape) {
  const last = await lastGoodRun(db, sourceCode);
  if (last && noShape > (last.rows_no_shape || 0)) {
    throw new Error(
      'stopped: ' + noShape + ' records have no shape, against ' + (last.rows_no_shape || 0) +
      ' in the last sync. Nothing was changed.'
    );
  }
}

// What the owner looked up and takes over once: source -> how many records it then had. Fewer still stops again.
const accepted = new Map();
const takenOver = new Map(); // source -> the sentence for its record
const acceptFewer = (sourceCode, count) => accepted.set(sourceCode, count);
const takenOverNote = (sourceCode) => takenOver.get(sourceCode) ?? null;

// Of a run that stopped here: how many records the source has and how many it had; else null. Such a stop does not pass by itself.
function shrunkIn(message) {
  const m = /^stopped: the source has (\d+) records, more than [\d.]+% fewer than the (\d+) of the last sync\./.exec(message ?? '');
  return m ? { now: Number(m[1]), before: Number(m[2]) } : null;
}
const hasLostShapes = (message) => /^stopped: \d+ records have no shape, against \d+ in the last sync\./.test(message ?? '');

// Stops when the source lost more rows than allowed since its last good sync.
async function stopIfShrunk(db, sourceCode, count) {
  const percent = Number(await getSetting(db, 'sync_drop_stop_percent'));
  const last = await lastGoodRun(db, sourceCode);
  if (count === 0) throw new Error('stopped: the source returned no records. Nothing was changed.');
  if (last && count < last.rows_read * (1 - percent / 100)) {
    if (count >= (accepted.get(sourceCode) ?? Infinity)) {
      takenOver.set(sourceCode, 'You took over ' + count.toLocaleString('en-US') + ' records in place of ' + last.rows_read.toLocaleString('en-US') + '.');
      return;
    }
    throw new Error(
      'stopped: the source has ' + count + ' records, more than ' + percent + '% fewer than the ' +
      last.rows_read + ' of the last sync. Nothing was changed.'
    );
  }
}

const sqlList = (codes) => {
  if (!codes.every((c) => /^[A-Z]{2}$/.test(c))) throw new Error('bad state list');
  return "('" + codes.join("','") + "')";
};

async function coveredStates(db) {
  return (await getSetting(db, 'states')).split(',').map((s) => s.trim());
}

module.exports = { acceptFewer, takenOverNote, shrunkIn, hasLostShapes, stageLayer, stopIfShrunk, stopIfShapesLost, coveredStates, sqlList };
