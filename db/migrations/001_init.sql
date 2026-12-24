-- 001_init.sql
-- Base schema for the NV Resources project generation app.
-- All geometry is stored in EPSG:4326 (WGS 84). Areas and distances are
-- computed by casting to geography.

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE SCHEMA IF NOT EXISTS meta;      -- sync bookkeeping and settings
CREATE SCHEMA IF NOT EXISTS claims;    -- BLM claims, claimants, companies
CREATE SCHEMA IF NOT EXISTS land;      -- surface management, exclusions, grid
CREATE SCHEMA IF NOT EXISTS geo;       -- MRDS and later geology inputs
CREATE SCHEMA IF NOT EXISTS app;       -- commodities, scores, candidates

-- ---------------------------------------------------------------- meta

CREATE TABLE meta.source (
    code            text PRIMARY KEY,           -- e.g. 'blm_claims_open'
    title           text NOT NULL,
    url             text NOT NULL,
    kind            text NOT NULL CHECK (kind IN ('arcgis', 'file', 'manual')),
    notes           text
);

CREATE TABLE meta.sync_run (
    id              bigserial PRIMARY KEY,
    source_code     text NOT NULL REFERENCES meta.source (code),
    started_at      timestamptz NOT NULL DEFAULT now(),
    finished_at     timestamptz,
    status          text NOT NULL DEFAULT 'running'
                    CHECK (status IN ('running', 'ok', 'warning', 'failed')),
    rows_read       integer,
    rows_new        integer,
    rows_changed    integer,
    rows_closed     integer,
    message         text
);
CREATE INDEX sync_run_source_idx ON meta.sync_run (source_code, started_at DESC);

CREATE TABLE meta.setting (
    key             text PRIMARY KEY,
    value           text NOT NULL,
    description     text
);

-- -------------------------------------------------------------- claims

-- One row per BLM claim (serial number), from BLM's MLRS map services.
CREATE TABLE claims.claim (
    serial_number   text PRIMARY KEY,           -- BLM CSE_NR, e.g. NV106872947
    legacy_serial   text,
    claim_name      text,
    claim_type      text,                       -- lode, placer, mill site, tunnel site
    disposition     text NOT NULL,              -- as BLM publishes it
    is_open         boolean NOT NULL,           -- false once the claim is closed
    acres           numeric,
    land_description text,                      -- BLM CSE_META
    geo_state       char(2),                    -- assigned from geometry
    blm_created     timestamptz,
    blm_modified    timestamptz,
    first_seen      date NOT NULL,              -- first sync that saw the claim
    last_seen       date NOT NULL,              -- latest sync that saw it open
    closed_seen     date,                       -- sync that first saw it closed
    geom            geometry(MultiPolygon, 4326)
);
CREATE INDEX claim_geom_idx ON claims.claim USING gist (geom);
CREATE INDEX claim_open_idx ON claims.claim (is_open, geo_state);
CREATE INDEX claim_created_idx ON claims.claim (blm_created);

-- What each sync found: the basis of the Activity and Falling open pages.
CREATE TABLE claims.claim_event (
    id              bigserial PRIMARY KEY,
    serial_number   text NOT NULL REFERENCES claims.claim (serial_number),
    event_type      text NOT NULL CHECK (event_type IN ('new', 'changed', 'closed', 'reopened')),
    sync_run_id     bigint REFERENCES meta.sync_run (id),
    detected_on     date NOT NULL,
    detail          jsonb
);
CREATE INDEX claim_event_serial_idx ON claims.claim_event (serial_number);
CREATE INDEX claim_event_date_idx ON claims.claim_event (detected_on, event_type);

-- Parent companies, maintained by the geologist.
CREATE TABLE claims.company (
    id              serial PRIMARY KEY,
    name            text NOT NULL UNIQUE,
    ticker          text,
    exchange        text,
    market_cap_usd  numeric,
    market_cap_asof date,
    notes           text
);

-- A claimant exactly as a source spells it. Many claimants map to one company.
CREATE TABLE claims.claimant (
    id              serial PRIMARY KEY,
    name_raw        text NOT NULL,
    name_norm       text NOT NULL,              -- upper-cased, punctuation and suffixes removed
    customer_id     text,                       -- source customer id, cleaned
    is_masked       boolean NOT NULL DEFAULT false,  -- shown as "Private Individuals"
    company_id      integer REFERENCES claims.company (id),
    UNIQUE (name_raw, customer_id)
);
CREATE INDEX claimant_norm_idx ON claims.claimant (name_norm);
CREATE INDEX claimant_company_idx ON claims.claimant (company_id);

-- Who holds each claim, with history. Rows are kept after a claim closes.
CREATE TABLE claims.claim_holder (
    serial_number   text NOT NULL,              -- no FK: a name can arrive before the BLM shape
    claimant_id     integer NOT NULL REFERENCES claims.claimant (id),
    basis           text NOT NULL CHECK (basis IN ('source', 'inferred', 'historic')),
    source_code     text REFERENCES meta.source (code),
    location_date   date,
    next_payment_due date,
    county          text,
    first_seen      date NOT NULL,
    last_seen       date NOT NULL,
    is_current      boolean NOT NULL DEFAULT true,
    PRIMARY KEY (serial_number, claimant_id, basis)
);
CREATE INDEX claim_holder_current_idx ON claims.claim_holder (serial_number) WHERE is_current;
CREATE INDEX claim_holder_claimant_idx ON claims.claim_holder (claimant_id);
CREATE INDEX claim_holder_locdate_idx ON claims.claim_holder (location_date);

-- BLM Notices and Plans of Operations: the "drilling soon" signal.
CREATE TABLE claims.operation (
    serial_number   text PRIMARY KEY,
    kind            text NOT NULL CHECK (kind IN ('notice', 'plan')),
    case_name       text,
    operator_name   text,
    commodity       text,
    disposition     text,
    effective_date  date,
    expiry_date     date,
    geo_state       char(2),
    first_seen      date NOT NULL,
    last_seen       date NOT NULL,
    geom            geometry(MultiPolygon, 4326)
);
CREATE INDEX operation_geom_idx ON claims.operation USING gist (geom);

-- ---------------------------------------------------------------- land

-- Surface management agency polygons, cut up at load so queries stay fast.
CREATE TABLE land.surface (
    id              bigserial PRIMARY KEY,
    agency_code     text NOT NULL,              -- BLM, USFS, PVT, UND, NPS ...
    admin_state     text,
    land_class      text NOT NULL CHECK (land_class IN ('open', 'private', 'excluded')),
    geom            geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX surface_geom_idx ON land.surface USING gist (geom);
CREATE INDEX surface_class_idx ON land.surface (land_class);

-- Designations that override the surface class.
-- Wilderness Study Areas are loaded with closes_land = false: they stay open
-- and are only used to attach a note to candidates.
CREATE TABLE land.designation (
    id              bigserial PRIMARY KEY,
    kind            text NOT NULL CHECK (kind IN (
                        'wilderness', 'wilderness_study_area', 'national_monument',
                        'conservation_area', 'acec', 'wild_scenic_river',
                        'recreation_area', 'other')),
    name            text,
    agency          text,                       -- BLM or USFS
    source_code     text REFERENCES meta.source (code),
    closes_land     boolean NOT NULL,
    geom            geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX designation_geom_idx ON land.designation USING gist (geom);
CREATE INDEX designation_kind_idx ON land.designation (kind);

-- Rule table: which withdrawal types and statuses close land to location.
-- Drafted by the app, reviewed by the geologist.
CREATE TABLE land.withdrawal_rule (
    agency          text NOT NULL,              -- BLM or USFS
    product_code    text NOT NULL,              -- BLM CSE_TYPE_NR, or USFS areatype
    disposition     text NOT NULL DEFAULT '*',  -- '*' matches any
    product_name    text,
    closes_land     boolean,                    -- null = not yet decided
    reviewed        boolean NOT NULL DEFAULT false,
    note            text,
    PRIMARY KEY (agency, product_code, disposition)
);

CREATE TABLE land.withdrawal (
    id              bigserial PRIMARY KEY,
    agency          text NOT NULL,
    case_number     text,
    case_name       text,
    product_code    text,
    disposition     text,
    last_action     text,
    mineral_segregation text,
    closes_land     boolean,                    -- filled from land.withdrawal_rule
    geom            geometry(MultiPolygon, 4326)
);
CREATE INDEX withdrawal_geom_idx ON land.withdrawal USING gist (geom);
CREATE INDEX withdrawal_closes_idx ON land.withdrawal (closes_land);

-- Grid. Townships and sections are loaded for all 11 states.
-- Quarter-quarters are loaded or built on demand, only where the user works.
CREATE TABLE land.township (
    plss_id         text PRIMARY KEY,
    state           char(2) NOT NULL,
    label           text,
    geom            geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX township_geom_idx ON land.township USING gist (geom);

CREATE TABLE land.section (
    section_id      text PRIMARY KEY,           -- BLM FRSTDIVID
    plss_id         text NOT NULL,              -- parent township
    state           char(2) NOT NULL,
    label           text,
    is_surveyed     boolean,
    geom            geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX section_geom_idx ON land.section USING gist (geom);
CREATE INDEX section_township_idx ON land.section (plss_id);

CREATE TABLE land.quarter_quarter (
    qq_id           text PRIMARY KEY,           -- BLM SECDIVID, or built id
    section_id      text NOT NULL,
    label           text,
    is_approximate  boolean NOT NULL DEFAULT false,  -- true where the app built the cell
    acres           numeric,
    geom            geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX qq_geom_idx ON land.quarter_quarter USING gist (geom);
CREATE INDEX qq_section_idx ON land.quarter_quarter (section_id);

-- ----------------------------------------------------------------- geo

CREATE TABLE geo.mrds (
    dep_id          text PRIMARY KEY,
    site_name       text,
    dev_status      text,                       -- Producer, Past Producer, Prospect, Occurrence ...
    commod1         text,
    commod2         text,
    commod3         text,
    commodities     text[] NOT NULL DEFAULT '{}',   -- all three fields split into tokens
    state           text,
    duplicate_of    text,                       -- dep_id of the record this one repeats
    geom            geometry(Point, 4326) NOT NULL
);
CREATE INDEX mrds_geom_idx ON geo.mrds USING gist (geom);
CREATE INDEX mrds_commodities_idx ON geo.mrds USING gin (commodities);

-- ----------------------------------------------------------------- app

CREATE TABLE app.commodity (
    code            text PRIMARY KEY,           -- au, ag, cu, ree, f
    name            text NOT NULL,
    mrds_aliases    text[] NOT NULL,            -- exact MRDS tokens
    is_critical     boolean NOT NULL,           -- on the 2025 US critical minerals list
    priority        integer NOT NULL,
    w_mrds          numeric NOT NULL DEFAULT 0.6,
    w_staking       numeric NOT NULL DEFAULT 0.4
);

-- Precomputed scores for townships and sections; quarter-quarters on demand.
CREATE TABLE app.cell_score (
    grid_level      text NOT NULL CHECK (grid_level IN ('township', 'section', 'quarter_quarter')),
    cell_id         text NOT NULL,
    commodity_code  text NOT NULL REFERENCES app.commodity (code),
    prospectivity   numeric NOT NULL CHECK (prospectivity BETWEEN 0 AND 100),
    availability    numeric NOT NULL CHECK (availability BETWEEN 0 AND 100),
    private_share   numeric NOT NULL DEFAULT 0, -- part of availability that is private land
    mrds_count      integer NOT NULL DEFAULT 0,
    recent_claims   integer NOT NULL DEFAULT 0,
    computed_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (grid_level, cell_id, commodity_code)
);

CREATE TABLE app.candidate (
    id              serial PRIMARY KEY,
    name            text NOT NULL,
    commodity_code  text NOT NULL REFERENCES app.commodity (code),
    status          text NOT NULL DEFAULT 'Candidate'
                    CHECK (status IN ('Candidate', 'Reviewing', 'Project', 'Rejected')),
    prospectivity   numeric,
    availability    numeric,
    in_study_area   boolean NOT NULL DEFAULT false,  -- touches a Wilderness Study Area
    has_private     boolean NOT NULL DEFAULT false,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    geom            geometry(MultiPolygon, 4326)
);
CREATE INDEX candidate_geom_idx ON app.candidate USING gist (geom);

CREATE TABLE app.candidate_cell (
    candidate_id    integer NOT NULL REFERENCES app.candidate (id) ON DELETE CASCADE,
    qq_id           text NOT NULL,
    PRIMARY KEY (candidate_id, qq_id)
);

CREATE TABLE app.candidate_comment (
    id              serial PRIMARY KEY,
    candidate_id    integer NOT NULL REFERENCES app.candidate (id) ON DELETE CASCADE,
    body            text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX candidate_comment_idx ON app.candidate_comment (candidate_id, created_at);
