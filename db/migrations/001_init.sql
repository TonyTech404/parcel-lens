-- Parcel Lens schema. Public Collin County records only; no owner names or mailing addresses.
create extension if not exists postgis;
create extension if not exists pg_trgm;

-- One row per residential parcel that has a mapped boundary.
create table property (
  prop_id            integer primary key,            -- CCAD property id
  geo_id             text not null,
  address            text,
  city               text,
  zip                text,
  school_district    text,                           -- CCAD entity code, e.g. SPL = Plano ISD
  neighborhood       text,                           -- CCAD appraisal neighbourhood code
  market_area        text,
  subdivision        text,
  year_built         smallint,
  quality_class      text,                           -- raw CCAD class, e.g. R04+
  quality_grade      real,                           -- R04+ -> 4.5
  class_family       text,                           -- standard | townhome | condo | manufactured | other
  living_area_sqft   integer,
  lot_sqft           integer,
  lot_sqft_source    text,                           -- ccad | gis
  has_pool           boolean not null default false,
  last_deed_date     date,
  land_value         integer,
  improvement_value  integer,
  market_value       integer not null,               -- 2026 certified market value
  market_value_prev  integer,                        -- 2025 certified market value
  model_eligible     boolean not null,
  exclusion_reason   text,
  geom               geometry(MultiPolygon, 4326) not null,
  centroid           geography(Point, 4326) not null
);

create index property_geom_gist     on property using gist (geom);
create index property_centroid_gist on property using gist (centroid);
create index property_address_trgm  on property using gin (address gin_trgm_ops);
create index property_neighborhood  on property (neighborhood);

-- Every load records what it read and why rows were left out.
create table load_run (
  id           serial primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  manifest     jsonb not null,
  counts       jsonb
);

create table model_run (
  version            text primary key,
  trained_at         timestamptz not null default now(),
  params             jsonb not null,
  metrics            jsonb not null,
  feature_importance jsonb not null,
  is_current         boolean not null default false
);
create unique index model_run_one_current on model_run (is_current) where is_current;

create table valuation (
  prop_id        integer primary key references property on delete cascade,
  model_version  text not null references model_run,
  estimate       integer not null,
  low            integer not null,                   -- 10th percentile
  high           integer not null,                   -- 90th percentile
  baseline       integer,                            -- neighbourhood median $/sqft x living area
  factors        jsonb not null                      -- top SHAP contributions, in dollars
);
