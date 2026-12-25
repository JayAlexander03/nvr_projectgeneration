-- The geologist's answers of 26 December 2026 to docs/usfs-withdrawal-rules-review.md.

-- Ground "closed except to metals" now counts as open to rare earths and fluorite too, always with a warning.
-- To close it to one of them again: set is_metal to false and metals_doubt to null for it. No new scoring is needed.
UPDATE app.commodity SET is_metal = true WHERE code IN ('ree', 'f');
COMMENT ON COLUMN app.commodity.is_metal IS 'Counts as a metal under "closed except to metals": such ground is open to it.';
ALTER TABLE app.commodity ADD COLUMN metals_doubt text;
COMMENT ON COLUMN app.commodity.metals_doubt IS 'Why counting it as a metal there is not certain. Shown wherever such ground is; null when there is no doubt.';
UPDATE app.commodity SET metals_doubt = 'No ruling was found on whether rare earths count as metalliferous. A claim there could be void: ask the BLM state office before staking.' WHERE code = 'ree';
UPDATE app.commodity SET metals_doubt = 'BLM lists fluorspar as a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.' WHERE code = 'f';

ALTER TABLE app.candidate ADD COLUMN has_metals_only boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN app.candidate.has_metals_only IS 'Holds ground closed except to metals, for a commodity with a metals_doubt.';

-- Stock driveways: open, as in the rules for BLM.
UPDATE land.withdrawal_rule SET effect = 'open', reviewed = true, note = 'Reserves surface use, not minerals. The same as for BLM.'
 WHERE agency = 'USFS' AND product_code = 'USFS STOCK DRIVEWAY';
INSERT INTO land.withdrawal_rule (agency, product_code, disposition, product_name, effect, reviewed, note)
SELECT agency, product_code, 'Expired', product_name, effect, reviewed, note FROM land.withdrawal_rule WHERE agency = 'USFS' AND product_code = 'USFS STOCK DRIVEWAY';

-- The leasing withdrawal of 1947 does not bar claims.
INSERT INTO land.withdrawal_case_rule (agency, case_number, effect, reviewed, note)
VALUES ('USFS', '29F60077-4723-453A-8B3A-920A48B12A18', 'open', true, 'Oil and gas leasing withdrawal of 1947, northwest Wyoming: about leasing, not claims. Opened by the geologist.');
UPDATE land.withdrawal_rule SET note = 'Assumed to work like the old coal withdrawals. The leasing withdrawal of 1947 is decided by itself.'
 WHERE agency = 'USFS' AND product_code = 'USFS OIL AND GAS CLASSIFICATION';

-- Kept as drafted.
UPDATE land.withdrawal_rule SET reviewed = true WHERE agency = 'USFS'
   AND (product_code IN ('USFS POWER PROJECT', 'USFS PHOSPHATE CLASSIFICATION', 'USFS GEOLOGICAL SURVEY ORDER', 'USFS WATER RESERVE') OR (product_code = '*' AND disposition = 'Expired'));
UPDATE land.withdrawal_rule SET note = 'Works like the old coal withdrawals: Public Land Order 7465 of 2000 says phosphate reserves in Montana had stayed open to metals.'
 WHERE agency = 'USFS' AND product_code = 'USFS PHOSPHATE CLASSIFICATION';
UPDATE land.withdrawal_rule SET note = 'Kept closed by the geologist, although the BLM rule leaves water reserves open to metals.'
 WHERE agency = 'USFS' AND product_code = 'USFS WATER RESERVE';
UPDATE land.withdrawal_rule SET note = concat_ws(' ', note, 'Sodium classification Wyoming No. 18 and Geothermal Baca No. 1: kept closed by the geologist.')
 WHERE agency = 'USFS' AND product_code = 'USFS MINERAL WITHDRAWAL';

SELECT land.apply_withdrawal_rules();
