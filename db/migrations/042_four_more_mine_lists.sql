-- Four more lists of mines (owner, 26 December 2026): Nevada's gold and silver, Wyoming's uranium, New Mexico's
-- rare earths, tungsten and lithium, and the old workings the Forest Service had surveyed in Colorado.
-- They are read and picked over like the others: src/sync/mines.js.

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('mines_nv_gold', 'Nevada gold and silver deposits', 'https://gisweb.unr.edu/nbmg/rest/services/MineralsAndEnergy/PreciousMetals/MapServer/0', 'arcgis',
     'Nevada Bureau of Mines and Geology, Map 149 with later additions; CC BY 4.0. Nothing on it is newer than 2005, so it is loaded once.'),
    ('mines_wy_u', 'Wyoming uranium mines and occurrences', 'https://services.arcgis.com/ZVXun4Ck7l8zItie/arcgis/rest/services/Wyoming_Uranium_Resources_Database/FeatureServer', 'arcgis',
     'Wyoming State Geological Survey, 2026. Mills, plants and unverified occurrences are left out; samples under 500 ppm uranium are shown, not counted. No licence stated, used inside the app only.'),
    ('mines_nm_lists', 'New Mexico rare earths, tungsten and lithium', 'https://geoinfo.nmt.edu/staff/mclemore/projects/', 'file',
     'New Mexico Bureau of Geology, three files of its mines database, of 2020 and 2021; loaded once. No licence stated, used inside the app only.'),
    ('mines_co_aml', 'Colorado old workings on National Forest', 'https://cgsarcimage.mines.edu/arcgis/rest/services/AML/CGS_USFS_AML/MapServer/1', 'arcgis',
     'Colorado Geological Survey for the Forest Service, field work of 1991 to 1999; loaded once, one record per area. Gravel and building stone are left out. No licence stated, used inside the app only.');

COMMENT ON COLUMN geo.mrds.mrds_number IS 'The record of the same mine that the source itself names: an MRDS number, or the dep_id of another list, such as nm:NMBE0043.';
COMMENT ON COLUMN geo.mrds_commodity.why_not IS 'placer, phosphate, trace or sample: why the record does not count for this commodity.';
