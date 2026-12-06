import type { Comp, CompsResult, Property, SearchHit, Valuation } from '../../../shared/types.js';
import type { Sql } from '../db.js';
import { notFound } from '../lib/http.js';

export function position(marketValue: number, low: number, high: number): Valuation['position'] {
  if (marketValue > high) return 'above_range';
  if (marketValue < low) return 'below_range';
  return 'in_range';
}

export const pct = (a: number, b: number) => Math.round(((a - b) / b) * 1000) / 10;

export async function getProperty(sql: Sql, propId: number): Promise<Property> {
  const [row] = await sql`
    select p.prop_id, p.geo_id, p.address, p.city, p.zip, p.school_district, p.neighborhood, p.subdivision,
           p.year_built, p.quality_class, p.quality_grade, p.class_family, p.living_area_sqft, p.lot_sqft,
           p.has_pool, p.last_deed_date::text as last_deed_date, p.land_value, p.improvement_value,
           p.market_value, p.market_value_prev, p.model_eligible, p.exclusion_reason,
           st_x(p.centroid::geometry) as lon, st_y(p.centroid::geometry) as lat,
           st_asgeojson(p.geom, 6)::json as outline,
           v.model_version, v.estimate, v.low, v.high, v.baseline, v.factors
    from property p left join valuation v using (prop_id)
    where p.prop_id = ${propId}`;
  if (!row) throw notFound('No residential parcel with that id.');
  const { model_version, estimate, low, high, baseline, factors, ...p } = row;
  return {
    ...(p as Omit<Property, 'valuation' | 'change_pct'>),
    change_pct: p.market_value_prev ? pct(p.market_value, p.market_value_prev) : null,
    valuation: estimate == null ? null : {
      model_version, estimate, low, high, baseline, factors,
      gap_pct: pct(p.market_value, estimate),
      position: position(p.market_value, low, high),
    },
  };
}

export const COMP_CRITERIA = { radius_m: 1600, living_area_pct: 20, year_built_years: 10 };

/**
 * Comparable homes: the nearest similar homes, found with the GiST index on the centroid.
 *
 * The KNN operator (<->) walks the index outward from the subject, so the filters only have to
 * look at nearby rows; the radius stops the walk in sparse areas. EXPLAIN ANALYZE runs the same
 * query so the response can report the database's own timing.
 */
export async function getComps(sql: Sql, propId: number, limit = 6): Promise<CompsResult> {
  const [subject] = await sql`
    select prop_id, living_area_sqft, year_built, class_family from property where prop_id = ${propId}`;
  if (!subject) throw notFound('No residential parcel with that id.');
  if (!subject.living_area_sqft || !subject.year_built) {
    return { criteria: COMP_CRITERIA, comps: [], median_value: null, median_value_per_sqft: null, query_ms: 0 };
  }
  const f = COMP_CRITERIA.living_area_pct / 100;
  const query = () => sql`
    select c.prop_id, c.address, c.living_area_sqft, c.year_built, c.quality_class, c.has_pool, c.market_value,
           round(c.market_value::numeric / c.living_area_sqft)::int as value_per_sqft,
           round(st_distance(c.centroid, s.centroid))::int as distance_m,
           st_x(c.centroid::geometry) as lon, st_y(c.centroid::geometry) as lat
    from property s
    cross join lateral (
      select * from property c
      where c.prop_id <> s.prop_id
        and c.model_eligible
        and c.living_area_sqft between ${Math.round(subject.living_area_sqft * (1 - f))} and ${Math.round(subject.living_area_sqft * (1 + f))}
        and c.year_built between ${subject.year_built - COMP_CRITERIA.year_built_years} and ${subject.year_built + COMP_CRITERIA.year_built_years}
        and st_dwithin(c.centroid, s.centroid, ${COMP_CRITERIA.radius_m})
      order by c.centroid <-> s.centroid
      limit ${limit}
    ) c
    where s.prop_id = ${propId}`;
  const comps = (await query()) as unknown as Comp[];
  const plan = await sql`explain (analyze, format json) ${query()}`.catch(() => null);
  const queryMs = plan ? Number((plan[0]['QUERY PLAN'] as { 'Execution Time': number }[])[0]['Execution Time']) : 0;
  return {
    criteria: COMP_CRITERIA,
    comps,
    median_value: median(comps.map((c) => c.market_value)),
    median_value_per_sqft: median(comps.map((c) => c.value_per_sqft)),
    query_ms: Math.round(queryMs * 100) / 100,
  };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** Address search: substring match on the trigram index, best match first. */
export async function search(sql: Sql, q: string): Promise<SearchHit[]> {
  const term = q.trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 80);
  if (term.length < 3) return [];
  const like = `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  return (await sql`
    select prop_id, address, city, market_value,
           st_x(centroid::geometry) as lon, st_y(centroid::geometry) as lat
    from property
    where address ilike ${like}
    order by similarity(address, ${term}) desc, address
    limit 8`) as unknown as SearchHit[];
}
