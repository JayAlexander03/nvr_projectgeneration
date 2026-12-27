-- Ranked ground (owner, 27 December 2026): evidence as yes or no, claimed ground by how much of it the claims use up,
-- and the open ground joined into blocks. Worked out by src/sync/targets.js. Afterwards run: npm run sync -- targets

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('cell_targets', 'Ranked ground', 'local', 'derived', 'Evidence near each section, open ground around the active claims, and the blocks of both rankings.');

INSERT INTO meta.setting (key, value, description) VALUES
    ('evidence_km', '2', 'How near evidence must lie to count for a section, in km.'),
    ('evidence_rock', 'evidence', 'Rock samples: evidence, support or off.'),
    ('evidence_soil', 'evidence', 'Soil samples: evidence, support or off.'),
    ('evidence_sediment', 'support', 'Stream sediment, which water carried: evidence, support or off.'),
    ('evidence_concentrate', 'support', 'Heavy mineral concentrates, which water carried: evidence, support or off.'),
    ('evidence_records', 'producer,past,prospect,occurrence,plant,unknown', 'The kinds of mineral record that count as evidence.'),
    ('evidence_min_rank', '50', 'A sample counts from this place on among all of its kind and method, 0 to 100. One in which nothing was found never does.'),
    ('claim_exact_ratio', '1.3', 'A claim shape up to this many times the acres on record is taken as its true outline.'),
    ('target_min_claims', '20', 'Smallest room for new claims a block is shown with, until another is typed on the map.');

-- What a claim takes up: what the law allows at most, or the acres on record where fewer. Some records give the whole quarter section.
CREATE FUNCTION claims.acres_taken(kind text, acres numeric) RETURNS float8 LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE kind WHEN 'lode' THEN least(coalesce(nullif(greatest(acres, 0), 0), 20.66), 20.66)
                     WHEN 'mill site' THEN least(coalesce(nullif(greatest(acres, 0), 0), 5), 5)
                     ELSE least(coalesce(nullif(greatest(acres, 0), 0), 20), 160) END::float8
$$;

-- The status of a mineral record in one of six kinds. The sources write it in their own words.
CREATE FUNCTION geo.record_kind(status text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE
        WHEN s IS NULL OR s IN ('', 'unknown') THEN 'unknown'
        WHEN s = 'plant' THEN 'plant'
        WHEN s ~ 'past prod|^inactive; developed|mined out|exhausted|reclaim|closed|mined$|mining ceased|back-? ?filled|care and maintenance|decommission|shut down|^(\d{4}: )?(standby|idle|suspended)|abandoned|unknown; developed' THEN 'past'
        WHEN s ~ 'prospect|explor|little developed|not yet constructed|proposed|undeveloped|preproduction|develop?ment|permitting|evaluat|preparing|construction' AND s !~ 'developed producer' THEN 'prospect'
        WHEN s ~ '^(occurrence|deposit|showing)$' THEN 'occurrence'
        WHEN s ~ 'produc|active' AND s !~ '^(\d{4}: )?inactive' THEN 'producer'
        ELSE 'unknown' END
      FROM (SELECT lower(trim(status)) AS s) x
$$;

-- Everything found near a section, whatever the settings count, as bits: records 1 producer, 2 past producer, 4 prospect, 8 occurrence,
-- 16 plant, 32 unknown; samples 64 rock, 128 soil, 256 sediment, 512 concentrate; 1024 known deposit.
CREATE TABLE app.section_evidence (
    section_id     text NOT NULL,
    commodity_code text NOT NULL REFERENCES app.commodity(code) ON DELETE CASCADE,
    facts          integer NOT NULL,
    PRIMARY KEY (section_id, commodity_code)
);
CREATE INDEX section_evidence_commodity_idx ON app.section_evidence (commodity_code);
CREATE UNLOGGED TABLE app.section_evidence_stage (section_id text, commodity_code text, facts integer);

-- The open ground of a section: `free` under no claim, `partly` where BLM only names the quarter section of its claims.
-- acres: likely left for new claims; land_acres: of the shape. geom_nm: the shape for what is not a metal, where that differs.
CREATE TABLE app.section_open (
    section_id text NOT NULL,
    part       text NOT NULL CHECK (part IN ('free', 'partly')),
    state      text NOT NULL,
    acres      real NOT NULL,
    acres_nm   real NOT NULL,
    land_acres real NOT NULL,
    geom       geometry(MultiPolygon, 4326) NOT NULL,
    geom_nm    geometry(MultiPolygon, 4326),
    PRIMARY KEY (section_id, part)
);
CREATE INDEX section_open_geom_idx ON app.section_open USING gist (geom);
CREATE INDEX section_open_state_idx ON app.section_open (state);
CREATE UNLOGGED TABLE app.section_open_stage (LIKE app.section_open);

-- Open ground of two sections of one township that lies side by side.
CREATE TABLE app.section_link (part text NOT NULL, a text NOT NULL, b text NOT NULL, state text NOT NULL, PRIMARY KEY (part, a, b));
CREATE INDEX section_link_state_idx ON app.section_link (state);
CREATE UNLOGGED TABLE app.section_link_stage (LIKE app.section_link);

-- How near the claims entered in the last `days` lie, and how much of them there is.
CREATE TABLE app.section_close (
    section_id text NOT NULL,
    part       text NOT NULL,
    days       integer NOT NULL,
    metres     real NOT NULL,
    claims     real NOT NULL,
    weight     real NOT NULL,
    PRIMARY KEY (section_id, part, days)
);

-- What the map draws. l_au: the rank, 0 to 3, 0 for carried samples alone; r_au: room for new claims in its block.
-- c30: the rank by closeness, 1 to 4; q30 and qn30: the room, for a metal and for what is not one; s30: many or strong claims.
CREATE TABLE app.section_target (section_id text NOT NULL, part text NOT NULL, found jsonb NOT NULL, PRIMARY KEY (section_id, part));
-- The same of a township: t_au_3 the most room a block of rank 3 has there, n_au_3 its sections.
CREATE TABLE app.township_target (plss_id text PRIMARY KEY, found jsonb NOT NULL);

-- A cell may now be saved with a claim somewhere in its quarter section: another claim there since is news.
ALTER TABLE app.candidate_cell ADD COLUMN claims_saved integer NOT NULL DEFAULT 0;
ALTER TABLE app.candidate_cell DROP CONSTRAINT IF EXISTS candidate_cell_conflict_check;
ALTER TABLE app.candidate_cell ADD CONSTRAINT candidate_cell_conflict_check CHECK (conflict IN ('claimed', 'closed', 'part_claimed'));

-- How the settings above read the bits of app.section_evidence. One row, written with the blocks.
CREATE TABLE app.evidence_reading (records integer NOT NULL, evidence integer NOT NULL, support integer NOT NULL);
INSERT INTO app.evidence_reading VALUES (63, 192, 768);
