"""Feature engineering and appraisal metrics. Pure functions, unit-tested.

Every feature that uses other homes' values (neighbourhood $/sqft, nearby $/sqft) is computed
from the training rows only, so a home's own value never leaks into its features.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.neighbors import BallTree

EARTH_RADIUS_M = 6_371_000
CURRENT_YEAR = 2026

NUMERIC = ["living_area_sqft", "log_lot_sqft", "year_built", "quality_grade", "has_pool",
           "years_since_transfer", "lon", "lat", "nbhd_log_ppsf", "nearby_log_ppsf", "nearby_dist_m"]
CATEGORICAL = ["school_district", "city"]
FEATURES = NUMERIC + CATEGORICAL

# How the raw features are grouped when explaining an estimate to a person.
FACTOR_GROUPS = {
    "living_area_sqft": "Living area",
    "log_lot_sqft": "Lot size",
    "year_built": "Age",
    "quality_grade": "Build quality",
    "has_pool": "Pool",
    "years_since_transfer": "Last transfer",
    "lon": "Location", "lat": "Location", "city": "Location",
    "school_district": "School district",
    "nbhd_log_ppsf": "Nearby values", "nearby_log_ppsf": "Nearby values", "nearby_dist_m": "Nearby values",
}


def base_features(df: pd.DataFrame) -> pd.DataFrame:
    out = pd.DataFrame(index=df.index)
    out["living_area_sqft"] = df["living_area_sqft"].astype(float)
    out["log_lot_sqft"] = np.log(df["lot_sqft"].astype(float).clip(lower=500))
    out["year_built"] = df["year_built"].astype(float)
    out["quality_grade"] = df["quality_grade"].astype(float)
    out["has_pool"] = df["has_pool"].astype(float)
    deed_year = pd.to_datetime(df["last_deed_date"], errors="coerce").dt.year
    out["years_since_transfer"] = (CURRENT_YEAR - deed_year).clip(lower=0).astype(float)
    out["lon"] = df["lon"].astype(float)
    out["lat"] = df["lat"].astype(float)
    for c in CATEGORICAL:
        out[c] = df[c].fillna("unknown").astype("category")
    return out


def log_ppsf(df: pd.DataFrame) -> pd.Series:
    return np.log(df["market_value"].astype(float) / df["living_area_sqft"].astype(float))


def neighbourhood_log_ppsf(train: pd.DataFrame, target: pd.DataFrame, min_count: int = 5) -> pd.Series:
    """Median log $/sqft of the target row's neighbourhood, from training rows only.

    Neighbourhoods with fewer than min_count training homes fall back to the city median,
    then to the overall median.
    """
    t = train.assign(_y=log_ppsf(train))
    nb = t.groupby("neighborhood")["_y"].agg(["median", "size"])
    nb = nb.loc[nb["size"] >= min_count, "median"]
    city = t.groupby("city")["_y"].median()
    out = target["neighborhood"].map(nb)
    out = out.fillna(target["city"].map(city))
    return out.fillna(t["_y"].median()).astype(float)


def nearby_log_ppsf(train: pd.DataFrame, target: pd.DataFrame, k: int = 10,
                    exclude_self: bool = False) -> tuple[pd.Series, pd.Series]:
    """Median log $/sqft of the k nearest training homes, and the median distance to them.

    exclude_self drops a training row that is the target row itself (same index label),
    for when target and train overlap.
    """
    tree = BallTree(np.radians(train[["lat", "lon"]].to_numpy()), metric="haversine")
    kk = k + 1 if exclude_self else k
    dist, idx = tree.query(np.radians(target[["lat", "lon"]].to_numpy()), k=kk)
    y = log_ppsf(train).to_numpy()
    if exclude_self:
        train_labels = train.index.to_numpy()
        is_self = train_labels[idx] == target.index.to_numpy()[:, None]
        # Push self-matches to the end, then keep the first k.
        order = np.argsort(is_self, axis=1, kind="stable")
        idx = np.take_along_axis(idx, order, axis=1)[:, :k]
        dist = np.take_along_axis(dist, order, axis=1)[:, :k]
    med_y = np.median(y[idx], axis=1)
    med_d = np.median(dist, axis=1) * EARTH_RADIUS_M
    return pd.Series(med_y, index=target.index), pd.Series(med_d, index=target.index)


def add_value_features(train: pd.DataFrame, target: pd.DataFrame, X: pd.DataFrame,
                       exclude_self: bool = False, use_neighbourhood: bool = True) -> pd.DataFrame:
    X = X.copy()
    if use_neighbourhood:
        X["nbhd_log_ppsf"] = neighbourhood_log_ppsf(train, target)
    else:
        X["nbhd_log_ppsf"] = np.nan  # the neighbourhood is unseen: LightGBM treats this as missing
    X["nearby_log_ppsf"], X["nearby_dist_m"] = nearby_log_ppsf(train, target, exclude_self=exclude_self)
    return X[FEATURES]


def baseline_estimate(train: pd.DataFrame, target: pd.DataFrame, use_neighbourhood: bool = True) -> pd.Series:
    """The yardstick: neighbourhood (or city) median $/sqft times living area."""
    if use_neighbourhood:
        lp = neighbourhood_log_ppsf(train, target)
    else:
        t = train.assign(_y=log_ppsf(train))
        lp = target["city"].map(t.groupby("city")["_y"].median()).fillna(t["_y"].median())
    return np.exp(lp) * target["living_area_sqft"].astype(float)


def ratio_metrics(estimate: np.ndarray, actual: np.ndarray) -> dict:
    """IAAO ratio-study statistics plus plain error measures.

    COD: average absolute deviation of ratios from the median ratio, as a percentage of the
    median (IAAO: 5-15 for single-family homes). PRD: mean ratio over value-weighted mean ratio
    (IAAO: 0.98-1.03; above 1 means cheaper homes are over-estimated relative to dear ones).
    """
    estimate = np.asarray(estimate, dtype=float)
    actual = np.asarray(actual, dtype=float)
    ratio = estimate / actual
    med = np.median(ratio)
    ape = np.abs(estimate - actual) / actual
    return {
        "n": int(len(actual)),
        "median_ratio": round(float(med), 4),
        "cod": round(float(np.mean(np.abs(ratio - med)) / med * 100), 2),
        "prd": round(float(np.mean(ratio) / (estimate.sum() / actual.sum())), 4),
        "mdape": round(float(np.median(ape) * 100), 2),
        "within_10pct": round(float(np.mean(ape <= 0.10) * 100), 1),
    }


def conformal_widen(log_low: np.ndarray, log_high: np.ndarray, log_actual: np.ndarray,
                    folds: np.ndarray, target: float = 0.8) -> tuple[np.ndarray, np.ndarray, dict]:
    """Cross-fitted conformalised quantile regression (CQR).

    The quantile models' raw 10-90 range is too narrow on this data. For each fold, widen it by
    the conformity-score quantile computed on the *other* folds, so the coverage reported for a
    fold is measured on rows the adjustment never saw. Works in log space (a % adjustment).
    """
    scores = np.maximum(log_low - log_actual, log_actual - log_high)
    adj = np.empty_like(scores)
    per_fold = {}
    for f in np.unique(folds):
        m = folds == f
        others = scores[~m]
        n = len(others)
        q = float(np.quantile(others, min(1.0, np.ceil((n + 1) * target) / n)))
        adj[m] = q
        per_fold[int(f)] = round(q, 4)
    return log_low - adj, log_high + adj, per_fold
