-- Phase 5, after the independent review of 25 December 2026.

-- A sample in which a crude method found nothing says little by itself, so it
-- has no rank and is not shown as one. But a find by that method can be judged
-- only beside such samples: here is the middle of the places it could have.
ALTER TABLE geo.sample
    ADD COLUMN au_blank real, ADD COLUMN ag_blank real, ADD COLUMN cu_blank real, ADD COLUMN ree_blank real;

-- Such places enter the average of a township, but never give it a figure.
ALTER TABLE app.township_geochem ADD COLUMN blank_sites integer NOT NULL DEFAULT 0;
COMMENT ON COLUMN app.township_geochem.sites IS 'separate places with a usable value';
COMMENT ON COLUMN app.township_geochem.blank_sites IS 'places where only a crude method was used and found nothing; in the average, not in the number needed';

INSERT INTO meta.setting (key, value) VALUES
    ('mines_same_name_m', '1500');  -- records of two sources with the same full name and commodity, this close, are one mine
