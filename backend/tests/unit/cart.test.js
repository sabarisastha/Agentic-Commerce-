const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const errorHandler = require('../../src/middleware/errorHandler');
const sessionRoutes = require('../../src/routes/session.routes');
const cartService = require('../../src/services/cart.service');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

const PRODUCTS = [
  { id: 'P1', name: 'Mouse', category: 'wireless-mouse', price: 1000, stock: 3, tags: ['mouse'] },
  { id: 'P2', name: 'Bag', category: 'laptop-bag', price: 2000, stock: 10, tags: ['bag'] },
];

describe('Cart Service & Route', () => {
  let db = null;

  beforeEach(() => {
    db = setupTestDb(PRODUCTS);
  });

  afterEach(() => {
    teardownTestDb(db);
    db = null;
  });

  it('adds items, tracks cumulative stock limit, and rejects exceeding stock', () => {
    let items = cartService.addToCart('sess-1', 'P1', 2);
    assert.equal(items.length, 1);
    assert.equal(items[0].quantity, 2);

    items = cartService.addToCart('sess-1', 'P1', 1);
    assert.equal(items[0].quantity, 3);

    assert.throws(
      () => cartService.addToCart('sess-1', 'P1', 1),
      (err) => err.statusCode === 409 && err.code === 'STOCK_ERROR'
    );
  });

  it('validates quantity, productId, sessionId, and missing products', () => {
    assert.throws(() => cartService.addToCart('', 'P1', 1), (e) => e.statusCode === 400);
    assert.throws(() => cartService.addToCart('sess-1', '', 1), (e) => e.statusCode === 400);
    assert.throws(() => cartService.addToCart('sess-1', 'P1', 0), (e) => e.statusCode === 400);
    assert.throws(() => cartService.addToCart('sess-1', 'P1', -2), (e) => e.statusCode === 400);
    assert.throws(() => cartService.addToCart('sess-1', 'P1', 1.5), (e) => e.statusCode === 400);
    assert.throws(() => cartService.addToCart('sess-1', 'MISSING', 1), (e) => e.statusCode === 404);
  });

  it('applies 10% bundle discount when total item count >= 3', () => {
    cartService.addToCart('sess-1', 'P1', 1);
    cartService.addToCart('sess-1', 'P2', 1);
    assert.equal(cartService.calculateTotal('sess-1'), 3000);
    assert.equal(cartService.getCartSummary('sess-1').discountApplied, false);

    cartService.addToCart('sess-1', 'P2', 1);
    assert.equal(cartService.calculateTotal('sess-1'), 4500);
    const summary = cartService.getCartSummary('sess-1');
    assert.equal(summary.discountApplied, true);
    assert.equal(summary.itemCount, 3);
  });

  it('removes and clears cart items properly', () => {
    cartService.addToCart('sess-1', 'P1', 1);
    cartService.addToCart('sess-1', 'P2', 1);

    const afterRemove = cartService.removeFromCart('sess-1', 'P1');
    assert.equal(afterRemove.length, 1);
    assert.equal(afterRemove[0].productId, 'P2');

    cartService.clearCart('sess-1');
    assert.deepEqual(cartService.getCart('sess-1'), []);
    assert.equal(cartService.calculateTotal('sess-1'), 0);
  });

  it('serves GET /session/:sessionId/cart with expected contract', async () => {
    cartService.addToCart('sess-http', 'P1', 2);

    const app = express();
    app.use('/session', sessionRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/session/sess-http/cart`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.total, 2000);
      assert.equal(data.cart.length, 1);
    } finally {
      server.close();
    }
  });
});
