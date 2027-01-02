-- 079_mine_waste.sql
-- Mine waste and tailings (owner, 2 January 2027): a view of its own, which ranks nothing. From three layers of the USGS, all in the
-- public domain. Version 2 of the inventory (October 2026), for all eleven states, is published as a file only and is not here yet.

CREATE TABLE geo.mine_waste (
  id           text PRIMARY KEY,
  source_code  text NOT NULL REFERENCES meta.source (code),
  kind         text NOT NULL CHECK (kind IN ('tailings', 'dump', 'leach', 'slag', 'other')),
  type         text NOT NULL,
  name         text,
  state        text NOT NULL,
  county       text,
  map_name     text,
  map_year     integer,
  mine         text,
  district     text,
  commodity    text,
  minerals     text[] NOT NULL DEFAULT '{}',
  manager      text,
  reclaimed    text,
  superfund    text,
  remarks      text,
  sources      text,
  acres        real,
  geom         geometry(Geometry, 4326) NOT NULL,
  at           geometry(Point, 4326) NOT NULL,
  repeat_of    text,
  free         real NOT NULL DEFAULT 0,
  partly       real NOT NULL DEFAULT 0,
  free_nm      real NOT NULL DEFAULT 0,
  partly_nm    real NOT NULL DEFAULT 0,
  ground       text NOT NULL DEFAULT 'none' CHECK (ground IN ('free', 'partly', 'none')),
  ground_nm    text NOT NULL DEFAULT 'none' CHECK (ground_nm IN ('free', 'partly', 'none'))
);
CREATE INDEX mine_waste_geom_idx ON geo.mine_waste USING gist (geom);
CREATE INDEX mine_waste_at_idx ON geo.mine_waste USING gist (at);
CREATE INDEX mine_waste_repeat_idx ON geo.mine_waste (repeat_of) WHERE repeat_of IS NOT NULL;
COMMENT ON TABLE geo.mine_waste IS 'Tailings, mine dumps, leach piles, slag and the like. Shown only: no ranking reads it. Drawn on old maps, so it may be gone.';
COMMENT ON COLUMN geo.mine_waste.type IS 'As the source calls it; kind is the group the map colours.';
COMMENT ON COLUMN geo.mine_waste.acres IS 'Of its outline. Null where the source gives a point only.';
COMMENT ON COLUMN geo.mine_waste.repeat_of IS 'The same pile on another map sheet or in another list. Only the row it names is drawn and counted.';
COMMENT ON COLUMN geo.mine_waste.free IS 'Acres on likely open ground without an active claim; partly: on ground partly claimed; _nm: to minerals that are not metals.';
COMMENT ON COLUMN geo.mine_waste.ground IS 'free or partly where half of it, or 5 acres, lies on such ground; a point where it stands. Follows app.section_open.';

-- The mineral records within a kilometre: what the waste may hold. No foreign key to the records, which each sync replaces.
CREATE TABLE app.waste_record (
  waste_id  text NOT NULL REFERENCES geo.mine_waste (id) ON DELETE CASCADE,
  dep_id    text NOT NULL,
  km        real NOT NULL,
  PRIMARY KEY (waste_id, dep_id)
);

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
  ('waste_shapes', 'USGS mine waste on topographic maps', 'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Mine_waste_features_polygons/FeatureServer', 'arcgis',
   'Public domain. Outlines of tailings, mine dumps and slag as drawn on USGS topographic maps, mostly of 1940 to 1990. No commodity.'),
  ('waste_points', 'USGS mine waste on topographic maps, points', 'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/USGS_Mine_Waste_Sites_(points)/FeatureServer', 'arcgis',
   'Public domain. The few features those maps mark with a symbol only.'),
  ('waste_inventory', 'USGS National Mine Waste Inventory', 'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/USGS_National_Mine_Waste_Inventory_WFL1/FeatureServer', 'arcgis',
   'CC0. https://doi.org/10.5066/P148EEUA. The service holds the first version: of the states covered AZ, CO, MT, NV, NM and UT. Version 2, for all eleven, is a file.'),
  ('waste_records', 'Mine waste and the mines near it', 'local', 'derived', 'Mineral records within 1 km of each pile. Shown only.');
