-- Federal minerals in Nevada, Arizona, California and Idaho, where BLM publishes no map of them: worked out
-- from land patents (owner, 29 December 2026). A patent proves where the United States kept the minerals;
-- where none does, nothing is known. So these states never say "none", and `unshown_share` is not known there.
ALTER TABLE app.cell_minerals ALTER COLUMN unshown_share DROP NOT NULL;
ALTER TABLE app.cell_minerals_stage ALTER COLUMN unshown_share DROP NOT NULL;
COMMENT ON COLUMN app.cell_minerals.unshown_share IS 'BLM or Forest Service surface where no claimable federal minerals are shown. Null where only patents say who owns the minerals: such cells have a row only where a patent kept them.';

-- What the last good load found, so that a copy with far fewer is not taken for the truth.
ALTER TABLE land.mineral_load ADD COLUMN patents integer, ADD COLUMN sales integer;
COMMENT ON COLUMN land.mineral_load.patents IS 'Patents that kept all minerals and have an outline; null for a source that is a map.';
COMMENT ON COLUMN land.mineral_load.sales IS 'Sales of minerals on record in the state, cut out of those patents.';

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('minerals_nv', 'Mineral ownership from land patents, Nevada', 'https://services.arcgis.com/CXYUMoYknZtf5Qr3/arcgis/rest/services/CRStatusRecords/FeatureServer/1', 'arcgis', 'BLM status records, published by the Nevada Division of Minerals; the shapes come from BLM''s Land_Tenure_Case. No terms stated.'),
    ('minerals_az', 'Mineral ownership from land patents, Arizona', 'https://services5.arcgis.com/aEZWbbQHTw7fmHLY/arcgis/rest/services/StatusRecords/FeatureServer/10', 'arcgis', 'BLM status records, a third party''s copy "as is" (C.L.A.I.M.S. StatusRecords); the shapes come from BLM''s Land_Tenure_Case.'),
    ('minerals_ca', 'Mineral ownership from land patents, California', 'https://services5.arcgis.com/aEZWbbQHTw7fmHLY/arcgis/rest/services/StatusRecords/FeatureServer/11', 'arcgis', 'BLM status records, a third party''s copy "as is" (C.L.A.I.M.S. StatusRecords); the shapes come from BLM''s Land_Tenure_Case.'),
    ('minerals_id', 'Mineral ownership from land patents, Idaho', 'https://services5.arcgis.com/aEZWbbQHTw7fmHLY/arcgis/rest/services/StatusRecords/FeatureServer/13', 'arcgis', 'BLM status records, a third party''s copy "as is" (C.L.A.I.M.S. StatusRecords); the shapes come from BLM''s Land_Tenure_Case.');

INSERT INTO land.mineral_code (source_code, code, class, note)
SELECT s, c.code, c.class, c.note
  FROM unnest(ARRAY['minerals_nv', 'minerals_az', 'minerals_ca', 'minerals_id']) AS s
 CROSS JOIN (VALUES
    ('HOMESTEAD', 'hardrock', 'Stock-raising homestead patent that kept all minerals. Open to claims after a notice to BLM and to the surface owner (43 USC 299).'),
    ('EXCHANGE', 'hardrock', 'Patent of a private Taylor Act exchange that kept all minerals. Open to claims (43 CFR 3811.2-9).'),
    ('COMPLEX', 'undetermined', 'The record says all minerals were kept, and that the reservation is complex: read the patent.'),
    ('ROUGH', 'undetermined', 'All minerals were kept, but BLM placed the outline of the patent only roughly: read the land description of the patent.'),
    ('SOLD', 'undetermined', 'All minerals were kept, and BLM later has a sale of minerals on record here (FLPMA section 209 and the like): they may be private now.')
  ) AS c (code, class, note);
