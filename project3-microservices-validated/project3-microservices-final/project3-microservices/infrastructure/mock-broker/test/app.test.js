const test = require('node:test');
const assert = require('node:assert/strict');
const { createMockBroker } = require('../src/app');

async function withServer(server, callback) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try { await callback(baseUrl); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test('mock broker delivers events to a consumer and acknowledges them', async () => {
  const server = createMockBroker();
  await withServer(server, async (baseUrl) => {
    const publish = await fetch(`${baseUrl}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventType: 'order.created', payload: { orderId: 'o-1' } }) });
    assert.equal(publish.status, 202);
    const event = await publish.json();
    const next = await fetch(`${baseUrl}/events/next?consumer=payment-service&types=order.created`);
    assert.equal(next.status, 200);
    assert.equal((await next.json()).id, event.id);
    const redelivery = await fetch(`${baseUrl}/events/next?consumer=payment-service&types=order.created`);
    assert.equal((await redelivery.json()).id, event.id);
    const ack = await fetch(`${baseUrl}/events/${event.id}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ consumer: 'payment-service' }) });
    assert.equal(ack.status, 200);
    const empty = await fetch(`${baseUrl}/events/next?consumer=payment-service&types=order.created`);
    assert.equal(empty.status, 204);
  });
});
