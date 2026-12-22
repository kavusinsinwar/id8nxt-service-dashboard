'use strict';
const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString('en-US');
const money = (n) => '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function query() {
  const p = new URLSearchParams();
  if ($('service').value !== 'all') p.set('service', $('service').value);
  if ($('from').value) p.set('from', $('from').value);
  if ($('to').value) p.set('to', $('to').value);
  return p.toString() ? '?' + p : '';
}

/* ---------------- KPI cards ---------------- */
function renderKpis(totals, byService) {
  const worst = byService[0];
  const priciest = [...byService].sort((a, b) => b.costUsd - a.costUsd)[0];
  const cards = [
    { label: 'Error rate', value: totals.errorRatePct + '%', alert: totals.errorRatePct > 0.5,
      hint: `${fmt(totals.errors)} errors in ${fmt(totals.requests)} requests` },
    { label: 'Needs attention', value: worst ? worst.service : '—', alert: true,
      hint: worst ? `${worst.errorRatePct}% errors · avg daily p95 ${worst.avgDailyP95Ms}ms` : 'No data in range' },
    { label: 'Avg daily p95', value: totals.avgDailyP95Ms + 'ms',
      hint: `Worst single day ${totals.worstDayP95Ms}ms, request-weighted` },
    { label: 'Cost', value: money(totals.costUsd),
      hint: priciest ? `${priciest.service} is ${money(priciest.costUsd)} of it · $${totals.costPerMillionRequests} per 1M req` : '' },
  ];
  $('kpis').innerHTML = cards.map((c) => `
    <div class="kpi${c.alert ? ' alert' : ''}">
      <div class="kpi-label"><span class="dot"></span>${c.label}</div>
      <div class="kpi-value">${esc(c.value)}</div>
      <div class="kpi-hint">${esc(c.hint)}</div>
    </div>`).join('');
}

/* ---------------- chart ---------------- */
// Catmull-Rom -> cubic bezier, for a smooth but honest line through every point.
function smoothPath(pts) {
  if (pts.length < 3) return pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

function niceMax(v) {
  if (!v || v <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  const step = n <= 1 ? 1 : n <= 1.5 ? 1.5 : n <= 2 ? 2 : n <= 3 ? 3 : n <= 5 ? 5 : 10;
  return step * pow;
}

let chartState = null;

function renderChart(points) {
  const wrap = $('chart');
  const tip = $('tooltip');
  if (!points.length) {
    wrap.innerHTML = '<p class="note">No data in the selected range.</p>';
    chartState = null;
    return;
  }
  const W = 1080, H = 320, pad = { l: 52, r: 58, t: 14, b: 36 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const maxErr = niceMax(Math.max(...points.map((p) => p.errorRatePct)) * 1.12);
  const maxP95 = niceMax(Math.max(...points.map((p) => p.avgDailyP95Ms || 0)) * 1.12);
  const x = (i) => pad.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const yErr = (v) => pad.t + ih - (v / maxErr) * ih;
  const yP95 = (v) => pad.t + ih - (v / maxP95) * ih;
  const errPts = points.map((p, i) => [x(i), yErr(p.errorRatePct)]);
  const p95Pts = points.map((p, i) => [x(i), yP95(p.avgDailyP95Ms || 0)]);

  const rows = 4;
  let grid = '';
  for (let i = 0; i <= rows; i++) {
    const f = i / rows, y = pad.t + ih * (1 - f);
    grid += `<line class="chart-grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}"/>
      <text class="chart-axis chart-axis-err" x="${pad.l - 10}" y="${y + 4}" text-anchor="end">${(maxErr * f).toFixed(2)}%</text>
      <text class="chart-axis chart-axis-p95" x="${W - pad.r + 10}" y="${y + 4}">${Math.round(maxP95 * f)}ms</text>`;
  }
  const labelEvery = Math.max(1, Math.ceil(points.length / 8));
  const labels = points.map((p, i) => (i % labelEvery === 0 || i === points.length - 1)
    ? `<text class="chart-axis" x="${x(i)}" y="${H - 12}" text-anchor="middle">${p.date.slice(5)}</text>` : '').join('');
  const area = `${smoothPath(errPts)} L${x(points.length - 1).toFixed(1)},${pad.t + ih} L${x(0).toFixed(1)},${pad.t + ih} Z`;

  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily error rate and average daily p95 latency">
    ${grid}
    <path class="chart-area" d="${area}"/>
    <path class="chart-line-p95" d="${smoothPath(p95Pts)}"/>
    <path class="chart-line-err" d="${smoothPath(errPts)}"/>
    <line class="chart-crosshair" id="crosshair" y1="${pad.t}" y2="${pad.t + ih}"/>
    <circle class="chart-focus" id="focus-p95" r="4.5" fill="#0a0a0b" stroke="#38bdf8" stroke-width="2.2"/>
    <circle class="chart-focus" id="focus-err" r="4.5" fill="#0a0a0b" stroke="#f87171" stroke-width="2.2"/>
    ${labels}
    <rect class="chart-hit" id="chart-hit" x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}"/>
  </svg>`;

  chartState = { points, W, H, pad, iw, x, yErr, yP95 };
  const svg = wrap.querySelector('svg');
  const hit = $('chart-hit');

  function showAt(clientX) {
    const rect = svg.getBoundingClientRect();
    const scaleX = W / rect.width;
    const px = (clientX - rect.left) * scaleX;
    const frac = Math.min(1, Math.max(0, (px - pad.l) / iw));
    const i = Math.round(frac * (points.length - 1));
    const p = points[i];
    const cx = x(i);
    const cross = $('crosshair'), fe = $('focus-err'), fp = $('focus-p95');
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.style.opacity = 1;
    fe.setAttribute('cx', cx); fe.setAttribute('cy', yErr(p.errorRatePct)); fe.style.opacity = 1;
    fp.setAttribute('cx', cx); fp.setAttribute('cy', yP95(p.avgDailyP95Ms || 0)); fp.style.opacity = 1;

    tip.innerHTML = `
      <div class="tooltip-date">${esc(p.date)}</div>
      <div class="tooltip-row"><span><span class="swatch swatch-err"></span>Error rate</span><b>${p.errorRatePct}%</b></div>
      <div class="tooltip-row"><span><span class="swatch swatch-p95"></span>Avg daily p95</span><b>${p.avgDailyP95Ms}ms</b></div>
      <div class="tooltip-row"><span>Requests</span><b>${fmt(p.requests)}</b></div>
      <div class="tooltip-row"><span>Cost</span><b>${money(p.costUsd)}</b></div>`;
    const wrapRect = $('chart-wrap').getBoundingClientRect();
    const leftPx = (cx / W) * rect.width + (rect.left - wrapRect.left);
    const topPx = (Math.min(yErr(p.errorRatePct), yP95(p.avgDailyP95Ms || 0)) / H) * rect.height;
    tip.style.left = Math.min(Math.max(leftPx, 104), wrapRect.width - 104) + 'px';
    tip.style.top = Math.max(topPx, 118) + 'px';
    tip.classList.add('show');
  }
  function hide() {
    tip.classList.remove('show');
    for (const id of ['crosshair', 'focus-err', 'focus-p95']) {
      const el = $(id); if (el) el.style.opacity = 0;
    }
  }
  hit.addEventListener('mousemove', (e) => showAt(e.clientX));
  hit.addEventListener('mouseleave', hide);
  hit.addEventListener('touchstart', (e) => showAt(e.touches[0].clientX), { passive: true });
  hit.addEventListener('touchmove', (e) => showAt(e.touches[0].clientX), { passive: true });
  hit.addEventListener('touchend', hide);
}

/* ---------------- table ---------------- */
function renderTable(byService) {
  const maxErr = Math.max(...byService.map((s) => s.errorRatePct), 0.0001);
  document.querySelector('#services tbody').innerHTML = byService.length ? byService.map((s, i) => `<tr>
    <td class="svc">${esc(s.service)}${i === 0 ? '<span class="badge">worst</span>' : ''}</td>
    <td><span class="region">${esc(s.region)}</span></td>
    <td class="num">${fmt(s.requests)}</td>
    <td class="num"><span class="err-cell"><span class="err-val">${s.errorRatePct}%</span>
      <span class="err-bar"><i style="width:${Math.max(4, (s.errorRatePct / maxErr) * 100).toFixed(1)}%"></i></span></span></td>
    <td class="num">${s.avgDailyP95Ms}ms</td>
    <td class="num">${s.worstDayP95Ms}ms</td>
    <td class="num">${money(s.costUsd)}</td>
    <td class="num">$${s.costPerMillionRequests}</td></tr>`).join('')
    : '<tr><td colspan="8">No services in the selected range.</td></tr>';
}

/* ---------------- data flow (same endpoints as before) ---------------- */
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
  for (const s of meta.services) $('service').insertAdjacentHTML('beforeend', `<option>${esc(s)}</option>`);
  $('from').min = $('to').min = meta.from;
  $('from').max = $('to').max = meta.to;
  // Bold the service name and the two headline numbers, keep the rest quiet.
  $('insight-text').innerHTML = esc(insight.headline)
    .replace(/^([a-z][a-z0-9-]*)/i, '<strong>$1</strong>')
    .replace(/([\d.]+%)/g, '<strong>$1</strong>');
  $('issues').innerHTML = quality.issues.map((i) =>
    `<li><span><b>${esc(i.date)}</b> · <span class="mono">${esc(i.service)}</span> — ${esc(i.detail)}</span></li>`).join('');
  for (const id of ['service', 'from', 'to']) $(id).addEventListener('change', refresh);
  $('reset').addEventListener('click', () => {
    $('service').value = 'all'; $('from').value = ''; $('to').value = ''; refresh();
  });
  refresh();
}
init();
