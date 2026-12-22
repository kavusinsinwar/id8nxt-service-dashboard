'use strict';
const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString('en-US');
const money = (n) => '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });

function query() {
  const p = new URLSearchParams();
  if ($('service').value !== 'all') p.set('service', $('service').value);
  if ($('from').value) p.set('from', $('from').value);
  if ($('to').value) p.set('to', $('to').value);
  return p.toString() ? '?' + p : '';
}

function renderKpis(totals, byService) {
  const worst = byService[0];
  const priciest = [...byService].sort((a, b) => b.costUsd - a.costUsd)[0];
  const cards = [
    { label: 'Error rate', value: totals.errorRatePct + '%', alert: totals.errorRatePct > 0.5,
      hint: `${fmt(totals.errors)} errors in ${fmt(totals.requests)} requests` },
    { label: 'Needs attention', value: worst ? worst.service : '—', alert: true,
      hint: worst ? `${worst.errorRatePct}% errors · avg daily p95 ${worst.avgDailyP95Ms}ms` : '' },
    { label: 'Avg daily p95', value: totals.avgDailyP95Ms + 'ms',
      hint: `Worst single day ${totals.worstDayP95Ms}ms (request-weighted)` },
    { label: 'Cost', value: money(totals.costUsd),
      hint: priciest ? `${priciest.service} is ${money(priciest.costUsd)} of it · $${totals.costPerMillionRequests}/1M req` : '' },
  ];
  $('kpis').innerHTML = cards.map((c) => `
    <div class="kpi${c.alert ? ' alert' : ''}">
      <div class="label">${c.label}</div><div class="value">${c.value}</div>
      <div class="hint">${c.hint}</div>
    </div>`).join('');
}

function renderChart(points) {
  const W = 980, H = 300, pad = { l: 46, r: 52, t: 16, b: 34 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const maxErr = Math.max(...points.map((p) => p.errorRatePct)) * 1.15 || 1;
  const maxP95 = Math.max(...points.map((p) => p.avgDailyP95Ms || 0)) * 1.15 || 1;
  const x = (i) => pad.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const yErr = (v) => pad.t + ih - (v / maxErr) * ih;
  const yP95 = (v) => pad.t + ih - (v / maxP95) * ih;
  const line = (get, y) => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(get(p)).toFixed(1)}`).join(' ');
  const grid = [0, 0.5, 1].map((f) => {
    const y = pad.t + ih * (1 - f);
    return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="#243142"/>
      <text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="#ff9a9a" font-size="11">${(maxErr * f).toFixed(2)}%</text>
      <text x="${W - pad.r + 8}" y="${y + 4}" fill="#8fd8e4" font-size="11">${Math.round(maxP95 * f)}ms</text>`;
  }).join('');
  const dots = points.map((p, i) => `
    <circle cx="${x(i)}" cy="${yErr(p.errorRatePct)}" r="3.5" fill="#ff6b6b">
      <title>${p.date}: ${p.errorRatePct}% errors · p95 ${p.avgDailyP95Ms}ms · ${fmt(p.requests)} req · ${money(p.costUsd)}</title></circle>
    <circle cx="${x(i)}" cy="${yP95(p.avgDailyP95Ms || 0)}" r="3" fill="#5ec8d8"/>`).join('');
  const labels = points.filter((_, i) => i % 5 === 0 || i === points.length - 1)
    .map((p) => `<text x="${x(points.indexOf(p))}" y="${H - 10}" text-anchor="middle" fill="#93a4b8" font-size="11">${p.date.slice(5)}</text>`).join('');
  $('chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily error rate and p95 chart">
    ${grid}
    <path d="${line((p) => p.avgDailyP95Ms || 0, yP95)}" fill="none" stroke="#5ec8d8" stroke-width="2" opacity=".85"/>
    <path d="${line((p) => p.errorRatePct, yErr)}" fill="none" stroke="#ff6b6b" stroke-width="2.5"/>
    ${dots}${labels}</svg>`;
}

function renderTable(byService) {
  document.querySelector('#services tbody').innerHTML = byService.map((s, i) => `<tr>
    <td class="svc">${s.service}${i === 0 ? '<span class="badge">worst</span>' : ''}</td>
    <td>${s.region}</td><td>${fmt(s.requests)}</td><td>${s.errorRatePct}%</td>
    <td>${s.avgDailyP95Ms}ms</td><td>${s.worstDayP95Ms}ms</td>
    <td>${money(s.costUsd)}</td><td>$${s.costPerMillionRequests}</td></tr>`).join('');
}

async function refresh() {
  const q = query();
  const [summary, series] = await Promise.all([
    fetch('/api/summary' + q).then((r) => r.json()),
    fetch('/api/timeseries' + q).then((r) => r.json()),
  ]);
  renderKpis(summary.totals, summary.byService);
  renderChart(series.points);
  renderTable(summary.byService);
}

async function init() {
  const [meta, insight, quality] = await Promise.all([
    fetch('/api/meta').then((r) => r.json()),
    fetch('/api/insights').then((r) => r.json()),
    fetch('/api/data-quality').then((r) => r.json()),
  ]);
  $('range').textContent =
    `${meta.from} → ${meta.to} · ${meta.services.length} services · ${meta.cleanRows} clean daily rows (from ${meta.rawRows} raw)`;
  for (const s of meta.services) $('service').insertAdjacentHTML('beforeend', `<option>${s}</option>`);
  $('from').min = $('to').min = meta.from;
  $('from').max = $('to').max = meta.to;
  $('insight').innerHTML = '⚠ <strong>Auto-insight:</strong> ' + insight.headline;
  $('issues').innerHTML = quality.issues.map((i) =>
    `<li><b>${i.date} · ${i.service}</b> — ${i.detail}</li>`).join('');
  for (const id of ['service', 'from', 'to']) $(id).addEventListener('change', refresh);
  $('reset').addEventListener('click', () => {
    $('service').value = 'all'; $('from').value = ''; $('to').value = ''; refresh();
  });
  refresh();
}
init();
