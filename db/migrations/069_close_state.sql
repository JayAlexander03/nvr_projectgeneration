-- The day from which the ages of the claims were counted when closeness to new claims was worked out: that of the copy of
-- the claims, as in Recent staking and Companies. Until now it was the day of the run.
CREATE TABLE app.close_state (
    one    boolean PRIMARY KEY DEFAULT true CHECK (one),
    as_of  date NOT NULL
);
INSERT INTO app.close_state (as_of)
SELECT (max(finished_at) AT TIME ZONE 'UTC')::date FROM meta.sync_run
 WHERE source_code = 'cell_targets' AND status IN ('ok', 'warning') HAVING max(finished_at) IS NOT NULL;
