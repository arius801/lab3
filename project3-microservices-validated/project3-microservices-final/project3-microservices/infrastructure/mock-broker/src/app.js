const http = require('node:http');
const { randomUUID } = require('node:crypto');

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function sendProblem(res, status, title, detail) {
  res.writeHead(status, { 'content-type': 'application/problem+json; charset=utf-8' });
  res.end(JSON.stringify({ type: 'about:blank', title, status, detail, traceId: randomUUID() }));
}
async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error('Request body is too large');
  }
  try { return raw ? JSON.parse(raw) : {}; }
  catch { throw new SyntaxError('Request body must contain valid JSON'); }
}

function createMockBroker() {
  const events = [];
  const consumers = new Map();
  const dedupe = new Map();
  let sequence = 0;

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { status: 'ok', service: 'mock-broker', queuedEvents: events.length });
      }
      if (req.method === 'POST' && url.pathname === '/events') {
        const body = await readJson(req);
        if (typeof body.eventType !== 'string' || !body.eventType.trim() || !body.payload || typeof body.payload !== 'object') {
          return sendProblem(res, 400, 'Bad Request', 'eventType and object payload are required');
        }
        if (body.idempotencyKey && dedupe.has(body.idempotencyKey)) {
          return sendJson(res, 202, dedupe.get(body.idempotencyKey));
        }
        const event = {
          id: randomUUID(),
          sequence: ++sequence,
          eventType: body.eventType,
          occurredAt: new Date().toISOString(),
          correlationId: body.correlationId || randomUUID(),
          payload: body.payload,
        };
        events.push(event);
        if (body.idempotencyKey) dedupe.set(body.idempotencyKey, event);
        return sendJson(res, 202, event);
      }
      if (req.method === 'GET' && url.pathname === '/events/next') {
        const consumer = url.searchParams.get('consumer');
        const types = (url.searchParams.get('types') || '').split(',').filter(Boolean);
        if (!consumer || types.length === 0) return sendProblem(res, 400, 'Bad Request', 'consumer and types are required');
        const state = consumers.get(consumer) || { cursor: 0, inFlight: null };
        if (state.inFlight) {
          const pending = events.find((item) => item.id === state.inFlight);
          if (pending) {
            consumers.set(consumer, state);
            return sendJson(res, 200, pending);
          }
          state.inFlight = null;
        }
        const event = events.find((item) => item.sequence > state.cursor && types.includes(item.eventType));
        if (!event) {
          state.cursor = Math.max(state.cursor, sequence);
          consumers.set(consumer, state);
          res.writeHead(204);
          return res.end();
        }
        state.inFlight = event.id;
        consumers.set(consumer, state);
        return sendJson(res, 200, event);
      }
      const ackMatch = url.pathname.match(/^\/events\/([^/]+)\/ack$/);
      if (req.method === 'POST' && ackMatch) {
        const body = await readJson(req);
        const consumer = body.consumer;
        const state = consumers.get(consumer);
        if (!consumer || !state || state.inFlight !== ackMatch[1]) {
          return sendProblem(res, 409, 'Conflict', 'Event is not in-flight for this consumer');
        }
        const event = events.find((item) => item.id === ackMatch[1]);
        state.cursor = event ? event.sequence : state.cursor;
        state.inFlight = null;
        consumers.set(consumer, state);
        return sendJson(res, 200, { acknowledged: true, eventId: ackMatch[1], consumer });
      }
      if (req.method === 'GET' && url.pathname === '/events') {
        return sendJson(res, 200, { items: events, total: events.length });
      }
      return sendProblem(res, 404, 'Not Found', 'Endpoint was not found');
    } catch (error) {
      return sendProblem(res, error instanceof SyntaxError ? 400 : 500,
        error instanceof SyntaxError ? 'Bad Request' : 'Internal Server Error', error.message);
    }
  });
}

module.exports = { createMockBroker };
