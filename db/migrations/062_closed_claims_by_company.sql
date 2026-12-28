-- Closed claims by company, for the Explorer: who held the ground, from a copy of BLM's records as they stood in March 2025.
UPDATE meta.source SET title = 'Claims back to 1976, with holders (March 2025)', notes = 'BLM''s records as the Nevada Division of Minerals copied them in March 2025, open and closed, with the holder. Loaded once.' WHERE code = 'claims_historic';
INSERT INTO meta.source (code, title, url, kind, notes) VALUES
  ('past_ground', 'Closed claims by company', 'local', 'derived', 'Who held the ground of closed claims, and until when: the records of March 2025 and the closings since.');

-- One row for each name, however it was spelled; it is matched to a company by that name when it is read.
CREATE TABLE claims.past_party (
  id        integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name_norm text NOT NULL UNIQUE,
  name      text NOT NULL
);

CREATE TABLE claims.past_claim (
  id        integer PRIMARY KEY,
  serial    text NOT NULL UNIQUE,
  party_id  integer REFERENCES claims.past_party (id),  -- null where BLM hides or lacks the name
  name      text,
  type      text,
  located   date,
  closed    date,
  was_open  boolean NOT NULL                             -- in March 2025
);

-- quarters: 1 north-east, 2 north-west, 4 south-west, 8 south-east; 15 where no quarter is named.
CREATE TABLE claims.past_place (
  claim_id   integer NOT NULL REFERENCES claims.past_claim (id) ON DELETE CASCADE,
  section_id text NOT NULL,
  quarters   smallint NOT NULL,
  PRIMARY KEY (claim_id, section_id)
);

-- What follows is worked out anew by the step past-ground.
CREATE TABLE app.past_holding (
  section_id text NOT NULL,
  party_id   integer,
  claims     integer NOT NULL,
  located    date,               -- the first
  closed     date,               -- the last
  is_loose   boolean NOT NULL,   -- closed between March and December 2025, the day is not known
  stems      text[] NOT NULL     -- up to three names of the claims, without their numbers
);
CREATE INDEX past_holding_section_idx ON app.past_holding (section_id);

-- One row for each quarter section. The last closing of a named holder and of a hidden one, so that the map can leave the hidden out.
CREATE TABLE app.past_cell (
  section_id text NOT NULL,
  quarter    smallint NOT NULL,
  named      date,
  hidden     date,
  geom       geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX past_cell_geom_idx ON app.past_cell USING gist (geom);

-- Claims closed in the last 5, 10 and 20 years and in all, by township.
CREATE TABLE app.past_township (
  plss_id     text PRIMARY KEY,
  named       integer[] NOT NULL,
  hidden      integer[] NOT NULL,
  last_named  date,
  last_hidden date
);

-- The ground of one holder that touches, for each period; years 0 is all.
CREATE TABLE app.past_group (
  id       integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  years    smallint NOT NULL,
  party_id integer NOT NULL,
  claims   integer NOT NULL,
  located  date,
  closed   date,
  middle   geometry(Point, 4326) NOT NULL,
  geom     geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX past_group_geom_idx ON app.past_group USING gist (geom);
CREATE INDEX past_group_party_idx ON app.past_group (party_id, years);

CREATE TABLE app.past_state (one boolean PRIMARY KEY DEFAULT true CHECK (one), as_of date NOT NULL);
COMMENT ON TABLE claims.past_claim IS 'BLM''s claims as of March 2025. History only: active claims come from claims.claim.';
