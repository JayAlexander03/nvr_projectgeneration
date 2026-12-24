-- 011_claims_on_grid.sql
-- Open claims that BLM publishes without a shape, placed on the section their
-- land description or listing names, and a count of open claims per township
-- for the map when it is zoomed out.

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('claims_on_grid', 'Claims placed on the grid', 'local', 'derived',
     'Worked out from the open claims, the claim listings and the grid. Run after all three.');

-- Where a claim without a shape lies, as near as its description allows: the
-- quarter sections it names, or the whole section when it names none. The
-- quarters are cut from the section by halving its extent, so they are
-- approximate. Rebuilt by every run; a claim that gains a shape leaves it.
CREATE TABLE claims.claim_placement (
    serial_number   text NOT NULL,              -- no FK, as in claim_section
    section_id      text NOT NULL,              -- no FK: the grid is replaced when it is loaded again
    quarters        text[] NOT NULL DEFAULT '{}',   -- from NE, NW, SW, SE; empty means the whole section
    basis           text NOT NULL CHECK (basis IN ('listed_section', 'land_description', 'listed_point')),
    geom            geometry(MultiPolygon, 4326) NOT NULL,
    PRIMARY KEY (serial_number, section_id)
);
CREATE INDEX claim_placement_geom_idx ON claims.claim_placement USING gist (geom);

-- Open claims per township: those with a shape by where the shape lies, those
-- placed on a section by that section.
CREATE TABLE claims.township_claims (
    plss_id         text PRIMARY KEY,           -- no FK, as above
    open_claims     integer NOT NULL,
    placed_claims   integer NOT NULL DEFAULT 0  -- how many of them have no shape of their own
);
