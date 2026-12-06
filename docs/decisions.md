# Decisions

Short records of the choices that shaped Parcel Lens, and what was given up for each.

## 1. Model the county value, and say so everywhere

Texas does not disclose sale prices, so there is no public sales dataset to train on. The target is
the appraisal district's 2026 certified market value. That value is itself the output of the
district's mass-appraisal model, built from much the same features, so a low error partly means the
model reproduces the county's method. The Model page and every property record say this plainly.

*Given up:* a model of market value. *With sales data* (a brokerage's MLS feed) the pipeline would be
retrained on sale prices with a time-based split, and the gap between county value and market value
becomes the product.

## 2. Show out-of-fold estimates only

The estimate on each record comes from the cross-validation fold model that never saw that home. A
model trained on everything would show estimates closer to the county value, and look better, for
the wrong reason.

*Given up:* a single deployable model artefact. Scoring a new home would use the full-data model;
this demo only values homes it already knows.

## 3. Two evaluations, both against a baseline

Random 5-fold CV measures the everyday case (a home among known neighbours). Holding out whole
appraisal neighbourhoods measures how the model does with no local evidence. Both report IAAO
ratio-study statistics (COD, PRD) as well as plain percentage error, next to a $/sq ft baseline.

## 4. Calibrate the range instead of trusting quantile models

The raw 10–90 quantile range held only 74.7% of county values. A cross-fitted conformal adjustment
brings it to 80% on held-out folds. See [ai-review-log.md](ai-review-log.md), entry 1.

## 5. Python for data and modelling, TypeScript for the product

The pipeline (pandas, GeoPandas, LightGBM) runs offline and writes results to Postgres; the live
site never runs Python. The API and web app are TypeScript. The database is the contract between
them.

*Given up:* real-time scoring of arbitrary inputs, which nothing in the product needs.

## 6. PostGIS does the spatial work

Comparable homes are a KNN index scan (`<->` on a GiST index over geography points), filtered by
size and age, capped by `st_dwithin`. Map tiles are built by `ST_AsMVT` from the same tables. No
separate search or tile service to keep in sync.

## 7. Tiles from the database, cached at the edge

Vector tiles are generated per request by PostGIS and cached by the Worker in Cloudflare's cache.
Tile URLs carry the model version, so publishing a new model changes every URL and nothing stale is
served. Zoomed out, tiles come from a materialised view of hexagon summaries rather than 300,000
parcels.

*Given up:* the lowest possible first-load latency of pre-built PMTiles on object storage. The
trade buys one source of truth and a refresh that is a single SQL statement.

## 8. Worker placed next to the database

The Worker runs in AWS us-east-2, beside the Neon database, rather than near each visitor. A record
view makes several queries; placing the code by the data means one long hop (visitor to Worker)
instead of one per query. Hyperdrive keeps connections warm. The same lesson came from an earlier
project, where moving the Worker next to the database took a cold request from 10 s to under 1 s.

## 9. Keep owners out of it

The appraisal records include owner names and mailing addresses. The fetch step never requests
those columns, and a test checks the cleaning step cannot pass an owner column through. Property
addresses and county values are public record and are what the tool is about.

## 10. Claude writes notes, the database checks them

Claude turns a record into a short analyst note. It gets each fact with the exact text to use, and
every number in its answer must match one of those facts. A failing draft is sent back once with
the offending numbers; a second failure falls back to a template note built only from fact text.
The UI shows which fact each number matched.

*Given up:* freer prose (no derived figures like "about 9% more per square foot" unless given as a
fact). Accuracy matters more than flourish here.

## 11. Leave out what the model cannot value well

Townhomes, condos, manufactured homes and parcels without buildings stay on the map but get no
estimate, and the record says why. About 26,000 records have no parcel shape in the state's
snapshot (mostly condos and subdivisions newer than the snapshot) and are not mapped; the Data page
reports the counts from the last load.
