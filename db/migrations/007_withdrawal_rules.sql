-- 007_withdrawal_rules.sql
-- Corrects how withdrawal rules are applied and fills the draft rules.
-- Every rule here is a draft (reviewed = false) until the geologist reviews it.
-- 006 belongs to the claimant names work.

-- How one withdrawal is rated:
--   1. The rule is the one for its type and status; failing that, for any type
--      with its status; failing that, for its type with any status.
--   2. With use_segregation, the case's own segregation field decides when it
--      closes the land or when every wording in it is settled.
--   3. A field with an unsettled wording can only make the rule stricter.
--   4. No rule: not decided, unless the field settles it.
CREATE OR REPLACE FUNCTION land.apply_withdrawal_rules() RETURNS void LANGUAGE sql AS $$
    WITH strictness (effect, n) AS (
        VALUES ('open', 1), ('closes_nonmetallic', 2), ('closes', 3)
    ), rated AS (
        SELECT w.id, t.n AS by_type, coalesce(r.use_segregation, true) AS use_segregation,
               f.n AS by_field, f.settled
          FROM land.withdrawal w
          LEFT JOIN LATERAL (
                 SELECT * FROM land.withdrawal_rule x
                  WHERE x.agency = w.agency
                    AND x.product_code IN (w.product_code, '*') AND x.disposition IN (w.disposition, '*')
                  ORDER BY x.disposition = '*', x.product_code = '*'
                  LIMIT 1) r ON true
          LEFT JOIN strictness t ON t.effect = r.effect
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
               CASE WHEN use_segregation AND (by_field = 3 OR settled) THEN by_field
                    WHEN by_type IS NULL THEN NULL
                    WHEN use_segregation THEN greatest(by_type, by_field)
                    ELSE by_type END AS n,
               CASE WHEN use_segregation AND (by_field = 3 OR settled) THEN 'segregation'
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

INSERT INTO land.segregation_rule (term, effect, note) VALUES
    ('LOCATABLE MINERALS',       'closes', NULL),
    ('ALL MINERALS',             'closes', NULL),
    ('ALL',                      'closes', NULL),
    ('LOCATABLE/LSBL MINERALS',  'closes', 'Locatable and leasable minerals.'),
    ('NOT OPEN TO MINING',       'closes', NULL),
    ('NOT OPEN TO ENTRY',        'closes', 'Read cautiously as including mineral entry.'),
    ('OPN MIN LSE, CLSD MINING', 'closes', 'Open to mineral leasing, closed to mining.'),
    ('ALL MIN WITH EXCEPTION',   'closes', 'The exception is not recorded.'),
    ('CLSD-EXCP METALIFRUS MNG', 'closes_nonmetallic', 'Closed except to mining of metals.'),
    ('NONE',                     'open',   NULL),
    ('LEASEABLE MINERALS',       'open',   'Concerns leasing only, not claims.'),
    ('GEOTHERMAL',               'open',   'Concerns leasing only, not claims.'),
    ('SALEABLE MINERALS',        'open',   'Concerns sales only, not claims.'),
    ('SUBJECT TO SEC.24 OF FPA', NULL,     'Power site condition; the type rule decides.'),
    ('OTHER OR COMBINATIONS',    NULL,     'Does not say which minerals.'),
    ('UNKNOWN',                  NULL,     NULL);

INSERT INTO land.withdrawal_rule (agency, product_code, disposition, product_name, effect, use_segregation, note) VALUES
    ('BLM', '*', 'Pending', 'Any type, pending application', 'closes', false,
     'Agreed: pending applications count as closed.'),
    ('BLM', '*', 'Status Record', 'Any type, historic status entry', 'open', false,
     'Old entries with no date, name or segregation. Together they outline more than twice the area of the 11 states, so they cannot all be in force. Some may be: check the Master Title Plat.'),
    ('BLM', '232113', '*', 'Forest Service National Forests', 'open', false,
     'Agreed: the forest reservation itself does not close land. Some small cases of this type say they are closed to claims.'),
    ('BLM', '232106', '*', 'Forest elimination', 'open', true, 'Land removed from a forest.'),
    ('BLM', '231104', '*', 'Public water reserve', 'closes_nonmetallic', true,
     'Public Water Reserve 107 leaves land open to metals only.'),
    ('BLM', '231108', '*', 'Stock driveway', 'open', true, 'Reserved surface use; open to minerals by a 1929 law.'),
    ('BLM', '231109', '*', 'Power site reservation', 'open', true,
     'Power sites were opened to claims by the 1955 Mining Claims Rights Restoration Act.'),
    ('BLM', '231110', '*', 'Power site classification', 'open', true, 'As power site reservation.'),
    ('BLM', '231112', '*', 'Water power designation', 'open', true, 'As power site reservation.'),
    ('BLM', '231116', '*', 'Coal and or other minerals', 'closes_nonmetallic', true,
     'Old coal withdrawals left land open to metals.');

-- Every other type closes land unless the case's own field says otherwise.
INSERT INTO land.withdrawal_rule (agency, product_code, product_name, effect) VALUES
    ('BLM', '230021', 'National Wildlife Federation Lawsuit', 'closes'),
    ('BLM', '230099', 'To Be Defined', 'closes'),
    ('BLM', '231101', 'Hot Springs', 'closes'),
    ('BLM', '231103', 'Watershed Project-special Act', 'closes'),
    ('BLM', '231105', 'Recreational Purpose', 'closes'),
    ('BLM', '231106', 'BLM Wilderness Designation', 'closes'),
    ('BLM', '231107', 'BLM Wild and Scenic River', 'closes'),
    ('BLM', '231111', 'Power Site Reservation (Indian)', 'closes'),
    ('BLM', '231113', 'BLM National Monument', 'closes'),
    ('BLM', '231114', 'State Exchange', 'closes'),
    ('BLM', '231115', 'Oil Shale', 'closes'),
    ('BLM', '231123', 'BLM Townsite', 'closes'),
    ('BLM', '231125', 'Reservoir Sites', 'closes'),
    ('BLM', '231126', 'Reservoir Site Reservation', 'closes'),
    ('BLM', '231145', 'BLM Special Designation', 'closes'),
    ('BLM', '231146', 'BLM Montana Rocky Mountain Front', 'closes'),
    ('BLM', '231170', 'BLM Miscellaneous', 'closes'),
    ('BLM', '231171', 'Public Land Sale Mineral Reservation', 'closes'),
    ('BLM', '231201', 'Reclamation', 'closes'),
    ('BLM', '231202', 'Reclamation Townsite', 'closes'),
    ('BLM', '231270', 'Reclamation Misc', 'closes'),
    ('BLM', '231301', 'Indian Reservation', 'closes'),
    ('BLM', '231304', 'Indian Use', 'closes'),
    ('BLM', '231305', 'Indian Trust for Indians', 'closes'),
    ('BLM', '231307', 'Indian Power Site Reserve', 'closes'),
    ('BLM', '231308', 'Indian Reservoir Site', 'closes'),
    ('BLM', '231311', 'Bureau of Indian Affairs Townsites', 'closes'),
    ('BLM', '231370', 'BIA Miscellaneous', 'closes'),
    ('BLM', '231401', 'Fish and Wildlife Service National Refuge System', 'closes'),
    ('BLM', '231402', 'Fish and Wildlife Service Management System', 'closes'),
    ('BLM', '231403', 'Fish and Wildlife Service Wild and Scenic River', 'closes'),
    ('BLM', '231404', 'Fish and Wildlife Service Wilderness Designation', 'closes'),
    ('BLM', '231470', 'Fish and Wildlife Service Miscellaneous', 'closes'),
    ('BLM', '231501', 'National Parks', 'closes'),
    ('BLM', '231502', 'National Parks Service Wilderness Designation', 'closes'),
    ('BLM', '231503', 'National Parks Service National Monument', 'closes'),
    ('BLM', '231504', 'National Parks Service Wild and Scenic River', 'closes'),
    ('BLM', '231505', 'Memorial Parkways', 'closes'),
    ('BLM', '231507', 'National Memorials', 'closes'),
    ('BLM', '231508', 'National Parks Services National Recreational Areas', 'closes'),
    ('BLM', '231509', 'National Historic Site/Park', 'closes'),
    ('BLM', '231510', 'National Battlefields', 'closes'),
    ('BLM', '231570', 'National Parks Service Miscellaneous', 'closes'),
    ('BLM', '231601', 'United States Geological Survey', 'closes'),
    ('BLM', '232070', 'United States Department of Agriculture Miscellaneous', 'closes'),
    ('BLM', '232107', 'Forest Service Wilderness Designation', 'closes'),
    ('BLM', '232108', 'Forest Service Townsite', 'closes'),
    ('BLM', '232109', 'Forest Service National Monument', 'closes'),
    ('BLM', '232110', 'Forest Service Wild and Scenic River', 'closes'),
    ('BLM', '232111', 'Forest Service Watershed Project Special', 'closes'),
    ('BLM', '232112', 'Forest Service National Recreational Area', 'closes'),
    ('BLM', '232170', 'Forest Service Miscellaneous', 'closes'),
    ('BLM', '232600', 'Agriculture Research Service', 'closes'),
    ('BLM', '232800', 'Bureau of Mines Miscellaneous', 'closes'),
    ('BLM', '233170', 'Department of Defense Miscellaneous', 'closes'),
    ('BLM', '233171', 'Military Contamination Areas', 'closes'),
    ('BLM', '233200', 'Department of Army', 'closes'),
    ('BLM', '233201', 'Corps of Engineers', 'closes'),
    ('BLM', '233300', 'Department of Navy', 'closes'),
    ('BLM', '233400', 'Department of Air Force', 'closes'),
    ('BLM', '234070', 'Department of Energy Miscellaneous', 'closes'),
    ('BLM', '234203', 'Nuclear Regulatory Commission', 'closes'),
    ('BLM', '234211', 'Oil Shale Reserve', 'closes'),
    ('BLM', '234212', 'Naval Petroleum Reserve', 'closes'),
    ('BLM', '234400', 'Federal Energy Regulatory Commission', 'closes'),
    ('BLM', '234700', 'Bonneville Power Administration', 'closes'),
    ('BLM', '235070', 'Department of Transportation Miscellaneous', 'closes'),
    ('BLM', '235100', 'Federal Aviation Administration', 'closes'),
    ('BLM', '235200', 'Coast Guard', 'closes'),
    ('BLM', '236070', 'Department of Commerce Miscellaneous', 'closes'),
    ('BLM', '236100', 'National Oceanic and Atmospheric Administration', 'closes'),
    ('BLM', '236101', 'National Weather Service', 'closes'),
    ('BLM', '236102', 'National Marine Fisheries', 'closes'),
    ('BLM', '237070', 'Department of State Miscellaneous', 'closes'),
    ('BLM', '237101', 'Canadian Boundary', 'closes'),
    ('BLM', '237102', 'Mexican Boundary', 'closes'),
    ('BLM', '238100', 'Postal Service', 'closes'),
    ('BLM', '238200', 'Veterans Administration', 'closes'),
    ('BLM', '238301', 'Public Health Service', 'closes'),
    ('BLM', '238370', 'Health & Human Miscellaneous', 'closes'),
    ('BLM', '238400', 'Department of Treasury', 'closes'),
    ('BLM', '238500', 'Tennessee Valley Authority', 'closes'),
    ('BLM', '238600', 'National Aeronautics and Space Administration', 'closes'),
    ('BLM', '238700', 'Department of Justice', 'closes');
