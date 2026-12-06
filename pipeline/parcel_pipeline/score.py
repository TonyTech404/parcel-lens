"""Publish a training run: record it in model_run and write each home's estimate to valuation.

One transaction, so the app switches from the old model to the new one in a single step.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg


def run(data_dir: Path, url: str) -> None:
    art = data_dir / "artifacts"
    run_info = json.loads((art / "model_run.json").read_text())
    oof = pd.read_parquet(art / "oof.parquet")
    version = run_info["version"]
    metrics = run_info["metrics"]
    importance = metrics["fill_in"]["importance_pct"]

    rows = [
        (int(r.prop_id), version, int(round(r.estimate)), int(round(r.low)), int(round(r.high)),
         None if np.isnan(r.baseline) else int(round(r.baseline)), json.dumps(list(r.factors)))
        for r in oof.itertuples(index=False)
    ]

    with psycopg.connect(url) as conn, conn.cursor() as cur:
        cur.execute("update model_run set is_current = false where is_current")
        cur.execute(
            """insert into model_run (version, params, metrics, feature_importance, is_current)
               values (%s, %s, %s, %s, true)
               on conflict (version) do update set params = excluded.params, metrics = excluded.metrics,
                 feature_importance = excluded.feature_importance, is_current = true""",
            [version, json.dumps(run_info["params"]), json.dumps(metrics), json.dumps(importance)],
        )
        cur.execute("create temp table stage_valuation (like valuation) on commit drop")
        with cur.copy("copy stage_valuation (prop_id, model_version, estimate, low, high, baseline, factors) from stdin") as cp:
            for row in rows:
                cp.write_row(row)
        cur.execute("delete from valuation v where not exists (select 1 from stage_valuation s where s.prop_id = v.prop_id)")
        cur.execute("""insert into valuation select * from stage_valuation
                       on conflict (prop_id) do update set model_version = excluded.model_version,
                         estimate = excluded.estimate, low = excluded.low, high = excluded.high,
                         baseline = excluded.baseline, factors = excluded.factors""")
        print(f"  wrote {cur.rowcount:,} valuations for {version}")
        # Summaries were written about the previous model's numbers.
        cur.execute("delete from ai_summary where model_version <> %s", [version])
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("refresh materialized view concurrently hex_stats")
        conn.execute("vacuum analyze valuation")
    print("  refreshed hex_stats")
