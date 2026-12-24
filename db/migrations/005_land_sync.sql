-- 005_land_sync.sql
-- What the grid, surface, designation and withdrawal syncs need.

-- ---------------------------------------------------------------- sources

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('blm_wsa', 'BLM Wilderness Study Areas',
     'https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_NLCS_WLD_WSA/MapServer/1',
     'arcgis', 'Stay open; candidates inside one carry a note.');

UPDATE meta.source SET title = 'BLM Wilderness Areas',
       url = 'https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_NLCS_WLD_WSA/MapServer/0',
       notes = 'Generalized boundaries.'
 WHERE code = 'blm_wilderness_wsa';
UPDATE meta.source SET url = 'https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_NLCS_NM_NCA_poly/MapServer/0',
       notes = 'Layers 0 and 1 hold the same records.'
 WHERE code = 'blm_monuments_nca';
UPDATE meta.source SET url = 'https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_ACEC/MapServer/0',
       notes = 'Layer 0 holds the designated areas, layer 1 historic ones.'
 WHERE code = 'blm_acec';
UPDATE meta.source SET is_active = true, title = 'USFS Wilderness Areas (January 2026 snapshot)',
       url = 'https://services1.arcgis.com/gGHDlz6USftL5Pau/arcgis/rest/services/RoadlessDEIS_WildernessAreas_20260123/FeatureServer/0',
       notes = 'Published by the Forest Service on ArcGIS Online; its own server does not answer.'
 WHERE code = 'usfs_wilderness';

-- ------------------------------------------------------------------- grid

ALTER TABLE land.section ADD COLUMN division_type text;   -- BLM FRSTDIVTYP: SN section, PB protracted block ...

-- ------------------------------------------------------------ withdrawals

-- closes              closed to every claim
-- closes_nonmetallic  open to metals (gold, silver, copper), closed to the rest (fluorite)
-- open                does not close land to claims
CREATE DOMAIN land.withdrawal_effect AS text
    CHECK (VALUE IN ('open', 'closes_nonmetallic', 'closes'));

-- What each wording of BLM's mineral segregation field (SEG_MIN) means.
-- A null effect says the wording alone does not settle it.
CREATE TABLE land.segregation_rule (
    term            text PRIMARY KEY,
    effect          land.withdrawal_effect,
    reviewed        boolean NOT NULL DEFAULT false,
    note            text
);

-- The rule for a withdrawal type and status. When use_segregation is true, a
-- case whose own segregation field settles the matter follows that field, and
-- effect applies only to the cases left. A null effect is not decided yet.
ALTER TABLE land.withdrawal_rule DROP COLUMN closes_land;
ALTER TABLE land.withdrawal_rule ADD COLUMN effect land.withdrawal_effect;
ALTER TABLE land.withdrawal_rule ADD COLUMN use_segregation boolean NOT NULL DEFAULT true;

ALTER TABLE land.withdrawal DROP COLUMN closes_land;
ALTER TABLE land.withdrawal
    ADD COLUMN geo_state char(2),
    ADD COLUMN acres numeric,
    ADD COLUMN land_description text,
    ADD COLUMN first_seen date NOT NULL,
    ADD COLUMN last_seen date NOT NULL,
    ADD COLUMN is_current boolean NOT NULL DEFAULT true,  -- false once BLM drops the case
    ADD COLUMN effect land.withdrawal_effect,             -- null = not decided
    ADD COLUMN effect_basis text CHECK (effect_basis IN ('segregation', 'type')),
    ALTER COLUMN case_number SET NOT NULL,
    ADD CONSTRAINT withdrawal_case_key UNIQUE (agency, case_number);
CREATE INDEX withdrawal_effect_idx ON land.withdrawal (effect) WHERE is_current;
CREATE INDEX withdrawal_product_idx ON land.withdrawal (product_code, disposition);

-- Fills effect on every withdrawal from the two rule tables. Run after each
-- sync and after any change to the rules.
CREATE FUNCTION land.apply_withdrawal_rules() RETURNS void LANGUAGE sql AS $$
    WITH rated AS (
        SELECT w.id, r.effect AS by_type, coalesce(r.use_segregation, true) AS use_segregation,
               (SELECT CASE max(CASE s.effect WHEN 'closes' THEN 3 WHEN 'closes_nonmetallic' THEN 2
                                              WHEN 'open' THEN 1 END)
                            WHEN 3 THEN 'closes' WHEN 2 THEN 'closes_nonmetallic' WHEN 1 THEN 'open' END
                  FROM regexp_split_to_table(w.mineral_segregation, '\s*,\s*') AS part
                  JOIN land.segregation_rule s ON s.term = upper(trim(part))) AS by_field
          FROM land.withdrawal w
          LEFT JOIN LATERAL (
                 SELECT * FROM land.withdrawal_rule x
                  WHERE x.agency = w.agency AND x.product_code = w.product_code
                    AND x.disposition IN (w.disposition, '*')
                  ORDER BY x.disposition = '*'      -- an exact status wins over '*'
                  LIMIT 1) r ON true
    ), decided AS (
        SELECT id,
               CASE WHEN use_segregation AND by_field IS NOT NULL THEN by_field ELSE by_type END AS effect,
               CASE WHEN use_segregation AND by_field IS NOT NULL THEN 'segregation'
                    WHEN by_type IS NOT NULL THEN 'type' END AS basis
          FROM rated
    )
    UPDATE land.withdrawal w SET effect = d.effect, effect_basis = d.basis
      FROM decided d
     WHERE d.id = w.id
       AND (w.effect::text, w.effect_basis) IS DISTINCT FROM (d.effect::text, d.basis);
$$;
