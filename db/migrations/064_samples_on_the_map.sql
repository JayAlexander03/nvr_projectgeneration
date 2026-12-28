-- The geochemical samples as dots of the Geology view (owner, 28 December 2026). Shown only: the ranking reads geo.sample as before.

-- The place of the fluorine among samples of the same kind and method, as cu_rank. Worked out by the step sample-dots.
ALTER TABLE geo.sample ADD COLUMN f_rank real;

-- Zoomed out: only samples in the highest tenth, and of those side by side the strongest, per mineral and kind of sample.
CREATE TABLE app.sample_far (
    zoom            smallint NOT NULL,
    sample_id       bigint NOT NULL,     -- no FK: the samples are replaced when they are read again
    medium          text NOT NULL,
    mineral_code    text NOT NULL REFERENCES app.mineral (code),
    place           smallint NOT NULL,   -- 90 to 100
    geom            geometry(Point, 4326) NOT NULL
);
DO $$ BEGIN
  FOR z IN 3..9 LOOP
    EXECUTE format('CREATE INDEX ON app.sample_far USING gist (geom) WHERE zoom = %s', z);
  END LOOP;
END $$;

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('sample_dots', 'Geochemical samples on the map', 'local', 'derived', 'Worked out from the USGS samples. Shown only.');
