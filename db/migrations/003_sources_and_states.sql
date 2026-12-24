-- 003_sources_and_states.sql
-- Points MRDS at a USGS service that can be reached, retires the USFS services
-- (their data comes from BLM layers), and adds what the claims sync needs.

ALTER TABLE meta.source ADD COLUMN is_active boolean NOT NULL DEFAULT true;

UPDATE meta.source
   SET title = 'USGS MRDS, Compact Version',
       url   = 'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Mineral_Resources_Data_System_MRDS_Compact_Version/FeatureServer',
       kind  = 'arcgis',
       notes = 'Layer 0 points, table 10 commodities (Record_ID = DEP_ID). Replaces the bulk file on mrdata.usgs.gov, which does not answer.'
 WHERE code = 'usgs_mrds';

UPDATE meta.source
   SET is_active = false,
       notes = concat_ws(' ', notes, 'Retired: surface comes from blm_sma, designations and withdrawals from blm_withdrawals.')
 WHERE code IN ('usfs_ownership', 'usfs_wilderness', 'usfs_withdrawals', 'usfs_designated');

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('blm_states', 'State boundaries (BLM PLSS CadNSDI)',
     'https://gis.blm.gov/arcgis/rest/services/Cadastral/BLM_Natl_PLSS_CadNSDI/MapServer/0',
     'arcgis', 'Used to assign a state to each claim.');

-- Rows a sync kept although the source gave them no shape.
ALTER TABLE meta.sync_run ADD COLUMN rows_no_shape integer;

-- Every US state and territory, so claims outside the 11 states are not misassigned.
CREATE TABLE land.state (
    code            char(2) PRIMARY KEY,
    name            text NOT NULL,
    geom            geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX state_geom_idx ON land.state USING gist (geom);

ALTER TABLE claims.claim
    ADD COLUMN blm_product text,                -- BLM_PROD as published
    ADD COLUMN geo_state_basis text             -- how geo_state was decided
        CHECK (geo_state_basis IN ('shape', 'land_description', 'serial_number'));
