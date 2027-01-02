-- 078_every_township_outlined.sql
-- BLM's file has sections of some townships but no township outline, so a candidate could not be outlined there and the far view
-- left the ground out. For four of them BLM filed the outline under the number of the next township, which so carried both the
-- land and the name of its neighbour: T47N R46E in Nevada was shown as T47N R45E.
--
-- The shares of open ground of the far view are worked out again here; the other counts by township follow with the weekly sync.

-- '47N 45E' of NV210470N0450E0, as BLM writes most of its labels.
CREATE FUNCTION land.township_label(plss text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN m IS NOT NULL THEN
               m[1]::int || (CASE m[2] WHEN '1' THEN '.25' WHEN '2' THEN '.5' WHEN '3' THEN '.75' ELSE '' END) || m[3] || ' ' ||
               m[4]::int || (CASE m[5] WHEN '1' THEN '.25' WHEN '2' THEN '.5' WHEN '3' THEN '.75' ELSE '' END) || m[6] END
      FROM (SELECT regexp_match(plss, '^[A-Z]{2}\d{2}(\d{3})([0-3])([NS])(\d{3})([0-9A-Z])([EW]).$') AS m) AS x
$$;

-- Gives every township that has sections an outline. Called after each load of the grid; a second call finds nothing to do.
-- Returns how many were added.
CREATE FUNCTION land.complete_townships() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
    added integer;
BEGIN
    UPDATE land.township SET label = land.township_label(plss_id) WHERE coalesce(label, '') = '';

    DROP TABLE IF EXISTS pg_temp.lone, pg_temp.shared;
    CREATE TEMP TABLE lone AS
        SELECT s.plss_id, min(s.state) AS state, land.township_label(s.plss_id) AS label,
               ST_Multi(ST_CollectionExtract(ST_Union(s.geom, 1e-9), 3)) AS geom
          FROM land.section s
         WHERE NOT EXISTS (SELECT 1 FROM land.township t WHERE t.plss_id = s.plss_id)
         GROUP BY s.plss_id;
    DELETE FROM lone WHERE ST_IsEmpty(geom);

    -- The outlines that lie over them. `is_same`: nearly all of both is the same ground. `is_merged`: it has the name of the missing township, not that of its own number.
    CREATE TEMP TABLE shared AS
        SELECT t.plss_id AS other, l.plss_id AS lone, t.geom, own.geom AS own,
               t.label = l.label AND t.label <> land.township_label(t.plss_id) AS is_merged,
               ST_Area(ST_Intersection(t.geom, l.geom, 1e-9)) > 0.99 * greatest(ST_Area(t.geom), ST_Area(l.geom)) AS is_same
          FROM lone l
          JOIN land.township t ON ST_Intersects(t.geom, l.geom)
          LEFT JOIN LATERAL (SELECT ST_Multi(ST_CollectionExtract(ST_Union(s.geom, 1e-9), 3)) AS geom
                               FROM land.section s WHERE s.plss_id = t.plss_id) AS own ON true
         WHERE ST_Area(ST_Intersection(t.geom, l.geom, 1e-9)) > 0.01 * ST_Area(l.geom);

    -- An outline without any section on the same ground is the same township under another number. It has the better name;
    -- the number with the sections is kept, as the rest of the app goes by it.
    UPDATE lone l SET label = t.label
      FROM shared s JOIN land.township t ON t.plss_id = s.other
     WHERE s.lone = l.plss_id AND s.own IS NULL AND s.is_same AND t.label <> '';
    DELETE FROM land.township t USING shared s WHERE s.other = t.plss_id AND s.own IS NULL AND s.is_same;

    -- Two in one outline: the number keeps the land of its own sections and gets its own name. What is left, also where
    -- BLM has no section, is of the missing one, the largest if there are two; slivers between the two are not kept.
    UPDATE lone l SET geom = ST_Multi(ST_CollectionExtract(ST_Union(l.geom, rest.geom, 1e-9), 3))
      FROM (SELECT s.lone, ST_Union(d.geom, 1e-9) AS geom
              FROM shared s
              JOIN lone l ON l.plss_id = s.lone
             CROSS JOIN LATERAL ST_Dump(ST_CollectionExtract(
                   ST_Difference(s.geom, ST_Union(s.own, (SELECT ST_Union(x.geom, 1e-9) FROM lone x), 1e-9), 1e-9), 3)) AS d
             WHERE s.is_merged AND s.own IS NOT NULL AND ST_Area(d.geom::geography) > 40000
               AND l.plss_id = (SELECT y.plss_id FROM shared z JOIN lone y ON y.plss_id = z.lone
                                 WHERE z.other = s.other AND z.is_merged ORDER BY ST_Area(y.geom) DESC, y.plss_id LIMIT 1)
               AND 2 * ST_Area(d.geom::geography) / ST_Perimeter(d.geom::geography) > 20
             GROUP BY s.lone) AS rest
     WHERE rest.lone = l.plss_id;
    UPDATE land.township t SET geom = s.own, label = land.township_label(t.plss_id)
      FROM shared s WHERE s.other = t.plss_id AND s.is_merged AND s.own IS NOT NULL;

    -- Else the other township only gives up the land of these sections, so that no ground is in two.
    UPDATE land.township t SET geom = cut.geom
      FROM (SELECT s.other, ST_Multi(ST_CollectionExtract(ST_Difference((array_agg(s.geom))[1], ST_Union(l.geom, 1e-9), 1e-9), 3)) AS geom
              FROM shared s JOIN lone l ON l.plss_id = s.lone
             GROUP BY s.other HAVING NOT bool_or(coalesce(s.is_merged, false) AND s.own IS NOT NULL)) AS cut
     WHERE cut.other = t.plss_id AND NOT ST_IsEmpty(cut.geom);

    INSERT INTO land.township (plss_id, state, label, geom) SELECT plss_id, state, label, geom FROM lone;
    GET DIAGNOSTICS added = ROW_COUNT;
    DROP TABLE lone, shared;
    RETURN added;
END
$$;

-- Two townships in Utah have no name on record.
UPDATE land.township SET label = land.township_label(plss_id) WHERE coalesce(label, '') = '';

SELECT land.complete_townships();

-- As storeLands of src/sync/lands.js does.
DELETE FROM app.township_open;
INSERT INTO app.township_open
WITH held AS (
    SELECT s.plss_id, m.agency_code, sum(o.acres * m.share) AS acres, sum(o.acres_nm * m.share) AS acres_nm
      FROM app.section_open o JOIN app.open_manager m USING (section_id, part) JOIN app.ranked_section s USING (section_id)
     WHERE s.plss_id IS NOT NULL GROUP BY 1, 2)
SELECT plss_id, (array_agg(h.agency_code ORDER BY h.acres DESC, h.agency_code))[1], least(100, 100 * sum(h.acres) / t.acres), least(100, 100 * sum(h.acres_nm) / t.acres)
  FROM held h JOIN (SELECT plss_id, ST_Area(geom::geography) / 4046.8564224 AS acres FROM land.township) t USING (plss_id)
 WHERE t.acres > 0 GROUP BY plss_id, t.acres;
UPDATE app.score_state SET changed_at = clock_timestamp(); -- the map asks for new tiles
