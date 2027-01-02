-- 077_counties.sql
-- County outlines, to name the county of a candidate in its files (owner, 2 January 2027). No ranking reads them.
-- Afterwards the next sync loads them once; or run: npm run sync -- counties
INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('census_counties', 'Counties (US Census Bureau)',
     'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1',
     'arcgis', 'Public domain. Read once. Names the county in the files of a candidate. The lines are no survey: they can be some tens of metres off.');

CREATE TABLE land.county (
    geoid text PRIMARY KEY,       -- the Census Bureau's number: two figures for the state, three for the county
    state char(2) NOT NULL,
    name  text NOT NULL,          -- in full: Nye County, Carson City
    geom  geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX county_geom_idx ON land.county USING gist (geom);
