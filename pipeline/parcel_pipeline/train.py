"""Train and evaluate the valuation model with honest, out-of-fold estimates.

Two evaluations:
  fill_in        random 5-fold CV. The realistic case: value a home whose neighbours are known.
  new_area       whole neighbourhoods held out (GroupKFold). How the model does somewhere it has
                 never seen; the neighbourhood feature is unavailable by construction.

The estimate stored for each home is its fill_in out-of-fold prediction, so every number the
app shows comes from a model that never saw that home's value.
"""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
import psycopg
from sklearn.model_selection import GroupKFold, KFold

from .features import (CATEGORICAL, FACTOR_GROUPS, FEATURES, add_value_features, base_features,
                       baseline_estimate, conformal_widen, ratio_metrics)

SEED = 7
PARAMS = {
    "learning_rate": 0.05,
    "num_leaves": 127,
    "min_child_samples": 40,
    "feature_fraction": 0.9,
    "bagging_fraction": 0.8,
    "bagging_freq": 1,
    "lambda_l2": 1.0,
    "verbose": -1,
    "seed": SEED,
}
# PARCELS_ROUNDS trades accuracy for speed in the CI sample run.
ROUNDS = int(os.environ.get("PARCELS_ROUNDS") or 800)
QUANTILES = (0.1, 0.9)

QUERY = """
select prop_id, neighborhood, city, school_district, living_area_sqft, lot_sqft, year_built,
       quality_grade, has_pool, last_deed_date, market_value,
       st_x(centroid::geometry) as lon, st_y(centroid::geometry) as lat
from property
where model_eligible
order by prop_id
"""


def read_training_rows(url: str) -> pd.DataFrame:
    with psycopg.connect(url) as conn:
        cur = conn.execute(QUERY)
        cols = [d.name for d in cur.description]
        df = pd.DataFrame(cur.fetchall(), columns=cols)
    return df.set_index("prop_id")


def _fit(X: pd.DataFrame, y: np.ndarray, objective: str = "regression", alpha: float | None = None):
    params = {**PARAMS, "objective": objective}
    if alpha is not None:
        params["alpha"] = alpha
    data = lgb.Dataset(X, y, categorical_feature=CATEGORICAL, free_raw_data=False)
    return lgb.train(params, data, num_boost_round=ROUNDS)


def _train_features(train: pd.DataFrame, Xb: pd.DataFrame, splitter, groups=None,
                    use_neighbourhood=True) -> pd.DataFrame:
    """Value features for the training rows themselves, computed out-of-fold (nested)."""
    parts = []
    for i_tr, i_te in splitter.split(train, groups=groups):
        inner_tr, inner_te = train.iloc[i_tr], train.iloc[i_te]
        parts.append(add_value_features(inner_tr, inner_te, Xb.loc[inner_te.index],
                                        use_neighbourhood=use_neighbourhood))
    return pd.concat(parts).loc[train.index]


def _group_contribs(contrib: np.ndarray) -> pd.DataFrame:
    """LightGBM per-feature contributions (log scale) summed into the display groups."""
    c = pd.DataFrame(contrib[:, :-1], columns=FEATURES)
    return c.T.groupby(pd.Series(FACTOR_GROUPS)).sum().T


def _factors(row: pd.Series, top: int = 5) -> list[dict]:
    s = row.reindex(row.abs().sort_values(ascending=False).index)[:top]
    return [{"factor": k, "effect_pct": round(float(np.expm1(v) * 100), 1)} for k, v in s.items()]


def fill_in(df: pd.DataFrame, Xb: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    y = np.log(df["market_value"].astype(float).to_numpy())
    outer = KFold(5, shuffle=True, random_state=SEED)
    out = []
    importance = []
    for k, (i_tr, i_te) in enumerate(outer.split(df)):
        t0 = time.time()
        train, test = df.iloc[i_tr], df.iloc[i_te]
        X_tr = _train_features(train, Xb, KFold(5, shuffle=True, random_state=SEED + k))
        X_te = add_value_features(train, test, Xb.loc[test.index])
        model = _fit(X_tr, y[i_tr])
        lo = _fit(X_tr, y[i_tr], "quantile", QUANTILES[0])
        hi = _fit(X_tr, y[i_tr], "quantile", QUANTILES[1])
        contrib = model.predict(X_te, pred_contrib=True)
        groups = _group_contribs(contrib)
        importance.append(groups.abs().mean())
        est = np.exp(contrib.sum(axis=1))
        fold = pd.DataFrame({
            "fold": k,
            "estimate": est,
            "raw_log_low": lo.predict(X_te),
            "raw_log_high": hi.predict(X_te),
            "baseline": baseline_estimate(train, test).to_numpy(),
            "typical_value": np.exp(contrib[:, -1]),
        }, index=test.index)
        fold["factors"] = [_factors(r) for _, r in groups.iterrows()]
        out.append(fold)
        print(f"  fill_in fold {k + 1}/5 in {time.time() - t0:.0f}s")
    oof = pd.concat(out).loc[df.index]
    actual = df["market_value"].astype(float).to_numpy()
    log_est = np.log(oof["estimate"].to_numpy())
    raw_lo = np.minimum(oof["raw_log_low"].to_numpy(), log_est)
    raw_hi = np.maximum(oof["raw_log_high"].to_numpy(), log_est)
    raw_inside = (actual >= np.exp(raw_lo)) & (actual <= np.exp(raw_hi))
    lo_c, hi_c, adjust = conformal_widen(raw_lo, raw_hi, np.log(actual), oof["fold"].to_numpy())
    oof["low"], oof["high"] = np.exp(lo_c), np.exp(hi_c)
    oof = oof.drop(columns=["raw_log_low", "raw_log_high"])
    inside = (actual >= oof["low"]) & (actual <= oof["high"])
    imp = pd.concat(importance, axis=1).mean(axis=1)
    metrics = {
        "model": ratio_metrics(oof["estimate"], actual),
        "baseline": ratio_metrics(oof["baseline"], actual),
        "interval_80_raw_coverage_pct": round(float(raw_inside.mean() * 100), 1),
        "interval_80_conformal_adjust_log": adjust,
        "interval_80_coverage_pct": round(float(inside.mean() * 100), 1),
        "interval_80_median_width_pct": round(float(((oof["high"] - oof["low"]) / oof["estimate"]).median() * 100), 1),
        "by_city": {
            city: {"n": int(m.sum()), "model_mdape": ratio_metrics(oof.loc[m, "estimate"], actual[m])["mdape"],
                   "baseline_mdape": ratio_metrics(oof.loc[m, "baseline"], actual[m])["mdape"]}
            for city, m in ((c, (df["city"] == c).to_numpy()) for c in df["city"].value_counts().index[:10])
        },
        "importance_pct": (imp / imp.sum() * 100).round(1).sort_values(ascending=False).to_dict(),
    }
    return oof, metrics


def new_area(df: pd.DataFrame, Xb: pd.DataFrame) -> dict:
    y = np.log(df["market_value"].astype(float).to_numpy())
    groups = df["neighborhood"].fillna("unknown").to_numpy()
    est = pd.Series(np.nan, index=df.index)
    base = pd.Series(np.nan, index=df.index)
    for k, (i_tr, i_te) in enumerate(GroupKFold(5).split(df, groups=groups)):
        t0 = time.time()
        train, test = df.iloc[i_tr], df.iloc[i_te]
        X_tr = _train_features(train, Xb, GroupKFold(5), groups=groups[i_tr], use_neighbourhood=False)
        X_te = add_value_features(train, test, Xb.loc[test.index], use_neighbourhood=False)
        model = _fit(X_tr, y[i_tr])
        est.loc[test.index] = np.exp(model.predict(X_te))
        base.loc[test.index] = baseline_estimate(train, test, use_neighbourhood=False).to_numpy()
        print(f"  new_area fold {k + 1}/5 in {time.time() - t0:.0f}s")
    actual = df["market_value"].astype(float).to_numpy()
    return {"model": ratio_metrics(est, actual), "baseline_city_ppsf": ratio_metrics(base, actual)}


def run(data_dir: Path, url: str) -> dict:
    art = data_dir / "artifacts"
    art.mkdir(parents=True, exist_ok=True)
    df = read_training_rows(url)
    print(f"  {len(df):,} training rows")
    Xb = base_features(df)
    oof, fill = fill_in(df, Xb)
    area = new_area(df, Xb)
    version = datetime.now(timezone.utc).strftime("lgbm-%Y%m%d-%H%M")
    metrics = {"version": version, "rows": len(df), "target": "2026 CCAD certified market value",
               "fill_in": fill, "new_area": area}
    params = {**PARAMS, "rounds": ROUNDS, "quantiles": QUANTILES, "features": FEATURES}
    oof.reset_index().to_parquet(art / "oof.parquet")
    (art / "model_run.json").write_text(json.dumps({"version": version, "params": params, "metrics": metrics}, indent=2))
    print(json.dumps(metrics, indent=2))
    return metrics
