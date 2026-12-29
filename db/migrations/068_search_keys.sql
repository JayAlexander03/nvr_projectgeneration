-- The search box after its review (29 December 2026): Mtns., Mtn. and Ft. too, claim names whatever their spaces and signs, and no waiting.

CREATE OR REPLACE FUNCTION app.search_key(name text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
             trim(regexp_replace(regexp_replace(replace(
             translate(lower(name), 'áàâäãåçéèêëíìîïñóòôöõúùûüý', 'aaaaaaceeeeiiiinooooouuuuy'), '&', ' and '),
             '[.''’‘`´]', '', 'g'), '[^a-z0-9]+', ' ', 'g')),
             '\mmt\M', 'mount', 'g'), '\mst\M', 'saint', 'g'), '\m(mtns|mts)\M', 'mountains', 'g'), '\mmtn\M', 'mountain', 'g'), '\mft\M', 'fort', 'g')
$$;
UPDATE geo.place_name SET name = name; -- works its keys out again

DROP INDEX geo.mrds_keys_idx;
ALTER TABLE geo.mrds ADD COLUMN keys text GENERATED ALWAYS AS (app.search_keys(other_names || site_name)) STORED; -- its own name comes last
CREATE INDEX mrds_keys_idx ON geo.mrds USING gin (keys gin_trgm_ops);
COMMENT ON COLUMN geo.mrds.keys IS 'For the search box only.';

-- 'BWM 121', 'BWM-121' and 'BWM #  121' are one name.
CREATE FUNCTION app.claim_key(name text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT replace(app.search_key(name), ' ', '') $$;
CREATE INDEX claim_name_key_idx ON claims.claim (app.claim_key(claim_name) text_pattern_ops);
CREATE INDEX claim_legacy_idx ON claims.claim (replace(legacy_serial, ' ', ''));
CREATE INDEX closed_claim_name_key_idx ON claims.closed_claim (app.claim_key(claim_name) text_pattern_ops);
CREATE INDEX closed_claim_legacy_idx ON claims.closed_claim (replace(legacy_serial, ' ', ''));
