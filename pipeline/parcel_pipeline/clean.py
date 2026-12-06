"""Cleaning rules for CCAD residential records. Pure functions, unit-tested."""

from __future__ import annotations

import re

import numpy as np
import pandas as pd

CURRENT_YEAR = 2026

_GRADE = re.compile(r"^R(\d{2})(\+?)")


def quality_grade(code: str | float | None) -> float | None:
    """CCAD residential class to a number: R04 -> 4.0, R04+ -> 4.5, anything else -> None."""
    if not isinstance(code, str):
        return None
    m = _GRADE.match(code.strip())
    if not m:
        return None
    return int(m.group(1)) + (0.5 if m.group(2) else 0.0)


def class_family(code: str | float | None) -> str | None:
    """Group the class suffixes CCAD uses into a few families."""
    if not isinstance(code, str):
        return None
    code = code.strip()
    if not code.startswith("R"):
        return "other"
    rest = _GRADE.sub("", code)
    if rest in ("", "+"):
        return "standard"
    if rest.startswith("TD"):
        return "townhome"
    if rest.startswith("C"):
        return "condo"
    if rest.startswith("RM"):
        return "manufactured"
    return "other"


def lot_sqft(sqft: pd.Series, acres: pd.Series, gis_sqft: pd.Series) -> tuple[pd.Series, pd.Series]:
    """Lot size from CCAD (square feet, else acres), falling back to the mapped parcel area."""
    from_acres = acres * 43_560
    ccad = sqft.where(sqft > 0, from_acres.where(acres > 0))
    out = ccad.where(ccad.notna(), gis_sqft)
    source = pd.Series(np.where(ccad.notna(), "ccad", np.where(gis_sqft.notna(), "gis", None)), index=sqft.index)
    return out.round().astype("Int64"), source


def exclusion_reason(df: pd.DataFrame) -> pd.Series:
    """Why a row is kept on the map but left out of model training (None = eligible).

    The first matching rule wins, so each excluded row is counted once.
    """
    rules = [
        ("no_building", df["living_area_sqft"].isna()),
        ("not_standard_class", df["class_family"] != "standard"),
        ("living_area_out_of_range", ~df["living_area_sqft"].between(400, 15_000)),
        ("year_built_invalid", ~df["year_built"].between(1850, CURRENT_YEAR)),
        ("value_out_of_range", ~df["market_value"].between(50_000, 15_000_000)),
        ("improvement_value_zero", ~(df["improvement_value"] > 0)),
        ("lot_size_missing", df["lot_sqft"].isna()),
    ]
    reason = pd.Series([None] * len(df), index=df.index, dtype="object")
    for name, mask in rules:
        reason = reason.where(reason.notna() | ~mask.fillna(True), name)
    return reason


def tidy_cad(raw: pd.DataFrame) -> pd.DataFrame:
    """Rename and type the CCAD columns we keep."""
    s = lambda c: raw[c].astype("string").str.strip().replace("", pd.NA)  # noqa: E731
    n = lambda c: pd.to_numeric(raw[c], errors="coerce")  # noqa: E731
    out = pd.DataFrame({
        "prop_id": n("propid").astype("int64"),
        "geo_id": s("geoid"),
        "address": s("situsconcatshort"),
        "city": s("situscity").str.title(),
        "zip": s("situszip").str[:5],
        "school_district": s("entityschoolcode"),
        "neighborhood": s("nbhdcode"),
        "market_area": s("marketareacode"),
        "subdivision": s("legalabssubname"),
        "year_built": n("imprvyearbuilt").astype("Int64"),
        "quality_class": s("imprvclasscd"),
        "living_area_sqft": n("imprvmainarea").round().astype("Int64"),
        "has_pool": raw["imprvpoolflag"].astype("string").str.lower().eq("true"),
        "last_deed_date": pd.to_datetime(raw["deedeffdate"], errors="coerce").dt.date,
        "land_value": n("currvalland").astype("Int64"),
        "improvement_value": n("currvalimprv").astype("Int64"),
        "market_value": n("currvalmarket").astype("Int64"),
        "market_value_prev": n("prevvalmarket").astype("Int64"),
        "_lot_sqft": n("landsizesqft"),
        "_lot_acres": n("landsizeacres"),
    })
    out["quality_grade"] = out["quality_class"].map(quality_grade)
    out["class_family"] = out["quality_class"].map(class_family)
    return out
