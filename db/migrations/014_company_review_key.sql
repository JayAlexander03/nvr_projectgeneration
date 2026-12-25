-- 014_company_review_key.sql
-- Three corrections to 013, from its review on 25 December 2026.

-- 1. A company loaded from the review file is found again by the file's own
--    key ('ticker KGC', or 'name ...' where there is no ticker), not by its
--    name: the owner may rename a company, and a reload must not then create
--    it a second time. A key the owner deleted is remembered, so a reload does
--    not bring the company back.
ALTER TABLE claims.company ADD COLUMN review_key text UNIQUE;
CREATE TABLE claims.company_review_dropped (
    review_key  text PRIMARY KEY,
    dropped_at  timestamptz NOT NULL DEFAULT now()
);

-- 2. A new spelling or customer number of a claimant whose name is already
--    linked to one company follows that company ('same_name'), until the
--    owner says otherwise.
ALTER TABLE claims.claimant DROP CONSTRAINT claimant_company_basis_check;
ALTER TABLE claims.claimant
    ADD CONSTRAINT claimant_company_basis_check
        CHECK (company_basis IN ('review_file', 'owner', 'same_name'));
