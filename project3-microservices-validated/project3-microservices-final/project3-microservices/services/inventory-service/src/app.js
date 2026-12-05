const http = require('node:http');
const { randomUUID } = require('node:crypto');

function sendJson(response, statusCode, payload, contentType = 'application/json; charset=utf-8') {
  response.writeHead(statusCode, { 'content-type': contentType });
  response.end(JSON.stringify(payload));
}

function sendProblem(response, status, title, detail) {
  sendJson(response, status, { type: 'about:blank', title, status, detail, traceId: randomUUID() }, 'application/problem+json; charset=utf-8');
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

function createInventoryService() {
  const stock = new Map([['KB-100', 10], ['MOUSE-200', 5]]);
  const reservations = new Map();
  const idempotency = new Map();

  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');

    try {
      if (request.method === 'GET' && url.pathname === '/health') {
        return sendJson(response, 200, { status: 'ok', service: 'inventory-service' });
      }

      const stockMatch = url.pathname.match(/^\/internal\/v1\/stock\/([^/]+)$/);
      if (request.method === 'GET' && stockMatch) {
        const sku = decodeURIComponent(stockMatch[1]);
        if (!stock.has(sku)) return sendProblem(response, 404, 'Not Found', 'SKU was not found');
        return sendJson(response, 200, { sku, available: stock.get(sku) });
      }

      if (request.method === 'POST' && url.pathname === '/internal/v1/reservations') {
        const key = request.headers['idempotency-key'];
        if (typeof key !== 'string' || !key.trim()) {
          return sendProblem(response, 400, 'Bad Request', 'Idempotency-Key header is required');
        }
        const body = await readJson(request);
        if (typeof body.orderId !== 'string' || !Array.isArray(body.items) || body.items.length === 0
          || body.items.some((item) => typeof item.sku !== 'string' || !Number.isInteger(item.quantity) || item.quantity < 1)) {
          return sendProblem(response, 400, 'Bad Request', 'orderId and a non-empty items array with positive quantities are required');
        }
        const fingerprint = JSON.stringify({ orderId: body.orderId, items: body.items });
        const previous = idempotency.get(key);
        if (previous) {
          if (previous.fingerprint !== fingerprint) return sendProblem(response, 409, 'Conflict', 'Idempotency-Key was already used with a different request');
          return sendJson(response, 201, previous.reservation);
        }

        for (const item of body.items) {
          if (!stock.has(item.sku)) return sendProblem(response, 404, 'Not Found', `SKU ${item.sku} was not found`);
          if (stock.get(item.sku) < item.quantity) return sendProblem(response, 409, 'Conflict', `Insufficient stock for SKU ${item.sku}`);
        }
        for (const item of body.items) stock.set(item.sku, stock.get(item.sku) - item.quantity);

        const reservation = {
          id: randomUUID(),
          orderId: body.orderId,
          status: 'RESERVED',
          items: body.items.map((item) => ({ sku: item.sku, quantity: item.quantity })),
        };
        reservations.set(reservation.id, reservation);
        idempotency.set(key, { fingerprint, reservation });
        return sendJson(response, 201, reservation);
      }

      const commitMatch = url.pathname.match(/^\/internal\/v1\/reservations\/([^/]+)\/commit$/);
      if (request.method === 'POST' && commitMatch) {
        const reservation = reservations.get(decodeURIComponent(commitMatch[1]));
        if (!reservation) return sendProblem(response, 404, 'Not Found', 'Reservation was not found');
        if (reservation.status === 'RELEASED') return sendProblem(response, 409, 'Conflict', 'A released reservation cannot be committed');
        if (reservation.status === 'RESERVED') reservation.status = 'COMMITTED';
        return sendJson(response, 200, reservation);
      }

      const releaseMatch = url.pathname.match(/^\/internal\/v1\/reservations\/([^/]+)\/release$/);
      if (request.method === 'POST' && releaseMatch) {
        const reservation = reservations.get(decodeURIComponent(releaseMatch[1]));
        if (!reservation) return sendProblem(response, 404, 'Not Found', 'Reservation was not found');
        if (reservation.status === 'RESERVED') {
          for (const item of reservation.items) stock.set(item.sku, stock.get(item.sku) + item.quantity);
          reservation.status = 'RELEASED';
        }
        return sendJson(response, 200, reservation);
      }

      return sendProblem(response, 404, 'Not Found', 'Endpoint was not found');
    } catch (error) {
      const isBadJson = error instanceof SyntaxError;
      return sendProblem(response, isBadJson ? 400 : 500, isBadJson ? 'Bad Request' : 'Internal Server Error', error.message);
    }
  });
}

module.exports = { createInventoryService };
