-- The owner's rule of 26 December 2026: ground stays open unless a map service shows it closed.
-- Where only an order or the Master Title Plat could tell, the ground counts as open and is drawn
-- over the map with a warning, so that the user decides. This takes back what 048 closed.
-- Afterwards run: npm run sync -- withdrawals availability cell-minerals prospectivity candidates

ALTER TABLE land.withdrawal ADD COLUMN plat_note text;
COMMENT ON COLUMN land.withdrawal.plat_note IS 'Counted as open, but it may be closed: why to check the Master Title Plat. Null when there is no such doubt.';
ALTER TABLE land.withdrawal_case_rule ADD COLUMN plat_note text;
COMMENT ON COLUMN land.withdrawal_case_rule.plat_note IS 'Copied to the case: why to check the Master Title Plat.';

CREATE OR REPLACE FUNCTION land.apply_withdrawal_rules() RETURNS void LANGUAGE sql AS $$
    WITH strictness (effect, n) AS (
        VALUES ('open', 1), ('closes_nonmetallic', 2), ('closes', 3)
    ), rated AS (
        SELECT w.id, t.n AS by_type, cn.n AS by_case,
               coalesce(r.use_segregation OR (r.segregation_below_km2 IS NOT NULL
                 AND least(ST_Area(w.geom::geography) / 1e6,
                               CASE WHEN w.acres >= 10 THEN w.acres * 0.0040469 END) < r.segregation_below_km2), true) AS use_segregation,
               f.n AS by_field, f.settled, f.says_none, c.plat_note
          FROM land.withdrawal w
          LEFT JOIN LATERAL (
                 SELECT * FROM land.withdrawal_rule x
                  WHERE x.agency = w.agency
                    AND x.product_code IN (w.product_code, '*') AND x.disposition IN (w.disposition, '*')
                  ORDER BY x.disposition = '*', x.product_code = '*'
                  LIMIT 1) r ON true
          LEFT JOIN strictness t ON t.effect = r.effect
          LEFT JOIN land.withdrawal_case_rule c ON c.agency = w.agency AND c.case_number = w.case_number
          LEFT JOIN strictness cn ON cn.effect = c.effect
          LEFT JOIN LATERAL (
                 -- BLM separates wordings with a bare comma. A comma followed
                 -- by a space belongs to the wording: 'OPN MIN LSE, CLSD MINING'.
                 SELECT max(fs.n) AS n, bool_and(fs.n IS NOT NULL) AS settled,
                        bool_or(upper(trim(part)) = 'NONE') AS says_none
                   FROM regexp_split_to_table(w.mineral_segregation, ',(?!\s)') AS part
                   LEFT JOIN land.segregation_rule s ON s.term = upper(trim(part))
                   LEFT JOIN strictness fs ON fs.effect = s.effect
                  WHERE trim(part) <> '') f ON true
    ), decided AS (
        SELECT id,
               CASE WHEN by_case IS NOT NULL THEN by_case
                    WHEN use_segregation AND (by_field = 3 OR settled) THEN by_field
                    WHEN by_type IS NULL THEN NULL
                    WHEN use_segregation THEN greatest(by_type, by_field)
                    ELSE by_type END AS n,
               CASE WHEN by_case IS NOT NULL THEN 'case'
                    WHEN use_segregation AND (by_field = 3 OR settled) THEN 'segregation'
                    WHEN by_type IS NULL THEN NULL
                    WHEN use_segregation AND by_field > by_type THEN 'segregation'
                    ELSE 'type' END AS basis,
               -- Open only because the field says NONE, on a type that closes land.
               CASE WHEN by_case IS NOT NULL THEN plat_note
                    WHEN use_segregation AND settled AND by_field = 1 AND says_none AND by_type > 1
                    THEN 'BLM records no closure for this case, but land of this kind is normally closed to claims.' END AS plat_note
          FROM rated
    ), named AS (
        SELECT d.id, s.effect, d.basis, d.plat_note FROM decided d LEFT JOIN strictness s USING (n)
    )
    UPDATE land.withdrawal w SET effect = d.effect, effect_basis = d.basis, plat_note = d.plat_note
      FROM named d
     WHERE d.id = w.id
       AND (w.effect::text, w.effect_basis, w.plat_note) IS DISTINCT FROM (d.effect, d.basis, d.plat_note);
$$;

-- Replaced by the warning: NONE opens again, whatever the type.
ALTER TABLE land.withdrawal_rule DROP COLUMN none_opens;
UPDATE land.withdrawal_rule SET note = replace(note, ', also where BLM records no segregation.', '. Where BLM records no segregation it counts as open, with a warning.')
 WHERE agency = 'BLM' AND product_code IN ('234400', '231201', '231202', '231270', '231111', '231307');
UPDATE land.withdrawal_rule SET note = replace(note, 'Kept closed also where BLM records no segregation, until the orders are read.', 'Where BLM records no segregation it counts as open, with a warning, until the orders are read.')
 WHERE agency = 'BLM' AND product_code = '231126';
DELETE FROM land.withdrawal_case_rule WHERE agency = 'BLM' AND case_number = 'NMNM106092934';

-- Oil shale land. BLM's service gives no outline for Wyoming and only old Status Records for Colorado.
INSERT INTO land.withdrawal_case_rule (agency, case_number, effect, reviewed, note, plat_note) VALUES
    ('BLM', 'WYWY105904564', 'open', true, 'Open with a warning (owner, 26 December 2026): no map service shows its extent.',
     'Public Land Order 4522 of 1968 closed the land drawn here to claims for metals, and Public Land Order 7726 of 2009 says that still stands.');
INSERT INTO land.withdrawal_case_rule (agency, case_number, effect, reviewed, note, plat_note)
SELECT 'BLM', 'COC    001269  ' || part, 'open', true, 'Open with a warning (owner, 26 December 2026): an old Status Record.',
       'Public Land Order 4522 of 1968 closed most of this land to claims for metals. Public Land Order 7516 of 2002 released only the townships it names.'
  FROM unnest(ARRAY['02', '04', '05', '08']) AS part;

SELECT land.apply_withdrawal_rules();
