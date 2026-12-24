-- 010_small_site_size.sql
-- The size of a withdrawal case is the smaller of its outline and the acreage
-- BLM recorded. BLM draws many small sites as whole sections or townships, so
-- the outline alone made six closed forest sites look like whole forests.
-- Acreages under 10 are placeholders on some whole forests and are ignored.
-- 009 belongs to the inferred owner work.

CREATE OR REPLACE FUNCTION land.apply_withdrawal_rules() RETURNS void LANGUAGE sql AS $$
    WITH strictness (effect, n) AS (
        VALUES ('open', 1), ('closes_nonmetallic', 2), ('closes', 3)
    ), rated AS (
        SELECT w.id, t.n AS by_type, cn.n AS by_case,
               coalesce(r.use_segregation OR (r.segregation_below_km2 IS NOT NULL
                 AND least(ST_Area(w.geom::geography) / 1e6,
                               CASE WHEN w.acres >= 10 THEN w.acres * 0.0040469 END) < r.segregation_below_km2), true) AS use_segregation,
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

SELECT land.apply_withdrawal_rules();
