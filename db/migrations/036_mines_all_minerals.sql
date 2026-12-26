-- The newer lists of mines give every mineral that can be followed, not only rare earths and
-- fluorite, and a record says whether it is a lode or a placer (owner, 26 December 2026).

ALTER TABLE geo.mrds ADD COLUMN deposit_kind text CHECK (deposit_kind IN ('lode', 'placer', 'both'));
COMMENT ON COLUMN geo.mrds.deposit_kind IS 'As the source or the name says. Null: not stated. MRDS says it only in names.';
COMMENT ON TABLE geo.mrds IS 'Mineral records: MRDS up to 2011, USMIN and the lists of the states.';
COMMENT ON COLUMN geo.mrds.all_commodities IS 'As the source writes them.';
COMMENT ON COLUMN geo.mrds_commodity.why_not IS 'placer (black sand), phosphate, trace or sample: why the record does not count for this commodity.';

-- MRDS is loaded once, so its records are read here; src/sync/mrds.js does the same for a new load.
UPDATE geo.mrds SET deposit_kind = CASE WHEN p AND l THEN 'both' WHEN p THEN 'placer' ELSE 'lode' END
  FROM (SELECT dep_id AS id, site_name ~* '\m(placers?|dredg\w*)\M' AS p, site_name ~* '\mlodes?\M' AS l FROM geo.mrds) AS n
 WHERE n.id = dep_id AND (p OR l) AND NOT is_district;
