-- Prices beside the commodities. They inform the choice of what to follow and never enter a score.

CREATE TABLE app.price_release (
  only_one    boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  year        integer NOT NULL,        -- of the Mineral Commodity Summaries
  title       text NOT NULL,
  url         text NOT NULL,           -- the page of the release
  file_md5    text NOT NULL,           -- as the USGS states it, checked on arrival
  uploaded_at timestamptz,
  loaded_at   timestamptz NOT NULL DEFAULT now()
);

-- Every price row of the release, as given. src/prices.js says which stand for which mineral.
CREATE TABLE app.price (
  chapter   text NOT NULL,
  commodity text NOT NULL,
  series    text NOT NULL,
  unit      text NOT NULL,
  year      integer NOT NULL,
  value     double precision,          -- empty where the USGS gives a range, or none
  low       double precision,
  high      double precision,
  shown     text NOT NULL,             -- the cell as printed
  estimated boolean NOT NULL,
  note      text,
  PRIMARY KEY (chapter, commodity, series, unit, year),
  CHECK ((low IS NULL) = (high IS NULL) AND (value IS NULL OR low IS NULL))
);
COMMENT ON TABLE app.price IS 'Yearly average prices, USGS Mineral Commodity Summaries data release (CC0). One release at a time: a later one can revise earlier years, so two are never mixed.';

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('usgs_prices', 'USGS Mineral Commodity Summaries, prices', 'https://www.sciencebase.gov/catalog/item/5c8c03e4e4b0938824529f7d', 'file',
     'CC0. A new release each year, about February. Yearly averages; the latest year is an estimate.');
