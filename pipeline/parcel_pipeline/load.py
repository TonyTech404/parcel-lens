"""Clean the raw files and load them into Postgres.

Safe to re-run: rows are upserted by prop_id inside one transaction, and parcels that are no
longer in the source are deleted, so the API keeps serving the old data until the commit.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import psycopg
import shapely

from .clean import exclusion_reason, lot_sqft, tidy_cad

SIMPLIFY_DEG = 0.00001   # about 1 m at this latitude
PRECISION_DEG = 0.000001  # about 10 cm

COLUMNS = [
    "prop_id", "geo_id", "address", "city", "zip", "school_district", "neighborhood",
    "market_area", "subdivision", "year_built", "quality_class", "quality_grade", "class_family",
    "living_area_sqft", "lot_sqft", "lot_sqft_source", "has_pool", "last_deed_date",
    "land_value", "improvement_value", "market_value", "market_value_prev",
    "model_eligible", "exclusion_reason", "wkb",
]


def read_parcels(shp: Path) -> gpd.GeoDataFrame:
    """One geometry per prop_id: parts of the same property are merged, then simplified."""
    g = gpd.read_file(shp, columns=["PROP_ID"], engine="pyogrio").to_crs(4326)
    g["prop_id"] = pd.to_numeric(g["PROP_ID"], errors="coerce")
    g = g[g["prop_id"].notna() & g.geometry.notna()].copy()
    g["prop_id"] = g["prop_id"].astype("int64")
    parts = g.groupby("prop_id").size().rename("parcel_parts")
    g = g.dissolve(by="prop_id")[["geometry"]].join(parts)
    geom = shapely.make_valid(g.geometry.values)
    geom = shapely.simplify(geom, SIMPLIFY_DEG, preserve_topology=True)
    geom = shapely.set_precision(geom, PRECISION_DEG)
    # Keep the polygonal part only, as a MultiPolygon.
    geom = np.array([_as_multipolygon(x) for x in geom], dtype=object)
    g = gpd.GeoDataFrame(g.drop(columns="geometry"), geometry=geom, crs=4326)
    g = g[~g.geometry.is_empty & g.geometry.notna()]
    # Area in square feet, measured in a Texas North Central projection (US feet).
    g["gis_sqft"] = g.geometry.to_crs(2276).area
    return g


def _as_multipolygon(geom):
    if geom is None or geom.is_empty:
        return None
    if geom.geom_type == "MultiPolygon":
        return geom
    if geom.geom_type == "Polygon":
        return shapely.MultiPolygon([geom])
    polys = [p for p in getattr(geom, "geoms", []) if p.geom_type in ("Polygon", "MultiPolygon")]
    flat = [q for p in polys for q in (p.geoms if p.geom_type == "MultiPolygon" else [p])]
    return shapely.MultiPolygon(flat) if flat else None


def build(cad_csv: Path, shp: Path) -> tuple[pd.DataFrame, dict]:
    raw = pd.read_csv(cad_csv, dtype=str, keep_default_na=False)
    cad = tidy_cad(raw)
    # PARCELS_CITY loads one city only: a quick sample for docker compose and the CI pipeline run.
    if city := os.environ.get("PARCELS_CITY"):
        cad = cad[cad["city"].str.lower() == city.lower()].copy()
    parcels = read_parcels(shp)
    counts = {"sample_city": os.environ.get("PARCELS_CITY") or None, "cad_rows": len(cad), "parcel_rows": int(parcels["parcel_parts"].sum()),
              "parcel_properties": len(parcels)}

    df = cad.merge(parcels, left_on="prop_id", right_index=True, how="left")
    unmapped = df["geometry"].isna()
    counts["dropped_no_parcel_shape"] = int(unmapped.sum())
    counts["dropped_no_parcel_shape_by_class"] = (
        df.loc[unmapped, "class_family"].fillna("no_building").value_counts().to_dict()
    )
    df = df[~unmapped].copy()

    df["lot_sqft"], df["lot_sqft_source"] = lot_sqft(df["_lot_sqft"], df["_lot_acres"], df["gis_sqft"])
    df["exclusion_reason"] = exclusion_reason(df)
    df["model_eligible"] = df["exclusion_reason"].isna()
    df["wkb"] = shapely.to_wkb(df["geometry"].values, hex=True, include_srid=False)

    counts["loaded"] = len(df)
    counts["model_eligible"] = int(df["model_eligible"].sum())
    counts["excluded_from_model"] = df["exclusion_reason"].value_counts().to_dict()
    return df[COLUMNS], counts


def _copy_rows(cur: psycopg.Cursor, df: pd.DataFrame) -> None:
    with cur.copy(f"copy stage_property ({', '.join(COLUMNS)}) from stdin") as cp:
        native = df.astype(object)
        for row in native.itertuples(index=False, name=None):
            cp.write_row([None if (v is None or v is pd.NA or v is pd.NaT or (isinstance(v, float) and np.isnan(v))) else v
                          for v in row])


UPSERT = f"""
insert into property ({', '.join(c for c in COLUMNS if c != 'wkb')}, geom, centroid)
select {', '.join(c for c in COLUMNS if c != 'wkb')},
       st_setsrid(st_geomfromwkb(decode(wkb, 'hex')), 4326),
       st_pointonsurface(st_setsrid(st_geomfromwkb(decode(wkb, 'hex')), 4326))::geography
from stage_property
on conflict (prop_id) do update set
  {', '.join(f'{c} = excluded.{c}' for c in COLUMNS if c not in ('wkb', 'prop_id'))},
  geom = excluded.geom, centroid = excluded.centroid
"""


def run(data_dir: Path, url: str) -> dict:
    raw = data_dir / "raw"
    manifest = json.loads((raw / "manifest.json").read_text())
    t0 = time.time()
    df, counts = build(raw / "ccad_2026_residential.csv", next((raw / "parcels_2026").glob("**/*.shp")))
    print(f"  cleaned {len(df):,} rows in {time.time() - t0:.0f}s")

    with psycopg.connect(url) as conn, conn.cursor() as cur:
        run_id = cur.execute("insert into load_run (manifest) values (%s) returning id",
                             [json.dumps(manifest)]).fetchone()[0]
        cur.execute("""create temp table stage_property (like property including defaults) on commit drop;
                       alter table stage_property drop column geom, drop column centroid, add column wkb text;""")
        t1 = time.time()
        _copy_rows(cur, df)
        print(f"  copied to staging in {time.time() - t1:.0f}s")
        cur.execute("delete from property p where not exists (select 1 from stage_property s where s.prop_id = p.prop_id)")
        counts["deleted_stale"] = cur.rowcount
        cur.execute(UPSERT)
        counts["upserted"] = cur.rowcount
        cur.execute("update load_run set finished_at = now(), counts = %s where id = %s", [json.dumps(counts), run_id])
    conn.close()
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("vacuum analyze property")

    (data_dir / "load_report.json").write_text(json.dumps(counts, indent=2))
    print(json.dumps(counts, indent=2))
    return counts
