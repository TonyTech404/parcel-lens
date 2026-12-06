-- Hexagon summaries for the zoomed-out map, Claude summaries, and the public demo's limits.

-- Two hexagon sizes (edge length in Web Mercator metres; about 0.84 x that on the ground here).
create materialized view hex_stats as
with homes as (
  select p.prop_id, st_transform(p.centroid::geometry, 3857) pt, p.market_value, p.market_value_prev,
         v.estimate
  from property p left join valuation v using (prop_id)
  where p.model_eligible
),
-- Each home's hexagon, found by asking for the grid cells that cover the home's point.
-- A point exactly on an edge can touch two cells; distinct on keeps one.
assigned as (
  select distinct on (s.size, h.prop_id) s.size, x.i, x.j, x.geom, h.*
  from homes h
  cross join (values (600), (1800)) s(size)
  cross join lateral st_hexagongrid(s.size, h.pt) x
  where st_intersects(x.geom, h.pt)
  order by s.size, h.prop_id, x.i, x.j
)
select size, i, j, geom,
       count(*)::int as homes,
       percentile_cont(0.5) within group (order by market_value)::int as median_value,
       round((percentile_cont(0.5) within group (order by (market_value - market_value_prev)::numeric
              / nullif(market_value_prev, 0)) * 100)::numeric, 1) as median_change_pct,
       round((percentile_cont(0.5) within group (order by (market_value - estimate)::numeric
              / nullif(estimate, 0)) * 100)::numeric, 1) as median_gap_pct
from assigned
group by size, i, j, geom
having count(*) >= 5;   -- small cells would point at individual homes

create unique index hex_stats_key on hex_stats (size, i, j);
create index hex_stats_geom on hex_stats using gist (geom);

create table ai_summary (
  prop_id        integer not null references property on delete cascade,
  model_version  text not null,
  body           text not null,
  checked        jsonb not null,          -- every number in the text and where it came from
  provider       text not null,
  model          text not null,
  created_at     timestamptz not null default now(),
  primary key (prop_id, model_version)
);

create table rate_limits (
  key           text not null,
  window_start  timestamptz not null,
  count         integer not null,
  primary key (key, window_start)
);

create table ai_usage (
  id             bigserial primary key,
  task           text not null,
  provider       text not null,
  model          text not null,
  input_tokens   integer not null,
  output_tokens  integer not null,
  ms             integer not null,
  ok             boolean not null,
  rejected_reason text,
  created_at     timestamptz not null default now()
);
