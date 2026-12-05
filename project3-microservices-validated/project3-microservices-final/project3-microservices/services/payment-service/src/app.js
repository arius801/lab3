const http = require('node:http');
const { randomUUID } = require('node:crypto');

function sendJson(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type });
  res.end(JSON.stringify(body));
}
function sendProblem(res, status, title, detail) {
  return sendJson(res, status, { type: 'about:blank', title, status, detail, traceId: randomUUID() }, 'application/problem+json; charset=utf-8');
}
async function readJson(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 1_000_000) throw new Error('Request body is too large'); }
  try { return raw ? JSON.parse(raw) : {}; } catch { throw new SyntaxError('Request body must contain valid JSON'); }
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createPaymentService(options = {}) {
  const eventBusUrl = (options.eventBusUrl || process.env.EVENT_BUS_URL || '').replace(/\/$/, '');
  const defaultResult = options.paymentResult || process.env.PAYMENT_RESULT || 'SUCCESS';
  const payments = new Map();
  const byOrder = new Map();
  const idempotency = new Map();
  const processedEvents = new Set();
  const refunds = new Map();
  let workerRunning = false;

  async function publish(eventType, payload, correlationId, idempotencyKey) {
    if (!eventBusUrl) return null;
    const response = await fetch(`${eventBusUrl}/events`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ eventType, payload, correlationId, idempotencyKey }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`Message broker rejected ${eventType}: ${response.status}`);
    return response.json();
  }

  async function processOrderCreated(event) {
    if (processedEvents.has(event.id)) return;
    const data = event.payload || {};
    if (!data.orderId || typeof data.amount !== 'number' || data.amount <= 0) throw new Error('order.created event has invalid payload');
    let payment = byOrder.has(data.orderId) ? payments.get(byOrder.get(data.orderId)) : null;
    if (!payment) {
      payment = {
        id: randomUUID(), orderId: data.orderId, status: 'PENDING', amount: data.amount,
        currency: data.currency || 'RUB', paymentUrl: `https://mock-payment.local/pay/${randomUUID()}`,
        providerPaymentId: `mock-${randomUUID()}`, createdAt: new Date().toISOString(),
      };
      payments.set(payment.id, payment);
      byOrder.set(data.orderId, payment.id);
    }
    if (payment.status === 'PENDING') {
      const result = data.demoPaymentResult || defaultResult;
      payment.status = result === 'FAILED' ? 'FAILED' : 'COMPLETED';
      payment.completedAt = new Date().toISOString();
    }
    const eventType = payment.status === 'FAILED' ? 'payment.failed' : 'payment.completed';
    await publish(eventType, {
      orderId: payment.orderId, paymentId: payment.id, customerEmail: data.customerEmail,
      amount: payment.amount, currency: payment.currency, reason: payment.status === 'FAILED' ? 'Mock provider declined the payment' : undefined,
    }, event.correlationId, `payment-result:${event.id}`);
    processedEvents.add(event.id);
    return payment;
  }

  async function pollEvents() {
    while (workerRunning) {
      try {
        const response = await fetch(`${eventBusUrl}/events/next?consumer=payment-service&types=order.created`, { signal: AbortSignal.timeout(3500) });
        if (response.status === 200) {
          const event = await response.json();
          await processOrderCreated(event);
          await fetch(`${eventBusUrl}/events/${event.id}/ack`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ consumer: 'payment-service' }), signal: AbortSignal.timeout(3000),
          });
        }
      } catch (error) { console.error(`[payment-service] event processing error: ${error.message}`); }
      await delay(Number(process.env.POLL_INTERVAL_MS || 300));
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { status: 'ok', service: 'payment-service' });
      if (req.method === 'POST' && url.pathname === '/internal/v1/payments') {
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || key.trim().length < 8) return sendProblem(res, 400, 'Bad Request', 'Idempotency-Key must contain at least 8 characters');
        const body = await readJson(req);
        if (typeof body.orderId !== 'string' || typeof body.amount !== 'number' || body.amount <= 0 || !/^[A-Z]{3}$/.test(body.currency || '')) return sendProblem(res, 400, 'Bad Request', 'orderId, positive amount and currency are required');
        const fingerprint = JSON.stringify(body);
        const prior = idempotency.get(key);
        if (prior) return prior.fingerprint === fingerprint ? sendJson(res, 201, prior.payment) : sendProblem(res, 409, 'Conflict', 'Idempotency-Key was already used with different data');
        const payment = { id: randomUUID(), orderId: body.orderId, status: 'PENDING', amount: body.amount, currency: body.currency, paymentUrl: `https://mock-payment.local/pay/${randomUUID()}`, providerPaymentId: `mock-${randomUUID()}`, createdAt: new Date().toISOString() };
        payments.set(payment.id, payment); byOrder.set(body.orderId, payment.id); idempotency.set(key, { fingerprint, payment });
        return sendJson(res, 201, payment);
      }
      const paymentMatch = url.pathname.match(/^\/internal\/v1\/payments\/([^/]+)$/);
      if (req.method === 'GET' && paymentMatch) {
        const payment = payments.get(decodeURIComponent(paymentMatch[1]));
        return payment ? sendJson(res, 200, payment) : sendProblem(res, 404, 'Not Found', 'Payment was not found');
      }
      const refundMatch = url.pathname.match(/^\/internal\/v1\/payments\/([^/]+)\/refund$/);
      if (req.method === 'POST' && refundMatch) {
        const payment = payments.get(decodeURIComponent(refundMatch[1]));
        const key = req.headers['idempotency-key'];
        if (!payment) return sendProblem(res, 404, 'Not Found', 'Payment was not found');
        if (typeof key !== 'string' || key.trim().length < 8) return sendProblem(res, 400, 'Bad Request', 'Idempotency-Key must contain at least 8 characters');
        if (refunds.has(key)) return sendJson(res, 202, refunds.get(key));
        if (payment.status !== 'COMPLETED') return sendProblem(res, 409, 'Conflict', 'Only a completed payment can be refunded');
        payment.status = 'REFUNDED';
        const refund = { id: randomUUID(), paymentId: payment.id, status: 'ACCEPTED', createdAt: new Date().toISOString() };
        refunds.set(key, refund);
        return sendJson(res, 202, refund);
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/payment-provider/callback') {
        const expected = process.env.PROVIDER_CALLBACK_SECRET;
        if (!expected || req.headers['x-provider-signature'] !== expected) return sendProblem(res, 401, 'Unauthorized', 'Provider signature is invalid');
        const body = await readJson(req);
        if (typeof body.providerPaymentId !== 'string' || !['COMPLETED', 'FAILED'].includes(body.status)) return sendProblem(res, 400, 'Bad Request', 'providerPaymentId and a valid status are required');
        const payment = [...payments.values()].find((item) => item.providerPaymentId === body.providerPaymentId);
        if (!payment) return sendProblem(res, 404, 'Not Found', 'Payment was not found');
        payment.status = body.status;
        await publish(body.status === 'FAILED' ? 'payment.failed' : 'payment.completed', { orderId: payment.orderId, paymentId: payment.id }, payment.orderId, `provider-callback:${payment.providerPaymentId}:${body.status}`);
        return sendJson(res, 202, { accepted: true });
      }
      return sendProblem(res, 404, 'Not Found', 'Endpoint was not found');
    } catch (error) {
      return sendProblem(res, error instanceof SyntaxError ? 400 : 500, error instanceof SyntaxError ? 'Bad Request' : 'Internal Server Error', error.message);
    }
  });
  server.startWorkers = () => { if (eventBusUrl && !workerRunning) { workerRunning = true; pollEvents(); } };
  server.stopWorkers = () => { workerRunning = false; };
  server.processOrderCreated = processOrderCreated;
  server.payments = payments;
  server.on('close', () => server.stopWorkers());
  return server;
}

module.exports = { createPaymentService };
