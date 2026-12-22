'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { loadData, summarise, timeseries, insights } = require('./lib/data');

const PORT = process.env.PORT || 3000;
const data = loadData();
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };

function sendJson(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function filtersFrom(url) {
  const service = url.searchParams.get('service') || 'all';
  if (service !== 'all' && !data.services.includes(service)) return null;
  return {
    service,
    from: url.searchParams.get('from') || undefined,
    to: url.searchParams.get('to') || undefined,
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname.startsWith('/api/')) {
    const filters = filtersFrom(url);
    if (!filters) return sendJson(res, { error: 'Unknown service' }, 400);
    switch (url.pathname) {
      case '/api/meta':
        return sendJson(res, {
          services: data.services,
          from: data.dates[0],
          to: data.dates[data.dates.length - 1],
          rawRows: data.rawCount,
          cleanRows: data.rows.length,
        });
      case '/api/summary':
        return sendJson(res, summarise(data.rows, filters));
      case '/api/timeseries':
        return sendJson(res, { points: timeseries(data.rows, filters) });
      case '/api/insights':
        return sendJson(res, insights(data.rows));
      case '/api/data-quality':
        return sendJson(res, { issues: data.issues });
      default:
        return sendJson(res, { error: 'Not found' }, 404);
    }
  }

  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const filePath = path.join(PUBLIC, file);
  if (!filePath.startsWith(PUBLIC) || !fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'text/plain' });
  res.end(fs.readFileSync(filePath));
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Dashboard: http://localhost:${PORT}`));
}
module.exports = server;
