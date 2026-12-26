-- Strips along wild rivers (owner, 27 December 2026). The Wild and Scenic Rivers Act closes federal land within a quarter
-- mile of the bank of a river classed wild to new claims; a scenic or recreational one stays open unless its own law closes it.
-- Afterwards run: npm run sync -- forest-rivers rivers availability cell-minerals prospectivity candidates

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('usfs_rivers', 'Wild and scenic rivers on National Forest land (USGS PAD-US)',
     'https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Manager_Name_PADUS/FeatureServer/0',
     'arcgis', 'PAD-US 4.1, with the Forest Service''s own corridors of October 2024. A corridor is drawn as published; a few reach further than a quarter mile.'),
    ('blm_rivers', 'BLM wild and scenic rivers',
     'https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_NLCS_WSR/MapServer/0',
     'arcgis', 'Lines. The app draws a quarter mile on each side, measured from the line and not from the bank.');

CREATE TABLE land.river (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_code text NOT NULL REFERENCES meta.source(code),
    name        text NOT NULL,   -- as the source spells it
    state       text,
    class       text NOT NULL CHECK (class IN ('wild', 'scenic', 'recreational')),
    geom        geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX river_geom_idx ON land.river USING gist (geom);
COMMENT ON TABLE land.river IS 'Designated rivers of every class, as the sources give them. land.draw_rivers() makes the closures from it.';

CREATE TABLE land.river_law (
    source_code text NOT NULL REFERENCES meta.source(code),
    name        text NOT NULL,   -- as the source spells it
    state       text NOT NULL,
    closes      boolean NOT NULL DEFAULT true,
    law         text NOT NULL,
    note        text CHECK (closes OR note IS NOT NULL),
    reviewed    boolean NOT NULL DEFAULT false,
    PRIMARY KEY (source_code, name, state)
);
COMMENT ON TABLE land.river_law IS 'Rivers that do not follow the general rule. closes: its own law closes it in every class, not only where wild. Not closes: this source has its classes wrong, so nothing is closed from here.';

INSERT INTO land.river_law (source_code, name, state, law)
SELECT 'usfs_rivers', name || ' Wild and Scenic River', state, law FROM (VALUES
    ('Chetco, Oregon', 'OR', '16 U.S.C. 1274(a)(69)(B)'),
    ('Whychus Creek, Oregon', 'OR', '16 U.S.C. 1274(a)(102)(B)'),
    ('Elk', 'OR', 'Public Law 116-9, section 1205(a)(5)(A)'),
    ('Elk, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(A)'),
    ('Merced, California', 'CA', '16 U.S.C. 1280(a)(iii) and 1274(a)(62)(C)'),
    ('East Fork Jemez, New Mexico', 'NM', '16 U.S.C. 1274(a)(109)'),
    ('Pecos, New Mexico', 'NM', '16 U.S.C. 1274(a)(110)'),
    ('Nestucca River, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('Walker Creek, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('North Fork Silver Creek, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('Jenny Creek, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('Spring Creek, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('Lobster Creek, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('Elk Creek, Oregon', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)')) AS r (name, state, law);

INSERT INTO land.river_law (source_code, name, state, law) VALUES
    ('blm_rivers', 'Merced Wild and Scenic River', 'CA', '16 U.S.C. 1280(a)(iii) and 1274(a)(62)(C)'),
    ('blm_rivers', 'Molalla River', 'OR', '16 U.S.C. 1274(a)(216)(B)'),
    ('blm_rivers', 'Table Rock Fork', 'OR', '16 U.S.C. 1274(a)(216)(B)'),
    ('blm_rivers', 'Bald Mountain Creek', 'OR', 'Public Law 116-9, section 1205(a)(5)(A)'),
    ('blm_rivers', 'Nestucca River', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('blm_rivers', 'Walker Creek', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('blm_rivers', 'North Fork Silver Creek', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('blm_rivers', 'Spring Creek', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('blm_rivers', 'Lobster Creek', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    ('blm_rivers', 'Elk Creek', 'OR', 'Public Law 116-9, section 1205(a)(5)(B)'),
    -- Two creeks of this name, both closed: one of them flows into the Rogue.
    ('blm_rivers', 'Jenny Creek', 'OR', 'Public Law 116-9, section 1205(a)');
-- The streams that flow into the Rogue. Those that are wild throughout need no row.
INSERT INTO land.river_law (source_code, name, state, law)
SELECT 'blm_rivers', name, 'OR', 'Public Law 116-9, section 1205(a)(1)(C)' FROM unnest(ARRAY[
    'Bailey Creek', 'Big Windy Creek', 'Dulog Creek', 'East Fork Big Windy Creek', 'East Fork Kelsey Creek', 'East Fork Rum Creek',
    'East Fork Whisky Creek', 'Hewitt Creek', 'Howard Creek', 'Little Windy Creek', 'Long Gulch', 'Missouri Creek', 'Mule Creek',
    'Rum Creek', 'Slide Creek', 'Whisky Creek']) AS name;

-- BLM's lines have the classes of these wrong, and the Forest Service's corridors cover all that is wild of them.
INSERT INTO land.river_law (source_code, name, state, closes, law, note) VALUES
    ('blm_rivers', 'Saint Joe River', 'ID', false, '16 U.S.C. 1274(a)(23)', 'BLM has wild and recreational the wrong way round: the law makes the river wild above Spruce Tree Campground.'),
    ('blm_rivers', 'Smith Wild and Scenic River', 'CA', false, '16 U.S.C. 1274(a)', 'BLM marks 298 miles as wild. Some 78 are.'),
    ('blm_rivers', 'Fuller Mill Creek Wild and Scenic River', 'CA', false, '16 U.S.C. 1274(a)(201)', 'BLM marks most of it as wild. By law it is scenic and recreational.');

-- Closes the wild rivers and the listed ones. Where the Forest Service draws a corridor of the same river as scenic or
-- recreational, that class decides and not BLM's. The corridor of another river that it meets changes nothing.
CREATE FUNCTION land.draw_rivers() RETURNS void LANGUAGE sql AS $$
    DELETE FROM land.designation WHERE source_code IN ('usfs_rivers', 'blm_rivers');
    INSERT INTO land.designation (kind, name, agency, source_code, closes_land, law, geom)
    SELECT 'wild_scenic_river', name, CASE source_code WHEN 'usfs_rivers' THEN 'USFS' ELSE 'BLM' END, source_code, true, law, ST_Multi(piece)
      FROM (SELECT name, source_code, law, ST_Subdivide(ST_CollectionExtract(
                     CASE WHEN source_code = 'blm_rivers' AND other IS NOT NULL THEN ST_Difference(geom, other) ELSE geom END, 3), 256) AS piece
              FROM (SELECT x.*, (SELECT ST_Union(f.geom) FROM land.river f
                                  WHERE x.source_code = 'blm_rivers' AND f.source_code = 'usfs_rivers' AND f.class <> 'wild' AND ST_Intersects(f.geom, x.geom)
                                    AND starts_with(lower(x.name), lower(split_part(regexp_replace(f.name, ' Wild and Scenic River$', '', 'i'), ',', 1)))) AS other
                      FROM (SELECT r.source_code, regexp_replace(r.name, ' (National )?Wild (and|&) Scenic River$', '', 'i') AS name,
                                   coalesce(l.law, '16 U.S.C. 1280(a)(iii)') AS law, ST_Union(r.geom) AS geom
                              FROM land.river r LEFT JOIN land.river_law l USING (source_code, name, state)
                             WHERE coalesce(l.closes, r.class = 'wild') GROUP BY 1, 2, 3) AS x) AS y) AS z
     WHERE ST_Dimension(piece) = 2;
$$;
