"""parcels <step>: fetch | load | train | score | all"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _load_env() -> None:
    env = ROOT / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())


def main() -> None:
    _load_env()
    p = argparse.ArgumentParser(prog="parcels")
    p.add_argument("step", choices=["fetch", "load", "train", "score", "all"])
    p.add_argument("--data-dir", type=Path, default=ROOT / "data")
    a = p.parse_args()
    steps = ["fetch", "load", "train", "score"] if a.step == "all" else [a.step]
    for step in steps:
        if step == "fetch":
            from . import fetch
            fetch.run(a.data_dir)
        elif step == "load":
            from . import load
            load.run(a.data_dir, os.environ["DIRECT_DATABASE_URL"])
        elif step == "train":
            from . import train
            train.run(a.data_dir, os.environ["DIRECT_DATABASE_URL"])
        elif step == "score":
            from . import score
            score.run(a.data_dir, os.environ["DIRECT_DATABASE_URL"])


if __name__ == "__main__":
    main()
