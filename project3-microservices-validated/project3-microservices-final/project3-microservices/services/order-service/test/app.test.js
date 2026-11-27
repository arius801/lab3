const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrderService } = require('../src/app');

async function withServer(server, callback) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('order creation calls catalog and inventory and is idempotent', async () => {
  let reservationCalls = 0;
  const mockFetch = async (url, options = {}) => {
    if (String(url).includes('/internal/v1/products/')) {
      return new Response(JSON.stringify({ sku: 'KB-100', price: 2500, currency: 'RUB' }), { status: 200 });
    }
    if (String(url).endsWith('/internal/v1/reservations')) {
      reservationCalls += 1;
      return new Response(JSON.stringify({ id: 'reservation-1', status: 'RESERVED' }), { status: 201 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const server = createOrderService({ fetchImpl: mockFetch });
  await withServer(server, async (baseUrl) => {
    const request = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'order-test-001' },
      body: JSON.stringify({ items: [{ productId: 'product-1', quantity: 2 }], customerEmail: 'buyer@example.com' }),
    };
    const first = await fetch(`${baseUrl}/api/v1/orders`, request);
    const firstBody = await first.json();
    const second = await fetch(`${baseUrl}/api/v1/orders`, request);
    const secondBody = await second.json();
    assert.equal(first.status, 201);
    assert.equal(firstBody.total, 5000);
    assert.equal(firstBody.status, 'PENDING_PAYMENT');
    assert.equal(secondBody.id, firstBody.id);
    assert.equal(reservationCalls, 1);
  });
});

test('order rejects reuse of an idempotency key with different data', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('/internal/v1/products/')) {
      return new Response(JSON.stringify({ sku: 'KB-100', price: 2500, currency: 'RUB' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 'reservation-1', status: 'RESERVED' }), { status: 201 });
  };
  const server = createOrderService({ fetchImpl: mockFetch });
  await withServer(server, async (baseUrl) => {
    const send = (quantity) => fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'order-test-002' },
      body: JSON.stringify({ items: [{ productId: 'product-1', quantity }], customerEmail: 'buyer@example.com' }),
    });
    assert.equal((await send(1)).status, 201);
    assert.equal((await send(2)).status, 409);
  });
});
