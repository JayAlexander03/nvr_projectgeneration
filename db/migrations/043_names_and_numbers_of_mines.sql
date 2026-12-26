-- What a list itself says about which mine a record is: further names, and the numbers of the same mine in other lists.
-- They are used to find records that repeat a mine: markMineRepeats in src/sync/mines.js.

ALTER TABLE geo.mrds ADD COLUMN other_names text[];
ALTER TABLE geo.mrds ADD COLUMN same_as text[];
COMMENT ON COLUMN geo.mrds.other_names IS 'Further names the source gives the place, such as the deposit of a mine. Compared like site_name.';
COMMENT ON COLUMN geo.mrds.same_as IS 'The dep_id of the same mine in other lists, as the source states it. Followed only within the setting mines_same_number_m: some are typed wrong.';
COMMENT ON COLUMN geo.mrds.mrds_number IS 'The MRDS record the source itself names; for Oregon and Montana the old number.';
COMMENT ON COLUMN geo.mrds_commodity.why_not IS 'Why the record does not count for this commodity: placer, phosphate, trace, sample, group (a point for deposits listed one by one), place (the source gives two places) or beside (a mine next to this area counts; set by markMineRepeats).';

INSERT INTO meta.setting (key, value) VALUES
    ('mines_same_number_m', '3000');  -- how far apart two records may lie that the source calls one mine
