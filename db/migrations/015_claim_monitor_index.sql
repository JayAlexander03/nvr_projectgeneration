-- 015_claim_monitor_index.sql
-- The Companies page counts every staker's open and newly entered claims.
-- With these columns in an index the count never reads the claim shapes.
CREATE INDEX claim_monitor_idx ON claims.claim (serial_number) INCLUDE (is_open, geo_state, blm_created);
