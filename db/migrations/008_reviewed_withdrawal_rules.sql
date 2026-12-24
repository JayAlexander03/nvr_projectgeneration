-- 008_reviewed_withdrawal_rules.sql
-- The geologist's decisions of 24 December 2026 on the draft withdrawal rules.

-- A decision about one case. It overrides every other rule.
CREATE TABLE land.withdrawal_case_rule (
    agency          text NOT NULL,
    case_number     text NOT NULL,
    effect          land.withdrawal_effect NOT NULL,
    reviewed        boolean NOT NULL DEFAULT false,
    note            text,
    PRIMARY KEY (agency, case_number)
);

-- For a type whose rule ignores the segregation field: cases smaller than this
-- follow the field after all.
ALTER TABLE land.withdrawal_rule ADD COLUMN segregation_below_km2 numeric;

ALTER TABLE land.withdrawal DROP CONSTRAINT withdrawal_effect_basis_check;
ALTER TABLE land.withdrawal ADD CONSTRAINT withdrawal_effect_basis_check
    CHECK (effect_basis IN ('case', 'segregation', 'type'));

-- As in 007, with a decision on the single case coming first.
CREATE OR REPLACE FUNCTION land.apply_withdrawal_rules() RETURNS void LANGUAGE sql AS $$
    WITH strictness (effect, n) AS (
        VALUES ('open', 1), ('closes_nonmetallic', 2), ('closes', 3)
    ), rated AS (
        SELECT w.id, t.n AS by_type, cn.n AS by_case,
               coalesce(r.use_segregation OR (r.segregation_below_km2 IS NOT NULL
                 AND coalesce(ST_Area(w.geom::geography) / 1e6, w.acres * 0.0040469) < r.segregation_below_km2), true) AS use_segregation,
               f.n AS by_field, f.settled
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
                 SELECT max(fs.n) AS n, bool_and(fs.n IS NOT NULL) AS settled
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
                    ELSE 'type' END AS basis
          FROM rated
    ), named AS (
        SELECT d.id, s.effect, d.basis FROM decided d LEFT JOIN strictness s USING (n)
    )
    UPDATE land.withdrawal w SET effect = d.effect, effect_basis = d.basis
      FROM named d
     WHERE d.id = w.id
       AND (w.effect::text, w.effect_basis) IS DISTINCT FROM (d.effect, d.basis);
$$;

INSERT INTO land.withdrawal_case_rule (agency, case_number, effect, reviewed, note) VALUES
    ('BLM', 'NVNV105892456', 'open', true,
     'Interim, 18,100 square kilometres in northern Nevada, status date September 2017. Kept open by the geologist.');

UPDATE land.withdrawal_rule SET reviewed = true
 WHERE product_code = '*' AND disposition = 'Status Record';
UPDATE land.withdrawal_rule
   SET reviewed = true, segregation_below_km2 = 100,
       note = 'The forest reservation itself does not close land. Cases under 100 square kilometres follow their own segregation field: they are small sites, not whole forests.'
 WHERE product_code = '232113';

-- "Closed except to metals" leaves ground open to these commodities only.
ALTER TABLE app.commodity ADD COLUMN is_metal boolean;
UPDATE app.commodity SET is_metal = code IN ('au', 'ag', 'cu');  -- rare earths count as non-metals
ALTER TABLE app.commodity ALTER COLUMN is_metal SET NOT NULL;
