-- The counts of ground to stake per township: ground the grid holds twice counts once, a section whose township is
-- not in the grid counts in the township it lies in, and two rebuilds at the same time wait for each other.
CREATE OR REPLACE FUNCTION app.rebuild_township_ground() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE app.township_ground IN SHARE ROW EXCLUSIVE MODE; -- the map can still read
  DELETE FROM app.township_ground;
  INSERT INTO app.township_ground (plss_id, commodity_code, sections, doubtful, staked)
  SELECT x.plss_id, x.commodity_code, count(*), count(*) FILTER (WHERE x.doubtful), count(*) FILTER (WHERE x.staked)
    FROM (SELECT coalesce(t.plss_id, w.plss_id) AS plss_id, g.commodity_code, bool_or(g.doubtful) AS doubtful, bool_or(g.staked) AS staked
            FROM app.section_ground g
            JOIN land.section s USING (section_id)
            LEFT JOIN land.township t ON t.plss_id = s.plss_id
            LEFT JOIN LATERAL (SELECT o.plss_id FROM land.township o
                                WHERE t.plss_id IS NULL AND ST_Intersects(o.geom, ST_PointOnSurface(s.geom)) ORDER BY o.plss_id LIMIT 1) w ON true
           GROUP BY 1, 2, md5(ST_AsBinary(s.geom))) x
   WHERE x.plss_id IS NOT NULL
   GROUP BY 1, 2;
  UPDATE app.score_state SET changed_at = clock_timestamp(); -- the map asks for new tiles
END $$;

SELECT app.rebuild_township_ground();
