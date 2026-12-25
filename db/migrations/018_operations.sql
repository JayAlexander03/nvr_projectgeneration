-- Notices and Plans of Operations, for the Activity page.
--
-- BLM's two layers list only the cases that are open (Authorized or Pending).
-- A case that leaves its layer is kept and marked, with the sync that first
-- missed it: BLM gives no closing date for these either.

ALTER TABLE claims.operation
    ADD COLUMN legacy_serial    text,
    ADD COLUMN blm_product      text,           -- e.g. Surface Management Plan - Exploration
    ADD COLUMN acres            numeric,
    ADD COLUMN land_description text,
    ADD COLUMN interest         text,           -- how the named party relates to the case: Operator, Applicant, Proponent
    ADD COLUMN disposition_date date,
    ADD COLUMN blm_created      timestamptz,
    ADD COLUMN blm_modified     timestamptz,
    ADD COLUMN is_listed        boolean NOT NULL DEFAULT true,
    ADD COLUMN unlisted_seen    date,           -- the sync that first found it gone from BLM's layer
    ADD COLUMN plss_id          text;           -- township under the shape; null without a shape or outside the grid
CREATE INDEX operation_township_idx ON claims.operation (plss_id);
CREATE INDEX operation_created_idx ON claims.operation (blm_created);
