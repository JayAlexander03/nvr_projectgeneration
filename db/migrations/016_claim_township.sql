-- 016_claim_township.sql
-- The Activity page counts new claims per township. Each open claim gets the
-- one township it lies in: for a claim with a shape, the township under a
-- point inside it; for a claim placed on sections, the township holding most
-- of those sections. Filled by the claims-on-grid step.
CREATE TABLE claims.claim_township (
    serial_number  text PRIMARY KEY,
    plss_id        text NOT NULL,
    is_placed      boolean NOT NULL
);
CREATE INDEX claim_township_plss_idx ON claims.claim_township (plss_id);

-- The same index as 015 with the claim type added, so the Activity page's
-- counts by type never read the claim shapes either.
CREATE INDEX claim_activity_idx ON claims.claim (serial_number) INCLUDE (is_open, geo_state, blm_created, claim_type);
DROP INDEX claims.claim_monitor_idx;
