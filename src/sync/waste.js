// Mine waste: tailings, dumps, leach piles and slag from three layers of the USGS. Shown in a view of its own, never in a ranking.
// A pile drawn on two map sheets, or in two lists, is counted once. How much of each lies on likely open ground follows
// app.section_open: placeWaste runs wherever that ground is stored (storeOpen in src/sync/targets.js).
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { shapeFrom } = require('./shape');
const { coveredStates, sqlList, stopIfShrunk, stopIfShapesLost } = require('./stage');
const { unchanged } = require('./assays');
const { fromText } = require('./mine-minerals');

const RULES = 1; // raise it when a row would be read differently, and the next sync reads the source again
const SAME_WITHIN = 50; // metres between a point of a list and the outline it stands for
const ENOUGH = 5; // acres on open ground that count, however large the rest of the pile is
const NEAR = 1000; // metres to a mineral record

const say = (n) => Number(n).toLocaleString('en-US');
const text = (value) => (value === null || value === undefined ? '' : String(value)).replaceAll('\0', '').replace(/\s+/g, ' ').trim() || null;

// The group the map colours, from the name of the type. The lists write "Mine Dump" and "Mine dump".
const KINDS = [
  ['tailings', /^tailings\b/], ['dump', /^(mine dump|overburden pile|waste rock stockpile)$/], ['leach', /^leach (pile|pond)\b/], ['slag', /^slag pile$/],
  ['other', /^(ore stockpile\/storage|settling pond|evaporation pond|phosphate pond|gypsum stack|other)$/],
];
const kindOf = (type) => KINDS.find(([, is]) => is.test((type ?? '').toLowerCase()))?.[0] ?? null;

const MAP_FIELDS = ['State', 'County', 'Ftr_Type', 'Ftr_Name', 'Topo_Name', 'Topo_Date', 'Remarks'];
const ofMap = (p) => ({ type: text(p.Ftr_Type), name: text(p.Ftr_Name), state: text(p.State), county: text(p.County), map_name: text(p.Topo_Name), map_year: Number(/\d{4}/.exec(p.Topo_Date ?? '')?.[0]) || null, remarks: text(p.Remarks) });
const SOURCES = {
  waste_shapes: { layer: /^Mine waste features$/i, fields: MAP_FIELDS, read: ofMap },
  waste_points: { layer: /^USGS_Mine_Waste_Sites_\(points\)$/i, fields: MAP_FIELDS, read: ofMap },
  waste_inventory: {
    layer: /^National Mine Waste Inventory - Compiler$/i,
    fields: ['Site_Name', 'Ftr_ID', 'Ftr_Name', 'Ftr_Type', 'Commodity', 'State', 'County', 'Land_Mng', 'Mine_Name', 'Mine_Dist', 'Reclaimed', 'Superfund', 'Remarks', 'Prim_Cit', 'Sec_Cit'],
    read: (p) => {
      // "Miami-Inspiration (2)": the number points to a source in Sec_Cit, which is shown beside it only for the remarks.
      const bare = (value) => text((text(value) ?? '').replace(/\s*\(\d+(,\s*\d+)*\)/g, ''));
      const [site, name] = [bare(p.Site_Name), bare(p.Ftr_Name)];
      const commodity = bare(p.Commodity);
      return {
        type: text(p.Ftr_Type), name: [site, name && name !== site ? name : null].filter(Boolean).join(', ') || null, state: text(p.State), county: text(p.County),
        mine: bare(p.Mine_Name), district: bare(p.Mine_Dist), commodity, minerals: fromText(commodity).filter((m) => !m.whyNot).map((m) => m.mineral),
        manager: text(p.Land_Mng), reclaimed: bare(p.Reclaimed), superfund: bare(p.Superfund), remarks: text(p.Remarks), sources: [text(p.Prim_Cit), text(p.Sec_Cit)].filter(Boolean).join('; ') || null,
      };
    },
  },
};

// Which rows show a pile that another row shows better. Of two outlines the one of the newer map stays, then the larger, and the other is
// a repeat only where more than half of it lies inside: a small new outline never hides the large old one around it. Of a point and an
// outline of the same kind, the outline. Call it in a transaction.
async function markRepeats(db) {
  await db.query('UPDATE geo.mine_waste SET repeat_of = NULL WHERE repeat_of IS NOT NULL');
  const pairs = (await db.query(
    `SELECT a.id AS a, b.id AS b, shared > 0.5 * x AS a_in_b, shared > 0.5 * y AS b_in_a FROM geo.mine_waste a JOIN geo.mine_waste b ON a.id < b.id AND a.geom && b.geom AND ST_Intersects(a.geom, b.geom)
      CROSS JOIN LATERAL (SELECT ST_Area(ST_Intersection(a.geom, b.geom, 1e-9)) AS shared, ST_Area(a.geom) AS x, ST_Area(b.geom) AS y) s
      WHERE a.acres IS NOT NULL AND b.acres IS NOT NULL
        AND (shared > 0.5 * greatest(x, y) OR (shared > 0.5 * least(x, y) AND a.kind = b.kind AND (a.map_name, a.map_year) IS DISTINCT FROM (b.map_name, b.map_year)))`)).rows;
  const within = new Map(); // outline -> those it mostly lies in
  const note = (id, others) => within.set(id, [...(within.get(id) ?? []), ...others]);
  for (const p of pairs) { note(p.a, p.a_in_b ? [p.b] : []); note(p.b, p.b_in_a ? [p.a] : []); }
  const order = (await db.query('SELECT id FROM geo.mine_waste WHERE id = ANY ($1) ORDER BY map_year DESC NULLS LAST, acres DESC, id', [[...within.keys()]])).rows.map((r) => r.id);
  const kept = new Set();
  const repeats = [];
  for (const id of order) {
    const same = within.get(id).find((other) => kept.has(other));
    if (same) repeats.push([id, same]); else kept.add(id);
  }
  await db.query('UPDATE geo.mine_waste w SET repeat_of = x.same FROM unnest($1::text[], $2::text[]) AS x (id, same) WHERE w.id = x.id', [repeats.map((r) => r[0]), repeats.map((r) => r[1])]);
  await db.query(
    `UPDATE geo.mine_waste w SET repeat_of = x.same FROM (
       SELECT p.id, (SELECT coalesce(s.repeat_of, s.id) FROM geo.mine_waste s WHERE s.acres IS NOT NULL AND s.kind = p.kind AND s.geom && ST_Expand(p.geom, 0.001)
                        AND ST_DWithin(s.geom::geography, p.geom::geography, ${SAME_WITHIN}) ORDER BY ST_Distance(s.geom::geography, p.geom::geography), s.repeat_of IS NOT NULL, s.acres DESC, s.id LIMIT 1) AS same
         FROM geo.mine_waste p WHERE p.acres IS NULL) x
      WHERE w.id = x.id AND x.same IS NOT NULL`);
}

// The shape of a piece of open ground for what is not a metal. None is stored where it is that of the metals, and where there is next to
// nothing of it: then a few hundredths of an acre are left in acres_nm.
const NM = 'CASE WHEN o.geom_nm IS NOT NULL THEN o.geom_nm WHEN o.acres_nm > 0.5 * o.acres THEN o.geom END';

// How much of each pile lies on likely open ground, to metals and to the rest. `states`: only of these. Call it in a transaction.
async function placeWaste(db, states = null) {
  const sum = (part, geom) => `coalesce(sum(CASE WHEN w.acres IS NULL THEN 1 ELSE ST_Area(ST_Intersection(w.geom, ${geom}, 1e-9)::geography) / 4046.8564224 END) FILTER (WHERE o.part = '${part}' AND ST_Intersects(w.geom, ${geom})), 0)`;
  const enough = (n) => `${n} > 0 AND (acres IS NULL OR ${n} >= least(${ENOUGH}, acres / 2))`;
  const ground = (free, partly) => `CASE WHEN ${enough(free)} THEN 'free' WHEN ${enough(`(${free} + ${partly})`)} THEN 'partly' ELSE 'none' END`;
  await db.query(
    `UPDATE geo.mine_waste w SET free = x.free, partly = x.partly, free_nm = x.free_nm, partly_nm = x.partly_nm, ground = ${ground('x.free', 'x.partly').replaceAll('acres', 'w.acres')}, ground_nm = ${ground('x.free_nm', 'x.partly_nm').replaceAll('acres', 'w.acres')}
       FROM (SELECT w.id, ${sum('free', 'o.geom')} AS free, ${sum('partly', 'o.geom')} AS partly, ${sum('free', NM)} AS free_nm, ${sum('partly', NM)} AS partly_nm
               FROM geo.mine_waste w LEFT JOIN app.section_open o ON o.geom && w.geom AND ST_Intersects(o.geom, w.geom)
              WHERE $1::text[] IS NULL OR w.state = ANY ($1) GROUP BY w.id) x
      WHERE w.id = x.id`, [states]);
  // A point has no acres: the figure only said that it stands there.
  await db.query('UPDATE geo.mine_waste SET free = 0, partly = 0, free_nm = 0, partly_nm = 0 WHERE acres IS NULL AND (free > 0 OR partly > 0)');
}

// The mineral records near each pile. Call it in a transaction.
async function linkRecords(db) {
  await db.query('DELETE FROM app.waste_record');
  return (await db.query(
    `INSERT INTO app.waste_record (waste_id, dep_id, km)
     SELECT w.id, m.dep_id, ST_Distance(m.geom::geography, w.geom::geography) / 1000
       FROM geo.mine_waste w JOIN geo.mrds m ON NOT m.is_district AND m.geom && ST_Expand(w.geom, 0.0145, 0.0092) AND ST_DWithin(m.geom::geography, w.geom::geography, ${NEAR})
      WHERE w.repeat_of IS NULL`)).rowCount;
}

const syncWaste = (code) => (db, arcgis) => recordSync(db, code, async (source, runId, { finish, progress }) => {
  const { layer, fields, read } = SOURCES[code];
  const states = [...await coveredStates(db)].sort();
  const url = await arcgis.findLayer(source.url, layer);
  const edited = (await arcgis.describe(url)).editingInfo?.lastEditDate ?? null;
  const mark = edited ? [RULES, edited, states.join(',')].join(' ') : null;
  const same = mark && await unchanged(db, code, mark);
  // With the number of those without a shape, which the next read is held against.
  if (same) return { ...same, noShape: (await db.query("SELECT rows_no_shape AS n FROM meta.sync_run WHERE source_code = $1 AND status IN ('ok', 'warning') ORDER BY id DESC LIMIT 1", [code])).rows[0]?.n ?? 0 };

  const where = 'State IN ' + sqlList(states);
  const expected = await arcgis.count(url, where);
  await stopIfShrunk(db, code, expected);
  const { idField } = await arcgis.describeIds(url);
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_waste');
  await db.query('CREATE TEMP TABLE stage_waste (LIKE geo.mine_waste INCLUDING DEFAULTS)');
  await db.query('ALTER TABLE stage_waste ALTER geom DROP NOT NULL, ALTER at DROP NOT NULL');
  const unknown = new Set();
  let done = 0;
  await arcgis.readLayer(url, {
    where, fields, pageSize: 1000, geometryPrecision: 6,
    onPage: async (page) => {
      const rows = page.map(({ properties: p, geometry }) => {
        const row = read(p);
        const kind = kindOf(row.type);
        if (kind === null) unknown.add(row.type ?? 'no type given');
        return { minerals: [], ...row, id: code.replace('waste_', '') + ':' + p[idField], type: row.type ?? 'Mine waste', kind: kind ?? 'other', geometry };
      });
      await db.query(
        `INSERT INTO stage_waste (id, source_code, kind, type, name, state, county, map_name, map_year, mine, district, commodity, minerals, manager, reclaimed, superfund, remarks, sources, geom)
         SELECT id, $2, kind, type, name, state, county, map_name, map_year, mine, district, commodity, minerals, manager, reclaimed, superfund, remarks, sources,
                CASE WHEN geometry ->> 'type' = 'Point' THEN ST_Force2D(ST_GeomFromGeoJSON(geometry)) ELSE ${shapeFrom('geometry')} END
           FROM jsonb_to_recordset($1::jsonb) AS t (id text, kind text, type text, name text, state text, county text, map_name text, map_year int, mine text, district text, commodity text,
                minerals text[], manager text, reclaimed text, superfund text, remarks text, sources text, geometry jsonb)`, [JSON.stringify(rows), code]);
      done += page.length;
      await progress(done, expected);
    },
  });
  if (done < expected) throw new Error('stopped: ' + say(expected - done) + ' of ' + say(expected) + ' records could not be read. Nothing was changed.');
  await db.query('UPDATE stage_waste SET at = CASE WHEN ST_Dimension(geom) = 2 THEN ST_PointOnSurface(geom) ELSE geom END, acres = CASE WHEN ST_Dimension(geom) = 2 THEN ST_Area(geom::geography) / 4046.8564224 END WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)');
  await stopIfShapesLost(db, code, (await db.query('SELECT count(*)::int AS n FROM stage_waste WHERE at IS NULL')).rows[0].n);
  const result = await inTransaction(db, async () => {
    await db.query('DELETE FROM geo.mine_waste WHERE source_code = $1', [code]);
    const kept = (await db.query('INSERT INTO geo.mine_waste SELECT * FROM stage_waste WHERE at IS NOT NULL')).rowCount;
    if (kept === 0) throw new Error('stopped: none of the records has a place. Nothing was changed.');
    await db.query('ANALYZE geo.mine_waste');
    await markRepeats(db);
    await placeWaste(db);
    await linkRecords(db);
    if (mark) await db.query('INSERT INTO meta.release (source_code, mark) VALUES ($1, $2) ON CONFLICT (source_code) DO UPDATE SET mark = EXCLUDED.mark, loaded_at = now()', [code, mark]);
    const repeats = (await db.query('SELECT count(*)::int AS n FROM geo.mine_waste WHERE source_code = $1 AND repeat_of IS NOT NULL', [code])).rows[0].n;
    const merged = {
      read: done, noShape: done - kept,
      message: say(kept) + ' places with mine waste; ' + say(repeats) + ' repeat one on another map or list.',
      warnings: [unknown.size > 0 ? 'Kinds of waste not seen before, shown as other: ' + [...unknown].sort().join(', ') + '.' : null, done > kept ? say(done - kept) + ' records had no shape and were skipped.' : null].filter(Boolean),
    };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE stage_waste').catch(() => {});
  for (const t of ['geo.mine_waste', 'app.waste_record']) await db.query('VACUUM (ANALYZE) ' + t).catch(() => {});
  return result;
});

// After the lists of mines: which of their records lie near.
const syncWasteRecords = (db) => recordSync(db, 'waste_records', async (source, runId, { finish }) => {
  const result = await inTransaction(db, async () => {
    const links = await linkRecords(db);
    const { all, near } = (await db.query('SELECT count(*)::int AS all, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM app.waste_record r WHERE r.waste_id = w.id))::int AS near FROM geo.mine_waste w WHERE repeat_of IS NULL')).rows[0];
    const merged = { read: links, message: say(near) + ' of ' + say(all) + ' piles have a mineral record within 1 km.' };
    await finish(merged);
    return merged;
  });
  await db.query('VACUUM (ANALYZE) app.waste_record').catch(() => {});
  return result;
});

module.exports = { SOURCES: Object.keys(SOURCES), syncWaste, syncWasteRecords, placeWaste, markRepeats, linkRecords, kindOf, ENOUGH, NM };
