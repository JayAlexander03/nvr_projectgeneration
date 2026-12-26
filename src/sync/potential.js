// Ground the Utah Geological Survey ranks high or moderate for an industrial mineral, from its geological maps.
// Shown beside the scores, never in them: it covers one state, and most of these minerals are leased or sold, not claimed.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { unchanged } = require('./assays');

const SOURCE = 'potential_ut';
const RULES = 1;
// Layers by name. Alunite is left out: a few points, which Utah's mine list has as well.
const LAYERS = [
  { what: 'Bentonite', mineral: 'bentonite' }, { what: 'Dolomite', mineral: 'limestone' }, { what: 'Gypsum', mineral: 'gypsum' }, { what: 'Limestone', mineral: 'limestone' },
  { what: 'Silica', mineral: 'silica' }, { what: 'Potash', mineral: 'k' }, { what: 'Phosphate', mineral: 'p' },
];
const RANKS = ['high', 'moderate'];
const RANK_FIELD = /^res_pot_rank(ing)?$/i;

const say = (n) => Number(n).toLocaleString('en-US');
const text = (value) => (value === null || value === undefined ? '' : String(value)).replaceAll('\0', '').replace(/\s+/g, ' ').trim() || null;

const syncPotential = (db, arcgis) => recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
  const service = await arcgis.describe(source.url);
  const layers = [];
  for (const layer of LAYERS) {
    const hits = (service.layers ?? []).filter((l) => new RegExp('^' + layer.what + '\\b', 'i').test(l.name) && l.geometryType !== 'esriGeometryPoint');
    if (hits.length !== 1) throw new Error('stopped: the service has ' + hits.length + ' layers called ' + layer.what + '. Nothing was changed.');
    const address = source.url + '/' + hits[0].id;
    const about = await arcgis.describe(address);
    const names = (about.fields ?? []).map((f) => f.name);
    // The same column is written in capitals in one layer and not in the next.
    const field = (pattern) => names.find((name) => pattern.test(name));
    const rank = field(RANK_FIELD);
    if (!rank) throw new Error('stopped: the layer ' + layer.what + ' has no column of ranks. Nothing was changed.');
    layers.push({ ...layer, address, rank, unit: field(/^(unit_?name|name)$/i), age: field(/^age$/i), reference: field(/^(geolref|reference)$/i), edited: about.editingInfo?.lastEditDate ?? null });
  }
  const mark = layers.every((l) => l.edited) ? RULES + ' ' + layers.map((l) => l.edited).join(' ') : null;
  const same = mark && await unchanged(db, SOURCE, mark);
  if (same) return same;

  const where = (l) => l.rank + " IN ('" + RANKS.flatMap((r) => [r, r[0].toUpperCase() + r.slice(1)]).join("','") + "')";
  for (const l of layers) l.counted = await arcgis.count(l.address, where(l));
  const expected = layers.reduce((sum, l) => sum + l.counted, 0);
  const empty = layers.filter((l) => l.counted === 0);
  if (empty.length > 0) throw new Error('stopped: no ground is ranked for ' + empty.map((l) => l.what).join(', ') + '. Nothing was changed.');
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_potential');
  await db.query('CREATE TEMP TABLE stage_potential (mineral text, what text, rank text, unit text, age text, reference text, geom geometry(MultiPolygon, 4326))');
  let read = 0;
  for (const l of layers) {
    await arcgis.readLayer(l.address, {
      where: where(l), fields: [...new Set([l.rank, l.unit, l.age, l.reference].filter(Boolean))], pageSize: 500, geometryPrecision: 6,
      onPage: async (page) => {
        const rows = page.map(({ properties: p, geometry }) => ({ rank: text(p[l.rank])?.toLowerCase(), unit: text(p[l.unit]), age: text(p[l.age]), reference: text(p[l.reference]), geometry }));
        await db.query(
          `INSERT INTO stage_potential SELECT $2, $3, rank, unit, age, reference, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(geometry), 4326)), 3))
             FROM jsonb_to_recordset($1::jsonb) AS t (rank text, unit text, age text, reference text, geometry jsonb)`,
          [JSON.stringify(rows), l.mineral, l.what]
        );
        read += page.length;
        await progress(read, expected);
      },
    });
  }
  if (read < expected) throw new Error('stopped: ' + say(expected - read) + ' of ' + say(expected) + ' areas could not be read. Nothing was changed.');
  const result = await inTransaction(db, async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM geo.potential WHERE source_code = $1', [SOURCE])).rows[0].n;
    await db.query('DELETE FROM geo.potential WHERE source_code = $1', [SOURCE]);
    const kept = (await db.query(
      `INSERT INTO geo.potential (source_code, mineral_code, what, rank, unit, age, reference, geom)
       SELECT $1, mineral, what, rank, unit, age, reference, geom FROM stage_potential WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)`, [SOURCE]
    )).rowCount;
    if (kept < before / 2 || kept === 0) throw new Error('stopped: only ' + say(kept) + ' areas were found, against ' + say(before) + ' in the last sync. Nothing was changed.');
    if (mark) await db.query('INSERT INTO meta.release (source_code, mark) VALUES ($1, $2) ON CONFLICT (source_code) DO UPDATE SET mark = EXCLUDED.mark, loaded_at = now()', [SOURCE, mark]);
    const merged = { read, noShape: read - kept, message: say(kept) + ' areas ranked high or moderate for ' + LAYERS.length + ' industrial minerals.' };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE stage_potential').catch(() => {});
  await db.query('ANALYZE geo.potential').catch(() => {});
  return result;
});

module.exports = { syncPotential };
