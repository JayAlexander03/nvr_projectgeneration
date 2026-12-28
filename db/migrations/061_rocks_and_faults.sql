-- Rock units and faults for the Geology view of the Explorer: looked at only, never ranked.

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
  ('usgs_rocks', 'Geologic map of the United States (USGS)', 'https://services.arcgis.com/v01gqwM5QqNysAAi/ArcGIS/rest/services/National_Earth_Surface_v2/FeatureServer', 'arcgis',
   'Cooperative National Geologic Map, Earth''s surface: https://doi.org/10.5066/P146VGVM. In the West it is the published map of each state, 1:500,000 to 1:1,000,000, with one list of units. Shown only, no ranking reads it.'),
  ('usgs_young_faults', 'Young faults (USGS Quaternary Fault and Fold Database)', 'https://services.arcgis.com/v01gqwM5QqNysAAi/ArcGIS/rest/services/USGS_Quaternary_Fault_and_Fold_Database/FeatureServer', 'arcgis',
   'Faults that moved in the last 2.6 million years, with their names. Shown only, no ranking reads it.');

-- The units of the national map, in the colours of the USGS. `position` puts the youngest first.
CREATE TABLE geo.rock_unit (
  code     text PRIMARY KEY,
  name     text NOT NULL,
  age      text,
  about    text,
  position text NOT NULL,
  colour   text NOT NULL CHECK (colour ~ '^#[0-9a-f]{6}$')
);

-- The same ground as the state's own map calls it: '22|Dsl' is Slaven Chert in Nevada.
CREATE TABLE geo.rock_source_unit (
  code     text PRIMARY KEY,
  label    text,
  name     text NOT NULL,
  age      text,
  about    text,
  material text
);

CREATE TABLE geo.rock_map (
  id       text PRIMARY KEY,
  citation text NOT NULL,
  url      text
);

CREATE TABLE geo.rock (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit        text NOT NULL REFERENCES geo.rock_unit (code),
  source_unit text,
  map_id      text NOT NULL REFERENCES geo.rock_map (id),
  is_doubtful boolean NOT NULL DEFAULT false,  -- the map itself doubts which unit it is
  geom        geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX rock_geom_idx ON geo.rock USING gist (geom);

-- The same for the map zoomed out: simplified, for zoom levels up to `level`. `size` is the area in square degrees.
CREATE TABLE geo.rock_far (
  level smallint NOT NULL,
  unit  text NOT NULL,
  size  real NOT NULL,
  geom  geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX rock_far_geom_idx ON geo.rock_far USING gist (geom);

CREATE TABLE geo.fault (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        text NOT NULL,                   -- as the source calls it: 'normal fault', 'thrust fault', plain 'fault' ...
  is_thrust   boolean NOT NULL,                -- thrust, reverse, detachment or low-angle: drawn heavier
  trace       text NOT NULL CHECK (trace IN ('seen', 'approximate', 'concealed')),
  is_doubtful boolean NOT NULL DEFAULT false,
  map_id      text NOT NULL REFERENCES geo.rock_map (id),
  geom        geometry(MultiLineString, 4326) NOT NULL
);
CREATE INDEX fault_geom_idx ON geo.fault USING gist (geom);

-- Joined end to end and simplified, for the map zoomed out.
CREATE TABLE geo.fault_far (
  is_thrust boolean NOT NULL,
  trace     text NOT NULL,
  km        real NOT NULL,
  geom      geometry(LineString, 4326) NOT NULL
);
CREATE INDEX fault_far_geom_idx ON geo.fault_far USING gist (geom);

CREATE TABLE geo.young_fault (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text,
  section     text,
  age         text,
  slip        text,
  slip_rate   text,
  dip         text,
  trace       text NOT NULL CHECK (trace IN ('seen', 'approximate', 'concealed')),
  is_doubtful boolean NOT NULL DEFAULT false,  -- class B and C: not shown to be a young fault
  url         text,
  geom        geometry(MultiLineString, 4326) NOT NULL
);
CREATE INDEX young_fault_geom_idx ON geo.young_fault USING gist (geom);

COMMENT ON TABLE geo.rock IS 'Rock units of the state geologic maps. A line can be off by 500 m and more. No ranking may read it.';
COMMENT ON TABLE geo.fault IS 'Faults of the state geologic maps. No ranking may read it.';
COMMENT ON TABLE geo.young_fault IS 'Quaternary faults and folds of the USGS. No ranking may read it.';
