-- Phase 4 (owner, 25 December 2026): 40-acre cells copied from BLM one township
-- at a time, candidates outlined on them, and a check of the saved candidates
-- after each sync. The tables app.candidate, app.candidate_cell,
-- app.candidate_comment and land.quarter_quarter were empty until now.

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('candidate_check', 'Candidates checked against claims and closures', 'local', 'derived',
     'Marks the cells of saved candidates that a claim covers or that have closed since, and raises an alert.');

INSERT INTO meta.setting (key, value) VALUES
    ('cell_min_overlap_acres', '0.1'),  -- a claim that covers less of a 40-acre cell only shares its boundary
    ('cell_closed_percent', '50');      -- a cell closed over this share or more cannot be picked

-- The townships whose cells are stored. No FK: the grid is replaced when it is loaded again.
CREATE TABLE land.township_cells (
    plss_id      text PRIMARY KEY,
    copied_at    timestamptz NOT NULL DEFAULT now(),
    cells        integer NOT NULL,
    approximate  integer NOT NULL       -- of them cut by the app, where BLM has none
);

ALTER TABLE land.quarter_quarter ADD COLUMN plss_id text NOT NULL;
ALTER TABLE land.quarter_quarter ALTER COLUMN acres SET NOT NULL;
CREATE INDEX qq_township_idx ON land.quarter_quarter (plss_id);

ALTER TABLE app.candidate ALTER COLUMN geom SET NOT NULL;
ALTER TABLE app.candidate ADD COLUMN acres numeric NOT NULL;
ALTER TABLE app.candidate ADD COLUMN status_since timestamptz NOT NULL DEFAULT now();
ALTER TABLE app.candidate ADD COLUMN outlined_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE app.candidate ADD COLUMN availability_now numeric;
ALTER TABLE app.candidate ADD COLUMN checked_at timestamptz NOT NULL DEFAULT now();
COMMENT ON COLUMN app.candidate.prospectivity IS 'When the outline was last saved. The current one is read from the scores.';
COMMENT ON COLUMN app.candidate.availability IS 'When the outline was last saved.';
COMMENT ON COLUMN app.candidate.availability_now IS 'At the last check, checked_at.';

ALTER TABLE app.candidate_cell ADD FOREIGN KEY (qq_id) REFERENCES land.quarter_quarter (qq_id);
ALTER TABLE app.candidate_cell ADD COLUMN conflict text CHECK (conflict IN ('claimed', 'closed'));
ALTER TABLE app.candidate_cell ADD COLUMN conflict_since timestamptz;
ALTER TABLE app.candidate_cell ADD CHECK ((conflict IS NULL) = (conflict_since IS NULL));

ALTER TABLE app.alert DROP CONSTRAINT alert_kind_check;
ALTER TABLE app.alert ADD CONSTRAINT alert_kind_check
    CHECK (kind IN ('company_stakes', 'township_burst', 'ground_open', 'operation_new', 'operation_gone', 'candidate_conflict'));
ALTER TABLE app.alert ADD COLUMN candidate_id integer REFERENCES app.candidate (id) ON DELETE SET NULL;
