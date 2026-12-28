-- 060_open_ground_and_lands.sql
-- The Explorer's view of open ground and lands. Filled with the open ground itself (src/sync/targets.js, src/sync/lands.js).

-- Who manages each piece of open ground. Most have one manager, and then the shape is that of app.section_open.
CREATE TABLE app.open_manager (
    section_id  text NOT NULL,
    part        text NOT NULL,
    agency_code text NOT NULL,
    state       text NOT NULL,
    share       real NOT NULL,               -- of the piece
    geom        geometry(MultiPolygon, 4326), -- null: the whole piece
    PRIMARY KEY (section_id, part, agency_code)
);
CREATE INDEX open_manager_state_idx ON app.open_manager (state);
CREATE UNLOGGED TABLE app.open_manager_stage (LIKE app.open_manager);

-- How much of a township is likely open, in percent, and who manages most of that.
CREATE TABLE app.township_open (
    plss_id     text PRIMARY KEY,
    agency_code text NOT NULL,
    open        real NOT NULL,
    open_nm     real NOT NULL                -- without the ground closed except to metals
);

-- The areas set apart by name, each in one piece: land.designation holds them cut up. Parts of one area more than
-- about 10 km apart are rows of their own, so that each has its name on the map.
CREATE TABLE app.named_area (
    id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind    text NOT NULL,
    status  text NOT NULL CHECK (status IN ('closed', 'study', 'check', 'open')), -- 'check': may be closed; 'open': by the Rules page
    name    text,
    label   text,                            -- as written on the map
    acres   real NOT NULL,
    at      geometry(Point, 4326) NOT NULL,
    geom    geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX named_area_geom_idx ON app.named_area USING gist (geom);
CREATE INDEX named_area_at_idx ON app.named_area USING gist (at);
CREATE UNLOGGED TABLE app.named_area_stage (kind text, status text, name text, label text, acres real, at geometry(Point, 4326), geom geometry(MultiPolygon, 4326));
