-- What the check of the draft rules against law and orders found (docs/withdrawal-rules-review.md,
-- docs/mineral-code-review.md). Everything here closes land or adds a warning; nothing opens land.
-- The geologist has not reviewed it, so every rule stays a draft.
-- Afterwards run: npm run sync -- minerals-ut minerals-mt withdrawals availability cell-minerals prospectivity candidates

-- ------------------------------------ withdrawals BLM publishes without an outline

-- The land an order lists, for a case BLM gives no outline. land.draw_listed_outlines() draws
-- the case from the grid. An outline from BLM always wins.
CREATE TABLE land.withdrawal_listed_land (
    agency          text NOT NULL,
    case_number     text NOT NULL,
    plss_id         text NOT NULL,              -- the township
    sections        int4multirange NOT NULL,    -- section numbers
    PRIMARY KEY (agency, case_number, plss_id)
);
CREATE TABLE land.withdrawal_listed_order (
    agency          text NOT NULL,
    case_number     text NOT NULL,
    citation        text NOT NULL,              -- the order the list was copied from
    note            text,
    PRIMARY KEY (agency, case_number)
);
ALTER TABLE land.withdrawal_listed_land ADD FOREIGN KEY (agency, case_number) REFERENCES land.withdrawal_listed_order;

ALTER TABLE land.withdrawal ADD COLUMN outline_from text;
COMMENT ON COLUMN land.withdrawal.outline_from IS 'The order whose list of land the outline was drawn from. Null when BLM or the Forest Service published the outline.';

CREATE FUNCTION land.draw_listed_outlines() RETURNS void LANGUAGE sql AS $$
    UPDATE land.withdrawal w SET geom = drawn.geom, outline_from = drawn.citation
      FROM (SELECT o.agency, o.case_number, o.citation, ST_Multi(ST_CollectionExtract(ST_Union(s.geom), 3)) AS geom
              FROM land.withdrawal_listed_order o
              JOIN land.withdrawal_listed_land l USING (agency, case_number)
              JOIN land.section s ON s.plss_id = l.plss_id
               AND CASE WHEN s.label ~ '^\s*\d{1,3}\s*$' THEN l.sections @> s.label::int END
             GROUP BY 1, 2, 3) drawn
     WHERE w.agency = drawn.agency AND w.case_number = drawn.case_number
       AND (w.geom IS NULL OR w.outline_from IS NOT NULL)
$$;

-- The largest case of all, southwest Wyoming, came without an outline and so read as open. The
-- list is that of the order itself, checked against the printed page. It draws 4.2 million acres;
-- BLM records 11.9 million for the case, perhaps counting Colorado and Utah.
INSERT INTO land.withdrawal_listed_order (agency, case_number, citation, note) VALUES
    ('BLM', 'WYWY105904564', 'Public Land Order 4522 (1968, 33 FR 14349)',
     'Withdraws oil shale land from claims to metals. Public Land Order 7726 (2009, 74 FR 830) says the withdrawal still stands. It speaks of about 6,031,000 acres in Wyoming kept closed to claims; the list draws 4,208,000, private land included, so some closed land may be missing: check the Master Title Plat. Partial releases (Public Land Orders 4724, 4940 and 5290, others of 1976, and 7,216 acres in 1994) are not taken off, so some released land may be drawn as closed. T. 24 N., R. 11 W. is printed for R. 111 W.');
INSERT INTO land.withdrawal_listed_land (agency, case_number, plss_id, sections)
SELECT 'BLM', 'WYWY105904564', plss_id, sections::int4multirange FROM (VALUES
    ('WY060130N0920W0', '{[1,14],[17,18],[23,24]}'), ('WY060140N0920W0', '{[3,11],[14,36]}'),
    ('WY060150N0920W0', '{[5,9],[16,21],[28,34]}'), ('WY060160N0920W0', '{[7,7],[17,20],[29,32]}'),
    ('WY060130N0930W0', '{[1,21],[29,32]}'), ('WY060140N0930W0', '{[1,36]}'), ('WY060150N0930W0', '{[1,36]}'),
    ('WY060160N0930W0', '{[1,36]}'), ('WY060170N0930W0', '{[4,10],[15,23],[26,36]}'),
    ('WY060180N0930W0', '{[18,19],[29,32]}'), ('WY060120N0940W0', '{[1,12],[15,22]}'),
    ('WY060130N0940W0', '{[1,36]}'), ('WY060140N0940W0', '{[1,36]}'), ('WY060150N0940W0', '{[1,36]}'),
    ('WY060160N0940W0', '{[1,36]}'), ('WY060170N0940W0', '{[1,36]}'), ('WY060180N0940W0', '{[1,36]}'),
    ('WY060190N0940W0', '{[7,7],[17,22],[26,35]}'), ('WY060120N0950W0', '{[1,24]}'), ('WY060130N0950W0', '{[1,36]}'),
    ('WY060140N0950W0', '{[1,36]}'), ('WY060150N0950W0', '{[1,36]}'), ('WY060160N0950W0', '{[1,36]}'),
    ('WY060170N0950W0', '{[1,36]}'), ('WY060180N0950W0', '{[1,36]}'), ('WY060190N0950W0', '{[8,36]}'),
    ('WY060120N0960W0', '{[1,24]}'), ('WY060130N0960W0', '{[1,36]}'), ('WY060140N0960W0', '{[1,36]}'),
    ('WY060150N0960W0', '{[1,36]}'), ('WY060160N0960W0', '{[1,36]}'), ('WY060170N0960W0', '{[1,36]}'),
    ('WY060180N0960W0', '{[1,36]}'), ('WY060190N0960W0', '{[13,17],[19,36]}'), ('WY060120N0970W0', '{[1,24]}'),
    ('WY060130N0970W0', '{[1,36]}'), ('WY060140N0970W0', '{[1,36]}'), ('WY060150N0970W0', '{[1,36]}'),
    ('WY060160N0970W0', '{[1,36]}'), ('WY060170N0970W0', '{[1,36]}'), ('WY060180N0970W0', '{[1,2],[11,15],[19,36]}'),
    ('WY060120N0980W0', '{[1,24]}'), ('WY060130N0980W0', '{[1,36]}'), ('WY060140N0980W0', '{[1,36]}'),
    ('WY060150N0980W0', '{[1,36]}'), ('WY060160N0980W0', '{[1,36]}'), ('WY060170N0980W0', '{[1,3],[7,36]}'),
    ('WY060180N0980W0', '{[25,26],[34,36]}'), ('WY060120N0990W0', '{[1,24]}'), ('WY060130N0990W0', '{[1,36]}'),
    ('WY060140N0990W0', '{[1,36]}'), ('WY060150N0990W0', '{[1,36]}'), ('WY060160N0990W0', '{[1,36]}'),
    ('WY060170N0990W0', '{[1,1],[10,17],[19,36]}'), ('WY060120N1000W0', '{[1,24]}'), ('WY060130N1000W0', '{[1,36]}'),
    ('WY060140N1000W0', '{[1,36]}'), ('WY060150N1000W0', '{[1,36]}'), ('WY060160N1000W0', '{[1,4],[9,17],[20,36]}'),
    ('WY060170N1000W0', '{[24,26],[35,36]}'), ('WY060120N1010W0', '{[1,24]}'), ('WY060130N1010W0', '{[1,36]}'),
    ('WY060140N1010W0', '{[1,1],[12,13],[24,26],[34,36]}'), ('WY060150N1010W0', '{[1,2],[10,15],[23,26],[36,36]}'),
    ('WY060120N1020W0', '{[1,24]}'), ('WY060130N1020W0', '{[1,3],[7,36]}'), ('WY060120N1030W0', '{[1,17],[20,24]}'),
    ('WY060130N1030W0', '{[12,15],[17,17],[19,36]}'), ('WY060250N1030W0', '{[5,8],[18,19],[30,31]}'),
    ('WY060260N1030W0', '{[31,31]}'), ('WY060130N1040W0', '{[6,7],[18,18],[24,25]}'), ('WY060230N1040W0', '{[6,6]}'),
    ('WY060240N1040W0', '{[3,10],[16,21],[28,32]}'), ('WY060250N1040W0', '{[1,36]}'),
    ('WY060260N1040W0', '{[4,9],[16,21],[28,36]}'), ('WY060270N1040W0', '{[6,9],[16,21],[28,33]}'),
    ('WY060280N1040W0', '{[31,31]}'), ('WY060130N1050W0', '{[1,1],[3,23],[28,32]}'),
    ('WY060140N1050W0', '{[7,7],[17,21],[28,34]}'), ('WY060180N1050W0', '{[6,6]}'),
    ('WY060190N1050W0', '{[5,8],[17,20],[29,31]}'), ('WY060200N1050W0', '{[6,7],[18,20],[29,32]}'),
    ('WY060210N1050W0', '{[2,11],[15,22],[27,34]}'), ('WY060220N1050W0', '{[1,12],[14,23],[26,35]}'),
    ('WY060230N1050W0', '{[1,36]}'), ('WY060240N1050W0', '{[1,36]}'), ('WY060250N1050W0', '{[1,36]}'),
    ('WY060260N1050W0', '{[1,36]}'), ('WY060270N1050W0', '{[1,36]}'), ('WY060280N1050W0', '{[6,8],[16,22],[26,36]}'),
    ('WY060130N1060W0', '{[1,36]}'), ('WY060140N1060W0', '{[2,36]}'), ('WY060150N1060W0', '{[2,11],[14,35]}'),
    ('WY060160N1060W0', '{[4,10],[15,22],[28,34]}'), ('WY060170N1060W0', '{[1,11],[14,23],[27,34]}'),
    ('WY060180N1060W0', '{[1,36]}'), ('WY060190N1060W0', '{[1,36]}'), ('WY060200N1060W0', '{[1,36]}'),
    ('WY060210N1060W0', '{[1,36]}'), ('WY060220N1060W0', '{[1,36]}'), ('WY060230N1060W0', '{[1,36]}'),
    ('WY060240N1060W0', '{[1,36]}'), ('WY060250N1060W0', '{[1,36]}'), ('WY060260N1060W0', '{[1,36]}'),
    ('WY060270N1060W0', '{[1,36]}'), ('WY060280N1060W0', '{[1,3],[10,17],[20,29],[32,36]}'),
    ('WY060130N1070W0', '{[1,36]}'), ('WY060140N1070W0', '{[1,36]}'), ('WY060150N1070W0', '{[1,36]}'),
    ('WY060160N1070W0', '{[1,36]}'), ('WY060170N1070W0', '{[1,36]}'), ('WY060180N1070W0', '{[1,36]}'),
    ('WY060190N1070W0', '{[1,36]}'), ('WY060200N1070W0', '{[1,36]}'), ('WY060210N1070W0', '{[1,36]}'),
    ('WY060220N1070W0', '{[1,36]}'), ('WY060230N1070W0', '{[1,36]}'), ('WY060240N1070W0', '{[1,36]}'),
    ('WY060250N1070W0', '{[1,36]}'), ('WY060260N1070W0', '{[1,36]}'), ('WY060270N1070W0', '{[1,36]}'),
    ('WY060280N1070W0', '{[19,23],[26,35]}'), ('WY060120N1080W0', '{[1,12]}'), ('WY060130N1080W0', '{[1,36]}'),
    ('WY060140N1080W0', '{[1,36]}'), ('WY060150N1080W0', '{[1,36]}'), ('WY060160N1080W0', '{[1,36]}'),
    ('WY060170N1080W0', '{[1,36]}'), ('WY060180N1080W0', '{[1,36]}'), ('WY060190N1080W0', '{[1,36]}'),
    ('WY060200N1080W0', '{[1,36]}'), ('WY060210N1080W0', '{[1,36]}'), ('WY060220N1080W0', '{[1,12]}'),
    ('WY060230N1080W0', '{[1,36]}'), ('WY060240N1080W0', '{[1,36]}'), ('WY060250N1080W0', '{[1,36]}'),
    ('WY060260N1080W0', '{[1,36]}'), ('WY060270N1080W0', '{[1,36]}'), ('WY060280N1080W0', '{[19,36]}'),
    ('WY060120N1090W0', '{[1,36]}'), ('WY060130N1090W0', '{[1,36]}'), ('WY060140N1090W0', '{[1,36]}'),
    ('WY060150N1090W0', '{[1,36]}'), ('WY060160N1090W0', '{[1,36]}'), ('WY060170N1090W0', '{[1,36]}'),
    ('WY060180N1090W0', '{[1,36]}'), ('WY060190N1090W0', '{[1,36]}'), ('WY060200N1090W0', '{[1,36]}'),
    ('WY060210N1090W0', '{[1,36]}'), ('WY060220N1090W0', '{[1,36]}'), ('WY060230N1090W0', '{[1,36]}'),
    ('WY060240N1090W0', '{[1,36]}'), ('WY060250N1090W0', '{[1,36]}'), ('WY060260N1090W0', '{[1,36]}'),
    ('WY060270N1090W0', '{[1,36]}'), ('WY060280N1090W0', '{[19,36]}'), ('WY060130N1100W0', '{[1,36]}'),
    ('WY060140N1100W0', '{[1,36]}'), ('WY060150N1100W0', '{[1,36]}'), ('WY060160N1100W0', '{[1,36]}'),
    ('WY060170N1100W0', '{[1,36]}'), ('WY060180N1100W0', '{[1,36]}'), ('WY060190N1100W0', '{[1,36]}'),
    ('WY060200N1100W0', '{[1,36]}'), ('WY060210N1100W0', '{[1,36]}'), ('WY060220N1100W0', '{[1,36]}'),
    ('WY060230N1100W0', '{[1,36]}'), ('WY060240N1100W0', '{[1,36]}'), ('WY060250N1100W0', '{[1,36]}'),
    ('WY060260N1100W0', '{[1,36]}'), ('WY060270N1100W0', '{[1,36]}'),
    ('WY060280N1100W0', '{[4,5],[8,17],[20,29],[32,36]}'), ('WY060410N1100W0', '{[1,4],[9,15],[23,25]}'),
    ('WY060420N1100W0', '{[1,30],[32,36]}'), ('WY060430N1100W0', '{[1,36]}'),
    ('WY060440N1100W0', '{[20,22],[26,35]}'), ('WY060130N1110W0', '{[1,18]}'), ('WY060140N1110W0', '{[1,36]}'),
    ('WY060150N1110W0', '{[1,36]}'), ('WY060160N1110W0', '{[1,36]}'), ('WY060170N1110W0', '{[1,36]}'),
    ('WY060180N1110W0', '{[1,36]}'), ('WY060190N1110W0', '{[1,36]}'), ('WY060200N1110W0', '{[1,36]}'),
    ('WY060210N1110W0', '{[1,3],[8,17],[19,36]}'), ('WY060220N1110W0', '{[1,5],[8,16],[21,27],[34,36]}'),
    ('WY060230N1110W0', '{[1,30],[32,36]}'), ('WY060240N1110W0', '{[1,5],[7,36]}'), ('WY060250N1110W0', '{[1,36]}'),
    ('WY060260N1110W0', '{[1,36]}'), ('WY060270N1110W0', '{[1,6],[10,36]}'), ('WY060420N1110W0', '{[1,2],[12,13]}'),
    ('WY060430N1110W0', '{[1,2],[10,15],[22,27],[35,36]}'), ('WY060130N1120W0', '{[1,18]}'),
    ('WY060140N1120W0', '{[1,36]}'), ('WY060150N1120W0', '{[1,36]}'), ('WY060160N1120W0', '{[1,36]}'),
    ('WY060170N1120W0', '{[1,36]}'), ('WY060180N1120W0', '{[1,36]}'), ('WY060190N1120W0', '{[1,36]}'),
    ('WY060200N1120W0', '{[1,3],[9,16],[20,29],[31,36]}'), ('WY060250N1120W0', '{[1,2],[11,14],[23,26],[35,36]}'),
    ('WY060260N1120W0', '{[1,4],[10,15],[23,26],[34,36]}'), ('WY060270N1120W0', '{[1,1],[13,13],[24,26],[33,36]}'),
    ('WY060150N1130W0', '{[1,4],[9,15],[22,26],[36,36]}'), ('WY060160N1130W0', '{[1,5],[8,17],[20,29],[32,36]}'),
    ('WY060170N1130W0', '{[1,3],[10,16],[21,28],[33,36]}'), ('WY060180N1130W0', '{[1,2],[11,14],[23,26],[34,36]}'),
    ('WY060190N1130W0', '{[1,1],[12,14],[23,26],[35,36]}'), ('WY060210N1160W0', '{[6,6]}'),
    ('WY060220N1160W0', '{[19,19],[30,30]}'), ('WY060190N1170W0', '{[4,9],[17,18]}'),
    ('WY060200N1170W0', '{[4,5],[7,9],[16,21],[29,32]}'),
    ('WY060210N1170W0', '{[1,1],[5,6],[11,14],[17,21],[23,26],[28,33],[35,36]}'),
    ('WY060220N1170W0', '{[2,31],[33,36]}'), ('WY060230N1170W0', '{[4,10],[15,22],[27,35]}'),
    ('WY060240N1170W0', '{[19,19],[30,32]}'), ('WY060170N1180W0', '{[2,11],[17,19]}'),
    ('WY060180N1180W0', '{[1,23],[26,35]}'), ('WY060190N1180W0', '{[1,11],[14,22],[25,36]}'),
    ('WY060200N1180W0', '{[1,36]}'), ('WY060210N1180W0', '{[20,29],[31,36]}'),
    ('WY060220N1180W0', '{[1,3],[10,15],[22,25]}'), ('WY060230N1180W0', '{[1,3],[10,15],[22,27],[34,36]}'),
    ('WY060240N1180W0', '{[23,26],[34,36]}'), ('WY060160N1190W0', '{[4,7]}'),
    ('WY060170N1190W0', '{[1,4],[8,17],[20,24],[27,30],[32,35]}'), ('WY060180N1190W0', '{[1,30],[32,36]}'),
    ('WY060190N1190W0', '{[1,36]}'), ('WY060200N1190W0', '{[1,5],[8,17],[19,36]}'),
    ('WY060160N1200W0', '{[1,1],[12,12]}'), ('WY060180N1200W0', '{[1,1],[12,12]}'),
    ('WY060190N1200W0', '{[1,1],[12,13],[24,25],[36,36]}')
) AS listed (plss_id, sections);

-- --------------------------------------------------------------- withdrawal rules

-- 'NONE' in BLM's segregation field does not open these: a licence or permit, an order of the
-- Secretary or a reservation closes the land. Every other wording still counts.
ALTER TABLE land.withdrawal_rule ADD COLUMN none_opens boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN land.withdrawal_rule.none_opens IS 'False: the wording NONE does not open a case of this type.';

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
                 -- NONE says nothing where the rule does not let it open the land.
                 SELECT max(fs.n) AS n, bool_and(fs.n IS NOT NULL) AS settled
                   FROM regexp_split_to_table(w.mineral_segregation, ',(?!\s)') AS part
                   LEFT JOIN land.segregation_rule s ON s.term = upper(trim(part))
                   LEFT JOIN strictness fs ON fs.effect = s.effect AND (s.term <> 'NONE' OR r.none_opens IS NOT FALSE)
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

UPDATE land.withdrawal_rule SET none_opens = false, note = concat_ws(' ', withdrawal_rule.note, extra.note)
  FROM (VALUES
    ('234400', 'A federal permit or licence closes the land to claims (16 U.S.C. 818; 30 U.S.C. 621 leaves it out), also where BLM records no segregation. Some may have lapsed.'),
    ('231201', 'Closed until the Secretary opens it (43 CFR 3816.1), also where BLM records no segregation.'),
    ('231202', 'Closed until the Secretary opens it (43 CFR 3816.1), also where BLM records no segregation.'),
    ('231270', 'Closed until the Secretary opens it (43 CFR 3816.1), also where BLM records no segregation.'),
    ('231111', 'Land inside an Indian reservation is closed to claims (43 CFR 3811.2-3), also where BLM records no segregation.'),
    ('231307', 'Land inside an Indian reservation is closed to claims (43 CFR 3811.2-3), also where BLM records no segregation.'),
    ('231126', 'Kept closed also where BLM records no segregation, until the orders are read.')
  ) AS extra (product_code, note)
 WHERE withdrawal_rule.agency = 'BLM' AND withdrawal_rule.product_code = extra.product_code AND withdrawal_rule.disposition = '*';

UPDATE land.withdrawal_rule SET note = concat_ws(' ', note, 'Not where a federal power licence or permit is in force. A placer claim there waits 60 days.')
 WHERE agency = 'BLM' AND product_code IN ('231109', '231110') AND disposition = '*';
UPDATE land.segregation_rule SET note = 'The exception is not recorded and need not be metals; at Steens Mountain it is road gravel.'
 WHERE term = 'ALL MIN WITH EXCEPTION';

-- Closed by an Act or an order, not only because a case is pending.
INSERT INTO land.withdrawal_case_rule (agency, case_number, effect, note) VALUES
    ('BLM', 'COCO106279155', 'closes', 'Piedra: closed by the Colorado Wilderness Act of 1993 (Pub. L. 103-77, section 9).'),
    ('BLM', 'COCO106278685', 'closes', 'Roubideau: closed by the Colorado Wilderness Act of 1993 (Pub. L. 103-77, section 9).'),
    ('BLM', 'CACA105843824', 'closes', 'El Mirage: closed by an Act of Congress (16 U.S.C. 410aaa-91).'),
    ('BLM', 'NMNM106239540', 'closes', 'Placitas: closed by Public Land Order 7940.'),
    ('BLM', 'NMNM106092934', 'closes_nonmetallic', 'Potash Reserve No. 7: a reserve of this kind is open to claims for metals only, although BLM records no segregation.');

-- ------------------------------------------------------------- mineral ownership

INSERT INTO land.mineral_code (source_code, code, class, note) VALUES
    ('minerals_ut', 'ALL_MIN X / RECON OLD', 'undetermined', 'Reconveyed land outside the exchanges of recent years. If it came back before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_ut', 'ALL_MIN X / RECON PART', 'undetermined', 'Reconveyed, with a share such as 1/2. Whether a claim can be made on a share is not settled here.'),
    ('minerals_ut', 'ALL_MIN X / WD', 'acquired', 'Patent number says WD, a warranty deed: land the government bought or was given.'),
    ('minerals_ut', 'ALL_MIN X / BASE LANDS', 'undetermined', 'Patent number says Base Lands: land offered in an exchange. How the government holds it is not shown.'),
    ('minerals_ut', 'ALL_MIN X / TRIBAL SURFACE', 'undetermined', 'All minerals federal, but BLM marks the surface as tribal. Land inside a reservation is closed to claims; the boundary was not checked.'),
    ('minerals_mt', 'PD ALL / RECON', 'undetermined', 'Land given back to the government. If that was before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_mt', 'PD ALL / TITLE', 'undetermined', 'BLM notes that the title to the minerals is uncertain, or still to be researched.'),
    ('minerals_mt', 'PD ALL / PART', 'undetermined', 'BLM notes a share, such as 50%. Whether a claim can be made on a share is not settled here.'),
    ('minerals_mt', 'PD ALL / ACQ RST', 'undetermined', 'The acquired half is restricted: BLM is unsure of its title, or owns only part.'),
    ('minerals_mt', 'PD HRD / RECON', 'undetermined', 'Land given back to the government. If that was before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_mt', 'PD HRD / TITLE', 'undetermined', 'BLM notes that the title to the minerals is uncertain, or still to be researched.'),
    ('minerals_mt', 'PD HRD / PART', 'undetermined', 'BLM notes a share, such as 50%. Whether a claim can be made on a share is not settled here.'),
    ('minerals_mt', 'PD HRD / ACQ RST', 'undetermined', 'The acquired half is restricted: BLM is unsure of its title, or owns only part.'),
    ('minerals_mt', 'PD XCO / RECON', 'undetermined', 'Land given back to the government. If that was before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_mt', 'PD XCO / TITLE', 'undetermined', 'BLM notes that the title to the minerals is uncertain, or still to be researched.'),
    ('minerals_mt', 'PD XCO / PART', 'undetermined', 'BLM notes a share, such as 50%. Whether a claim can be made on a share is not settled here.'),
    ('minerals_mt', 'PD XCO / ACQ RST', 'undetermined', 'The acquired half is restricted: BLM is unsure of its title, or owns only part.'),
    ('minerals_mt', 'PD XGE / RECON', 'undetermined', 'Land given back to the government. If that was before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_mt', 'PD XGE / TITLE', 'undetermined', 'BLM notes that the title to the minerals is uncertain, or still to be researched.'),
    ('minerals_mt', 'PD XGE / PART', 'undetermined', 'BLM notes a share, such as 50%. Whether a claim can be made on a share is not settled here.'),
    ('minerals_mt', 'PD XGE / ACQ RST', 'undetermined', 'The acquired half is restricted: BLM is unsure of its title, or owns only part.'),
    ('minerals_mt', 'PD XGG / RECON', 'undetermined', 'Land given back to the government. If that was before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_mt', 'PD XGG / TITLE', 'undetermined', 'BLM notes that the title to the minerals is uncertain, or still to be researched.'),
    ('minerals_mt', 'PD XGG / PART', 'undetermined', 'BLM notes a share, such as 50%. Whether a claim can be made on a share is not settled here.'),
    ('minerals_mt', 'PD XGG / ACQ RST', 'undetermined', 'The acquired half is restricted: BLM is unsure of its title, or owns only part.'),
    ('minerals_mt', 'PD XOG / RECON', 'undetermined', 'Land given back to the government. If that was before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_mt', 'PD XOG / TITLE', 'undetermined', 'BLM notes that the title to the minerals is uncertain, or still to be researched.'),
    ('minerals_mt', 'PD XOG / PART', 'undetermined', 'BLM notes a share, such as 50%. Whether a claim can be made on a share is not settled here.'),
    ('minerals_mt', 'PD XOG / ACQ RST', 'undetermined', 'The acquired half is restricted: BLM is unsure of its title, or owns only part.'),
    ('minerals_mt', 'PD XSG / RECON', 'undetermined', 'Land given back to the government. If that was before 20 August 1988 it needs an opening order, and none was found.'),
    ('minerals_mt', 'PD XSG / TITLE', 'undetermined', 'BLM notes that the title to the minerals is uncertain, or still to be researched.'),
    ('minerals_mt', 'PD XSG / PART', 'undetermined', 'BLM notes a share, such as 50%. Whether a claim can be made on a share is not settled here.'),
    ('minerals_mt', 'PD XSG / ACQ RST', 'undetermined', 'The acquired half is restricted: BLM is unsure of its title, or owns only part.');

UPDATE land.mineral_code c SET note = n.note FROM (VALUES
    ('minerals_ut', 'ALL_MIN X / RECON', 'Reconveyed to the government in an exchange of recent years. By law such land opens after 90 days unless something else closes it; the exchange agreement and the plat were not checked.'),
    ('minerals_ut', 'ALL_MIN X / QCD', 'QCD is a quitclaim deed. Which way the deed went, and whether the land counts as acquired, is not shown.'),
    ('minerals_nm', 'T', 'Other minerals; BLM does not say which. Much of it may lie on old Spanish and Mexican land grants, where federal gold, silver and quicksilver can only be leased, by the grant owner.'),
    ('minerals_co', 'Other', 'BLM: part of the mineral estate, for example a future interest or a share.'),
    ('minerals_or_wa', 'RST', 'Restricted minerals: probably the government does not own the whole mineral estate.'),
    ('minerals_nm', 'A', 'All minerals owned by the U.S. This layer does not say whether the minerals were acquired. Acquired minerals are leased, not claimed.'),
    ('minerals_co', 'All Minerals', 'This layer does not say whether the minerals were acquired. Acquired minerals are leased, not claimed.'),
    ('minerals_wy', 'All', 'This layer does not say whether the minerals were acquired. Acquired minerals are leased, not claimed.')
  ) AS n (source_code, code, note)
 WHERE c.source_code = n.source_code AND c.code = n.code;
UPDATE land.mineral_code SET note = concat_ws(' ', note, 'This layer does not say whether the minerals were acquired. Acquired minerals are leased, not claimed.')
 WHERE source_code = 'minerals_wy' AND code LIKE 'All Except %';
UPDATE land.mineral_code SET note = 'Fissionable materials: uranium and thorium. Old reservations of them in land patents were released by law in 1958, so these may no longer be federal.'
 WHERE source_code = 'minerals_wy' AND code LIKE '%Fis%Mat%';

-- Both layers are read again at the next sync: the loader now tells more apart in them.
UPDATE land.mineral_load SET layer_edited_at = NULL, loaded_at = '2000-01-01' WHERE source_code IN ('minerals_ut', 'minerals_mt');

-- ------------------------------------------------------------ how minerals are held

-- Only gold, silver, copper, iron, tin, lead, zinc, nickel and uranium are named as metals by a ruling.
UPDATE app.mineral m SET metals_doubt = d.doubt FROM (VALUES
    ('li', 'No ruling naming lithium was found, but the government''s test for a metal probably leaves it out, because lithium is sold and used mainly as compounds. A claim there would probably be void: ask the BLM state office before staking.'),
    ('ti', 'The government''s test for a metal probably leaves titanium ore out, because nearly all of it is made into white pigment, not metal. A claim there would probably be void: ask the BLM state office before staking.'),
    ('zr', 'The government''s test for a metal probably leaves zirconium ore out, because most zircon is used as a mineral in ceramics, foundries and refractories, not made into metal. A claim there would probably be void: ask the BLM state office before staking.'),
    ('hf', 'No ruling was found on whether hafnium counts as metalliferous, and its ore, zircon, is mostly not used for metal. A claim there could be void: ask the BLM state office before staking.'),
    ('ta', 'BLM lists tantalum as a nonmetallic mineral. A claim there could be void: ask the BLM state office before staking.'),
    ('v', 'A 1918 ruling did not count vanadium ore as metalliferous. A 1954 opinion counted the same ore, but because of its uranium. Vanadium now goes mainly into steel, so it may count today, but a claim there could be void: ask the BLM state office before staking.'),
    ('al', 'Bauxite worked for aluminum metal should count as a metal; clay or other rock that only contains aluminum does not. Ask the BLM state office before staking.'),
    ('th', 'No ruling was found on whether thorium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.'),
    ('ga', 'No ruling was found on whether gallium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.'),
    ('in', 'No ruling was found on whether indium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.'),
    ('ge', 'No ruling was found on whether germanium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.'),
    ('tl', 'No ruling was found on whether thallium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.'),
    ('cd', 'No ruling was found on whether cadmium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.'),
    ('w', 'No ruling was found on whether tungsten counts as metalliferous, and much of it is used as compounds. A claim there could be void: ask the BLM state office before staking.'),
    ('sb', 'No ruling was found on whether antimony counts as metalliferous, and much of it is used as compounds. A claim there could be void: ask the BLM state office before staking.'),
    ('bi', 'No ruling was found on whether bismuth counts as metalliferous, and much of it is used as compounds. A claim there could be void: ask the BLM state office before staking.'),
    ('cs', 'No ruling naming cesium was found, but the government''s test for a metal probably leaves it out, because it is used mainly as compounds. A claim there would probably be void: ask the BLM state office before staking.'),
    ('rb', 'No ruling naming rubidium was found, but the government''s test for a metal probably leaves it out, because it is used mainly as compounds. A claim there would probably be void: ask the BLM state office before staking.'),
    ('as', 'No ruling naming arsenic was found, but the government''s test for a metal probably leaves it out, because it is used mainly in other forms than metal. A claim there would probably be void: ask the BLM state office before staking.'),
    ('se', 'No ruling naming selenium was found, but the government''s test for a metal probably leaves it out, because it is used mainly in other forms than metal. A claim there would probably be void: ask the BLM state office before staking.'),
    ('te', 'No ruling naming tellurium was found, but the government''s test for a metal probably leaves it out, because it is used mainly in other forms than metal. A claim there would probably be void: ask the BLM state office before staking.')
  ) AS d (code, doubt) WHERE m.code = d.code;
UPDATE app.mineral SET holding = 'depends',
       holding_note = 'Lithium in hard rock or clay is staked with a claim. Lithium in brine can be staked only where the brine is not valuable for sodium or potassium: those are leased from BLM, and a lease there may cover the lithium. Brine valuable for geothermal heat is leased too. Ask the BLM state office.'
 WHERE code = 'li';
UPDATE app.mineral SET holding = 'depends',
       holding_note = 'Bauxite is staked with a claim. Dawsonite is leased from BLM as a sodium mineral, and alunite may be leased as a potash mineral: ask the BLM state office.'
 WHERE code = 'al';
UPDATE app.mineral SET holding_note = 'Sodium borates (borax, kernite) on federal land are leased from BLM, not staked. Calcium borates without sodium (colemanite) can be claimed. Ulexite holds both and is not settled: ask the BLM state office which kind it is.'
 WHERE code = 'b';
-- A mineral that is followed carries its warning with it.
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app.commodity c JOIN app.mineral m USING (code) WHERE c.is_metal AND c.metals_doubt IS NULL AND m.metals_doubt IS NOT NULL) THEN
        UPDATE app.commodity c SET metals_doubt = m.metals_doubt FROM app.mineral m
         WHERE m.code = c.code AND c.is_metal AND c.metals_doubt IS NULL AND m.metals_doubt IS NOT NULL;
    END IF;
END $$;

SELECT land.draw_listed_outlines();
SELECT land.apply_withdrawal_rules();
