-- Township figures from sediment and soil samples for more minerals (owner, 26 December 2026).
-- src/sync/geochem.js holds the list, and the test each one passed.

-- One place per mineral of that list, in its order. Rock samples have none: they give no township figure.
ALTER TABLE geo.sample ADD COLUMN other_rank real[], ADD COLUMN other_blank real[];
COMMENT ON COLUMN geo.sample.other_rank IS 'Ranks of the minerals in OTHERS of src/sync/geochem.js, in that order; other_blank as au_blank.';

-- For every mineral, so that one added on the Commodities page has its figure at once.
ALTER TABLE app.township_geochem DROP CONSTRAINT township_geochem_commodity_code_fkey;
ALTER TABLE app.township_geochem ADD FOREIGN KEY (commodity_code) REFERENCES app.mineral (code);
