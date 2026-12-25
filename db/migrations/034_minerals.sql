-- Commodities can be added and removed (owner, 26 December 2026). The minerals on offer are those of the mineral
-- records, grouped; each says whether it is on the 2025 list of critical minerals and how it is held on federal land.

CREATE TABLE app.mineral (
  code         text PRIMARY KEY CHECK (code ~ '^[a-z0-9]+$'),
  name         text NOT NULL,
  record_names text[] NOT NULL,          -- as in geo.mrds_commodity
  is_critical  boolean NOT NULL,         -- USGS, 2025 List of Critical Minerals (60), 6 November 2025
  is_metal     boolean NOT NULL,         -- counts as a metal under "closed except to metals": whatever is claimed (owner)
  metals_doubt text,
  holding      text NOT NULL CHECK (holding IN ('claim', 'depends', 'lease', 'sale')),
  holding_note text CHECK ((holding = 'claim') = (holding_note IS NULL)),
  CHECK (is_metal OR metals_doubt IS NULL)
);
COMMENT ON TABLE app.mineral IS 'The minerals the Commodities page offers. holding: staked with a claim, depends on the kind, leased or sold by BLM. From the pages of BLM on locatable, saleable and leasable minerals, and 43 CFR 3501.5 and 3830.12, read 26 December 2026; a first reading, for the geologist to check.';

INSERT INTO app.mineral (code, name, record_names, is_critical, is_metal, metals_doubt, holding, holding_note)
  SELECT code, name, mrds_aliases, code <> 'au', is_metal, metals_doubt, 'claim', NULL FROM app.commodity;
INSERT INTO app.mineral (code, name, record_names, is_critical, is_metal, metals_doubt, holding, holding_note) VALUES
  ('al', 'Aluminum', ARRAY['Aluminum'], true, true, NULL, 'claim', NULL),
  ('sb', 'Antimony', ARRAY['Antimony'], true, true, NULL, 'claim', NULL),
  ('as', 'Arsenic', ARRAY['Arsenic'], true, true, 'No ruling was found on whether arsenic counts as metalliferous. A claim there could be void: ask the BLM state office before staking.', 'claim', NULL),
  ('asb', 'Asbestos', ARRAY['Asbestos'], false, true, 'Asbestos is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('ba', 'Barite', ARRAY['Barium-Barite'], true, true, 'Barite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('bentonite', 'Bentonite', ARRAY['Bentonite', 'Montmorillonite', 'Hectorite'], false, false, NULL, 'depends', 'Common bentonite on federal land is sold by BLM, not staked. Only uncommon kinds can be claimed, decided case by case: ask the BLM state office.'),
  ('be', 'Beryllium', ARRAY['Beryllium'], true, true, 'No ruling was found on whether beryllium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.', 'claim', NULL),
  ('bi', 'Bismuth', ARRAY['Bismuth'], true, true, NULL, 'claim', NULL),
  ('b', 'Boron', ARRAY['Boron-Borates'], true, false, NULL, 'depends', 'Some borates on federal land are leased from BLM as sodium minerals, not staked: ask the BLM state office which kind it is.'),
  ('cd', 'Cadmium', ARRAY['Cadmium'], false, true, NULL, 'claim', NULL),
  ('cs', 'Cesium', ARRAY['Cesium'], true, true, 'No ruling was found on whether cesium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.', 'claim', NULL),
  ('cr', 'Chromium', ARRAY['Chromium'], true, true, NULL, 'claim', NULL),
  ('clay', 'Clay', ARRAY['Clay', 'Brick Clay', 'Fire Clay (Refractory)', 'Ball Clay', 'Fullers Earth', 'Bloating Material', 'Chlorite'], false, false, NULL, 'depends', 'Common clay on federal land is sold by BLM, not staked. Only uncommon kinds can be claimed, decided case by case: ask the BLM state office.'),
  ('coal', 'Coal', ARRAY['Coal', 'Lignite', 'Bituminous', 'Subbituminous', 'Anthracite'], false, false, NULL, 'lease', 'Coal on federal land is leased from BLM, not staked with a claim, so it has no ground to stake. Of coal, only metallurgical coal is on the list of critical minerals.'),
  ('co', 'Cobalt', ARRAY['Cobalt'], true, true, NULL, 'claim', NULL),
  ('corundum', 'Corundum and emery', ARRAY['Corundum', 'Emery'], false, true, 'Corundum and emery are nonmetallic minerals, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('stone', 'Crushed and common stone', ARRAY['Stone', 'Stone, Crushed/Broken', 'Limestone, Crushed/Broken', 'Sandstone, Crushed/Broken', 'Aggregate, Light Weight'], false, false, NULL, 'sale', 'Crushed and common stone on federal land is sold by BLM, not staked with a claim, so it has no ground to stake.'),
  ('diatomite', 'Diatomite', ARRAY['Diatomite'], false, true, 'Diatomite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('dimstone', 'Dimension stone', ARRAY['Stone, Dimension', 'Granite', 'Granite, Dimension', 'Marble, Dimension', 'Slate, Dimension', 'Flagstone', 'Limestone, Dimension', 'Sandstone, Dimension', 'Travertine'], false, false, NULL, 'depends', 'Common dimension stone on federal land is sold by BLM, not staked. Only uncommon kinds can be claimed, decided case by case: ask the BLM state office.'),
  ('feldspar', 'Feldspar', ARRAY['Feldspar'], false, true, 'Feldspar is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('ga', 'Gallium', ARRAY['Gallium'], true, true, NULL, 'claim', NULL),
  ('garnet', 'Garnet', ARRAY['Garnet'], false, true, 'Garnet is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('gems', 'Gemstones', ARRAY['Gemstone', 'Semiprecious Gemstone', 'Diamond', 'Sapphire', 'Ruby'], false, true, 'Gemstones are nonmetallic minerals, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('ge', 'Germanium', ARRAY['Germanium'], true, true, NULL, 'claim', NULL),
  ('graphite', 'Graphite', ARRAY['Graphite'], true, true, 'Graphite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('gypsum', 'Gypsum', ARRAY['Gypsum-Anhydrite', 'Gypsum-Anhydrite, Alabaster'], false, false, NULL, 'depends', 'Gypsum fit for wallboard, plaster or high-purity uses can be claimed. Other gypsum on federal land is sold by BLM, not staked.'),
  ('hf', 'Hafnium', ARRAY['Hafnium'], true, true, NULL, 'claim', NULL),
  ('in', 'Indium', ARRAY['Indium'], true, true, NULL, 'claim', NULL),
  ('fe', 'Iron', ARRAY['Iron'], false, true, NULL, 'claim', NULL),
  ('kaolin', 'Kaolin', ARRAY['Kaolin'], false, false, NULL, 'depends', 'Common kaolin on federal land is sold by BLM, not staked. Only uncommon kinds can be claimed, decided case by case: ask the BLM state office.'),
  ('kyanite', 'Kyanite', ARRAY['Kyanite'], false, true, 'Kyanite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('pb', 'Lead', ARRAY['Lead'], true, true, NULL, 'claim', NULL),
  ('limestone', 'Limestone and dolomite', ARRAY['Limestone, General', 'Limestone, High Calcium', 'Limestone, Ultra Pure', 'Dolomite'], false, false, NULL, 'depends', 'Limestone of chemical or metallurgical grade, or fit for cement, can be claimed. Other limestone and dolomite on federal land are sold by BLM, not staked, unless of an uncommon kind.'),
  ('li', 'Lithium', ARRAY['Lithium'], true, true, 'No ruling was found on whether lithium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.', 'claim', NULL),
  ('magnesite', 'Magnesite', ARRAY['Magnesite', 'Magnesium Compounds'], true, true, 'Magnesite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('mn', 'Manganese', ARRAY['Manganese'], true, true, NULL, 'claim', NULL),
  ('hg', 'Mercury', ARRAY['Mercury'], false, true, NULL, 'claim', NULL),
  ('mica', 'Mica', ARRAY['Mica'], false, true, 'Mica is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('mo', 'Molybdenum', ARRAY['Molybdenum'], false, true, NULL, 'claim', NULL),
  ('ni', 'Nickel', ARRAY['Nickel', 'Nickel Laterite'], true, true, NULL, 'claim', NULL),
  ('nb', 'Niobium', ARRAY['Niobium (Columbium)'], true, true, NULL, 'claim', NULL),
  ('olivine', 'Olivine', ARRAY['Olivine'], false, true, 'Olivine is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('perlite', 'Perlite', ARRAY['Perlite'], false, true, 'Perlite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('p', 'Phosphate', ARRAY['Phosphorus-Phosphates'], true, false, NULL, 'lease', 'Phosphate on federal land is leased from BLM, not staked with a claim, so it has no ground to stake.'),
  ('pge', 'Platinum group metals', ARRAY['PGE', 'Platinum', 'Palladium', 'Rhodium', 'Iridium', 'Ruthenium', 'Osmium'], true, true, NULL, 'claim', NULL),
  ('k', 'Potash', ARRAY['Potassium', 'Potassium, Potash'], true, false, NULL, 'lease', 'Potash on federal land is leased from BLM, not staked with a claim, so it has no ground to stake.'),
  ('pumice', 'Pumice and volcanic materials', ARRAY['Pumice', 'Volcanic Materials'], false, false, NULL, 'depends', 'Block pumice, with a side of 2 inches or more, can be claimed. Common pumice, cinders and other volcanic materials on federal land are sold by BLM, not staked.'),
  ('re', 'Rhenium', ARRAY['Rhenium'], true, true, NULL, 'claim', NULL),
  ('rb', 'Rubidium', ARRAY['Rubidium'], true, true, 'No ruling was found on whether rubidium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.', 'claim', NULL),
  ('sandgravel', 'Sand and gravel', ARRAY['Sand and Gravel, Construction', 'Sand'], false, false, NULL, 'sale', 'Sand and gravel on federal land are sold by BLM, not staked with a claim, so they have no ground to stake.'),
  ('sc', 'Scandium', ARRAY['Scandium'], true, true, NULL, 'claim', NULL),
  ('se', 'Selenium', ARRAY['Selenium'], false, true, 'No ruling was found on whether selenium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.', 'claim', NULL),
  ('silica', 'Silica and quartz', ARRAY['Silica', 'Quartz', 'Sand and Gravel, Industrial', 'Silica, Ferrosilicon'], false, false, NULL, 'depends', 'Common silica and quartz on federal land are sold by BLM, not staked. Only uncommon kinds can be claimed, decided case by case: ask the BLM state office. Silicon, made from pure silica, is on the list of critical minerals.'),
  ('na', 'Sodium minerals and salt', ARRAY['Sodium', 'Sodium Carbonate', 'Sodium Sulfate', 'Soda Ash', 'Salt', 'Halite'], false, false, NULL, 'lease', 'Sodium minerals and salt on federal land are leased from BLM, not staked with a claim, so they have no ground to stake.'),
  ('sr', 'Strontium', ARRAY['Strontium'], false, true, 'Strontium is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('s', 'Sulfur', ARRAY['Sulfur'], false, false, NULL, 'depends', 'On public land in New Mexico and Louisiana, and on acquired land everywhere, sulfur is leased from BLM. Elsewhere it is staked with a claim.'),
  ('talc', 'Talc and soapstone', ARRAY['Talc-Soapstone'], false, true, 'Talc and soapstone are nonmetallic minerals, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('ta', 'Tantalum', ARRAY['Tantalum'], true, true, NULL, 'claim', NULL),
  ('te', 'Tellurium', ARRAY['Tellurium'], true, true, 'No ruling was found on whether tellurium counts as metalliferous. A claim there could be void: ask the BLM state office before staking.', 'claim', NULL),
  ('tl', 'Thallium', ARRAY['Thallium'], false, true, NULL, 'claim', NULL),
  ('th', 'Thorium', ARRAY['Thorium'], false, true, NULL, 'claim', NULL),
  ('sn', 'Tin', ARRAY['Tin'], true, true, NULL, 'claim', NULL),
  ('ti', 'Titanium', ARRAY['Titanium', 'Titanium, Metal', 'Titanium-Heavy Minerals'], true, true, NULL, 'claim', NULL),
  ('w', 'Tungsten', ARRAY['Tungsten', 'Tungsten, Mill Concentrate'], true, true, NULL, 'claim', NULL),
  ('u', 'Uranium', ARRAY['Uranium'], true, true, NULL, 'claim', NULL),
  ('v', 'Vanadium', ARRAY['Vanadium'], true, true, NULL, 'claim', NULL),
  ('vermiculite', 'Vermiculite', ARRAY['Vermiculite'], false, true, 'Vermiculite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('wollastonite', 'Wollastonite', ARRAY['Wollastonite'], false, true, 'Wollastonite is a nonmetallic mineral, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('zeolites', 'Zeolites', ARRAY['Zeolites'], false, true, 'Zeolites are nonmetallic minerals, so a claim there would probably be void: ask the BLM state office before staking.', 'claim', NULL),
  ('zn', 'Zinc', ARRAY['Zinc'], true, true, NULL, 'claim', NULL),
  ('zr', 'Zirconium', ARRAY['Zirconium'], true, true, NULL, 'claim', NULL);

-- removed_at: no longer followed. The row, its settings and its scores stay, for its candidates and for the day it comes back.
ALTER TABLE app.commodity ADD COLUMN removed_at timestamptz;
ALTER TABLE app.commodity ADD FOREIGN KEY (code) REFERENCES app.mineral (code);
UPDATE app.commodity c SET is_critical = m.is_critical FROM app.mineral m WHERE m.code = c.code;

-- What the pages show: every commodity followed, and one no longer followed while a candidate is for it.
CREATE VIEW app.commodity_shown AS
SELECT c.*, m.holding, m.holding_note, c.removed_at IS NULL AS followed
  FROM app.commodity c JOIN app.mineral m USING (code)
 WHERE c.removed_at IS NULL OR EXISTS (SELECT 1 FROM app.candidate d WHERE d.commodity_code = c.code);

-- As before (032), without what is leased or sold: that has no ground to stake.
CREATE OR REPLACE VIEW app.section_ground AS
SELECT g.*, (g.metals_doubt AND g.open_nonmetal < limits.open) AS doubtful
  FROM (SELECT (SELECT value::int FROM meta.setting WHERE key = 'ground_min_evidence') AS evidence,
               (SELECT value::int FROM meta.setting WHERE key = 'ground_min_open') AS open) AS limits
 CROSS JOIN LATERAL (
       SELECT m.cell_id AS section_id, m.commodity_code, round(m.score::numeric)::int AS evidence,
              round((CASE WHEN c.is_metal THEN l.avail_metal ELSE l.avail_nonmetal END)::numeric)::int AS open,
              round(l.avail_nonmetal::numeric)::int AS open_nonmetal, c.is_metal AND c.metals_doubt IS NOT NULL AS metals_doubt,
              coalesce(k.claims, 0) > 0 AS staked
         FROM app.cell_mrds m
         JOIN app.commodity c ON c.code = m.commodity_code
         JOIN app.mineral n ON n.code = c.code AND n.holding IN ('claim', 'depends')
         JOIN app.cell_land l ON l.grid_level = 'section' AND l.cell_id = m.cell_id
         LEFT JOIN app.cell_staking k ON k.grid_level = 'section' AND k.cell_id = m.cell_id
        WHERE m.grid_level = 'section') AS g
 WHERE g.evidence >= limits.evidence AND g.open >= limits.open;
