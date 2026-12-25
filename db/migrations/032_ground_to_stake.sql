-- "Ground to stake" (owner, 26 December 2026): sections with strong evidence of a commodity that are also likely open.
-- Evidence is the mineral part of the score alone: recent staking names no commodity, so it is only marked beside it.

INSERT INTO meta.setting (key, value, description) VALUES
  ('ground_min_evidence', '60', 'Ground to stake: least mineral score of a section, 0 to 100. After a change run: SELECT app.rebuild_township_ground()'),
  ('ground_min_open', '50', 'Ground to stake: least share of a section that is likely open, in percent. After a change run: SELECT app.rebuild_township_ground()');

-- One row per section and commodity that passes. Both figures are judged as they are shown, in whole numbers.
CREATE VIEW app.section_ground AS
SELECT g.*, (g.metals_doubt AND g.open_nonmetal < limits.open) AS doubtful
  FROM (SELECT (SELECT value::int FROM meta.setting WHERE key = 'ground_min_evidence') AS evidence,
               (SELECT value::int FROM meta.setting WHERE key = 'ground_min_open') AS open) AS limits
 CROSS JOIN LATERAL (
       SELECT m.cell_id AS section_id, m.commodity_code, round(m.score::numeric)::int AS evidence,
              round((CASE WHEN c.is_metal THEN l.avail_metal ELSE l.avail_nonmetal END)::numeric)::int AS open,
              round(l.avail_nonmetal::numeric)::int AS open_nonmetal, c.is_metal AND c.metals_doubt IS NOT NULL AS metals_doubt,
              coalesce(k.claims, 0) > 0 AS staked
         FROM app.cell_mrds m
         JOIN app.commodity c ON c.code = m.commodity_code
         JOIN app.cell_land l ON l.grid_level = 'section' AND l.cell_id = m.cell_id
         LEFT JOIN app.cell_staking k ON k.grid_level = 'section' AND k.cell_id = m.cell_id
        WHERE m.grid_level = 'section') AS g
 WHERE g.evidence >= limits.evidence AND g.open >= limits.open;
COMMENT ON VIEW app.section_ground IS 'Sections with strong evidence of a commodity that are likely open. doubtful: open only if the commodity counts as a metal. staked: claims entered lately, here or nearby.';

-- Counted ahead for the zoomed-out map. A township has no figure of its own: good evidence in one corner and open land in another is not good ground.
CREATE TABLE app.township_ground (
  plss_id text NOT NULL,
  commodity_code text NOT NULL REFERENCES app.commodity (code) ON DELETE CASCADE,
  sections integer NOT NULL,
  doubtful integer NOT NULL,
  staked integer NOT NULL,
  PRIMARY KEY (plss_id, commodity_code)
);

CREATE FUNCTION app.rebuild_township_ground() RETURNS void LANGUAGE sql AS $$
  DELETE FROM app.township_ground;
  INSERT INTO app.township_ground (plss_id, commodity_code, sections, doubtful, staked)
  SELECT s.plss_id, g.commodity_code, count(*), count(*) FILTER (WHERE g.doubtful), count(*) FILTER (WHERE g.staked)
    FROM app.section_ground g JOIN land.section s USING (section_id) GROUP BY s.plss_id, g.commodity_code;
  UPDATE app.score_state SET changed_at = clock_timestamp(); -- the map asks for new tiles
$$;

-- Whether a commodity counts as a metal is changed in the database, so the counts follow by themselves.
CREATE FUNCTION app.commodity_ground_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.rebuild_township_ground();
  RETURN NULL;
END $$;
CREATE TRIGGER commodity_ground AFTER UPDATE OF is_metal, metals_doubt ON app.commodity
  FOR EACH STATEMENT EXECUTE FUNCTION app.commodity_ground_changed();

SELECT app.rebuild_township_ground();
