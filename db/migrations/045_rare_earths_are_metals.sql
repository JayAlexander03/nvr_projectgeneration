-- The owner's decisions of 26 December 2026.

-- Rare earths are metals: ground closed except to metals is open to them, without a warning.
UPDATE app.commodity SET is_metal = true, metals_doubt = NULL WHERE code = 'ree';
UPDATE app.mineral SET is_metal = true, metals_doubt = NULL WHERE code = 'ree';
UPDATE app.candidate SET has_metals_only = false WHERE commodity_code = 'ree';

-- The app checks its own copy after each sync (src/sync/checks.js).
INSERT INTO meta.source (code, title, url, kind, notes) VALUES
  ('copy_checks', 'Checks of the copy', 'local', 'derived', 'Counts of claims against BLM''s own service (counts only), and the ranking of stakers against a separate tally.');
UPDATE meta.setting SET description = 'A source is read again, by itself, when its last sync is older than this' WHERE key = 'sync_max_age_days';
