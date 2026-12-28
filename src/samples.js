// The USGS samples as the map and the report show them: each by its place, 0 to 100, among samples of its kind and method.
'use strict';

const { OTHER_CODES } = require('./sync/geochem');

const FOUND = { au: 'p.au > 0', ag: 'p.ag > 0', cu: 'p.cu > 0', ree: 'greatest(p.la, p.ce, p.y) > 0', f: 'p.f > 0' };
const PLACE = { au: 'au_rank', ag: 'ag_rank', cu: 'cu_rank', ree: 'ree_place', f: 'f_rank' };
const BLANK = { au: 'p.au_blank', ag: 'p.ag_blank', cu: 'p.cu_blank', ree: 'p.ree_blank', f: 'NULL::real' };
const CRUDE = -1; // nothing found, by a method that sees only rich samples: it has no place, but leaving it out would make the finds look common
const MEDIA = ['rock', 'soil', 'sediment'];
const NEAR_FROM = 10; // from this zoom every sample is drawn
const FAR_FROM = 3;
// The highest tenth is all that is drawn zoomed out.
const TOP = 90;

// The rows (code, place) of the sample `p`. From 50 on a sample would count as evidence, as in src/sync/targets.js: one in
// which nothing was found never does, so its place is held below that.
const PLACES = `(
  SELECT v.code, v.place FROM (VALUES ${Object.entries(FOUND).map(([code, found]) => `('${code}', CASE WHEN ${found} THEN p.${PLACE[code]} WHEN p.${PLACE[code]} IS NOT NULL THEN least(p.${PLACE[code]}, 49) WHEN ${BLANK[code]} IS NOT NULL THEN ${CRUDE} END)`).join(', ')}) AS v (code, place)
   WHERE v.place IS NOT NULL
  UNION ALL SELECT o.code, CASE WHEN o.place = 50 THEN 49 WHEN o.place IS NULL THEN ${CRUDE} ELSE o.place END
    FROM unnest(ARRAY[${OTHER_CODES.map((c) => `'${c}'`).join(', ')}], p.other_rank, p.other_blank) AS o (code, place, blank) WHERE coalesce(o.place, o.blank) IS NOT NULL)`;

// Of the samples `p` that lie within reach of `here` (SQL of a section or a point, with its `args`): how many of each kind, and the strongest. `clicked`: the sample whose
// dot was clicked goes first.
const LISTED = 8;
async function samplesNear(db, { here, args, km, clicked = null, around, near }) {
  const [far, first] = [args.length + 1, args.length + 2].map((n) => '$' + n);
  const { rows } = await db.query(
    `WITH near AS MATERIALIZED (
       SELECT p.*, ST_Distance(p.geom::geography, s.geom::geography) / 1000 AS km
         FROM ${here} s JOIN geo.sample p ON p.geom && ${around('s.geom', far + '::float8')} AND ${near('p.geom', 's.geom', far + '::float8')}
        WHERE NOT p.corner_only
     )
     SELECT x.code, p.id::int AS id, p.medium, p.collected, floor(x.place)::int AS place, p.km::float8 AS km, p.more_than AS "moreThan",
            p.au::float8, p.ag::float8, p.cu::float8, p.la::float8, p.ce::float8, p.y::float8, p.f::float8
       FROM near p CROSS JOIN LATERAL ${PLACES} x JOIN app.commodity_shown c ON c.code = x.code
      ORDER BY x.code, p.id IS DISTINCT FROM ${first}::bigint, floor(x.place) DESC, p.km, p.id`,
    [...args, km, clicked]
  );
  const samples = {};
  for (const r of rows) {
    const of = samples[r.code] ??= { total: 0, kinds: [], strongest: [] };
    let kind = of.kinds.find((k) => k.medium === r.medium);
    if (!kind) of.kinds.push(kind = { medium: r.medium, samples: 0, crude: 0, half: 0, tenth: 0, twentieth: 0 });
    of.total += 1;
    kind.samples += 1;
    if (r.place === CRUDE) kind.crude += 1;
    for (const [name, from] of [['half', 50], ['tenth', TOP], ['twentieth', 95]]) if (r.place >= from) kind[name] += 1;
    if (of.strongest.length >= LISTED) continue;
    // Of the minerals beyond these five only the place is kept.
    const elements = r.code === 'ree' ? ['la', 'ce', 'y'] : r.code in FOUND ? [r.code] : [];
    of.strongest.push({
      id: r.id, medium: r.medium, collected: r.collected, km: r.km, place: r.place, clicked: clicked !== null && r.id === Number(clicked),
      values: elements.filter((e) => r[e] !== null).map((e) => ({ element: e, ppm: r[e], more: r.moreThan.includes(e) })),
    });
  }
  for (const of of Object.values(samples)) of.kinds.sort((a, b) => MEDIA.indexOf(a.medium) - MEDIA.indexOf(b.medium));
  return samples;
}

module.exports = { PLACES, MEDIA, NEAR_FROM, FAR_FROM, TOP, samplesNear };
