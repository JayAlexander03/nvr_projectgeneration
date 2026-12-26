-- Prices closer to the day, from the Central Bank of Chile. Beside the yearly prices of the USGS, and never part of a score.
-- src/prices.js says which series stands for which mineral.
CREATE TABLE app.market_price (
  series text NOT NULL,                -- the bank's code
  day    date NOT NULL,                -- as the bank dates it: it can be its next working day
  value  double precision NOT NULL CHECK (value > 0 AND value < 'Infinity'),
  PRIMARY KEY (series, day)
);
COMMENT ON TABLE app.market_price IS 'Daily prices in U.S. dollars as published by the Central Bank of Chile, which owns or passes on the data and must be named wherever they are shown.';

ALTER TABLE meta.source DROP CONSTRAINT source_kind_check,
  ADD CONSTRAINT source_kind_check CHECK (kind IN ('arcgis', 'file', 'manual', 'derived', 'api'));

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('bcch_prices', 'Central Bank of Chile, metal prices', 'https://si3.bcentral.cl/SieteRestWS/SieteRestWS.ashx', 'api',
     'Free, with a personal token of the account holder (BCCH_TOKEN in .env, valid for a year). May be stored and shown when the bank is named. At most 5 questions a second.');
