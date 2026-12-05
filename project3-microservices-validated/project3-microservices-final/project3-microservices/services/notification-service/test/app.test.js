const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotificationService } = require('../src/app');

test('notification service handles order confirmation using mock SMTP', async () => {
  const server = createNotificationService();
  try {
    const result = await server.processOrderEvent({
      id: 'event-confirmed-1', eventType: 'order.confirmed',
      payload: { orderId: 'order-1', customerEmail: 'buyer@example.com' },
    });
    assert.equal(result.type, 'ORDER_CONFIRMED');
    assert.equal(result.recipient, 'buyer@example.com');
    assert.equal(result.status, 'SENT');
    assert.ok(result.sentAt);
  } finally { if (server.listening) server.close(); }
});

test('notification service is idempotent for repeated order events', async () => {
  const server = createNotificationService();
  try {
    const event = { id: 'event-confirmed-2', eventType: 'order.confirmed', payload: { orderId: 'order-2', customerEmail: 'buyer@example.com' } };
    const first = await server.processOrderEvent(event);
    const second = await server.processOrderEvent(event);
    assert.equal(first.id, second.id);
    assert.equal(server.notifications.size, 1);
  } finally { if (server.listening) server.close(); }
});
