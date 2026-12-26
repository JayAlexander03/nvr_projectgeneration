-- Two areas of 051 that withdrawals on record already decide.
-- Afterwards run: npm run sync -- forest-areas availability cell-minerals prospectivity candidates

UPDATE land.area_law SET effect = 'open', law = '16 U.S.C. 539q(b)',
       note = 'The law closes it except parcels A and B, which the outline does not leave out. The withdrawals of BLM and the Forest Service close the rest, and leave both parcels open.'
 WHERE name LIKE 'Hermosa Creek Special%';
UPDATE land.area_law SET effect = 'open',
       note = 'The law does not mention claims. A withdrawal, a monument and a wilderness on record close all of it anyway.'
 WHERE name LIKE 'Tahquitz%';
