const test = require('node:test');
const assert = require('node:assert/strict');
const { createPaymentService } = require('../src/app');

test('payment service processes an order.created event and publishes the result', async () => {
  const published = [];
  const server = createPaymentService({
    eventBusUrl: 'http://mock-broker.test',
    paymentResult: 'SUCCESS',
  });
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith('/events')) {
      const body = JSON.parse(options.body);
      published.push(body);
      return new Response(JSON.stringify({ id: 'event-result-1' }), { status: 202 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const payment = await server.processOrderCreated({
      id: 'order-event-1', correlationId: 'corr-1',
      payload: { orderId: 'order-1', amount: 2500, currency: 'RUB', customerEmail: 'buyer@example.com' },
    });
    assert.equal(payment.status, 'COMPLETED');
    assert.equal(published[0].eventType, 'payment.completed');
  } finally {
    global.fetch = originalFetch;
    if (server.listening) server.close();
  }
});

test('mock provider failure publishes payment.failed', async () => {
  const published = [];
  const server = createPaymentService({ eventBusUrl: 'http://mock-broker.test' });
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    published.push(JSON.parse(options.body));
    return new Response('{}', { status: 202 });
  };
  try {
    const payment = await server.processOrderCreated({
      id: 'order-event-2', correlationId: 'corr-2',
      payload: { orderId: 'order-2', amount: 100, currency: 'RUB', demoPaymentResult: 'FAILED' },
    });
    assert.equal(payment.status, 'FAILED');
    assert.equal(published[0].eventType, 'payment.failed');
  } finally { global.fetch = originalFetch; if (server.listening) server.close(); }
});
