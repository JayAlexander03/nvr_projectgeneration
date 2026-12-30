// Who owns the minerals, where a BLM state office publishes it: CO, NM, UT, WY, MT, OR and WA.
// For NV, AZ, CA and ID it is worked out from land patents (./mineral-patents.js). Those only prove where the
// minerals are federal: everywhere else in these states must read "not mapped", never "none".
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { stageLayer, stopIfShrunk, stopIfShapesLost, sqlList } = require('./stage');
const { CASES, patentsOf, keepReserved } = require('./mineral-patents');

const MAX_CORNERS = 256;      // pieces no larger than those of land.surface
const MERGE_DEGREES = 0.1;    // neighbours of one code are joined within squares of this size
const NOISE_SQ_M = 1;
const REREAD_DAYS = 30;       // for the layers that do not say when they were last edited

const text = (field) => `trim(coalesce(props->>'${field}', ''))`;

// Utah: one column says whether all minerals are federal, others name single leasable
// minerals, and how the land came to the government is only told by the patent number.
const UT_LEASABLE = ['Oil_Gas', 'Coal', 'Oil_Shale', 'Potash_Pot', 'Sodium', 'Phosphate', 'Geo_Steam', 'Gilsonite'];
const utLeasable = `upper(concat(${UT_LEASABLE.map(text).join(', ')}))`;
const utAcquired = "'A(CQ|QC)'"; // one row says AQC
const utExchanges = "'(77266|79162|87577)'"; // land exchanges after 1988, when the law began to open such land by itself
const UTAH_CODE = `CASE
  WHEN upper(${text('ALL_MIN')}) = 'X' THEN 'ALL_MIN X' || CASE
    WHEN ${text('Patent_NR')} ~* ${utAcquired} AND ${text('Patent_NR')} ~ '\\d/\\d' THEN ' / ACQ PART'
    WHEN ${text('Patent_NR')} ~* ${utAcquired} OR ${text('Serial_NR')} ~* ${utAcquired} THEN ' / ACQ'
    WHEN ${text('Patent_NR')} ILIKE '%tribal%' THEN ' / TRIBAL'
    WHEN ${text('Unknown_')} <> '' THEN ' / UNKNOWN'
    WHEN ${text('Patent_NR')} ILIKE 'recon%' AND ${text('Patent_NR')} ~ '\\d/\\d' THEN ' / RECON PART'
    WHEN upper(${text('Patent_NR')}) IN ('RECON', 'REON') THEN
      CASE WHEN ${text('Serial_NR')} ~ ${utExchanges} THEN ' / RECON' ELSE ' / RECON OLD' END
    WHEN upper(${text('Patent_NR')}) IN ('QCD', 'WD', 'BASE LANDS') THEN ' / ' || upper(${text('Patent_NR')})
    WHEN upper(${text('Admin')}) = 'TRIBAL' THEN ' / TRIBAL SURFACE'
    ELSE '' END
  WHEN ${text('ALL_MIN')} <> '' THEN 'ALL_MIN ' || upper(${text('ALL_MIN')})
  WHEN ${text('Unknown_')} <> '' THEN 'UNKNOWN'
  WHEN ${utLeasable} LIKE '%X%' THEN 'LEASABLE X'
  WHEN ${utLeasable} <> '' THEN 'LEASABLE ' || left(${utLeasable}, 1)
  ELSE '' END`;

// Montana: two columns, for minerals the government always held (PD, public domain) and
// for those it bought back (ACQ). Three rows in four hold no hardrock minerals and are not read.
// A comment tells of land given back (Recon, once typed Rercon) and of doubt about the title.
const MT_HARDROCK = ['ALL', 'HRD', 'XCO', 'XGE', 'XGG', 'XOG', 'XSG', 'ACQ'];
const MT_OTHER = ['COG', 'COL', 'GAS', 'GEO', 'GES', 'GET', 'GEU', 'NON', 'OIL', 'O&G', 'OGE', 'OSP', 'OTH',
  'POT', 'RST', 'SOD', 'SOP', 'THR', 'URA', 'URT', 'UND', 'WATER'];
const mtList = "('" + MT_HARDROCK.join("', '") + "')";
const MT_COLUMNS = ['PD_SUBSURFACE_RIGHTS', 'ACQ_SUBSURFACE_RIGHTS'];
const MONTANA_CODE = `concat_ws(' + ',
  CASE WHEN ${text(MT_COLUMNS[0])} IN ${mtList} THEN 'PD ' || ${text(MT_COLUMNS[0])} || CASE
    WHEN ${text(MT_COLUMNS[0])} = 'ACQ' OR ${text(MT_COLUMNS[1])} IN ${mtList} THEN ''
    WHEN ${text(MT_COLUMNS[1])} = 'RST' THEN ' / ACQ RST'
    WHEN ${text('COMMENT')} ~* 'uncertain|research' THEN ' / TITLE'
    WHEN ${text('COMMENT')} ~ '\\d\\s*%' THEN ' / PART'
    WHEN ${text('COMMENT')} ~* 'rer?con' THEN ' / RECON'
    ELSE '' END END,
  CASE WHEN ${text(MT_COLUMNS[1])} IN ${mtList} THEN 'ACQ ' || ${text(MT_COLUMNS[1])} END)`;

// `code` is SQL giving the code from the staged properties; land.mineral_code says what it means.
const SOURCES = {
  minerals_co: { states: ['CO'], fields: ['SubSurRights'], code: text('SubSurRights'), pageSize: 500 },
  minerals_nm: { states: ['NM'], fields: ['minown'], code: text('minown'), pageSize: 500 },
  minerals_ut: {
    states: ['UT'], fields: ['ALL_MIN', ...UT_LEASABLE, 'Unknown_', 'Patent_NR', 'Serial_NR', 'Admin'], code: UTAH_CODE, pageSize: 1000,
  },
  minerals_wy: { states: ['WY'], fields: ['FEDMIN'], code: text('FEDMIN'), pageSize: 500 },
  minerals_mt: {
    states: ['MT'], fields: [...MT_COLUMNS, 'COMMENT'], code: MONTANA_CODE, pageSize: 2000,
    where: MT_COLUMNS.map((c) => c + ' IN ' + mtList).join(' OR '),
    known: [...MT_HARDROCK, ...MT_OTHER],
  },
  minerals_or_wa: { states: ['OR', 'WA'], fields: ['SUBSURFACE_RIGHTS'], code: text('SUBSURFACE_RIGHTS'), pageSize: 2000 },
  ...Object.fromEntries(['NV', 'AZ', 'CA', 'ID'].map((state) => ['minerals_' + state.toLowerCase(), {
    states: [state], byPatents: true, shapes: CASES, where: patentsOf(state), fields: ['LEG_CSE_NR', 'CSE_TYPE_NR', 'QLTY'], code: text('CODE'), pageSize: 500,
  }])),
};
const statesOf = (sources) => sources.flatMap((s) => s.states).sort();
const MAPPED_STATES = statesOf(Object.values(SOURCES).filter((s) => !s.byPatents));
const PATENT_STATES = statesOf(Object.values(SOURCES).filter((s) => s.byPatents));

const n = (x) => x.toLocaleString('en-US');

// When the source says it was last edited, or null.
function editedAt(layer) {
  const ms = layer.editingInfo && layer.editingInfo.lastEditDate;
  return Number.isFinite(ms) ? new Date(ms) : null;
}

// Rows that are not read cannot show a code nobody has seen, but the layer's own list of codes can.
function unknownInList(layer, source) {
  if (!source.known) return [];
  const listed = (layer.fields || []).filter((f) => source.fields.includes(f.name))
    .flatMap((f) => ((f.domain && f.domain.codedValues) || []).map((v) => String(v.code).trim()));
  return [...new Set(listed)].filter((code) => !source.known.includes(code)).sort();
}

// The last load, when its rows are still stored and the source has no newer ones.
async function stillCurrent(db, code, edited) {
  const last = (
    await db.query(
      `SELECT rows_read, rows_no_shape, layer_edited_at, loaded_at,
              loaded_at > now() - make_interval(days => $2) AS recent
         FROM land.mineral_load
        WHERE source_code = $1 AND EXISTS (SELECT 1 FROM land.mineral_estate e WHERE e.source_code = $1)`,
      [code, REREAD_DAYS]
    )
  ).rows[0];
  if (!last) return null;
  const same = edited ? last.layer_edited_at && last.layer_edited_at.getTime() === edited.getTime() : last.recent;
  return same ? last : null;
}

// A reviewed code takes effect without reading the source again.
const applyClasses = (db, code) => db.query(
  `UPDATE land.mineral_estate e SET class = rule.class
     FROM (SELECT DISTINCT s.code, coalesce(c.class, 'undetermined') AS class
             FROM land.mineral_estate s
             LEFT JOIN land.mineral_code c ON c.source_code = s.source_code AND c.code = s.code
            WHERE s.source_code = $1) AS rule
    WHERE e.source_code = $1 AND e.code = rule.code AND e.class <> rule.class`,
  [code]
);

async function codeWarnings(db, code, newInList) {
  const missing = (
    await db.query(
      `SELECT DISTINCT s.code FROM land.mineral_estate s
        WHERE s.source_code = $1
          AND NOT EXISTS (SELECT 1 FROM land.mineral_code c WHERE c.source_code = s.source_code AND c.code = s.code)
        ORDER BY 1`,
      [code]
    )
  ).rows.map((r) => r.code || '(blank)');
  const warnings = [];
  if (missing.length > 0) warnings.push('Codes without a meaning yet, read as undetermined: ' + missing.join('; ') + '.');
  if (newInList.length > 0) warnings.push('BLM lists codes that are not read yet: ' + newInList.join('; ') + '.');
  return warnings;
}

// Nearly all are slivers under 2 square metres. More of them than last time stops the load.
const skipped = (noShape) => (noShape > 0 ? ' Without a shape, or too small to draw: ' + n(noShape) + ' areas.' : '');

const day = (date) => date.toISOString().slice(0, 10);

function keepAsIs(db, code, last, edited, newInList, finish) {
  return inTransaction(db, async () => {
    const { rowCount } = await applyClasses(db, code);
    const result = {
      read: last.rows_read, noShape: last.rows_no_shape,
      message: (edited ? 'BLM has not changed this layer since ' + day(edited) : 'Last read on ' + day(last.loaded_at) +
        ', less than ' + REREAD_DAYS + ' days ago') + ', so it was not read again.' +
        (rowCount > 0 ? ' New meanings of codes were applied to ' + n(rowCount) + ' pieces.' : ''),
      warnings: await codeWarnings(db, code, newInList),
    };
    await finish(result);
    return result;
  });
}

const twiceArea = (ring) => Math.abs(ring.reduce((sum, [x, y], i) => {
  const [x2, y2] = ring[(i + 1) % ring.length];
  return sum + (x - ring[0][0]) * (y2 - ring[0][1]) - (x2 - ring[0][0]) * (y - ring[0][1]);
}, 0));

// Where a ring crosses the height `y`, from west to east.
function crossings(ring, y) {
  const xs = [];
  for (let i = 0; i < ring.length; i += 1) {
    const [[x1, y1], [x2, y2]] = [ring[i], ring[(i + 1) % ring.length]];
    if ((y1 > y) !== (y2 > y)) xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
  }
  return xs.sort((a, b) => a - b);
}

// A point well inside a ring, or null when the ring has no area.
function pointInside(ring) {
  const ys = [...new Set(ring.map((c) => c[1]))].sort((a, b) => a - b);
  let best = null;
  for (let i = Math.max(1, ys.length >> 1); i < ys.length && !best; i += 1) {
    const y = (ys[i - 1] + ys[i]) / 2;
    const xs = crossings(ring, y);
    for (let j = 0; j + 1 < xs.length; j += 2) {
      if (xs[j + 1] > xs[j] && (!best || xs[j + 1] - xs[j] > best.width)) {
        best = { width: xs[j + 1] - xs[j], point: [(xs[j] + xs[j + 1]) / 2, y] };
      }
    }
  }
  return best && best.point;
}

const holds = (ring, [x, y]) => crossings(ring, y).filter((at) => at < x).length % 2 === 1;

// BLM's server sometimes lists a hole under the wrong part of a record. Taken from that
// part it removes nothing, and the ground it should cut out counts as federal minerals:
// 3.5 million acres in one Colorado record. Such a hole goes to the smallest part around it.
function holesInPlace(geometry) {
  if (!geometry || geometry.type !== 'MultiPolygon' || geometry.coordinates.length < 2) return geometry;
  const parts = geometry.coordinates.filter((rings) => rings.length > 0)
    .map(([shell, ...holes]) => ({ shell, holes, size: twiceArea(shell), kept: [] }));
  for (const part of parts) {
    for (const hole of part.holes) {
      const spot = pointInside(hole);
      const size = twiceArea(hole);
      const around = (p) => p.size >= size && holds(p.shell, spot);
      const home = !spot || around(part) ? part
        : parts.filter(around).sort((a, b) => a.size - b.size)[0] || part;
      home.kept.push(hole);
    }
  }
  return { type: 'MultiPolygon', coordinates: parts.map((p) => [p.shell, ...p.kept]) };
}

const withHolesInPlace = (arcgis) => ({
  ...arcgis,
  readLayer: (url, options) => arcgis.readLayer(url, {
    ...options,
    onPage: (features) => options.onPage(features.map((f) => ({ ...f, geometry: holesInPlace(f.geometry) }))),
  }),
});

// Gives each staged part its code, its state and the square it is merged in. The
// place decides the state, not a column: New Mexico's layer also draws Oklahoma.
async function placeParts(db, source) {
  await db.query('DROP TABLE IF EXISTS pg_temp.mineral_state, pg_temp.stage_mineral_placed');
  await db.query(
    `CREATE TEMP TABLE mineral_state AS
     SELECT code AS state, ST_Subdivide(geom, 64) AS geom FROM land.state WHERE code IN ${sqlList(source.states)}`
  );
  await db.query('CREATE INDEX ON pg_temp.mineral_state USING gist (geom)');
  await db.query('ANALYZE pg_temp.mineral_state');
  await db.query(
    `CREATE TEMP TABLE stage_mineral_placed AS
     SELECT object_id, ${source.code} AS code, place.state,
            floor(ST_X(spot) / ${MERGE_DEGREES})::int AS col, floor(ST_Y(spot) / ${MERGE_DEGREES})::int AS line, s.geom
       FROM (SELECT *, ST_PointOnSurface(geom) AS spot FROM stage_mineral WHERE geom IS NOT NULL OFFSET 0) AS s
       LEFT JOIN LATERAL (SELECT state FROM mineral_state m WHERE ST_Intersects(m.geom, s.spot) LIMIT 1) AS place ON true`
  );
  const { rows } = await db.query(
    'SELECT DISTINCT state FROM stage_mineral_placed WHERE state IS NOT NULL'
  );
  const absent = source.states.filter((s) => !rows.some((r) => r.state === s));
  if (absent.length > 0) throw new Error('stopped: the source has nothing for ' + absent.join(', ') + '. Nothing was changed.');
  return (
    await db.query(
      `SELECT count(*)::int AS n FROM (
         SELECT object_id FROM stage_mineral_placed GROUP BY object_id HAVING count(state) = 0) AS away`
    )
  ).rows[0].n;
}

// Neighbours with the same code are joined first: many sources draw every lot.
const storeParts = (db, code) => db.query(
  `INSERT INTO land.mineral_estate (source_code, state, code, class, geom)
   SELECT $1, cut.state, cut.code, coalesce(c.class, 'undetermined'), ST_Multi(piece)
     FROM (SELECT state, code, ST_Subdivide(part, ${MAX_CORNERS}) AS piece
             FROM (SELECT state, code, (ST_Dump(ST_CollectionExtract(ST_UnaryUnion(ST_Collect(geom)), 3))).geom AS part
                     FROM stage_mineral_placed WHERE state IS NOT NULL
                    GROUP BY state, code, col, line) AS merged
            WHERE ST_Area(part::geography) >= ${NOISE_SQ_M}) AS cut
     LEFT JOIN land.mineral_code c ON c.source_code = $1 AND c.code = cut.code
    WHERE ST_Dimension(piece) = 2`,
  [code]
);

function syncMineralEstate(code) {
  const source = SOURCES[code];
  if (!source) throw new Error('no mineral ownership source called ' + code);
  const where = source.where || '1=1';
  return (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, code, async ({ url: address }, runId, { finish, progress }) => {
    const url = source.shapes || address;
    // Asked before reading: a change made meanwhile is then seen by the next sync.
    const layer = await arcgis.describe(url);
    const edited = editedAt(layer);
    const newInList = unknownInList(layer, source);
    const last = await stillCurrent(db, code, edited);
    if (last) return keepAsIs(db, code, last, edited, newInList, finish);

    const expected = await arcgis.count(url, where);
    await stopIfShrunk(db, code, expected);
    await progress(0, expected);
    let done = 0;
    const { read, noShape } = await stageLayer(db, withHolesInPlace(arcgis), {
      table: 'stage_mineral', url, counted: expected, parts: [where], fields: source.fields,
      pageSize: source.pageSize, geometryPrecision: 7, asParts: true,
      onRead: async (count) => { done += count; await progress(done, expected); onProgress(done, expected); },
    });
    await stopIfShapesLost(db, code, noShape);
    const { about = '', patents = null, sales = null } = source.byPatents ? await keepReserved(db, arcgis, { state: source.states[0], records: address, code }) : {};
    const away = await placeParts(db, source);

    const result = await inTransaction(db, async () => {
      // Deleted, not truncated: the map goes on reading the old rows until the new ones are saved.
      await db.query('DELETE FROM land.mineral_estate WHERE source_code = $1', [code]);
      const pieces = await storeParts(db, code);
      await db.query(
        `INSERT INTO land.mineral_load (source_code, loaded_at, layer_edited_at, rows_read, rows_no_shape, patents, sales)
         VALUES ($1, now(), $2, $3, $4, $5, $6)
         ON CONFLICT (source_code) DO UPDATE SET loaded_at = EXCLUDED.loaded_at, layer_edited_at = EXCLUDED.layer_edited_at,
           rows_read = EXCLUDED.rows_read, rows_no_shape = EXCLUDED.rows_no_shape,
           patents = EXCLUDED.patents, sales = EXCLUDED.sales`,
        [code, edited, read, noShape, patents, sales]
      );
      const warnings = await codeWarnings(db, code, newInList);
      const merged = {
        read, noShape, warnings,
        message: 'Joined and cut into ' + n(pieces.rowCount) + ' pieces.' + about +
          (away > 0 ? ' Outside ' + source.states.join(' and ') + ', left out: ' + n(away) + ' areas.' : '') + skipped(noShape),
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE IF EXISTS pg_temp.stage_mineral, pg_temp.stage_mineral_placed, pg_temp.mineral_state').catch(() => {});
    await db.query('VACUUM (ANALYZE) land.mineral_estate').catch(() => {}); // frees the rows just replaced
    return result;
  });
}

module.exports = { SOURCES, MAPPED_STATES, PATENT_STATES, syncMineralEstate, holesInPlace };
