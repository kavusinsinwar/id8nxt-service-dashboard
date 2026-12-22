'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DATA_PATH = path.join(__dirname, '..', 'data', 'service-usage.json');

/**
 * Clean raw daily service-usage rows and report every rough edge found.
 *
 * Decisions (also documented in README):
 * - Service names are normalised to lowercase ("Payments-API" -> "payments-api").
 * - An exact duplicate row (same date+service and identical metrics) is dropped:
 *   it is a double-ingestion, so summing it would double-count that day.
 * - A conflicting duplicate (same date+normalised service, different metrics) is
 *   quarantined: excluded from aggregates and flagged, because we cannot tell
 *   which row is real. In this dataset the 2026-10-19 "Payments-API" row looks
 *   like web-gateway traffic (588k requests, 46ms p95) on the one day
 *   web-gateway is missing, so it is most likely mislabelled.
 * - Negative cost is excluded from cost totals (kept for request/error counts)
 *   and flagged; a negative daily cost is a billing artefact, not spend.
 * - Null p95 is excluded from latency averages; the day still counts elsewhere.
 */
function cleanRows(raw) {
  const issues = [];
  const seen = new Map(); // "date|service" -> kept row
  const rows = [];

  for (const input of raw) {
    const row = { ...input, service: String(input.service).trim().toLowerCase() };
    if (row.service !== input.service) {
      issues.push({
        type: 'service-name-variant',
        date: row.date,
        service: row.service,
        detail: `Service name "${input.service}" normalised to "${row.service}".`,
      });
    }
    if (row.p95_ms === null || row.p95_ms === undefined) {
      issues.push({
        type: 'missing-p95',
        date: row.date,
        service: row.service,
        detail: 'p95_ms is null; excluded from latency averages.',
      });
      row.p95_ms = null;
    }
    if (typeof row.cost_usd === 'number' && row.cost_usd < 0) {
      issues.push({
        type: 'negative-cost',
        date: row.date,
        service: row.service,
        detail: `cost_usd is ${row.cost_usd}; excluded from cost totals.`,
      });
    }

    const key = `${row.date}|${row.service}`;
    const existing = seen.get(key);
    if (existing) {
      const identical =
        existing.requests === row.requests &&
        existing.errors === row.errors &&
        existing.p95_ms === row.p95_ms &&
        existing.cost_usd === row.cost_usd;
      issues.push({
        type: identical ? 'exact-duplicate' : 'conflicting-duplicate',
        date: row.date,
        service: row.service,
        detail: identical
          ? 'Identical duplicate row dropped (not summed, to avoid double-counting).'
          : 'Second row for same date+service with different metrics quarantined ' +
            '(excluded from aggregates); values resemble web-gateway on its missing day, so likely mislabelled.',
      });
      continue;
    }
    seen.set(key, row);
    rows.push(row);
  }

  // Missing days per service, across the dataset's date range.
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const services = [...new Set(rows.map((r) => r.service))].sort();
  for (const service of services) {
    const have = new Set(rows.filter((r) => r.service === service).map((r) => r.date));
    for (const date of dates) {
      if (!have.has(date)) {
        issues.push({
          type: 'missing-day',
          date,
          service,
          detail: `No row for ${service} on ${date}; treated as no data, not zero traffic.`,
        });
      }
    }
  }

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));
  return { rows, issues, services, dates };
}

function loadData(filePath = DATA_PATH) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return { rawCount: raw.length, ...cleanRows(raw) };
}

function filterRows(rows, { service, from, to } = {}) {
  return rows.filter(
    (r) =>
      (!service || service === 'all' || r.service === service) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to),
  );
}

const round = (n, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Aggregate a set of cleaned rows into decision numbers. */
function aggregate(rows) {
  const requests = rows.reduce((s, r) => s + r.requests, 0);
  const errors = rows.reduce((s, r) => s + r.errors, 0);
  const cost = rows.reduce((s, r) => s + (r.cost_usd > 0 ? r.cost_usd : 0), 0);
  const p95Values = rows.filter((r) => r.p95_ms !== null).map((r) => r.p95_ms);
  // Request-weighted mean of daily p95s (a daily p95 cannot be re-percentiled,
  // so this is labelled "avg daily p95", never "the p95").
  const p95Weighted =
    p95Values.length === 0
      ? null
      : rows
          .filter((r) => r.p95_ms !== null)
          .reduce((s, r) => s + r.p95_ms * r.requests, 0) /
        rows.filter((r) => r.p95_ms !== null).reduce((s, r) => s + r.requests, 0);
  return {
    days: new Set(rows.map((r) => r.date)).size,
    requests,
    errors,
    errorRatePct: requests ? round((errors / requests) * 100, 3) : 0,
    costUsd: round(cost),
    costPerMillionRequests: requests ? round((cost / requests) * 1e6) : 0,
    avgDailyP95Ms: p95Weighted === null ? null : Math.round(p95Weighted),
    worstDayP95Ms: p95Values.length ? Math.max(...p95Values) : null,
  };
}

function summarise(rows, filters = {}) {
  const filtered = filterRows(rows, filters);
  const byService = [...new Set(filtered.map((r) => r.service))]
    .sort()
    .map((service) => ({
      service,
      region: filtered.find((r) => r.service === service)?.region,
      ...aggregate(filtered.filter((r) => r.service === service)),
    }))
    .sort((a, b) => b.errorRatePct - a.errorRatePct);
  return { filters, totals: aggregate(filtered), byService };
}

/** Daily series for charting: one point per date in the filtered set. */
function timeseries(rows, filters = {}) {
  const filtered = filterRows(rows, filters);
  const byDate = new Map();
  for (const row of filtered) {
    if (!byDate.has(row.date)) byDate.set(row.date, []);
    byDate.get(row.date).push(row);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, dayRows]) => ({ date, ...aggregate(dayRows) }));
}

/**
 * Automatic insight: compare the second half of the period with the first half
 * per service and surface the biggest deterioration in error rate / latency.
 */
function insights(rows) {
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const mid = dates[Math.floor(dates.length / 2)];
  const findings = [];
  for (const service of [...new Set(rows.map((r) => r.service))]) {
    const svc = rows.filter((r) => r.service === service);
    const first = aggregate(svc.filter((r) => r.date < mid));
    const second = aggregate(svc.filter((r) => r.date >= mid));
    if (!first.requests || !second.requests) continue;
    findings.push({
      service,
      firstHalf: { errorRatePct: first.errorRatePct, avgDailyP95Ms: first.avgDailyP95Ms },
      secondHalf: { errorRatePct: second.errorRatePct, avgDailyP95Ms: second.avgDailyP95Ms },
      errorRateChangePctPoints: round(second.errorRatePct - first.errorRatePct, 3),
      errorRateMultiple:
        first.errorRatePct > 0 ? round(second.errorRatePct / first.errorRatePct, 2) : null,
      p95ChangeMs:
        first.avgDailyP95Ms !== null && second.avgDailyP95Ms !== null
          ? second.avgDailyP95Ms - first.avgDailyP95Ms
          : null,
    });
  }
  findings.sort((a, b) => b.errorRateChangePctPoints - a.errorRateChangePctPoints);
  const worst = findings[0];
  return {
    splitDate: mid,
    headline:
      worst && worst.errorRateChangePctPoints > 0.1
        ? `${worst.service} is getting worse: error rate ${worst.firstHalf.errorRatePct}% → ` +
          `${worst.secondHalf.errorRatePct}% (${worst.errorRateMultiple}×) and avg daily p95 ` +
          `${worst.firstHalf.avgDailyP95Ms}ms → ${worst.secondHalf.avgDailyP95Ms}ms ` +
          `comparing the second half of the period with the first.`
        : 'No service shows a material deterioration between the two halves of the period.',
    findings,
  };
}

module.exports = { cleanRows, loadData, filterRows, aggregate, summarise, timeseries, insights };
