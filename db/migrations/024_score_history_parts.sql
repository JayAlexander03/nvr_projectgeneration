-- The availability step and the prospectivity step each write their own part of
-- the township history, so one that fails leaves its part empty, not last week's.
ALTER TABLE app.township_score_history ALTER COLUMN staking DROP NOT NULL;
CREATE INDEX mrds_duplicate_idx ON geo.mrds (duplicate_of) WHERE duplicate_of IS NOT NULL;
INSERT INTO meta.setting (key, value) VALUES
    ('mrds_similar_m', '100');   -- as mrds_duplicate_m, for names that differ only in a word such as Mine or Prospect
