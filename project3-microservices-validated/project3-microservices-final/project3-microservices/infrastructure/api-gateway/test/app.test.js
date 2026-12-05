const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApiGateway } = require('../src/app');

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test('gateway routes the public catalog request to catalog service', async () => {
  const upstream = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ forwarded: req.url, by: req.headers['x-forwarded-by'] })); });
  const inventory = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ forwarded: req.url })); });
  const upstreamUrl = await listen(upstream);
  const inventoryUrl = await listen(inventory);
  const gateway = createApiGateway({ catalogUrl: upstreamUrl, inventoryUrl, orderUrl: 'http://127.0.0.1:1', notificationUrl: 'http://127.0.0.1:1' });
  const gatewayUrl = await listen(gateway);
  try {
    const response = await fetch(`${gatewayUrl}/api/v1/products?page=1`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.forwarded, '/api/v1/products?page=1');
    assert.equal(body.by, 'api-gateway');
    const stockResponse = await fetch(`${gatewayUrl}/api/v1/stock/KB-100`);
    assert.equal((await stockResponse.json()).forwarded, '/internal/v1/stock/KB-100');
  } finally {
    await new Promise((resolve) => gateway.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
    await new Promise((resolve) => inventory.close(resolve));
  }
});
