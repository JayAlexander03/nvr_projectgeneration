-- 075_one_open_ground.sql
-- The prospectivity score was retired on 27 December 2026 and nothing shows it any more, yet every sync still worked it out. It goes, with the
-- ground counts made from it. So does the older calculation of open ground, which closed a whole section for any claim without a shape:
-- app.section_open, by which the ground is ranked, is now the one answer to how much is open (owner, 1 January 2027).

DROP TRIGGER commodity_ground ON app.commodity;
DROP FUNCTION app.commodity_ground_changed();
DROP FUNCTION app.rebuild_township_ground();
DROP VIEW app.section_deposit_ground, app.section_ground;
DROP TABLE app.township_deposit_ground, app.township_ground, app.section_deposit, app.cell_mrds, app.cell_staking, app.cell_land, app.cell_land_stage;

-- The view holds every column of the table, so it is made again without those dropped.
DROP VIEW app.commodity_shown;
ALTER TABLE app.commodity DROP COLUMN w_mrds, DROP COLUMN w_staking, DROP COLUMN mrds_full;
CREATE VIEW app.commodity_shown AS
SELECT c.*, m.holding, m.holding_note, c.removed_at IS NULL AS followed
  FROM app.commodity c JOIN app.mineral m USING (code)
 WHERE c.removed_at IS NULL OR EXISTS (SELECT 1 FROM app.candidate d WHERE d.commodity_code = c.code);

DELETE FROM meta.setting WHERE key IN ('ground_min_evidence', 'ground_min_open', 'staking_full_weight');

-- Their past runs stay on record, so the sources stay too, no longer in use.
UPDATE meta.source SET is_active = false WHERE code IN ('cell_land', 'cell_prospectivity');
UPDATE meta.source SET notes = 'Evidence near each section, open ground around the active claims, and the blocks of both rankings. The one answer to how much is open.' WHERE code = 'cell_targets';

COMMENT ON TABLE app.township_score_history IS 'The two scores of each township on the days they were worked out, kept as dated history. No longer written since January 2027, when both were retired.';
COMMENT ON TABLE app.score_state IS 'When an edit last changed what the map draws: part of the version in the address of its tiles.';
