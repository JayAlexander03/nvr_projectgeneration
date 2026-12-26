-- What the Arizona survey itself says about two of its files.
COMMENT ON COLUMN geo.district.low_confidence IS 'The survey is unsure how it classified the district (CCONF = Low). It says nothing of the outline.';
UPDATE meta.source SET notes = notes || ' The survey says positions not checked elsewhere come from an old internal database: the fewer documents a hole has, the less sure its place.' WHERE code = 'cores_az';
ALTER TABLE geo.survey_place ADD COLUMN depth_unsure boolean NOT NULL DEFAULT false; -- written with a question mark
