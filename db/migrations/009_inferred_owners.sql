-- 009_inferred_owners.sql
-- A probable owner for open claims that no listing names yet, worked out from
-- the claims around them. Always labelled as inferred.

-- The inference is a step of the sync with its own run records, so it needs a
-- source. It reads nothing from outside the database.
ALTER TABLE meta.source DROP CONSTRAINT source_kind_check;
ALTER TABLE meta.source
    ADD CONSTRAINT source_kind_check CHECK (kind IN ('arcgis', 'file', 'manual', 'derived'));

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('claims_inferred', 'Inferred claim owners', 'local', 'derived',
     'Worked out from BLM open claims and the claim listings. Run after both.');

INSERT INTO meta.setting (key, value, description) VALUES
    ('inferred_owner_min_share', '90',
     'An owner is inferred only when at least this percentage of the claims compared have that owner'),
    ('inferred_owner_min_support', '2',
     'Fewest claims with the same name stem in the same township that must have the owner'),
    ('inferred_owner_neighbour_min_support', '0',
     'Fewest adjoining claims that must have the owner when the claim name gives no answer. 0 turns this method off: in a test on 20,000 claims it was right four times in five');

ALTER TABLE claims.claim_holder
    ADD COLUMN inferred_method text             -- how an inferred holder was found
        CHECK (inferred_method IN ('name_stem', 'neighbours')),
    ADD COLUMN inferred_support integer,        -- claims that have this owner among those compared
    ADD COLUMN inferred_compared integer,       -- claims compared
    ADD CONSTRAINT claim_holder_inferred_check
        CHECK ((basis = 'inferred') = (inferred_method IS NOT NULL));
