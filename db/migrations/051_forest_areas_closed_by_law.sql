-- National monuments, recreation areas and other areas on National Forest land that a law or a
-- proclamation closes to new claims (owner, 26 December 2026). The outlines come from the USGS
-- inventory PAD-US; which of them close land is decided here, area by area, from the law itself.
-- Afterwards run: npm run sync -- forest-areas sattitla availability cell-minerals prospectivity candidates

UPDATE meta.source SET is_active = true, title = 'National Forest monuments, recreation and other areas (USGS PAD-US)',
       url = 'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Manager_Name_PADUS/FeatureServer/0',
       notes = 'PAD-US 4.1, with the Forest Service''s own outlines of October 2024; its own server does not answer. Only areas that land.area_law lists are loaded.'
 WHERE code = 'usfs_designated';
INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('sattitla', 'Sattitla Highlands National Monument (one-time copy)',
     'https://services1.arcgis.com/754BERmVIq3RqSf8/arcgis/rest/services/Sattitla_National_Monument/FeatureServer/11',
     'arcgis', 'Proclaimed in January 2025, after PAD-US 4.1. No agency layer with its outline answers; this is a public copy on another account. It measures 229,371 acres with private land; the proclamation says 224,676 federal acres.');

CREATE TABLE land.area_law (
    name     text PRIMARY KEY,   -- as PAD-US spells it
    title    text NOT NULL,      -- as the app shows it
    kind     text NOT NULL,
    effect   text NOT NULL CHECK (effect IN ('closes', 'check', 'open')),
    law      text NOT NULL,
    note     text CHECK (effect <> 'check' OR note IS NOT NULL),
    reviewed boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE land.area_law IS 'Whether the law of an area closes it to new claims. check: counts as open, drawn with a warning. open: not loaded.';

ALTER TABLE land.designation ADD COLUMN law text, ADD COLUMN plat_note text,
    ADD CHECK (plat_note IS NULL OR NOT closes_land);
COMMENT ON COLUMN land.designation.plat_note IS 'Counted as open, but the law may close it: why. Such an area is not a wilderness study area.';

INSERT INTO land.area_law (name, title, kind, effect, law, note) VALUES
    ('Berryessa Snow Mountain National Monument', 'Berryessa Snow Mountain National Monument', 'national_monument', 'closes', 'Proclamation 9298 (2015), enlarged 2024 (89 FR 39531)', NULL),
    ('Browns Canyon National Monument', 'Browns Canyon National Monument', 'national_monument', 'closes', 'Proclamation of February 2015 (80 FR 9975)', NULL),
    ('Camp Hale - Continental Divide National Monument', 'Camp Hale - Continental Divide National Monument', 'national_monument', 'closes', 'Proclamation of October 2022 (87 FR 63381)', NULL),
    ('Chimney Rock National Monument', 'Chimney Rock National Monument', 'national_monument', 'closes', 'Proclamation of September 2012 (77 FR 59275)', NULL),
    ('Giant Sequoia National Monument', 'Giant Sequoia National Monument', 'national_monument', 'closes', 'Proclamation 7295 (2000)', NULL),
    ('Gila Cliff Dwellings National Monument', 'Gila Cliff Dwellings National Monument', 'national_monument', 'closes', '43 CFR 3811.2-2; Proclamation 3467 (1962)', NULL),
    ('Saint Francis Dam National Monument', 'Saint Francis Dam Disaster National Monument', 'national_monument', 'open', 'Public Law 116-9, section 1111', 'Its law closes nothing to claims.'),
    ('San Gabriel Mountains National Monument', 'San Gabriel Mountains National Monument', 'national_monument', 'closes', 'Proclamation 9194 (2014), enlarged 2024 (89 FR 40361)', NULL),
    ('Sand To Snow National Monument', 'Sand to Snow National Monument', 'national_monument', 'closes', 'Proclamation of February 2016 (81 FR 8379)', NULL),
    ('Santa Rosa And San Jacinto National Monument', 'Santa Rosa and San Jacinto Mountains National Monument', 'national_monument', 'closes', 'Public Law 106-351, section 5(i)', NULL),
    ('Mount St. Helens National Volcanic Monument', 'Mount St. Helens National Volcanic Monument', 'national_monument', 'closes', 'Public Law 97-243, section 4(f)', NULL),
    ('Newberry National Volcanic Monument', 'Newberry National Volcanic Monument', 'national_monument', 'closes', 'Public Law 101-522, section 4(a)', NULL),
    ('Bears Ears National Monument', 'Bears Ears National Monument', 'national_monument', 'open', 'Proclamation 11043 (2026)', 'Not closed from here: this outline is older than the reduction of July 2026. The part that is left comes from BLM (step monuments).'),
    ('Arapaho National Recreation Area', 'Arapaho National Recreation Area', 'recreation_area', 'open', '16 U.S.C. 460jj', 'Its law closes nothing; older reservoir withdrawals close parts, and come from BLM.'),
    ('Ashley Karst National Recreation And Geologic Area National Recreation Area', 'Ashley Karst National Recreation and Geologic Area', 'recreation_area', 'closes', '16 U.S.C. 460bbbb', NULL),
    ('Flaming Gorge National Recreation Area', 'Flaming Gorge National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460v-4', NULL),
    ('Hells Canyon National Recreation Area', 'Hells Canyon National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460gg-8', NULL),
    ('Jemez National Recreation Area', 'Jemez National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460jjj-2', NULL),
    ('Molas Pass Recreation Area National Recreation Area', 'Molas Pass Recreation Area', 'recreation_area', 'open', '16 U.S.C. 539q(f)', 'Its law closes nothing. BLM records a closure all the same, and that one counts.'),
    ('Mount Baker National Recreation Area', 'Mount Baker National Recreation Area', 'recreation_area', 'open', '16 U.S.C. 460pp', 'Its law closes nothing. BLM records a closure all the same, and that one counts.'),
    ('Mount Hood National Recreation Area', 'Mount Hood National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460uuu(g)', NULL),
    ('Oregon Dunes National Recreation Area', 'Oregon Dunes National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460z-8', NULL),
    ('Rattlesnake National Recreation Area', 'Rattlesnake National Recreation Area', 'recreation_area', 'open', '16 U.S.C. 460ll', 'Only the wilderness inside it is closed, and comes from the wilderness layer.'),
    ('Sawtooth National Recreation Area', 'Sawtooth National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460aa-9', NULL),
    ('Smith River National Recreation Area', 'Smith River National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460bbb-6', NULL),
    ('Spring Mountains National Recreation Area', 'Spring Mountains National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460hhh-6, except the west half and the west half of the east half of section 27, T23S R58E', NULL),
    ('Whiskeytown Shasta-Trinity National Recreation Area', 'Whiskeytown-Shasta-Trinity National Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460q-5', NULL),
    ('Oregon Cascades Recreation Area Recreation Area', 'Oregon Cascades Recreation Area', 'recreation_area', 'closes', '16 U.S.C. 460oo(d)', NULL),
    ('Gates Of The Columbia River Gorge Special Management Area', 'Columbia River Gorge, Gates Special Management Area', 'other', 'closes', '16 U.S.C. 544f(b)', NULL),
    ('Wind Mountain Special Management Area', 'Columbia River Gorge, Wind Mountain Special Management Area', 'other', 'closes', '16 U.S.C. 544f(b)', NULL),
    ('Burdoin Mountain Special Management Area', 'Columbia River Gorge, Burdoin Mountain Special Management Area', 'other', 'closes', '16 U.S.C. 544f(b)', NULL),
    ('Rowena Special Management Area', 'Columbia River Gorge, Rowena Special Management Area', 'other', 'closes', '16 U.S.C. 544f(b)', NULL),
    ('Columbia River Gorge National Scenic Area', 'Columbia River Gorge National Scenic Area', 'other', 'open', '16 U.S.C. 544f(b)', 'Only its special management areas are closed.'),
    ('Mono Basin National Scenic Area', 'Mono Basin National Scenic Area', 'other', 'closes', '16 U.S.C. 543c(g)', NULL),
    ('Cascade Head National Scenic And Research Area', 'Cascade Head National Scenic and Research Area', 'other', 'closes', '16 U.S.C. 541f', NULL),
    ('North Cascades National Scenic Area', 'North Cascades National Scenic Area', 'other', 'open', 'Public Law 98-339, section 8', 'Its law closes nothing; the Methow withdrawal closes the eastern end, and comes from the withdrawals.'),
    ('Opal Creek National Scenic Recreation Area', 'Opal Creek Scenic Recreation Area', 'other', 'closes', '16 U.S.C. 545b(d)', NULL),
    ('Rocky Mountain Front Conservation Management Area', 'Rocky Mountain Front Conservation Management Area', 'other', 'closes', 'Public Law 109-432, division C, section 403', NULL),
    ('Bowen Gulch Protection Area (National)', 'Bowen Gulch Protection Area', 'other', 'closes', '16 U.S.C. 539j(c)', NULL),
    ('James Peak Protection Area (National)', 'James Peak Protection Area', 'other', 'closes', '16 U.S.C. 539l', NULL),
    ('Cultus Creek Protection Area (National)', 'Cultus Creek Protection Area', 'other', 'closes', 'Public Law 111-11, section 1205', NULL),
    ('Upper Big Bottom Protection Area (National)', 'Upper Big Bottom Protection Area', 'other', 'closes', 'Public Law 111-11, section 1205', NULL),
    ('Cabin Creek Wildlife And Recreation Management Area', 'Cabin Creek Wildlife and Recreation Management Area', 'other', 'closes', 'Public Law 98-140', NULL),
    ('Wyoming Range Withdrawal Area Special Designated Area', 'Wyoming Range Withdrawal Area', 'other', 'closes', 'Public Law 111-11, section 3202', NULL),
    ('Hermosa Creek Special Management Area', 'Hermosa Creek Special Management Area', 'other', 'closes', '16 U.S.C. 539q(b), except parcels A and B of its map', NULL),
    ('Fossil Ridge Recreation Management Area', 'Fossil Ridge Recreation Management Area', 'other', 'closes', '16 U.S.C. 539i(c)', NULL),
    ('Kelly Butte Special Management Area', 'Kelly Butte Special Management Area', 'other', 'closes', '16 U.S.C. 539k(b)', NULL),
    ('Kings River Special Management Area', 'Kings River Special Management Area', 'other', 'closes', '16 U.S.C. 539g(d)', NULL),
    ('Tabeguache Special Management Area', 'Tabeguache Special Management Area', 'other', 'closes', 'Public Law 103-77, section 9', NULL),
    ('Piedra Special Management Area', 'Piedra Special Management Area', 'other', 'closes', 'Public Law 103-77, section 9', NULL),
    ('Roubideau Special Management Area', 'Roubideau Special Management Area', 'other', 'closes', 'Public Law 103-77, section 9', NULL),
    ('Apache Leap Special Management Area Special Management Area', 'Apache Leap Special Management Area', 'other', 'closes', '16 U.S.C. 539p(f)', NULL),
    ('T''Uf Shur Bien Preservation Trust Area Special Designated Area', 'T''uf Shur Bien Preservation Trust Area', 'other', 'closes', '16 U.S.C. 539m-2(e)', NULL),
    ('Ancient Bristlecone Pine Forest Protection Area (National)', 'Ancient Bristlecone Pine Forest', 'other', 'closes', '16 U.S.C. 539o', NULL),
    ('Grand Canyon Preserve National Game Refuge', 'Grand Canyon Game Preserve', 'other', 'closes', '16 U.S.C. 684; Pathfinder Mines v. Hodel, 811 F.2d 1288 (9th Cir. 1987)', NULL),
    ('Crystal Springs Watershed Protection Area (National)', 'Crystal Springs Watershed', 'other', 'check', '16 U.S.C. 539n', 'The law closes this land to claims once a land exchange at Mount Hood is complete. In 2026 no sign of its completion was found.'),
    ('Frank And Jeanne Moore Wild Steelhead Special Management Area Special Management Area', 'Frank and Jeanne Moore Wild Steelhead Special Management Area', 'other', 'check', '16 U.S.C. 539s', 'The law of 2019 most likely closes this whole area to claims, but its wording is faulty.'),
    ('Tahquitz National Game Refuge', 'Tahquitz National Game Refuge', 'other', 'check', '16 U.S.C. 689', 'The law does not mention claims here, but a court held a similar game refuge in Arizona closed to them.'),
    ('Sheep Mountain Game Refuge National Game Refuge', 'Sheep Mountain Game Refuge', 'other', 'check', '43 Stat. 594 (1924)', 'The law does not mention claims here, but a court held a similar game refuge in Arizona closed to them.');
