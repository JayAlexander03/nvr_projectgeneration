-- 013_companies_and_claim_owners.sql
-- Phase 2, claim monitoring: what the company table needs for claimant tiers,
-- and one row per claim saying who holds it and at what tier.
--
-- Tiers, agreed in HANDOFF section 5: a large tracked company 3, another
-- tracked company 2, an untracked claimant 1, Private Individuals 0.5. The
-- weights and the size that makes a company large are in meta.setting.

-- The owner decided on 25 December 2026: market capitalization is typed by
-- hand and dated, starting from docs/claimant-company-review.csv, and the
-- companies that file proposes are loaded as provisional until confirmed.
ALTER TABLE claims.company
    ADD COLUMN is_tracked boolean NOT NULL DEFAULT true,    -- false: counts as an untracked claimant
    ADD COLUMN is_private boolean NOT NULL DEFAULT false,   -- not listed on an exchange
    -- Large or not, said by hand; empty leaves it to the market capitalization.
    -- For private groups, joint ventures and figures near the line.
    ADD COLUMN is_large boolean,
    ADD COLUMN kind text,                                   -- miner, explorer, royalty ...
    -- 'provisional': proposed by the review file, not yet confirmed by the owner.
    -- 'owner': entered or confirmed by the owner; a reload of the file leaves it alone.
    ADD COLUMN review_status text NOT NULL DEFAULT 'owner'
        CHECK (review_status IN ('provisional', 'owner')),
    ADD COLUMN identity_note text,                          -- how sure the link from claimant to company is
    ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- Who linked a claimant to its company, so a reload never undoes the owner's
-- choice. 'owner' with no company means the owner said "no company".
ALTER TABLE claims.claimant
    ADD COLUMN company_basis text CHECK (company_basis IN ('review_file', 'owner')),
    ADD CONSTRAINT claimant_company_linked_check CHECK (company_id IS NULL OR company_basis IS NOT NULL);

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('claim_owners', 'Claim owners and tiers', 'local', 'derived',
     'One row per claim: its location date, lead holder, company and tier. Worked out from the claims, the listings, the inferred owners and the company table.');

-- One row for every claim in claims.claim. A claim held by several counts
-- once, at its highest tier: `claimant_id` is that holder (the lead holder).
-- Rebuilt by the claim-owners step and after an edit to the company table.
CREATE TABLE claims.claim_owner (
    serial_number    text PRIMARY KEY,          -- no FK: rebuilt as a whole
    location_date    date,                      -- from the listings; empty for a claim no listing names
    next_payment_due date,
    holders          integer NOT NULL DEFAULT 0,    -- current holders, listed or inferred
    is_inferred      boolean NOT NULL DEFAULT false, -- the holders are inferred, not listed
    has_masked       boolean NOT NULL DEFAULT false, -- a masked person is among the holders
    claimant_id      integer,                   -- the lead holder
    company_id       integer,                   -- the lead holder's company, tracked or not
    tier             text CHECK (tier IN ('large', 'tracked', 'untracked', 'private')),
    CHECK ((holders = 0) = (tier IS NULL))
);
CREATE INDEX claim_owner_location_idx ON claims.claim_owner (location_date);
CREATE INDEX claim_owner_claimant_idx ON claims.claim_owner (claimant_id);
CREATE INDEX claim_owner_company_idx ON claims.claim_owner (company_id);
CREATE INDEX claim_owner_due_idx ON claims.claim_owner (next_payment_due);
