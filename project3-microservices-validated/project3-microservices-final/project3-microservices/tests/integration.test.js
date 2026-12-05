const test = require('node:test');
const assert = require('node:assert/strict');
const { createMockBroker } = require('../infrastructure/mock-broker/src/app');
const { createCatalogService } = require('../services/catalog-service/src/app');
const { createInventoryService } = require('../services/inventory-service/src/app');
const { createOrderService } = require('../services/order-service/src/app');
const { createPaymentService } = require('../services/payment-service/src/app');
const { createNotificationService } = require('../services/notification-service/src/app');
const { createApiGateway } = require('../infrastructure/api-gateway/src/app');

async function start(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
async function stop(server) {
  server.stopWorkers?.();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
}
async function waitForOrder(baseUrl, id, expected) {
  const until = Date.now() + 7000;
  while (Date.now() < until) {
    const response = await fetch(`${baseUrl}/api/v1/orders/${id}`);
    const order = await response.json();
    if (order.status === expected) return order;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Order ${id} did not reach ${expected}`);
}
async function waitForNotification(service, orderId, type) {
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    const found = [...service.notifications.values()].find((item) => item.orderId === orderId && item.type === type);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Notification ${type} for order ${orderId} was not created`);
}

test('end-to-end saga: success confirms order; payment failure cancels and compensates stock', async (t) => {
  const servers = [];
  try {
    const broker = createMockBroker(); servers.push(broker); const brokerUrl = await start(broker);
    const catalog = createCatalogService(); servers.push(catalog); const catalogUrl = await start(catalog);
    const inventory = createInventoryService(); servers.push(inventory); const inventoryUrl = await start(inventory);
    const payment = createPaymentService({ eventBusUrl: brokerUrl }); servers.push(payment); await start(payment);
    const notification = createNotificationService({ eventBusUrl: brokerUrl }); servers.push(notification); await start(notification);
    const order = createOrderService({ catalogUrl, inventoryUrl, eventBusUrl: brokerUrl }); servers.push(order); await start(order);
    const gateway = createApiGateway({ catalogUrl, orderUrl: `http://127.0.0.1:${order.address().port}`, notificationUrl: `http://127.0.0.1:${notification.address().port}` }); servers.push(gateway); const gatewayUrl = await start(gateway);
    payment.startWorkers(); notification.startWorkers(); order.startWorkers();

    const productId = 'd2719a12-66c8-4f5e-8c44-1eabed29ab31';
    const successResponse = await fetch(`${gatewayUrl}/api/v1/orders`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'integration-success-001' },
      body: JSON.stringify({ items: [{ productId, quantity: 2 }], customerEmail: 'buyer@example.com', demoPaymentResult: 'SUCCESS' }),
    });
    assert.equal(successResponse.status, 201);
    const successOrder = await successResponse.json();
    await waitForOrder(gatewayUrl, successOrder.id, 'CONFIRMED');

    const stockBeforeResponse = await fetch(`${inventoryUrl}/internal/v1/stock/KB-100`);
    const stockBefore = (await stockBeforeResponse.json()).available;
    const failedResponse = await fetch(`${gatewayUrl}/api/v1/orders`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'integration-failed-001' },
      body: JSON.stringify({ items: [{ productId, quantity: 2 }], customerEmail: 'buyer@example.com', demoPaymentResult: 'FAILED' }),
    });
    assert.equal(failedResponse.status, 201);
    const failedOrder = await failedResponse.json();
    await waitForOrder(gatewayUrl, failedOrder.id, 'CANCELLED');
    const stockAfter = (await (await fetch(`${inventoryUrl}/internal/v1/stock/KB-100`)).json()).available;
    assert.equal(stockAfter, stockBefore);
    const failedNotification = await waitForNotification(notification, failedOrder.id, 'ORDER_CANCELLED');
    assert.equal(failedNotification.status, 'SENT');
  } finally {
    for (const server of servers.reverse()) await stop(server);
  }
});

test('API Gateway exposes health and routes catalog requests', async () => {
  const servers = [];
  try {
    const catalog = createCatalogService();
    servers.push(catalog);
    const catalogUrl = await start(catalog);

    const gateway = createApiGateway({ catalogUrl });
    servers.push(gateway);
    const gatewayUrl = await start(gateway);

    const healthResponse = await fetch(`${gatewayUrl}/health`);
    assert.equal(healthResponse.status, 200);
    assert.deepEqual(await healthResponse.json(), { status: 'ok', service: 'api-gateway' });

    const productsResponse = await fetch(`${gatewayUrl}/api/v1/products`);
    assert.equal(productsResponse.status, 200);
    const products = await productsResponse.json();
    assert.equal(products.total, 2);
    assert.equal(products.items.find((item) => item.sku === 'KB-100')?.price, 2500);
  } finally {
    for (const server of servers.reverse()) await stop(server);
  }
});

test('order creation is idempotent and rejects a reused key with different data', async () => {
  const servers = [];
  try {
    const broker = createMockBroker();
    servers.push(broker);
    const brokerUrl = await start(broker);

    const catalog = createCatalogService();
    servers.push(catalog);
    const catalogUrl = await start(catalog);

    const inventory = createInventoryService();
    servers.push(inventory);
    const inventoryUrl = await start(inventory);

    const order = createOrderService({ catalogUrl, inventoryUrl, eventBusUrl: brokerUrl });
    servers.push(order);
    const orderUrl = await start(order);

    const gateway = createApiGateway({ catalogUrl, orderUrl, inventoryUrl });
    servers.push(gateway);
    const gatewayUrl = await start(gateway);

    const productId = 'd2719a12-66c8-4f5e-8c44-1eabed29ab31';
    const key = 'integration-idempotency-001';
    const body = {
      items: [{ productId, quantity: 2 }],
      customerEmail: 'buyer@example.com',
      demoPaymentResult: 'FAILED',
    };
    const headers = { 'content-type': 'application/json', 'Idempotency-Key': key };

    const firstResponse = await fetch(`${gatewayUrl}/api/v1/orders`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    assert.equal(firstResponse.status, 201);
    const firstOrder = await firstResponse.json();

    const replayResponse = await fetch(`${gatewayUrl}/api/v1/orders`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    assert.equal(replayResponse.status, 201);
    const replayedOrder = await replayResponse.json();
    assert.equal(replayedOrder.id, firstOrder.id);

    const stockResponse = await fetch(`${gatewayUrl}/api/v1/stock/KB-100`);
    assert.equal(stockResponse.status, 200);
    assert.equal((await stockResponse.json()).available, 8);

    const changedResponse = await fetch(`${gatewayUrl}/api/v1/orders`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, items: [{ productId, quantity: 1 }] }),
    });
    assert.equal(changedResponse.status, 409);
    assert.equal(changedResponse.headers.get('content-type').includes('application/problem+json'), true);
  } finally {
    for (const server of servers.reverse()) await stop(server);
  }
});
