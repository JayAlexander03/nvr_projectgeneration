-- Six more sources, all shown beside the scores and never in them (owner, 26 December 2026; docs/state-sources-survey.md):
-- analyses of three sources, technical reports of Nevada, industrial mineral potential of Utah, and what Utah's mine list says of the geology.

-- Analyses taken by people looking for ore, or placed only on a section. They stay apart from geo.sample, whose
-- sediment and soil samples make the figure of a township.
CREATE TABLE geo.assay (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code text NOT NULL REFERENCES meta.source (code),
  number      text NOT NULL,                 -- as the source gives it; #2 behind a second one
  name        text,                          -- the number the sampler gave it
  medium      text NOT NULL CHECK (medium IN ('rock', 'sediment', 'soil', 'concentrate')),
  place       text NOT NULL CHECK (place IN ('point', 'quarter', 'section')),
  site        text,
  details     text,
  collected   text,
  state       char(2),
  in_samples  boolean NOT NULL DEFAULT false, -- the same analysis is in geo.sample
  figures     jsonb NOT NULL DEFAULT '{}',    -- ppm of the elements geo.sample has too, to tell the same analysis there
  repeats     boolean NOT NULL DEFAULT false, -- the same analysis is here from another source; not shown
  geom        geometry(Point, 4326) NOT NULL,
  UNIQUE (source_code, number)
);
CREATE INDEX assay_geom_idx ON geo.assay USING gist (geom);
COMMENT ON TABLE geo.assay IS 'Analyses of Oregon, Earth MRI and New Mexico. Replaced per source. No score and no township figure may read it.';
COMMENT ON COLUMN geo.assay.medium IS 'concentrate: worked up before it was analysed (concentrate, amalgam, bullion), or black sand, so its grade is not that of the ground.';
COMMENT ON COLUMN geo.assay.place IS 'quarter, section: the source names only that, and the point is its middle.';

CREATE TABLE geo.assay_value (
  assay_id     bigint NOT NULL REFERENCES geo.assay (id) ON DELETE CASCADE,
  mineral_code text NOT NULL REFERENCES app.mineral (code),
  kind         text NOT NULL CHECK (kind IN ('value', 'more', 'range', 'less', 'trace', 'nil')),
  ppm          real,                         -- of a range its lower end; of less, the limit
  ppm_to       real,                         -- the upper end of a range
  parts        smallint,                     -- of a sum: how many elements were measured
  PRIMARY KEY (assay_id, mineral_code),
  CHECK ((kind IN ('trace', 'nil')) = (ppm IS NULL)),
  CHECK ((kind = 'range') = (ppm_to IS NOT NULL))
);
CREATE INDEX assay_value_mineral_idx ON geo.assay_value (mineral_code);
COMMENT ON TABLE geo.assay_value IS 'Parts per million of the element; ree is the sum of the rare earths and yttrium measured, pge of platinum and palladium.';

-- What is high among these analyses themselves, for the colours of the map. Worked out at each load.
CREATE TABLE app.assay_level (
  mineral_code text PRIMARY KEY REFERENCES app.mineral (code),
  analyses     integer NOT NULL,
  high         real NOT NULL,                -- a quarter of the values found are at least this
  top          real NOT NULL                 -- one in twenty
);

CREATE TABLE geo.report (
  id          integer PRIMARY KEY,           -- the row of the source: it gives no number of its own
  source_code text NOT NULL REFERENCES meta.source (code),
  title       text NOT NULL,
  company     text,
  commodities text,
  minerals    text[] NOT NULL,
  year        integer,
  kind        text,
  url         text,
  state       char(2),
  geom        geometry(Point, 4326) NOT NULL
);
CREATE INDEX report_geom_idx ON geo.report USING gist (geom);
COMMENT ON TABLE geo.report IS 'Technical reports of mining projects (NI 43-101 and S-K 1300), a point per report. No score may read it.';

CREATE TABLE geo.potential (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code  text NOT NULL REFERENCES meta.source (code),
  mineral_code text NOT NULL REFERENCES app.mineral (code),
  what         text NOT NULL,                -- as the survey calls it: dolomite and limestone are one mineral here
  rank         text NOT NULL CHECK (rank IN ('high', 'moderate')),
  unit         text,
  age          text,
  reference    text,
  geom         geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX potential_geom_idx ON geo.potential USING gist (geom);
COMMENT ON TABLE geo.potential IS 'Ground the Utah Geological Survey ranks high or moderate for an industrial mineral. The rest is undetermined, not poor. No score may read it.';

ALTER TABLE geo.mrds ADD COLUMN geology text;
COMMENT ON COLUMN geo.mrds.geology IS 'What the source says of host rock, alteration, structure and workings. Shown only; no rule reads it.';

-- What was loaded last, for sources that say when they changed: an unchanged one is not read again.
CREATE TABLE meta.release (
  source_code text PRIMARY KEY REFERENCES meta.source (code),
  mark        text NOT NULL,
  loaded_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
  ('assays_emri', 'USGS Earth MRI rock and sediment analyses', 'https://www.sciencebase.gov/catalog/item/601963c6d34edf5c66f0d0e5', 'file',
   'Public domain. https://doi.org/10.5066/P9WHRLXH. Shown beside the scores, never inside them.'),
  ('assays_nm', 'New Mexico Bureau of Geology analyses of critical minerals', 'https://geoinfo.nmt.edu/staff/mclemore/projects/mining/REE/McLemoreMasterChem_altered_v8_000.xlsx', 'file',
   'Version 8 of the workbook. Some projects write gold in ppb and fluorine in ppm under headings that say otherwise: see src/sync/assays.js. No licence stated, used inside the app only.'),
  ('assays_or', 'Oregon assays of 1937 to 1985 (DOGAMI, MILO-4)', 'https://gis.dogami.oregon.gov/arcgis/rest/services/Public/MILO/MapServer/7', 'arcgis',
   'The columns with names and addresses are never asked for; the free text is stripped of what could name a person; the scans, which show names, are not linked. Placed on the section it names. Access constraints: none; for information only.'),
  ('reports_nv', 'Nevada technical reports (NBMG)', 'https://services.arcgis.com/CXYUMoYknZtf5Qr3/arcgis/rest/services/NV_TR_Master/FeatureServer/6', 'arcgis',
   'One point per report; a project covers more ground than its point. No licence stated, used inside the app only.'),
  ('potential_ut', 'Utah industrial mineral potential (UGS)', 'https://services.arcgis.com/ZzrwjTRez6FJiOq4/arcgis/rest/services/Metal_Mineral_Resources_web3_view/FeatureServer', 'arcgis',
   'Only ground ranked high or moderate. The rest is marked undetermined by the survey. No licence stated, used inside the app only.');
