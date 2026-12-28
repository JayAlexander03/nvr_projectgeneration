-- The two sources of closings do not meet: the copy of BLM's records ends in March 2025, and the app's own list begins later.
-- Of a claim that closed in between only these two days are known.
ALTER TABLE app.past_state ADD COLUMN gap_from date, ADD COLUMN gap_to date;
