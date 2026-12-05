const http = require('node:http');
const { randomUUID } = require('node:crypto');
function sendJson(res, status, body, type = 'application/json; charset=utf-8') { res.writeHead(status, { 'content-type': type }); res.end(JSON.stringify(body)); }
function sendProblem(res, status, title, detail) { return sendJson(res, status, { type: 'about:blank', title, status, detail, traceId: randomUUID() }, 'application/problem+json; charset=utf-8'); }
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createNotificationService(options = {}) {
  const eventBusUrl = (options.eventBusUrl || process.env.EVENT_BUS_URL || '').replace(/\/$/, '');
  const notifications = new Map();
  const dedupe = new Map();
  const processedEvents = new Set();
  let workerRunning = false;

  async function processOrderEvent(event) {
    const payload = event.payload || {};
    const type = event.eventType === 'order.confirmed' ? 'ORDER_CONFIRMED' : 'ORDER_CANCELLED';
    if (processedEvents.has(event.id)) {
      const existingId = dedupe.get(`${payload.orderId}:${type}`);
      return existingId ? notifications.get(existingId) : null;
    }
    const dedupeKey = `${payload.orderId}:${type}`;
    if (dedupe.has(dedupeKey)) { processedEvents.add(event.id); return notifications.get(dedupe.get(dedupeKey)); }
    const notification = {
      id: randomUUID(), orderId: payload.orderId, type,
      recipient: payload.customerEmail || 'demo@example.com', status: 'PENDING',
      createdAt: new Date().toISOString(),
    };
    notifications.set(notification.id, notification);
    dedupe.set(dedupeKey, notification.id);
    // Mock SMTP: the service records a successful delivery without sending a real email.
    notification.status = 'SENT';
    notification.sentAt = new Date().toISOString();
    processedEvents.add(event.id);
    return notification;
  }

  async function pollEvents() {
    const types = 'order.confirmed,order.cancelled';
    while (workerRunning) {
      try {
        const response = await fetch(`${eventBusUrl}/events/next?consumer=notification-service&types=${types}`, { signal: AbortSignal.timeout(3500) });
        if (response.status === 200) {
          const event = await response.json();
          await processOrderEvent(event);
          await fetch(`${eventBusUrl}/events/${event.id}/ack`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ consumer: 'notification-service' }), signal: AbortSignal.timeout(3000),
          });
        }
      } catch (error) { console.error(`[notification-service] event processing error: ${error.message}`); }
      await delay(Number(process.env.POLL_INTERVAL_MS || 300));
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { status: 'ok', service: 'notification-service' });
    if (req.method === 'GET' && url.pathname === '/internal/v1/notifications') {
      const page = Number(url.searchParams.get('page') || 1);
      const size = Number(url.searchParams.get('size') || 20);
      if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1 || size > 100) return sendProblem(res, 400, 'Bad Request', 'page must be positive and size must be between 1 and 100');
      const all = [...notifications.values()];
      return sendJson(res, 200, { items: all.slice((page - 1) * size, page * size), page, size, total: all.length });
    }
    const match = url.pathname.match(/^\/internal\/v1\/notifications\/([^/]+)$/);
    if (req.method === 'GET' && match) {
      const item = notifications.get(decodeURIComponent(match[1]));
      return item ? sendJson(res, 200, item) : sendProblem(res, 404, 'Not Found', 'Notification was not found');
    }
    return sendProblem(res, 404, 'Not Found', 'Endpoint was not found');
  });
  server.startWorkers = () => { if (eventBusUrl && !workerRunning) { workerRunning = true; pollEvents(); } };
  server.stopWorkers = () => { workerRunning = false; };
  server.processOrderEvent = processOrderEvent;
  server.notifications = notifications;
  server.on('close', () => server.stopWorkers());
  return server;
}
module.exports = { createNotificationService };
