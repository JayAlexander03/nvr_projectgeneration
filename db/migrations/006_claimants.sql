-- 006_claimants.sql
-- What the claimant sync needs: claimants that cannot be duplicated, and the
-- sections each claim is listed in.

-- The old rule let the same name in twice when it had no customer id.
ALTER TABLE claims.claimant DROP CONSTRAINT claimant_name_raw_customer_id_key;
ALTER TABLE claims.claimant
    ADD CONSTRAINT claimant_name_customer_key UNIQUE NULLS NOT DISTINCT (name_raw, customer_id);

-- Masked people cannot be told apart, so they share one claimant.
CREATE UNIQUE INDEX claimant_masked_idx ON claims.claimant (is_masked) WHERE is_masked;

-- A sync ends only the holders its own source listed. Measured 24 December
-- 2026: no serial number appears in two listing services.
CREATE INDEX claim_holder_source_idx ON claims.claim_holder (source_code) WHERE is_current;

-- Where the listings place each claim. This is the only location for open
-- claims that BLM publishes without a shape.
--
-- The point is the listing's own, and it is what places the claim; mtrs and
-- subdivision are kept as published so a disagreement with the point can be
-- flagged. Measured 24 December 2026: the point is the centre of the quarter
-- section when the subdivision is a plain quarter (NE, NW, SE, SW), and the
-- centre of the whole section for every other subdivision. It is never finer
-- than that, so it cannot pick a quarter-quarter by itself.
CREATE TABLE claims.claim_section (
    serial_number   text NOT NULL,              -- no FK, as in claim_holder
    mtrs            text NOT NULL,              -- '21 0260N 0480E 001': meridian, township, range, section.
                                                -- A few lack the meridian or the section
    subdivision     text NOT NULL DEFAULT '',   -- as published: 'NW', 'SWNE', 'Government Lot 3', 'NW,SW'; '' when none
    quarters        text[] NOT NULL DEFAULT '{}', -- quarter sections named by the subdivision, from NE, NW, SW, SE
    source_code     text NOT NULL REFERENCES meta.source (code),
    first_seen      date NOT NULL,
    last_seen       date NOT NULL,
    is_current      boolean NOT NULL DEFAULT true,  -- false once the listing drops the row; never deleted
    geom            geometry(Point, 4326),      -- null on about 0.5% of rows
    PRIMARY KEY (serial_number, mtrs, subdivision)
);
CREATE INDEX claim_section_mtrs_idx ON claims.claim_section (mtrs) WHERE is_current;
CREATE INDEX claim_section_geom_idx ON claims.claim_section USING gist (geom);
