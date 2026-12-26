-- Known deposits of the USGS: a mark on the map, and an own colour for likely open ground near one that has a
-- documented resource (owner, 26 December 2026). They never change a score.

CREATE TABLE geo.deposit (
  id           integer PRIMARY KEY,          -- the row in the file: the source gives no number of its own
  name         text NOT NULL,
  state        char(2),
  system       text,
  kind         text,
  has_resource boolean NOT NULL,             -- the source lists a resource, not only past production
  category     text NOT NULL,
  production   text,
  resources    text,
  remarks      text,
  sources      text,
  links        text,
  geom         geometry(Point, 4326) NOT NULL
);
CREATE INDEX deposit_geom_idx ON geo.deposit USING gist (geom);
COMMENT ON TABLE geo.deposit IS 'USGS Critical Mineral Deposits of the United States. Replaced as a whole. No score may read it.';

CREATE TABLE geo.deposit_mineral (
  deposit_id   integer NOT NULL REFERENCES geo.deposit (id) ON DELETE CASCADE,
  mineral_code text NOT NULL REFERENCES app.mineral (code),
  PRIMARY KEY (deposit_id, mineral_code)
);

-- Sections within nearby_km of a deposit with a resource, for every mineral, followed or not.
CREATE TABLE app.section_deposit (
  section_id   text NOT NULL,                -- no FK: the grid is replaced when it is loaded again
  mineral_code text NOT NULL REFERENCES app.mineral (code),
  deposits     integer NOT NULL,
  PRIMARY KEY (section_id, mineral_code)
);

CREATE VIEW app.section_deposit_ground AS
SELECT g.section_id, g.commodity_code, g.deposits, g.evidence, g.open, g.staked, (g.metals_doubt AND g.open_nonmetal < limits.open) AS doubtful
  FROM (SELECT (SELECT value::int FROM meta.setting WHERE key = 'ground_min_evidence') AS evidence,
               (SELECT value::int FROM meta.setting WHERE key = 'ground_min_open') AS open) AS limits
 CROSS JOIN LATERAL (
       SELECT d.section_id, c.code AS commodity_code, d.deposits, coalesce(round(m.score::numeric)::int, 0) AS evidence,
              round((CASE WHEN c.is_metal THEN l.avail_metal ELSE l.avail_nonmetal END)::numeric)::int AS open,
              round(l.avail_nonmetal::numeric)::int AS open_nonmetal, c.is_metal AND c.metals_doubt IS NOT NULL AS metals_doubt,
              coalesce(k.claims, 0) > 0 AS staked
         FROM app.section_deposit d
         JOIN app.commodity c ON c.code = d.mineral_code
         JOIN app.mineral n ON n.code = c.code AND n.holding IN ('claim', 'depends')
         JOIN app.cell_land l ON l.grid_level = 'section' AND l.cell_id = d.section_id
         LEFT JOIN app.cell_mrds m ON m.grid_level = 'section' AND m.cell_id = d.section_id AND m.commodity_code = c.code
         LEFT JOIN app.cell_staking k ON k.grid_level = 'section' AND k.cell_id = d.section_id) AS g
 WHERE g.evidence < limits.evidence AND g.open >= limits.open;
COMMENT ON VIEW app.section_deposit_ground IS 'Likely open sections near a known deposit with a resource, where the mineral records alone are too few for app.section_ground.';

CREATE TABLE app.township_deposit_ground (
  plss_id text NOT NULL,
  commodity_code text NOT NULL REFERENCES app.commodity (code) ON DELETE CASCADE,
  sections integer NOT NULL,
  doubtful integer NOT NULL,
  staked integer NOT NULL,
  PRIMARY KEY (plss_id, commodity_code)
);

-- As in 033, for both kinds of ground.
CREATE OR REPLACE FUNCTION app.rebuild_township_ground() RETURNS void LANGUAGE plpgsql AS $$
DECLARE part record;
BEGIN
  LOCK TABLE app.township_ground IN SHARE ROW EXCLUSIVE MODE; -- the map can still read
  FOR part IN SELECT * FROM (VALUES ('township_ground', 'section_ground'), ('township_deposit_ground', 'section_deposit_ground')) AS v (target, ground) LOOP
    EXECUTE format('DELETE FROM app.%I', part.target);
    EXECUTE format($q$
      INSERT INTO app.%I (plss_id, commodity_code, sections, doubtful, staked)
      SELECT x.plss_id, x.commodity_code, count(*), count(*) FILTER (WHERE x.doubtful), count(*) FILTER (WHERE x.staked)
        FROM (SELECT coalesce(t.plss_id, w.plss_id) AS plss_id, g.commodity_code, bool_or(g.doubtful) AS doubtful, bool_or(g.staked) AS staked
                FROM app.%I g
                JOIN land.section s USING (section_id)
                LEFT JOIN land.township t ON t.plss_id = s.plss_id
                LEFT JOIN LATERAL (SELECT o.plss_id FROM land.township o
                                    WHERE t.plss_id IS NULL AND ST_Intersects(o.geom, ST_PointOnSurface(s.geom)) ORDER BY o.plss_id LIMIT 1) w ON true
               GROUP BY 1, 2, md5(ST_AsBinary(s.geom))) x
       WHERE x.plss_id IS NOT NULL
       GROUP BY 1, 2 $q$, part.target, part.ground);
  END LOOP;
  UPDATE app.score_state SET changed_at = clock_timestamp(); -- the map asks for new tiles
END $$;

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
  ('usgs_deposits', 'USGS Critical Mineral Deposits of the United States', 'https://www.sciencebase.gov/catalog/item/6464de5bd34ec179a83d9e6c', 'file',
   'No use constraints. https://doi.org/10.5066/P9K1HBNT. Shown beside the scores, never inside them.');
