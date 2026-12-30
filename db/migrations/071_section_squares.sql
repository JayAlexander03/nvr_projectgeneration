-- Where BLM draws no section lines, one piece of the grid can be a whole township. Evidence near one end of it then counted for all of it.
-- Such pieces are cut into squares of about a mile for ranking. A square is the app's own and no legal section: land.section stays as BLM has it,
-- and claims, candidates and minerals keep to it.
CREATE TABLE app.section_square (
    section_id    text PRIMARY KEY,           -- that of the piece, '#' and the number of the square
    cut_from      text NOT NULL,              -- the piece in land.section
    plss_id       text NOT NULL,
    state         character(2) NOT NULL,
    label         text,
    is_surveyed   boolean,
    division_type text,
    share         double precision NOT NULL,  -- of the piece, by area
    geom          geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX section_square_from_idx ON app.section_square (cut_from);
CREATE INDEX section_square_township_idx ON app.section_square (plss_id);
CREATE INDEX section_square_geom_idx ON app.section_square USING gist (geom);

-- Cuts every piece of more than 1,500 acres anew; a section has about 640. Step `targets` calls it before it ranks. Not filled here: the ground
-- stored is that of the last run, by whole pieces.
CREATE FUNCTION app.cut_sections() RETURNS integer LANGUAGE sql AS $$
    DELETE FROM app.section_square;
    INSERT INTO app.section_square
    WITH big AS MATERIALIZED (
        SELECT section_id, plss_id, state, label, is_surveyed, division_type, geom, ST_XMin(geom) AS x0, ST_YMax(geom) AS y1, ST_XMax(geom) - ST_XMin(geom) AS w, ST_YMax(geom) - ST_YMin(geom) AS h
          FROM land.section WHERE ST_Area(geom::geography) > 1500 * 4046.8564224
    ), grid AS (
        SELECT *, greatest(1, round(w * 111195 * cos(radians(y1 - h / 2)) / 1609.344))::int AS across, greatest(1, round(h * 111195 / 1609.344))::int AS down FROM big
    ), cut AS (
        SELECT g.*, r, c, ST_Multi(ST_CollectionExtract(ST_Intersection(g.geom, ST_MakeEnvelope(x0 + c * w / across, y1 - (r + 1) * h / down, x0 + (c + 1) * w / across, y1 - r * h / down, 4326), 1e-9), 3)) AS part
          FROM grid g CROSS JOIN generate_series(0, down - 1) AS r CROSS JOIN generate_series(0, across - 1) AS c
    ), kept AS (
        SELECT *, ST_Area(part::geography) AS area, row_number() OVER (PARTITION BY section_id ORDER BY r, c) AS n FROM cut WHERE NOT ST_IsEmpty(part) AND ST_Area(part::geography) >= 0.5 * 4046.8564224
    )
    SELECT section_id || '#' || n, section_id, plss_id, state,
           CASE WHEN label ~ '^[0-9]*[1-9][0-9]*$' THEN 'sec. ' || ltrim(label, '0') || ' ' WHEN label IS NULL OR label ~ '^(UN)?0*$' THEN '' ELSE label || ' ' END || 'square ' || n,
           is_surveyed, division_type, area / sum(area) OVER (PARTITION BY section_id), part
      FROM kept;
    SELECT count(*)::int FROM app.section_square;
$$;

-- What is ranked: the sections, and the squares. A piece that is cut is here too, so that its id still finds it, but holds no evidence and no open ground.
CREATE VIEW app.ranked_section AS
SELECT section_id, plss_id, state, label, is_surveyed, division_type, geom, NULL::text AS cut_from, 1::double precision AS share FROM land.section
UNION ALL
SELECT section_id, plss_id, state, label, is_surveyed, division_type, geom, cut_from, share FROM app.section_square;

-- Where the ranking of a shape on a section is found: on the section, or on the square that holds the middle of the shape.
CREATE FUNCTION app.ranked_id(section text, shape geometry) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce((SELECT q.section_id FROM app.section_square q WHERE q.cut_from = section ORDER BY ST_Distance(q.geom, ST_PointOnSurface(shape)), q.section_id LIMIT 1), section)
$$;
