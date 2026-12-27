-- The claims on each cell of a candidate when its outline was saved, so that any other one is news,
-- also one that takes the place of a claim that closed.
ALTER TABLE app.candidate_cell ADD COLUMN claims_known text[] NOT NULL DEFAULT '{}';
