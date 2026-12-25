-- MRDS (Mineral Resources Data System) as the USGS's own online service gives
-- it: one record per site, and one row per record and commodity. geo.mrds was
-- designed for the bulk file and is still empty, so its columns can change.

ALTER TABLE geo.mrds DROP COLUMN commod1, DROP COLUMN commod2, DROP COLUMN commod3, DROP COLUMN commodities;
ALTER TABLE geo.mrds ADD COLUMN grade text;               -- how full the record is: A (most) to E
ALTER TABLE geo.mrds ADD COLUMN url text;                 -- the record's own page at the USGS; a link only
ALTER TABLE geo.mrds ADD COLUMN is_district boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN geo.mrds.is_district IS 'A summary of a whole district (its record number starts with 6). Not counted in scores: its mines have records of their own.';
COMMENT ON COLUMN geo.mrds.duplicate_of IS 'The record kept for the same mine: same name, within mrds_duplicate_m metres. Not counted in scores.';
COMMENT ON COLUMN geo.mrds.dev_status IS 'As recorded up to 2011. "Producer" is not a statement about today.';
COMMENT ON COLUMN geo.mrds.state IS 'State the point lies in. Records just outside the covered states are kept, since they count for cells near the border.';

CREATE TABLE geo.mrds_commodity (
    dep_id      text NOT NULL REFERENCES geo.mrds (dep_id) ON DELETE CASCADE,
    line        integer NOT NULL,
    name        text NOT NULL,        -- as the USGS spells it; app.commodity.mrds_aliases match it exactly
    code        text NOT NULL,
    importance  text NOT NULL,        -- Primary, Secondary or Tertiary: commod1 to commod3 of the bulk file
    PRIMARY KEY (dep_id, name)
);
CREATE INDEX mrds_commodity_name_idx ON geo.mrds_commodity (name, dep_id);

INSERT INTO meta.setting (key, value) VALUES
    ('mrds_duplicate_m', '500');      -- two records of one name this close are one mine
