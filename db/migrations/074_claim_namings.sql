-- 074_claim_namings.sql
-- The owner looks one claim of a batch up at BLM and names its holder (owner, 1 January 2027). The claim looked up is confirmed, the others of
-- the batch are inferred from it. Both are kept as inferred holders, so a listing that names the holder still takes over.
-- These two tables keep what the owner said: to give it again after each sync, to compare it with the listings, and to undo it.

CREATE TABLE claims.claim_naming (
    id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    claimant_id integer NOT NULL REFERENCES claims.claimant (id),
    stem        text,                                 -- what the names of the claims begin with, as 'SPR'
    geo_state   character(2),
    lon         double precision,                     -- of the staking it was given on
    lat         double precision,
    named_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE claims.claim_naming_claim (
    serial_number   text PRIMARY KEY,                 -- named once: another name needs this one undone
    naming_id       integer NOT NULL REFERENCES claims.claim_naming (id) ON DELETE CASCADE,
    is_checked      boolean NOT NULL,                 -- looked up at BLM, not only of the same batch
    was_claimant_id integer REFERENCES claims.claimant (id), -- the holder the app had inferred before, to return to
    was_method      text,
    was_support     integer,
    was_compared    integer
);
CREATE INDEX claim_naming_claim_naming_idx ON claims.claim_naming_claim (naming_id);

-- A name no listing holds yet. It goes again when its last naming is undone.
ALTER TABLE claims.claimant ADD COLUMN is_from_owner boolean NOT NULL DEFAULT false;

ALTER TABLE claims.claim_holder DROP CONSTRAINT claim_holder_inferred_method_check;
ALTER TABLE claims.claim_holder ADD CONSTRAINT claim_holder_inferred_method_check
    CHECK (inferred_method IN ('name_stem', 'neighbours', 'confirmed', 'batch'));
