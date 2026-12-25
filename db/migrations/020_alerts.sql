-- In-app alerts, raised after each sync (owner, 25 December 2026): a tracked
-- company stakes, a township gets a burst of new claims, ground falls open,
-- a Notice or Plan of Operations appears or leaves BLM's list. Everything in
-- the states the app covers; an alert stays until the owner dismisses it.

INSERT INTO meta.source (code, title, url, kind, notes) VALUES
    ('alerts', 'Alerts', 'local', 'derived',
     'Worked out from what the other steps stored: new claims, closed claims, Notices and Plans. Run last.');

INSERT INTO meta.setting (key, value) VALUES
    ('alert_burst_claims', '20'),       -- new claims in one township, in one run, that make a burst
    ('alert_open_min_claims', '1'),     -- newly closed claims on likely open ground in one township that make an alert
    ('alert_lookback_days', '30'),      -- how far back a run looks for things it has not alerted on yet
    ('alert_first_run_days', '7');      -- the first run alerts on this many days only; older things are taken as known

CREATE TABLE app.alert (
    id            bigserial PRIMARY KEY,
    kind          text NOT NULL CHECK (kind IN ('company_stakes', 'township_burst', 'ground_open', 'operation_new', 'operation_gone')),
    sync_run_id   bigint REFERENCES meta.sync_run (id) ON DELETE SET NULL,
    raised_at     timestamptz NOT NULL DEFAULT now(),
    company_id    integer REFERENCES claims.company (id) ON DELETE SET NULL,
    plss_id       text,                       -- no FK: the grid is replaced when it is loaded again
    case_number   text,                       -- a Notice or Plan of Operations
    geo_state     char(2),
    n             integer NOT NULL DEFAULT 1, -- claims, for the kinds that count them
    detail        jsonb NOT NULL,             -- what the page shows, as it was when the alert was raised
    dismissed_at  timestamptz
);
CREATE INDEX alert_open_idx ON app.alert (raised_at DESC) WHERE dismissed_at IS NULL;

-- What a run has already looked at, so that nothing raises an alert twice.
CREATE TABLE app.alert_item (
    kind     text NOT NULL CHECK (kind IN ('claim', 'closed', 'operation', 'operation_gone')),
    item_id  text NOT NULL,
    seen_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, item_id)
);
