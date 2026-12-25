-- Phase 5: mineral records newer than MRDS, for rare earths and fluorite, from
-- the USGS (USMIN) and the state surveys. They stand in geo.mrds beside the
-- MRDS records, so one rule decides which count: src/scores.js countsFor.

ALTER TABLE geo.mrds ADD COLUMN source_code text NOT NULL DEFAULT 'usgs_mrds' REFERENCES meta.source (code);
ALTER TABLE geo.mrds ADD COLUMN all_commodities text;   -- as the source writes them; only rare earths and fluorite are in geo.mrds_commodity
ALTER TABLE geo.mrds ADD COLUMN note text;
ALTER TABLE geo.mrds ADD COLUMN mrds_number text;       -- the MRDS record the source itself names
CREATE INDEX mrds_source_idx ON geo.mrds (source_code);
COMMENT ON TABLE geo.mrds IS 'Mineral records: MRDS, and since Phase 5 USMIN and state records of rare earths and fluorite.';
COMMENT ON COLUMN geo.mrds.dep_id IS 'The MRDS number, or for another source its short name and its own number: usmin:..., id:..., ut:...';
COMMENT ON COLUMN geo.mrds.duplicate_of IS 'The record kept for the same mine, in MRDS or in a source that comes before this one. The mine counts once per commodity.';

-- Shown but not counted: Idaho''s black-sand and monazite placers (owner, 25 December 2026),
-- fluorine in phosphate rock, and rare earths that Wyoming codes only T, probably a trace in an analysis.
ALTER TABLE geo.mrds_commodity ADD COLUMN counts boolean NOT NULL DEFAULT true;
ALTER TABLE geo.mrds_commodity ADD COLUMN why_not text;
ALTER TABLE geo.mrds_commodity ADD CHECK (counts = (why_not IS NULL));
COMMENT ON COLUMN geo.mrds_commodity.why_not IS 'placer, phosphate or trace: why the record does not count for this commodity.';
UPDATE geo.mrds_commodity c SET counts = false, why_not = 'phosphate'
 WHERE c.name = 'Fluorine-Fluorite' AND EXISTS (
       SELECT 1 FROM geo.mrds_commodity p WHERE p.dep_id = c.dep_id AND p.name = 'Phosphorus-Phosphates' AND p.importance = 'Primary');

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('mines_usmin', 'USGS USMIN mineral deposits', 'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/USMIN_MineralDeposits/FeatureServer', 'arcgis', 'District records are left out.'),
    ('mines_id', 'Idaho mines and prospects', 'https://services.arcgis.com/WLhB60Nqwp4NnHz3/arcgis/rest/services/Mines_and_Prospects_of_Idaho/FeatureServer', 'arcgis', 'Idaho Geological Survey; public domain.'),
    ('mines_ut', 'Utah mineral occurrences', 'https://services.arcgis.com/ZzrwjTRez6FJiOq4/arcgis/rest/services/Metal_Mineral_Resources_web3_view/FeatureServer/12', 'arcgis', 'Utah Geological Survey; no licence stated, used inside the app only.'),
    ('mines_wy', 'Wyoming mines and prospects', 'https://portal.wsgs.wyo.gov/ags/rest/services/Minerals/MinesUpdate/MapServer/0', 'arcgis', 'Wyoming State Geological Survey; no licence stated, used inside the app only.'),
    ('mines_wa', 'Washington mines and minerals', 'https://gis.dnr.wa.gov/site1/rest/services/Public_Geology/Mines_and_Minerals/MapServer', 'arcgis', 'Washington Geological Survey.'),
    ('mines_mt', 'Montana mines', 'https://mbmgmap.mtech.edu/server/rest/services/Mineral_Resources/AIM/MapServer', 'arcgis', 'Montana Bureau of Mines and Geology; no licence stated, used inside the app only.'),
    ('mines_nv', 'Nevada critical and industrial minerals', 'https://gisweb.unr.edu/nbmg/rest/services/MineralsAndEnergy', 'arcgis', 'Nevada Bureau of Mines and Geology; used inside the app only.'),
    ('mines_co', 'Colorado radioactive mineral occurrences', 'https://cgsarcimage.mines.edu/arcgis/rest/services/Minerals/ON_B_40M_Radioactive_Minera_Occurences_of_Colorado/MapServer/0', 'arcgis', 'Colorado Geological Survey, Bulletin 40; the minerals are read from its descriptions. No licence stated, used inside the app only.'),
    ('mines_nm', 'New Mexico mineral resources', 'https://maps.nmt.edu/server/rest/services/Mining/Mineral_Resources/MapServer', 'arcgis', 'New Mexico Bureau of Geology; no licence stated, used inside the app only.'),
    ('mines_or', 'Oregon mineral records', 'https://gis.dogami.oregon.gov/arcgis/rest/services/Public/MILO/MapServer/1', 'arcgis', 'Oregon Department of Geology and Mineral Industries.');

INSERT INTO meta.setting (key, value) VALUES
    ('mines_same_m', '500');  -- records of the same commodity in two sources this close are one mine

-- The few records shown and not counted are looked up for every map tile.
CREATE INDEX mrds_commodity_uncounted_idx ON geo.mrds_commodity (dep_id) WHERE NOT counts;
