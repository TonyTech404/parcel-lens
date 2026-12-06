"""Download the two public sources into data/raw.

1. Collin Central Appraisal District (CCAD) 2026 certified appraisal records, from the
   Texas Open Data Portal (Socrata). Residential (state category A) real property only, and
   only the columns we use: owner names and mailing addresses are never requested.
2. TxGIO StratMap 2026 land parcels for Collin County (polygons keyed by CCAD prop_id).

Both downloads are skipped when the file is already present, so the step is safe to re-run.
A manifest records the source URL, row count and SHA-256 of every file.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import requests

CAD_DATASET = "https://data.texas.gov/resource/5tkr-3759.csv"  # Collin CAD Appraisal Data - 2026
PARCELS_ZIP = (
    "https://data.geographic.texas.gov/1d33dafb-6e9c-40ac-887d-f4577909ed9b/"
    "resources/stratmap26-landparcels_48085_lp.zip"
)
# TxGIO's CDN refuses cloud CI runners, so CI points this at a one-city extract of the same
# public-domain file (parcel id and outline only), published as a release asset of this repo.
PARCELS_ZIP_URL = os.environ.get("PARCELS_ZIP_URL") or PARCELS_ZIP

# Columns requested from CCAD. Deliberately excludes every owner*/taxagent* column.
CAD_COLUMNS = [
    "propid", "geoid", "propstatus", "nbhdcode", "marketareacode", "legalabssubname",
    "situsconcatshort", "situscity", "situszip", "entityschoolcode", "entitycitycode",
    "imprvyearbuilt", "imprvclasscd", "imprvmainarea", "imprvunits", "imprvpoolflag",
    "landsizesqft", "landsizeacres", "deedeffdate",
    "currvalyear", "currvalland", "currvalimprv", "currvalmarket",
    "prevvalyear", "prevvalmarket",
]
CAD_WHERE = "proptype = 'Real' AND propcategorycode = 'A'"
PAGE = 50_000

# The TxGIO CDN rejects requests that do not look like a browser.
BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Referer": "https://data.geographic.texas.gov/",
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _get(url: str, *, params: dict | None = None, headers: dict | None = None, stream=False):
    for attempt in range(5):
        try:
            r = requests.get(url, params=params, headers=headers, timeout=300, stream=stream)
            if r.status_code == 200:
                return r
            if r.status_code < 500 and r.status_code != 429:
                r.raise_for_status()
        except requests.ConnectionError:
            if attempt == 4:
                raise
        time.sleep(2 ** attempt)
    raise RuntimeError(f"giving up on {url}")


def fetch_cad(out: Path) -> int:
    """Page through the residential records ordered by propid; write one CSV."""
    if out.exists():
        return sum(1 for _ in out.open()) - 1
    tmp = out.with_suffix(".part")
    rows = 0
    with tmp.open("w", newline="") as f:
        writer = None
        offset = 0
        while True:
            r = _get(CAD_DATASET, params={
                "$select": ",".join(CAD_COLUMNS),
                "$where": CAD_WHERE,
                "$order": "propid",
                "$limit": PAGE,
                "$offset": offset,
            })
            page = list(csv.reader(io.StringIO(r.text)))
            header, body = page[0], page[1:]
            if header != CAD_COLUMNS:
                raise RuntimeError(f"unexpected columns from CCAD: {header}")
            if writer is None:
                writer = csv.writer(f)
                writer.writerow(header)
            writer.writerows(body)
            rows += len(body)
            print(f"  cad: {rows:,} rows")
            if len(body) < PAGE:
                break
            offset += PAGE
    tmp.rename(out)
    return rows


def fetch_parcels(out_dir: Path) -> Path:
    shp = next(out_dir.glob("**/*.shp"), None)
    if shp:
        return shp
    out_dir.mkdir(parents=True, exist_ok=True)
    zpath = out_dir / "parcels.zip"
    with _get(PARCELS_ZIP_URL, headers=BROWSER_HEADERS, stream=True) as r, zpath.open("wb") as f:
        for chunk in r.iter_content(1 << 20):
            f.write(chunk)
    with zipfile.ZipFile(zpath) as z:
        z.extractall(out_dir, [n for n in z.namelist() if "/shp/" in n or n.endswith((".shp", ".shx", ".dbf", ".prj", ".cpg"))])
    zpath.unlink()
    return next(out_dir.glob("**/*.shp"))


def run(data_dir: Path) -> dict:
    raw = data_dir / "raw"
    raw.mkdir(parents=True, exist_ok=True)
    cad = raw / "ccad_2026_residential.csv"
    print("fetching CCAD 2026 residential records")
    cad_rows = fetch_cad(cad)
    print("fetching TxGIO 2026 parcels")
    shp = fetch_parcels(raw / "parcels_2026")
    manifest = {
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sources": [
            {"name": "ccad_2026", "url": CAD_DATASET, "where": CAD_WHERE, "file": cad.name,
             "rows": cad_rows, "sha256": sha256(cad)},
            {"name": "txgio_parcels_2026", "url": PARCELS_ZIP_URL, "file": str(shp.relative_to(raw)),
             "sha256": sha256(shp)},
        ],
    }
    (raw / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest
