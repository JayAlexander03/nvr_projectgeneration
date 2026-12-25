-- Phase 5: who owns the minerals, where BLM publishes it (CO, NM, UT, WY, MT, OR, WA).
-- Federal minerals under private surface are a category of their own, never
-- "likely open". Federal surface where the layers show no claimable federal
-- minerals is flagged and stays open (owner, 25 December 2026).

-- What each code of each source means.
CREATE TABLE land.mineral_code (
    source_code     text NOT NULL REFERENCES meta.source (code),
    code            text NOT NULL,          -- as the loader spells it; '' for none
    class           text NOT NULL CHECK (class IN ('hardrock', 'not_hardrock', 'acquired', 'none', 'tribal', 'undetermined')),
    reviewed        boolean NOT NULL DEFAULT false,
    note            text,
    PRIMARY KEY (source_code, code)
);
COMMENT ON COLUMN land.mineral_code.class IS 'hardrock: federal minerals that include those open to claims. not_hardrock: federal, but only coal, oil, gas and the like. acquired: bought back, so leased and not claimed. none: not federal.';

CREATE TABLE land.mineral_estate (
    id              bigserial PRIMARY KEY,
    source_code     text NOT NULL REFERENCES meta.source (code),
    state           char(2) NOT NULL,
    code            text NOT NULL,
    class           text NOT NULL CHECK (class IN ('hardrock', 'not_hardrock', 'acquired', 'none', 'tribal', 'undetermined')),
    geom            geometry(MultiPolygon, 4326) NOT NULL     -- cut into pieces of at most 256 corners
);
CREATE INDEX mineral_estate_geom_idx ON land.mineral_estate USING gist (geom);
CREATE INDEX mineral_estate_source_idx ON land.mineral_estate (source_code, class);

-- The last good load of each source. These layers change rarely, so one that has not been
-- edited since, or was read under 30 days ago when it does not say, is not read again.
-- Delete a row here to have its source read in full at the next sync.
CREATE TABLE land.mineral_load (
    source_code     text PRIMARY KEY REFERENCES meta.source (code),
    loaded_at       timestamptz NOT NULL,
    layer_edited_at timestamptz,            -- as BLM publishes it; null when it does not
    rows_read       integer NOT NULL,
    rows_no_shape   integer NOT NULL
);

-- Shares of a cell in percent. Only cells of states that have a layer: no row means not mapped, never none.
CREATE TABLE app.cell_minerals (
    grid_level      text NOT NULL CHECK (grid_level IN ('township', 'section')),
    cell_id         text NOT NULL,
    split_share     real NOT NULL,      -- private surface over federal minerals that include hardrock
    split_metal     real NOT NULL,      -- of that, under no closure or open claim, for metals
    split_nonmetal  real NOT NULL,
    unshown_share   real NOT NULL,      -- BLM or Forest Service surface where no claimable federal minerals are shown
    PRIMARY KEY (grid_level, cell_id)
);
CREATE UNLOGGED TABLE app.cell_minerals_stage (LIKE app.cell_minerals);

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('minerals_co', 'Mineral ownership, Colorado', 'https://gis.blm.gov/coarcgis/rest/services/lands/BLM_CO_Federal_Mineral_Estate_Solid/MapServer/0', 'arcgis', 'BLM Colorado.'),
    ('minerals_nm', 'Mineral ownership, New Mexico', 'https://gis.blm.gov/nmarcgis/rest/services/Lands/BLM_NM_Lands_Mineral_Estate/MapServer/0', 'arcgis', 'BLM New Mexico.'),
    ('minerals_ut', 'Mineral ownership, Utah', 'https://gis.blm.gov/utarcgis/rest/services/Lands/BLM_UT_Federal_Minerals/MapServer/0', 'arcgis', 'BLM Utah.'),
    ('minerals_wy', 'Mineral ownership, Wyoming', 'https://gis.blm.gov/wyarcgis/rest/services/lands/BLM_WY_FederalMineralEstate_HUB/FeatureServer/1', 'arcgis', 'BLM Wyoming.'),
    ('minerals_mt', 'Mineral ownership, Montana', 'https://services1.arcgis.com/KbxwQRRfWyEYLgp4/arcgis/rest/services/BLM_MT_SSME_Subsurface_Minerals_Polygon/FeatureServer/2', 'arcgis', 'BLM Montana. Only the rows with federal hardrock minerals are loaded.'),
    ('minerals_or_wa', 'Mineral ownership, Oregon and Washington', 'https://services1.arcgis.com/KbxwQRRfWyEYLgp4/arcgis/rest/services/BLM_OR_Subsurface_Rights_Polygon_Hub/FeatureServer/2', 'arcgis', 'BLM Oregon.'),
    ('cell_minerals', 'Federal minerals under each township and section', 'local', 'derived', 'Worked out from mineral ownership, surface, closures and open claims.');

-- How the app reads each code: a draft for the geologist, see docs/mineral-code-review.md.
-- Changing a class here takes effect at the next sync, without reading the source again.
INSERT INTO land.mineral_code (source_code, code, class, note) VALUES
    ('minerals_co', 'All Minerals', 'hardrock', NULL),
    ('minerals_co', 'No Minerals', 'none', NULL),
    ('minerals_co', 'Coal Only', 'not_hardrock', NULL),
    ('minerals_co', 'Oil and Gas Only', 'not_hardrock', NULL),
    ('minerals_co', 'Oil, Gas and Coal Only', 'not_hardrock', NULL),
    ('minerals_co', 'Other', 'undetermined', 'BLM''s legend says only ''Other Minerals''.'),
    ('minerals_co', '', 'undetermined', 'No code given.'),
    ('minerals_nm', 'A', 'hardrock', 'All minerals owned by the U.S.'),
    ('minerals_nm', 'C', 'not_hardrock', 'Only coal.'),
    ('minerals_nm', 'O', 'not_hardrock', 'Only oil and gas.'),
    ('minerals_nm', 'G', 'not_hardrock', 'Only oil, gas and coal.'),
    ('minerals_nm', 'T', 'undetermined', '''Other minerals are owned by the U.S.'' BLM does not say which.'),
    ('minerals_nm', '', 'undetermined', 'No code given.'),
    ('minerals_ut', 'ALL_MIN X', 'hardrock', 'All minerals federal.'),
    ('minerals_ut', 'ALL_MIN X / ACQ', 'acquired', 'All minerals federal, patent or serial number says ACQ.'),
    ('minerals_ut', 'ALL_MIN X / ACQ PART', 'acquired', 'As ACQ, with a share such as 1/2.'),
    ('minerals_ut', 'ALL_MIN X / RECON', 'hardrock', 'All minerals federal, patent number says RECON: reconveyed, land that came back to the government. May need an opening order before claims.'),
    ('minerals_ut', 'ALL_MIN X / QCD', 'undetermined', 'All minerals federal, patent number says QCD: probably a quitclaim deed to the government, so perhaps acquired.'),
    ('minerals_ut', 'ALL_MIN X / TRIBAL', 'tribal', 'All minerals marked federal, but the patent number says Tribal.'),
    ('minerals_ut', 'ALL_MIN X / UNKNOWN', 'undetermined', 'Marked both as all minerals and as unknown.'),
    ('minerals_ut', 'ALL_MIN I', 'tribal', 'All minerals held for a tribe (I for Indian).'),
    ('minerals_ut', 'LEASABLE X', 'not_hardrock', 'Only named minerals federal: oil, gas, coal, oil shale, potash, sodium, phosphate, geothermal or gilsonite.'),
    ('minerals_ut', 'LEASABLE I', 'tribal', 'Only named leasable minerals, held for a tribe.'),
    ('minerals_ut', 'UNKNOWN', 'undetermined', 'BLM marks the minerals as unknown.'),
    ('minerals_ut', '', 'undetermined', 'No mineral marked.'),
    ('minerals_wy', 'All', 'hardrock', NULL),
    ('minerals_wy', 'None', 'none', NULL),
    ('minerals_wy', 'Locatable', 'hardrock', NULL),
    ('minerals_wy', 'Other', 'undetermined', 'BLM does not say which.'),
    ('minerals_wy', '', 'undetermined', 'No code given.'),
    ('minerals_wy', 'All Except Bentonite', 'hardrock', 'The exception is not one of our minerals.'),
    ('minerals_wy', 'All Except Coal', 'hardrock', 'The exception is not one of our minerals.'),
    ('minerals_wy', 'All Except Leasable', 'hardrock', 'The exception is not one of our minerals.'),
    ('minerals_wy', 'All Except Oil', 'hardrock', 'The exception is not one of our minerals.'),
    ('minerals_wy', 'All Except Oil,Gas', 'hardrock', 'The exception is not one of our minerals.'),
    ('minerals_wy', 'All Except Oil,Gas,Coal', 'hardrock', 'The exception is not one of our minerals.'),
    ('minerals_wy', 'All Except Sand & Gravel', 'hardrock', 'The exception is not one of our minerals.'),
    ('minerals_wy', '25% Interest', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', '47.5% Interest', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', '50% Interest', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', '83.33% Interest', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', '92.31% Interest (12/13ths)', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', '93.75% Interest', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', '97.5% Interest', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', 'Coal, 50% all other minerals', 'undetermined', 'The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_wy', 'Indian-All', 'tribal', NULL),
    ('minerals_wy', 'Indian-Coal', 'tribal', NULL),
    ('minerals_wy', 'Indian-Oil,Gas', 'tribal', NULL),
    ('minerals_wy', 'Indian-Oil,Gas,Phos', 'tribal', NULL),
    ('minerals_wy', 'Indian-Other', 'tribal', NULL),
    ('minerals_wy', 'Indian-Phosphate', 'tribal', NULL),
    ('minerals_wy', 'Indian-75% Interest', 'tribal', NULL),
    ('minerals_wy', 'Fissionable Materials', 'not_hardrock', 'Fissionable materials: uranium and thorium, not one of our minerals.'),
    ('minerals_wy', 'Coal,Fis Mat', 'not_hardrock', 'Fissionable materials: uranium and thorium, not one of our minerals.'),
    ('minerals_wy', 'Oil,Gas,Fis Mat', 'not_hardrock', 'Fissionable materials: uranium and thorium, not one of our minerals.'),
    ('minerals_wy', 'Oil,Gas,Coal,Fis Mat', 'not_hardrock', 'Fissionable materials: uranium and thorium, not one of our minerals.'),
    ('minerals_wy', 'Phos,Fis Mat', 'not_hardrock', 'Fissionable materials: uranium and thorium, not one of our minerals.'),
    ('minerals_wy', 'Coal', 'not_hardrock', NULL),
    ('minerals_wy', 'Coal,Sand & Gravel', 'not_hardrock', NULL),
    ('minerals_wy', 'Geothermal', 'not_hardrock', NULL),
    ('minerals_wy', 'Leasable', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Coal', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Coal,Oil Shale', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Coal,Phos', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Coal,Potass,Sod', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Coal Royalty Int', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Coal,Sod', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Coal,Sod,Potash', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Geothermal', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Oil Shale', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Oil Shale,Nitrogen', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Petroleum', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Phos', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Phosphate', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Potass,Sod', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Potass,Sod,Phos', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Sod', 'not_hardrock', NULL),
    ('minerals_wy', 'Oil,Gas,Sodium', 'not_hardrock', NULL),
    ('minerals_wy', 'Phosphate', 'not_hardrock', NULL),
    ('minerals_wy', 'Sodium', 'not_hardrock', NULL),
    ('minerals_wy', 'Sodium,Potash', 'not_hardrock', NULL),
    ('minerals_mt', 'PD ALL', 'hardrock', 'Public domain. All minerals.'),
    ('minerals_mt', 'PD HRD', 'hardrock', 'Public domain. Hard rock (locatable) minerals.'),
    ('minerals_mt', 'PD XCO', 'hardrock', 'Public domain. All minerals except coal.'),
    ('minerals_mt', 'PD XGE', 'hardrock', 'Public domain. All minerals except geothermal.'),
    ('minerals_mt', 'PD XGG', 'hardrock', 'Public domain. All minerals except oil, gas and geothermal.'),
    ('minerals_mt', 'PD XOG', 'hardrock', 'Public domain. All minerals except oil and gas.'),
    ('minerals_mt', 'PD XSG', 'hardrock', 'Public domain. All minerals except sand and gravel.'),
    ('minerals_mt', 'ACQ ALL', 'acquired', 'Acquired. All minerals.'),
    ('minerals_mt', 'ACQ HRD', 'acquired', 'Acquired. Hard rock (locatable) minerals.'),
    ('minerals_mt', 'ACQ XCO', 'acquired', 'Acquired. All minerals except coal.'),
    ('minerals_mt', 'ACQ XGE', 'acquired', 'Acquired. All minerals except geothermal.'),
    ('minerals_mt', 'ACQ XGG', 'acquired', 'Acquired. All minerals except oil, gas and geothermal.'),
    ('minerals_mt', 'ACQ XOG', 'acquired', 'Acquired. All minerals except oil and gas.'),
    ('minerals_mt', 'ACQ XSG', 'acquired', 'Acquired. All minerals except sand and gravel.'),
    ('minerals_mt', 'ACQ ACQ', 'acquired', 'Acquired minerals (all).'),
    ('minerals_mt', 'PD ACQ', 'acquired', 'Acquired minerals (all), in the public domain column.'),
    ('minerals_mt', 'PD ALL + ACQ ALL', 'undetermined', 'All minerals in both columns: public domain and acquired.'),
    ('minerals_mt', 'PD ALL + ACQ HRD', 'undetermined', 'Hardrock minerals in both columns: public domain and acquired.'),
    ('minerals_or_wa', 'ALL', 'hardrock', 'All minerals.'),
    ('minerals_or_wa', 'HRD', 'hardrock', 'Hard rock (locatable) minerals.'),
    ('minerals_or_wa', 'XGE', 'hardrock', 'All minerals except geothermal.'),
    ('minerals_or_wa', 'XGG', 'hardrock', 'All minerals except oil, gas and geothermal.'),
    ('minerals_or_wa', 'XOG', 'hardrock', 'All minerals except oil and gas.'),
    ('minerals_or_wa', 'XSG', 'hardrock', 'All minerals except sand and gravel.'),
    ('minerals_or_wa', 'ACQ', 'acquired', 'Acquired minerals, all.'),
    ('minerals_or_wa', 'NON', 'none', 'None.'),
    ('minerals_or_wa', 'WATER', 'none', 'Water.'),
    ('minerals_or_wa', 'ATM', 'tribal', 'All minerals held in trust.'),
    ('minerals_or_wa', 'ALX', 'undetermined', 'All minerals except some fractional portion. The government owns a share. Whether a claim can be made on a share is not settled here.'),
    ('minerals_or_wa', 'OTH', 'undetermined', 'Other. BLM does not say which.'),
    ('minerals_or_wa', 'RST', 'undetermined', '''Restricted''. BLM''s data standard does not explain it.'),
    ('minerals_or_wa', 'UND', 'undetermined', 'Undetermined.'),
    ('minerals_or_wa', '', 'undetermined', 'No code given.'),
    ('minerals_or_wa', 'GEU', 'undetermined', 'Geothermal and unknown.'),
    ('minerals_or_wa', 'COG', 'not_hardrock', 'Coal, oil and gas.'),
    ('minerals_or_wa', 'COL', 'not_hardrock', 'Coal.'),
    ('minerals_or_wa', 'GAS', 'not_hardrock', 'Gas.'),
    ('minerals_or_wa', 'GEO', 'not_hardrock', 'Geothermal.'),
    ('minerals_or_wa', 'GES', 'not_hardrock', 'Geothermal, sand and gravel.'),
    ('minerals_or_wa', 'GET', 'not_hardrock', 'Geothermal and thorium.'),
    ('minerals_or_wa', 'OIL', 'not_hardrock', 'Oil.'),
    ('minerals_or_wa', 'O&G', 'not_hardrock', 'Oil and gas.'),
    ('minerals_or_wa', 'OGE', 'not_hardrock', 'Oil, gas and geothermal.'),
    ('minerals_or_wa', 'OSP', 'not_hardrock', 'Oil, gas, geothermal, sodium and potassium.'),
    ('minerals_or_wa', 'POT', 'not_hardrock', 'Potassium.'),
    ('minerals_or_wa', 'S&G', 'not_hardrock', 'Sand and gravel.'),
    ('minerals_or_wa', 'SOD', 'not_hardrock', 'Sodium.'),
    ('minerals_or_wa', 'SOP', 'not_hardrock', 'Sodium and potassium.'),
    ('minerals_or_wa', 'THR', 'not_hardrock', 'Thorium.'),
    ('minerals_or_wa', 'URA', 'not_hardrock', 'Uranium.'),
    ('minerals_or_wa', 'URT', 'not_hardrock', 'Uranium and thorium.');

-- What the last check of a saved candidate found about its minerals.
ALTER TABLE app.candidate ADD COLUMN has_split boolean NOT NULL DEFAULT false;
ALTER TABLE app.candidate ADD COLUMN has_unshown boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN app.candidate.has_split IS 'Holds private land over federal minerals.';
COMMENT ON COLUMN app.candidate.has_unshown IS 'Holds federal land where the mineral maps show no claimable federal minerals.';
