const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const errorHandler = require('../../src/middleware/errorHandler');
const sessionRoutes = require('../../src/routes/session.routes');
const cartService = require('../../src/services/cart.service');
const orderService = require('../../src/services/order.service');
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
    assert.throws(() => cartService.addToCart('sess-1', 'P1', 1.5), (e) => e.statusCode === 400);
    assert.throws(() => cartService.addToCart('sess-1', 'MISSING', 1), (e) => e.statusCode === 404);
  });

  it('returns rawSubtotal, discountAmount, and discounted total at 3+ items', () => {
    cartService.addToCart('sess-1', 'P1', 1); // 1000
    cartService.addToCart('sess-1', 'P2', 1); // 2000 -> 3000
    const s2 = cartService.getCartSummary('sess-1');
    assert.equal(s2.rawSubtotal, 3000);
    assert.equal(s2.discountAmount, 0);
    assert.equal(s2.total, 3000);
    assert.equal(s2.discountApplied, false);

    cartService.addToCart('sess-1', 'P2', 1); // +2000 -> 5000 raw, 500 discount -> 4500 total
    const s3 = cartService.getCartSummary('sess-1');
    assert.equal(s3.rawSubtotal, 5000);
    assert.equal(s3.discountAmount, 500);
    assert.equal(s3.total, 4500);
    assert.equal(s3.discountApplied, true);
  });

  it('enforces session auth on GET /session/:sessionId/cart', async () => {
    const { sessionId, sessionToken } = orderService.initSession();
    cartService.addToCart(sessionId, 'P1', 2);

    const app = express();
    app.use('/session', sessionRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();
    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/cart`);
      assert.equal(unauth.status, 401);

      const res = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/cart`, {
        headers: { 'x-session-token': sessionToken },
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.total, 2000);
      assert.equal(data.cart.length, 1);
    } finally {
      server.close();
    }
  });
});
