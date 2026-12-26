// Turning a source's GeoJSON into a stored shape.
'use strict';

// SQL repairing one polygon. Outline and holes are repaired apart and then
// subtracted: repaired together, a hole that touches the outline is filled in.
const area = (geom) => `ST_CollectionExtract(ST_MakeValid(${geom}), 3)`;
const repaired = (part) => `CASE WHEN ST_IsValid(${part}) THEN ${part} ELSE
  ST_CollectionExtract(ST_Difference(
    ${area(`ST_MakePolygon(ST_ExteriorRing(${part}))`)},
    coalesce((SELECT ST_UnaryUnion(ST_Collect(${area('ring.geom')}))
                FROM ST_DumpRings(${part}) AS ring WHERE ring.path[1] > 0),
             ST_SetSRID('POLYGON EMPTY'::geometry, 4326))), 3) END`;

// SQL giving a valid MultiPolygon, or null when there is no area. `json` is a
// jsonb expression. Parts are repaired one by one and then joined: repairing
// them together would cut a hole wherever two parts overlap.
const shapeFrom = (json) => `(
  SELECT CASE WHEN ST_IsEmpty(fixed) THEN NULL ELSE fixed END
    FROM (SELECT ST_Multi(ST_CollectionExtract(CASE WHEN ST_IsValid(raw) THEN raw ELSE (
                   SELECT ST_UnaryUnion(ST_Collect(${repaired('part.geom')})) FROM ST_Dump(raw) AS part) END, 3)) AS fixed
            FROM (SELECT ST_GeomFromGeoJSON(NULLIF(${json}, 'null'::jsonb)) AS raw) AS given) AS repaired)`;

// The same as a set of rows, one per repaired part, for shapes that are cut into
// pieces anyway. Joining the parts of a statewide area takes half a minute.
const partsFrom = (json) => `(
  SELECT ST_Multi(fixed) AS part
    FROM (SELECT ${repaired('d.geom')} AS fixed
            FROM ST_Dump(ST_GeomFromGeoJSON(NULLIF(${json}, 'null'::jsonb))) AS d) AS repaired
   WHERE NOT ST_IsEmpty(fixed))`;

// The strip within `metres` of a line, on both sides and round its ends.
const stripFrom = (metres) => (json) => `(
  SELECT CASE WHEN ST_IsEmpty(line) THEN NULL ELSE ST_Multi(ST_Buffer(line::geography, ${Number(metres)}, 16)::geometry) END
    FROM (SELECT ST_Force2D(ST_GeomFromGeoJSON(NULLIF(${json}, 'null'::jsonb))) AS line) AS given)`;

module.exports = { shapeFrom, partsFrom, stripFrom };
