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

function createOrderService(options = {}) {
  const eventBusUrl = (options.eventBusUrl || process.env.EVENT_BUS_URL || '').replace(/\/$/, '');
  const handledPaymentEvents = new Set();
  let workerRunning = false;
  const catalogUrl = (options.catalogUrl || process.env.CATALOG_SERVICE_URL || 'http://localhost:3001').replace(/\/$/, '');
  const inventoryUrl = (options.inventoryUrl || process.env.INVENTORY_SERVICE_URL || 'http://localhost:3002').replace(/\/$/, '');
  const fetchImpl = options.fetchImpl || fetch;
  const orders = new Map();
  const idempotency = new Map();

  async function publish(eventType, payload, correlationId, idempotencyKey) {
    if (!eventBusUrl) return null;
    const response = await fetchImpl(`${eventBusUrl}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventType, payload, correlationId, idempotencyKey }), signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`Message broker rejected ${eventType}: ${response.status}`);
    return response.json();
  }

  async function processPaymentEvent(event) {
    if (handledPaymentEvents.has(event.id)) return;
    const payload = event.payload || {};
    const order = orders.get(payload.orderId);
    if (!order) throw new Error(`Order ${payload.orderId} was not found for payment event`);
    if (event.eventType === 'payment.completed' && order.status === 'PENDING_PAYMENT') {
      const commitResponse = await fetchImpl(`${inventoryUrl}/internal/v1/reservations/${order.reservationId}/commit`, { method: 'POST' });
      if (!commitResponse.ok) throw new Error('Payment completed but inventory reservation could not be committed');
      order.status = 'CONFIRMED';
      order.confirmedAt = new Date().toISOString();
      await publish('order.confirmed', { orderId: order.id, customerEmail: order.customerEmail }, event.correlationId, `order-confirmed:${order.id}`);
    } else if (event.eventType === 'payment.failed' && order.status === 'PENDING_PAYMENT') {
      const releaseResponse = await fetchImpl(`${inventoryUrl}/internal/v1/reservations/${order.reservationId}/release`, { method: 'POST', headers: { 'Idempotency-Key': `${order.id}-compensate` } });
      if (!releaseResponse.ok) throw new Error('Payment failed and inventory compensation could not release the reservation');
      order.status = 'CANCELLED';
      order.cancelledAt = new Date().toISOString();
      await publish('order.cancelled', { orderId: order.id, customerEmail: order.customerEmail, reason: payload.reason || 'Payment failed' }, event.correlationId, `order-cancelled:${order.id}`);
    }
    handledPaymentEvents.add(event.id);
  }

  async function pollEvents() {
    while (workerRunning) {
      try {
        const eventResponse = await fetchImpl(`${eventBusUrl}/events/next?consumer=order-service&types=payment.completed,payment.failed`, { signal: AbortSignal.timeout(3500) });
        if (eventResponse.status === 200) {
          const event = await eventResponse.json();
          await processPaymentEvent(event);
          await fetchImpl(`${eventBusUrl}/events/${event.id}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ consumer: 'order-service' }), signal: AbortSignal.timeout(3000) });
        }
      } catch (error) { console.error(`[order-service] event processing error: ${error.message}`); }
      await new Promise((resolve) => setTimeout(resolve, Number(process.env.POLL_INTERVAL_MS || 300)));
    }
  }

  const server = http.createServer(async (request, response) => {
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
          || typeof body.customerEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.customerEmail)
          || (body.demoPaymentResult !== undefined && !['SUCCESS', 'FAILED'].includes(body.demoPaymentResult))) {
          return sendProblem(response, 400, 'Bad Request', 'items, a valid customerEmail and optional demoPaymentResult (SUCCESS or FAILED) are required');
        }

        const fingerprint = JSON.stringify({ items: body.items, customerEmail: body.customerEmail, demoPaymentResult: body.demoPaymentResult || 'SUCCESS' });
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
        const storedOrder = { ...order, reservationId: reservation.id, customerEmail: body.customerEmail };
        orders.set(order.id, storedOrder);
        idempotency.set(key, { fingerprint, order });
        try {
          await publish('order.created', { orderId: order.id, amount: order.total, currency: order.currency, customerEmail: body.customerEmail, demoPaymentResult: body.demoPaymentResult }, order.id, `order-created:${order.id}`);
        } catch (publishError) {
          orders.delete(order.id);
          idempotency.delete(key);
          await fetchImpl(`${inventoryUrl}/internal/v1/reservations/${reservation.id}/release`, { method: 'POST', headers: { 'Idempotency-Key': `${order.id}-publish-rollback` } }).catch(() => {});
          return sendProblem(response, 503, 'Service Unavailable', `Could not publish order event: ${publishError.message}`);
        }
        return sendJson(response, 201, order);
      }

      if (request.method === 'GET' && url.pathname === '/api/v1/orders') {
        const page = Number(url.searchParams.get('page') || 1);
        const size = Number(url.searchParams.get('size') || 20);
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1 || size > 100) {
          return sendProblem(response, 400, 'Bad Request', 'page must be positive and size must be between 1 and 100');
        }
        const allOrders = [...orders.values()].map(({ reservationId, customerEmail, ...order }) => order);
        return sendJson(response, 200, { items: allOrders.slice((page - 1) * size, page * size), page, size, total: allOrders.length });
      }

      const orderMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)$/);
      if (request.method === 'GET' && orderMatch) {
        const order = orders.get(decodeURIComponent(orderMatch[1]));
        if (!order) return sendProblem(response, 404, 'Not Found', 'Order was not found');
        const { reservationId, customerEmail, ...publicOrder } = order;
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
        await publish('order.cancelled', { orderId: order.id, customerEmail: order.customerEmail, reason: 'Order cancelled manually' }, order.id, `order-cancelled:${order.id}`);
        const { reservationId, customerEmail, ...publicOrder } = order;
        return sendJson(response, 200, publicOrder);
      }

      return sendProblem(response, 404, 'Not Found', 'Endpoint was not found');
    } catch (error) {
      const isBadJson = error instanceof SyntaxError;
      return sendProblem(response, isBadJson ? 400 : 500, isBadJson ? 'Bad Request' : 'Internal Server Error', error.message);
    }
  });
  server.startWorkers = () => { if (eventBusUrl && !workerRunning) { workerRunning = true; pollEvents(); } };
  server.stopWorkers = () => { workerRunning = false; };
  server.processPaymentEvent = processPaymentEvent;
  server.orders = orders;
  server.on('close', () => server.stopWorkers());
  return server;
}

module.exports = { createOrderService };
