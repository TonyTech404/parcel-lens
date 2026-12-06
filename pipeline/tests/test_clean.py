import numpy as np
import pandas as pd
import pytest

from parcel_pipeline.clean import class_family, exclusion_reason, lot_sqft, quality_grade, tidy_cad


@pytest.mark.parametrize("code, grade", [("R04", 4.0), ("R04+", 4.5), ("R11", 11.0), ("R04TDI", 4.0),
                                         ("NVNEXT", None), (None, None), (float("nan"), None)])
def test_quality_grade(code, grade):
    assert quality_grade(code) == grade


@pytest.mark.parametrize("code, family", [("R04", "standard"), ("R05+", "standard"), ("R04TDI", "townhome"),
                                          ("R04C04", "condo"), ("R03RMD3", "manufactured"), ("NVNEXT", "other"),
                                          (None, None)])
def test_class_family(code, family):
    assert class_family(code) == family


def test_lot_size_prefers_ccad_sqft_then_acres_then_gis():
    sqft = pd.Series([7_000.0, np.nan, np.nan, 0.0])
    acres = pd.Series([np.nan, 0.5, np.nan, np.nan])
    gis = pd.Series([6_900.0, 21_000.0, 8_123.4, 9_000.0])
    out, source = lot_sqft(sqft, acres, gis)
    assert out.tolist() == [7_000, 21_780, 8_123, 9_000]
    assert source.tolist() == ["ccad", "ccad", "gis", "gis"]


def _row(**kw):
    base = dict(living_area_sqft=2_000, class_family="standard", year_built=2005, market_value=450_000,
                improvement_value=350_000, lot_sqft=7_000)
    base.update(kw)
    return base


def test_exclusion_reason_first_rule_wins_and_missing_counts_as_failing():
    df = pd.DataFrame([
        _row(),
        _row(living_area_sqft=None, class_family=None),     # no building beats not_standard_class
        _row(class_family="condo"),
        _row(living_area_sqft=120),
        _row(year_built=None),
        _row(market_value=20_000),
        _row(improvement_value=0),
        _row(lot_sqft=None),
    ]).astype({"living_area_sqft": "Int64", "year_built": "Int64", "lot_sqft": "Int64"})
    assert exclusion_reason(df).tolist() == [
        None, "no_building", "not_standard_class", "living_area_out_of_range", "year_built_invalid",
        "value_out_of_range", "improvement_value_zero", "lot_size_missing",
    ]


def test_tidy_cad_never_keeps_owner_columns():
    raw = pd.DataFrame([{
        "propid": "1", "geoid": "R-1", "situsconcatshort": "1 MAIN ST", "situscity": "PLANO", "situszip": "75024-1234",
        "entityschoolcode": "SPL", "nbhdcode": "N1", "marketareacode": "M1", "legalabssubname": "SUB",
        "imprvyearbuilt": "2001", "imprvclasscd": "R04+", "imprvmainarea": "2100.4", "imprvpoolflag": "true",
        "deedeffdate": "2020-05-01T00:00:00.000", "currvalland": "100000", "currvalimprv": "300000",
        "currvalmarket": "400000", "prevvalmarket": "410000", "landsizesqft": "7000", "landsizeacres": "",
        "ownername": "SHOULD NOT SURVIVE",
    }])
    out = tidy_cad(raw)
    assert not any("owner" in c for c in out.columns)
    r = out.iloc[0]
    assert (r.city, r.zip, r.quality_grade, r.living_area_sqft, bool(r.has_pool)) == ("Plano", "75024", 4.5, 2100, True)
