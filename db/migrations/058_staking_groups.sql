-- 058_staking_groups.sql
-- Recent staking on the Explorer: the claims BLM entered lately, of one holder and touching, as one group.
INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('staking_groups', 'Recent staking', 'local', 'derived', 'Claims entered in the last 30, 90, 180 and 365 days, grouped by holder, or by name where no holder is listed yet.');

-- One group per period. kind: 'company', 'claimant' (a name linked to no company), 'private' (masked by BLM) or
-- 'unknown' (no holder listed yet); the last two are grouped by the stem of the claim name: SPR 12 and SPR 13 are SPR.
CREATE TABLE app.staking_group (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    days       integer NOT NULL,
    kind       text NOT NULL CHECK (kind IN ('company', 'claimant', 'private', 'unknown')),
    company_id integer,
    name       text,                  -- the claimant, or the stem; null where the claims have neither
    serials    text[] NOT NULL,
    inferred   integer NOT NULL,      -- how many of them have a holder worked out from their names
    newest     date NOT NULL,
    oldest     date NOT NULL,
    middle     geometry(Point, 4326) NOT NULL,
    geom       geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX staking_group_geom_idx ON app.staking_group USING gist (geom);
CREATE INDEX staking_group_days_idx ON app.staking_group (days);

-- The day the periods count back from: the day the claims were last copied from BLM.
CREATE TABLE app.staking_state (one boolean PRIMARY KEY DEFAULT true CHECK (one), as_of date NOT NULL);

ALTER TABLE claims.company ADD COLUMN website text CHECK (website ~ '^https?://');
