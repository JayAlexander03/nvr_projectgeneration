-- Which claims an alert is about (29 December 2026), as it was raised. The Alerts page says what their ground is worth now,
-- and shows a staking burst whose every claim is in the alerts of one tracked company as part of that company's alert.
CREATE TABLE app.alert_claim (
    alert_id      bigint NOT NULL REFERENCES app.alert (id) ON DELETE CASCADE,
    serial_number text NOT NULL,
    PRIMARY KEY (alert_id, serial_number)
);
CREATE INDEX alert_claim_serial_idx ON app.alert_claim (serial_number);

-- Of the alerts there already: what their run looked at (its memory has the same moment), within the days they name.
INSERT INTO app.alert_claim
SELECT a.id, c.serial_number FROM app.alert a
  JOIN app.alert_item i ON i.kind = 'claim_company' AND i.seen_at = a.raised_at AND split_part(i.item_id, ':', 2) = a.company_id::text
  JOIN claims.claim c ON c.serial_number = split_part(i.item_id, ':', 1)
 WHERE a.kind = 'company_stakes' AND (c.blm_created AT TIME ZONE 'UTC')::date BETWEEN (a.detail->>'from')::date AND (a.detail->>'to')::date
UNION
SELECT a.id, c.serial_number FROM app.alert a JOIN claims.claim_township t ON t.plss_id = a.plss_id JOIN claims.claim c ON c.serial_number = t.serial_number
 WHERE a.kind = 'township_burst' AND c.is_open AND (c.blm_created AT TIME ZONE 'UTC')::date BETWEEN (a.detail->>'from')::date AND (a.detail->>'to')::date
UNION
SELECT a.id, k.serial_number FROM app.alert a
  JOIN app.alert_item i ON i.kind = 'closed' AND i.seen_at = a.raised_at JOIN claims.closed_claim k ON k.serial_number = i.item_id AND k.plss_id = a.plss_id
 WHERE a.kind = 'ground_open' AND k.open_share < 0.1 AND k.closed_about BETWEEN (a.detail->>'from')::date AND (a.detail->>'to')::date;

-- Where that finds more claims than the alert counted, it is not sure which they were: nothing is said of their ground.
DELETE FROM app.alert_claim x USING app.alert a WHERE a.id = x.alert_id AND (SELECT count(*) FROM app.alert_claim y WHERE y.alert_id = a.id) > a.n;
