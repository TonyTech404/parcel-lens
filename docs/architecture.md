# Architecture

```
 Texas Open Data Portal ──┐                         ┌──────────────── Cloudflare ───────────────┐
 (CCAD 2026 appraisal)    │   pipeline/ (Python)    │  Worker, placed in AWS us-east-2          │
                          ├─► fetch → load ───┐     │   /api/*  Hono app (TypeScript)           │
 TxGIO StratMap parcels ──┘          train ─┐ │     │   /*      React app (static assets)       │
                                     score ─┤ │     │   edge cache for /api/tiles/*             │
                                            ▼ ▼     └───────────────┬───────────────────────────┘
                                ┌──────────────────────┐            │ Hyperdrive (pooled)
                                │ Neon Postgres 18     │◄───────────┘
                                │ + PostGIS 3.6        │
                                │ (AWS us-east-2)      │            Claude API (analyst notes)
                                └──────────────────────┘
```

## Data flow

1. **fetch** pages through the CCAD 2026 residential records (owner columns never requested) and
   downloads the TxGIO parcel file. A manifest records URL, row count and SHA-256 for each file.
2. **load** types and cleans the records (`clean.py`), merges multi-part parcels, simplifies outlines
   to about 1 m, works out lot size (CCAD square feet, else acres, else mapped area), marks which
   homes the model may train on and why the others may not, and upserts everything in one
   transaction. Each run is recorded in `load_run` with its counts.
3. **train** reads the eligible homes back from Postgres, builds features (`features.py`) with all
   value-based features computed out-of-fold, and runs the two evaluations. Point estimates, quantile
   ranges and per-factor contributions (LightGBM `pred_contrib`, grouped into readable factors) are
   kept for every home, out-of-fold.
4. **score** publishes a run: `model_run` gets the metrics, `valuation` gets every home's estimate,
   range and factors, old analyst notes are dropped, and the hexagon view is refreshed, all so the
   app switches models in one step.

## Tables

| Table | What it holds |
|---|---|
| `property` | One row per mapped residential parcel: record fields, 2026 and 2025 county values, outline (MultiPolygon, 4326) and a point on the surface (geography) |
| `valuation` | The current model's estimate, calibrated 80% range, baseline and top factors per home |
| `model_run` | Every published model: parameters, both evaluations, feature importance; one is current |
| `load_run` | Every load: source manifest and row counts, including why rows were left out |
| `hex_stats` | Materialised view: median value, change and model gap per hexagon, at two sizes |
| `ai_summary` | Claude's notes, keyed by property and model version, with the number-check results |
| `rate_limits`, `ai_usage` | The public demo's AI allowance, and a log of every Claude call including rejected drafts |

Indexes that matter: GiST on `geom` (tiles) and on `centroid` (comparable-home KNN), GIN trigram
on `address` (search).

## Request paths

- **Map tile** `GET /api/tiles/{z}/{x}/{y}?v={model}`: edge cache hit, or one `ST_AsMVT` query. At
  zoom 14 and above it returns parcels with value, change, gap and range position; below, hexagons.
- **Record** `GET /api/properties/:id` and `/comps`: one query each. Comps run a KNN index scan and
  report the database's own execution time.
- **Analyst note** `POST /api/properties/:id/summary`: cached note, or Claude via structured output,
  number check, at most one retry, template fallback. Rate-limited per IP and per day.

## Running it

See the README. In short: `uv run parcels all` loads and models the county; `npm run dev` runs the
API and web app against it; `docker compose` brings up PostGIS, the app and the pipeline together.
