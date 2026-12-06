import type { ModelInfo, Outlier, Overview } from '../../../shared/types.js';
import type { Sql } from '../db.js';
import { notFound } from '../lib/http.js';

export async function currentModel(sql: Sql): Promise<ModelInfo> {
  const [row] = await sql`
    select version, trained_at, params, metrics from model_run where is_current`;
  if (!row) throw notFound('No model has been published yet.');
  return { version: row.version, trained_at: row.trained_at, params: row.params, ...row.metrics };
}

export async function overview(sql: Sql): Promise<Overview> {
  const [totals, byCity, positions, load, model] = await Promise.all([
    sql`
      select count(*)::int as homes,
             count(*) filter (where model_eligible)::int as model_homes,
             percentile_cont(0.5) within group (order by market_value)::int as median_value,
             percentile_cont(0.5) within group (order by market_value_prev)::int as median_value_prev,
             round((percentile_cont(0.5) within group (order by (market_value - market_value_prev)::numeric / market_value_prev) * 100)::numeric, 1)::float as median_change_pct,
             round(avg((market_value < market_value_prev)::int) * 100, 1)::float as share_down_pct
      from property where model_eligible and market_value_prev > 0`,
    sql`
      select city, count(*)::int as homes,
             percentile_cont(0.5) within group (order by market_value)::int as median_value,
             round((percentile_cont(0.5) within group (order by (market_value - market_value_prev)::numeric / market_value_prev) * 100)::numeric, 1)::float as median_change_pct
      from property where model_eligible and market_value_prev > 0 and city is not null
      group by city order by count(*) desc limit 12`,
    sql`
      select count(*) filter (where p.market_value > v.high)::int as above,
             count(*) filter (where p.market_value < v.low)::int as below
      from property p join valuation v using (prop_id)`,
    sql`select finished_at, counts from load_run where finished_at is not null order by id desc limit 1`,
    sql`select version from model_run where is_current`,
  ]);
  return {
    ...(totals[0] as Omit<Overview, 'by_city' | 'county_above_range' | 'county_below_range' | 'load' | 'model_version'>),
    by_city: byCity as unknown as Overview['by_city'],
    county_above_range: positions[0].above,
    county_below_range: positions[0].below,
    load: load[0] ? { finished_at: load[0].finished_at, counts: load[0].counts } : null,
    model_version: model[0]?.version ?? null,
  };
}

/**
 * Homes whose county value falls outside the model's calibrated 80% range, largest gap first.
 * "above": the county value is higher than comparable evidence suggests (a protest candidate);
 * "below": lower (often a recent remodel the county has not picked up, or a data error).
 */
export async function outliers(sql: Sql, direction: 'above' | 'below', city: string | null, limit = 50): Promise<Outlier[]> {
  const rows = await sql`
    select p.prop_id, p.address, p.city, p.living_area_sqft, p.year_built, p.market_value,
           round(p.land_value * 100.0 / nullif(p.market_value, 0))::int as land_share_pct,
           v.estimate, v.low, v.high,
           round((p.market_value - v.estimate) * 100.0 / v.estimate, 1)::float as gap_pct,
           st_x(p.centroid::geometry) as lon, st_y(p.centroid::geometry) as lat
    from property p join valuation v using (prop_id)
    where ${direction === 'above' ? sql`p.market_value > v.high` : sql`p.market_value < v.low`}
      ${city ? sql`and p.city = ${city}` : sql``}
    order by abs(p.market_value - v.estimate)::float / v.estimate desc
    limit ${limit}`;
  return rows as unknown as Outlier[];
}
