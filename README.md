# Parcel Lens

Property valuation for every single-family home in Collin County, Texas, built from public data.
A Python pipeline loads the county's 2026 appraisal roll and parcel map into PostGIS and trains a
LightGBM model. A TypeScript API serves map tiles, comparable homes and model statistics straight
from the database, and a React map shows where each home sits against the model. Claude writes a
short analyst note for any home, and every number in the note is checked against the record before
it is shown.

**Live: [parcels.buildwithanthony.com](https://parcels.buildwithanthony.com)** · [Walkthrough video (1:54, narrated)](https://github.com/TonyTech404/parcel-lens/releases/download/v1.0.0/parcel-lens-walkthrough.mp4) · [How good is the model?](https://parcels.buildwithanthony.com/model) · [AI review log](docs/ai-review-log.md)

![A home in McKinney: the county value, the model's estimate and 80% range, what moves the estimate, and six comparable homes on the map](docs/screenshots/record.png)

## What it models, honestly

Texas does not require sale prices to be disclosed, so there is no public sales record to train on.
The target is the **county appraisal district's 2026 certified market value**. The model learns to
reproduce the county's valuation from the home itself, its location and the values around it. That
makes it useful for spotting homes the county valued differently from similar homes nearby, and
it is no claim about what a home would sell for. The app says this wherever an estimate appears.

Owner names and mailing addresses are in the source data and are never downloaded.

## Try it

1. **The map.** Hexagons show the change in county value since 2025: teal fell, brown rose. Switch
   to **Vs model** to see where the county is above or below the model, or **2026 value**.
2. **Zoom in** or search an address (try *3107 Melrose*). At street level every parcel is drawn and
   clickable.
3. **Open a home.** The record shows the county value against the model's estimate and calibrated
   80% range, the factors that move the estimate for this home, and the nearest comparable homes,
   numbered on the map. The comps query reports its own execution time from Postgres.
4. **Write note.** Claude Haiku 5.5 writes a note from a list of facts. Expand *numbers checked*
   to see each number in the note matched to the fact it came from.
5. **Outliers** lists homes whose county value is furthest from the model, with filters.
   **Model** shows both evaluations against a baseline. **Data** lists sources and exclusions.

## How good is the model

Every figure is measured on homes the model did not see. Two evaluations, because "random homes"
is easy when the neighbours are in the training set:

| 308,796 homes | Typical error (MdAPE) | Within 10% | COD | PRD |
|---|---|---|---|---|
| **Random 5-fold**, model | **2.56%** | 93.0% | 4.0 | 1.005 |
| Random 5-fold, baseline: neighbourhood median $/sq ft × area | 6.87% | 65.8% | 9.2 | 1.004 |
| **Whole neighbourhoods held out**, model | **5.92%** | 72.3% | 8.1 | 1.013 |
| Neighbourhoods held out, baseline: city median $/sq ft × area | 10.46% | 48.2% | 13.6 | 1.040 |

COD and PRD are the IAAO ratio-study measures assessors are held to (COD 5–15 and PRD 0.98–1.03 for
single-family homes).

The 80% range comes from quantile models. Out of the box it held the county value 74.7% of the time.
Cross-fitted conformal calibration widens it using the other folds' errors; it now holds 80.0%,
with a median width of 10.6% of the estimate. The estimates on the map are out-of-fold: each home
is valued by the fold model that never saw it.

![Model page: both evaluations against a baseline, and the calibrated range](docs/screenshots/model.png)

## Analyst notes that cannot invent numbers

![A Claude note with 17 numbers, each matched to a fact from the record](docs/screenshots/note.png)

The API builds a list of typed facts for the home (money, percentages, counts, years, areas,
labels) and asks Claude for a short note using only those facts, as structured output. Every
number in the draft, including numbers written as words, must match a fact of the same kind. A
draft that fails is sent back once with the mismatches; if it fails again, the visitor gets a
template note built from the same facts, labelled as such. Notes are cached per model version, and
the public demo has per-IP and daily limits. Every call is logged with tokens, latency and any
rejection reason.

## Architecture

```mermaid
flowchart LR
  subgraph Sources[Public data]
    CAD[Collin CAD 2026 roll<br/>Texas Open Data Portal]
    GIS[TxGIO StratMap<br/>parcel outlines]
  end
  subgraph Pipeline["pipeline/ (Python, uv)"]
    F[fetch] --> L[clean + load] --> T[train<br/>LightGBM, out-of-fold] --> S[score + publish]
  end
  subgraph CF["Cloudflare Worker (placed in AWS us-east-2)"]
    API[Hono API<br/>TypeScript]
    UI[React + MapLibre<br/>static assets]
    C[(Edge cache<br/>vector tiles)]
  end
  DB[(Neon Postgres 18<br/>PostGIS 3.6)]
  CAD --> F
  GIS --> F
  L --> DB
  S --> DB
  API -- Hyperdrive --> DB
  API --- C
  API -- notes --> Claude[Claude Haiku 5.5]
  UI --- API
```

- **PostGIS does the spatial work.** Map tiles are `ST_AsMVT` queries: parcels from zoom 14, a
  materialised hexagon view below. Comparable homes are a KNN index scan (`<->` on a geography
  GiST index) filtered by size and age. Search uses a trigram index.
- **Tiles are cached at the edge** and their URLs carry the model version, so publishing a model
  changes every URL and nothing stale is served.
- **The Worker is placed next to the database** (`aws:us-east-2`), so each request's several
  queries are local; Hyperdrive pools the connections.
- **Python for data and modelling, TypeScript for the product.** They meet only at the database
  schema, which is versioned in `db/migrations`.

More in [docs/architecture.md](docs/architecture.md) and the reasoning behind each choice in
[docs/decisions.md](docs/decisions.md).

## Built with AI, checked by a person

Most of the code was typed by Claude Code. [docs/ai-review-log.md](docs/ai-review-log.md) records
15 places where the AI-written code or the AI's first assumption was wrong, how each was caught,
and what replaced it: an "80% range" that covered 75%, a materialised view that would never
finish, a filter that silently returned zero rows, a CI check that could never pass, notes that
quietly fell back to templates in production. It also lists the ML decisions made up front because
generated ML code often gets them wrong (target leakage through neighbourhood features, evaluating
only on random splits, trusting quantile models' coverage).

## Running it

You need [uv](https://docs.astral.sh/uv/), Node 22 and a Postgres with PostGIS.

**With Docker (everything local):**

```bash
docker compose up -d --build --wait
PARCELS_CITY=Anna PARCELS_ROUNDS=150 docker compose run --rm pipeline all   # one city, a few minutes
open http://localhost:8787
```

Drop `PARCELS_CITY` and `PARCELS_ROUNDS` to load and model the whole county (about 20 minutes and
about 1 GB of downloads on disk). Set `ANTHROPIC_API_KEY` for Claude notes; without it the app uses the template.

**Against your own database:**

```bash
cp .env.example .env                 # DATABASE_URL, DIRECT_DATABASE_URL, ANTHROPIC_API_KEY
npm ci && npm run db:migrate
cd pipeline && uv sync && uv run parcels all && cd ..
npm run dev                          # API on :8787, web on :5174
```

**Tests:**

```bash
cd pipeline && uv run pytest         # cleaning rules, out-of-fold features, metrics, calibration
npm test                             # number checker, notes, and the API against a test database
```

CI runs both, plus an end-to-end job: PostGIS in Docker, the app image, the pipeline on one city
from a fresh download, then queries against the loaded data. TxGIO's CDN refuses GitHub's runners,
so that job takes the parcel outlines from a [one-city extract](https://github.com/TonyTech404/parcel-lens/releases/tag/data-anna-2026)
of the same public-domain file (parcel id and outline only); the values still come live from the
Texas Open Data Portal.

## Data

| Source | What | Licence |
|---|---|---|
| [Collin CAD 2026 certified appraisal data](https://data.texas.gov/) (dataset `5tkr-3759`) | Values, building and land attributes, 364,455 residential records | Public record |
| [TxGIO StratMap 2026 land parcels](https://data.geographic.texas.gov/), Collin County | Parcel outlines | Public domain |
| [OpenFreeMap](https://openfreemap.org/) | Base map | OpenStreetMap contributors, ODbL |

337,460 homes are mapped; 308,796 are valued by the model. The rest are left out with a recorded
reason (no building, non-standard class, implausible size, age or value, missing lot size), shown
on the Data page.

This is an independent demonstration. It is not affiliated with Collin Central Appraisal District
or any property company, and its estimates are not appraisals.
