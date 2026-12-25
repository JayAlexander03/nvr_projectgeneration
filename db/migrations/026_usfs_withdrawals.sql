-- Phase 5: the Forest Service's own withdrawals, beside BLM's in land.withdrawal
-- (agency USFS), so every page, score and candidate check reads both alike.
-- The Forest Service server does not answer this PC; its open data site hands
-- out the same layer as a file.

UPDATE meta.source SET is_active = true, kind = 'file', title = 'Forest Service withdrawals',
       url = 'https://hub.arcgis.com/api/download/v1/items/a953e647849a4dee962267719990fd2b/geojson',
       notes = 'The Forest Service layer EDW_Withdrawal_01 as its open data site hands it out. Very thin for California.'
 WHERE code = 'usfs_withdrawals';

COMMENT ON COLUMN land.withdrawal.product_code IS 'BLM: the case type number. Forest Service: the kind worked out from its area type, name and comments (src/sync/usfs-withdrawals.js).';
COMMENT ON COLUMN land.withdrawal.land_description IS 'BLM: the land description. Forest Service: its comment.';

-- Draft rules for the kinds that src/sync/usfs-withdrawals.js works out. None is
-- reviewed yet; docs/usfs-withdrawal-rules-review.md is the sheet for that.
INSERT INTO land.withdrawal_rule (agency, product_code, disposition, product_name, effect, use_segregation, note) VALUES
    -- The comment on the withdrawal says it, whatever its kind.
    ('USFS', 'USFS CLOSED BY ITS ORDER', '*', 'Order closes the land to mining claims', 'closes', false,
     'The Forest Service comment says the land is withdrawn from the mining laws.'),
    ('USFS', 'USFS METALS ONLY BY ITS ORDER', '*', 'Order leaves the land open to metals only', 'closes_nonmetallic', false,
     'The comment says closed to non-metalliferous, open to metalliferous entry.'),
    ('USFS', 'USFS OPEN BY ITS ORDER', '*', 'Order leaves the mining laws in force', 'open', false,
     'The comment says the land is not withdrawn from the mineral or mining laws.'),
    -- Kinds that do not simply close land.
    ('USFS', 'USFS POWER', '*', 'Power site', 'open', false,
     'Power site reserves, classifications and designations were opened to claims by the 1955 Mining Claims Rights Restoration Act. As in the draft rules for BLM withdrawals.'),
    ('USFS', 'USFS COAL CLASSIFICATION', '*', 'Coal withdrawal or classification', 'closes_nonmetallic', false,
     'Old coal withdrawals left land open to metals. As in the draft rules for BLM withdrawals.'),
    ('USFS', 'USFS PHOSPHATE CLASSIFICATION', '*', 'Phosphate reserve or classification', 'closes_nonmetallic', false,
     'Assumed to work like the old coal withdrawals. To be reviewed.'),
    ('USFS', 'USFS OIL AND GAS CLASSIFICATION', '*', 'Oil and gas withdrawal or classification', 'closes_nonmetallic', false,
     'Assumed to work like the old coal withdrawals. Nearly all of it is one 1947 leasing withdrawal in northwest Wyoming, which may not bar claims at all.'),
    ('USFS', 'USFS GEOLOGICAL SURVEY ORDER', '*', 'Geological Survey order, mineral not named', 'closes_nonmetallic', false,
     'Taken for coal or phosphate classifications: their numbers fall in the same series.'),
    -- Everything else closes land.
    ('USFS', 'USFS POWER PROJECT', '*', 'Power or reservoir project, or not clearly a power site', 'closes', false,
     'The 1955 Act did not open projects under licence or preliminary permit, and the draft rules for BLM close them. Many licences may have ended.'),
    ('USFS', 'USFS OIL SHALE', '*', 'Oil shale withdrawal', 'closes', false, 'As in the draft rules for BLM withdrawals.'),
    ('USFS', 'USFS MINERAL WITHDRAWAL', '*', 'Other mineral withdrawal or classification', 'closes', false,
     'Includes Valle Vidal, closed to claims by Public Law 109-385.'),
    ('USFS', 'USFS RECLAMATION', '*', 'Reclamation project', 'closes', false, NULL),
    ('USFS', 'USFS FLOOD CONTROL', '*', 'Flood control', 'closes', false, NULL),
    ('USFS', 'USFS WATERSHED', '*', 'Watershed protection', 'closes', false, NULL),
    ('USFS', 'USFS WATER RESERVE', '*', 'Public water reserve', 'closes', false,
     'Unlike the draft rule for BLM, which leaves these open to metals. To be reviewed.'),
    ('USFS', 'USFS STOCK DRIVEWAY', '*', 'Stock driveway', 'closes', false,
     'Unlike the draft rule for BLM, which leaves these open. To be reviewed.'),
    ('USFS', 'USFS RECREATION', '*', 'Recreation site or area', 'closes', false, NULL),
    ('USFS', 'USFS ADMINISTRATIVE SITE', '*', 'Administrative site', 'closes', false, NULL),
    ('USFS', 'USFS SITE ON OTHER LAND', '*', 'Forest Service site on another agency''s land', 'closes', false, NULL),
    ('USFS', 'USFS ROADSIDE ZONE', '*', 'Roadside zone', 'closes', false, NULL),
    ('USFS', 'USFS STREAMSIDE ZONE', '*', 'Streamside zone', 'closes', false, NULL),
    ('USFS', 'USFS GAME REFUGE', '*', 'Game refuge', 'closes', false, NULL),
    ('USFS', 'USFS BOUNDARY STRIP', '*', 'International boundary strip', 'closes', false, NULL),
    ('USFS', 'USFS WITHDRAWAL', '*', 'Forest Service withdrawal', 'closes', false,
     'No more precise kind is recorded. Closed until the order has been read.');

-- An expired withdrawal is rated as if it were still in force. An extension is
-- not always recorded, and ground is only open again once an order opens it.
INSERT INTO land.withdrawal_rule (agency, product_code, disposition, product_name, effect, use_segregation, note) VALUES
    ('USFS', '*', 'Expired', 'Withdrawal past its end date', 'closes', false,
     'Still counted: an extension may not be recorded, and an opening order is needed before claims.');
INSERT INTO land.withdrawal_rule (agency, product_code, disposition, product_name, effect, use_segregation, note)
SELECT agency, product_code, 'Expired', product_name, effect, use_segregation, note
  FROM land.withdrawal_rule WHERE agency = 'USFS' AND disposition = '*' AND effect <> 'closes';
