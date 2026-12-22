# Morning Ops Brief — Service Usage Dashboard

Thirty days of usage for eight services, turned into the page an operations
lead opens first: what is getting worse, which service needs attention, and
what it costs — with the data's rough edges shown, not hidden.

![Dashboard hero with auto-insight and KPI cards](docs/dashboard-hero.png)

![Error rate and latency by day, second half shaded](docs/dashboard-chart.png)

![Service health ranked worst first](docs/dashboard-services.png)

## Run it

```bash
npm start          # http://localhost:3000  (PORT env var to change)
npm test           # node:test suite, no dependencies to install
```

Node 18+ only. Zero external dependencies: the API is Node's built-in `http`,
the chart is hand-drawn inline SVG, so there is nothing to install and the
whole thing runs with one command.

## What the page answers

1. **Is anything getting worse?** An auto-insight compares the second half of
   the period with the first, per service. In this data it fires immediately:
   **search** error rate went **0.62% → 1.68% (2.7×)** and avg daily p95
   **245ms → 683ms** (worst day 1,389ms). That is the first thing to look at.
2. **Which service is worst overall?** KPI cards + a table sorted by error
   rate: search (1.14%), then reports (0.98%, and by far the most expensive
   per request at ~$4,549/1M), then media-resize (0.83%).
3. **What does it cost?** $16,713 over the month for 44.2M requests
   ($378/1M). web-gateway is the biggest line ($3,838) but cheap per request;
   reports is the opposite.

Filters: service and date range (both drive every number, chart and table).
The chart plots error **rate** and avg daily p95 per day, because raw error
counts mostly track weekend traffic dips.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/meta` | services, date range, raw vs clean row counts |
| `GET /api/summary?service=&from=&to=` | totals + per-service aggregates |
| `GET /api/timeseries?service=&from=&to=` | one aggregate point per day |
| `GET /api/insights` | first-half vs second-half deterioration per service |
| `GET /api/data-quality` | every rough edge found and how it was handled |

## Data handling (the rough edges)

241 raw rows → 239 clean rows. Every decision is also listed in the UI:

- **Exact duplicate** — `payments-api` on 2026-10-12 appears twice with
  identical metrics. Dropped, **not summed**: identical values mean
  double-ingestion, and summing would double-count that day.
- **Case variant + conflicting duplicate** — a `Payments-API` row on
  2026-10-19 (588k requests, 46ms p95) sits alongside a normal payments-api
  row for the same day, and it is the one day **web-gateway is missing**
  (29 rows instead of 30). Its values match web-gateway's profile, so it is
  almost certainly mislabelled gateway traffic. I normalise the name, detect
  the conflict, and **quarantine** the row (excluded from aggregates, flagged
  in the UI) rather than silently crediting payments-api with 6× its usual
  traffic or guessing it into web-gateway.
- **Negative cost** — `search` on 2026-10-09 has `cost_usd: -130.28`.
  Excluded from cost totals (a billing artefact, not spend); the day still
  counts for requests/errors.
- **Null p95** — `media-resize` 2026-10-05 and `auth-api` 2026-10-15.
  Excluded from latency averages only.
- **Missing day** — web-gateway 2026-10-19 treated as *no data*, never zero.
- **Latency honesty** — daily p95s cannot be re-percentiled into a true
  period p95, so the UI says "avg daily p95" (request-weighted) and also
  shows the worst single day.

## Tests

`npm test` — 7 tests covering each cleaning rule above, aggregation maths,
and a regression check that search is the deteriorating service in the real
dataset.

## How the coding agent was used

Per the brief, a coding agent drafted the implementation from my plan:
I decided the decision numbers, the cleaning rules above (especially
quarantining rather than reassigning the mislabelled row), and the
first-vs-second-half insight; the agent wrote the server, UI and tests,
which I then reviewed and verified by running the tests and checking the
API responses against the raw data.

## With more time

Alert thresholds with a "since when" marker on the chart (search's break
point), error-budget burn-down per service, and cost anomaly detection —
plus persisting data behind a real datastore instead of a JSON file.
