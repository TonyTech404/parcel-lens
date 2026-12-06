# AI review log

Parcel Lens was built with Claude Code doing most of the typing. This log records the places where
the AI-written code or the AI's first assumption was wrong, how each one was caught, and what
replaced it. Every entry happened during this build; none are hypothetical.

The pattern that caught almost all of them: measure the thing instead of trusting that it works.

---

### 1. The "80% range" was a 75% range

**What the AI wrote.** Two LightGBM quantile models at the 10th and 90th percentiles, labelled as
an 80% range in the UI.

**How it was caught.** Training logs out-of-fold coverage: how often the county value actually
lands inside the range on homes the model did not see. It was 74.7%. A range labelled 80% that
holds 75% of the time overstates the model's confidence, and an analyst would read it as tighter
evidence than it is.

**What replaced it.** Cross-fitted conformalised quantile regression (CQR): for each fold, widen the
range by the conformity-score quantile computed on the other folds, so the coverage reported for
a fold is measured on rows the adjustment never saw. Coverage is now reported both before and after
the adjustment on the Model page. `features.conformal_widen`, with a unit test that starts from a
badly narrow range and checks the result lands at 80%.

### 2. A materialised view that would not finish

**What the AI wrote.** The hexagon summaries for the zoomed-out map generated a hexagon grid over
the county in a CTE, then joined 300,000 home points to it with `st_intersects`.

**How it was caught.** The migration was still running after five minutes; `pg_stat_activity`
showed it stuck on that statement. The grid lives in a CTE, so it has no spatial index, and every
point is tested against every cell.

**What replaced it.** Ask PostGIS for each home's own cell: `cross join lateral
st_hexagongrid(size, point)` returns only the cell (or two, on an edge) covering that point, and
`distinct on` keeps one. 20,000 homes took 119 ms in a test query; the whole view builds in about 7
seconds.

### 3. The wrong category code returned zero rows, silently

**What the AI assumed.** That the appraisal district's dataset uses the state property code `A1`
for single-family homes, as the TxGIO parcel file does.

**How it was caught.** The first profiling query (`count(*) where propcategorycode = 'A1'`) came
back 0. An empty result is easy to read as "no data" and move on.

**What replaced it.** Grouping by the real values first. The CCAD dataset uses category `A`
(364,455 residential records) and puts the finer class in `imprvclasscd`. The pipeline filters on
`proptype = 'Real' and propcategorycode = 'A'`, and the cleaning rules parse the class codes
(`R04+`, `R04TDI`, ...) into a grade and a family, with tests for each pattern.

### 4. "Blocked from outside the US" was a guess

**What the AI assumed.** The county's GIS server timed out from the Philippines, and the state's
parcel CDN answered 403, so the first plan was to route downloads through a US proxy.

**How it was caught.** Testing the 403 before building around it: the same request with a browser
User-Agent and Referer returned 206. The county server really is unreachable from here; the state
CDN only rejects non-browser clients.

**What replaced it.** The fetch step sends browser headers to the TxGIO CDN, uses the Texas Open
Data Portal for the appraisal records instead of the county server, and records a SHA-256 for every
file it downloads.

### 5. The map rendered at zero height

**What the AI wrote.** A map container with Tailwind's `absolute inset-0`.

**How it was caught.** The first screenshot showed panels over an empty page, with no console
errors. Checking in the browser: the map element's height was 0. MapLibre's stylesheet sets
`position: relative` on the map element, and unlayered CSS beats Tailwind v4's layered utilities.

**What replaced it.** The positioning lives on a wrapper `div`, with a comment explaining why.

### 6. Opening a record would have rebuilt the map

**What the AI wrote.** Two routes, `/` and `/p/:id`, each rendering the map page.

**How it was caught.** Reviewing the router before testing: React treats them as different route
elements, so every click on a parcel would tear down and re-create the WebGL map and refetch every
tile.

**What replaced it.** One route with a child for `p/:id`; the map page reads the id with `useMatch`,
so the map stays mounted and only the panel changes.

### 7. A smoke test that looked like a broken tile endpoint

**What the AI wrote.** A tile smoke test using hand-computed tile coordinates for Collin County.

**How it was caught.** Every tile came back 200 with 0 bytes. Before debugging the endpoint, the
tile maths was redone by hand: x was 239 at zoom 10, which is 70 km east of the county. With the
right coordinates (236/411) the endpoint returned 4 KB.

**What replaced it.** The integration tests and the CI end-to-end job fetch tiles whose coordinates
were checked against the data, and assert a non-trivial size.

---

## Things decided up front because AI-generated ML code often gets them wrong

These were not corrections, but they are the usual failure modes, so they were designed in and tested:

- **Target leakage.** The county's land and building values add up to the target, so they are not
  features. Neighbourhood and nearby-home values are computed out-of-fold, with nested folds for the
  training rows themselves (`tests/test_features.py` checks that a home's own value cannot change
  its features).
- **In-sample estimates.** The estimate shown for each home comes from the fold model that never saw
  it, never from a model trained on everything.
- **Optimistic evaluation.** Besides random cross-validation, whole neighbourhoods are held out, so
  the "new area" score shows what happens without local evidence.
- **A yardstick.** Every metric sits next to a neighbourhood $/sq ft baseline, so "2.6% error" has
  something to be compared with.
- **LLM numbers.** Claude's notes are checked number by number against the facts it was given; a
  draft with any unknown number is rejected (see `api/src/lib/numbers.ts`).

---

### 8. The number checker could not read "Six"

**What the AI wrote.** A checker that finds numbers written with digits, plus a prompt telling
Claude to write every number with digits.

**How it was caught.** Reading the first live note rather than only its pass/fail result. Claude
wrote "Six comparable homes have a median county value of $501,519": correct, but the checker had
not checked it, because it never saw a number. The prompt instruction alone was not a guarantee; a
made-up count written as a word would have passed.

**What replaced it.** The checker also reads number words (two to twenty, the tens, "dozen",
"hundred"), matched against the facts like digits. "One" is excluded on purpose: it is usually a
pronoun, and rejecting good notes over it would push readers to the template for no reason. The
prompt now gives the example ("6 comparable homes", not "six"), and there are tests for both a
correct and a made-up count written as a word.

### 9. ...and it rejected correct notes that named the street

**What the AI wrote.** A list of facts for the checker that covered every value, area, year and
percentage, but not the address.

**How it was caught.** The `ai_usage` table logs every rejected draft with the unmatched numbers.
The first two live notes were each rejected once for `12309`, the house number in "12309 Murray Ln".
The retry fixed it each time, so the UI looked fine, but every note cost two Claude calls and the
checker was teaching the model to avoid naming the home.

**What replaced it.** The house number and ZIP code are facts. A test checks that a note naming the
home's own address passes and one naming a different house number does not.

### 10. Notes that silently became templates

**What the AI wrote.** `messages.parse` with a 600-token cap, on the reasoning that a short note
needs few tokens.

**How it was caught.** Some notes came back as the template with "The AI call failed". The error
was a JSON parse failure, which looked like a model formatting problem. Rather than retrying blindly,
the call was changed to parse the answer itself and log the stop reason and content block types of
any unusable answer. The log then said exactly what was happening: `stop_reason max_tokens, 0 chars,
blocks: thinking`. Claude Haiku 5.5 thinks by default, and on the longer prompts it spent the whole
600-token budget thinking and never wrote the answer.

**What replaced it.** Thinking is disabled for this call (allowed at low effort on Haiku 5.5;
copying given facts into prose needs no reasoning) and the cap is 2,000 tokens. A malformed or
refused answer is now a rejected draft that gets the one retry, not an exception, and its stop
reason is logged. After the change, five of five test notes passed the checker on the first draft,
in about 2 seconds each.

### 11. A CI check that could never pass

**What the AI wrote.** The end-to-end job found a home to query with `/api/search?q=st`.

**How it was caught.** Running the same commands by hand against the Docker stack before pushing.
Search returned an empty list, so the next line failed on index 0. The search endpoint ignores
terms shorter than three characters, a rule the same AI had written an hour earlier.

**What replaced it.** `q=100`, which matches house numbers in every city, checked against the
loaded sample before it went into the workflow.

### 12. Shared links opened the record but not the map

**What the AI wrote.** An effect that zooms the map to the selected parcel, deferring with
`map.current?.once('pl:ready', ...)` when the map is still loading.

**How it was caught.** The README screenshot of a shared record link (`/p/325008`) showed the panel
filled in over the whole-county view. On a cold load the record request can finish before the
overview request that creates the map, so `map.current` was still null, the optional chain did
nothing, and the zoom was dropped without an error.

**What replaced it.** The effect also depends on the model version, so it runs again right after
the map is created (effects run in declaration order) and registers for the ready event then.
Checked by screenshotting the cold deep link again.

### 13. A live site that was quietly writing template notes

**What the AI did.** Uploaded the Worker secrets by piping each value out of `.env`.

**How it was caught.** The health check said `"ai":"claude-haiku-5-5"`, but the first note on the
deployed site was the template, labelled "The AI call failed". No usage row had been written, so
the call had thrown before it returned. `wrangler tail` showed `401 Invalid bearer token`. The API
key in `.env` is wrapped in quotes; dotenv strips them, the shell pipe did not, so the secret was
the key with quote characters around it.

**What replaced it.** The secrets were re-uploaded with quotes stripped, checked by asking the live
site for a note (Claude, 17 numbers checked). The fallback did its job: the visitor got a correct
note, clearly labelled, instead of an error.

### 14. A health check that passed one second too early

**What the AI wrote.** The usual PostGIS compose health check, `pg_isready -U parcels`, with the
app waiting on it. It worked on this Mac.

**How it was caught.** The first CI run: the end-to-end job's app container exited with
`ECONNREFUSED` one second after the database was reported healthy. On first start the postgres
image runs a temporary server for its init scripts (PostGIS here), on the Unix socket only, then
restarts. A socket check sees that server. Polling both checks once a second against a fresh
container showed it plainly: socket ready for four seconds, then down, then up; TCP ready only at
the end. Locally the app had happened to start later.

**What replaced it.** The check runs over TCP (`-h 127.0.0.1`), which the temporary server does not
listen on. The app also got a compose health check at 3 seconds, so `--wait` and the pipeline do
not wait on the image's 30-second interval.

### 15. Entry 4 was only half right

**What the AI concluded.** That TxGIO's 403 was about request headers, not location (entry 4).
True from this Mac.

**How it was caught.** With the health check fixed, the CI end-to-end job got through the CCAD
download and then hit `403 Forbidden` from TxGIO's CloudFront, with the same browser headers. The
CDN refuses requests from GitHub-hosted runners. Headers were necessary, not sufficient.

**What replaced it.** `PARCELS_ZIP_URL` lets a run take the parcel file from elsewhere. CI uses a
one-city extract (Anna, 11,285 parcels) published as a release asset of this repo. The first cut
of that extract kept every column of the source file, including owner names and mailing
addresses, which this project never stores; it was rebuilt with only the parcel id and outline
before it was published.
