const http = require('node:http');
const { randomUUID } = require('node:crypto');
function sendProblem(res, status, title, detail) {
  res.writeHead(status, { 'content-type': 'application/problem+json; charset=utf-8' });
  res.end(JSON.stringify({ type: 'about:blank', title, status, detail, traceId: randomUUID() }));
}
function createApiGateway(options = {}) {
  const catalogUrl = (options.catalogUrl || process.env.CATALOG_SERVICE_URL || 'http://localhost:3001').replace(/\/$/, '');
  const orderUrl = (options.orderUrl || process.env.ORDER_SERVICE_URL || 'http://localhost:3003').replace(/\/$/, '');
  const inventoryUrl = (options.inventoryUrl || process.env.INVENTORY_SERVICE_URL || 'http://localhost:3002').replace(/\/$/, '');
  const notificationUrl = (options.notificationUrl || process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3005').replace(/\/$/, '');
  const fetchImpl = options.fetchImpl || fetch;
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ status: 'ok', service: 'api-gateway' }));
    }
    let target;
    let path = url.pathname;
    if (/^\/api\/v1\/stock\/[^/]+$/.test(url.pathname)) { target = inventoryUrl; path = path.replace('/api/v1/stock', '/internal/v1/stock'); }
    else if (url.pathname === '/api/v1/products' || /^\/api\/v1\/products\/[^/]+$/.test(url.pathname)) target = catalogUrl;
    else if (url.pathname === '/api/v1/orders' || /^\/api\/v1\/orders\/[^/]+$/.test(url.pathname)) target = orderUrl;
    else if (url.pathname === '/api/v1/notifications' || /^\/api\/v1\/notifications\/[^/]+$/.test(url.pathname)) target = notificationUrl;
    else return sendProblem(res, 404, 'Not Found', 'Route is not available through API Gateway');
    if (target === notificationUrl) path = path.replace('/api/v1/notifications', '/internal/v1/notifications');
    const headers = new Headers(req.headers);
    headers.delete('host');
    headers.delete('connection');
    headers.set('x-forwarded-by', 'api-gateway');
    try {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
      });
      const upstream = await fetchImpl(`${target}${path}${url.search}`, {
        method: req.method, headers, body, signal: AbortSignal.timeout(8000),
      });
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()));
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (error) {
      sendProblem(res, 502, 'Bad Gateway', `Upstream service is unavailable: ${error.message}`);
    }
  });
}
module.exports = { createApiGateway };
