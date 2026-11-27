const test = require('node:test');
const assert = require('node:assert/strict');
const { createCatalogService } = require('../src/app');

async function withServer(server, callback) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('catalog lists and filters products', async () => {
  const server = createCatalogService();
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/products?search=keyboard`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.total, 1);
    assert.equal(body.items[0].sku, 'KB-100');
  });
});

test('catalog rejects an invalid product', async () => {
  const server = createCatalogService();
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/products`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sku: '', name: 'Invalid', price: -1, currency: 'RU' }),
    });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('content-type').includes('application/problem+json'), true);
  });
});
