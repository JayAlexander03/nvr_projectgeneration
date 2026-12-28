-- ree_rank is the average of three places, so fewer than a tenth of the samples reach 90. For the dots it is ranked once more;
-- the ranking of ground goes on reading ree_rank. Worked out by the step sample-dots.
ALTER TABLE geo.sample ADD COLUMN ree_place real;
COMMENT ON COLUMN app.sample_far.place IS '90 to 100, as src/samples.js works it out';
