-- The Las Vegas Valley, which a law closes, and forest land the government bought back, as a warning (owner, 27 December 2026).
-- Afterwards run: npm run sync -- las-vegas acquired-land availability cell-minerals prospectivity candidates

ALTER TABLE land.designation DROP CONSTRAINT designation_kind_check;
ALTER TABLE land.designation ADD CONSTRAINT designation_kind_check CHECK (kind IN (
    'wilderness', 'wilderness_study_area', 'national_monument', 'conservation_area', 'acec', 'wild_scenic_river',
    'recreation_area', 'acquired_land', 'other'));

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('las_vegas_disposal', 'Las Vegas Valley disposal boundary (Clark County)',
     'https://maps.clarkcountynv.gov/arcgis/rest/services/GISMO/DisposalBoundaries/MapServer/1',
     'arcgis', 'One area, credited to BLM, whose own service asks for a login. Taken to be the map of 17 September 2012 that the law names. Layer 0 beside it holds the rural areas, which this law does not close.'),
    ('usfs_acquired', 'National Forest land the government acquired (Forest Service)',
     'https://services1.arcgis.com/gGHDlz6USftL5Pau/arcgis/rest/services/StaticSnapshotForMobile_LandsAreaStatistics_EDW/FeatureServer/0',
     'arcgis', 'A yearly snapshot. It says how the land was acquired and not whether the minerals came with it, so it is a warning and never a closure. Not read for Montana and Utah, where BLM''s mineral map tells acquired minerals apart.');
