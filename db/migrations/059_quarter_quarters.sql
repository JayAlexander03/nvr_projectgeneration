-- 059_quarter_quarters.sql
-- Active claims without a shape are drawn on the 40 acres named for them, where the text is that fine, and texts
-- that write half townships and ranges as a decimal ('0375E' is range 37 1/2 East, '0372E' in the grid) are read.
ALTER TABLE claims.claim_placement ADD COLUMN quarter_quarters text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN claims.claim_placement.quarter_quarters IS
    'Quarter-quarters named, smallest part first: SWNE. A quarter in `quarters` that none of them ends in is covered whole.';

ALTER TABLE claims.claim_placement DROP CONSTRAINT claim_placement_reading_check;
ALTER TABLE claims.claim_placement ADD CONSTRAINT claim_placement_reading_check
    CHECK (reading IN ('as_written', 'plain_number', 'half_decimal'));
