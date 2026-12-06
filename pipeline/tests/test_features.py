import numpy as np
import pandas as pd
import pytest

from parcel_pipeline.features import (baseline_estimate, conformal_widen, nearby_log_ppsf, neighbourhood_log_ppsf,
                                      ratio_metrics)


def _homes(n=30, seed=0):
    rng = np.random.default_rng(seed)
    return pd.DataFrame({
        "neighborhood": ["A"] * (n // 2) + ["B"] * (n - n // 2),
        "city": "Plano",
        "living_area_sqft": rng.integers(1_500, 3_500, n),
        "market_value": rng.integers(300_000, 700_000, n),
        "lat": 33.0 + rng.random(n) * 0.01,
        "lon": -96.7 + rng.random(n) * 0.01,
    }, index=pd.RangeIndex(100, 100 + n))


def test_neighbourhood_feature_uses_training_rows_only():
    homes = _homes()
    train, target = homes.iloc[:20], homes.iloc[20:]
    before = neighbourhood_log_ppsf(train, target)
    changed = target.assign(market_value=target["market_value"] * 100)  # target values must not matter
    assert np.allclose(before, neighbourhood_log_ppsf(train, changed))


def test_small_neighbourhoods_fall_back_to_city_median():
    homes = _homes()
    train = homes.iloc[:16]                      # A: 15 homes, B: 1 home (below min_count)
    target = homes.iloc[[20]]                    # a B home
    city_median = np.median(np.log(train["market_value"] / train["living_area_sqft"]))
    assert neighbourhood_log_ppsf(train, target).iloc[0] == pytest.approx(city_median)


def test_nearby_feature_can_exclude_the_home_itself():
    homes = _homes()
    y = np.log(homes["market_value"] / homes["living_area_sqft"])
    with_self, _ = nearby_log_ppsf(homes, homes, k=1)
    without_self, dist = nearby_log_ppsf(homes, homes, k=1, exclude_self=True)
    assert np.allclose(with_self, y)             # the nearest home to each home is itself
    assert not np.allclose(without_self, y)
    assert (dist > 0).all()


def test_baseline_is_ppsf_times_area():
    homes = _homes()
    est = baseline_estimate(homes, homes.iloc[[0]])
    ppsf = np.exp(neighbourhood_log_ppsf(homes, homes.iloc[[0]]).iloc[0])
    assert est.iloc[0] == pytest.approx(ppsf * homes["living_area_sqft"].iloc[0])


def test_ratio_metrics_on_a_known_case():
    actual = np.array([100.0, 200.0, 300.0, 400.0])
    m = ratio_metrics(actual * np.array([0.9, 1.0, 1.1, 1.0]), actual)
    assert m["median_ratio"] == 1.0
    assert m["cod"] == 5.0                       # mean |ratio - 1| = 0.05
    assert m["mdape"] == 5.0
    assert m["within_10pct"] == 100.0
    perfect = ratio_metrics(actual, actual)
    assert perfect["cod"] == 0 and perfect["prd"] == 1.0


def test_conformal_widening_reaches_target_coverage_on_held_out_folds():
    rng = np.random.default_rng(1)
    n = 5_000
    y = rng.normal(0, 1, n)
    lo, hi = np.full(n, -0.5), np.full(n, 0.5)          # far too narrow: ~38% coverage
    folds = np.arange(n) % 5
    lo_c, hi_c, adj = conformal_widen(lo, hi, y, folds, target=0.8)
    coverage = np.mean((y >= lo_c) & (y <= hi_c))
    assert 0.78 <= coverage <= 0.82
    assert all(v > 0 for v in adj.values())
