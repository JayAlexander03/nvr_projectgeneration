-- 072_activity.sql
-- The Activity page (owner, 31 December 2026): a table of what happened, by BLM's date, instead of a list of alerts to dismiss.
-- A row is filed by itself 90 days after its last BLM date, or by the owner before that; nothing is deleted.
UPDATE meta.source SET title = 'Activity', notes = 'Worked out from what the other steps stored: staking, closed claims, Notices and Plans, one row each. Run last.' WHERE code = 'alerts';

INSERT INTO meta.setting (key, value) VALUES
    ('activity_file_days', '90'),    -- a row is filed by itself this many days after its last BLM date
    ('activity_join_days', '7'),     -- touching claims of one holder are one staking when BLM entered them within this many days of the first
    ('activity_least_claims', '5'),  -- stakings of no tracked company show from this many claims, until the page is asked for all
    ('activity_follow_days', '365'); -- how long a row still follows its claims: a holder named late, a claim entered late
-- Of the alerts before it. Every staking has a row now, so there is no threshold.
DELETE FROM meta.setting WHERE key IN ('alert_burst_claims', 'alert_burst_days', 'alert_open_min_claims', 'alert_company_days', 'alert_lookback_days', 'alert_first_run_days');

CREATE TABLE app.activity (
    id          bigserial PRIMARY KEY,
    kind        text NOT NULL CHECK (kind IN ('staking', 'closed', 'operation_new', 'operation_gone')),
    first_day   date NOT NULL,            -- BLM's own days: it entered the claims or the case, or closed the claims (about)
    last_day    date NOT NULL,
    -- 'private': BLM hides the name. 'unknown': no listing names the holder yet. 'other': a name in no listing of claimants.
    holder_kind text NOT NULL CHECK (holder_kind IN ('company', 'claimant', 'private', 'unknown', 'other')),
    company_id  integer REFERENCES claims.company (id) ON DELETE SET NULL,
    holder      text,                     -- the name; for 'private' and 'unknown' the claims' own name without its number, if any
    name_norm   text,                     -- of closed claims and cases: the name as in claims.claimant, to find its company again
    inferred    integer NOT NULL DEFAULT 0, -- claims whose holder is inferred
    n           integer NOT NULL DEFAULT 1,
    case_number text,
    geo_state   char(2),
    plss_id     text,                     -- the township with most of the claims; no FK, as the grid is replaced when loaded again
    lon         double precision,         -- a point on the claims, near their middle
    lat         double precision,
    stated      text,                     -- the commodity BLM's case names
    nearby      jsonb,                    -- evidence on likely open ground within 1 km, as of the last sync; null: not worked out
    commodities text[] NOT NULL DEFAULT '{}', -- stated, and the strong ones nearby, for the filter
    detail      jsonb NOT NULL DEFAULT '{}',
    found_at    timestamptz NOT NULL DEFAULT now(),
    news_at     timestamptz,              -- when it was last news: found, grown, or its holder named; null for what the first run found
    late_at     timestamptz,              -- when it was news although filed already
    filed       boolean                   -- null: by its date. true: filed by the owner. false: brought back by the owner
);
CREATE INDEX activity_day_idx ON app.activity (last_day DESC);
CREATE UNIQUE INDEX activity_closed_idx ON app.activity (plss_id, last_day) WHERE kind = 'closed';
CREATE INDEX activity_case_idx ON app.activity (case_number) WHERE case_number IS NOT NULL;

-- The claims of a row. A claim is in one staking; it can close, be active again and close once more.
CREATE TABLE app.activity_claim (
    activity_id   bigint NOT NULL REFERENCES app.activity (id) ON DELETE CASCADE,
    serial_number text NOT NULL,
    kind          text NOT NULL CHECK (kind IN ('staking', 'closed')),
    is_over       boolean NOT NULL DEFAULT false, -- a closed claim that was active again since
    -- Of a staking: where the claim was last placed. The app places active claims only, so this holds a claim that closed in its row.
    plss_id       text,
    geom          geometry(MultiPolygon, 4326),   -- only where BLM gives it no shape of its own
    PRIMARY KEY (activity_id, serial_number)
);
CREATE UNIQUE INDEX activity_claim_one_idx ON app.activity_claim (kind, serial_number) WHERE NOT is_over;

-- start_day: the first BLM day the page covers. looked_at: the owner last opened the page. marks_from: what is newer is marked New.
CREATE TABLE app.activity_state (
    one        boolean PRIMARY KEY DEFAULT true CHECK (one),
    start_day  date NOT NULL,
    looked_at  timestamptz NOT NULL DEFAULT now(),
    marks_from timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE app.alert IS 'Alerts about saved candidates. Rows of other kinds are from before 31 December 2026: their claims are in app.activity now.';
COMMENT ON TABLE app.alert_item IS 'The cases (Notices and Plans) already seen, and seen to leave the list. Rows of other kinds are from before 31 December 2026 and no longer read.';
