-- Finding a place by its name (29 December 2026): the official names of the USGS, and one way of writing a name for every search.
-- Afterwards the next sync loads the names once; or run: npm run sync -- place-names

CREATE EXTENSION IF NOT EXISTS pg_trgm;

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('usgs_names', 'Place names (USGS GNIS)',
     'https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/',
     'file', 'Public domain. One zip per state, read once. Towns, peaks, ranges, valleys, springs and the like, for the search box only.');

-- As names are compared: small letters and figures, single spaces, no accents or points; Mt. is Mount and St. is Saint.
CREATE FUNCTION app.search_key(name text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT regexp_replace(regexp_replace(trim(regexp_replace(regexp_replace(replace(
             translate(lower(name), 'áàâäãåçéèêëíìîïñóòôöõúùûüý', 'aaaaaaceeeeiiiinooooouuuuy'), '&', ' and '),
             '[.''’‘`´]', '', 'g'), '[^a-z0-9]+', ' ', 'g')), '\mmt\M', 'mount', 'g'), '\mst\M', 'saint', 'g')
$$;
-- Several names of one thing: |first|second|
CREATE FUNCTION app.search_keys(names text[]) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT '|' || coalesce(string_agg(app.search_key(n), '|'), '') || '|' FROM unnest(names) AS n WHERE n IS NOT NULL
$$;

CREATE TABLE geo.place_name (
    id     integer PRIMARY KEY,   -- the USGS's own number
    name   text NOT NULL,
    class  text NOT NULL,         -- as the USGS spells it: Populated Place, Summit, Range ...
    state  text NOT NULL,
    county text,
    keys   text GENERATED ALWAYS AS ('|' || app.search_key(name) || '|') STORED,
    geom   geometry(Point, 4326) NOT NULL
);
CREATE INDEX place_name_keys_idx ON geo.place_name USING gin (keys gin_trgm_ops);
COMMENT ON TABLE geo.place_name IS 'For the search box only: nothing is worked out from it.';

CREATE INDEX mrds_keys_idx ON geo.mrds USING gin (app.search_keys(other_names || site_name) gin_trgm_ops);
