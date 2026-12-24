-- 004_sync_progress.sql
-- How many rows a running sync expects, so the Data health page can show progress.
-- While a run is in progress, rows_read holds the rows read so far.

ALTER TABLE meta.sync_run ADD COLUMN rows_expected integer;
