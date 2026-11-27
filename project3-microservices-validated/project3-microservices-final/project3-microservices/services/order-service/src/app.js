const http = require('node:http');
const { randomUUID } = require('node:crypto');

function sendJson(response, statusCode, payload, contentType = 'application/json; charset=utf-8') {
  response.writeHead(statusCode, { 'content-type': contentType });
  response.end(JSON.stringify(payload));
}

function sendProblem(response, status, title, detail) {
  sendJson(response, status, { title, status, detail }, 'application/problem+json; charset=utf-8');
}

async function readJson(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error('Request body is too large');
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new SyntaxError('Request body must contain valid JSON');
  }
}

function createOrderService(options = {}) {
  const catalogUrl = (options.catalogUrl || process.env.CATALOG_SERVICE_URL || 'http://localhost:3001').replace(/\/$/, '');
  const inventoryUrl = (options.inventoryUrl || process.env.INVENTORY_SERVICE_URL || 'http://localhost:3002').replace(/\/$/, '');
  const fetchImpl = options.fetchImpl || fetch;
  const orders = new Map();
  const idempotency = new Map();

  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');

    try {
      if (request.method === 'GET' && url.pathname === '/health') {
        return sendJson(response, 200, { status: 'ok', service: 'order-service' });
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/orders') {
        const key = request.headers['idempotency-key'];
        if (typeof key !== 'string' || key.trim().length < 8) {
          return sendProblem(response, 400, 'Bad Request', 'Idempotency-Key header must contain at least 8 characters');
        }
        const body = await readJson(request);
        if (!Array.isArray(body.items) || body.items.length === 0
          || body.items.some((item) => typeof item.productId !== 'string' || !Number.isInteger(item.quantity) || item.quantity < 1)
          || typeof body.customerEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.customerEmail)) {
          return sendProblem(response, 400, 'Bad Request', 'items and a valid customerEmail are required');
        }

        const fingerprint = JSON.stringify({ items: body.items, customerEmail: body.customerEmail });
        const previous = idempotency.get(key);
        if (previous) {
          if (previous.fingerprint !== fingerprint) return sendProblem(response, 409, 'Conflict', 'Idempotency-Key was already used with a different request');
          return sendJson(response, 201, previous.order);
        }

        const orderId = randomUUID();
        const resolvedItems = [];
        let total = 0;
        let currency = null;
        for (const item of body.items) {
          const productResponse = await fetchImpl(`${catalogUrl}/internal/v1/products/${encodeURIComponent(item.productId)}`);
          if (!productResponse.ok) return sendProblem(response, 422, 'Unprocessable Entity', `Product ${item.productId} is unavailable`);
          const product = await productResponse.json();
          if (currency && currency !== product.currency) return sendProblem(response, 422, 'Unprocessable Entity', 'An order cannot contain different currencies');
          currency = product.currency;
          total += product.price * item.quantity;
          resolvedItems.push({ sku: product.sku, quantity: item.quantity });
        }

        const reservationResponse = await fetchImpl(`${inventoryUrl}/internal/v1/reservations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'Idempotency-Key': `${key}-stock` },
          body: JSON.stringify({ orderId, items: resolvedItems }),
        });
        if (!reservationResponse.ok) {
          const detail = await reservationResponse.json().catch(() => ({}));
          return sendProblem(response, reservationResponse.status === 409 ? 422 : 503, 'Order Could Not Be Created', detail.detail || 'Inventory reservation failed');
        }
        const reservation = await reservationResponse.json();
        const order = {
          id: orderId,
          status: 'PENDING_PAYMENT',
          total,
          currency: currency || 'RUB',
          createdAt: new Date().toISOString(),
        };
        orders.set(order.id, { ...order, reservationId: reservation.id });
        idempotency.set(key, { fingerprint, order });
        return sendJson(response, 201, order);
      }

      if (request.method === 'GET' && url.pathname === '/api/v1/orders') {
        const page = Number(url.searchParams.get('page') || 1);
        const size = Number(url.searchParams.get('size') || 20);
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1 || size > 100) {
          return sendProblem(response, 400, 'Bad Request', 'page must be positive and size must be between 1 and 100');
        }
        const allOrders = [...orders.values()].map(({ reservationId, ...order }) => order);
        return sendJson(response, 200, { items: allOrders.slice((page - 1) * size, page * size), page, size, total: allOrders.length });
      }

      const orderMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)$/);
      if (request.method === 'GET' && orderMatch) {
        const order = orders.get(decodeURIComponent(orderMatch[1]));
        if (!order) return sendProblem(response, 404, 'Not Found', 'Order was not found');
        const { reservationId, ...publicOrder } = order;
        return sendJson(response, 200, publicOrder);
      }

      const cancelMatch = url.pathname.match(/^\/internal\/v1\/orders\/([^/]+)\/cancel$/);
      if (request.method === 'POST' && cancelMatch) {
        const order = orders.get(decodeURIComponent(cancelMatch[1]));
        if (!order) return sendProblem(response, 404, 'Not Found', 'Order was not found');
        if (order.status !== 'PENDING_PAYMENT') return sendProblem(response, 409, 'Conflict', 'Only a pending order can be cancelled');
        const releaseResponse = await fetchImpl(`${inventoryUrl}/internal/v1/reservations/${order.reservationId}/release`, { method: 'POST' });
        if (!releaseResponse.ok) return sendProblem(response, 503, 'Service Unavailable', 'Could not release inventory reservation');
        order.status = 'CANCELLED';
        const { reservationId, ...publicOrder } = order;
        return sendJson(response, 200, publicOrder);
      }

      return sendProblem(response, 404, 'Not Found', 'Endpoint was not found');
    } catch (error) {
      const isBadJson = error instanceof SyntaxError;
      return sendProblem(response, isBadJson ? 400 : 500, isBadJson ? 'Bad Request' : 'Internal Server Error', error.message);
    }
  });
}

module.exports = { createOrderService };
