-- 012_placement_reading.sql
-- How the township and range of a placed claim were read. Most texts are in
-- the grid's own form ('0140W' is range 14 West). Some give a plain number
-- ('0101W' is range 101 West): those placements rest on one more assumption,
-- so they are marked. Empty when the placement comes from the listing's point.

ALTER TABLE claims.claim_placement
    ADD COLUMN reading text CHECK (reading IN ('as_written', 'plain_number'));

-- Rows placed before this column existed; the next run of claims-on-grid
-- replaces them all and sets the reading properly.
UPDATE claims.claim_placement SET reading = 'as_written' WHERE basis <> 'listed_point';

ALTER TABLE claims.claim_placement
    ADD CONSTRAINT claim_placement_reading_basis_check
        CHECK ((reading IS NULL) = (basis = 'listed_point'));
