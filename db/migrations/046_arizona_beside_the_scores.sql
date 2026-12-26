-- What the Arizona survey publishes, shown beside the scores (owner, 26 December 2026: it is public, use it):
-- the mines at work, its drill cores and its outlines of mineral districts. No score may read any of it.

CREATE TABLE geo.survey_place (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code text NOT NULL REFERENCES meta.source (code),
  kind        text NOT NULL CHECK (kind IN ('mine', 'core')),
  name        text NOT NULL,                 -- the mine, or the project a hole was drilled for
  company     text,
  about       text,                          -- what is mined and how; or the number of the hole
  depth_ft    real,
  has_assays  boolean NOT NULL DEFAULT false,
  geom        geometry(Point, 4326) NOT NULL
);
CREATE INDEX survey_place_geom_idx ON geo.survey_place USING gist (geom);
COMMENT ON TABLE geo.survey_place IS 'Mines at work and drill cores kept by a state survey. No score may read it: the mines are in the mineral records already, and a hole shows that someone looked, not what was found.';

CREATE TABLE geo.district (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code    text NOT NULL REFERENCES meta.source (code),
  name           text,
  geology        text,
  model          text,
  low_confidence boolean NOT NULL,
  geom           geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX district_geom_idx ON geo.district USING gist (geom);
COMMENT ON TABLE geo.district IS 'Mineral districts as a state survey outlines them, partly around mines the app counts already. No score, search or alert may read it: the app finds ground without knowing the districts.';

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
  ('mines_active_az', 'Arizona mines at work (AZGS, OFR-25-05)', 'https://repository.arizona.edu/server/api/core/bitstreams/03e26bc7-b5a1-4bf0-a002-b990e3efa8ee/content', 'file',
   'Fiscal year 2024. Metals, uranium and industrial minerals; quarries of gravel, stone, cement and gems are left out. Terms: "Arizona Geological Survey. All rights reserved." Public, no open licence; used inside the app only.'),
  ('cores_az', 'Arizona drill cores (AZGS, OFR-25-08)', 'https://repository.arizona.edu/server/api/core/bitstreams/e72a0b43-dc68-4310-841d-fbfef659d044/content', 'file',
   'August 2025. Cores kept by the survey. Terms: "Arizona Geological Survey. All rights reserved." Public, no open licence; used inside the app only.'),
  ('districts_az', 'Arizona mineral districts (AZGS, CM-25-B)', 'https://repository.arizona.edu/server/api/core/bitstreams/6bd85932-a2b3-4fca-ab78-f3b30d499dfb/content', 'file',
   'September 2025. Shown only, never scored or searched. Terms: "Arizona Geological Survey. All rights reserved." Public, no open licence; used inside the app only.');
