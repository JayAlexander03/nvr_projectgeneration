-- 076_claims_named_elsewhere.sql
-- Active claims whose land description names a section that the shape BLM draws for them does not reach: the text, the shape or both
-- are wrong, so the ground can be taken although no claim is drawn on it. A warning only: it closes no ground (owner, 2 January 2027).
-- Filled by the step `claims-on-grid`. `metres`: from the section to the shape.
CREATE TABLE claims.claim_named_section (
    serial_number text NOT NULL,
    section_id    text NOT NULL,
    metres        real NOT NULL,
    PRIMARY KEY (serial_number, section_id)
);
CREATE INDEX claim_named_section_section_idx ON claims.claim_named_section (section_id);

-- Which records repeat a mine of another source was worked out after each of nine lists; now once, after the last of them.
INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('mine_repeats', 'Mines in more than one list', 'local', 'derived', 'Which mineral records repeat a mine another source has, so that each mine counts once.');
