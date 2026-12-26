-- What a case marked "check the Master Title Plat" would close: everything, or everything but metals.
-- Without this, ground that stays open to metals either way was called doubtful for gold.

ALTER TABLE land.withdrawal ADD COLUMN plat_effect text CHECK (plat_effect IN ('closes', 'closes_nonmetallic'));
COMMENT ON COLUMN land.withdrawal.plat_effect IS 'What the case would do if the doubt in plat_note proves right. Null when there is no doubt.';
ALTER TABLE land.withdrawal_case_rule ADD COLUMN plat_effect text CHECK (plat_effect IN ('closes', 'closes_nonmetallic'));
UPDATE land.withdrawal_case_rule SET plat_effect = 'closes' WHERE plat_note IS NOT NULL;
ALTER TABLE land.withdrawal_case_rule ADD CHECK ((plat_note IS NULL) = (plat_effect IS NULL));

INSERT INTO land.withdrawal_case_rule (agency, case_number, effect, reviewed, note, plat_note, plat_effect) VALUES
    ('BLM', 'NMNM106092934', 'open', true, 'Potash Reserve No. 7: open with a warning (owner, 26 December 2026), as BLM records no closure.',
     'BLM records no closure for Potash Reserve No. 7, but a reserve of this kind is normally open to claims for metals only.', 'closes_nonmetallic');

CREATE OR REPLACE FUNCTION land.apply_withdrawal_rules() RETURNS void LANGUAGE sql AS $$
    WITH strictness (effect, n) AS (
        VALUES ('open', 1), ('closes_nonmetallic', 2), ('closes', 3)
    ), rated AS (
        SELECT w.id, t.n AS by_type, cn.n AS by_case,
               coalesce(r.use_segregation OR (r.segregation_below_km2 IS NOT NULL
                 AND least(ST_Area(w.geom::geography) / 1e6,
                               CASE WHEN w.acres >= 10 THEN w.acres * 0.0040469 END) < r.segregation_below_km2), true) AS use_segregation,
               f.n AS by_field, f.settled, f.says_none, c.plat_note, c.plat_effect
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
                    THEN 'BLM records no closure for this case, but land of this kind is normally closed '
                         || CASE by_type WHEN 2 THEN 'except to metals.' ELSE 'to claims.' END END AS plat_note,
               CASE WHEN by_case IS NOT NULL THEN plat_effect
                    WHEN use_segregation AND settled AND by_field = 1 AND says_none AND by_type > 1
                    THEN CASE by_type WHEN 2 THEN 'closes_nonmetallic' ELSE 'closes' END END AS plat_effect
          FROM rated
    ), named AS (
        SELECT d.id, s.effect, d.basis, d.plat_note, d.plat_effect FROM decided d LEFT JOIN strictness s USING (n)
    )
    UPDATE land.withdrawal w SET effect = d.effect, effect_basis = d.basis, plat_note = d.plat_note, plat_effect = d.plat_effect
      FROM named d
     WHERE d.id = w.id
       AND (w.effect::text, w.effect_basis, w.plat_note, w.plat_effect) IS DISTINCT FROM (d.effect, d.basis, d.plat_note, d.plat_effect);
$$;

SELECT land.apply_withdrawal_rules();
