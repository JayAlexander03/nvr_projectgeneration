-- Alerts, after review (25 December 2026). The first version remembered a
-- claim as looked at the day BLM entered it, weeks before a listing names its
-- holder, so most staking by tracked companies would never have raised an
-- alert; and it counted a burst within one run only.
--
-- Now: a claim is remembered per company (so a holder that arrives later still
-- alerts), a burst is counted over a number of days, and a Notice or Plan is
-- new when it first appears in BLM's list. The alerts and the memory of the
-- one run so far are emptied; the next run starts afresh as a first run.

DELETE FROM app.alert;
DELETE FROM app.alert_item;

ALTER TABLE app.alert_item DROP CONSTRAINT alert_item_kind_check;
ALTER TABLE app.alert_item ADD CONSTRAINT alert_item_kind_check
    CHECK (kind IN ('claim', 'claim_company', 'closed', 'operation', 'operation_gone'));
-- 'claim': counted towards a burst. 'claim_company': item_id is serial:company id.

INSERT INTO meta.setting (key, value) VALUES
    ('alert_burst_days', '14'),     -- a burst is alert_burst_claims new claims in one township within this many days
    ('alert_company_days', '120');  -- a tracked company's claim alerts when its holder becomes known within this many days of BLM entering it
