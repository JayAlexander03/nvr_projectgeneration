-- The Rules page: the owner's own settings over the land layers (owner, 27 December 2026).
-- National, then State, then Special: the narrower one decides. Nothing here changes what the sources or the
-- reading of the laws say; src/land-rules.js lays the settings over it and can take them off again.
-- Afterwards run: npm run sync -- rules

-- What a setting changed is kept beside it: `was` holds the values before, `geom_full` the shape before an area was cut out of it.
ALTER TABLE land.surface
    ADD COLUMN was jsonb, ADD COLUMN geom_full geometry(MultiPolygon, 4326), ADD COLUMN rule_id integer,
    ADD COLUMN made_by_rule boolean NOT NULL DEFAULT false;
ALTER TABLE land.designation
    ADD COLUMN was jsonb, ADD COLUMN geom_full geometry(MultiPolygon, 4326), ADD COLUMN rule_id integer,
    ADD COLUMN made_by_rule boolean NOT NULL DEFAULT false;
ALTER TABLE land.withdrawal
    ADD COLUMN was jsonb, ADD COLUMN geom_full geometry(MultiPolygon, 4326), ADD COLUMN rule_id integer;
CREATE INDEX surface_ruled_idx ON land.surface (id) WHERE was IS NOT NULL OR made_by_rule;
CREATE INDEX designation_ruled_idx ON land.designation (id) WHERE was IS NOT NULL OR made_by_rule;
CREATE INDEX withdrawal_ruled_idx ON land.withdrawal (id) WHERE was IS NOT NULL;
CREATE INDEX surface_agency_idx ON land.surface (agency_code);

ALTER TABLE land.withdrawal DROP CONSTRAINT withdrawal_effect_basis_check;
ALTER TABLE land.withdrawal ADD CONSTRAINT withdrawal_effect_basis_check CHECK (effect_basis IN ('case', 'segregation', 'type', 'rule'));
ALTER TABLE land.designation DROP CONSTRAINT designation_kind_check;
ALTER TABLE land.designation ADD CONSTRAINT designation_kind_check CHECK (kind IN (
    'wilderness', 'wilderness_study_area', 'national_monument', 'conservation_area', 'acec', 'wild_scenic_river',
    'recreation_area', 'acquired_land', 'other', 'own_area', 'manager_doubt'));

-- An area the owner added: from a file or a public map address.
CREATE TABLE app.land_area (
    id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    level       text NOT NULL CHECK (level IN ('state', 'special')),
    state       text,
    law         text,
    origin      text NOT NULL,          -- the file name, or the address
    layer_where text,                   -- the condition used at that address
    acres       double precision NOT NULL,
    geom        geometry(MultiPolygon, 4326) NOT NULL,
    added_at    timestamptz NOT NULL DEFAULT now(),
    removed_at  timestamptz,            -- kept, so that a removal can be undone
    CHECK (level = 'special' OR state IS NOT NULL)
);
CREATE INDEX land_area_geom_idx ON app.land_area USING gist (geom);

-- The settings in force. A subject without a row follows the wider one, and last the app's own reading.
CREATE TABLE app.land_rule (
    id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    layer       text NOT NULL CHECK (layer IN ('surface', 'designation', 'withdrawal', 'area')),
    category    text NOT NULL,          -- agency code, kind, 'BLM:231201', or the number of an own area
    state       text NOT NULL DEFAULT '',
    item        text NOT NULL DEFAULT '', -- the name of one area, or one case number
    setting     text NOT NULL CHECK (setting IN ('closed', 'metals', 'conditional', 'open')),
    whole       boolean NOT NULL DEFAULT false, -- also sets aside the wider closures on the same ground
    reason      text,
    changed_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (layer, category, state, item),
    CHECK (setting <> 'metals' OR layer = 'withdrawal'),
    CHECK (NOT whole OR item <> '')
);

-- Every change, in batches as they were applied, so that a batch can be undone.
CREATE TABLE app.land_rule_batch (
    id      integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at      timestamptz NOT NULL DEFAULT now(),
    note    text,
    undoes  integer REFERENCES app.land_rule_batch (id)
);
CREATE TABLE app.land_rule_change (
    batch_id    integer NOT NULL REFERENCES app.land_rule_batch (id) ON DELETE CASCADE,
    layer       text NOT NULL,
    category    text NOT NULL,
    state       text NOT NULL,
    item        text NOT NULL,
    label       text NOT NULL,          -- in words, as it was called at the time
    before      jsonb,                  -- null: it followed the wider setting
    after       jsonb,
    PRIMARY KEY (batch_id, layer, category, state, item)
);

-- `revision` counts the changes saved, `applied` the last one laid over the land; the states are those still to be scored again.
CREATE TABLE app.land_rule_state (
    only_row        boolean PRIMARY KEY DEFAULT true CHECK (only_row),
    revision        integer NOT NULL DEFAULT 0,
    applied         integer NOT NULL DEFAULT 0,
    land_states     text[] NOT NULL DEFAULT '{}',
    mineral_states  text[] NOT NULL DEFAULT '{}'
);
INSERT INTO app.land_rule_state DEFAULT VALUES;

-- How much each category holds, worked out by the step `rules`.
CREATE TABLE app.land_rule_size (
    layer       text NOT NULL,
    category    text NOT NULL,
    item        text NOT NULL DEFAULT '',
    n           integer NOT NULL,       -- areas or cases
    acres       double precision,
    closed      integer NOT NULL, metals integer NOT NULL, conditional integer NOT NULL, open integer NOT NULL,
    states      text[] NOT NULL DEFAULT '{}',
    lon         double precision, lat double precision,
    PRIMARY KEY (layer, category, item)
);

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('land_rules', 'Your land rules', 'app.land_rule', 'derived',
     'The settings made on the Rules page, laid over the land layers. The states they touch are scored again.');

-- The decisions on single cases, in words, and where the Rules page lists them.
ALTER TABLE land.withdrawal_case_rule ADD COLUMN title text, ADD COLUMN level text NOT NULL DEFAULT 'special' CHECK (level IN ('state', 'special')),
    ADD COLUMN state text;
UPDATE land.withdrawal_case_rule SET title = v.title, level = v.level, state = v.state
  FROM (VALUES
    ('COC    001269  02', 'Colorado oil shale land (Public Land Order 4522 of 1968)', 'state', 'CO'),
    ('COC    001269  04', 'Colorado oil shale land (Public Land Order 4522 of 1968)', 'state', 'CO'),
    ('COC    001269  05', 'Colorado oil shale land (Public Land Order 4522 of 1968)', 'state', 'CO'),
    ('COC    001269  08', 'Colorado oil shale land (Public Land Order 4522 of 1968)', 'state', 'CO'),
    ('WYWY105904564', 'Southwest Wyoming oil shale land (Public Land Order 4522 of 1968)', 'state', 'WY'),
    ('NVNV105892456', 'Interim record over northern Nevada', 'state', 'NV'),
    ('29F60077-4723-453A-8B3A-920A48B12A18', 'Oil and gas leasing withdrawal of 1947, northwest Wyoming', 'state', 'WY'),
    ('COCO106279155', 'Piedra', 'special', 'CO'),
    ('COCO106278685', 'Roubideau', 'special', 'CO'),
    ('CACA105843824', 'El Mirage', 'special', 'CA'),
    ('NMNM106239540', 'Placitas', 'special', 'NM'),
    ('NMNM106092934', 'Potash Reserve No. 7', 'special', 'NM')) AS v (case_number, title, level, state)
 WHERE land.withdrawal_case_rule.case_number = v.case_number;
