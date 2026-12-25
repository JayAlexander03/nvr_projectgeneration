-- Claims BLM has closed, for the Falling open page.
--
-- BLM's closed layer holds the claims closed in about the last twelve months and
-- drops them after that, so each sync copies it and nothing is ever deleted here.
-- BLM publishes no closing date: the day it last changed the record stands in
-- for it (closed_about), and the earliest one seen is kept, since a later edit
-- to a closed record would move it.

CREATE TABLE claims.closed_claim (
    serial_number    text PRIMARY KEY,
    legacy_serial    text,
    claim_name       text,
    claim_type       text,                    -- lode, placer, mill site, tunnel site
    blm_product      text,
    acres            numeric,
    land_description text,
    geo_state        char(2),
    geo_state_basis  text,                    -- shape, land_description, serial_number
    blm_created      timestamptz,
    blm_modified     timestamptz,
    closed_about     date NOT NULL,
    -- blm_modified: the day BLM last changed the record. seen: the sync that
    -- first found the claim gone from the open layer.
    closed_basis     text NOT NULL CHECK (closed_basis IN ('blm_modified', 'seen')),
    first_seen       date NOT NULL,
    last_seen        date NOT NULL,           -- latest sync that found it in the closed layer
    is_listed        boolean NOT NULL,        -- in the closed layer at the latest sync
    plss_id          text,                    -- township under the shape; null without a shape or outside the grid
    open_share       real,                    -- share of the shape under open claims now; null without a shape
    geom             geometry(MultiPolygon, 4326)
);
CREATE INDEX closed_claim_geom_idx ON claims.closed_claim USING gist (geom);
CREATE INDEX closed_claim_township_idx ON claims.closed_claim (plss_id);
CREATE INDEX closed_claim_when_idx ON claims.closed_claim (closed_about);

-- Townships that hold a closed claim, so the map can draw them where no open claim is left.
CREATE TABLE claims.township_closed (
    plss_id       text PRIMARY KEY,
    closed_claims integer NOT NULL
);

UPDATE meta.source
   SET notes = 'Claims closed in about the last year; no closing date or reason. Copied weekly and kept.'
 WHERE code = 'blm_claims_closed';
