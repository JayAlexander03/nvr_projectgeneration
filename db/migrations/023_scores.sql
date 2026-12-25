-- The two scores of a township or section (HANDOFF section 5), all from 0 to 100.
--
-- app.cell_score, designed as one row per cell and commodity, was never filled.
-- The parts are kept apart instead, since each changes for its own reasons:
--   app.cell_land     land status and availability; the same for every metal, and for every non-metal
--   app.cell_staking  recent staking near the cell; claims name no commodity, so it is the same for all
--   app.cell_mrds     mineral records near the cell, per commodity
-- Prospectivity = w_mrds * MRDS part + w_staking * staking part, blended where
-- it is read (src/scores.js), so an edited weight counts at once.
-- A cell without a row in the last two has a part of 0.

DROP TABLE app.cell_score;

CREATE TABLE app.cell_land (
    grid_level          text NOT NULL CHECK (grid_level IN ('township', 'section')),
    cell_id             text NOT NULL,          -- plss_id or section_id; no FK: the grid is replaced when it is loaded again
    avail_metal         real NOT NULL CHECK (avail_metal BETWEEN 0 AND 100),
    avail_nonmetal      real NOT NULL CHECK (avail_nonmetal BETWEEN 0 AND 100),
    open_share          real NOT NULL,          -- BLM or Forest Service surface
    private_share       real NOT NULL,          -- private surface: possible, not recommended; never part of availability
    designation_share   real NOT NULL,          -- under a designation that excludes claims
    withdrawn_share     real NOT NULL,          -- closed by withdrawals to every claim
    withdrawn_nonmetal_share real NOT NULL,     -- closed except to metals
    claimed_share       real NOT NULL,          -- under open claims; a claim placed on the section counts as all of it
    PRIMARY KEY (grid_level, cell_id)
);
COMMENT ON TABLE app.cell_land IS 'Shares of the cell in percent. They overlap; avail_* is what is open and under none of the closures or claims.';

-- Filled by several connections at once, then copied into cell_land in one transaction.
CREATE UNLOGGED TABLE app.cell_land_stage (LIKE app.cell_land);

CREATE TABLE app.cell_staking (
    grid_level  text NOT NULL CHECK (grid_level IN ('township', 'section')),
    cell_id     text NOT NULL,
    claims      real NOT NULL,       -- recent claims in the cell or within nearby_km of its edge
    weighted    real NOT NULL,       -- the same, each times the weight of its holder's tier
    score       real NOT NULL CHECK (score BETWEEN 0 AND 100),
    PRIMARY KEY (grid_level, cell_id)
);

CREATE TABLE app.cell_mrds (
    grid_level      text NOT NULL CHECK (grid_level IN ('township', 'section')),
    cell_id         text NOT NULL,
    commodity_code  text NOT NULL REFERENCES app.commodity (code),
    points          integer NOT NULL,    -- mines and occurrences in the cell or within nearby_km of its edge
    score           real NOT NULL CHECK (score BETWEEN 0 AND 100),
    PRIMARY KEY (grid_level, cell_id, commodity_code)
);

-- Dated history, per township only: 1.2 million sections a week would be too much.
CREATE TABLE app.township_score_history (
    scored_on       date NOT NULL,
    plss_id         text NOT NULL,
    avail_metal     real,
    avail_nonmetal  real,
    staking         real NOT NULL,
    PRIMARY KEY (scored_on, plss_id)
);

-- When a score last changed outside a sync, so that the map drops its old tiles.
CREATE TABLE app.score_state (
    only_row    boolean PRIMARY KEY DEFAULT true CHECK (only_row),
    changed_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app.score_state DEFAULT VALUES;

-- How many matching records give the full MRDS part. One figure cannot serve
-- gold (57,000 records) and rare earths (850): each is near the 95th percentile
-- of sections that have any record nearby, measured in NV, CO and ID on 25 December 2026.
ALTER TABLE app.commodity ADD COLUMN mrds_full integer NOT NULL DEFAULT 20 CHECK (mrds_full BETWEEN 1 AND 10000);
UPDATE app.commodity SET mrds_full = v.n
  FROM (VALUES ('au', 30), ('ag', 30), ('cu', 20), ('ree', 8), ('f', 10)) AS v (code, n) WHERE v.code = app.commodity.code;
ALTER TABLE app.commodity ADD CONSTRAINT commodity_weights_check CHECK (w_mrds >= 0 AND w_staking >= 0 AND w_mrds + w_staking = 1);
COMMENT ON COLUMN app.commodity.mrds_aliases IS 'Names in geo.mrds_commodity, spelled exactly so.';

INSERT INTO meta.setting (key, value) VALUES
    ('staking_full_weight', '100'),   -- weighted recent claims nearby that give the full staking part
    ('tier_weight_unknown', '1');     -- a new claim whose holder is not known yet counts as an untracked claimant's

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('cell_land', 'Availability of each township and section', 'local', 'derived', 'Worked out from surface, designations, withdrawals and open claims.'),
    ('cell_prospectivity', 'Prospectivity of each township and section', 'local', 'derived', 'Worked out from MRDS and recent claims.');

CREATE INDEX claim_placement_section_idx ON claims.claim_placement (section_id);
