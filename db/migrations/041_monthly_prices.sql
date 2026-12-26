-- Monthly prices of the World Bank, in the table of the daily ones: the series is 'wb:' and the column of its file, the day the first of the month.
COMMENT ON TABLE app.market_price IS 'Prices in U.S. dollars as published: daily ones of the Central Bank of Chile, and monthly averages of the World Bank (series wb:..., dated the first of the month). The source must be named wherever they are shown.';

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('wb_prices', 'World Bank, monthly commodity prices', 'https://www.worldbank.org/en/research/commodity-markets', 'file',
     'The Pink Sheet. No account. The page links to CC BY 4.0; the file names Bloomberg and others among the sources of some prices. A new month comes in the first days of the next.');
