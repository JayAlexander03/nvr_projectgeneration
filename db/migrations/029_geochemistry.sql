-- Phase 5: rock, sediment and soil samples of the USGS, and a figure per
-- township shown beside the prospectivity score, never inside it (owner,
-- 25 December 2026). No district, mine name or mineral record is stored here or
-- used: the figure is blind.

-- One row per sample, repeats merged. Values in parts per million. A negative
-- value means "less than this": the sample held less than the method can see.
CREATE TABLE geo.sample (
    id              bigserial PRIMARY KEY,
    sample_key      text NOT NULL UNIQUE,
    medium          text NOT NULL CHECK (medium IN ('sediment', 'soil', 'rock')),
    state           char(2),
    collected       text,
    corner_only     boolean NOT NULL DEFAULT false,   -- the position is only the corner of a map sheet
    au real, au_method text, ag real, ag_method text, cu real, cu_method text,
    la real, la_method text, ce real, ce_method text, y  real, y_method  text,
    f  real, f_method  text,
    more_than       text[] NOT NULL DEFAULT '{}',     -- elements (au, cu ...) richer than the method can measure: their value is only its top
    -- 0 to 100: the place of the value among those of the same medium and method. Null: no usable value.
    au_rank real, ag_rank real, cu_rank real, ree_rank real,
    geom            geometry(Point, 4326) NOT NULL
);
CREATE INDEX sample_geom_idx ON geo.sample USING gist (geom);

-- What the last load read, so that an unchanged source is not read and worked out again.
CREATE TABLE geo.sample_layer (
    medium          text PRIMARY KEY CHECK (medium IN ('sediment', 'soil', 'rock')),
    edited_at       timestamptz,         -- when the USGS last changed the layer
    rows_read       integer NOT NULL,
    basis           text NOT NULL        -- the states and rules the samples were worked out with
);

-- One row per township and commodity with at least one usable sediment or soil sample.
CREATE TABLE app.township_geochem (
    plss_id         text NOT NULL,       -- no FK: the grid is replaced when it is loaded again
    commodity_code  text NOT NULL REFERENCES app.commodity (code),
    sites           integer NOT NULL,    -- separate places with a usable value
    score           real CHECK (score BETWEEN 0 AND 100),   -- the average rank of its sites; null under geochem_min_sites
    top_share       real NOT NULL,       -- share of the sites in the highest tenth, percent
    PRIMARY KEY (plss_id, commodity_code)
);

INSERT INTO meta.setting (key, value) VALUES
    ('geochem_min_sites', '5'),     -- fewer sites than this in a township give no figure
    ('geochem_min_group', '100');   -- a medium and method with fewer usable values than this cannot be ranked

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('usgs_geochem', 'USGS rock, sediment and soil samples', 'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Geochem_features/FeatureServer', 'arcgis', 'CC0. Holds the old national database, NURE and their reanalyses.'),
    ('township_geochem', 'Geochemistry of each township', 'local', 'derived', 'Worked out from the USGS samples.');
