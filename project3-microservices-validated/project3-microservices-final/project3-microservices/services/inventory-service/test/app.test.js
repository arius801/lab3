const test = require('node:test');
const assert = require('node:assert/strict');
const { createInventoryService } = require('../src/app');

async function withServer(server, callback) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('reservation is idempotent and does not subtract stock twice', async () => {
  const server = createInventoryService();
  await withServer(server, async (baseUrl) => {
    const request = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'test-reserve-001' },
      body: JSON.stringify({ orderId: 'order-1', items: [{ sku: 'KB-100', quantity: 2 }] }),
    };
    const first = await fetch(`${baseUrl}/internal/v1/reservations`, request);
    const firstBody = await first.json();
    const second = await fetch(`${baseUrl}/internal/v1/reservations`, request);
    const secondBody = await second.json();
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(secondBody.id, firstBody.id);

    const stock = await fetch(`${baseUrl}/internal/v1/stock/KB-100`).then((response) => response.json());
    assert.equal(stock.available, 8);
  });
});

test('reservation rejects insufficient stock', async () => {
  const server = createInventoryService();
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/internal/v1/reservations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'test-reserve-002' },
      body: JSON.stringify({ orderId: 'order-2', items: [{ sku: 'KB-100', quantity: 99 }] }),
    });
    assert.equal(response.status, 409);
  });
});

test('released reservation restores stock once', async () => {
  const server = createInventoryService();
  await withServer(server, async (baseUrl) => {
    const created = await fetch(`${baseUrl}/internal/v1/reservations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'test-reserve-003' },
      body: JSON.stringify({ orderId: 'order-3', items: [{ sku: 'KB-100', quantity: 3 }] }),
    }).then((response) => response.json());
    await fetch(`${baseUrl}/internal/v1/reservations/${created.id}/release`, { method: 'POST' });
    await fetch(`${baseUrl}/internal/v1/reservations/${created.id}/release`, { method: 'POST' });
    const stock = await fetch(`${baseUrl}/internal/v1/stock/KB-100`).then((response) => response.json());
    assert.equal(stock.available, 10);
  });
});

test('committed reservation keeps stock deducted and cannot be released', async () => {
  const server = createInventoryService();
  await withServer(server, async (baseUrl) => {
    const reservation = await fetch(`${baseUrl}/internal/v1/reservations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'test-reserve-commit-001' },
      body: JSON.stringify({ orderId: 'order-commit', items: [{ sku: 'KB-100', quantity: 2 }] }),
    }).then((response) => response.json());
    const commit = await fetch(`${baseUrl}/internal/v1/reservations/${reservation.id}/commit`, { method: 'POST' });
    assert.equal(commit.status, 200);
    assert.equal((await commit.json()).status, 'COMMITTED');
    const release = await fetch(`${baseUrl}/internal/v1/reservations/${reservation.id}/release`, { method: 'POST' });
    assert.equal(release.status, 200);
    const stock = await fetch(`${baseUrl}/internal/v1/stock/KB-100`).then((response) => response.json());
    assert.equal(stock.available, 8);
  });
});
