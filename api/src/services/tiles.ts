import type { Sql } from '../db.js';

/** Zoom levels: hexagon summaries below PARCEL_MIN_ZOOM, individual parcels from there on. */
export const PARCEL_MIN_ZOOM = 14;
export const MAX_ZOOM = 18;

export function validTile(z: number, x: number, y: number): boolean {
  if (![z, x, y].every(Number.isInteger)) return false;
  if (z < 0 || z > MAX_ZOOM) return false;
  const n = 2 ** z;
  return x >= 0 && x < n && y >= 0 && y < n;
}

export const hexSize = (z: number) => (z <= 11 ? 1800 : 600);

/**
 * A Mapbox Vector Tile built by PostGIS. Parcels carry the three values the map can colour by:
 * the 2026 county value, the change since 2025, and the gap between the county value and the model.
 */
export async function tile(sql: Sql, z: number, x: number, y: number): Promise<Uint8Array> {
  if (z >= PARCEL_MIN_ZOOM) {
    const [row] = await sql`
      with b as (select st_tileenvelope(${z}, ${x}, ${y}) as env)
      select st_asmvt(t, 'parcels', 4096, 'geom') as mvt from (
        select p.prop_id as id,
               p.market_value as value,
               case when p.market_value_prev > 0
                    then round((p.market_value - p.market_value_prev) * 100.0 / p.market_value_prev, 1) end as change,
               case when v.estimate > 0
                    then round((p.market_value - v.estimate) * 100.0 / v.estimate, 1) end as gap,
               case when v.estimate is null then 'none'
                    when p.market_value > v.high then 'above'
                    when p.market_value < v.low then 'below' else 'in' end as pos,
               st_asmvtgeom(st_transform(p.geom, 3857), b.env, 4096, 64, true) as geom
        from b, property p left join valuation v using (prop_id)
        where p.geom && st_transform(b.env, 4326)
      ) t
      where t.geom is not null`;
    return row.mvt;
  }
  const [row] = await sql`
    with b as (select st_tileenvelope(${z}, ${x}, ${y}) as env)
    select st_asmvt(t, 'hex', 4096, 'geom') as mvt from (
      select h.homes, h.median_value as value, h.median_change_pct as change, h.median_gap_pct as gap,
             st_asmvtgeom(h.geom, b.env, 4096, 64, true) as geom
      from b, hex_stats h
      where h.size = ${hexSize(z)} and h.geom && b.env
    ) t
    where t.geom is not null`;
  return row.mvt;
}
