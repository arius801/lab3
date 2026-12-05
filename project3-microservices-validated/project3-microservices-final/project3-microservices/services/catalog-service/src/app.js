const http = require('node:http');
const { randomUUID } = require('node:crypto');

const initialProducts = [
  {
    id: 'd2719a12-66c8-4f5e-8c44-1eabed29ab31',
    sku: 'KB-100',
    name: 'Keyboard',
    description: 'USB keyboard',
    price: 2500,
    currency: 'RUB',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'a98b27c1-2c4d-4e6f-9a10-12b345c67890',
    sku: 'MOUSE-200',
    name: 'Wireless Mouse',
    description: 'Wireless optical mouse',
    price: 1200,
    currency: 'RUB',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

function sendJson(response, statusCode, payload, contentType = 'application/json; charset=utf-8') {
  response.writeHead(statusCode, { 'content-type': contentType });
  response.end(JSON.stringify(payload));
}

function sendProblem(response, status, title, detail) {
  sendJson(response, status, { type: 'about:blank', title, status, detail, traceId: randomUUID() }, 'application/problem+json; charset=utf-8');
}

async function readJson(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error('Request body is too large');
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new SyntaxError('Request body must contain valid JSON');
  }
}

function createCatalogService() {
  const products = new Map(initialProducts.map((product) => [product.id, { ...product }]));

  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');

    try {
      if (request.method === 'GET' && url.pathname === '/health') {
        return sendJson(response, 200, { status: 'ok', service: 'catalog-service' });
      }

      if (request.method === 'GET' && url.pathname === '/api/v1/products') {
        const page = Number(url.searchParams.get('page') || 1);
        const size = Number(url.searchParams.get('size') || 20);
        const search = (url.searchParams.get('search') || '').trim().toLowerCase();
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1 || size > 100) {
          return sendProblem(response, 400, 'Bad Request', 'page must be positive and size must be between 1 and 100');
        }
        const filtered = [...products.values()].filter((product) =>
          !search || `${product.name} ${product.sku} ${product.description || ''}`.toLowerCase().includes(search),
        );
        const start = (page - 1) * size;
        return sendJson(response, 200, { items: filtered.slice(start, start + size), page, size, total: filtered.length });
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/products') {
        const body = await readJson(request);
        if (typeof body.sku !== 'string' || !body.sku.trim() || typeof body.name !== 'string' || !body.name.trim()
          || typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price < 0
          || typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)) {
          return sendProblem(response, 400, 'Bad Request', 'sku, name, a non-negative price and a three-letter uppercase currency are required');
        }
        if ([...products.values()].some((product) => product.sku === body.sku.trim())) {
          return sendProblem(response, 409, 'Conflict', 'A product with this SKU already exists');
        }
        const product = {
          id: randomUUID(),
          sku: body.sku.trim(),
          name: body.name.trim(),
          description: typeof body.description === 'string' ? body.description : '',
          price: body.price,
          currency: body.currency,
          createdAt: new Date().toISOString(),
        };
        products.set(product.id, product);
        return sendJson(response, 201, product);
      }

      const productMatch = url.pathname.match(/^\/(?:api|internal)\/v1\/products\/([^/]+)$/);
      if (request.method === 'GET' && productMatch) {
        const product = products.get(decodeURIComponent(productMatch[1]));
        if (!product) return sendProblem(response, 404, 'Not Found', 'Product was not found');
        return sendJson(response, 200, product);
      }

      return sendProblem(response, 404, 'Not Found', 'Endpoint was not found');
    } catch (error) {
      const isBadJson = error instanceof SyntaxError;
      return sendProblem(response, isBadJson ? 400 : 500, isBadJson ? 'Bad Request' : 'Internal Server Error', error.message);
    }
  });
}

module.exports = { createCatalogService };
