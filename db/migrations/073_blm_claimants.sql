-- 073_blm_claimants.sql
-- Two BLM state offices publish claimants themselves (owner, 1 January 2027). They name the active claims that no listing
-- names: all of Alaska, and the newest of New Mexico. Their codes do not begin with claims_, which marks the listings:
-- those also say when a payment is due.

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('blm_names_ak', 'BLM Alaska claimants',
     'https://gis.blm.gov/akarcgis/rest/services/minerals/BLM_AK_Federal_Mining_Claims/FeatureServer/0',
     'arcgis', 'Active claims only. Claimant and, for most, location date. The newest claims are missing for some weeks.'),
    ('blm_names_nm', 'BLM New Mexico claimants',
     'https://gis.blm.gov/nmarcgis/rest/services/Minerals/BLM_NM_Mining_Claims___Poly/FeatureServer/0',
     'arcgis', 'Claimant only, cut at 50 characters, without dates. Used only where the New Mexico listing names nobody.');
