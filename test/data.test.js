'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanRows, aggregate, summarise, insights, loadData } = require('../lib/data');

const row = (over = {}) => ({
  date: '2026-10-01', service: 'search', region: 'ap-southeast-1',
  requests: 1000, errors: 10, p95_ms: 200, cost_usd: 10, ...over,
});

test('exact duplicate is dropped, not summed', () => {
  const { rows, issues } = cleanRows([row(), row()]);
  assert.equal(rows.length, 1);
  assert.equal(aggregate(rows).requests, 1000);
  assert.ok(issues.some((i) => i.type === 'exact-duplicate'));
});

test('conflicting duplicate after case-normalisation is quarantined', () => {
  const { rows, issues } = cleanRows([
    row({ service: 'payments-api' }),
    row({ service: 'Payments-API', requests: 999999, p95_ms: 46 }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requests, 1000);
  assert.ok(issues.some((i) => i.type === 'service-name-variant'));
  assert.ok(issues.some((i) => i.type === 'conflicting-duplicate'));
});

test('negative cost excluded from cost but row still counts', () => {
  const { rows, issues } = cleanRows([
    row({ cost_usd: -130.28 }),
    row({ date: '2026-10-02', cost_usd: 50 }),
  ]);
  const totals = aggregate(rows);
  assert.equal(totals.requests, 2000);
  assert.equal(totals.costUsd, 50);
  assert.ok(issues.some((i) => i.type === 'negative-cost'));
});

test('null p95 excluded from latency average', () => {
  const { rows } = cleanRows([
    row({ p95_ms: null }),
    row({ date: '2026-10-02', p95_ms: 300 }),
  ]);
  assert.equal(aggregate(rows).avgDailyP95Ms, 300);
});

test('missing day is flagged, not treated as zero', () => {
  const { issues } = cleanRows([
    row({ service: 'web-gateway' }),
    row({ service: 'search' }),
    row({ service: 'search', date: '2026-10-02' }),
  ]);
  assert.ok(issues.some((i) => i.type === 'missing-day' && i.service === 'web-gateway'));
});

test('aggregation: error rate and cost per million', () => {
  const totals = aggregate([row({ requests: 2000000, errors: 10000, cost_usd: 400 })]);
  assert.equal(totals.errorRatePct, 0.5);
  assert.equal(totals.costPerMillionRequests, 200);
});

test('real dataset: search is the deteriorating service', () => {
  const data = loadData();
  assert.equal(data.rawCount, 241);
  assert.equal(data.rows.length, 239); // 1 exact dup + 1 quarantined conflict
  const result = insights(data.rows);
  assert.equal(result.findings[0].service, 'search');
  assert.ok(result.findings[0].errorRateMultiple > 2);
  const summary = summarise(data.rows, { service: 'search' });
  assert.equal(summary.byService.length, 1);
  assert.equal(summary.byService[0].service, 'search');
});
